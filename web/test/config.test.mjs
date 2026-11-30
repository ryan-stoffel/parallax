// wrangler.toml's two Workers (0108): production only on app.parallax.codes, staging only on
// workers.dev, each serving its own build, with no `/x` to `x.html` mapping that an added file
// could use to take over a page.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { unstable_readConfig } from "wrangler";

const web = dirname(dirname(fileURLToPath(import.meta.url)));
const config = join(web, "wrangler.toml");
const read = (env) => unstable_readConfig({ config, env });

test("production is parallax-web on app.parallax.codes alone, serving dist", () => {
  const production = read(undefined);
  assert.equal(production.name, "parallax-web");
  assert.deepEqual(JSON.parse(JSON.stringify(production.routes)), [{ pattern: "app.parallax.codes", custom_domain: true }]);
  assert.equal(production.workers_dev, false);
  assert.equal(production.preview_urls, false);
  assert.equal(production.main, undefined);
  assert.equal(production.assets?.directory, "./dist");
  assert.equal(production.assets?.not_found_handling, "single-page-application");
  assert.equal(production.assets?.html_handling, "none");
});

test("staging is parallax-web-staging on workers.dev with no route, serving dist-staging", () => {
  const staging = read("staging");
  assert.equal(staging.name, "parallax-web-staging");
  assert.equal(staging.workers_dev, true);
  assert.deepEqual([staging.route, ...(staging.routes ?? [])].filter(Boolean), []);
  assert.equal(staging.assets?.directory, "./dist-staging");
  assert.equal(staging.assets?.not_found_handling, "single-page-application");
  assert.equal(staging.assets?.html_handling, "none");
});
