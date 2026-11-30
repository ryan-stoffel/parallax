// What every response of the hosted client's Worker carries (0108), and, for each build that's
// built and finished, that its `_headers`, `_redirects`, both pages' meta CSP, and its manifest
// agree with it.
// CI's hosted job builds and finishes both before running this.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { HOSTED_BUILDS, hostedCsp } from "../../apps/desktop/src/renderer/hosted/builds.ts";
import { BUILDS, distOf, headersFile, headersFor, redirectsFile } from "../builds.mjs";
import { limitProblems, MANIFEST, manifestOf } from "../manifest.mjs";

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

test("_headers applies them to every path, within Cloudflare's 2,000 characters a line", () => {
  for (const name of BUILDS) {
    const file = headersFile(name);
    assert.match(file, /^\/\*$/m);
    for (const line of file.split("\n")) assert.ok(line.length <= 2000, line);
  }
});

/** The page's meta CSP, as the browser reads it. @param {string} html */
const metaCsp = (html) =>
  /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1]?.replaceAll("&#39;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&");

for (const name of BUILDS) {
  const dir = distOf(name);
  const finished = existsSync(join(dir, MANIFEST));
  test(`the ${name} build's header CSP is each page's meta CSP, and its manifest is current`, { skip: !finished && `${dir} isn't built and finished` }, () => {
    assert.equal(readFileSync(join(dir, "_headers"), "utf8"), headersFile(name));
    assert.equal(readFileSync(join(dir, "_redirects"), "utf8"), redirectsFile());
    for (const page of ["index.html", "guest.html"])
      assert.equal(metaCsp(readFileSync(join(dir, page), "utf8")), headersFor(name)["Content-Security-Policy"], page);
    assert.equal(readFileSync(join(dir, MANIFEST), "utf8"), manifestOf(dir));
    assert.deepEqual(limitProblems(dir), []);
  });
}
