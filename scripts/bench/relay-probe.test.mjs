import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { win32, posix } from "node:path";
import vm from "node:vm";
import { count, slowestGap, summary } from "./timing-summary.mjs";

// Exercise the production sampling/check/report path without signing in or launching a daemon.
const source = readFileSync(process.env.RELAY_PROBE_SOURCE ?? new URL("./relay-probe.mjs", import.meta.url), "utf8");
const section = (start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `missing source section: ${start}`);
  return source.slice(from, to);
};
const streamCheck = section('    await check("Stream:', '\n    return true;');
const standIns = section("const STAND_INS", "\n// relay-probe.yml sets");
const helpers = [
  standIns,
  section("async function check(name, run)", "/** `work`, or an error"),
  section("function stderrOf(child)", "/**\n * The real thing"),
  section("const number =", "\nlet release;"),
].join("\n");

test("later connect/RPC failure retains completed samples and stage evidence while failing the report", async (t) => {
  // Which plxd the fake stands for: `current` (PLX-1553 on) starts the relay at once, `head-start`
  // (PLX-1549 until PLX-1553) waits 200 ms and opens the relay's connection early, and `old` (before
  // PLX-1549) marks no relay turn.
  const cases = [
    { failure: "connect", plxd: "head-start" },
    { failure: "rpc", plxd: "current" },
    { failure: "rpc", plxd: "old" },
  ];
  for (const { failure, plxd } of cases) await t.test(`${failure} fails, ${plxd} plxd`, async () => {
    let attempt = -1;
    const FAILING = 5;
    let healthCalls = 0;
    let clock = 0;
    const closed = [];
    const files = new Map();
    const checks = [];
    const metrics = {};
    const context = vm.createContext({
      checks, metrics, summary, slowestGap,
      networkInterfaces: () => ({ lo0: [{ family: "IPv4", address: "127.0.0.1", netmask: "255.0.0.0" }] }),
      options: { timings: true, out: "proof" },
      sixSockets: false, STREAMS: 3, ROUND_TRIPS: 3, GAP_MS: 1, PROBE_NAME: "fixture",
      performance: { now: () => (clock += 10) }, Buffer, console: { log() {}, error() {} },
      sleep: async () => {},
      ms: Math.round,
      role: undefined, network: undefined, clientDaemon: false, plxdSha256: undefined,
      createEvent: async () => {}, clerkToken: async () => "fake",
      within: async (_limit, what, work) => {
        if (failure === "connect" && attempt === FAILING && what === "connecting") throw new Error("connecting timed out");
        return work;
      },
      route: "relay:fixture",
      dial: (_args, _token, routes = ["relay:fixture"]) => {
        const child = new EventEmitter();
        child.stderr = new EventEmitter();
        child.stdout = new EventEmitter();
        child.attempt = ++attempt;
        child.app = routes.length > 1;
        child.kill = () => closed.push(child.attempt);
        return child;
      },
      dialRelay: (token) => context.dial([], token),
      attach: async (child) => {
        // Stage evidence also exists on the failing connect attempt.
        child.stderr.emit("data", "connect-timing dial_start 1.000\n");
        const waits = child.app && plxd === "head-start";
        if (plxd !== "old") child.stderr.emit("data", `connect-timing relay_route_start ${waits ? "201.000" : "1.500"}\n`);
        if (waits) child.stderr.emit("data", "plxd dial: opened the relay's connection during the head start\n");
        if (!(failure === "connect" && child.attempt === FAILING)) {
          child.stderr.emit("data", "connected over relay: fixture\n");
          // The first subscription went behind `initialize`, so its event comes unasked.
          child.stdout.emit("data", '{"method":"events/event"}\n');
        }
        return {
          call: async (method) => {
            if (method === "host/health" && ++healthCalls === 3) throw new Error("RPC failed");
          },
          close: () => child.kill(),
        };
      },
      process: { env: {} }, relay: "http://fixture.invalid", skipReason: undefined,
      withoutToken: "unused", rotated: false, clean: String,
      join: (...parts) => parts.join("/"), mkdirSync() {}, appendFileSync() {},
      writeFileSync: (path, data) => files.set(path, data),
    });
    await vm.runInContext(`${helpers}\n(async () => { ${streamCheck} })()`, context);
    assert.equal(checks.length, 1);
    assert.equal(checks[0].ok, false);
    assert.match(checks[0].detail, failure === "connect" ? /connecting timed out/ : /RPC failed/);
    // Attempts: 0 warm-up; run 0 relay 1, app 2; run 1 app 3, relay 4; run 2 relay 5, which fails.
    const n = failure === "connect" ? 2 : 3;
    assert.equal(metrics.connect?.n, n);
    assert.equal(metrics.firstEvent?.n, n);
    assert.equal(metrics.appConnect?.n, 2);
    assert.equal(metrics.appFirstEvent?.n, 2);
    const waited = plxd === "head-start" ? 2 : 0;
    assert.deepEqual({ ...metrics.appDial }, { early: waited, of: 2, route: "10.255.255.1:7341", marked: plxd === "old" ? 0 : 2, headStart: waited });
    assert.equal(metrics.connect.medianMs, metrics.appConnect.medianMs);
    assert.equal(metrics.stages?.length, 5);
    assert.ok(metrics.stages.every((stages) => stages.length === (plxd === "old" ? 1 : 2)));
    assert.deepEqual([...metrics.stages].map((stages) => stages[0].dial), ["relay", "app", "app", "relay", "relay"]);
    if (failure === "connect") assert.equal(metrics.roundTrip, undefined);
    else assert.deepEqual({ ...metrics.roundTrip }, { n: 1, medianMs: 10, p95Ms: 10, p99Ms: 10, maxMs: 10 }); // Excludes the warm-up and failed RPC.
    // Every counted dial that connected, in attempt order beside its stages, and each round trip.
    const { connects, roundTrips } = metrics.samples;
    assert.deepEqual([...connects].map((sample) => sample.dial), ["relay", "app", "app", "relay", "relay"].slice(0, n + 2));
    // The 200 ms head start is the slowest step of a waiting app dial, and launch is of the others.
    const slowest = (sample) => (sample.dial === "app" && waited ? "relay_route_start" : "dial_start");
    assert.ok(connects.every((sample, i) => sample.gap.stage === slowest(sample) && sample.atMs > (connects[i - 1]?.atMs ?? 0)));
    assert.equal(roundTrips.length, failure === "connect" ? 0 : 1);
    assert.deepEqual(closed, [0, 1, 2, 3, 4, 5]); // Includes the failed sampled connection.
    assert.equal(vm.runInContext("report(undefined, true)", context), false);
    const json = JSON.parse(files.get("proof/relay-probe.json"));
    assert.equal(json.ok, false); // The CLI maps this verdict to exit status 1.
    assert.equal(json.metrics.connect.n, n);
    const notes = files.get("proof/relay-probe-notes.md");
    assert.doesNotMatch(notes, /undefined|round trip 0 ms/);
    if (waited) assert.match(notes, /opened early on 2 of 2/);
    else assert.doesNotMatch(notes, /opened early/);
    const turn = {
      "head-start": /the relay waited a head start on 2 of 2/,
      current: /the relay started at once on each of 2/,
      old: /this plxd doesn't mark the relay's turn/,
    }[plxd];
    assert.match(notes, turn);
    if (plxd === "old") assert.doesNotMatch(notes, /started at once|waited a head start on/);
    assert.match(notes, /connect p95 \d+ ms, p99 \d+ ms, max \d+ ms/);
    assert.match(notes, /App dial away from home/);
  });
});

