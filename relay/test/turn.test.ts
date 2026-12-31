// TURN credentials for sessions with no direct path (0118, PLX-1994).
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type HostRelay, LIMITS, type Mark } from "../src/host";
import { DAILY_GB, turnMeter } from "../src/meter";
import { TURN_TTL } from "../src/turn";
import type { UserAccount } from "../src/user";
import { connectHost, newHost, opened, register, session, type Socket, socket, testEnv } from "./helpers";
import { cloudflare, metering, TURN_SECRETS } from "./turn-cloudflare";

const ISSUED = { username: "user-1", credential: "secret-1" };

let world: ReturnType<typeof cloudflare>;
beforeEach(async () => {
  world = cloudflare();
  await metering(turnMeter(testEnv)).check();
  world.requests = [];
});
afterEach(() => vi.unstubAllGlobals());

const next = async (control: Socket) => JSON.parse((await control.next()) as string);

/** A connected host with a client's stream, on a relay with the UDP relay's secrets that lists the
 *  host's account, but for `secrets`. */
async function online(secrets: Record<string, string | undefined> = {}) {
  const user = `turn_${crypto.randomUUID()}`;
  const host = await newHost();
  const token = await session(user);
  expect((await register(host, token)).status).toBe(200);
  const relay = testEnv.HOSTS.get(testEnv.HOSTS.idFromName(host.id));
  const owner = await runInDurableObject(relay, async (instance: HostRelay, state) => {
    const held = instance as unknown as { env: object };
    held.env = { ...held.env, ...TURN_SECRETS, TURN_USERS: `user_other, ${user}`, ...secrets };
    return (await state.storage.get<{ user: string }>("owner"))!.user;
  });
  const account = testEnv.USERS.idFromName(owner).toString();
  const { control } = await connectHost(host);
  const ready = await next(control);
  const connect = async () => opened(await socket(`/v1/hosts/${host.id}/connect`, { authorization: `Bearer ${token}` }));
  const client = await connect();
  const { stream } = (await next(control)) as { stream: string };
  const ask = async (id: string = stream) => {
    control.ws.send(JSON.stringify({ t: "turn", stream: id }));
    return next(control);
  };
  /** Ends the client's stream and opens another, whose id it answers. */
  const reconnect = async () => {
    client.ws.close();
    const streams = () => runInDurableObject(relay, (_: HostRelay, state) => state.storage.get<object>("streams"));
    await expect.poll(streams).not.toHaveProperty(stream);
    await connect();
    return ((await next(control)) as { stream: string }).stream;
  };
  return { user, ready, stream, ask, relay, owner, account, control, reconnect };
}

