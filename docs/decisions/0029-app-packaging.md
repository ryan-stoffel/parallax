# 0029: App packaging and release builds

- Status: accepted; versions, macOS signing, and the update metadata superseded by [0030](0030-release-versions.md); `release.yml`'s jobs superseded by PLX-211 and PLX-1879 (below); node-llama-cpp removed by [0058](0058-thread-naming.md); the sidecar folders in the resources are gone since [0072](0072-connect-stays-up.md), which embeds them in plxd
- Date: 2026-09-30
- Issue: PLX-66

## Context

The releases 0028 publishes carried only notes. The app needs `plxd` inside its package, where `findPlxd` looks (`process.resourcesPath`), and the two native modules main loads (`node-pty` and `node-llama-cpp`, external in `vite.config.ts`) have to load from the package.

## Decision

- **Tool: electron-builder**, a dev dependency of `apps/desktop/` configured in `electron-builder.yml`. `vp build` and `vp pack` still produce `dist/`. Its hooks, `scripts/pack-hooks.mjs`, run them while it unpacks Electron, and fail the package when one crashes or leaves out a file the app needs (PLX-1881). 0022 rejected Electron Forge for tying the build to packaging.
- **One installer per OS.** [0030](0030-release-versions.md) adds a macOS zip for the updater. More formats (deb and rpm) are config lines for later.

  | Target | Runner | Installer | `plxd` |
  | --- | --- | --- | --- |
  | macOS arm64 | `macos-26` | `dmg` | `aarch64-apple-darwin` |
  | Linux x86_64 | `ubuntu-24.04` | `AppImage` | `x86_64-unknown-linux-musl` |
  | Linux arm64 | `ubuntu-24.04-arm` | `AppImage` | `aarch64-unknown-linux-musl` |
  | Windows x86_64 | `windows-2025` | `nsis` | `x86_64-pc-windows-msvc` |
  | Windows arm64 | `windows-11-arm` | `nsis` | `aarch64-pc-windows-msvc` |

- **Each installer is built on its own runner**, with no cross-compiling. `scripts/ci/package-app` builds `plxd --release` for the runner's target, then `dist/` and the installer, into `apps/desktop/release/`. It puts `plxd` (`plxd.exe`) in the package's resources folder, through `extraResources`, with the Cursor SDK sidecar's own files in `cursor-sdk/` but not the SDK, which plxd installs on first use ([0053](0053-cursor-sdk.md)). The same script builds an installer on a developer's machine.
- **Native modules** were unpacked from `app.asar`: `node-pty` (the prebuild for the build's own OS and arch, with macOS's `spawn-helper`) until PLX-637 moved terminals into plxd, and `node-llama-cpp` with its `@node-llama-cpp/<platform>` package until [0058](0058-thread-naming.md) removed them. The app now has no `dependencies`; everything the bundles inline is a dev dependency, so electron-builder doesn't copy it into the package too. pnpm's strict `node_modules` needed no workaround, because electron-builder reads pnpm's layout itself. Since PLX-1881 it doesn't look there at all: the `beforeBuild` hook tells it there is nothing to package as long as `package.json` lists no `dependencies`.
- **Version** is stamped at build time with `-c.extraMetadata.version` and never committed. [0030](0030-release-versions.md) sets it (`YYMM.1DDHH.1MMSS`, plus `-nightly` off `main`). A local build is `0.0.0-local`.
- **Builds are unsigned**, except the macOS release build, which [0030](0030-release-versions.md) signs and notarizes. Without a certificate (`CSC_KEYCHAIN` or `CSC_LINK`), `package-app` sets `CSC_IDENTITY_AUTO_DISCOVERY=false` unless it is already set, so a local build doesn't pick up a Developer ID from the keychain. An unsigned macOS arm64 app launches without ad-hoc signing. Known limitation: Windows Smart App Control, which clean Windows 11 installs start in evaluation mode and many end up with on, blocks an unsigned `plxd.exe` or installer outright, not just with a warning, and a self-signed certificate doesn't pass it. Ryan chose to leave Windows unsigned for now; the Windows installers won't run on machines with it on until PLX-65 signs them.
- **How hard each file is packed** was chosen from times and sizes on the release runners (PLX-1881), since a release waits for the packing and every user downloads the result:

  | File | electron-builder's default | Here | Packing | Size |
  | --- | --- | --- | --- | --- |
  | macOS zip | 7-Zip level 7 | level 5 | 54 s, now 21 | +0.6% |
  | macOS dmg | UDZO (zlib 9) | ULFO (lzfse) | 13 s, now 4 | -1% |
  | Windows x64 installer | 7-Zip level 9 | level 5 | 52 s, now 42 | +0.3% |
  | Windows arm64 installer | 7-Zip level 9 | level 5 | 40 s, now 30 | +0.4% |

  The runners' own 64-bit 7-Zip packs Windows' installers, 4 s faster than the 32-bit one electron-builder brings. The installer itself unpacks with 7-Zip 19.00. That leaves out any file packed with a filter it doesn't know, such as the ARM64 one 7-Zip has picked by itself since version 23, and still reports success. electron-builder asks for the BCJ filter, which it knows, whichever 7-Zip packs. After a change to either, install the result and compare its files, since no test does. Level 3 would take another 7 to 25 s off them, but make each download 6% bigger. ULMO (lzma) would make the dmg 20% smaller, but takes 45 s. The AppImages are zstd, with no level to set. A new level makes each user's next update a full download, once, because no block of the new file matches the old one. After that an update again gets only the blocks that changed.
