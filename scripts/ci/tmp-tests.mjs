// TEMPORARY (PLX-1883): the unit tests alone on one Mac, a few ways in turn.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("../../apps/desktop/", import.meta.url));
const busy = () =>
  os.cpus().reduce((sum, { times: t }) => sum + t.user + t.sys + t.nice + t.irq, 0) / 1000;
const ways = {
  now: () => ({}),
  "compile cache": () => ({ NODE_COMPILE_CACHE: mkdtempSync(path.join(process.env.RUNNER_TEMP, "cc-")) }),
  "no element stacks": () => ({ PLX_TMP_NO_STACKS: "1" }),
};
for (const round of [1, 2, 3]) {
  for (const [name, env] of Object.entries(ways)) {
    if (round === 3 && name !== "now") continue;
    const cpu = busy();
    const start = performance.now();
    const { stdout, stderr, status } = spawnSync(process.execPath, ["--run", "test", "--", "--reporter=dot"], {
      cwd: desktop,
      env: { ...process.env, ...env() },
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    const wall = ((performance.now() - start) / 1000).toFixed(1);
    console.log(`@@ round ${round}, ${name}: ${wall} s, ${(busy() - cpu).toFixed(1)} core-seconds, exit ${status}`);
    const text = `${stdout}${stderr}`.replace(/\x1b\[[0-9;]*m/g, "");
    console.log(text.split("\n").filter((line) => /^\s*(Test Files|Tests|Duration)|FAIL/.test(line)).join("\n"));
  }
}
