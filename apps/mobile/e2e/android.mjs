#!/usr/bin/env node
// The phone app on an Android emulator (PLX-1370), run by scripts/ci/android-e2e on the APKs in
// saved-android. It starts two fake-backend plxds, Parallax Relay under `wrangler dev`, and a stand-in
// for Clerk, all on this machine, which the emulator reaches at 10.0.2.2. In CI the emulator still
// boots meanwhile, and this waits for it (PLX-1910). Then:
//
// - pinned-tls's tests run on the emulator, against both a stand-in and a real plxd.
// - The real app, on a Metro bundle naming those stand-ins, signs in and sets up `relay-box`, an
//   account computer it can reach only through the relay, as this blocks its LAN address on the
//   emulator. It pairs with `lan-box` by address and code first, then takes
//   `relay-box`'s code, and each computer must report the phone's session.
//
// A failure in the tests fails this. A failure in the app's drive leaves ui-drive-failed.txt instead,
// which the CI job reports without blocking a merge. Screenshots, the tests' own output, and logcat
// on a failure, go in ANDROID_E2E_OUT.
import { execFile, execFileSync, spawn } from "node:child_process";
import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { APP, startMetro } from "./metro.mjs";

const mobile = dirname(dirname(fileURLToPath(import.meta.url)));
const relayDir = join(mobile, "../../relay");
const built = join(mobile, "../../saved-android");
const out = process.env.ANDROID_E2E_OUT ?? join(mobile, "e2e/out");
mkdirSync(out, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), "plx-android-e2e-"));
const RUNNER = "10.0.2.2";
const plxd = process.env.PLXD_PATH;
if (!plxd) throw new Error("PLXD_PATH must name a plxd built with the fake backend");

const started = Date.now();
const log = (message) => console.log(`[android e2e +${Math.round((Date.now() - started) / 1000)}s] ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Every blocking call has a limit: an adb call with none once hung for 47 minutes while Chrome drew,
// past every wait here, until the job's own limit cancelled it with nothing to show.
const adbWithin = (timeout, ...args) =>
  execFileSync("adb", args, { maxBuffer: 64 << 20, timeout, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe"] });
const adb = (...args) => adbWithin(30_000, ...args);
const cleanups = [];

/** The app, the browser, or whatever else has the screen, for a failure to name. */
function focused() {
  try {
    return adb("shell", "dumpsys window | grep mCurrentFocus").toString().trim();
  } catch (e) {
    return `unknown: ${e.message}`;
  }
}

const freePort = () =>
  new Promise((resolve) => {
    const server = createNetServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** Waits until `check` answers something truthy, and returns it. */
async function until(what, check, timeoutMs = 60_000) {
  log(`waiting for ${what}, up to ${timeoutMs / 1000}s`);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const answer = await check();
    if (answer) return answer;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

// --- Clerk's stand-in: a fresh RSA key, the OAuth endpoints the app calls, and the JWKS plxd reads.

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "e2e", alg: "RS256" }] };
const clerkPort = await freePort();
const issuer = `http://127.0.0.1:${clerkPort}`;

/** A session token for the test's user, issued now, as plxd takes only a fresh one. */
function mint() {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: "user_e2e", sid: "sess_e2e", iss: issuer, iat: now, nbf: now, exp: now + 3600 };
  const input = `${encode({ alg: "RS256", kid: "e2e", typ: "JWT" })}.${encode(claims)}`;
  return `${input}.${createSign("RSA-SHA256").update(input).sign(privateKey).toString("base64url")}`;
}

const clerk = createServer((request, response) => {
  const url = new URL(request.url, issuer);
  const json = (body) => {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(body));
  };
  if (url.pathname === "/.well-known/jwks.json") return json(jwks);
  if (url.pathname === "/oauth/userinfo") return json({ email: "e2e@parallax.test", given_name: "E2E" });
  if (url.pathname === "/oauth/token")
    return json({ access_token: mint(), refresh_token: "e2e-refresh", expires_in: 3600 });
  if (url.pathname === "/oauth/authorize") {
    const back = new URL(url.searchParams.get("redirect_uri"));
    back.searchParams.set("code", "e2e-code");
    back.searchParams.set("state", url.searchParams.get("state"));
    response.statusCode = 302;
    response.setHeader("Location", back.toString());
    return response.end();
  }
  response.statusCode = 404;
  response.end();
});
await new Promise((resolve) => clerk.listen(clerkPort, "127.0.0.1", resolve));
cleanups.push(() => clerk.close());

