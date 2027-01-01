// A guest link's way to its one thread (0108): `/g#<hostId>.<linkId>.<secret>`. The secret derives
// a relay pass and a host key with HKDF-SHA256, as plxd does (`derive` in
// daemon/src/server/remote/guest.rs). The pass gets a guest ticket from Parallax Relay, the ticket
// a stream to plxd with its TLS pinned to the link's host id, and inside it the host key and a
// DPoP proof sign in at `/api/auth/guest`. The guest's `/ws` then opens with the proof alone.
// The relay sees only the pass, which tells it nothing about the host key.

import { base64url, fromBase64url, newDpopKey, proof } from "./crypto";
import { askRelay } from "./paused";
import { hostUrl, type Answer } from "./wire";

const encoder = new TextEncoder();

/** HKDF's `info` for each key, as plxd's `PASS_INFO` and `HOST_KEY_INFO`. */
const PASS_INFO = "parallax guest relay pass v1";
const HOST_KEY_INFO = "parallax guest host key v1";

const HOST_ID = /^[A-Za-z0-9_-]{43}$/;
/** 16 random bytes in base64url, as plxd makes a link id. */
const LINK_ID = /^[A-Za-z0-9_-]{22}$/;
/** 32 random bytes in base64url. */
const SECRET = /^[A-Za-z0-9_-]{43}$/;

/** What a guest link's fragment holds: the host id, which is the pin, the link id, and the secret. */
export interface GuestFragment {
  hostId: string;
  linkId: string;
  secret: Uint8Array<ArrayBuffer>;
}

/** The link in `hash`, `#<hostId>.<linkId>.<secret>`, or undefined when it isn't a whole one. */
export function parseFragment(hash: string): GuestFragment | undefined {
  const parts = hash.replace(/^#/, "").split(".");
  const [hostId = "", linkId = "", secret = ""] = parts;
  if (parts.length !== 3 || !HOST_ID.test(hostId) || !LINK_ID.test(linkId) || !SECRET.test(secret))
    return undefined;
  const bytes = fromBase64url(secret);
  return bytes.length === 32 ? { hostId, linkId, secret: bytes } : undefined;
}

/**
 * The relay pass and the host key `secret` derives: HKDF-SHA256 with no salt, 32 bytes each under
 * its own `info`, exactly as plxd's `derive`.
 */
export async function deriveKeys(
  secret: Uint8Array<ArrayBuffer>,
): Promise<{ pass: Uint8Array; hostKey: Uint8Array }> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  const expand = async (info: string) =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(info) },
        key,
        256,
      ),
    );
  return { pass: await expand(PASS_INFO), hostKey: await expand(HOST_KEY_INFO) };
}

/** Why the page can't show the thread, which GuestPage words. */
export type GuestProblem =
  /** plxd or the relay doesn't know the link: it expired, its owner stopped sharing, or it never was. */
  | { kind: "ended" }
  /** The link ended at its expiry, which this browser knows from signing in. */
  | { kind: "expired" }
  /** Another browser opened the link first. */
  | { kind: "elsewhere" }
  /** The computer sharing it is offline or asleep. */
  | { kind: "offline" }
  /** Past a guest budget at the relay, by its `error`, with `retry-after` when it sent one. */
  | { kind: "busy"; error?: string; retryAfter?: number }
  /** Parallax Connect is paused. */
  | { kind: "paused" }
  | { kind: "failed" };

export class GuestRefused extends Error {
  constructor(readonly problem: GuestProblem) {
    super(`the guest link was refused: ${problem.kind}`);
  }
}

/** The relay's answer to a guest ticket request. */
export interface TicketAnswer {
  status: number;
  ticket?: string;
  error?: string;
  /** Seconds, from `retry-after`. */
  retryAfter?: number;
}

/** How long a refusal that may pass is tried again before it counts. */
export const PATIENCE_MS = 30_000;

/**
 * A guest ticket, asking with `ask`. The relay forgets a host's links while plxd reconnects to it,
 * so a 401 is tried again 2, 4, 8 and 16 seconds apart, before it means the link ended. A 429 or
 * 503 waits out its `retry-after` when that fits in the same time. Anything else is refused at once.
 */
export async function guestTicket(
  ask: () => Promise<TicketAnswer>,
  wait: (ms: number) => Promise<unknown>,
  now: () => number,
): Promise<string> {
  const giveUp = now() + PATIENCE_MS;
  for (let delay = 2000; ; delay *= 2) {
    const answer = await ask();
    if (answer.ticket) return answer.ticket;
    const { status, retryAfter } = answer;
    const after =
      status === 401
        ? delay
        : (status === 429 || status === 503) && retryAfter !== undefined
          ? retryAfter * 1000
          : undefined;
    if (after === undefined || now() + after > giveUp)
      throw new GuestRefused(ticketProblem(answer));
    await wait(after);
  }
}

function ticketProblem({ status, error, retryAfter }: TicketAnswer): GuestProblem {
  if (status === 401) return { kind: "ended" };
  if (status === 503) return { kind: "offline" };
  if (status === 429)
    return {
      kind: "busy",
      ...(error && { error }),
      ...(retryAfter !== undefined && { retryAfter }),
    };
  return { kind: "failed" };
}

