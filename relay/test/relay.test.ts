import { SELF } from "cloudflare:test";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

import { KeysUnavailable } from "@parallax/clerk-verify";

import { accountOf, DEVELOPMENT, sharedJwks, verifySession } from "../src/clerk";
import { sha256 } from "../src/crypto";
import {
  CONTROL_MINTED,
  hookKey,
  HostRelay,
  JOIN_MINTED,
  LIMITS,
  MAX_DAILY_BYTES,
  MAX_HOOK_BYTES,
  MAX_REMOVAL,
  MAX_MINTED,
  MAX_STREAMS,
  MINTED_HEADER,
  NEAR_CAP,
  PROOF_HEADER,
  WATCH,
  WATCH_HEADER,
} from "../src/host";
import worker, { type Env, network } from "../src/index";
import { logged } from "../src/log";
import { EARLY_BYTES, EARLY_FRAMES, MIN_FRAME_BYTES, REPORT_BYTES, StreamRelay } from "../src/stream";
import { apnsPayload, fcmMessage, MAX_SEALED, sendApns, sendFcm } from "../src/push";
import { MAX_HOSTS, UserAccount, USER_LIMITS } from "../src/user";
import {
  BASE,
  call,
  connectHost,
  hostProof,
  hostSocket,
  hookFrame,
  type Host,
  newHost,
  opened,
  peerHeader,
  register,
  session,
  type Socket,
  socket,
  testEnv,
} from "./helpers";

/** The relay's account for `user` of this test's Clerk instance. */
const account = (user: string) => accountOf("https://clerk.test", user);

/** A registered, connected host for `user`, a new one by default, and that user's token. */
async function online(user = `user_${crypto.randomUUID()}`) {
  const host = await newHost();
  const token = await session(user);
  expect((await register(host, token)).status).toBe(200);
  const { control } = await connectHost(host);
  expect(JSON.parse((await control.next()) as string)).toEqual({ t: "ready", check: true });
  return { host, token, control };
}

type Open = { t: string; stream: string; token: string; spare?: boolean };

/** A client's stream to `host`, opened with a ticket as clients before 0091 do, not yet joined. */
async function stream(host: Host, token: string, control: Socket) {
  const ticket = await call(`/v1/hosts/${host.id}/tickets`, { method: "POST", token });
  expect(ticket.status).toBe(200);
  const { ticket: value } = (await ticket.json()) as { ticket: string };
  const client = opened(await socket(`/v1/hosts/${host.id}/connect?ticket=${value}`));
  const open = JSON.parse((await control.next()) as string) as Open;
  expect(open.t).toBe("open");
  return { client, open, ticket: value };
}

/** A client's stream opened with its Clerk token in the header (0091): the socket or refusal. */
function connect(host: Host, token: string) {
  return socket(`/v1/hosts/${host.id}/connect`, { authorization: `Bearer ${token}` });
}

/** plxd's side of the stream `open` announced. */
function join(host: Host, open: Open) {
  return socket(`/v1/hosts/${host.id}/streams/${open.stream}?token=${open.token}`);
}

/** The streams `host`'s object counts as open. */
function openStreams(host: Host) {
  return runInDurableObject(hosts.get(hosts.idFromName(host.id)), async (_: HostRelay, state) =>
    (await state.storage.get<Record<string, { spare?: true }>>("streams")) ?? {},
  );
}

function streamObject(stream: string) {
  return streams.get(streams.idFromString(stream));
}

const hosts = testEnv.HOSTS;
const streams = testEnv.STREAMS;
const users = testEnv.USERS;

