import { expect, test, vi } from "vite-plus/test";

import type { Action, Screen } from "./Boot";
import { HOSTED_BUILDS } from "./builds";
import {
  approvalCode,
  base64url,
  commitment,
  fromBase64url,
  newDpopKey,
  thumbprint,
} from "./crypto";
import {
  computersOf,
  openComputer,
  reach,
  withApprovedHosts,
  type Again,
  type FlowEnv,
  type OpenEnv,
} from "./flow";
import { UnfinishedSignIn } from "./oauth";
import { Paused } from "./paused";
import type { Kept } from "./store";
import { Refused, type Answer } from "./wire";

const HOST = "H".repeat(43);
/** A further computer, and one nothing the browser reached names. */
const BUILD_BOX = "B".repeat(43);
const STRANGER = "S".repeat(43);
const NOW = 1_000_000;

/** A request's id, as plxd makes it. */
const REQUEST = "r".repeat(22);

/** A plxd that holds a new key's request with a commit-reveal code, or knows the key already. */
function fakeHost(approved = false) {
  const hostValue = new Uint8Array(32).fill(3);
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const post = async (
    path: string,
    _headers: Record<string, string>,
    body: object,
  ): Promise<Answer> => {
    const sent = body as Record<string, unknown>;
    calls.push({ path, body: sent });
    if (path === "/api/auth/account")
      return approved
        ? { status: 200, json: { accessToken: "session" } }
        : { status: 202, json: { request: REQUEST, commitment: await commitment(hostValue) } };
    if (sent["value"]) return { status: 202, json: { value: base64url(hostValue) } };
    if (sent["wait"]) return { status: 200, json: { accessToken: "session" } };
    return { status: 200, json: {} };
  };
  return { post, calls, hostValue };
}

/** An environment with `kept`, answering each screen with the choice `choose` gives it. */
async function env(
  url: string,
  kept: Partial<Kept>,
  host: ReturnType<typeof fakeHost>,
  choose: (screen: Screen) => Action | undefined = () => undefined,
) {
  const state: Kept = { key: await newDpopKey(), hosts: {}, ...kept };
  const screens: Screen[] = [];
  const mocks = {
    save: vi.fn(async () => undefined),
    navigate: vi.fn(),
    replaceUrl: vi.fn(),
    retry: vi.fn<FlowEnv["retry"]>(),
  };
  const e: FlowEnv & { screens: Screen[]; state: Kept; mocks: typeof mocks } = {
    build: HOSTED_BUILDS.production,
    url: new URL(url),
    load: async () => state,
    change: async (edit) => {
      edit(state);
      await mocks.save();
      return state;
    },
    show: (screen) => {
      screens.push(screen);
      const choice = choose(screen);
      return choice ? Promise.resolve(choice) : new Promise(() => {});
    },
    navigate: mocks.navigate,
    replaceUrl: mocks.replaceUrl,
    retry: mocks.retry,
    authorizeUrl: async (connect) => `https://clerk.parallax.codes/oauth/authorize?c=${connect}`,
    finishSignIn: vi.fn(),
    listHosts: async () => [{ hostId: HOST, name: "studio", online: true }],
    post: () => host.post,
    label: "Browser on a Mac",
    now: () => NOW,
    screens,
    state,
    mocks,
  };
  return e;
}

const fresh = { token: "at", issuedAt: NOW - 1000, expiresAt: NOW + 86_400_000 };

test("with no link and no computer, it asks for a link and reaches nothing", async () => {
  const host = fakeHost();
  const e = await env("https://app.parallax.codes/", {}, host);
  expect(await reach(e)).toBeUndefined();
  expect(e.screens).toEqual([{ kind: "link" }]);
  expect(host.calls).toEqual([]);
});

