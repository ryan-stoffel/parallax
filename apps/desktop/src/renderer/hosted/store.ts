// What the hosted client keeps in this browser's IndexedDB (0108): its DPoP key, which IndexedDB
// stores without its private half ever being readable, the account's access token for its day,
// the computers this browser reached, with each one's session and `approvedHosts`, and its requests
// to be let in (requests.ts). Nothing else is kept, and Sign out deletes it all (`clear`).

import { newDpopKey } from "./crypto";
import type { Token } from "./oauth";
import type { AskedHosts } from "./requests";

/**
 * A computer this browser reached: the user confirmed its code, or a computer reached before named
 * it in its `approvedHosts` (0108). Its session there once plxd gave one, and its own
 * `approvedHosts` once the app read them, which name the computers it vouches for.
 */
export interface Confirmed {
  name: string;
  session?: string;
  approvedHosts?: string[];
  /** This browser's key there, when it isn't `Kept.key`. */
  key?: CryptoKeyPair;
}

export interface Kept {
  key: CryptoKeyPair;
  token?: Token;
  /** By host id. */
  hosts: Record<string, Confirmed>;
  /** This browser's requests, by host id. A computer here only isn't one it reached. */
  asked?: AskedHosts;
  /** The computer the app last showed, which a page with no link opens. */
  last?: string;
}

const DB = "parallax-hosted";
const STORE = "kept";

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
      const transaction = db.transaction(STORE, mode);
      const request = step(transaction.objectStore(STORE));
      transaction.oncomplete = () => (db.close(), resolve(request.result));
      transaction.onabort = () => (db.close(), reject(transaction.error));
    };
  });
}

/** Keeps what `edit` makes of what's kept, in the one transaction that read it, or nothing if it throws. */
async function update(edit: (kept: Kept | undefined) => Kept): Promise<Kept> {
  let kept!: Kept;
  let thrown: unknown;
  await run("readwrite", (store) => {
    const stored: IDBRequest<Kept | undefined> = store.get(STORE);
    stored.onsuccess = () => {
      try {
        store.put((kept = edit(stored.result)), STORE);
      } catch (error) {
        thrown = error;
        store.transaction.abort();
      }
    };
    return stored;
  }).catch((error: unknown) => {
    throw thrown ?? error;
  });
  return kept;
}

/**
 * What this browser keeps, with a new key the first time, when it also asks the browser to keep
 * its storage, so it isn't cleared under storage pressure and asked for again as a new device.
 */
export async function load(): Promise<Kept> {
  const kept = await run<Kept | undefined>("readonly", (store) => store.get(STORE));
  if (kept) return kept;
  const fresh: Kept = { key: await newDpopKey(), hosts: {} };
  // Another tab may have kept its own meanwhile, whose key is this browser's then.
  const first = await update((stored) => stored ?? fresh);
  await navigator.storage?.persist?.().catch(() => false);
  return first;
}

/**
 * Changes what this browser keeps, as it is now, and answers with it. No tab writes over another's
 * change, and after a Sign out there's nothing to change.
 */
export const change = (edit: (kept: Kept) => void): Promise<Kept> =>
  update((kept) => {
    if (!kept) throw new Error("this browser keeps nothing now");
    edit(kept);
    return kept;
  });

/** Deletes what this browser keeps: its keys, the token, its requests, and every computer. */
export const clear = () => run("readwrite", (store) => store.delete(STORE));
