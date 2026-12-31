// @ts-check
// Finding a computer's OS, arch, and details, from what its shell answers.

import { compareVersions, isReleaseVersion } from "./releases.mjs";

/** @typedef {import("./releases.mjs").Os} Os */
/** @typedef {import("./releases.mjs").Arch} Arch */

/**
 * @typedef {object} Target What `add` and `setup` install for.
 * @property {Os} os
 * @property {Arch} arch
 * @property {string} label The Mac's model, or the computer's name elsewhere.
 * @property {string} version The OS and its version, e.g. `macOS 26.0` or `Ubuntu 24.04.1 LTS`.
 * @property {Found} [plxd] The newest plxd there, if there's one.
 */

/**
 * @typedef {object} Found A plxd on the target.
 * @property {string} path
 * @property {string} [version] The release it's from. Missing when it doesn't say, as one that
 *   doesn't run or a local build, which may be newer than any release.
 */

/**
 * The first command `add` runs over ssh. POSIX shells answer `Darwin arm64`. cmd.exe and
 * PowerShell, the shells OpenSSH on Windows starts, fail to find `uname`, and `2>&1` brings their
 * error to stdout in every one of these shells.
 */
export const UNAME_COMMAND = "uname -sm 2>&1";

/**
 * Prints `key=value` lines for {@link parseDetails} on macOS and Linux. Run with `sh -s`. A `plxd`
 * line for each plxd that may have opened this user's database: the one plx and the apps install
 * (0072), the one running, and those the apps bring along. Each says its own version. plx counts only
 * this user's plxd: `/proc` tells whose process `plxd.lock` names, or `ps` on macOS, which has none.
 * BusyBox's `ps` has no `uid`.
 */
export const POSIX_DETAILS = `echo "arch=$(uname -m)"
echo "name=$(hostname 2>/dev/null || uname -n)"
if [ "$(uname -s)" = Darwin ]; then
  echo "version=macOS $(sw_vers -productVersion)"
  model=$(system_profiler SPHardwareDataType 2>/dev/null | sed -n 's/^ *Model Name: //p')
  echo "model=\${model:-$(sysctl -n hw.model)}"
else
  if [ -r /etc/os-release ]; then . /etc/os-release; fi
  echo "version=\${PRETTY_NAME:-Linux $(uname -r)}"
fi
pid=$(cat "\${PLXD_DATA_DIR:-$HOME/.parallax}/plxd.lock" 2>/dev/null)
running=
case $pid in
  "" | *[!0-9]*) ;;
  *)
    if [ -O "/proc/$pid" ] || ps -p "$pid" -o uid= 2>/dev/null | grep -qx " *$(id -u)"; then
      running=$(readlink "/proc/$pid/exe" 2>/dev/null || ps -p "$pid" -o comm= 2>/dev/null)
    fi ;;
esac
for plxd in "$HOME/.parallax-plxd/plxd" "\${running% (deleted)}" "$HOME/.local/bin/plxd" \\
  "\${XDG_DATA_HOME:-$HOME/.local/share}/parallax/app/plxd" \\
  "/Applications/Parallax.app/Contents/Resources/plxd" \\
  "/Applications/Parallax (Nightly).app/Contents/Resources/plxd" \\
  "$HOME/Applications/Parallax.app/Contents/Resources/plxd" \\
  "$HOME/Applications/Parallax (Nightly).app/Contents/Resources/plxd"; do
  case $plxd in
    */plxd) if [ -f "$plxd" ]; then echo "plxd=$plxd|$("$plxd" --version </dev/null 2>/dev/null)"; fi ;;
  esac
done
`;

/**
 * Prints `key=value` lines for {@link parseDetails} on Windows. Run with PowerShell. The version
 * comes from the registry, not CIM, which refuses a user who isn't an administrator over ssh
 * (PLX-1178). Windows 11 still names itself Windows 10 there, so its build number decides. A `plxd`
 * line for each plxd of this user's, as {@link POSIX_DETAILS} prints. For the one running, that's every
 * running `plxd.exe` in the user's profile folder, since the pid in `plxd.lock` can't be read while
 * it's held (0023). `GetFullPath` spells out short names such as `RUNNER~1`, and the separator ends the
 * folder's name.
 */
