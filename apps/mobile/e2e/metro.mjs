#!/usr/bin/env node
// Metro, making the bundle a debug build of the app asks for on an emulator (android.mjs). Run by
// itself, it makes that bundle once and ends, which fills Metro's cache in the temp folder. That's
// what rust-cache.yml saves on develop, so that a PR transforms only the files it changed (PLX-1910).
// The stand-ins' addresses aren't in that cache: Metro reads EXPO_PUBLIC_ variables for each bundle.
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const APP = "dev.parallax.mobile";

/**
 * Starts Metro with `standIns`, the EXPO_PUBLIC_ variables that name them, and asks it for the app's
 * bundle right away, as the app would wait for it (PLX-1819). At the lowest priority, so it takes only
 * what the emulator leaves. `bundle` settles when that's made.
 */
export function startMetro(standIns) {
  const metro = spawn("nice", ["-n", "19", "pnpm", "exec", "expo", "start", "--port", "8081"], {
    cwd: dirname(dirname(fileURLToPath(import.meta.url))),
    stdio: "inherit",
    detached: true,
    env: { ...process.env, CI: "1", EXPO_NO_TELEMETRY: "1", ...standIns },
  });
  const bundle = (async () => {
    const deadline = Date.now() + 120_000;
    for (;;) {
      const answer = await fetch("http://127.0.0.1:8081/status", { signal: AbortSignal.timeout(5000) }).catch(() => null);
      if ((await answer?.text())?.includes("packager-status:running")) break;
      if (Date.now() > deadline) throw new Error("Metro didn't start in 120s");
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    // What the app will ask for: React Native's DevServerHelper writes this query.
    const answer = await fetch(
      `http://127.0.0.1:8081/.expo/.virtual-metro-entry.bundle?platform=android&dev=true&lazy=true&minify=false&app=${APP}&modulesOnly=false&runModule=true`,
      { signal: AbortSignal.timeout(5 * 60_000) },
    );
    const body = await answer.text();
    if (!answer.ok) throw new Error(`Metro couldn't bundle the app: ${body.slice(0, 2000)}`);
  })();
  return { bundle, stop: () => process.kill(-metro.pid, "SIGTERM") };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { bundle, stop } = startMetro({
    EXPO_PUBLIC_RELAY_URL: "http://127.0.0.1:1",
    EXPO_PUBLIC_CLERK_API: "http://127.0.0.1:1",
  });
  try {
    await bundle;
  } finally {
    stop();
  }
}
