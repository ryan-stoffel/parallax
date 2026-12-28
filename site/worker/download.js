// /download and what is under it. counts.js has the site's other code on Cloudflare, and the rest is in
// public/. A download link finds the newest nightly on GitHub that has a file for the system asked
// for, and sends the browser there. It writes no logs, stores nothing about the visitor, and uses the
// request only to pick from the fixed list below and to tell whether to count it (tally.js): no part of it
// goes into a URL.
import { counts } from "./tally.js";

const REPO = "https://github.com/ryan-stoffel/parallax";
export const RELEASES = `${REPO}/releases`;

/** The end of each system's installer's name, as electron-builder writes it (0029, 0030). */
export const FILES = {
  mac: "mac-arm64.dmg",
  windows: "win-x64.exe",
  "windows-arm64": "win-arm64.exe",
  linux: "linux-x86_64.AppImage",
  "linux-arm64": "linux-arm64.AppImage",
};

// A nightly's entry in the releases feed: its link (0030), and when it was last changed. The feed also
// holds each release's notes, which have pull request titles in them, but escaped, so neither these nor
// an entry's own tag can match there.
const NIGHTLY = /<link rel="alternate" type="text\/html" href="https:\/\/github\.com\/ryan-stoffel\/parallax\/releases\/tag\/v(\d{4}\.1\d{4}\.1\d{4}-nightly)"\/>/;
const CHANGED = /<updated>([^<]*)<\/updated>/;
// Apple notarizes a nightly's dmg after it is published, in a few minutes, and nothing on GitHub changes
// when that is done (release.yml's notarize job). Until then macOS may refuse to open it.
const SETTLED = 15 * 60_000;

const FOUND = 300; // seconds an answer is kept
const NONE = 60; // and a lookup that gave none, or failed
const LAST = 86_400; // and the last file found, for when GitHub doesn't answer

/** Which of FILES a browser needs, going by its User-Agent. Nothing for a phone, or if it can't tell. */
export function systemOf(agent) {
  if (/Android|iPhone|iPad|iPod|Mobile|CrOS/.test(agent)) return undefined;
  if (/Macintosh/.test(agent)) return "mac";
  if (/Windows NT/.test(agent)) return "windows";
  if (/Linux (aarch64|arm64)/.test(agent)) return "linux-arm64";
  if (/Linux x86_64/.test(agent)) return "linux";
  return undefined;
}

/** Asks GitHub, and once more if that fails. */
async function asked(get, url, options, all) {
  for (let tries = 2; ; ) {
    const last = --tries === 0;
    try {
      const reply = await get(url, { ...options, signal: AbortSignal.any([all, AbortSignal.timeout(3000)]) });
      if (last || (reply.status < 500 && reply.status !== 429)) return reply;
    } catch (error) {
      if (last || all.aborted) throw error;
    }
  }
}

/**
 * The newest nightly's file for `system`, passing over a nightly that has none, or nothing if none has.
 * For a Mac, one that may not be notarized yet comes after every other. Throws if GitHub doesn't say.
 */
async function newest(system, get, now) {
  const all = AbortSignal.timeout(8000); // for all of it
  const feed = await asked(get, `${RELEASES}.atom`, {}, all);
  if (!feed.ok) throw new Error(`the feed: ${feed.status}`);
  const nightlies = (await feed.text()).split("<entry>").flatMap((entry) => {
    const version = NIGHTLY.exec(entry)?.[1];
    return version ? [{ version, settled: system !== "mac" || now - Date.parse(CHANGED.exec(entry)?.[1]) >= SETTLED }] : [];
  });
  if (!nightlies.length) throw new Error("the feed: no nightly");
  // Newest first: a version is its commit's time, in digits of a fixed width.
  nightlies.sort((a, b) => b.settled - a.settled || (a.version < b.version ? 1 : -1));
  for (const { version } of nightlies) {
    const url = `${RELEASES}/download/v${version}/parallax-${version}-${FILES[system]}`;
    // GitHub answers with a redirect to the file, or 404: a build failed, or isn't done.
    const { status } = await asked(get, url, { method: "HEAD", redirect: "manual" }, all);
    if (status >= 300 && status < 400) return url;
    if (status !== 404) throw new Error(`the file: ${status}`);
  }
  return undefined;
}

/**
 * Where to send someone who wants `system`: its file, or the releases page. Kept for a few minutes. When
 * GitHub doesn't answer, it's the last file found, for up to a day.
 */
async function where(system, { get, cache, wait, now = Date.now }) {
  const key = `https://parallax.codes/download/${system}`;
  const last = `${key}?last`;
  const keep = (at, url, seconds) => wait(cache.put(at, new Response(url, { headers: { "Cache-Control": `max-age=${seconds}` } })));
  const kept = await cache.match(key);
  if (kept) return kept.text();
  let found, url;
  try {
    found = url = await newest(system, get, now());
  } catch {
    url = await (await cache.match(last))?.text();
  }
  url ??= RELEASES;
  keep(key, url, found ? FOUND : NONE);
  if (found) keep(last, found, LAST);
  return url;
}

/** Answers one request. `page` gives a file of public/, `count` adds to a system's total, and the rest is Cloudflare's, or a test's. */
export async function answer(request, { page, ...world }) {
  const path = new URL(request.url).pathname;
  const named = /^\/download\/([a-z0-9-]+)$/.exec(path)?.[1];
  const system = path === "/download" ? systemOf(request.headers.get("User-Agent") ?? "") : named;
  // Any other path, and a phone or an unknown system at /download, which gets the page that lists them.
  if (!system || !Object.hasOwn(FILES, system)) return page(request);
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const url = await where(system, world);
  if (url !== RELEASES && counts(request)) world.count(system); // the releases page isn't a download
  return new Response(null, {
    status: 302,
    headers: {
      Location: url,
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'",
      "Referrer-Policy": "no-referrer",
      "Strict-Transport-Security": "max-age=63072000",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