// --- Metro, on a bundle naming the stand-ins.

const relayPort = await freePort();
const { bundle, stop: stopMetro } = startMetro({
  EXPO_PUBLIC_RELAY_URL: `http://${RUNNER}:${relayPort}`,
  EXPO_PUBLIC_CLERK_API: `http://${RUNNER}:${clerkPort}`,
});
cleanups.push(stopMetro);
// The app's drive waits for it, and reports a failure then.
bundle.then(() => log("the app's bundle is ready"), () => {});

// --- Parallax Relay under `wrangler dev`, as relay/scripts/e2e.mjs runs it, trusting that key.

const envFile = join(scratch, ".env");
writeFileSync(envFile, `CLERK_ISSUER=${issuer}\nCLERK_JWKS='${JSON.stringify(jwks)}'\n`);
const wrangler = spawn(
  join(relayDir, "node_modules/.bin/wrangler"),
  ["dev", "--ip", "127.0.0.1", "--port", String(relayPort), "--env-file", envFile,
    "--persist-to", join(scratch, "state"), "--show-interactive-dev-session=false", "--log-level", "warn"],
  { cwd: relayDir, stdio: ["ignore", "inherit", "inherit"], detached: true,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);
cleanups.push(() => process.kill(-wrangler.pid, "SIGTERM"));
const relayUrl = `http://127.0.0.1:${relayPort}`;
await until("wrangler dev", async () => {
  const answer = await fetch(`${relayUrl}/v1/hosts`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
  return answer?.status === 401;
});

// --- The computers: fake-backend plxds.

async function computer(name, relay) {
  const data = mkdtempSync(join(scratch, `${name}-`));
  const port = await freePort();
  const attach = spawn(plxd, ["attach"], {
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      ...process.env,
      PLXD_DATA_DIR: data,
      PLXD_REMOTE_PORT: String(port),
      PLXD_RELAY_URL: relayUrl,
      PLXD_CLERK_ISSUER: issuer,
      PLXD_EXIT_WITH: String(process.pid),
    },
  });
  const waiting = new Map();
  // Why the connection ended, for every call after it, as nothing would answer them.
  let gone;
  attach.stdin.on("error", () => {}); // A write after it ended: `gone` says why.
  attach.on("exit", (code, signal) => {
    gone = `${name}'s plxd attach ended with ${code ?? signal}`;
    for (const settle of waiting.values()) settle({ error: gone });
  });
  createInterface({ input: attach.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id !== undefined) waiting.get(message.id)?.(message);
  });
  let id = 0;
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (gone) return reject(new Error(`${method}: ${gone}`));
      const timer = setTimeout(() => reject(new Error(`${name} didn't answer ${method} in 30s`)), 30_000);
      const asked = ++id;
      waiting.set(asked, (message) => {
        clearTimeout(timer);
        waiting.delete(asked);
        if (message.error) reject(new Error(`${name}: ${method}: ${JSON.stringify(message.error)}`));
        else resolve(message.result);
      });
      attach.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: asked, method, params })}\n`);
    });
  // plxd closes a connection silent for 90 seconds, so this says something as the app does.
  const heartbeat = setInterval(() => void call("host/health").catch(() => {}), 30_000);
  cleanups.push(() => {
    clearInterval(heartbeat);
    attach.kill();
  });
  await call("initialize", { protocol: { min: 1, max: 1 }, client: { name: "e2e", version: "0" }, capabilities: {} });
  await call("host/settings/set", { remote: true, deviceName: name, ...(relay ? { relay: true } : {}) });
  await until(`${name}'s listener`, async () => (await call("remote/sessions")).listening);
  if (relay) {
    await call("relay/register", { token: mint() });
    await until(`${name} on the relay`, async () => (await call("remote/sessions")).relay?.connected);
  }
  const { hostId } = await call("relay/id");
  return { name, call, hostId, port };
}

