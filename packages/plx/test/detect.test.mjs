// @ts-check
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { parseDetails, parseUname, POSIX_DETAILS, WINDOWS_DETAILS } from "../src/detect.mjs";
import { POWERSHELL_ARGS } from "../src/scripts.mjs";

test("uname's answer names the OS, a Windows shell's failure included, and others are an error", () => {
  assert.equal(parseUname("Darwin arm64\n", 0), "macos");
  assert.equal(parseUname("Linux aarch64\n", 0), "linux");
  const cmd = "'uname' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n";
  assert.equal(parseUname(cmd, 1), "windows");
  const powershell = "uname : The term 'uname' is not recognized as the name of a cmdlet ...\r\n    + FullyQualifiedErrorId : CommandNotFoundException\r\n";
  assert.equal(parseUname(powershell, 1), "windows");
  assert.equal(parseUname("MINGW64_NT-10.0-26100 x86_64\n", 0), "windows");
  assert.throws(() => parseUname("FreeBSD amd64\n", 0), /doesn't run on FreeBSD/);
});

test("reads each OS's details, and an arch Parallax isn't built for is an error", () => {
  assert.deepEqual(parseDetails("macos", "arch=arm64\nname=mac-mini.local\nversion=macOS 26.0\nmodel=Mac mini\n"), {
    os: "macos",
    arch: "arm64",
    label: "Mac mini",
    version: "macOS 26.0",
  });
  assert.deepEqual(parseDetails("linux", "arch=x86_64\nname=box\nversion=Ubuntu 24.04.1 LTS\n"), {
    os: "linux",
    arch: "x64",
    label: "box",
    version: "Ubuntu 24.04.1 LTS",
  });
  assert.deepEqual(parseDetails("windows", "arch=ARM64\r\nname=TOWER\r\nversion=Microsoft Windows 11 Pro\r\n"), {
    os: "windows",
    arch: "arm64",
    label: "TOWER",
    version: "Windows 11 Pro",
  });
  assert.equal(parseDetails("windows", "arch=AMD64\r\nname=PC\r\n").arch, "x64");
  assert.throws(() => parseDetails("linux", "arch=armv7l\nname=pi\n"), /isn't built for armv7l/);
});

test("the newest plxd counts, an unknown one before any, and Parallax (Dev)'s not at all", () => {
  const plxd = (/** @type {string[]} */ ...lines) => parseDetails("windows", ["arch=x64", "name=PC", ...lines, ""].join("\r\n")).plxd;
  const nightly = { path: "/a/plxd", version: "2612.13116.14406-nightly" };
  assert.equal(plxd(), undefined);
  assert.deepEqual(plxd("plxd=/b/plxd|plxd 2611.13022.10249", "plxd=/a/plxd|plxd 2612.13116.14406-nightly"), nightly);
  assert.deepEqual(plxd("plxd=/a/plxd|plxd 2612.13116.14406-nightly", "plxd=/b/plxd|plxd 2612.13116.14406"), nightly);
  assert.deepEqual(plxd("plxd=/a/plxd|plxd 2612.13116.14406-nightly", "plxd=/dev/plxd|plxd 2701.10101.10000-dev"), nightly);
  // One that doesn't run, a local build, and a path with the separator in it.
  for (const said of ["", "plxd 0.1.0", "plxd"])
    assert.deepEqual(plxd("plxd=/a/plxd|plxd 2612.13116.14406-nightly", `plxd=/odd|dir/plxd|${said}`), { path: "/odd|dir/plxd" }, said);
});

test("control characters in a plxd's path and version are dropped", () => {
  const { plxd } = parseDetails("linux", "arch=x86_64\nname=box\nplxd=/home/\x1b[2J\x9b1mryan\x07/\x7fplxd|plxd 2612.\x1b13116.14406\n");
  assert.deepEqual(plxd, { path: "/home/[2J1mryan/plxd", version: "2612.13116.14406" });
});

test("macOS' and Linux's details list each plxd with what it says, the running one included", { skip: process.platform === "win32" }, () => {
  const home = mkdtempSync(path.join(tmpdir(), "plx-details-"));
  const put = (/** @type {string} */ file, /** @type {string} */ body) => {
    mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    writeFileSync(path.join(home, file), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  try {
    put(".parallax-plxd/plxd", `[ "$1" = --version ] && echo "plxd 2611.13022.10249"`);
    put("Applications/Parallax (Nightly).app/Contents/Resources/plxd", "echo 'plxd 2612.13116.14406-nightly'");
    put(".local/bin/plxd", "echo broken >&2; exit 1");
    put(".local/share/parallax/app/plxd", "echo 'plxd 2612.12806.12350-nightly'");
    // No process has this pid, so `ps`, stubbed, names what runs and whose it is.
    put("bin/ps", `case "$*" in *uid=*) echo "  $(id -u)" ;; *) echo "$HOME/a mount/plxd" ;; esac`);
    put("a mount/plxd", "echo 'plxd 2612.13116.14406'");
    mkdirSync(path.join(home, ".parallax"));
    writeFileSync(path.join(home, ".parallax", "plxd.lock"), "99999999");
    const { status, stdout } = spawnSync("/bin/sh", ["-s"], { input: POSIX_DETAILS, encoding: "utf8", env: { HOME: home, PATH: `${home}/bin:/usr/bin:/bin:/usr/sbin:/sbin` } });
    assert.equal(status, 0);
    // This computer's own apps, in /Applications, may be listed too.
    const lines = stdout.split("\n").filter((line) => line.startsWith(`plxd=${home}`));
    assert.deepEqual(lines, [
      `plxd=${home}/.parallax-plxd/plxd|plxd 2611.13022.10249`,
      `plxd=${home}/a mount/plxd|plxd 2612.13116.14406`,
      `plxd=${home}/.local/bin/plxd|`,
      `plxd=${home}/.local/share/parallax/app/plxd|plxd 2612.12806.12350-nightly`,
      `plxd=${home}/Applications/Parallax (Nightly).app/Contents/Resources/plxd|plxd 2612.13116.14406-nightly`,
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("macOS' and Linux's details count only this user's plxd", { skip: process.platform === "win32" }, () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "plx-details-")));
  const running = path.join(home, "a mount", "plxd");
  const put = (/** @type {string} */ file, /** @type {string} */ body) => writeFileSync(path.join(home, file), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  /** The running plxd's line, if it has one, and whether it was started. */
  const listed = (/** @type {number} */ pid, /** @type {string} */ owner) => {
    // What `ps` says for the owner, and for anything else, the running plxd's path.
    put("bin/ps", `case "$*" in *uid=*) ${owner} ;; *) echo "${running}" ;; esac`);
    writeFileSync(path.join(home, ".parallax", "plxd.lock"), String(pid));
    rmSync(path.join(home, "started"), { force: true });
    const { status, stdout, stderr } = spawnSync("/bin/sh", ["-s"], { input: POSIX_DETAILS, encoding: "utf8", env: { HOME: home, PATH: `${home}/bin:/usr/bin:/bin:/usr/sbin:/sbin` } });
    assert.equal(status, 0, stderr);
    return { line: stdout.split("\n").find((line) => line.startsWith(`plxd=${running}|`)), started: existsSync(path.join(home, "started")) };
  };
  const busybox = `echo "ps: bad -o argument 'uid'" >&2; exit 1`;
  try {
    for (const dir of ["bin", "a mount", ".parallax"]) mkdirSync(path.join(home, dir));
    put("a mount/plxd", `touch "${home}/started"; echo 'plxd 2612.13116.14406'`);
    // No process has this pid, so only `ps` can tell.
    const none = 99999999;
    const mine = { line: `plxd=${running}|plxd 2612.13116.14406`, started: true };
    const other = { line: undefined, started: false };
    assert.deepEqual(listed(none, `echo "  $(id -u)"`), mine);
    /** @type {[string, string][]} */
    const cases = [
      ["another user's", `echo "  $(($(id -u) + 1))"`],
      ["one whose id ends the same", `echo "  1$(id -u)"`],
      ["BusyBox's ps", busybox],
      ["a ps that lists every process", `echo "  PID USER COMMAND"; echo "    1 $(id -u) init"`],
      ["a ps that says nothing", ":"],
    ];
    for (const [name, owner] of cases) assert.deepEqual(listed(none, owner), other, name);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Linux's /proc tells whose plxd runs, where ps can't", { skip: process.platform !== "linux" }, async () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "plx-details-")));
  const file = path.join(home, "plxd");
  for (const dir of ["bin", ".parallax"]) mkdirSync(path.join(home, dir));
  // BusyBox's ps.
  writeFileSync(path.join(home, "bin", "ps"), `#!/bin/sh\ncase "$*" in *uid=*) exit 1 ;; *) echo "${file}" ;; esac\n`, { mode: 0o755 });
  // A shell under plxd's name, which waits for its input.
  copyFileSync(realpathSync("/bin/sh"), file);
  const child = spawn(file, { stdio: ["pipe", "ignore", "ignore"] });
  try {
    await once(child, "spawn");
    const listed = (/** @type {number | undefined} */ pid) => {
      writeFileSync(path.join(home, ".parallax", "plxd.lock"), String(pid));
      const { stdout } = spawnSync("/bin/sh", ["-s"], { input: POSIX_DETAILS, encoding: "utf8", env: { HOME: home, PATH: `${home}/bin:/usr/bin:/bin` } });
      return stdout.split("\n").some((line) => line.startsWith(`plxd=${file}|`));
    };
    assert.ok(listed(child.pid));
    // The first process is root's.
    if (process.getuid?.() !== 0) assert.ok(!listed(1));
  } finally {
    child.kill();
    rmSync(home, { recursive: true, force: true });
  }
});

const hasPwsh = process.platform !== "win32" && spawnSync("pwsh", ["-v"]).status === 0;

test("Windows' details count only this user's plxd", { skip: !hasPwsh }, () => {
  const users = realpathSync(mkdtempSync(path.join(tmpdir(), "plx-users-")));
  const home = path.join(users, "ryan");
  const log = path.join(users, "log");
  // PowerShell runs a sh script named plxd.exe here, which Windows wouldn't.
  const put = (/** @type {string} */ dir) => {
    mkdirSync(path.join(users, dir), { recursive: true });
    writeFileSync(path.join(users, dir, "plxd.exe"), `#!/bin/sh\necho "$0" >> "${log}"\necho 'plxd 2612.13116.14406'\n`, { mode: 0o755 });
  };
  try {
    for (const dir of ["ryan/mine", "ryan.old", "ryan2/.parallax-plxd", "sam/.parallax-plxd", "Program Files/Parallax"]) put(dir);
    /** The plxds Windows would list as running, and what plx makes of them. */
    const listed = (/** @type {string} */ profile, /** @type {string[]} */ running) => {
      rmSync(log, { force: true });
      const processes = running.map((file) => `[pscustomobject]@{ Path = '${file}' }`).join("\n");
      // The last one is a process whose path this user can't read.
      const input = `function Get-Process {\n${processes}\n[pscustomobject]@{ Path = $null }\n}\n${WINDOWS_DETAILS}`;
      const env = { ...process.env, HOME: home, USERPROFILE: profile, LOCALAPPDATA: path.join(home, "Local"), POWERSHELL_TELEMETRY_OPTOUT: "1" };
      const { status, stdout, stderr } = spawnSync("pwsh", POWERSHELL_ARGS, { input, encoding: "utf8", env });
      assert.equal(status, 0, stderr);
      const started = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
      return { lines: stdout.split(/\r?\n/).filter((line) => line.startsWith("plxd=")), started };
    };
    const mine = `${home}/mine/plxd.exe`;
    const others = [
      `${users}/sam/.parallax-plxd/plxd.exe`,
      // Folders whose names only start the same, and a path that leaves this user's.
      `${users}/ryan.old/plxd.exe`,
      `${users}/ryan2/.parallax-plxd/plxd.exe`,
      `${home}/../sam/.parallax-plxd/plxd.exe`,
      `${users}/Program Files/Parallax/plxd.exe`,
    ];
    const counted = { lines: [`plxd=${mine}|plxd 2612.13116.14406`], started: [mine] };
    assert.deepEqual(listed(home, [...others, mine]), counted);
    assert.deepEqual(listed(home, others), { lines: [], started: [] });
    for (const profile of [`${home}/`, `${users}/sam/../ryan//`]) assert.deepEqual(listed(profile, [...others, mine]), counted, profile);
    // Windows' paths ignore case.
    assert.deepEqual(listed(path.join(users, "RYAN"), [...others, mine]), counted);
  } finally {
    rmSync(users, { recursive: true, force: true });
  }
});

test("Windows' details list each plxd with what it says, the running one included", { skip: process.platform !== "win32", timeout: 180_000 }, () => {
  // The temp folder can be a short name, `RUNNER~1`, where a process has its full one.
  const profile = mkdtempSync(path.join(tmpdir(), "plx-details-"));
  const home = realpathSync.native(profile);
  const installed = path.join(home, ".parallax-plxd");
  const app = path.join(home, "Local", "Programs", "Parallax (Nightly)", "resources");
  const elsewhere = path.join(home, "elsewhere");
  // Another user's folder, whose name starts the same. It logs each start.
  const other = `${home}.other`;
  const log = path.join(home, "log");
  try {
    for (const dir of [installed, app, elsewhere, other]) mkdirSync(dir, { recursive: true });
    // Each has its own class, since one PowerShell can't load two of a name.
    const build = (/** @type {string} */ dir, /** @type {string} */ name, /** @type {string} */ said) =>
      `Add-Type -OutputType ConsoleApplication -OutputAssembly '${path.join(dir, "plxd.exe")}' -TypeDefinition 'class ${name} { static void Main(string[] args) { ${dir === other ? `System.IO.File.AppendAllText(@"${log}", args[0] + ";"); ` : ""}if (args[0] == "serve") System.Threading.Thread.Sleep(60000); System.Console.WriteLine("${said}"); } }'`;
    const input = [
      build(installed, "Installed", "plxd 2611.13022.10249"),
      build(app, "App", "plxd 2612.13116.14406-nightly"),
      build(elsewhere, "Running", "plxd 2612.13120.12557-nightly"),
      build(other, "Other", "plxd 2612.13125.10000-nightly"),
      `$serves = @('${path.join(elsewhere, "plxd.exe")}', '${path.join(other, "plxd.exe")}') | ForEach-Object { Start-Process -FilePath $_ -ArgumentList serve -WindowStyle Hidden -PassThru }`,
      `for ($i = 0; $i -lt 200 -and -not (Test-Path -LiteralPath '${log}'); $i++) { Start-Sleep -Milliseconds 50 }`,
      WINDOWS_DETAILS,
      "$serves | Stop-Process -Force",
      "$serves | ForEach-Object { $_.WaitForExit() }",
    ].join("\n");
    const env = { ...process.env, USERPROFILE: profile, LOCALAPPDATA: path.join(home, "Local") };
    const { status, stdout, stderr } = spawnSync("powershell.exe", POWERSHELL_ARGS, { input, encoding: "utf8", env });
    assert.equal(status, 0, stderr);
    assert.deepEqual(parseDetails("windows", stdout).plxd, { path: path.join(elsewhere, "plxd.exe"), version: "2612.13120.12557-nightly" }, stdout);
    assert.match(stdout, /^plxd=.*\\\.parallax-plxd\\plxd\.exe\|plxd 2611\.13022\.10249\r?$/m);
    assert.match(stdout, /^plxd=.*\\Parallax \(Nightly\)\\resources\\plxd\.exe\|plxd 2612\.13116\.14406-nightly\r?$/m);
    // The other user's ran as `serve` throughout, and not once more.
    assert.doesNotMatch(stdout, /13125/);
    assert.equal(readFileSync(log, "utf8"), "serve;");
  } finally {
    for (const dir of [home, other]) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