describe("sign-in", () => {
  it("takes a session or the desktop app's OAuth token from the configured Clerk, and nothing else", async () => {
    const otherIssuer = await session("user_a", { iss: "https://evil.test" });
    const tampered = (await session("user_a")).replace(/\.[^.]+$/, ".AAAA");
    const otherApp = await session("user_a", { sid: undefined, client_id: "someone_else" });
    for (const token of [otherIssuer, tampered, otherApp]) {
      expect((await call("/v1/hosts", { token })).status).toBe(401);
    }
    expect((await call("/v1/hosts")).status).toBe(401);
    expect((await call("/v1/hosts", { token: await session("user_a") })).status).toBe(200);
    const desktop = await session("user_a", { sid: undefined, client_id: "mp9Q72aAbB0LC83O" });
    expect((await call("/v1/hosts", { token: desktop })).status).toBe(200);
  });

  it("says how long reading the JWKS took only when a token's check had to read it", async () => {
    const issuer = `https://clerk-${crypto.randomUUID()}.test`;
    const env = { ...testEnv, CLERK_ISSUER: issuer } as Env;
    const reads: number[] = [];
    const check = async () => verifySession(env, await session("user_keys", { iss: issuer }), (ms) => reads.push(ms));
    expect(await check()).toBe(accountOf(issuer, "user_keys"));
    expect(reads).toHaveLength(1);
    expect(reads[0]).toBeGreaterThanOrEqual(0);
    // The isolate keeps the keys, so the next check reads nothing.
    expect(await check()).toBe(accountOf(issuer, "user_keys"));
    expect(reads).toHaveLength(1);
  });

  describe("the data center's shared JWKS (PLX-1505)", () => {
    /** Clerk's JWKS endpoint, stubbed: what it answers, and the requests it got. */
    function clerk(answer: () => Response) {
      const urls: string[] = [];
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        urls.push(String(input instanceof Request ? input.url : input));
        return answer();
      });
      return { urls, restore: () => spy.mockRestore() };
    }
    const keysUrl = () => `https://keys-${crypto.randomUUID()}.test/jwks`;

    it("serves a stored copy without a fetch or a jwks time, for an hour at most", async () => {
      const url = keysUrl();
      const stub = clerk(() => new Response(testEnv.CLERK_JWKS, { headers: { "cache-control": "public, max-age=14400" } }));
      const reads: number[] = [];
      try {
        const first = await sharedJwks(url, false, (ms) => reads.push(ms));
        expect(first.headers.get("cache-control")).toBe("public, max-age=3600");
        expect(first.headers.has("age")).toBe(false);
        const second = await sharedJwks(url, false, (ms) => reads.push(ms));
        expect(await second.text()).toBe(testEnv.CLERK_JWKS);
        expect(second.headers.get("age")).toMatch(/^\d+$/);
        expect(stub.urls).toEqual([url]);
        expect(reads).toHaveLength(1);
      } finally {
        stub.restore();
      }
    });

    it("refetches once past a stored copy that lacks the token's key, and stores what Clerk has now", async () => {
      const issuer = `https://clerk-${crypto.randomUUID()}.test`;
      const url = keysUrl();
      const env = { ...testEnv, CLERK_JWKS: undefined, CLERK_ISSUER: issuer, CLERK_JWKS_URL: url } as Env;
      // Another isolate stored the keys from before a rotation, which lack the test key.
      const old = { keys: [{ ...JSON.parse(testEnv.CLERK_JWKS!).keys[0], kid: "before" }] };
      const headers = { "cache-control": "public, max-age=3600", date: new Date().toUTCString() };
      await caches.default.put(url, Response.json(old, { headers }));
      const stub = clerk(() => new Response(testEnv.CLERK_JWKS));
      const reads: number[] = [];
      try {
        const token = await session("user_rotated", { iss: issuer });
        expect(await verifySession(env, token, (ms) => reads.push(ms))).toBe(accountOf(issuer, "user_rotated"));
        expect(stub.urls).toEqual([url]);
        expect(reads).toHaveLength(1);
        expect(await (await caches.default.match(url))!.text()).toBe(testEnv.CLERK_JWKS);
        // The isolate now holds the fresh keys, so the next check reads nothing.
        expect(await verifySession(env, token, (ms) => reads.push(ms))).toBe(accountOf(issuer, "user_rotated"));
        expect(stub.urls).toHaveLength(1);
      } finally {
        stub.restore();
      }
    });

    it("never stores a 200 that isn't a JWKS with a usable key, and takes it for an outage", async () => {
      for (const body of ["<html>Bad gateway</html>", "{}", '{"keys":[]}']) {
        const issuer = `https://clerk-${crypto.randomUUID()}.test`;
        const url = keysUrl();
        const env = { ...testEnv, CLERK_JWKS: undefined, CLERK_ISSUER: issuer, CLERK_JWKS_URL: url } as Env;
        const stub = clerk(() => new Response(body, { headers: { "cache-control": "public, max-age=14400" } }));
        try {
          const token = await session("user_bad_200", { iss: issuer });
          await expect(verifySession(env, token)).rejects.toBeInstanceOf(KeysUnavailable);
          expect(await caches.default.match(url)).toBeUndefined();
        } finally {
          stub.restore();
        }
      }
    });

    it("never stores an outage, which still throws KeysUnavailable", async () => {
      const issuer = `https://clerk-${crypto.randomUUID()}.test`;
      const url = keysUrl();
      const env = { ...testEnv, CLERK_JWKS: undefined, CLERK_ISSUER: issuer, CLERK_JWKS_URL: url } as Env;
      const stub = clerk(() => new Response(null, { status: 503 }));
      try {
        const token = await session("user_outage", { iss: issuer });
        await expect(verifySession(env, token)).rejects.toBeInstanceOf(KeysUnavailable);
        expect(await caches.default.match(url)).toBeUndefined();
      } finally {
        stub.restore();
      }
    });
  });

  it("takes two Clerk instances at once, each checked against its own JWKS (PLX-1049)", async () => {
    const env = {
      ...testEnv,
      CLERK_JWKS: undefined,
      CLERK_ISSUER: "https://clerk-next.test, https://clerk-old.test",
      CLERK_JWKS_URL: "https://keys.test/next, https://keys.test/old",
      CLERK_CLIENT_IDS: "next_app",
    } as Env;
    // The new instance's keys are served; the old one's JWKS is down.
    const fetched: string[] = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      fetched.push(url);
      if (url === "https://keys.test/next") return new Response(testEnv.CLERK_JWKS);
      throw new TypeError("fetch failed");
    });
    const list = async (claims: Record<string, unknown>) =>
      (
        await worker.fetch(
          new Request(`${BASE}/v1/hosts`, {
            headers: { authorization: `Bearer ${await session("user_two", claims)}` },
          }),
          env,
        )
      ).status;
    try {
      expect(await list({ iss: "https://clerk-next.test" })).toBe(200);
      expect(await list({ iss: "https://clerk-next.test", sid: undefined, client_id: "next_app" })).toBe(200);
      // Each issuer has its own keys: the old one's outage is its own, and a third fetches nothing.
      expect(await list({ iss: "https://clerk-old.test" })).toBe(503);
      expect(await list({ iss: "https://clerk.test" })).toBe(401);
      expect(fetched).toEqual(["https://keys.test/next", "https://keys.test/old"]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("the old sign-in code page", () => {
  // Gone with plx's pasted code (PLX-1630), so no page on the relay can show a desktop sign-in's code.
  it("is not found, with or without a code", async () => {
    for (const path of ["/connect/code", `/connect/code?code=c&state=s`, "/connect/code?error=access_denied"]) {
      const response = await call(path);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not_found" });
    }
  });
});

describe("one host can't impersonate another", () => {
  it("registers only a key the host id names, signed over this user's token", async () => {
    const host = await newHost();
    const other = await newHost();
    const token = await session("user_a");
    // Another key's signature, or a signature made for another user's token, is refused.
    expect((await register(host, token, other)).status).toBe(401);
    const theirs = await session("user_b");
    const replayed = await call("/v1/hosts", {
      method: "POST",
      token,
      body: JSON.stringify({
        hostId: host.id,
        jwk: host.jwk,
        signature: await host.sign(
          `parallax-relay-register\n${host.id}\n${await sha256(theirs)}`,
        ),
      }),
    });
    expect(replayed.status).toBe(401);
    // A key that isn't the one the id names.
    const wrongKey = await call("/v1/hosts", {
      method: "POST",
      token,
      body: JSON.stringify({ hostId: host.id, jwk: other.jwk, signature: "x" }),
    });
    expect(wrongKey.status).toBe(400);
    expect((await register(host, token)).status).toBe(200);
  });

  it("opens a control socket only with a fresh proof signed by the host's key", async () => {
    const { host } = await online();
    const impostor = await newHost();
    const refused = async (proof: string) => ((await hostSocket(host, proof)) as Response).status;
    expect(await refused(await hostProof(host, impostor))).toBe(401);
    expect(await refused("")).toBe(401);
    expect(await refused(await hostProof(host, host, Date.now() - 6 * 60_000))).toBe(401);
    expect(await refused(await hostProof(host, host, Date.now() + 60_000))).toBe(401);
    // A proof works once: the same one again, or an older one, is a replay.
    const proof = await hostProof(host);
    opened(await hostSocket(host, proof));
    expect(await refused(proof)).toBe(401);
    expect(await refused(await hostProof(host, host, Date.now() - 60_000))).toBe(401);
  });
});

describe("clock skew", () => {
  it("answers a proof at the wrong time with the relay's clock, and takes one a little ahead", async () => {
    const { host } = await online();
    const ahead = (await hostSocket(host, await hostProof(host, host, Date.now() + 10 * 60_000))) as Response;
    expect(ahead.status).toBe(401);
    const { error, now } = (await ahead.json()) as { error: string; now: number };
    expect(error).toBe("clock_skew");
    expect(ahead.headers.get("x-parallax-relay-time")).toBe(String(now));
    expect(Math.abs(now - Date.now())).toBeLessThan(5_000);
    // plxd retries at the relay's time, corrected for its own clock.
    opened(await hostSocket(host, await hostProof(host, host, now + 1)));
    opened(await hostSocket(host, await hostProof(host, host, Date.now() + 20_000)));
    // A foreign signature learns nothing.
    const forged = (await hostSocket(host, await hostProof(host, await newHost()))) as Response;
    expect(await forged.json()).toEqual({ error: "unauthorized" });
  });
});

describe("clock creep", () => {
  it("never accepts a proof more than 30 s ahead of the relay, however many come in a row", async () => {
    const { host } = await online();
    let at = Date.now() + 25_000;
    opened(await hostSocket(host, await hostProof(host, host, at)));
    for (let i = 0; i < 11; i++) {
      at += 25_000;
      const ahead = (await hostSocket(host, await hostProof(host, host, at))) as Response;
      expect(ahead.status).toBe(401);
    }
    const stub = hosts.get(hosts.idFromName(host.id));
    const last = await runInDurableObject(stub, (_: HostRelay, state) => state.storage.get<number>("lastProof"));
    expect(last!).toBeLessThanOrEqual(Date.now() + 30_000);
  });
});

describe("one user can't reach another user's host", () => {
  it("keeps the same user id from two Clerk instances apart, and development's bare (PLX-1049)", async () => {
    const { host } = await online("user_same");
    const dev = await session("user_same", { iss: DEVELOPMENT });
    // The development instance's user with the same id sees no host, and can't open one.
    const list = async (token: string) =>
      ((await (await call("/v1/hosts", { token })).json()) as { hosts: { hostId: string }[] }).hosts;
    expect(await list(dev)).toEqual([]);
    expect((await call(`/v1/hosts/${host.id}/tickets`, { method: "POST", token: dev })).status).toBe(404);
    expect(((await connect(host, dev)) as Response).status).toBe(404);
    // Theirs isn't this instance's either, and is kept under the bare id hosts registered before.
    const theirs = await newHost();
    expect((await register(theirs, dev)).status).toBe(200);
    expect((await list(dev)).map((h) => h.hostId)).toEqual([theirs.id]);
    expect((await list(await session("user_same"))).map((h) => h.hostId)).toEqual([host.id]);
    const owner = (id: string) =>
      runInDurableObject(hosts.get(hosts.idFromName(id)), (_: HostRelay, state) =>
        state.storage.get<{ user: string }>("owner"),
      );
    expect((await owner(theirs.id))?.user).toBe("user_same");
    expect((await owner(host.id))?.user).toBe("https://clerk.test|user_same");
  });

  it("takes an OAuth token only with its own instance's client id (PLX-1049)", async () => {
    const status = async (claims: Record<string, unknown>) =>
      (await call("/v1/hosts", { token: await session("user_app", { sid: undefined, ...claims }) })).status;
    expect(await status({ client_id: "mp9Q72aAbB0LC83O" })).toBe(200);
    expect(await status({ iss: DEVELOPMENT, client_id: "SXDueyOLOJ2v4Vmq" })).toBe(200);
    expect(await status({ client_id: "SXDueyOLOJ2v4Vmq" })).toBe(401);
    expect(await status({ iss: DEVELOPMENT, client_id: "mp9Q72aAbB0LC83O" })).toBe(401);
  });

  it("hides the host and refuses tickets for another user", async () => {
    const { host } = await online("user_listed");
    const intruder = await session("user_b");
    const tickets = await call(`/v1/hosts/${host.id}/tickets`, { method: "POST", token: intruder });
    expect(tickets.status).toBe(404);
    const list = (await (await call("/v1/hosts", { token: intruder })).json()) as { hosts: unknown[] };
    expect(list.hosts).toEqual([]);
    const own = await call("/v1/hosts", { token: await session("user_listed") });
    expect(await own.json()).toEqual({
      hosts: [{ hostId: host.id, name: "Ryan's Mac", online: true, usage: expect.anything() }],
      removed: [],
    });
  });

  it("lists a host's bytes today, the limit, and the next 00:00 UTC, from nothing on a new day", async () => {
    const { host, token } = await online();
    const listedUsage = async () => {
      const list = (await (await call("/v1/hosts", { token })).json()) as { hosts: { usage: object }[] };
      return list.hosts[0]!.usage;
    };
    const saved = async (day: string) =>
      runInDurableObject(hosts.get(hosts.idFromName(host.id)), async (relay: HostRelay, state) => {
        await state.storage.put("traffic", { day, bytes: 1_234 });
        (relay as unknown as { traffic?: object }).traffic = undefined;
      });
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const resetsAt = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    await saved(today);
    expect(await listedUsage()).toEqual({ bytes: 1_234, limit: MAX_DAILY_BYTES, resetsAt });
    await saved(new Date(Date.parse(today) - 1).toISOString().slice(0, 10));
    expect(await listedUsage()).toEqual({ bytes: 0, limit: MAX_DAILY_BYTES, resetsAt });
  });

  it("refuses a stream without a ticket, or with a used one", async () => {
    const { host, token, control } = await online();
    const none = await socket(`/v1/hosts/${host.id}/connect?ticket=guess`);
    expect(none instanceof Response && none.status).toBe(401);
    const { ticket } = await stream(host, token, control);
    const reused = await socket(`/v1/hosts/${host.id}/connect?ticket=${ticket}`);
    expect(reused instanceof Response && reused.status).toBe(401);
  });
});

describe("connection check", () => {
  it("gives plxd a ticket to itself over its control socket, which opens a real stream", async () => {
    const { host, control } = await online();
    control.ws.send(JSON.stringify({ t: "check" }));
    const answer = JSON.parse((await control.next()) as string) as { t: string; ticket: string };
    expect(answer.t).toBe("check");
    const client = opened(await socket(`/v1/hosts/${host.id}/connect?ticket=${answer.ticket}`));
    const open = JSON.parse((await control.next()) as string) as Open;
    const side = opened(await join(host, open));
    expect(await client.next()).toBe("ready");
    expect(await side.next()).toBe("ready");
    const reused = await socket(`/v1/hosts/${host.id}/connect?ticket=${answer.ticket}`);
    expect(reused instanceof Response && reused.status).toBe(401);
  });

  it("answers with the refusal when the host has opened too many streams this minute", async () => {
    const { control } = await online();
    let answer: { ticket?: string; error?: string } = {};
    for (let sent = 0; sent <= LIMITS.opens; sent++) {
      control.ws.send(JSON.stringify({ t: "check" }));
      answer = JSON.parse((await control.next()) as string) as typeof answer;
    }
    expect(answer).toEqual({ t: "check", error: "rate_limited" });
  });
});

describe("a plxd reaches another with its host key", () => {
  /** Two hosts of one user, the second online. */
  async function pair(user: string) {
    const caller = await newHost();
    const { host: target, token } = await online(user);
    await register(caller, token);
    return { caller, target };
  }
  const connect = async (caller: Host, target: Host, signer: Host = caller, at = Date.now()) =>
    socket(`/v1/hosts/${target.id}/connect`, await peerHeader(caller, `connect/${target.id}`, signer, at));

  it("lists its owner's hosts and opens a stream to one, with no token", async () => {
    const { caller, target } = await pair("user_peers");
    const listed = await call("/v1/hosts", { headers: await peerHeader(caller, "hosts") });
    const { hosts } = (await listed.json()) as { hosts: { hostId: string }[] };
    expect(hosts.map((host) => host.hostId).sort()).toEqual([caller.id, target.id].sort());
    expect((await connect(caller, target)) instanceof Response).toBe(false);
  });

  it("refuses a host of another owner as if it weren't there", async () => {
    const { host: target } = await online("user_theirs");
    const { host: caller } = await online("user_mine");
    const refused = await connect(caller, target);
    expect(refused instanceof Response && refused.status).toBe(404);
  });

  it("refuses a wrong signature and a proof for another route", async () => {
    const { caller, target } = await pair("user_forged");
    const forged = await connect(caller, target, await newHost());
    expect(forged instanceof Response && forged.status).toBe(401);
    const list = await call("/v1/hosts", { headers: await peerHeader(caller, "hosts", await newHost()) });
    expect(list.status).toBe(401);
    const elsewhere = await socket(`/v1/hosts/${target.id}/connect`, await peerHeader(caller, "hosts"));
    expect(elsewhere instanceof Response && elsewhere.status).toBe(401);
  });

  it("refuses a stale proof and answers the relay's time", async () => {
    const { caller, target } = await pair("user_stale");
    const stale = await connect(caller, target, caller, Date.now() - 6 * 60_000);
    if (!(stale instanceof Response)) throw new Error("a stale proof opened a stream");
    expect(stale.status).toBe(401);
    expect(((await stale.json()) as { error: string }).error).toBe("clock_skew");
    expect(Number(stale.headers.get("x-parallax-relay-time"))).toBeGreaterThan(Date.now() - 60_000);
  });

  it("refuses a host the relay doesn't know", async () => {
    const stranger = await newHost();
    const refused = await call("/v1/hosts", { headers: await peerHeader(stranger, "hosts") });
    expect(refused.status).toBe(401);
  });
});

describe("streams", () => {
  it("joins plxd's side only with the token sent to plxd, and passes bytes unread", async () => {
    const { host, token, control } = await online();
    const { client, open } = await stream(host, token, control);
    const wrong = await socket(`/v1/hosts/${host.id}/streams/${open.stream}?token=nope`);
    expect(wrong instanceof Response && wrong.status).toBe(404);
    const side = opened(await join(host, open));
    expect(await client.next()).toBe("ready");
    expect(await side.next()).toBe("ready");
    // A second join with the same token is refused: the stream already has its side.
    const again = await join(host, open);
    expect(again instanceof Response && again.status).toBe(404);

    const record = new Uint8Array([0x16, 0x03, 0x01, 0, 4, 1, 2, 3, 4]);
    client.ws.send(record);
    expect(new Uint8Array((await side.next()) as ArrayBuffer)).toEqual(record);
    side.ws.send(record.slice().reverse());
    expect(new Uint8Array((await client.next()) as ArrayBuffer)).toEqual(record.slice().reverse());

    // The relay keeps nothing of a stream's bytes: the host's object only counts it as open, and keeps
    // ids the Worker minted for its next standbys (PLX-1623).
    const stub = hosts.get(hosts.idFromName(host.id));
    const stored = await runInDurableObject(stub, async (_: HostRelay, state) => ({
      keys: [...(await state.storage.list()).keys()],
      held: state.storage.sql.exec("SELECT count(*) AS n FROM held").one().n,
    }));
    expect(stored).toEqual({ keys: ["clientStandby", "lastProof", "minted", "owner", "streams"], held: 0 });
    expect(Object.keys(await openStreams(host))).toEqual([open.stream]);

    client.ws.close(1000);
    expect(await side.closed).toBe(1000);
    // The stream's object reports its close, which frees its place, and keeps nothing.
    await expect.poll(() => openStreams(host)).toEqual({});
    const left = await runInDurableObject(streamObject(open.stream), async (_: StreamRelay, state) =>
      (await state.storage.list()).size,
    );
    expect(left).toBe(0);
  });

  it("opens with the Clerk token in the Authorization header, never the URL", async () => {
    const { host, token, control } = await online();
    for (const query of [`token=${token}`, `access_token=${token}`, `ticket=`]) {
      const inUrl = await socket(`/v1/hosts/${host.id}/connect?${query}`);
      expect(inUrl instanceof Response && inUrl.status).toBe(401);
    }
    const forged = await connect(host, `${token}x`);
    expect(forged instanceof Response && forged.status).toBe(401);
    const intruder = await connect(host, await session("user_intruder"));
    expect(intruder instanceof Response && intruder.status).toBe(404);

    const client = opened(await connect(host, token));
    const open = JSON.parse((await control.next()) as string) as Open;
    expect(open).toMatchObject({ t: "open" });
    expect(open.spare).toBeUndefined();
    const side = opened(await join(host, open));
    expect(await client.next()).toBe("ready");
    expect(await side.next()).toBe("ready");
    client.ws.send(new Uint8Array([1, 2, 3]));
    expect(new Uint8Array((await side.next()) as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("returns numeric timing headers only on opted-in authenticated upgrades", async () => {
    const { host, token, control } = await online();
    for (const timed of [false, true]) {
      control.ws.send(JSON.stringify({ t: "spare" }));
      const spare = JSON.parse((await control.next()) as string) as Open;
      const side = opened(await join(host, spare));
      const response = await SELF.fetch(`${BASE}/v1/hosts/${host.id}/connect`, {
        headers: { upgrade: "websocket", authorization: `Bearer ${token}`, ...(timed ? { "x-parallax-timing": "1" } : {}) },
      });
      expect(response.status).toBe(101);
      const timing = response.headers.get("server-timing");
      if (timed) {
        expect(timing).toMatch(/^auth;dur=[\d.]+, host_open;dur=[\d.]+, stream_join;dur=[\d.]+, admit;dur=[\d.]+, take;dur=[\d.]+, spare;dur=1, join_read;dur=[\d.]+, join_ready;dur=[\d.]+, join_delete_alarm;dur=[\d.]+, join_total;dur=[\d.]+/);
        // What runs beside those comes last, so a plxd from before PLX-1493 reads what it did.
        expect(timing).toMatch(/, limit;dur=[\d.]+, (jwks;dur=[\d.]+, )?host_hop;dur=[\d.]+, worker;dur=[\d.]+$/);
      } else expect(timing).toBeNull();
      response.webSocket!.accept();
      expect(await side.next()).toBe("ready");
      response.webSocket!.close();
      side.ws.close();
    }
    const refused = await SELF.fetch(`${BASE}/v1/hosts/${host.id}/connect`, { headers: { upgrade: "websocket", "x-parallax-timing": "1" } });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("server-timing")).toBeNull();
  });

  it("separates local read and alarm-delete delay from pre-entry RPC delay", async () => {
    const { host, token, control } = await online();
    const armed = StreamRelay.prototype as unknown as { armed(): Promise<unknown> };
    const originalRead = armed.armed;
    const originalFetch = StreamRelay.prototype.fetch;
    for (const stage of ["read", "alarm", "rpc"] as const) {
      control.ws.send(JSON.stringify({ t: "spare" }));
      const open = JSON.parse((await control.next()) as string) as Open;
      const side = opened(await join(host, open));
      const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 80));
      let deleteSpy: ReturnType<typeof vi.spyOn> | undefined;
      if (stage === "alarm") await runInDurableObject(streamObject(open.stream), (_, state) => {
        const originalDelete = state.storage.deleteAlarm.bind(state.storage);
        deleteSpy = vi.spyOn(state.storage, "deleteAlarm").mockImplementation(async () => {
          await pause();
          return originalDelete();
        });
      });
      const readSpy = vi.spyOn(armed, "armed").mockImplementation(async function (this: StreamRelay) {
        if (stage === "read") await pause();
        return originalRead.call(this);
      });
      const fetchSpy = vi.spyOn(StreamRelay.prototype, "fetch").mockImplementation(async function (this: StreamRelay, request) {
        if (stage === "rpc") await pause();
        return originalFetch.call(this, request);
      });
      try {
        const response = await SELF.fetch(`${BASE}/v1/hosts/${host.id}/connect`, {
          headers: { upgrade: "websocket", authorization: `Bearer ${token}`, "x-parallax-timing": "1" },
        });
        expect(response.status).toBe(101);
        const times = Object.fromEntries(response.headers.get("server-timing")!.split(", ").map((part) => {
          const [name, value] = part.split(";dur=");
          return [name, Number(value)];
        }));
        expect(times.stream_join).toBeGreaterThanOrEqual(70);
        if (stage === "read") {
          expect(times.join_read).toBeGreaterThanOrEqual(70);
          expect(times.join_total).toBeGreaterThanOrEqual(times.join_read!);
        } else if (stage === "alarm") {
          expect(times.join_delete_alarm).toBeGreaterThanOrEqual(70);
          expect(times.join_total).toBeGreaterThanOrEqual(times.join_delete_alarm!);
        } else {
          expect(times.stream_join! - times.join_total!).toBeGreaterThanOrEqual(70);
        }
        response.webSocket!.accept();
        await side.next();
        response.webSocket!.close();
        side.ws.close();
      } finally {
        deleteSpy?.mockRestore();
        readSpy.mockRestore();
        fetchSpy.mockRestore();
      }
    }
  });

  it("snapshots taken-first stages and leaves unfinished join-first work absent", async () => {
    const { host, control } = await online();
    for (const order of ["taken-first", "join-first", "unavailable"] as const) {
      const takenFirst = order === "taken-first";
      control.ws.send(JSON.stringify({ t: "spare" }));
      const open = JSON.parse((await control.next()) as string) as Open;
      const side = opened(await join(host, open));
      const object = streamObject(open.stream);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const armed = StreamRelay.prototype as unknown as { armed(): Promise<unknown> };
      const original = armed.armed;
      let reading = false;
      const spy = vi.spyOn(armed, "armed").mockImplementation(async function (this: StreamRelay) {
        if (order === "join-first" && !reading) {
          reading = true;
          await gate;
        }
        return original.call(this);
      });
      let pending: Promise<void> | undefined;
      try {
        if (takenFirst) await object.taken(Date.now() + 30_000, true);
        else if (order === "join-first") {
          pending = object.taken(Date.now() + 30_000, true);
          await expect.poll(() => reading).toBe(true);
        }
        const response = await object.fetch("https://stream/client", {
          headers: { upgrade: "websocket", "x-parallax-timing": "1" },
        });
        expect(response.status).toBe(101);
        const header = response.headers.get("server-timing")!;
        if (order === "unavailable") expect(header).not.toContain("taken_");
        else expect(header).toContain("taken_entry;dur=1.000");
        if (takenFirst) {
          expect(header).toContain("taken_read;dur=");
          expect(header).toContain("taken_alarm;dur=");
          expect(header).toContain("taken_outcome;dur=1.000");
          expect(header).toContain("taken_total;dur=");
        } else {
          expect(header).not.toContain("taken_read");
          expect(header).not.toContain("taken_outcome");
          expect(header).not.toContain("taken_total");
        }
        response.webSocket!.accept();
        await side.next();
        release();
        await pending;
        if (order === "join-first") {
          const timing = await runInDurableObject(object, (relay) =>
            (relay as unknown as { takenTiming: Record<string, number> }).takenTiming);
          expect(timing.taken_outcome).toBe(2);
          expect(timing.taken_alarm).toBeUndefined();
        }
        expect(await runDurableObjectAlarm(object)).toBe(false);
        response.webSocket!.close();
        side.ws.close();
      } finally {
        release();
        await pending;
        spy.mockRestore();
      }
    }
  });

  it("joins a client to plxd's spare stream without asking plxd first", async () => {
    const { host, token, control } = await online();
    control.ws.send(JSON.stringify({ t: "spare" }));
    const spare = JSON.parse((await control.next()) as string) as Open;
    expect(spare).toMatchObject({ t: "open", spare: true });
    const side = opened(await join(host, spare));
    expect(await openStreams(host)).toEqual({ [spare.stream]: { spare: true } });

    const client = opened(await connect(host, token));
    // Joined at once: both ends hear it, and plxd was sent nothing new.
    expect(await client.next()).toBe("ready");
    expect(await side.next()).toBe("ready");
    expect(await openStreams(host)).toEqual({ [spare.stream]: {} });
    side.ws.send(new Uint8Array([9]));
    expect(new Uint8Array((await client.next()) as ArrayBuffer)).toEqual(new Uint8Array([9]));

    // plxd asks for the next spare, which replaces none and counts as open.
    control.ws.send(JSON.stringify({ t: "spare" }));
    const next = JSON.parse((await control.next()) as string) as Open;
    expect(next.spare).toBe(true);
    expect(Object.keys(await openStreams(host)).sort()).toEqual([spare.stream, next.stream].sort());
  });

  it("closes a stream plxd never joins, which frees its place", async () => {
    const { host, token, control } = await online();
    const client = opened(await connect(host, token));
    const open = JSON.parse((await control.next()) as string) as Open;
    expect(await runDurableObjectAlarm(streamObject(open.stream))).toBe(true);
    expect(await client.closed).toBe(4408);
    await expect.poll(() => openStreams(host)).toEqual({});
  });

  /** A client's stream with no spare, and frames it sent before plxd joined, held by its object. */
  async function sentEarly(frames: Uint8Array[]) {
    const { host, token, control } = await online();
    const client = opened(await connect(host, token));
    const open = JSON.parse((await control.next()) as string) as Open;
    for (const frame of frames) client.ws.send(frame);
    const early = () => runInDurableObject(streamObject(open.stream), (_: StreamRelay, state) => state.storage.get("early"));
    await expect.poll(early).toBe(frames.length);
    return { host, client, open };
  }

  it("passes a client's frames that came before plxd joined after ready, once and counted (PLX-1579)", async () => {
    const hello = new Uint8Array([0x16, 0x03, 0x01, 0, 2, 1, 2]);
    const { host, client, open } = await sentEarly([hello, hello.slice().reverse()]);
    const side = opened(await join(host, open));
    expect(await side.next()).toBe("ready");
    expect(new Uint8Array((await side.next()) as ArrayBuffer)).toEqual(hello);
    expect(new Uint8Array((await side.next()) as ArrayBuffer)).toEqual(hello.slice().reverse());
    expect(await client.next()).toBe("ready");
    // Each counts as a frame does, on both ends' count, and a report is due.
    const counted = () => runInDurableObject(streamObject(open.stream), async (_: StreamRelay, state) => ({
      kept: state.getWebSockets().map((ws) => ws.deserializeAttachment()),
      alarm: await state.storage.getAlarm(),
    }));
    const held = await counted();
    expect(held.kept).toEqual([2 * MIN_FRAME_BYTES, 2 * MIN_FRAME_BYTES]);
    expect(held.alarm).toBeGreaterThan(Date.now());
    // Sent once: plxd's next frame is the client's next, not a held one again.
    client.ws.send(new Uint8Array([7]));
    expect(new Uint8Array((await side.next()) as ArrayBuffer)).toEqual(new Uint8Array([7]));
    side.ws.send(new Uint8Array([9]));
    expect(new Uint8Array((await client.next()) as ArrayBuffer)).toEqual(new Uint8Array([9]));
    expect((await counted()).kept).toEqual([4 * MIN_FRAME_BYTES, 4 * MIN_FRAME_BYTES]);
  });

  it("closes a client that sends more than it may before plxd joins, or text", async () => {
    const { host, token, control } = await online();
    const many = opened(await connect(host, token));
    await control.next();
    for (let frame = 0; frame <= EARLY_FRAMES; frame++) many.ws.send(new Uint8Array([frame]));
    expect(await many.closed).toBe(4400);
    const big = opened(await connect(host, token));
    await control.next();
    big.ws.send(new Uint8Array(EARLY_BYTES + 1));
    expect(await big.closed).toBe(4400);
    const text = opened(await connect(host, token));
    await control.next();
    text.ws.send("hello");
    expect(await text.closed).toBe(4400);
  });

  it("ends a stream before ready when an eviction lost its early frames", async () => {
    const { host, client, open } = await sentEarly([new Uint8Array([1])]);
    await evictDurableObject(streamObject(open.stream));
    const side = await join(host, open);
    expect(side instanceof Response && side.status).toBe(404);
    expect(await client.closed).toBe(4400);
    await expect.poll(() => openStreams(host)).toEqual({});
  });

  it("closes a spare taken for a client that never arrives, which frees its place, and not one that does", async () => {
    const user = `user_${crypto.randomUUID()}`;
    const { host, token, control } = await online(user);
    const spare = async () => {
      control.ws.send(JSON.stringify({ t: "spare" }));
      const open = JSON.parse((await control.next()) as string) as Open;
      return { open, side: opened(await join(host, open)) };
    };
    const stuck = await spare();
    // What the Worker does for a client, which here hangs up before it reaches the stream.
    await hosts.get(hosts.idFromName(host.id)).open(account(user));
    expect(await openStreams(host)).toEqual({ [stuck.open.stream]: {} });
    expect(await runDurableObjectAlarm(streamObject(stuck.open.stream))).toBe(true);
    expect(await stuck.side.closed).toBe(4408);
    await expect.poll(() => openStreams(host)).toEqual({});

    const taken = await spare();
    opened(await connect(host, token));
    expect(await taken.side.next()).toBe("ready");
    expect(await runDurableObjectAlarm(streamObject(taken.open.stream))).toBe(false);
  });

  it("commits one spare owner without waiting for cleanup, which survives an absent Worker and eviction", async () => {
    const user = `user_${crypto.randomUUID()}`;
    const { host, control } = await online(user);
    control.ws.send(JSON.stringify({ t: "spare" }));
    const open = JSON.parse((await control.next()) as string) as Open;
    const side = opened(await join(host, open));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const original = StreamRelay.prototype.taken;
    let deadline: number | undefined;
    const spy = vi.spyOn(StreamRelay.prototype, "taken").mockImplementation(async function (this: StreamRelay, at, timed) {
      deadline = at;
      await gate;
      await original.call(this, at, timed);
    });
    try {
      const object = hosts.get(hosts.idFromName(host.id));
      // The Worker disappears after open, without bringing a client to the stream.
      expect(await object.open(account(user), true)).toMatchObject({ stream: open.stream, timing: { spare: true } });
      expect(await openStreams(host)).toEqual({ [open.stream]: {} });
      await expect.poll(() => deadline).toBeTypeOf("number");
      expect((await object.open(account(user), true) as { stream: string }).stream).not.toBe(open.stream);
      release();
      await expect.poll(() => runInDurableObject(streamObject(open.stream), (_, state) =>
        state.storage.getAlarm())).toBe(deadline);
      await evictDurableObject(object);
      await evictDurableObject(streamObject(open.stream));
      expect(await runDurableObjectAlarm(streamObject(open.stream))).toBe(true);
      expect(await side.closed).toBe(4408);
      await expect.poll(() => openStreams(host)).not.toHaveProperty(open.stream);
    } finally {
      release();
      spy.mockRestore();
    }
  });

  it("ignores late taken after client join, reporting, eviction, reconnect and close", async () => {
    const { host, token, control } = await online();
    control.ws.send(JSON.stringify({ t: "spare" }));
    const open = JSON.parse((await control.next()) as string) as Open;
    const side = opened(await join(host, open));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const original = StreamRelay.prototype.taken;
    let finished = false;
    const spy = vi.spyOn(StreamRelay.prototype, "taken").mockImplementation(async function (this: StreamRelay, at, timed) {
      await gate;
      await original.call(this, at, timed);
      finished = true;
    });
    try {
      const client = opened(await socket(`/v1/hosts/${host.id}/connect`, { authorization: `Bearer ${token}`, "x-parallax-timing": "1" }));
      expect(await client.next()).toBe("ready");
      expect(await side.next()).toBe("ready");
      client.ws.send(new Uint8Array([1]));
      await side.next();
      const alarm = await runInDurableObject(streamObject(open.stream), (_, state) => state.storage.getAlarm());
      expect(alarm).not.toBeNull();
      release();
      await expect.poll(() => finished).toBe(true);
      expect(await runInDurableObject(streamObject(open.stream), (_, state) => state.storage.getAlarm())).toBe(alarm);
      await evictDurableObject(streamObject(open.stream));
      await streamObject(open.stream).taken(undefined, true);
      expect(await runInDurableObject(streamObject(open.stream), (_, state) => state.storage.getAlarm())).toBe(alarm);
      const { control: again } = await connectHost(host, [open.stream]);
      await again.next();
      client.ws.send(new Uint8Array([2]));
      expect(await side.next()).toEqual(new Uint8Array([2]).buffer);
      client.ws.close();
      await side.closed;
      await expect.poll(() => openStreams(host)).toEqual({});
      await streamObject(open.stream).taken(undefined, true);
      expect(await runDurableObjectAlarm(streamObject(open.stream))).toBe(false);
    } finally {
      release();
      spy.mockRestore();
    }
  });

  it("holds no 101, ready or frame behind an alarm write (PLX-1493)", async () => {
    const { host, token, control } = await online();
    // Every alarm write of every stream object, from before its first one.
    const writes: { call: string; options: unknown }[] = [];
    const watched = new WeakSet<object>();
    const watch = (relay: StreamRelay) => {
      const { storage } = (relay as unknown as { ctx: DurableObjectState }).ctx;
      if (watched.has(storage)) return;
      watched.add(storage);
      const [set, remove] = [storage.setAlarm.bind(storage), storage.deleteAlarm.bind(storage)];
      vi.spyOn(storage, "setAlarm").mockImplementation((at, options) => {
        writes.push({ call: "set", options });
        return set(at, options);
      });
      vi.spyOn(storage, "deleteAlarm").mockImplementation((options) => {
        writes.push({ call: "delete", options });
        return remove(options);
      });
    };
    const [fetch, taken] = [StreamRelay.prototype.fetch, StreamRelay.prototype.taken];
    const spies = [
      vi.spyOn(StreamRelay.prototype, "fetch").mockImplementation(function (this: StreamRelay, request) {
        watch(this);
        return fetch.call(this, request);
      }),
      vi.spyOn(StreamRelay.prototype, "taken").mockImplementation(function (this: StreamRelay, at, timed) {
        watch(this);
        return taken.call(this, at, timed);
      }),
    ];
    try {
      // A spare: its claim sets the alarm, the client's join deletes it, a frame sets the report's.
      // The host's object sends the claim beside the client, so it's made here first too.
      control.ws.send(JSON.stringify({ t: "spare" }));
      const spare = JSON.parse((await control.next()) as string) as Open;
      const side = opened(await join(host, spare));
      await streamObject(spare.stream).taken();
      const client = opened(await connect(host, token));
      expect(await client.next()).toBe("ready");
      expect(await side.next()).toBe("ready");
      client.ws.send(new Uint8Array([1]));
      await side.next();
      await expect.poll(() => writes.map((write) => write.call).join()).toMatch(/^set,(set,)?delete,set$/);
      const claimed = writes.length;

      // No spare: the client's join sets the alarm, plxd's deletes it, a frame sets the report's.
      const waiting = opened(await connect(host, token));
      const open = JSON.parse((await control.next()) as string) as Open;
      const joined = opened(await join(host, open));
      expect(await waiting.next()).toBe("ready");
      expect(await joined.next()).toBe("ready");
      joined.ws.send(new Uint8Array([2]));
      await waiting.next();
      await expect.poll(() => writes.slice(claimed).map((write) => write.call)).toEqual(["set", "delete", "set"]);

      for (const write of writes) expect(write.options).toEqual({ allowUnconfirmed: true });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("gives the spare to one of two clients that connect at once, and the other a new stream", async () => {
    const { host, token, control } = await online();
    control.ws.send(JSON.stringify({ t: "spare" }));
    const spare = JSON.parse((await control.next()) as string) as Open;
    const side = opened(await join(host, spare));

    const [first, second] = (await Promise.all([connect(host, token), connect(host, token)])).map(opened);
    // plxd is asked to join one new stream, for whichever client didn't get the spare.
    const open = JSON.parse((await control.next()) as string) as Open;
    expect(open.spare).toBeUndefined();
    expect(open.stream).not.toBe(spare.stream);
    const other = opened(await join(host, open));
    expect(await first!.next()).toBe("ready");
    expect(await second!.next()).toBe("ready");
    expect(await side.next()).toBe("ready");
    expect(await other.next()).toBe("ready");
    expect(await openStreams(host)).toEqual({ [spare.stream]: {}, [open.stream]: { at: expect.any(Number) } });
    const clients = (stream: string) =>
      runInDurableObject(streamObject(stream), (_: StreamRelay, state) => state.getWebSockets("client").length);
    expect([await clients(spare.stream), await clients(open.stream)]).toEqual([1, 1]);
    // Each client's frame reaches its own stream's plxd end and no other.
    first!.ws.send(new Uint8Array([1]));
    second!.ws.send(new Uint8Array([1]));
    expect(new Uint8Array((await side.next()) as ArrayBuffer)).toEqual(new Uint8Array([1]));
    expect(new Uint8Array((await other.next()) as ArrayBuffer)).toEqual(new Uint8Array([1]));
  });

  // A stream's alarm writes aren't confirmed before its client goes on (PLX-1493). A write that
  // then fails resets the object, which drops both ends, and its alarm is whatever last reached
  // disk: none, or the claim's with the join's deletion lost.
  it.each(["no alarm", "the claim's alarm"] as const)(
    "frees a stream whose object reset after its client joined, left with %s",
    async (left) => {
      const { host, token, control } = await online();
      control.ws.send(JSON.stringify({ t: "spare" }));
      const spare = JSON.parse((await control.next()) as string) as Open;
      const side = opened(await join(host, spare));
      const client = opened(await connect(host, token));
      expect(await client.next()).toBe("ready");
      expect(await side.next()).toBe("ready");
      client.ws.send(new Uint8Array([1]));
      await side.next();
      expect(await openStreams(host)).toEqual({ [spare.stream]: {} });

      // The reset. Its sockets drop with no close for the object to handle, and a stub that saw
      // it stays broken, so each call below makes its own.
      const dropped = [client, side].map(({ ws }) => new Promise((resolve) => {
        ws.addEventListener("error", resolve);
        ws.addEventListener("close", resolve);
      }));
      await expect(
        runInDurableObject(streamObject(spare.stream), (_: StreamRelay, state) => state.abort("a write failed")),
      ).rejects.toThrow("a write failed");
      await Promise.all(dropped);
      const object = () => streamObject(spare.stream);
      await runInDurableObject(object(), async (_: StreamRelay, state) => {
        expect(state.getWebSockets()).toHaveLength(0);
        if (left === "no alarm") await state.storage.deleteAlarm();
        else await state.storage.setAlarm(Date.now() + 30_000);
      });
      expect(await openStreams(host)).toEqual({ [spare.stream]: {} });

      if (left === "no alarm") {
        // Nothing wakes the object, so plxd, whose end dropped, says so.
        expect(await runDurableObjectAlarm(object())).toBe(false);
        control.ws.send(JSON.stringify({ t: "gone", stream: spare.stream }));
      } else expect(await runDurableObjectAlarm(object())).toBe(true);
      await expect.poll(() => openStreams(host)).toEqual({});
      expect(await runInDurableObject(object(), async (_: StreamRelay, state) => (await state.storage.list()).size)).toBe(0);
      expect(await runDurableObjectAlarm(object())).toBe(false);
      // The host's count is right again, so the next client gets a stream.
      opened(await connect(host, token));
      expect(JSON.parse((await control.next()) as string)).toMatchObject({ t: "open" });
    },
  );

  it("answers a spare's claim before its write is confirmed (PLX-1506)", async () => {
    const { host, token, control } = await online();
    control.ws.send(JSON.stringify({ t: "spare" }));
    const spare = JSON.parse((await control.next()) as string) as Open;
    // Let the data join's independent queue write finish before observing the claim.
    const preference = vi.spyOn(HostRelay.prototype, "prefer");
    let side: Socket;
    try {
      side = opened(await join(host, spare));
      await expect.poll(() => preference.mock.settledResults.length).toBe(1);
    } finally {
      preference.mockRestore();
    }
    // Every write the host's object makes from the client's open on.
    const puts: unknown[][] = [];
    const original = HostRelay.prototype.open;
    const spy = vi.spyOn(HostRelay.prototype, "open").mockImplementation(function (this: HostRelay, ...args) {
      const { storage } = (this as unknown as { ctx: DurableObjectState }).ctx;
      const put = storage.put.bind(storage) as (...args: unknown[]) => Promise<void>;
      vi.spyOn(storage, "put").mockImplementation(((...args: unknown[]) => {
        puts.push(args);
        return put(...args);
      }) as typeof storage.put);
      return original.apply(this, args);
    });
    try {
      const client = opened(await connect(host, token));
      expect(await client.next()).toBe("ready");
      expect(await side.next()).toBe("ready");
      expect(puts).toEqual([["streams", { [spare.stream]: {} }, { allowUnconfirmed: true }]]);
    } finally {
      spy.mockRestore();
    }
  });

  /** What the host's object is left with when a spare's claim is lost: the write fails after the
   *  answer left, and the object resets with the stream still a spare (PLX-1506). Its sockets drop. */
  async function loseClaim(host: Host, stream: string) {
    const object = () => hosts.get(hosts.idFromName(host.id));
    await runInDurableObject(object(), async (_: HostRelay, state) => {
      const saved = (await state.storage.get<Record<string, object>>("streams")) ?? {};
      await state.storage.put("streams", { ...saved, [stream]: { spare: true } });
    });
    await expect(
      runInDurableObject(object(), (_: HostRelay, state) => state.abort("a write failed")),
    ).rejects.toThrow("a write failed");
  }

  it.each(["a second client", "plxd's next spare request"] as const)(
    "keeps a spare whose claim was lost to its client, counted until it ends, after %s (PLX-1506)",
    async (first) => {
      const { host, token, control } = await online();
      control.ws.send(JSON.stringify({ t: "spare" }));
      const spare = JSON.parse((await control.next()) as string) as Open;
      const side = opened(await join(host, spare));
      const client = opened(await connect(host, token));
      expect(await client.next()).toBe("ready");
      expect(await side.next()).toBe("ready");

      await loseClaim(host, spare.stream);
      await control.closed;
      // plxd reconnects, still holding the stream.
      const { control: again } = await connectHost(host, [spare.stream]);
      expect(JSON.parse((await again.next()) as string)).toEqual({ t: "ready", check: true });
      expect(await openStreams(host)).toEqual({ [spare.stream]: { spare: true } });

      if (first === "a second client") {
        // It's offered, refuses this client, and the client gets a new stream instead.
        const second = opened(await connect(host, token));
        const open = JSON.parse((await again.next()) as string) as Open;
        expect(open.spare).toBeUndefined();
        expect(open.stream).not.toBe(spare.stream);
        opened(await join(host, open));
        expect(await second.next()).toBe("ready");
      } else {
        // plxd asks for the next spare, which the lost one doesn't stop.
        again.ws.send(JSON.stringify({ t: "spare" }));
        const next = JSON.parse((await again.next()) as string) as Open;
        expect(next.spare).toBe(true);
        expect(await openStreams(host)).toEqual({ [spare.stream]: {}, [next.stream]: { spare: true } });
        opened(await join(host, next));
        expect(await opened(await connect(host, token)).next()).toBe("ready");
      }
      expect((await openStreams(host))[spare.stream]).toEqual({});
      // Still only the first client is on it.
      const clients = await runInDurableObject(streamObject(spare.stream), (_: StreamRelay, state) =>
        state.getWebSockets("client").length);
      expect(clients).toBe(1);

      // It counts against the 16.
      for (let open = Object.keys(await openStreams(host)).length; open < MAX_STREAMS; open++) {
        opened(await connect(host, token));
        await again.next();
      }
      const over = await connect(host, token);
      expect(over instanceof Response && over.status).toBe(429);

      // Its end frees its place.
      client.ws.close();
      expect(await side.closed).toBe(1000);
      await expect.poll(() => openStreams(host)).not.toHaveProperty(spare.stream);
    },
  );

  it("closes a spare whose claim was lost and whose client never arrives, which frees its place (PLX-1506)", async () => {
    const user = `user_${crypto.randomUUID()}`;
    const { host, control } = await online(user);
    control.ws.send(JSON.stringify({ t: "spare" }));
    const spare = JSON.parse((await control.next()) as string) as Open;
    const side = opened(await join(host, spare));
    // What the Worker does for a client, which here hangs up before it reaches the stream.
    expect(await hosts.get(hosts.idFromName(host.id)).open(account(user))).toEqual({ stream: spare.stream });
    await expect.poll(() =>
      runInDurableObject(streamObject(spare.stream), (_: StreamRelay, state) => state.storage.getAlarm())).not.toBeNull();

    await loseClaim(host, spare.stream);
    expect(await openStreams(host)).toEqual({ [spare.stream]: { spare: true } });
    expect(await runDurableObjectAlarm(streamObject(spare.stream))).toBe(true);
    expect(await side.closed).toBe(4408);
    await expect.poll(() => openStreams(host)).toEqual({});
  });

  it("closes a stream plxd says is gone, counting its frames, and only plxd's own", async () => {
    const { host, token, control } = await online();
    const client = opened(await connect(host, token));
    const open = JSON.parse((await control.next()) as string) as Open;
    const side = opened(await join(host, open));
    await client.next();
    await side.next();
    client.ws.send(new Uint8Array([1]));
    await side.next();

    // Another host naming it, and a name no stream has, end nothing.
    const { control: other } = await online();
    other.ws.send(JSON.stringify({ t: "gone", stream: open.stream }));
    control.ws.send(JSON.stringify({ t: "gone", stream: "__proto__" }));
    client.ws.send(new Uint8Array([2]));
    await side.next();

    control.ws.send(JSON.stringify({ t: "gone", stream: open.stream }));
    expect(await client.closed).toBe(1000);
    await expect.poll(() => openStreams(host)).toEqual({});
    const traffic = await runInDurableObject(hosts.get(hosts.idFromName(host.id)), (_: HostRelay, state) =>
      state.storage.get<{ bytes: number }>("traffic"),
    );
    expect(traffic?.bytes).toBe(2 * MIN_FRAME_BYTES);
  });

  it("drops a stream's report alarm once an 8 MiB report drains it, and when it closes", async () => {
    const { host, token, control } = await online();
    const pair = async () => {
      const client = opened(await connect(host, token));
      const open = JSON.parse((await control.next()) as string) as Open;
      const side = opened(await join(host, open));
      await client.next();
      await side.next();
      const object = streamObject(open.stream);
      const send = async () => {
        client.ws.send(new Uint8Array([0]));
        await side.next();
      };
      const alarm = () => runInDurableObject(object, (_: StreamRelay, state) => state.storage.getAlarm());
      return { client, object, send, alarm };
    };

    // A report by size leaves nothing pending, and the next frame sets the alarm again. Its
    // deletion holds no frame that passes while the host's object answers (PLX-1569).
    const drained = await pair();
    await drained.send();
    expect(await drained.alarm()).not.toBeNull();
    const deletions: unknown[] = [];
    await runInDurableObject(drained.object, (relay: StreamRelay, state) => {
      (relay as unknown as { unreported: number }).unreported = REPORT_BYTES - MIN_FRAME_BYTES;
      const remove = state.storage.deleteAlarm.bind(state.storage);
      vi.spyOn(state.storage, "deleteAlarm").mockImplementation((options) => {
        deletions.push(options);
        return remove(options);
      });
    });
    await drained.send();
    await expect.poll(drained.alarm).toBeNull();
    expect(deletions).toEqual([{ allowUnconfirmed: true }]);
    await drained.send();
    expect(await drained.alarm()).not.toBeNull();

    // An end closing.
    drained.client.ws.close(1000, "done");
    await expect.poll(drained.alarm).toBeNull();

    // The host's object closing it.
    const closed = await pair();
    await closed.send();
    expect(await closed.alarm()).not.toBeNull();
    await runInDurableObject(closed.object, (relay: StreamRelay) => relay.close(4429, "daily limit"));
    expect(await closed.alarm()).toBeNull();
  });

  it("reports a slow stream's count on its alarm, which more frames don't push back", async () => {
    const { host, token, control } = await online();
    const client = opened(await connect(host, token));
    const open = JSON.parse((await control.next()) as string) as Open;
    const side = opened(await join(host, open));
    await client.next();
    await side.next();
    const bytes = async () => {
      const list = (await (await call("/v1/hosts", { token })).json()) as {
        hosts: { usage: { bytes: number } }[];
      };
      return list.hosts[0]!.usage.bytes;
    };
    const object = streamObject(open.stream);
    const alarm = () => runInDurableObject(object, (_: StreamRelay, state) => state.storage.getAlarm());
    const send = async () => {
      client.ws.send(new Uint8Array([0]));
      await side.next();
    };

    expect(await alarm()).toBeNull();
    await send();
    const first = await alarm();
    expect(first).toBeGreaterThan(Date.now());
    await send();
    expect(await alarm()).toBe(first);
    // Woken from hibernation it no longer remembers the alarm, and still doesn't move it.
    await runInDurableObject(object, (relay: StreamRelay) => {
      (relay as unknown as { reportDue: boolean }).reportDue = false;
    });
    await send();
    expect(await alarm()).toBe(first);
    expect(await bytes()).toBe(0);

    expect(await runDurableObjectAlarm(object)).toBe(true);
    expect(await bytes()).toBe(3 * MIN_FRAME_BYTES);
    // Nothing since, so no alarm, and the stream stays open.
    expect(await alarm()).toBeNull();
    await send();
    expect(await alarm()).toBeGreaterThan(Date.now());
  });

  it("refuses a stream id that's malformed or another namespace's, without throwing", async () => {
    const { host } = await online();
    const ids = ["nope", "0".repeat(64), "f".repeat(63), "A".repeat(64), hosts.newUniqueId().toString()];
    for (const id of ids) {
      const refused = await socket(`/v1/hosts/${host.id}/streams/${id}?token=x`);
      expect(refused instanceof Response && refused.status).toBe(404);
    }
    const none = await socket(`/v1/hosts/${host.id}/streams`);
    expect(none instanceof Response && none.status).toBe(404);
  });

  it("refuses plxd's side of a stream through another host's path, even with its token", async () => {
    const { host, token, control } = await online();
    const { open } = await stream(host, token, control);
    expect(open.stream).toMatch(/^[0-9a-f]{64}$/);
    const other = await newHost();
    const refused = await socket(`/v1/hosts/${other.id}/streams/${open.stream}?token=${open.token}`);
    expect(refused instanceof Response && refused.status).toBe(404);
    opened(await join(host, open));
  });

  it("still serves and closes a stream from before unique ids, whose object has a name", async () => {
    const { host, token } = await online();
    const named = async (spare: boolean) => {
      const id = crypto.randomUUID();
      const secret = crypto.randomUUID();
      const object = streams.get(streams.idFromName(`${host.id}/${id}`));
      await object.arm({ hostId: host.id, stream: id, tokenHash: await sha256(secret) });
      await runInDurableObject(hosts.get(hosts.idFromName(host.id)), async (_: HostRelay, state) => {
        const listed = (await state.storage.get<Record<string, object>>("streams")) ?? {};
        await state.storage.put("streams", { ...listed, [id]: spare ? { spare } : {} });
      });
      return { object, open: { t: "open", stream: id, token: secret } };
    };
    const kept = (object: DurableObjectStub<StreamRelay>) =>
      runInDurableObject(object, async (_: StreamRelay, state) => (await state.storage.list()).size);

    // A client takes it as the spare, plxd joins it, and its close reports back to free its place.
    const spare = await named(true);
    const client = opened(await connect(host, token));
    const side = opened(await join(host, spare.open));
    expect(await client.next()).toBe("ready");
    expect(await side.next()).toBe("ready");
    client.ws.close(1000);
    expect(await side.closed).toBe(1000);
    await expect.poll(() => openStreams(host)).toEqual({});
    expect(await kept(spare.object)).toBe(0);

    // One still listed when plxd reconnects, as after a deploy, closes and keeps nothing.
    const listed = await named(false);
    const left = opened(await join(host, listed.open));
    const { control: again } = await connectHost(host);
    expect(JSON.parse((await again.next()) as string)).toEqual({ t: "ready", check: true });
    expect(await left.closed).toBe(1000);
    expect(await openStreams(host)).toEqual({});
    expect(await kept(listed.object)).toBe(0);
  });

  it("closes every stream when a plxd from before PLX-1419 reconnects with no list", async () => {
    const { host, token, control } = await online();
    const client = opened(await connect(host, token));
    const open = JSON.parse((await control.next()) as string) as Open;
    opened(await join(host, open));
    await client.next();
    const { control: again } = await connectHost(host);
    await again.next();
    expect(await client.closed).toBe(1000);
    expect(await openStreams(host)).toEqual({});
  });

  it("lets a listed join finish on its original token across repeated control drops", async () => {
    const { host, token, control } = await online();
    const client = opened(await connect(host, token));
    const open = JSON.parse((await control.next()) as string) as Open;
    const alarm = () => runInDurableObject(streamObject(open.stream), (_, state) => state.storage.getAlarm());
    const deadline = await alarm();
    expect(deadline).not.toBeNull();
    for (let i = 0; i < 2; i++) {
      const { control: again } = await connectHost(host, [open.stream]);
      expect(JSON.parse((await again.next()) as string).t).toBe("ready");
      expect(Object.keys(await openStreams(host))).toEqual([open.stream]);
      expect(await alarm()).toBe(deadline);
    }
    const side = opened(await join(host, open));
    expect(await client.next()).toBe("ready");
    expect(await side.next()).toBe("ready");
    expect(await alarm()).toBeNull();
  });

  it("drops unlisted streams, empty streams and expired joins on reconnect", async () => {
    const user = crypto.randomUUID();
    const { host, token, control } = await online(user);
    const joined = async () => {
      const client = opened(await connect(host, token));
      const open = JSON.parse((await control.next()) as string) as Open;
      const side = opened(await join(host, open));
      await client.next();
      await side.next();
      return { client, open, side };
    };
    const [kept, unlisted] = [await joined(), await joined()];
    // A recent open with neither end left, as after a deploy.
    const stub = hosts.get(hosts.idFromName(host.id));
    await stub.open(account(user));
    const empty = JSON.parse((await control.next()) as string) as Open;
    // Listed, but plxd's end is absent past the join deadline.
    const lost = opened(await connect(host, token));
    const { stream: lostId } = JSON.parse((await control.next()) as string) as Open;
    const listed = await openStreams(host);
    await runInDurableObject(stub, (_, state) =>
      state.storage.put("streams", { ...listed, [lostId]: { at: Date.now() - 31_000 } }),
    );
    const { control: again } = await connectHost(host, [kept.open.stream, empty.stream, lostId]);
    expect(JSON.parse((await again.next()) as string)).toEqual({ t: "ready", check: true });
    expect(await unlisted.client.closed).toBe(1000);
    expect(await lost.closed).toBe(1000);
    expect(Object.keys(await openStreams(host))).toEqual([kept.open.stream]);

    kept.client.ws.send(new Uint8Array([7]));
    expect(new Uint8Array((await kept.side.next()) as ArrayBuffer)).toEqual(new Uint8Array([7]));
    kept.side.ws.send(new Uint8Array([8]));
    expect(new Uint8Array((await kept.client.next()) as ArrayBuffer)).toEqual(new Uint8Array([8]));

    // Its count carries on: what it carried reports to the host's object as it closes, which also
    // frees its place.
    kept.client.ws.close(1000);
    await expect.poll(() => openStreams(host)).toEqual({});
    const usage = (await (await call("/v1/hosts", { token })).json()) as {
      hosts: { usage: { bytes: number } }[];
    };
    expect(usage.hosts[0]!.usage.bytes).toBe(2 * MIN_FRAME_BYTES);
  });

  it("keeps the spare plxd still holds, so the next client needs nothing from plxd", async () => {
    const { host, token, control } = await online();
    control.ws.send(JSON.stringify({ t: "spare" }));
    const spare = JSON.parse((await control.next()) as string) as Open;
    const side = opened(await join(host, spare));
    const { control: again } = await connectHost(host, [spare.stream]);
    expect(JSON.parse((await again.next()) as string)).toEqual({ t: "ready", check: true });
    expect(await openStreams(host)).toEqual({ [spare.stream]: { spare: true } });
    const client = opened(await connect(host, token));
    expect(await client.next()).toBe("ready");
    expect(await side.next()).toBe("ready");
    expect(await openStreams(host)).toEqual({ [spare.stream]: {} });
  });
});

/** Lists the webhook URLs plxd serves, as plxd does once connected, and waits for the relay. */
async function serveHooks(host: Host, control: Socket, urls: [string, string][]) {
  const keys = await Promise.all(urls.map(([hookId, token]) => hookKey(hookId, token)));
  control.ws.send(JSON.stringify({ t: "hooks", keys }));
  const stub = hosts.get(hosts.idFromName(host.id));
  await expect
    .poll(() => runInDurableObject(stub, (_: HostRelay, state) => state.storage.get<string[]>("hooks")))
    .toEqual([...keys].sort());
}

/** How many webhooks `host`'s object holds. */
function heldCount(host: Host) {
  const stub = hosts.get(hosts.idFromName(host.id));
  return runInDurableObject(stub, (_: HostRelay, state) =>
    state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM held").one().n,
  );
}

/** A host whose webhook `hook1/token` plxd listed, then went away. */
async function away() {
  const { host, token, control } = await online();
  await serveHooks(host, control, [["hook1", "token"]]);
  control.ws.close(1000);
  await control.closed;
  return { host, token };
}

describe("standby spare object (PLX-1574)", () => {
  /** Records hostJoined calls, which warm standbys and probe new ids (PLX-1781). */
  function asked() {
    const ids: string[] = [];
    const original = StreamRelay.prototype.hostJoined;
    const spy = vi.spyOn(StreamRelay.prototype, "hostJoined").mockImplementation(async function (this: StreamRelay) {
      ids.push((this as unknown as { ctx: DurableObjectState }).ctx.id.toString());
      return original.call(this);
    });
    return { ids, spy };
  }

  /** The standby `host` saved, once its object was asked. `ids` can hold other hosts' too: the call
   *  for a test's last standby may still be on its way when the next test starts (PLX-1805). */
  async function warmed(host: Host, ids: string[]) {
    const standby = await runInDurableObject(hosts.get(hosts.idFromName(host.id)), (_, state) =>
      state.storage.get<string>("standby"));
    await expect.poll(() => ids).toContain(standby);
    return standby!;
  }

  it("makes each spare's object one spare ahead, storing nothing in it until it's armed", async () => {
    const { ids, spy } = asked();
    try {
      const { host, token, control } = await online();
      control.ws.send(JSON.stringify({ t: "spare" }));
      const first = JSON.parse((await control.next()) as string) as Open;
      expect(first).toMatchObject({ t: "open", spare: true });
      // The first spare had no standby, so it made one beside it.
      const standby = await warmed(host, ids);
      expect(standby).not.toBe(first.stream);
      expect(await runInDurableObject(streamObject(standby), (_, state) => state.storage.list())).toEqual(new Map());
      expect(await openStreams(host)).toEqual({ [first.stream]: { spare: true } });

      // A client takes the spare, and plxd asks for the next, which is the standby.
      opened(await join(host, first));
      const client = opened(await connect(host, token));
      expect(await client.next()).toBe("ready");
      control.ws.send(JSON.stringify({ t: "spare" }));
      const second = JSON.parse((await control.next()) as string) as Open;
      expect(second).toMatchObject({ t: "open", spare: true, stream: standby });
      expect(await warmed(host, ids)).not.toBe(standby);
      // It works as any spare: plxd joins it, and the next client takes it.
      const side = opened(await join(host, second));
      const next = opened(await connect(host, token));
      expect(await next.next()).toBe("ready");
      expect(await side.next()).toBe("ready");
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps the standby when the host's object hibernates between two spares", async () => {
    const { ids, spy } = asked();
    try {
      const { host, token, control } = await online();
      control.ws.send(JSON.stringify({ t: "spare" }));
      const first = JSON.parse((await control.next()) as string) as Open;
      const standby = await warmed(host, ids);
      opened(await join(host, first));
      // Idle between connects, the host's object hibernates and loses its memory.
      await evictDurableObject(hosts.get(hosts.idFromName(host.id)));
      expect(await (opened(await connect(host, token))).next()).toBe("ready");
      control.ws.send(JSON.stringify({ t: "spare" }));
      expect(JSON.parse((await control.next()) as string)).toMatchObject({ spare: true, stream: standby });
    } finally {
      spy.mockRestore();
    }
  });

  it("gives a spare request that replaces one still arming the standby, and closes the replaced one", async () => {
    const { ids, spy } = asked();
    const arm = StreamRelay.prototype.arm;
    let held = "";
    let release!: () => void;
    const resume = new Promise<void>((resolve) => (release = resolve));
    const arming = vi.spyOn(StreamRelay.prototype, "arm").mockImplementation(async function (this: StreamRelay, args) {
      if (!held) {
        held = args.stream;
        await resume;
      }
      return arm.call(this, args);
    });
    try {
      const { host, control } = await online();
      control.ws.send(JSON.stringify({ t: "spare" }));
      await expect.poll(() => held).not.toBe("");
      const standby = await warmed(host, ids);
      // As plxd does after doubting its link: it drops the unannounced spare and asks again.
      control.ws.send(JSON.stringify({ t: "spare" }));
      const open = JSON.parse((await control.next()) as string) as Open;
      expect(open).toMatchObject({ spare: true, stream: standby });
      release();
      await vi.waitFor(async () => expect(await openStreams(host)).toEqual({ [standby]: { spare: true } }));
      // The replaced spare was never announced, and its object keeps nothing.
      await vi.waitFor(async () =>
        expect(await runInDurableObject(streamObject(held), (_, state) => state.storage.list())).toEqual(new Map()),
      );
    } finally {
      release();
      arming.mockRestore();
      spy.mockRestore();
    }
  });

  it("leaves the standby to spares: a client with no spare gets a new object", async () => {
    const { ids, spy } = asked();
    try {
      const { host, token, control } = await online();
      control.ws.send(JSON.stringify({ t: "spare" }));
      const spare = JSON.parse((await control.next()) as string) as Open;
      const standby = await warmed(host, ids);
      // plxd hasn't joined the spare, but a client takes it, and a second gets its own stream.
      opened(await connect(host, token));
      opened(await connect(host, token));
      const open = JSON.parse((await control.next()) as string) as Open;
      expect(open.spare).toBeUndefined();
      expect([spare.stream, standby]).not.toContain(open.stream);
      // The standby is still there for the next spare.
      control.ws.send(JSON.stringify({ t: "spare" }));
      expect(JSON.parse((await control.next()) as string)).toMatchObject({ spare: true, stream: standby });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("stream ids minted at plxd's edge (PLX-1623)", () => {
  /** What each `host_minted` line, which the host's object logs when its queue is empty, minted
   *  for, still printing every line. */
  function hostMints() {
    const log = console.log.bind(console);
    const seen: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === "string" && args[0].includes('"event":"host_minted"'))
        seen.push((JSON.parse(args[0]) as { for: string }).for);
      log(...args);
    });
    return { seen, restore: () => spy.mockRestore() };
  }

  const object = (host: Host) => hosts.get(hosts.idFromName(host.id));
  const queued = (host: Host) =>
    runInDurableObject(object(host), (_: HostRelay, state) => state.storage.get<string[]>("minted"));

  const standby = (host: Host) =>
    runInDurableObject(object(host), (_, state) => state.storage.get<string | null>("clientStandby"));

  it("warms one empty object after a join and replaces it only after a no-spare client takes it", async () => {
    const { host, token, control } = await online();
    const warm = vi.spyOn(StreamRelay.prototype, "clientJoined");
    try {
      control.ws.send(JSON.stringify({ t: "spare" }));
      const spare = JSON.parse((await control.next()) as string) as Open;
      opened(await join(host, spare));
      await expect.poll(() => warm.mock.settledResults.length).toBe(1);
      const id = (await standby(host))!;
      expect(await queued(host)).not.toContain(id);
      expect(await runInDurableObject(streamObject(id), async (_, state) => [
        (await state.storage.list()).size, state.getWebSockets().length, await state.storage.getAlarm(),
      ])).toEqual([0, 0, null]);
      const refused = await join(host, { ...spare, stream: id });
      expect(refused instanceof Response && refused.status).toBe(404);

      await evictDurableObject(object(host));
      expect(await opened(await connect(host, token)).next()).toBe("ready");
      expect(await standby(host)).toBe(id);
      const client = opened(await connect(host, token));
      const next = JSON.parse((await control.next()) as string) as Open;
      expect(next.stream).toBe(id);
      expect(await standby(host)).toBeNull();
      opened(await join(host, next));
      expect(await client.next()).toBe("ready");
      await expect.poll(() => warm.mock.settledResults.length).toBe(2);
      const replacement = await standby(host);
      expect(replacement).toBeTruthy();
      expect(replacement).not.toBe(id);
    } finally {
      warm.mockRestore();
    }
  });

  it("expires the client standby only on an authenticated reconnect and replenishes from the new edge", async () => {
    const user = crypto.randomUUID();
    const { host } = await online(user);
    const id = streams.newUniqueId().toString();
    await object(host).supply([id]);
    const forged = await hostSocket(host, await hostProof(host, await newHost()));
    expect(forged instanceof Response && forged.status).toBe(401);
    expect(await standby(host)).toBe(id);
    await connectHost(host);
    expect(await standby(host)).toBeNull();
    const fresh = streams.newUniqueId().toString();
    await object(host).supply([fresh]);
    expect(await object(host).open(account(user))).toEqual({ stream: fresh });
  });

  it("still arms after a failed warmup and keeps the standby away from other users and marked tickets", async () => {
    const user = crypto.randomUUID();
    const { host } = await online(user);
    const id = streams.newUniqueId().toString();
    const warm = vi.spyOn(StreamRelay.prototype, "clientJoined").mockRejectedValueOnce(new Error("warmup failed"));
    try {
      await object(host).supply([id]);
      await expect.poll(() => warm.mock.settledResults.length).toBe(1);
      expect(await object(host).open(account("other"))).toEqual({ status: 404, error: "not_found" });
      const ticket = await object(host).ticket(account(user), true);
      if ("error" in ticket) throw new Error(ticket.error);
      const hosted = await object(host).redeem(ticket.ticket);
      expect(hosted).toMatchObject({ marked: true, stream: expect.not.stringMatching(id) });
      expect(await object(host).open(account(user))).toEqual({ stream: id });
    } finally {
      warm.mockRestore();
    }
  });

  it("refills before the race ends and keeps the winner behind the saved standby across hibernation", async () => {
    const { host, control } = await online();
    const spare = async () => {
      control.ws.send(JSON.stringify({ t: "spare" }));
      return JSON.parse((await control.next()) as string) as Open;
    };
    const [, saved] = (await queued(host))!;
    const warm = vi.spyOn(StreamRelay.prototype, "hostJoined");
    let first: Open;
    try {
      first = await spare();
      await expect.poll(() => warm.mock.settledResults.length).toBe(1);
    } finally {
      warm.mockRestore();
    }
    const before = (await queued(host))!;
    const gates = Array.from({ length: JOIN_MINTED }, () => Promise.withResolvers<void>());
    const probes: string[] = [];
    const probe = vi.spyOn(StreamRelay.prototype, "hostJoined").mockImplementation(async function (this: StreamRelay) {
      const gate = gates[probes.length]!;
      probes.push((this as unknown as { ctx: DurableObjectState }).ctx.id.toString());
      await gate.promise;
      return false;
    });
    let winner: string;
    try {
      await join(host, { ...first, token: "wrong" });
      expect(probe).not.toHaveBeenCalled();
      opened(await join(host, first));
      await expect.poll(async () => (await queued(host))?.length).toBe(before.length + JOIN_MINTED - 1);
      await expect.poll(() => probes.length).toBe(JOIN_MINTED);
      // Supply sets the last id aside for clients missing a spare (PLX-1551).
      const client = (await standby(host))!;
      const ids = (await queued(host))!;
      winner = ids.at(-1)!;
      expect(probes.toSorted()).toEqual([client, winner].toSorted());
      gates[probes.indexOf(winner)]!.resolve();
      await expect.poll(() => queued(host)).toEqual([winner, ...before]);
      await object(host).prefer(client);
      expect(await queued(host)).toEqual([winner, ...before]);
      expect(await standby(host)).toBe(client);
    } finally {
      for (const gate of gates) gate.resolve();
      probe.mockRestore();
    }
    await evictDurableObject(object(host));
    expect((await spare()).stream).toBe(saved);
    expect((await spare()).stream).toBe(winner);
    expect(await queued(host)).not.toContain(winner);
  });

  it("keeps the refill in order when both probes fail", async () => {
    const user = crypto.randomUUID();
    const { host, control } = await online(user);
    await object(host).open(account(user));
    const open = JSON.parse((await control.next()) as string) as Open;
    const before = (await queued(host))!;
    const probe = vi.spyOn(StreamRelay.prototype, "hostJoined").mockRejectedValue(new Error("probe failed"));
    try {
      opened(await join(host, open));
      await expect.poll(() => probe.mock.settledResults.length).toBe(JOIN_MINTED);
      await expect.poll(async () => (await queued(host))?.length).toBe(before.length + JOIN_MINTED - 1);
      expect((await queued(host))!.slice(0, before.length)).toEqual(before);
      expect(await standby(host)).toBeTruthy();
    } finally {
      probe.mockRestore();
    }
  });

  it("leaves storage empty when a preference arrives after removal", async () => {
    const user = crypto.randomUUID();
    const { host } = await online(user);
    const id = (await queued(host))!.at(-1)!;
    expect(await object(host).unregister(account(user), true)).toBe(true);
    await object(host).prefer(id);
    expect(await runInDurableObject(object(host), (_, state) => state.storage.list())).toEqual(new Map());
  });

  it("ignores a late preference for an id that a client already used", async () => {
    const user = `user_${crypto.randomUUID()}`;
    const { host, control } = await online(user);
    const [spent, first, second, ...rest] = (await queued(host))!;
    expect(await object(host).open(account(user))).toEqual({ stream: spent });
    await control.next();
    await object(host).prefer(spent!);
    control.ws.send(JSON.stringify({ t: "spare" }));
    expect(JSON.parse((await control.next()) as string)).toMatchObject({ stream: first });
    expect(await queued(host)).toEqual(rest);
    expect(await runInDurableObject(object(host), (_, state) => state.storage.get("standby"))).toBe(second);
  });

  it("makes spares and standbys from ids minted on plxd's requests, never a client's", async () => {
    const mints = hostMints();
    try {
      const { host, token, control } = await online();
      // The control socket's Worker minted the first spare, its standby, and some to spare.
      const [first, second, ...rest] = (await queued(host))!;
      control.ws.send(JSON.stringify({ t: "spare" }));
      const spare = JSON.parse((await control.next()) as string) as Open;
      expect(spare).toMatchObject({ spare: true, stream: first });
      expect(await queued(host)).toEqual(rest);
      // One id from this join goes to the client standby, the rest to the queue.
      opened(await join(host, spare));
      await expect.poll(async () => (await queued(host))?.length).toBe(rest.length + JOIN_MINTED - 1);
      const after = await queued(host);
      // A client taking it adds none.
      opened(await connect(host, token));
      expect((await queued(host))!.toSorted()).toEqual(after!.toSorted());
      control.ws.send(JSON.stringify({ t: "spare" }));
      expect(JSON.parse((await control.next()) as string)).toMatchObject({ spare: true, stream: second });
      expect(mints.seen).toEqual([]);
    } finally {
      mints.restore();
    }
  });

  it("gives a client with no spare the queue's next id, and logs the host object's own once it's empty", async () => {
    const mints = hostMints();
    try {
      const user = `user_${crypto.randomUUID()}`;
      const { host } = await online(user);
      const ids = (await queued(host))!;
      expect(ids).toHaveLength(CONTROL_MINTED);
      for (const id of ids) expect(await object(host).open(account(user))).toEqual({ stream: id });
      expect(mints.seen).toEqual([]);
      expect((await object(host).open(account(user))) as { stream: string }).toHaveProperty("stream");
      expect(mints.seen).toEqual(["stream"]);
    } finally {
      mints.restore();
    }
  });

  it("keeps the queue full through spare refreshes plxd joins, and drains it through ones it doesn't", async () => {
    const mints = hostMints();
    try {
      const { host, control } = await online();
      // As plxd does when an unused spare ends, or after a wake: it asks again, with no client.
      const refresh = async () => {
        control.ws.send(JSON.stringify({ t: "spare" }));
        const open = JSON.parse((await control.next()) as string) as Open;
        expect(open).toMatchObject({ spare: true });
        return open;
      };
      for (let refreshes = 0; refreshes < 5; refreshes++) {
        const open = await refresh();
        const left = (await queued(host))!.length;
        opened(await join(host, open));
        const added = refreshes === 0 ? JOIN_MINTED - 1 : JOIN_MINTED;
        await expect.poll(async () => (await queued(host))?.length).toBe(Math.min(left + added, MAX_MINTED));
      }
      expect(mints.seen).toEqual([]);
      // Unjoined, each refresh spends one and adds none, until the host object mints its own.
      while ((await queued(host))!.length) await refresh();
      expect(mints.seen).toEqual([]);
      await refresh();
      expect(mints.seen).toEqual(["standby"]);
    } finally {
      mints.restore();
    }
  });

  it("queues nothing for a join the stream object refuses, which anyone who knows the host id can send", async () => {
    const { host, control } = await online();
    control.ws.send(JSON.stringify({ t: "spare" }));
    const spare = JSON.parse((await control.next()) as string) as Open;
    const before = (await queued(host))!;
    const refused = await join(host, { ...spare, token: "not-the-token" });
    expect(refused instanceof Response && refused.status).toBe(404);
    expect(await standby(host)).toBeNull();
    // Only the successful join supplies ids.
    opened(await join(host, spare));
    await expect.poll(async () => (await queued(host))?.length).toBe(before.length + JOIN_MINTED - 1);
    expect((await queued(host))!.filter(id => before.includes(id))).toEqual(before);
  });

  it("keeps at most MAX_MINTED ids", async () => {
    const { host } = await online();
    for (let again = 0; again < 2; again++) await connectHost(host);
    expect(CONTROL_MINTED * 3).toBeGreaterThan(MAX_MINTED);
    expect(await queued(host)).toHaveLength(MAX_MINTED);
  });

  it("drops a standby saved before PLX-1623 on the first control socket, and keeps later ones", async () => {
    const host = await newHost();
    expect((await register(host, await session(`user_${crypto.randomUUID()}`))).status).toBe(200);
    const old = streams.newUniqueId().toString();
    await runInDurableObject(object(host), (_: HostRelay, state) => state.storage.put("standby", old));
    const { control } = await connectHost(host);
    expect(JSON.parse((await control.next()) as string)).toMatchObject({ t: "ready" });
    const standby = () => runInDurableObject(object(host), (_: HostRelay, state) => state.storage.get<string>("standby"));
    expect(await standby()).toBeUndefined();
    control.ws.send(JSON.stringify({ t: "spare" }));
    expect(JSON.parse((await control.next()) as string)).toMatchObject({ spare: true });
    const kept = await standby();
    expect(kept).toMatch(/^[0-9a-f]{64}$/);
    await connectHost(host);
    expect(await standby()).toBe(kept);
  });

  it("takes minted ids on the control socket only from the Worker, never from plxd", async () => {
    const host = await newHost();
    expect((await register(host, await session(`user_${crypto.randomUUID()}`))).status).toBe(200);
    // plxd names another host's stream object as its own minted id: the Worker replaces it.
    const elsewhere = streams.newUniqueId().toString();
    const control = opened(await socket(`/v1/hosts/${host.id}/host`, { [PROOF_HEADER]: await hostProof(host), [MINTED_HEADER]: elsewhere }));
    expect(JSON.parse((await control.next()) as string)).toMatchObject({ t: "ready" });
    const ids = (await queued(host))!;
    expect(ids).toHaveLength(CONTROL_MINTED);
    expect(ids).not.toContain(elsewhere);
  });
});

describe("webhooks", () => {
  const signed = {
    "content-type": "application/json",
    "x-hub-signature-256": "sha256=abc123",
    cookie: "session=secret",
    "cf-connecting-ip": "203.0.113.9",
  };

  it("reach plxd byte for byte, and plxd's answer reaches the sender", async () => {
    const { host, control } = await online();
    await serveHooks(host, control, [["hook1", "tok%2Fen"]]);
    const body = new TextEncoder().encode('{"action":"published","n": 1 }');
    const sent = call(`/v1/hooks/${host.id}/hook1/tok%2Fen?x=1`, {
      method: "POST",
      headers: signed,
      body,
    });
    const { head, body: received } = hookFrame((await control.next()) as ArrayBuffer);
    expect(head.path).toBe("/api/hooks/hook1/tok%2Fen?x=1");
    expect(head.method).toBe("POST");
    expect(received).toEqual(body);
    expect(head.headers["x-hub-signature-256"]).toBe("sha256=abc123");
    expect(head.headers.cookie).toBeUndefined();
    expect(head.headers["cf-connecting-ip"]).toBeUndefined();
    // plxd checked the signature and refused it.
    control.ws.send(JSON.stringify({ t: "hook", id: head.id, status: 401, body: { error: "invalid_signature" } }));
    const answer = await sent;
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ error: "invalid_signature" });
  });

  it("are held while plxd is away and delivered when it's back, with the same delivery id", async () => {
    const { host } = await away();
    const held = await call(`/v1/hooks/${host.id}/hook1/token`, { method: "POST", body: "one" });
    expect(held.status).toBe(202);
    expect(await held.json()).toEqual({ queued: true });

    const { control } = await connectHost(host);
    expect(JSON.parse((await control.next()) as string)).toEqual({ t: "ready", check: true });
    const { head, body } = hookFrame((await control.next()) as ArrayBuffer);
    expect(new TextDecoder().decode(body)).toBe("one");
    control.ws.send(JSON.stringify({ t: "hook", id: head.id, status: 202, body: {} }));
    await expect.poll(() => heldCount(host)).toBe(0);
  });

  it("keep a held webhook plxd answers 429 or 5xx, and try it again from the alarm", async () => {
    const { host } = await away();
    expect((await call(`/v1/hooks/${host.id}/hook1/token`, { method: "POST", body: "one" })).status).toBe(202);
    const { control } = await connectHost(host);
    await control.next(); // ready
    const first = hookFrame((await control.next()) as ArrayBuffer);
    control.ws.send(JSON.stringify({ t: "hook", id: first.head.id, status: 429, body: {} }));
    const stub = hosts.get(hosts.idFromName(host.id));
    await expect
      .poll(() =>
        runInDurableObject(stub, (_: HostRelay, state) =>
          state.storage.sql.exec<{ attempts: number }>("SELECT attempts FROM held").one().attempts,
        ),
      )
      .toBe(1);

    // Due now: the alarm sends it again with the same delivery id, and a 500 keeps it too.
    await runInDurableObject(stub, (_: HostRelay, state) => state.storage.sql.exec("UPDATE held SET retry_at = 1"));
    const alarm = runDurableObjectAlarm(stub);
    const second = hookFrame((await control.next()) as ArrayBuffer);
    expect(second.head.id).toBe(first.head.id);
    control.ws.send(JSON.stringify({ t: "hook", id: second.head.id, status: 500, body: {} }));
    await alarm;
    expect(await heldCount(host)).toBe(1);

    await runInDurableObject(stub, (_: HostRelay, state) => state.storage.sql.exec("UPDATE held SET retry_at = 1"));
    const again = runDurableObjectAlarm(stub);
    const third = hookFrame((await control.next()) as ArrayBuffer);
    control.ws.send(JSON.stringify({ t: "hook", id: third.head.id, status: 404, body: {} }));
    await again;
    expect(await heldCount(host)).toBe(0);
  });

  it("refuse unlisted URLs, bodies over 1 MiB, and hosts nobody registered, holding and counting nothing", async () => {
    const { host } = await away();
    for (let i = 0; i < LIMITS.hookUrl + 5; i++) {
      expect((await call(`/v1/hooks/${host.id}/hook1/guess${i}`, { method: "POST", body: "x" })).status).toBe(404);
    }
    const big = await call(`/v1/hooks/${host.id}/hook1/token`, {
      method: "POST",
      body: new Uint8Array(MAX_HOOK_BYTES + 1),
    });
    expect(big.status).toBe(413);
    expect(await heldCount(host)).toBe(0);
    // The real sender's budget is untouched.
    expect((await call(`/v1/hooks/${host.id}/hook1/token`, { method: "POST" })).status).toBe(202);
    const nobody = await newHost();
    expect((await call(`/v1/hooks/${nobody.id}/hook1/token`, { method: "POST" })).status).toBe(404);
    expect(((await socket(`/v1/hosts/${nobody.id}/host`)) as Response).status).toBe(404);
    const stored = await runInDurableObject(hosts.get(hosts.idFromName(nobody.id)), async (_: HostRelay, state) => ({
      keys: (await state.storage.list()).size,
      tables: state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'held'").toArray().length,
    }));
    expect(stored).toEqual({ keys: 0, tables: 0 });
  });
});

describe("held webhook retries", () => {
  it("wake no sooner than the oldest webhook of a hook is due, however many wait behind it", async () => {
    const { host, control } = await online();
    await serveHooks(host, control, [["hook1", "token"]]);
    const stub = hosts.get(hosts.idFromName(host.id));
    const now = Date.now();
    const due = now + 60_000;
    // The oldest waits a minute; the ones behind it look overdue, as after timeouts.
    await runInDurableObject(stub, (relay: HostRelay) => {
      const sql = (relay as unknown as { held(): SqlStorage }).held();
      const head = (id: string) => JSON.stringify({ id, method: "POST", path: "/api/hooks/hook1/token", headers: {} });
      sql.exec("INSERT INTO held (id, received, hook, size, head, body, attempts, retry_at) VALUES ('a', ?, 'hook1', 0, ?, x'', 1, ?)", now - 3, head("a"), due);
      sql.exec("INSERT INTO held (id, received, hook, size, head, body, retry_at) VALUES ('b', ?, 'hook1', 0, ?, x'', 1)", now - 2, head("b"));
      sql.exec("INSERT INTO held (id, received, hook, size, head, body, retry_at) VALUES ('c', ?, 'hook1', 0, ?, x'', 1)", now - 1, head("c"));
    });
    const alarm = () => runInDurableObject(stub, (_: HostRelay, state) => state.storage.getAlarm());
    await runInDurableObject(stub, (relay: HostRelay) => (relay as unknown as { schedule(): Promise<void> }).schedule());
    expect(await alarm()).toBeGreaterThanOrEqual(due);
    // Woken early anyway, it delivers nothing and sets the same alarm, not one in the past.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await alarm()).toBeGreaterThanOrEqual(due);
    expect(await heldCount(host)).toBe(3);
    // Nothing was sent ahead of the oldest.
    const sent = await Promise.race([control.next(), new Promise((r) => setTimeout(() => r("none"), 200))]);
    expect(sent).toBe("none");
  });
});

describe("rate limits", () => {
  it("limit each hook URL, a host's stream opens, and a user's signed-in requests", async () => {
    const { host } = await away();
    for (let i = 0; i < LIMITS.hookUrl; i++) {
      expect((await call(`/v1/hooks/${host.id}/hook1/token`, { method: "POST" })).status).toBe(202);
    }
    expect((await call(`/v1/hooks/${host.id}/hook1/token`, { method: "POST" })).status).toBe(429);

    // A ticket and an open with a token count alike: 30 a host a minute.
    const ticketed = await online();
    for (let i = 0; i < LIMITS.opens - 1; i++) {
      expect((await call(`/v1/hosts/${ticketed.host.id}/tickets`, { method: "POST", token: ticketed.token })).status).toBe(200);
    }
    opened(await connect(ticketed.host, ticketed.token));
    const over = await connect(ticketed.host, ticketed.token);
    expect(over instanceof Response && over.status).toBe(429);
    expect((await call(`/v1/hosts/${ticketed.host.id}/tickets`, { method: "POST", token: ticketed.token })).status).toBe(429);

    const token = await session("user_busy");
    for (let i = 0; i < USER_LIMITS.requests; i++) {
      expect((await call("/v1/hosts", { token })).status).toBe(200);
    }
    expect((await call("/v1/hosts", { token })).status).toBe(429);
    expect((await call("/v1/hosts", { token: await session("user_calm") })).status).toBe(200);
  });

  it("lets no client reach a host's object before the anonymous limit answers, whatever its token", async () => {
    const { host, token, control } = await online();
    control.ws.send(JSON.stringify({ t: "spare" }));
    const spare = JSON.parse((await control.next()) as string) as Open;
    const side = opened(await join(host, spare));
    const open = vi.spyOn(HostRelay.prototype, "open");
    // The limit answers when the test says, long after the token's check is done.
    const attempt = (bearer: string) => {
      let answer!: (outcome: { success: boolean }) => void;
      const ANON = { limit: () => new Promise<{ success: boolean }>((resolve) => (answer = resolve)) };
      const response = worker.fetch(
        new Request(`${BASE}/v1/hosts/${host.id}/connect`, { headers: { upgrade: "websocket", authorization: `Bearer ${bearer}` } }),
        { ...testEnv, ANON } as Env,
      );
      return { response, answer };
    };
    try {
      const held = attempt(token);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(open).not.toHaveBeenCalled();
      held.answer({ success: false });
      expect((await held.response).status).toBe(429);
      // A bad token within the limit is refused as before, and the limit's refusal comes first.
      const forged = attempt(`${token}x`);
      forged.answer({ success: true });
      expect((await forged.response).status).toBe(401);
      const both = attempt(`${token}x`);
      both.answer({ success: false });
      expect((await both.response).status).toBe(429);
      expect(open).not.toHaveBeenCalled();
      expect(await openStreams(host)).toEqual({ [spare.stream]: { spare: true } });

      const allowed = attempt(token);
      allowed.answer({ success: true });
      const response = await allowed.response;
      expect(response.status).toBe(101);
      expect(open).toHaveBeenCalledTimes(1);
      response.webSocket!.accept();
      expect(await side.next()).toBe("ready");
    } finally {
      open.mockRestore();
    }
  });

  it("count only control connections with a valid proof, so strangers can't lock plxd out", async () => {
    const { host } = await online();
    // Strangers who know the host id, from a webhook URL, get no socket at all.
    for (let i = 0; i < LIMITS.hostConnect + 4; i++) {
      const stranger = await socket(`/v1/hosts/${host.id}/host`);
      expect(stranger instanceof Response && stranger.status).toBe(401);
    }
    const { control } = await connectHost(host);
    expect(JSON.parse((await control.next()) as string)).toEqual({ t: "ready", check: true });
    // plxd's own reconnects are what count.
    for (let i = 2; i < LIMITS.hostConnect; i++) await (await connectHost(host)).control.next();
    const over = await hostSocket(host, await hostProof(host));
    expect(over instanceof Response && over.status).toBe(429);
  });
});

describe("a device's removal", () => {
  /** Whether nothing arrives on `control` for a moment. Its last read: it holds the next message. */
  const silent = (control: Socket) =>
    Promise.race([
      control.next().then(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 200)),
    ]);

  it("goes as sent to its user's other online hosts only, and is kept for none", async () => {
    const user = `user_${crypto.randomUUID()}`;
    const from = await online(user);
    const peer = await online(user);
    const stranger = await online();
    const away = await newHost();
    expect((await register(away, from.token)).status).toBe(200);

    from.control.ws.send(JSON.stringify({ t: "removed", statement: "opaque" }));
    expect(JSON.parse((await peer.control.next()) as string)).toEqual({
      t: "removed",
      statement: "opaque",
    });
    expect(await silent(from.control)).toBe(true);
    expect(await silent(stranger.control)).toBe(true);

    const { control } = await connectHost(away);
    expect(JSON.parse((await control.next()) as string)).toEqual({ t: "ready", check: true });
    expect(await silent(control)).toBe(true);
  });

  it("drops a statement past its size or rate", async () => {
    const user = `user_${crypto.randomUUID()}`;
    const from = await online(user);
    const peer = await online(user);
    const send = (statement: unknown) =>
      from.control.ws.send(JSON.stringify({ t: "removed", statement }));

    send("x".repeat(MAX_REMOVAL + 1));
    send(7);
    send("first");
    expect(JSON.parse((await peer.control.next()) as string).statement).toBe("first");

    for (let sent = 1; sent < LIMITS.removals; sent++) send(String(sent));
    for (let sent = 1; sent < LIMITS.removals; sent++)
      expect(JSON.parse((await peer.control.next()) as string).statement).toBe(String(sent));
    send("over");
    expect(await silent(peer.control)).toBe(true);
  });
});

describe("a list that changed (PLX-2016)", () => {
  type List = { hosts: { hostId: string; online: boolean }[]; removed: string[]; watching?: true };

  /** The list as plxd `watcher` reads it for its app. */
  const read = async (token: string, watcher: string) =>
    (await (await call("/v1/hosts", { token, headers: { [WATCH_HEADER]: watcher } })).json()) as List;

  /** A moment in which word that shouldn't come would. */
  const moment = () => new Promise((resolve) => setTimeout(resolve, 200));

  /** Two online hosts of one account, whose first reads the list for its app. */
  async function pair() {
    const user = `user_${crypto.randomUUID()}`;
    const reader = await online(user);
    const other = await online(user);
    await expect.poll(() => reader.control.told).toBe(1);
    expect((await read(reader.token, reader.host.id)).watching).toBe(true);
    reader.control.told = 0;
    return { user, reader, other };
  }

  it("tells the plxd that read it when a host goes and comes back, once until it reads again", async () => {
    const { reader, other } = await pair();
    const listed = async () => {
      const { hosts } = await read(reader.token, reader.host.id);
      return hosts.find((host) => host.hostId === other.host.id)!.online;
    };

    other.control.ws.close();
    await expect.poll(() => reader.control.told).toBe(1);
    // Its app hasn't read the list since, so this return and another drop are no news.
    const { control } = await connectHost(other.host);
    control.ws.close();
    await moment();
    expect(reader.control.told).toBe(1);

    expect(await listed()).toBe(false);
    const back = await connectHost(other.host);
    await expect.poll(() => reader.control.told).toBe(2);
    expect(await listed()).toBe(true);

    // The one that went never read the list, so it's told nothing.
    reader.control.ws.close();
    await moment();
    expect(back.control.told).toBe(0);
  });

  it("tells it of a drop after the host's object was evicted, and not once its app is long gone", async () => {
    const { reader, other } = await pair();
    const object = hosts.get(hosts.idFromName(other.host.id));
    await evictDurableObject(object);
    other.control.ws.close();
    await expect.poll(() => reader.control.told).toBe(1);

    await read(reader.token, reader.host.id);
    await runInDurableObject(object, async (_: HostRelay, state) => {
      const watchers = (await state.storage.get<Record<string, number>>("watchers"))!;
      expect(watchers[reader.host.id]! - Date.now()).toBeGreaterThan(WATCH / 2);
      await state.storage.put("watchers", { [reader.host.id]: Date.now() - 1 });
    });
    await connectHost(other.host);
    await moment();
    expect(reader.control.told).toBe(1);
  });

  it("remembers it for an hour from a read, saved again only once half of that is gone", async () => {
    const { reader, other } = await pair();
    const object = hosts.get(hosts.idFromName(other.host.id));
    /** How long it's remembered after a read, when `left` remained before. */
    const after = async (left: number) => {
      await runInDurableObject(object, (_: HostRelay, state) => state.storage.put("watchers", { [reader.host.id]: Date.now() + left }));
      await read(reader.token, reader.host.id);
      return runInDurableObject(object, async (_: HostRelay, state) => {
        const watchers = (await state.storage.get<Record<string, number>>("watchers"))!;
        return watchers[reader.host.id]! - Date.now();
      });
    };
    const minute = 60_000;
    expect(await after(WATCH / 2 - minute)).toBeGreaterThan(WATCH - minute);
    expect(await after(WATCH / 2 + minute)).toBeLessThanOrEqual(WATCH / 2 + minute);
  });

  it("tells the account's other hosts of a new one and of one removed, and no one else", async () => {
    const { reader, other } = await pair();
    const stranger = await online();
    other.control.told = 0;

    const added = await newHost();
    expect((await register(added, reader.token)).status).toBe(200);
    await expect.poll(() => [reader.control.told, other.control.told]).toEqual([1, 1]);
    // The same user registering it again changes nothing.
    expect((await register(added, reader.token)).status).toBe(200);
    await moment();
    expect(reader.control.told).toBe(1);

    expect((await call(`/v1/hosts/${added.id}`, { method: "DELETE", token: reader.token })).status).toBe(200);
    await expect.poll(() => [reader.control.told, other.control.told]).toEqual([2, 2]);
    expect(stranger.control.told).toBe(0);
  });

  it("tells them of one removed when the first call to the account's object, and the first to theirs, fails", async () => {
    const { reader, other } = await pair();
    const added = await newHost();
    expect((await register(added, reader.token)).status).toBe(200);
    await expect.poll(() => [reader.control.told, other.control.told]).toEqual([1, 1]);

    const lost = () => {
      throw new Error("Network connection lost.");
    };
    const { left } = UserAccount.prototype;
    const spies = [
      vi.spyOn(UserAccount.prototype, "left").mockImplementationOnce(function (this: UserAccount, id) {
        left.call(this, id);
        vi.spyOn(UserAccount.prototype, "hosts").mockImplementationOnce(lost);
      }),
      vi.spyOn(HostRelay.prototype, "tellHosts").mockImplementationOnce(lost),
      vi.spyOn(console, "error").mockImplementation(() => {}),
    ];
    try {
      expect((await call(`/v1/hosts/${added.id}`, { method: "DELETE", token: reader.token })).status).toBe(200);
      await expect.poll(() => [reader.control.told, other.control.told]).toEqual([2, 2]);
    } finally {
      for (const spy of [...spies, vi.mocked(UserAccount.prototype.hosts)]) spy.mockRestore();
    }
  });

  it("tells the old account's other hosts when one registers under another account", async () => {
    const { reader } = await pair();
    const stranger = await online();
    // Never online, so its going is no drop, which would tell them too.
    const moving = await newHost();
    expect((await register(moving, reader.token)).status).toBe(200);
    await expect.poll(() => reader.control.told).toBe(1);
    expect((await register(moving, stranger.token)).status).toBe(200);
    await expect.poll(() => [reader.control.told, stranger.control.told]).toEqual([2, 1]);
  });

  it("tells every host of the account, itself too, when one nears its daily limit", async () => {
    const { reader, other } = await pair();
    other.control.told = 0;
    const object = hosts.get(hosts.idFromName(other.host.id));
    const carry = (bytes: number) =>
      runInDurableObject(object, (relay: HostRelay) => (relay as unknown as { count(bytes: number): Promise<boolean> }).count(bytes));
    await carry(MAX_DAILY_BYTES * NEAR_CAP - 1);
    await moment();
    expect(reader.control.told).toBe(0);
    await carry(1);
    await expect.poll(() => other.control.told).toBe(1);
    await carry(1);
    await moment();
    expect(other.control.told).toBe(1);
    expect(reader.control.told).toBeGreaterThan(0);
  });

  it("tells no host that isn't on the account, whoever it says it is", async () => {
    const { reader, other } = await pair();
    const stranger = await online();
    // Another account's host, named by this user, and this one's, named by another user.
    expect((await read(reader.token, stranger.host.id)).watching).toBeUndefined();
    expect(await read(stranger.token, reader.host.id)).toMatchObject({
      hosts: [{ hostId: stranger.host.id }],
      removed: [],
    });
    expect((await (await call("/v1/hosts", { token: reader.token })).json()) as List).not.toHaveProperty("watching");

    // One removed from the account since it read the list hears nothing more.
    const { reader: gone, other: stays } = await pair();
    await call(`/v1/hosts/${gone.host.id}`, { method: "DELETE", token: gone.token });
    expect((await register(gone.host, stranger.token)).status).toBe(200);
    const { control } = await connectHost(gone.host);
    stays.control.ws.close();
    other.control.ws.close();
    await expect.poll(() => reader.control.told).toBe(1);
    await moment();
    expect([control.told, stranger.control.told]).toEqual([0, 1]);
  });

  it("costs one request to the account's object and one to each host's", async () => {
    const { reader } = await pair();
    const allow = vi.spyOn(UserAccount.prototype, "allow");
    const listed = vi.spyOn(UserAccount.prototype, "hosts");
    const removed = vi.spyOn(UserAccount.prototype, "removed");
    try {
      await read(reader.token, reader.host.id);
      expect(allow).toHaveBeenCalledTimes(1);
      // An object still on older code during a deploy ignores what it's asked and answers `true`.
      allow.mockReturnValueOnce(true);
      expect((await read(reader.token, reader.host.id)).hosts).toHaveLength(2);
      expect([listed.mock.calls.length, removed.mock.calls.length]).toEqual([2, 2]);
    } finally {
      for (const spy of [allow, listed, removed]) spy.mockRestore();
    }
  });
});

describe("removing hosts", () => {
  it("lets a user remove their own host, and no one else's, which frees its slot", async () => {
    const token = await session("user_remover");
    const hostsOf = async () =>
      ((await (await call("/v1/hosts", { token })).json()) as { hosts: { hostId: string }[] }).hosts;
    const mine = await Promise.all(Array.from({ length: MAX_HOSTS }, () => newHost()));
    for (const host of mine) expect((await register(host, token)).status).toBe(200);
    expect((await register(await newHost(), token)).status).toBe(403);

    const intruder = await session("user_intruder");
    expect((await call(`/v1/hosts/${mine[0]!.id}`, { method: "DELETE", token: intruder })).status).toBe(404);
    expect(await hostsOf()).toHaveLength(MAX_HOSTS);

    expect((await call(`/v1/hosts/${mine[0]!.id}`, { method: "DELETE", token })).status).toBe(200);
    expect((await hostsOf()).map((h) => h.hostId)).not.toContain(mine[0]!.id);
    expect((await call(`/v1/hosts/${mine[0]!.id}/tickets`, { method: "POST", token })).status).toBe(404);
    const stored = await runInDurableObject(hosts.get(hosts.idFromName(mine[0]!.id)), async (_: HostRelay, state) =>
      (await state.storage.list()).size,
    );
    expect(stored).toBe(0);
    expect((await register(await newHost(), token)).status).toBe(200);
  });

  it("lists a host as removed until it registers under that user again", async () => {
    const token = await session("user_marks");
    const removed = async (as = token) =>
      ((await (await call("/v1/hosts", { token: as })).json()) as { removed: string[] }).removed;
    const host = await newHost();
    expect((await register(host, token)).status).toBe(200);
    expect(await removed()).toEqual([]);

    expect((await call(`/v1/hosts/${host.id}`, { method: "DELETE", token })).status).toBe(200);
    expect(await removed()).toEqual([host.id]);
    // Registering, here by the key's holder, brings it back.
    expect((await register(host, token)).status).toBe(200);
    expect(await removed()).toEqual([]);

    // Another user's Remove marks only their own list.
    const other = await session("user_marks_other");
    expect((await call(`/v1/hosts/${host.id}`, { method: "DELETE", token: other })).status).toBe(404);
    expect(await removed()).toEqual([]);
    expect(await removed(other)).toEqual([host.id]);

    // Moving to another user leaves this account, as removing does.
    expect((await register(host, other)).status).toBe(200);
    expect(await removed()).toEqual([host.id]);
    expect(await removed(other)).toEqual([]);
  });
});

describe("a Clerk outage", () => {
  it("answers 503, not 401, when Clerk's keys can't be read, and 401 for what isn't a token", async () => {
    const env = {
      ...testEnv,
      CLERK_JWKS: undefined,
      CLERK_ISSUER: "https://clerk-down.test",
      CLERK_JWKS_URL: "http://127.0.0.1:1/jwks",
    } as Env;
    const list = (token: string) =>
      worker.fetch(
        new Request(`${BASE}/v1/hosts`, { headers: { authorization: `Bearer ${token}` } }),
        env,
      );
    const down = await list(await session("user_clerk_down", { iss: "https://clerk-down.test" }));
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ error: "clerk_unreachable" });
    expect((await list("not-a-jwt")).status).toBe(401);
  });
});

describe("cost ceilings", () => {
  it("cap the hosts one user registers, even when they register at once", async () => {
    const token = await session("user_many");
    const hosts = await Promise.all(Array.from({ length: 2 * MAX_HOSTS }, () => newHost()));
    const statuses = (await Promise.all(hosts.map((host) => register(host, token)))).map((r) => r.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(MAX_HOSTS);
    expect(statuses.filter((status) => status === 403)).toHaveLength(MAX_HOSTS);
    const listed = (await (await call("/v1/hosts", { token })).json()) as { hosts: unknown[] };
    expect(listed.hosts).toHaveLength(MAX_HOSTS);
  });

  it("cap a host's open streams at 16, its spare included", async () => {
    const { host, token, control } = await online();
    control.ws.send(JSON.stringify({ t: "spare" }));
    await control.next();
    for (let i = 1; i < MAX_STREAMS; i++) opened(await connect(host, token));
    // The 16th took the spare; the 17th finds none and no room.
    opened(await connect(host, token));
    const over = await connect(host, token);
    expect(over instanceof Response && over.status).toBe(429);
    expect(Object.keys(await openStreams(host))).toHaveLength(MAX_STREAMS);
  });

  it("cap a host's open streams at 16 when clients connect at once, its spare included", async () => {
    const { host, token, control } = await online();
    control.ws.send(JSON.stringify({ t: "spare" }));
    const spare = JSON.parse((await control.next()) as string) as Open;
    opened(await join(host, spare));
    const results = await Promise.all(Array.from({ length: MAX_STREAMS + 4 }, () => connect(host, token)));
    const refused = results.filter((result): result is Response => result instanceof Response);
    expect(results.length - refused.length).toBe(MAX_STREAMS);
    for (const response of refused) {
      expect(response.status).toBe(429);
      expect(await response.json()).toEqual({ error: "too_many_streams" });
    }
    const counted = await openStreams(host);
    expect(Object.keys(counted)).toHaveLength(MAX_STREAMS);
    // One client has the spare, and no stream is left marked as one.
    expect(counted[spare.stream]).toEqual({});
    expect(Object.values(counted).filter((entry) => entry.spare)).toEqual([]);
  });

  it("cap a host's open streams at 16 across a reconnect, and free only those plxd no longer holds", async () => {
    const { host, token, control } = await online();
    const ids: string[] = [];
    for (let i = 0; i < MAX_STREAMS; i++) {
      opened(await connect(host, token));
      const open = JSON.parse((await control.next()) as string) as Open;
      opened(await join(host, open));
      ids.push(open.stream);
    }
    const { control: all } = await connectHost(host, ids);
    await all.next();
    const over = await connect(host, token);
    expect(over instanceof Response && over.status).toBe(429);
    expect(Object.keys(await openStreams(host))).toHaveLength(MAX_STREAMS);

    const { control: fewer } = await connectHost(host, ids.slice(1));
    await fewer.next();
    expect(Object.keys(await openStreams(host))).toHaveLength(MAX_STREAMS - 1);
    opened(await connect(host, token));
    expect(Object.keys(await openStreams(host))).toHaveLength(MAX_STREAMS);
  });

  it("count each stream frame as at least 16 KiB, reported every 8 MiB, and close every stream past a host's daily bytes", async () => {
    const { host, token, control } = await online();
    const ends = [];
    for (let i = 0; i < 2; i++) {
      const client = opened(await connect(host, token));
      const open = JSON.parse((await control.next()) as string) as Open;
      const side = opened(await join(host, open));
      await client.next();
      await side.next();
      ends.push({ client, side, open });
    }
    const [first, second] = ends as [(typeof ends)[0], (typeof ends)[0]];
    await runInDurableObject(hosts.get(hosts.idFromName(host.id)), async (relay: HostRelay, state) => {
      const day = new Date().toISOString().slice(0, 10);
      await state.storage.put("traffic", { day, bytes: MAX_DAILY_BYTES - REPORT_BYTES + 1 });
      (relay as unknown as { traffic?: object }).traffic = undefined;
    });
    // Two frames short of a report: each one-byte frame counts as 16 KiB.
    await runInDurableObject(streamObject(first.open.stream), (relay: StreamRelay) => {
      (relay as unknown as { unreported: number }).unreported = REPORT_BYTES - 2 * MIN_FRAME_BYTES;
    });
    first.client.ws.send(new Uint8Array([0]));
    expect(new Uint8Array((await first.side.next()) as ArrayBuffer)).toEqual(new Uint8Array([0]));
    // This one reports 8 MiB, which spends the day, so both streams close.
    first.client.ws.send(new Uint8Array([1]));
    expect(await first.client.closed).toBe(4429);
    expect(await second.client.closed).toBe(4429);
    expect(await second.side.closed).toBe(4429);
    const refused = await connect(host, token);
    expect(refused instanceof Response && refused.status).toBe(429);
    expect((await call(`/v1/hosts/${host.id}/tickets`, { method: "POST", token })).status).toBe(429);
  });

  it("keep a stream's unreported count across hibernation", async () => {
    const { host, token, control } = await online();
    const client = opened(await connect(host, token));
    const open = JSON.parse((await control.next()) as string) as Open;
    const side = opened(await join(host, open));
    await client.next();
    await side.next();
    const send = async (byte: number) => {
      client.ws.send(new Uint8Array([byte]));
      expect(new Uint8Array((await side.next()) as ArrayBuffer)).toEqual(new Uint8Array([byte]));
    };
    for (let i = 0; i < 3; i++) await send(i);
    // Its in-memory state goes; the WebSockets hibernate, open.
    await evictDurableObject(streamObject(open.stream));
    await send(3);
    client.ws.close(1000);
    await side.closed;
    const traffic = () =>
      runInDurableObject(hosts.get(hosts.idFromName(host.id)), async (_: HostRelay, state) =>
        (await state.storage.get<{ bytes: number }>("traffic"))?.bytes,
      );
    await expect.poll(traffic).toBe(4 * MIN_FRAME_BYTES);
  });

  it("key anonymous limits by IPv4 address or IPv6 /64", () => {
    expect(network("203.0.113.9")).toBe("203.0.113.9");
    expect(network("2001:db8:a:b:1:2:3:4")).toBe("2001:db8:a:b");
    expect(network("2001:0DB8:000a::1")).toBe("2001:db8:a:0");
    expect(network("::1")).toBe("0:0:0:0");
  });
});

describe("push", () => {
  it("reaches only the host's own user's devices, with no thread content", async () => {
    const { control } = await online("user_a");
    const mine = "a".repeat(64);
    const theirs = "b".repeat(64);
    await call("/v1/devices", { method: "POST", token: await session("user_a"), body: JSON.stringify({ token: mine }) });
    await call("/v1/devices", { method: "POST", token: await session("user_b"), body: JSON.stringify({ token: theirs }) });
    expect(
      (await call("/v1/devices", { method: "POST", token: await session("user_a"), body: '{"token":"nope"}' })).status,
    ).toBe(400);
    control.ws.send(JSON.stringify({ t: "push", run: "run-1", state: "needsYou" }));
    control.ws.send(JSON.stringify({ t: "push", run: "run-1", state: "secret text" }));
    const outbox = (user: string) =>
      runInDurableObject(users.get(users.idFromName(account(user))), (it: UserAccount) => it.outbox);
    await expect.poll(() => outbox("user_a")).toHaveLength(1);
    const [sent] = await outbox("user_a");
    expect(sent!.device).toBe(mine);
    expect(sent!.notification).toMatchObject({ run: "run-1", state: "needsYou" });
    expect(await outbox("user_b")).toEqual([]);
  });

  it("carries `sealed` unread to the extension, and drops one past the cap", async () => {
    const { control } = await online("user_c");
    const device = "d".repeat(64);
    await call("/v1/devices", { method: "POST", token: await session("user_c"), body: JSON.stringify({ token: device }) });
    const sealed = "not-base64!".repeat(10);
    control.ws.send(JSON.stringify({ t: "push", run: "run-1", state: "done", sealed }));
    control.ws.send(JSON.stringify({ t: "push", run: "run-2", state: "done", sealed: "x".repeat(MAX_SEALED + 1) }));
    const outbox = () => runInDurableObject(users.get(users.idFromName(account("user_c"))), (it: UserAccount) => it.outbox);
    await expect.poll(outbox).toHaveLength(2);
    const [opened, plain] = await outbox();
    expect(opened!.notification.sealed).toBe(sealed);
    expect(plain!.notification.run).toBe("run-2");
    expect(plain!.notification.sealed).toBeUndefined();

    const payload = apnsPayload(opened!.notification);
    expect(payload.aps["mutable-content"]).toBe(1);
    expect(payload.aps.alert.body).toBe("A thread finished.");
    expect(payload.body.sealed).toBe(sealed);
    // Without it the extension doesn't wake.
    expect(apnsPayload(plain!.notification).aps).not.toHaveProperty("mutable-content");
  });

  it("gives a guest's message a notification of its own, beside the thread's", async () => {
    const { control } = await online("user_e");
    const device = "e".repeat(64);
    await call("/v1/devices", { method: "POST", token: await session("user_e"), body: JSON.stringify({ token: device }) });
    control.ws.send(JSON.stringify({ t: "push", run: "run-1", state: "needsYou" }));
    control.ws.send(JSON.stringify({ t: "push", run: "run-1", state: "needsYou", guest: true }));
    const outbox = () => runInDurableObject(users.get(users.idFromName(account("user_e"))), (it: UserAccount) => it.outbox);
    await expect.poll(outbox).toHaveLength(2);
    const tags = (await outbox()).map((sent) => fcmMessage(device, sent.notification).message.data.tag);
    expect(tags).toEqual(["run-1:needsYou", "run-1:guest"]);
  });

  it("signs with the APNs key and falls back to sandbox for a development build's token", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const der = (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer;
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...new Uint8Array(der)))}\n-----END PRIVATE KEY-----`;
    const env = { APNS_KEY: pem, APNS_KEY_ID: "KEYID12345", APNS_TEAM_ID: "TEAM123456" } as Env;
    const device = "c".repeat(64);
    const notification = { hostId: "host-1", run: "run-1", state: "done" } as const;

    // Production refuses a sandbox token, then sandbox takes it.
    const seen: Request[] = [];
    const sandboxOnly = async (url: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(url, init);
      seen.push(request);
      return request.url.includes("sandbox")
        ? new Response(null, { status: 200 })
        : Response.json({ reason: "BadDeviceToken" }, { status: 400 });
    };
    expect(await sendApns(env, device, notification, sandboxOnly as typeof fetch)).toBe("sent");
    expect(seen.map((r) => new URL(r.url).host)).toEqual(["api.push.apple.com", "api.sandbox.push.apple.com"]);
    const [request] = seen;
    expect(new URL(request!.url).pathname).toBe(`/3/device/${device}`);
    expect(request!.headers.get("apns-topic")).toBe("dev.parallax.mobile");
    expect(request!.headers.get("apns-collapse-id")).toBe("run-1:done");
    // The app reads a remote push's data from `body`.
    expect((await request!.json<{ body: unknown }>()).body).toEqual(notification);

    const [head, claims, signature] = request!.headers.get("authorization")!.replace("bearer ", "").split(".");
    expect(JSON.parse(atob(head!))).toEqual({ alg: "ES256", kid: "KEYID12345" });
    expect(JSON.parse(atob(claims!))).toMatchObject({ iss: "TEAM123456" });
    const raw = Uint8Array.from(atob(signature!.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    expect(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        pair.publicKey,
        raw,
        new TextEncoder().encode(`${head}.${claims}`),
      ),
    ).toBe(true);

    // A token both servers refuse is gone.
    const neither = async () => Response.json({ reason: "BadDeviceToken" }, { status: 400 });
    expect(await sendApns(env, device, notification, neither as typeof fetch)).toBe("gone");
  });
});

describe("android push", () => {
  const fcmToken = `cAbC-123_x:${"APA91b".repeat(25)}`;

  it("keeps an Android device's FCM token as given, beside iOS's, and sends it the same notification", async () => {
    const { control } = await online("user_android");
    const token = await session("user_android");
    const add = (body: object) => call("/v1/devices", { method: "POST", token, body: JSON.stringify(body) });
    expect((await add({ token: fcmToken, platform: "android" })).status).toBe(200);
    expect((await add({ token: "short", platform: "android" })).status).toBe(400);
    expect((await add({ token: "e".repeat(64) })).status).toBe(200);
    control.ws.send(JSON.stringify({ t: "push", run: "run-1", state: "needsYou", sealed: "abc" }));
    const outbox = () => runInDurableObject(users.get(users.idFromName(account("user_android"))), (it: UserAccount) => it.outbox);
    await expect.poll(outbox).toHaveLength(2);
    expect((await outbox()).map((s) => s.device)).toEqual([`fcm:${fcmToken}`, "e".repeat(64)]);
    expect((await outbox())[0]!.notification).toMatchObject({ run: "run-1", state: "needsYou", sealed: "abc" });
  });

  it("signs in to Google with the service account, sends data only, and drops a token FCM retired", async () => {
    const pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const der = (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer;
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...new Uint8Array(der)))}\n-----END PRIVATE KEY-----\n`;
    const env = {
      FCM_SERVICE_ACCOUNT: JSON.stringify({
        project_id: "parallax-test",
        client_email: `relay-fcm-${crypto.randomUUID()}@parallax-test.iam.gserviceaccount.com`,
        private_key: pem,
        token_uri: "https://oauth2.googleapis.com/token",
      }),
    } as Env;
    const notification = { hostId: "host-1", run: "run-1", state: "done", sealed: "c2VhbGVk" } as const;

    const seen: Request[] = [];
    let retired = false;
    const google = async (url: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(url, init);
      seen.push(request.clone());
      if (request.url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "ya29.test" });
      return retired
        ? Response.json({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }, { status: 404 })
        : Response.json({ name: "projects/parallax-test/messages/1" });
    };
    expect(await sendFcm(env, fcmToken, notification, google as typeof fetch)).toBe("sent");
    const [exchange, message] = seen;

    const assertion = (await exchange!.formData()).get("assertion") as string;
    const [head, claims, signature] = assertion.split(".");
    const decode = (part: string) => Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    expect(JSON.parse(atob(head!))).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(atob(claims!))).toMatchObject({ scope: "https://www.googleapis.com/auth/firebase.messaging" });
    expect(
      await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pair.publicKey, decode(signature!), new TextEncoder().encode(`${head}.${claims}`)),
    ).toBe(true);

    expect(message!.url).toBe("https://fcm.googleapis.com/v1/projects/parallax-test/messages:send");
    expect(message!.headers.get("authorization")).toBe("Bearer ya29.test");
    const sent = await message!.json<{ message: Record<string, unknown> & { data: Record<string, string> } }>();
    // No `notification`, so Android hands it to the app even while it's closed.
    expect(sent.message).not.toHaveProperty("notification");
    expect(sent.message.token).toBe(fcmToken);
    expect(sent.message.data).toEqual({
      title: "Parallax",
      message: "A thread finished.",
      tag: "run-1:done",
      body: JSON.stringify(notification),
    });

    // The access token is reused, and a retired device token is gone.
    retired = true;
    expect(await sendFcm(env, fcmToken, notification, google as typeof fetch)).toBe("gone");
    expect(seen.filter((r) => r.url.includes("oauth2"))).toHaveLength(1);
  });
});

