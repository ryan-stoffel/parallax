// @ts-check
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { sshArgs } from "../src/run.mjs";
import {
  installScript,
  linuxScript,
  macScript,
  NO_SERVICE,
  PLXD_RUNS,
  POWERSHELL_ARGS,
  psQuote,
  SERVICE_RUNS,
  serviceScript,
  shQuote,
  WINDOWS_RUNS,
  windowsScript,
} from "../src/scripts.mjs";

const SHA256 = "5f".repeat(32);
const installer = (/** @type {string} */ name, sha256 = SHA256) => ({
  version: "2610.10522.11930-nightly",
  name,
  url: `https://github.com/ryan-stoffel/parallax/releases/download/v2610.10522.11930-nightly/${name}`,
  sha256,
});
const mac = macScript(installer("parallax-2610.10522.11930-nightly-mac-arm64.dmg"), "nightly");
const macPlxd = macScript(installer("parallax-plxd-2610.10522.11930-nightly-mac-arm64"), "nightly", true);
const linux = linuxScript(installer("parallax-plxd-2610.10522.11930-nightly-linux-x64"));
const windows = windowsScript(installer("parallax-2610.10522.11930-nightly-win-x64.exe"), "nightly");
const windowsPlxd = windowsScript(installer("parallax-plxd-2610.10522.11930-nightly-win-x64.exe"), "nightly", true);

const hasSh = process.platform !== "win32";
const hasPwsh = spawnSync("pwsh", ["-v"]).status === 0;

test("quotes values for sh and PowerShell", { skip: !hasSh }, () => {
  const value = `it's "Parallax (Nightly).app" $HOME`;
  assert.equal(execFileSync("sh", ["-c", `printf %s ${shQuote(value)}`], { encoding: "utf8" }), value);
  assert.equal(psQuote(value), `'it''s "Parallax (Nightly).app" $HOME'`);
});

/**
 * Runs `script` with `sh -s` in a temporary home, whose `bin` comes first on PATH: a `curl` that
 * saves `served` wherever it's told, and the tools in `fakes`, each a sh body that may log to
 * `$HOME/log`, with `env` besides PATH and HOME. Returns the run, what's in `~/.parallax-plxd`,
 * and the log, then removes the home.
 * @param {string} script
 * @param {string} served
 * @param {Record<string, string>} [fakes]
 * @param {Record<string, string>} [env]
 */
function runInstall(script, served, fakes = {}, env = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "plx-install-"));
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(home, "served"), served);
  const tools = { curl: `while [ "$1" != -o ]; do shift; done; cp "$HOME/served" "$2"`, ...fakes };
  for (const [name, body] of Object.entries(tools)) writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const run = spawnSync("/bin/sh", ["-s"], { input: script, encoding: "utf8", env: { ...env, PATH: `${bin}:/usr/bin:/bin`, HOME: home } });
  const dir = path.join(home, ".parallax-plxd");
  const files = Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(path.join(dir, f), "utf8")]));
  const log = existsSync(path.join(home, "log")) ? readFileSync(path.join(home, "log"), "utf8") : "";
  rmSync(home, { recursive: true, force: true });
  return { run, files, log, home };
}

test("a download whose SHA-256 isn't the release's is removed, and nothing is installed", { skip: !hasSh }, () => {
  for (const script of [linux, macPlxd]) {
    const { run, files } = runInstall(script, "#!/bin/sh\necho not the release's plxd\n");
    assert.equal(run.status, 1);
    assert.match(run.stderr, /^error: the download's SHA-256 is [0-9a-f]{64}, not (5f){32} as the release says, so it wasn't installed\.$/m);
    assert.deepEqual(files, {});
    assert.doesNotMatch(run.stdout, /Installed|Turning on/);
  }
});

