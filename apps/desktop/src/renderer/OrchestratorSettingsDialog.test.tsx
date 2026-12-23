// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge } from "../preload/bridge";
import type { AgentRun, Orchestrator, ProviderInfo } from "../protocol/generated/protocol";
import { Notifications } from "./notifications";
import {
  OrchestratorSettingsDialog,
  type OrchestratorSettingsHandle,
} from "./OrchestratorSettingsDialog";
import { alertsOf } from "./prefs";
import { emptyThreads, idleThreads, type ThreadsView } from "./threads";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// happy-dom has no popovers.
HTMLElement.prototype.showPopover = () => {};
HTMLElement.prototype.hidePopover = () => {};

const every = {
  memory: {},
  providers: {},
  orchestratorEdit: {},
  orchestratorInstructions: {},
  orchestratorModels: {},
  orchestratorPermission: {},
  orchestratorAutonomy: {},
  orchestratorPlacement: {},
  orchestratorDelete: {},
  integrationBranch: {},
  checks: {},
};
const provider = (id: string, name: string, orchestrator: boolean): ProviderInfo =>
  ({
    instance: { id, kind: id, name, enabled: true, args: [], env: [], models: [] },
    installed: true,
    models: [],
    permissions: ["auto", "bypass"],
    efforts: true,
    orchestrator,
  }) as unknown as ProviderInfo;
const orchestrator = {
  id: "o-1",
  name: "ember",
  repoPath: "/src/ember",
  createdAt: "2026-10-04T12:00:00Z",
  autonomy: "routine",
  maxChildren: 5,
} as unknown as Orchestrator;

let answers: Record<string, (params: Record<string, unknown>) => unknown>;
let request: ReturnType<typeof vi.fn>;
let unmount = () => {};
beforeEach(() => {
  localStorage.clear();
  answers = {
    "providers/list": () => ({
      providers: [
        provider("claude", "Claude", true),
        provider("codex", "Codex", true),
        provider("opencode", "OpenCode", false),
      ],
    }),
    "accounts/defaults/get": () => ({
      orchestrator: { kind: "subscription", backend: "claude" },
      worker: { kind: "subscription", backend: "codex" },
    }),
    "memory/list": () => ({ files: [] }),
    "memory/write": () => ({}),
    "memory/delete": () => ({}),
    "host/settings/get": () => ({ settings: {} }),
  };
  request = vi.fn(async (_host: string, method: string, params: Record<string, unknown>) =>
    method === "memory/read" && !answers[method]
      ? { error: { code: -32000, message: "none", data: { kind: "contextNotFound" } } }
      : answers[method]
        ? { logId: "log-1", result: answers[method](params) }
        : { error: { code: -32601, message: `no ${method}` } },
  );
});
afterEach(() => {
  // Notifications outlive a render, so close this test's.
  for (const close of document.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Notifications"] button[aria-label="Close"]',
  ))
    act(() => close.click());
  act(() => unmount());
  vi.useRealTimers();
});

const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => {});
};
async function open({
  capabilities = every,
  change = {},
  update = vi.fn(async () => undefined as string | undefined),
  runs = 1,
  run,
}: {
  capabilities?: Record<string, unknown>;
  change?: Partial<Orchestrator>;
  update?: (id: string, change: object) => Promise<string | undefined>;
  runs?: number;
  run?: AgentRun;
} = {}) {
  window.parallax = {
    platform: "darwin",
    request,
    subscribe: () => () => {},
    connectionState: async () => ({ status: "connected", plxd: "", protocol: 1, capabilities }),
    onConnectionState: () => () => {},
  } as unknown as ParallaxBridge;
  const view = {
    ...idleThreads,
    capabilities,
    state: { ...emptyThreads, runs: run ? { [run.id]: run } : {} },
    updateOrchestrator: update,
    archive: vi.fn(async () => undefined),
    removeOrchestrator: vi.fn(async () => undefined),
  } as unknown as ThreadsView;
  const ref = createRef<OrchestratorSettingsHandle>();
  const onOpenNotifications = vi.fn();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  unmount = () => {
    root.unmount();
    document.body.innerHTML = "";
  };
  act(() =>
    root.render(
      <>
        <Notifications />
        <OrchestratorSettingsDialog
          ref={ref}
          hostId="local"
          orchestrator={{ ...orchestrator, ...change }}
          view={view}
          runs={runs}
          onOpenNotifications={onOpenNotifications}
        />
      </>,
    ),
  );
  await settle();
  act(() => ref.current!.open());
  await settle();
  return { ref, view, update, onOpenNotifications };
}
const dialog = () => document.querySelector<HTMLDialogElement>("dialog[aria-labelledby]")!;
const tabs = () =>
  [...dialog().querySelectorAll('[role="tab"]')].flatMap((tab) =>
    tab.closest('[aria-orientation="vertical"]') ? [tab.textContent] : [],
  );