test("a link without a fresh token signs in first, keeping the link's computer for after", async () => {
  const host = fakeHost();
  const e = await env(`https://app.parallax.codes/#connect=${HOST}`, {}, host, (s) =>
    s.kind === "signIn" ? "signIn" : undefined,
  );
  expect(await reach(e)).toBeUndefined();
  expect(e.mocks.navigate).toHaveBeenCalledWith(
    `https://clerk.parallax.codes/oauth/authorize?c=${HOST}`,
  );
  expect(e.mocks.replaceUrl).toHaveBeenCalledWith("/");
  expect(host.calls).toEqual([]);
});

test("a first computer counts only once the user confirms its code, and sends nothing past sign-in before", async () => {
  const host = fakeHost();
  let confirm!: (action: Action) => void;
  const e = await env(`https://app.parallax.codes/#connect=${HOST}`, { token: fresh }, host);
  e.show = (screen) => {
    e.screens.push(screen);
    return screen.kind === "compare"
      ? new Promise((resolve) => (confirm = resolve))
      : new Promise(() => {});
  };
  const reached = reach(e);
  await vi.waitFor(() => expect(e.screens.at(-1)?.kind).toBe("compare"));
  const shown = e.screens.at(-1) as Extract<Screen, { kind: "compare" }>;
  expect(shown.name).toBe("studio");
  const sentValue = fromBase64url(String(host.calls[1]!.body["value"]));
  expect(shown.code).toBe(
    await approvalCode(host.hostValue, sentValue, HOST, await thumbprint(e.state.key)),
  );
  // Only the sign-in and the request's value so far, and the computer isn't kept.
  expect(host.calls.map((call) => call.path)).toEqual(["/api/auth/account", "/api/auth/approval"]);
  expect(e.state.hosts).toEqual({});
  confirm("match");
  expect(await reached).toEqual({ hostId: HOST, name: "studio", session: "session" });
  expect(host.calls.at(-1)!.body).toMatchObject({ request: REQUEST, wait: true });
  expect(e.state.hosts[HOST]).toEqual({ name: "studio", session: "session" });
});

test("while Parallax Connect is paused, a first connect says so, and to try again later", async () => {
  const e = await env(`https://app.parallax.codes/#connect=${HOST}`, { token: fresh }, fakeHost());
  e.listHosts = () => Promise.reject(new Paused());
  expect(await reach(e)).toBeUndefined();
  expect(e.screens.at(-1)).toMatchObject({
    kind: "failed",
    message: expect.stringMatching(/^Parallax Connect is paused\. Try again later\./),
  });
});

test("codes that don't match drop the request and keep nothing", async () => {
  const host = fakeHost();
  const e = await env(`https://app.parallax.codes/#connect=${HOST}`, { token: fresh }, host, (s) =>
    s.kind === "compare" ? "noMatch" : undefined,
  );
  expect(await reach(e)).toBeUndefined();
  expect(host.calls.at(-1)!.body).toEqual({ request: REQUEST, deny: true });
  expect(e.screens.at(-1)).toMatchObject({ kind: "failed" });
  expect(e.state.hosts).toEqual({});
});

test("a first computer that answers with a session and no code is refused", async () => {
  const host = fakeHost(true);
  const e = await env(`https://app.parallax.codes/#connect=${HOST}`, { token: fresh }, host);
  expect(await reach(e)).toBeUndefined();
  expect(e.screens.at(-1)).toMatchObject({
    kind: "failed",
    message: "That computer showed no code to compare, so this browser didn't connect to it.",
  });
  expect(e.state.hosts).toEqual({});
});

test("a host whose value isn't the one it committed to is refused before any code shows", async () => {
  const host = fakeHost();
  host.hostValue.fill(4);
  const committed = await commitment(new Uint8Array(32).fill(5));
  const post = host.post;
  host.post = async (path, headers, body) => {
    const answer = await post(path, headers, body);
    return path === "/api/auth/account"
      ? { ...answer, json: { ...answer.json, commitment: committed } }
      : answer;
  };
  const e = await env(`https://app.parallax.codes/#connect=${HOST}`, { token: fresh }, host);
  expect(await reach(e)).toBeUndefined();
  expect(e.screens.some((s) => s.kind === "compare")).toBe(false);
  expect(e.screens.at(-1)).toMatchObject({
    kind: "failed",
    message: "Another computer answered for that one.",
  });
});

