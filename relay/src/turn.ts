import { listed } from "./clerk";
import type { Env } from "./index";
import { logEvent } from "./log";

/** How long a credential works, in seconds, unless it's revoked. plxd leaves the relayed path a
 *  minute before that, and has the next one about 2 s later. Short, since a credential's own end is
 *  the one stop that needs nothing else to work (0118). */
export const TURN_TTL = 15 * 60;

/** How long Cloudflare has to answer each call. plxd waits 6 s for a credential, and the relay may
 *  have to end its host's last one before it asks for another. */
const TIMEOUT = { usage: 5_000, issue: 3_000, revoke: 2_000 };

/** The most rows a usage query asks for, which is the most Cloudflare answers with. */
export const MAX_ROWS = 10_000;

/** What plxd signs in to Cloudflare's TURN server with, for `ttl` seconds. */
export type TurnCredential = { username: string; credential: string; ttl: number };

/** Whether this relay can give out TURN credentials and count what they carry: only with the TURN
 *  key's two secrets and the two that read its usage. */
export const turnReady = (env: Env) =>
  !!env.TURN_KEY_ID && !!env.TURN_KEY_API_TOKEN && !!env.TURN_ACCOUNT_ID && !!env.TURN_USAGE_TOKEN;

/**
 * Whether this relay gives the account `user`'s hosts TURN credentials: only when it's ready to,
 * and only to an account `TURN_USERS` lists. A missing or empty list is nobody.
 */
export const turnOn = (env: Env, user: string) => turnReady(env) && listed(env.TURN_USERS, user);

/**
 * A call's `signal`, which ends it after `ms`, also while its body is read. With `using`, the timer
 * goes once the caller is done, since a pending one, as `AbortSignal.timeout` leaves, keeps the meter
 * loaded, and Cloudflare bills for that (PLX-2041).
 */
function timeLimit(ms: number) {
  const call = new AbortController();
  const timer = setTimeout(() => call.abort(new DOMException("no answer in time", "TimeoutError")), ms);
  return { signal: call.signal, [Symbol.dispose]: () => clearTimeout(timer) };
}

/** A call to the TURN key's API, for its credentials. */
const keyApi = (env: Env, path: string, signal: AbortSignal, body?: object) =>
  fetch(`${env.TURN_API ?? "https://rtc.live.cloudflare.com"}/v1/turn/keys/${env.TURN_KEY_ID}/credentials/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
    signal,
  });

/** An error's name alone: its message can hold the request's URL, which has the key's id. */
const named = (error: unknown) => (error instanceof Error ? error.name : typeof error);

/**
 * A new credential from Cloudflare, or null when it gives none. `account` groups the account's use
 * in Cloudflare's analytics, so it must be opaque. A failure logs Cloudflare's status alone.
 */
export async function turnCredential(env: Env, account: string): Promise<TurnCredential | null> {
  using limit = timeLimit(TIMEOUT.issue);
  try {
    const response = await keyApi(env, "generate-ice-servers", limit.signal, {
      ttl: TURN_TTL,
      customIdentifier: account,
    });
    if (!response.ok) {
      await response.body?.cancel();
      logEvent("turn_failed", { status: response.status });
      return null;
    }
    const { iceServers } = (await response.json()) as { iceServers?: Partial<TurnCredential>[] };
    const { username, credential } = iceServers?.find((server) => server.username) ?? {};
    if (typeof username === "string" && typeof credential === "string")
      return { username, credential, ttl: TURN_TTL };
    logEvent("turn_failed", { status: response.status, body: "unknown" });
  } catch (error) {
    logEvent("turn_failed", { error: named(error) });
  }
  return null;
}

/** Has Cloudflare refuse a credential before its time. False when it didn't say it will. What the
 *  credential already carries goes on for a while (meter.ts). */
export async function revokeTurn(env: Env, username: string): Promise<boolean> {
  using limit = timeLimit(TIMEOUT.revoke);
  try {
    const response = await keyApi(env, `${encodeURIComponent(username)}/revoke`, limit.signal);
    await response.body?.cancel();
    if (response.ok) return true;
    logEvent("turn_revoke_failed", { status: response.status });
  } catch (error) {
    logEvent("turn_revoke_failed", { error: named(error) });
  }
  return false;
}

/** Bytes by name, both ways together. */
type Totals = Map<string, number>;

/** Adds up a usage query's rows by one of their dimensions, whose values `name` reads. Throws on any
 *  row it can't read, and on a full page, which may lack some. */
function totals(rows: unknown, dimension: string, name: (value: string) => string | undefined): Totals {
  if (!Array.isArray(rows) || rows.length >= MAX_ROWS) throw new Error("not all of the rows");
  const found: Totals = new Map();
  for (const row of rows) {
    const value: unknown = row?.dimensions?.[dimension];
    const key = typeof value === "string" ? name(value) : undefined;
    const { egressBytes: out, ingressBytes: into } = row?.sum ?? {};
    if (key === undefined || typeof out !== "number" || typeof into !== "number" || out < 0 || into < 0)
      throw new Error("an unknown row");
    found.set(key, (found.get(key) ?? 0) + out + into);
  }
  return found;
}

/**
 * What crossed Cloudflare's TURN server, from its analytics: by UTC day from `from` to `today`, and
 * today by account. The days count every TURN key in the Cloudflare account, as the free amount does.
 * Throws when Cloudflare's answer is anything but whole.
 */
export async function turnUsage(env: Env, from: string, today: string): Promise<{ days: Totals; accounts: Totals }> {
  const rows = (start: string, dimension: string) =>
    `callsTurnUsageAdaptiveGroups(limit: ${MAX_ROWS}, filter: { date_geq: "${start}", date_leq: "${today}" }) ` +
    `{ dimensions { ${dimension} } sum { egressBytes ingressBytes } }`;
  const query =
    `{ viewer { accounts(filter: { accountTag: ${JSON.stringify(env.TURN_ACCOUNT_ID)} }) ` +
    `{ days: ${rows(from, "datetimeHour")} today: ${rows(today, "customIdentifier")} } } }`;
  using limit = timeLimit(TIMEOUT.usage);
  const response = await fetch(`${env.TURN_API ?? "https://api.cloudflare.com"}/client/v4/graphql`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.TURN_USAGE_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ query }),
    signal: limit.signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Cloudflare answered ${response.status}`);
  }
  // A query it refuses is a 200 with `errors`.
  const { data, errors } = (await response.json()) as {
    data?: { viewer?: { accounts?: { days?: unknown; today?: unknown }[] } };
    errors?: { message?: unknown }[] | null;
  };
  if (errors?.length) throw new Error(`Cloudflare refused: ${errors[0]?.message}`);
  const usage = data?.viewer?.accounts?.[0];
  return {
    days: totals(usage?.days, "datetimeHour", (hour) => /^\d{4}-\d\d-\d\d(?=T)/.exec(hour)?.[0]),
    accounts: totals(usage?.today, "customIdentifier", (account) => account),
  };
}
