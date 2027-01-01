// @ts-check
// `plx connect` and its subcommands (0091): set up a computer for Parallax Connect over Parallax
// Relay with one sign-in, and manage it after. Everything plxd does here goes over `plxd attach`,
// its trusted local connection, or over ssh for `connect add`.

import https from "node:https";

import { attemptLines, PART_NAMES } from "./attempts.mjs";
import { localOs, sshTarget, step, StepFailed } from "./install.mjs";
import {
  allReleases,
  channelOf,
  channelOfVersion,
  compareVersions,
  fetchReleases,
  hasPlxd,
  isReleaseVersion,
  OS_NAMES,
  pickAsset,
  pickDefault,
  pickRelease,
  supportsRelay,
  versionOf,
  withSha256,
} from "./releases.mjs";
import { localRunner, sshRunner } from "./run.mjs";
import { installScript, NO_SERVICE, PLXD_RUNS, psQuote, REMOTE_PORT, SERVICE_RUNS, serviceScript, shQuote } from "./scripts.mjs";

/** @typedef {import("./plxd.mjs").Plxd} Plxd */
/** @typedef {import("./releases.mjs").Channel} Channel */
/** @typedef {import("./releases.mjs").Release} Release */
/** @typedef {import("./run.mjs").Runner} Runner */
/** @typedef {import("./releases.mjs").Os} Os */
/** @typedef {import("./detect.mjs").Target} Target */

/**
 * @typedef {"on" | "failed" | "waiting" | "behind"} Service How setup leaves plxd's login service. It
 *   runs plxd, or it didn't install. Or plxd still has to restart, which would stop its agents: for the
 *   service to be set up, or for the service that runs plxd to start the release just installed.
 */

/**
 * @callback MayRestart Decides whether plxd restarts now, which stops its agents (PLX-2069).
 * @param {"waiting" | "behind"} service What's left without the restart.
 * @param {string} [version] The release just installed.
 * @returns {Promise<Service | undefined>} How plxd's login service stays, or undefined to restart plxd.
 */

/**
 * What the commands reach outside this process, so tests can fake each.
 * @typedef {object} Deps
 * @property {(channel: Channel | undefined, target: Target) => Promise<Release>} release Finds the
 *   release to install on `target`, from the default channel without `channel`.
 * @property {(version: string) => Promise<Release>} releaseOf Finds the release of a version.
 * @property {boolean} terminal Whether stdin is a terminal. Without one, nobody is there to answer
 *   or to wait, so setup ends at a printed code, and approves no device from input.
 * @property {(command: import("./signin.mjs").SignInCommand) => Promise<string>} signIn Signs in for
 *   `command` and resolves to a Clerk access token.
 * @property {(hostId: string) => Promise<{ idToken: string, computer: string }>} [prove] Has the
 *   account vouch for a computer's key in the browser here (0116). Missing with no browser.
 * @property {(runner: Runner, os: Os) => Promise<Target>} details Finds the OS details of the
 *   computer `runner` reaches, and the plxd on it.
 * @property {(runner: Runner, target: Target, name: string, release: Release, channel: Channel, mayRestart: MayRestart) => Promise<Service>} install
 *   Installs `release`'s plxd with its login service on `target` through `runner`.
 * @property {(runner: Runner, target: Target, name: string, mayRestart: MayRestart) => Promise<Service>} keep
 *   The same for the plxd that's installed there already, which it doesn't replace.
 * @property {(runner: Runner, os: Os, signal?: AbortSignal) => Promise<Plxd>} plxd Opens `plxd attach`
 *   through `runner` on an `os` computer. `signal` ends it.
 * @property {(question: string, signal?: AbortSignal) => Promise<string>} prompt Asks the user for
 *   a line, until `signal` aborts the question.
 * @property {() => Promise<string[]>} routes This computer's routes, from its listener.
 * @property {() => import("./attempts.mjs").Attempt[]} attempts The last try at each computer from
 *   here (PLX-1996).
 * @property {(ms: number) => Promise<void>} sleep
 */

/**
 * @typedef {object} Options
 * @property {Channel} [channel] The release's channel. Without it, the one the computer's plxd is
 *   on, or where there's none, {@link pickDefault} chooses.
 * @property {boolean} [allowOlder] Install the release even over a newer plxd.
 * @property {boolean} [stopAgents] Restart plxd without asking, even while agents are working.
 * @property {string} [user] The SSH user for `add`.
 * @property {string} [port] The SSH port for `add`.
 * @property {string} [device] The `DPoP` key thumbprint of the device whose Allow is enough, from
 *   its Add computer's command, which never crosses the relay (0091).
 */

/**
 * @typedef {object} Place The computer being set up, for messages.
 * @property {string} name
 * @property {string} again The command that sets it up again from here.
 */

/** How long setup waits for plxd to reach the relay and listen. */
const ONLINE_TIMEOUT_MS = 60_000;

/** How long a plxd that setup hasn't restarted has to answer. */
const ANSWER_TIMEOUT_MS = 10_000;

