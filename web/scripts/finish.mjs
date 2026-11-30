#!/usr/bin/env node
// Finishes a hosted client build for its Worker (0108), after `corepack pnpm build:hosted` in
// apps/desktop wrote it:
//
//     node scripts/finish.mjs production    # web/dist
//     node scripts/finish.mjs staging       # web/dist-staging
//
// Writes `_headers` (builds.mjs), fails when a file or the file count is past Workers' limits,
// then writes `manifest.sha256` last, so it lists `_headers` too.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { BUILDS, distOf, headersFile } from "../builds.mjs";
import { limitProblems, MANIFEST, manifestOf } from "../manifest.mjs";

const name = /** @type {import("../builds.mjs").BuildName} */ (process.argv[2] ?? "");
if (process.argv.length !== 3 || !BUILDS.includes(name)) {
  console.error(`finish: name one build: ${BUILDS.join(" or ")}.`);
  process.exit(2);
}
const dir = distOf(name);

try {
  writeFileSync(join(dir, "_headers"), headersFile(name));
} catch (error) {
  console.error(`finish: ${dir} isn't built. Run corepack pnpm build:hosted ${name} in apps/desktop first.`);
  throw error;
}
const problems = limitProblems(dir);
if (problems.length) {
  console.error(`finish: the ${name} build won't fit a Worker's static assets: ${problems.join("; ")}.`);
  process.exit(1);
}
writeFileSync(join(dir, MANIFEST), manifestOf(dir));
console.log(`Finished ${dir}`);
