// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";

import { firstSlot, SnoozePicker } from "./SnoozePicker";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test("the picker starts an hour out, on the half hour, or tomorrow at 9 late at night", () => {
  expect(firstSlot(new Date(2026, 11, 20, 14, 10))).toEqual({
    day: new Date(2026, 11, 20),
    minutes: 15 * 60 + 30,
  });
  expect(firstSlot(new Date(2026, 11, 20, 23, 5))).toEqual({
    day: new Date(2026, 11, 21),
    minutes: 9 * 60,
  });
});

test("picking a later day and a time snoozes until that moment", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  let until: Date | undefined;
  act(() => root.render(<SnoozePicker onPick={(d) => (until = d)} onBack={() => {}} />));

  const buttons = () => [...host.querySelectorAll("button")];
  // The grid's last day is in the next month, always after today.
  const day = buttons()
    .filter((b) => /^\d+$/.test(b.textContent!))
    .at(-1)!;
  const date = Number(day.textContent);
  act(() => day.click());
  const time = buttons().find((b) => /^0?9:30/.test(b.textContent!))!;
  act(() => time.click());
  act(() =>
    buttons()
      .find((b) => b.textContent === "Snooze")!
      .click(),
  );

  expect(until!.getHours()).toBe(9);
  expect(until!.getMinutes()).toBe(30);
  expect(until!.getDate()).toBe(date);
  act(() => root.unmount());
});

test("late at night, going back to today picks its last half hour, not a past one", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 20, 23, 5));
  const host = document.createElement("div");
  const root = createRoot(host);
  let until: Date | undefined;
  act(() => root.render(<SnoozePicker onPick={(d) => (until = d)} onBack={() => {}} />));
  const today = host.querySelector<HTMLButtonElement>(
    `[data-day="${new Date(2026, 11, 20).getTime()}"]`,
  )!;
  act(() => today.click());
  act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === "Snooze")!.click());

  expect(until).toEqual(new Date(2026, 11, 20, 23, 30));
  act(() => root.unmount());
  vi.useRealTimers();
});