test("a confirmed computer with its session goes straight to the app", async () => {
  const host = fakeHost();
  const e = await env(
    "https://app.parallax.codes/",
    { token: { ...fresh, issuedAt: 0 }, hosts: { [HOST]: { name: "studio", session: "s" } } },
    host,
  );
  expect(await reach(e)).toEqual({ hostId: HOST, name: "studio", session: "s" });
  expect(host.calls).toEqual([]);
});

test("a link that names no host id stops there", async () => {
  const host = fakeHost();
  const e = await env("https://app.parallax.codes/#connect=../../x", { token: fresh }, host);
  expect(await reach(e)).toBeUndefined();
  expect(e.screens.at(-1)).toMatchObject({ kind: "failed" });
  expect(host.calls).toEqual([]);
});

// Try again (PLX-2085). The link's part left the address bar before the first try.

const LINK = `https://app.parallax.codes/#connect=${HOST}`;

/** Chooses Try again on a failed screen, and what `also` gives on others. */
const choosing = (also: Partial<Record<Screen["kind"], Action>> = {}) => {
  const choices: typeof also = { failed: "retry", ...also };
  return (screen: Screen) => choices[screen.kind];
};

/** Runs `e` until Try again, and answers what it goes on with, or undefined when it loads `/`. */
async function tryAgain(e: Awaited<ReturnType<typeof env>>): Promise<Again | undefined> {
  const { retry, navigate } = e.mocks;
  expect(await reach(e)).toBeUndefined();
  await vi.waitFor(() => expect([...retry.mock.calls, ...navigate.mock.calls]).toHaveLength(1));
  if (navigate.mock.calls.length) expect(navigate).toHaveBeenCalledWith("/");
  return retry.mock.calls[0]?.[0];
}

test.each<[string, Partial<FlowEnv>]>([
  ["is offline", { listHosts: async () => [{ hostId: HOST, name: "studio", online: false }] }],
  ["is paused", { listHosts: () => Promise.reject(new Paused()) }],
  ["is refused", { post: () => () => Promise.reject(new Refused(429, "relay")) }],
  ["is cut off", { post: () => () => Promise.reject(new Error("gone")) }],
  ["isn't let in", { post: () => async () => ({ status: 403, json: {} }) }],
])(
  "when the link's computer %s, Try again goes to it, not to `/` or the last one",
  async (_, broken) => {
    const hosts = { [BUILD_BOX]: { name: "build box", session: "b" } };
    const kept = { token: fresh, hosts, last: BUILD_BOX };
    const e = await env(LINK, kept, fakeHost(), choosing({ compare: "match" }));
    const working = { ...e };
    Object.assign(e, broken);
    const again = await tryAgain(e);
    expect(again).toEqual({ connect: HOST });
    // The link's part left the address bar, and nothing put it back or kept it.
    expect(e.mocks.replaceUrl.mock.calls).toEqual([["/"]]);
    expect(e.mocks.save).not.toHaveBeenCalled();

    Object.assign(e, working, { url: new URL("https://app.parallax.codes/") });
    expect(await reach(e, again)).toEqual({ hostId: HOST, name: "studio", session: "session" });
  },
);

test("Try again with a sign-in over a minute old signs in for the same computer", async () => {
  const e = await env(LINK, { token: fresh }, fakeHost(), choosing({ signIn: "signIn" }));
  e.listHosts = () => Promise.reject(new Paused());
  const again = await tryAgain(e);
  e.now = () => NOW + 60_000;
  expect(await reach(e, again)).toBeUndefined();
  expect(e.mocks.navigate.mock.calls).toEqual([
    [`https://clerk.parallax.codes/oauth/authorize?c=${HOST}`],
  ]);
});

