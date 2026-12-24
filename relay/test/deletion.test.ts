import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

import { accountOf, DEVELOPMENT } from "../src/clerk";
import { base64url, sha256 } from "../src/crypto";
import { hookKey, HostRelay, registerMessage } from "../src/host";
import worker, { type Env } from "../src/index";
import { StreamRelay } from "../src/stream";
import { MAX_HOSTS, TOMBSTONE_LIFETIME, UserAccount } from "../src/user";
import {
  BASE,
  call,
  connectHost,
  type Host,
  hookFrame,
  hostProof,
  hostSocket,
  newHost,
  opened,
  peerHeader,
  register,
  session,
  type Socket,
  socket,
  testEnv,
} from "./helpers";

// What the relay does when Clerk deletes a user (PLX-1612).

/** Each instance's signing secret, in `CLERK_ISSUER`'s order. */
const [production = "", development = ""] = testEnv.CLERK_WEBHOOK_SECRETS!.split(",");
const FOREIGN = `whsec_${btoa("another endpoint's secret")}`;
const issuer = "https://clerk.test";

const deletedEvent = (id: unknown) =>
  JSON.stringify({ data: { deleted: true, id, object: "user" }, object: "event", type: "user.deleted" });

type Sent = { secret?: string; at?: number; id?: string; body?: string; headers?: Record<string, string>; query?: string };