export const WINDOWS_DETAILS = `$ProgressPreference = 'SilentlyContinue'
$arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
"arch=$arch"
"name=$env:COMPUTERNAME"
$os = Get-ItemProperty -ErrorAction SilentlyContinue -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
if ($os) {
  $product = if ([int]$os.CurrentBuild -ge 22000) { $os.ProductName -replace 'Windows 10', 'Windows 11' } else { $os.ProductName }
  "version=Microsoft $product"
}
$plxds = @(Join-Path $env:USERPROFILE '.parallax-plxd\\plxd.exe')
$plxds += @(Get-ChildItem -Path "$env:LOCALAPPDATA\\Programs\\*\\resources\\plxd.exe" -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
$mine = [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\\', '/') + [IO.Path]::DirectorySeparatorChar
$plxds += @(Get-Process -Name plxd -ErrorAction SilentlyContinue | ForEach-Object { $_.Path } | Where-Object {
  $_ -and [IO.Path]::GetFullPath($_).StartsWith($mine, [StringComparison]::OrdinalIgnoreCase)
})
foreach ($plxd in $plxds | Select-Object -Unique) {
  if (Test-Path -LiteralPath $plxd) {
    $said = try { & $plxd --version 2>$null } catch { '' }
    "plxd=$plxd|$said"
  }
}
`;

/**
 * Parallax's name for a machine arch from `uname -m` or `PROCESSOR_ARCHITECTURE`, or undefined
 * for one Parallax isn't built for.
 * @param {string} machine
 * @returns {Arch | undefined}
 */
function normalizeArch(machine) {
  const value = machine.trim().toLowerCase();
  if (value === "arm64" || value === "aarch64") return "arm64";
  if (value === "x86_64" || value === "amd64" || value === "x64") return "x64";
  return undefined;
}

/**
 * The OS from {@link UNAME_COMMAND}'s output and exit code. A failed `uname`, or a Windows
 * `uname` such as Git for Windows' (`MINGW64_NT-10.0 x86_64`), means Windows. Throws for an OS
 * Parallax doesn't run on.
 * @param {string} output
 * @param {number} code
 * @returns {Os}
 */
export function parseUname(output, code) {
  const text = output.trim();
  if (code !== 0 || /MINGW|MSYS|CYGWIN|Windows/i.test(text)) return "windows";
  const system = text.split(/\s+/)[0] ?? "";
  if (system === "Darwin") return "macos";
  if (system === "Linux") return "linux";
  throw new Error(`Parallax doesn't run on ${system || "this OS"}.`);
}

/**
 * The target's details from the `key=value` lines {@link POSIX_DETAILS} or
 * {@link WINDOWS_DETAILS} printed. Throws for an arch Parallax isn't built for.
 * @param {Os} os
 * @param {string} output
 * @returns {Target}
 */
export function parseDetails(os, output) {
  /** @type {Record<string, string>} */
  const values = {};
  for (const line of output.split(/\r?\n/)) {
    const at = line.indexOf("=");
    if (at > 0) values[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  const machine = values["arch"] ?? "";
  const arch = normalizeArch(machine);
  if (!arch) throw new Error(`Parallax isn't built for ${machine || "this computer's"} processors.`);
  const name = values["name"] ?? "";
  const label = os === "macos" ? values["model"] || name : name;
  const version = (values["version"] ?? "").replace(/^Microsoft /, "");
  const plxd = newestPlxd(output);
  return { os, arch, label: label || "The computer", version: version || os, ...(plxd && { plxd }) };
}

/**
 * The newest plxd in the details' `plxd=<path>|<what --version printed>` lines. One that names no
 * release wins over the rest, since it may be the newest. Parallax (Dev)'s isn't counted: it keeps
 * its own data (0103). What the computer says is printed, so control characters are dropped.
 * @param {string} output
 * @returns {Found | undefined}
 */
function newestPlxd(output) {
  /** @type {{ path: string, version: string } | undefined} */
  let newest;
  for (const [, found = "", said = ""] of output.matchAll(/^plxd=(.*)\|(.*?)\r?$/gm)) {
    const path = found.replace(/\p{Cc}/gu, "");
    const version = said.replace(/\p{Cc}/gu, "").trim().replace(/^plxd /, "");
    if (version.endsWith("-dev")) continue;
    if (!isReleaseVersion(version)) return { path };
    if (!newest || compareVersions(version, newest.version) > 0) newest = { path, version };
  }
  return newest;
}
