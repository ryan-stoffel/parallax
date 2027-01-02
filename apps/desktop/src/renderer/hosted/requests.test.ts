import { beforeEach, expect, test, vi } from "vite-plus/test";

import type { Action, Screen } from "./Boot";
import { HOSTED_BUILDS } from "./builds";
import {
  approvalCode,
  base64url,
  commitment,
  fromBase64url,
  randomBytes,
  thumbprint,
} from "./crypto";
import { installFakeIndexedDb } from "./fakeIndexedDb";
import { keyAt, reach, type Again, type FlowEnv } from "./flow";
import { signOut } from "./signOut";
import type { Token } from "./oauth";
import { change, clear, load, type Kept } from "./store";
import type { Answer } from "./wire";

// A browser that is reloaded, or loses an answer, around the Allow (PLX-2092), against a stand-in
// for plxd's side of a new device's sign-in (daemon/src/server/remote/access.rs), with the real
// store over an in-memory IndexedDB.

const HOST = "H".repeat(43);
const OTHER = "B".repeat(43);
const LINK = `https://app.parallax.codes/#connect=${HOST}`;
const MINUTE = 60_000;
/** The time, for the page and the stand-in. */
let now: number;

/** Keeps `next`, as another tab or an earlier page did. */
const save = (next: Kept) => change((kept) => void Object.assign(kept, next));

beforeEach(() => {
  installFakeIndexedDb();
  now = 1_000_000_000;
});

interface Pending {
  id: string;
  key: string;
  hostValue: Uint8Array;
  clientValue?: string;
  approved: boolean;
  expiresAt: number;
}

/** The thumbprint of the key that made the proof in `headers`. */
async function proven(headers: Record<string, string>): Promise<string> {
  const { jwk } = JSON.parse(
    new TextDecoder().decode(fromBase64url(headers["DPoP"]!.split(".")[0]!)),
  ) as { jwk: JsonWebKey };
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["verify"],
  );
  return thumbprint({ publicKey: key, privateKey: key });
}

/** access.rs's `start`, `step`, `approve`, `deny` and `drop_settled`, and its two handlers. */
class Plxd {
  pending?: Pending;
  readonly approved = new Set<string>();
  readonly removed = new Set<string>();
  starts: number[] = [];
  asked: { path: string; key: string; body: Record<string, unknown> }[] = [];
  #changed: (() => void)[] = [];