test.each<[string, FlowEnv["listHosts"]]>([
  ["the account doesn't have the computer", async () => []],
  ["Parallax Connect refused the sign-in", () => Promise.reject(new Refused(401, "relay"))],
])("when %s, Try again signs in first, however fresh the last one is", async (_, listHosts) => {
  const e = await env(LINK, { token: fresh }, fakeHost(), choosing({ signIn: "signIn" }));
  e.listHosts = listHosts;
  const again = await tryAgain(e);
  expect(await reach(e, again)).toBeUndefined();
  expect(e.screens.at(-1)).toEqual({ kind: "signIn", again: false });
  expect(e.mocks.navigate.mock.calls).toEqual([
    [`https://clerk.parallax.codes/oauth/authorize?c=${HOST}`],
  ]);
});

test("Try again after a sign-in that didn't finish signs in for the same computer", async () => {
  const callback = "https://app.parallax.codes/oauth/callback?error=access_denied&state=s";
  const e = await env(callback, {}, fakeHost(), choosing({ signIn: "signIn" }));
  const finish = vi.fn(() => Promise.reject(new UnfinishedSignIn("cancelled", HOST)));
  e.finishSignIn = finish;
  const again = await tryAgain(e);
  expect(again).toEqual({ connect: HOST });
  // `url` still names the callback, which the next try doesn't read again.
  expect(await reach(e, again)).toBeUndefined();
  expect(finish).toHaveBeenCalledOnce();
  expect(e.mocks.navigate.mock.calls).toEqual([
    [`https://clerk.parallax.codes/oauth/authorize?c=${HOST}`],
  ]);
});

test("Try again after the connection drops waits on for the request whose codes matched", async () => {
  const host = fakeHost();
  const e = await env(LINK, { token: fresh }, host, choosing({ compare: "match" }));
  let down = true;
  e.post = () => (path, headers, body) =>
    down && "wait" in body ? Promise.reject(new Error("gone")) : host.post(path, headers, body);
  const again = await tryAgain(e);

  down = false;
  const before = { calls: host.calls.length, screens: e.screens.length };
  // Waiting for Allow can outlast a fresh sign-in, and needs no new one.
  e.now = () => NOW + 300_000;
  expect(await reach(e, again)).toEqual({ hostId: HOST, name: "studio", session: "session" });
  expect(host.calls.slice(before.calls)).toEqual([
    { path: "/api/auth/approval", body: { request: REQUEST, wait: true } },
  ]);
  expect(e.screens.slice(before.screens)).toEqual([{ kind: "waiting", name: "studio" }]);
  expect(e.state.hosts[HOST]).toEqual({ name: "studio", session: "session" });
});

test("Try again after the computer ended the request asks with a new one", async () => {
  const host = fakeHost();
  const e = await env(LINK, { token: fresh }, host, choosing({ compare: "match" }));
  e.post = () => async (path, headers, body) =>
    "wait" in body ? { status: 401, json: {} } : host.post(path, headers, body);
  expect(await tryAgain(e)).toEqual({ connect: HOST });
});

/** A computer that reveals `value`, which isn't the one it committed to. */
const revealing = (value: string) => async (path: string) => ({
  status: 202,
  json: path === "/api/auth/account" ? { request: REQUEST, commitment: "c".repeat(43) } : { value },
});

test.each<[string, Partial<FlowEnv>]>([
  ["a link that names no computer", { url: new URL("https://app.parallax.codes/#connect=../x") }],
  ["a sign-in from elsewhere", { url: new URL("https://app.parallax.codes/oauth/callback") }],
  ["codes that don't match", {}],
  [
    "a computer that shows no code",
    { post: () => async () => ({ status: 200, json: { accessToken: "session" } }) },
  ],
  [
    "a computer that shows no code and sends no session",
    { post: () => async () => ({ status: 200, json: {} }) },
  ],
  ["a computer whose value isn't the one it committed to", { post: () => revealing("AAAA") }],
  ["a computer whose value isn't base64", { post: () => revealing("*") }],
])("Try again after %s names no computer", async (_, change) => {
  const e = await env(LINK, { token: fresh }, fakeHost(), choosing({ compare: "noMatch" }));
  e.finishSignIn = () => Promise.reject(new UnfinishedSignIn("not from here"));
  Object.assign(e, change);
  expect(await tryAgain(e)).toBeUndefined();
});

