#!/usr/bin/env node
// Finishes a hosted client build for its Worker (0108), after `corepack pnpm build:hosted` in
// apps/desktop wrote it:
//
//     node scripts/finish.mjs production    # web/dist
//     node scripts/finish.mjs staging       # web/dist-staging
//
// Writes `_headers`, which caches the files the finished pages name in their tags, and `_redirects`
// (builds.mjs), fails when the build lacks a page, a page names a file that can't be cached, or a
// file or the file count is past Workers' limits, then writes `manifest.sha256` last, so it lists
// both.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { BUILDS, cacheProblems, distOf, headersFile, PAGES, redirectsFile, taggedFiles } from "../builds.mjs";
import { limitProblems, listFiles, MANIFEST, manifestOf } from "../manifest.mjs";

const name = /** @type {import("../builds.mjs").BuildName} */ (process.argv[2] ?? "");
if (process.argv.length !== 3 || !BUILDS.includes(name)) {
  console.error(`finish: name one build: ${BUILDS.join(" or ")}.`);
  process.exit(2);
}
const dir = distOf(name);

/** The files its pages name in their tags. @type {string[]} */
let files;
try {
  files = taggedFiles(PAGES.map((page) => readFileSync(join(dir, page), "utf8")).join("\n"));
} catch (error) {
  console.error(`finish: ${dir} isn't built, or lacks a page. Run corepack pnpm build:hosted ${name} in apps/desktop first.`);
  throw error;
}
writeFileSync(join(dir, "_headers"), headersFile(name, files));
writeFileSync(join(dir, "_redirects"), redirectsFile());
const problems = [...cacheProblems(files, listFiles(dir)), ...limitProblems(dir)];
if (problems.length) {
  console.error(`finish: the ${name} build can't be served: ${problems.join("; ")}.`);
  process.exit(1);
}
writeFileSync(join(dir, MANIFEST), manifestOf(dir));
console.log(`Finished ${dir}`);
