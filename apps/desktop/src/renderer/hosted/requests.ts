// This browser's requests to be let in at a computer (0091), which IndexedDB keeps by host id so a
// reload goes on with one that waits. The rules are `client_value`'s in daemon/src/remote.rs and the
// phone's access.ts's: a computer gets one random value per request, another request or commitment
// while one waits is refused, and at most 5 start an hour, since a fake computer sets no limits.
// Pure, so it's tested without a browser.

import { msg } from "../../i18n";
import { randomBytes } from "./crypto";
import { RequestOver, SignInError } from "./signIn";

/** How long a request waits for Allow before it lapses (`REQUEST_LIFETIME` in plxd). */
const LIFETIME_MS = 10 * 60_000;
/** At most this many requests start an hour with one computer. */
const MAX_PER_HOUR = 5;
const HOUR_MS = 60 * 60_000;

/** What the browser keeps of its requests at one computer. */
export interface Asked {
  /** The last one, which can wait `until` then, and the random value this browser sent for it. */
  request?: {
    id: string;
    commitment: string;
    value: Uint8Array<ArrayBuffer>;
    until: number;
    /** The key it's for, when that isn't the browser's own. */
    key?: CryptoKeyPair;
  };
  /** When new ones started, in the last hour. */
  starts: number[];
}

/** By host id. */
export type AskedHosts = Record<string, Asked>;

/** The request that may still wait at `hostId`, if any. */
export function waitingAt(asked: AskedHosts | undefined, hostId: string, now: number) {
  const request = asked?.[hostId]?.request;
  return request && request.until > now ? request : undefined;
}

/**
 * `asked` with the request `id` a computer answered with, whose `value` this browser sends: the
 * same each time while it waits, so the same code shows. A new one, for `key`, is counted. Throws
 * what to show when the computer answers with another than the one that waits, or 5 started within
 * the hour.
 */
export function withRequest(
  asked: AskedHosts | undefined,
  hostId: string,
  { id, commitment }: { id: string; commitment: string },
  now: number,
  key?: CryptoKeyPair,
): AskedHosts {
  const waiting = waitingAt(asked, hostId, now);
  if (waiting) {
    // The one that waited is over, denied while the page was gone, or this isn't that computer.
    if (waiting.id !== id || waiting.commitment !== commitment)
      throw new RequestOver(msg("That request wasn't allowed."));
    return asked!;
  }
  // A computer last asked over an hour ago is forgotten here.
  const recent = Object.entries(asked ?? {}).flatMap(([host, { starts, ...rest }]) => {
    const within = starts.filter((at) => now - at < HOUR_MS);
    return within.length ? [[host, { ...rest, starts: within }] as const] : [];
  });
  const hosts: AskedHosts = Object.fromEntries(recent);
  const starts = hosts[hostId]?.starts ?? [];
  if (starts.length >= MAX_PER_HOUR)
    throw new SignInError(msg("That's 5 tries with this computer this hour. Try again later."));
  const value = randomBytes(32);
  const request = { id, commitment, value, until: now + LIFETIME_MS, ...(key && { key }) };
  return { ...hosts, [hostId]: { request, starts: [...starts, now] } };
}

/** `asked` once the request at `hostId` is over. What it started within the hour still counts. */
export function withoutRequest(asked: AskedHosts | undefined, hostId: string): AskedHosts {
  const { [hostId]: ended, ...others } = asked ?? {};
  return ended ? { ...others, [hostId]: { starts: ended.starts } } : others;
}