test("a checked plxd goes in ~/.parallax-plxd, and the service is installed from there", { skip: !hasSh }, () => {
  /** The headless macOS script for a release whose plxd is a sh script running `body`. @param {string} body */
  const release = (body) => {
    const plxd = `#!/bin/sh\necho "$0 $*" >> "$HOME/log"\n${body}`;
    const sha256 = createHash("sha256").update(plxd).digest("hex");
    return { plxd, script: macScript(installer("parallax-plxd-1-mac-arm64", sha256), "nightly", true) };
  };
  const npm = 'echo "npm $*" >> "$HOME/log"';
  const { plxd, script } = release("");
  const done = runInstall(script, plxd, { npm });
  assert.equal(done.run.status, 0, done.run.stderr);
  assert.deepEqual(done.files, { plxd, "plxd.version": "2610.10522.11930-nightly\n" });
  assert.equal(
    done.log.replaceAll(done.home, "~"),
    "~/.parallax-plxd/plxd connect on\n~/.parallax-plxd/plxd service install --replace\nnpm install -g --prefix ~/.local plx-cli\n",
  );

  // On a Mac whose service didn't start, the LaunchAgent's file is written either way, and
  // `launchctl print gui/<uid>` fails only when nobody is logged in to its desktop.
  const failed = release(
    `case "$*" in "service install --replace") echo "plxd: the old plxd (pid 42) didn't stop" >&2; exit 1 ;; "service status") echo "installed: true" ;; attach) exit "\${ATTACH_EXIT:-0}" ;; esac`,
  );
  const mac = (/** @type {string} */ launchctl) => ({ npm, uname: "echo Darwin", launchctl });
  const noLogin = runInstall(failed.script, failed.plxd, mac("exit 113"));
  assert.equal(noLogin.run.status, 0, noLogin.run.stderr);
  assert.match(noLogin.run.stdout, /^Nobody is logged in to this Mac, so plxd's login service starts at the next login\. Starting plxd now\.$/m);
  assert.doesNotMatch(noLogin.run.stdout, /didn't stop|warning/);
  assert.match(noLogin.log, /plxd attach\n/);

  // Logged in, the failure is something else: it's shown, with the warning, and attach still runs.
  const loggedIn = runInstall(failed.script, failed.plxd, mac("exit 0"));
  assert.equal(loggedIn.run.status, 0, loggedIn.run.stderr);
  assert.match(loggedIn.run.stdout, /^plxd: the old plxd \(pid 42\) didn't stop$/m);
  assert.match(loggedIn.run.stdout, /^warning: plxd's login service didn't install, so plxd won't start at login\. Starting it now\.$/m);
  assert.doesNotMatch(loggedIn.run.stdout, /next login/);
  assert.match(loggedIn.log, /plxd attach\n/);

  // And when attach fails too, so does the install.
  const noPlxd = runInstall(failed.script, failed.plxd, mac("exit 0"), { ATTACH_EXIT: "4" });
  assert.equal(noPlxd.run.status, 4);
  assert.doesNotMatch(noPlxd.log, /npm install/);
});

/** The shells {@link runScript} runs each OS's scripts in, and how each warns that the service didn't install. */
const pwsh = hasPwsh && hasSh ? spawnSync("sh", ["-c", "command -v pwsh"], { encoding: "utf8" }).stdout.trim() : "";
/** @type {{ os: import("../src/releases.mjs").Os, file: string, warning: string, shell: [string, ...string[]] }[]} */
const SHELLS = [
  { os: "macos", file: "plxd", warning: `${NO_SERVICE}, so plxd won't start at login. Starting it now.`, shell: ["/bin/sh", "-s"] },
  { os: "linux", file: "plxd", warning: `${NO_SERVICE}, so plxd won't start at login. Starting it now.`, shell: ["/bin/sh", "-s"] },
];
// PowerShell runs a sh script named plxd.exe here, which Windows wouldn't.
if (pwsh) SHELLS.push({ os: "windows", file: "plxd.exe", warning: `${NO_SERVICE}, so plxd runs until you sign out.`, shell: [pwsh, ...POWERSHELL_ARGS] });

/** Makes any sh's `kill -0` succeed for what isn't a number, as bash 5.3's does when it runs as `sh`. */
const KILL = `kill() { case $2 in *[0-9]*) command kill "$@" ;; esac; }\n`;

/**
 * Runs `script` in a temporary home with a sh script as `~/.parallax-plxd/<file>`, whose service is
 * `service`'s state. With `locked`, a plxd runs in that folder of the home: its `plxd.lock` names this
 * process, and can't be read on Windows. With `aside`, earlier installs moved two others aside, and with
 * `dataDir`, `PLXD_DATA_DIR` names that folder of the home. Returns the run, the commands that plxd and
 * loginctl logged, and the files in `~/.parallax-plxd`. `$HOME` in `service` is that home. Its `attach`
 * reads its input to the end, as plxd's does.
 * @param {string} script
 * @param {typeof SHELLS[number]} shell
 * @param {{ service?: string, installs?: boolean, locked?: string, pid?: number, aside?: boolean, dataDir?: string }} [plxd]
 */
function runScript(script, { file, shell: [command, ...args] }, { service = "installed: false", installs = true, locked, pid = process.pid, aside = false, dataDir } = {}) {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "plx-service-")));
  const bin = path.join(home, "bin");
  const dir = path.join(home, ".parallax-plxd");
  for (const each of [bin, dir]) mkdirSync(each);
  if (locked) {
    mkdirSync(path.join(home, locked), { recursive: true });
    writeFileSync(path.join(home, locked, "plxd.lock"), `${pid}\n`, { mode: file === "plxd" ? 0o600 : 0o000 });
  }
  if (aside) {
    writeFileSync(path.join(dir, `${file}.old`), "in use");
    writeFileSync(path.join(dir, `${file}.old.7`), "older");
  }
  const old = plxdScript(service, installs, "old");
  writeFileSync(path.join(dir, file), old, { mode: 0o755 });
  // What `curl`, or Invoke-WebRequest's stand-in, downloads.
  writeFileSync(path.join(home, "served"), plxdScript(service, installs, "new"), { mode: 0o755 });
  const tools = { curl: `while [ "$1" != -o ]; do shift; done; cp "$HOME/served" "$2"`, loginctl: `echo "loginctl $1" >> "$HOME/log"`, npm: `echo "npm $1" >> "$HOME/log"` };
  for (const [name, body] of Object.entries(tools)) writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const run = spawnSync(command, args, {
    input: file === "plxd" ? KILL + script : script,
    encoding: "utf8",
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: path.join(home, "Local"),
      TMPDIR: tmpdir(),
      POWERSHELL_TELEMETRY_OPTOUT: "1",
      ...(dataDir && { PLXD_DATA_DIR: path.join(home, dataDir) }),
    },
  });
  const logged = path.join(home, "log");
  const log = existsSync(logged) ? readFileSync(logged, "utf8").trim().split("\n").filter((line) => line !== "service status") : [];
  const files = Object.fromEntries(readdirSync(dir).map((name) => [name, readFileSync(path.join(dir, name), "utf8")]));
  rmSync(home, { recursive: true, force: true });
  return { run, log, files, old, lines: run.stdout.split(/\r?\n/) };
}