// --- Driving the emulator.

/** How often the drive read the screen, and how long that took. */
const reads = { count: 0, ms: 0 };

/** Waits for the emulator scripts/ci/android-emulator started. Without one, as in a local run, it's up already. */
function emulator() {
  log("waiting for the emulator");
  return new Promise((resolve, reject) => {
    spawn(join(mobile, "../../scripts/ci/android-emulator"), ["wait", "booted"], { stdio: ["ignore", "inherit", "inherit"] })
      .on("error", reject)
      .on("exit", (code) => (code === 0 ? resolve() : reject(new Error("the emulator didn't boot"))));
  });
}

/**
 * Runs pinned-tls's tests on the emulator with `values` as their arguments. Anything but every test
 * passing fails this: a skipped one never reached plxd. That fails the job, so nothing else runs on the
 * emulator meanwhile (PLX-1910). It doesn't block this process, whose connections to plxd need their
 * heartbeats.
 */
async function pinTests(values) {
  log("installing pinned-tls's tests");
  adbWithin(3 * 60_000, "install", "-r", "-t", join(built, "pinned-tls-tests.apk"));
  log("running pinned-tls's tests");
  const { stdout = "" } = await promisify(execFile)(
    "adb",
    ["shell", "am", "instrument", "-w", "-r",
      ...Object.entries(values).flatMap(([name, value]) => ["-e", name, String(value)]),
      "dev.parallax.pinnedtls.test/androidx.test.runner.AndroidJUnitRunner"],
    { timeout: 5 * 60_000, killSignal: "SIGKILL", maxBuffer: 64 << 20 },
  ).catch((e) => e); // Out of time or ended early, it has what the tests said until then.
  writeFileSync(join(out, "pin-tests.txt"), stdout);
  const total = Number(stdout.match(/^INSTRUMENTATION_STATUS: numtests=(\d+)/m)?.[1] ?? 0);
  const passed = stdout.match(/^INSTRUMENTATION_STATUS_CODE: 0$/gm)?.length ?? 0;
  const finished = /^INSTRUMENTATION_CODE: -1$/m.test(stdout);
  if (total === 0 || passed !== total || !finished) {
    const result = stdout.slice(Math.max(0, stdout.indexOf("INSTRUMENTATION_RESULT")));
    throw new Error(`${passed} of pinned-tls's ${total} tests passed on the emulator. All they said is in pin-tests.txt.\n${result}`);
  }
  log(`all ${total} of pinned-tls's tests passed on the emulator`);
}

/**
 * The screen's elements now: each one's text, description, whether it's a text field, and its center.
 * An empty field reports its placeholder as its text, so `label` alone can hide what it's labelled.
 * It takes 2 seconds, as uiautomator waits for a second in which nothing changes, so the drive gets as
 * much as it can from each (PLX-1910).
 */
function screen() {
  reads.count++;
  const asked = Date.now();
  let xml;
  try {
    xml = adbWithin(20_000, "exec-out", "uiautomator", "dump", "/dev/tty").toString();
  } finally {
    reads.ms += Date.now() - asked;
  }
  return [...xml.matchAll(/<node [^>]*?>/g)].map(([node]) => {
    const attribute = (name) => node.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? "";
    const [, x1, y1, x2, y2] = attribute("bounds").match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/) ?? [];
    return {
      right: Number(x2),
      height: Number(y2) - Number(y1),
      label: attribute("text") || attribute("content-desc"),
      description: attribute("content-desc"),
      field: attribute("class") === "android.widget.EditText",
      x: (Number(x1) + Number(x2)) >> 1,
      y: (Number(y1) + Number(y2)) >> 1,
    };
  });
}

