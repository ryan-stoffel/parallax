#!/usr/bin/env node
// Tests the deployed relay and reports the result (PLX-1360, weaknesses 5 and 11 of PLX-1347).
// relay-probe.yml runs it on a schedule and on each nightly, whose notes get the result.
//
//     node scripts/bench/relay-probe.mjs [--relay <url>] [--tag <release tag>] [--plxd <path>] [--out <dir>]
//         [--connects 5] [--trips 6] [--gap-ms 2200] [--timings] [--client-daemon] [--files later|only]
//
// --client-daemon keeps a local plxd across dials, like the desktop app. For a split run use
// --role host or --role client --host-id <id> with separate enrollments (connect-timings.md).
// Split runs only exercise the signed-in stream. Neither role sweeps the account.
//
// With no secret it checks the relay's TLS, routes, and refusals, a release's published assets, and
// times the Worker and its stream objects (relay-objects.mjs). It stores nothing on the relay.
//
// release.yml runs it as soon as a nightly has its Linux builds, when others may still be building
// (PLX-1879). So `--files later` leaves out the check of the release's assets, and `--files only`,
// once every build is done, makes that check alone and writes one file, release-files-notes.md: what's
// missing, for the notes, or nothing.
//
// With PROBE_CLERK_REFRESH_TOKEN, a dedicated test account's Clerk refresh token from
// relay-probe-enroll.mjs, it also runs the release's real plxd as a throwaway host on that account:
// sign-in, registration, a new device's approval, and streams through the relay, timing the connect,
// the first event, and a round trip. Without the secret that part says so and skips. `--plxd` runs a
// plxd built here instead of the release's, to time a change before it ships.
//
// It times two dials, in turn, so they share the network. `connect` dials the relay alone, as it
// always has, so it compares with earlier runs and with T3. `appConnect` dials as the desktop app
// does away from home (PLX-1549): a home LAN route that doesn't answer, then the relay. The LAN
// route is a private address on none of this computer's networks, 10.255.255.1:7341 unless this
// computer is on 10/8, checked at start (PLX-1571). On macOS and Linux a plxd from PLX-1553 on
// starts the relay at once beside such a route, so `appConnect` sits near `connect`. On Windows,
// where plxd reads no interfaces, and with an older plxd, the LAN route gets a 200 ms head start,
// and a plxd from PLX-1549 opens the relay's connection during it. `appDial` counts those early
// connections and, with --timings, the dials that mark the relay's turn and those whose relay
// waited a head start. A plxd from before PLX-1549 marks no turn.
//
// Each counted connect prints a line with its start offset, its times, and, with --timings, its
// slowest stage gap and relay stage, and relay-probe.json keeps every connect and round trip in
// `metrics.samples` (PLX-1584). The gap stays at 2000 ms or more, so the dials stay within the
// relay's 30 opens a minute however many there are, such as `--connects 60 --trips 200`.
//
// The manual workflow's PROBE_SIX_SOCKETS=true times 50 calls on each of six relay-only
// connections, preserving unrounded durations for the 100 ms threshold (PLX-1936).
//
// --routes times today's relay, the UDP relay (0118) and plain STUN, which is the network's floor,
// in turn in one window (routes.mjs, PLX-1994): 300 calls each, over six connections, with each
// one's first call discarded. Both ends run here, through a client plxd, as the app dials. It needs
// a network whose router doesn't connect the two directly, a relay that gives out TURN credentials,
// and a plxd with that route:
//
//     PROBE_ROTATED_FILE=<token file> PROBE_CLERK_REFRESH_TOKEN="$(cat <token file>)" \
//       PROBE_CLERK_USER_ID=<id> node scripts/bench/relay-probe.mjs --routes --plxd <path> \
//       --relay <staging's URL> --network wifi --out <dir>
//
// --t3 <file> adds T3's `server.probe` through its tunnel to each round, for a T3 that
// `t3-compare.mjs --serve <file>` keeps linked. Both of its ends are on this computer too.
//
// The signed-in part runs only on the account PROBE_CLERK_USER_ID names, a repo variable holding the test
// account's Clerk user id. It fails before registering anything when the variable is unset or the
// token is another account's, or when the account lists a computer this test didn't make. It first
// removes what an earlier run left, only hosts with this test's names, and fails before registering
// if the relay refuses or still lists one. It also fails if the account lists a computer at the end,
// since hosts left behind would fill the account's ten slots.
//
// When Clerk rotates the refresh token, the new one replaces PROBE_ROTATED_FILE in one rename, mode
// 0600, for the workflow or t3-compare.mjs to keep (PLX-1452). Tokens reach plxd only through its
// stdin and environment, and nothing printed or written to --out holds one. Exits 1 when a check
// failed. Slow numbers alone don't fail it, since a runner's network varies. Results:
// relay-probe.json, relay-probe.md, and relay-probe-notes.md.
import { execFileSync, spawn } from "node:child_process";
import { createHash, getRandomValues, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve4 } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { openStun, paired, ROUTES, SAMPLING, timeRoutes } from "./routes.mjs";
import { openSocket, probe, ticket } from "./t3-socket.mjs";
import { tunnelHost } from "./t3-tunnel.mjs";
import { count, slowestGap, summary } from "./timing-summary.mjs";
import { attach } from "../../packages/plx/src/plxd.mjs";
import { pickAsset, pickRelease, withSha256 } from "../../packages/plx/src/releases.mjs";
import { replacePrivately } from "./private-file.mjs";
import { plxdTrusts, probeClerk } from "./probe-clerk.mjs";

const { values: options } = parseArgs({
  options: {
    relay: { type: "string" },
    connects: { type: "string", default: "5" },
    trips: { type: "string", default: "6" },
    "gap-ms": { type: "string", default: "2200" },
    timings: { type: "boolean", default: false },
    "client-daemon": { type: "boolean" },
    routes: { type: "boolean", default: false },
    t3: { type: "string" },
    role: { type: "string" },
    "host-id": { type: "string" },
    "token-file": { type: "string" },
    network: { type: "string" },
    tag: { type: "string" },
    files: { type: "string", default: "now" },
    plxd: { type: "string" },
    out: { type: "string", default: "." },
  },
});
const production = "https://relay.parallax.codes";
const staging = "https://parallax-relay-staging.stoffel-thomas-ryan.workers.dev";
const relay = (options.relay ?? production).replace(/\/+$/, "");
const { role, network } = options;
// Only a client plxd takes a session off the relay's WebSocket.
const clientDaemon = role === "client" || Boolean(options["client-daemon"]) || options.routes;
const REPO = "ryan-stoffel/parallax";
const SETUP_ISSUE = "PLX-1385";
/** What this test names the hosts it makes, which it alone may remove. */
const PROBE_NAME = "relay-probe";
const HOST_NAMES = new Set([PROBE_NAME, "relay-objects bench"]);
const sixSockets = process.env.PROBE_SIX_SOCKETS === "true";
const STREAMS = sixSockets ? 6 : count(options.connects, "connects");
const ROUND_TRIPS = sixSockets ? 50 : count(options.trips, "trips");
// Each dial waits the gap first, so 2000 ms keeps them at 30 a minute at most, the relay's limit.
const GAP_MS = count(options["gap-ms"], "gap-ms", 60000, 2000);