describe("logs", () => {
  /** The relay's log lines written during `run`, parsed. */
  async function lines(run: (seen: () => Record<string, unknown>[]) => Promise<void>) {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const seen = () =>
      spy.mock.calls.flatMap(([line]) =>
        typeof line === "string" && line.startsWith('{"event"') ? [JSON.parse(line)] : [],
      );
    try {
      await run(seen);
      return seen();
    } finally {
      spy.mockRestore();
    }
  }

  it("say who closed plxd's socket and a stream's ends, with ids cut and no user or token", async () => {
    const user = `user_${crypto.randomUUID()}`;
    const { host, token, control } = await online(user);
    const short = host.id.slice(0, 8);
    const logs = await lines(async (seen) => {
      const { client, open } = await stream(host, token, control);
      opened(await join(host, open));
      client.ws.close(1000, "client done");
      await vi.waitFor(() => expect(seen().filter((l) => l.event === "socket_closed")).toHaveLength(2));
      await connectHost(host);
      await control.closed;
      await vi.waitFor(() => expect(seen().filter((l) => l.object === "host")).toHaveLength(3));
    });
    expect(logs).toEqual([
      expect.objectContaining({ event: "socket_closed", side: "client", stream: expect.stringMatching(`^${short}/.{8}$`), by: "peer", code: 1000, reason: "client done", clean: true }),
      expect.objectContaining({ event: "socket_closed", side: "host", by: "relay", code: 1000, reason: "closed" }),
      expect.objectContaining({ event: "socket_closing", object: "host", host: short, by: "relay", code: 4409, reason: "replaced" }),
      expect.objectContaining({ event: "host_connected", host: short, open_before: 1, since_last_ms: expect.any(Number) }),
      expect.objectContaining({ event: "socket_closed", object: "host", host: short, by: "relay", code: 4409, clean: true }),
    ]);
    const text = JSON.stringify(logs);
    expect(text).not.toContain(host.id);
    expect(text).not.toContain(user);
    expect(text).not.toContain(token);
  });

  it("name a client's try by the id it sent, and only by one of the fixed shape", async () => {
    const trace = "0123456789abcdef";
    const forged = [`${trace}0`, trace.toUpperCase(), "user_someone", `${trace},x`];
    const { host, token, control } = await online(`user_${crypto.randomUUID()}`);
    const short = host.id.slice(0, 8);
    const connect = (id: string, authorization = `Bearer ${token}`) =>
      socket(`/v1/hosts/${host.id}/connect`, { authorization, "x-parallax-trace": id });
    const logs = await lines(async (seen) => {
      expect(((await connect(trace, "Bearer wrong")) as Response).status).toBe(401);
      const client = opened(await connect(trace));
      opened(await join(host, JSON.parse((await control.next()) as string)));
      expect(await client.next()).toBe("ready");
      client.ws.close(1000);
      await vi.waitFor(() => expect(seen().filter((l) => l.event === "socket_closed")).toHaveLength(2));
      // Dropped, and the stream opens as without one.
      for (const id of forged) {
        const other = opened(await connect(id));
        opened(await join(host, JSON.parse((await control.next()) as string)));
        expect(await other.next()).toBe("ready");
        other.ws.close(1000);
      }
      await vi.waitFor(() => expect(seen().filter((l) => l.event === "socket_closed")).toHaveLength(2 + 2 * forged.length));
    });
    const stream = expect.stringMatching(`^${short}/.{8}$`);
    expect(logs.filter((line) => line.trace)).toEqual([
      { event: "client_connect", host: short, trace, status: 401, error: "unauthorized" },
      { event: "client_connect", host: short, trace, status: 101 },
      { event: "stream_ready", object: "stream", id: expect.any(String), side: "client", stream, trace },
      expect.objectContaining({ event: "socket_closed", side: "client", stream, trace }),
    ]);
    const text = JSON.stringify(logs);
    for (const id of forged) expect(text).not.toContain(id);
    expect(logs.filter((line) => line.event === "client_connect")).toHaveLength(2);
  });

  it("carry what a handler threw and throw it on, without tokens or JSON.parse's quoted input", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const reset = Object.assign(new Error(`lost ${await session("user_a")} on user_${"x".repeat(27)}`), {
        durableObjectReset: true,
        remote: true,
      });
      await expect(logged("host.alarm", () => ({ host: "abcd1234" }), () => Promise.reject(reset))).rejects.toBe(reset);
      const line = JSON.parse(spy.mock.calls[0]![0] as string);
      expect(line).toMatchObject({ event: "exception", where: "host.alarm", host: "abcd1234", name: "Error", durableObjectReset: true, remote: true });
      expect(line.message).toBe("lost [cut].[cut].[cut] on [cut]");
      expect(line.frames[0]).toMatch(/^at /);

      await expect(
        logged("host.fetch", () => ({}), () => JSON.parse('{"secret payload')),
      ).rejects.toThrow(SyntaxError);
      const syntax = spy.mock.calls[1]![0] as string;
      expect(JSON.parse(syntax).name).toBe("SyntaxError");
      expect(syntax).not.toContain("secret");
    } finally {
      spy.mockRestore();
    }
  });
});