/** A webhook as Svix sends it, signed with `secret` at `at`, in seconds. `headers` override. */
async function webhook({ secret = production, at = Math.floor(Date.now() / 1000), id = "msg_1", body = "", headers, query = "" }: Sent) {
  const key = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(atob(secret.slice("whsec_".length)), (c) => c.charCodeAt(0)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${at}.${body}`)));
  return new Request<unknown, IncomingRequestCfProperties>(`${BASE}/v1/clerk/webhook${query}`, {
    method: "POST",
    body,
    headers: {
      "svix-id": id,
      "svix-timestamp": String(at),
      "svix-signature": `v1,${btoa(String.fromCharCode(...signature))}`,
      ...headers,
    },
  });
}

/** The status the relay answers a webhook with. */
const send = async (sent: Sent, env: Env = testEnv) => (await worker.fetch(await webhook(sent), env)).status;
const deleteUser = (user: string, sent: Sent = {}) => send({ body: deletedEvent(user), ...sent });

const hostObject = (host: Host) => testEnv.HOSTS.get(testEnv.HOSTS.idFromName(host.id));
const userObject = (account: string) => testEnv.USERS.get(testEnv.USERS.idFromName(account));

/** Everything the object of `account` keeps. */
const kept = (account: string) =>
  runInDurableObject(userObject(account), async (_: UserAccount, state) => Object.fromEntries(await state.storage.list()));

/** That `host`'s object keeps nothing: no key, no table, no alarm. */
async function expectNothing(host: Host) {
  const found = await runInDurableObject(hostObject(host), async (_: HostRelay, state) => ({
    keys: [...(await state.storage.list()).keys()],
    tables: state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'held'").toArray(),
    alarm: await state.storage.getAlarm(),
  }));
  expect(found).toEqual({ keys: [], tables: [], alarm: null });
}

const newUser = () => `user_${crypto.randomUUID()}`;

/** A registered, connected host of `user`, whose token has `claims`. */
async function online(user: string, claims?: Record<string, unknown>) {
  const host = await newHost();
  const token = await session(user, claims);
  expect((await register(host, token)).status).toBe(200);
  const { control } = await connectHost(host);
  await control.next();
  return { host, token, control };
}

type Open = { stream: string; token: string };

/** A stream of `user`'s client with both ends joined. */
async function joined(host: Host, token: string, control: Socket) {
  const client = opened(await socket(`/v1/hosts/${host.id}/connect`, { authorization: `Bearer ${token}` }));
  const open = JSON.parse((await control.next()) as string) as Open;
  const plxd = opened(await socket(`/v1/hosts/${host.id}/streams/${open.stream}?token=${open.token}`));
  expect(await client.next()).toBe("ready");
  return { client, plxd, open };
}

/** Lists `hook1/token` as a webhook URL `host` serves. */
async function serveHook(host: Host, control: Socket) {
  control.ws.send(JSON.stringify({ t: "hooks", keys: [await hookKey("hook1", "token")] }));
  await expect
    .poll(() => runInDurableObject(hostObject(host), (_: HostRelay, state) => state.storage.get("hooks")))
    .toHaveLength(1);
}

const sendHook = (host: Host, body: BodyInit = "one") => call(`/v1/hooks/${host.id}/hook1/token`, { method: "POST", body });

/** A promise and what resolves it. */
function latch() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

describe("Clerk's webhook", () => {
  it("checks Svix's signature as Svix's own example has it", async () => {
    // Svix's public example, its secret included, which is in parts so a secret scanner doesn't take it
    // for a real one: https://docs.svix.com/receiving/verifying-payloads/how-manual
    const env = { ...testEnv, CLERK_WEBHOOK_SECRETS: ["whsec_plJ3nm", "yCDGBKIna", "vdOK15jsl"].join("") };
    const example = (signature: string) =>
      worker.fetch(
        new Request(`${BASE}/v1/clerk/webhook`, {
          method: "POST",
          body: '{"event_type":"ping","data":{"success":true}}',
          headers: { "svix-id": "msg_loFOjxBNrRLzqYUf", "svix-timestamp": "1731705121", "svix-signature": signature },
        }),
        env,
      );
    const signature = "v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=";
    const clock = vi.spyOn(Date, "now").mockReturnValue(1731705121_000);
    try {
      expect((await example(signature)).status).toBe(200);
      // One of several, as while a secret is rotated.
      expect((await example(`v1a,abcd v1,bm90IGl0 ${signature}`)).status).toBe(200);
      expect((await example(signature.replace("v1,r", "v1,s"))).status).toBe(401);
      expect((await example(signature.replace("v1,", "v2,"))).status).toBe(401);
    } finally {
      clock.mockRestore();
    }
  });

  it("deletes nothing when it's forged, unsigned, altered, or stale", async () => {
    const user = newUser();
    const { host, token } = await online(user);
    const now = Math.floor(Date.now() / 1000);
    expect(await deleteUser(user, { secret: FOREIGN })).toBe(401);
    for (const [name, value] of [["svix-signature", ""], ["svix-id", "msg_2"], ["svix-id", ""], ["svix-timestamp", ""]] as const)
      expect(await deleteUser(user, { headers: { [name]: value } })).toBe(401);
    const signed = await webhook({ body: deletedEvent(newUser()) });
    const altered = new Request<unknown, IncomingRequestCfProperties>(signed.url, { method: "POST", headers: signed.headers, body: deletedEvent(user) });
    expect((await worker.fetch(altered, testEnv)).status).toBe(401);
    // Signed, but captured earlier, or stamped ahead.
    expect(await deleteUser(user, { at: now - 301 })).toBe(401);
    expect(await deleteUser(user, { at: now + 310 })).toBe(401);
    // Another of Clerk's events deletes nothing either, and needs no retry.
    expect(await send({ body: deletedEvent(user).replace("user.deleted", "user.updated") })).toBe(200);

    expect((await call("/v1/hosts", { token })).status).toBe(200);
    expect(await kept(accountOf(issuer, user))).toEqual({ hosts: [host.id] });
    expect((await (await call("/v1/clerk/webhook")).json())).toEqual({ error: "method_not_allowed" });
  });

  it("hashes the body once per secret, however many signatures it carries, and not at all when it's stale or too big", async () => {
    const user = newUser();
    const body = deletedEvent(user);
    const good = (await webhook({ body })).headers.get("svix-signature")!;
    const bad = `v1,${btoa("x".repeat(32))}`;
    const signed = async (entries: string[], sent: Sent = {}) => webhook({ body, headers: { "svix-signature": entries.join(" ") }, ...sent });
    const many = await signed(Array<string>(3000).fill(bad));
    const late = await signed([...Array<string>(8).fill(bad), good]);
    const last = await signed([...Array<string>(7).fill(bad), good]);
    const junk = await signed(Array<string>(3000).fill("v1,AA"));
    const stale = await signed([bad], { at: Math.floor(Date.now() / 1000) - 301 });
    const big = await signed([bad], { body: " ".repeat(64 * 1024 + 1) });
    const sign = vi.spyOn(crypto.subtle, "sign");
    const hashes = async (request: Request<unknown, IncomingRequestCfProperties>) => {
      sign.mockClear();
      const { status } = await worker.fetch(request, testEnv);
      return { status, hashes: sign.mock.calls.length };
    };
    try {
      // Two instances, so two secrets.
      expect(await hashes(many)).toEqual({ status: 401, hashes: 2 });
      expect(await hashes(late)).toEqual({ status: 401, hashes: 2 });
      expect(await hashes(junk)).toEqual({ status: 401, hashes: 0 });
      expect(await hashes(stale)).toEqual({ status: 401, hashes: 0 });
      expect(await hashes(big)).toEqual({ status: 413, hashes: 0 });
      expect(await hashes(last)).toEqual({ status: 200, hashes: 1 });
    } finally {
      sign.mockRestore();
    }
  });

  it("refuses everything with no secret, or one that's empty or cut short", async () => {
    const user = newUser();
    await online(user);
    const body = deletedEvent(user);
    for (const secrets of [undefined, "", ",", "whsec_", `whsec_${btoa("short")}`, `,${development}`])
      expect(await send({ body }, { ...testEnv, CLERK_WEBHOOK_SECRETS: secrets })).toBe(401);
    // Signed with the cut secret itself.
    const short = `whsec_${btoa("short")}`;
    expect(await send({ body, secret: short }, { ...testEnv, CLERK_WEBHOOK_SECRETS: short })).toBe(401);
    expect(await kept(accountOf(issuer, user))).toHaveProperty("hosts");
  });

  it("deletes only an account of the instance that signed it", async () => {
    // The same user id on both instances, which are two accounts.
    const user = newUser();
    const { token } = await online(user);
    const dev = await session(user, { iss: DEVELOPMENT });
    expect((await register(await newHost(), dev)).status).toBe(200);

    // Development's keys are bare, so a full key in its body would name production's account.
    expect(await deleteUser(accountOf(issuer, user), { secret: development })).toBe(400);
    expect(await deleteUser(user, { secret: development })).toBe(200);
    expect((await call("/v1/hosts", { token: dev })).status).toBe(401);
    expect((await call("/v1/hosts", { token })).status).toBe(200);
    expect(await kept(accountOf(issuer, user))).toHaveProperty("hosts");

    const other = newUser();
    const { token: theirs } = await online(other);
    const theirDev = await session(other, { iss: DEVELOPMENT });
    expect((await register(await newHost(), theirDev)).status).toBe(200);
    expect(await deleteUser(other)).toBe(200);
    expect((await call("/v1/hosts", { token: theirs })).status).toBe(401);
    expect((await call("/v1/hosts", { token: theirDev })).status).toBe(200);
  });

  it("deletes a development account, under its bare key, and leaves production's of the same id", async () => {
    const user = newUser();
    const theirs = await online(user);
    const { host, token, control } = await online(user, { iss: DEVELOPMENT });
    const streams = await joined(host, token, control);
    await serveHook(host, control);
    const device = { method: "POST", token, body: JSON.stringify({ token: "d".repeat(64) }) };
    expect((await call("/v1/devices", device)).status).toBe(200);
    expect(await kept(user)).toEqual({ hosts: [host.id], devices: ["d".repeat(64)] });

    const query = `?instance=${new URL(DEVELOPMENT).host}`;
    expect(await deleteUser(user, { secret: development, query })).toBe(200);
    expect(await Promise.all([control.closed, streams.client.closed, streams.plxd.closed])).toEqual([4410, 4410, 4410]);
    expect(await kept(user)).toEqual({ deleted: true });
    await expectNothing(host);
    expect(((await hostSocket(host, await hostProof(host))) as Response).status).toBe(404);
    expect((await sendHook(host)).status).toBe(404);
    expect((await call("/v1/hosts", { token })).status).toBe(401);
    expect((await register(host, token)).status).toBe(401);

    expect(await kept(accountOf(issuer, user))).toEqual({ hosts: [theirs.host.id] });
    expect(await hostObject(theirs.host).status(accountOf(issuer, user))).toMatchObject({ online: true });
  });

  it("is refused at an endpoint that names another instance, as when the two secrets are swapped", async () => {
    const user = newUser();
    await online(user);
    await online(user, { iss: DEVELOPMENT });
    const atProduction = `?instance=${new URL(issuer).host}`;
    const atDevelopment = `?instance=${new URL(DEVELOPMENT).host}`;
    const swapped = { ...testEnv, CLERK_WEBHOOK_SECRETS: `${development},${production}` };
    const body = deletedEvent(user);
    expect(await send({ body, query: atProduction }, swapped)).toBe(401);
    expect(await send({ body, secret: development, query: atDevelopment }, swapped)).toBe(401);
    for (const query of ["?instance=", "?instance=clerk.example"]) expect(await send({ body, query })).toBe(401);
    // Naming an instance signs nothing.
    expect(await send({ body, secret: FOREIGN, query: atProduction })).toBe(401);
    for (const account of [user, accountOf(issuer, user)]) expect(await kept(account)).toHaveProperty("hosts");
    expect(await send({ body, query: atProduction })).toBe(200);
    expect(await kept(user)).toHaveProperty("hosts");
  });
});

describe("a deleted account", () => {
  it("loses its hosts, connections, devices, webhooks, and guest links, and another account loses nothing", async () => {
    const user = newUser();
    const { host, token, control } = await online(user);
    const second = await online(user);
    // A host that's away holds a webhook.
    const away = await online(user);
    await serveHook(away.host, away.control);
    away.control.ws.close();
    await expect.poll(async () => (await sendHook(away.host)).status).toBe(202);
    const gone = await newHost();
    await register(gone, token);
    expect((await call(`/v1/hosts/${gone.id}`, { method: "DELETE", token })).status).toBe(200);
    const device = "c".repeat(64);
    const addDevice = (as: string) => call("/v1/devices", { method: "POST", token: as, body: JSON.stringify({ token: device }) });
    expect((await addDevice(token)).status).toBe(200);
    await serveHook(host, control);
    const pass = crypto.getRandomValues(new Uint8Array(32));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", pass));
    const link = {
      link: base64url(crypto.getRandomValues(new Uint8Array(16))),
      pass: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(""),
      expires: Date.now() / 1000 + 3600,
    };
    control.ws.send(JSON.stringify({ t: "guests", links: [link] }));
    const guest = () =>
      call(`/v1/hosts/${host.id}/guest-tickets`, {
        method: "POST",
        headers: { authorization: `Guest ${link.link}.${base64url(pass)}` },
      });
    await expect.poll(async () => (await guest()).status).toBe(200);
    const peer = async () => (await call("/v1/hosts", { headers: await peerHeader(host, "hosts") })).status;
    const reach = async () =>
      socket(`/v1/hosts/${second.host.id}/connect`, await peerHeader(host, `connect/${second.host.id}`));
    expect(await peer()).toBe(200);
    const streams = await joined(host, token, control);
    const ticket = (await (await call(`/v1/hosts/${host.id}/tickets`, { method: "POST", token })).json()) as { ticket: string };

    const other = await online(newUser());
    const theirs = await joined(other.host, other.token, other.control);
    expect((await addDevice(other.token)).status).toBe(200);

    const logs: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line) => void logs.push(String(line)));
    try {
      expect(await deleteUser(user)).toBe(200);
      expect(await Promise.all([control.closed, second.control.closed])).toEqual([4410, 4410]);
      expect(await Promise.all([streams.client.closed, streams.plxd.closed])).toEqual([4410, 4410]);
    } finally {
      log.mockRestore();
    }
    expect(logs).toContain('{"event":"account_deleted","hosts":3}');
    for (const secret of [user, host.id, device, token]) expect(logs.join("\n")).not.toContain(secret);

    // All that's kept is the tombstone, until its alarm.
    expect(await kept(accountOf(issuer, user))).toEqual({ deleted: true });
    for (const each of [host, second.host, away.host, gone]) await expectNothing(each);
    expect(await runInDurableObject(testEnv.STREAMS.get(testEnv.STREAMS.idFromString(streams.open.stream)),
      async (_: StreamRelay, state) => (await state.storage.list()).size)).toBe(0);

    // plxd's next proof gets what a removed host's does.
    const refused = (await hostSocket(host, await hostProof(host))) as Response;
    expect([refused.status, await refused.json()]).toEqual([404, { error: "not_registered" }]);
    expect((await sendHook(host)).status).toBe(404);
    expect((await sendHook(away.host)).status).toBe(404);
    expect((await guest()).status).toBe(401);
    expect(await peer()).toBe(401);
    expect(((await reach()) as Response).status).toBe(401);
    expect(((await socket(`/v1/hosts/${host.id}/connect?ticket=${ticket.ticket}`)) as Response).status).toBe(401);
    for (const each of [host, second.host, away.host, gone]) await expectNothing(each);

    // The other account's connections, stream, hosts, and devices are as they were.
    theirs.client.ws.send(new Uint8Array([1, 2, 3]));
    expect(await theirs.plxd.next()).toBe("ready");
    expect(new Uint8Array((await theirs.plxd.next()) as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
    other.control.ws.send(JSON.stringify({ t: "push", run: "run-1", state: "done" }));
    const account = accountOf(issuer, (JSON.parse(atob(other.token.split(".")[1]!)) as { sub: string }).sub);
    await expect.poll(() => runInDurableObject(userObject(account), (it: UserAccount) => it.outbox)).toHaveLength(1);
    expect(await kept(account)).toEqual({ hosts: [other.host.id], devices: [device] });
  });

  it("gets no push, even one a host sent before it was gone", async () => {
    const user = newUser();
    const { host, token } = await online(user);
    await call("/v1/devices", { method: "POST", token, body: JSON.stringify({ token: "d".repeat(64) }) });
    const account = userObject(accountOf(issuer, user));
    await account.push(host.id, "run-1", "done");
    const outbox = () => runInDurableObject(account, (it: UserAccount) => it.outbox.length);
    expect(await outbox()).toBe(1);
    expect(await deleteUser(user)).toBe(200);
    await account.push(host.id, "run-2", "done");
    expect(await outbox()).toBe(0);
  });

  it("can't be brought back by a token issued before, and its tombstone goes after 25 hours", async () => {
    const user = newUser();
    const { host, token, control } = await online(user);
    const account = accountOf(issuer, user);
    const before = Date.now();
    expect(await deleteUser(user)).toBe(200);
    await control.closed;

    expect((await call("/v1/hosts", { token })).status).toBe(401);
    expect((await register(host, token)).status).toBe(401);
    expect((await register(await newHost(), token)).status).toBe(401);
    expect((await call("/v1/devices", { method: "POST", token, body: JSON.stringify({ token: "e".repeat(64) }) })).status).toBe(401);
    expect((await call(`/v1/devices/${"e".repeat(64)}`, { method: "DELETE", token })).status).toBe(401);
    expect((await call(`/v1/hosts/${host.id}`, { method: "DELETE", token })).status).toBe(401);
    expect((await call(`/v1/hosts/${host.id}/tickets`, { method: "POST", token })).status).toBe(404);
    const stream = (await socket(`/v1/hosts/${host.id}/connect`, { authorization: `Bearer ${token}` })) as Response;
    expect(stream.status).toBe(404);
    expect(await kept(account)).toEqual({ deleted: true });
    await expectNothing(host);

    const alarm = await runInDurableObject(userObject(account), (_: UserAccount, state) => state.storage.getAlarm());
    expect(alarm).toBeGreaterThanOrEqual(before + TOMBSTONE_LIFETIME);
    expect(alarm).toBeLessThan(Date.now() + TOMBSTONE_LIFETIME + 1);
    expect(await runDurableObjectAlarm(userObject(account))).toBe(true);
    expect(await kept(account)).toEqual({});
  });

  it("can't gain a host by a move, and a host moved off it stays with its new account", async () => {
    const user = newUser();
    const dev = () => session(user, { iss: DEVELOPMENT });
    const moved = await newHost();
    const left = await newHost();
    for (const host of [moved, left]) expect((await register(host, await dev())).status).toBe(200);
    const move = async (host: Host, token: string, from: string) =>
      call(`/v1/hosts/${host.id}/move`, {
        method: "POST",
        token,
        body: JSON.stringify({
          hostId: host.id,
          jwk: host.jwk,
          name: "Mac",
          signature: await host.sign(registerMessage(host.id, await sha256(token))),
          from,
        }),
      });
    const owner = newUser();
    expect((await move(moved, await session(owner), await dev())).status).toBe(200);
    const deleted = newUser();
    expect(await deleteUser(deleted)).toBe(200);
    expect((await move(left, await session(deleted), await dev())).status).toBe(401);

    expect(await deleteUser(user, { secret: development })).toBe(200);
    expect(await hostObject(moved).status(accountOf(issuer, owner))).toMatchObject({ hostId: moved.id });
    expect(await hostObject(left).status(user)).toBeNull();
    expect(await kept(user)).toEqual({ deleted: true });
  });
});

describe("a registration", () => {
  /** Runs `during` with `UserAccount.joined` answering its first calls with `answers`. */
  async function joinedAs(answers: (() => unknown)[], during: () => Promise<void>) {
    const spy = vi.spyOn(UserAccount.prototype, "joined");
    for (const answer of answers) spy.mockImplementationOnce(answer as UserAccount["joined"]);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await during();
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
  }
  const fail = () => {
    throw new Error("Network connection lost.");
  };

  it("keeps a live computer when the account's object answers nothing, as before PLX-1612, or anything unknown", async () => {
    const user = newUser();
    const { host, token, control } = await online(user);
    await serveHook(host, control);
    for (const answer of [undefined, null, true, "later"])
      await joinedAs([() => answer], async () => {
        expect((await register(host, token)).status).toBe(200);
      });
    expect(await hostObject(host).status(accountOf(issuer, user))).toMatchObject({ online: true });
    const answered = sendHook(host);
    const frame = (await control.next()) as ArrayBuffer;
    const { head } = hookFrame(frame);
    control.ws.send(JSON.stringify({ t: "hook", id: head.id, status: 200, body: {} }));
    expect((await answered).status).toBe(200);
  });

  it("tells the account itself when the host's object, as before PLX-1612, didn't", async () => {
    const user = newUser();
    const account = accountOf(issuer, user);
    const host = await newHost();
    const token = await session(user);
    expect((await register(host, token)).status).toBe(200);
    expect((await call(`/v1/hosts/${host.id}`, { method: "DELETE", token })).status).toBe(200);
    expect(await kept(account)).toEqual({ hosts: [], removed: [host.id] });
    const original = HostRelay.prototype.register;
    const spy = vi.spyOn(HostRelay.prototype, "register").mockImplementationOnce(async function (this: HostRelay, ...args) {
      const { listed: _, ...result } = (await original.apply(this, args)) as { hostId: string; name: string; listed?: true };
      return result;
    });
    try {
      // The object's own word to the account is the first call, and does nothing here.
      await joinedAs([() => undefined], async () => {
        const answer = await register(host, token);
        expect(await answer.json()).toEqual({ hostId: host.id, name: "Ryan's Mac" });
      });
    } finally {
      spy.mockRestore();
    }
    expect(await kept(account)).toEqual({ hosts: [host.id], removed: [] });
  });

  it("tells the account again when the call fails once, and keeps the slot when it fails twice", async () => {
    const user = newUser();
    const account = accountOf(issuer, user);
    const first = await newHost();
    const second = await newHost();
    const token = await session(user);
    await joinedAs([fail], async () => {
      expect((await register(first, token)).status).toBe(200);
    });
    expect(await kept(account)).toEqual({ hosts: [first.id] });
    await joinedAs([fail, fail], async () => {
      await expect(register(second, token)).rejects.toThrow("Network connection lost.");
    });
    expect(await kept(account)).toEqual({ hosts: [first.id, second.id] });
    // So the account's deletion finds it.
    expect(await deleteUser(user)).toBe(200);
    for (const host of [first, second]) await expectNothing(host);
  });

  it("gives the slot back when the call failed before anything was saved", async () => {
    const user = newUser();
    const spy = vi.spyOn(HostRelay.prototype, "register").mockImplementationOnce(() => Promise.reject(new Error("Network connection lost.")));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(register(await newHost(), await session(user))).rejects.toThrow("Network connection lost.");
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
    expect(await kept(accountOf(issuer, user))).toEqual({ hosts: [] });
  });
});

describe("a Worker from before PLX-1612", () => {
  it("is refused by a deleted account's object with the answers it knows", async () => {
    const user = newUser();
    expect(await deleteUser(user)).toBe(200);
    const account = userObject(accountOf(issuer, user));
    expect(await account.allow()).toBe(true);
    expect(await account.reserve("host")).toBe("full");
    await account.left("host");
    await account.release("host");
    expect(await kept(accountOf(issuer, user))).toEqual({ deleted: true });
  });

  it("hears that a host is gone before its streams have closed, so its word to the account isn't late", async () => {
    const user = newUser();
    const { host, token, control } = await online(user);
    await joined(host, token, control);
    const { promise, release } = latch();
    const close = vi.spyOn(StreamRelay.prototype, "close").mockImplementationOnce(() => promise);
    try {
      expect(await hostObject(host).unregister(accountOf(issuer, user))).toBe(true);
      release();
    } finally {
      release();
      close.mockRestore();
    }
  });
});

describe("a Remove that a registration overtakes", () => {
  /** Runs `during` while a host's Remove waits at `method` of `prototype`, then lets it go on. */
  async function overtaken<T extends object>(prototype: T, method: keyof T & string, streams: number) {
    const user = newUser();
    const { host, token, control } = await online(user);
    for (let i = 0; i < streams; i++) await joined(host, token, control);
    const { promise, release } = latch();
    let entered = false;
    const original = prototype[method] as (...args: unknown[]) => unknown;
    const spy = vi.spyOn(prototype as Record<string, () => unknown>, method).mockImplementationOnce(async function (this: T, ...args: unknown[]) {
      entered = true;
      await promise;
      return original.apply(this, args);
    } as () => unknown);
    const removing = call(`/v1/hosts/${host.id}`, { method: "DELETE", token });
    await expect.poll(() => entered).toBe(true);
    return { user, host, token, removing, release, spy };
  }

  /** That `host` is registered, on its account's list, and goes with the account. */
  async function expectListed(host: Host, user: string) {
    expect(await hostObject(host).status(accountOf(issuer, user))).toMatchObject({ hostId: host.id });
    expect(await kept(accountOf(issuer, user))).toEqual({ hosts: [host.id], removed: [] });
    const { control } = await connectHost(host);
    expect(await deleteUser(user)).toBe(200);
    expect(await control.closed).toBe(4410);
    expect(((await hostSocket(host, await hostProof(host))) as Response).status).toBe(404);
    await expectNothing(host);
  }

  it("while its streams close leaves the host registered and on the list", async () => {
    const { user, host, token, removing, release, spy } = await overtaken(StreamRelay.prototype, "close", 1);
    try {
      expect((await register(host, token)).status).toBe(200);
      release();
      expect((await removing).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    await expectListed(host, user);
  });

  it("while it tells the account waits its turn, and leaves the host registered and on the list", async () => {
    const { user, host, token, removing, release, spy } = await overtaken(UserAccount.prototype, "left", 0);
    try {
      const reserve = vi.spyOn(UserAccount.prototype, "reserve");
      const registering = register(host, token);
      await expect.poll(() => reserve.mock.calls.length).toBe(1);
      reserve.mockRestore();
      // Gone, and not back before the account has heard.
      await expectNothing(host);
      release();
      expect((await removing).status).toBe(200);
      expect((await registering).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    await expectListed(host, user);
  });

  it("can't take an 11th place on the list", async () => {
    const { user, host, token, removing, release, spy } = await overtaken(UserAccount.prototype, "left", 0);
    const account = userObject(accountOf(issuer, user));
    try {
      const reserve = vi.spyOn(UserAccount.prototype, "reserve");
      const registering = register(host, token);
      await expect.poll(() => reserve.mock.calls.length).toBe(1);
      reserve.mockRestore();
      // The slot it held goes to others before its turn comes.
      await runInDurableObject(account, (it: UserAccount) => {
        it.release(host.id);
        for (let i = 0; i < MAX_HOSTS; i++) it.reserve(`other${i}`);
      });
      release();
      expect((await removing).status).toBe(200);
      expect((await registering).status).toBe(403);
    } finally {
      spy.mockRestore();
    }
    expect(await runInDurableObject(account, (it: UserAccount) => it.hosts().length)).toBe(MAX_HOSTS);
    await expectNothing(host);
  });
});

describe("a deletion", () => {
  it("is harmless to repeat, and for a user the relay never saw", async () => {
    const user = newUser();
    const { host } = await online(user);
    const replay = { at: Math.floor(Date.now() / 1000) };
    expect(await deleteUser(user, replay)).toBe(200);
    expect(await deleteUser(user, replay)).toBe(200);
    // The host's key registers under another account, which a later replay leaves alone.
    const next = newUser();
    expect((await register(host, await session(next))).status).toBe(200);
    expect(await deleteUser(user, { id: "msg_2" })).toBe(200);
    expect(await hostObject(host).status(accountOf(issuer, next))).toMatchObject({ hostId: host.id });
    expect(await kept(accountOf(issuer, user))).toEqual({ deleted: true });

    const unseen = newUser();
    expect(await deleteUser(unseen)).toBe(200);
    expect((await register(await newHost(), await session(unseen))).status).toBe(401);
  });

  it("that fails part-way answers 500, and Svix's retry finishes it", async () => {
    const user = newUser();
    const account = accountOf(issuer, user);
    const first = await online(user);
    const second = await online(user);
    const unregister = vi
      .spyOn(HostRelay.prototype, "unregister")
      .mockImplementationOnce(() => Promise.reject(new Error("Network connection lost.")));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await deleteUser(user)).toBe(500);
      // The other host didn't wait for it.
      expect(await Promise.race([first.control.closed, second.control.closed])).toBe(4410);
      expect((await call("/v1/hosts", { token: first.token })).status).toBe(401);
      expect((await kept(account)).hosts).toEqual([first.host.id, second.host.id]);
      // The tombstone's alarm doesn't lose the host that's left.
      await runDurableObjectAlarm(userObject(account));
      expect(await kept(account)).toEqual({ deleted: true, hosts: [first.host.id, second.host.id] });

      expect(await deleteUser(user)).toBe(200);
      expect(await Promise.all([first.control.closed, second.control.closed])).toEqual([4410, 4410]);
    } finally {
      unregister.mockRestore();
      log.mockRestore();
    }
    expect(await kept(account)).toEqual({ deleted: true });
    for (const { host } of [first, second]) await expectNothing(host);
  });

  it("ends a stream whose close failed at its next report", async () => {
    const user = newUser();
    const { host, token, control } = await online(user);
    const { client, plxd, open } = await joined(host, token, control);
    const close = vi.spyOn(StreamRelay.prototype, "close").mockImplementationOnce(() => Promise.reject(new Error("Network connection lost.")));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await deleteUser(user)).toBe(200);
    } finally {
      close.mockRestore();
      log.mockRestore();
    }
    client.ws.send(new Uint8Array([1]));
    expect(await plxd.next()).toBe("ready");
    await plxd.next();
    await runDurableObjectAlarm(testEnv.STREAMS.get(testEnv.STREAMS.idFromString(open.stream)));
    expect(await Promise.all([client.closed, plxd.closed])).toEqual([4410, 4410]);
    await expectNothing(host);
  });

  it("takes back a host that was registering", async () => {
    const user = newUser();
    const host = await newHost();
    const { promise, release } = latch();
    let entered = false;
    const original = HostRelay.prototype.register;
    const spy = vi.spyOn(HostRelay.prototype, "register").mockImplementationOnce(async function (this: HostRelay, ...args) {
      entered = true;
      await promise;
      return original.apply(this, args);
    });
    try {
      const registering = register(host, await session(user));
      await expect.poll(() => entered).toBe(true);
      expect(await deleteUser(user)).toBe(200);
      release();
      expect((await registering).status).toBe(401);
    } finally {
      spy.mockRestore();
    }
    expect(await kept(accountOf(issuer, user))).toEqual({ deleted: true });
    await expectNothing(host);
  });

  it("refuses a control socket that was still opening, and leaves nothing of it", async () => {
    const user = newUser();
    const { host, token, control } = await online(user);
    const { open } = await joined(host, token, control);
    const { promise, release } = latch();
    let entered = false;
    const original = StreamRelay.prototype.hostJoined;
    const spy = vi.spyOn(StreamRelay.prototype, "hostJoined").mockImplementation(async function (this: StreamRelay) {
      // Only hold the reconnect's check. The data join also probes two fresh objects.
      if ((this as unknown as { ctx: DurableObjectState }).ctx.id.toString() === open.stream) {
        entered = true;
        await promise;
      }
      return original.call(this);
    });
    try {
      const opening = hostSocket(host, await hostProof(host), [open.stream]);
      await expect.poll(() => entered).toBe(true);
      expect(await deleteUser(user)).toBe(200);
      release();
      expect(((await opening) as Response).status).toBe(404);
    } finally {
      spy.mockRestore();
    }
    await expectNothing(host);
  });

  it("holds no webhook whose body was still arriving", async () => {
    const user = newUser();
    const { host, control } = await online(user);
    await serveHook(host, control);
    const admit = vi.spyOn(HostRelay.prototype, "admitHook");
    try {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      const sending = sendHook(host, readable);
      await writer.write(new TextEncoder().encode("half"));
      await expect.poll(() => admit.mock.settledResults.length).toBe(1);
      expect(await deleteUser(user)).toBe(200);
      await writer.close();
      expect((await sending).status).toBe(404);
    } finally {
      admit.mockRestore();
    }
    await expectNothing(host);
  });
});