const shot = (name) => writeFileSync(join(out, `${name}.png`), adb("exec-out", "screencap", "-p"));

/**
 * A text field labelled `label`, with `text` in it if that's given. Only a text field, as a dialog's
 * title can share its field's label.
 */
const field = (label, text) =>
  Object.assign(
    (element) =>
      element.field &&
      (element.description === label || (text === undefined && element.label === label)) &&
      (text === undefined || element.label === text),
    { toString: () => (text === undefined ? `the field ${label}` : `${text} in the field ${label}`) },
  );

/** Whether an element is what a drive's step wants: a label, a pattern for one, or a `field`. */
const matches = (wanted, element) =>
  typeof wanted === "function"
    ? wanted(element)
    : [element.label, element.description].some((label) =>
        typeof wanted === "string" ? label === wanted : wanted.test(label),
      );

/**
 * Waits until one read of the screen has everything in `wanted`, and returns those elements, tapping
 * any of `dismiss` it sees meanwhile. It closes a warning toast first, once, as that covers what's next
 * to be tapped. An element that `or` accepts ends the wait too, and is then all this returns.
 */
async function waitFor(wanted, { timeoutMs = 60_000, dismiss = [], or = () => false } = {}) {
  log(`waiting for ${wanted.join(" and ")} on screen, up to ${timeoutMs / 1000}s`);
  const deadline = Date.now() + timeoutMs;
  let toast = true;
  let last = [];
  let problem;
  for (;;) {
    try {
      last = screen();
      problem = undefined;
      if (toast && closeToast(last)) {
        toast = false;
        continue;
      }
      const found = wanted.map((one) => last.find((element) => matches(one, element)));
      if (found.every(Boolean)) return found;
      const other = last.find(or);
      if (other) return [other];
      // A busy emulator can leave a system "isn't responding" dialog over everything. Wait leaves another
      // app's window stuck, and the dialog comes back.
      const stuck = last.find((element) => element.label.endsWith("isn't responding"));
      const answer = stuck?.label.startsWith("Parallax") ? "Wait" : "Close app";
      const obstacle = last.find(
        (element) => dismiss.includes(element.label) || (stuck && element.label === answer),
      );
      if (stuck) log(stuck.label);
      if (obstacle) adb("shell", "input", "tap", String(obstacle.x), String(obstacle.y));
    } catch (e) {
      // uiautomator fails or hangs while the screen is changing. One that hung would block the next.
      problem = e.message;
      try {
        adb("shell", "pkill -f uiautomator");
      } catch {}
    }
    if (Date.now() > deadline)
      throw new Error(
        `no ${wanted.join(" and ")} on screen after ${timeoutMs / 1000}s. In front: ${focused()}. Last read${problem ? ` failed: ${problem}` : ""}: ${last.map((e) => e.label).filter(Boolean).join(" | ")}`,
      );
    await sleep(1000);
  }
}

/** The screen now, or nothing while uiautomator can't read it. */
function readScreen() {
  try {
    return screen();
  } catch {
    return [];
  }
}

/**
 * Closes a debug build's warning toast if `elements` has one, whose body opens the debugger and which
 * covers the bottom of the screen. Its close button is a square at its right end.
 */
function closeToast(elements) {
  const toast = elements.find((element) => element.label.endsWith("Open debugger to view warnings."));
  if (toast)
    adb("shell", "input", "tap", String(toast.right - (toast.height >> 1)), String(toast.y));
  return Boolean(toast);
}

/** Taps an element where the last read of the screen had it. */
function tap({ label, description, x, y }) {
  log(`tapping ${description || label}`);
  adb("shell", "input", "tap", String(x), String(y));
}

/**
 * Waits until `box` has a session named for this phone, which only reaching it can make. The app's
 * own refusal, a notice gone in 5 seconds, fails this at once with its words.
 */
