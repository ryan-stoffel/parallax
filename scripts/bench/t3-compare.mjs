#!/usr/bin/env node
// Times T3 Connect and the Parallax relay from this computer, on whatever network it's on (PLX-1167,
// weakness 5 of PLX-1347). Run it on each network being compared.
//
// Once per computer, enroll the relay's test account into a local file. Open the link it prints in
// a private window and sign in as the test account:
//
//     node scripts/bench/relay-probe-enroll.mjs --file ~/.config/parallax/probe-token
//
// Then, on each network:
//
//     node scripts/bench/t3-compare.mjs --token-file ~/.config/parallax/probe-token --out t3-compare.jsonl
//
// Other options: [--parallax-tag <exact-release-tag>] [--gap-ms 2200] [--plxd <path>] [--parallax-only] [--client-daemon]
// --plxd times a plxd built here instead of a release's. --parallax-only skips T3, for comparing
// two Parallax builds on one network. --serve <file> times nothing: it keeps T3 linked for up to an
// hour, or until Ctrl+C, and writes how to reach it to <file>, mode 0600 and deleted at the end, for
// relay-probe.mjs --routes --t3 <file> (PLX-1994). Once the sign-in is approved it stays signed in
// even when something fails, so a second try needs no second approval.
// Sampling gap defaults to 2200 ms on both sides to respect the relay's 30 opens/minute, and can't
// go under 2000 ms. Other options: [--connects 30] [--trips 50] [--version latest]. For the tail,
// `--connects 60 --trips 200` keeps the same rate and took 7 minutes on the Parallax side on staging.
//
// T3 side: it signs in with T3's device grant, which prints a link and a code to approve, and links
// one computer, which holds one of the T3 account's 3 free slots while it runs. It runs `t3 serve` in
// the foreground with its own T3CODE_HOME, so a real ~/.t3 and any background service stay untouched,
// and with no provider CLI on PATH, so no AI usage. It times this computer reaching that server
// through its Cloudflare tunnel, then unlinks, signs out, and deletes the home. With T3CODE_HOME set
// it uses that home and keeps it. Both ends of the tunnel are on this computer, so a slow network
// counts twice. t3-tunnel.mjs finds the tunnel. When it doesn't answer within 4 minutes, the error
// names the last step reached and T3's own verdict from `t3 connect status`.
//
// A connect is a ticket POST on a new connection, then a WebSocket on another, which is T3's path for
// a client that already holds a session. It skips the relay call a client makes to get its first
// session. The first event is the first chunk of subscribeServerLifecycle, and a round trip is
// server.probe on one open socket.
//
// Each product's JSONL line keeps its medians, nearest-rank p95 and p99, and max, and in `samples`
// every connect and round trip with its start offset (PLX-1584), so the two tails compare.
//
// Parallax side: it runs relay-probe.mjs. With --token-file, relay-probe signs in as the test
// account with that file's refresh token and times a real stream to a throwaway computer. A token
// Clerk rotates is written back to the same file. The test account's id comes from the repo
// variable PROBE_CLERK_USER_ID through `gh`, which is where enroll reads it, unless the environment
// sets PROBE_CLERK_USER_ID. The file is its own Clerk session, so CI's stored token isn't rotated
// away. With no token, relay-probe times only the relay's Worker and
// stream objects, not a stream to a computer (PLX-1385).
//
// Nothing printed or written holds a token or ticket, and the tunnel's name stays out of the results.
// A failure or crash at any point still signs out, stops T3, and removes the temporary home.
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve as absolute } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { replacePrivately } from "./private-file.mjs";
import { openSocket, probe, ticket } from "./t3-socket.mjs";
import { tunnelHost } from "./t3-tunnel.mjs";
import { count, summary } from "./timing-summary.mjs";

