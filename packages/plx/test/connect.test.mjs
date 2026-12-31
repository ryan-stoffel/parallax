// @ts-check
// `plx connect` and its subcommands against a fake plxd, with the relay behind it faked too.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as connect from "../src/connect.mjs";
import { attach } from "../src/plxd.mjs";

const FAKE = fileURLToPath(new URL("../fixtures/fake-plxd.mjs", import.meta.url));

/**
 * Fakes for `connect`'s deps, around one fake plxd per open, with `state` as its start, logging
 * its requests. `answers` are the prompt's answers in order.
 * @param {object} state
 * @param {string[]} [answers]
 */
function fakes(state = {}, answers = []) {
  const dir = mkdtempSync(path.join(tmpdir(), "plx-connect-"));
  const log = path.join(dir, "log");
  writeFileSync(log, "");
  const env = { ...process.env, FAKE_PLXD: JSON.stringify(state), FAKE_PLXD_LOG: log };
  /** @type {string[]} */
  const asked = [];
  /** @type {string[]} */
  const installed = [];
  let signIns = 0;
  /** @type {import("../src/connect.mjs").Deps} */
  const deps = {
    terminal: true,
    release: async () => ({ tag_name: "v2611.10423.14450-nightly", prerelease: true, assets: [] }),
    releaseOf: async () => assert.fail("no other release is needed"),
    signIn: async () => (signIns++, "good-token"),
    // Never runs this computer's real shell: Windows PowerShell can stall on its first start.
    details: async (_runner, os) => ({ os, arch: "arm64", label: "Test", version: "1" }),
    install: async (_runner, target, name, _release, channel) => void installed.push(`${name} ${target.os} ${channel}`),
    plxd: async () => attach(spawn(process.execPath, [FAKE], { stdio: ["pipe", "pipe", "inherit"], env })),
    prompt: async (question) => (asked.push(question), answers.shift() ?? ""),
    routes: async () => ["192.168.1.20", "relay:tX7O-_vCPIBZoydFYwEZwysPFXJgEwKcg_pLNX-XhFE"],
    attempts: () => [],
    // Polls go at once; a setup code lapses on its own clock, unref'd like the real one.
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms === 1000 ? 1 : ms).unref()),
  };
  return {
    deps,
    env,
    asked,
    installed,
    signIns: () => signIns,
    /** The requests plxd got, as `method params`, without `initialize`. */
    calls: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter(({ method }) => method !== "initialize")
        .map(({ method, params }) => `${method} ${JSON.stringify(params)}`),
    // Retried, as a fake that is still ending can hold its log open (PLX-1299).
    done: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }),
  };
}

/** Runs `body` and resolves to its result and what it printed. @param {() => Promise<number>} body */
async function printed(body) {
  const lines = /** @type {string[]} */ ([]);
  const log = console.log;
  console.log = (/** @type {unknown[]} */ ...args) => void lines.push(args.join(" "));
  try {
    return { code: await body(), out: lines.join("\n") };
  } finally {
    console.log = log;
  }
}

const options = { channel: /** @type {const} */ ("nightly") };

test("connect signs in, installs, registers, turns relay and remote on, and ends when a device types the code", async () => {
  const fake = fakes();
  const { code, out } = await printed(() => connect.connect(options, fake.deps));
  assert.equal(code, 0, out);
  assert.equal(fake.signIns(), 1);
  assert.match(fake.installed[0] ?? "", /^this computer \w+ nightly$/);
  assert.deepEqual(fake.calls().slice(0, 4), [
    "host/health {}",
    'relay/register {"token":"good-token"}',
    'host/settings/set {"relay":true,"remote":true}',
    "remote/sessions {}",
  ]);
  assert.match(out, /✓ studio is ready\. It shows up in Parallax on your other devices\./);
  assert.match(out, /Type 482 911 in Parallax/);
  assert.match(out, /✓ Added to Parallax from MacBook Air\./);
  fake.done();
});

test("with a browser, the account vouches for the computer, and connect ends with no code", async () => {
  const fake = fakes({ requireApproval: false, proven: false });
  /** @type {string[]} */
  const proved = [];
  fake.deps.prove = async (computer) => (proved.push(computer), { idToken: "good-id", computer });
  const { code, out } = await printed(() => connect.connect(options, fake.deps));
  assert.equal(code, 0, out);
  assert.match(out, /Your browser asks you to allow Parallax twice/);
  assert.deepEqual(proved, ["tX7O-_vCPIBZoydFYwEZwysPFXJgEwKcg_pLNX-XhFE"]);
  assert.ok(fake.calls().includes(`access/prove {"idToken":"good-id","computer":"${proved[0]}"}`));
  assert.match(out, /✓ Devices signed in to your account connect to it by themselves\./);
  assert.ok(!fake.calls().some((call) => call.startsWith("access/setupCode")));
  fake.done();
});

