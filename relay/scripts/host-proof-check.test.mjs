import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CALLS, clientsOf, finish, GATES, Host, PAIRS, ungiven } from "./host-proof-check.mjs";

const limits = (all, fullest) => `host-proof limits ${JSON.stringify({ dials: 37, opens: { all, fullest, limit: 30 }, spares: { all: 17, fullest: 11, limit: 30 } })}`;
const held = after => `host-proof held ${JSON.stringify({ before: { "plxd carrier streams": 0, "plxd tasks": 21 }, after })}`;
/** A host at 20 ms with pairs 0 and 1, which printed all it should but for what `edit` changes. */
function host(edit = lines => lines) {
  const sample = (pair, candidate, extra = {}) =>
    `host-proof sample ${JSON.stringify({ pair, sample: { candidate, healthMs: Array(CALLS).fill(83.1), ...extra } })}`;
  const printed = {
    clients: [sample(0, false), sample(0, true), sample(1, true), sample(1, false)],
    "nothing held": [limits(37, 20), held({ "plxd carrier streams": 0, "plxd tasks": 21 })],
  };
  const lines = GATES.flatMap(gate => [`host-proof gate ${gate}`, ...(printed[gate] ?? [])]);
  const read = new Host(20, 2, 0, 2);
  for (const line of edit(lines, sample)) read.read(line);
  return read;
}
const without = text => lines => lines.filter(line => !line.includes(text));
const instead = (text, line) => lines => lines.map(old => old.includes(text) ? line : old);

test("a host that ran everything passes", () => {
  assert.deepEqual(host().failures(0), []);
  assert.deepEqual(host().leaks(), []);
});

// In CI the relay's limit refused clients on hosts with this leak, and the report named only the
// refusals (PLX-1886).
test("a leak has a line of its own, on a host whose clients failed too", () => {
  const read = host((lines, sample) => lines.slice(0, lines.indexOf("host-proof gate revocation")).map(line =>
    line.startsWith("host-proof held") ? held({ "plxd carrier streams": 2, "plxd tasks": 25 })
      : line === sample(0, true) ? sample(0, true, { failure: "panicked at a.rs:50:6:\nHTTP 429" }) : line));
  assert.deepEqual(read.leaks(), ["20 ms, host 2 LEAKED: plxd carrier streams 2, not 0; plxd tasks 25, not 21"]);
  assert.deepEqual(read.failures(101), ['20 ms, host 2 failed at gate "no client failed": exit code 101',
    "20 ms, host 2 client pair 0 candidate: panicked at a.rs:50:6: HTTP 429"]);
});

test("clients that dial again fail, but for a few, and so does a host that didn't count", () => {
  assert.deepEqual(host(instead("host-proof limits", limits(46, 21))).failures(0), []);
  assert.deepEqual(host(instead("host-proof limits", limits(57, 21))).failures(0), ["20 ms, host 2 opened 57 streams for 37 dials"]);
  for (const edit of [without("host-proof limits"), instead("host-proof limits", 'host-proof limits {"dia')])
    assert.deepEqual(host(edit).failures(0), ["20 ms, host 2 never said what its relay counted"]);
});

// A refused open also fails its client. A refused spare fails nothing else: clients just start slower.
test("whatever the relay refused fails", () => {
  assert.deepEqual(host(instead("host-proof limits", limits(37, 30))).failures(0), []);
  assert.deepEqual(host(instead("host-proof limits", limits(37, 31))).failures(0),
    ["20 ms, host 2 had 31 opens in a minute, and its relay refuses more than 30"]);
  assert.deepEqual(host(instead("host-proof limits", limits(37, 20).replace('"fullest":11', '"fullest":32'))).failures(0),
    ["20 ms, host 2 had 32 spares in a minute, and its relay refuses more than 30"]);
});

test("a test that never ran fails, though cargo passes it", () => {
  const [gates, clients] = host(() => ["running 0 tests", "test result: ok."]).failures(0);
  assert.match(gates, /^20 ms, host 2 never ran gate "pairing", "first client",/);
  assert.equal(clients, "20 ms, host 2 has no result from 4 clients: pair 0 legacy, pair 0 candidate, pair 1 legacy, pair 1 candidate");
});

for (const gate of GATES) test(`skipping "${gate}" fails`, () => {
  assert.deepEqual(host(lines => lines.filter(line => line !== `host-proof gate ${gate}`)).failures(0),
    [`20 ms, host 2 never ran gate "${gate}"`]);
});

