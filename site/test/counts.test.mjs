// What /counts does (worker/counts.js), with GitHub's answers made up. `node --test`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerCounts } from "../worker/counts.js";

const [API, PAGE] = ["https://api.github.com/repos/ryan-stoffel/parallax", "https://github.com/ryan-stoffel/parallax"];
const inPage = (stars, forks) => `<html>…"showInsights":true,"stargazerCount":${stars},"watcherCount":0,"forksCount":${forks},"stargazersPath":"/ryan-stoffel/parallax/stargazers"…</html>`;
const json = (stars, forks) => JSON.stringify({ full_name: "ryan-stoffel/parallax", stargazers_count: stars, forks_count: forks, subscribers_count: 7 });

/** GitHub, which answers with `api` and `page`: text, a status, or an error. Kept answers go when `pass` says so. */
function world(answers) {
  const [asked, kept, waits] = [[], new Map(), []];
  let now = 1000;
  const github = {
    asked,
    shared: {},
    now: () => now * 1000,
    kept,
    set: (next) => Object.assign(answers, next),
    pass: (seconds) => (now += seconds),
    /** Another copy of the script in the same data center: the same cache, and nothing else in common. */
    copy(more) {
      const own = [];
      return { ...github, shared: {}, waits: own, wait: (work) => own.push(work), ...more };
    },
    waits,
    wait: (work) => waits.push(work),
    cache: {
      match: async (key) => (kept.get(key)?.until > now ? new Response(kept.get(key).text) : undefined),
      async put(key, reply) {
        const age = Number(/max-age=(\d+)/.exec(reply.headers.get("Cache-Control"))[1]);
        kept.set(key, { until: now + age, text: await reply.text() });
      },
    },
    async get(url, options) {
      asked.push([url, options]);
      const reply = url === API ? answers.api : url === PAGE ? answers.page : assert.fail(url);
      if (reply instanceof Error) throw reply;
      return typeof reply === "number" ? new Response("no", { status: reply }) : new Response(reply);
    },
  };
  return github;
}
const request = () => new Request("https://parallax.codes/counts");
/** A `get` that GitHub answers only when told to. */
function held() {
  const open = [];
  const get = (url) => new Promise((done) => open.push([url, (reply) => done(typeof reply === "number" ? new Response("", { status: reply }) : new Response(reply))]));
  return { open, get };
}
/** Until everything the script left running is done. What it waits for can add more. */
async function settle({ waits }) {
  for (let seen = -1; seen !== waits.length; ) {
    seen = waits.length;
    await Promise.all(waits);
  }
}
const until = async (ready) => {
  for (let i = 0; i < 200 && !ready(); i++) await new Promise((done) => setTimeout(done, 5));
  assert.ok(ready());
};
async function ask(github, init, path = "/counts") {
  const reply = await answerCounts(new Request(`https://parallax.codes${path}`, init), github);
  await settle(github);
  return reply;
}
const said = async (github) => {
  const reply = await ask(github);
  return reply.status === 200 ? reply.json() : reply.status;
};
const sites = (github) => github.asked.map(([url]) => (url === API ? "api" : "page"));

test("the counts are the API's, and GitHub is asked once for everyone who comes in two minutes", async () => {
  const github = world({ api: json(4, 1), page: inPage(9, 9) });
  for (let i = 0; i < 5; i++) assert.deepEqual(await said(github), { stars: 4, forks: 1 });
  assert.deepEqual(sites(github), ["api"]);
  github.set({ api: json(5, 1) });
  github.pass(121);
  assert.deepEqual(await said(github), { stars: 5, forks: 1 });
});

test("when the API refuses, the counts come from the repository's page, and the API is left alone for a while", async () => {
  for (const refusal of [403, 429, 500, new Error("reset"), "<html>", json(-1, 1), json("4", 1), json(null, 1), "{}"]) {
    const github = world({ api: refusal, page: inPage(12345, 678) });
    assert.deepEqual(await said(github), { stars: 12345, forks: 678 });
    github.pass(121);
    await said(github);
    assert.deepEqual(sites(github), ["api", "page", "page"]);
    github.pass(1800);
    await said(github);
    assert.equal(sites(github)[3], "api", "it's asked again later");
  }
});

test("when GitHub gives none, the last counts stand in, and GitHub is asked again in a minute", async () => {
  const github = world({ api: json(4, 1), page: 503 });
  await said(github);
  github.set({ api: 403, page: new Error("down") });
  github.pass(121);
  for (let i = 0; i < 3; i++) assert.deepEqual(await said(github), { stars: 4, forks: 1 });
  assert.deepEqual(sites(github), ["api", "api", "page"]);
  github.pass(61);
  github.set({ page: inPage(5, 1) });
  assert.deepEqual(await said(github), { stars: 5, forks: 1 });
});

test("when GitHub is slow, the last counts are sent meanwhile, and its answer is kept for the next one who asks", async () => {
  const github = world({ api: json(4, 1) });
  await said(github);
  github.pass(121);
  const { open, get } = held();
  const reply = await answerCounts(request(), { ...github, get });
  assert.deepEqual(await reply.json(), { stars: 4, forks: 1 });
  open[0][1](json(5, 1));
  await settle(github);
  assert.deepEqual(await said(github), { stars: 5, forks: 1 });
  assert.deepEqual(sites(github), ["api"], "and GitHub isn't asked again for it");
});

