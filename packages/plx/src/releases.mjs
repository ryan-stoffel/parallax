// @ts-check
// Which Parallax installer to download, from the repo's GitHub Releases (0028, 0029, 0030).

/** @typedef {"stable" | "nightly"} Channel */
/** @typedef {"macos" | "linux" | "windows"} Os */
/** @typedef {"arm64" | "x64"} Arch */

/**
 * @typedef {object} Release The fields plx reads from GitHub's release list.
 * @property {string} tag_name
 * @property {boolean} prerelease
 * @property {boolean} [draft]
 * @property {Asset[]} assets
 */

/**
 * @typedef {object} Asset
 * @property {string} name
 * @property {string} browser_download_url
 * @property {string | null} [digest] GitHub's `sha256:<hex>` of the file, on assets uploaded since
 *   mid-2025.
 */

/**
 * @typedef {object} Installer What an install script downloads.
 * @property {string} version The release's version: its tag without the `v`.
 * @property {string} name The asset's file name.
 * @property {string} url Where to download it.
 * @property {string} sha256 Its SHA-256 as the release reports it, in hex. The script refuses a
 *   file that doesn't match.
 */

/**
 * @typedef {Omit<Installer, "sha256"> & { sha256?: string, sha256Url?: string }} Found
 *   An asset {@link pickAsset} chose: with its SHA-256 from GitHub's digest, or where its
 *   `.sha256` asset is, or neither. {@link withSha256} makes it an {@link Installer}.
 */

const RELEASES_URL = "https://api.github.com/repos/ryan-stoffel/parallax/releases";

export const OS_NAMES = { macos: "macOS", linux: "Linux", windows: "Windows" };

/** The app's name for a channel: a nightly build is "Parallax (Nightly)" (PLX-286). @param {Channel} channel */
export const appName = (channel) => (channel === "nightly" ? "Parallax (Nightly)" : "Parallax");

/**
 * The newest 30 releases, newest first, from GitHub's API. With `latestStable`, then the newest
 * stable when it's older than those: 30 is about two weeks of nightlies, and a stable is promoted
 * less often. When GitHub can't say what the newest stable is, the list has none, which leaves the
 * default on nightly, or with `needed`, that's an error, unless there's one among the newest 30.
 * @param {boolean} [latestStable]
 * @param {boolean} [needed] Only a stable will do.
 */
export async function fetchReleases(latestStable = false, needed = false) {
  const releases = /** @type {Release[]} */ (await getJson(`${RELEASES_URL}?per_page=30`, "the release list"));
  if (!latestStable) return releases;
  const latest = /** @type {Release | undefined} */ (
    await getJson(`${RELEASES_URL}/latest`, "the latest release").catch((error) => {
      // GitHub's 404 says there's no stable.
      if (needed && error.status !== 404 && !releases.some((r) => !r.draft && !r.prerelease)) throw error;
    })
  );
  if (latest && !releases.some((r) => r.tag_name === latest.tag_name)) releases.push(latest);
  return releases;
}

/**
 * Every release, newest first, from GitHub's API, a page at a time as they're asked for. For when
 * none of {@link fetchReleases}'s will do.
 * @returns {AsyncGenerator<Release>}
 */
export async function* allReleases() {
  for (let page = 1; ; page++) {
    const releases = /** @type {Release[]} */ (await getJson(`${RELEASES_URL}?per_page=100&page=${page}`, "the release list"));
    yield* releases;
    if (releases.length < 100) return;
  }
}

/**
 * The release tagged `tag`, or with none the newest stable, from GitHub's API.
 * @param {string} [tag]
 */
export async function fetchRelease(tag) {
  const url = tag ? `${RELEASES_URL}/tags/${encodeURIComponent(tag)}` : `${RELEASES_URL}/latest`;
  return /** @type {Release} */ (await getJson(url, tag ? `the release ${tag}` : "the latest release"));
}

/**
 * The JSON GitHub's API answers at `url`.
 * @param {string} url
 * @param {string} what What the URL is, for the error.
 * @returns {Promise<unknown>}
 */
