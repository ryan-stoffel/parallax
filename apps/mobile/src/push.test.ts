import { expect, test, vi } from "vitest";

const posted: { identifier: string; content: { body: string } }[] = [];
vi.mock("expo-constants", () => ({ default: {} }));
vi.mock("expo-notifications", () => ({
  setNotificationHandler: () => {},
  scheduleNotificationAsync: async (n: (typeof posted)[number]) => void posted.push(n),
  getPermissionsAsync: async () => ({ granted: true }),
  getDevicePushTokenAsync: async () => ({ data: "ab" }),
}));
vi.mock("expo-secure-store", () => ({}));
vi.mock("i18next", () => ({ t: (key: string) => key }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../modules/thread-status", () => ({}));
vi.mock("./androidPush", () => ({}));
vi.mock("./androidThreads", () => ({ RUNNING: "running" }));

const { notify, registerWithRelay } = await import("./push");

test("a guest's message and an approval on one thread each keep their notification", () => {
  notify("needsYou", "host", "run", "Fix the bug");
  notify("guest", "host", "run", "Fix the bug");
  expect(posted.map((n) => [n.identifier, n.content.body])).toEqual([
    ["run:needsYou", "Needs your approval"],
    ["run:guest", "A guest suggested a message"],
  ]);
});

test("registering while Parallax Connect is paused says so, and any other refusal gives its status", async () => {
  const answering = (body: string, status: number) => vi.stubGlobal("fetch", async () => new Response(body, { status }));
  for (const [body, status] of [['{"error":"paused"}', 500], ["error code: 1103\n", 503]] as const) {
    answering(body, status);
    expect(await registerWithRelay(async () => "token")).toMatch(/^Parallax Connect is paused\./);
  }
  answering('{"error":"unauthorized"}', 401);
  expect(await registerWithRelay(async () => "token")).toBe("Parallax Connect refused this phone ({{status}}).");
  vi.unstubAllGlobals();
});
