// What a download link does (worker/), with GitHub's answers made up. `node --test`.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { answer, FILES, RELEASES } from "../worker/download.js";

const site = dirname(dirname(fileURLToPath(import.meta.url)));
const [OLD, NEW] = ["2612.12619.11431-nightly", "2612.12702.12401-nightly"];
const link = (tag) => `<link rel="alternate" type="text/html" href="https://github.com/ryan-stoffel/parallax/releases/tag/${tag}"/>`;
const NOW = Date.parse("2026-12-27T12:00:00Z");
/** The feed's entries, newest first. A tag can come with how many minutes ago it was last changed. */
const feed = (...tags) =>
  `<?xml version="1.0"?><feed><updated>2026-12-27T11:59:00Z</updated>${tags
    .map((tag) => [tag].flat())
    .map(([tag, ago = 600]) => `<entry><updated>${new Date(NOW - ago * 60_000).toISOString()}</updated>${link(tag)}</entry>`)
    .join("")}</feed>`;
const file = (version, system) => `${RELEASES}/download/v${version}/parallax-${version}-${FILES[system]}`;

/** GitHub with `atom` as its feed, and every file but those `missing` names. The first `fails` requests fail. */
function world(atom, { missing = () => false, status = 200, fails = 0, error = 503 } = {}) {
  const [asked, kept] = [[], new Map()];
  return {
    asked,
    kept,
    now: () => NOW,
    set: (next) => ({ atom = atom, missing = missing, fails = 0 } = next),
    page: () => new Response("a page", { status: 404 }),
    wait: () => {},
    counted: [],
    count(system) {
      this.counted.push(system);
    },
    cache: { match: async (key) => kept.get(key)?.clone(), put: async (key, reply) => void kept.set(key, reply) },
    async get(url, { method = "GET" } = {}) {
      asked.push(`${method} ${url}`);
      if (fails-- > 0) {
        if (!error) throw new Error("GitHub is down");
        return new Response(null, { status: error });
      }
      if (url === `${RELEASES}.atom`) return new Response(atom, { status });
      return new Response(null, { status: missing(url) ? 404 : 302 });
    },
  };
}
const ask = (path, github, init) => answer(new Request(`https://parallax.codes${path}`, init), github);
const goes = async (...args) => (await ask(...args)).headers.get("Location");

test("each link goes to the latest nightly's file for its system, and nothing keeps that answer", async () => {
  for (const system of Object.keys(FILES)) {
    const reply = await ask(`/download/${system}`, world(feed(NEW, OLD).replaceAll("/tag/", "/tag/v")));
    assert.equal(reply.status, 302, system);
    assert.equal(reply.headers.get("Location"), file(NEW, system));
    assert.equal(reply.headers.get("Cache-Control"), "no-store");
  }
});

test("the newest is the one with the latest version, whatever the feed's order", async () => {
  assert.equal(await goes("/download/mac", world(feed(`v${OLD}`, `v${NEW}`))), file(NEW, "mac"));
});

test("a nightly without a file for the system is passed over, for that system alone", async () => {
  const github = () => world(feed(`v${NEW}`, `v${OLD}`), { missing: (url) => url === file(NEW, "windows") });
  assert.equal(await goes("/download/windows", github()), file(OLD, "windows"));
  assert.equal(await goes("/download/linux", github()), file(NEW, "linux"));
});

test("only an exact nightly tag counts, and never one from a release's notes", async () => {
  const notes = `<content type="html">${link("v9912.13123.15959-nightly").replaceAll("<", "&lt;").replaceAll('"', "&quot;")}</content>`;
  const others = feed("v2701.10101.10101", "v2701.10101.10101-nightly.1", "v2701.10101.10101-dev", "nightly-20260930-49ef244", "v2701.10101.10101-nightly/../../../evil");
  assert.equal(await goes("/download/mac", world(others + notes + feed(`v${OLD}`))), file(OLD, "mac"));
  const elsewhere = feed(`v${NEW}`).replace("ryan-stoffel/parallax", "someone/else");
  assert.equal(await goes("/download/mac", world(elsewhere)), RELEASES);
});

test("with no nightly to give, it goes to the releases page", async () => {
  for (const [what, github] of Object.entries({
    "a feed that isn't one": world("<html>Unicorn!</html>"),
    "an empty feed": world(""),
    "a refused feed": world(feed(`v${NEW}`), { status: 429 }),
    "GitHub down": world("", { fails: Infinity, error: 0 }),
    "no file anywhere": world(feed(`v${NEW}`, `v${OLD}`), { missing: () => true }),
  })) {
    const reply = await ask("/download/mac", github);
    assert.equal(reply.status, 302, what);
    assert.equal(reply.headers.get("Location"), RELEASES, what);
    assert.equal(github.kept.get("https://parallax.codes/download/mac").headers.get("Cache-Control"), "max-age=60", what);
  }
});