/** A sh script that stands in for plxd. @param {string} service @param {boolean} installs @param {string} which */
const plxdScript = (service, installs, which) => `#!/bin/sh
# ${which}
echo "$*" >> "$HOME/log"
case "$*" in "service status") printf '%s\\n' "${service}" ;; "service install --replace") ${installs ? "" : "echo refused >&2; exit 1"} ;; attach) cat >/dev/null ;; esac
`;

/** `plxd service status` of a service that runs `program`. @param {string} program */
const runs = (program) => `label: plxd\nprogram: ${program}\ninstalled: true\nloaded: true\nrunning: true`;

test("a plxd that's there gets its login service, and one that runs isn't restarted unless the script is told to", { skip: !hasSh }, (t) => {
  for (const shell of SHELLS) {
    const { os, file, warning } = shell;
    const lingers = os === "linux" ? ["loginctl enable-linger"] : [];
    const own = runs(`$HOME/.parallax-plxd/${file}`);
    const legacy = os === "windows" ? "Local/parallax" : os === "linux" ? ".local/share/parallax" : "Library/Application Support/parallax";
    /** @type {[string, NonNullable<Parameters<typeof runScript>[2]>, string?][]} */
    const cases = [
      ["none runs", {}],
      ["its own service, stopped", { service: own.replace("running: true", "running: false") }],
      ["another plxd's service", { service: runs("/bin/sh") }],
      ["another data folder's service", { service: own, dataDir: "elsewhere" }],
      ["a service that can't be installed", { installs: false }],
      ["its own service", { service: own }, SERVICE_RUNS],
      ["its own service, and the lock", { service: own, locked: ".parallax" }, SERVICE_RUNS],
      ["an app's", { locked: ".parallax" }, PLXD_RUNS],
      ["an app's, with a service for another", { service: runs("/bin/sh"), locked: ".parallax" }, PLXD_RUNS],
      ["one in the folder older versions used", { locked: legacy }, PLXD_RUNS],
      ["one in PLXD_DATA_DIR", { service: own, dataDir: "elsewhere", locked: "elsewhere" }, PLXD_RUNS],
    ];
    // A plxd that was killed leaves its lock file. No process has this pid.
    if (os !== "windows") cases.push(["a stale lock", { locked: ".parallax", pid: 99999999 }], ["a lock with no pid", { locked: ".parallax", pid: NaN }]);
    for (const [name, plxd, says] of cases) {
      const { run, log, files, old, lines } = runScript(serviceScript(os, false), shell, plxd);
      const what = `${os}, ${name}: ${run.stdout}${run.stderr}`;
      assert.equal(run.status, 0, what);
      const installs = ["service install --replace", ...(plxd.installs === false ? ["attach"] : [])];
      assert.deepEqual(log, [...lingers, ...(says ? [] : installs)], what);
      assert.deepEqual(lines.filter((line) => [SERVICE_RUNS, PLXD_RUNS].includes(line)), says ? [says] : [], what);
      assert.deepEqual(files, { [file]: old }, what);
      assert.deepEqual(lines.filter((line) => line.startsWith(NO_SERVICE)), plxd.installs === false ? [warning] : [], what);
      if (!says) continue;
      const restart = runScript(serviceScript(os, true), shell, plxd);
      assert.equal(restart.run.status, 0, what);
      assert.deepEqual(restart.log, installs, `restart, ${what}`);
      assert.deepEqual(restart.files, { [file]: old }, what);
    }
  }
  if (!pwsh) t.skip("no pwsh for the Windows script");
});

