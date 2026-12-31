// @ts-check
// What `plx connect status` and `plx connect trace` read of this computer's tries (PLX-1996).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { attemptLines, lastAttempts, trace } from "../src/attempts.mjs";

const FIRST = "0123456789abcdef";
const SECOND = "fedcba9876543210";

/** A data folder with `files`, by path. @param {Record<string, string[]>} files */
function dataDir(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "plx-attempts-"));
  for (const [name, lines] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), lines.map((line) => `${line}\n`).join(""));
  }
  return dir;
}

/** plxd's line for a try, `at` seconds into a minute. @param {string} trace @param {number} at @param {object} rest */
const line = (trace, at, rest) => JSON.stringify({ at: `2026-12-31T07:32:${String(at).padStart(2, "0")}.123456Z`, trace, does: "connect", name: "mini", ok: false, ms: 80, routes: [], ...rest });

const offline = { stage: "stream", reason: "offline" };
const routes = [
  { route: "lan", stages: [["pinned_tls_start", 3]], stage: "key", reason: "wrongKey" },
  { route: "relay", stages: [["relay_route_start", 0], ["outer_tls_ready", 41]], ...offline },
];

/** Runs `trace` and resolves to its exit code and what it printed. @param {string} id @param {string} dir */
async function traced(id, dir) {
  const { log, error } = console;
  const out = /** @type {string[]} */ ([]);
  console.log = console.error = (/** @type {string} */ text) => void out.push(text);
  try {
    return { code: await trace(id, dir), out: out.join("\n") };
  } finally {
    Object.assign(console, { log, error });
  }
}

test("the last try at each computer is the one that started last, in the older part when that's all there is", () => {
  const dir = dataDir({
    // The first was still trying a route when the second got through, so it's written after it.
    "logs/connect/mini-id.log": [line(SECOND, 5, { ok: true, over: "relay" }), line(FIRST, 1, offline), '{"at":"2026-'],
    "logs/connect/studio-id.log.1": [line(FIRST, 9, { name: "stu\u001b[2Jdio\u202e", ...offline, reason: "someday" })],
    "logs/connect/notes.txt": ["not a log"],
  });
  const attempts = lastAttempts(dir);
  assert.deepEqual(attempts.map(({ computer, trace, ok, over }) => ({ computer, trace, ok, over })), [
    { computer: "studio-id", trace: FIRST, ok: false, over: null },
    { computer: "mini-id", trace: SECOND, ok: true, over: "relay" },
  ]);
  const text = attemptLines(attempts);
  assert.match(text[2] ?? "", /stu \[2Jdio +2026-12-31T07:32:09\.123Z +0123456789abcdef +stopped at the stream: someday$/);
  assert.match(text[3] ?? "", /mini +2026-12-31T07:32:05\.123Z +fedcba9876543210 +connected over relay in 80 ms$/);
  // A plxd that logs none leaves status as it was.
  assert.deepEqual(attemptLines(lastAttempts(path.join(dir, "nowhere"))), []);
  rmSync(dir, { recursive: true });
});

test("a try the app gave up on after plxd connected is no success, and a name can't make it one's stop", async () => {
  const through = { ok: true, over: "relay" };
  const dir = dataDir({
    "logs/connect/mini-id.log": [line(FIRST, 1, through)],
    "logs/connect/studio-id.log": [line(SECOND, 2, { ...through, name: "studio" })],
    "desktop/logs/connection.log": [
      `t client_attempt host=mini trace=${FIRST} stage=session reason=incompatible`,
      `t client_attempt host="\\" trace=${SECOND} stage=session reason=timeout" exit=4`,
    ],
  });
  const why = "stopped at the session: the app and the other computer are on different versions";
  const [, , studio, mini] = attemptLines(lastAttempts(dir));
  assert.ok(mini?.endsWith(why), mini ?? "no line for mini");
  assert.ok(studio?.endsWith("connected over relay in 80 ms"), studio ?? "no line for studio");
  const { out } = await traced(FIRST, dir);
  assert.equal(out.split("\n")[0], `Connection to mini at 2026-12-31T07:32:01.123Z: ${why}`);
  rmSync(dir, { recursive: true });
});

test("trace shows a try's stages by route, then the app's and plxd's lines for it, and no other's", async () => {
  const dir = dataDir({
    "logs/connect/mini-id.log": [line(SECOND, 1, offline), line(FIRST, 2, { ...offline, routes })],
    "desktop/logs/connection.log": [`t client_attempt host=mini trace=${FIRST} stage=stream`, `t client_attempt host=mini trace=${SECOND}`],
    "logs/plxd.log": [...Array(300).keys()].map((n) => `t WARN remote{id=${n} trace=${FIRST}}: refused`),
  });
  const { code, out } = await traced(FIRST, dir);
  assert.equal(code, 0);
  assert.equal(
    out.split("\n").slice(0, 11).join("\n"),
    `Connection to mini at 2026-12-31T07:32:02.123Z: stopped at the stream: the other computer isn't connected to the relay
  Route: same network
        3 ms  pinned_tls_start
              stopped at the computer's key: another key answered
  Route: relay
        0 ms  relay_route_start
       41 ms  outer_tls_ready
              stopped at the stream: the other computer isn't connected to the relay
The app:
  t client_attempt host=mini trace=${FIRST} stage=stream
plxd:`,
  );
  assert.equal(out.split("\n").length, 11 + 200 + 1);
  assert.ok(!out.includes(SECOND));
  assert.deepEqual(await traced("f".repeat(16), dir), { code: 1, out: "✗ No log on this computer names ffffffffffffffff." });
  rmSync(dir, { recursive: true });
});
