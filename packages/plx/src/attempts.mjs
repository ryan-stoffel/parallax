// @ts-check
// This computer's tries at connecting to the user's other computers (PLX-1996), from its logs:
// what `plx connect status` says of the last one at each, and `plx connect trace <id>`. It only
// reads files, so it works while plxd is stopped.
//
// plxd appends a JSON line for each try to `logs/connect/<computer>.log` (`daemon/src/attempt.rs`),
// the app names them in `desktop/logs/connection.log`, and a plxd that's connected to names the other
// computer's try in `logs/plxd.log`.

import { createReadStream, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

/**
 * One route of a try, as plxd logged it.
 * @typedef {object} Route
 * @property {string} route Its kind: `relay`, `lan`, `tailnet`, or `local`.
 * @property {[string, number][]} stages The checkpoints it passed, with milliseconds since the start.
 * @property {string} [stage] Where it stopped, and why.
 * @property {string} [reason]
 */

/**
 * One try, as plxd logged it.
 * @typedef {object} Attempt
 * @property {string} computer The other computer's host id, or for one paired on the network, its
 *   certificate's fingerprint.
 * @property {string | null} name
 * @property {string} trace The try's id.
 * @property {string} at When it started.
 * @property {"connect" | "signIn"} does
 * @property {boolean} ok
 * @property {string | null} stage Where it stopped, and why.
 * @property {string | null} reason
 * @property {string | null} over The route it connected over.
 * @property {number} ms How long it took.
 * @property {Route[]} routes
 */

/** The parts of the way to a computer, in order. The first four are `plx connect status`'s check's. */
export const PART_NAMES = {
  signIn: "sign-in",
  relay: "the relay",
  stream: "the stream",
  listener: "the listener",
  key: "the computer's key",
  access: "access",
  session: "the session",
};

const REASONS = {
  noToken: "the app gave no sign-in",
  refused: "the relay didn't take the sign-in",
  rateLimited: "too many requests",
  dailyLimit: "the other computer used today's data through the relay",
  paused: "Parallax Connect is paused",
  busy: "the other computer has too many connections open",
  unreachable: "nothing answered",
  timeout: "it took too long",
  offline: "the other computer isn't connected to the relay",
  noAnswer: "the other computer didn't join",
  notFound: "the account has no such computer",
  wrongKey: "another key answered",
  notApproved: "the other computer hasn't let this one in",
  removed: "the other computer removed this one",
  incompatible: "the app and the other computer are on different versions",
  failed: "it failed",
};

const ROUTES = { relay: "relay", lan: "same network", tailnet: "Tailscale", local: "this computer" };

/** The most lines of another log that `trace` prints, as a connection that stays up can log many. */
const MAX_LINES = 200;

/** Whether `text` is a try's id. @param {unknown} text */
export const isTrace = (text) => typeof text === "string" && /^[0-9a-f]{16}$/.test(text);

/** `text` without control or direction characters: names in a log are the other computers' own. @param {string} text */
const plain = (text) => text.replace(/[\p{Cc}\p{Cf}]/gu, " ");

/** What `names` calls `name`, or itself, as a newer plxd may say more. @param {Record<string, string>} names @param {string} name */
const called = (names, name) => (Object.hasOwn(names, name) ? names[name] : name);

/** @param {{ stage?: string | null, reason?: string | null }} stop */
const stoppedAt = ({ stage, reason }) => `stopped at ${called(PART_NAMES, stage ?? "")}: ${called(REASONS, reason ?? "failed")}`;

/** @param {unknown} value */
const text = (value) => (typeof value === "string" ? plain(value) : null);

/**
 * A line of a computer's log, or undefined for one that isn't a try, such as one cut short.
 * @param {string} computer
 * @param {string} line
 * @returns {Attempt | undefined}
 */
function parse(computer, line) {
  try {
    const { trace, at, does, name, ok, stage, reason, over, ms, routes } = JSON.parse(line);
    if (!isTrace(trace) || Number.isNaN(Date.parse(at))) return undefined;
    return {
      computer,
      name: text(name),
      trace,
      at: new Date(at).toISOString(),
      does: does === "signIn" ? "signIn" : "connect",
      ok: ok === true,
      stage: text(stage),
      reason: text(reason),
      over: text(over),
      ms: Number(ms),
      routes: (Array.isArray(routes) ? routes : []).map((/** @type {any} */ each) => ({
        route: text(each.route) ?? "",
        stages: (each.stages ?? []).map((/** @type {[unknown, unknown]} */ [stage, ms]) => [text(stage) ?? "", Number(ms)]),
        ...(each.stage && { stage: plain(String(each.stage)), reason: plain(String(each.reason)) }),
      })),
    };
  } catch {
    return undefined;
  }
}

/** A file's lines, or none when it isn't there. @param {string} file */
function linesOf(file) {
  try {
    return readFileSync(file, "utf8").split("\n");
  } catch {
    return [];
  }
}

/** Each computer's log of tries, as its id and its files, the older part first. @param {string} dataDir */
function logs(dataDir) {
  const dir = path.join(dataDir, "logs", "connect");
  /** @type {string[]} */
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    // No tries yet, or a plxd from before it logged them.
  }
  const computers = new Set(names.flatMap((name) => /^([\w-]+)\.log(?:\.1)?$/.exec(name)?.[1] ?? []));
  return [...computers].map((computer) => ({ computer, files: [`${computer}.log.1`, `${computer}.log`].map((name) => path.join(dir, name)) }));
}