const { values: options } = parseArgs({
  options: {
    connects: { type: "string", default: "30" },
    trips: { type: "string", default: "50" },
    timings: { type: "boolean", default: false },
    "parallax-tag": { type: "string" },
    plxd: { type: "string" },
    "client-daemon": { type: "boolean" },
    "parallax-only": { type: "boolean", default: false },
    "gap-ms": { type: "string", default: "2200" },
    version: { type: "string", default: "latest" },
    out: { type: "string" },
    "token-file": { type: "string" },
    serve: { type: "string" },
  },
});

count(options.connects, "connects");
count(options.trips, "trips");
count(options["gap-ms"], "gap-ms", 60000, 2000);

// Read before T3 starts, so a missing file or account fails in seconds, not after T3's run.
const probeEnv = {};
if (options["token-file"]) {
  const tokenFile = absolute(options["token-file"]);
  let token = "";
  try {
    token = readFileSync(tokenFile, "utf8").trim();
  } catch {}
  if (!token) {
    console.error(`No token in ${tokenFile}. Run: node scripts/bench/relay-probe-enroll.mjs --file ${tokenFile}`);
    process.exit(1);
  }
  let user = process.env.PROBE_CLERK_USER_ID?.trim();
  if (!user) {
    const variable = spawnSync("gh", ["variable", "get", "PROBE_CLERK_USER_ID", "--repo", "ryan-stoffel/parallax"], { encoding: "utf8" });
    user = variable.status === 0 ? variable.stdout.trim() : "";
  }
  if (!user) {
    console.error("Set PROBE_CLERK_USER_ID, or the repo variable of that name, to the test account's Clerk user id.");
    process.exit(1);
  }
  Object.assign(probeEnv, { PROBE_CLERK_REFRESH_TOKEN: token, PROBE_ROTATED_FILE: tokenFile, PROBE_CLERK_USER_ID: user });
}

const scratch = mkdtempSync(join(tmpdir(), "t3-compare-"));
const home = process.env.T3CODE_HOME ?? join(scratch, "t3");
const fakes = join(scratch, "bin");
mkdirSync(fakes);
// T3 and plxd look at Tailscale, and a service install would need launchctl. Neither may be real.
for (const name of ["tailscale", "launchctl"]) {
  writeFileSync(join(fakes, name), "#!/bin/sh\nexit 1\n");
  chmodSync(join(fakes, name), 0o755);
}
const env = {
  ...process.env,
  T3CODE_HOME: home,
  PATH: [fakes, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
  DO_NOT_TRACK: "1",
  T3CODE_TELEMETRY_ENABLED: "false",
  NO_COLOR: "1",
};

/** How long `--serve` keeps T3 linked, which is how long its session token lasts. */
const HOLD_MS = 60 * 60_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const secrets = new Set();
function clean(text) {
  let cleaned = String(text).replace(/wsTicket=[^&\s"]+/g, "wsTicket=[ticket]");
  for (const secret of secrets) cleaned = cleaned.replaceAll(secret, "[secret]");
  return cleaned;
}

function within(limit, what, work) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took over ${limit / 1000} s`)), limit);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Runs to the end with the terminal attached, for a sign-in that prints a link and may ask to install cloudflared. */
function attached(command, args, childEnv = env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: childEnv, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${args.join(" ")} exited ${code}`))));
  });
}

/** The output of a `t3` command, with its logs thrown away. */
const quiet = (t3, args) =>
  new Promise((resolve, reject) => {
    execFile(t3, [...args, "--log-level", "error"], { env }, (error, stdout) =>
      error ? reject(new Error(`t3 ${args[0]} ${args[1]} failed`)) : resolve(stdout),
    );
  });

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/**
 * What `t3 connect status` says of the tunnel. T3's status and cause are labels such as
 * "unreachable" and "dns_failed", and anything else is left out, so no hostname can be printed.
 */
