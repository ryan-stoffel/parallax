import { expect, test } from "vite-plus/test";

import { base64url, newDpopKey, thumbprint } from "./crypto";
import { installFakeIndexedDb } from "./fakeIndexedDb";
import {
  deriveKeys,
  dropExpired,
  guestTicket,
  GuestRefused,
  keepLink,
  keptLink,
  LIFETIME_MS,
  parseFragment,
  PATIENCE_MS,
  signIn,
  type TicketAnswer,
} from "./guestLink";

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

// What plxd's own `derive` (daemon/src/server/remote/guest.rs) outputs, its source run unchanged,
// for two public inputs: 32 bytes of 7, and the bytes 0 to 31. Test vectors, not credentials: the
// first relay output is also the one plxd's own test pins.
const PLXD_OUTPUTS = [
  {
    input: () => new Uint8Array(32).fill(7),
    relay: "59f3b2e085f02b97ccf4660f389658d0eaf136baaf17a572418345a52707d8d9",
    host: "7fd3949c7673a6a7e46f4bf58137cc1515c37b6a72b7faa894e12cd4f018281f",
  },
  {
    input: () => Uint8Array.from({ length: 32 }, (_, i) => i),
    relay: "aa6ffd2c97ad6da4313098d1515a833c84fe4de48d7d43ce038a1b46e47fc6fb",
    host: "d34cd7b5bb3bb8ae38f967140ee4b76401fe258509a11336b8d5b4bf35b59247",
  },
];

test("the link derives the relay pass and host key plxd derives", async () => {
  for (const { input, relay, host } of PLXD_OUTPUTS) {
    const derived = await deriveKeys(input());
    expect(hex(derived.pass)).toBe(relay);
    expect(hex(derived.hostKey)).toBe(host);
  }
});

const HOST = "H".repeat(43);
const LINK = "L".repeat(22);
const SEVENS = base64url(new Uint8Array(32).fill(7));

test("a fragment names a host, a link, and a 32-byte secret, or nothing", () => {
  const link = parseFragment(`#${HOST}.${LINK}.${SEVENS}`);
  expect(link).toMatchObject({ hostId: HOST, linkId: LINK });
  expect(hex(link!.secret)).toBe("07".repeat(32));
  for (const bad of [
    "",
    "#connect=" + HOST,
    `#${HOST}.${LINK}`,
    `#${HOST}.${LINK}.${SEVENS}.extra`,
    `#${HOST.slice(1)}.${LINK}.${SEVENS}`,
    `#${HOST}.${LINK}x.${SEVENS}`,
    `#${HOST}.${LINK}.${SEVENS.slice(1)}`,
    `#${HOST}.${LINK}.${SEVENS.slice(0, -1)}+`,
  ])
    expect(parseFragment(bad), bad).toBeUndefined();
});

/** A clock that `wait` moves, and the relay's answers in order. */
function relay(answers: TicketAnswer[]) {
  let now = 0;
  const waits: number[] = [];
  const asked = () => answers.shift()!;
  return {
    asked,
    waits,
    get: () =>
      guestTicket(
        async () => asked(),
        async (ms) => (waits.push(ms), (now += ms)),
        () => now,
      ),
  };
}

const problem = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => (error instanceof GuestRefused ? error.problem : error),
  );

test("a 401 is tried again for about 30 seconds, as during plxd's reconnect, then means ended", async () => {
  const back = relay([{ status: 401 }, { status: 401 }, { status: 200, ticket: "t1" }]);
  expect(await back.get()).toBe("t1");
  expect(back.waits).toEqual([2000, 4000]);

  const gone = relay(Array.from({ length: 10 }, () => ({ status: 401 })));
  expect(await problem(gone.get())).toEqual({ kind: "ended" });
  expect(gone.waits).toEqual([2000, 4000, 8000, 16000]);
  expect(gone.waits.reduce((a, b) => a + b)).toBeLessThanOrEqual(PATIENCE_MS);
});

test("a 429 or 503 waits out a short retry-after, and says a long one or none", async () => {
  const short = relay([
    { status: 429, retryAfter: 5 },
    { status: 200, ticket: "t2" },
  ]);
  expect(await short.get()).toBe("t2");
  expect(short.waits).toEqual([5000]);

  const long = relay([{ status: 429, error: "rate_limited", retryAfter: 60 }]);
  expect(await problem(long.get())).toEqual({
    kind: "busy",
    error: "rate_limited",
    retryAfter: 60,
  });
  expect(await problem(relay([{ status: 429, error: "daily_limit" }]).get())).toEqual({
    kind: "busy",
    error: "daily_limit",
  });
  expect(await problem(relay([{ status: 503, error: "host_offline" }]).get())).toEqual({
    kind: "offline",
  });
  expect(await problem(relay([{ status: 404 }]).get())).toEqual({ kind: "failed" });
});

