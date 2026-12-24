// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { AgentRun, Thread } from "../protocol/generated/protocol";
import { useThreadAlarms } from "./alarms";
import { Notifications, notify } from "./notifications";
import { setAlert } from "./prefs";
import type { HostThreads } from "./Sidebar";
import { emptyThreads, idleThreads, type ThreadsState } from "./threads";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// happy-dom has no popovers.
HTMLElement.prototype.showPopover = () => {};

let unmount = () => {};
afterEach(() => {
  // Notifications outlive a render, so close this test's.
  for (const close of document.querySelectorAll<HTMLButtonElement>('button[aria-label="Close"]'))
    act(() => close.click());
  act(() => unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(node: ReactNode) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(node));
  unmount = () => root.unmount();
  return (next: ReactNode) => act(() => root.render(next));
}

/** Each shown notification's title, newest first. */
const titles = () =>
  [...document.querySelectorAll('[aria-label="Notifications"] > div')].map(
    (n) => n.querySelector("span")!.textContent,
  );

test("any host's thread notifies with Open thread, except the one open in the focused window", () => {
  const thread = { id: "t-1", createdAt: "2026-10-04T12:00:00Z" } as Thread;
  const run = (status: AgentRun["status"]) =>
    ({ id: "t-1", status, updatedAt: "2026-10-04T12:05:00Z" }) as AgentRun;
  const hosts = (status: AgentRun["status"], id = "t-1"): HostThreads[] => [
    {
      host: { id: "dev", name: "dev box" },
      view: {
        ...idleThreads,
        state: {
          ...emptyThreads,
          threads: [{ ...thread, id }],
          titles: { [id]: "Fix the login bug" },
          runs: { [id]: { ...run(status), id } },
        },
      },
    },
  ];
  const onOpen = vi.fn();
  function Alarms({ list, openKey }: { list: HostThreads[]; openKey?: string }) {
    useThreadAlarms(list, onOpen, openKey ? [openKey] : []);
    return <Notifications />;
  }
  // Already finished when first listed: not news.
  const rerender = render(<Alarms list={hosts("completed")} />);
  expect(titles()).toEqual([]);
  rerender(<Alarms list={hosts("running")} />);
  rerender(<Alarms list={hosts("completed")} />);
  expect(titles()).toEqual(["Thread finished"]);
  const open = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Open thread",
  );
  act(() => open!.click());
  expect(onOpen).toHaveBeenCalledWith("dev", "t-1");

  // The open thread in the focused window says nothing; in the background it does.
  rerender(<Alarms list={hosts("running")} openKey="dev/t-1" />);
  rerender(<Alarms list={hosts("failed")} openKey="dev/t-1" />);
  expect(titles()).toEqual([]);
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  vi.stubGlobal("Notification", class {});
  rerender(<Alarms list={hosts("running")} openKey="dev/t-1" />);
  rerender(<Alarms list={hosts("failed")} openKey="dev/t-1" />);
  expect(titles()).toEqual(["Thread failed"]);
});

test("an orchestrator's threads leave out what its settings turned off", () => {
  const hosts = (status: AgentRun["status"]): HostThreads[] => [
    {
      host: { id: "dev", name: "dev box" },
      view: {
        ...idleThreads,
        state: {
          ...emptyThreads,
          orchestrators: [{ id: "o-1", name: "ember", run: "t-1" }],
          threads: [{ id: "t-1", createdAt: "2026-10-04T12:00:00Z" }],
          titles: { "t-1": "ember" },
          runs: {
            "t-1": {
              id: "t-1",
              project: "o-1",
              policy: "noWrite",
              status,
              updatedAt: "2026-10-04T12:05:00Z",
            },
          },
        } as unknown as ThreadsState,
      },
    },
  ];
  function Alarms({ list }: { list: HostThreads[] }) {
    useThreadAlarms(list, () => {}, []);
    return <Notifications />;
  }
  setAlert("dev/o-1", "done", false);
  const rerender = render(<Alarms list={hosts("running")} />);
  rerender(<Alarms list={hosts("completed")} />);
  expect(titles()).toEqual([]);
  rerender(<Alarms list={hosts("running")} />);
  rerender(<Alarms list={hosts("failed")} />);
  expect(titles()).toEqual(["Thread failed"]);
  setAlert("dev/o-1", "done", true);
});

test("a thread waiting on the user as its host's list loads, or reloads, is not news", () => {
  const thread = { id: "t-1", createdAt: "2026-10-04T12:00:00Z" } as Thread;
  const run = { id: "t-1", status: "running", updatedAt: "2026-10-04T12:05:00Z" } as AgentRun;
  // The list comes in before its permission requests.
  const hosts = (asks: number, loading: boolean): HostThreads[] => [
    {
      host: { id: "dev", name: "dev box" },
      view: {
        ...idleThreads,
        loading,
        state: {
          ...emptyThreads,
          threads: [thread],
          runs: { "t-1": run },
          approvals: asks ? { "t-1": { seq: 1, items: [{}] } } : {},
        } as unknown as ThreadsState,
      },
    },
  ];
  function Alarms({ list }: { list: HostThreads[] }) {
    useThreadAlarms(list, () => {}, []);
    return <Notifications />;
  }
  const rerender = render(<Alarms list={hosts(0, true)} />);
  rerender(<Alarms list={hosts(1, false)} />);
  // A resync: the list again, then its requests.
  rerender(<Alarms list={hosts(0, true)} />);
  rerender(<Alarms list={hosts(1, false)} />);
  expect(titles()).toEqual([]);
  // A request that comes after is.
  rerender(<Alarms list={hosts(0, false)} />);
  rerender(<Alarms list={hosts(1, false)} />);
  expect(titles()).toEqual(["Thread needs your input"]);
});

test("notices show inside the modal dialog on top, which makes everything outside it inert", async () => {
  // happy-dom has no :modal; an open dialog stands in for one.
  vi.spyOn(HTMLDialogElement.prototype, "matches").mockImplementation(function (
    this: HTMLDialogElement,
  ) {
    return this.open;
  });
  const stack = () => document.querySelector('[aria-label="Notifications"]')!;
  render(<Notifications />);
  act(() => notify({ tone: "info", title: "Copied" }));
  expect(stack().closest("dialog")).toBeNull();

  const settings = document.body.appendChild(document.createElement("dialog"));
  await act(async () => settings.showModal());
  expect(stack().parentElement).toBe(settings);
  const nested = settings.appendChild(document.createElement("dialog"));
  await act(async () => nested.showModal());
  expect(stack().parentElement).toBe(nested);

  // A dialog React removes while open keeps its open attribute.
  await act(async () => nested.remove());
  expect(stack().parentElement).toBe(settings);
  await act(async () => settings.close());
  expect(stack().closest("dialog")).toBeNull();
  expect(titles()).toEqual(["Copied"]);
  settings.remove();
});