  #live(): Pending | undefined {
    if (this.pending && now >= this.pending.expiresAt) this.pending = undefined;
    return this.pending;
  }

  #change() {
    for (const heard of this.#changed.splice(0)) heard();
  }

  /** What the devices the user already uses show, and their Allow and Deny. */
  async code(): Promise<string> {
    const { hostValue, clientValue, key } = this.#live()!;
    return approvalCode(hostValue, fromBase64url(clientValue!), HOST, key);
  }

  allow() {
    const pending = this.#live();
    if (!pending?.clientValue) throw new Error("the request has no code yet");
    this.approved.add(pending.key);
    pending.approved = true;
    this.#change();
  }

  deny() {
    this.pending = undefined;
    this.#change();
  }

  /** The user removes the browser with `key` in Settings. */
  remove(key: string) {
    this.approved.delete(key);
    this.removed.add(key);
    if (this.pending?.key === key) this.pending = undefined;
  }

  /** Answers every held call that its request still waits, as after `APPROVAL_WAIT`. */
  #held = 0;
  endWaits() {
    this.#held++;
    this.#change();
  }

  async answer(
    path: string,
    headers: Record<string, string>,
    body: Record<string, unknown>,
  ): Promise<Answer> {
    const key = await proven(headers);
    this.asked.push({ path, key, body });
    const refused = (why: string, status = 401) => ({ status, json: { error_description: why } });
    const session = { status: 200, json: { accessToken: `session of ${key}` } };
    if (path === "/api/auth/account") {
      if (this.removed.has(key)) return refused("this device was removed", 403);
      const waiting = this.#live();
      if (this.approved.has(key)) {
        if (waiting?.key === key) this.pending = undefined;
        return session;
      }
      if (waiting && waiting.key !== key)
        return refused("another device's request is waiting", 429);
      if (!waiting) {
        this.starts = this.starts.filter((at) => now - at < 60 * MINUTE);
        if (this.starts.length >= 5) return refused("too many new devices asked this hour", 429);
        this.starts.push(now);
      }
      const pending = (this.pending ??= {
        id: base64url(randomBytes(16)),
        key,
        hostValue: randomBytes(32),
        approved: false,
        expiresAt: now + 10 * MINUTE,
      });
      return {
        status: 202,
        json: { request: pending.id, commitment: await commitment(pending.hostValue) },
      };
    }
    const held = this.#held;
    for (;;) {
      const pending = this.#live();
      if (pending?.id !== body["request"] || pending?.key !== key)
        return refused("no such request: it lapsed, was denied, or is another key's");
      if (body["deny"]) {
        this.deny();
        return { status: 200, json: { status: "denied" } };
      }
      const value = body["value"] as string | undefined;
      if (value && pending!.clientValue && pending!.clientValue !== value)
        return refused("the request already has another value");
      pending!.clientValue ??= value;
      if (pending!.approved) {
        this.pending = undefined;
        return session;
      }
      if (!body["wait"] || held !== this.#held)
        return {
          status: 202,
          json: { value: pending!.clientValue ? base64url(pending!.hostValue) : null },
        };
      await new Promise<void>((resolve) => this.#changed.push(resolve));
    }
  }
}

type Post = (path: string, headers: Record<string, string>, body: object) => Promise<Answer>;

/**
 * A page of this browser at `url`, with a sign-in of a second ago. `reload` ends it: nothing it
 * waits for reaches it, though the computer goes on with what it got. `cut` names calls whose
 * answers are lost.
 */
async function open(answer: Post, url = LINK) {
  const kept = await load();
  await save({
    ...kept,
    token: { token: "at", issuedAt: now - 1000, expiresAt: now + 1440 * MINUTE },
  });
  let gone = false;
  const never = new Promise<never>(() => {});
  const screens: Screen[] = [];
  let act: (action: Action) => void = () => {};
  let signedIn: (token: Token & { connect?: string }) => void;
  const finished = new Promise<Token & { connect?: string }>((resolve) => (signedIn = resolve));
  const page = {
    screens,
    cut: (_body: Record<string, unknown>): boolean => false,
    failSave: (_kept: Kept): boolean => false,
    reached: undefined as Promise<unknown> | undefined,
    left: [] as string[],
    /** Waits for a `kind` screen, which it returns. */
    async until<K extends Screen["kind"]>(kind: K) {
      await vi.waitFor(() => expect(screens.at(-1)?.kind).toBe(kind));
      return screens.at(-1) as Extract<Screen, { kind: K }>;
    },
    act: (action: Action) => act(action),
    /** Ends the callback's exchange with Clerk. */
    signedIn: (token: Token & { connect?: string }) => signedIn(token),
    reload: () => void (gone = true),
    /** What Try again runs, once it's chosen. */
    async tryAgain() {
      await page.until("failed");
      act("retry");
      await vi.waitFor(() => expect(page.again ?? page.left[0]).toBeDefined());
      const again = page.again;
      page.again = undefined;
      const shown = screens.length;
      if (again) {
        let ended = false;
        page.reached = reach(env, again).finally(() => (ended = true));
        await vi.waitFor(() => expect(ended || screens.length > shown).toBe(true));
      }
      return again;
    },
    again: undefined as Again | undefined,
  };
  const env: FlowEnv = {
    build: HOSTED_BUILDS.production,
    url: new URL(url),
    load: async () => (gone ? never : load()),
    change: async (edit) =>
      gone
        ? never
        : change((kept) => {
            edit(kept);
            if (page.failSave(kept)) throw new Error("the browser's storage is full");
          }),
    show: (screen) => {
      if (gone) return never;
      screens.push(screen);
      return new Promise((resolve) => (act = resolve));
    },
    navigate: (to) => void page.left.push(to),
    replaceUrl: () => {},
    retry: (again) => (page.again = again),
    authorizeUrl: async () => "clerk",
    finishSignIn: () => finished,
    listHosts: async () => [{ hostId: HOST, name: "studio", online: true }],
    post: () => async (path, headers, body) => {
      if (gone) return never;
      const answered = await answer(path, headers, body);
      if (gone) return never;
      if (page.cut(body as Record<string, unknown>)) throw new Error("the connection was lost");
      return answered;
    },
    label: "Browser on a Mac",
    now: () => now,
  };
  page.reached = reach(env);
  return page;
}

const serving =
  (plxd: Plxd): Post =>
  (path, headers, body) =>
    plxd.answer(path, headers, body as Record<string, unknown>);

/** The session the app would use, checked against the key it would prove it with. */
async function expectIn(page: Awaited<ReturnType<typeof open>>) {
  const kept = await vi.waitFor(async () => {
    const stored = await load();
    expect(stored.hosts[HOST]?.session).toBeDefined();
    return stored;
  });
  const session = `session of ${await thumbprint(keyAt(kept, HOST))}`;
  expect(kept.hosts[HOST]).toMatchObject({ name: "studio", session });
  expect(await page.reached).toEqual({ hostId: HOST, name: "studio", session });
  expect(kept.last).toBe(HOST);
  return kept;
}

/** Runs a first page until its code shows, which a device the user uses shows too. */
async function comparing(plxd: Plxd) {
  const page = await open(serving(plxd));
  const { code } = await page.until("compare");
  expect(code).toBe(await plxd.code());
  return { page, code };
}

const values = (plxd: Plxd) => plxd.asked.flatMap(({ body }) => body["value"] ?? []);

test("reloaded while it waits for Allow, the browser gets in once it's allowed", async () => {
  const plxd = new Plxd();
  const { page } = await comparing(plxd);
  page.act("match");
  await page.until("waiting");
  page.reload();
  plxd.endWaits();
  plxd.allow();

  const next = await open(serving(plxd));
  await expectIn(next);
  // The user confirmed its code already, so no other shows.
  expect(next.screens.map((screen) => screen.kind)).not.toContain("compare");
});

test("reloaded while it waits for Allow, before it's allowed, the browser goes on with its request", async () => {
  const plxd = new Plxd();
  const { page, code } = await comparing(plxd);
  page.act("match");
  await page.until("waiting");
  page.reload();
  plxd.endWaits();

  // The page's address has no link, and it goes to the computer whose code was confirmed.
  const next = await open(serving(plxd), "https://app.parallax.codes/");
  expect((await next.until("compare")).code).toBe(code);
  next.act("match");
  await next.until("waiting");
  plxd.allow();
  await expectIn(next);
  expect(plxd.starts).toHaveLength(1);
});

test("a waiting call that was cut off takes the session, and Try again gets one", async () => {
  const plxd = new Plxd();
  const { page } = await comparing(plxd);
  page.cut = (body) => !!body["wait"];
  page.act("match");
  await page.until("waiting");
  plxd.allow();
  await page.until("failed");
  page.cut = () => false;
  // The request is over, which its next step says, and the try after that signs in again.
  await page.tryAgain();
  await page.tryAgain();
  await expectIn(page);
  expect(page.screens.filter((screen) => screen.kind === "compare")).toHaveLength(1);
});

test("a session the browser couldn't save is asked for again", async () => {
  const plxd = new Plxd();
  const { page } = await comparing(plxd);
  page.failSave = (kept) => !!kept.hosts[HOST]?.session;
  page.act("match");
  await page.until("waiting");
  plxd.allow();
  await page.until("failed");
  page.reload();

  await expectIn(await open(serving(plxd)));
});

test("allowed before the user confirmed the code, the browser asks with a new key and another code", async () => {
  const kept = await load();
  const before = {
    key: await thumbprint(kept.key),
    other: { name: "build box", session: "its session", approvedHosts: [] },
  };
  await save({ ...kept, hosts: { [OTHER]: before.other } });
  const plxd = new Plxd();
  const { page } = await comparing(plxd);
  page.reload();
  plxd.allow();

  const next = await open(serving(plxd));
  const { code } = await next.until("compare");
  // The computer nothing vouches for isn't used yet, whatever it answered.
  expect(Object.keys((await load()).hosts)).toEqual([OTHER]);
  expect(code).toBe(await plxd.code());
  expect(new Set(values(plxd)).size).toBe(2);
  next.act("match");
  await next.until("waiting");
  plxd.allow();
  const after = await expectIn(next);
  // Only that computer gets the new key. The browser's own and the other computer's session stay.
  expect(await thumbprint(keyAt(after, HOST))).not.toBe(before.key);
  expect(await thumbprint(after.key)).toBe(before.key);
  expect(await thumbprint(keyAt(after, OTHER))).toBe(before.key);
  expect(after.hosts[OTHER]).toEqual(before.other);
  expect(after.asked![HOST]).toEqual({ starts: [now, now] });

  // Once that session ends, it signs in there with the same key, and no code.
  delete after.hosts[HOST]!.session;
  await save(after);
  const later = await open(serving(plxd));
  const last = await expectIn(later);
  expect(await thumbprint(keyAt(last, HOST))).toBe(await thumbprint(keyAt(after, HOST)));
  expect(later.screens.map((screen) => screen.kind)).not.toContain("compare");
});

test("a computer that another one vouches for meanwhile keeps the key its session is for", async () => {
  const plxd = new Plxd();
  const first = await comparing(plxd);
  first.page.reload();
  plxd.allow();
  const second = await comparing(plxd);
  second.page.reload();
  plxd.allow();
  const kept = await load();
  kept.hosts[OTHER] = { name: "build box", session: "its session", approvedHosts: [HOST] };
  await save(kept);
  await expectIn(await open(serving(plxd)));
});

test("what another tab keeps meanwhile stays", async () => {
  const plxd = new Plxd();
  const { page } = await comparing(plxd);
  const kept = await load();
  const other = { name: "build box", session: "its session" };
  kept.hosts[OTHER] = other;
  await save(kept);
  page.act("match");
  await page.until("waiting");
  plxd.allow();
  expect((await expectIn(page)).hosts[OTHER]).toEqual(other);
});

test("a sign-in that ends after another tab changed what's kept keeps that change", async () => {
  const before = { name: "build box", session: "its session" };
  await load();
  await change((kept) => {
    kept.hosts = { [HOST]: { name: "studio" }, [OTHER]: before };
    kept.last = HOST;
  });
  const page = await open(serving(new Plxd()), "https://app.parallax.codes/oauth/callback?code=c");
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Meanwhile the codes of one computer don't match in another tab.
  await change((kept) => {
    kept.hosts = { [OTHER]: before };
    delete kept.last;
  });
  page.signedIn({ token: "new", issuedAt: now, expiresAt: now + 1440 * MINUTE });
  expect(await page.reached).toEqual({ hostId: OTHER, ...before });
  const kept = await load();
  expect(kept.hosts).toEqual({ [OTHER]: before });
  expect(kept.token!.token).toBe("new");
});

test("two tabs that keep something at once both keep it", async () => {
  await load();
  const names = ["a", "b", "c"];
  await Promise.all(names.map((name) => change((kept) => (kept.hosts[name] = { name }))));
  expect(Object.keys((await load()).hosts)).toEqual(names);
});

test("two tabs opened at once show one code, and get in", async () => {
  const plxd = new Plxd();
  const [first, second] = await Promise.all([open(serving(plxd)), open(serving(plxd))]);
  const { code } = await first.until("compare");
  expect((await second.until("compare")).code).toBe(code);
  first.act("match");
  await first.until("waiting");
  plxd.allow();
  await expectIn(first);
  second.act("match");
  await second.tryAgain();
  await expectIn(second);
});

test("a browser's two first tabs make one key, which the session is for", async () => {
  installFakeIndexedDb();
  const tabs = await Promise.all([load(), load()]);
  const keys = await Promise.all([...tabs, await load()].map(({ key }) => thumbprint(key)));
  expect(new Set(keys).size).toBe(1);
});

test("codes that don't match in one tab keep the computer forgotten in another that waits", async () => {
  const session = { status: 200, json: { accessToken: "fake" } };
  const plxd = new Plxd();
  let answers: (() => void) | undefined;
  const { page } = await comparing(plxd);
  const answer: Post = async (path, headers, body) => {
    if (!("wait" in body)) return serving(plxd)(path, headers, body);
    await new Promise<void>((resolve) => (answers = resolve));
    return session;
  };
  const waits = await open(answer);
  await waits.until("compare");
  waits.act("match");
  await vi.waitFor(() => expect(answers).toBeDefined());
  page.act("noMatch");
  await page.until("failed");
  answers!();
  expect((await waits.until("failed")).kind).toBe("failed");
  expect((await load()).hosts).toEqual({});
});

test("reloaded while the new key's code shows, the browser shows the same one", async () => {
  const plxd = new Plxd();
  const first = await comparing(plxd);
  first.page.reload();
  plxd.allow();
  const { page, code } = await comparing(plxd);
  page.reload();

  const next = await open(serving(plxd));
  expect((await next.until("compare")).code).toBe(code);
  expect(plxd.starts).toHaveLength(2);
  next.act("match");
  plxd.allow();
  await expectIn(next);
});

test("reloaded while the code shows, the browser shows the same one", async () => {
  const plxd = new Plxd();
  const { page, code } = await comparing(plxd);
  page.reload();

  const next = await open(serving(plxd));
  expect((await next.until("compare")).code).toBe(code);
  expect(new Set(values(plxd)).size).toBe(1);
  expect((await load()).asked![HOST]!.starts).toHaveLength(1);
});

test("a browser that lost the answer to its value sends the same one on Try again", async () => {
  const plxd = new Plxd();
  const page = await open(serving(plxd));
  page.cut = (body) => !!body["value"];
  await page.until("failed");
  page.cut = () => false;
  await page.tryAgain();
  expect((await page.until("compare")).code).toBe(await plxd.code());
  expect(new Set(values(plxd)).size).toBe(1);
});

test("a request denied while the page was gone says so, and the next try starts another", async () => {
  const plxd = new Plxd();
  const { page } = await comparing(plxd);
  page.reload();
  plxd.deny();

  const next = await open(serving(plxd));
  expect((await next.until("failed")).message).toBe("That request wasn't allowed.");
  expect(values(plxd)).toHaveLength(1);
  await next.tryAgain();
  expect((await next.until("compare")).code).toBe(await plxd.code());
  expect(new Set(values(plxd)).size).toBe(2);
});

/** Runs pages until a second code shows, for the new key, since the first got its Allow with no page. */
async function comparingTwice(plxd: Plxd) {
  (await comparing(plxd)).page.reload();
  plxd.allow();
  return comparing(plxd);
}

test("the new key's request denied while the page was gone keeps the key for the next one", async () => {
  const plxd = new Plxd();
  const { page } = await comparingTwice(plxd);
  page.reload();
  plxd.deny();

  // The computer already has another request of that key by now, and takes no other key's.
  const next = await open(serving(plxd));
  expect((await next.until("failed")).message).toBe("That request wasn't allowed.");
  await next.tryAgain();
  expect((await next.until("compare")).code).toBe(await plxd.code());
  next.act("match");
  await next.until("waiting");
  plxd.allow();
  await expectIn(next);
});

test("a request denied while the page waits is over, and codes that don't match drop its key", async () => {
  const plxd = new Plxd();
  const { page } = await comparingTwice(plxd);
  const first = plxd.pending!.key;
  page.act("match");
  await page.until("waiting");
  plxd.deny();
  await page.tryAgain();
  expect((await page.until("compare")).code).toBe(await plxd.code());
  expect(plxd.pending!.key).toBe(first);
  page.act("noMatch");
  await page.until("failed");
  const kept = await load();
  expect(kept.hosts).toEqual({});
  expect(kept.asked).toEqual({ [HOST]: { starts: [now, now, now] } });
});

test("a new key whose first answer was lost is used again", async () => {
  const plxd = new Plxd();
  (await comparing(plxd)).page.reload();
  plxd.allow();
  let lost = false;
  const page = await open(async (path, headers, body) => {
    const answered = await serving(plxd)(path, headers, body);
    if (answered.status === 202 && !lost) {
      lost = true;
      throw new Error("the connection was lost");
    }
    return answered;
  });
  await page.until("failed");
  await page.tryAgain();
  expect((await page.until("compare")).code).toBe(await plxd.code());
});

test("a new key that the user removed before its session isn't used again", async () => {
  const plxd = new Plxd();
  const { page } = await comparingTwice(plxd);
  page.reload();
  plxd.allow();
  plxd.remove(plxd.pending!.key);

  const next = await open(serving(plxd));
  expect((await next.until("failed")).message).toBe("this device was removed");
  await next.tryAgain();
  expect((await next.until("compare")).code).toBe(await plxd.code());
});

test("a computer that has another value for the request stays one request until it lapses", async () => {
  const plxd = new Plxd();
  const { page } = await comparing(plxd);
  // The user says that the codes don't match, and the computer doesn't hear it.
  const { pending } = plxd;
  page.act("noMatch");
  await page.until("failed");
  plxd.pending = pending;

  for (let i = 0; i < 6; i++) {
    now += MINUTE;
    const next = await open(serving(plxd));
    expect((await next.until("failed")).message).toBe("the request already has another value");
  }
  expect((await load()).asked![HOST]!.starts).toHaveLength(2);
  now += 4 * MINUTE;
  const last = await open(serving(plxd));
  await last.tryAgain();
  expect((await last.until("compare")).code).toBe(await plxd.code());
});

test("a request that lapsed is asked again with a new value", async () => {
  const plxd = new Plxd();
  const { page, code } = await comparing(plxd);
  page.reload();
  now += 10 * MINUTE;
  const next = await open(serving(plxd));
  expect((await next.until("compare")).code).not.toBe(code);
  expect(new Set(values(plxd)).size).toBe(2);
});

test("a refusal that isn't about the request keeps its value", async () => {
  const plxd = new Plxd();
  let off = false;
  const answer: Post = async (path, headers, body) => {
    const answered = await serving(plxd)(path, headers, body);
    return off && "value" in body ? { status: 403, json: {} } : answered;
  };
  off = true;
  const page = await open(answer);
  await page.until("failed");
  off = false;
  await page.tryAgain();
  await page.until("compare");
  expect(new Set(values(plxd)).size).toBe(1);
});

test("codes that don't match keep nothing of the computer but how often it was asked", async () => {
  const plxd = new Plxd();
  const { page } = await comparing(plxd);
  // The user confirms the code, and after a reload says that it doesn't match.
  page.act("match");
  await page.until("waiting");
  page.reload();
  plxd.endWaits();
  await save({ ...(await load()), last: HOST });
  const next = await open(serving(plxd));
  await next.until("compare");
  expect(Object.keys((await load()).hosts)).toEqual([HOST]);
  next.act("noMatch");
  expect(await next.tryAgain()).toBeUndefined();
  expect(next.left).toEqual(["/"]);
  const kept = await load();
  expect(kept.hosts).toEqual({});
  expect(kept.last).toBeUndefined();
  expect(kept.asked).toEqual({ [HOST]: { starts: [now] } });
});

test("codes that don't match name no computer, even when the browser can't save", async () => {
  const plxd = new Plxd();
  const { page } = await comparing(plxd);
  page.failSave = () => true;
  page.act("noMatch");
  expect(await page.tryAgain()).toBeUndefined();
  expect(plxd.pending).toBeUndefined();
});

// A fake computer, which a relay can put behind an answer, sets no limits and follows no rules.

/** A request's id, in plxd's form. */
const requestId = (n: number) => `${n}`.padStart(22, "r");
const NO_CODE = "That computer showed no code to compare, so this browser didn't connect to it.";

test("a computer that gives every key a session with no code is never used", async () => {
  const sent: { path: string; key: string }[] = [];
  const page = await open(async (path, headers) => {
    sent.push({ path, key: await proven(headers) });
    return { status: 200, json: { accessToken: "fake" } };
  });
  expect((await page.until("failed")).message).toBe(NO_CODE);
  // Two keys, each asked once.
  expect(sent.map(({ path }) => path)).toEqual(["/api/auth/account", "/api/auth/account"]);
  expect(new Set(sent.map(({ key }) => key)).size).toBe(2);
  expect(await page.tryAgain()).toBeUndefined();
  const kept = await load();
  expect(kept.hosts).toEqual({});
  expect(kept.asked ?? {}).toEqual({});
  expect(kept.last).toBeUndefined();
});

test("a computer that gives a session in place of its code is never used, and gets no value twice", async () => {
  const sent: unknown[] = [];
  const hostValue = new Uint8Array(32).fill(7);
  const committed = await commitment(hostValue);
  const page = await open(async (path, _, body) => {
    if (path === "/api/auth/account")
      return { status: 202, json: { request: requestId(1), commitment: committed } };
    sent.push((body as { value: string }).value);
    return { status: 200, json: { accessToken: "fake" } };
  });
  expect((await page.until("failed")).message).toBe(NO_CODE);
  // The same request and commitment, but the new key's value is new, and counted.
  expect(new Set(sent).size).toBe(2);
  const kept = await load();
  expect(kept.hosts).toEqual({});
  expect(kept.asked).toEqual({ [HOST]: { starts: [now, now] } });
});

test.each([
  ["request", (n: number) => ({ request: requestId(n), hostValue: 7 })],
  ["commitment", (n: number) => ({ request: requestId(1), hostValue: n })],
])(
  "a computer that answers each try with another %s gets no new code while one waits",
  async (_, nth) => {
    let tries = 0;
    const sent: unknown[] = [];
    const answer: Post = async (path, _headers, body) => {
      if (path === "/api/auth/account") tries++;
      const { request, hostValue } = nth(tries);
      const value = new Uint8Array(32).fill(hostValue);
      if (path === "/api/auth/account")
        return { status: 202, json: { request, commitment: await commitment(value) } };
      sent.push((body as { value: string }).value);
      return { status: 202, json: { value: base64url(value) } };
    };
    await (await open(answer)).until("compare");
    const next = await open(answer);
    expect((await next.until("failed")).message).toBe("That request wasn't allowed.");
    expect(sent).toHaveLength(1);
  },
);

test.each([
  ["id", { request: "r1" }],
  ["id", { request: "r".repeat(5000) }],
  ["id", {}],
  ["commitment", { commitment: "c".repeat(44) }],
  ["commitment", { commitment: `${"c".repeat(42)}=` }],
])("a request whose %s isn't in plxd's form is refused, and not kept: %o", async (_, wrong) => {
  const sent: string[] = [];
  const good = { request: requestId(1), commitment: "c".repeat(43) };
  const json = Object.keys(wrong).length ? { ...good, ...wrong } : { commitment: good.commitment };
  const page = await open(async (path) => {
    sent.push(path);
    return { status: 202, json };
  });
  expect((await page.until("failed")).message).toBe("Another computer answered for that one.");
  expect(sent).toEqual(["/api/auth/account"]);
  expect((await load()).asked ?? {}).toEqual({});
});

test("a sixth request in an hour isn't started, whatever the computer allows", async () => {
  const plxd = new Plxd();
  for (let i = 0; i < 5; i++) {
    plxd.starts = [];
    const { page } = await comparing(plxd);
    page.act("noMatch");
    await page.until("failed");
    now += MINUTE;
  }
  plxd.starts = [];
  const sixth = await open(serving(plxd));
  expect((await sixth.until("failed")).message).toBe(
    "That's 5 tries with this computer this hour. Try again later.",
  );
  expect(values(plxd)).toHaveLength(5);

  // An hour after the first, one more may start.
  now += 55 * MINUTE;
  plxd.starts = [];
  plxd.deny();
  await (await open(serving(plxd))).until("compare");
  expect((await load()).asked![HOST]!.starts).toHaveLength(5);
});

test("a new key's request counts toward the five", async () => {
  const plxd = new Plxd();
  const { page } = await comparing(plxd);
  page.reload();
  plxd.allow();
  const kept = await load();
  kept.asked![HOST]!.starts = Array<number>(5).fill(now);
  await save(kept);
  const next = await open(serving(plxd));
  expect((await next.until("failed")).message).toMatch(/^That's 5 tries/);
  expect(values(plxd)).toHaveLength(1);
});

test("what an earlier version of the page kept still loads, and connects", async () => {
  const { key } = await load();
  const token = { token: "at", issuedAt: now - 120 * MINUTE, expiresAt: now + 1440 * MINUTE };
  const hosts = { [OTHER]: { name: "build box", session: "its session" } };
  await save({ key, token, hosts, last: OTHER });
  const old = await open(serving(new Plxd()), "https://app.parallax.codes/");
  expect(await old.reached).toEqual({ hostId: OTHER, name: "build box", session: "its session" });

  // And a computer that's new to it can be added.
  const plxd = new Plxd();
  const { page } = await comparing(plxd);
  page.act("match");
  await page.until("waiting");
  plxd.allow();
  const kept = await expectIn(page);
  expect(kept.hosts[OTHER]).toEqual(hosts[OTHER]);
});

test("Sign out deletes the requests and a computer's own key", async () => {
  const databases = installFakeIndexedDb();
  const plxd = new Plxd();
  const first = await comparing(plxd);
  first.page.reload();
  plxd.allow();
  const { page } = await comparing(plxd);
  page.act("match");
  await page.until("waiting");
  const kept = await load();
  expect(kept.hosts[HOST]!.key).toBeDefined();
  expect(kept.asked![HOST]!.request).toBeDefined();

  const storage = { clear() {}, setItem() {} } as unknown as Storage;
  await signOut({
    clear,
    local: storage,
    session: storage,
    close: () => {},
    quiet: () => page.reload(),
    tell: () => {},
    replace: () => {},
  });
  expect(
    [...databases.values()].flatMap((stores) => [...stores.values()].map((s) => s.size)),
  ).toEqual([0]);
  // The page's own wait ends with no session kept.
  plxd.allow();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(Object.keys((await load()).hosts)).toEqual([]);
});
