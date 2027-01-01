import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { vi } from "vitest";

import type { TurnMeter } from "../src/meter";

export const TURN_SECRETS = {
  TURN_KEY_ID: "key",
  TURN_KEY_API_TOKEN: "token",
  TURN_ACCOUNT_ID: "cloudflare-account",
  TURN_USAGE_TOKEN: "usage-token",
};

/** One row of Cloudflare's TURN analytics, `out` to the end that signed in and `into` from it. */
export type Used = { hour: string; account?: string; out?: number; into?: number };

type Row = { dimensions: Record<string, string>; sum: { egressBytes: number; ingressBytes: number } };

/**
 * Stands in for Cloudflare: its TURN key's API, which names credentials `user-1`, `user-2`, and so
 * on, and its analytics, which answer `used` for the time a query asks for, and a query they had
 * before with what they said then. `status` is each API's answer, or 0 for none before the request's
 * own timeout. `usage` replaces the whole body of the analytics' one, and the next of those waits for
 * `slow`.
 */
export function cloudflare() {
  const world = {
    used: [] as Used[],
    status: { issue: 201, revoke: 204, usage: 200 },
    usage: undefined as unknown,
    slow: undefined as Promise<void> | undefined,
    /** How long it takes to make a credential, in ms, so that requests made together overlap. */
    making: 50,
    issued: [] as { username: string; account: string }[],
    revoked: [] as string[],
    /** How many revocations wait for an answer, now and at most. */
    revoking: { now: 0, most: 0 },
    queries: [] as string[],
    /** The analytics' answers, by query without its spaces. */
    saved: new Map<string, { days: Row[]; today: Row[] }[]>(),
    requests: [] as { url: string; init: RequestInit }[],
  };
  const rows = (query: string, name: "days" | "today", dimension: string, value: (used: Used) => string): Row[] => {
    const [, from = "", to = ""] = new RegExp(`${name}: .*?datetime_geq: "(.*?)", datetime_leq: "(.*?)"`).exec(query)!;
    return world.used
      .filter(({ hour }) => Date.parse(hour) >= Date.parse(from) && Date.parse(hour) <= Date.parse(to))
      .map((used) => ({
        dimensions: { [dimension]: value(used) },
        sum: { egressBytes: used.out ?? 0, ingressBytes: used.into ?? 0 },
      }));
  };
  /** What a request that gets no answer does: it fails once its time is up. */
  const silence = ({ signal }: RequestInit) =>
    new Promise<never>((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    world.requests.push({ url, init });
    if (url.endsWith("/graphql")) {
      const { query } = JSON.parse(init.body as string) as { query: string };
      world.queries.push(query);
      const question = query.replace(/\s/g, "");
      const accounts = world.saved.get(question) ?? [
        {
          days: rows(query, "days", "datetimeHour", ({ hour }) => hour),
          today: rows(query, "today", "customIdentifier", ({ account }) => account ?? ""),
        },
      ];
      if (!world.usage) world.saved.set(question, accounts);
      const answer = Response.json(world.usage ?? { data: { viewer: { accounts } }, errors: null }, { status: world.status.usage });
      const { slow } = world;
      world.slow = undefined;
      await slow;
      return answer;
    }
    const [, revoked] = /credentials\/([^/]+)\/revoke$/.exec(url) ?? [];
    if (revoked) {
      world.revoking.most = Math.max(world.revoking.most, ++world.revoking.now);
      await Promise.resolve();
      world.revoking.now--;
      if (!world.status.revoke) return silence(init);
      if (world.status.revoke === 204) world.revoked.push(revoked);
      return new Response(null, { status: world.status.revoke });
    }
    if (!world.status.issue) return silence(init);
    await new Promise((resolve) => setTimeout(resolve, world.making));
    if (world.status.issue !== 201) return Response.json({}, { status: world.status.issue });
    const n = world.issued.length + 1;
    const username = `user-${n}`;
    world.issued.push({ username, account: JSON.parse(init.body as string).customIdentifier });
    const issued = { urls: ["turn:turn.example"], username, credential: `secret-${n}` };
    return Response.json({ iceServers: [{ urls: ["stun:stun.example"] }, issued] }, { status: 201 });
  });
  return world;
}

/** The meter `stub`, emptied and on a relay with the UDP relay's secrets and `vars`. It sends no email
 *  unless `vars` has the binding. */
export function metering(stub: DurableObjectStub<TurnMeter>, vars: Record<string, unknown> = {}) {
  /** Gives the meter these vars, as a deploy does. */
  const deploy = (changed: Record<string, unknown>) =>
    runInDurableObject(stub, (instance: TurnMeter) => {
      const held = instance as unknown as { env: object };
      held.env = { ...held.env, ...changed };
    });
  const start = () => deploy({ ...TURN_SECRETS, TURN_NOTICES: undefined, ...vars });
  const ready = start().then(() => runInDurableObject(stub, (_: TurnMeter, state) => state.storage.deleteAll()));
  return {
    deploy,
    /** Unloads the meter, as Cloudflare does with one that is idle for 10 s, and starts it again. Fails
     *  while something keeps it in memory, such as a timer. */
    unload: async () => {
      await evictDurableObject(stub);
      await start();
    },
    /** All it has in storage, as text. */
    stored: () => runInDurableObject(stub, (_: TurnMeter, state) => JSON.stringify([...state.storage.kv.list()])),
    /** What the Worker's schedule asks for every minute. */
    check: async () => {
      await ready;
      await stub.check();
    },
    /** A credential for `account`, for `stream` of its `host`, which has the streams `others`. */
    issue: async (account: string, stream: string = crypto.randomUUID(), others?: string[], host = `host of ${account}`) => {
      await ready;
      return stub.issue(account, host, stream, others ?? [...(await live(stub))]);
    },
    live: () => live(stub),
    /** When the meter's own alarm is due, if it set one. */
    due: () => runInDurableObject(stub, (_: TurnMeter, state) => state.storage.getAlarm()),
    /** Runs that alarm. False when there's none. */
    alarm: () => runDurableObjectAlarm(stub),
  };
}

/** The streams whose credential works. */
const live = (stub: DurableObjectStub<TurnMeter>) =>
  runInDurableObject(stub, (_: TurnMeter, state) =>
    (state.storage.kv.get<{ stream: string; ends: number }[]>("held") ?? [])
      .filter(({ ends }) => ends > Date.now())
      .map(({ stream }) => stream),
  );