/** Private addresses for the app dial's home LAN route, in the order tried (PLX-1571). */
const STAND_INS = ["10.255.255.1", "172.31.255.1", "192.168.255.1"];

/**
 * The first of STAND_INS on none of the IPv4 networks in `interfaces`, from os.networkInterfaces(),
 * so plxd treats it as a home LAN address seen from elsewhere, or undefined when each is on one.
 */
function offNetwork(interfaces) {
  const bits = (ip) => ip.split(".").reduce((value, part) => value * 256 + Number(part), 0);
  const networks = Object.values(interfaces).flat().filter((entry) => entry?.family === "IPv4" || entry?.family === 4);
  return STAND_INS.find((ip) => networks.every(({ address, netmask }) => ((bits(ip) ^ bits(address)) & bits(netmask)) !== 0));
}

// relay-probe.yml sets PROBE_SKIP_SIGNIN to stale when another run stored a rotated token after this
// attempt started, so this one holds a token Clerk already replaced, and Clerk revokes the
// account's tokens when one is used again. It sets unchecked when it couldn't read either time, so
// the token may be that older one. Either way the signed-in part skips (PLX-1460).
const SKIP_REASONS = {
  stale: "another run stored a newer refresh token after this run started",
  unchecked: "this run couldn't check that its refresh token is the newest",
};
const skipReason = SKIP_REASONS[/** @type {keyof typeof SKIP_REASONS} */ (process.env.PROBE_SKIP_SIGNIN ?? "")];
const withoutToken = skipReason ?? "PROBE_CLERK_REFRESH_TOKEN isn't set";
// Out of the environment plxd and relay-objects inherit.
let refreshToken = skipReason ? undefined : process.env.PROBE_CLERK_REFRESH_TOKEN;
const github = process.env.GITHUB_TOKEN;
const rotatedFile = role ? options["token-file"] : process.env.PROBE_ROTATED_FILE;
const expectedUser = process.env.PROBE_CLERK_USER_ID;
delete process.env.PROBE_CLERK_REFRESH_TOKEN;
delete process.env.GITHUB_TOKEN;

const clerk = probeClerk(process.env);
if (role !== undefined || options["host-id"] !== undefined || options["token-file"] !== undefined) {
  if (!["host", "client"].includes(role) || !options.plxd || !rotatedFile || !expectedUser || skipReason || refreshToken)
    throw new Error("Use --role host|client with --plxd, --token-file and PROBE_CLERK_USER_ID in a separate test session.");
  const local = (url) => /^http:\/\/127\.0\.0\.1:\d+$/.test(url);
  const deployed = options.relay && [production, staging].includes(relay) && [probeClerk({}).api, "https://clerk.parallax.codes"].includes(clerk.api);
  if (!deployed && !(local(relay) && local(clerk.api)))
    throw new Error("Split runs require an explicit trusted --relay and matching test issuer.");
  if (role === "client" && !/^[\w-]{43}$/.test(options["host-id"] ?? "")) throw new Error("Give the client --host-id=<id> from the probe host.");
  if (role === "host" && (options["host-id"] !== undefined || clientDaemon)) throw new Error("The host takes no client options.");
  if (!process.stderr.isTTY || (role === "host" && !process.stdin.isTTY)) throw new Error("Use a private terminal for approval.");
  const file = lstatSync(rotatedFile);
  if (!file.isFile() || (file.mode & 0o077) || file.uid !== process.getuid()) throw new Error("Use your own private enrollment file (0600).");
  refreshToken = readFileSync(rotatedFile, "utf8").trim();
  if (!refreshToken) throw new Error("Empty test enrollment.");
}
if (network !== undefined && !["loopback", "wifi", "ethernet", "hotspot", "cellular", "simulated"].includes(network))
  throw new Error("Use --network loopback|wifi|ethernet|hotspot|cellular|simulated.");

if (options.routes && (role || sixSockets || !options.plxd || !refreshToken))
  throw new Error("Use --routes with --plxd and PROBE_CLERK_REFRESH_TOKEN, and with no --role or PROBE_SIX_SOCKETS.");
if (options.t3 && !options.routes) throw new Error("Use --t3 with --routes.");

if (!["now", "later", "only"].includes(options.files)) throw new Error("Use --files now|later|only.");

const plxdSha256 = options.plxd && createHash("sha256").update(readFileSync(options.plxd)).digest("hex");
const secrets = new Set(refreshToken ? [refreshToken] : []);
/** `text` with every token this run has seen, and anything shaped like a JWT, taken out. */
function clean(text) {
  let cleaned = String(text).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[token]");
  for (const secret of secrets) cleaned = cleaned.replaceAll(secret, "[token]");
  return cleaned;
}

const checks = [];
const metrics = {};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ms = (value) => Math.round(value);

/** Runs one named check, records how it went, and answers whether it passed. */
async function check(name, run) {
  try {
    const detail = clean((await run()) ?? "");
    checks.push({ name, ok: true, detail });
    console.log(`ok    ${name}${detail && `: ${detail}`}`);
    return true;
  } catch (error) {
    const detail = clean(error.message);
    checks.push({ name, ok: false, detail });
    console.log(`FAIL  ${name}: ${detail}`);
    return false;
  }
}