async function getJson(url, what) {
  const response = await fetch(url, {
    headers: { accept: "application/vnd.github+json", "user-agent": "plx-cli" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok)
    throw Object.assign(new Error(`GitHub answered ${response.status} ${response.statusText} for ${what}.`), { status: response.status });
  return response.json();
}

/**
 * The newest release of `channel` in `releases` (GitHub lists newest first): for nightly, a
 * prerelease tagged `*-nightly`; for stable, any release that isn't a prerelease. Throws a message
 * for people when there's none.
 * @param {Release[]} releases
 * @param {Channel} channel
 */
export function pickRelease(releases, channel) {
  const release = releases.find(
    (r) => !r.draft && (channel === "nightly" ? r.prerelease && r.tag_name.endsWith("-nightly") : !r.prerelease),
  );
  if (release) return release;
  if (channel === "stable") throw new Error("Parallax has no stable release yet. Run again with --channel nightly.");
  throw new Error("Parallax has no nightly release.");
}

/** The first release whose plxd has what `plx connect` calls, from PLX-1161's merge (0091). */
const RELAY_SINCE = "v2610.13019.13940";

/**
 * Whether a release has that plxd, from its tag. Versions rise with commit time on both channels
 * (0030), and comparing their numbers also places older tags that have fewer digits.
 * @param {string} tag
 */
export const supportsRelay = (tag) => tag.localeCompare(RELAY_SINCE, "en", { numeric: true }) >= 0;

/** A release's version, as its plxd reports it: its tag without the `v`. @param {Release} release */
export const versionOf = (release) => release.tag_name.replace(/^v/, "");

/**
 * Whether `version` is a release's (0030). A local build says `0.1.0`, as does a release's plxd
 * without its `plxd.version`, which tells nothing about its age.
 * @param {string} version
 */
export const isReleaseVersion = (version) => /^\d{4}\.\d+\.\d+(-nightly)?$/.test(version);

/**
 * Orders two releases' versions by their numbers, as `host/update` does: they rise with commit time
 * on both channels (0030). A nightly and the stable promoted from it are the same commit (0051), so
 * the channel doesn't count.
 * @param {string} a
 * @param {string} b
 * @returns {number} Negative when `a` is older.
 */
export function compareVersions(a, b) {
  const numbers = (/** @type {string} */ version) => version.replace(/-nightly$/, "");
  return numbers(a).localeCompare(numbers(b), "en", { numeric: true });
}

/** The channel a release's version is on. @param {string} version @returns {Channel} */
export const channelOfVersion = (version) => (version.endsWith("-nightly") ? "nightly" : "stable");

/**
 * The release `plx connect` installs with no `--channel` where there's no plxd: the newest stable
 * when it supports the relay, else the newest nightly.
 * @param {Release[]} releases
 */
export function pickDefault(releases) {
  const stable = releases.find((r) => !r.draft && !r.prerelease);
  return stable && supportsRelay(stable.tag_name) ? stable : pickRelease(releases, "nightly");
}

/** The channel `release` is on. @param {Release} release @returns {Channel} */
export const channelOf = (release) => (release.prerelease ? "nightly" : "stable");

/**
 * The asset in `release` for `os` and `arch`: the dmg on macOS (arm64 only) and the NSIS exe on
 * Windows, or with `headless`, plxd by itself (`parallax-plxd-<v>-mac-arm64`,
 * `parallax-plxd-<v>-win-<arch>.exe`). Linux always gets plxd by itself (PLX-642's asset), which
 * runs where the AppImage's runtime can't, such as NixOS. Throws a message for people when the
 * release has none.
 * @param {Release} release
 * @param {Os} os
 * @param {Arch} arch
 * @param {boolean} [headless]
 * @returns {Found}
 */
export function pickAsset(release, os, arch, headless = false) {
  const plxdOnly = os === "linux" || headless;
  const found = findAsset(release, os, arch, plxdOnly);
  if (found) return found;
  const kind = release.prerelease ? "nightly" : "release";
  const what = plxdOnly && os !== "linux" ? "plxd" : "build";
  throw new Error(`The newest ${kind}, ${release.tag_name}, has no ${OS_NAMES[os]} ${arch} ${what}.`);
}

/**
 * {@link pickAsset}'s asset, or undefined when the release has none. Throws for an Intel Mac, which
 * no release has one for.
 * @param {Release} release
 * @param {Os} os
 * @param {Arch} arch
 * @param {boolean} plxdOnly
 * @returns {Found | undefined}
 */
function findAsset(release, os, arch, plxdOnly) {
  if (os === "macos" && arch !== "arm64") throw new Error("Parallax has no build for Intel Macs, only Apple silicon.");
  const version = versionOf(release);
  const tag = { macos: "mac", windows: "win", linux: "linux" }[os];
  const name = plxdOnly
    ? `parallax-plxd-${version}-${tag}-${arch}${os === "windows" ? ".exe" : ""}`
    : `parallax-${version}-${tag}-${arch}.${os === "macos" ? "dmg" : "exe"}`;
  const asset = release.assets.find((a) => a.name === name);
  if (!asset) return undefined;
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? "")?.[1]?.toLowerCase();
  const sums = release.assets.find((a) => a.name === `${name}.sha256`);
  return {
    version,
    name,
    url: asset.browser_download_url,
    ...(digest ? { sha256: digest } : sums && { sha256Url: sums.browser_download_url }),
  };
}

/**
 * Whether `release` has plxd by itself for `os` and `arch`, with a SHA-256 to check it against. A
 * release is out as soon as its first build is, so the newest may not have this one yet (0051).
 * Throws for an Intel Mac.
 * @param {Release} release
 * @param {{ os: Os, arch: Arch }} target
 */
export function hasPlxd(release, { os, arch }) {
  const found = findAsset(release, os, arch, true);
  return !!(found?.sha256 ?? found?.sha256Url);
}

/**
 * `found` with its SHA-256: GitHub's digest, else the hash its `.sha256` asset lists for it
 * (`<hex>  <name>`, as `shasum -a 256` writes). Throws a message for people when there's neither,
 * so nothing is installed unchecked.
 * @param {Found} found
 * @param {(url: string) => Promise<string>} [fetchText]
 * @returns {Promise<Installer>}
 */
export async function withSha256({ sha256Url, ...found }, fetchText = fetchUrl) {
  if (found.sha256) return { ...found, sha256: found.sha256 };
  const listed = sha256Url
    ? (await fetchText(sha256Url))
        .split(/\r?\n/)
        .map((line) => /^([0-9a-f]{64}) [ *]?(.+)$/i.exec(line.trim()))
        .find((m) => m?.[2] === found.name)?.[1]
    : undefined;
  if (!listed) throw new Error(`The release has no SHA-256 for ${found.name}, so plx won't install it.`);
  return { ...found, sha256: listed.toLowerCase() };
}

/** The text at `url`. @param {string} url */
async function fetchUrl(url) {
  const response = await fetch(url, { headers: { "user-agent": "plx-cli" }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} ${response.statusText} for ${url}.`);
  return response.text();
}
