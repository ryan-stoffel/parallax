// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { AgentRun, Thread } from "../protocol/generated/protocol";
import { useThreadAlarms } from "./alarms";
import { NOTICE_MS, Notifications, notify } from "./notifications";
import { setBehaviorPrefs } from "./prefs";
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

// The e2e tests close notices themselves, so only this sees one go (PLX-1882).
test("a notice goes by itself after its 8 seconds, and one that asks for something stays", () => {
  vi.useFakeTimers();
  render(<Notifications />);
  act(() => notify({ tone: "success", title: "Signed in" }));
  act(() => notify({ tone: "error", title: "Signed out" }));
  act(() => void vi.advanceTimersByTime(NOTICE_MS - 1));
  expect(titles()).toEqual(["Signed out", "Signed in"]);
  act(() => void vi.advanceTimersByTime(1));
  expect(titles()).toEqual(["Signed out"]);
});

// Some notices are only seen once the user says so, such as a new device's (PLX-1798).
test("a notice that waits to be closed is shown whatever Settings says, and none pushes it out", () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const alerts: { onclick?: () => void }[] = [];
  vi.stubGlobal(
    "Notification",
    class {
      constructor() {
        alerts.push(this);
      }
    },
  );
  setBehaviorPrefs({ inAppNotifications: false });
  vi.useFakeTimers();
  const [onClose, run] = [vi.fn(), vi.fn()];
  render(<Notifications />);
  act(() =>
    notify({
      tone: "info",
      title: "iPad joined",
      sticky: true,
      system: true,
      action: { label: "Remove", run },
      onClose,
      since: performance.now(),
    }),
  );
  for (const title of ["a", "b", "c", "d"]) act(() => notify({ tone: "error", title }));
  expect(titles()).toEqual(["d", "c", "b", "iPad joined"]);
  // A click on the system's own alert only brings the window up.
  expect(alerts).toHaveLength(1);
  act(() => alerts[0]!.onclick!());
  expect(run).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  const closes = document.querySelectorAll<HTMLButtonElement>('button[aria-label="Close"]');
  // One just after it shows may have been a second one on the notice before it.
  act(() => closes[3]!.click());
  expect(onClose).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  act(() => closes[3]!.click());
  expect(titles()).toEqual(["d", "c", "b"]);
  expect(onClose).toHaveBeenCalledOnce();
  setBehaviorPrefs({ inAppNotifications: true });
});

test("a line's own action takes no click for half a second, and its text shows whole", () => {
  vi.useFakeTimers();
  const [first, second] = [vi.fn(), vi.fn()];
  const long = "Someone's very long device name (the work one)";
  render(<Notifications />);
  act(() =>
    notify({
      tone: "info",
      title: "New on your account",
      sticky: true,
      since: performance.now(),
      rows: [
        { text: `${long} 1`, detail: "Joined studio", action: { label: "Remove", run: first } },
        { text: `${long} 2`, action: { label: "Remove", run: second } },
      ],
    }),
  );
  const lines = [...document.querySelectorAll('[aria-label="Notifications"] li')];
  // Not cut: two long names that differ only at the end stay apart.
  expect(lines.map((line) => line.querySelector(".truncate"))).toEqual([null, null]);
  expect(lines[0]!.textContent).toContain(`${long} 1`);
  expect(lines[0]!.textContent).toContain("Joined studio");
  const remove = lines[1]!.querySelector("button")!;
  // A click meant for what was there a moment ago removes nothing.
  act(() => remove.click());
  expect(second).not.toHaveBeenCalled();
  expect(titles()).toEqual(["New on your account"]);
  vi.advanceTimersByTime(500);
  act(() => remove.click());
  expect(second).toHaveBeenCalledOnce();
  expect(first).not.toHaveBeenCalled();
});

// The end-to-end tests tell errors from the rest by this, and leave them up (PLX-1890).
test("an error is an alert, and any other notice a status", () => {
  render(<Notifications />);
  for (const tone of ["success", "error", "attention", "info"] as const)
    act(() => notify({ tone, title: tone }));
  expect(titles()).toEqual(["info", "attention", "error", "success"]);
  const toasts = [...document.querySelectorAll('[aria-label="Notifications"] > div')];
  const roles = toasts.map((n) => n.getAttribute("role"));
  expect(roles).toEqual(["status", "status", "alert", "status"]);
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

  // Settings marks itself: there the stack sits at the bottom, clear of a page's header.
  const settings = document.body.appendChild(document.createElement("dialog"));
  settings.dataset["toasts"] = "bottom";
  await act(async () => settings.showModal());
  expect(stack().parentElement).toBe(settings);
  expect(stack().className).toContain("bottom-4");
  // Any other dialog, such as first launch, has its buttons at the bottom: the stack stays up.
  const nested = settings.appendChild(document.createElement("dialog"));
  await act(async () => nested.showModal());
  expect(stack().parentElement).toBe(nested);
  expect(stack().className).toContain("top-28");
  expect(stack().className).not.toContain("bottom-4");

  // A dialog React removes while open keeps its open attribute.
  await act(async () => nested.remove());
  expect(stack().parentElement).toBe(settings);
  await act(async () => settings.close());
  expect(stack().closest("dialog")).toBeNull();
  expect(titles()).toEqual(["Copied"]);
  settings.remove();
});