/** What the command for later does, by what a restart would have. */
const TO_FINISH = { behind: "to finish the update", waiting: "to set up plxd's login service" };

/**
 * `value` as one word of a printed command, for zsh, bash and PowerShell, which read single quotes alike.
 * They differ on a `'` within, which ssh refuses in a name, so this OS's shell decides.
 * @param {string} value
 */
const word = (value) => (/^[\w@:./-]+$/.test(value) ? value : process.platform === "win32" ? psQuote(value) : shQuote(value));

/**
 * Runs `body` with a step failure's ✗ already printed as exit 1, and any other error printed.
 * @param {() => Promise<number | void>} body
 * @returns {Promise<number>}
 */
async function exitCode(body) {
  try {
    return (await body()) ?? 0;
  } catch (error) {
    if (!(error instanceof StepFailed)) console.log(`✗ ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

/**
 * The sign-in step, resolving to the access token. A failure goes to stderr, so a script that reads
 * stderr sees why it stopped.
 * @param {Deps} deps
 * @param {string} done The ✓ line's text.
 * @param {import("./signin.mjs").SignInCommand} command
 * @returns {Promise<string>}
 */
const signInStep = (deps, done, command) => {
  if (deps.prove && command !== "remove")
    console.log("Your browser asks you to allow Parallax twice: once to sign in, and once so your other computers trust this one.");
  return step("Signing in to Parallax", async () => [done, await deps.signIn(command)], console.error);
};

/**
 * Runs `body` with plxd open through `runner` on an `os` computer, this one by default, closing
 * it after.
 * @template T
 * @param {Deps} deps
 * @param {(plxd: Plxd) => Promise<T>} body
 * @param {Runner} [runner]
 * @param {Os} [os]
 */
async function withPlxd(deps, body, runner = localRunner(), os = localOs() ?? "linux") {
  const plxd = await deps.plxd(runner, os);
  try {
    return await body(plxd);
  } finally {
    plxd.close();
  }
}

/**
 * `plx connect`: finds the release for this computer, signs in, installs plxd with its login service
 * here, and links it. Resolves to the exit code.
 * @param {Options} options
 * @param {Deps} deps
 */
export function connect(options, deps) {
  const runner = localRunner();
  return exitCode(async () => {
    const os = localOs();
    if (!os) throw new Error(`Parallax doesn't run on ${process.platform}.`);
    const target = await step("Finding this computer's OS", async () => {
      const target = await deps.details(runner, os);
      return [`${target.label}: ${target.version} (${target.arch})`, target];
    });
    await setUp(runner, target, { name: "this computer", again: "npx plx-cli connect" }, options, deps, "connect");
  });
}

/**
 * What `connect` and `connect add` share once they know the computer: finds the release for it, signs
 * in, installs that plxd, or keeps the one there, with its login service, and links it. Where plxd can't
 * restart yet, it links the one that runs.
 * @param {Runner} runner
 * @param {Target} target
 * @param {Place} place
 * @param {Options} options
 * @param {Deps} deps
 * @param {import("./signin.mjs").SignInCommand} command
 */
async function setUp(runner, target, place, options, deps, command) {
  const release = await releaseFor(target, options, deps);
  const token = await signInStep(deps, "Signed in to Parallax Connect", command);
  const later = `Once no agent is working there, run ${place.again}${options.channel ? ` --channel ${options.channel}` : ""}${options.allowOlder ? " --allow-older" : ""}`;
  /** @type {MayRestart} */
  const mayRestart = (service, version) => askToRestart(runner, target.os, place.name, later, options, deps, service, version);
  const service = release
    ? await deps.install(runner, target, place.name, release, channelOf(release), mayRestart)
    : await deps.keep(runner, target, place.name, mayRestart);
  const left = service === "waiting" || service === "behind";
  const plxd = left ? await openRunning(runner, target.os, place.name, later, deps) : await deps.plxd(runner, target.os);
  try {
    const update = !release && service === "on" ? waitingUpdate(plxd, target) : undefined;
    const linked = update
      ? await link(plxd, token, place, "behind", `An update to plxd ${update} is waiting. Once no agent is working there, run ${place.again}`, deps)
      : await link(plxd, token, place, service, later, deps);
    await finish(plxd, deps, linked, options.device);
  } finally {
    plxd.close();
  }
}

/**
 * The version of the plxd that setup kept, when an older one still runs, as after a "no" to its update.
 * A `--channel` that kept it would keep it again, so the command that finishes the update has none.
 * @param {Plxd} running
 * @param {Target} target
 * @returns {string | undefined}
 */
function waitingUpdate({ version }, { plxd }) {
  if (!version || !plxd?.version || !isReleaseVersion(version)) return undefined;
  return compareVersions(version, plxd.version) < 0 ? plxd.version : undefined;
}

/**
 * Opens the plxd that runs and gets its `host/health`, or rejects when that takes longer than
 * {@link ANSWER_TIMEOUT_MS}.
 * @param {Runner} runner
 * @param {Os} os
 * @param {Deps} deps
 * @returns {Promise<{ plxd: Plxd, health: any }>}
 */