async function connectVerdict() {
  const label = (/** @type {unknown} */ value) => (typeof value === "string" && /^[a-z_]{1,40}$/.test(value) ? value : null);
  try {
    const { reachability } = JSON.parse(await within(60_000, "t3 connect status", quiet(t3, ["connect", "status", "--json"])));
    if (!reachability) return "T3 didn't check the tunnel";
    const cause = label(reachability.cause);
    return `T3 says it's ${label(reachability.status) ?? "in an unknown state"}${cause ? ` (${cause})` : ""}`;
  } catch {
    return "T3's own status couldn't be read";
  }
}

/** Starts `t3 serve` in the empty folder `work` and waits until it answers. Its output holds a pairing token, so it goes nowhere. */
async function serve(work, port) {
  server = spawn(t3, ["serve", "--port", String(port), "--no-browser", work], { env, stdio: "ignore" });
  const ready = () => fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`).then(({ ok }) => ok, () => false);
  for (const deadline = Date.now() + 60_000; !(await ready()); await sleep(250)) {
    if (Date.now() > deadline) throw new Error("T3 didn't start in 60 s");
  }
}

async function stopServer() {
  if (server?.exitCode !== null) return;
  const stopped = new Promise((resolve) => server.once("exit", resolve));
  server.kill("SIGTERM");
  await within(15_000, "stopping T3", stopped).catch(() => server.kill("SIGKILL"));
}

/** A session token for the running server. */
async function sessionToken() {
  const issued = await quiet(t3, ["auth", "session", "issue", "--token-only", "--ttl", "1h", "--label", "t3-compare"]);
  const token = issued.split("\n").find((line) => line.trim() && !line.includes(" ")).trim();
  secrets.add(token);
  return token;
}

/**
 * Does all it can before the sign-in, whose code lasts about 10 minutes: starts T3 on this computer
 * alone, has it install its tunnel client, which `connect link` would ask about on a terminal, and
 * makes one call.
 */
async function prepare(work, port) {
  await serve(work, port);
  const base = `http://127.0.0.1:${port}`;
  const local = openSocket(base, await within(30_000, "the ticket", ticket(base, await sessionToken())));
  await within(30_000, "the socket", local.opened);
  const installed = new Promise((resolve, reject) =>
    local.call("cloud.installRelayClient", ({ _tag, exit }) => {
      if (_tag !== "Exit") return;
      if (exit?._tag === "Success") resolve();
      else reject(new Error("T3 couldn't install its tunnel client"));
    }),
  );
  await within(300_000, "installing T3's tunnel client", installed);
  await within(15_000, "a round trip", probe(local));
  local.socket.close();
  await stopServer();
}

async function connectOnce(base, token) {
  const start = performance.now();
  const session = openSocket(base, await within(30_000, "the ticket", ticket(base, token)));
  await within(30_000, "the socket", session.opened);
  const connectMs = performance.now() - start;
  const firstEvent = new Promise((resolve, reject) =>
    session.call("subscribeServerLifecycle", ({ _tag }) => {
      if (_tag === "Chunk") resolve(performance.now() - start);
      else if (_tag === "Exit") reject(new Error("the lifecycle stream ended"));
    }),
  );
  return { session, connectMs, firstEventMs: await within(30_000, "the first event", firstEvent) };
}

/**
 * Times `connects` connects with their first events, then `trips` round trips on one socket, and
 * keeps each with its start offset from the first warm-up, as relay-probe.mjs does.
 */
async function measure(base, token) {
  const [connects, firstEvents, trips] = [[], [], []];
  const samples = { connects: [], roundTrips: [] };
  const zero = performance.now();
  // One warm-up, not counted, so a cold DNS lookup doesn't land in the samples.
  (await connectOnce(base, token)).session.socket.close();
  for (let run = 0; run < Number(options.connects); run++) {
    await sleep(Number(options["gap-ms"]));
    const started = performance.now();
    const { session, connectMs, firstEventMs } = await connectOnce(base, token);
    connects.push(connectMs);
    firstEvents.push(firstEventMs);
    samples.connects.push({ atMs: Math.round(started - zero), connectMs: Math.round(connectMs), firstEventMs: Math.round(firstEventMs) });
    session.socket.close();
  }
  const { session } = await connectOnce(base, token);
  await probe(session);
  for (let trip = 0; trip < Number(options.trips); trip++) {
    await sleep(100);
    const sent = performance.now();
    await within(15_000, "a round trip", probe(session));
    trips.push(performance.now() - sent);
    samples.roundTrips.push({ atMs: Math.round(sent - zero), ms: Math.round(trips.at(-1)) });
  }
  session.socket.close();
  return { connect: summary(connects), firstEvent: summary(firstEvents), roundTrip: summary(trips), samples };
}

