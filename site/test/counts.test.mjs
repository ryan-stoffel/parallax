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
  let now = 0;
  return {
    asked,
    kept,
    set: (next) => Object.assign(answers, next),
    pass: (seconds) => (now += seconds),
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
}
async function ask(github, init, path = "/counts") {
  const reply = await answerCounts(new Request(`https://parallax.codes${path}`, init), github);
  await Promise.all(github.waits);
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
  let answer;
  const get = () => new Promise((done) => (answer = () => done(new Response(json(5, 1)))));
  const reply = await answerCounts(new Request("https://parallax.codes/counts"), { ...github, get });
  assert.deepEqual(await reply.json(), { stars: 4, forks: 1 });
  answer();
  for (let seen = -1; seen !== github.waits.length; ) {
    seen = github.waits.length; // what is waited for can add more
    await Promise.all(github.waits);
  }
  assert.deepEqual(await said(github), { stars: 5, forks: 1 });
  assert.deepEqual(sites(github), ["api"], "and GitHub isn't asked again for it");
});

test("with none ever known it says nothing, and makes nothing up", async () => {
  for (const page of [503, 404, "<html>Unicorn!</html>", inPage("", 1), inPage(4, "null"), new Error("down")]) {
    const github = world({ api: 403, page });
    const reply = await ask(github);
    assert.equal(reply.status, 204);
    assert.equal(await reply.text(), "");
    assert.equal(reply.headers.get("Cache-Control"), "no-store");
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
  assert.doesNotMatch(JSON.stringify([github.asked, [...github.kept]]), /visitor|203\.0/);
  for (const [, options] of github.asked) assert.equal(options.headers["User-Agent"], "parallax.codes");
});

test("it only reads, and only this site's pages can use it", async () => {
  const github = world({ api: json(4, 1) });
  const reply = await ask(github, { method: "HEAD" });
  assert.deepEqual([reply.status, await reply.text()], [200, ""]);
  assert.equal(reply.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(reply.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(reply.headers.get("Set-Cookie"), null);
  assert.equal((await ask(github, { method: "POST" })).status, 405);
});