async function reach(runner, os, deps) {
  const stop = new AbortController();
  let waiting = true;
  void deps.sleep(ANSWER_TIMEOUT_MS).then(() => waiting && stop.abort());
  try {
    const plxd = await deps.plxd(runner, os, stop.signal);
    return { plxd, health: await plxd.call("host/health") };
  } catch (error) {
    stop.abort();
    throw error;
  } finally {
    waiting = false;
  }
}

/**
 * {@link MayRestart} for the plxd `runner` reaches. It can restart with no agent working, with
 * `--stop-agents`, or once the user says yes. A plxd that doesn't say how many are working may have
 * some. One that's `version` already, under its login service, has nothing to restart for, so it stays
 * while agents are working.
 * @param {Runner} runner
 * @param {Os} os
 * @param {string} name
 * @param {string} later
 * @param {Options} options
 * @param {Deps} deps
 * @param {"waiting" | "behind"} service
 * @param {string} [version]
 * @returns {Promise<Service | undefined>}
 */
async function askToRestart(runner, os, name, later, options, deps, service, version) {
  if (options.stopAgents) return undefined;
  const running = await reach(runner, os, deps).catch(() => undefined);
  running?.plxd.close();
  const working = running?.health?.runningAgents;
  if (working === 0) return undefined;
  if (service === "behind" && running?.plxd.version === version) return "on";
  const [agents, them] = !Number.isInteger(working)
    ? ["plx can't tell whether agents are working", "any that are"]
    : working === 1
      ? ["1 agent is working", "it"]
      : [`${working} agents are working`, "them"];
  const why = service === "behind" ? "Finishing the update restarts plxd" : "Setting up plxd's login service restarts plxd";
  console.log(`! ${agents} on ${name}. ${why}, which stops ${them}.`);
  if (!deps.terminal) {
    console.log("  Left plxd running. To restart it anyway, run again with --stop-agents.");
    return service;
  }
  // Ctrl-C ends the input, and leaves the cursor behind the question.
  const answer = await deps.prompt("Restart plxd now? [y/N] ").catch(() => {
    console.log("");
    const state = version ? `plxd ${version} is in place, but the one that runs wasn't restarted` : "plxd wasn't restarted";
    throw new Error(`Stopped. ${state}. ${later} ${TO_FINISH[service]}.`);
  });
  return /^y/i.test(answer.trim()) ? undefined : service;
}

/**
 * Opens the plxd that setup didn't restart, or throws with what to run `later` when it can't be linked:
 * it doesn't answer, or it's from before Parallax Connect.
 * @param {Runner} runner
 * @param {Os} os
 * @param {string} name
 * @param {string} later
 * @param {Deps} deps
 * @returns {Promise<Plxd>}
 */
async function openRunning(runner, os, name, later, deps) {
  const plxd = (await reach(runner, os, deps).catch(() => undefined))?.plxd;
  if (!plxd) throw new Error(`plx can't connect ${name} yet, since plxd doesn't answer there. ${later} --stop-agents.`);
  const { version } = plxd;
  if (!version || !isReleaseVersion(version) || supportsRelay(`v${version}`)) return plxd;
  plxd.close();
  throw new Error(`plx can't connect ${name} yet, since plxd ${version} runs there, which is too old for Parallax Connect. ${later}.`);
}

/**
 * `plx connect add <ssh destination>`: the same setup on another computer over ssh, with the
 * sign-in shown here. The only path that uses ssh, and only once. ssh comes before the sign-in, since
 * the release depends on the computer, and there may be none to sign in for. Its shared connection
 * outlasts a slow sign-in, so a password is asked once.
 * @param {string} destination `[user@]host`, as ssh takes it.
 * @param {Options} options
 * @param {Deps} deps
 */
export function add(destination, options, deps) {
  const target = options.user ? `${options.user}@${destination}` : destination;
  const runner = sshRunner(target, { port: options.port });
  return exitCode(async () => {
    const instead = `npx plx-cli connect${options.channel ? ` --channel ${options.channel}` : ""}`;
    const details = await sshTarget(runner, destination, target, instead);
    const ssh = `${options.user ? `--user ${word(options.user)} ` : ""}${options.port ? `--port ${options.port} ` : ""}${word(destination)}`;
    await setUp(runner, details, { name: destination, again: `npx plx-cli connect add ${ssh}` }, options, deps, "add");
  }).finally(() => runner.close());
}

/** Where the install puts plxd (0072), on any OS. @param {string} file */
const isInstalled = (file) => /[\\/]\.parallax-plxd[\\/]plxd(\.exe)?$/.test(file);

/**
 * The release to install on `target`, or undefined to keep the plxd there. Never one older than
 * that plxd without `allowOlder`: an older plxd can't open a database a newer one changed, so no
 * thread loads and the computer goes offline (PLX-1965). Where only an app has the newer plxd, it's
 * that plxd's own release. Throws, with nothing changed, when that plxd's version is unknown.
 * @param {Target} target
 * @param {Options} options
 * @param {Deps} deps
 * @returns {Promise<Release | undefined>}
 */
