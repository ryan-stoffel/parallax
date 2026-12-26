// electron-builder's hooks, which build dist/ while it unpacks Electron. Neither needs the other,
// and one after the other they took most release builds 3 to 6 s longer (PLX-1881).
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

// What the build makes and the app can't do without. electron-builder would pack an app with no
// renderer, whose window stays empty, and only warns about a missing fn-key.node.
const files = [
  "dist/main/main.cjs",
  "dist/preload/preload.cjs",
  "dist/renderer/index.html",
  "dist/renderer/web.html",
  ...(process.platform === "darwin" ? ["native/fn-key.node"] : []),
];

// The build compiles the Fn key add-on with xcrun clang++ (voice-assets.mjs). Xcode's xcrun starts
// Xcode's simulator service first, which can keep a core busy for over a minute, here while the app
// is signed and packed. The command line tools' doesn't (PLX-1883). A folder without the compiler
// would fail the build.
const tools = "/Library/Developer/CommandLineTools";
const env = existsSync(`${tools}/usr/bin/clang++`)
  ? { ...process.env, DEVELOPER_DIR: tools }
  : process.env;

let built;

async function build(appDir) {
  // So one from an earlier build can't stand in for one that this build leaves out.
  for (const file of files) rmSync(path.join(appDir, file), { force: true });
  // Not `node --run build`, which exits 0 when a signal kills the script it runs.
  const pnpm = spawn("pnpm build", { cwd: appDir, env, stdio: "inherit", shell: true });
  const [code, signal] = await once(pnpm, "close");
  if (code !== 0) throw new Error(`the app's build failed (${signal ?? `exit ${code}`})`);
  const missing = files.filter((file) => !existsSync(path.join(appDir, file)));
  if (missing.length) throw new Error(`the app's build left out ${missing.join(", ")}`);
}

// Starts the build. Returns whether electron-builder should look in node_modules for packages to
// rebuild and ship. There are none, since the build bundles every dependency (vite.config.ts,
// PLX-66), and to find that out it ran pnpm for 3 to 5 s of a Windows build. Should package.json
// ever list some, it looks.
export function beforeBuild({ appDir }) {
  built = build(appDir);
  // afterExtract is what reports a failure, and it may come before afterExtract waits for one.
  built.catch(() => {});

  const { dependencies, optionalDependencies } = JSON.parse(
    readFileSync(path.join(appDir, "package.json"), "utf8"),
  );
  return Boolean(dependencies ?? optionalDependencies);
}

// Electron is unpacked, and what electron-builder does next reads dist/.
export async function afterExtract() {
  if (!built) throw new Error("electron-builder didn't call beforeBuild, which builds the app");
  await built;
}
