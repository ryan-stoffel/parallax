// An in-memory `indexedDB` for tests, with only what store.ts and guestLink.ts call: `open` with
// its upgrade, one object store per transaction, `get`, `put`, `delete`, and `getAllKeys`, and a
// transaction's `abort` and end. As in a browser, values are copied on their way in and out, each
// request answers in a later microtask, and one transaction ends before the next starts.

type Request<T> = { result: T; error: null; onsuccess?: () => void; onerror?: () => void };
type Rows = Map<IDBValidKey, unknown>;

/** Puts a new, empty `indexedDB` on `globalThis` and returns its databases, by name then store. */
export function installFakeIndexedDb(): Map<string, Map<string, Rows>> {
  const databases = new Map<string, Map<string, Rows>>();
  let last = Promise.resolve();
  const transaction = (rows: Rows) => {
    const waiting: (() => void)[] = [];
    let aborted = false;
    const ask = <T>(run: () => T): Request<T> => {
      const request = { error: null } as Request<T>;
      waiting.push(() => {
        request.result = run();
        request.onsuccess?.();
      });
      return request;
    };
    const made = {
      error: null,
      oncomplete: undefined as (() => void) | undefined,
      onabort: undefined as (() => void) | undefined,
      abort: () => void (aborted = true),
      objectStore: () => ({
        transaction: made,
        get: (key: IDBValidKey) => ask(() => structuredClone(rows.get(key))),
        put: (value: unknown, key: IDBValidKey) => {
          const copy = structuredClone(value);
          return ask(() => void rows.set(key, copy));
        },
        delete: (key: IDBValidKey) => ask(() => void rows.delete(key)),
        getAllKeys: () => ask(() => [...rows.keys()]),
      }),
    };
    last = last.then(async () => {
      const before = [...rows];
      for (let next = waiting.shift(); next && !aborted; next = waiting.shift()) {
        next();
        await Promise.resolve();
      }
      if (!aborted) return made.oncomplete?.();
      rows.clear();
      for (const [key, value] of before) rows.set(key, value);
      made.onabort?.();
    });
    return made;
  };
  const open = (name: string) => {
    const fresh = !databases.has(name);
    if (fresh) databases.set(name, new Map());
    const stores = databases.get(name)!;
    const db = {
      createObjectStore: (store: string) => void stores.set(store, new Map()),
      transaction: (store: string) => transaction(stores.get(store)!),
      close: () => {},
    };
    const request: Request<typeof db> & { onupgradeneeded?: () => void } = {
      result: db,
      error: null,
    };
    queueMicrotask(() => {
      if (fresh) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  };
  Object.assign(globalThis, { indexedDB: { open } });
  return databases;
}
