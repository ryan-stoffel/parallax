import { afterEach, expect, test, vi } from "vitest";

import { holdTap, OPEN_WAIT, tappedIn } from "./tapped";

afterEach(() => void vi.useRealTimers());

/** A push's data as the relay sends it (relay/src/push.ts), tapped. */
const push = (hostId?: string, id = "tap") => tappedIn(id, { hostId, run: "r", state: "done" })!;
/** A computer that hasn't connected has no `threads`. */
const computer = (machine: { id: string; account?: { hostId: string } }, threads: string[] = [], gate?: object) => ({
  machine,
  view: { state: { threads: threads.map((id) => ({ id })) } },
  gate,
});
const studio = { id: "account:h1", account: { hostId: "h1" } };
const paired = { id: "paired-abc" };

/** A `holdTap` whose navigation is ready once `nav.ready` is, with what it opened. */
function held(ready = true) {
  const nav = { ready };
  const opened: string[] = [];
  return { nav, opened, taps: holdTap(() => nav.ready, (hostId, runId) => opened.push(`${hostId}/${runId}`)) };
}

test("a push from an account computer the phone has opens before that computer connects", () => {
  const { opened, taps } = held();
  taps.tap(push("h1"), [computer(paired), computer(studio)]);
  expect(opened).toEqual(["account:h1/r"]);
});

test.each([
  ["hidden or removed", push("h2"), computer(studio)],
  ["paired on the LAN", push("h1"), computer(paired)],
  ["not named in it", push(), computer(paired)],
  ["not set up yet", push("h1"), computer(studio, [], { kind: "setup" })],
])("a push from a computer that's %s waits for a list with its thread", (_, tapped, known) => {
  vi.useFakeTimers();
  const { opened, taps } = held();
  taps.tap(tapped, [known]);
  expect(opened).toEqual([]);
  vi.advanceTimersByTime(OPEN_WAIT);
  taps.check([known, computer({ id: "paired-xyz" }, ["r"])]);
  expect(opened).toEqual(["paired-xyz/r"]);

  taps.tap({ ...tapped, id: "later" }, [known]);
  vi.advanceTimersByTime(OPEN_WAIT + 1);
  taps.check([computer(paired, ["r"])]);
  expect(opened).toHaveLength(1);
});

test("a tap before navigation is ready opens once it is", () => {
  const { nav, opened, taps } = held(false);
  taps.tap(push("h1"), [computer(studio)]);
  expect(opened).toEqual([]);
  nav.ready = true;
  taps.check([computer(studio)]);
  expect(opened).toEqual(["account:h1/r"]);
});

test("a tap opens once, though expo-notifications gives it twice and the computers change after", () => {
  const { opened, taps } = held();
  taps.tap(push("h1"), [computer(studio)]);
  taps.tap(push("h1"), [computer(studio)]);
  taps.check([computer(studio, ["r"])]);
  expect(opened).toEqual(["account:h1/r"]);
  taps.tap(push("h1", "another"), [computer(studio)]);
  expect(opened).toHaveLength(2);
});

test("the app's own notification opens on the computer it names", () => {
  const { opened, taps } = held();
  taps.tap(tappedIn("tap", { hostId: "paired-abc", runId: "r" })!, []);
  expect(opened).toEqual(["paired-abc/r"]);
  expect(tappedIn("tap", undefined)).toBeUndefined();
});
