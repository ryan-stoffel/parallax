import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import { alive, close, closeNotices, quit } from "../e2e/launch";
import { specs } from "../e2e/shards";

// Not in e2e/, where Playwright would take this file for one of its tests.

// Starts a process of its own, as Electron does, and prints that one's pid. Should this test fail,
// both end by themselves in a minute.
const app = `
const { spawn } = require("node:child_process");
console.log(spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"]).pid);
setTimeout(() => {}, 60_000);
`;

/** Launches an app that won't quit. `pids` are its own and that of the process it started. */
async function launchStuck() {
  // As Playwright starts Electron, except for the shell it uses on Windows.
  const stuck = spawn(process.execPath, ["-e", app], { detached: process.platform !== "win32" });
  const [pid] = await once(stuck.stdout, "data");
  const pids = [stuck.pid, Number(pid)];
  expect(pids.filter(alive)).toEqual(pids);

  let closing = false;
  const launched = {
    app: {
      process: () => stuck,
      // As Playwright's: the first waits for the app to exit, and a second returns at once.
      close: async () => {
        if (closing) return;
        closing = true;
        await once(stuck, "exit");
      },
    },
    dataDir: mkdtempSync(path.join(tmpdir(), "parallax-e2e-launch-")),
  };
  return { launched, pids };
}

// It would otherwise stay until the worker of the test that failed has exited (PLX-1510).
test("an app that won't quit is killed with all it started, and fails its test", async () => {
  const { launched, pids } = await launchStuck();
  await expect(close(launched, 100)).rejects.toThrow("the app didn't quit in 0.1 s");
  await expect.poll(() => pids.filter(alive)).toEqual([]);
});

// As terminal.spec.ts does. The hook's close comes second, and couldn't tell (PLX-1890).
test("an app that won't quit for its own test is killed too", async () => {
  const { launched, pids } = await launchStuck();
  await expect(quit(launched.app, 100)).rejects.toThrow("the app didn't quit in 0.1 s");
  await expect.poll(() => pids.filter(alive)).toEqual([]);
  await close(launched, 100);
});

test("no spec quits its app without that limit", () => {
  const read = (spec) => readFileSync(path.join(import.meta.dirname, "../e2e", spec), "utf8");
  expect(specs().filter((spec) => read(spec).includes("app.close("))).toEqual([]);
});

/** A page with a notice of each of these roles, and as much of Playwright as closeNotices uses. */
const showing = (notices, role) => {
  const found = () => notices.filter((n) => !role || n === role);
  return {
    getByRole: (next) => showing(notices, ["alert", "status"].includes(next) ? next : role),
    count: async () => found().length,
    first: () => ({ click: async () => notices.splice(notices.indexOf(found()[0]), 1) }),
  };
};

// An error in the way has to block the next click, so that its test fails (PLX-1890).
test("closing the notices leaves an error up", async () => {
  const notices = ["status", "alert", "status"];
  await closeNotices(showing(notices));
  expect(notices).toEqual(["alert"]);
});
