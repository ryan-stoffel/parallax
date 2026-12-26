// node break.mjs <scratch relay folder>: breaks one count at a time in the scratch copy's Worker, and
// runs the proof's tests with develop's limits and with the new ones. Prints what failed, where, and
// how long it took. Restores the Worker at the end.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const relay = process.argv[2];
const worker = join(relay, "proof/worker.ts");
const good = readFileSync(worker, "utf8");
const faults = [
  ["a frame counts one byte too many",
    "s.bytes += Math.max(bytes.byteLength, MIN_FRAME_BYTES);",
    "s.bytes += Math.max(bytes.byteLength, MIN_FRAME_BYTES) + 1;"],
  ["an early frame is held twice", "s.early = held; return;", "s.early = [...held, bytes]; return;"],
  ["carrier sockets counts closed ones",
    "slots.filter(s => s.client?.readyState === WebSocket.OPEN).length", "slots.filter(s => s.client).length"],
  ["a stream that ended stays in the count", "    this.slots.delete(id);\n", ""],
  ["pending opens always 0", "streams.filter(s => s.pending).length", "0"],
  ["opens awaiting plxd always 0", "host.arrivals.size", "0"],
  ["opens awaiting plxd never goes back down", "host.arrivals.size",
    "((this as any).most = Math.max((this as any).most ?? 0, host.arrivals.size))"],
  ["a spare counts twice", "{ all: all + 1,", "{ all: all + (key === \"spares\" ? 2 : 1),"],
  ["a host's second stream reports one byte too few", "const bytes = s.bytes; s.bytes = 0;",
    "const bytes = s.bytes - (closed && ((this as any).ended = ((this as any).ended ?? 0) + 1) === 2 ? 1 : 0); s.bytes = 0;"],
];
const strip = text => text.replace(/\x1b\[[0-9;]*m/g, "");
function run(config) {
  const json = join(relay, "break.json");
  const began = Date.now();
  const { status } = spawnSync("pnpm", ["exec", "vitest", "run", "--config", config, "--reporter=json", `--outputFile=${json}`],
    { cwd: relay, encoding: "utf8" });
  const took = ((Date.now() - began) / 1000).toFixed(1);
  const report = JSON.parse(readFileSync(json, "utf8"));
  rmSync(json);
  const failed = report.testResults.flatMap(file => file.assertionResults.filter(test => test.status !== "passed").map(test => {
    const text = strip(test.failureMessages.join("\n"));
    const line = text.match(/proof\/(\w+\.test\.ts:\d+)/)?.[1];
    return `      ${line}  after ${(test.duration / 1000).toFixed(2)} s  ${text.split("\n")[0].slice(0, 110)}`;
  }));
  return { status, took, failed, passed: report.numPassedTests };
}
try {
  for (const [name, from, to] of faults) {
    if (!good.includes(from)) throw new Error(`nothing to break: ${from}`);
    writeFileSync(worker, good.replace(from, to));
    console.log(`\n${name}`);
    for (const config of ["proof/vitest.develop.config.ts", "proof/vitest.config.ts"]) {
      const { status, took, failed, passed } = run(config);
      console.log(`   ${config.includes("develop") ? "develop's limits" : "new limits     "}  exit ${status}, ${took} s in all, ${failed.length} failed, ${passed} passed`);
      for (const line of failed) console.log(line);
    }
  }
} finally { writeFileSync(worker, good); }
