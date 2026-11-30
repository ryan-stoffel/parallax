// Builds the hosted browser client (0108): production into web/dist and staging into
// web/dist-staging, or only the builds named, as `node scripts/build-hosted.mjs staging`. Each
// build fails when vite.config.ts's check finds Clerk's SDK, a script from another origin, or the
// other build's OAuth client id in it. Needs packages/relay-tls built first (its pkg/).

import { spawnSync } from "node:child_process";

const names = process.argv.slice(2);
for (const name of names.length ? names : ["production", "staging"]) {
  console.log(`Building the ${name} hosted client`);
  const built = spawnSync("vp", ["build"], {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, PARALLAX_HOSTED: name },
  });
  if (built.status !== 0) process.exit(built.status ?? 1);
}