test("the app dial's LAN route is a private address on none of this computer's networks", () => {
  const offNetwork = vm.runInNewContext(`${standIns}; offNetwork`);
  const net = (address, netmask) => ({ family: "IPv4", address, netmask });
  assert.equal(offNetwork({ en0: [net("192.168.1.50", "255.255.255.0")] }), "10.255.255.1");
  // A runner on 10/16 is off 10.255/16, and one on 10/8 moves on.
  assert.equal(offNetwork({ eth0: [net("10.1.0.4", "255.255.0.0")] }), "10.255.255.1");
  assert.equal(offNetwork({ eth0: [net("10.1.0.4", "255.0.0.0")] }), "172.31.255.1");
  assert.equal(offNetwork({ a: [net("10.1.0.4", "255.0.0.0")], b: [net("172.16.0.1", "255.240.0.0")] }), "192.168.255.1");
  assert.equal(offNetwork({ a: [net("10.0.0.1", "255.0.0.0"), net("172.31.0.1", "255.255.0.0"), net("192.168.0.1", "255.255.0.0")] }), undefined);
});

test("split client counts only relay dials and fails silent fallback to standalone dial", async () => {
  for (const kept of [true, false]) {
    const checks = [], metrics = {}, reports = new Map();
    let attempts = 0;
    const context = vm.createContext({
      checks, metrics, summary, slowestGap, role: "client", network: "loopback", plxdSha256: "local-build",
      clientDaemon: true, client: { call: async () => {} }, clerkToken: async () => "fake",
      sixSockets: false, STREAMS: 1, ROUND_TRIPS: 1, GAP_MS: 1, options: { timings: true, out: "proof" },
      sleep: async () => {}, ms: Math.round, performance, within: (_limit, _what, work) => work,
      dialRelay: () => {
        attempts++;
        const child = new EventEmitter();
        child.stderr = new EventEmitter();
        child.stdout = new EventEmitter();
        return child;
      },
      attach: async (child) => {
        // The warm-up alone cannot prove that counted dials used the local daemon.
        if (attempts === 1 || kept) child.stderr.emit("data", "took the relay connection this computer's plxd kept open\n");
        child.stderr.emit("data", "connected over relay: fixture\n");
        child.stdout.emit("data", '{"method":"events/event"}\n');
        return { call: async () => {}, close() {} };
      },
      console: { log() {} }, clean: String, process: { env: {} }, relay: "http://fixture.invalid",
      skipReason: undefined, withoutToken: "unused", rotated: false,
      join: (...parts) => parts.join("/"), mkdirSync() {}, writeFileSync: (path, data) => reports.set(path, data),
    });
    const ok = await vm.runInContext(`${helpers}\n(async () => { ${streamCheck} return report(undefined, true); })()`, context);
    assert.equal(ok, kept, checks[0].detail);
    assert.equal(attempts, 2);
    const json = JSON.parse(reports.get("proof/relay-probe.json"));
    assert.equal(json.device.role, "client");
    assert.equal(json.device.plxdSha256, "local-build");
    assert.equal(json.metrics.samples.connects[0].kept, kept);
    assert.equal(json.metrics.appConnect, undefined);
    if (!kept) assert.match(checks[0].detail, /no counted dial/);
  }
});

