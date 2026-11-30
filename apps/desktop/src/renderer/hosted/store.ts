// What the hosted client keeps in this browser's IndexedDB (0108): its DPoP key, which IndexedDB
// stores without its private half ever being readable, the account's access token for its day,
// and the computers the user confirmed, with each one's session. Nothing else is kept.

import { newDpopKey } from "./crypto";
import type { Token } from "./oauth";

/** A computer the user confirmed by its code, and its session there once plxd gave one. */
export interface Confirmed {
  name: string;
  session?: string;
}

export interface Kept {
  key: CryptoKeyPair;
  token?: Token;
  /** By host id. */
  hosts: Record<string, Confirmed>;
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
