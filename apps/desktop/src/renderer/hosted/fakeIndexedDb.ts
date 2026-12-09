// An in-memory `indexedDB` for tests, with only what store.ts and guestLink.ts call: `open` with
// its upgrade, one object store per transaction, and `get`, `put`, `delete`, and `getAllKeys`.
// Each request answers in a later microtask, as a browser's answers after the call returns.

type Request<T> = { result: T; error: null; onsuccess?: () => void; onerror?: () => void };

function answer<T>(result: T, before?: (request: Request<T>) => void): Request<T> {
  const request: Request<T> = { result, error: null };
  queueMicrotask(() => {
    before?.(request);
    request.onsuccess?.();
  });
  return request;
}

/** Puts a new, empty `indexedDB` on `globalThis` and returns its databases, by name then store. */
export function installFakeIndexedDb(): Map<string, Map<string, Map<IDBValidKey, unknown>>> {
  const databases = new Map<string, Map<string, Map<IDBValidKey, unknown>>>();
  const database = (stores: Map<string, Map<IDBValidKey, unknown>>) => ({
    createObjectStore: (name: string) => void stores.set(name, new Map()),
    transaction: (name: string) => ({
      objectStore: () => {
        const rows = stores.get(name)!;
        return {
          get: (key: IDBValidKey) => answer(rows.get(key)),
          put: (value: unknown, key: IDBValidKey) => answer(void rows.set(key, value)),
          delete: (key: IDBValidKey) => answer(void rows.delete(key)),
          getAllKeys: () => answer([...rows.keys()]),
        };
      },
    }),
    close: () => {},
  });
  const open = (name: string) => {
    const made = !databases.has(name);
    if (made) databases.set(name, new Map());
    const db = database(databases.get(name)!);
    return answer(db, (request) => {
      if (made) (request as { onupgradeneeded?: () => void }).onupgradeneeded?.();
    });
  };
  Object.assign(globalThis, { indexedDB: { open } });
  return databases;
}