async function phoneSession(box) {
  const tapped = Date.now();
  await until(`${box.name} to report this phone's session`, async () => {
    const { sessions } = await box.call("remote/sessions");
    if (sessions.some((session) => session.name === "Android phone")) return true;
    // It's mostly there within this time, and reading the screen would take longer.
    if (Date.now() - tapped < 1500) return false;
    const elements = readScreen();
    const refusal = elements.findIndex((element) => /^(Couldn't|Parallax couldn't)/.test(element.label));
    if (refusal >= 0) {
      shot("refused");
      throw new Error(`the app says: ${elements.slice(refusal, refusal + 2).map((e) => e.label).join(": ")}`);
    }
    return false;
  }, 120_000);
}

/**
 * Signs the app in, through Chrome, and returns the button that pairs a computer. Android ends Chrome when
 * Google Play services ends, as Chrome uses it. That loses an open sign-in, and the app's button says Sign
 * in again. On a new device Play services ends itself once, to load the modules it has unpacked, in CI 38
 * to 177 seconds after the boot. A saved build lets the drive get here that soon, and 2 of its first 10
 * sign-ins were lost (PLX-1910). So this signs in once more, but only when Android's log shows that it
 * ended Chrome that way with the sign-in's page still open. The answer to the app closes that page, so an
 * app that had one and still says Sign in has a bug, which a second sign-in would hide.
 */
async function signIn(again = true) {
  const [button] = await waitFor(["Sign in"], { timeoutMs: 300_000 });
  shot("1-sign-in");
  const since = adb("shell", "date +%s.000").toString().trim();
  tap(button);
  // Why Chrome ended, then that its page was open. A busy Android can lose lines of its log, so it's these
  // two that are looked for, and not that an answer is missing.
  const lost = () =>
    /,com\.android\.chrome,-?\d+,depends on .*,com\.android\.chrome\/[^,]*,proc died without state saved\]/s.test(
      adb("logcat", "-b", "events", "-t", since, "-s", "am_kill", "wm_finish_activity").toString(),
    );
  const [, pairOne] = await waitFor(["Your computers", /^Pair a computer on this/], {
    timeoutMs: 120_000,
    dismiss: ["Use without an account", "No thanks", "Accept & continue", "Got it"],
    // The button says Signing in… for as long as the app waits for Chrome's answer.
    or: (element) => again && element.label === "Sign in" && lost(),
  });
  if (pairOne) return pairOne;
  log("Android ended Chrome, and the sign-in with it, so this signs in again");
  return signIn(false);
}

/**
 * Replaces what's in `element`, the field labelled `label`, with `text`, then puts the keyboard away, as
 * it covers the rest of the form and takes taps meant for what's under it. Returns `next`, once one read
 * of the screen has both that and the text in that field.
 */
async function type(label, element, text, next) {
  tap(element);
  await sleep(500);
  adb("shell", "input", "keyevent", "KEYCODE_MOVE_END", ...Array(40).fill("KEYCODE_DEL"));
  adb("shell", "input", "text", text);
  adb("shell", "input", "keyevent", "KEYCODE_ESCAPE");
  const [, found] = await waitFor([field(label, text), next], { timeoutMs: 15_000 });
  return found;
}

