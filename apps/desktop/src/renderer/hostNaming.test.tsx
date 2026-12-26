// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge } from "../preload/bridge";
import type { AgentRun } from "../protocol/generated/protocol";
import { useHostNaming } from "./hostNaming";
import { newThreadDefaults, newThreadPrefs, setNewThreadPrefs } from "./prefs";
import { subjectOf } from "./threads";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const luna = { backend: "codex", model: "gpt-6-luna", effort: "low" };
const haiku = { backend: "claude", model: "claude-haiku-5-5", effort: "low" };
let kept: object | undefined;
const request = vi.fn(async (_host: string, method: string, _params: object) => ({
  result: method === "host/settings/get" ? { autoResume: false, naming: kept } : {},
}));
const sent = () =>
  request.mock.calls.filter(([, m]) => m === "host/settings/set").map(([, , params]) => params);

let root: Root;
const Probe = ({ enabled }: { enabled: boolean }) => {
  useHostNaming("local", enabled);
  return null;
};
const settle = () => act(async () => void (await vi.runAllTimersAsync()));
const render = async (enabled = true) => {
  act(() => root.render(<Probe enabled={enabled} />));
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  request.mockClear();
  kept = undefined;
  newThreadPrefs.set(newThreadDefaults);
  window.parallax = { request } as unknown as ParallaxBridge;
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  newThreadPrefs.set(newThreadDefaults);
  vi.useRealTimers();
});

test("a host with no naming model gets the default, and an older plxd isn't asked", async () => {
  await render(false);
  expect(request).not.toHaveBeenCalled();
  await render();
  expect(sent()).toEqual([{ naming: luna }]);
});

test("an app that never changed the setting leaves the host's, and one that did replaces it", async () => {
  kept = haiku;
  await render();
  expect(sent()).toEqual([]);

  act(() => root.unmount());
  root = createRoot(document.createElement("div"));
  setNewThreadPrefs({ naming: { provider: "claude", id: "claude-haiku-5-5" } });
  await render();
  expect(sent()).toEqual([{ naming: haiku }]);
});

test("a change goes to the host once it settles, back to the default included", async () => {
  kept = luna;
  await render();
  act(() => setNewThreadPrefs({ namingInstructions: "Start" }));
  await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
  act(() => setNewThreadPrefs({ namingInstructions: "Start with the ticket. " }));
  await settle();
  act(() => setNewThreadPrefs({ namingInstructions: "" }));
  await settle();
  expect(sent()).toEqual([
    { naming: { ...luna, titleInstructions: "Start with the ticket." } },
    { naming: luna },
  ]);
});

test("an orchestrator's thread keeps its first line for a commit and a pull request", () => {
  const run = { id: "r", prompt: "feat: add a search command\n\nDetails." } as AgentRun;
  expect(subjectOf(run, "Search Command")).toBe("Search Command");
  expect(subjectOf(run, undefined)).toBe("feat: add a search command");
  expect(subjectOf({ ...run, orchestratorThread: "o" }, "Search Command")).toBe(
    "feat: add a search command",
  );
});