it("gives plxd a short-lived credential for its own client's stream", async () => {
  const { user, account, ready, stream, ask } = await online();
  expect(ready).toEqual({ t: "ready", check: true, turn: true });
  expect(await ask()).toEqual({ t: "turn", stream, ...ISSUED, ttl: TURN_TTL });
  const [{ url, init }] = world.requests as [{ url: string; init: RequestInit }];
  expect(url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/key/credentials/generate-ice-servers");
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer token");
  const { ttl, customIdentifier } = JSON.parse(init.body as string);
  expect(ttl).toBe(TURN_TTL);
  expect(customIdentifier).toBe(account);
  expect(customIdentifier).toMatch(/^[0-9a-f]{64}$/);
  expect(customIdentifier).not.toContain(user);
});

it.each([
  { TURN_KEY_ID: undefined },
  { TURN_KEY_API_TOKEN: undefined },
  { TURN_ACCOUNT_ID: undefined },
  { TURN_USAGE_TOKEN: undefined },
  { TURN_USERS: undefined },
  { TURN_USERS: "" },
  { TURN_USERS: " , " },
  { TURN_USERS: "user_other" },
])(
  "has no UDP relay to offer an account with %o",
  async (secrets) => {
    const { ready, stream, ask } = await online(secrets);
    expect(ready).toEqual({ t: "ready", check: true });
    expect(await ask()).toEqual({ t: "turn", stream, error: "unavailable" });
    expect(world.requests).toEqual([]);
  },
);

it("refuses a stream that isn't open here, the hosted client's, or a guest's", async () => {
  const { stream, ask, relay } = await online();
  const other = await online();
  for (const id of ["guess", "constructor", other.stream])
    expect(await ask(id)).toEqual({ t: "turn", stream: id, error: "not_found" });
  const marks: Mark[] = [{ client: "hosted" }, { guest: "A".repeat(22) }];
  for (const mark of marks) {
    await runInDurableObject(relay, (_: HostRelay, state) => state.storage.put("streams", { [stream]: { mark } }));
    expect(await ask()).toEqual({ t: "turn", stream, error: "not_found" });
  }
  expect(world.requests).toEqual([]);
});

it("gives none to an account whose hosts together used its day, by Cloudflare's count", async () => {
  const { stream, ask, account } = await online();
  world.used = [{ hour: `${new Date().toISOString().slice(0, 13)}:00:00Z`, account, into: DAILY_GB * 1e9 }];
  await turnMeter(testEnv).check();
  expect(await ask()).toEqual({ t: "turn", stream, error: "daily_limit" });
  expect(world.issued).toEqual([]);
});

it("gives none to a deleted account, not even the one its session has", async () => {
  const { stream, ask, account } = await online();
  expect(await ask()).toMatchObject(ISSUED);
  const user = testEnv.USERS.get(testEnv.USERS.idFromString(account));
  await runInDurableObject(user, (_: UserAccount, state) => state.storage.kv.put("deleted", true));
  expect(await ask()).toEqual({ t: "turn", stream, error: "unavailable" });
  expect(world.issued).toHaveLength(1);
});

it("gives none to a computer that was removed, not even the one its session has", async () => {
  const { stream, ask, relay, owner } = await online();
  expect(await ask()).toMatchObject(ISSUED);
  await runInDurableObject(relay, async (instance: HostRelay) => {
    expect(await instance.unregister(owner)).toBe(true);
    // Its socket is closed too, so this is what a request already on its way would get.
    const late = instance as unknown as { turn(stream: string): Promise<object> };
    expect(await late.turn(stream)).toEqual({ error: "unavailable" });
  });
});

it("gives the credential of a session that is over to the computer's next one, and leaves another's", async () => {
  const { stream, ask, relay, reconnect } = await online();
  // The host's other session.
  await runInDurableObject(relay, async (_: HostRelay, state) => {
    await state.storage.put("streams", { ...(await state.storage.get<object>("streams")), other: {} });
  });
  expect(await ask()).toMatchObject(ISSUED);
  expect(await ask("other")).toMatchObject({ username: "user-2" });
  // The same session, whose route died.
  expect(await ask(stream)).toMatchObject(ISSUED);
  const after = await reconnect();
  expect(after).not.toBe(stream);
  expect(await ask(after)).toMatchObject({ stream: after, ...ISSUED });
  expect(world.issued).toHaveLength(2);
  expect(world.revoked).toEqual([]);
});

it("doesn't take a session that opened while it waited for one that is over", async () => {
  const { stream, relay, control } = await online();
  let opened = false;
  await runInDurableObject(relay, (instance: HostRelay) => {
    const held = instance as unknown as { env: typeof testEnv };
    const { USERS } = held.env;
    let asked = 0;
    // The first request hears about its account only once the other session has its credential.
    const deleted = async (id: DurableObjectId) => {
      if (++asked === 1) while (!opened) await scheduler.wait(10);
      return USERS.get(id).deleted();
    };
    const users = { idFromName: (name: string) => USERS.idFromName(name), get: (id: DurableObjectId) => ({ deleted: () => deleted(id) }) };
    held.env = { ...held.env, USERS: users as unknown as typeof USERS };
  });
  control.ws.send(JSON.stringify({ t: "turn", stream }));
  await runInDurableObject(relay, async (_: HostRelay, state) => {
    await state.storage.put("streams", { ...(await state.storage.get<object>("streams")), other: {} });
  });
  control.ws.send(JSON.stringify({ t: "turn", stream: "other" }));
  expect(await next(control)).toMatchObject({ stream: "other", username: "user-1" });
  opened = true;
  expect(await next(control)).toMatchObject({ stream, username: "user-2" });
});

it("limits a host's requests each minute", async () => {
  const { ask } = await online();
  let answer: { error?: string } = {};
  for (let sent = 0; sent <= LIMITS.turns; sent++) answer = await ask();
  expect(answer.error).toBe("rate_limited");
});

it("says so when Cloudflare refuses, and logs neither the credential nor the key", async () => {
  const lines: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((line) => void lines.push(String(line)));
  world.status.issue = 403;
  const { stream, ask } = await online();
  expect(await ask()).toEqual({ t: "turn", stream, error: "failed" });
  world.status.issue = 201;
  expect(await ask()).toMatchObject(ISSUED);
  log.mockRestore();
  expect(lines.join("\n")).toContain('"event":"turn_failed","status":403');
  for (const secret of [ISSUED.username, ISSUED.credential, "keys/key", "Bearer"])
    expect(lines.join("\n")).not.toContain(secret);
});
