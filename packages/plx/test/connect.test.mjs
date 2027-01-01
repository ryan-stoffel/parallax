// @ts-check
// `plx connect` and its subcommands against a fake plxd, with the relay behind it faked too.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { realDeps } from "../src/cli.mjs";
import * as connect from "../src/connect.mjs";
import { attach } from "../src/plxd.mjs";
import { sshRunner } from "../src/run.mjs";
import { PLXD_RUNS, SERVICE_RUNS, serviceScript } from "../src/scripts.mjs";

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
    install: async (_runner, target, name, _release, channel) => (installed.push(`${name} ${target.os} ${channel}`), "on"),
    keep: async () => assert.fail("nothing is kept"),
    plxd: async (_runner, _os, signal) => attach(spawn(process.execPath, [FAKE], { stdio: ["pipe", "pipe", "inherit"], env }), { signal }),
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
  assert.deepEqual(fake.calls().slice(0, 5), [
    "host/health {}",
    'relay/register {"token":"good-token"}',
    "access/get {}",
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
  /** @type {[import("../src/connect.mjs").Deps["prove"], { joinsInMs?: number, joinsOnline?: boolean }][]} */
  const cases = [
    [undefined, { joinsInMs: 30 }],
    [async () => Promise.reject(new Error("The user denied access")), { joinsInMs: 30 }],
    // Before connect gets the code, and as soon as the computer can be reached.
    [undefined, { joinsInMs: 0 }],
    [undefined, { joinsOnline: true }],
  ];
  for (const [prove, joins] of cases) {
    // plxd goes away if connect misses the device, so that fails here instead of waiting for good.
    const fake = fakes({ requireApproval: false, proven: false, pairAfterCodes: 99, ...joins, idleMs: 3000 });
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

const BUILDS = ["mac-arm64", "linux-arm64", "linux-x64", "win-arm64.exe", "win-x64.exe"];
/** The build of the arm64 computer {@link computer} fakes, on this OS. */
const HERE_BUILD = { darwin: "mac-arm64", win32: "win-arm64.exe" }[/** @type {string} */ (process.platform)] ?? "linux-arm64";

/**
 * A release tagged `tag` with plxd for `builds`, each with GitHub's digest.
 * @param {string} tag
 * @param {string[]} [builds]
 */
const releaseOf = (tag, builds = BUILDS) => ({
  tag_name: tag,
  prerelease: tag.endsWith("-nightly"),
  assets: builds.map((build) => {
    const name = `parallax-plxd-${tag.slice(1)}-${build}`;
    return { name, browser_download_url: `https://dl/${name}`, digest: `sha256:${"a".repeat(64)}` };
  }),
});

/**
 * Finds a release in `newest`, and in `all` when none of those will do, as {@link connect.findRelease}
 * does on GitHub.
 * @param {import("../src/releases.mjs").Release[]} newest
 * @param {import("../src/releases.mjs").Release[]} [all]
 * @returns {import("../src/connect.mjs").Deps["release"]}
 */
const findIn = (newest, all = newest) => (channel, target) => connect.findRelease(channel, target, { newest: async () => newest, all: () => all });

/** A shell command that answers as the details script does on a Linux computer. @param {import("../src/detect.mjs").Found} [plxd] */
const details = (plxd) => `printf 'arch=x86_64\\nname=box\\n${plxd ? `plxd=${plxd.path}|plxd ${plxd.version}\\n` : ""}'`;

/**
 * Runs `body` with a shell script as the ssh plx starts.
 * @template T
 * @param {string} script
 * @param {() => Promise<T>} body
 */
async function withSsh(script, body) {
  const bin = mkdtempSync(path.join(tmpdir(), "plx-bin-"));
  writeFileSync(path.join(bin, "ssh"), `#!/bin/sh\n${script}\n`);
  chmodSync(path.join(bin, "ssh"), 0o755);
  const saved = process.env["PATH"];
  process.env["PATH"] = `${bin}:${saved}`;
  try {
    return await body();
  } finally {
    process.env["PATH"] = saved;
    rmSync(bin, { recursive: true, force: true });
  }
}

/**
 * Both ways to set up a computer, with the build each one needs: here, and a Linux x64 computer over
 * ssh, where a shell script can stand in for ssh.
 * @type {{ name: string, build: string, run: (options: import("../src/connect.mjs").Options, deps: import("../src/connect.mjs").Deps, plxd?: import("../src/detect.mjs").Found) => Promise<number> }[]}
 */
const SETUPS = [{ name: "connect", build: HERE_BUILD, run: (options, deps) => connect.connect(options, deps) }];
if (process.platform !== "win32") SETUPS.push({ name: "add", build: "linux-x64", run: (...args) => addTo("box.local", ...args) });

/**
 * `add` for a Linux x64 computer with `plxd`.
 * @param {string} destination
 * @param {import("../src/connect.mjs").Options} options
 * @param {import("../src/connect.mjs").Deps} deps
 * @param {import("../src/detect.mjs").Found} [plxd]
 */
const addTo = (destination, options, deps, plxd) =>
  withSsh(`for last; do :; done\ncase $last in uname*) echo 'Linux x86_64' ;; "sh -s") ${details(plxd)} ;; esac`, () => connect.add(destination, options, deps));

test("connect and add stop before sign-in, naming the fix, when the release can't reach the relay", async () => {
  const oldStable = releaseOf("v2610.10118.11324");
  /** @type {[import("../src/releases.mjs").Release[], RegExp][]} */
  const cases = [
    [[oldStable], /✗ The newest stable release, v2610\.10118\.11324, is too old for Parallax Connect\. Run again with --channel nightly\./],
    [[], /✗ Parallax has no stable release yet\. Run again with --channel nightly\./],
  ];
  for (const [list, message] of cases) {
    const fake = fakes();
    fake.deps.release = findIn(list);
    for (const { run } of SETUPS) {
      const { code, out } = await printed(() => run({ channel: "stable" }, fake.deps));
      assert.equal(code, 1, out);
      assert.match(out, message);
    }
    assert.equal(fake.signIns(), 0);
    assert.deepEqual(fake.installed, []);
    fake.done();
  }
});

test("connect with no channel installs the newest stable with the relay, else the newest nightly", async () => {
  const nightly = releaseOf("v2611.10423.14450-nightly");
  const oldStable = releaseOf("v2610.10118.11324");
  const relayStable = releaseOf("v2611.10101.10000");
  /** @type {[import("../src/releases.mjs").Release[], string][]} */
  const cases = [
    [[nightly], "nightly"],
    [[nightly, oldStable], "nightly"],
    [[nightly, relayStable], "stable"],
  ];
  for (const [list, channel] of cases) {
    const fake = fakes();
    fake.deps.release = findIn(list);
    const { code, out } = await printed(() => connect.connect({}, fake.deps));
    assert.equal(code, 0, out);
    assert.equal(fake.installed[0]?.split(" ").pop(), channel, list.map((r) => r.tag_name).join(" "));
    fake.done();
  }
});

/** The releases a computer with an older or a newer plxd finds: the stable is behind the nightly. */
const NIGHTLY = releaseOf("v2612.13116.14406-nightly");
const STABLE = releaseOf("v2611.13022.10249");
const HERE = "/home/ryan/.parallax-plxd/plxd";

/**
 * Fakes for a computer with `plxd`, whose installs record each release's tag, or `kept`.
 * @param {import("../src/detect.mjs").Found} [plxd]
 * @param {object} [state]
 * @param {string[]} [answers]
 */
function computer(plxd, state, answers) {
  const fake = fakes(state, answers);
  /** @type {string[]} */
  const tags = [];
  fake.deps.release = findIn([NIGHTLY, STABLE]);
  fake.deps.releaseOf = async (version) => releaseOf(`v${version}`);
  fake.deps.details = async (_runner, os) => ({ os, arch: "arm64", label: "Test", version: "1", plxd });
  fake.deps.install = async (_runner, _target, _name, release) => (tags.push(release.tag_name), "on");
  fake.deps.keep = async () => (tags.push("kept"), "on");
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
    ["stable over a newer nightly", { path: HERE, version: older }, { channel: "stable" }, ["kept"], /✓ Kept plxd 2612\.12806\.12350-nightly\..* run again with --allow-older --channel stable\.$/m],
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

test("connect and add install the newest release that has the computer's build and its SHA-256", async () => {
  const there = { path: HERE, version: "2612.12806.12350-nightly" };
  for (const { name, build, run } of SETUPS) {
    const others = BUILDS.filter((other) => other !== build);
    const tag = "v2612.13120.12557-nightly";
    const neither = releaseOf(tag, others);
    const noDigest = releaseOf(tag);
    for (const asset of noDigest.assets) asset.digest = "";
    const sums = { name: `parallax-plxd-${tag.slice(1)}-${build}.sha256`, browser_download_url: "https://dl/sums", digest: "" };
    const noBuild = { ...neither, assets: [...neither.assets, sums] };
    const both = { ...noDigest, assets: [...noDigest.assets, sums] };
    const newStable = releaseOf("v2612.13120.12557", others);
    const waiting = /\n  2612\.13120\.12557-nightly is newer, but its \w+ \w+ build isn't ready\.\n✓ Parallax 2612\.13116\.14406-nightly works/;
    const older = { path: HERE, version: "2612.13118.10000-nightly" };
    /** @type {[string, import("../src/detect.mjs").Found | undefined, import("../src/connect.mjs").Deps["release"], string[], RegExp][]} */
    const cases = [
      ["neither", there, findIn([neither, NIGHTLY, STABLE]), [NIGHTLY.tag_name], waiting],
      ["no SHA-256", there, findIn([noDigest, NIGHTLY, STABLE]), [NIGHTLY.tag_name], waiting],
      ["no build", there, findIn([noBuild, NIGHTLY, STABLE]), [NIGHTLY.tag_name], waiting],
      ["both, the SHA-256 in its own file", there, findIn([both, NIGHTLY, STABLE]), [tag], /✓ Parallax 2612\.13120\.12557-nightly works/],
      ["a stable promoted just now, and a first install", undefined, findIn([newStable, NIGHTLY], [newStable, NIGHTLY, STABLE]), [STABLE.tag_name], /\n  2612\.13120\.12557 is newer, but/],
      ["only one older than the plxd there", older, findIn([neither, NIGHTLY]), ["kept"], /✓ Kept plxd 2612\.13118\.10000-nightly\. The nightly release 2612\.13116\.14406-nightly is older.* --allow-older --channel nightly\.$/m],
    ];
    for (const [what, plxd, release, tags, says] of cases) {
      const fake = computer(plxd);
      fake.deps.release = release;
      const { code, out } = await printed(() => run({}, fake.deps, plxd));
      assert.equal(code, 0, `${name}, ${what}: ${out}`);
      assert.deepEqual(fake.tags, tags, `${name}, ${what}`);
      assert.match(out, says, `${name}, ${what}`);
      fake.done();
    }
  }
});

test("connect and add stop before sign-in when no release has the computer's build", async () => {
  const none = releaseOf("v2612.13120.12557-nightly", []);
  // One from before the relay has it, which can't be used.
  const all = [none, releaseOf("v2610.10118.11324-nightly")];
  const app = { path: "/Applications/Parallax (Nightly).app/Contents/Resources/plxd", version: "2612.13120.12557-nightly" };
  /** @type {[import("../src/detect.mjs").Found | undefined, import("../src/connect.mjs").Deps["release"], RegExp][]} */
  const cases = [
    [undefined, findIn([none], all), /✗ No nightly release that works with Parallax Connect has a \w+ \w+ build ready\. Try again later\.$/],
    // The app's own release, which plx installs rather than an older one.
    [app, findIn([NIGHTLY]), /✗ plxd 2612\.13120\.12557-nightly is there, but its release has no \w+ \w+ build ready\. .* so nothing was changed\. Try again later\. To go back anyway, run again with --allow-older --channel nightly\.$/],
  ];
  for (const { name, run } of SETUPS)
    for (const [plxd, release, says] of cases) {
      const fake = computer(plxd);
      fake.deps.release = release;
      fake.deps.releaseOf = async () => none;
      const { code, out } = await printed(() => run({}, fake.deps, plxd));
      assert.equal(code, 1, `${name}: ${out}`);
      assert.match(out, says, name);
      assert.equal(fake.signIns(), 0, name);
      assert.deepEqual(fake.tags, [], name);
      fake.done();
    }
});

test("an Intel Mac is told there's no build for it, without reading every release", async () => {
  const fake = computer();
  fake.deps.details = async () => ({ os: "macos", arch: "x64", label: "Test", version: "1" });
  fake.deps.release = (channel, target) =>
    connect.findRelease(channel, target, { newest: async () => [NIGHTLY, STABLE], all: () => assert.fail("read every release") });
  const { code, out } = await printed(() => connect.connect({}, fake.deps));
  assert.equal(code, 1, out);
  assert.match(out, /✗ Parallax has no build for Intel Macs, only Apple silicon\./);
  assert.equal(fake.signIns(), 0);
  fake.done();
});

test("connect changes nothing, and doesn't sign in, when the plxd there doesn't say its release", async () => {
  const fake = computer({ path: HERE });
  // Without --channel, the nightly, which opens what any older one saved.
  for (const [channel, named] of /** @type {const} */ ([[undefined, "nightly"], ["nightly", "nightly"], ["stable", "stable"]])) {
    const { code, out } = await printed(() => connect.connect({ channel }, fake.deps));
    assert.equal(code, 1, out);
    assert.match(out, /✗ Can't tell which release \/home\/ryan\/\.parallax-plxd\/plxd is from, so nothing was changed\./);
    assert.ok(out.endsWith(`run again with --allow-older --channel ${named}.`), out);
  }
  assert.equal(fake.signIns(), 0);
  assert.deepEqual(fake.tags, []);
  fake.done();
});

/** The computer each of {@link SETUPS} sets up, as `add` is given it, and the command that does it again. */
const AGAIN = {
  connect: { options: {}, where: "this computer", again: "npx plx-cli connect" },
  add: { options: { user: "ryan", port: "2222" }, where: "box.local", again: "npx plx-cli connect add --user ryan --port 2222 box.local" },
};

test("connect and add stop before registering when plxd can't open its database, naming the computer", async () => {
  for (const { name, run } of SETUPS) {
    const { options, where, again } = AGAIN[/** @type {keyof typeof AGAIN} */ (name)];
    const plxd = { path: HERE, version: "2611.13022.10249" };
    const fake = computer(plxd, { store: "unavailable" });
    const { code, out } = await printed(() => run(options, fake.deps, plxd));
    assert.equal(code, 1, out);
    assert.ok(
      out.endsWith(`✗ plxd can't open its database. If a newer plxd ran on ${where}, ${again} --channel nightly brings everything back. Otherwise, run npx plx-cli doctor on ${where}.`),
      out,
    );
    assert.deepEqual(fake.calls(), ["host/health {}"]);
    fake.done();
  }
});

test("connect and add say ready only when plxd's login service took, for an installed plxd and a kept one", async () => {
  for (const { name, run } of SETUPS) {
    const { options, again } = AGAIN[/** @type {keyof typeof AGAIN} */ (name)];
    for (const plxd of [undefined, { path: HERE, version: "2612.13118.10000-nightly" }]) {
      const fake = computer(plxd);
      if (plxd) fake.deps.keep = async () => "failed";
      else fake.deps.install = async () => "failed";
      const { code, out } = await printed(() => run(options, fake.deps, plxd));
      assert.equal(code, 0, out);
      assert.doesNotMatch(out, /is ready/);
      assert.ok(out.includes(`✓ studio is online until it restarts or you sign out there, since plxd's login service didn't install. After that, ${again} brings it back.\n`), out);
      fake.done();
    }
  }
});

const NEWER = "2612.13118.10000-nightly";
/**
 * Each way to a restart of the plxd that runs there: an update of the one its login service runs, and
 * that service's setup for an app's own newer one and for a newer one that plx keeps.
 * @type {Record<"update" | "app" | "kept", { plxd: import("../src/detect.mjs").Found, runs: string, yes: string, no: string, why: string, left: string }>}
 */
const RESTARTS = {
  update: {
    plxd: { path: HERE, version: "2612.12806.12350-nightly" },
    runs: SERVICE_RUNS,
    yes: "✓ Installed Parallax 2612.13116.14406-nightly",
    no: "✓ Downloaded Parallax 2612.13116.14406-nightly, and left plxd running",
    why: "Finishing the update restarts plxd",
    left: "✓ studio is ready. It shows up in Parallax on your other devices. Once no agent is working there, run AGAIN to finish the update.",
  },
  app: {
    plxd: { path: "/Applications/Parallax (Nightly).app/Contents/Resources/plxd", version: NEWER },
    runs: PLXD_RUNS,
    yes: `✓ Installed Parallax ${NEWER}`,
    no: `✓ Downloaded Parallax ${NEWER}, and left plxd running`,
    why: "Setting up plxd's login service restarts plxd",
    left: "✓ studio is online until it restarts or you sign out there. Once no agent is working there, run AGAIN to set up plxd's login service.",
  },
  kept: {
    plxd: { path: HERE, version: NEWER },
    runs: PLXD_RUNS,
    yes: "✓ plxd starts at login",
    no: "✓ Left plxd's login service for later",
    why: "Setting up plxd's login service restarts plxd",
    left: "✓ studio is online until it restarts or you sign out there. Once no agent is working there, run AGAIN to set up plxd's login service.",
  },
};
const READY = "✓ studio is ready. It shows up in Parallax on your other devices.";

/**
 * {@link computer} with plx's own install and keep, on a computer whose first script prints `runs`. A
 * restart makes its plxd answer everything again. `restarted` tells whether there was one, and `open` how
 * many connections to plxd weren't closed.
 * @param {import("../src/detect.mjs").Found} plxd
 * @param {string} runs
 * @param {object} [state]
 * @param {string[]} [answers]
 */
function runningComputer(plxd, runs, state, answers) {
  const fake = computer(plxd, state, answers);
  let restarts = 0;
  let open = 0;
  const { plxd: start } = fake.deps;
  fake.deps.plxd = async (...args) => {
    const opened = await start(...args);
    open++;
    return { ...opened, close: () => (open--, opened.close()) };
  };
  const runner = /** @type {import("../src/run.mjs").Runner} */ (
    /** @type {unknown} */ ({
      script: async (/** @type {string} */ _shell, /** @type {string} */ script) => {
        if (!["macos", "linux", "windows"].some((os) => script === serviceScript(/** @type {import("../src/releases.mjs").Os} */ (os), true))) return { code: 0, stdout: `${runs}\n` };
        restarts++;
        fake.env.FAKE_PLXD = JSON.stringify({ ...state, silent: undefined });
        return { code: 0, stdout: "" };
      },
    })
  );
  fake.deps.install = (_runner, ...rest) => connect.install(runner, ...rest);
  fake.deps.keep = (_runner, ...rest) => connect.keep(runner, ...rest);
  return { ...fake, restarted: () => restarts > 0, open: () => open };
}

test("connect and add say how many agents are working, and restart plxd only after a yes", async () => {
  const question = "Restart plxd now? [y/N] ";
  /** @type {[string, number | null | string, string, boolean][]} */
  const cases = [
    ["2 agents are working on WHERE. WHY, which stops them.", 2, "y", true],
    ["1 agent is working on WHERE. WHY, which stops it.", 1, "", false],
    ["2 agents are working on WHERE. WHY, which stops them.", 2, " Yes", true],
    ["3 agents are working on WHERE. WHY, which stops them.", 3, "n", false],
    ["plx can't tell whether agents are working on WHERE. WHY, which stops any that are.", null, "", false],
    ["plx can't tell whether agents are working on WHERE. WHY, which stops any that are.", "\x1b[2J", "y", true],
    ["2 agents are working on WHERE. WHY, which stops them.", 2, "only later", false],
  ];
  for (const { name, run } of SETUPS) {
    const { options, where, again } = AGAIN[/** @type {keyof typeof AGAIN} */ (name)];
    for (const [what, { plxd, runs, yes, no, why, left }] of Object.entries(RESTARTS))
      // A yes and the default for each, and every answer for an update.
      for (const [says, runningAgents, answer, restarts] of what === "update" ? cases : cases.slice(0, 2)) {
        const fake = runningComputer(plxd, runs, { runningAgents }, [answer]);
        const { code, out } = await printed(() => run(options, fake.deps, plxd));
        assert.equal(code, 0, out);
        const lines = out.split("\n");
        const at = lines.indexOf(`! ${says.replace("WHERE", where).replace("WHY", why)}`);
        assert.notEqual(at, -1, `${name}, ${what}: ${out}`);
        assert.equal(lines[at + 1], restarts ? yes : no, out);
        assert.ok(lines.includes(restarts ? READY : left.replace("AGAIN", again)), out);
        assert.deepEqual(fake.asked, [question]);
        assert.equal(fake.restarted(), restarts, `${name}, ${what}`);
        assert.equal(fake.open(), 0, `${name}, ${what}`);
        assert.ok(fake.calls().includes('relay/register {"token":"good-token"}'), out);
        fake.done();
      }
  }
});

test("with no terminal, connect and add leave a plxd with working agents running, and name --stop-agents", async () => {
  for (const { name, run } of SETUPS) {
    const { options, where, again } = AGAIN[/** @type {keyof typeof AGAIN} */ (name)];
    for (const [what, { plxd, runs, yes, no, why, left }] of Object.entries(RESTARTS)) {
      const fake = runningComputer(plxd, runs, { runningAgents: 2 });
      fake.deps.terminal = false;
      const { code, out } = await printed(() => run(options, fake.deps, plxd));
      assert.equal(code, 0, out);
      assert.ok(out.includes(`\n! 2 agents are working on ${where}. ${why}, which stops them.\n  Left plxd running. To restart it anyway, run again with --stop-agents.\n${no}\n`), `${name}, ${what}: ${out}`);
      assert.ok(out.includes(`\n${left.replace("AGAIN", again)}\n`), out);
      assert.ok(!fake.restarted());

      // With it, plx restarts plxd without asking it first, so one that doesn't answer is no obstacle.
      const go = runningComputer(plxd, runs, { runningAgents: 2, silent: "initialize" });
      go.deps.terminal = false;
      const went = await printed(() => run({ ...options, stopAgents: true }, go.deps, plxd));
      assert.equal(went.code, 0, went.out);
      assert.doesNotMatch(went.out, /^!|working/m);
      assert.ok(went.out.includes(`\n${yes}\n`) && went.out.includes(`\n${READY}\n`), went.out);
      assert.ok(go.restarted());
      assert.equal(go.calls()[1], 'relay/register {"token":"good-token"}');
      for (const each of [fake, go]) {
        assert.deepEqual(each.asked, []);
        each.done();
      }
    }
  }
});

test("with no agent working, connect and add restart plxd and print what they do where none runs", async () => {
  for (const { name, run } of SETUPS)
    for (const [what, { plxd, runs }] of Object.entries(RESTARTS)) {
      const idle = runningComputer(plxd, runs, { runningAgents: 0 });
      const none = runningComputer(plxd, "");
      const { code, out } = await printed(() => run({}, idle.deps, plxd));
      assert.equal(code, 0, out);
      assert.equal(out, (await printed(() => run({}, none.deps, plxd))).out, `${name}, ${what}`);
      assert.ok(out.includes(`\n${READY}\n`), out);
      assert.deepEqual([idle.restarted(), none.restarted()], [true, false], `${name}, ${what}`);
      assert.deepEqual(idle.asked, []);
      for (const fake of [idle, none]) fake.done();
    }
});

// Its timeout is under the fake's 30 s, since plx treats a plxd that ended like one that doesn't answer.
test("connect and add give a plxd that never answers 10 seconds, and connect after a yes", { timeout: 25_000 }, async (t) => {
  const { plxd, runs } = RESTARTS.update;
  for (const { name, run } of SETUPS) {
    const { options, where, again } = AGAIN[/** @type {keyof typeof AGAIN} */ (name)];
    for (const silent of ["initialize", "host/health"])
      for (const answer of ["y", "n"]) {
        t.signal.throwIfAborted();
        const fake = runningComputer(plxd, runs, { silent }, [answer]);
        const { sleep } = fake.deps;
        // The 10 seconds pass as soon as plxd has the request it never answers.
        fake.deps.sleep = async (ms) => {
          if (ms !== 10_000) return sleep(ms);
          const before = fake.calls().length;
          while (silent === "host/health" && fake.calls().length === before) await sleep(5);
        };
        const { code, out } = await printed(() => run(options, fake.deps, plxd));
        assert.ok(out.includes(`\n! plx can't tell whether agents are working on ${where}. Finishing the update restarts plxd, which stops any that are.\n`), `${name}, ${silent}: ${out}`);
        assert.equal(fake.restarted(), answer === "y");
        assert.equal(code, answer === "y" ? 0 : 1, out);
        const stuck = `\n✗ plx can't connect ${where} yet, since plxd doesn't answer there. Once no agent is working there, run ${again} --stop-agents.`;
        assert.ok(answer === "y" ? out.includes(`\n${READY}\n`) : out.endsWith(stuck), out);
        fake.done();
      }
  }
});

test("the 10 seconds end with plxd's answer, so connect can wait longer for a device", async () => {
  const { plxd, runs } = RESTARTS.update;
  const fake = runningComputer(plxd, runs, { runningAgents: 1, pairInMs: 300 });
  const { sleep } = fake.deps;
  // They pass once connect waits for the device.
  fake.deps.sleep = async (ms) => {
    if (ms !== 10_000) return sleep(ms);
    while (!fake.calls().some((call) => call.startsWith("access/setupCode"))) await sleep(5);
  };
  const { code, out } = await printed(() => connect.connect({}, fake.deps));
  assert.equal(code, 0, out);
  assert.match(out, /✓ Added to Parallax from MacBook Air\./);
  fake.done();
});

test("connect doesn't restart a plxd with working agents that its login service runs on that release already", async () => {
  const { plxd, runs, yes } = RESTARTS.update;
  for (const runningAgents of [2, 0]) {
    const fake = runningComputer(plxd, runs, { runningAgents, release: "2612.13116.14406-nightly" });
    const { code, out } = await printed(() => connect.connect({}, fake.deps));
    assert.equal(code, 0, out);
    assert.ok(out.includes(`\n→ Installing Parallax on this computer\n${yes}\n`) && out.includes(`\n${READY}\n`), out);
    assert.deepEqual(fake.asked, []);
    assert.equal(fake.restarted(), runningAgents === 0);
    fake.done();
  }
  // An app's own plxd on that release still needs the login service.
  const app = runningComputer(RESTARTS.app.plxd, RESTARTS.app.runs, { runningAgents: 2, release: NEWER });
  await printed(() => connect.connect({}, app.deps));
  assert.equal(app.asked.length, 1);
  app.done();
});

test("connect and add say when the plxd they keep waits for an older one that runs to be restarted", async () => {
  const { plxd } = RESTARTS.kept;
  const release = "2612.12806.12350-nightly";
  for (const { name, run } of SETUPS) {
    const { options, again } = AGAIN[/** @type {keyof typeof AGAIN} */ (name)];
    /** @type {[string, string, string, boolean?][]} */
    const cases = [
      // With --channel stable, the next run would keep it again.
      [SERVICE_RUNS, release, `${READY} An update to plxd ${NEWER} is waiting. Once no agent is working there, run ${again} to finish the update.`],
      [SERVICE_RUNS, NEWER, READY],
      // Replaced by an older one on purpose, which runs already.
      [SERVICE_RUNS, STABLE.tag_name.slice(1), READY, true],
      // An app's own, left running: setting up the login service starts the newer one too.
      [PLXD_RUNS, release, RESTARTS.kept.left.replace("AGAIN", `${again} --channel stable`)],
    ];
    for (const [runs, release, says, allowOlder] of cases) {
      const fake = runningComputer(plxd, runs, { runningAgents: 2, release });
      const { code, out } = await printed(() => run({ ...options, channel: "stable", allowOlder }, fake.deps, plxd));
      assert.equal(code, 0, out);
      assert.ok(out.split("\n").includes(says), `${name}: ${out}`);
      assert.equal(fake.asked.length, runs === PLXD_RUNS ? 1 : 0);
      assert.ok(!fake.restarted());
      fake.done();
    }
  }
});

test("connect stops at a plxd from before Parallax Connect that it can't restart yet", async () => {
  const { plxd, runs } = RESTARTS.update;
  const fake = runningComputer(plxd, runs, { runningAgents: 1, release: "2610.10118.11324" });
  const { code, out } = await printed(() => connect.connect({}, fake.deps));
  assert.equal(code, 1, out);
  assert.ok(out.endsWith("\n✗ plx can't connect this computer yet, since plxd 2610.10118.11324 runs there, which is too old for Parallax Connect. Once no agent is working there, run npx plx-cli connect."), out);
  assert.ok(!fake.calls().some((call) => call.startsWith("relay/")), out);
  fake.done();
});

test("the command for later has the options this run had", async () => {
  const { plxd, runs } = RESTARTS.update;
  for (const { name, run } of SETUPS) {
    const { options, again } = AGAIN[/** @type {keyof typeof AGAIN} */ (name)];
    const fake = runningComputer(plxd, runs, { runningAgents: 1 });
    const { out } = await printed(() => run({ ...options, channel: "stable", allowOlder: true }, fake.deps, plxd));
    assert.ok(out.includes(`run ${again} --channel stable --allow-older to finish the update.\n`), out);
    fake.done();
  }
});

test("the command for later quotes a name that a shell would change, and no other", { skip: process.platform === "win32" }, async () => {
  const { plxd, runs } = RESTARTS.update;
  /** @type {[string, string | undefined, string][]} */
  const cases = [
    ["box.local", "CORP\\sam", "--user 'CORP\\sam' box.local"],
    ["box.local", "Ryan S", "--user 'Ryan S' box.local"],
    ["CORP\\sam@box.local", undefined, "'CORP\\sam@box.local'"],
    ["ryan_s-2@192.168.1.20", undefined, "ryan_s-2@192.168.1.20"],
  ];
  for (const [destination, user, typed] of cases) {
    const fake = runningComputer(plxd, runs, { runningAgents: 1 });
    const { out } = await printed(() => addTo(destination, { ...(user && { user }) }, fake.deps, plxd));
    assert.ok(out.includes(`run npx plx-cli connect add ${typed} to finish the update.\n`), out);
    fake.done();
  }
});

test("when input ends at the question, as with Ctrl-C, connect and add stop and say how to finish", async () => {
  for (const { name, run } of SETUPS) {
    const { options, again } = AGAIN[/** @type {keyof typeof AGAIN} */ (name)];
    for (const [what, { plxd, runs, no, left }] of Object.entries(RESTARTS)) {
      const fake = runningComputer(plxd, runs, { runningAgents: 1 });
      fake.deps.prompt = async () => Promise.reject(new Error("Input ended before an answer."));
      const { code, out } = await printed(() => run(options, fake.deps, plxd));
      assert.equal(code, 1, out);
      const version = /Parallax (\S+),/.exec(no)?.[1];
      const state = version ? `plxd ${version} is in place, but the one that runs wasn't restarted` : "plxd wasn't restarted";
      const later = left.slice(left.indexOf("Once no agent")).replace("AGAIN", again);
      assert.ok(out.endsWith(`\n\n✗ Stopped. ${state}. ${later}`), `${name}, ${what}: ${out}`);
      assert.ok(!fake.restarted() && !fake.calls().some((call) => call.startsWith("relay/")), out);
      fake.done();
    }
  }
});

test("keep sets up the login service without a download, and says whether it took", async () => {
  /** @type {string[]} */
  const scripts = [];
  let result = { code: 0, stdout: "" };
  const runner = /** @type {import("../src/run.mjs").Runner} */ (
    /** @type {unknown} */ ({ script: async (/** @type {string} */ shell, /** @type {string} */ script) => (scripts.push(`${shell} ${script}`), result) })
  );
  const target = (/** @type {"linux" | "windows"} */ os) => ({ os, arch: /** @type {const} */ ("x64"), label: os, version: "1" });
  /** @type {import("../src/connect.mjs").Service | undefined} */
  let took;
  const never = async () => assert.fail("no plxd runs");
  const run = (/** @type {"linux" | "windows"} */ os) => printed(async () => ((took = await connect.keep(runner, target(os), "box", never)), 0));
  assert.match((await run("linux")).out, /✓ plxd starts at login$/);
  assert.equal(took, "on");
  result = { code: 0, stdout: "Installing\r\nwarning: plxd's login service didn't install, so plxd runs until you sign out.\r\n" };
  assert.match((await run("windows")).out, /\n {2}warning: plxd's login service didn't install, so plxd runs until you sign out\.\n✓ Started plxd$/);
  assert.equal(took, "failed");
  assert.deepEqual(scripts.map((script) => script.split(" ")[0]), ["sh", "powershell"]);
  for (const script of scripts) assert.doesNotMatch(script, /https?:/);
  result = { code: 4, stdout: "" };
  await printed(async () => (await assert.rejects(connect.keep(runner, target("linux"), "box", never)), 0));
  // One its service runs already isn't restarted, so nothing is asked.
  result = { code: 0, stdout: `${SERVICE_RUNS}\n` };
  assert.match((await run("linux")).out, /✓ plxd starts at login$/);
  assert.equal(took, "on");
});

test("a stable behind the release list's page is still found, and a failed lookup leaves the default on nightly", async () => {
  const nightly = releaseOf("v2611.10423.14450-nightly");
  const linux = { os: /** @type {const} */ ("linux"), arch: /** @type {const} */ ("x64"), label: "box", version: "1" };
  const real = globalThis.fetch;
  const log = console.log;
  console.log = () => {};
  try {
    for (const status of [403, 500]) {
      /** @type {string[]} */
      const urls = [];
      globalThis.fetch = async (url) => (urls.push(String(url)), String(url).endsWith("/latest") ? new Response("{}", { status }) : Response.json([nightly]));
      assert.equal((await connect.findRelease("nightly", linux)).tag_name, nightly.tag_name);
      assert.equal(urls.length, 1, String(status));
      assert.equal((await connect.findRelease(undefined, linux)).tag_name, nightly.tag_name);
      assert.equal(urls.length, 3, String(status));
    }
    globalThis.fetch = async (url) => Response.json(String(url).endsWith("/latest") ? STABLE : [nightly]);
    assert.equal((await connect.findRelease("stable", linux)).tag_name, STABLE.tag_name);
  } finally {
    globalThis.fetch = real;
    console.log = log;
  }
});

test("where only a stable will do, a failed lookup is GitHub's error, and only its 404 says there's none", async () => {
  const linux = { os: /** @type {const} */ ("linux"), arch: /** @type {const} */ ("x64"), label: "box", version: "1" };
  const real = globalThis.fetch;
  const log = console.log;
  /** @type {string[]} */
  let lines = [];
  console.log = (line) => void lines.push(line);
  try {
    /** @type {[number, RegExp][]} */
    const cases = [
      [403, /^✗ GitHub answered 403 rate limited for the latest release\.$/],
      [500, /^✗ GitHub answered 500 rate limited for the latest release\.$/],
      [404, /^✗ Parallax has no stable release yet\. Run again with --channel nightly\.$/],
    ];
    for (const [status, says] of cases) {
      lines = [];
      globalThis.fetch = async (url) => (String(url).endsWith("/latest") ? new Response("{}", { status, statusText: "rate limited" }) : Response.json([NIGHTLY]));
      await assert.rejects(connect.findRelease("stable", linux));
      assert.match(lines.at(-1) ?? "", says);
    }
    // One among the newest 30 is enough.
    globalThis.fetch = async (url) => (String(url).endsWith("/latest") ? new Response("{}", { status: 403 }) : Response.json([NIGHTLY, STABLE]));
    assert.equal((await connect.findRelease("stable", linux)).tag_name, STABLE.tag_name);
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
  const never = async () => assert.fail("no plxd runs");
  const found = await printed(async () => (await connect.install(runner, target("linux"), "box", release, "nightly", never), 0));
  assert.match(found.out, /✓ Installed Parallax 1\.0\.0-nightly/);
  assert.match(scripts[0] ?? "", /https:\/\/dl\/parallax-plxd-1\.0\.0-nightly-linux-x64/);
  await printed(async () => {
    await assert.rejects(connect.install(runner, target("windows"), "box", release, "nightly", never));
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

test("the signal plx gives up with ends plxd attach", { timeout: 10_000 }, async () => {
  for (const silent of ["initialize", "host/health"]) {
    const child = spawn(process.execPath, [FAKE], { stdio: "pipe", env: { ...process.env, FAKE_PLXD: JSON.stringify({ silent }) } });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    const stop = new AbortController();
    const runner = /** @type {import("../src/run.mjs").Runner} */ (/** @type {unknown} */ ({ attach: () => child }));
    const opened = realDeps(true).plxd(runner, "linux", stop.signal);
    const health = silent === "initialize" ? opened : (await opened).call("host/health");
    stop.abort();
    await assert.rejects(health, /^Error: plxd didn't answer in time\.$/);
    await exited;
  }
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

test("add signs in here, then installs and links over ssh", { skip: process.platform === "win32" }, async () => {
  const fake = fakes();
  const home = mkdtempSync(path.join(tmpdir(), "plx-home-"));
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  mkdirSync(path.join(home, ".parallax-plxd"));
  // ssh runs the remote command here, in the fake home, but the details script, which would find this
  // computer's own plxd. `-O exit` ends nothing.
  writeFileSync(path.join(bin, "ssh"), `#!/bin/sh\necho "$*" >> "$HOME/ssh.log"\ncase " $* " in *" -O "*) exit 0 ;; esac\nfor last; do :; done\n[ "$last" != "sh -s" ] || { ${details({ path: HERE, version: "2611.10101.10000-nightly" })}; exit; }\nexec /bin/sh -c "$last"\n`);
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
    // The shared connection has ended when add is done, so nothing writes here after it.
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

test("a command that ends without reading its script gives its exit code", { skip: process.platform === "win32" }, async () => {
  const listening = process.listenerCount("SIGINT");
  const runner = sshRunner("box.local", {});
  // More than a pipe holds, so the write is still going when ssh ends.
  const { code } = await withSsh("exit 255", () => runner.script("sh", "#".repeat(1_000_000), true).finally(runner.close));
  assert.equal(code, 255);
  // Closed, it leaves a signal to whoever else listens.
  assert.equal(process.listenerCount("SIGINT"), listening);
});

test("a signal that ends plx closes add's shared connection first", { skip: process.platform === "win32", timeout: 60_000 }, async () => {
  const module = (/** @type {string} */ file) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);
  const plxd = `${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)}`;
  /** @type {[string, NodeJS.Signals, number][]} */
  const cases = [
    ["Signing in", "SIGINT", 130],
    ["Signing in", "SIGTERM", 143],
    ["Signing in", "SIGHUP", 129],
    ["Waiting for a device", "SIGINT", 130],
    ["Waiting for a device", "SIGTERM", 143],
  ];
  const ssh = `echo "$*" >> "$SSH_LOG"
case " $* " in *" -O "*) exit 0 ;; esac
for last; do :; done
case $last in uname*) echo 'Linux x86_64' ;; "sh -s") ${details()} ;; *) exec ${plxd} ;; esac`;
  await withSsh(ssh, () =>
    Promise.all(
      cases.map(async ([at, signal, exit]) => {
        const dir = mkdtempSync(path.join(tmpdir(), "plx-signal-"));
        const log = path.join(dir, "ssh.log");
        const script = `import { add } from ${module("connect.mjs")};
import { readDetails } from ${module("install.mjs")};
import { attach } from ${module("plxd.mjs")};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deps = {
  terminal: true,
  release: async () => ({ tag_name: "v2612.13116.14406-nightly", prerelease: true, assets: [] }),
  signIn: () => ${at === "Signing in" ? "sleep(60_000)" : `"good-token"`},
  details: readDetails,
  install: async () => true,
  plxd: (runner, os) => attach(runner.attach(os)),
  sleep,
};
process.exitCode = await add("box.local", {}, deps);`;
        const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
          stdio: ["ignore", "pipe", "inherit"],
          env: { ...process.env, SSH_LOG: log, FAKE_PLXD: JSON.stringify({ pairAfterCodes: 99 }), FAKE_PLXD_LOG: "" },
        });
        let out = "";
        child.stdout.on("data", (chunk) => {
          if (!out.includes(at) && (out += chunk).includes(at)) child.kill(signal);
          else out += chunk;
        });
        const code = await new Promise((resolve) => child.once("close", resolve));
        const calls = readFileSync(log, "utf8").trim().split("\n");
        rmSync(dir, { recursive: true, force: true });
        assert.equal(code, exit, `${at}, ${signal}: ${out}`);
        assert.doesNotMatch(out, /✗/);
        assert.match(calls.at(-1) ?? "", /^-O exit .* -- box\.local$/);
        const folder = /ControlPath=(\S+)\/%C/.exec(calls[0] ?? "")?.[1] ?? "";
        assert.match(folder, /^\/tmp\/plxc-/);
        assert.equal(existsSync(folder), false);
      }),
    ),
  );
});

test("add says what to run there, with the channel it was given, when ssh can't connect", { skip: process.platform === "win32" }, async () => {
  const fake = fakes();
  for (const [options, command] of /** @type {const} */ ([[{}, "npx plx-cli connect"], [{ channel: "stable" }, "npx plx-cli connect --channel stable"]])) {
    const { code, out } = await printed(() => withSsh("exit 255", () => connect.add("box.local", options, fake.deps)));
    assert.equal(code, 1, out);
    assert.ok(out.endsWith(`or run ${command} on it.`), out);
    assert.equal(fake.signIns(), 0);
  }
  fake.done();
});
