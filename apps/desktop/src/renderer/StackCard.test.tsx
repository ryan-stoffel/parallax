// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { AgentRun } from "../protocol/generated/protocol";
import type { ChildGroup, OpenThread } from "./childThreads";
import { StackCard, stackState } from "./StackCard";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const root = createRoot(document.body.appendChild(document.createElement("ul")));
afterEach(() => {
  act(() => root.render(null));
  vi.useRealTimers();
});

const open = (...groups: Exclude<ChildGroup, "resolved">[]): OpenThread[] =>
  groups.map((group, n) => ({ group, run: { id: `t-${n}` } as AgentRun }));
const idle = { first: "parallax", tone: "quiet" as const };

test("a card's line says what waits on the user first, then the next thing, and its repo when nothing is going on", () => {
  /** The line's clauses, and its count and tone. */
  const line = (
    own: Parameters<typeof stackState>[0]["own"],
    threads: OpenThread[],
    more: Partial<Parameters<typeof stackState>[0]> = {},
  ) => {
    const { first, rest, count, tone } = stackState({ own, open: threads, idle, ...more });
    return [first, rest, count, tone];
  };
  const none = undefined;
  expect(line("settled", [])).toEqual(["parallax", none, none, "quiet"]);

  // Its threads, most urgent first, by at most two groups. Only the first says "threads".
  expect(line("settled", open("working"))).toEqual(["1 thread working", none, 1, none]);
  expect(line("working", open("ready", "working", "waiting", "failed", "working"))).toEqual([
    "1 thread needs you",
    "1 failed",
    1,
    "act",
  ]);
  expect(line("working", open("working", "working", "ready"))).toEqual([
    "2 threads working",
    "1 to review",
    2,
    none,
  ]);
  expect(line("settled", open("ready", "ready"))).toEqual(["2 threads to review", none, 2, none]);

  // Its own request comes before any thread's.
  expect(line("needsYou", open("waiting", "waiting", "working"))).toEqual([
    "Needs you",
    "2 threads too",
    none,
    "act",
  ]);
  expect(line("needsYou", open("working"))).toEqual(["Needs you", "1 thread working", none, "act"]);

  // Its own work comes before threads that are only there to review, and after any that aren't.
  expect(line("working", open("ready"))).toEqual(["Working", "1 thread to review", none, none]);
  expect(line("monitoring", [])).toEqual(["Monitoring", none, none, none]);
  expect(line("done", [])).toEqual(["Done", none, none, none]);
  expect(line("failed", open("working"))).toEqual(["Failed", "1 thread working", none, none]);
  expect(line("failed", open("waiting"))).toEqual(["1 thread needs you", none, 1, "act"]);

  // When its snooze ends comes before anything but a request.
  const later = { first: "Tomorrow" };
  expect(line("settled", open("working"), { later })).toEqual([
    "Tomorrow",
    "1 thread working",
    none,
    none,
  ]);
  expect(line("settled", open("waiting"), { later })[0]).toBe("1 thread needs you");
  expect(line("needsYou", [], { later })[0]).toBe("Needs you");
});

const draw = (count: number, look?: "compact") => {
  const threads = open(...Array.from({ length: count }, () => "working" as const));
  act(() =>
    root.render(
      <StackCard
        rowKey="local/o-1"
        look={look}
        icon={null}
        title="Winter release"
        state={stackState({ own: "settled", open: threads, idle })}
        open={count}
        age="3h"
      />,
    ),
  );
};
const cards = () =>
  [...document.querySelectorAll("[data-card]")].map((c) => c.getAttribute("data-card"));
const row = () => document.querySelector("button[data-row]")!;

test("a card has one edge under it per open thread, up to four, and says the count itself", () => {
  const still = (n: number) => Array.from({ length: n }, () => "still");
  vi.useFakeTimers();
  for (const [count, edges] of [
    [0, 0],
    [1, 1],
    [4, 4],
    [5, 4],
    [12, 4],
  ] as const) {
    draw(count);
    act(() => void vi.runAllTimers());
    expect(cards()).toEqual(still(edges));
    expect(document.querySelector("li")!.hasAttribute("data-live")).toBe(count > 0);
  }
  expect(row().textContent).toBe("Winter release12 threads working");
  // Its age shows only while nothing is going on.
  draw(0);
  expect(row().textContent).toBe("Winter release3hparallax");
});

test("a compact card has at most two edges, and shows the count beside its name", () => {
  draw(5, "compact");
  expect(cards()).toEqual(["still", "still"]);
  const status = row().querySelector("[data-status]")!;
  expect(status.querySelector("[aria-hidden]:not(svg)")!.textContent).toBe("5");
  expect(status.querySelector(".sr-only")!.textContent).toBe("5 threads working");
});

test("a compact card shows when its snooze ends, where others show a count", () => {
  const later = { first: "Wakes 10:42 PM", brief: "10:42 PM" };
  act(() =>
    root.render(
      <StackCard
        rowKey="local/o-1"
        look="compact"
        icon={null}
        title="Winter release"
        state={stackState({ own: "settled", open: [], later, idle })}
        open={0}
        age="3h"
      />,
    ),
  );
  const status = row().querySelector("[data-status]")!;
  expect(status.querySelector("[aria-hidden]:not(svg)")!.textContent).toBe("10:42 PM");
  expect(status.querySelector(".sr-only")!.textContent).toBe("Wakes 10:42 PM");
});

test("cards slide in and out only when the count changes, and one sliding out is gone after it", () => {
  vi.useFakeTimers();
  draw(1);
  expect(cards()).toEqual(["still"]);
  draw(3);
  expect(cards()).toEqual(["still", "in", "in"]);
  act(() => void vi.advanceTimersByTime(300));
  expect(cards()).toEqual(["still", "still", "still"]);
  draw(2);
  expect(cards()).toEqual(["still", "still", "out"]);
  act(() => void vi.advanceTimersByTime(300));
  expect(cards()).toEqual(["still", "still"]);
});
