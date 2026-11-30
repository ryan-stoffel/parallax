// @ts-check
// `plx web verify`: whether the hosted browser client a site serves is exactly a release's (0108).
// Each release attaches `parallax-web-<version>.sha256`, every file's SHA-256 (web/manifest.mjs).
// This fetches each of those files from the live site and compares. It detects a swap after the
// fact, when someone runs it, and doesn't stop one, and a version served only to some visitors can
// pass a check run from elsewhere.

import { createHash } from "node:crypto";

import { fetchRelease } from "./releases.mjs";

export const WEB_ORIGIN = "https://app.parallax.codes";

/** Files a build lists that the Worker reads rather than serves. */
const NOT_SERVED = new Set(["_headers"]);

/**
 * @typedef {object} VerifyDeps
 * @property {(tag?: string) => Promise<import("./releases.mjs").Release>} release
 * @property {typeof fetch} fetch
 * @property {(line: string) => void} log
 */

/** @type {VerifyDeps} */
const realDeps = { release: fetchRelease, fetch: (input, init) => fetch(input, init), log: (line) => console.log(line) };

/** The hex SHA-256 of `bytes`. @param {ArrayBuffer | string} bytes */
const sha256 = (bytes) => createHash("sha256").update(typeof bytes === "string" ? bytes : new Uint8Array(bytes)).digest("hex");

/** `<sha256>  <path>` lines, by path. @param {string} text */
export function parseManifest(text) {
  /** @type {Map<string, string>} */
  const files = new Map();
  for (const line of text.split("\n")) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trimEnd());
    if (match?.[1] && match[2]) files.set(match[2], match[1]);
  }
  return files;
}

/** Where the site serves `path`: index.html at its folder, everything else as itself. @param {string} path */
const servedAt = (path) => `/${path.replace(/(^|\/)index\.html$/, "$1")}`;

/**
 * Checks the site at `url` against release `tag`, or the newest stable, and resolves to the exit
 * code: 0 when every file matches, 1 when anything differs or can't be read.
 * @param {{ url?: string, tag?: string }} options
 * @param {VerifyDeps} [deps]
 */
export async function verify({ url = WEB_ORIGIN, tag }, deps = realDeps) {
  const origin = new URL(url).origin;
  const release = await deps.release(tag);
  const version = release.tag_name.replace(/^v/, "");
  const name = `parallax-web-${version}.sha256`;
  const asset = release.assets.find((a) => a.name === name);
  if (!asset) {
    deps.log(`${release.tag_name} has no hosted client (${name}).`);
    return 1;
  }
  const download = await deps.fetch(asset.browser_download_url, { signal: AbortSignal.timeout(20_000) });
  if (!download.ok) throw new Error(`GitHub answered ${download.status} for ${name}.`);
  const manifestText = await download.text();
  const digest = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "")?.[1];
  if (digest && digest !== sha256(manifestText)) throw new Error(`${name} doesn't match GitHub's digest of it.`);
  const files = parseManifest(manifestText);

  /** @type {string[]} */
  const problems = [];
  /** @type {string | undefined} */
  let page;
  /** @type {string | null} */
  let pageCsp = null;
  /** @param {string} path @param {string | undefined} expected */
  const check = async (path, expected) => {
    const at = servedAt(path);
    try {
      const response = await deps.fetch(new URL(at, origin), { signal: AbortSignal.timeout(60_000) });
      if (new URL(response.url || origin).origin !== origin) return void problems.push(`${at} redirects to another origin`);
      if (!response.ok) return void problems.push(`${at} answers ${response.status}`);
      const body = await response.arrayBuffer();
      if (path === "index.html") {
        page = new TextDecoder().decode(body);
        pageCsp = response.headers.get("content-security-policy");
      }
      if (sha256(body) !== expected) problems.push(`${at} differs from the release`);
    } catch (error) {
      problems.push(`${at} couldn't be read: ${error instanceof Error ? error.message : error}`);
    }
  };

  // The live manifest first, then every file it should list, eight at a time.
  await check("manifest.sha256", sha256(manifestText));
  const queue = [...files].filter(([path]) => !NOT_SERVED.has(path));
  const served = queue.length + 1;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await check(...next);
    }),
  );

  // _headers isn't served, but the CSP header it sets should be the page's own.
  const metaCsp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(page ?? "")?.[1]
    ?.replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
  if (page !== undefined && metaCsp !== pageCsp) problems.push(`/ sends the CSP header ${JSON.stringify(pageCsp)}, not its page's ${JSON.stringify(metaCsp)}`);

  if (problems.length) {
    deps.log(`${origin} doesn't serve ${release.tag_name}'s hosted client:`);
    for (const problem of problems.sort()) deps.log(`  ${problem}`);
    return 1;
  }
  deps.log(`${origin} serves ${release.tag_name}'s hosted client: all ${served} files match.`);
  return 0;
}
