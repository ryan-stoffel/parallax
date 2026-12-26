// What every response of the hosted client's Worker carries (0108), which files a browser keeps for
// a week, and, for each build that's built and finished, that its `_headers`, `_redirects`, both
// pages' meta CSP, and its manifest agree with it.
// CI's hosted job builds and finishes both before running this.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { HOSTED_BUILDS, hostedCsp } from "../../apps/desktop/src/renderer/hosted/builds.ts";
import { BUILDS, cachedFiles, cacheProblems, distOf, headersFile, headersFor, PAGES, redirectsFile, taggedFiles } from "../builds.mjs";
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

/** Two pages' tags as Vite writes them. Both name the shared script and the stylesheet. */
const PAGE_TAGS = [
  `<script type="module" crossorigin src="/assets/hosted-C2kJjuF8.js" integrity="sha384-a"></script>
   <link rel="modulepreload" crossorigin href="/assets/stored-CEySXk66.js" integrity="sha384-d">
   <link rel="stylesheet" crossorigin href="/assets/renderer-BGuS7mao.css" integrity="sha384-b">
   <a href="/assets/link-C2kJjuF8.js">Not a tag that loads a file</a>`,
  `<script type="module" crossorigin src="/assets/guest-M-WUZw05.js" integrity="sha384-c"></script>
   <link rel="modulepreload" crossorigin href="/assets/stored-CEySXk66.js" integrity="sha384-d">
   <link rel="modulepreload" fetchpriority="low" crossorigin href="/assets/AgentChat-r_YHNYz_.js" integrity="sha384-e">
   <link rel="stylesheet" crossorigin href="/assets/renderer-BGuS7mao.css" integrity="sha384-b">
   <link rel="stylesheet" crossorigin href="/assets/guest-DqBSM7Kf.css" integrity="sha384-f">`,
];
const CACHED = ["/assets/hosted-C2kJjuF8.js", "/assets/renderer-BGuS7mao.css", "/assets/guest-M-WUZw05.js"];

test("a browser keeps each page's own script and the stylesheet every page names, and no preloaded script", () => {
  assert.deepEqual(cachedFiles(PAGE_TAGS), CACHED);
  assert.deepEqual(taggedFiles(PAGE_TAGS[0]), ["/assets/hosted-C2kJjuF8.js", "/assets/stored-CEySXk66.js", "/assets/renderer-BGuS7mao.css"]);
  assert.equal(taggedFiles(PAGE_TAGS[1]).length, 5);
});

test("_headers applies them to every path, and a week's cache to each file a browser keeps", () => {
  for (const name of BUILDS) {
    const [, everyPath, ...rules] = headersFile(name, CACHED).split(/^(?=\/)/m);
    assert.match(everyPath, /^\/\*\n/);
    assert.doesNotMatch(everyPath, /cache-control/i);
    assert.deepEqual(rules, CACHED.map((path) => `${path}\n  Cache-Control: public, max-age=604800, immutable\n`));
    // Cloudflare's limit on a line.
    for (const line of everyPath.split("\n")) assert.ok(line.length <= 2000, line);
  }
});

test("a browser can't keep a missing file, one with no content hash in its name, or over 99 files", () => {
  const unhashed = ["/assets/renderer.css", "/assets/guest-page.js", "/favicon-C2kJjuF8.svg"];
  const built = [...CACHED, ...unhashed].map((path) => path.slice(1));
  assert.deepEqual(cacheProblems(CACHED, built), []);
  assert.deepEqual(cacheProblems(["/assets/gone-C2kJjuF8.js"], built), ["its pages load /assets/gone-C2kJjuF8.js, which it doesn't have"]);
  for (const path of unhashed)
    assert.deepEqual(cacheProblems([path], built), [`its pages load ${path}, which has no content hash in its name`]);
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
    const files = cachedFiles(pages);
    assert.equal(readFileSync(join(dir, "_headers"), "utf8"), headersFile(name, files));
    assert.deepEqual(cacheProblems(files, listFiles(dir)), []);
    assert.equal(readFileSync(join(dir, "_redirects"), "utf8"), redirectsFile());
    for (const [i, html] of pages.entries()) {
      assert.equal(metaCsp(html), headersFor(name)["Content-Security-Policy"], PAGES[i]);
      // The page lists the SHA-384 of every file it names, so of every file a browser keeps for it.
      const named = taggedFiles(html);
      assert.ok(named.length > 0, PAGES[i]);
      assert.equal(html.match(/ integrity="sha384-/g)?.length, named.length, PAGES[i]);
      // Another file that names a kept one could load it on a page that doesn't check its hash.
      for (const path of files.filter((file) => !html.includes(`"${file}"`)))
        for (const file of listFiles(dir).filter((file) => /\.(js|css)$/.test(file)))
          assert.ok(!readFileSync(join(dir, file), "utf8").includes(path.split("/").at(-1)), `${file} names ${path}, which ${PAGES[i]} doesn't`);
    }
    assert.equal(readFileSync(join(dir, MANIFEST), "utf8"), manifestOf(dir));
    assert.deepEqual(limitProblems(dir), []);
  });
}