/** `work`, or an error naming `what` after `limit` milliseconds. */
function within(limit, what, work) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took over ${limit / 1000} s`)), limit);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** The status of one request on a new connection. A WebSocket that opens is dropped at once. */
function status(method, path, headers = {}) {
  const url = new URL(path, relay);
  const { request } = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const sent = request(url, { method, agent: false, headers, timeout: 15_000 }, (response) => {
      resolve(response.statusCode);
      response.destroy();
    });
    sent.on("upgrade", (response, socket) => {
      resolve(response.statusCode);
      socket.destroy();
    });
    sent.on("timeout", () => sent.destroy(new Error("no answer in 15 s")));
    sent.on("error", reject);
    sent.end();
  });
}

/** The relay's TLS: version, certificate life, and how long the connection and handshake took. */
function checkTls() {
  const { hostname, port } = new URL(relay);
  return new Promise((resolve, reject) => {
    const started = performance.now();
    let connected = started;
    const socket = tls.connect({ host: hostname, port: Number(port) || 443, servername: hostname }, () => {
      const version = socket.getProtocol();
      const days = (Date.parse(socket.getPeerCertificate().valid_to) - Date.now()) / 86_400_000;
      metrics.tcpMs = ms(connected - started);
      metrics.tlsMs = ms(performance.now() - connected);
      socket.destroy();
      if (version !== "TLSv1.3") reject(new Error(`negotiated ${version}, not TLSv1.3`));
      else if (days < 7) reject(new Error(`the certificate lapses in ${Math.floor(days)} days`));
      else resolve(`${version}, certificate good for ${Math.floor(days)} days`);
    });
    socket.once("connect", () => (connected = performance.now()));
    socket.on("error", reject);
    socket.setTimeout(15_000, () => socket.destroy(new Error("no answer in 15 s")));
  });
}

/** What the relay answers with no account: not found for an unknown path, and a refusal on everything else. */
async function checkRoutes() {
  const stranger = Buffer.from(getRandomValues(new Uint8Array(32))).toString("base64url");
  const host = `/v1/hosts/${stranger}`;
  const socket = {
    connection: "Upgrade",
    upgrade: "websocket",
    "sec-websocket-version": "13",
    "sec-websocket-key": Buffer.from(getRandomValues(new Uint8Array(16))).toString("base64"),
  };
  const routes = [
    ["an unknown path is not found", "GET", "/nope", {}, 404],
    ["listing computers needs a token", "GET", "/v1/hosts", {}, 401],
    ["a forged token is refused", "GET", "/v1/hosts", { authorization: "Bearer a.b.c" }, 401],
    ["registering a computer needs a token", "POST", "/v1/hosts", {}, 401],
    ["removing a computer needs a token", "DELETE", host, {}, 401],
    ["a ticket needs a token", "POST", `${host}/tickets`, {}, 401],
    ["registering a phone needs a token", "POST", "/v1/devices", {}, 401],
    ["a client's stream needs a token", "GET", `${host}/connect`, socket, 401],
    ["a client's stream needs a WebSocket", "GET", `${host}/connect`, {}, 426],
    ["a socket for an unknown computer is not found", "GET", `${host}/host`, socket, 404],
    ["a stream nobody armed is not found", "GET", `${host}/streams/${randomUUID()}?token=probe`, socket, 404],
    ["a malformed host id is not found", "GET", "/v1/hosts/short/connect", socket, 404],
    ["a webhook for an unknown computer is not found", "POST", `/v1/hooks/${stranger}/hook/token`, {}, 404],
  ];
  for (const [name, method, path, headers, expected] of routes) {
    await check(`Route: ${name}`, async () => {
      const answered = await status(method, path, headers);
      if (answered !== expected) throw new Error(`expected ${expected}, got ${answered}`);
      return String(answered);
    });
  }
}

/** The release to test: `tag`, else the newest nightly that had an hour to finish publishing. */
async function findRelease(tag) {
  const path = tag ? `releases/tags/${tag}` : "releases?per_page=30";
  const answer = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "relay-probe",
      ...(github && { authorization: `Bearer ${github}` }),
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status} for ${path}`);
  const body = await answer.json();
  if (tag) return body;
  return pickRelease(body.filter((r) => Date.now() - Date.parse(r.published_at) > 3_600_000), "nightly");
}

/** Whether the release has every file an install and an update read, and its update file is its own. */
async function checkAssets(release) {
  const version = release.tag_name.replace(/^v/, "");
  const channel = release.tag_name.endsWith("-nightly") ? "nightly" : "latest";
  const installers = ["mac-arm64.dmg", "mac-arm64.zip", "win-x64.exe", "win-arm64.exe", "linux-x86_64.AppImage", "linux-arm64.AppImage"];
  const plxds = ["mac-arm64", "linux-x64", "linux-arm64", "win-x64.exe", "win-arm64.exe"];
  const manifests = ["", "-mac", "-linux", "-linux-arm64"];
  const expected = [
    ...installers.map((name) => `parallax-${version}-${name}`),
    ...plxds.map((name) => `parallax-plxd-${version}-${name}`),
    ...manifests.map((name) => `${channel}${name}.yml`),
    "SHA256SUMS",
  ];
  const names = new Set(release.assets.map((asset) => asset.name));
  await check("Release: every installer and update file is published", () => {
    const missing = expected.filter((name) => !names.has(name));
    if (release.draft) throw new Error(`${release.tag_name} is still a draft`);
    if (missing.length) throw new Error(`${release.tag_name} lacks ${missing.join(", ")}`);
    return `${expected.length} files on ${release.tag_name}`;
  });
  await check("Release: the update file names this version", async () => {
    const manifest = release.assets.find((asset) => asset.name === `${channel}-mac.yml`);
    if (!manifest) throw new Error(`no ${channel}-mac.yml to read`);
    const answer = await fetch(manifest.browser_download_url, { signal: AbortSignal.timeout(20_000) });
    if (!answer.ok) throw new Error(`downloading it answered ${answer.status}`);
    if (!(await answer.text()).includes(`version: ${version}`)) throw new Error(`it doesn't say ${version}`);
  });
}

/** Runs relay-objects.mjs, with the test account's token when there is one, and keeps its medians. */
function checkObjects(token) {
  return check("Relay: stream object times", () =>
    within(240_000, "relay-objects", new Promise((resolve, reject) => {
      const script = fileURLToPath(new URL("relay-objects.mjs", import.meta.url));
      const child = spawn(process.execPath, [script, relay], {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ...(token && { PLXD_TEST_RELAY_TOKEN: token }) },
      });
      let [out, err] = ["", ""];
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      child.on("error", reject);
      child.on("close", (code) => {
        const rows = [...out.matchAll(/^(.+?)\s+median\s+(\d+) ms/gm)];
        metrics.objects = Object.fromEntries(rows.map(([, name, median]) => [name, Number(median)]));
        if (code === 0 && rows.length) resolve(`${rows.length} rows`);
        else reject(new Error(err.trim().split("\n").slice(-3).join(" ") || `it exited ${code}`));
      });
    })),
  );
}

let rotated = false;