test("requests that come at once share one question to GitHub", async () => {
  const github = world({});
  const many = () => Promise.all(Array.from({ length: 50 }, async () => (await answerCounts(request(), { ...github, get })).json()));
  const { open, get } = held();
  for (const stars of [4, 5]) {
    const all = many();
    await until(() => open.length);
    open.pop()[1](json(stars, 1));
    assert.deepEqual(new Set((await all).map((counts) => counts.stars)), new Set([stars]), "with nothing known, and when the counts are old");
    await settle(github);
    assert.equal(open.length, 0, "one question");
    github.pass(121);
  }
});

test("a question that never ends doesn't stop the next one", async () => {
  const github = world({ api: json(5, 1) });
  github.shared.asking = github.now() + 7000; // whose request was cut off
  github.pass(8);
  assert.deepEqual(await said(github), { stars: 5, forks: 1 });
});

test("a late failure replaces no newer answer, and nobody gets none while counts are known", async () => {
  const github = world({ api: json(4, 1) });
  await said(github);
  github.pass(121);
  const { open, get } = held();
  const slow = github.copy({ get });
  const first = answerCounts(request(), slow);
  await until(() => open.length);
  // Another copy of the script doesn't ask too. It has the last counts.
  assert.deepEqual(await said(github.copy()), { stars: 4, forks: 1 });
  assert.deepEqual(sites(github), ["api"]);
  // Once it may ask, it gets newer ones, and then the first question fails.
  github.pass(7);
  github.set({ api: json(5, 1) });
  assert.deepEqual(await said(github.copy()), { stars: 5, forks: 1 });
  open[0][1](500);
  await until(() => open.length === 2);
  open[1][1](503);
  assert.equal((await first).status, 200);
  await settle(slow);
  for (const copy of [github, slow, github.copy()]) assert.deepEqual(await said(copy), { stars: 5, forks: 1 });
  github.pass(121);
  github.set({ api: 500, page: 503 });
  for (const copy of [github, slow, github.copy()]) assert.deepEqual(await said(copy), { stars: 5, forks: 1 });
});

test("GitHub has 2.5 seconds for the API and 6 in all, and then the counts do without", async (t) => {
  // The clock runs 50 times as fast, and GitHub never answers.
  const { timeout } = AbortSignal;
  const given = [];
  t.mock.method(AbortSignal, "timeout", (ms) => (given.push(ms), timeout.call(AbortSignal, ms / 50)));
  const never = (url, { signal }) => new Promise((_, fail) => signal.addEventListener("abort", () => fail(signal.reason)));
  const github = world({ page: inPage(5, 1) });
  // The page is asked when the API runs out of time.
  const page = await answerCounts(request(), { ...github, get: (url, options) => (url === API ? never(url, options) : github.get(url, options)) });
  assert.deepEqual(await page.json(), { stars: 5, forks: 1 });
  assert.deepEqual(given, [6000, 2500]);
  await settle(github);
  // Neither answers: with counts it sends those, and with none it says so.
  github.pass(1801);
  assert.deepEqual(await (await answerCounts(request(), { ...github, get: never })).json(), { stars: 5, forks: 1 });
  const nothing = world({});
  assert.equal((await answerCounts(request(), { ...nothing, get: never })).status, 204);
  await Promise.all([settle(github), settle(nothing)]);
  assert.equal(nothing.shared.asking, 0, "and the question is over");
});

test("with none ever known it says nothing, and makes nothing up", async () => {
  for (const page of [503, 404, "<html>Unicorn!</html>", inPage("", 1), inPage(4, "null"), new Error("down")]) {
    const github = world({ api: 403, page });
    const reply = await ask(github);
    assert.equal(reply.status, 204);
    assert.equal(await reply.text(), "");
    assert.equal(reply.headers.get("Cache-Control"), "max-age=60");
    assert.equal((await ask(github)).status, 204);
    assert.equal(github.asked.length, 2, "and GitHub isn't asked again at once");
  }
});

test("zero is a count", async () => {
  assert.deepEqual(await said(world({ api: json(0, 0) })), { stars: 0, forks: 0 });
});

test("nothing of a visitor's request reaches GitHub or what is kept", async () => {
  const github = world({ api: 403, page: inPage(4, 1) });
  const headers = { "User-Agent": "visitor-agent", Cookie: "visitor=1", Authorization: "visitor", "CF-Connecting-IP": "203.0.113.9", "Accept-Language": "visitor", Referer: "https://visitor.example" };
  await ask(github, { headers }, "/counts?visitor=203.0.113.9");
  await ask(github, { headers }, "/counts?another=visitor");
  assert.equal(github.asked.length, 2, "another query gets the same answer");
  assert.doesNotMatch(JSON.stringify([github.asked, [...github.kept], github.shared]), /visitor|203\.0/);
  for (const [, options] of github.asked) assert.equal(options.headers["User-Agent"], "parallax.codes");
});

test("it only reads, and only this site's pages can use it", async () => {
  const github = world({ api: json(4, 1) });
  const reply = await ask(github, { method: "HEAD" });
  assert.deepEqual([reply.status, await reply.text()], [200, ""]);
  assert.equal(reply.headers.get("Cache-Control"), "max-age=120", "a browser uses it again on the next pages");
  assert.equal(reply.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(reply.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(reply.headers.get("Set-Cookie"), null);
  assert.equal((await ask(github, { method: "POST" })).status, 405);
});
