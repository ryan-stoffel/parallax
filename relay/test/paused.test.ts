// The account's spending limit for Durable Objects, simulated (PLX-2017): calls to an object and an
// object's own storage fail with Cloudflare's documented error.
import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import worker, { type Env } from "../src/index";
import type { StreamRelay } from "../src/stream";
import { BASE, connectHost, type Host, hostProof, newHost, opened, peerHeader, register, session, socket, testEnv } from "./helpers";

/** As Cloudflare documents it. */
const CAP = "Exceeded the account's spending cap for Durable Objects.";
const APP = "https://app.parallax.codes";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** `env` with every object's calls failing with `message`. */
function failing(message: string, env: Env = testEnv): Env {
  const broken = <T extends Rpc.DurableObjectBranded>(objects: DurableObjectNamespace<T>) =>
    new Proxy(objects, {
      get: (target, name) =>
        name === "get" || name === "getByName"
          ? () => new Proxy({}, { get: () => () => Promise.reject(new Error(message)) })
          : Reflect.get(target, name).bind(target),
    });
  return { ...env, HOSTS: broken(env.HOSTS), USERS: broken(env.USERS), STREAMS: broken(env.STREAMS) };
}

type Init = RequestInit<IncomingRequestCfProperties>;
const ask = (env: Env, path: string, init: Init = {}) =>
  worker.fetch(new Request(`${BASE}${path}`, init), env, createExecutionContext());

/** Each kind of request that needs an object. */
async function requests(host: Host): Promise<[string, Init][]> {
  const headers = { authorization: `Bearer ${await session("paused_user")}` };
  const upgrade = { upgrade: "websocket" };
  return [
    ["/v1/hosts", { headers }],
    ["/v1/hosts", { headers: await peerHeader(host, "hosts") }],
    ["/v1/hosts", { method: "POST", headers, body: "{}" }],
    [`/v1/hosts/${host.id}`, { method: "DELETE", headers }],
    [`/v1/hosts/${host.id}/tickets`, { method: "POST", headers }],
    [`/v1/hosts/${host.id}/guest-tickets`, { method: "POST", headers: { authorization: `Guest ${"a".repeat(22)}.${"a".repeat(43)}` } }],
    [`/v1/hosts/${host.id}/connect`, { headers: { ...headers, ...upgrade } }],
    [`/v1/hosts/${host.id}/connect`, { headers: { ...(await peerHeader(host, `connect/${host.id}`)), ...upgrade } }],
    [`/v1/hosts/${host.id}/host`, { headers: { "x-parallax-host-proof": await hostProof(host), ...upgrade } }],
    [`/v1/hooks/${host.id}/hook/token`, { method: "POST", body: "{}" }],
    ["/v1/devices", { method: "POST", headers, body: JSON.stringify({ token: "ab" }) }],
  ];
}

it("answers every request that needs an object with one code, and not as an offline computer", async () => {
  const env = failing(CAP);
  for (const [path, init] of await requests(await newHost())) {
    const answer = await ask(env, path, init);
    const said = `${init.method ?? "GET"} ${path} ${Object.keys(init.headers ?? {})}`;
    expect([answer.status, await answer.json()], said).toEqual([500, { error: "paused" }]);
    expect(answer.headers.get("retry-after"), said).toBe("300");
  }
});

it("lets the browser client read it", async () => {
  const headers = { authorization: `Bearer ${await session("paused_user", { azp: undefined })}`, origin: APP };
  const answer = await ask(failing(CAP), "/v1/hosts", { headers });
  expect(answer.headers.get("access-control-allow-origin")).toBe(APP);
  expect(await answer.json()).toEqual({ error: "paused" });
});

it("leaves any other exception as it is", async () => {
  const headers = { authorization: `Bearer ${await session("paused_user")}` };
  await expect(ask(failing("internal error"), "/v1/hosts", { headers })).rejects.toThrow("internal error");
});

it("keeps an open stream going while its storage and its calls to other objects throw at once", async () => {
  const host = await newHost();
  const token = await session(`paused_${crypto.randomUUID()}`);
  expect((await register(host, token)).status).toBe(200);
  const { control } = await connectHost(host);
  await control.next();
  const client = opened(await socket(`/v1/hosts/${host.id}/connect`, { authorization: `Bearer ${token}` }));
  const open = JSON.parse((await control.next()) as string) as { stream: string; token: string };
  const plxd = opened(await socket(`/v1/hosts/${host.id}/streams/${open.stream}?token=${open.token}`));
  for (const end of [client, plxd]) expect(await end.next()).toBe("ready");

  // From here its storage and its calls to the host's object throw as they're made. A real limit may
  // fail a write only later, which resets the object and drops both ends (`UNCONFIRMED` in stream.ts).
  // That isn't shown here.
  const stream = testEnv.STREAMS.get(testEnv.STREAMS.idFromString(open.stream));
  await runInDurableObject(stream, (instance: StreamRelay, state) => {
    const held = instance as unknown as { ctx: DurableObjectState; env: Env };
    const refuse = () => {
      throw new Error(CAP);
    };
    const storage = new Proxy(state.storage, { get: () => refuse });
    held.ctx = new Proxy(state, {
      get: (target, name) => {
        if (name === "storage") return storage;
        const value = Reflect.get(target, name);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    held.env = failing(CAP, held.env);
  });

  // Enough one way to reach its next write, and a little the other way.
  const frame = new Uint8Array(900 * 1024);
  for (let sent = 0; sent < 12; sent++) {
    client.ws.send(frame);
    expect(((await plxd.next()) as ArrayBuffer).byteLength).toBe(frame.byteLength);
    plxd.ws.send(new Uint8Array([sent]));
    expect(new Uint8Array((await client.next()) as ArrayBuffer)).toEqual(new Uint8Array([sent]));
  }
  // plxd's own socket, which nothing calls meanwhile, still answers.
  control.ws.send("ping");
  expect(await control.next()).toBe("pong");
});