test("plx connect's install puts the new plxd in place, and doesn't restart one that runs", { skip: !hasSh }, (t) => {
  for (const shell of SHELLS) {
    const { os, file } = shell;
    // On Windows, Invoke-WebRequest downloads, an exe that runs can't be deleted, and there's no npm.cmd here.
    const stands = `function Invoke-WebRequest($Uri, $OutFile, [switch]$UseBasicParsing) { Copy-Item -LiteralPath "$env:HOME/served" -Destination $OutFile }
function Remove-Item {
  [CmdletBinding()] param([Parameter(ValueFromPipeline)]$Item, [switch]$Force, [string]$LiteralPath)
  process {
    $file = if ($Item) { $Item.FullName } else { $LiteralPath }
    if ((Get-Content -Raw -LiteralPath $file) -eq 'in use') { Write-Error 'Access to the path is denied.' } else { [IO.File]::Delete($file) }
  }
}
`;
    const always = [...(os === "linux" ? ["loginctl enable-linger"] : []), ...(os === "windows" ? [] : ["npm install"])];
    /** @type {[string, NonNullable<Parameters<typeof runScript>[2]>, string?][]} */
    const cases = [
      ["none runs", {}],
      ["its login service runs", { service: runs(`$HOME/.parallax-plxd/${file}`), locked: ".parallax" }, SERVICE_RUNS],
      ["an app's runs", { locked: ".parallax" }, PLXD_RUNS],
    ];
    if (os === "windows") cases.push(["the one moved aside before still runs", { locked: ".parallax", aside: true }, PLXD_RUNS]);
    for (const [name, plxd, says] of cases) {
      const placed = plxdScript(plxd.service ?? "installed: false", true, "new");
      const script = installScript(os, installer(`parallax-${file}`, createHash("sha256").update(placed).digest("hex")), "nightly", true, false);
      const { run, log, files, old, lines } = runScript(os === "windows" ? stands + script : script, shell, plxd);
      const what = `${os}, ${name}: ${run.stdout}${run.stderr}`;
      assert.equal(run.status, 0, what);
      assert.deepEqual([...log].sort(), [...always, ...(says ? [] : ["service install --replace"])].sort(), what);
      assert.deepEqual(lines.filter((line) => [SERVICE_RUNS, PLXD_RUNS].includes(line)), says ? [says] : [], what);
      const { [file]: there, "plxd.version": version, ...moved } = files;
      assert.deepEqual([there, version], [placed, "2610.10522.11930-nightly\n"], what);
      if (os !== "windows") assert.deepEqual(moved, {}, what);
      else if (!plxd.aside) assert.deepEqual(moved, { "plxd.exe.old": old }, what);
      else {
        const { "plxd.exe.old": stuck, ...rest } = moved;
        assert.equal(stuck, "in use", what);
        assert.match(Object.keys(rest).join(), /^plxd\.exe\.old\.\d{2,}$/, what);
        assert.deepEqual(Object.values(rest), [old], what);
      }
    }
  }
  if (!pwsh) t.skip("no pwsh for the Windows script");
});