test("without its account's word, connect shows a code and ends when a device lets itself in", async () => {
  for (const prove of [undefined, async () => Promise.reject(new Error("The user denied access"))]) {
    // plxd goes away if connect misses the device, so that fails here instead of waiting for good.
    const fake = fakes({ requireApproval: false, proven: false, pairAfterCodes: 99, joinsInMs: 30, idleMs: 3000 });
    if (prove) fake.deps.prove = prove;
    const { code, out } = await printed(() => connect.connect(options, fake.deps));
    assert.equal(code, 0, out);
    assert.match(out, /Devices signed in to your account connect to this computer by themselves\./);
    assert.match(out, /To let agents on your other computers work here too, type 482 911/);
    assert.match(out, /✓ Added to Parallax from iPhone\./);
    assert.equal(out.includes("✗ The user denied access"), !!prove, out);
    fake.done();
  }
});

test("where new devices need approval, or plxd is older, connect still waits for one to be allowed", async () => {
  for (const state of [{ requireApproval: true, proven: true }, {}]) {
    const fake = fakes(state);
    fake.deps.prove = async () => assert.fail("nothing to prove");
    const { code, out } = await printed(() => connect.connect(options, fake.deps));
    assert.equal(code, 0, out);
    assert.match(out, /No device at hand\? Type 482 911/);
    assert.match(out, /✓ Added to Parallax from MacBook Air\./);
    fake.done();
  }
});

test("with no terminal, connect and approve print one setup code and exit 0 without waiting for a device", async () => {
  const fake = fakes({ pairAfterCodes: 99 });
  fake.deps.terminal = false;
  const setup = await printed(() => connect.connect(options, fake.deps));
  assert.equal(setup.code, 0, setup.out);
  assert.match(setup.out, /✓ studio is ready\. It shows up in Parallax on your other devices\./);
  assert.match(setup.out, /^Setup code: 482911 \(works until \S+\)\./m);
  const later = fakes({ remote: true, pairAfterCodes: 99 });
  later.deps.terminal = false;
  const approve = await printed(() => connect.approve(later.deps));
  assert.equal(approve.code, 0, approve.out);
  assert.match(approve.out, /^Setup code: 482911 /m);
  fake.done();
  later.done();
});

test("connect and add stop before sign-in, naming the fix, when the release can't reach the relay", async () => {
  const oldStable = { tag_name: "v2610.10118.11324", prerelease: false, assets: [] };
  /** @type {[import("../src/releases.mjs").Release[], RegExp][]} */
  const cases = [
    [[oldStable], /✗ The newest stable release, v2610\.10118\.11324, is too old for Parallax Connect\. Run again with --channel nightly\./],
    [[], /✗ Parallax has no stable release yet\. Run again with --channel nightly\./],
  ];
  for (const [list, message] of cases) {
    const fake = fakes();
    fake.deps.release = (channel) => connect.findRelease(channel, async () => list);
    const stable = { channel: /** @type {const} */ ("stable") };
    for (const run of [() => connect.connect(stable, fake.deps), () => connect.add("box.local", stable, fake.deps)]) {
      const { code, out } = await printed(run);
      assert.equal(code, 1, out);
      assert.match(out, message);
    }
    assert.equal(fake.signIns(), 0);
    assert.deepEqual(fake.installed, []);
    fake.done();
  }
});

test("connect with no channel installs the newest stable with the relay, else the newest nightly", async () => {
  const nightly = { tag_name: "v2611.10423.14450-nightly", prerelease: true, assets: [] };
  const oldStable = { tag_name: "v2610.10118.11324", prerelease: false, assets: [] };
  const relayStable = { tag_name: "v2611.10101.10000", prerelease: false, assets: [] };
  /** @type {[import("../src/releases.mjs").Release[], string][]} */
  const cases = [
    [[nightly], "nightly"],
    [[nightly, oldStable], "nightly"],
    [[nightly, relayStable], "stable"],
  ];
  for (const [list, channel] of cases) {
    const fake = fakes();
    fake.deps.release = (channel) => connect.findRelease(channel, async () => list);
    const { code, out } = await printed(() => connect.connect({}, fake.deps));
    assert.equal(code, 0, out);
    assert.equal(fake.installed[0]?.split(" ").pop(), channel, list.map((r) => r.tag_name).join(" "));
    fake.done();
  }
});

