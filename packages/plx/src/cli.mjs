// @ts-check
// plx: Parallax's command line. `plx connect` sets a computer up for Parallax Connect over
// Parallax Relay with one sign-in (0091), `plx doctor` checks Parallax on this computer, `plx web
// verify` checks the hosted client against a release (0108), and `devices`, `add`, and `setup`
// keep the Tailscale path (0056) for the release that migrates it.

import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { isTrace, lastAttempts, trace } from "./attempts.mjs";
import * as connect from "./connect.mjs";
import { doctor, resolveDataDir } from "./doctor.mjs";
import { readDetails } from "./install.mjs";
import { attach, VERSION } from "./plxd.mjs";
import { fetchRelease } from "./releases.mjs";
import { canOpenBrowser, clerkOf, openBrowser, proveComputer, signIn } from "./signin.mjs";
import { add, setup } from "./tailscale-setup.mjs";
import { listDevices, TAGGED } from "./tailscale.mjs";
import { verify, WEB_ORIGIN } from "./web.mjs";

const HELP = `plx: Parallax's command line.

Usage:
  plx connect                        Sign in, install plxd here, and connect this computer to
                                     your Parallax account
  plx connect add <ssh destination>  The same on another computer over SSH, signing in here
  plx connect approve                Approve a device waiting to sign in, or show a new code
                                     for one to type
  plx connect status [--json]        Show the account, host id, relay state, and routes, check a
                                     real connection through the relay, and show the last try
                                     at each other computer
  plx connect trace <id>             Show the stages of one try at connecting, by the id that the
                                     app, plx connect status, and the logs on both computers
                                     give it
  plx connect unlink                 Turn Parallax Relay off here, keeping the registration
  plx connect remove                 Sign in again and remove this computer from your account
  plx doctor                         Check Parallax on this computer, fix what it can, and hand
                                     the rest to claude or codex to look into and file an issue
  plx web verify [url]               Fetch each file a release's hosted client lists from url
                                     (default ${WEB_ORIGIN}), and its pages, and
                                     report any that differ or send another CSP. The release is
                                     the one whose manifest the site serves, or --release. It
                                     detects a swap after the fact, when you run it, doesn't stop
                                     one, and sees an added file only at the paths it fetches

Tailscale (until the release after this one):
  plx devices [--json]               List your devices on your tailnet
  plx add <device>                   Install Parallax on a device over SSH and connect it
  plx setup                          Install Parallax on this computer and connect it

Options:
  --channel stable|nightly   Which release to install. Without it, connect stays on the channel of
                             the plxd there. Where there's none, it installs the newest stable when
                             it supports Parallax Relay, else the newest nightly. add and setup
                             install the newest nightly
  --allow-older              For connect and connect add: replace the plxd there even with an older
                             one, which may not open its threads. Without it, a newer plxd is kept
  --stop-agents              For connect and connect add: restart plxd without asking, even while
                             agents are working, which stops them. Without it, plx asks first, and
                             with no terminal, leaves plxd running and says what's left to do
  --no-browser               Sign in on any device, with a link and a short code printed here,
                             rather than in a browser on this computer. Automatic over SSH,
                             without a display, and with no terminal
  --device=<key>             For connect and connect add, where new devices need approval: the
                             signed-in device whose Allow is enough, as Add computer's command
                             names it. Without it, Allow also takes Enter in this terminal
  --user <user>              The SSH user for add (default: ssh's own)
  --port <port>              The SSH port for add
  --headless                 Install plxd alone, without the app, for the Tailscale add and setup
                             (Linux always gets plxd alone; connect always installs plxd alone)
  --dry-run                  Print the Tailscale steps and install script without installing
  --json                     Print devices or connect status as JSON
  --agent claude|codex       The agent doctor hands off to, without asking
  --model <model>            The model doctor's agent uses (default: the agent's own)
  --release <tag>            The release web verify checks against (default: the one whose
                             manifest the site serves, among the newest 30 and newest stable)
  -h, --help                 Show this help
  -v, --version              Show plx's version`;

const CONNECT_COMMANDS = new Set(["add", "approve", "status", "trace", "unlink", "remove"]);

/** plxd's data folder here. */
const dataDir = () => resolveDataDir(process.platform, homedir(), process.env);