- **`release.yml`** is a `plan` job, a build job per OS, and a job for each thing done with the builds' files. PLX-211 made publishing per OS, to get the macOS update out in about two minutes. PLX-1879 split what was one `build` matrix of the five runners, since a job waits for a whole matrix: each later job now waits only for the builds whose files it reads.

  | Job | Waits for | When one of those fails |
  | --- | --- | --- |
  | `windows-update` | both Windows builds | Skipped: Windows gets no update (0030) |
  | `notarize` | the macOS build | Skipped |
  | `aur` | both Linux builds | Skipped: the AUR stays on the last nightly |
  | `probe` | both Linux builds | Runs, and says what it couldn't test |
  | `publish-web` | the hosted client's build ([0108](0108-hosted-browser-client-guest-links.md)) | Skipped |
  | `finish` | the macOS and Linux builds, `windows-update`, and `publish-web` | Skipped: no `SHA256SUMS`, so the release isn't complete |
  | `report` | `finish` and `probe` | Runs, and puts the missing files in the notes |

  - `plan` computes the version and tag (0030, from the commit's time). `scripts/ci/draft-release` then finds out whether the release is complete (has `SHA256SUMS`). If it is, nothing else runs, so a re-run of a published commit is cheap. A release without it, from an earlier attempt, is reused. Otherwise it creates the release as a draft, with 0028's notes (from the channel's previous published release), its commit, and the prerelease flag for nightly. Only `plan` creates it, so there is never a second release for a tag; any error reading the releases, other than "not found", fails `plan` rather than risk one.
  - `build-mac`, `build-windows`, and `build-linux` have the same steps, written once and shared through YAML anchors. A reusable workflow would share them too, but it would be a second file with `contents: write`, with each secret passed to it. Each build checks out the commit it releases and runs that commit's scripts. A promoted nightly is older than the workflow, so every step has to suit older scripts too. `package-app` packs the app on the build's runner, then `scripts/ci/publish-build` uploads the installer and its update metadata straight to that release and publishes it (`gh release edit --draft=false`, plus `--latest` for standard). That's idempotent, so the first build done makes the release visible and creates its tag, and a failed build only leaves its own OS's files missing. The files go up side by side (PLX-1881), but `plxd`'s `.sha256` goes before them, since an install that finds `plxd` reads it, and the `.yml` goes after them, so an updater never finds metadata before its files. A failed upload fails the job and leaves the `.yml` off; re-running the job re-uploads (`--clobber`). A build whose files are all attached already, as in a re-run of the whole workflow, uploads nothing, so a rebuilt installer never replaces one the release's metadata describes. Nothing is deleted any more: another build may be attaching to the same release. It runs no tests or lint: the PR that landed the commit already passed CI.
  - The builds cache the release `plxd` per OS and arch, keyed on everything that goes into it (the workspace's Cargo files, `rust-toolchain.toml`, `daemon/`, `crates/`, and `package-app`), so a commit that changes no Rust packages the last one and skips the Rust build. That works because `plxd` reads its version at run time (0030).
  - `windows-update` joins the Windows builds' metadata as attached to the release (0030).
  - `finish` writes `SHA256SUMS` from the digests GitHub keeps for each file, so nothing big is downloaded.
  - `notarize` notarizes the published dmg (0030).
  - Only the jobs that write to the release have `contents: write`: `plan`, the builds, `publish-web`, `windows-update`, `finish`, and `report`. In a build only the publish step has the token in its environment, so electron-builder never sees it; checkout and setup-node still get it through their default `token` input, when they run.
  - A build checks out with git itself and uses the Node that comes with its runner. On Windows, `actions/checkout` and `setup-node` take about 15 s longer to get the same (PLX-1881). Each still runs when its shortcut fails.
  - Releases must stay mutable (the repository's immutable releases setting off): the builds attach to a release after it is published.
  - `workflow_dispatch` runs every job on any branch, signing and notarizing included, and never creates or publishes a release: the release steps print what they would do. Its installers stay in the run's artifacts, uploaded uncompressed since they are compressed already, and `windows-update` joins the Windows metadata from artifacts instead of the release.
- **The app's updater is unchanged.** It still follows a channel's branch by git (PLX-204). Reading these releases is PLX-68, against the metadata 0030 adds.

## Still open

- Windows and Linux signing (PLX-64, PLX-65). macOS signing and the versions are 0030's.
- PLX-68: an updater that reads these releases.
- PLX-28: bundling `plxd` builds for remote hosts. Releases carry no standalone `plxd`, and an installer holds only its own target's.
- The app icon is Electron's default.

## Consequences

- The macOS update is out as soon as the macOS build is, about two minutes after a push that changes no Rust and three and a half when Rust changes (PLX-211; 7.5 minutes before). The whole run still takes as long as the slowest of five native builds, and the next push's run waits for it (one run per branch keeps the notes in order). Pushes that queue behind a running build collapse to the newest, as in 0028.
- Every release adds about 1.3 GB (the dmg 182 MB, the macOS zip 180, the AppImages 183 and 182, the Windows installers 172 and 165, and five `plxd` of 31 to 50), and nothing prunes them (0028's consequence, now bigger).
- Installers aren't smoke-tested in CI. Launching a packaged build is a manual check, recorded on PLX-66: on all five runners the unpacked app launched, connected to its bundled `plxd`, spawned a shell through `node-pty`, and loaded `node-llama-cpp`, once, from a temporary step that was removed before merge.
- The `musl` Linux builds are new to CI: `check-rust` builds the glibc target, so `musl-tools` is installed on the release runners for bundled SQLite.
- 0023's line that each package also bundles `plxd` for remote hosts is PLX-28's, not this record's.
