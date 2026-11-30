// @ts-check
// `plx web verify` against a fake release and a fake site, which, as the Worker does, answers /g
// with guest.html and a path with no file with index.html.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { verify } from "../src/web.mjs";

const csp = "default-src 'none'; frame-ancestors 'none'";
const page = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${csp.replaceAll("'", "&#39;")}"><script src="/assets/app.js"></script>`;
const guest = page.replace("<script", "<p>guest</p><script");
/** @type {Record<string, string>} */
const built = { "_headers": "/*\n  X: y\n", "_redirects": "/g /guest.html 200\n", "assets/app.js": "console.log(1)", "guest.html": guest, "index.html": page };
const sha = (/** @type {string} */ text) => createHash("sha256").update(text).digest("hex");
const manifest = Object.entries(built).map(([path, text]) => `${sha(text)}  ${path}\n`).join("");

/** A release whose assets `names` have GitHub's digest of `manifest`. @param {string} tag @param {string[]} names */
const release = (tag, names, digest = sha(manifest)) => ({
  tag_name: tag,
  prerelease: false,
  assets: names.map((name) => ({ name, browser_download_url: `https://github.com/dl/${name}`, digest: `sha256:${digest}` })),
});
const ours = release("v2612.10101.10000", ["parallax-web-2612.10101.10000.sha256"]);
const other = release("v2612.10202.10000", ["parallax-web-2612.10202.10000.sha256"], "0".repeat(64));

/** The site as deployed: each file at its path, the manifest, guest.html at /g, and index.html everywhere else. */
const live = { "/index.html": page, "/guest.html": guest, "/g": guest, "/g/": guest, "/assets/app.js": built["assets/app.js"] ?? "", "/manifest.sha256": manifest };

/**
 * Runs verify against a site serving `site` by path, `null` for a 404, with each path's CSP from
 * `headers` or `csp`, and resolves to the exit code and what it printed.
 * @param {Record<string, string | null>} site
 * @param {{ tag?: string, headers?: Record<string, string>, releases?: ReturnType<typeof release>[] }} [options]
 */
async function run(site, { tag, headers = {}, releases = [other, ours] } = {}) {
  const lines = /** @type {string[]} */ ([]);
  const code = await verify(
    { url: "https://app.example", tag },
    {
      release: async (t) => releases.find((r) => r.tag_name === t) ?? assert.fail(`no release ${t}`),
      releases: async () => releases,
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.hostname === "github.com") return new Response(manifest);
        const body = url.pathname in site ? site[url.pathname] : page;
        if (body === null) return new Response("no", { status: 404 });
        const response = new Response(body, { headers: { "content-security-policy": headers[url.pathname] ?? csp } });
        Object.defineProperty(response, "url", { value: url.href });
        return response;
      },
      log: (line) => void lines.push(line),
    },
  );
  return { code, out: lines.join("\n") };
}

test("a site serving exactly the release's files passes, and its manifest names the release", async () => {
  const { code, out } = await run(live);
  assert.equal(code, 0, out);
  assert.match(out, /v2612\.10101\.10000's hosted client: all 9 paths match/);
  assert.equal((await run(live, { tag: "v2612.10101.10000" })).code, 0);
});

test("an extra oauth/callback.html served at the callback fails", async () => {
  const { code, out } = await run({ ...live, "/oauth/callback": "<script>steal(location.search)</script>" });
  assert.equal(code, 1);
  assert.match(out, /\/oauth\/callback isn't the release's page/);
});

test("a site serving an older release than the newest stable says so, as after a rollback", async () => {
  const rolledBack = await run(live);
  assert.equal(rolledBack.code, 0);
  assert.match(rolledBack.out, /is serving v2612\.10101\.10000, older than the newest stable, v2612\.10202\.10000\./);
  const current = await run(live, { releases: [ours] });
  assert.equal(current.code, 0);
  assert.doesNotMatch(current.out, /newest stable/);
});

test("/g serving index.html, or a CSP header unlike guest.html's own, fails", async () => {
  const swapped = await run({ ...live, "/g": page });
  assert.equal(swapped.code, 1);
  assert.match(swapped.out, /\/g isn't the release's page/);
  const weaker = await run(live, { headers: { "/g/": "default-src *" } });
  assert.equal(weaker.code, 1);
  assert.match(weaker.out, /\/g\/ sends the CSP header "default-src \*"/);
});

test("a changed file, a missing one, and a weaker CSP on one path are each reported", async () => {
  const { code, out } = await run({ ...live, "/assets/app.js": "steal()", "/index.html": null }, { tag: "v2612.10101.10000", headers: { "/g": "default-src *" } });
  assert.equal(code, 1);
  assert.match(out, /\/assets\/app\.js differs from the release/);
  assert.match(out, /\/index\.html answers 404/);
  assert.match(out, /\/g sends the CSP header "default-src \*"/);
});

test("a live manifest no release has fails, as does a release without a hosted client", async () => {
  const swapped = await run({ ...live, "/manifest.sha256": "other" });
  assert.equal(swapped.code, 1);
  assert.match(swapped.out, /serves a manifest no recent release has/);
  const bare = await run(live, { tag: "v1", releases: [release("v1", [])] });
  assert.equal(bare.code, 1);
  assert.match(bare.out, /v1 has no hosted client/);
});