test("a gate this script doesn't know, or one that ran twice, fails", () => {
  assert.match(host(lines => [...lines, "host-proof gate extra"]).failures(0)[0], /ran its gates as: .*, done, extra$/);
  assert.match(host(lines => [lines[0], ...lines]).failures(0)[0], /ran its gates as: pairing, pairing,/);
});

test("a client that failed, made too few calls, ran twice, or gave no result is named", () => {
  assert.deepEqual(host((lines, sample) => [...lines, sample(1, true)]).failures(0), ["20 ms, host 2 client pair 1 candidate: ran twice"]);
  assert.deepEqual(host((lines, sample) => lines.map(line => line === sample(1, true) ? sample(1, true, { failure: "client exit 101" }) : line)).failures(101),
    ['20 ms, host 2 failed at gate "done": exit code 101', "20 ms, host 2 client pair 1 candidate: client exit 101"]);
  assert.deepEqual(host((lines, sample) => lines.map(line => line === sample(0, false) ? sample(0, false, { healthMs: [1, 2] }) : line)).failures(0),
    ["20 ms, host 2 client pair 0 legacy: made 2 of 50 calls"]);
  assert.deepEqual(host(without('"pair":0,"sample":{"candidate":true')).failures(0), ["20 ms, host 2 has no result from 1 clients: pair 0 candidate"]);
  assert.match(host(lines => [...lines, "host-proof sample {half a li"]).failures(0)[0], /unreadable result: \{half a li$/);
});

test("a host that failed says at which gate and why, and a stopped one what it waited for", () => {
  const panicked = ["thread 'relay::host_proof::fresh' (77) panicked at daemon/tests/server/relay/host_proof.rs:460:5:", "revocation must close it", "stack backtrace:"];
  assert.deepEqual(host(lines => [...lines.slice(0, lines.indexOf("host-proof gate redial")), ...panicked]).failures(101),
    ['20 ms, host 2 failed at gate "revocation": exit code 101 | ' + panicked.slice(0, 2).join(" | ")]);
  const client = "thread 'relay::host_proof::client_attempt' (81) panicked at daemon/tests/server/relay/host_proof.rs:50:6:";
  assert.deepEqual(host(lines => [...lines.slice(0, lines.indexOf("host-proof gate redial")), client, "HTTP 429", ...panicked]).failures(101),
    ['20 ms, host 2 failed at gate "revocation": exit code 101 | ' + panicked.slice(0, 2).join(" | ")]);
  assert.deepEqual(host(lines => lines.slice(0, 3)).failures("stopped after 300 s"), ['20 ms, host 2 failed at gate "wrong pin": stopped after 300 s']);
  assert.deepEqual(host(lines => lines.slice(0, lines.indexOf("host-proof gate clients") + 3)).failures("stopped after 300 s"),
    ['20 ms, host 2 failed at gate "clients": stopped after 300 s', "20 ms, host 2 has no result from 2 clients: pair 1 legacy, pair 1 candidate"]);
  assert.deepEqual(host(() => []).failures(1), ['20 ms, host 2 failed at gate "none yet": exit code 1']);
});

test("clients that no host was given fail", () => {
  const hosts = [new Host(0, 1, 0, 15), new Host(0, 2, 15, PAIRS), new Host(50, 1, 0, 15), new Host(50, 2, 16, PAIRS)];
  assert.deepEqual(ungiven([0], hosts), []);
  assert.deepEqual(ungiven([0, 50], hosts), ["50 ms has 2 clients no host runs: pair 15 legacy, pair 15 candidate"]);
  assert.match(ungiven([20], hosts)[0], /^20 ms has 60 clients no host runs: /);
  assert.equal(clientsOf(0, PAIRS).length, 60);
});

test("the gates are the ones the test names, in its order", () => {
  const rust = readFileSync(new URL("../../daemon/tests/server/relay/host_proof.rs", import.meta.url), "utf8");
  assert.deepEqual([...rust.matchAll(/^    gate\("(.+)"\);$/gm)].map(([, gate]) => gate), GATES);
});

// A run with a leak printed 600 KB, and lost the lines at its end that said which host failed at what.
test("the last lines reach a pipe that's read slowly", async () => {
  const check = JSON.stringify(new URL("./host-proof-check.mjs", import.meta.url).href);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `import { finish } from ${check};
    setInterval(() => {}, 1000); console.log("x".repeat(1_000_000)); finish("the last line", 3);`]);
  let output = "";
  child.stdout.on("data", chunk => {
    output += chunk; child.stdout.pause(); setTimeout(() => child.stdout.resume(), 5);
  });
  assert.deepEqual(await once(child, "close"), [3, null]);
  assert.equal(output.length, 1_000_001 + "the last line\n".length);
  assert.ok(output.endsWith("\nthe last line\n"));
});
