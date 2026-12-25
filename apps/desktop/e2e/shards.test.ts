import { readdirSync, readFileSync } from "node:fs";

import { expect, test } from "vite-plus/test";

import { readLog, recorded, shardFiles, specs, split, total } from "./shards";

const systems = Object.entries(recorded()).map(([os, seconds]) => [os, seconds ?? {}] as const);

test.each(systems)(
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

test("a shard's name picks its files, and a wrong one fails instead of running none", () => {
  // What Playwright finds by itself: subfolders too, so a spec in a new one can't be missed.
  const all = readdirSync(import.meta.dirname, { encoding: "utf8", recursive: true })
    .filter((name) => name.includes(".spec.") && !name.startsWith("hosted"))
    .sort();
  expect(shardFiles("1/1").sort()).toEqual(all);
  expect([...shardFiles("1/2"), ...shardFiles("2/2")].sort()).toEqual(all);
  for (const name of ["3/2", "0/2", "2", "a/b", ""])
    expect(() => shardFiles(name)).toThrow("not a shard");
});

// A shard missing from the matrix would drop its files from CI without a failure.
test("ci.yml runs every shard of each OS", () => {
  const ci = readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8");
  const jobs = [...ci.matchAll(/- \{ os: ([\w.-]+), shard: (\S+) \}/g)];
  const byOs = Map.groupBy(jobs, ([, os]) => os?.split("-")[0]);
  expect(new Set(byOs.keys())).toEqual(new Set(["macos", "ubuntu", "windows"]));
  for (const shards of byOs.values())
    expect(shards.map(([, , shard]) => shard)).toEqual(
      shards.map((_, i) => `${i + 1}/${shards.length}`),
    );
});

test("reads each file's seconds from a CI run's log", () => {
  const log = `
e2e (macos-26, 1/4)\tUNKNOWN STEP\t2026-12-25T03:47:26.3334380Z Running 40 tests using 1 worker
e2e (macos-26, 1/4)\tUNKNOWN STEP\t2026-12-25T03:48:24.3502890Z   ✓   5 e2e/app.spec.ts:89:1 › starts a thread (3.8s)
e2e (macos-26, 1/4)\tUNKNOWN STEP\t2026-12-25T03:48:24.5745210Z   ✓   6 e2e/app.spec.ts:115:1 › stops the thread (PLX-9) (200ms)
e2e (macos-26, 2/4)\tUNKNOWN STEP\t2026-12-25T03:54:16.7229320Z   ✓  38 e2e/update-restart.spec.ts:163:1 › a notice (1.5m)
e2e (windows-2025, 1/3)\tUNKNOWN STEP\t2026-12-25T03:47:32.2235976Z   ok  5 e2e\\app.spec.ts:89:1 › starts a thread (10.5s)
e2e (windows-2025, 1/3)\tUNKNOWN STEP\t2026-12-25T03:50:28.9027191Z   -  27 e2e\\reconnect.spec.ts:76:1 › a drop (PLX-9)
hosted\tUNKNOWN STEP\t2026-12-25T03:50:28.9027191Z   ✓   1 e2e/hosted/csp.spec.ts:76:1 › the hosted client (9.0s)
`;
  expect(readLog(log)).toEqual({
    darwin: { "app.spec.ts": 4, "update-restart.spec.ts": 90 },
    win32: { "app.spec.ts": 10.5, "reconnect.spec.ts": 0 },
  });
});
