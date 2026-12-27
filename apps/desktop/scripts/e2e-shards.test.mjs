import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { expect, test } from "vite-plus/test";

import { medians, otherShards, readLog, recorded, specs, split, total } from "../e2e/shards";

// Not in e2e/, where Playwright would take this file for one of its tests.
const app = path.join(import.meta.dirname, "..");

test.each(Object.entries(recorded()))(
  "on %s every spec is in exactly one shard, and no shard is long",
  (_, seconds) => {
    // One that nobody has recorded, as a new spec is.
    const files = [...specs(), "brand-new.spec.ts"];
    for (let count = 1; count <= 6; count++) {
      const shards = split(files, seconds, count);
      expect(shards).toHaveLength(count);
      expect(shards.flat().sort()).toEqual(files.toSorted());
      // At most 25% over an even split, or as long as the longest file, which can't be split.
      const longest = Math.max(...shards.map((shard) => total(shard, seconds)));
      const longestFile = Math.max(...files.map((file) => total([file], seconds)));
      expect(longest).toBeLessThanOrEqual(
        Math.max((total(files, seconds) / count) * 1.25, longestFile),
      );
    }
  },
);

/**
 * Each OS's lists of shards in the e2e job of ci.yml, such as `{ ubuntu: [["1/2", "2/2"]] }`. macOS
 * has two lists, and a run takes one of them (PLX-1930).
 */
function matrix() {
  const ci = readFileSync(path.join(app, "../../.github/workflows/ci.yml"), "utf8");
  // The whole matrix, so any other line in it fails, such as an `exclude` or one commented out.
  const [, one, other, jobs] =
    /^ {2}e2e:\n(?: {4}.*\n)*? {6}matrix:\n {8}os: \[macos-[\w.]+\]\n {8}shard: \$\{\{ fromJSON\([^[\n]+ && '(\[[^'\n]+\])' \|\| '(\[[^'\n]+\])'\) \}\}\n {8}include:\n((?: {10}- \{ os: [\w.-]+, shard: \S+ \}\n)+) {4}\w/m.exec(
      ci.replaceAll("\r", ""),
    ) ?? [];
  if (!jobs)
    throw new Error(
      "the e2e job's matrix in ci.yml isn't two lists for macOS, then one OS and shard a line",
    );
  // Set to anything else, every job could run the same shard (PLX-1882).
  if (!/^ {10}PLX_E2E_SHARD: \$\{\{ matrix\.shard \}\}\r?$/m.test(ci))
    throw new Error("the e2e job in ci.yml doesn't run the shard it's named for");
  const shards = { macos: [JSON.parse(one), JSON.parse(other)] };
  for (const [, os, shard] of jobs.matchAll(/os: ([a-z]+)\S+ shard: (\S+)/g))
    (shards[os] ??= [[]])[0].push(shard);
  return shards;
}

// A shard missing there would drop its files from CI without a failure.
test("ci.yml runs every shard on every OS", () => {
  const systems = matrix();
  expect(Object.keys(systems)).toEqual(["macos", "ubuntu", "windows"]);
  for (const shards of Object.values(systems).flat())
    expect(shards).toEqual(shards.map((_, i) => `${i + 1}/${shards.length}`));
});

/**
 * The test files Playwright itself finds for a shard, or with no name for `pnpm e2e`.
 * @returns {Promise<string[]>}
 */
async function found(shard) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["node_modules/@playwright/test/cli.js", "test", "-c", "e2e", "--list", "--reporter=json"],
    { cwd: app, env: { ...process.env, PLX_E2E_SHARD: shard } },
  );
  return JSON.parse(stdout).suites.map((suite) => suite.file);
}

// One in a new folder, or not named *.spec.ts, is in every shard until `specs` knows it. The app job
// runs this on each OS, for that OS's shards.
test("ci.yml's shards run every test file Playwright finds, once each", async () => {
  const os = { darwin: "macos", linux: "ubuntu", win32: "windows" }[process.platform];
  // By itself first, since it fills Playwright's compile cache for the others.
  const all = await found("");
  for (const shards of matrix()[os]) {
    const files = await Promise.all(shards.map(found));
    expect(files.flat().sort()).toEqual(all.toSorted());
  }
}, 60_000);

test("a wrong shard fails instead of running everything", () => {
  for (const name of ["3/2", "0/2", "2", "a/b", ""])
    expect(() => otherShards(name)).toThrow("not a shard");
});

test("reads each file's seconds from a CI run's log", () => {
  const log = `
e2e (macos-26, 1/3)\tUNKNOWN STEP\t2026-12-25T03:47:20.0000000Z ##[group]Run scripts/ci/e2e-app
e2e (macos-26, 1/3)\tUNKNOWN STEP\t2026-12-25T03:48:20.0000000Z Running 3 tests using 1 worker
e2e (macos-26, 1/3)\tUNKNOWN STEP\t2026-12-25T03:48:25.2500000Z   ✓   1 e2e/app.spec.ts:89:1 › starts a thread (3.8s)
e2e (macos-26, 1/3)\tUNKNOWN STEP\t2026-12-25T03:48:25.5000000Z   ✓   2 e2e/app.spec.ts:115:1 › stops the thread (PLX-9) (200ms)
e2e (macos-26, 1/3)\tUNKNOWN STEP\t2026-12-25T03:49:56.0000000Z   ✓  10 e2e/update-restart.spec.ts:163:1 › a notice (1.5m)
e2e (macos-26, 2/3)\tUNKNOWN STEP\t2026-12-25T03:41:00.0000000Z Running 1 test using 1 worker
e2e (macos-26, 2/3)\tUNKNOWN STEP\t2026-12-25T03:41:08.0000000Z   ✓   1 e2e/queue.spec.ts:15:1 › queues (7.0s)
e2e (windows-2025, 1/3)\tUNKNOWN STEP\t2026-12-25T03:47:30.0000000Z Running 2 tests using 1 worker
e2e (windows-2025, 1/3)\tUNKNOWN STEP\t2026-12-25T03:47:42.5000000Z   ok  1 e2e\\app.spec.ts:89:1 › starts a thread (10.5s)
e2e (windows-2025, 1/3)\tUNKNOWN STEP\t2026-12-25T03:47:42.5000000Z   -   2 e2e\\reconnect.spec.ts:76:1 › a drop (PLX-9)
hosted\tUNKNOWN STEP\t2026-12-25T03:50:28.9027191Z   ✓   1 e2e/hosted/csp.spec.ts:76:1 › the hosted client (9.0s)
`;
  expect(readLog(log)).toEqual({
    darwin: { "app.spec.ts": 5.5, "update-restart.spec.ts": 90.5, "queue.spec.ts": 8 },
    win32: { "app.spec.ts": 12.5, "reconnect.spec.ts": 0 },
  });
});

test("takes each file's median over the runs that have it", () => {
  const runs = [
    { darwin: { "app.spec.ts": 41, "queue.spec.ts": 21 }, linux: { "app.spec.ts": 20 } },
    { darwin: { "app.spec.ts": 9, "queue.spec.ts": 8 } },
    { darwin: { "app.spec.ts": 32, "web.spec.ts": 0 } },
  ];
  expect(medians(runs)).toEqual({
    darwin: { "app.spec.ts": 32, "queue.spec.ts": 14.5, "web.spec.ts": 0 },
    linux: { "app.spec.ts": 20 },
  });
});
