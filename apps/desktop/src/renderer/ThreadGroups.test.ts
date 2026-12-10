import { expect, test } from "vite-plus/test";

import { placeIn, threadGroupOf } from "./ThreadGroups";

const group = { id: "g", name: "Release", threads: ["a", "b", "c"], createdAt: "" };

test("a thread dropped on a group's row lands before or after it, among the group's other threads", () => {
  expect(placeIn(group, "x", "b", false)).toBe(1);
  expect(placeIn(group, "x", "b", true)).toBe(2);
  // One of the group's own doesn't count its old place.
  expect(placeIn(group, "c", "a", false)).toBe(0);
  expect(placeIn(group, "a", "c", true)).toBe(2);
  expect(placeIn(group, "a", "b", true)).toBe(1);
});

test("a thread's group is the one that lists it", () => {
  const other = { ...group, id: "h", threads: ["d"] };
  expect(threadGroupOf([group, other], "d")).toBe(other);
  expect(threadGroupOf([group, other], "x")).toBeUndefined();
});
