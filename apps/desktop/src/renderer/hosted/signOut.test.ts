import { beforeEach, expect, test } from "vite-plus/test";

import { installFakeIndexedDb } from "./fakeIndexedDb";
import { finishSignOut, signOut } from "./signOut";
import { clear, load, save } from "./store";

/** A `Storage` over a map. */
function storage(entries: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, value),
  };
}

const HOST = "h".repeat(43);

let databases: ReturnType<typeof installFakeIndexedDb>;
beforeEach(() => {
  databases = installFakeIndexedDb();
});

/** A browser that signed in and reached a computer. */
async function signedIn() {
  const kept = await load();
  kept.token = { token: "access", issuedAt: 1, expiresAt: 2 };
  kept.hosts = { [HOST]: { name: "Mac mini", session: "session", approvedHosts: [] } };
  kept.last = HOST;
  await save(kept);
  return kept;
}

test("Sign out deletes the key, token, computers, and the app's localStorage, then loads the page", async () => {
  const before = await signedIn();
  const local = storage({ "parallax.theme": "dark", "parallax.openFiles": "[]" });
  const session = storage({ "parallax.signIn": "{}" });
  const steps: string[] = [];

  await signOut({
    clear,
    local,
    session,
    close: () => steps.push("close"),
    navigate: (path) => steps.push(`navigate ${path}`),
  });

  expect(steps).toEqual(["close", "navigate /"]);
  expect(databases.get("parallax-hosted")!.get("kept")!.size).toBe(0);
  expect(local.length).toBe(0);
  expect(session.getItem("parallax.signIn")).toBeNull();
  // The next load starts as a new browser: another key, no token, no computers.
  const after = await load();
  expect(after.key).not.toBe(before.key);
  expect(after.token).toBeUndefined();
  expect(after.hosts).toEqual({});
  expect(after.last).toBeUndefined();
});

test("the load after Sign out deletes what the page wrote as it unloaded", async () => {
  const local = storage();
  const session = storage();
  await signOut({ clear, local, session, close: () => {}, navigate: () => {} });
  // The app's `beforeunload` writes, and a save that was on its way.
  local.setItem("parallax.openFiles", "[]");
  await signedIn();

  await finishSignOut({ clear, local, session });

  expect(local.length).toBe(0);
  expect(session.length).toBe(0);
  expect(databases.get("parallax-hosted")!.get("kept")!.size).toBe(0);
});

test("a load that follows no Sign out deletes nothing", async () => {
  await signedIn();
  const local = storage({ "parallax.theme": "dark" });

  await finishSignOut({ clear, local, session: storage() });

  expect(local.getItem("parallax.theme")).toBe("dark");
  expect((await load()).token?.token).toBe("access");
});

test("Sign out still empties localStorage and loads the page when IndexedDB fails", async () => {
  const local = storage({ "parallax.theme": "dark" });
  let navigated = false;
  const failing = () => Promise.reject(new Error("blocked"));

  await expect(
    signOut({
      clear: failing,
      local,
      session: storage(),
      close: () => {},
      navigate: () => (navigated = true),
    }),
  ).rejects.toThrow("blocked");

  expect(local.length).toBe(0);
  expect(navigated).toBe(true);
});
