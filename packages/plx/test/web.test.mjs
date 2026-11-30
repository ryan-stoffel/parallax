// @ts-check
// `plx web verify` against a fake release and a fake site.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { verify } from "../src/web.mjs";

const csp = "default-src 'none'; frame-ancestors 'none'";
const page = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${csp.replaceAll("'", "&#39;")}"><script src="/assets/app.js"></script>`;
/** @type {Record<string, string>} */
const built = { "_headers": "/*\n  X: y\n", "assets/app.js": "console.log(1)", "index.html": page };
const sha = (/** @type {string} */ text) => createHash("sha256").update(text).digest("hex");
const manifest = Object.entries(built).map(([path, text]) => `${sha(text)}  ${path}\n`).join("");

const release = {
  tag_name: "v2612.10101.10000",
  prerelease: false,
  assets: [{ name: "parallax-web-2612.10101.10000.sha256", browser_download_url: "https://github.com/dl/web.sha256", digest: `sha256:${sha(manifest)}` }],
};

/**
 * Runs verify against a site serving `site` by path, with `header` as its CSP, and resolves to
 * the exit code and what it printed.
 * @param {Record<string, string>} site
 * @param {string} [header]
 * @param {string} [tag]
 */
async function run(site, header = csp, tag) {
  const lines = /** @type {string[]} */ ([]);
  /** @type {string | undefined} */
  let asked = "none";
  const code = await verify(
    { url: "https://app.example", tag },
    {
      release: async (t) => ((asked = t), release),
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.href === "https://github.com/dl/web.sha256") return new Response(manifest);
        const body = site[url.pathname];
        if (body === undefined) return new Response("no", { status: 404 });
        const response = new Response(body, { headers: { "content-security-policy": header } });
        Object.defineProperty(response, "url", { value: url.href });
        return response;
      },
      log: (line) => void lines.push(line),
    },
  );
  return { code, out: lines.join("\n"), asked };
}

const live = { "/": page, "/assets/app.js": built["assets/app.js"] ?? "", "/manifest.sha256": manifest };

test("a site serving exactly the release's files passes, without fetching _headers", async () => {
  const { code, out, asked } = await run(live);
  assert.equal(code, 0, out);
  assert.match(out, /all 3 files match/);
  assert.equal(asked, undefined);
  assert.equal((await run(live, csp, "v2612.10101.10000")).asked, "v2612.10101.10000");
});

test("a changed file, a missing one, and a CSP header unlike the page's are each reported", async () => {
  const { "/manifest.sha256": _, ...withoutManifest } = live;
  const { code, out } = await run({ ...withoutManifest, "/assets/app.js": "steal()" }, "default-src *");
  assert.equal(code, 1);
  assert.match(out, /\/assets\/app\.js differs from the release/);
  assert.match(out, /\/manifest\.sha256 answers 404/);
  assert.match(out, /sends the CSP header "default-src \*"/);
});

test("a release without a hosted client fails", async () => {
  const assets = release.assets;
  release.assets = [];
  try {
    const { code, out } = await run(live);
    assert.equal(code, 1);
    assert.match(out, /has no hosted client/);
  } finally {
    release.assets = assets;
  }
});