/** The app's log, the oldest part first. @param {string} dataDir */
const appLog = (dataDir) => ["connection.log.2", "connection.log.1", "connection.log"].map((name) => path.join(dataDir, "desktop", "logs", name));

/**
 * Reads tries as the app saw them. plxd's part ends once it's through to the other computer, so a try
 * the app then gave up on, such as for its version, is one that worked in plxd's log.
 * @param {string} dataDir
 * @returns {(attempt: Attempt) => Attempt}
 */
function asTheAppSaw(dataDir) {
  /** @type {Map<string, { stage: string, reason: string }>} */
  const stops = new Map();
  for (const line of appLog(dataDir).flatMap(linesOf)) {
    // Text in quotes can be another computer's name, so it's left out.
    const said = line.replace(/"(?:[^"\\]|\\.)*"/g, "");
    const [, id, stage, reason] = / client_attempt .*\btrace=(\w+) stage=(\w+) reason=(\w+)/.exec(said) ?? [];
    if (id && stage && reason) stops.set(id, { stage, reason });
  }
  return (attempt) => {
    const stop = attempt.ok ? stops.get(attempt.trace) : undefined;
    return stop ? { ...attempt, ...stop, ok: false } : attempt;
  };
}

/**
 * The last try at each computer, the newest first.
 * @param {string} dataDir
 * @returns {Attempt[]}
 */
export function lastAttempts(dataDir) {
  // By when each started, as a slow one is written after one that started later.
  const newest = (/** @type {Attempt} */ a, /** @type {Attempt} */ b) => b.at.localeCompare(a.at);
  const last = logs(dataDir).flatMap(({ computer, files }) => {
    const tries = files.flatMap(linesOf).flatMap((line) => parse(computer, line) ?? []);
    return tries.sort(newest).slice(0, 1);
  });
  return last.sort(newest).map(asTheAppSaw(dataDir));
}

/** What the user calls the computer, or the start of its id. @param {Attempt} attempt */
const nameOf = ({ name, computer }) => name || computer.slice(0, 8);

/** How a try went, in a phrase. @param {Attempt} attempt */
function outcome(attempt) {
  const { ok, does, over, ms } = attempt;
  if (!ok) return stoppedAt(attempt);
  const way = over ? ` over ${called(ROUTES, over)}` : "";
  return `${does === "signIn" ? "signed in" : "connected"}${way} in ${ms} ms`;
}

/**
 * The lines `plx connect status` shows for `attempts`.
 * @param {Attempt[]} attempts
 * @returns {string[]}
 */
export function attemptLines(attempts) {
  if (!attempts.length) return [];
  const width = Math.max(...attempts.map((attempt) => nameOf(attempt).length));
  return [
    "",
    "Last try at each computer from here:",
    ...attempts.map((attempt) => `  ${nameOf(attempt).padEnd(width)}  ${attempt.at}  ${attempt.trace}  ${outcome(attempt)}`),
    "plx connect trace <id> shows one's stages.",
  ];
}

/**
 * The lines of the log at `file` that name the try `id`, at most {@link MAX_LINES}. It's read a
 * piece at a time, since plxd's own log is never rotated.
 * @param {string} file
 * @param {string} id
 */
async function linesNaming(file, id) {
  const named = new RegExp(`\\btrace=${id}\\b`);
  /** @type {string[]} */
  const found = [];
  try {
    for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
      if (!named.test(line)) continue;
      if (found.length === MAX_LINES) return [...found, "…"];
      found.push(plain(line));
    }
  } catch {
    // It isn't there.
  }
  return found;
}

/**
 * `plx connect trace <id>`: everything this computer's logs have on one try, each route's stages in
 * order. The id is the same on the other computer, where it finds that end's lines. Resolves to the
 * exit code, 1 when nothing names it.
 * @param {string} id
 * @param {string} dataDir
 */
export async function trace(id, dataDir) {
  /** @type {string[]} */
  const out = [];
  const seen = asTheAppSaw(dataDir);
  for (const { computer, files } of logs(dataDir))
    for (const line of files.flatMap(linesOf)) {
      const logged = line.includes(id) ? parse(computer, line) : undefined;
      if (logged?.trace !== id) continue;
      const attempt = seen(logged);
      out.push(`${attempt.does === "signIn" ? "Sign-in" : "Connection"} to ${nameOf(attempt)} at ${attempt.at}: ${outcome(attempt)}`);
      for (const route of attempt.routes) {
        out.push(`  Route: ${called(ROUTES, route.route)}`);
        for (const [stage, ms] of route.stages) out.push(`  ${String(ms).padStart(7)} ms  ${stage}`);
        if (route.stage) out.push(`              ${stoppedAt(route)}`);
      }
    }
  const others = [
    { from: "The app", files: appLog(dataDir) },
    { from: "plxd", files: [path.join(dataDir, "logs", "plxd.log")] },
  ];
  for (const { from, files } of others) {
    const lines = (await Promise.all(files.map((file) => linesNaming(file, id)))).flat();
    if (lines.length) out.push(`${from}:`, ...lines.map((line) => `  ${line}`));
  }
  if (!out.length) {
    console.error(`✗ No log on this computer names ${id}.`);
    return 1;
  }
  console.log(out.join("\n"));
  return 0;
}
