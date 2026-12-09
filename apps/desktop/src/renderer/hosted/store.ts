// What the hosted client keeps in this browser's IndexedDB (0108): its DPoP key, which IndexedDB
// stores without its private half ever being readable, the account's access token for its day,
// and the computers this browser reached, with each one's session and `approvedHosts`. Nothing
// else is kept, and Sign out deletes it all (`clear`).

import { newDpopKey } from "./crypto";
import type { Token } from "./oauth";

/**
 * A computer this browser reached: the user confirmed its code, or a computer reached before named
 * it in its `approvedHosts` (0108). Its session there once plxd gave one, and its own
 * `approvedHosts` once the app read them, which name the computers it vouches for.
 */
export interface Confirmed {
  name: string;
  session?: string;
  approvedHosts?: string[];
}

export interface Kept {
  key: CryptoKeyPair;
  token?: Token;
  /** By host id. */
  hosts: Record<string, Confirmed>;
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
      const request = step(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => (db.close(), resolve(request.result));
      request.onerror = () => (db.close(), reject(request.error));
    };
  });
}

/**
 * What this browser keeps, with a new key the first time, when it also asks the browser to keep
 * its storage, so it isn't cleared under storage pressure and asked for again as a new device.
 */
export async function load(): Promise<Kept> {
  const kept = await run<Kept | undefined>("readonly", (store) => store.get(STORE));
  if (kept) return kept;
  const fresh: Kept = { key: await newDpopKey(), hosts: {} };
  await save(fresh);
  await navigator.storage?.persist?.().catch(() => false);
  return fresh;
}

export const save = (kept: Kept) => run("readwrite", (store) => store.put(kept, STORE));

/** Deletes what this browser keeps: its key, the token, and every computer with its session. */
export const clear = () => run("readwrite", (store) => store.delete(STORE));