async function releaseFor(target, options, deps) {
  const { plxd } = target;
  if (plxd && !plxd.version && !options.allowOlder)
    throw new Error(
      `Can't tell which release ${plxd.path} is from, so nothing was changed. An older plxd can't open what a newer one saved. To replace it anyway, run again with --allow-older --channel ${options.channel ?? "nightly"}.`,
    );
  const channel = options.channel ?? (plxd?.version ? channelOfVersion(plxd.version) : undefined);
  if (plxd?.version && !options.channel) console.log(`  plxd ${plxd.version} is there, so it stays on the ${channel} channel.`);
  const release = await deps.release(channel, target);
  if (!plxd) return release;
  const version = versionOf(release);
  if (plxd.version && compareVersions(version, plxd.version) >= 0) return release;
  if (options.allowOlder) {
    const age = plxd.version ? `is older than the plxd there, ${plxd.version}` : "may be older than the plxd there";
    console.log(`! Parallax ${version} ${age}. If that one changed the database, threads won't load and your devices can't reach the computer. Nothing is deleted, and a newer plxd opens it again.`);
    return release;
  }
  const own = plxd.version && !isInstalled(plxd.path) ? await deps.releaseOf(plxd.version) : undefined;
  if (own && !hasPlxd(own, target))
    throw new Error(
      `plxd ${plxd.version} is there, but its release has no ${build(target)} ready. The ${channelOf(release)} release ${version} is older, and may not open what it saved, so nothing was changed. Try again later. To go back anyway, run again with --allow-older --channel ${channelOf(release)}.`,
    );
  console.log(`✓ Kept plxd ${plxd.version}. The ${channelOf(release)} release ${version} is older, and may not open what it saved. To go back anyway, run again with --allow-older --channel ${channelOf(release)}.`);
  return own;
}

/** What `target` needs from a release, for people. @param {Target} target */
const build = ({ os, arch }) => `${OS_NAMES[os]} ${arch} build`;

/**
 * The newest release of `channel`, or without one of {@link pickDefault}'s, that has `target`'s plxd,
 * or a failed step that names the fix when there's none or it's older than the relay. Runs before
 * sign-in, so nobody signs in to a setup that can't finish.
 * @param {Channel | undefined} channel
 * @param {Target} target
 * @param {{ newest: () => Promise<Release[]>, all: () => AsyncIterable<Release> | Iterable<Release> }} [releases]
 *   GitHub's newest, with its latest stable unless only a nightly will do, and all of them.
 * @returns {Promise<Release>}
 */
export function findRelease(channel, target, releases = { newest: () => fetchReleases(channel !== "nightly", channel === "stable"), all: allReleases }) {
  return step(channel ? `Finding the newest ${channel} release` : "Finding the release to install", async () => {
    const list = await releases.newest();
    const newest = channel ? pickRelease(list, channel) : pickDefault(list);
    if (!supportsRelay(newest.tag_name)) {
      const fix = channel === "stable" ? "Run again with --channel nightly." : "Try again once a newer nightly is out.";
      throw new Error(`The newest ${channelOf(newest)} release, ${newest.tag_name}, is too old for Parallax Connect. ${fix}`);
    }
    const release = hasPlxd(newest, target) ? newest : await newestWithPlxd(newest, target, list, releases.all);
    return [`Parallax ${versionOf(release)} works with Parallax Connect`, release];
  });
}

/**
 * The newest release on `newest`'s channel that has `target`'s plxd, when `newest` doesn't. Looks in
 * `list` first, then in `all`, since the stable before a new one is often older than those.
 * @param {Release} newest
 * @param {Target} target
 * @param {Release[]} list
 * @param {() => AsyncIterable<Release> | Iterable<Release>} all
 * @returns {Promise<Release>}
 */
async function newestWithPlxd(newest, target, list, all) {
  for (const releases of [list, all()]) {
    for await (const release of releases) {
      if (release.draft || channelOf(release) !== channelOf(newest) || !hasPlxd(release, target)) continue;
      if (!supportsRelay(release.tag_name)) break;
      console.log(`  ${versionOf(newest)} is newer, but its ${build(target)} isn't ready.`);
      return release;
    }
  }
  throw new Error(`No ${channelOf(newest)} release that works with Parallax Connect has a ${build(target)} ready. Try again later.`);
}

/**
 * Installs `release`'s plxd alone, with its login service, through `runner` (0072). A plxd that runs
 * goes on until `mayRestart` lets the service restart it.
 * @param {Runner} runner
 * @param {Target} target
 * @param {string} name
 * @param {Release} release
 * @param {Channel} channel
 * @param {MayRestart} mayRestart
 * @returns {Promise<Service>}
 */
export function install(runner, target, name, release, channel, mayRestart) {
  return step(`Installing Parallax on ${name}`, async () => {
    const installer = await withSha256(pickAsset(release, target.os, target.arch, true));
    const { version } = installer;
    const script = installScript(target.os, installer, channel, true, false);
    const service = await startService(runner, target, script, `The install failed on ${name}`, (left) => mayRestart(left, version));
    const left = service === "waiting" || service === "behind";
    return [left ? `Downloaded Parallax ${version}, and left plxd running` : `Installed Parallax ${version}`, service];
  });
}

