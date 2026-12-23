// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { HostResponse, ParallaxBridge } from "../preload/bridge";
import type { Orchestrator, Repo } from "../protocol/generated/protocol";
import type { Host } from "./hosts";
import { NewOrchestratorForm, type NewOrchestratorHandle } from "./NewOrchestratorForm";
import * as notifications from "./notifications";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const repo = { id: "r1", name: "atlas", path: "/code/atlas" } as Repo;
const made = { id: "o1", name: "atlas" } as Orchestrator;
const refused = (message: string) => ({ logId: "l", error: { code: -32000, message } });

type Answer = (params: Record<string, unknown>) => unknown;
let answers: Record<string, Answer>;
const request = vi.fn(
  async (_host: string, method: string, params: Record<string, unknown>) =>
    (answers[method]?.(params) ?? { logId: "l", result: {} }) as HostResponse<unknown>,
);
const calls = (method: string) =>
  request.mock.calls.filter(([, m]) => m === method).map(([, , params]) => params);

let root: Root;
let shown: boolean;
const handle = createRef<NewOrchestratorHandle>();
const create = vi.fn();
const onCreated = vi.fn();
const onReview = vi.fn();
const notify = vi.spyOn(notifications, "notify").mockImplementation(() => {});

beforeEach(async () => {
  vi.clearAllMocks();
  shown = true;
  create.mockResolvedValue(made);
  answers = {
    "host/upload": (p) => ({ logId: "l", result: { path: `/up/${String(p["name"])}` } }),
  };
  window.parallax = {
    platform: "darwin",
    connectionState: async () => ({
      status: "connected",
      plxd: "0.1.0",
      protocol: 1,
      capabilities: { memory: {}, orchestratorFiles: {}, fileUploads: { maxBytes: 4000 } },
    }),
    onConnectionState: () => () => {},
    request: request as unknown as ParallaxBridge["request"],
  } as Partial<ParallaxBridge> as ParallaxBridge;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <NewOrchestratorForm
        ref={handle}
        hosts={[{ id: "local", name: "This Mac" }] as Host[]}
        hostId="local"
        create={create}
        workspace={{ hostId: "local", repo }}
        onWorkspace={vi.fn()}
        onAdd={vi.fn()}
        isShown={() => shown}
        onReview={onReview}
        onCancel={vi.fn()}
        onCreated={onCreated}
      />,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const submit = async () => {
  act(() => document.querySelector("form")!.requestSubmit());
  await settle();
};
const type = (text: string) =>
  act(() => {
    const goal = document.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(goal, text);
    goal.dispatchEvent(new Event("input", { bubbles: true }));
  });
const pick = (...names: string[]) =>
  act(() => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", {
      configurable: true,
      value: names.map((name) => new File(["hello"], name)),
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
const alert = () => document.querySelector('[role="alert"]')?.textContent;
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === name);

test("it creates the orchestrator, then saves its brief and its files, then opens it", async () => {
  expect(handle.current!.dirty()).toBe(false);
  type("  Ship the winter release ");
  pick("notes.md", "plan.pdf");
  expect(handle.current!.dirty()).toBe(true);
  await submit();
  expect(create).toHaveBeenCalledOnce();
  expect(calls("memory/write")).toEqual([
    {
      scope: { kind: "orchestrator", id: "o1" },
      path: "brief.md",
      content: "Ship the winter release\n",
    },
  ]);
  expect(calls("context/addFile")).toEqual([
    { project: "o1", upload: "/up/notes.md", path: "notes.md" },
    { project: "o1", upload: "/up/plan.pdf", path: "plan.pdf" },
  ]);
  expect(onCreated).toHaveBeenCalledWith("local", made, true);
  expect(notify).not.toHaveBeenCalled();
});

test("a file that fails keeps the orchestrator, and Retry sends only that file", async () => {
  type("Ship it");
  pick("notes.md", "plan.pdf");
  answers["context/addFile"] = (p) =>
    p["path"] === "plan.pdf" ? refused("The disk is full.") : { logId: "l", result: {} };
  await submit();
  expect(alert()).toBe("atlas is made, but 1 file wasn’t added.");
  expect(document.querySelector("ul")!.textContent).toContain("The disk is full.");
  expect(onCreated).not.toHaveBeenCalled();
  expect(button("Open thread")).toBeTruthy();

  delete answers["context/addFile"];
  request.mockClear();
  act(() => button("Retry")!.click());
  await settle();
  expect(create).toHaveBeenCalledOnce();
  expect(calls("memory/write")).toEqual([]);
  expect(calls("context/addFile")).toEqual([
    { project: "o1", upload: "/up/plan.pdf", path: "plan.pdf" },
  ]);
  expect(onCreated).toHaveBeenCalledWith("local", made, true);
});

test("closed while it's made, it says so rather than open it; closed when it fails, it offers Review", async () => {
  shown = false;
  create.mockResolvedValueOnce("No such folder.");
  await submit();
  const failed = notify.mock.calls[0]![0];
  expect([failed.title, failed.body]).toEqual(["Couldn’t create atlas", "No such folder."]);
  (failed.action as { run: () => void }).run();
  expect(onReview).toHaveBeenCalledOnce();

  notify.mockClear();
  await submit();
  expect(onCreated).toHaveBeenLastCalledWith("local", made, false);
  const ready = notify.mock.calls[0]![0];
  expect(ready.title).toBe("atlas is ready");
  (ready.action as { run: () => void }).run();
  expect(onCreated).toHaveBeenLastCalledWith("local", made, true);
});
