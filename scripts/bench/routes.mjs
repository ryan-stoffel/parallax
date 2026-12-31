// What `relay-probe.mjs --routes` times (PLX-1994): calls over today's relay and over the UDP relay
// (0118), and plain STUN to the same Cloudflare server, which is the least this network allows. With
// `--t3`, also T3's `server.probe` through its tunnel.
import dgram from "node:dgram";
import { randomBytes } from "node:crypto";

export const ROUTES = ["relay", "stun", "udp"];
/** Each route goes first, second and last equally often. `t3` joins at each place in turn. */
const ORDERS = [
  ["relay", "stun", "udp"],
  ["udp", "stun", "relay"],
  ["stun", "udp", "relay"],
  ["relay", "udp", "stun"],
  ["udp", "relay", "stun"],
  ["stun", "relay", "udp"],
];
export const SAMPLING = { connections: 6, blocks: 5, calls: 10, pauseMs: 100 };

/**
 * Times each route in blocks of `calls`, one block on each before the next, so they all share one
 * window. `open` has a function per route that opens a connection, `t3` being optional: `call` makes one call, `close`
 * ends it, and `left`, if it has one, says what's wrong once its calls stopped going that way. Each
 * connection's first call is discarded. Samples go into `samples` as they come, so a failure keeps
 * the ones before it.
 */
export async function timeRoutes(open, samples, { connections, blocks, calls, pauseMs } = SAMPLING) {
  const zero = performance.now();
  const routes = Object.keys(open);
  for (let connection = 0; connection < connections; connection++) {
    const opened = {};
    try {
      for (const route of routes) opened[route] = await open[route]();
      for (const route of routes) await opened[route].call();
      for (let block = 0; block < blocks; block++) {
        const round = connection * blocks + block;
        const order = ORDERS[round % ORDERS.length];
        for (const route of open.t3 ? order.toSpliced(round % 4, 0, "t3") : order) {
          for (let call = 0; call < calls; call++) {
            await new Promise((resolve) => setTimeout(resolve, pauseMs));
            const sent = performance.now();
            await opened[route].call();
            samples.push({ route, connection, block, call, atMs: Math.round(sent - zero), ms: performance.now() - sent });
          }
          const left = opened[route].left?.();
          if (left) throw new Error(`connection ${connection + 1} of ${route}, block ${block + 1}: ${left}`);
        }
      }
    } finally {
      for (const { close } of Object.values(opened)) close();
    }
  }
}

/**
 * How much longer `route` took than `other`, in ms: the difference between the two blocks' medians
 * in each round of blocks, so what the network does during the window counts on both sides.
 * Answers the median round, the middle half's ends, and the rounds in which `route` was faster.
 */
export function paired(samples, route, other) {
  const median = (values) => {
    const sorted = values.toSorted((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  const rounds = Map.groupBy(samples, ({ connection, block }) => `${connection} ${block}`);
  const differences = [];
  for (const round of rounds.values()) {
    const of = (name) => round.filter((sample) => sample.route === name).map((sample) => sample.ms);
    if (of(route).length && of(other).length) differences.push(median(of(route)) - median(of(other)));
  }
  if (!differences.length) return undefined;
  const sorted = differences.toSorted((a, b) => a - b);
  const rank = (p) => sorted[Math.ceil(p * sorted.length) - 1];
  return { rounds: sorted.length, medianMs: median(sorted), p25Ms: rank(0.25), p75Ms: rank(0.75), faster: sorted.filter((ms) => ms < 0).length };
}

/** How long an answer has before its request is sent again, which counts as lost. */
const RESEND_MS = 500;

/** How long a new socket has to answer before the next port is tried. */
const ANSWER_MS = 2_000;

/**
 * A socket to the STUN server at `address`, an IPv4 address, on the first of `ports` that answers, as
 * plxd picks one. About 1 in 60 new sockets got no answer from 3478 here, however often they asked,
 * though 443 answered them. A call is two requests, the second sent once the first is answered, since
 * a call over a relay goes to Cloudflare and back twice.
 */
export async function openStun(address, ports, onLost) {
  for (const port of ports) {
    const socket = await stunSocket(address, port, onLost);
    let timer;
    const late = new Promise((resolve) => (timer = setTimeout(resolve, ANSWER_MS, "late")));
    const first = await Promise.race([socket.call(), late]);
    clearTimeout(timer);
    if (first !== "late") return socket;
    socket.close();
  }
  throw new Error("no answer from the STUN server");
}

async function stunSocket(address, port, onLost = () => {}) {
  const socket = dgram.createSocket("udp4");
  let resend;
  // A refused packet comes back as an error here. It's sent again like a lost one.
  socket.on("error", () => {});
  await new Promise((resolve) => socket.connect(port, address, resolve));
  const request = () =>
    new Promise((resolve) => {
      const id = randomBytes(12);
      const packet = Buffer.concat([Buffer.from("000100002112a442", "hex"), id]);
      const read = (answer) => {
        if (answer.length < 20 || answer.readUInt16BE(0) !== 0x0101 || !answer.subarray(8, 20).equals(id)) return;
        clearInterval(resend);
        socket.off("message", read);
        resolve();
      };
      socket.on("message", read);
      socket.send(packet);
      resend = setInterval(() => {
        onLost();
        socket.send(packet);
      }, RESEND_MS);
    });
  return {
    call: async () => {
      await request();
      await request();
    },
    close: () => {
      clearInterval(resend);
      socket.close();
    },
  };
}