/**
 * Installs the login service of the plxd already in `~/.parallax-plxd` through `runner`, without
 * replacing that plxd (0072). A plxd that runs without the service goes on until `mayRestart` lets the
 * service restart it.
 * @param {Runner} runner
 * @param {Target} target
 * @param {string} name
 * @param {MayRestart} mayRestart
 * @returns {Promise<Service>}
 */
export function keep(runner, target, name, mayRestart) {
  return step(`Setting up plxd's login service on ${name}`, async () => {
    const script = serviceScript(target.os, false);
    // One that the service runs already needs nothing.
    const service = await startService(runner, target, script, `plxd didn't start on ${name}`, async (left) => (left === "behind" ? "on" : mayRestart(left)));
    if (service === "waiting") return ["Left plxd's login service for later", service];
    return [service === "failed" ? "Started plxd" : "plxd starts at login", service];
  });
}

/**
 * Runs `script`, which sets up plxd's login service unless a plxd runs. Then `stays` says how that one
 * stays, or the service restarts it. Throws `failure` with the exit code when a script fails.
 * @param {Runner} runner
 * @param {Target} target
 * @param {string} script
 * @param {string} failure
 * @param {(left: "waiting" | "behind") => Promise<Service | undefined>} stays
 * @returns {Promise<Service>}
 */
async function startService(runner, target, script, failure, stays) {
  const run = async (/** @type {string} */ script) => {
    const { code, service } = await runScript(runner, target, script);
    if (code !== 0) throw new Error(`${failure} (exit ${code}).`);
    return service;
  };
  const service = await run(script);
  if (service !== "waiting" && service !== "behind") return service;
  return (await stays(service)) ?? run(serviceScript(target.os, true));
}

/**
 * Runs an install or service script. Its steps only matter when it fails, or when it warns.
 * @param {Runner} runner
 * @param {Target} target
 * @param {string} script
 * @returns {Promise<{ code: number, service: Service }>}
 */
async function runScript(runner, target, script) {
  const { code, stdout } = await runner.script(target.os === "windows" ? "powershell" : "sh", script, true);
  const lines = stdout.split(/\r?\n/);
  for (const line of lines) if (line && (code !== 0 || line.startsWith("warning:"))) console.log(`  ${line}`);
  const said = (/** @type {string} */ start) => lines.some((line) => line.startsWith(start));
  return { code, service: said(NO_SERVICE) ? "failed" : said(PLXD_RUNS) ? "waiting" : said(SERVICE_RUNS) ? "behind" : "on" };
}

/**
 * Registers the host with the relay under the token's account, turns on `relay` and `remote`,
 * and waits until plxd is connected to the relay and listening. Prints its name as the relay
 * lists it, and that it's ready, or that a restart ends it, and what to run `later`. Resolves to the names
 * of the account's other computers, and the devices that had joined before any could reach it. A plxd
 * that can't open its database can't keep the settings, so that stops it first.
 * @param {Plxd} plxd
 * @param {string} token
 * @param {Place} place
 * @param {Service} service
 * @param {string} later
 * @param {Deps} deps
 * @returns {Promise<Linked>}
 */
async function link(plxd, token, { name, again }, service, later, deps) {
  const joined = await step("Adding this computer to your account", async () => {
    if ((await plxd.call("host/health")).store === "unavailable")
      throw new Error(
        `plxd can't open its database. If a newer plxd ran on ${name}, ${again} --channel nightly brings everything back. Otherwise, run npx plx-cli doctor on ${name}.`,
      );
    // Registering with another account forgets the devices that joined, so they're read after it.
    await plxd.call("relay/register", { token });
    const joined = joinedDevices(await plxd.call("access/get"));
    await plxd.call("host/settings/set", { relay: true, remote: true });
    return ["Added to your account", joined];
  });
  return step("Connecting it", async () => {
    for (let waited = 0; ; waited += 1000) {
      const status = await plxd.call("remote/sessions");
      if (status.relay?.connected && status.listening) break;
      if (waited >= ONLINE_TIMEOUT_MS) {
        const why = status.relay?.problem ?? status.problem ?? "it didn't connect in time";
        throw new Error(`It isn't online: ${why}`);
      }
      await deps.sleep(1000);
    }
    const listed = await plxd.call("relay/hosts", { token }).catch(() => undefined);
    /** @type {{ name: string, thisComputer: boolean }[]} */
    const hosts = listed?.hosts ?? [];
    const self = hosts.find((host) => host.thisComputer);
    const others = hosts.filter((host) => !host.thisComputer && host.name).map((host) => host.name);
    const shown = self?.name ?? "This computer";
    const ready = `${shown} is ready. It shows up in Parallax on your other devices.`;
    const done = {
      on: ready,
      behind: `${ready} ${later} ${TO_FINISH.behind}.`,
      failed: `${shown} is online until it restarts or you sign out there, since plxd's login service didn't install. After that, ${again} brings it back.`,
      waiting: `${shown} is online until it restarts or you sign out there. ${later} ${TO_FINISH.waiting}.`,
    };
    return [done[service], { others, joined }];
  });
}