/** Asks `relay` for a ticket to link `linkId`'s stream at `hostId` with its relay `pass`. */
export async function askTicket(
  relay: string,
  hostId: string,
  linkId: string,
  pass: Uint8Array,
): Promise<TicketAnswer> {
  const answer = await askRelay(relay, `/v1/hosts/${hostId}/guest-tickets`, {
    method: "POST",
    headers: { Authorization: `Guest ${linkId}.${base64url(pass)}` },
  });
  const body = (await answer.json().catch(() => ({}))) as { ticket?: unknown; error?: unknown };
  const retryAfter = Number(answer.headers.get("retry-after"));
  return {
    status: answer.status,
    ...(answer.ok && typeof body.ticket === "string" && { ticket: body.ticket }),
    ...(typeof body.error === "string" && { error: body.error }),
    ...(retryAfter > 0 && { retryAfter }),
  };
}

/** The files a guest's message takes: how many, their bytes together, and their extensions. */
export interface GuestFileLimits {
  files: number;
  bytes: number;
  types: string[];
}

/** What plxd's guest sign-in answers: the link's thread, its expiry, and whether it takes messages. */
export interface GuestSignIn {
  threadId: string;
  expiresAt: string;
  canSuggest: boolean;
  /**
   * What a message's files may be. Absent on a link that takes no messages, and from a plxd too old
   * for files, which also says nothing of what became of a message.
   */
  canAttach?: GuestFileLimits;
}

/** One `POST` to plxd, with `headers` and a JSON `body`, on a stream of the guest's own. */
export type GuestPost = (
  path: string,
  headers: Record<string, string>,
  body: object,
) => Promise<Answer>;

/**
 * Signs in at `/api/auth/guest` on `hostId` with `hostKey` and a proof from `key`. The first key
 * binds the link, and another browser's key gets 403.
 */
export async function signIn(
  post: GuestPost,
  key: CryptoKeyPair,
  hostId: string,
  hostKey: Uint8Array,
): Promise<GuestSignIn> {
  const path = "/api/auth/guest";
  const answer = await post(
    path,
    { DPoP: await proof(key, "POST", hostUrl(hostId, path)) },
    { hostKey: base64url(hostKey) },
  );
  const { threadId, expiresAt, canSuggest, canAttach } = answer.json;
  if (answer.status === 200 && typeof threadId === "string" && typeof expiresAt === "string")
    return {
      threadId,
      expiresAt,
      canSuggest: canSuggest === true,
      ...(canSuggest === true && !!canAttach && { canAttach: canAttach as GuestFileLimits }),
    };
  if (answer.status === 403) throw new GuestRefused({ kind: "elsewhere" });
  if (answer.status === 401) throw new GuestRefused({ kind: "ended" });
  throw new GuestRefused({ kind: "failed" });
}

/** The longest a link lasts, as plxd's `LIFETIME` (daemon/src/server/remote/guest.rs). */
export const LIFETIME_MS = 24 * 60 * 60 * 1000;

/**
 * What this browser keeps for one link: its key, and when the link ends. That is plxd's answer
 * once the link signed in, and until then 24 hours from when the key was made, which no link
 * outlasts.
 */
export interface KeptLink {
  key: CryptoKeyPair;
  expiresAt: string;
}

const DB = "parallax-guest";
const STORE = "links";

function run<T>(
  mode: IDBTransactionMode,
  step: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = step(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => (db.close(), resolve(request.result));
      request.onerror = () => (db.close(), reject(request.error));
    };
  });
}

/**
 * Deletes what this browser keeps for every link that expired by `now`, its key included
 * (PLX-1674), and resolves to those links' ids. A record from before links were kept with an
 * expiry never signed in, so no link is bound to its key, and it goes too, unlisted.
 */
export async function dropExpired(now: number): Promise<string[]> {
  const ids = await run("readonly", (store) => store.getAllKeys());
  const expired: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string") continue;
    const kept = await run<Partial<KeptLink> | undefined>("readonly", (store) => store.get(id));
    if (!kept || (kept.expiresAt && Date.parse(kept.expiresAt) > now)) continue;
    await run("readwrite", (store) => store.delete(id));
    if (kept.expiresAt) expired.push(id);
  }
  return expired;
}

/**
 * Link `linkId`'s key in this browser, made the first time: a non-extractable WebCrypto key, kept
 * in IndexedDB so the link opens again here after a reload. Only Open calls it. It first deletes
 * every expired link's key, and refuses this link as expired when its own was one.
 */
export async function keptLink(linkId: string, now = Date.now()): Promise<KeptLink> {
  if ((await dropExpired(now)).includes(linkId)) throw new GuestRefused({ kind: "expired" });
  const kept = await run<KeptLink | undefined>("readonly", (store) => store.get(linkId));
  if (kept) return kept;
  const fresh: KeptLink = {
    key: await newDpopKey(),
    expiresAt: new Date(now + LIFETIME_MS).toISOString(),
  };
  await keepLink(linkId, fresh);
  return fresh;
}

export const keepLink = (linkId: string, kept: KeptLink) =>
  run("readwrite", (store) => store.put(kept, linkId));
