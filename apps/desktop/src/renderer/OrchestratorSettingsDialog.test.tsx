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
  /** Draws it with what the orchestrator has become. */
  const become = (now: Partial<Orchestrator>) =>
    act(() =>
      root.render(
        <>
          <Notifications />
          <OrchestratorSettingsDialog
            ref={ref}
            hostId="local"
            orchestrator={{ ...orchestrator, ...now }}
            view={view}
            runs={runs}
            onOpenNotifications={onOpenNotifications}
          />
        </>,
      ),
    );
  become(change);
  await settle();
  act(() => ref.current!.open());
  await settle();
  return { ref, view, update, onOpenNotifications, become };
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
const tab = (name: string) =>
  [...dialog().querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === name)!;
const page = (name: string) => click(tab(name));
const losing = () =>
  [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].find((d) =>
    d.textContent?.includes("Discard unsaved changes?"),
  )!;
const nameField = () =>
  [...dialog().querySelectorAll("label")].find((l) => l.textContent === "Name")!
    .control as HTMLInputElement;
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

test("Close asks before losing words that couldn't be saved, and Keep editing goes back to them", async () => {
  await open({ update: async () => "The host is out of space." });
  await type(nameField(), "Ember two");
  await click(button("Close"));
  expect(dialog().open).toBe(true);
  expect(document.body.textContent).toContain("The host is out of space.");
  await page("Notifications");
  await click(button("Close"));
  await click(button("Keep editing", losing()));
  expect(tab("General").getAttribute("aria-selected")).toBe("true");
  expect((document.activeElement as HTMLInputElement).value).toBe("Ember two");
  await click(button("Close"));
  await click(button("Discard changes", losing()));
  expect(dialog().open).toBe(false);
});

test("Escape asks each time while words are unsaved, and closes a dialog over it first", async () => {
  await open();
  await type(instructions(), "x".repeat(33_000));
  const escape = async (from: Element = document.activeElement!) => {
    const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => void from.dispatchEvent(e));
    await settle();
    return e.defaultPrevented;
  };
  expect(dialog().getAttribute("closedby")).toBe("none");
  for (let i = 0; i < 3; i++) {
    expect(await escape()).toBe(true);
    expect(dialog().open).toBe(true);
    // The one that asks has the next Escape, which the browser closes it on.
    expect(await escape(losing())).toBe(false);
    await click(button("Keep editing", losing()));
    expect(document.activeElement).toBe(instructions());
    expect(instructions().value).toHaveLength(33_000);
  }
  expect(calls("memory/write")).toEqual([]);
});

test("a field nobody typed in follows a change from elsewhere, and never puts the old one back", async () => {
  const { update, become } = await open({ change: { checks: "pnpm test" } });
  await page("Landing");
  const checks = () =>
    dialog().querySelector<HTMLTextAreaElement>('[data-setting="checks"] textarea')!;
  expect(checks().value).toBe("pnpm test");
  become({ name: "renamed on my phone", checks: "cargo test" });
  expect(nameField().value).toBe("renamed on my phone");
  expect(checks().value).toBe("cargo test");
  await click(button("Close"));
  expect(dialog().open).toBe(false);
  act(() => unmount());
  await settle();
  expect(update).not.toHaveBeenCalled();

  // One that was saved from here follows the next change too.
  const again = await open({ change: { checks: "pnpm test" } });
  await page("Landing");
  await type(checks(), "pnpm check");
  await act(async () => checks().blur());
  await settle();
  expect(again.update).toHaveBeenCalledExactlyOnceWith("o-1", { checks: "pnpm check" });
  again.become({ checks: "pnpm check" });
  again.become({ checks: "cargo test" });
  expect(checks().value).toBe("cargo test");
  act(() => unmount());
  await settle();
  expect(again.update).toHaveBeenCalledTimes(1);
});

test("Escape closes it over a dialog that was already open, and waits for one opened since", async () => {
  const add = () => {
    const other = document.body.appendChild(document.createElement("dialog"));
    other.showModal();
    return other;
  };
  const under = add();
  await open();
  const escape = async () => {
    const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => void document.body.dispatchEvent(e));
    await settle();
    return e.defaultPrevented;
  };
  const over = add();
  expect(await escape()).toBe(false);
  expect(dialog().open).toBe(true);
  over.close();
  expect(await escape()).toBe(true);
  expect(dialog().open).toBe(false);
  expect(under.open).toBe(true);
});

