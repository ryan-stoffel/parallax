// @ts-check
// Finds the T3 Connect tunnel of one `t3 serve`, for t3-compare.mjs and relay-probe.mjs (PLX-1452).
//
// T3 0.1.7 runs its relay client, cloudflared 2026.10.4, from <T3CODE_HOME>/tools/cloudflared/ with
// `--metrics 127.0.0.1:0`, and reads the tunnel's hostname from that metrics server's /config, as
// this does. This looks only at 127.0.0.1 listeners of processes started from this run's
// T3CODE_HOME, so it never asks plxd or a real T3 anything. Among those it finds the client by its
// answers, not its name, parent, or pid, so a renamed binary or a restart doesn't lose it. Each
// listener gets one GET /config, and only relay clients get asked again. A client counts only when
// its ingress sends a hostname to this server's port.
//
// A tunnel's name is new, and a DNS server that caches, asked for it too early, goes on answering that
// there's no such name, for 30 minutes on T3's zone. So this asks only the zone's own name servers,
// and has this process connect to the addresses they give (PLX-1994).
import { execFileSync } from "node:child_process";
import dns from "node:dns";
import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A local metrics answer, or null when there's none in time. @param {string} url @returns {Promise<any>} */
const getJson = (url) =>
  fetch(url, { signal: AbortSignal.timeout(2000) })
    .then((answer) => answer.json())
    .catch(() => null);

/** The TCP listeners on 127.0.0.1, from lsof, with their pids. */
export function loopbackListeners() {
  let listing;
  try {
    listing = execFileSync("lsof", ["-nP", "-iTCP@127.0.0.1", "-sTCP:LISTEN", "-Fpn"], { encoding: "utf8" });
  } catch (error) {
    // lsof exits 1 when nothing listens.
    listing = /** @type {{ stdout?: string }} */ (error).stdout ?? "";
  }
  /** @type {{ pid: string, port: string }[]} */
  const found = [];
  let pid = "";
  for (const line of listing.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    const port = /^n.*:(\d+)$/.exec(line)?.[1];
    if (port) found.push({ pid, port });
  }
  return found;
}

/**
 * The 127.0.0.1 listeners of processes whose executable, as started, is inside `home`.
 * @param {string} home
 */
export function listenersUnder(home) {
  const roots = new Set([resolve(home), realpathSync(home)].map((root) => root + sep));
  const listeners = loopbackListeners();
  const pids = [...new Set(listeners.map(({ pid }) => pid))];
  if (!pids.length) return [];
  let rows = "";
  try {
    rows = execFileSync("ps", ["-o", "pid=,args=", "-p", pids.join(",")], { encoding: "utf8" });
  } catch (error) {
    // ps exits 1 when one of the pids has already gone.
    rows = /** @type {{ stdout?: string }} */ (error).stdout ?? "";
  }
  const inside = new Set();
  for (const row of rows.split("\n")) {
    const [, pid, args] = /^\s*(\d+)\s+(.*)$/.exec(row) ?? [];
    if (pid && args && [...roots].some((root) => args.startsWith(root))) inside.add(pid);
  }
  return listeners.filter(({ pid }) => inside.has(pid));
}

/** @param {string[]} servers */
function resolver(servers) {
  const asks = new dns.promises.Resolver({ timeout: 2000, tries: 2 });
  asks.setServers(servers);
  return asks;
}

/**
 * The IPv4 addresses of `hostname`, from its zone's own name servers. Nothing else is asked for
 * `hostname` itself, only for the names above it.
 * @param {string} hostname
 */
async function addressesOf(hostname) {
  const cached = resolver(["1.1.1.1"]);
  for (let zone = hostname; zone.includes("."); ) {
    zone = zone.slice(zone.indexOf(".") + 1);
    const [server] = await cached.resolveNs(zone).catch(() => []);
    if (server) return resolver(await cached.resolve4(server)).resolve4(hostname);
  }
  throw Object.assign(new Error("no zone"), { code: "ENOTFOUND" });
}

