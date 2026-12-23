// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge } from "../preload/bridge";
import type { ContextFile } from "../protocol/generated/protocol";
import type { OrchestratorContext } from "./ContextPanel";
import { ContextView } from "./ContextView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const file = (path: string): ContextFile => ({
  path,
  size: 2048,
  modifiedAt: "2026-10-04T12:00:00Z",
});

let answers: Record<string, (params: Record<string, unknown>) => unknown>;
let request: ReturnType<typeof vi.fn>;
let unmount = () => {};
beforeEach(() => {
  localStorage.clear();
  answers = {
    "memory/list": () => ({ files: [] }),
    "context/read": (p) => ({ content: `# About ${String(p["path"])}\n\nThe text.` }),
  };
  request = vi.fn(async (_host: string, method: string, params: Record<string, unknown>) =>
    answers[method]
      ? { logId: "log-1", result: answers[method](params) }
      : { error: { code: -32601, message: `no ${method}` } },
  );
});
afterEach(() => act(() => unmount()));

const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => {});
};
async function render(
  files: ContextFile[],
  capabilities: Record<string, unknown> = {},
  context: Partial<OrchestratorContext> = {},
) {
  window.parallax = {
    platform: "darwin",
    request,
    subscribe: () => () => {},
    connectionState: async () => ({ status: "connected", plxd: "", protocol: 1, capabilities }),
    onConnectionState: () => () => {},
  } as unknown as ParallaxBridge;
  const spies = { onRemoved: vi.fn(), onAskPlan: vi.fn(), onManage: vi.fn() };
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  unmount = () => {
    root.unmount();
    document.body.innerHTML = "";
  };
  act(() =>
    root.render(
      <ContextView
        hostId="local"
        orchestrator="o-1"
        context={{ files, loaded: true, onRemoved: spies.onRemoved, ...context }}
        onAskPlan={spies.onAskPlan}
        onManage={spies.onManage}
      />,
    ),
  );
  await settle();
  return spies;
}
const section = (label: string) =>
  document.querySelector<HTMLElement>(`section[aria-label="${label}"]`)!;
const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === name || b.textContent === name,
  )!;
const click = async (element: HTMLElement) => {
  await act(async () => element.click());
  await settle();
};
const calls = (method: string) =>
  request.mock.calls.filter(([, m]) => m === method).map(([, , p]) => p as unknown);

test("the plan is shown in place, the user's files without where plxd keeps them, and neither in the other's section", async () => {
  await render([file("notes.md"), file("brief.md"), file("files/spec/api.pdf"), file("report.md")]);
  expect(section("Plan").textContent).toContain("The text.");
  const files = section("Files").textContent;
  expect(files).toContain("api.pdf");
  expect(files).toContain("report.md");
  expect(files).not.toContain("notes.md");
  expect(files).not.toContain("brief.md");
});

test("with no plan, a button asks the orchestrator for one", async () => {
  const { onAskPlan } = await render([]);
  expect(section("Plan").textContent).toContain("No plan yet.");
  await click(button("Ask for a plan"));
  expect(onAskPlan).toHaveBeenCalledOnce();
});

test("a file opens over the tab, and Back or Escape returns to its row", async () => {
  await render([file("report.md")]);
  const tab = () => document.querySelector<HTMLElement>('[role="region"][aria-label="Context"]')!;
  const row = () =>
    [...section("Files").querySelectorAll("button")].find((b) =>
      b.textContent?.includes("report.md"),
    )!;
  act(() => row().focus());
  await click(row());
  expect(tab().hidden).toBe(true);
  expect(document.body.textContent).toContain("About report.md");
  await click(button("Back"));
  expect(tab().hidden).toBe(false);
  expect(document.activeElement).toBe(row());
  await click(row());
  await act(async () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(tab().hidden).toBe(false);
  expect(document.activeElement).toBe(row());
});

test("a list that fails says so once, over the memory that still loads, and is tried again", async () => {
  const retry = vi.fn();
  await render([], { memory: {} }, { loaded: false, error: "The disk is full.", retry });
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(document.body.textContent).toContain("The disk is full.");
  expect(section("Plan")).toBeNull();
  expect(section("Files")).toBeNull();
  expect(section("Memory")).not.toBeNull();
  await click(button("Retry"));
  expect(retry).toHaveBeenCalledOnce();
  // One it had before the failure stays.
  act(() => unmount());
  await render([file("report.md")], {}, { error: "The disk is full.", retry });
  expect(section("Files").textContent).toContain("report.md");
});

test("only a file the user added can be removed, after asking, by its whole path", async () => {
  const left = [file("report.md")];
  answers["context/removeFile"] = () => ({ files: left });
  const { onRemoved } = await render([file("files/spec.pdf"), ...left], {
    orchestratorFiles: {},
    fileUploads: { maxBytes: 10_000_000 },
  });
  const removes = [...section("Files").querySelectorAll("button")].filter((b) =>
    b.getAttribute("aria-label")?.startsWith("Remove"),
  );
  expect(removes).toHaveLength(1);
  await click(removes[0]!);
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
  expect(dialog.textContent).toContain("Remove spec.pdf?");
  expect(calls("context/removeFile")).toEqual([]);
  await click(button("Remove", dialog));
  expect(calls("context/removeFile")).toEqual([{ project: "o-1", path: "files/spec.pdf" }]);
  expect(onRemoved).toHaveBeenCalledWith(left);
});

test("memory is summed up, and each line opens it in the settings", async () => {
  answers["memory/list"] = (p) => ({
    files:
      (p["scope"] as { kind: string }).kind === "orchestrator"
        ? [
            { ...file("brief.md"), kind: "brief" },
            { ...file("instructions.md"), kind: "instructions" },
          ]
        : [],
  });
  answers["memory/read"] = () => ({
    content: "## Goal\n\n- Ship the **new** scheduler\n",
    revision: "r",
  });
  const { onManage } = await render([], { memory: {} });
  const memory = section("Memory");
  expect(memory.textContent).toContain("Ship the new scheduler");
  await click(
    [...memory.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Ship the"))!,
  );
  expect(onManage).toHaveBeenCalledOnce();
});

test("a folded section stays folded the next time", async () => {
  await render([]);
  const heading = (name: string) => section(name).querySelector<HTMLElement>("h3 button")!;
  await click(heading("Memory"));
  expect(heading("Memory").getAttribute("aria-expanded")).toBe("false");
  act(() => unmount());
  await render([]);
  expect(heading("Memory").getAttribute("aria-expanded")).toBe("false");
  expect(heading("Plan").getAttribute("aria-expanded")).toBe("true");
  await click(heading("Memory"));
});
