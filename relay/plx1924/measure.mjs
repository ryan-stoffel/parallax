// Temporary (PLX-1924). `node plx1924/measure.mjs <proof|relay> <folder for the raw data>`, from relay/.
// Runs the suite's tests with develop's config and with this branch's, in turn: on a quiet disk, on one
// that's kept busy, and right after what the job itself unpacks. Then once more under strace, which
// says which files are synced and how long each sync takes.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [suite, out] = process.argv.slice(2);
const configs = {
  proof: { develop: "proof/vitest.develop.config.ts", branch: "proof/vitest.config.ts" },
  relay: { develop: "vitest.develop.config.ts", branch: "vitest.config.ts" },
}[suite];
const rounds = { proof: { fresh: 6, quiet: 5, busy: 5, traced: 2 }, relay: { fresh: 3, quiet: 3, busy: 3, traced: 1 } }[suite];
mkdirSync(out, { recursive: true });
const summary = process.env.GITHUB_STEP_SUMMARY ?? join(out, "summary.md");
const strip = text => text.replace(/\x1b\[[0-9;]*m/g, "");
const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
function sh(command, options = {}) {
  const { status, stdout, stderr } = spawnSync("bash", ["-euo", "pipefail", "-c", command], { encoding: "utf8", maxBuffer: 1 << 28, ...options });
  if (status) throw new Error(`${command}\n${stdout}\n${stderr}`);
  return (stdout ?? "").trim();
}

const device = sh("mountpoint -d /");
/** What the root disk has done so far. */
function disk() {
  const row = readFileSync("/proc/diskstats", "utf8").split("\n").map(line => line.trim().split(/\s+/)).find(f => `${f[0]}:${f[1]}` === device);
  return { at: Date.now(), written: row[9] * 512, busy: +row[12] };
}
const dirty = () => {
  const info = readFileSync("/proc/meminfo", "utf8");
  return ["Dirty", "Writeback"].map(name => Math.round(info.match(new RegExp(`^${name}:\\s+(\\d+)`, "m"))[1] / 1024));
};
/** Writes everything out, then waits until the disk did next to nothing for two seconds. */
async function settle() {
  sh("sync");
  for (let idle = 0, last = disk(); idle < 2;) {
    await sleep(1000);
    const now = disk();
    idle = now.busy - last.busy < 50 ? idle + 1 : 0;
    last = now;
  }
}

const runs = [];
async function run(phase, round, config, { trace, size } = {}) {
  const name = `${phase}-${round}-${config}`, json = join(out, `${name}.json`), log = join(out, `${name}.strace`);
  const command = ["pnpm", "exec", "vitest", "run", "--config", configs[config], "--reporter=default", "--reporter=json", `--outputFile.json=${json}`];
  if (trace) command.unshift("strace", "-f", "--seccomp-bpf", "-qq", "-ttt", "-T", "-y", "-e", "trace=fsync,fdatasync,sync_file_range,syncfs,sync", "-o", log);
  const waiting = dirty(), before = disk();
  const child = spawn(command[0], command.slice(1), { detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let text = "", peak = 0;
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", part => { text += part; });
  const sample = size && setInterval(() => {
    const kb = spawnSync("bash", ["-c", "du -skc /dev/shm/miniflare-* /tmp/miniflare-* 2>/dev/null | tail -1 | cut -f1"], { encoding: "utf8" });
    peak = Math.max(peak, Number(kb.stdout) || 0);
  }, 100);
  let stopped = false;
  const limit = setTimeout(() => { stopped = true; try { process.kill(-child.pid, "SIGKILL"); } catch {} }, 300_000);
  const exit = await new Promise(resolve => child.on("close", (code, signal) => resolve(signal ?? code)));
  clearTimeout(limit); clearInterval(sample);
  const after = disk(), wall = after.at - before.at;
  appendFileSync(join(out, `${name}.txt`), text);
  const files = {}, tests = [];
  for (const [, file, ms] of strip(text).matchAll(/^ [✓❯] \S*?([\w-]+)\.test\.ts \(\d+ tests?[^)]*\) (\d+)ms/gm)) files[file] = Number(ms);
  if (existsSync(json)) for (const file of JSON.parse(readFileSync(json, "utf8")).testResults) for (const test of file.assertionResults)
    tests.push({ title: test.title, ms: Math.round(test.duration ?? 0), failed: test.status !== "passed", why: strip(test.failureMessages.join("\n")).split("\n")[0] });
  const slowest = tests.reduce((a, b) => (b.ms > a.ms ? b : a), { ms: 0, title: "" });
  const failed = tests.filter(test => test.failed);
  const left = readdirSync("/dev/shm").filter(entry => !entry.startsWith("plx-"));
  const result = { phase, round, config, exit, stopped, wall, files, slowest, failed, waiting,
    mbs: Math.round((after.written - before.written) / wall / 1000), busy: Math.min(100, Math.round((after.busy - before.busy) / wall * 100)) };
  runs.push(result);
  console.log(`${phase.padEnd(12)} ${round} ${config.padEnd(7)} ${Object.entries(files).map(([file, ms]) => `${file} ${ms}`).join("  ")}`
    + `  | slowest test ${slowest.ms} ms  | ${failed.length} failed, exit ${exit}  | step ${(wall / 1000).toFixed(1)} s`
    + `  | disk busy ${result.busy}%, ${result.mbs} MB/s, at the start ${waiting[0]} MB dirty and ${waiting[1]} MB being written`
    + (size ? `  | storage at most ${(peak / 1024).toFixed(1)} MB` : "") + (left.length ? `  | LEFT in /dev/shm: ${left}` : ""));
  for (const test of failed) console.log(`                 failed after ${test.ms} ms: ${test.title.slice(0, 90)}: ${test.why.slice(0, 90)}`);
  if (trace) syncs(log, result);
  return result;
}

/** Which files a traced run synced, and how long it waited for them. */
function syncs(log, result) {
  const open = new Map(), done = [];
  for (const line of readFileSync(log, "utf8").split("\n")) {
    const m = line.match(/^(\d+)\s+([\d.]+) (?:(\w+)\(|<\.\.\. (\w+) resumed>)(.*)$/);
    if (!m) continue;
    const [, pid, at, call, , rest] = m, took = Number(rest.match(/<([\d.]+)>$/)?.[1]);
    if (!call) { const begun = open.get(pid); open.delete(pid); if (begun) done.push({ ...begun, took }); continue; }
    const sync = { call, at: Number(at), path: rest.match(/^\d+<([^>]*)>/)?.[1] ?? "" };
    if (rest.includes("<unfinished ...>")) open.set(pid, sync); else done.push({ ...sync, took });
  }
  // How long at least one of these syncs was running.
  const covered = list => {
    let total = 0, end = 0;
    for (const { at, took } of [...list].sort((a, b) => a.at - b.at)) {
      total += Math.max(0, at + took - Math.max(at, end));
      end = Math.max(end, at + took);
    }
    return total;
  };
  const line = (name, list) => console.log(`                 ${name}: ${list.length} syncs, ${(covered(list) * 1000).toFixed(0)} ms with one running, longest ${(Math.max(0, ...list.map(s => s.took)) * 1000).toFixed(1)} ms`);
  const groups = Map.groupBy(done, ({ path }) => {
    const m = path.match(/^(.*?)\/miniflare-(\w{4})\w*\/([\w-]+)/);
    return m ? `${m[1]}/miniflare-${m[2]} (one test file)` : "anything else";
  });
  for (const [name, list] of groups) {
    line(name, list);
    for (const [kind, some] of Map.groupBy(list, ({ path }) => path.match(/miniflare-\w+\/([\w-]+)\//)?.[1] ?? path.split("/").at(-1)))
      if (name !== "anything else") line(`   ${kind}`, some);
  }
  result.syncs = [...groups].map(([name, list]) => ({ name, count: list.length, ms: Math.round(covered(list) * 1000), longest: Math.round(Math.max(0, ...list.map(s => s.took)) * 1000) }));
}

/** Both configs, the first one changing each round. */
const inTurn = round => (round % 2 ? ["develop", "branch"] : ["branch", "develop"]);

console.log(sh("nproc; uname -r; free -m | sed -n 2p; df -hT / /tmp /dev/shm; findmnt -no SOURCE,FSTYPE,OPTIONS / /tmp /dev/shm || true; lsblk -o NAME,SIZE,TYPE,ROTA,SCHED,MOUNTPOINT | grep -v loop; sysctl vm.dirty_ratio vm.dirty_background_ratio vm.dirty_expire_centisecs"));

// 1. Where the job runs these tests: right after its own steps, with nothing of this script's before.
await run("in the job", 1, "develop");
sh("sudo apt-get install -y -qq strace > /dev/null 2>&1 || (sudo apt-get update -qq && sudo apt-get install -y -qq strace)");
console.log(sh("strace --version | head -1"));

// 2. The same again, as often as needed: what the job unpacked and installed goes, comes back the way
// the job got it, and the tests start when they start in the job.
const store = sh("pnpm store path"), temp = process.env.RUNNER_TEMP, workspace = process.env.GITHUB_WORKSPACE;
const toolchain = suite === "proof" ? sh("dirname \"$(dirname \"$(rustup which rustc)\")\"") : "";
const unpacked = suite === "proof" ? [toolchain, join(homedir(), ".cargo/registry"), join(homedir(), ".cargo/git"), join(workspace, "target")].filter(existsSync) : [];
if (unpacked.length) {
  sh(`tar --use-compress-program "zstd -T0 -3" -cPf /dev/shm/plx-caches.tzst ${unpacked.join(" ")}`);
  console.log(sh(`du -shc ${unpacked.join(" ")}; ls -l /dev/shm/plx-caches.tzst; tar -tPf /dev/shm/plx-caches.tzst --use-compress-program unzstd | wc -l`));
}
for (let round = 1; round <= rounds.fresh; round++) for (const config of inTurn(round)) {
  sh(`rm -rf node_modules ${store} ${unpacked.join(" ")}`);
  await settle();
  if (unpacked.length) sh(`cp /dev/shm/plx-caches.tzst ${temp}/cache.tzst && tar -xf ${temp}/cache.tzst -P --use-compress-program unzstd && rm ${temp}/cache.tzst`);
  sh("pnpm install --frozen-lockfile");
  if (suite === "proof") sh("node --test scripts/delay-duplex.test.mjs scripts/host-proof-check.test.mjs && pnpm exec tsc -p proof/tsconfig.json");
  else sh("pnpm check");
  await run("fresh", round, config);
}

// 3. A quiet disk.
for (let round = 1; round <= rounds.quiet; round++) for (const config of inTurn(round)) { await settle(); await run("quiet", round, config); }
await settle();
await run("size", 1, "branch", { size: true });
for (const config of inTurn(1)) { await settle(); await run("quiet+strace", 1, config, { trace: true }); }

// 4. A disk that's kept busy: four writers, each writing 1 GB and syncing it, over and over.
sh("head -c 1G /dev/urandom > /dev/shm/plx-random");
const writers = [0, 1, 2, 3].map(i => spawn("bash", ["-c", `while :; do dd if=/dev/shm/plx-random of=$HOME/plx-busy.${i} bs=1M conv=fsync status=none; done`], { detached: true, stdio: "ignore" }));
await sleep(10_000);
for (let round = 1; round <= rounds.busy; round++) for (const config of inTurn(round)) await run("busy", round, config);
for (let round = 1; round <= rounds.traced; round++) for (const config of inTurn(round)) await run("busy+strace", round, config, { trace: true });
for (const writer of writers) process.kill(-writer.pid, "SIGKILL");

// The summary, by phase.
let table = `### ${suite}: ms per file, median (lowest to highest)\n\n`;
for (const [phase, all] of Map.groupBy(runs, run => run.phase)) {
  const names = [...new Set(all.flatMap(run => Object.keys(run.files)))].sort();
  table += `**${phase}**\n\n| Config | Runs | ${names.join(" | ")} | Slowest test | Step, s | Runs that failed | Disk busy |\n|${" -- |".repeat(names.length + 6)}\n`;
  for (const config of ["develop", "branch"]) {
    const some = all.filter(run => run.config === config);
    if (!some.length) continue;
    const cell = list => (list.length > 1 ? `${median(list)} (${Math.min(...list)} to ${Math.max(...list)})` : `${list[0] ?? ""}`);
    table += `| ${config} | ${some.length} | ${names.map(name => cell(some.map(run => run.files[name]).filter(ms => ms !== undefined))).join(" | ")} | ${cell(some.map(run => run.slowest.ms))}`
      + ` | ${cell(some.map(run => Math.round(run.wall / 100) / 10))} | ${some.filter(run => run.exit !== 0).length} | ${cell(some.map(run => run.busy))}% |\n`;
  }
  table += "\n";
}
console.log(`\n${table}`);
appendFileSync(summary, table);
appendFileSync(join(out, "runs.json"), JSON.stringify(runs, null, 1));