let server;
let t3;
let linked = false;
let approved = false;
let cleaning;
/** Unlinks while the server still runs, so its tunnel stops, then stops the server and removes what this made. Runs once. */
function cleanUp() {
  cleaning ??= unlinkAndStop();
  return cleaning;
}
async function unlinkAndStop() {
  if (linked && t3) {
    linked = false;
    // Logout exits 0 even when the relay refused, so its words are the only sign the computer left.
    const said = await within(60_000, "signing out", quiet(t3, ["connect", "logout"])).catch((error) => clean(error.message));
    console.log(
      said.includes("Revoked the relay-side environment record")
        ? "T3 Connect: this computer is unlinked and signed out."
        : "T3 Connect: signed out here, but the relay didn't confirm the unlink. Deregister this computer on T3's account page, under T3 Connect.",
    );
  }
  await stopServer();
  if (options.serve) rmSync(options.serve, { force: true });
  rmSync(scratch, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => cleanUp().finally(() => process.exit(130)));
}
// Anything thrown outside the try below, as in an event handler, still signs out and stops T3. Only
// the error's name is printed, since its message can quote what a server sent.
for (const event of ["uncaughtException", "unhandledRejection"]) {
  process.on(event, (error) => {
    console.error(`t3-compare crashed (${error?.name ?? "unknown error"}), so it's cleaning up and stopping.`);
    cleanUp().finally(() => process.exit(1));
  });
}

let failed = false;
/** T3's numbers, for the comparison after Parallax's run. */
let t3Results;
if (options["parallax-only"]) {
  console.log("--parallax-only, so T3 isn't timed.");
  await cleanUp();
} else try {
  // Only this step sees the real PATH, since npx needn't sit beside node. It just downloads T3.
  await attached("npx", ["--yes", `t3@${options.version}`, "--version"], { ...env, PATH: `${env.PATH}:${process.env.PATH}` });
  const version = readdirSync(join(home, "runtime", "versions")).filter((name) => !name.includes(".staging")).at(-1);
  t3 = join(home, "runtime", "versions", version, "t3");
  const work = join(scratch, "work");
  mkdirSync(work);
  const port = await freePort();
  await prepare(work, port);
  linked = true;
  await attached(t3, ["connect", "link", "--headless"]);
  approved = true;

  await serve(work, port);
  if (options.serve) {
    const token = await within(60_000, "T3's session token", sessionToken());
    replacePrivately(options.serve, JSON.stringify({ version, home, port, token }));
    console.log(`T3 ${version} is linked for up to an hour. Ctrl+C unlinks it.`);
    const stopped = new Promise((_, reject) => server.once("exit", () => cleaning || reject(new Error("T3 stopped"))));
    await Promise.race([sleep(HOLD_MS), stopped]);
    await cleanUp();
    process.exit(0);
  }

  console.log("Waiting for T3's tunnel...");
  const host = await tunnelHost(port, home).catch(async (error) => {
    throw new Error(`${error.message}. ${await connectVerdict()}`);
  });
  const base = `https://${host}`;
  const token = await sessionToken();

  console.log(`Timing T3 ${version} through its tunnel: ${options.connects} connects, ${options.trips} round trips...`);
  const results = {
    at: new Date().toISOString(),
    t3Version: version,
    route: "this computer, Cloudflare tunnel, this computer",
    sampling: { connects: Number(options.connects), trips: Number(options.trips), gapMs: Number(options["gap-ms"]), warmups: 1 },
    caveats: [
      "Both ends of the tunnel are on this computer, so a slow network counts twice.",
      "A connect skips the relay call a client makes to get its first session.",
      "Parallax includes a new dial process per connect, pinned inner TLS and DPoP. T3 uses this existing Node process and Cloudflare terminates TLS.",
      "First events and RPCs differ: T3 lifecycle/server.probe; Parallax event replay/host/health. Setup, approval and tunnel provisioning are excluded.",
      "One warm-up precedes counted connects and RPCs. OS DNS and host state may be warm. Spares are not guaranteed by a fixed gap.",
      options["client-daemon"] ? "Parallax dials share a client plxd." : "Each Parallax dial starts fresh.",
    ],
    ...(await measure(base, token)),
  };
  console.log(JSON.stringify({ ...results, samples: undefined }, null, 2));
  t3Results = results;
  if (options.out) writeFileSync(options.out, `${JSON.stringify(results)}\n`, { flag: "a" });
} catch (error) {
  failed = true;
  console.error(clean(error?.message ?? error));
  if (options.serve && approved) {
    console.error(`T3 stays signed in for 30 minutes, in ${home}. Ctrl+C unlinks it.`);
    await sleep(30 * 60_000);
  }
} finally {
  await cleanUp();
}
// It got here only by failing.
if (options.serve) process.exit(1);

