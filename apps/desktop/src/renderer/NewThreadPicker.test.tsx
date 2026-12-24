// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge } from "../preload/bridge";
import type { Repo } from "../protocol/generated/protocol";
import type { Host } from "./hosts";
import { NewThreadPicker, type NewThreadPickerHandle } from "./NewThreadPicker";
import { pickerPrefs } from "./prefs";
import { noRepo, type OtherRepo } from "./threads";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
window.parallax = {
  platform: "darwin",
  connectionState: async () => ({
    status: "connected",
    plxd: "0.1.0",
    protocol: 1,
    capabilities: { memory: {} },
  }),
  onConnectionState: () => () => {},
  request: async () => ({ logId: "l", result: {} }) as never,
} as Partial<ParallaxBridge> as ParallaxBridge;
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute("open");
  this.dispatchEvent(new Event("close"));
};

const repo = (name: string): Repo =>
  ({ id: name, name, path: `/code/${name}`, createdAt: "2026-01-01T00:00:00Z" }) as Repo;
const repos = ["atlas", "beacon", "cobalt"].map(repo);

const scrolled = vi.fn();
let root: Root;
let handle: { current: NewThreadPickerHandle | null };
const onPick = vi.fn();
const onOrchestrator = vi.fn();
const createOrchestrator = vi.fn();
const making = {
  hosts: [{ id: "local", name: "This Mac" }] as Host[],
  openHost: "local",
  createOrchestrator,
  onOrchestrator,
  onAddWorkspace: vi.fn(),
};

function render(lastUsed: [string, number][] = [], elsewhere: OtherRepo[] = []) {
  handle = createRef();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root.render(
      <NewThreadPicker
        ref={handle}
        groups={[
          ...repos.map((r) => ({ id: r.id, name: r.name })),
          { id: noRepo, name: "No repo" },
        ]}
        repos={repos}
        hostId="local"
        elsewhere={elsewhere}
        lastUsed={new Map(lastUsed)}
        onPick={onPick}
        onPickElsewhere={vi.fn()}
        orchestrators={[
          { key: "local/o1", name: "photon", icon: null, hint: "main", open: vi.fn() },
        ]}
        {...making}
      />,
    ),
  );
  act(() => handle.current!.open());
}

const box = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const names = () =>
  [...document.querySelectorAll('[role="option"]')].map(
    (o) => o.querySelector(".font-medium")!.textContent,
  );
const activeName = () => document.querySelector("[data-active] .font-medium")!.textContent;
const press = (key: string) =>
  act(() => {
    box().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });

beforeEach(() => {
  Element.prototype.scrollIntoView = scrolled;
  pickerPrefs.set({ order: "added", compact: false, orchestrators: true });
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

test("Up on the first row goes to the last and scrolls it into view, and Down wraps back", () => {
  render();
  expect(activeName()).toBe("atlas");
  press("ArrowUp");
  expect(activeName()).toBe("photon");
  expect(scrolled).toHaveBeenLastCalledWith({ block: "nearest" });
  press("ArrowDown");
  expect(activeName()).toBe("atlas");
});

test("a mouse move with no movement, as a scroll under a resting pointer sends, leaves the active row", () => {
  render();
  const row = document.querySelectorAll('[role="option"]')[2]!;
  const move = (movementX: number) =>
    act(() => {
      row.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, movementX }));
    });
  move(0);
  expect(activeName()).toBe("atlas");
  move(3);
  expect(activeName()).toBe("cobalt");
});

const nameBox = () =>
  document.querySelector<HTMLInputElement>('input[placeholder="Orchestrator name"]')!;
