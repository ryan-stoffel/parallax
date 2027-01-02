import { beforeEach, expect, test } from "vite-plus/test";

import { thumbprint } from "./crypto";
import { installFakeIndexedDb } from "./fakeIndexedDb";
import { finishSignOut, followSignOut, signOut, type LeaveEnv } from "./signOut";
import { change, clear, load } from "./store";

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

/** A page's way out, with each step it took in `steps`. */
function leaving(
  session: Storage,
  steps: string[] = [],
): LeaveEnv & { steps: string[]; tell(): void } {
  return {
    session,
    steps,
    close: () => steps.push("close"),
    quiet: () => steps.push("quiet"),
    tell: () => steps.push("tell"),
    replace: (path) => steps.push(`replace ${path}`),
  };
}

/** A browser that signed in and reached a computer. */
async function signedIn() {
  await load();
  return change((kept) => {
    kept.token = { token: "access", issuedAt: 1, expiresAt: 2 };
    kept.hosts = { [HOST]: { name: "Mac mini", session: "session", approvedHosts: [] } };
    kept.last = HOST;
  });
}

test("Sign out deletes the key, token, computers, and the app's localStorage, then replaces the page", async () => {
  const before = await signedIn();
  const local = storage({ "parallax.theme": "dark", "parallax.openFiles": "[]" });
  const session = storage({ "parallax.signIn": "{}" });
  const out = leaving(session);

  await signOut({ clear, local, ...out });

  // It keeps nothing more and tells the other tabs before it forgets, and the new page takes
  // this one's place in history.
  expect(out.steps).toEqual(["close", "quiet", "tell", "replace /"]);
  expect(databases.get("parallax-hosted")!.get("kept")!.size).toBe(0);
  expect(local.length).toBe(0);
  expect(session.getItem("parallax.signIn")).toBeNull();
  // The next load starts as a new browser: another key, no token, no computers.
  const after = await load();
  expect(await thumbprint(after.key)).not.toBe(await thumbprint(before.key));
  expect(after.token).toBeUndefined();
  expect(after.hosts).toEqual({});
  expect(after.last).toBeUndefined();
});

test("the load after Sign out deletes what the page wrote as it unloaded", async () => {
  const local = storage();
  const session = storage();
  await signOut({ clear, local, ...leaving(session) });
  // A write and a save that were on their way.
  local.setItem("parallax.openFiles", "[]");
  await signedIn();

  await finishSignOut({ clear, local, session });

  expect(local.length).toBe(0);
  expect(session.length).toBe(0);
  expect(databases.get("parallax-hosted")!.get("kept")!.size).toBe(0);
});

test("a change on its way when another tab signed out keeps nothing", async () => {
  await signedIn();
  await clear();
  await expect(change((kept) => (kept.last = HOST))).rejects.toThrow("keeps nothing");
  expect(databases.get("parallax-hosted")!.get("kept")!.size).toBe(0);
});

test("a load that follows no Sign out deletes nothing", async () => {
  await signedIn();
  const local = storage({ "parallax.theme": "dark" });

  await finishSignOut({ clear, local, session: storage() });

  expect(local.getItem("parallax.theme")).toBe("dark");
  expect((await load()).token?.token).toBe("access");
});

test("a delete that fails is tried again on each load until it works", async () => {
  await signedIn();
  const local = storage({ "parallax.theme": "dark" });
  const session = storage();
  const out = leaving(session);
  const failing = () => Promise.reject(new Error("blocked"));

  await signOut({ clear: failing, local, ...out });
  // localStorage is empty and the page still leaves, marked.
  expect(local.length).toBe(0);
  expect(out.steps).toEqual(["close", "quiet", "tell", "replace /"]);

  // The next load fails too: it says so, and stays marked for the one after.
  await expect(finishSignOut({ clear: failing, local, session })).rejects.toThrow("blocked");
  expect(databases.get("parallax-hosted")!.get("kept")!.size).toBe(1);

  await finishSignOut({ clear, local, session });
  expect(databases.get("parallax-hosted")!.get("kept")!.size).toBe(0);
  expect(session.length).toBe(0);
});

test("a tab leaves when another tab signs out, and its next load forgets what it wrote", async () => {
  const local = storage();
  const session = storage();
  const out = leaving(session);
  const channel = new EventTarget() as unknown as BroadcastChannel;
  const stop = followSignOut(channel, out);
  const hear = () => channel.dispatchEvent(new Event("message"));

  hear();
  // It tells no one in turn, so two tabs can't send each other round.
  expect(out.steps).toEqual(["close", "quiet", "replace /"]);

  // This tab's own load then forgets, as the signed-out tab's does.
  local.setItem("parallax.openFiles", "[]");
  await signedIn();
  await finishSignOut({ clear, local, session });
  expect(local.length).toBe(0);
  expect(databases.get("parallax-hosted")!.get("kept")!.size).toBe(0);

  stop();
  hear();
  expect(out.steps).toHaveLength(3);
});