// Further computers (PLX-1655).

test("a computer a reached one names in approvedHosts may answer with a session at once", async () => {
  const host = fakeHost(true);
  const e = await env(
    `https://app.parallax.codes/#connect=${BUILD_BOX}`,
    {
      token: fresh,
      hosts: { [HOST]: { name: "studio", session: "s", approvedHosts: [BUILD_BOX] } },
    },
    host,
  );
  e.listHosts = async () => [{ hostId: BUILD_BOX, name: "build box", online: true }];
  expect(await reach(e)).toEqual({ hostId: BUILD_BOX, name: "build box", session: "session" });
  expect(e.screens.some((s) => s.kind === "compare")).toBe(false);
  expect(e.state.hosts[BUILD_BOX]).toEqual({ name: "build box", session: "session" });
  expect(e.state.last).toBe(BUILD_BOX);
});

test("a computer no reached one names is refused a session with no code, as a first one is", async () => {
  const host = fakeHost(true);
  const e = await env(
    `https://app.parallax.codes/#connect=${STRANGER}`,
    {
      token: fresh,
      hosts: { [HOST]: { name: "studio", session: "s", approvedHosts: [BUILD_BOX] } },
    },
    host,
  );
  e.listHosts = async () => [{ hostId: STRANGER, name: "build box", online: true }];
  expect(await reach(e)).toBeUndefined();
  expect(e.screens.at(-1)).toMatchObject({
    kind: "failed",
    message: "That computer showed no code to compare, so this browser didn't connect to it.",
  });
  expect(Object.keys(e.state.hosts)).toEqual([HOST]);
});

test("a further computer without a fresh token signs in again and says why", async () => {
  const host = fakeHost();
  const stale = { ...fresh, issuedAt: NOW - 120_000 };
  const e = await env(
    `https://app.parallax.codes/#connect=${BUILD_BOX}`,
    {
      token: stale,
      hosts: { [HOST]: { name: "studio", session: "s", approvedHosts: [BUILD_BOX] } },
    },
    host,
    (s) => (s.kind === "signIn" ? "signIn" : undefined),
  );
  expect(await reach(e)).toBeUndefined();
  expect(e.screens).toEqual([{ kind: "signIn", again: true, further: true }]);
  expect(e.mocks.navigate).toHaveBeenCalledWith(
    `https://clerk.parallax.codes/oauth/authorize?c=${BUILD_BOX}`,
  );
  expect(host.calls).toEqual([]);
});

test("with no link, the page opens the computer it last showed", async () => {
  const host = fakeHost();
  const hosts = {
    [HOST]: { name: "studio", session: "s" },
    [BUILD_BOX]: { name: "box", session: "b" },
  };
  const e = await env(
    "https://app.parallax.codes/",
    { token: fresh, hosts, last: BUILD_BOX },
    host,
  );
  expect(await reach(e)).toEqual({ hostId: BUILD_BOX, name: "box", session: "b" });
});

test("only approvedHosts are kept, and only beside a computer this browser reached", async () => {
  const kept: Kept = { key: await newDpopKey(), hosts: { [HOST]: { name: "studio" } } };
  const state = { approvedHosts: [BUILD_BOX, HOST, "../x"], allowedHosts: [STRANGER] };
  expect(withApprovedHosts(kept, HOST, state)).toBe(true);
  expect(kept.hosts[HOST]).toEqual({ name: "studio", approvedHosts: [BUILD_BOX] });
  // A computer the browser never reached vouches for nothing.
  expect(withApprovedHosts(kept, BUILD_BOX, { approvedHosts: [STRANGER] })).toBe(false);
  expect(kept.hosts[BUILD_BOX]).toBeUndefined();
});