const goal = () => document.querySelector<HTMLTextAreaElement>("textarea")!;
const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(() => {
    const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(prototype.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const buttonNamed = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent === name || b.getAttribute("aria-label") === name,
  )!;
const side = () =>
  document.querySelector<HTMLInputElement>('fieldset[aria-label="Start"] input:checked')!.value;

test("Tab in the search goes to a new orchestrator thread, named for the repository last used", async () => {
  pickerPrefs.set({ order: "name", compact: false, orchestrators: true });
  createOrchestrator.mockResolvedValueOnce({ id: "o2", name: "beacon" });
  render([
    ["local/beacon", 9],
    ["local/atlas", 3],
  ]);
  press("Tab");
  expect(side()).toBe("orchestrator");
  // Whatever order the list is in.
  expect(nameBox().value).toBe("beacon");
  expect(document.activeElement).toBe(nameBox());
  await act(async () => nameBox().form!.requestSubmit());
  expect(createOrchestrator.mock.calls[0]!.slice(1, 3)).toEqual(["beacon", "/code/beacon"]);
  expect(onOrchestrator).toHaveBeenCalledWith(
    "local",
    { id: "o2", name: "beacon" },
    { goal: false, files: 0 },
  );
  expect(document.querySelector("dialog")!.open).toBe(false);
  expect(onPick).not.toHaveBeenCalled();
});

test("open() switches the open dialog, and it opens on Thread again after", () => {
  render();
  expect(side()).toBe("thread");
  act(() => handle.current!.open("orchestrator"));
  expect(side()).toBe("orchestrator");
  act(() => document.querySelector("dialog")!.close());
  act(() => handle.current!.open());
  expect(side()).toBe("thread");
  // Nothing was typed, so there's no draft to keep.
  expect(nameBox()).toBeNull();
});

test("a new orchestrator thread's draft stays through Thread and a close, until Cancel", async () => {
  render();
  await act(async () => handle.current!.open("orchestrator"));
  type(goal(), "Ship the winter release");
  act(() => handle.current!.open("thread"));
  act(() => handle.current!.open("orchestrator"));
  expect(goal().value).toBe("Ship the winter release");
  act(() => document.querySelector("dialog")!.close());
  await act(async () => handle.current!.open("orchestrator"));
  expect(goal().value).toBe("Ship the winter release");
  act(() => buttonNamed("Cancel").click());
  expect(document.querySelector("dialog")!.open).toBe(false);
  await act(async () => handle.current!.open("orchestrator"));
  expect(goal().value).toBe("");
});

test("a draft kept from before stays in its repository as others are used", async () => {
  const picker = (used: [string, number][]) => (
    <NewThreadPicker
      ref={handle}
      groups={repos.map((r) => ({ id: r.id, name: r.name }))}
      repos={repos}
      hostId="local"
      elsewhere={[]}
      lastUsed={new Map(used)}
      onPick={onPick}
      onPickElsewhere={vi.fn()}
      {...making}
    />
  );
  const open = async (used: [string, number][]) => {
    act(() => document.querySelector("dialog")?.close());
    act(() => root.render(picker(used)));
    await act(async () => handle.current!.open("orchestrator"));
  };
  handle = createRef();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(picker([])));
  await open([["local/beacon", 9]]);
  expect(nameBox().value).toBe("beacon");
  // With nothing in it, it starts in the one used last each time.
  await open([["local/cobalt", 10]]);
  expect(nameBox().value).toBe("cobalt");
  type(goal(), "Ship the winter release");
  await open([["local/atlas", 11]]);
  expect(goal().value).toBe("Ship the winter release");
  expect(nameBox().value).toBe("cobalt");
  createOrchestrator.mockResolvedValueOnce({ id: "o2", name: "cobalt" });
  await act(async () => document.querySelector("form")!.requestSubmit());
  expect(createOrchestrator.mock.calls[0]!.slice(1, 3)).toEqual(["cobalt", "/code/cobalt"]);
});

test("search finds a row by its path too, with name matches first", () => {
  render();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      box(),
      "code cobalt",
    );
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(names()).toEqual(["cobalt"]);
});

test("Recently used lists the repository last used first, with No repo last", () => {
  pickerPrefs.set({ order: "recent", compact: false, orchestrators: false });
  render([
    ["local/cobalt", 5],
    ["local/beacon", 9],
  ]);
  expect(names()).toEqual(["beacon", "cobalt", "atlas", "No repo"]);
});

test("Date added mixes other computers' repositories in by when they were added", () => {
  const older = { ...repo("dune"), createdAt: "2025-06-01T00:00:00Z" };
  render([], [{ host: { id: "mini", name: "mini" } as OtherRepo["host"], repo: older }]);
  expect(names()).toEqual(["dune", "atlas", "beacon", "cobalt", "No repo", "photon"]);
});

test("every repository shows its path and not its computer", () => {
  const dune = { ...repo("dune"), path: "/srv/dune" };
  render([], [{ host: { id: "mini", name: "mini" } as OtherRepo["host"], repo: dune }]);
  const rows = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  expect(rows.slice(0, 4)).toEqual([
    "atlas/code/atlas",
    "beacon/code/beacon",
    "cobalt/code/cobalt",
    "dune/srv/dune",
  ]);
});

test("a repository used while the picker is open keeps its place until it opens again", () => {
  pickerPrefs.set({ order: "recent", compact: false, orchestrators: false });
  const picker = (used: [string, number][]) => (
    <NewThreadPicker
      ref={handle}
      groups={repos.map((r) => ({ id: r.id, name: r.name }))}
      repos={repos}
      hostId="local"
      elsewhere={[]}
      lastUsed={new Map(used)}
      onPick={onPick}
      onPickElsewhere={vi.fn()}
      {...making}
    />
  );
  handle = createRef();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(picker([])));
  act(() => handle.current!.open());
  act(() => root.render(picker([["local/cobalt", 9]])));
  expect(names()).toEqual(["atlas", "beacon", "cobalt"]);
  act(() => document.querySelector("dialog")!.close());
  act(() => handle.current!.open());
  expect(names()).toEqual(["cobalt", "atlas", "beacon"]);
});