/**
 * @typedef {object} Linked
 * @property {string[]} [others] The account's other computers, to say where to look.
 * @property {Joined[]} [joined] The devices that had joined. Any other is new.
 */

/** @typedef {{ thumbprint: string, name: string }} Joined A device that let itself in (0116). */

/**
 * What's left once the computer is online: the account vouches for it, in a browser here, and its
 * first device gets in. With both the account's word and `requireApproval` off, devices signed in to
 * the account connect by themselves (0116), and there's nothing to wait for.
 * @param {Plxd} plxd
 * @param {Deps} deps
 * @param {Linked} linked
 * @param {string} [device]
 */
async function finish(plxd, deps, linked, device) {
  let state = await plxd.call("access/get");
  // An older plxd leaves `proven` out, and takes no proof.
  if (deps.prove && state.proven === false) {
    const { prove } = deps;
    const proved = step("Asking your account to vouch for this computer", async () => {
      const { hostId } = await plxd.call("relay/id");
      return ["Your account's other computers can trust this one", await plxd.call("access/prove", await prove(hostId))];
    });
    // Its step says why it failed. The code shown next does the same.
    state = await proved.catch(() => state);
  }
  if (deps.terminal && state.proven && state.requireApproval === false)
    return console.log("✓ Devices signed in to your account connect to it by themselves. You're done, and you can close this terminal. If one shows a code instead, run plx connect approve here.");
  await approveNewDevice(plxd, deps, state, linked, device);
}

/** The devices that joined, from `access/get`'s answer. An older plxd lists none. @param {any} access @returns {Joined[]} */
const joinedDevices = (access) => access.joinedClients ?? [];

/** 6 digits as every screen shows them. @param {string} code */
const spaced = (code) => `${code.slice(0, 3)} ${code.slice(3)}`;

/**
 * Waits until a signed-in device joins, a new setup code each time one lapses, and prints its
 * name. A device that asks shows its code here and there. The device named by `device` needs only
 * its own Allow. Any other also needs Enter here, since nothing it holds tells it from a client
 * with a caught token. With no terminal, it prints one setup code and ends, so with no device
 * named, the code has to be typed. Where devices join by themselves (0116), the code is for showing
 * them that this computer is the user's.
 * @param {Plxd} plxd
 * @param {Deps} deps
 * @param {any} state `access/get`'s answer.
 * @param {Linked} [linked] Without `joined`, the devices in `state`.
 * @param {string} [device] The thumbprint of the device whose Allow is enough.
 */
async function approveNewDevice(plxd, deps, state, { others = [], joined = joinedDevices(state) } = {}, device) {
  // An older plxd leaves it out, and asks about every device.
  const joins = state.requireApproval === false;
  const before = joined.map(({ thumbprint }) => thumbprint);
  // plxd keeps the code and the device it names after plx exits, so a script ends here rather than
  // waiting on a person.
  if (!deps.terminal) {
    const { code, expiresAt } = await plxd.call("access/setupCode", device ? { device } : {});
    const how = device ? "Allow it on the device that gave this command, or type it" : "Type it";
    console.log(`Setup code: ${code} (works until ${expiresAt}). ${how} in Parallax on a signed-in device. plx connect approve shows a new one.`);
    return;
  }
  const where = others.length === 1 ? others[0] : "your other computer";
  console.log(
    joins
      ? "\nDevices signed in to your account connect to this computer by themselves."
      : `\nParallax on ${where} shows a code to compare when you go back to it.`,
  );
  for (;;) {
    const { code, expiresAt } = await plxd.call("access/setupCode", device ? { device } : {});
    console.log(
      joins
        ? `\nTo let agents on your other computers work here too, type ${spaced(code)} for this one in Settings > Computers there.`
        : `\nNo device at hand? Type ${spaced(code)} in Parallax on any signed-in device.`,
    );
    console.log("Waiting for a device (Ctrl-C to stop; plx connect approve picks this up later).");
    const lapses = deps.sleep(Math.max(0, Date.parse(expiresAt) - Date.now())).then(() => undefined);
    const name = await waitForDevice(plxd, deps, device, before, lapses);
    if (name) {
      console.log(`✓ Added to Parallax from ${name}. You're done, and you can close this terminal.`);
      return;
    }
    console.log("The code lapsed. Here's a new one.");
  }
}

/**
 * Follows `access/get` until a device joins, and resolves to its name, or to undefined once
 * `lapses` does. Shows each request that waits, by the name it gave and its code.
 * @param {Plxd} plxd
 * @param {Deps} deps
 * @param {string | undefined} device
 * @param {string[]} before The thumbprints of the devices that had joined already.
 * @param {Promise<undefined>} lapses
 * @returns {Promise<string | undefined>}
 */