test("discard one relay connection, then warm up and time five blocks of ten calls on each of six sockets", async () => {
  const sampling = section("const sixSockets =", "/** Private addresses");
  const complete = section('if (sixSockets) await check("Stream:', "await checkObjects(token)");
  // Descending, with both 100 and 100.25 ms. Sorting or rounding the raw samples loses evidence.
  const durations = Array.from({ length: 300 }, (_, i) => 125 - i / 4);
  for (const outcome of ["complete", "last RPC failed", "skipped"]) {
    const signedIn = outcome !== "skipped";
    const sockets = [], checks = [], files = new Map();
    let clock = 0, closed = 0, measured = 0;
    const context = {
      checks, metrics: {}, count, summary, slowestGap, signedIn,
      process: { env: { PROBE_SIX_SOCKETS: "true" } },
      options: { connects: "5", trips: "6", "gap-ms": "2200", timings: true, out: "proof" },
      role: undefined, network: undefined, plxdSha256: undefined, clientDaemon: false,
      performance: { now: () => clock }, sleep: async (ms) => { clock += ms; }, ms: Math.round,
      createEvent: async () => {}, clerkToken: async () => "fake", within: (_limit, _what, work) => work,
      dialRelay: () => Object.assign(new EventEmitter(), { stderr: new EventEmitter(), stdout: new EventEmitter() }),
      attach: async (child, { keepaliveMs }) => {
        assert.ok(keepaliveMs >= 15 * 60_000);
        assert.equal(closed, sockets.length);
        child.stderr.emit("data", "connected over relay: fixture\n");
        child.stdout.emit("data", '{"method":"events/event"}\n');
        const waits = [];
        sockets.push(waits);
        let last = clock;
        return {
          call: async (method) => {
            assert.equal(method, "host/health");
            waits.push(clock - last);
            await Promise.resolve();
            if (measured === 299 && outcome === "last RPC failed") throw new Error(outcome);
            clock += waits.length === 1 ? 999 : durations[measured++];
            last = clock;
          },
          close: () => closed++,
        };
      },
      console: { log() {} }, clean: String, relay: "https://fixture.invalid", rotated: false,
      skipReason: undefined, withoutToken: "no token", SETUP_ISSUE: "fixture",
      join: (...parts) => parts.join("/"), mkdirSync() {}, writeFileSync: (path, data) => files.set(path, data),
    };
    const ok = await vm.runInNewContext(`${helpers}\n${sampling}
      (async () => { if (signedIn) { ${streamCheck} } ${complete} return report(undefined, signedIn); })()`, context);
    const { metrics, sampling: plan } = JSON.parse(files.get("proof/relay-probe.json"));
    assert.equal(ok, outcome === "complete", JSON.stringify(checks));
    assert.deepEqual(plan, { connects: 6, trips: 300, tripsPerSocket: 50, gapMs: 2200, warmups: 1, rpcWarmupsPerSocket: 1 });
    if (!ok) assert.match(checks.at(-1).detail, signedIn ? /299\/300/ : /0\/300/);
    if (!signedIn) continue;
    const expected = [0, ...Array.from({ length: 50 }, (_, i) => i && i % 10 === 0 ? 1550 : 100)];
    assert.deepEqual(sockets, [[], ...Array(6).fill(expected)]);
    assert.equal(closed, 7);
    assert.equal(metrics.samples.connects.length, 6);
    assert.deepEqual(metrics.samples.roundTrips.map(({ run, trip, ms }) => [run, trip, ms]),
      durations.slice(0, measured).map((ms, i) => [Math.floor(i / 50), i % 50, ms]));
    if (ok) {
      assert.deepEqual(metrics.roundTrip, { n: 300, medianMs: 87.625, p95Ms: 121.25, p99Ms: 124.25, maxMs: 125, over100Ms: 100 });
      assert.match(files.get("proof/relay-probe.md"), /median 87\.625 ms, p95 121\.25 ms, 100 of 300 over 100 ms/);
    }
  }
});

