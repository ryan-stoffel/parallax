// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { ConnectionState, HostResponse, ParallaxBridge } from "../preload/bridge";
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
const onOpen = vi.fn();
const onReview = vi.fn();
let connection: (state: ConnectionState) => void;
const connected: ConnectionState = {
  status: "connected",
  plxd: "0.1.0",
  protocol: 1,
  capabilities: {
    memory: {},
    orchestratorFiles: {},
    orchestratorPermission: {},
    fileUploads: { maxBytes: 4000 },
  },
};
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
    connectionState: async () => connected,
    onConnectionState: (listen: (hostId: string, state: ConnectionState) => void) => {
      connection = (state) => act(() => listen("local", state));
      return () => {};
    },
    request: request as unknown as ParallaxBridge["request"],
  } as Partial<ParallaxBridge> as ParallaxBridge;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await render([{ id: "local", name: "This Mac" }]);
});
const render = (hosts: Partial<Host>[]) =>
  act(async () =>
    root.render(
      <NewOrchestratorForm
        ref={handle}
        hosts={hosts as Host[]}
        hostId="local"
        create={create}
        workspace={{ hostId: "local", repo }}
        onWorkspace={vi.fn()}
        onAdd={vi.fn()}
        isShown={() => shown}
        onReview={onReview}
        onCancel={vi.fn()}
        onCreated={onCreated}
        onOpen={onOpen}
      />,
    ),
  );
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

/** Waits for a try to end: the form is ready for another, or it said it's made. */
const settle = () =>
  vi.waitFor(async () => {
    // React shows what changed as each `act` ends, so the wait is between them.
    await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    const { disabled } = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    if (disabled && !onCreated.mock.calls.length) throw new Error("still working");
  });
const submit = async () => {
  onCreated.mockClear();
  act(() => document.querySelector("form")!.requestSubmit());
  await settle();
};
const type = (text: string) =>
  act(() => {
    const goal = document.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(goal, text);
    goal.dispatchEvent(new Event("input", { bubbles: true }));
  });
const pickFiles = (...files: File[]) =>
  act(() => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", {
      configurable: true,
      value: files,
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
const pick = (...names: string[]) => pickFiles(...names.map((name) => new File(["hello"], name)));
const alert = () => document.querySelector('[role="alert"]')?.textContent;
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === name);

test("it creates the orchestrator, then saves its brief and its files, then opens it", async () => {
  expect(handle.current!.dirty()).toBe(false);
  // A setting changed counts as much as anything typed.
  const access = document.querySelector<HTMLButtonElement>('[role="switch"]')!;
  act(() => access.click());
  expect(handle.current!.dirty()).toBe(true);
  act(() => access.click());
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
  expect(onCreated).toHaveBeenCalledWith("local", made, { goal: true, files: 2 }, true);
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
  expect(onCreated).toHaveBeenCalledWith("local", made, { goal: true, files: 2 }, true);
});

test("a file edited since it was added says so, and can be removed or added again", async () => {
  // As Chromium refuses to read one.
  const read = vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (
    this: FileReader,
  ) {
    Object.defineProperty(this, "error", { value: new DOMException("", "NotReadableError") });
    this.onerror?.({} as ProgressEvent<FileReader>);
  });
  pick("notes.md", "plan.pdf");
  await submit();
  const rows = () => [...document.querySelectorAll("ul li")].map((li) => li.textContent);
  expect(rows()).toEqual([
    "notes.mdChanged on disk. Add notes.md again.",
    "plan.pdfChanged on disk. Add plan.pdf again.",
  ]);
  expect(alert()).toBe("atlas is made, but 2 files weren’t added.");
  read.mockRestore();

  // One added again takes its place without asking, and only it is left to send.
  pickFiles(new File(["hello again"], "notes.md"));
  expect(rows()[0]).toBe("notes.md11 bytes");
  act(() => document.querySelector<HTMLElement>('[aria-label="Remove plan.pdf"]')!.click());
  expect(button("Create orchestrator")).toBeUndefined();
  act(() => button("Retry")!.click());
  await settle();
  expect(calls("context/addFile")).toEqual([
    { project: "o1", upload: "/up/notes.md", path: "notes.md" },
  ]);
  expect(create).toHaveBeenCalledOnce();
  expect(onCreated).toHaveBeenCalledWith("local", made, { goal: false, files: 1 }, true);
});