test("the computers offered are those reached and those their approvedHosts name, as the relay lists them", async () => {
  const kept: Kept = {
    key: await newDpopKey(),
    hosts: { [HOST]: { name: "studio", session: "s", approvedHosts: [BUILD_BOX, "M".repeat(43)] } },
  };
  const listed = [
    { hostId: STRANGER, name: "listed alone", online: true },
    { hostId: BUILD_BOX, name: "build box", online: false },
    { hostId: HOST, name: "studio", online: true },
  ];
  expect(computersOf(kept, HOST, listed, NOW)).toEqual([
    { hostId: BUILD_BOX, name: "build box", online: false, current: false, signIn: true },
    { hostId: HOST, name: "studio", online: true, current: true, signIn: false },
  ]);
});

/** `openComputer`'s environment over `kept`, recording where the page goes. */
function openEnv(kept: Kept) {
  const went: string[] = [];
  const e: OpenEnv = {
    load: async () => kept,
    reload: (path) => went.push(`reload ${path}`),
    navigate: (url) => went.push(`navigate ${url}`),
    authorizeUrl: async (connect) => `https://clerk.parallax.codes/oauth/authorize?c=${connect}`,
    now: () => NOW,
  };
  return { e, went };
}

test("opening another computer always loads the page anew, through Clerk when it has no session", async () => {
  const stale = { ...fresh, issuedAt: NOW - 120_000 };
  const hosts = {
    [HOST]: { name: "studio", session: "s", approvedHosts: [BUILD_BOX] },
    [STRANGER]: { name: "old", session: "o" },
  };
  const { e, went } = openEnv({ key: await newDpopKey(), token: stale, hosts });
  await openComputer(e, STRANGER);
  await openComputer(e, BUILD_BOX);
  expect(went).toEqual([
    `reload /#connect=${STRANGER}`,
    `navigate https://clerk.parallax.codes/oauth/authorize?c=${BUILD_BOX}`,
  ]);
});

test("a token from the last minute opens a further computer without Clerk", async () => {
  const hosts = { [HOST]: { name: "studio", session: "s", approvedHosts: [BUILD_BOX] } };
  const { e, went } = openEnv({ key: await newDpopKey(), token: fresh, hosts });
  await openComputer(e, BUILD_BOX);
  expect(went).toEqual([`reload /#connect=${BUILD_BOX}`]);
});

test("a computer the hosted client doesn't offer doesn't open", async () => {
  const hosts = { [HOST]: { name: "studio", session: "s", approvedHosts: [BUILD_BOX] } };
  const { e, went } = openEnv({ key: await newDpopKey(), token: fresh, hosts });
  await openComputer(e, STRANGER);
  await openComputer(e, "constructor");
  expect(went).toEqual([]);
});

test("a row says Sign in exactly when opening it goes through Clerk, by the token's age too", async () => {
  const hosts = {
    [HOST]: { name: "studio", session: "s", approvedHosts: [BUILD_BOX, STRANGER] },
    [STRANGER]: { name: "old", session: "o" },
  };
  const listed = [HOST, BUILD_BOX, STRANGER].map((hostId) => ({
    hostId,
    name: hostId,
    online: true,
  }));
  const tokens = {
    fresh,
    stale: { ...fresh, issuedAt: NOW - 120_000 },
    ending: { ...fresh, issuedAt: NOW - 1000, expiresAt: NOW + 30_000 },
    none: undefined,
  };
  for (const [age, token] of Object.entries(tokens)) {
    const kept: Kept = { key: await newDpopKey(), hosts, ...(token && { token }) };
    for (const row of computersOf(kept, HOST, listed, NOW).filter((c) => !c.current)) {
      const { e, went } = openEnv(kept);
      await openComputer(e, row.hostId);
      expect({ age, host: row.hostId, clerk: went[0]!.startsWith("navigate") }).toEqual({
        age,
        host: row.hostId,
        clerk: row.signIn,
      });
    }
  }
  // A fresh token opens Build box with no Clerk trip, and the row says so.
  const kept: Kept = { key: await newDpopKey(), hosts, token: fresh };
  expect(computersOf(kept, HOST, listed, NOW).find((c) => c.hostId === BUILD_BOX)?.signIn).toBe(
    false,
  );
});