async function waitForDevice(plxd, deps, device, before, lapses) {
  let state = await plxd.call("access/get");
  /** @type {string | undefined} The request shown. */
  let shown;
  /** @type {{ name: string, thumbprint: string } | undefined} Whose request was shown last. */
  let asker;
  /** @type {AbortController | undefined} */
  let asking;
  /** @type {Promise<{ answer: string }> | undefined} */
  let answered;
  try {
    for (;;) {
      if (state.setupApproved) return state.setupApproved;
      // An approved device, or this computer's own app, allowed it.
      if (asker && state.approvedClients.includes(asker.thumbprint)) return asker.name;
      const late = joinedDevices(state).find(({ thumbprint }) => !before.includes(thumbprint));
      if (late) return late.name;
      const pending = state.pending?.code ? state.pending : undefined;
      if (pending?.id !== shown) {
        asking?.abort();
        asking = answered = undefined;
        shown = pending?.id;
        if (pending) {
          asker = pending;
          console.log(`\n${pending.name} asks to use this computer. It should show ${spaced(pending.code)}.`);
          if (device) console.log("Allow it there if it shows the same code.");
          else {
            asking = new AbortController();
            const question = "If it does, Allow it there and press Enter here. n denies: ";
            // An abort leaves the question unanswered, which approves nothing.
            answered = deps.prompt(question, asking.signal).then((answer) => ({ answer }), () => new Promise(() => {}));
          }
        }
      }
      const next = await Promise.race([plxd.call("access/get", { after: state.version }), lapses, ...(answered ? [answered] : [])]);
      if (!next) return undefined;
      if (!("answer" in next)) {
        state = next;
        continue;
      }
      asking = answered = undefined;
      const request = shown;
      if (["n", "no"].includes(next.answer.trim().toLowerCase())) {
        await plxd.call("access/deny", { request });
        console.log("✓ Denied it.");
        state = await plxd.call("access/get");
        continue;
      }
      await plxd.call("access/approve", { request });
      return asker?.name;
    }
  } finally {
    asking?.abort();
  }
}

/**
 * `plx connect approve`: approves a new device's waiting request after its code shows, with
 * Enter, or denies it with `n`. With none waiting, shows a code to type on a device, as setup
 * ends.
 * @param {Deps} deps
 */
export function approve(deps) {
  return exitCode(() =>
    withPlxd(deps, async (plxd) => {
      let state = await plxd.call("access/get");
      if (!state.pending) return approveNewDevice(plxd, deps, state);
      if (!state.pending.code) console.log(`${state.pending.name} asked to sign in. Waiting for it to show its code…`);
      while (state.pending && !state.pending.code) state = await plxd.call("access/get", { after: state.version });
      const pending = state.pending;
      if (!pending) throw new Error("The request went away before it showed a code.");
      console.log(`${pending.name} asks to sign in to this computer, with the code ${pending.code}.`);
      const answer = (await deps.prompt("Approve it if that device shows the same code. Enter approves, n denies: ")).trim().toLowerCase();
      if (answer === "n" || answer === "no") {
        await plxd.call("access/deny", { request: pending.id });
        console.log(`✓ Denied ${pending.name}.`);
      } else {
        await plxd.call("access/approve", { request: pending.id });
        console.log(`✓ Approved ${pending.name}.`);
      }
    }),
  );
}

/**
 * `plx connect unlink`: turns `relay` off and keeps the registration, so the host id and webhook
 * URLs stay. New account sign-ins stop; sessions already issued stay until revoked in Settings.
 * @param {Deps} deps
 */
export function unlink(deps) {
  return exitCode(() =>
    withPlxd(deps, async (plxd) => {
      await plxd.call("host/settings/set", { relay: false });
      console.log("✓ This computer is off Parallax Connect. It stays on your account, so plx connect brings it back.");
      console.log("  Devices already signed in keep their sessions until you remove them in Settings.");
    }),
  );
}

/**
 * `plx connect remove`: signs in again, since nothing kept the token, removes this host from the
 * account on the relay, and turns `relay` off so plxd stops reconnecting. No proof lets a device in
 * here from then on (0116), until someone signs in here again. An older plxd takes none anyway.
 * @param {Deps} deps
 */
export function remove(deps) {
  return exitCode(() =>
    withPlxd(deps, async (plxd) => {
      const token = await signInStep(deps, "Signed in", "remove");
      await step("Removing this computer from your account", async () => {
        const { hostId } = await plxd.call("relay/id");
        await plxd.call("relay/remove", { token, hostId });
        await plxd.call("access/signOut").catch(() => undefined);
        await plxd.call("host/settings/set", { relay: false });
        return [`Removed ${hostId} from your account`, undefined];
      });
    }),
  );
}

/**
 * plxd's connection check (PLX-1356): a real stream through the relay back to this computer.
 * plx holds no token, so plxd proves itself with its key, and a sign-in isn't tested beyond the
 * relay accepting that key. A plxd with no `relay/check` is reported as a problem like any other.
 * @param {Plxd} plxd
 */
