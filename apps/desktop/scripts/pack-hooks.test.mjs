import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import { afterExtract, beforeBuild } from "./pack-hooks.mjs";

const { packageManager, scripts } = JSON.parse(
  readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8"),
);

/**
 * Packs an app with the real one's scripts. Stand-ins for `vp` and voice-assets.mjs write the files
 * the app needs, beside an earlier build's, and `renderer` is the last thing `vp build` runs.
 */
async function pack(renderer) {
  const appDir = mkdtempSync(path.join(tmpdir(), "pack-hooks-"));
  const put = (file, text, mode) => {
    mkdirSync(path.dirname(path.join(appDir, file)), { recursive: true });
    writeFileSync(path.join(appDir, file), text, { mode });
  };
  put("package.json", JSON.stringify({ packageManager, scripts }));
  // pnpm would install first, though there is nothing to install.
  put("pnpm-workspace.yaml", "verifyDepsBeforeRun: false\n");
  put("dist/renderer/web.html", "an earlier build's");
  put("dist/main/x", "");
  put("dist/preload/x", "");
  put("native/x", "");

  const write = `import { writeFileSync } from "node:fs";
const write = (...files) => files.forEach((file) => writeFileSync(file, ""));\n`;
  put("scripts/voice-assets.mjs", `${write} write("native/fn-key.node");`);
  put(
    "vp.mjs",
    `${write}
if (process.argv[2] === "pack") write("dist/main/main.cjs", "dist/preload/preload.cjs");
else { write("dist/renderer/index.html"); ${renderer} }`,
  );
  put("node_modules/.bin/vp", '#!/bin/sh\nexec node vp.mjs "$@"\n', 0o755);
  put("node_modules/.bin/vp.cmd", "@node vp.mjs %*\r\n");

  beforeBuild({ appDir });
  await afterExtract();
}

// The app would open an empty window, as an update people have already installed (PLX-1881).
test.concurrent("a bundle that is killed fails the package, whatever it wrote", async () => {
  await expect(
    pack('write("dist/renderer/web.html"); process.kill(process.pid, "SIGKILL");'),
  ).rejects.toThrow("the app's build failed");
}, 120_000);

test.concurrent("so does one that leaves a file out, though an earlier build made it", async () => {
  await expect(pack("")).rejects.toThrow(/left out dist\/renderer\/web\.html$/);
}, 120_000);
