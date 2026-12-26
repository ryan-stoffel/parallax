// node late.mjs <scratch relay folder> <ms>: makes the first answer of every poll in the proof's
// tests that late, and runs them with develop's limits and the new ones. Restores the tests.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [relay, ms] = [process.argv[2], Number(process.argv[3])];
const files = ["host.test.ts", "reconnect.test.ts"].map(name => join(relay, "proof", name));
const good = files.map(file => readFileSync(file, "utf8"));
let polls = 0;
try {
  files.forEach((file, i) => writeFileSync(file, `const late = <T,>(get: () => T) => { let first = true;
    return async () => { if (first) { first = false; await new Promise(r => setTimeout(r, ${ms})); } return get(); }; };\n`
    // Each poll's getter goes from its opening bracket to the one that closes it.
    + good[i].replaceAll("expect.poll(", "\0").split("\0").map((part, n) => {
      if (!n) return part;
      polls++;
      let depth = 1, at = 0;
      while (depth) { const c = part[at++]; if (c === "(") depth++; else if (c === ")") depth--; }
      return `expect.poll(late(${part.slice(0, at - 1)}))${part.slice(at)}`;
    }).join("")));
  console.log(`${polls} polls, each with its first answer ${ms} ms late`);
  for (const config of ["proof/vitest.develop.config.ts", "proof/vitest.config.ts"]) {
    const json = join(relay, "late.json");
    const { status } = spawnSync("pnpm", ["exec", "vitest", "run", "--config", config, "--reporter=json", `--outputFile=${json}`], { cwd: relay, encoding: "utf8" });
    const report = JSON.parse(readFileSync(json, "utf8")); rmSync(json);
    console.log(`${config.includes("develop") ? "develop's limits" : "new limits     "}  exit ${status}, ${report.numFailedTests} failed, ${report.numPassedTests} passed`);
    for (const test of report.testResults.flatMap(f => f.assertionResults))
      console.log(`   ${test.status.padEnd(6)} ${(test.duration / 1000).toFixed(2).padStart(5)} s  ${test.title.slice(0, 70)}  ${test.failureMessages.join("\n").replace(/\x1b\[[0-9;]*m/g, "").split("\n")[0].slice(0, 90)}`);
  }
} finally { files.forEach((file, i) => writeFileSync(file, good[i])); }
