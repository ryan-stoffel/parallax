import { listed } from "./clerk";
import type { Env } from "./index";
import { logEvent } from "./log";

/** How long a credential works, in seconds. plxd leaves the relayed path a minute before that, and
 *  asks for another. */
export const TURN_TTL = 60 * 60;

/**
 * How many credentials an account's hosts may have in a UTC day, all together (0118). A session on
 * the UDP relay takes one an hour, so this carries 12 sessions around the clock. Past it, sessions
 * stay on their WebSocket until 00:00 UTC.
 */
export const MAX_DAILY_TURN = 300;

/** How long Cloudflare has to answer. plxd waits a little longer than this. */
const TIMEOUT = 5_000;

/** What plxd signs in to Cloudflare's TURN server with, for `ttl` seconds. */
export type TurnCredential = { username: string; credential: string; ttl: number };

/**
 * Whether this relay gives the account `user`'s hosts TURN credentials: only with both of the TURN
 * key's secrets set, and only to an account `TURN_USERS` lists. A missing or empty list is nobody.
 */
export const turnOn = (env: Env, user: string) =>
  !!env.TURN_KEY_ID && !!env.TURN_KEY_API_TOKEN && listed(env.TURN_USERS, user);

/**
 * A new credential from Cloudflare, or null when it gives none. `account` groups the account's use
 * in Cloudflare's analytics, so it must be opaque. A failure logs Cloudflare's status alone.
 */
export async function turnCredential(env: Env, account: string): Promise<TurnCredential | null> {
  const api = env.TURN_API ?? "https://rtc.live.cloudflare.com";
  try {
    const response = await fetch(`${api}/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ ttl: TURN_TTL, customIdentifier: account }),
      signal: AbortSignal.timeout(TIMEOUT),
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
    // Its message can name the request's URL, which holds the key's id.
    logEvent("turn_failed", { error: error instanceof Error ? error.name : typeof error });
  }
  return null;
}
