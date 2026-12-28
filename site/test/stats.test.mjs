// The page of downloads for Ryan's own computer (scripts/stats.mjs), with made-up rows. `node --test`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "../../relay/scripts/staging-target.mjs";
import { advice, ask, page, serve, totals } from "../scripts/stats.mjs";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const ROWS = [
  { day: "2026-10-01", system: "mac", count: 1000 },
  { day: "2026-11-27", system: "mac", count: 50 },
  { day: "2026-11-28", system: "linux", count: 7 },
  { day: "2026-12-20", system: "windows", count: 5 },
  { day: "2026-12-21", system: "windows", count: 3 },
  { day: "2026-12-27", system: "mac", count: 2 },
];

test("today, 7 days, 30 days, and all time are whole days in UTC, today among them", () => {
  const { all, systems, days, first } = totals(ROWS, NOW);
  assert.deepEqual(all, [2, 5, 17, 1067]);
  assert.deepEqual(Object.fromEntries(systems.map(({ name, spans }) => [name, spans])), {
    macOS: [2, 2, 2, 1052],
    Windows: [0, 3, 8, 8],
    "Windows on Arm": [0, 0, 0, 0],
    Linux: [0, 0, 7, 7],
    "Linux on Arm": [0, 0, 0, 0],
  });
  assert.equal(days.length, 30);
  assert.deepEqual([days[0].date, days[0].count, days[29].date, days[29].count], ["2026-11-28", 7, "2026-12-27", 2]);
  assert.equal(first, "2026-10-01");
  assert.deepEqual(totals([], NOW).all, [0, 0, 0, 0]);
});

test("the page says what the number is, runs no script, and shows a row's text as text", () => {
  const html = page([...ROWS, { day: "2026-12-27", system: "<script>x", count: 1 }], NOW);
  assert.match(html, /not installs or people/);
  assert.match(html, /<dd>1,068<\/dd>/);
  assert.doesNotMatch(html, /<script|<style|\sstyle=|\son[a-z]+=/i);
  assert.match(page([], NOW), /None is counted yet/);
});

test("it answers on 127.0.0.1 alone, to that name alone, and keeps nothing", async (t) => {
  let asked = 0;
  let fails = false;
  const { server, address } = await serve(async () => {
    asked++;
    if (fails) throw new Error("no <login>");
    return ROWS;
  }, () => NOW);
  t.after(() => (server.closeAllConnections(), server.close()));
  const { port, address: at } = server.address();
  assert.equal(at, "127.0.0.1");
  assert.equal(address, `http://127.0.0.1:${port}/`);

  const reply = await fetch(address);
  assert.equal(reply.status, 200);
  assert.equal(reply.headers.get("Cache-Control"), "no-store");
  assert.match(reply.headers.get("Content-Security-Policy"), /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(reply.headers.get("Access-Control-Allow-Origin"), null);
  assert.match(await reply.text(), /1,067/);
  await fetch(address);
  assert.equal(asked, 2, "a reload asks again");

  for (const host of ["evil.example", `evil.example:${port}`, `localhost:${port}`, "127.0.0.1"]) {
    const status = await new Promise((done) => get({ host: "127.0.0.1", port, headers: { Host: host } }, (answer) => (answer.resume(), done(answer.statusCode))));
    assert.equal(status, 421, host);
  }
  assert.equal((await fetch(address, { method: "POST" })).status, 405);
  for (const path of ["package.json", "../wrangler.toml", "constructor", "?x"]) assert.equal((await fetch(address + path)).status, 404, path);
  for (const path of ["site.css", "stats.css", "assets/sora.woff2", "mark.svg", "mark-dark.svg"]) assert.equal((await fetch(address + path)).status, 200, path);
  assert.equal(asked, 2, "and nothing else does");

  fails = true;
  const failed = await fetch(address);
  assert.equal(failed.status, 502);
  assert.match(await failed.text(), /no &#60;login&#62;/);
});

test("the rows come from the database through wrangler, and one without a table has none", async (t) => {
  // wrangler's own D1, in a folder of the test's. It has no login, and nothing here is asked of Cloudflare.
  const folder = mkdtempSync(join(tmpdir(), "stats-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const { CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, ...parent } = childEnv(process.env);
  const env = { ...parent, WRANGLER_SEND_METRICS: "false", WRANGLER_LOG_PATH: join(folder, "logs") };
  const where = ["--local", "--persist-to", join(folder, "d1")];
  assert.deepEqual(await ask(where, env), []);

  const site = fileURLToPath(new URL("..", import.meta.url));
  const sql = "CREATE TABLE downloads (day TEXT, system TEXT, count INTEGER); INSERT INTO downloads VALUES ('2026-12-27', 'mac', 2), ('2026-12-26', 'linux', 1)";
  execFileSync(join(site, "node_modules", ".bin", "wrangler"), ["d1", "execute", "parallax-downloads", ...where, "--env=", "--command", sql], { cwd: site, env, stdio: "pipe" });
  assert.deepEqual(await ask(where, env), [
    { day: "2026-12-26", system: "linux", count: 1 },
    { day: "2026-12-27", system: "mac", count: 2 },
  ]);
});

test("an error says what to do, and never repeats wrangler's words", () => {
  assert.match(advice("Couldn't find DB with name 'parallax-downloads'"), /first deploy/);
  assert.match(advice("In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment variable"), /signed in/);
  assert.match(advice("Authentication error [code: 10000]"), /D1/);
  assert.doesNotMatch(advice("something else: secret-token"), /secret-token/);
});
