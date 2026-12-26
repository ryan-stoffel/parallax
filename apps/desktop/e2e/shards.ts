import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// CI runs these tests in shards of about equal length (PLX-1817). Playwright's own --shard counts
// tests, and one takes 0.2 s where another takes 30. scripts/e2e-shards.test.mjs tests this file.
//
// durations.json has the seconds each file took on each OS, as the median of several CI runs. One run
// isn't enough: runners differ, and on a Mac the first file in a shard also pays about 8 s for the
// app's first start there (PLX-1905). To record them again, save the logs of three or more runs whose
// e2e jobs passed, then in apps/desktop:
//
//     gh run view <run id> --log > /tmp/<run id>.log
//     node e2e/shards.ts /tmp/<run id>.log /tmp/<run id>.log /tmp/<run id>.log

/** Seconds by file name. */
type Seconds = Record<string, number>;

/** Seconds for a file with none recorded: about the middle file's. */
const UNRECORDED = 10;

const table = path.join(import.meta.dirname, "durations.json");

/** What durations.json holds, by `process.platform`. */
export const recorded = () =>
  JSON.parse(readFileSync(table, "utf8")) as Partial<Record<string, Seconds>>;

/** Every spec in this folder, so a new one joins a shard without being listed anywhere. */
export const specs = () =>
  readdirSync(import.meta.dirname)
    .filter((name) => name.endsWith(".spec.ts"))
    .sort();

/** How many seconds `files` take together. */
export const total = (files: string[], seconds: Seconds) =>
  files.reduce((sum, file) => sum + (seconds[file] ?? UNRECORDED), 0);

/**
 * `files` in `count` shards: longest first, each into the shortest shard so far. Every file goes in
 * exactly one, and the same files and seconds always split the same way.
 */
export function split(files: string[], seconds: Seconds, count: number): string[][] {
  const shards = Array.from({ length: count }, (): string[] => []);
  for (const file of files.toSorted((a, b) => total([b], seconds) - total([a], seconds)))
    shards.reduce((a, b) => (total(b, seconds) < total(a, seconds) ? b : a)).push(file);
  return shards;
}

/** The files that the shard `name`, such as `2/3` for the second of three, leaves to this OS's others. */
export function otherShards(name: string): string[] {
  const [, shard, count] = /^([1-9]\d?)\/([1-9]\d?)$/.exec(name) ?? [];
  const shards = count ? split(specs(), recorded()[process.platform] ?? {}, Number(count)) : [];
  if (!shards[Number(shard) - 1])
    throw new Error(`PLX_E2E_SHARD is "${name}", not a shard such as 2/3`);
  return shards.toSpliced(Number(shard) - 1, 1).flat();
}

const platforms = { macos: "darwin", ubuntu: "linux", windows: "win32" } as const;

/**
 * Each OS's seconds in a CI run's log, by `process.platform`. A test counts from the line before it,
 * since its own time leaves out the file's hooks, which start and quit the app: 7 of the 40 s that
 * app.spec.ts takes on a Mac (PLX-1905). A shard's lines there are like these:
 *
 *     e2e (macos-26, 1/3)  <step>  2026-12-25T03:48:20.1Z Running 16 tests using 1 worker
 *     e2e (macos-26, 1/3)  <step>  2026-12-25T03:48:24.3Z   ✓  1 e2e/app.spec.ts:89:1 › … (3.8s)
 */
export function readLog(log: string): Partial<Record<string, Seconds>> {
  const line =
    /^e2e \((macos|ubuntu|windows)-.*\t(\S+Z) +(?:Running \d+ tests? |\S+ +\d+ e2e[\\/](\S+\.spec\.ts):\d+:\d+ › )/gm;
  const found: Partial<Record<string, Seconds>> = {};
  let before = 0;
  for (const [, os, time, file] of log.matchAll(line)) {
    const now = Date.parse(time!) / 1000;
    if (file) {
      const seconds = (found[platforms[os as keyof typeof platforms]] ??= {});
      seconds[file] = (seconds[file] ?? 0) + now - before;
    }
    before = now;
  }
  return found;
}

/** Each file's median seconds over the runs that have it, by OS. */
export function medians(runs: ReturnType<typeof readLog>[]): ReturnType<typeof readLog> {
  const found: ReturnType<typeof readLog> = {};
  for (const os of new Set(runs.flatMap((run) => Object.keys(run))))
    for (const file of new Set(runs.flatMap((run) => Object.keys(run[os] ?? {})))) {
      const times = runs.flatMap((run) => run[os]?.[file] ?? []).sort((a, b) => a - b);
      // The middle one, or the average of the middle two.
      const middle = (times.length - 1) / 2;
      (found[os] ??= {})[file] = (times[Math.floor(middle)]! + times[Math.ceil(middle)]!) / 2;
    }
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const runs = process.argv.slice(2).map((log) => {
    const run = readLog(readFileSync(log, "utf8"));
    if (!Object.keys(run).length) throw new Error(`no e2e results in ${log}`);
    return run;
  });
  if (!runs.length) throw new Error("name the logs to read");
  const found = medians(runs);
  const before = recorded();
  // A file the logs lack keeps its old time, and one that has left the folder goes.
  const seconds = (os: string) =>
    specs().flatMap((file) => {
      const time = found[os]?.[file] ?? before[os]?.[file];
      return time === undefined ? [] : [[file, Math.round(time)] as const];
    });
  const after = Object.values(platforms).map((os) => [os, Object.fromEntries(seconds(os))]);
  writeFileSync(table, `${JSON.stringify(Object.fromEntries(after), null, 2)}\n`);
}