test("words that didn't save stay in their field, to try again or put back", async () => {
  answers["memory/read"] = () => ({ content: "Use pnpm.", revision: "r" });
  const { update } = await open({ update: vi.fn(async () => "The host is out of space.") });
  await type(nameField(), "Ember two");
  await act(async () => nameField().blur());
  await settle();
  expect(dialog().textContent).toContain("Not saved. The host is out of space.");
  expect(dialog().textContent).not.toContain("Saved");
  await click(button("Retry"));
  expect(update).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain("Couldn't save ember");
  await click(button("Revert"));
  expect(nameField().value).toBe("ember");
  expect(document.body.textContent).not.toContain("Couldn't save ember");
  expect(dialog().textContent).not.toContain("Not saved.");

  // A connection that dies while it saves counts too, and another page doesn't cost the text.
  answers["memory/write"] = () => {
    throw new Error("The connection closed.");
  };
  await type(instructions(), "Use pnpm. Build before publishing.");
  await act(async () => instructions().blur());
  await settle();
  await page("Notifications");
  await page("General");
  expect(instructions().value).toBe("Use pnpm. Build before publishing.");
  expect(dialog().textContent).toContain("Not saved. The connection closed.");
  answers["memory/write"] = () => ({});
  await click(button("Retry"));
  expect(dialog().textContent).not.toContain("Not saved.");
  await click(button("Close"));
  expect(dialog().open).toBe(false);
});

test("a memory being edited is kept on another page, and Close asks before losing it", async () => {
  answers["memory/list"] = () => ({
    files: [{ path: "brief.md", kind: "brief", size: 9, modifiedAt: "2026-10-04T12:00:00Z" }],
  });
  answers["memory/read"] = () => ({ content: "Ship it.\n", revision: "r" });
  await open();
  await page("Memory");
  const editor = () => dialog().querySelector<HTMLTextAreaElement>('textarea[aria-label^="Edit"]')!;
  await click(
    [...dialog().querySelectorAll<HTMLElement>("button")].find((b) =>
      b.getAttribute("aria-label")?.startsWith("Edit"),
    )!,
  );
  await type(editor(), "Ship it on Friday.");
  await page("General");
  await page("Memory");
  expect(editor().value).toBe("Ship it on Friday.");
  await click(button("Close"));
  expect(dialog().open).toBe(true);
  await click(button("Discard changes", losing()));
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
  // The field says why, once, and offers nothing that would only fail again.
  expect(dialog().textContent).toContain("Too long: 40,000 of 32,768 bytes.");
  expect(document.body.textContent).not.toContain("Couldn't save ember");
  expect(button("Retry")).toBeUndefined();
  await click(button("Close"));
  expect(losing()).toBeDefined();
  await click(button("Keep editing", losing()));
  await click(button("Revert"));
  expect(instructions().value).toBe("Use pnpm.");
  await type(instructions(), "  ");
  await act(async () => instructions().blur());
  await settle();
  expect(calls("memory/delete")).toEqual([
    { scope: { kind: "orchestrator", id: "o-1" }, path: "instructions.md" },
  ]);
});

test("a role's model can be any provider that runs it, and its reset goes back to the default", async () => {
  const update = vi.fn(async () => undefined);
  await open({
    update,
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
  // A level the slider still rests on doesn't put the pick back.
  vi.useFakeTimers();
  const slider = [...models.querySelectorAll<HTMLInputElement>('input[type="range"]')].at(-1)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "0");
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => resets[0]!.click());
  await act(async () => vi.advanceTimersByTime(1000));
  expect(update.mock.calls).toEqual([["o-1", { childModel: { backend: "" } }]]);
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

test("a number of threads that can't be saved stays, with what would be, and Close asks", async () => {
  const { update } = await open();
  await page("Access and limits");
  const limit = () => dialog().querySelector<HTMLInputElement>('[aria-label="Threads at once"]')!;
  const leave = async (text: string) => {
    await type(limit(), text);
    await act(async () => limit().blur());
    await settle();
  };
  await leave("101");
  expect(limit().value).toBe("101");
  expect(dialog().textContent).toContain("Enter a whole number from 1 to 100.");
  await click(button("Close"));
  await click(button("Keep editing", losing()));
  await leave("2.5");
  expect(limit().getAttribute("aria-invalid")).toBe("true");
  expect(update).not.toHaveBeenCalled();
  await leave("8");
  expect(update).toHaveBeenCalledWith("o-1", { maxChildren: 8 });
  expect(limit().getAttribute("aria-invalid")).toBeNull();
  // Emptied, it goes back to what's saved.
  await leave("");
  expect(limit().value).toBe("5");
});
