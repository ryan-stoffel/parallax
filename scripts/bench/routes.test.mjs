import assert from "node:assert/strict";
import dgram from "node:dgram";
import { once } from "node:events";
import { test } from "node:test";

import { openStun, ROUTES, SAMPLING, timeRoutes } from "./routes.mjs";

/** Openers that log each connection's calls. `left` answers for a route's sessions. */
function fakes(left = {}) {
  const log = [];
  let open = 0;
  const openers = Object.fromEntries(
    ROUTES.map((route) => [
      route,
      async () => {
        open++;
        return { call: async () => void log.push(route), close: () => open--, left: () => left[route]?.(log) };
      },
    ]),
  );
  return { openers, log, open: () => open };
}

test("300 calls on each route over six connections, in blocks of ten, after one discarded call each", async () => {
  const { openers, log, open } = fakes();
  const samples = [];
  await timeRoutes(openers, samples, { ...SAMPLING, pauseMs: 0 });
  assert.equal(open(), 0);
  assert.equal(log.length, 3 * (300 + 6));
  const places = Object.fromEntries(ROUTES.map((route) => [route, [0, 0, 0]]));
  for (let at = 0; at < samples.length; at += 10) {
    const block = samples.slice(at, at + 10);
    assert.equal(new Set(block.map(({ route, connection, block }) => `${route} ${connection} ${block}`)).size, 1);
    places[block[0].route][(at / 10) % 3]++;
  }
  // Each of the 30 rounds has all three, and each route starts, follows and ends ten of them.
  for (const route of ROUTES) {
    assert.deepEqual(places[route], [10, 10, 10]);
    assert.equal(samples.filter((sample) => sample.route === route).length, 300);
  }
  assert.ok(samples.every(({ ms }) => Number.isFinite(ms) && ms >= 0));
});

test("a session that leaves its route fails the run, which keeps its samples and closes everything", async () => {
  const { openers, open } = fakes({ udp: (log) => (log.length > 100 ? "the session went to udp, relay" : undefined) });
  const samples = [];
  await assert.rejects(timeRoutes(openers, samples, { ...SAMPLING, pauseMs: 0 }), /connection 1 of udp, block \d: the session went to udp, relay/);
  assert.ok(samples.length >= 90);
  assert.equal(open(), 0);
});

test("a STUN call is two answered requests, and a lost one is sent again and counted", async () => {
  const server = dgram.createSocket("udp4").bind(0, "127.0.0.1");
  await once(server, "listening");
  const ids = [];
  server.on("message", (request, from) => {
    assert.equal(request.toString("hex", 0, 8), "000100002112a442");
    ids.push(request.toString("hex", 8));
    if (ids.length === 1) return; // Lost.
    const answer = Buffer.from(request);
    answer.writeUInt16BE(0x0101);
    const stale = Buffer.from(answer).fill(0, 8);
    server.send(stale, from.port, from.address);
    setTimeout(() => server.send(answer, from.port, from.address), 40);
  });
  let lost = 0;
  const stun = await openStun("127.0.0.1", server.address().port, () => lost++);
  const sent = performance.now();
  await stun.call();
  // The first request's 500 ms wait, then 40 ms for each of the two answers.
  assert.ok(performance.now() - sent >= 570);
  assert.equal(lost, 1);
  assert.deepEqual(ids, [ids[0], ids[0], ids[2]]);
  assert.notEqual(ids[0], ids[2]);
  stun.close();
  server.close();
});