async function readCheck(plxd) {
  try {
    const { failed, problem, fix, roundTripMs, diagnostics } = await plxd.call("relay/check");
    return {
      ok: !failed,
      /** @type {"signIn" | "relay" | "listener" | "stream" | null} */
      failed: failed ?? null,
      /** @type {string | null} */
      problem: problem ?? null,
      /** @type {string | null} */
      fix: fix ?? null,
      /** @type {number | null} */
      roundTripMs: roundTripMs ?? null,
      /** @type {string | null} */
      diagnostics: diagnostics ?? null,
    };
  } catch (error) {
    return {
      ok: false,
      failed: null,
      problem: `plxd couldn't run the check: ${error instanceof Error ? error.message : String(error)}`,
      fix: "Run plx connect to update plxd.",
      roundTripMs: null,
      diagnostics: null,
    };
  }
}

/**
 * The rows `plx connect status` shows for the check.
 * @param {Awaited<ReturnType<typeof readCheck>>} check
 * @returns {[string, string][]}
 */
function checkRows({ ok, failed, problem, fix, roundTripMs }) {
  if (ok) return [["Connection check", `passed: a stream through the relay took ${roundTripMs} ms`]];
  const where = failed ? `failed at ${PART_NAMES[failed]}` : "couldn't run";
  return [
    ["Connection check", `${where}: ${problem}`],
    ["What to do", fix ?? ""],
  ];
}

/**
 * What `plx connect status` reports. `--json` prints this object, so its field names stay stable
 * (see the README).
 * @param {Plxd} plxd
 * @param {Deps} deps
 */
async function readStatus(plxd, deps) {
  const [{ hostId }, access, settings, sessions] = await Promise.all([
    plxd.call("relay/id"),
    plxd.call("access/get"),
    plxd.call("host/settings/get"),
    plxd.call("remote/sessions"),
  ]);
  return {
    /** @type {string | null} */
    account: access.account ?? null,
    /** @type {string} */
    hostId,
    relay: {
      on: settings.relay === true,
      connected: sessions.relay?.connected === true,
      /** @type {string | null} */
      problem: sessions.relay?.problem ?? null,
    },
    remote: {
      on: settings.remote === true,
      listening: sessions.listening === true,
      /** @type {string | null} */
      problem: sessions.problem ?? null,
    },
    /** @type {string[]} */
    routes: sessions.listening ? await deps.routes().catch(() => []) : [],
    /** @type {number} */
    approvedDevices: access.approvedClients.length + (access.joinedClients?.length ?? 0),
    /** @type {string | null} */
    waitingDevice: access.pending?.name ?? null,
    check: await readCheck(plxd),
  };
}

/**
 * `plx connect status`: the account, host id, relay state, routes, whether a real stream through
 * the relay reaches this computer, and how the last try at each other computer went. With `json`,
 * stdout gets only `readStatus`'s object, and a failure goes to stderr.
 * @param {Deps} deps
 * @param {boolean} [json]
 */
export function status(deps, json = false) {
  const read = () => withPlxd(deps, (plxd) => readStatus(plxd, deps));
  if (json)
    return read().then(
      (report) => (console.log(JSON.stringify(report, null, 2)), 0),
      (error) => (console.error(`✗ ${error instanceof Error ? error.message : String(error)}`), 1),
    );
  return exitCode(async () => {
    const { account, hostId, relay, remote, routes, approvedDevices, waitingDevice, check } = await read();
    const rows = [
      ["Account", account ?? "not signed in (run plx connect)"],
      ["Host id", hostId],
      ["Relay", !relay.on ? "off" : relay.connected ? "on, connected" : `on, not connected${relay.problem ? `: ${relay.problem}` : ""}`],
      ["Network access", !remote.on ? "off" : remote.listening ? "on, listening" : `on, not listening${remote.problem ? `: ${remote.problem}` : ""}`],
      ["Routes", routes.length ? routes.join(", ") : "none"],
      ["Approved devices", String(approvedDevices)],
      ...checkRows(check),
    ];
    const width = Math.max(...rows.map(([label]) => label?.length ?? 0));
    for (const [label, value] of rows) console.log(`${(label ?? "").padEnd(width)}  ${value}`);
    for (const line of attemptLines(deps.attempts())) console.log(line);
    if (waitingDevice) console.log(`\n${waitingDevice} is waiting for approval. Run plx connect approve.`);
  });
}

/**
 * This computer's routes, best first, as its remote listener's public descriptor reports them
 * (0065). The listener's certificate is self-signed and this only reads the routes, so it isn't
 * checked.
 * @param {number} [port]
 * @returns {Promise<string[]>}
 */
export function localRoutes(port = REMOTE_PORT) {
  return new Promise((resolve, reject) => {
    const req = https.get({ host: "127.0.0.1", port, path: "/.well-known/parallax", rejectUnauthorized: false, timeout: 5000 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => {
        try {
          const routes = JSON.parse(body).routes;
          resolve(Array.isArray(routes) ? routes.filter((route) => typeof route === "string") : []);
        } catch (error) {
          reject(error);
        }
      });
    });
    req.once("timeout", () => req.destroy(new Error("The listener didn't answer.")));
    req.once("error", reject);
  });
}