test("with every file that failed removed, nothing is left to retry", async () => {
  answers["context/addFile"] = () => refused("The disk is full.");
  pick("notes.md");
  await submit();
  act(() => document.querySelector<HTMLElement>('[aria-label="Remove notes.md"]')!.click());
  expect(alert()).toBeUndefined();
  expect(button("Retry")).toBeUndefined();
  // Not even its computer, removed meanwhile.
  await render([]);
  act(() => button("Open thread")!.click());
  await settle();
  expect(onCreated).toHaveBeenCalledWith("local", made, { goal: false, files: 0 }, true);
});

test("Create waits for a dropped folder to be read, so its files go too", async () => {
  let read: (file: File) => void;
  const entry = {
    name: "notes.md",
    isFile: true,
    file: (done: (f: File) => void) => (read = done),
  };
  const drop = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), {
    dataTransfer: {
      types: ["Files"],
      items: [{ kind: "file", webkitGetAsEntry: () => entry }],
      files: [],
    },
  });
  act(() => void document.querySelector("form")!.dispatchEvent(drop));
  expect(button("Create orchestrator")!.disabled).toBe(true);
  act(() => document.querySelector("form")!.requestSubmit());
  expect(create).not.toHaveBeenCalled();
  await act(async () => read!(new File(["hello"], "notes.md")));
  expect(button("Create orchestrator")!.disabled).toBe(false);
  await submit();
  expect(calls("context/addFile")).toHaveLength(1);
});

test("another file of a staged one's name is asked about before it replaces it, and holds up Create", async () => {
  pick("notes.md", "plan.pdf");
  const create = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Create orchestrator",
    )!;
  pickFiles(new File(["hello again"], "notes.md"));
  const row = () => document.querySelector("ul li")!;
  expect(row().textContent).toContain("Replace 5 bytes with 11 bytes?");
  expect(document.activeElement).toBe(button("Keep"));
  expect(create().disabled).toBe(true);
  // A host that takes no files has nothing to ask, so it doesn't hold up Create.
  const { orchestratorFiles: _, ...capabilities } = connected.capabilities;
  connection({ ...connected, capabilities });
  expect(create().disabled).toBe(false);
  connection(connected);
  expect(create().disabled).toBe(true);
  act(() => button("Keep")!.click());
  expect(row().textContent).toBe("notes.md5 bytes");
  pickFiles(new File(["hello again"], "notes.md"));
  act(() => button("Replace")!.click());
  expect(row().textContent).toBe("notes.md11 bytes");
  expect(create().disabled).toBe(false);

  // Removing one moves the focus on to the next, then to the button that adds more.
  const remove = () => document.querySelector<HTMLElement>("[data-remove]");
  act(() => remove()!.click());
  expect(document.activeElement).toBe(remove());
  act(() => remove()!.click());
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Add context");
});

test("a name left blank says to enter one", async () => {
  const name = document.querySelector<HTMLInputElement>('input[placeholder="Orchestrator name"]')!;
  act(() => {
    name.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, " ");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(alert()).toBeUndefined();
  act(() => name.blur());
  expect(alert()).toBe("Enter a name");
  expect(document.getElementById(name.getAttribute("aria-describedby")!)?.textContent).toBe(
    "Enter a name",
  );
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
  expect(onCreated).toHaveBeenLastCalledWith("local", made, { goal: false, files: 0 }, false);
  const ready = notify.mock.calls[0]![0];
  expect(ready.title).toBe("atlas is ready");
  // Opening it from there isn't creating it again, which would end the next one's draft.
  onCreated.mockClear();
  (ready.action as { run: () => void }).run();
  expect(onOpen).toHaveBeenCalledWith("local", made, { goal: false, files: 0 });
  expect(onCreated).not.toHaveBeenCalled();
});

test("while the host is disconnected it keeps what's in it and waits, so nothing is left out", async () => {
  type("Ship it");
  pick("notes.md");
  answers["context/addFile"] = () => refused("The connection closed.");
  await submit();
  expect(onCreated).not.toHaveBeenCalled();
  connection({
    status: "failed",
    error: { reason: "exited", message: "" } as never,
    retrying: false,
  });
  expect(document.querySelector('[role="status"]')?.textContent).toBe("This Mac isn't connected.");
  expect(document.querySelector("textarea")!.value).toBe("Ship it");
  expect(document.querySelector("ul")!.textContent).toContain("notes.md");
  expect(button("Retry")!.disabled).toBe(true);
  act(() => document.querySelector("form")!.requestSubmit());
  expect(onCreated).not.toHaveBeenCalled();

  delete answers["context/addFile"];
  connection(connected);
  act(() => button("Retry")!.click());
  await settle();
  expect(calls("context/addFile")).toHaveLength(2);
  expect(create).toHaveBeenCalledOnce();
  expect(onCreated).toHaveBeenCalledWith("local", made, { goal: true, files: 1 }, true);
});
