// What every response of the hosted client's Worker carries (0108), which files a browser keeps for
// a week, and, for each build that's built and finished, that its `_headers`, `_redirects`, both
// pages' meta CSP, and its manifest agree with it.
// CI's hosted job builds and finishes both before running this.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { HOSTED_BUILDS, hostedCsp } from "../../apps/desktop/src/renderer/hosted/builds.ts";
import { BUILDS, cacheProblems, distOf, headersFile, headersFor, PAGES, redirectsFile, taggedFiles } from "../builds.mjs";
import { limitProblems, listFiles, MANIFEST, manifestOf } from "../manifest.mjs";

test("each build's headers are 0108's, with the build's own CSP", () => {
  for (const name of BUILDS) {
    const headers = headersFor(name);
    assert.equal(headers["Content-Security-Policy"], hostedCsp(HOSTED_BUILDS[name]), name);
    assert.match(headers["Content-Security-Policy"], /frame-ancestors 'none'/);
    assert.equal(headers["Strict-Transport-Security"], "max-age=63072000");
    assert.equal(headers["X-Content-Type-Options"], "nosniff");
    assert.equal(headers["Referrer-Policy"], "no-referrer");
    assert.equal(headers["Cross-Origin-Opener-Policy"], "same-origin");
    assert.equal(headers["Cross-Origin-Resource-Policy"], "same-origin");
    for (const feature of ["camera", "microphone", "geolocation", "usb", "payment"])
      assert.match(headers["Permissions-Policy"], new RegExp(`(^|, )${feature}=\\(\\)`));
  }
  assert.doesNotMatch(headersFor("staging")["Content-Security-Policy"], /parallax\.codes/);
});

/** Two pages' tags as Vite writes them, both naming the same stylesheet. */
const TAGS = `
    <script type="module" crossorigin src="/assets/hosted-C2kJjuF8.js" integrity="sha384-a"></script>
    <link rel="stylesheet" crossorigin href="/assets/renderer-BGuS7mao.css" integrity="sha384-b">
    <script type="module" crossorigin src="/assets/guest-M-WUZw05.js" integrity="sha384-c"></script>
    <link rel="stylesheet" crossorigin href="/assets/renderer-BGuS7mao.css" integrity="sha384-b">
    <a href="/assets/link-C2kJjuF8.js">Not a tag that loads a file</a>`;
const TAGGED = ["/assets/hosted-C2kJjuF8.js", "/assets/renderer-BGuS7mao.css", "/assets/guest-M-WUZw05.js"];

test("_headers applies them to every path, and a week's cache to each file the pages name, once", () => {
  assert.deepEqual(taggedFiles(TAGS), TAGGED);
  for (const name of BUILDS) {
    const [, everyPath, ...rules] = headersFile(name, TAGGED).split(/^(?=\/)/m);
    assert.match(everyPath, /^\/\*\n/);
    assert.doesNotMatch(everyPath, /cache-control/i);
    assert.deepEqual(rules, TAGGED.map((path) => `${path}\n  Cache-Control: public, max-age=604800, immutable\n`));
    // Cloudflare's limit on a line.
    for (const line of everyPath.split("\n")) assert.ok(line.length <= 2000, line);
  }
});

test("a build can't cache a missing file, one with no content hash in its name, or over 99 files", () => {
  const built = [...TAGGED, "/assets/renderer.css", "/favicon-C2kJjuF8.svg"].map((path) => path.slice(1));
  assert.deepEqual(cacheProblems(TAGGED, built), []);
  assert.match(cacheProblems(["/assets/gone-C2kJjuF8.js"], built).join(), /^a page names \/assets\/gone-C2kJjuF8\.js, which it doesn't have$/);
  for (const path of ["/assets/renderer.css", "/favicon-C2kJjuF8.svg"])
    assert.deepEqual(cacheProblems([path], built), [`a page names ${path}, which has no content hash in its name`]);
  const many = Array.from({ length: 100 }, (_, i) => `/assets/chunk-${String(i).padStart(8, "0")}.js`);
  const all = many.map((path) => path.slice(1));
  assert.deepEqual(cacheProblems(many.slice(1), all), []);
  assert.match(cacheProblems(many, all).join(), /^_headers would hold 101 rules/);
});

/** The page's meta CSP, as the browser reads it. @param {string} html */
const metaCsp = (html) =>
  /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1]?.replaceAll("&#39;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&");

for (const name of BUILDS) {
  const dir = distOf(name);
  const finished = existsSync(join(dir, MANIFEST));
  test(`the ${name} build's header CSP is each page's meta CSP, and its manifest is current`, { skip: !finished && `${dir} isn't built and finished` }, () => {
    const pages = PAGES.map((page) => readFileSync(join(dir, page), "utf8"));
    const files = taggedFiles(pages.join("\n"));
    assert.equal(readFileSync(join(dir, "_headers"), "utf8"), headersFile(name, files));
    assert.deepEqual(cacheProblems(files, listFiles(dir)), []);
    assert.equal(readFileSync(join(dir, "_redirects"), "utf8"), redirectsFile());
    for (const [i, html] of pages.entries()) {
      assert.equal(metaCsp(html), headersFor(name)["Content-Security-Policy"], PAGES[i]);
      // The page lists the SHA-384 of every file a browser keeps for it.
      const hashes = html.match(/ integrity="sha384-/g) ?? [];
      assert.ok(hashes.length > 0, PAGES[i]);
      assert.equal(taggedFiles(html).length, hashes.length, PAGES[i]);
    }
    assert.equal(readFileSync(join(dir, MANIFEST), "utf8"), manifestOf(dir));
    assert.deepEqual(limitProblems(dir), []);
  });
}
