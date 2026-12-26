// electron-builder's hooks, which build dist/ while it unpacks Electron. Neither needs the other, and
// one after the other they took most release builds 3 to 6 s longer (PLX-1881).
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

let dist;

// Starts the build. Returns whether electron-builder should look in node_modules for packages to
// rebuild and ship. There are none, since the build bundles every dependency (vite.config.ts,
// PLX-66), and to find that out it ran pnpm for 3 to 5 s of a Windows build. Should package.json
// ever list some, it looks.
export function beforeBuild({ appDir }) {
  dist = new Promise((resolve, reject) => {
    spawn(process.execPath, ["--run", "build"], { cwd: appDir, stdio: "inherit" })
      .on("error", reject)
      .on("close", (code) =>
        code === 0 ? resolve() : reject(new Error(`the app's build failed (exit ${code})`)),
      );
  });
  // afterExtract is what reports a failure, and it may come before afterExtract waits for one.
  dist.catch(() => {});

  const { dependencies, optionalDependencies } = JSON.parse(
    readFileSync(path.join(appDir, "package.json"), "utf8"),
  );
  return Boolean(dependencies ?? optionalDependencies);
}

// Electron is unpacked, and what electron-builder does next reads dist/.
export async function afterExtract() {
  await dist;
}