test("the host approves only the pending request with the client's exact code", async () => {
  const approve = vm.runInNewContext(`${helpers}\napprove`);
  const approved = [];
  const host = { call: async (method, params) => {
    if (method === "access/get") return { pending: { id: "request", code: "012345" } };
    if (method === "access/approve") approved.push(params.request);
  } };
  await assert.rejects(approve(host, "12345"), /different codes/);
  assert.deepEqual(approved, []);
  await approve(host, "012345");
  assert.deepEqual(approved, ["request"]);
});

test("Windows attaches directly on a long temp path, while Unix waits for the short socket", async () => {
  const scratch = section("  // Keep plxd.sock", "  const [hostDir");
  const start = section("    async function start(dir)", "    const online =");
  for (const [platform, path] of [["win32", win32], ["darwin", posix]]) {
    const temp = path.join(platform === "win32" ? "C:\\Temp" : "/var/tmp", "x".repeat(110));
    const calls = [];
    const context = {
      process: { platform }, Buffer, join: path.join, tmpdir: () => temp, mkdtempSync: (prefix) => prefix + "123456",
      env: {}, role: undefined, plxd: "plxd", servers: [], freePort: () => 1234,
      spawn: (_, [command]) => calls.push(command), once() {}, attach() {},
      existsSync: (file) => { calls.push(file); return true; },
    };
    const dir = await vm.runInNewContext(`(async () => { ${scratch} ${start} await start(scratch); return scratch; })()`, context);
    if (platform === "win32") {
      assert.equal(dir, win32.join(temp, "relay-probe-123456"));
      assert.deepEqual(calls, ["serve", "attach"]);
    } else {
      assert.equal(dir, "/tmp/relay-probe-123456");
      assert.deepEqual(calls, ["serve", posix.join(dir, "plxd.sock"), "attach"]);
    }
  }
});

test("only --routes lets a session leave the relay's WebSocket", () => {
  const plxdEnv = section("    const env = {", "\n\n    // attach starts another");
  for (const routes of [false, true]) {
    const env = vm.runInNewContext(`${plxdEnv}; env`, {
      process: { env: { PATH: "/bin" }, pid: 1 }, plxdTrusts: () => ({}), clerk: {}, scratch: "scratch", fakes: "fakes",
      relay: "https://relay.invalid", options: { routes },
    });
    assert.equal(env.PLXD_DISABLE_DIRECT, routes ? undefined : "1");
  }
});

