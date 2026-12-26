// TEMPORARY (PLX-1883): times parts of the app job on their own, each from cold.
import { spawnSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// It deletes ~/.parallax, so never on anyone's own computer.
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted")
  throw new Error("only on a GitHub-hosted runner");

const desktop = fileURLToPath(new URL("../../apps/desktop/", import.meta.url));
const plx = fileURLToPath(new URL("../../packages/plx/", import.meta.url));
const mac = process.platform === "darwin";
const win = process.platform === "win32";
const runnerTemp = process.env.RUNNER_TEMP;
const busy = () =>
  os.cpus().reduce((sum, { times: t }) => sum + t.user + t.sys + t.nice + t.irq, 0) / 1000;
const fresh = (parent) => mkdtempSync(path.join(parent, "plx-"));

function time(label, command, args, { cwd = desktop, env, show } = {}) {
  const cpu = busy();
  const start = performance.now();
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 1 << 28,
    shell: win,
  });
  const wall = ((performance.now() - start) / 1000).toFixed(1);
  console.log(
    `@@ ${label}: ${wall} s, ${(busy() - cpu).toFixed(1)} core-seconds, exit ${result.status}`,
  );
  const output = `${result.stdout}${result.stderr}`;
  if (show || result.status !== 0) console.log(output.slice(-6000));
  return output;
}

console.log(`${os.cpus().length} cores, ${os.cpus()[0].model}; temp ${os.tmpdir()}, ${runnerTemp}`);

// pnpm's first start, when corepack downloads it.
for (const round of [1, 2, 3]) {
  for (const [name, parent] of win ? [["C", os.tmpdir()], ["D", runnerTemp]] : [["home", os.tmpdir()]])
    time(`pnpm's first start, round ${round}, ${name}`, "pnpm", ["--version"], {
      env: { COREPACK_HOME: fresh(parent) },
    });
}

// Installing with an empty store and no cached metadata.
const at = [16, 32, 64];
for (const round of [0, 1, 2]) {
  for (const i of [0, 1, 2]) {
    const n = at[(i + round) % 3];
    const folder = fresh(runnerTemp);
    const output = time(`install, round ${round + 1}, ${n} at once`, "pnpm", [
      "install",
      "--frozen-lockfile",
      `--network-concurrency=${n}`,
      `--store-dir=${path.join(folder, "store")}`,
      `--cache-dir=${path.join(folder, "cache")}`,
    ]);
    console.log(output.split("\n").filter((line) => /policies|Done in/.test(line)).join("\n"));
    // Windows can hold on to a file for a moment.
    for (let tries = 0; round < 2 || i < 2; tries++) {
      try {
        renameSync(path.join(desktop, "node_modules"), path.join(folder, "nm"));
        break;
      } catch (error) {
        if (tries === 20) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
      }
    }
  }
}

if (win) {
  for (const round of [1, 2, 3])
    for (const [name, parent] of [["C", os.tmpdir()], ["D", runnerTemp]])
      time(`npm ci in plx, round ${round}, cache on ${name}`, "npm", ["ci", `--cache=${fresh(parent)}`], { cwd: plx });
}

if (mac) {
  const tools = { DEVELOPER_DIR: "/Library/Developer/CommandLineTools" };
  const services = "ps -Ao time=,comm= | grep -iE 'simulator|simdisk|diskimages|xcodebuild|MTLCompiler' | sort -rn | head -12";
  time("the command line tools", "sh", ["-c", "ls -d /Library/Developer/CommandLineTools && /usr/bin/xcode-select -p && ls /Library/Developer/CommandLineTools/SDKs && env DEVELOPER_DIR=/Library/Developer/CommandLineTools xcrun clang++ --version; /usr/bin/clang++ --version"], { show: true });
  const compile = (label, env) => {
    rmSync(path.join(desktop, "native/fn-key.node"), { force: true });
    rmSync(path.join(desktop, "native/fn-key.sha256"), { force: true });
    time(label, process.execPath, ["scripts/voice-assets.mjs"], { env });
  };
  // With the files off the disk again, as on a fresh machine, then with them in memory.
  spawnSync("sudo", ["purge"]);
  compile("add-on with the command line tools, cold", tools);
  compile("add-on with the command line tools, warm", tools);
  time("services", "sh", ["-c", services], { show: true });
  time("build", process.execPath, ["--run", "build"], { env: tools });
  time("Electron's download", "node_modules/.bin/install-electron", []);
  const launch = (label, args, cold) => {
    // What Electron and Metal keep between launches.
    if (cold)
      spawnSync("sh", ["-c", 'rm -rf "$(getconf DARWIN_USER_CACHE_DIR)"/com.github.Electron* "$HOME"/.parallax "$HOME/Library/Application Support/Parallax"*']);
    const env = { ...tools, ...(args && { PLX_TMP_LAUNCH_ARGS: args }) };
    time(label, "sh", ["-c", "../../scripts/ci/launch-app 2>&1 | while IFS= read -r line; do echo \"$(date +%T) $line\"; done"], { env, show: true });
  };
  launch("launch, first", "", false);
  const graphite = "--disable-features=SkiaGraphitePrecompilation";
  for (const round of [1, 2]) {
    launch(`launch, cold, round ${round}`, "", true);
    launch(`launch, cold, no precompiling, round ${round}`, graphite, true);
    launch(`launch, warm, round ${round}`, "", false);
    launch(`launch, cold, no GPU, round ${round}`, "--disable-gpu", true);
  }
  time("services", "sh", ["-c", services], { show: true });
  // What the main process does between answering and exiting.
  time("a sample while it quits", "sh", ["-c", `
    rm -rf "$(getconf DARWIN_USER_CACHE_DIR)"/com.github.Electron* "$HOME"/.parallax
    ../../scripts/ci/launch-app > "$RUNNER_TEMP/launch.log" 2>&1 &
    until grep -q answered "$RUNNER_TEMP/launch.log"; do sleep 0.2; done
    sample "$(pgrep -f 'MacOS/Electron -r')" 3 -file "$RUNNER_TEMP/sample.txt" > /dev/null 2>&1
    wait; cat "$RUNNER_TEMP/launch.log"; head -160 "$RUNNER_TEMP/sample.txt" | cut -c1-190`], { show: true });
  // Last, since the service it starts stays.
  spawnSync("sudo", ["purge"]);
  compile("add-on with Xcode, cold", {});
  for (let i = 0; i < 6; i++) time("ten seconds after", "sh", ["-c", `sleep 10; ${services}`], { show: true });
  spawnSync("xcrun", ["--kill-cache"]);
  compile("add-on with Xcode, warm", {});
}