/**
 * Makes the function that asks a question and resolves to the next line of `input`, or rejects
 * once input ends, since no answer can come. Piped input keeps one interface for the run, paused
 * between questions so plx can exit: a new one would lose the lines the last one read ahead and
 * never hear of an end that already passed. A terminal gets one per question, since an open one
 * holds raw mode, where Ctrl-C wouldn't stop plx, and `signal` withdraws a terminal's question,
 * which rejects it and leaves later questions working.
 * @param {NodeJS.ReadableStream & { isTTY?: boolean }} input
 * @param {NodeJS.WritableStream & { isTTY?: boolean }} output
 * @returns {(question: string, signal?: AbortSignal) => Promise<string>}
 */
export function lineReader(input, output) {
  const terminal = input.isTTY === true;
  /** @type {{ reader: import("node:readline/promises").Interface, lines: AsyncIterator<string> } | undefined} */
  let open;
  let ended = false;
  // Piped input can end with answers still queued, and Node 24's pause and resume throw once closed.
  let closed = false;
  return async (question, signal) => {
    if (ended) throw new Error("Input ended before an answer.");
    if (!open) {
      const reader = createInterface({ input, output, terminal: terminal && output.isTTY === true });
      reader.once("close", () => (closed = true));
      open = { reader, lines: reader[Symbol.asyncIterator]() };
    } else if (!closed) open.reader.resume();
    const { reader, lines } = open;
    // Piped, the question gets its own line, so a script reads whole lines.
    if (terminal) {
      reader.setPrompt(question);
      reader.prompt();
    } else output.write(`${question}\n`);
    const withdraw = () => reader.close();
    if (terminal) signal?.addEventListener("abort", withdraw, { once: true });
    const { done, value } = await lines.next();
    signal?.removeEventListener("abort", withdraw);
    if (terminal && signal?.aborted) {
      open = undefined;
      throw new Error("The question was withdrawn.");
    }
    if (done) {
      ended = true;
      throw new Error("Input ended before an answer.");
    }
    if (terminal) {
      reader.close();
      open = undefined;
    } else if (!closed) reader.pause();
    return value;
  };
}

/** @type {((question: string, signal?: AbortSignal) => Promise<string>) | undefined} */
let stdinReader;

/**
 * Asks on stdin, which is only touched once something asks.
 * @param {string} question
 * @param {AbortSignal} [signal]
 */
const prompt = (question, signal) => (stdinReader ??= lineReader(process.stdin, process.stdout))(question, signal);

/**
 * What `plx connect` reaches: Clerk through the browser or the device grant, plxd over `plxd
 * attach`, and stdin. With no terminal the browser stays closed: a script's sign-in is a link it
 * passes on, which works from any device.
 * @param {boolean} noBrowser
 * @returns {import("./connect.mjs").Deps}
 */
export const realDeps = (noBrowser) => {
  const clerk = clerkOf(process.env);
  const browser = canOpenBrowser(process.env, process.platform, noBrowser || process.stdin.isTTY !== true);
  return {
    terminal: process.stdin.isTTY === true,
    signIn: (command) => signIn({ command, clerk, browser, open: openBrowser }),
    ...(browser && clerk.deviceClientId && { prove: (hostId) => proveComputer({ clerk, open: openBrowser }, hostId) }),
    release: (channel, target) => connect.findRelease(channel, target),
    releaseOf: (version) => fetchRelease(`v${version}`),
    details: readDetails,
    install: connect.install,
    keep: connect.keep,
    plxd: (runner, os, signal) => attach(runner.attach(os), { signal }),
    prompt,
    routes: () => connect.localRoutes(),
    attempts: () => lastAttempts(dataDir()),
    // Unref'd: a wait for a setup code to lapse never keeps plx running after it's done.
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
  };
};

/**
 * Runs the command line and resolves to the exit code.
 * @param {string[]} argv
 * @param {(noBrowser: boolean) => import("./connect.mjs").Deps} [deps] What `connect` reaches;
 *   tests pass fakes.
 */
