---
title: Install Parallax
description: Install the Parallax app on macOS, Windows, or Linux, by command or by download, or install only the terminal version.
sources: [scripts/install.sh, scripts/install.ps1, scripts/install-tui.sh, apps/desktop/electron-builder.yml, packaging/aur/PKGBUILD, apps/desktop/src/main/command.ts, .github/workflows/release.yml]
---

You can install Parallax with one command or download it. The app tells you when there is an update.

The commands, the [download link](/download), and the AUR package give you the newest nightly, named Parallax (Nightly). These pages describe that build. If you'd rather have fewer, older releases, see [Install the stable release](#install-the-stable-release).

## macOS

You need a Mac with Apple silicon.

### Install on macOS by command

1. Quit Parallax if it's running.
2. Open Terminal and run:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/ryan-stoffel/parallax/develop/scripts/install.sh | sh
   ```

The script downloads the newest nightly, copies the app to `/Applications`, and opens it. If Parallax is still running, it stops with "Quit Parallax, then run this again."

### Install on macOS by download

1. Open the [download link](/download). It gives you the newest nightly for your system. You can also get it from the [releases page](https://github.com/ryan-stoffel/parallax/releases): under the newest nightly, take the file that ends in `-nightly-mac-arm64.dmg`.
2. Open it and drag the app to Applications.

The app is signed. The disk image is notarized shortly after a nightly is published.

## Windows

You need Windows on an x64 or arm64 processor.

### Install on Windows by command

1. Quit Parallax if it's running.
2. Open PowerShell and run:

   ```powershell
   irm https://raw.githubusercontent.com/ryan-stoffel/parallax/develop/scripts/install.ps1 | iex
   ```
3. Open Parallax from the Start menu.

Parallax installs for your user only, with no administrator prompt.

### Install on Windows by download

1. On a computer with an Intel or AMD processor, open the [download link](/download). On Windows on Arm, open the [link for Windows on Arm](/download/windows-arm64).
2. Run the file you get.

A browser often can't tell the site which processor a Windows computer has, so the first link always gives you the Intel and AMD installer on Windows. You can also pick a file on the [releases page](https://github.com/ryan-stoffel/parallax/releases): under the newest nightly, take the one that ends in `-nightly-win-x64.exe` or, for Windows on Arm, `-nightly-win-arm64.exe`.

> [!NOTE]
> The Windows installer isn't signed, so Windows may warn you before it runs a downloaded copy.

## Linux

You need an x86_64 or arm64 processor.

### Install on Linux by command

```sh
curl -fsSL https://raw.githubusercontent.com/ryan-stoffel/parallax/develop/scripts/install.sh | sh
```

The script puts these in your home folder:

| What | Where |
| --- | --- |
| The app | `~/.local/share/parallax-nightly/Parallax.AppImage` |
| The `parallax-nightly` command | `~/.local/bin/parallax-nightly` |
| A launcher entry | `~/.local/share/applications` |
| Icons | `~/.local/share/icons` |

### Arch Linux

The AUR has the package `parallax-nightly-bin` for x86_64 and aarch64. Install it with an AUR helper, for example:

```sh
yay -S parallax-nightly-bin
```

It installs to `/opt/parallax-nightly`. The app doesn't update itself there. Update the package instead.

### Install on Linux by download

1. Open the [download link](/download). It gives you the newest nightly for your system. You can also get it from the [releases page](https://github.com/ryan-stoffel/parallax/releases): under the newest nightly, take the file that ends in `-nightly-linux-x86_64.AppImage` or `-nightly-linux-arm64.AppImage`.
2. Make it executable, then run it:

   ```sh
   chmod +x parallax-*.AppImage
   ./parallax-*.AppImage
   ```

The AppImage doesn't need `libfuse2`.

## Install the stable release

The stable release is a nightly that was chosen and published again. It's named Parallax, without (Nightly).

1. Open the [latest stable release](https://github.com/ryan-stoffel/parallax/releases/latest) on GitHub.
2. Take the file for your system, by the end of its name in the table.
3. Install it as in the download steps for your system above.

| System | The file ends in |
| --- | --- |
| macOS | `-mac-arm64.dmg` |
| Windows, Intel or AMD | `-win-x64.exe` |
| Windows on Arm | `-win-arm64.exe` |
| Linux, x86_64 | `-linux-x86_64.AppImage` |
| Linux, arm64 | `-linux-arm64.AppImage` |

It updates only to newer stable releases. On macOS and Linux, you can have both builds. On Windows, installing the stable release replaces the nightly, and the other way round. Your data stays.

> [!WARNING]
> Both builds use the same data folder. Once a nightly has changed the format of your data, an older stable build can't open it. `plxd` still starts, but without your threads. They aren't lost, and they're back once you install the nightly again. See [Threads don't load after an install](/docs/computers/updates#threads-dont-load-after-an-install). If you already use a nightly, wait for a stable release that is newer than it.

## Only the terminal version

To use the newest nightly in a terminal without the app, on macOS with Apple silicon or on Linux, run:

```sh
curl -fsSL https://raw.githubusercontent.com/ryan-stoffel/parallax/develop/scripts/install-tui.sh | sh
```

The script checks the download against its published SHA-256 checksum, puts `plxd` in `~/.parallax-plxd`, and links `~/.local/bin/parallax` to it. If something else named `parallax` is already there, it stops and leaves that alone.

Start it with `parallax`. To update, run the install command again. See [Install the parallax command](/docs/terminal/install).

If you installed the app, you don't need this. Turn on the command in **Settings > General > Terminal command** instead.

## Check a download

Each release has a `SHA256SUMS` file. Download it next to the installer and compare. On Linux:

```sh
sha256sum --check --ignore-missing SHA256SUMS
```

On macOS:

```sh
shasum -a 256 --check --ignore-missing SHA256SUMS
```

## If the install fails

| Problem | What to do |
| --- | --- |
| "Parallax needs a Mac with Apple silicon." | Intel Macs aren't supported. |
| "Quit Parallax, then run this again." | Quit the app, then run the command again. |
| `parallax-nightly: command not found` on Linux | Add `~/.local/bin` to your `PATH`, then open a new terminal. |
| A release has no file for your system | One build of that nightly failed. Use the nightly before it, or wait for the next one. |

Next, go through the [first launch](/docs/start/first-launch).