/** The releases a computer with an older or a newer plxd finds: the stable is behind the nightly. */
const NIGHTLY = { tag_name: "v2612.13116.14406-nightly", prerelease: true, assets: [] };
const STABLE = { tag_name: "v2611.13022.10249", prerelease: false, assets: [] };
const HERE = "/home/ryan/.parallax-plxd/plxd";

/**
 * Fakes for a computer with `plxd`, whose installs record each release's tag.
 * @param {import("../src/detect.mjs").Found | undefined} plxd
 * @param {object} [state]
 */
function computer(plxd, state) {
  const fake = fakes(state);
  /** @type {string[]} */
  const tags = [];
  fake.deps.release = (channel) => connect.findRelease(channel, async () => [NIGHTLY, STABLE]);
  fake.deps.releaseOf = async (version) => ({ tag_name: `v${version}`, prerelease: version.endsWith("-nightly"), assets: [] });
  fake.deps.details = async (_runner, os) => ({ os, arch: "arm64", label: "Test", version: "1", plxd });
  fake.deps.install = async (_runner, _target, _name, release) => void tags.push(release.tag_name);
  return { ...fake, tags };
}

test("connect never puts an older plxd over the one there, and stays on its channel", async () => {
  const older = "2612.12806.12350-nightly";
  const app = "/Applications/Parallax (Nightly).app/Contents/Resources/plxd";
  /** @type {[string, import("../src/detect.mjs").Found | undefined, import("../src/connect.mjs").Options, string[], RegExp?][]} */
  const cases = [
    ["a first install", undefined, {}, [STABLE.tag_name]],
    ["a nightly", { path: HERE, version: older }, {}, [NIGHTLY.tag_name], /stays on the nightly channel/],
    ["a stable", { path: HERE, version: "2611.12802.12555" }, {}, [STABLE.tag_name], /stays on the stable channel/],
    ["nightly over stable", { path: HERE, version: "2611.13022.10249" }, { channel: "nightly" }, [NIGHTLY.tag_name]],
    ["stable over the nightly it's promoted from", { path: HERE, version: "2611.13022.10249-nightly" }, { channel: "stable" }, [STABLE.tag_name]],
    ["stable over a newer nightly", { path: HERE, version: older }, { channel: "stable" }, [], /✓ Kept plxd 2612\.12806\.12350-nightly\..*--allow-older/],
    ["stable over a newer nightly app", { path: app, version: older }, { channel: "stable" }, [`v${older}`], /✓ Kept plxd 2612\.12806\.12350-nightly\./],
    ["going back on purpose", { path: HERE, version: older }, { channel: "stable", allowOlder: true }, [STABLE.tag_name], /! Parallax 2611\.13022\.10249 is older than the plxd there, 2612\.12806\.12350-nightly\./],
    ["an unknown one, on purpose", { path: HERE }, { allowOlder: true }, [STABLE.tag_name], /! Parallax 2611\.13022\.10249 may be older/],
  ];
  for (const [name, plxd, options, tags, says] of cases) {
    const fake = computer(plxd);
    const { code, out } = await printed(() => connect.connect(options, fake.deps));
    assert.equal(code, 0, `${name}: ${out}`);
    assert.deepEqual(fake.tags, tags, name);
    if (says) assert.match(out, says, name);
    assert.ok(fake.calls().includes('relay/register {"token":"good-token"}'), name);
    fake.done();
  }
});