test("GitHub is asked once in five minutes for each system", async () => {
  const github = world(feed(`v${NEW}`));
  for (let i = 0; i < 3; i++) assert.equal(await goes("/download/mac", github), file(NEW, "mac"));
  assert.deepEqual(github.asked, [`GET ${RELEASES}.atom`, `HEAD ${file(NEW, "mac")}`]);
  assert.equal(github.kept.get("https://parallax.codes/download/mac").headers.get("Cache-Control"), "max-age=300");
});

test("a request to GitHub that fails is made once more, and no more than that", async () => {
  for (const error of [0, 429, 500, 503]) {
    const once = world(feed(`v${NEW}`), { fails: 1, error });
    assert.equal(await goes("/download/linux", once), file(NEW, "linux"), `${error}`);
    assert.deepEqual(once.asked, [`GET ${RELEASES}.atom`, `GET ${RELEASES}.atom`, `HEAD ${file(NEW, "linux")}`]);
    const down = world(feed(`v${NEW}`), { fails: Infinity, error });
    assert.equal(await goes("/download/linux", down), RELEASES);
    assert.equal(down.asked.length, 2);
  }
  // The file's too, and a file that isn't there is an answer, not a failure.
  const github = world(feed(`v${NEW}`, `v${OLD}`));
  const { get } = github;
  let first = true;
  github.get = async (url, options) => (options.method === "HEAD" && first ? ((first = false), github.asked.push("failed"), new Response(null, { status: 502 })) : get(url, options));
  assert.equal(await goes("/download/linux", github), file(NEW, "linux"));
  assert.deepEqual(github.asked, [`GET ${RELEASES}.atom`, "failed", `HEAD ${file(NEW, "linux")}`]);
  const passed = world(feed(`v${NEW}`, `v${OLD}`), { missing: (url) => url === file(NEW, "linux") });
  await goes("/download/linux", passed);
  assert.equal(passed.asked.length, 3);
});

test("while GitHub fails, the last file found is still given, and GitHub is asked again in a minute", async () => {
  const key = "https://parallax.codes/download/windows";
  const github = world(feed(`v${OLD}`));
  assert.equal(await goes("/download/windows", github), file(OLD, "windows"));
  assert.equal(github.kept.get(`${key}?last`).headers.get("Cache-Control"), "max-age=86400");
  for (const next of [{ fails: Infinity }, { atom: "<html>Unicorn!</html>" }]) {
    github.kept.delete(key); // its five minutes, or its one, are up
    github.set(next);
    assert.equal(await goes("/download/windows", github), file(OLD, "windows"));
    assert.equal(github.kept.get(key).headers.get("Cache-Control"), "max-age=60");
    assert.equal(await goes("/download/linux", github), RELEASES, "each system has its own");
  }
  github.kept.delete(key);
  github.set({ atom: feed(`v${NEW}`, `v${OLD}`) });
  assert.equal(await goes("/download/windows", github), file(NEW, "windows"));
  // GitHub saying that no nightly has a file is an answer, so the last one isn't used.
  github.kept.delete(key);
  github.set({ missing: () => true });
  assert.equal(await goes("/download/windows", github), RELEASES);
});

test("a Mac gets a nightly once Apple has had 15 minutes to notarize it, unless there's no other", async () => {
  const to = (system, atom, options) => goes(`/download/${system}`, world(atom, options));
  const fresh = feed([`v${NEW}`, 14], [`v${OLD}`, 400]);
  assert.equal(await to("mac", fresh), file(OLD, "mac"));
  assert.equal(await to("mac", feed([`v${NEW}`, 15], [`v${OLD}`, 400])), file(NEW, "mac"));
  for (const system of Object.keys(FILES).filter((name) => name !== "mac")) assert.equal(await to(system, fresh), file(NEW, system), system);
  assert.equal(await to("mac", feed([`v${NEW}`, 1])), file(NEW, "mac"), "the only one");
  assert.equal(await to("mac", fresh, { missing: (url) => url === file(OLD, "mac") }), file(NEW, "mac"), "the only one with a file");
  assert.equal(await to("mac", feed([`v${NEW}`, 1], [`v${OLD}`, 2])), file(NEW, "mac"), "the newer of two");
  // One whose time can't be read counts as new.
  assert.equal(await to("mac", fresh.replace(/(<entry><updated>)[^<]*/, "$1soon")), file(OLD, "mac"));
});

