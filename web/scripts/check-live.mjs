#!/usr/bin/env node
// Checks that a deployed hosted client sends every header builds.mjs lists, exactly, on the page,
// the OAuth callback, the guest page, the manifest, a script, a .wasm, and a path with no file:
//
//     node scripts/check-live.mjs staging       # parallax-web-staging's workers.dev URL
//     node scripts/check-live.mjs production    # https://app.parallax.codes
//
// A second argument checks another origin with that build's headers, such as `wrangler dev`'s.
// deploy-staging.mjs runs it after every deploy. Exits 1 and lists each difference.
import { BUILDS, headersFor, originOf } from "../builds.mjs";

const [name, origin] = /** @type {[import("../builds.mjs").BuildName, string | undefined]} */ (/** @type {unknown} */ (process.argv.slice(2)));
if (!BUILDS.includes(name) || process.argv.length > 4) {
  console.error(`check-live: name one build, ${BUILDS.join(" or ")}, and optionally an origin.`);
  process.exit(2);
}
const base = origin ?? originOf(name);
const expected = headersFor(name);

/** @param {string} path */
const get = (path) => fetch(new URL(path, base), { redirect: "manual", signal: AbortSignal.timeout(20_000) });

const manifest = await get("/manifest.sha256");
const listed = manifest.ok ? (await manifest.text()).split("\n").map((line) => line.slice(66)) : [];
const paths = [
  "/",
  "/oauth/callback",
  "/g",
  "/manifest.sha256",
  `/${listed.find((path) => path.endsWith(".js")) ?? "assets/missing.js"}`,
  `/${listed.find((path) => path.endsWith(".wasm")) ?? "assets/missing.wasm"}`,
  "/no-such-path",
];

let failed = false;
for (const path of paths) {
  const response = await get(path);
  const problems = Object.entries(expected)
    .filter(([header, value]) => response.headers.get(header) !== value)
    .map(([header]) => `${header} is ${JSON.stringify(response.headers.get(header))}`);
  if (response.status !== 200) problems.unshift(`status ${response.status}`);
  console.log(`${problems.length ? "FAIL" : "ok  "} ${path}${problems.length ? `: ${problems.join("; ")}` : ""}`);
  failed ||= problems.length > 0;
}
if (failed) {
  console.error(`\ncheck-live: ${base} doesn't send the ${name} build's headers. Expected:\n${Object.entries(expected).map(([h, v]) => `  ${h}: ${v}`).join("\n")}`);
  process.exit(1);
}
console.log(`\nEvery path on ${base} sends the ${name} build's ${Object.keys(expected).length} headers.`);
