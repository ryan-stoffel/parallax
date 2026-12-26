import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import { alive, close } from "../e2e/launch";

// Not in e2e/, where Playwright would take this file for one of its tests.

// Starts a process of its own, as Electron does, and prints that one's pid. Should this test fail,
// both end by themselves in a minute.
const app = `
const { spawn } = require("node:child_process");
console.log(spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"]).pid);
setTimeout(() => {}, 60_000);
`;

// It would otherwise stay until the worker of the test that failed has exited (PLX-1510).
test("an app that won't quit is killed with all it started, and fails its test", async () => {
  // As Playwright starts Electron, except for the shell it uses on Windows.
  const stuck = spawn(process.execPath, ["-e", app], { detached: process.platform !== "win32" });
  const [pid] = await once(stuck.stdout, "data");
  const pids = [stuck.pid, Number(pid)];
  expect(pids.filter(alive)).toEqual(pids);

  const launched = {
    app: { close: () => new Promise(() => {}), process: () => stuck },
    dataDir: mkdtempSync(path.join(tmpdir(), "parallax-e2e-launch-")),
  };
  await expect(close(launched, 100)).rejects.toThrow("the app didn't quit in 0.1 s");
  await expect.poll(() => pids.filter(alive)).toEqual([]);
});