test("split roles reject account collisions and a different host before starting plxd", async () => {
  const signIn = section("async function checkSignedIn(", "  // Keep plxd.sock");
  const probe = { name: "relay-probe", hostId: "expected", online: true };
  for (const [role, hosts] of [
    ["host", [{ ...probe, online: false }]],
    ["client", [{ ...probe, hostId: "other" }]],
    ["client", [{ ...probe, online: false }]],
    ["client", [probe, { name: "other" }]],
  ]) {
    const checks = [];
    const context = {
      role, checks, metrics: {}, performance, ms: Math.round, clean: String, console: { log() {} },
      options: { "host-id": "expected" }, expectedUser: "user", PROBE_NAME: probe.name,
      clerkToken: async () => "fake", userOf: () => "user", listHosts: async () => hosts,
    };
    const usable = await vm.runInNewContext(`${helpers}\n${signIn} return true; } checkSignedIn()`, context);
    assert.equal(usable, false);
    assert.match(checks.at(-1).detail, /must be empty|specified online probe host/);
  }
});

test("--files leaves the release's files for later, or checks them alone and names what's missing", async () => {
  const main = [
    section("async function checkAssets(release)", "/** Runs relay-objects.mjs"),
    section('if (options.files !== "only") {', "\nconst signedIn"),
  ].join("\n");
  const apps = ["mac-arm64.dmg", "mac-arm64.zip", "win-x64.exe", "win-arm64.exe", "linux-x86_64.AppImage", "linux-arm64.AppImage"];
  const plxds = ["mac-arm64", "linux-x64", "linux-arm64", "win-x64.exe", "win-arm64.exe"];
  const all = [
    ...apps.map((file) => `parallax-1-nightly-${file}`),
    ...plxds.map((file) => `parallax-plxd-1-nightly-${file}`),
    ...["nightly.yml", "nightly-mac.yml", "nightly-linux.yml", "nightly-linux-arm64.yml", "SHA256SUMS"],
  ];
  const building = all.filter((name) => !name.includes("win") && name !== "nightly.yml" && name !== "SHA256SUMS");
  for (const { files, names, checked, exit, notes } of [
    { files: "now", names: all, checked: ["TLS", "Route", "Release", "Release", "Release"] },
    { files: "later", names: building, checked: ["TLS", "Route", "Release"] },
    { files: "only", names: all, checked: ["Release", "Release", "Release"], exit: 0, notes: "" },
    { files: "only", names: building, checked: ["Release", "Release", "Release"], exit: 1, notes:
      "\n**Release check: FAILED** ([run](https://github.com/o/r/actions/runs/7))\n\n- Failed: Release: every installer and update file is published: " +
      "v1-nightly lacks parallax-1-nightly-win-x64.exe, parallax-1-nightly-win-arm64.exe, parallax-plxd-1-nightly-win-x64.exe, " +
      "parallax-plxd-1-nightly-win-arm64.exe, nightly.yml, SHA256SUMS\n" },
  ]) {
    const checks = [], written = new Map();
    let exited, asked = 0;
    const release = { tag_name: "v1-nightly", assets: names.map((name) => ({ name, browser_download_url: name })) };
    const context = vm.createContext({
      checks, options: { files, tag: "v1-nightly", out: "proof" }, relay: "https://relay.invalid", URL, AbortSignal,
      checkTls: async () => "", checkRoutes: () => context.check("Route: one", async () => ""),
      // The first answer for a release published seconds ago is "not found".
      findRelease: async () => { if (asked++ === 0) throw new Error("GitHub answered 404"); return release; },
      sleep: async () => {}, fetch: async () => ({ ok: true, text: async () => "version: 1-nightly\n" }),
      process: { env: { GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "7" }, exit: (code) => (exited = code) },
      console: { log() {} }, clean: String, join: (...parts) => parts.join("/"), mkdirSync() {},
      writeFileSync: (path, data) => written.set(path, data),
    });
    await vm.runInContext(`${helpers}\nlet release;\n(async () => { ${main} })()`, context);
    assert.deepEqual(checks.map(({ name }) => name.split(":")[0]), checked);
    assert.equal(asked, 2);
    assert.equal(exited, exit);
    assert.deepEqual([...written], exit === undefined ? [] : [["proof/release-files-notes.md", notes]]);
  }
});
