// The Worker itself (worker/index.js): each address reaches its own code. `node --test`.
import assert from "node:assert/strict";
import { test } from "node:test";

test("/counts reaches the counts, /download the downloads, and anything else the files", async (t) => {
  const { default: worker } = await import("../worker/index.js");
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(String(url));
    return String(url).startsWith("https://api.github.com/repos/ryan-stoffel/parallax") && !/releases/.test(url) ? Response.json({ stargazers_count: 4, forks_count: 1 }) : new Response("", { status: 503 });
  });
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  t.after(() => delete globalThis.caches);
  const waits = [];
  const get = (path, agent = "") => worker.fetch(new Request(`https://parallax.codes${path}`, { headers: { "User-Agent": agent } }), { ASSETS: { fetch: async ({ url }) => new Response(`file ${new URL(url ?? path, "https://parallax.codes").pathname}`) } }, { waitUntil: (work) => waits.push(work) });

  const counts = await get("/counts?again");
  assert.deepEqual(await counts.json(), { stars: 4, forks: 1 });
  assert.deepEqual(asked.splice(0), ["https://api.github.com/repos/ryan-stoffel/parallax"]);

  // GitHub doesn't answer about releases here, so a download goes to the page that lists them.
  const download = await get("/download/linux");
  assert.equal(download.status, 302);
  assert.match(download.headers.get("Location"), /^https:\/\/github\.com\/ryan-stoffel\/parallax\/releases/);
  assert.ok(asked.length && asked.every((url) => /releases/.test(url)), asked.join(" "));

  for (const path of ["/download", "/countless", "/privacy"]) assert.match(await (await get(path, "an unknown system")).text(), /^file \//, path);
  await Promise.all(waits);
});

test("a file that is gone is answered with the site's 404 page, which no browser keeps", async (t) => {
  const { default: worker } = await import("../worker/index.js");
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  t.after(() => delete globalThis.caches);
  // public/_headers gives the year to every answer in /assets, whatever it is.
  const kept = { "Cache-Control": "public, max-age=31536000, immutable", ETag: '"1"', "Content-Security-Policy": "default-src 'none'" };
  const ASSETS = { fetch: async ({ url }) => {
    const { pathname } = new URL(url);
    if (pathname === "/404") return new Response("Page not found", { headers: { ...kept, "Cache-Control": "public, max-age=0, must-revalidate" } });
    return pathname === "/assets/here.js" ? new Response("here", { headers: kept }) : new Response(null, { status: 404, headers: kept });
  } };
  const get = (path, method = "GET") => worker.fetch(new Request(`https://parallax.codes${path}`, { method }), { ASSETS }, { waitUntil() {} });
  for (const path of ["/assets/gone.1a2b3c4d.js", "/assets/models/keys.1a2b3c4d.bin", "/nowhere"]) {
    const reply = await get(path);
    assert.deepEqual([reply.status, reply.headers.get("Cache-Control"), reply.headers.get("ETag")], [404, "no-store", null], path);
    assert.equal(reply.headers.get("Content-Security-Policy"), "default-src 'none'");
    assert.equal(await reply.text(), "Page not found");
  }
  assert.equal(await (await get("/nowhere", "HEAD")).text(), "");
  const here = await get("/assets/here.js");
  assert.deepEqual([here.status, here.headers.get("Cache-Control")], [200, kept["Cache-Control"]]);
});