// The pin tests' failure fails the job. The app's, past them, leaves ui-drive-failed.txt for the CI step
// that reports it without blocking a merge: an emulator on a shared runner is too slow to be sure.
let phase = "setup";
let failure;
// Past every step's own limit, in case of something none of them covers. Well inside the CI step's.
const watchdog = setTimeout(() => {
  console.error(`android e2e: over its 20 minutes. In front: ${focused()}`);
  if (phase === "app") {
    writeFileSync(join(out, "ui-drive-failed.txt"), "over its 20 minutes");
    process.exit(0);
  }
  process.exit(1);
}, 20 * 60_000);
try {
  const relayBox = await computer("relay-box", true);
  const lanBox = await computer("lan-box", false);
  await emulator();

  // An unresponsive app is closed, not asked about in a dialog that takes every tap.
  adb("shell", "settings", "put", "global", "hide_error_dialogs", "1");

  // The pin check on the emulator's own TLS, Conscrypt as a phone has, not the JVM's.
  await pinTests({
    hostId: relayBox.hostId,
    lanPort: relayBox.port,
    relayUrl: `ws://${RUNNER}:${relayPort}`,
    relayToken: mint(),
  });

  phase = "app";
  log("installing the app");
  adbWithin(3 * 60_000, "install", "-r", join(built, "app.apk"));
  adb("shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS");
  adb("reverse", "tcp:8081", "tcp:8081");
  // Past Chrome's first-run pages, for the sign-in's Custom Tab.
  adb("shell", "am", "set-debug-app", "--persistent", "com.android.chrome");
  adb("shell", "echo '_ --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line");

  // relay-box's LAN address is this machine's own, which the emulator could reach. Only the relay
  // is left once it can't. 10.0.2.2, where lan-box and the relay are, stays open. It takes root, for
  // which adbd restarts, so CI's emulator has it from its boot (PLX-1910).
  if (adb("shell", "id", "-u").toString().trim() !== "0") {
    adb("root");
    await sleep(3000);
    adb("wait-for-device");
  }
  for (const address of Object.values(networkInterfaces()).flat())
    if (address?.family === "IPv4" && !address.internal)
      adb("shell", "iptables", "-A", "OUTPUT", "-d", address.address, "-j", "REJECT");

  // An app that starts before Metro answers looks for a bundle in its assets, and a debug APK has none.
  await bundle;

  // The launcher can be stuck from a slow boot, with its dialog up from before the setting above.
  adb("shell", "am", "force-stop", "com.google.android.apps.nexuslauncher");
  adb("shell", "am", "start", "-n", `${APP}/.MainActivity`);
  const pairOne = await signIn();

  // A computer paired on the LAN, by its address and code. It advertises over mDNS once it has a
  // code. When the phone's look ends, one computer found fills the address: its real one, which is
  // blocked here, so 10.0.2.2 replaces it.
  const { code: pairing } = await lanBox.call("remote/pair");
  tap(pairOne);
  const [, address] = await waitFor(["Look again", field("Address")]);
  shot("2-found-on-this-network");
  const pairingCode = await type("Address", address, `${RUNNER}:${lanBox.port}`, field("Code"));
  const pair = await type("Code", pairingCode, pairing.replaceAll("-", ""), "Pair");
  shot("3-pair-lan-box");
  tap(pair);
  await phoneSession(lanBox);
  log("the LAN path reached lan-box");

  // An account computer: the code its Settings or `plx connect` shows, typed here, through the relay.
  const [, , enterCode] = await waitFor(["lan-box", "relay-box", "Enter a code from plx connect"]);
  shot("4-lan-box-paired");
  const { code } = await relayBox.call("access/setupCode");
  tap(enterCode);
  const [setupCode] = await waitFor([field("Set up relay-box")]);
  const setUp = await type("Set up relay-box", setupCode, code, "Set Up");
  shot("5-setup-code");
  tap(setUp);
  await phoneSession(relayBox);
  log("the relay path reached relay-box");
  await waitFor(["Ready"]);
  shot("6-relay-box-ready");
  log(`read the screen ${reads.count} times, in ${Math.round(reads.ms / 1000)}s`);
} catch (e) {
  failure = e;
} finally {
  clearTimeout(watchdog);
  if (failure) {
    console.error(failure);
    log(`failed. In front: ${focused()}. On screen: ${readScreen().map((e) => e.label).filter(Boolean).join(" | ")}`);
    try {
      shot("failed");
      writeFileSync(join(out, "logcat.txt"), adbWithin(60_000, "logcat", "-d"));
    } catch {}
    if (phase === "app") writeFileSync(join(out, "ui-drive-failed.txt"), String(failure.stack ?? failure));
  }
  for (const cleanup of cleanups) {
    try {
      cleanup();
    } catch {}
  }
  rmSync(scratch, { recursive: true, force: true });
  // Metro, wrangler, and plxd hold this process's pipes open otherwise.
  process.exitCode = failure && phase !== "app" ? 1 : 0;
  setTimeout(() => process.exit(), 2000);
}
