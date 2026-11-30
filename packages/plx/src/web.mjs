// @ts-check
// `plx web verify`: whether the hosted browser client a site serves is a release's (0108). Each
// release attaches `parallax-web-<version>.sha256`, every file's SHA-256 (web/manifest.mjs). This
// fetches each of those files from the live site, and the pages a browser lands on, which must be
// the release's guest.html at `/g` and its index.html at `/`, the OAuth callback, and a random
// path. It checks that each page's CSP header is its own meta CSP, and every other response's is
// index.html's. It detects a swap after the fact,
// when someone runs it, and doesn't stop one. It sees an added file only at the paths it fetches,
// and a version served only to some visitors can pass a check run from elsewhere.

import { createHash, randomUUID } from "node:crypto";

import { fetchRelease, fetchReleases } from "./releases.mjs";

export const WEB_ORIGIN = "https://app.parallax.codes";

/** Files a build lists that the Worker reads rather than serves. */
const NOT_SERVED = new Set(["_headers", "_redirects"]);

/** Where a browser lands, and the page the Worker answers with there (web/builds.mjs, wrangler.toml). */
const PAGES = { "/": "index.html", "/oauth/callback": "index.html", "/g": "guest.html", "/g/": "guest.html" };

/**
 * @typedef {object} VerifyDeps
 * @property {(tag?: string) => Promise<import("./releases.mjs").Release>} release One release, or the newest stable.
 * @property {() => Promise<import("./releases.mjs").Release[]>} releases The newest releases and the newest stable.
 * @property {typeof fetch} fetch
 * @property {(line: string) => void} log
 */

/** @type {VerifyDeps} */
const realDeps = {
  release: fetchRelease,
  releases: () => fetchReleases(true),
  fetch: (input, init) => fetch(input, init),
  log: (line) => console.log(line),
};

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

/** A release's hosted client manifest asset. @param {import("./releases.mjs").Release} release */
const webAsset = (release) => release.assets.find((a) => /^parallax-web-.+\.sha256$/.test(a.name));

/** The meta CSP of `html`, as the browser reads it. @param {string} html */
const metaCsp = (html) =>
  /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/
    .exec(html)?.[1]
    ?.replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");

/**
 * Checks the site at `url` against release `tag`, or without one the release whose manifest the
 * site serves, among the newest 30 and the newest stable. Resolves to the exit code: 0 when every
 * file and page matches, 1 when anything differs or can't be read.
 * @param {{ url?: string, tag?: string }} options
 * @param {VerifyDeps} [deps]
 */
export async function verify({ url = WEB_ORIGIN, tag }, deps = realDeps) {
  const origin = new URL(url).origin;
  /** @param {string} path */
  const get = (path) => deps.fetch(new URL(path, origin), { signal: AbortSignal.timeout(60_000) });

  /** @type {import("./releases.mjs").Release | undefined} */
  let release;
  /** Says when the site serves something other than the newest stable, such as after a rollback. */
  let note = "";
  if (tag) release = await deps.release(tag);
  else {
    const live = await get("/manifest.sha256");
    if (!live.ok) {
      deps.log(`${origin}/manifest.sha256 answers ${live.status}, so nothing says which release it serves. Name one with --release.`);
      return 1;
    }
    const digest = `sha256:${sha256(await live.arrayBuffer())}`;
    const releases = await deps.releases();
    release = releases.find((r) => webAsset(r)?.digest === digest);
    if (!release) {
      deps.log(`${origin} serves a manifest no recent release has. Name the release it should be with --release.`);
      return 1;
    }
    const stable = releases.find((r) => !r.draft && !r.prerelease);
    if (stable && stable.tag_name !== release.tag_name) {
      const older = release.tag_name.localeCompare(stable.tag_name, "en", { numeric: true }) < 0;
      note = `${origin} is serving ${release.tag_name}, ${older ? "older than" : "not"} the newest stable, ${stable.tag_name}.`;
    }
  }
  const asset = webAsset(release);
  if (!asset) {
    deps.log(`${release.tag_name} has no hosted client.`);
    return 1;
  }
  const download = await deps.fetch(asset.browser_download_url, { signal: AbortSignal.timeout(20_000) });
  if (!download.ok) throw new Error(`GitHub answered ${download.status} for ${asset.name}.`);
  const manifestText = await download.text();
  const digest = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "")?.[1];
  if (digest && digest !== sha256(manifestText)) throw new Error(`${asset.name} doesn't match GitHub's digest of it.`);
  const files = parseManifest(manifestText);
  const index = files.get("index.html");
  if (!index) throw new Error(`${asset.name} lists no index.html.`);

  /** @type {Record<string, string>} */
  const pageFiles = { ...PAGES, [`/${randomUUID()}`]: "index.html" };
  const pages = new Set(Object.keys(pageFiles));
  /** What each path must serve: every listed file, the manifest, and each page's file. */
  /** @type {[string, string][]} */
  const expected = [
    ...[...files].filter(([path]) => !NOT_SERVED.has(path)).map(([path, hash]) => /** @type {[string, string]} */ ([`/${path}`, hash])),
    ["/manifest.sha256", sha256(manifestText)],
    ...Object.entries(pageFiles).map(([page, file]) => /** @type {[string, string]} */ ([page, files.get(file) ?? `${file} isn't in the release`])),
  ];

  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, string | null>} */
  const csp = new Map();
  /** Each page's own meta CSP, by path. @type {Map<string, string | undefined>} */
  const own = new Map();
  /** @param {string} path @param {string} hash */
  const check = async (path, hash) => {
    try {
      const response = await get(path);
      if (new URL(response.url || origin).origin !== origin) return void problems.push(`${path} redirects to another origin`);
      if (!response.ok) return void problems.push(`${path} answers ${response.status}`);
      const body = await response.arrayBuffer();
      csp.set(path, response.headers.get("content-security-policy"));
      if (pages.has(path)) own.set(path, metaCsp(new TextDecoder().decode(body)));
      if (sha256(body) !== hash) problems.push(`${path} ${pages.has(path) ? "isn't the release's page" : "differs from the release"}`);
    } catch (error) {
      problems.push(`${path} couldn't be read: ${error instanceof Error ? error.message : error}`);
    }
  };
  const queue = [...expected];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await check(...next);
    }),
  );

  // _headers isn't served, so each page's CSP header is checked against its own meta CSP, and every
  // other response's against index.html's.
  for (const [path, header] of csp) {
    const policy = own.has(path) ? own.get(path) : own.get("/");
    if (header !== policy) problems.push(`${path} sends the CSP header ${JSON.stringify(header)}, not the page's ${JSON.stringify(policy)}`);
  }

  if (note) deps.log(note);
  if (problems.length) {
    deps.log(`${origin} doesn't serve ${release.tag_name}'s hosted client:`);
    for (const problem of problems.sort()) deps.log(`  ${problem}`);
    return 1;
  }
  deps.log(`${origin} serves ${release.tag_name}'s hosted client: all ${expected.length} paths match, with the page's CSP.`);
  return 0;
}