const systemLookup = dns.lookup;

/**
 * Has every connection this process opens to `hostname` go to `addresses`, all IPv4, with the name
 * still in TLS and in the Host header. Node's clients all look names up through `dns.lookup`.
 * @param {string} hostname
 * @param {string[]} addresses
 */
export function pin(hostname, addresses) {
  const found = addresses.map((address) => ({ address, family: 4 }));
  dns.lookup = /** @type {any} */ (
    (/** @type {string} */ name, /** @type {any} */ options, /** @type {any} */ callback) => {
      if (name !== hostname) return systemLookup(name, options, callback);
      if (options.all) process.nextTick(callback, null, found);
      else process.nextTick(callback ?? options, null, addresses[0], 4);
    }
  );
}

/**
 * What the tunnel's public address answers T3's own check: an HTTP status, or an error code such as
 * ENOTFOUND. Never the hostname, which an error's message would quote.
 * @param {string} hostname
 * @returns {Promise<number | string>}
 */
async function publicAnswer(hostname) {
  try {
    pin(hostname, await addressesOf(hostname));
    return (await fetch(`https://${hostname}/.well-known/t3/environment`, { signal: AbortSignal.timeout(10_000) })).status;
  } catch (error) {
    const failure = /** @type {{ name?: string, code?: string, cause?: { code?: string } }} */ (error);
    return failure.cause?.code ?? failure.code ?? failure.name ?? "an error";
  }
}

/** @param {unknown} service @param {number} port */
function sendsTo(service, port) {
  try {
    return new URL(String(service)).port === String(port);
  } catch {
    return false;
  }
}

const STEPS = [
  "no relay client from T3CODE_HOME was listening on 127.0.0.1",
  "a relay client was running, with no hostname yet",
  "no relay client had a hostname for this server's port",
  "this server's relay client had no connection to Cloudflare",
];

/**
 * Waits until the tunnel to `serverPort` answers 200, the way T3 checks it: once the client has a
 * hostname and a connection to Cloudflare, and its zone has its name. Returns the hostname, which
 * this process can then connect to. After `limit` ms it throws with the furthest step it saw, without the hostname.
 * @param {number} serverPort
 * @param {string} home this run's T3CODE_HOME
 * @param {{ limit?: number, listeners?: typeof loopbackListeners, answers?: typeof publicAnswer }} [options]
 */
export async function tunnelHost(serverPort, home, { limit = 240_000, listeners = () => listenersUnder(home), answers = publicAnswer } = {}) {
  const notClients = new Set();
  let step = 0;
  /** @type {number | string | undefined} */
  let lastAnswer;
  const deadline = Date.now() + limit;
  for (; Date.now() < deadline; await sleep(1000)) {
    for (const { pid, port } of listeners()) {
      const key = `${pid}:${port}`;
      if (notClients.has(key)) continue;
      const config = await getJson(`http://127.0.0.1:${port}/config`);
      /** @type {unknown} */
      const ingress = config?.config?.ingress;
      if (!Array.isArray(ingress)) {
        notClients.add(key);
        continue;
      }
      const named = ingress.filter((rule) => rule?.hostname);
      const hostname = named.find((rule) => sendsTo(rule.service, serverPort))?.hostname;
      step = Math.max(step, named.length ? 2 : 1);
      if (typeof hostname !== "string") continue;
      const ready = await getJson(`http://127.0.0.1:${port}/ready`);
      step = Math.max(step, 3);
      if (!(ready?.readyConnections > 0)) continue;
      lastAnswer = await answers(hostname);
      if (lastAnswer === 200) return hostname;
    }
  }
  const reached = lastAnswer === undefined ? STEPS[step] : `its public address last answered ${lastAnswer}`;
  throw new Error(`T3's tunnel didn't answer in ${Math.round(limit / 60_000)} minutes: ${reached}`);
}
