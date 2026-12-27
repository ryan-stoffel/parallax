// The site's only code on Cloudflare: /download and what is under it. Everything else is a file in
// public/. A download link finds the newest nightly on GitHub that has a file for the system asked
// for, and sends the browser there. It writes no logs, stores nothing about the visitor, and uses the
// request only to pick from the fixed list below: no part of it goes into a URL.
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

// A nightly's link in the releases feed (0030). The feed also holds each release's notes, which have
// pull request titles in them, but escaped, so this can't match there.
const NIGHTLY = /<link rel="alternate" type="text\/html" href="https:\/\/github\.com\/ryan-stoffel\/parallax\/releases\/tag\/v(\d{4}\.1\d{4}\.1\d{4}-nightly)"\/>/g;
const FOUND = 300; // seconds an answer is kept
const NONE = 60; // and the lack of one

/** Which of FILES a browser needs, going by its User-Agent. Nothing for a phone, or if it can't tell. */
export function systemOf(agent) {
  if (/Android|iPhone|iPad|iPod|Mobile|CrOS/.test(agent)) return undefined;
  if (/Macintosh/.test(agent)) return "mac";
  if (/Windows NT/.test(agent)) return "windows";
  if (/Linux (aarch64|arm64)/.test(agent)) return "linux-arm64";
  if (/Linux x86_64/.test(agent)) return "linux";
  return undefined;
}

/** The newest nightly's file for `system`, passing over a nightly that has none. */
async function newest(system, get) {
  const signal = AbortSignal.timeout(8000); // for all of it
  const feed = await get(`${RELEASES}.atom`, { signal });
  if (!feed.ok) return undefined;
  // Newest first: a version is its commit's time, in digits of a fixed width.
  const versions = [...new Set(Array.from((await feed.text()).matchAll(NIGHTLY), ([, version]) => version))].sort().reverse();
  for (const version of versions) {
    const url = `${RELEASES}/download/v${version}/parallax-${version}-${FILES[system]}`;
    // GitHub answers with a redirect to the file, or 404: a build failed, or isn't done.
    const { status } = await get(url, { method: "HEAD", redirect: "manual", signal });
    if (status >= 300 && status < 400) return url;
    if (status !== 404) return undefined;
  }
  return undefined;
}

/** Where to send someone who wants `system`: its file, or the releases page. Kept for a few minutes. */
async function where(system, { get, cache, wait }) {
  const key = `https://parallax.codes/download/${system}`;
  const kept = await cache.match(key);
  if (kept) return kept.text();
  const found = await newest(system, get).catch(() => undefined);
  const url = found ?? RELEASES;
  wait(cache.put(key, new Response(url, { headers: { "Cache-Control": `max-age=${found ? FOUND : NONE}` } })));
  return url;
}

/** Answers one request. `page` gives a file of public/, and the rest is Cloudflare's, or a test's. */
export async function answer(request, { page, ...world }) {
  const path = new URL(request.url).pathname;
  const named = /^\/download\/([a-z0-9-]+)$/.exec(path)?.[1];
  const system = path === "/download" ? systemOf(request.headers.get("User-Agent") ?? "") : named;
  // Any other path, and a phone or an unknown system at /download, which gets the page that lists them.
  if (!system || !Object.hasOwn(FILES, system)) return page(request);
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  return new Response(null, {
    status: 302,
    headers: {
      Location: await where(system, world),
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'",
      "Referrer-Policy": "no-referrer",
      "Strict-Transport-Security": "max-age=63072000",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
