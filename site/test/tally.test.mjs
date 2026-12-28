// What the count of downloads keeps (worker/tally.js), in a real SQLite, which is what D1 runs, and that a
// download goes on without it. `node --test`.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { add } from "../worker/tally.js";

const NOW = Date.parse("2026-12-27T23:59:59Z");
/** D1's calls that the Worker makes, on a SQLite in memory. */
function d1() {
  const sqlite = new DatabaseSync(":memory:");
  const ran = [];
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    run: async () => {
      ran.push([sql, values]);
      try {
        return sqlite.prepare(sql).run(...values);
      } catch (error) {
        throw new Error(`D1_ERROR: ${error.message}: SQLITE_ERROR`);
      }
    },
  });
  return { ran, sqlite, prepare: (sql) => statement(sql), batch: async (all) => { for (const one of all) await one.run(); } };
}
const rows = ({ sqlite }) => sqlite.prepare("SELECT * FROM downloads ORDER BY day, system").all().map((row) => ({ ...row }));

test("one is added to the day's total for the system, in UTC, and the first makes the table", async () => {
  const database = d1();
  for (const [system, now] of [["mac", NOW], ["mac", NOW], ["linux", NOW], ["mac", NOW + 1000]]) await add(database, system, now);
  assert.deepEqual(rows(database), [
    { day: "2026-12-27", system: "linux", count: 1 },
    { day: "2026-12-27", system: "mac", count: 2 },
    { day: "2026-12-28", system: "mac", count: 1 },
  ]);
});

test("the day, the system, and the number are all that is kept", async () => {
  const database = d1();
  await add(database, "windows", NOW);
  assert.deepEqual(database.sqlite.prepare("SELECT name FROM pragma_table_info('downloads')").all().map(({ name }) => name), ["day", "system", "count"]);
  assert.deepEqual(database.sqlite.prepare("SELECT name FROM sqlite_master").all().map(({ name }) => name), ["downloads"]);
  for (const [, values] of database.ran) assert.ok(values.length === 0 || JSON.stringify(values) === '["2026-12-27","windows"]', JSON.stringify(values));
});

test("a database that is missing or fails is left at that, and nothing is counted twice", async () => {
  await add(undefined, "mac", NOW);
  let tries = 0;
  const failing = (error) => {
    const one = { bind: () => one, run: async () => { tries++; throw error; } };
    return { prepare: () => one, batch: async () => { tries++; throw error; } };
  };
  await add(failing(new Error("D1_ERROR: network connection lost")), "mac", NOW);
  assert.equal(tries, 1, "it may have been counted before the answer was lost");
  await add(failing(new Error("no such table: downloads")), "mac", NOW);
  await add({ prepare: () => { throw new Error("the daily limit"); } }, "mac", NOW);
});

test("a download never waits for its count, or fails with it", async (t) => {
  const { default: worker } = await import("../worker/index.js");
  const kept = new Map([["https://parallax.codes/download/linux", "https://github.com/ryan-stoffel/parallax/releases/download/v1/file"]]);
  globalThis.caches = { default: { match: async (key) => kept.has(key) ? new Response(kept.get(key)) : undefined, put: async () => {} } };
  t.after(() => delete globalThis.caches);
  const request = () => new Request("https://parallax.codes/download/linux", { headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0", "CF-Connecting-IP": "203.0.113.7", Referer: "https://example.com/" } });
  const never = { bind: () => never, run: () => new Promise(() => {}) };
  for (const [what, env] of Object.entries({ "no database": {}, "one that never answers": { DOWNLOADS: { prepare: () => never } }, "one that throws": { DOWNLOADS: { prepare: () => { throw new Error("down"); } } } })) {
    const waits = [];
    const reply = await worker.fetch(request(), env, { waitUntil: (work) => waits.push(work) });
    assert.equal(reply.status, 302, what);
    assert.equal(reply.headers.get("Location"), kept.get("https://parallax.codes/download/linux"), what);
    assert.equal(waits.length, 1, what);
    if (what !== "one that never answers") await waits[0]; // it doesn't reject
  }
  const database = d1();
  const waits = [];
  await worker.fetch(request(), { DOWNLOADS: database }, { waitUntil: (work) => waits.push(work) });
  await Promise.all(waits);
  assert.equal(rows(database)[0].count, 1);
  assert.doesNotMatch(JSON.stringify(database.ran), /203\.0|example|Mozilla/);
});
