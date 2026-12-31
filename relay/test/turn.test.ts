// TURN credentials for sessions with no direct path (0118, PLX-1994).
import { runInDurableObject } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";

import { type HostRelay, LIMITS, type Mark } from "../src/host";
import { MAX_DAILY_TURN, TURN_TTL } from "../src/turn";
import type { UserAccount } from "../src/user";
import { connectHost, newHost, opened, register, session, type Socket, socket, testEnv } from "./helpers";

const ISSUED = { username: "user-1", credential: "secret-1" };

afterEach(() => vi.unstubAllGlobals());

/** Stands in for Cloudflare's credentials API, answering `status`. */
function cloudflare(status = 201) {
  const api = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ iceServers: [{ urls: ["stun:stun.example"] }, { urls: ["turn:turn.example"], ...ISSUED }] }, { status }),
  );
  vi.stubGlobal("fetch", api);
  return api;
}

const next = async (control: Socket) => JSON.parse((await control.next()) as string);

const KEY = { TURN_KEY_ID: "key", TURN_KEY_API_TOKEN: "token" };

/** A connected host with a client's stream, on a relay with the TURN key's secrets that lists the
 *  host's account, but for `secrets`. */
async function online(secrets: Record<string, string | undefined> = {}) {
  const user = `turn_${crypto.randomUUID()}`;
  const host = await newHost();
  const token = await session(user);
  expect((await register(host, token)).status).toBe(200);
  const relay = testEnv.HOSTS.get(testEnv.HOSTS.idFromName(host.id));
  const owner = await runInDurableObject(relay, async (instance: HostRelay, state) => {
    const held = instance as unknown as { env: object };
    held.env = { ...held.env, ...KEY, TURN_USERS: `user_other, ${user}`, ...secrets };
    return (await state.storage.get<{ user: string }>("owner"))!.user;
  });
  const account = testEnv.USERS.get(testEnv.USERS.idFromName(owner));
  const { control } = await connectHost(host);
  const ready = await next(control);
  opened(await socket(`/v1/hosts/${host.id}/connect`, { authorization: `Bearer ${token}` }));
  const { stream } = (await next(control)) as { stream: string };
  const ask = async (id: string = stream) => {
    control.ws.send(JSON.stringify({ t: "turn", stream: id }));
    return next(control);
  };
  return { user, ready, stream, ask, relay, account };
}

it("gives plxd a short-lived credential for its own client's stream", async () => {
  const api = cloudflare();
  const { user, ready, stream, ask } = await online();
  expect(ready).toEqual({ t: "ready", check: true, turn: true });
  expect(await ask()).toEqual({ t: "turn", stream, ...ISSUED, ttl: TURN_TTL });
  const [url, init] = api.mock.calls[0]!;
  expect(url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/key/credentials/generate-ice-servers");
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer token");
  const { ttl, customIdentifier } = JSON.parse(init.body as string);
  expect(ttl).toBe(TURN_TTL);
  expect(customIdentifier).toMatch(/^[0-9a-f]{64}$/);
  expect(customIdentifier).not.toContain(user);
});

it.each([
  { TURN_KEY_ID: undefined },
  { TURN_KEY_API_TOKEN: undefined },
  { TURN_USERS: undefined },
  { TURN_USERS: "" },
  { TURN_USERS: " , " },
  { TURN_USERS: "user_other" },
])(
  "has no UDP relay to offer an account with %o",
  async (secrets) => {
    const api = cloudflare();
    const { ready, stream, ask } = await online(secrets);
    expect(ready).toEqual({ t: "ready", check: true });
    expect(await ask()).toEqual({ t: "turn", stream, error: "unavailable" });
    expect(api).not.toHaveBeenCalled();
  },
);

it("refuses a stream that isn't open here, the hosted client's, or a guest's", async () => {
  const api = cloudflare();
  const { stream, ask, relay } = await online();
  const other = await online();
  for (const id of ["guess", "constructor", other.stream])
    expect(await ask(id)).toEqual({ t: "turn", stream: id, error: "not_found" });
  const marks: Mark[] = [{ client: "hosted" }, { guest: "A".repeat(22) }];
  for (const mark of marks) {
    await runInDurableObject(relay, (_: HostRelay, state) => state.storage.put("streams", { [stream]: { mark } }));
    expect(await ask()).toEqual({ t: "turn", stream, error: "not_found" });
  }
  expect(api).not.toHaveBeenCalled();
});

it("keeps an account's hosts together to a daily budget, which starts again the next day", async () => {
  const api = cloudflare();
  const { stream, ask, account } = await online();
  const spent = (day: string) =>
    runInDurableObject(account, (_: UserAccount, state) => state.storage.kv.put("turn", { day, count: MAX_DAILY_TURN }));
  const today = new Date().toISOString().slice(0, 10);
  await spent(today);
  expect(await ask()).toEqual({ t: "turn", stream, error: "daily_limit" });
  expect(api).not.toHaveBeenCalled();
  await spent(new Date(Date.parse(today) - 1).toISOString().slice(0, 10));
  expect(await ask()).toMatchObject(ISSUED);
  await runInDurableObject(account, (_: UserAccount, state) => state.storage.kv.put("deleted", true));
  expect(await ask()).toEqual({ t: "turn", stream, error: "daily_limit" });
});

it("limits a host's requests each minute", async () => {
  cloudflare();
  const { ask } = await online();
  let answer: { error?: string } = {};
  for (let sent = 0; sent <= LIMITS.turns; sent++) answer = await ask();
  expect(answer.error).toBe("rate_limited");
});

it("says so when Cloudflare refuses, and logs neither the credential nor the key", async () => {
  const lines: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((line) => void lines.push(String(line)));
  cloudflare(403);
  const { stream, ask } = await online();
  expect(await ask()).toEqual({ t: "turn", stream, error: "failed" });
  cloudflare();
  expect(await ask()).toMatchObject(ISSUED);
  log.mockRestore();
  expect(lines.join("\n")).toContain('"event":"turn_failed","status":403');
  for (const secret of [ISSUED.username, ISSUED.credential, "keys/key", "Bearer"])
    expect(lines.join("\n")).not.toContain(secret);
});
