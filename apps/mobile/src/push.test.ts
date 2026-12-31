import { expect, test, vi } from "vitest";

const posted: { identifier: string; content: { body: string } }[] = [];
vi.mock("expo-constants", () => ({ default: {} }));
vi.mock("expo-notifications", () => ({
  setNotificationHandler: () => {},
  scheduleNotificationAsync: async (n: (typeof posted)[number]) => void posted.push(n),
}));
vi.mock("expo-secure-store", () => ({}));
vi.mock("i18next", () => ({ t: (key: string) => key }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../modules/thread-status", () => ({}));
vi.mock("./androidPush", () => ({}));
vi.mock("./androidThreads", () => ({ RUNNING: "running" }));

const { notify } = await import("./push");

test("a guest's message and an approval on one thread each keep their notification", () => {
  notify("needsYou", "host", "run", "Fix the bug");
  notify("guest", "host", "run", "Fix the bug");
  expect(posted.map((n) => [n.identifier, n.content.body])).toEqual([
    ["run:needsYou", "Needs your approval"],
    ["run:guest", "A guest suggested a message"],
  ]);
});