test("sign-in sends the host key and a proof with no token, and words plxd's refusals", async () => {
  const key = await newDpopKey();
  const hostKey = new Uint8Array(32).fill(9);
  const sent: { path: string; headers: Record<string, string>; body: object }[] = [];
  const answering =
    (status: number, json: Record<string, unknown>) =>
    async (path: string, headers: Record<string, string>, body: object) => (
      sent.push({ path, headers, body }),
      { status, json }
    );

  const signed = await signIn(
    answering(200, { threadId: "th", expiresAt: "2026-12-01T00:00:00Z", canSuggest: true }),
    key,
    HOST,
    hostKey,
  );
  expect(signed).toEqual({ threadId: "th", expiresAt: "2026-12-01T00:00:00Z", canSuggest: true });
  expect(sent[0]!.path).toBe("/api/auth/guest");
  expect(sent[0]!.body).toEqual({ hostKey: base64url(hostKey) });
  const [, claims] = sent[0]!.headers["DPoP"]!.split(".");
  const decoded = JSON.parse(atob(claims!.replaceAll("-", "+").replaceAll("_", "/")));
  expect(decoded).toMatchObject({ htm: "POST", htu: `https://${HOST}.relay/api/auth/guest` });
  expect(decoded.ath).toBeUndefined();

  // What files a message may have, from a plxd that takes them, on a link that takes messages.
  const canAttach = { files: 4, bytes: 10, types: ["png"] };
  const takes = async (canSuggest: boolean) => {
    const said = { threadId: "th", expiresAt: "2026-12-01T00:00:00Z", canSuggest, canAttach };
    return (await signIn(answering(200, said), key, HOST, hostKey)).canAttach;
  };
  expect(await takes(true)).toEqual(canAttach);
  expect(await takes(false)).toBeUndefined();

  const refused = (status: number) => problem(signIn(answering(status, {}), key, HOST, hostKey));
  expect(await refused(403)).toEqual({ kind: "elsewhere" });
  expect(await refused(401)).toEqual({ kind: "ended" });
  expect(await refused(404)).toEqual({ kind: "failed" });
});

const NOW = Date.parse("2026-12-09T12:00:00Z");
const at = (ms: number) => new Date(ms).toISOString();

test("a link's key is kept until the link expires, then deleted", async () => {
  const links = () => installed.get("parallax-guest")!.get("links")!;
  const installed = installFakeIndexedDb();
  const first = await keptLink("link", NOW);
  // Until plxd says when the link ends, no later than a link can last.
  expect(first.expiresAt).toBe(at(NOW + LIFETIME_MS));
  await keepLink("link", { key: first.key, expiresAt: at(NOW + 60_000) });

  const { key } = await keptLink("link", NOW + 59_000);
  expect(await thumbprint(key)).toBe(await thumbprint(first.key));
  await expect(keptLink("link", NOW + 60_000)).rejects.toEqual(
    new GuestRefused({ kind: "expired" }),
  );
  expect(links().size).toBe(0);
});

test("opening a link deletes other links' expired keys and keeps live ones", async () => {
  const installed = installFakeIndexedDb();
  const key = await newDpopKey();
  await keepLink("expired", { key, expiresAt: at(NOW - 1) });
  await keepLink("live", { key, expiresAt: at(NOW + 1) });
  // Kept before links had an expiry here, so it never signed in.
  await keepLink("unbound", { key } as Parameters<typeof keepLink>[1]);

  await keptLink("opened", NOW);

  expect(new Set(installed.get("parallax-guest")!.get("links")!.keys())).toEqual(
    new Set(["live", "opened"]),
  );
});

test("a link that never signed in loses its key a day after it was made", async () => {
  const installed = installFakeIndexedDb();
  await keptLink("link", NOW);
  expect(await dropExpired(NOW + LIFETIME_MS - 1)).toEqual([]);
  expect(await dropExpired(NOW + LIFETIME_MS)).toEqual(["link"]);
  expect(installed.get("parallax-guest")!.get("links")!.size).toBe(0);
});