test("connect changes nothing, and doesn't sign in, when the plxd there doesn't say its release", async () => {
  const fake = computer({ path: HERE });
  const { code, out } = await printed(() => connect.connect({ channel: "nightly" }, fake.deps));
  assert.equal(code, 1, out);
  assert.match(out, /✗ Can't tell which release \/home\/ryan\/\.parallax-plxd\/plxd is from, so nothing was changed\..*--allow-older/);
  assert.equal(fake.signIns(), 0);
  assert.deepEqual(fake.tags, []);
  fake.done();
});

test("connect stops before registering when plxd can't open its database", async () => {
  const fake = computer({ path: HERE, version: "2611.13022.10249" }, { store: "unavailable" });
  const { code, out } = await printed(() => connect.connect({}, fake.deps));
  assert.equal(code, 1, out);
  assert.match(out, /✗ plxd can't open its database\. .*connect --channel nightly brings everything back/);
  assert.deepEqual(fake.calls(), ["host/health {}"]);
  fake.done();
});

test("a stable behind the release list's page is still found, and a failed lookup leaves the default on nightly", async () => {
  const nightly = { tag_name: "v2611.10423.14450-nightly", prerelease: true, assets: [] };
  const real = globalThis.fetch;
  const log = console.log;
  console.log = () => {};
  try {
    for (const status of [403, 500]) {
      /** @type {string[]} */
      const urls = [];
      globalThis.fetch = async (url) => (urls.push(String(url)), String(url).endsWith("/latest") ? new Response("{}", { status }) : Response.json([nightly]));
      assert.equal((await connect.findRelease("nightly")).tag_name, nightly.tag_name);
      assert.equal(urls.length, 1, String(status));
      assert.equal((await connect.findRelease(undefined)).tag_name, nightly.tag_name);
      assert.equal(urls.length, 3, String(status));
    }
    globalThis.fetch = async (url) => Response.json(String(url).endsWith("/latest") ? STABLE : [nightly]);
    assert.equal((await connect.findRelease("stable")).tag_name, STABLE.tag_name);
  } finally {
    globalThis.fetch = real;
    console.log = log;
  }
});

test("install downloads the given release's plxd, and fails when it has none for the OS", async () => {
  const name = "parallax-plxd-1.0.0-nightly-linux-x64";
  const asset = { name, browser_download_url: `https://dl/${name}`, digest: `sha256:${"a".repeat(64)}` };
  const release = { tag_name: "v1.0.0-nightly", prerelease: true, assets: [asset] };
  /** @type {string[]} */
  const scripts = [];
  const runner = /** @type {import("../src/run.mjs").Runner} */ (
    /** @type {unknown} */ ({ script: async (/** @type {string} */ _shell, /** @type {string} */ script) => (scripts.push(script), { code: 0, stdout: "" }) })
  );
  const target = (/** @type {"linux" | "windows"} */ os) => ({ os, arch: /** @type {const} */ ("x64"), label: os, version: "1" });
  const found = await printed(async () => (await connect.install(runner, target("linux"), "box", release, "nightly"), 0));
  assert.match(found.out, /✓ Installed Parallax 1\.0\.0-nightly/);
  assert.match(scripts[0] ?? "", /https:\/\/dl\/parallax-plxd-1\.0\.0-nightly-linux-x64/);
  await printed(async () => {
    await assert.rejects(connect.install(runner, target("windows"), "box", release, "nightly"));
    return 0;
  });
  assert.equal(scripts.length, 1);
});

test("a setup code that lapses is replaced, and the next one is shown", async () => {
  // Each code outlives the 30 ms pairing, or code 2 could lapse before its device pairs.
  const fake = fakes({ expiresInMs: 300, pairAfterCodes: 2 });
  const { code, out } = await printed(() => connect.connect(options, fake.deps));
  assert.equal(code, 0, out);
  assert.match(out, /Type 482 911 in Parallax[\s\S]*The code lapsed\. Here's a new one\.[\s\S]*Type 482 912 in Parallax/);
  assert.match(out, /✓ Added to Parallax from MacBook Air\./);
  fake.done();
});

/**
 * Opens the fake plxd with a short keepalive, for a fake that closes a silent connection. Its
 * limit is 2 s, as CI runs the app's tests beside these, and a busy machine can stall either
 * process for a good part of a second (PLX-1820).
 * @param {ReturnType<typeof fakes>} fake
 */
const keptAlive = (fake) => async () =>
  attach(spawn(process.execPath, [FAKE], { stdio: ["pipe", "pipe", "inherit"], env: fake.env }), { keepaliveMs: 50 });

test("connect keeps plxd's connection open while it waits longer than plxd's idle limit", async () => {
  const fake = fakes({ idleMs: 2000, pairInMs: 3000 });
  fake.deps.plxd = keptAlive(fake);
  const { code, out } = await printed(() => connect.connect(options, fake.deps));
  assert.equal(code, 0, out);
  assert.match(out, /✓ Added to Parallax from MacBook Air\./);
  fake.done();
});

test("attach says why plxd attach stopped", async () => {
  const script = `console.error("plxd attach: could not connect to the pipe"); process.exit(4);`;
  const child = spawn(process.execPath, ["-e", script], { stdio: "pipe" });
  await assert.rejects(attach(child), /^Error: plxd stopped answering: could not connect to the pipe$/);
});

test("attach sends subscribe behind initialize, before its answer, as the apps do (PLX-1480)", { timeout: 5000 }, async (t) => {
  // Answers nothing until both arrived, so an attach that waits for initialize's answer hangs.
  const script = `const got = [];
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  if (got.push(JSON.parse(line)) < 2) return;
  for (const { id, method } of got)
    console.log(JSON.stringify({ jsonrpc: "2.0", id, result: method === "initialize" ? {} : { subscription: "s" } }));
});`;
  const child = spawn(process.execPath, ["-e", script], { stdio: "pipe" });
  // On a failure too, or the fake keeps node --test from exiting.
  t.after(() => child.kill());
  const app = await attach(child, { subscribe: { after: 0 } });
  assert.deepEqual(await app.subscribed, { subscription: "s" });
  app.close();
});

test("connect fails with plxd's reason when the relay never answers", async () => {
  const fake = fakes({ connects: false });
  const { code, out } = await printed(() => connect.connect(options, fake.deps));
  assert.equal(code, 1);
  assert.match(out, /✗ It isn't online: Couldn't reach Parallax Relay\./);
  assert.doesNotMatch(out, /access\/setupCode|482911/);
  fake.done();
});

test("connect stops at a token the relay refuses", async () => {
  const fake = fakes();
  fake.deps.signIn = async () => "stale-token";
  const { code, out } = await printed(() => connect.connect(options, fake.deps));
  assert.equal(code, 1);
  assert.match(out, /✗ The relay refused the sign-in\. Sign in again\./);
  assert.deepEqual(fake.calls(), ["host/health {}", 'relay/register {"token":"stale-token"}']);
  fake.done();
});

const pending = { id: "5bD1qJ2nV8rT0wX3yZ6aCg", name: "iPhone", thumbprint: "Qm9v", code: "071344", expiresAt: "2026-10-30T16:12:00Z" };

test("approve approves a waiting device's request with Enter, after showing its code", async () => {
  const fake = fakes({ relay: true, remote: true, registered: true, pending }, [""]);
  const { code, out } = await printed(() => connect.approve(fake.deps));
  assert.equal(code, 0, out);
  assert.match(out, /iPhone asks to sign in to this computer, with the code 071344\./);
  assert.match(fake.asked[0] ?? "", /Enter approves, n denies/);
  assert.deepEqual(fake.calls(), ["access/get {}", `access/approve {"request":"${pending.id}"}`]);
  assert.match(out, /✓ Approved iPhone\./);
  fake.done();
});

test("approve keeps plxd's connection open while the prompt waits longer than plxd's idle limit", async () => {
  const fake = fakes({ relay: true, remote: true, registered: true, pending, idleMs: 2000 });
  fake.deps.plxd = keptAlive(fake);
  fake.deps.prompt = () => new Promise((resolve) => setTimeout(() => resolve(""), 3000));
  const { code, out } = await printed(() => connect.approve(fake.deps));
  assert.equal(code, 0, out);
  assert.match(out, /✓ Approved iPhone\./);
  fake.done();
});

test("approve fails and decides nothing when input ends at its prompt", async () => {
  const pending = { id: "r1", name: "Pixel", code: "12345" };
  const fake = fakes({ pending });
  fake.deps.terminal = false;
  fake.deps.prompt = () => Promise.reject(new Error("Input ended before an answer."));
  const { code, out } = await printed(() => connect.approve(fake.deps));
  assert.equal(code, 1, out);
  assert.match(out, /✗ Input ended before an answer\./);
  assert.deepEqual(fake.calls(), ["access/get {}"]);
  fake.done();
});

test("approve denies with n", async () => {
  const fake = fakes({ relay: true, remote: true, registered: true, pending }, ["n"]);
  const { code, out } = await printed(() => connect.approve(fake.deps));
  assert.equal(code, 0, out);
  assert.deepEqual(fake.calls(), ["access/get {}", `access/deny {"request":"${pending.id}"}`]);
  assert.match(out, /✓ Denied iPhone\./);
  fake.done();
});

test("approve with nothing waiting shows a new setup code and waits for a device", async () => {
  const fake = fakes({ relay: true, remote: true, registered: true });
  const { code, out } = await printed(() => connect.approve(fake.deps));
  assert.equal(code, 0, out);
  assert.match(out, /Type 482 911 in Parallax/);
  assert.match(out, /✓ Added to Parallax from MacBook Air\./);
  assert.equal(fake.asked.length, 0);
  fake.done();
});

const device = "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs";

test("a named device's request shows its code here and takes no Enter, as its Allow is enough", async () => {
  // The request waits 500 ms before the device joins, so a busy machine still shows it (PLX-1820).
  const fake = fakes({ asks: pending, joins: "iPhone", pairInMs: 500 });
  fake.deps.terminal = true;
  const { code, out } = await printed(() => connect.connect({ ...options, device }, fake.deps));
  assert.equal(code, 0, out);
  assert.equal(fake.asked.length, 0, "no prompt");
  assert.ok(fake.calls().includes(`access/setupCode {"device":"${device}"}`));
  assert.match(out, /iPhone asks to use this computer\. It should show 071 344\./);
  assert.match(out, /Allow it there if it shows the same code\./);
  assert.match(out, /✓ Added to Parallax from iPhone\./);
  fake.done();
});

test("a bare setup takes Enter here for a device's request, after showing its name and code", async () => {
  const fake = fakes({ asks: pending, joins: "never", pairInMs: 60_000 }, [""]);
  fake.deps.terminal = true;
  const { code, out } = await printed(() => connect.connect(options, fake.deps));
  assert.equal(code, 0, out);
  assert.match(out, /iPhone asks to use this computer\. It should show 071 344\./);
  assert.match(fake.asked[0] ?? "", /Allow it there and press Enter here/);
  assert.ok(fake.calls().includes(`access/approve {"request":"${pending.id}"}`));
  assert.match(out, /✓ Added to Parallax from iPhone\./);
  fake.done();
});

test("n at a bare setup's prompt denies that request and keeps waiting", async () => {
  const fake = fakes({ asks: pending, joins: "MacBook Air", pairInMs: 500 }, ["n"]);
  fake.deps.terminal = true;
  const { code, out } = await printed(() => connect.connect(options, fake.deps));
  assert.equal(code, 0, out);
  assert.ok(fake.calls().includes(`access/deny {"request":"${pending.id}"}`));
  assert.ok(!fake.calls().some((call) => call.startsWith("access/approve")));
  assert.match(out, /✓ Denied it\./);
  fake.done();
});

test("with no terminal, a bare run names no device and approves nothing from input", async () => {
  const fake = fakes({ asks: pending, joins: "MacBook Air", pairInMs: 60 }, [""]);
  fake.deps.terminal = false;
  const { code, out } = await printed(() => connect.connect(options, fake.deps));
  assert.equal(code, 0, out);
  assert.equal(fake.asked.length, 0);
  assert.ok(fake.calls().includes("access/setupCode {}"));
  assert.ok(!fake.calls().some((call) => call.startsWith("access/approve")));
  assert.match(out, /^Setup code: 482911 \(works until \S+\)\. Type it in Parallax/m);
  fake.done();
});

test("with no terminal, a named device reaches the host, and the run ends at the printed code", async () => {
  const fake = fakes({ asks: pending, joins: "MacBook Air", pairInMs: 60 }, [""]);
  fake.deps.terminal = false;
  const { code, out } = await printed(() => connect.connect({ ...options, device }, fake.deps));
  assert.equal(code, 0, out);
  assert.equal(fake.asked.length, 0);
  assert.ok(fake.calls().includes(`access/setupCode {"device":"${device}"}`));
  assert.ok(!fake.calls().some((call) => call.startsWith("access/approve")));
  assert.match(out, /^Setup code: 482911 \(works until \S+\)\. Allow it on the device that gave this command/m);
  assert.doesNotMatch(out, /Added to Parallax/);
  fake.done();
});

test("unlink turns relay off and nothing else", async () => {
  const fake = fakes({ relay: true, remote: true, registered: true });
  const { code, out } = await printed(() => connect.unlink(fake.deps));
  assert.equal(code, 0, out);
  assert.deepEqual(fake.calls(), ['host/settings/set {"relay":false}']);
  assert.match(out, /stays on your account/);
  fake.done();
});

test("remove signs in again, deregisters this host, and turns relay off", async () => {
  const fake = fakes({ relay: true, remote: true, registered: true });
  const { code, out } = await printed(() => connect.remove(fake.deps));
  assert.equal(code, 0, out);
  assert.equal(fake.signIns(), 1);
  assert.deepEqual(fake.calls(), [
    "relay/id {}",
    'relay/remove {"token":"good-token","hostId":"tX7O-_vCPIBZoydFYwEZwysPFXJgEwKcg_pLNX-XhFE"}',
    "access/signOut {}",
    'host/settings/set {"relay":false}',
  ]);
  fake.done();
});

test("status prints the account, host id, relay state, and routes", async () => {
  const fake = fakes({ relay: true, remote: true, registered: true });
  const { code, out } = await printed(() => connect.status(fake.deps));
  assert.equal(code, 0, out);
  assert.match(out, /^Account +user_2abc$/m);
  assert.match(out, /^Host id +tX7O-_vCPIBZoydFYwEZwysPFXJgEwKcg_pLNX-XhFE$/m);
  assert.match(out, /^Relay +on, connected$/m);
  assert.match(out, /^Routes +192\.168\.1\.20, relay:tX7O/m);

  const off = fakes({});
  const offline = await printed(() => connect.status(off.deps));
  assert.match(offline.out, /^Account +not signed in/m);
  assert.match(offline.out, /^Relay +off$/m);
  assert.match(offline.out, /^Routes +none$/m);
  fake.done();
  off.done();
});

test("status --json prints the documented fields, and a failure leaves stdout empty", async () => {
  const fake = fakes({ relay: true, remote: true, registered: true, connects: false });
  const on = await printed(() => connect.status(fake.deps, true));
  assert.equal(on.code, 0, on.out);
  assert.deepEqual(JSON.parse(on.out), {
    account: "user_2abc",
    hostId: "tX7O-_vCPIBZoydFYwEZwysPFXJgEwKcg_pLNX-XhFE",
    relay: { on: true, connected: false, problem: "Couldn't reach Parallax Relay." },
    remote: { on: true, listening: true, problem: null },
    routes: ["192.168.1.20", "relay:tX7O-_vCPIBZoydFYwEZwysPFXJgEwKcg_pLNX-XhFE"],
    approvedDevices: 1,
    waitingDevice: null,
    check: {
      ok: false,
      failed: "relay",
      problem: "Couldn't reach Parallax Relay.",
      fix: "Check the internet.",
      roundTripMs: null,
      diagnostics: "Result: failed",
    },
  });

  const off = fakes({});
  assert.deepEqual(JSON.parse((await printed(() => connect.status(off.deps, true))).out), {
    account: null,
    hostId: "tX7O-_vCPIBZoydFYwEZwysPFXJgEwKcg_pLNX-XhFE",
    relay: { on: false, connected: false, problem: null },
    remote: { on: false, listening: false, problem: null },
    routes: [],
    approvedDevices: 1,
    waitingDevice: null,
    check: {
      ok: false,
      failed: "listener",
      problem: "The listener is off.",
      fix: "Run plx connect.",
      roundTripMs: null,
      diagnostics: "Result: failed",
    },
  });

  fake.deps.plxd = () => Promise.reject(new Error("Couldn't start plxd: not found"));
  const errors = /** @type {string[]} */ ([]);
  const error = console.error;
  console.error = (/** @type {string} */ line) => void errors.push(line);
  try {
    const failed = await printed(() => connect.status(fake.deps, true));
    assert.deepEqual(failed, { code: 1, out: "" });
    assert.deepEqual(errors, ["✗ Couldn't start plxd: not found"]);
  } finally {
    console.error = error;
  }
  fake.done();
  off.done();
});

test("status reports the connection check, naming the part that failed and what to do", async () => {
  const works = fakes({ relay: true, remote: true, registered: true });
  const passed = await printed(() => connect.status(works.deps));
  assert.match(passed.out, /^Connection check +passed: a stream through the relay took 42 ms$/m);
  assert.doesNotMatch(passed.out, /What to do/);

  const stopped = fakes({ relay: true, registered: true });
  const failed = await printed(() => connect.status(stopped.deps));
  assert.equal(failed.code, 0, "the check is a report, not a failed command");
  assert.match(failed.out, /^Connection check +failed at the listener: The listener is off\.$/m);
  assert.match(failed.out, /^What to do +Run plx connect\.$/m);

  const older = fakes({ relay: true, remote: true, registered: true, noCheck: true });
  const unknown = await printed(() => connect.status(older.deps));
  assert.match(unknown.out, /^Connection check +couldn't run: plxd couldn't run the check: Method not found$/m);
  assert.match(unknown.out, /^What to do +Run plx connect to update plxd\.$/m);
  works.done();
  stopped.done();
  older.done();
});

/** A shell command that answers as the details script does on a Linux computer. @param {string} plxd Its plxd's version. */
const details = (plxd) => `printf 'arch=x86_64\\nname=box\\nplxd=${HERE}|plxd ${plxd}\\n'`;

test("add signs in here, then installs and links over ssh", { skip: process.platform === "win32" }, async () => {
  const fake = fakes();
  const home = mkdtempSync(path.join(tmpdir(), "plx-home-"));
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  mkdirSync(path.join(home, ".parallax-plxd"));
  // ssh runs the remote command here, in the fake home, but the details script, which would find this
  // computer's own plxd. `-O exit` ends nothing.
  writeFileSync(path.join(bin, "ssh"), `#!/bin/sh\necho "$*" >> "$HOME/ssh.log"\ncase " $* " in *" -O "*) exit 0 ;; esac\nfor last; do :; done\n[ "$last" != "sh -s" ] || { ${details("2611.10101.10000-nightly")}; exit; }\nexec /bin/sh -c "$last"\n`);
  writeFileSync(path.join(home, ".parallax-plxd", "plxd"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)}\n`);
  chmodSync(path.join(bin, "ssh"), 0o755);
  chmodSync(path.join(home, ".parallax-plxd", "plxd"), 0o755);
  const saved = { PATH: process.env["PATH"], HOME: process.env["HOME"], FAKE_PLXD: process.env["FAKE_PLXD"], FAKE_PLXD_LOG: process.env["FAKE_PLXD_LOG"] };
  Object.assign(process.env, { PATH: `${bin}:${process.env["PATH"]}`, HOME: home, FAKE_PLXD: fake.env.FAKE_PLXD, FAKE_PLXD_LOG: fake.env.FAKE_PLXD_LOG });
  fake.deps.plxd = (runner, os) => attach(runner.attach(os));
  try {
    const { code, out } = await printed(() => connect.add("box.local", { ...options, user: "ryan", port: "2222" }, fake.deps));
    assert.equal(code, 0, out);
    assert.match(out, /✓ Connected to box\.local/);
    assert.match(fake.installed[0] ?? "", /^box\.local (macos|linux) nightly$/);
    assert.match(out, /✓ Added to Parallax from MacBook Air\./);
    const ssh = readFileSync(path.join(home, "ssh.log"), "utf8");
    assert.match(ssh, /-p 2222 -- ryan@box\.local "\$HOME\/\.parallax-plxd\/plxd" attach/);
    // add waits for the shared connection to end, so nothing writes here once it's done.
    assert.match(ssh, /-O exit .*ryan@box\.local\n$/);
    assert.equal(fake.calls()[1], 'relay/register {"token":"good-token"}');
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    fake.done();
  }
});

test("add stays on the channel of the plxd it finds over ssh", { skip: process.platform === "win32" }, async () => {
  const fake = computer({ path: HERE, version: "2612.12806.12350-nightly" });
  const bin = mkdtempSync(path.join(tmpdir(), "plx-bin-"));
  writeFileSync(path.join(bin, "ssh"), `#!/bin/sh\nfor last; do :; done\ncase $last in uname*) echo 'Linux x86_64' ;; "sh -s") ${details("2612.12806.12350-nightly")} ;; esac\n`);
  chmodSync(path.join(bin, "ssh"), 0o755);
  const saved = process.env["PATH"];
  process.env["PATH"] = `${bin}:${saved}`;
  try {
    const { code, out } = await printed(() => connect.add("box.local", {}, fake.deps));
    assert.equal(code, 0, out);
    assert.match(out, /plxd 2612\.12806\.12350-nightly is there, so it stays on the nightly channel\./);
    assert.deepEqual(fake.tags, [NIGHTLY.tag_name]);
  } finally {
    process.env["PATH"] = saved;
    rmSync(bin, { recursive: true, force: true });
    fake.done();
  }
});

test("add with no channel names the chosen release's channel when ssh can't connect", { skip: process.platform === "win32" }, async () => {
  const fake = fakes();
  fake.deps.release = async (channel) => (assert.equal(channel, undefined), { tag_name: "v2611.10101.10000", prerelease: false, assets: [] });
  const bin = mkdtempSync(path.join(tmpdir(), "plx-bin-"));
  writeFileSync(path.join(bin, "ssh"), "#!/bin/sh\nexit 255\n");
  chmodSync(path.join(bin, "ssh"), 0o755);
  const saved = process.env["PATH"];
  process.env["PATH"] = `${bin}:${saved}`;
  try {
    const { code, out } = await printed(() => connect.add("box.local", {}, fake.deps));
    assert.equal(code, 1, out);
    assert.match(out, /run npx plx-cli connect --channel stable on it\./);
  } finally {
    process.env["PATH"] = saved;
    rmSync(bin, { recursive: true, force: true });
    fake.done();
  }
});
