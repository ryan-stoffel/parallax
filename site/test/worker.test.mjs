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
