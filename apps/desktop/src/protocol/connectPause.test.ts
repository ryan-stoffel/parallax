import { afterEach, expect, test, vi } from "vite-plus/test";

import { ConnectPause, PAUSED_MS, saysPaused } from "./connectPause";

afterEach(() => vi.useRealTimers());

test("only the relay's own paused error and Cloudflare's error 1103 say that Parallax Connect is paused", () => {
  for (const body of [
    '{"error":"paused"}',
    "error code: 1103\n",
    '{"title":"Error 1103: Access denied","status":500,"error_code":1103}',
    '<span class="cf-error-code">1103</span>',
  ])
    expect(saysPaused(body), body).toBe(true);
  for (const body of ["", '{"error":"unfinished"}', "error code: 1101", "error code: 1027", "1103"])
    expect(saysPaused(body), body).toBe(false);
});

test("a pause ends on time after a sleep, and when the clock is set back", () => {
  vi.useFakeTimers();
  const pause = new ConnectPause();
  // A sleep moves the time of day and can leave `performance.now()` where it was.
  for (const by of [PAUSED_MS, -24 * 60 * 60_000]) {
    pause.heard();
    expect(pause.on).toBe(true);
    vi.setSystemTime(Date.now() + by);
    expect(pause.on).toBe(false);
  }
});

test("each wait is a random half to all of 10 minutes, and ends when the user asks", () => {
  vi.useFakeTimers();
  const pause = new ConnectPause();
  const waits = Array.from({ length: 50 }, () => {
    const started = Date.now();
    pause.heard();
    while (pause.on) vi.advanceTimersByTime(1_000);
    return Date.now() - started;
  });
  expect(Math.min(...waits)).toBeGreaterThanOrEqual(PAUSED_MS / 2);
  expect(Math.max(...waits)).toBeLessThanOrEqual(PAUSED_MS + 1_000);
  expect(Math.max(...waits) - Math.min(...waits)).toBeGreaterThan(PAUSED_MS / 10);
  pause.heard();
  pause.end();
  expect(pause.on).toBe(false);
});
