// @ts-check
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
    // No process has this pid, so `ps`, stubbed, names what runs.
    put("bin/ps", `echo "$HOME/a mount/plxd"`);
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

test("Windows' details list each plxd with what it says, the running one included", { skip: process.platform !== "win32", timeout: 180_000 }, () => {
  // The temp folder can be a short name, `RUNNER~1`, which PowerShell lists by its full one.
  const home = realpathSync.native(mkdtempSync(path.join(tmpdir(), "plx-details-")));
  const installed = path.join(home, ".parallax-plxd");
  const app = path.join(home, "Local", "Programs", "Parallax (Nightly)", "resources");
  const elsewhere = path.join(home, "elsewhere");
  try {
    for (const dir of [installed, app, elsewhere]) mkdirSync(dir, { recursive: true });
    // Each has its own class, since one PowerShell can't load two of a name.
    const build = (/** @type {string} */ dir, /** @type {string} */ name, /** @type {string} */ said) =>
      `Add-Type -OutputType ConsoleApplication -OutputAssembly '${path.join(dir, "plxd.exe")}' -TypeDefinition 'class ${name} { static void Main(string[] args) { if (args[0] == "serve") System.Threading.Thread.Sleep(60000); System.Console.WriteLine("${said}"); } }'`;
    const input = [
      build(installed, "Installed", "plxd 2611.13022.10249"),
      build(app, "App", "plxd 2612.13116.14406-nightly"),
      build(elsewhere, "Running", "plxd 2612.13120.12557-nightly"),
      `$serve = Start-Process -FilePath '${path.join(elsewhere, "plxd.exe")}' -ArgumentList serve -WindowStyle Hidden -PassThru`,
      WINDOWS_DETAILS,
      "Stop-Process -Id $serve.Id -Force",
      "$serve.WaitForExit()",
    ].join("\n");
    const env = { ...process.env, USERPROFILE: home, LOCALAPPDATA: path.join(home, "Local") };
    const { status, stdout, stderr } = spawnSync("powershell.exe", POWERSHELL_ARGS, { input, encoding: "utf8", env });
    assert.equal(status, 0, stderr);
    assert.deepEqual(parseDetails("windows", stdout).plxd, { path: path.join(elsewhere, "plxd.exe"), version: "2612.13120.12557-nightly" }, stdout);
    assert.match(stdout, /^plxd=.*\\\.parallax-plxd\\plxd\.exe\|plxd 2611\.13022\.10249\r?$/m);
    assert.match(stdout, /^plxd=.*\\Parallax \(Nightly\)\\resources\\plxd\.exe\|plxd 2612\.13116\.14406-nightly\r?$/m);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