test("/download goes by the browser, and gives a phone or an unknown system the page", async () => {
  const from = (agent) => goes("/download", world(feed(`v${NEW}`)), { headers: { "User-Agent": agent } });
  assert.equal(await from("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15"), file(NEW, "mac"));
  assert.equal(await from("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/150.0.0.0 Safari/537.36"), file(NEW, "windows"));
  assert.equal(await from("Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0"), file(NEW, "linux"));
  assert.equal(await from("Mozilla/5.0 (X11; Linux aarch64) Chrome/150.0.0.0 Safari/537.36"), file(NEW, "linux-arm64"));
  for (const agent of [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Linux; Android 16) Chrome/150.0.0.0 Mobile Safari/537.36",
    "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/150.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux armv7l) Chrome/150.0.0.0 Safari/537.36",
    "curl/8.0",
    "",
  ])
    assert.equal(await from(agent), null, agent);
});

test("no part of a request reaches GitHub, and an unlisted path is a page's", async () => {
  for (const path of ["/download/", "/download/mac/", "/download/Mac", "/download/evil", "/download/constructor", "/download/__proto__", "/download/%6dac", "/download/mac%2f..%2fx", "/download/..%2f..%2fx", "/download//evil.example", "/downloads/mac", "/nope"]) {
    const github = world(feed(`v${NEW}`));
    const reply = await ask(path, github);
    assert.equal(reply.status, 404, path);
    assert.deepEqual(github.asked, [], path);
  }
  const github = world(feed(`v${NEW}`));
  assert.equal(await goes("/download/mac?to=https://evil.example&tag=v1#x", github, { headers: { Host: "evil.example", "X-Forwarded-Host": "evil.example" } }), file(NEW, "mac"));
  assert.deepEqual(github.asked, [`GET ${RELEASES}.atom`, `HEAD ${file(NEW, "mac")}`]);
  const post = await ask("/download/mac", github, { method: "POST", body: "x" });
  assert.equal(post.status, 405);
});

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

test("a browser that is sent to a file adds one to its system's count, and nothing else does", async () => {
  const counted = async (path, { agent = MAC, atom = feed(`v${NEW}`), method = "GET", headers = {}, ...options } = {}) => {
    const github = world(atom, options);
    await ask(path, github, { method, headers: { "User-Agent": agent, ...headers } });
    return github.counted;
  };
  for (const system of Object.keys(FILES)) assert.deepEqual(await counted(`/download/${system}`), [system]);
  assert.deepEqual(await counted("/download"), ["mac"], "by what the browser says");
  assert.deepEqual(await counted("/download/mac?from=mail"), ["mac"]);
  for (const agent of [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0",
    "Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  ])
    assert.deepEqual(await counted("/download/linux", { agent }), ["linux"], agent);

  assert.deepEqual(await counted("/download/mac", { method: "HEAD" }), []);
  assert.deepEqual(await counted("/download/mac", { method: "POST" }), []);
  for (const agent of [
    "",
    "curl/8.9.1",
    "Wget/1.24.5",
    "python-requests/2.32",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/150.0.0.0 Safari/537.36",
  ])
    assert.deepEqual(await counted("/download/mac", { agent }), [], agent);
  for (const headers of [{ "Sec-Purpose": "prefetch" }, { "Sec-Purpose": "prefetch;prerender" }, { Purpose: "prefetch" }, { "X-Moz": "prefetch" }, { "X-Purpose": "preview" }])
    assert.deepEqual(await counted("/download/mac", { headers }), [], JSON.stringify(headers));
  assert.deepEqual(await counted("/download/mac", { atom: "" }), [], "the releases page isn't a file");
  assert.deepEqual(await counted("/download/beos"), []);
  assert.deepEqual(await counted("/download", { agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Mobile/15E148" }), [], "a phone gets the page");
});

test("the script runs for the download links and the counts, keeps no logs, and needs no secret", () => {
  const config = readFileSync(join(site, "wrangler.toml"), "utf8");
  assert.match(config, /^main = "worker\/index\.js"$/m);
  assert.match(config, /^run_worker_first = \["\/download", "\/download\/\*", "\/counts"\]$/m);
  assert.match(config, /^\[observability\]\nenabled = false$/m);
  assert.equal(config.match(/enabled = /g).length, 1);
  // One database, for the counts, and it's production's: an environment takes none from the top level.
  assert.deepEqual(config.match(/^.*d1_databases.*\n.*\n.*$/gm), ['[[d1_databases]]\nbinding = "DOWNLOADS"\ndatabase_name = "parallax-downloads"']);
  assert.ok(config.indexOf("d1_databases") < config.indexOf("[env.staging]"));
  assert.doesNotMatch(config, /^\[vars|kv_namespaces|r2_buckets|durable_objects|analytics_engine|tail_consumers|logpush/m);
  for (const name of readdirSync(join(site, "worker"))) {
    const code = readFileSync(join(site, "worker", name), "utf8");
    assert.doesNotMatch(code, /console\.|Set-Cookie|cf\b\.|CF-Connecting-IP/i, name);
    // The runtime takes any other export of the entry for a handler.
    if (name === "index.js") assert.deepEqual(code.match(/^export .*/gm), ["export default {"]);
  }
  assert.ok(existsSync(join(site, "public/download.html")));
});