const button = (name: string, within: ParentNode = dialog()) =>
  [...within.querySelectorAll<HTMLElement>('button, [role="switch"]')].find(
    (b) => b.getAttribute("aria-label") === name || b.textContent === name,
  )!;
const click = async (element: HTMLElement) => {
  await act(async () => element.click());
  await settle();
};
const page = (name: string) =>
  click(
    [...dialog().querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent === name,
    )!,
  );
const instructions = () => dialog().querySelector<HTMLTextAreaElement>("textarea")!;
const type = (box: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(async () => {
    box.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
const calls = (method: string) =>
  request.mock.calls.filter(([, m]) => m === method).map(([, , p]) => p as unknown);

test("a plxd without the newer settings shows only the pages it can fill", async () => {
  await open({ capabilities: {}, change: { repoPath: undefined } });
  expect(tabs()).toEqual(["General", "Notifications", "Archive and delete"]);
  expect(dialog().textContent).not.toContain("Thread instructions");
  expect(dialog().textContent).not.toContain("Models");
  act(() => unmount());
  await open();
  expect(tabs()).toEqual([
    "General",
    "Notifications",
    "Memory",
    "Landing",
    "Access and limits",
    "Archive and delete",
  ]);
});

test("Close saves the field being typed in and waits for it", async () => {
  await open();
  await type(instructions(), "Use pnpm.");
  await click(button("Close"));
  expect(calls("memory/write")).toEqual([
    {
      scope: { kind: "orchestrator", id: "o-1" },
      path: "instructions.md",
      content: "Use pnpm.",
    },
  ]);
  expect(dialog().open).toBe(false);
});

test("Close asks before losing words that couldn't be saved", async () => {
  await open({ update: async () => "The host is out of space." });
  await type(dialog().querySelector<HTMLInputElement>('input[aria-label="Name"]')!, "Ember two");
  await click(button("Close"));
  expect(dialog().open).toBe(true);
  expect(document.body.textContent).toContain("The host is out of space.");
  const losing = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].find((d) =>
    d.textContent?.includes("Close without saving?"),
  )!;
  await click(
    [...losing.querySelectorAll<HTMLElement>("button")].findLast((b) => b.textContent === "Close")!,
  );
  expect(dialog().open).toBe(false);
});

test("cleared instructions are deleted, and ones past plxd's size aren't sent", async () => {
  answers["memory/read"] = () => ({ content: "Use pnpm.", revision: "r" });
  await open();
  expect(instructions().value).toBe("Use pnpm.");
  await type(instructions(), "é".repeat(20_000));
  await act(async () => instructions().blur());
  await settle();
  expect(calls("memory/write")).toEqual([]);
  expect(instructions().getAttribute("aria-invalid")).toBe("true");
  await type(instructions(), "  ");
  await act(async () => instructions().blur());
  await settle();
  expect(calls("memory/delete")).toEqual([
    { scope: { kind: "orchestrator", id: "o-1" }, path: "instructions.md" },
  ]);
});

test("a role's model can be any provider that runs it, and its reset goes back to the default", async () => {
  const { update } = await open({
    change: { childModel: { backend: "claude", model: "claude-opus-5-5", effort: "high" } },
  });
  const models = dialog().querySelector<HTMLElement>('section[aria-label="Models"]') ?? dialog();
  // The threads' row has a pick to drop, and the orchestrator's has none.
  const resets = [...models.querySelectorAll<HTMLElement>("button")].filter((b) =>
    ["Use the default model", "Keep the current model"].includes(
      b.getAttribute("aria-label") ?? "",
    ),
  );
  expect(resets).toHaveLength(1);
  await click(resets[0]!);
  expect(update).toHaveBeenCalledWith("o-1", { childModel: { backend: "" } });
});

test("turning a notification off is kept for this orchestrator on this computer", async () => {
  await open();
  await page("Notifications");
  await click(button("Finished"));
  expect(alertsOf("local/o-1", "done")).toBe(false);
  expect(alertsOf("local/o-1", "failed")).toBe(true);
  expect(alertsOf("local/o-2", "done")).toBe(true);
  await click(button("Finished"));
  expect(alertsOf("local/o-1", "done")).toBe(true);
});

test("one with no run can't be archived, and deleting asks first", async () => {
  const { view } = await open({ runs: 4 });
  await page("Archive and delete");
  expect((button("Archive") as HTMLButtonElement).disabled).toBe(true);
  await click(button("Delete…"));
  expect(view.removeOrchestrator).not.toHaveBeenCalled();
  const confirm = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].find((d) =>
    d.textContent?.includes("Delete this orchestrator?"),
  )!;
  await click(button("Delete", confirm));
  expect(view.removeOrchestrator).toHaveBeenCalledWith("o-1");
});