test("Windows tells a plxd that runs from one that stopped by its hold on plxd.lock", { skip: process.platform !== "win32", timeout: 60_000 }, () => {
  const home = mkdtempSync(path.join(tmpdir(), "plx-lock-"));
  const lock = path.join(home, "plxd.lock");
  writeFileSync(lock, "42\n");
  // plxd locks the whole file, and lets others open it.
  const input = `${WINDOWS_RUNS}
"stopped $runs"
$held = [IO.File]::Open(${psQuote(lock)}, 'Open', 'ReadWrite', 'ReadWrite, Delete')
$held.Lock(0, [long]::MaxValue)
${WINDOWS_RUNS}
"held $runs"
$held.Dispose()
Remove-Item -LiteralPath ${psQuote(lock)}
${WINDOWS_RUNS}
"none $runs"
`;
  const { status, stdout, stderr } = spawnSync("powershell.exe", POWERSHELL_ARGS, { input, encoding: "utf8", env: { ...process.env, PLXD_DATA_DIR: home } });
  assert.equal(status, 0, stderr);
  assert.deepEqual(stdout.trim().split(/\r?\n/), ["stopped False", "held True", "none False"]);
  rmSync(home, { recursive: true, force: true, maxRetries: 10 });
});

test("macOS and Linux turn Connect on, install the service and plx-cli, and Linux lingers", () => {
  for (const script of [mac, macPlxd, linux]) {
    assert.match(script, /^"\$plxd" connect on$/m);
    assert.match(script, /^if ! out=\$\("\$plxd" service install --replace <\/dev\/null 2>&1\); then$/m);
    assert.match(script, /^ {2}"\$plxd" attach <\/dev\/null >\/dev\/null$/m);
    assert.match(script, /install -g --prefix "\$HOME\/\.local" plx-cli/);
  }
  assert.match(linux, /loginctl enable-linger/);
});

test("Windows checks the download, opens the firewall for its own plxd only, and turns Connect on", () => {
  for (const script of [windows, windowsPlxd]) {
    assert.match(script, /^\$sha256 = '(5f){32}'$/m);
    assert.match(script, /\(Get-FileHash -Algorithm SHA256 -LiteralPath \$file\)\.Hash\.ToLower\(\)/);
    assert.match(script, /^ {2}if \(\$actual -ne \$sha256\) \{$/m);
  }
  assert.match(windows, /New-NetFirewallRule .*-Protocol TCP -LocalPort 7340 -Program \$plxd/);
  assert.match(windows, /^& \$plxd connect on$/m);
});

test("plx connect's scripts leave Tailscale Connect off, and Windows opens the remote listener's port", () => {
  const relayed = [
    installScript("macos", installer("parallax-plxd-1-mac-arm64"), "nightly", true, false),
    installScript("linux", installer("parallax-plxd-1-linux-x64"), "nightly", true, false),
  ];
  for (const script of relayed) {
    assert.doesNotMatch(script, /connect on/);
  }
  const windowsRelayed = installScript("windows", installer("parallax-plxd-1-win-x64.exe"), "nightly", true, false);
  assert.doesNotMatch(windowsRelayed, /connect on/);
  assert.match(windowsRelayed, /New-NetFirewallRule .*-Protocol TCP -LocalPort 7341 -Program \$plxd/);
});

test("every install script parses", { skip: !hasSh }, (t) => {
  const relayed = installScript("linux", installer("parallax-plxd-1-linux-x64"), "nightly", true, false);
  for (const script of [mac, macPlxd, linux, relayed, ...[true, false].flatMap((busy) => [serviceScript("macos", busy), serviceScript("linux", busy)])]) execFileSync("sh", ["-n"], { input: script });
  if (!hasPwsh) return t.skip("no pwsh for the Windows scripts");
  const parse =
    "$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(), [ref]$null, [ref]$e); $e | ForEach-Object { $_.Message }";
  const windowsRelayed = installScript("windows", installer("parallax-plxd-1-win-x64.exe"), "nightly", true, false);
  for (const script of [windows, windowsPlxd, windowsRelayed, serviceScript("windows", true), serviceScript("windows", false)])
    assert.equal(execFileSync("pwsh", ["-NoProfile", "-Command", parse], { input: script, encoding: "utf8" }).trim(), "");
});

test("ssh shares one connection and accepts a new host key", () => {
  assert.deepEqual(sshArgs("ryan@100.87.92.42", { port: "2222", controlDir: "/tmp/plxc-1" }, ["uname -sm 2>&1"]), [
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ConnectTimeout=10",
    "-o", "ControlMaster=auto",
    "-o", "ControlPath=/tmp/plxc-1/%C",
    "-o", "ControlPersist=900",
    "-o", "ServerAliveInterval=15",
    "-p", "2222",
    "--", "ryan@100.87.92.42", "uname -sm 2>&1",
  ]);
  assert.deepEqual(sshArgs("100.87.92.42", {}, ["sh -s"]).slice(-3), ["--", "100.87.92.42", "sh -s"]);
});
