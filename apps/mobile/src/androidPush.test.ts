import { expect, test, vi } from "vitest";

const stored = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (name: string) => (await Promise.resolve(), stored.get(name) ?? null),
  setItemAsync: async (name: string, value: string) => void (await Promise.resolve(), stored.set(name, value)),
  deleteItemAsync: async (name: string) => void stored.delete(name),
}));
const posted: string[] = [];
vi.mock("expo-notifications", () => ({
  AndroidImportance: { HIGH: 4 },
  registerTaskAsync: async () => {},
  setNotificationChannelAsync: async () => {},
  scheduleNotificationAsync: async (n: { identifier: string }) => void posted.push(n.identifier),
}));
let task: (event: { data: unknown }) => Promise<void>;
vi.mock("expo-task-manager", () => ({ defineTask: (_: string, run: typeof task) => void (task = run) }));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("./sealed", () => ({ openSealed: () => ({ title: "Fix the bug", text: "It needs you" }) }));
vi.mock("./language", () => ({ startLanguage: async () => {} }));
vi.mock("./androidThreads", () => ({ keepPush: async () => {} }));

const { forgetAndroidPushKeys, pushIn, saveAndroidPushKey } = await import("./androidPush");

test("two computers saving their push keys at once both keep them, and signing out drops both", async () => {
  await Promise.all([saveAndroidPushKey("host-a", "key-a"), saveAndroidPushKey("host-b", "key-b")]);
  expect(JSON.parse(stored.get("pushKeys")!)).toEqual({ "host-a": "key-a", "host-b": "key-b" });
  await forgetAndroidPushKeys();
  expect(stored.has("pushKeys")).toBe(false);
});

const payload = (state: string, more = {}) => ({
  data: { dataString: JSON.stringify({ hostId: "h", run: "r", state, ...more }) },
});

test("a push naming a state the app doesn't know is ignored", () => {
  expect(pushIn(payload("needsYou") as never)).toEqual({ hostId: "h", run: "r", state: "needsYou" });
  expect(pushIn(payload("paused") as never)).toBeUndefined();
});

test("a guest's message leaves the thread's own notification up", async () => {
  await saveAndroidPushKey("h", "key");
  await task({ data: payload("needsYou") });
  await task({ data: payload("needsYou", { guest: true }) });
  expect(posted).toEqual(["r:needsYou", "r:guest"]);
});
