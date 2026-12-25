import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// CI runs these tests in shards of about equal length (PLX-1817). Playwright's own --shard counts
// tests, so it would put update-restart.spec.ts, which waits out a real 75 s notice, beside a full
// share of the others. scripts/e2e-shards.test.mjs tests this file.
//
// durations.json has the seconds each file took on each OS. To record them again from a CI run
// whose e2e jobs passed, in apps/desktop:
//
//     gh run view <run id> --log | node e2e/shards.ts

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
const units = { ms: 0.001, s: 1, m: 60 } as const;

/**
 * Each OS's seconds in a CI run's log, by `process.platform`. A test's line there is like this one,
 * without the time when the OS skips it:
 *
 *     e2e (macos-26, 1/3)  <step>  <time>   ✓  5 e2e/app.spec.ts:89:1 › starts a thread (3.8s)
 */
export function readLog(log: string): Partial<Record<string, Seconds>> {
  const line =
    /^e2e \((macos|ubuntu|windows)-.* e2e[\\/](\S+\.spec\.ts):\d+:\d+ › (?:.* \(([\d.]+)(ms|s|m)\))?/gm;
  const found: Partial<Record<string, Seconds>> = {};
  for (const [, os, file, time, unit] of log.matchAll(line)) {
    const seconds = (found[platforms[os as keyof typeof platforms]] ??= {});
    seconds[file!] =
      (seconds[file!] ?? 0) + (time ? Number(time) * units[unit as keyof typeof units] : 0);
  }
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found = readLog(readFileSync(0, "utf8"));
  if (!Object.keys(found).length) throw new Error("no e2e results in that log");
  const before = recorded();
  // A file the log lacks keeps its old time, and one that has left the folder goes.
  const seconds = (os: string) =>
    specs().flatMap((file) => {
      const time = found[os]?.[file] ?? before[os]?.[file];
      return time === undefined ? [] : [[file, Math.round(time)] as const];
    });
  const after = Object.values(platforms).map((os) => [os, Object.fromEntries(seconds(os))]);
  writeFileSync(table, `${JSON.stringify(Object.fromEntries(after), null, 2)}\n`);
}