/** A new Clerk token for the test account, and the next refresh token if Clerk rotated it. */
async function clerkToken() {
  const answer = await fetch(`${clerk.api}/oauth/token`, {
    method: "POST",
    body: new URLSearchParams({ client_id: clerk.clientId, grant_type: "refresh_token", refresh_token: refreshToken }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await answer.json().catch(() => ({}));
  if (!answer.ok || typeof body.access_token !== "string") {
    // Clerk answers invalid_grant with one description for a malformed, expired, or revoked token
    // (PLX-1460), and a token already used can't be told apart from those, so this quotes Clerk.
    const said = typeof body.error_description === "string" ? ` ("${body.error_description}")` : "";
    const why =
      body.error === "invalid_grant"
        ? `it refused the stored refresh token with invalid_grant${said}. That answer doesn't say whether the token was already used, which points to two runs at once, or expired or was revoked. Run relay-probe-enroll.mjs again (${SETUP_ISSUE})`
        : `it answered ${answer.status}`;
    throw new Error(`Clerk gave no token: ${why}`);
  }
  secrets.add(body.access_token);
  if (typeof body.refresh_token === "string" && body.refresh_token !== refreshToken) {
    refreshToken = body.refresh_token;
    secrets.add(refreshToken);
    rotated = true;
    if (rotatedFile) replacePrivately(rotatedFile, refreshToken);
  }
  return body.access_token;
}

/** The hosts on the test account, from the relay. */
async function listHosts(token) {
  const answer = await fetch(`${relay}/v1/hosts`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!answer.ok) throw new Error(`the relay answered ${answer.status} for the account's computers`);
  return (await answer.json()).hosts;
}

/** The Clerk user a token speaks for, from its claims. Clerk just issued it, so it isn't verified. */
function userOf(token) {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub;
  } catch {
    return undefined;
  }
}

/**
 * Stops on an account with a computer this test didn't make, removes what an earlier run left, and
 * stops if any remain, so a relay that can't remove them doesn't get another on each run.
 */
async function sweep(token) {
  const hosts = await listHosts(token);
  const others = hosts.filter((host) => !HOST_NAMES.has(host.name));
  if (others.length) {
    throw new Error(`the account has computers this test didn't make (${others.length}), so it isn't a test account`);
  }
  const left = hosts.filter((host) => !host.online);
  for (const { hostId } of left) {
    const answer = await fetch(`${relay}/v1/hosts/${hostId}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    // A 404 is a host that's already gone.
    if (!answer.ok && answer.status !== 404) {
      throw new Error(`the relay answered ${answer.status} to removing a computer an earlier run left`);
    }
  }
  const remaining = await listHosts(token);
  if (remaining.length) throw new Error(`the relay still lists ${remaining.length} of this test's computers, so nothing was registered`);
  return left.length ? `removed ${left.length} left by an earlier run` : "no computers left by an earlier run";
}

/** The release's plxd for this OS, checked against its SHA-256, at `dir/plxd`. */
async function downloadPlxd(release, dir) {
  const os = { linux: "linux", darwin: "macos" }[process.platform];
  if (!os) throw new Error(`no plxd to test on ${process.platform}`);
  const { url, sha256 } = await withSha256(pickAsset(release, os, process.arch, true));
  const answer = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!answer.ok) throw new Error(`downloading it answered ${answer.status}`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("its SHA-256 doesn't match the release's");
  const path = join(dir, "plxd");
  writeFileSync(path, bytes);
  chmodSync(path, 0o755);
  return path;
}

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** A UUIDv7, the form plxd takes for a new orchestrator's id. */
function uuid7() {
  const hex = Date.now().toString(16).padStart(12, "0") + randomBytes(10).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
}

/** A git repository for the orchestrator whose creation gives a stream an event to replay. */
function makeRepo(path) {
  mkdirSync(path);
  const git = (...args) => execFileSync("git", ["-c", "user.name=probe", "-c", "user.email=probe@example.com", ...args], { cwd: path, stdio: "ignore" });
  git("init", "-q", "--initial-branch=main");
  git("commit", "-q", "--allow-empty", "-m", "probe");
}

/** Keeps the end of a child's stderr, which says why it stopped. */
function stderrOf(child) {
  let said = "";
  child.stderr.on("data", (chunk) => (said = (said + chunk).slice(-500)));
  return () => said.trim();
}

/**
 * One new stream: `dial`, a plxd dial over the relay, timed from its start. Each stage row names the
 * dial, `relay` or `app`. Answers the open connection, whether the dial opened the relay's
 * connection during the head start, and `carried`, each route the session has moved to so far.
 */
async function openStream(dial, token, stages = [], kind = "relay") {
  const started = performance.now();
  const child = dial(token);
  let diagnostic = "";
  const carried = [];
  child.stderr.on("data", (chunk) => {
    diagnostic = (diagnostic + chunk).slice(-8192);
    const lines = diagnostic.split("\n");
    diagnostic = lines.pop();
    for (const line of lines) {
      const moved = /^plxd dial: carried over (relay|udp|direct)\b/.exec(line);
      // The same route again only adds why there's no direct one.
      if (moved && moved[1] !== carried.at(-1)) carried.push(moved[1]);
      const match = /^(connect-(?:server-)?timing) ([a-z_]{1,40}) (\d{1,6}\.\d{3})$/.exec(line);
      if (match && stages.length < 64) stages.push({ dial: kind, kind: match[1], stage: match[2], ms: Number(match[3]), observedMs: ms(performance.now() - started) });
    }
  });
  const said = stderrOf(child);
  const exited = new Promise((_, reject) =>
    child.once("exit", (code) => reject(new Error(`plxd dial exited ${code}: ${said()}`))),
  );
  // plxd says so on the line before `connected over` when the relay's connection opened early.
  let early = false;
  let kept = false;
  const connected = new Promise((resolve) => {
    let text = "";
    child.stderr.on("data", (chunk) => {
      text += chunk;
      early ||= text.includes("opened the relay's connection during the head start");
      kept ||= text.includes("took the relay connection this computer's plxd kept open");
      if (text.includes("connected over relay:")) resolve(performance.now() - started);
    });
  });
  const firstEvent = new Promise((resolve) => {
    let text = "";
    child.stdout.on("data", (chunk) => {
      text += chunk;
      if (text.includes('"method":"events/event"')) resolve(performance.now() - started);
      text = text.slice(-30);
    });
  });
  // Handle exit even when an RPC fails before the next race with this promise.
  exited.catch(() => {});
  let app;
  try {
    // The first subscription goes behind `initialize`, as the apps send it (PLX-1480).
    // Keep attach's own health calls out of the runs that time every call, even on a slow connection.
    const keepaliveMs = sixSockets || options.routes ? 15 * 60_000 : undefined;
    app = await within(30_000, "the stream's first answer", Promise.race([attach(child, { subscribe: { after: 0 }, keepaliveMs }), exited]));
    const connectMs = await within(30_000, "connecting", Promise.race([connected, exited]));
    await app.subscribed;
    const firstEventMs = await within(30_000, "the first event", Promise.race([firstEvent, exited]));
    return { app, connectMs, firstEventMs, stages, early, kept, started, carried };
  } catch (error) {
    if (app) app.close();
    else child.kill();
    throw error;
  }
}

/** How long a session has to move to the UDP relay, which plxd starts once it's connected. */
const MOVE_MS = 30_000;

/**
 * `--routes`: opens each of the ways a call can go, for [`timeRoutes`]. `dial` starts a dial with
 * more environment, and `t3` has T3's `base` address and session token.
 */
async function openers(dial, token, onLost, t3) {
  const [stunAddress] = await resolve4("turn.cloudflare.com");
  const connection = ({ app, carried }, expected) => ({
    call: () => within(15_000, "a round trip", app.call("host/health")),
    close: () => app.close(),
    left: () => (carried.join() === expected ? undefined : `the session went to ${carried.join(", ")}`),
  });
  return {
    stun: async () => {
      const { call, close } = await openStun(stunAddress, [3478, 443], onLost);
      return { call: () => within(15_000, "a STUN round trip", call()), close };
    },
    relay: async () => {
      await sleep(GAP_MS);
      return connection(await openStream((relayToken) => dial(relayToken, { PLXD_DISABLE_DIRECT: "1" }), token), "");
    },
    udp: async () => {
      await sleep(GAP_MS);
      const opened = await openStream((relayToken) => dial(relayToken), token);
      const { app, carried } = opened;
      try {
        // plxd names the new route ahead of the next message, so this keeps asking.
        for (const deadline = Date.now() + MOVE_MS; carried.at(-1) !== "udp"; await sleep(250)) {
          if (carried.at(-1) === "direct") throw new Error("the two ends reached each other directly, so the UDP relay can't be timed here");
          if (Date.now() > deadline) throw new Error(`the session didn't move to the UDP relay in ${MOVE_MS / 1000} s. Does ${relay} give out TURN credentials?`);
          await within(15_000, "a round trip", app.call("host/health"));
        }
      } catch (error) {
        app.close();
        throw error;
      }
      return connection(opened, carried.join());
    },
    ...(t3 && {
      t3: async () => {
        const session = openSocket(t3.base, await within(30_000, "T3's ticket", ticket(t3.base, t3.token)));
        await within(30_000, "T3's socket", session.opened);
        return { call: () => within(15_000, "a T3 round trip", probe(session)), close: () => session.socket.close() };
      },
    }),
  };
}

/** This Mac's Wi-Fi signal and noise, such as `-60 dBm / -89 dBm`, or undefined with neither. */
function wifi() {
  if (process.platform !== "darwin") return undefined;
  try {
    const said = execFileSync("system_profiler", ["SPAirPortDataType"], { encoding: "utf8", timeout: 30_000 });
    return /Current Network Information:[^]*?Signal \/ Noise: ([-\d]+ dBm \/ [-\d]+ dBm)/.exec(said)?.[1];
  } catch {
    return undefined;
  }
}

async function approve(host, code, signal) {
  let state = await host.call("access/get");
  while (!state.pending?.code) {
    state = await within(30_000, "the request's code", host.call("access/get", { after: state.version }));
  }
  if (state.pending.code !== code) throw new Error("the host and the device show different codes");
  signal?.throwIfAborted();
  await host.call("access/approve", { request: state.pending.id });
}

/** Only the operator crosses between machines. Neither side needs the other's session. */
async function waitForClient(host, hostId, signal) {
  signal.throwIfAborted();
  const input = createInterface({ input: process.stdin, terminal: false, signal });
  const lines = input[Symbol.asyncIterator]();
  try {
    console.error(`Start the client with --host-id=${hostId}. Type its six digits here within 5 minutes.`);
    const { value } = await within(300_000, "waiting for the client", lines.next());
    if (!/^\d{6}$/.test(value)) throw new Error("approval cancelled");
    await approve(host, value, signal);
    console.error("Approved. Press Enter when the client finishes (30 minute limit).");
    if ((await within(1_800_000, "waiting for the run", lines.next())).done) throw new Error("host interrupted");
  } finally {
    input.close();
  }
}

/**
 * The real thing with the test account: sign-in, a throwaway host running this release's plxd, a
 * new device's approval on it, then streams through the relay. Answers whether the account can be
 * used, so relay-objects stays off one that can't.
 */
async function checkSignedIn(release, signal) {
  let token;
  if (!(await check("Sign-in: Clerk gives a token for the expected test account", async () => {
    if (!expectedUser) throw new Error(`PROBE_CLERK_USER_ID isn't set, so nothing says which account is the test account (${SETUP_ISSUE})`);
    const started = performance.now();
    token = await clerkToken();
    metrics.clerkMs = ms(performance.now() - started);
    if (userOf(token) !== expectedUser) throw new Error("the stored token isn't for the account PROBE_CLERK_USER_ID names, so nothing was registered");
  }))) return false;
  if (!role && !(await check("Sign-in: only this test's computers, and old ones are gone", () => sweep(token)))) return false;

  if (role && !(await check("Sign-in: isolated test account", async () => {
    const hosts = await listHosts(token);
    if (role === "host") {
      if (hosts.length) throw new Error("the test account must be empty");
    } else if (hosts.length !== 1 || hosts[0].hostId !== options["host-id"] || hosts[0].name !== PROBE_NAME || !hosts[0].online) {
      throw new Error("expected only the specified online probe host");
    }
  }))) return false;

  // Keep plxd.sock inside the data directory even on macOS (103-byte limit).
  const unixSocket = process.platform !== "win32";
  const base = join(tmpdir(), "relay-probe-");
  const tooLong = unixSocket && Buffer.byteLength(base + "XXXXXX/client/plxd.sock") > 103;
  const scratch = mkdtempSync(tooLong ? "/tmp/relay-probe-" : base);
  const [hostDir, clientDir, repo] = ["host", "client", "repo"].map((name) => join(scratch, name));
  const servers = [];
  let host, client;
  let hostId = options["host-id"];
  try {
    let plxd = options.plxd;
    if (!plxd && !(await check(`Host: download ${release.tag_name}'s plxd`, async () => {
      plxd = await downloadPlxd(release, scratch);
    }))) return true;
    // The release's plxd takes the test account's tokens, whatever instance it defaults to.
    const fakes = join(scratch, "bin");
    mkdirSync(fakes);
    writeFileSync(join(fakes, "tailscale"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const env = {
      ...process.env, ...plxdTrusts(clerk), HOME: scratch, PATH: `${fakes}:${process.env.PATH}`,
      // Only --routes takes a session off the relay's WebSocket, which every other run times.
      PLXD_DISABLE_DIRECT: options.routes ? undefined : "1",
      PLXD_RELAY_URL: relay, PLXD_RELAY_TOKEN: undefined, PLXD_REMOTE_ADDRESS: "127.0.0.1", PLXD_EXIT_WITH: String(process.pid),
    };

    // attach starts another, detached serve if it wins the race to the socket.
    async function start(dir) {
      const local = { ...env, PLXD_REMOTE_PORT: String(await freePort()) };
      // A terminal interrupt must leave the host up long enough to remove its registration.
      const daemon = { env: local, detached: role === "host" };
      const serve = spawn(plxd, ["serve", "--data-dir", dir], { ...daemon, stdio: "ignore" });
      await once(serve, "spawn");
      servers.push(serve);
      // Windows attach connects to a named pipe, independent of the length of the data path.
      for (const deadline = Date.now() + 15_000; unixSocket && !existsSync(join(dir, "plxd.sock")); await sleep(25)) {
        if (serve.exitCode !== null || serve.signalCode || Date.now() > deadline) throw new Error("plxd didn't open its socket");
      }
      return attach(spawn(plxd, ["attach", "--data-dir", dir], daemon));
    }
    const online = role === "client" || await check("Host: registers and comes online on the relay", async () => {
      const started = performance.now();
      signal?.throwIfAborted();
      host = await start(hostDir);
      ({ hostId } = await host.call("relay/id"));
      await host.call("host/settings/set", { deviceName: PROBE_NAME });
      signal?.throwIfAborted();
      await host.call("relay/register", { token });
      await host.call("host/settings/set", { relay: true, remote: true });
      for (const deadline = Date.now() + 60_000; ; await sleep(250)) {
        signal?.throwIfAborted();
        const state = await host.call("remote/sessions");
        if (state.relay?.connected && state.listening) break;
        if (Date.now() > deadline) throw new Error(state.relay?.problem ?? state.problem ?? "it didn't connect in 60 s");
      }
      metrics.hostOnlineMs = ms(performance.now() - started);
      const listed = (await listHosts(token)).find((listedHost) => listedHost.hostId === hostId);
      if (!listed?.online) throw new Error("the relay doesn't list it online");
    });
    if (!online) return true;

    async function createEvent() {
      makeRepo(repo);
      await host.call("orchestrator/create", { id: uuid7(), name: PROBE_NAME, repoPath: repo });
    }
    if (role === "host") {
      await check("Host: approve the client and wait for the run", async () => {
        await createEvent();
        await waitForClient(host, hostId, signal);
      });
      return true;
    }
    if (clientDaemon && !(await check("Client: local plxd is ready", async () => {
      client = await start(clientDir);
      await client.call("relay/id");
    }))) return true;

    secrets.add(hostId);
    const route = `relay:${hostId}`;
    const dial = (args, relayToken, routes = [route], more = {}) =>
      spawn(plxd, ["dial", `--account=${hostId}`, "--data-dir", clientDir, ...args, "--", ...routes], {
        stdio: "pipe",
        env: { ...env, PLXD_RELAY_TOKEN: relayToken, PLXD_CONNECT_TIMINGS: options.timings ? "1" : undefined, ...more },
      });
    const dialRelay = (relayToken) => dial([], relayToken);

    const approved = await check("Approval: a new device waits, then is approved with a matching code", async () => {
      const started = performance.now();
      const child = dial(["--sign-in", "--name", PROBE_NAME], await clerkToken());
      const said = stderrOf(child);
      child.stdin.on("error", () => {}); // An early exit is reported by nextLine.
      const out = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const nextLine = async (what) => {
        const { value } = await within(60_000, what, out.next());
        if (!value) throw new Error(`plxd dial stopped before ${what}: ${said()}`);
        return JSON.parse(value);
      };
      try {
        child.stdin.end(`${await clerkToken()}\n`);
        const asked = await nextLine("its request");
        if (asked.status !== "pending") throw new Error(`a new device should wait, but it's ${asked.status}`);
        if (role === "client") {
          if (!/^\d{6}$/.test(asked.code)) throw new Error("missing approval code");
          console.error(`Type this code on the probe host: ${asked.code}`);
        } else await approve(host, asked.code);
        const answered = await nextLine("its approval");
        if (answered.status !== "approved") throw new Error(`after approval it's ${answered.status}`);
        metrics.approvalMs = ms(performance.now() - started);
      } finally {
        child.kill();
      }
    });
    if (!approved) return true;

    if (options.routes) {
      await check(`Routes: today's relay, the UDP relay${options.t3 ? ", T3's tunnel" : ""} and plain STUN, in turn`, async () => {
        await createEvent();
        // As the app does once the codes match. plxd takes only a host approved here off the WebSocket.
        await client.call("access/merge", { approvedHosts: [hostId] });
        const t3 = options.t3 && JSON.parse(readFileSync(options.t3, "utf8"));
        if (t3) {
          secrets.add(t3.token);
          const host = await tunnelHost(t3.port, t3.home);
          secrets.add(host);
          t3.base = `https://${host}`;
        }
        const names = t3 ? [...ROUTES, "t3"] : ROUTES;
        const samples = [];
        const result = (metrics.routes = { stunLost: 0, wifiBefore: wifi(), ...(t3 && { t3Version: t3.version }) });
        metrics.samples = { routes: samples };
        try {
          const open = await openers((relayToken, more) => dial([], relayToken, undefined, more), await clerkToken(), () => result.stunLost++, t3);
          await timeRoutes(open, samples);
        } finally {
          result.wifiAfter = wifi();
          for (const name of names) {
            const values = samples.filter((sample) => sample.route === name).map((sample) => sample.ms);
            if (values.length) result[name] = exactRoundTrips(values);
          }
          result.udpOverStun = paired(samples, "udp", "stun");
          result.udpOverRelay = paired(samples, "udp", "relay");
          result.udpOverT3 = paired(samples, "udp", "t3");
        }
        return names.map((name) => `${name} ${result[name].n}`).join(", ") + " calls";
      });
      return true;
    }

    await check("Stream: connect, first event, and round trip through the relay", async () => {
      // Checked before any dial, so a computer on every stand-in's network says so (PLX-1571).
      const relayOnly = role || sixSockets;
      const standIn = relayOnly ? undefined : offNetwork(networkInterfaces());
      if (!relayOnly && !standIn) throw new Error(`this computer is on the networks of ${STAND_INS.join(", ")}, so no address stands in for a home LAN seen from elsewhere`);
      const lanRoute = standIn && `${standIn}:7341`;
      if (!role) await createEvent();
      const relayToken = await clerkToken();
      const [connect, firstEvent, appConnect, appFirstEvent, trips] = [[], [], [], [], []];
      let appEarly = 0;
      let appHeadStart = 0;
      let appMarked = 0;
      const stageSamples = [];
      // Every counted dial in attempt order, so index i is stageSamples[i], and every round trip,
      // each with its start offset from here (PLX-1584).
      const samples = { connects: [], roundTrips: [] };
      const zero = performance.now();
      const dialApp = (token) => dial([], token, [lanRoute, route]);
      try {
        await sleep(GAP_MS);
        (await openStream(dialRelay, relayToken)).app.close(); // One uncounted warm-up, as on T3.

        for (let run = 0; run < STREAMS; run++) {
          // Only the combined baseline races a synthetic LAN address against the relay.
          const kinds = relayOnly ? ["relay"] : run % 2 ? ["app", "relay"] : ["relay", "app"];
          for (const kind of kinds) {
            // As in the relay's budget test: the app connects long after plxd opened its spare stream.
            await sleep(GAP_MS);
            if (clientDaemon) await client.call("host/health");
            const stages = [];
            if (options.timings) stageSamples.push(stages);
            const opened = await openStream(kind === "app" ? dialApp : dialRelay, relayToken, stages, kind);
            const { app } = opened;
            const sample = { dial: kind, kept: opened.kept, atMs: ms(opened.started - zero), connectMs: ms(opened.connectMs), firstEventMs: ms(opened.firstEventMs), ...slowestGap(stages) };
            samples.connects.push(sample);
            console.log(`      ${kind} ${run + 1}/${STREAMS} ${connectLine(sample)}`);
            if (kind === "app") {
              appConnect.push(opened.connectMs);
              appFirstEvent.push(opened.firstEventMs);
              if (opened.early) appEarly++;
              // The relay route's turn against the dial's start: about 0, or the 200 ms head start.
              // A plxd from before PLX-1549 marks no turn, so its dials count toward neither.
              const at = (name) => stages.find((row) => row.kind === "connect-timing" && row.stage === name)?.ms;
              const [turn, start] = [at("relay_route_start"), at("dial_start")];
              if (turn !== undefined && start !== undefined) {
                appMarked++;
                if (turn - start >= 100) appHeadStart++;
              }
              app.close();
              continue;
            }
            connect.push(opened.connectMs);
            firstEvent.push(opened.firstEventMs);
            try {
              if (sixSockets || run === STREAMS - 1) {
                const warmup = app.call("host/health");
                await (sixSockets ? within(15_000, "the warm-up", warmup) : warmup);
                for (let trip = 0; trip < ROUND_TRIPS; trip++) {
                  if (sixSockets && trip > 0 && trip % 10 === 0) await sleep(1450);
                  await sleep(100);
                  const sent = performance.now();
                  await within(15_000, "a round trip", app.call("host/health"));
                  const duration = performance.now() - sent;
                  trips.push(duration);
                  samples.roundTrips.push({ ...(sixSockets && { run, trip }), atMs: ms(sent - zero), ms: sixSockets ? duration : ms(duration) });
                }
              }
            } finally {
              app.close();
            }
          }
        }
      } finally {
        // A failed attempt must not discard earlier measurements or its own stage evidence.
        if (options.timings) metrics.stages = stageSamples;
        metrics.samples = samples;
        const named = [["connect", connect], ["firstEvent", firstEvent], ["appConnect", appConnect], ["appFirstEvent", appFirstEvent], ["roundTrip", trips]];
        for (const [name, values] of named) {
          if (values.length) {
            metrics[name] = sixSockets && name === "roundTrip" ? exactRoundTrips(values) : summary(values);
            metrics[`${name}Ms`] = metrics[name].medianMs;
          }
        }
        if (appConnect.length) {
          metrics.appDial = { early: appEarly, of: appConnect.length, route: lanRoute, ...(options.timings && { marked: appMarked, headStart: appHeadStart }) };
        }
      }
      if (clientDaemon) {
        await client.call("host/health");
        if (!samples.connects.some((sample) => sample.kept)) throw new Error("no counted dial took the connection kept by the client plxd");
      }
      if (sixSockets) return `${STREAMS} relay sockets with ${ROUND_TRIPS} round trips each`;
      return `medians of ${STREAMS} streams of each dial and ${ROUND_TRIPS} round trips`;
    });
    return true;
  } finally {
    if (role !== "client") await check("Cleanup: the throwaway host leaves the account", async () => {
      if (!host || !hostId) return "there was no host";
      const fresh = await clerkToken();
      await host.call("relay/remove", { token: fresh, hostId });
      const left = (await listHosts(fresh)).filter((listedHost) => listedHost.hostId === hostId);
      if (left.length) throw new Error("the relay still lists it");
    });
    client?.close();
    host?.close();
    for (const serve of servers) {
      if (serve.exitCode !== null || serve.signalCode) {
        await check("Daemon lifetime", () => { throw new Error("plxd stopped before cleanup"); });
        continue;
      }
      const gone = new Promise((resolve) => serve.once("exit", resolve));
      serve.kill();
      await within(15_000, "plxd stopping", gone).catch(() => serve.kill("SIGKILL"));
    }
    rmSync(scratch, { recursive: true, force: true });
  }
}

const number = (value, label) => (value === undefined ? undefined : `${label} ${value} ms`);
const line = (...parts) => parts.filter(Boolean).join(", ");
/** The usual summary rounds to whole milliseconds, which loses crossings just above 100 ms. */
function exactRoundTrips(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length;
  const middle = Math.floor(n / 2);
  const rank = (p) => sorted[Math.ceil(p * n) - 1];
  return {
    n, medianMs: n % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
    p95Ms: rank(0.95), p99Ms: rank(0.99), maxMs: sorted.at(-1),
    over100Ms: values.filter((value) => value > 100).length,
  };
}
/** A summary's tail: `p95 1108 ms, p99 1500 ms, max 2034 ms`. */
const tail = (stats) => `p95 ${stats.p95Ms} ms, p99 ${stats.p99Ms} ms, max ${stats.maxMs} ms`;
/** One connect sample: when it started, its times, and where most of its time went. */
const connectLine = ({ atMs, connectMs, firstEventMs, gap, relay: stage }) =>
  `at ${(atMs / 1000).toFixed(1)} s: ${line(
    `connect ${connectMs} ms`,
    `first event ${firstEventMs} ms`,
    gap && `slowest ${gap.stage} ${gap.ms} ms`,
    stage && `relay ${stage.stage} ${stage.ms} ms`,
  )}`;

/**
 * The samples at or over each p95, in the order they ran, so a burst, one connection, or a spread
 * shows without opening the JSON (PLX-1584).
 */
function tailLines() {
  const samples = metrics.samples;
  if (!samples) return [];
  const lines = [];
  for (const [name, dial] of [["connect", "relay"], ["appConnect", "app"]]) {
    const stats = metrics[name];
    if (!stats) continue;
    const slow = samples.connects.filter((sample) => sample.dial === dial && sample.connectMs >= stats.p95Ms);
    lines.push(`${name} at or over p95 ${stats.p95Ms} ms:`, ...slow.map((sample) => `- ${connectLine(sample)}`));
  }
  if (metrics.roundTrip) {
    const slow = samples.roundTrips.filter((trip) => trip.ms >= metrics.roundTrip.p95Ms);
    lines.push(`roundTrip at or over p95 ${metrics.roundTrip.p95Ms} ms:`, ...slow.map((trip) => `- at ${(trip.atMs / 1000).toFixed(1)} s: ${trip.ms} ms`));
  }
  return lines;
}

/** A verdict in bold, with a link to the run on GitHub, and a line for each failed check. */
function headline(verdict) {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  const run = GITHUB_RUN_ID && `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
  return [
    run ? `**${verdict}** ([run](${run}))` : `**${verdict}**`,
    "",
    ...checks.filter((item) => !item.ok).map(({ name, detail }) => `- Failed: ${name}: ${detail}`),
  ];
}

/** `--files only`'s result for the release's notes, which say nothing when no check failed. */
function reportFiles() {
  const ok = checks.every((item) => item.ok);
  mkdirSync(options.out, { recursive: true });
  writeFileSync(join(options.out, "release-files-notes.md"), ok ? "" : clean(`\n${headline("Release check: FAILED").join("\n")}\n`));
  return ok;
}

/** The results as the three files, and the job summary when there is one. */
function report(release, signedIn) {
  const ok = checks.every((item) => item.ok);
  const revokes = skipReason ? ", and an older token would make Clerk revoke the test account's tokens" : "";
  const skipped = `${withoutToken}${revokes}, so real sign-in, approval, and streams weren't tested`;
  // A run without the signed-in part didn't test sign-in, approval, or streams, so it doesn't say
  // passed, and it says why (PLX-1460).
  const outcome = ok ? (signedIn ? "passed" : "signed-in test skipped") : signedIn ? "FAILED" : "FAILED, signed-in test skipped";
  const verdict = `Connect${role ? ` ${role}` : ""} check: ${outcome}${signedIn ? "" : ` (${withoutToken})`}`;
  const objects = metrics.objects ?? {};
  const relayLine = line(
    number(objects["Worker alone (no object)"], "Worker"),
    number(objects["stream, new object (no spare)"], "new stream"),
    number(objects["stream, existing object (spare)"], "spare stream"),
    number(objects["new named object"], "new named object"),
    number(objects["existing named object"], "existing named object"),
    number(metrics.tlsMs, "TLS"),
  );
  const accountLine = line(
    number(metrics.connectMs, "connect"),
    number(metrics.firstEventMs, "first event"),
    number(metrics.roundTripMs, "round trip"),
    number(metrics.approvalMs, "approval"),
    metrics.connect && `connect ${tail(metrics.connect)}`,
    metrics.firstEvent && `first event ${tail(metrics.firstEvent)}`,
    metrics.roundTrip && `round trip ${tail(metrics.roundTrip)}`,
    sixSockets && metrics.roundTrip && `${metrics.roundTrip.over100Ms} of ${metrics.roundTrip.n} round trips over 100 ms`,
  );
  // The app's dial away from home, which T3 has no counterpart for. Its own line, so `connect`
  // above stays the relay-only dial every earlier run timed (PLX-1549).
  const appDial = metrics.appDial;
  // On macOS and Linux a plxd from PLX-1553 on starts the relay at once beside the stand-in, so no
  // head start and no early connection is what it should show (PLX-1571). Only dials that mark the
  // relay's turn say whether it waited.
  const { marked, headStart } = appDial ?? {};
  const turnLine =
    marked === 0
      ? "this plxd doesn't mark the relay's turn, so whether it waited a head start isn't known"
      : marked !== undefined &&
        line(
          headStart ? `the relay waited a head start on ${headStart} of ${marked}` : `the relay started at once on each of ${marked}`,
          marked < appDial.of && `${appDial.of - marked} of ${appDial.of} didn't mark the relay's turn`,
        );
  const appLine = metrics.appConnect && line(
    `connect ${metrics.appConnectMs} ms, ${tail(metrics.appConnect)}`,
    `first event ${metrics.appFirstEventMs} ms, ${tail(metrics.appFirstEvent)}`,
    turnLine,
    appDial.early > 0 && `the relay's connection opened early on ${appDial.early} of ${appDial.of}`,
  );

  const routeNames = { relay: "Today's relay", stun: "Plain STUN, two round trips", udp: "UDP relay", t3: "T3's tunnel" };
  const routeLines = Object.entries(routeNames).filter(([name]) => metrics.routes?.[name]).map(([name, title]) => {
    const { n, medianMs, p95Ms, maxMs, over100Ms } = metrics.routes[name];
    return `- ${title}: median ${medianMs.toFixed(3)} ms, p95 ${p95Ms.toFixed(3)} ms, max ${maxMs.toFixed(3)} ms, ${over100Ms} of ${n} over 100 ms`;
  });
  for (const [name, title] of [["udpOverStun", "plain STUN"], ["udpOverRelay", "today's relay"], ["udpOverT3", "T3's tunnel"]]) {
    const difference = metrics.routes?.[name];
    if (!difference) continue;
    const { rounds, medianMs, p25Ms, p75Ms, faster } = difference;
    routeLines.push(`- UDP relay minus ${title}, by round of blocks: median ${medianMs.toFixed(3)} ms, middle half ${p25Ms.toFixed(3)} to ${p75Ms.toFixed(3)} ms, faster in ${faster} of ${rounds}`);
  }
  const { wifiBefore, wifiAfter, stunLost } = metrics.routes ?? {};
  if (routeLines.length) routeLines.push(`- STUN requests lost: ${stunLost}. Wi-Fi signal and noise: ${wifiBefore ?? "unknown"} before, ${wifiAfter ?? "unknown"} after`);

  const notes = [
    ...headline(verdict),
    relayLine && `- Relay: ${relayLine}`,
    signedIn ? accountLine && `- Signed in: ${accountLine}` : `- Signed-in test skipped: ${skipped}`,
    signedIn && appLine && `- App dial away from home (a LAN route off this computer's networks, then the relay): ${appLine}`,
    ...routeLines,
  ].filter((text, index) => text || index === 1);

  const table = [
    `## ${verdict}`,
    "",
    `${relay}, ${new Date().toISOString()}${plxdSha256 ? `, local plxd SHA-256 ${plxdSha256}` : release ? `, ${release.tag_name}` : ""}`,
    "",
    ...(signedIn ? [] : [`**Signed-in test skipped:** ${skipped}. ${skipReason ? "See PLX-1460" : `Setup is on ${SETUP_ISSUE}`}.`, ""]),
    ...(rotated ? ["Clerk rotated the refresh token on this run.", ""] : []),
    "| Check | Result | Detail |",
    "| --- | --- | --- |",
    ...checks.map(({ name, ok: passed, detail }) => `| ${name} | ${passed ? "ok" : "**FAILED**"} | ${detail.replaceAll("|", "/")} |`),
    "",
    "| Number | Milliseconds |",
    "| --- | --- |",
    ...Object.entries({ ...metrics, stages: undefined, samples: undefined, objects: undefined, ...objects })
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `| ${name} | ${typeof value === "object" ? JSON.stringify(value) : value} |`),
    "",
    ...tailLines(),
    "",
  ];

  const device = { role: role ?? "combined", os: process.platform, arch: process.arch, network, clientDaemon, plxdSha256 };
  const sampling = role === "host" ? undefined : options.routes ? { ...SAMPLING, discardedPerConnection: 1 } : {
    connects: STREAMS, trips: sixSockets ? STREAMS * ROUND_TRIPS : ROUND_TRIPS, gapMs: GAP_MS,
    warmups: 1, ...(sixSockets && { tripsPerSocket: ROUND_TRIPS, rpcWarmupsPerSocket: 1 }),
  };
  const json = { device, sampling, at: new Date().toISOString(), relay, release: plxdSha256 ? undefined : release?.tag_name, ok, signedIn, rotated, checks, metrics };
  mkdirSync(options.out, { recursive: true });
  writeFileSync(join(options.out, "relay-probe.json"), clean(`${JSON.stringify(json, null, 2)}\n`));
  writeFileSync(join(options.out, "relay-probe.md"), clean(table.join("\n")));
  writeFileSync(join(options.out, "relay-probe-notes.md"), clean(`${notes.join("\n")}\n`));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, clean(table.join("\n")));
  const slow = tailLines();
  if (slow.length) console.log(`\n${clean(slow.join("\n"))}`);
  console.log(`\n${clean(notes.join("\n"))}`);
  return ok;
}

let release;
if (role || options.routes) {
  const controller = new AbortController();
  if (role === "host") {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => controller.abort());
  }
  await checkSignedIn(undefined, controller.signal);
  process.exit(report(undefined, true) ? 0 : 1);
}
if (options.files !== "only") {
  if (new URL(relay).protocol === "https:") await check("TLS: the relay's certificate and version", checkTls);
  await checkRoutes();
}
await check("Release: found", async () => {
  // Twice, since release.yml asks for a release published seconds earlier.
  release = await findRelease(options.tag).catch(() => sleep(15_000).then(() => findRelease(options.tag)));
  return release.tag_name;
});
if (release && options.files !== "later") await checkAssets(release);
if (options.files === "only") process.exit(reportFiles() ? 0 : 1);

const signedIn = Boolean(refreshToken);
let usable = false;
let token;
if (signedIn && release) {
  usable = await checkSignedIn(release);
  if (usable) token = await clerkToken().catch(() => undefined);
} else if (!signedIn) {
  const where = process.env.GITHUB_ACTIONS ? (skipReason ? "::warning::" : "::notice::") : "";
  console.log(`${where}Signed-in test skipped: ${withoutToken} (${skipReason ? "PLX-1460" : SETUP_ISSUE}).`);
}
// A normal run may skip sign-in. An explicit six-socket run needs all 300 measured replies.
if (sixSockets) await check("Stream: complete six-socket sample", () => {
  const { connects = [], roundTrips = [] } = metrics.samples ?? {};
  const total = STREAMS * ROUND_TRIPS;
  const complete = connects.length === STREAMS && connects.every(({ dial }) => dial === "relay") &&
    roundTrips.length === total && roundTrips.every(({ run, trip, ms }, i) =>
      run === Math.floor(i / ROUND_TRIPS) && trip === i % ROUND_TRIPS && Number.isFinite(ms));
  if (!complete) throw new Error(`incomplete: ${connects.length}/${STREAMS} sockets, ${roundTrips.length}/${total} round trips`);
  const { medianMs, p95Ms, over100Ms } = metrics.roundTrip;
  return `median ${medianMs} ms, p95 ${p95Ms} ms, ${over100Ms} of ${total} over 100 ms`;
});
await checkObjects(token);
if (usable) {
  await check("Cleanup: the test account has no computers left", async () => {
    const left = await listHosts(await clerkToken());
    if (left.length) throw new Error(`the relay still lists ${left.length}, which the next run tries to remove`);
  });
}

process.exit(report(release, signedIn) ? 0 : 1);