console.log("\nParallax relay:");
if (!probeEnv.PROBE_CLERK_REFRESH_TOKEN && !process.env.PROBE_CLERK_REFRESH_TOKEN) {
  console.log("No --token-file, so these times stop at the relay's Worker and stream objects. They time no stream to a computer, so they aren't comparable with T3's numbers (PLX-1385).");
}
const probeFile = join(dirname(fileURLToPath(import.meta.url)), "relay-probe.mjs");
const outDir = mkdtempSync(join(tmpdir(), "t3-compare-probe-"));
try {
  execFileSync(process.execPath, [probeFile, "--out", outDir, "--connects", options.connects, "--trips", options.trips, "--gap-ms", options["gap-ms"], ...(options.timings ? ["--timings"] : []), ...(options["client-daemon"] ? ["--client-daemon"] : []), ...(options["parallax-tag"] ? ["--tag", options["parallax-tag"]] : []), ...(options.plxd ? ["--plxd", absolute(options.plxd)] : [])], {
    env: { ...process.env, ...probeEnv, PATH: env.PATH },
    stdio: "inherit",
  });
} catch {
  failed = true;
} finally {
  try {
    const result = JSON.parse(readFileSync(join(outDir, "relay-probe.json"), "utf8"));
    if (options.out) writeFileSync(options.out, `${JSON.stringify({ product: "parallax", ...result })}\n`, { flag: "a" });
    compare(result.metrics);
  } catch {}
  rmSync(outDir, { recursive: true, force: true });
}

/**
 * T3 against Parallax's relay-only dial, which like T3's connect goes straight to the relay, for
 * connect, first event, and round trip. The app's dial away from home has no T3 counterpart, since
 * it also races a LAN route, so it gets a line of its own (PLX-1549).
 */
function compare(metrics) {
  const stats = (summary) => `median ${summary.medianMs} ms, p95 ${summary.p95Ms} ms, p99 ${summary.p99Ms} ms, max ${summary.maxMs} ms`;
  for (const [title, name] of [["Connect", "connect"], ["First event", "firstEvent"], ["Round trip", "roundTrip"]]) {
    console.log(`\n${title}, compared:`);
    if (t3Results?.[name]) console.log(`  T3 through its tunnel: ${stats(t3Results[name])}`);
    if (metrics[name]) console.log(`  Parallax, the relay alone: ${stats(metrics[name])}`);
  }
  if (metrics.appConnect) {
    console.log(`\nParallax as its app dials away from home, a LAN route off this computer's networks first: ${stats(metrics.appConnect)}`);
  }
}
process.exit(failed ? 1 : 0);
