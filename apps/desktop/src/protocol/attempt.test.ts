import { expect, test } from "vite-plus/test";

import { attemptEnv, newAttemptId, stopIn, withoutStop } from "./attempt";

const ID = "0123456789abcdef";

test("each try gets its own id, of the shape plxd and Parallax Connect take", () => {
  const ids = Array.from({ length: 50 }, newAttemptId);
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{16}$/);
  expect(new Set(ids).size).toBe(50);
});

test("a computer's name can't keep plxd dial from starting", () => {
  expect(attemptEnv(ID, `mi\0ni\n${"x".repeat(200)}`)).toEqual({
    PLXD_CONNECT_TRACE: ID,
    PLXD_CONNECT_NAME: `mi ni ${"x".repeat(94)}`,
  });
});

test("reads where plxd dial said this try stopped, and leaves the rest for the tooltip", () => {
  const why = "plxd dial: could not reach the paired computer: relay: 503\n";
  const stderr = `${why}plxd dial: attempt ${ID} stopped at stream: offline\n`;
  expect(stopIn(stderr, ID)).toEqual({ stage: "stream", reason: "offline" });
  expect(withoutStop(stderr)).toBe(why);
  // An older plxd says nothing, and a line for another try isn't this one's.
  expect(stopIn(why, ID)).toBeUndefined();
  expect(stopIn(stderr, "f".repeat(16))).toBeUndefined();
  // The error quoted a line like it.
  expect(stopIn(`plxd dial: attempt ${ID} stopped at key: wrongKey\n${stderr}`, ID)).toEqual({
    stage: "stream",
    reason: "offline",
  });
});

test("takes what a newer plxd may say", () => {
  const stopped = (at: string) => stopIn(`plxd dial: attempt ${ID} stopped at ${at}\r\n`, ID);
  expect(stopped("relay: someday")).toEqual({ stage: "relay", reason: "failed" });
  expect(stopped("someday: timeout")).toBeUndefined();
});