export async function main(argv, deps = realDeps) {
  /** @type {ReturnType<typeof parse>} */
  let args;
  try {
    args = parse(argv);
  } catch (error) {
    return usage(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = args;
  if (values.help) return print(HELP);
  if (values.version) return print(VERSION);
  const channel = values.channel;
  if (channel !== undefined && channel !== "stable" && channel !== "nightly") return usage(`--channel is stable or nightly, not ${channel}.`);
  if (values.port !== undefined && !/^\d+$/.test(values.port)) return usage(`--port is a number, not ${values.port}.`);
  if (values.device !== undefined && !/^[A-Za-z0-9_-]{43}$/.test(values.device)) return usage(`--device is a device's key, not ${values.device}.`);
  // Without --channel, connect chooses by the plxd there, and the Tailscale commands keep nightly.
  /** @type {import("./connect.mjs").Options} */
  const options = { channel, allowOlder: values["allow-older"], stopAgents: values["stop-agents"], user: values.user, port: values.port, device: values.device };
  /** @type {import("./tailscale-setup.mjs").Options} */
  const tailscale = { ...options, channel: channel ?? "nightly", headless: values.headless, dryRun: values["dry-run"] };

  const [command, ...rest] = positionals;
  switch (command) {
    case undefined:
      return print(HELP);
    case "connect": {
      const [sub, ...more] = rest;
      if (sub !== undefined && !CONNECT_COMMANDS.has(sub)) return usage(`Unknown connect command: ${sub}`);
      if (sub !== "add" && sub !== "trace" && more.length > 0) return usage(`connect${sub ? ` ${sub}` : ""} takes no arguments.`);
      const [destination] = more;
      if (sub === "trace" && (more.length !== 1 || !isTrace(destination))) return usage("connect trace takes one id: 16 characters, 0-9 and a-f.");
      if (sub === "add" && (more.length !== 1 || !destination)) return usage("connect add takes one ssh destination.");
      // ssh would read a destination starting with - as an option.
      if (sub === "add" && !/^[^\s-]\S*$/.test(destination ?? "")) return usage(`${destination} isn't an ssh destination.`);
      if (values.json && sub !== "status") return usage("--json goes with connect status only.");
      if (sub === "trace") return trace(destination ?? "", dataDir());
      const connectDeps = deps(values["no-browser"] === true);
      switch (sub) {
        case undefined:
          return connect.connect(options, connectDeps);
        case "add":
          return connect.add(destination ?? "", options, connectDeps);
        case "approve":
          return connect.approve(connectDeps);
        case "status":
          return connect.status(connectDeps, values.json === true);
        case "unlink":
          return connect.unlink(connectDeps);
        default:
          return connect.remove(connectDeps);
      }
    }
    case "web": {
      const [sub, url, ...more] = rest;
      if (sub !== "verify" || more.length > 0) return usage("web takes verify and at most one url.");
      if (url !== undefined && !URL.canParse(url)) return usage(`${url} isn't a url.`);
      return verify({ url, tag: values.release });
    }
    case "devices":
      return devices(values.json === true);
    case "add":
      if (rest.length !== 1 || !rest[0]) return usage("add takes one device.");
      return add(rest[0], tailscale);
    case "setup":
      return setup(tailscale);
    case "doctor":
      if (values.agent !== undefined && values.agent !== "claude" && values.agent !== "codex") return usage(`--agent is claude or codex, not ${values.agent}.`);
      return doctor({ agent: values.agent, model: values.model });
    default:
      return usage(`Unknown command: ${command}`);
  }
}

/** @param {string[]} argv */
function parse(argv) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      channel: { type: "string" },
      "allow-older": { type: "boolean" },
      "stop-agents": { type: "boolean" },
      device: { type: "string" },
      "no-browser": { type: "boolean" },
      user: { type: "string" },
      port: { type: "string" },
      headless: { type: "boolean" },
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
      agent: { type: "string" },
      model: { type: "string" },
      release: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
}

/** @param {string} text */
function print(text) {
  console.log(text);
  return 0;
}

/** @param {string} message */
function usage(message) {
  console.error(`${message}\n\n${HELP}`);
  return 2;
}

/** `plx devices`: a table, or `{ self, devices }` as JSON. @param {boolean} json */
async function devices(json) {
  const tailnet = await listDevices();
  if (json) return print(JSON.stringify(tailnet, null, 2));
  const rows = [
    ["NAME", "DNS NAME", "OS", "IP", "ONLINE", "PARALLAX"],
    ...[{ ...tailnet.self, name: `${tailnet.self.name} (this computer)` }, ...tailnet.devices].map((d) => [
      d.name,
      d.dnsName,
      d.os,
      d.ip ?? "-",
      d.online ? "yes" : "no",
      d.parallax ? "yes" : "no",
    ]),
  ];
  const widths = rows[0]?.map((_, column) => Math.max(...rows.map((row) => row[column]?.length ?? 0))) ?? [];
  for (const row of rows) console.log(row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  ").trimEnd());
  if (tailnet.self.tagged) console.log(`\n${TAGGED}`);
  return 0;
}
