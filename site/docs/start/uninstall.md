---
title: Uninstall Parallax
description: Remove the app, its background program, and its data from macOS, Windows, or Linux.
sources: [scripts/install.sh, scripts/install-tui.sh, apps/desktop/electron-builder.yml, apps/desktop/src/main/command.ts, daemon/src/paths.rs, daemon/src/service.rs, daemon/src/service/launchd.rs, daemon/src/service/systemd.rs, daemon/src/service/task_scheduler.rs, daemon/src/keystore.rs]
---

Removing the app leaves your threads and worktrees on disk, so you can install it again later and continue. To remove everything, follow all the steps.

> [!WARNING]
> The data folder can hold work that exists nowhere else: branches in worktrees you haven't merged, and repositories you made with **New repository** in `~/.parallax/projects`. Push or copy what you want to keep before you delete it.

## 1. Prepare in the app

1. If you published this computer with Parallax Connect, turn it off in **Settings > Parallax Connect**. This stops other devices from reaching this computer.
2. If you added the terminal command, choose **Remove** next to **Terminal command** in **Settings > General**.
3. If you saved API keys, remove them in **Settings > Providers**. This deletes them from the keychain.

## 2. Remove the background service

Parallax installs a login service for `plxd` when Parallax Connect is on, so the computer stays reachable. If you never turned it on, there may be none, and these commands do nothing.

On macOS, use the `plxd` inside the app:

```sh
"/Applications/Parallax (Nightly).app/Contents/Resources/plxd" service uninstall
```

On any system, a copy of `plxd` may be in `.parallax-plxd` in your home folder:

```sh
~/.parallax-plxd/plxd service uninstall
```

```powershell
& "$HOME\.parallax-plxd\plxd.exe" service uninstall
```

## 3. Remove the app

### macOS

Quit Parallax, then move it from Applications to the Trash.

### Windows

Quit Parallax. Open Windows Settings, then Apps, find Parallax (Nightly), and uninstall it.

### Linux

If you used the install script, quit Parallax and remove its files:

```sh
rm -r ~/.local/share/parallax-nightly
rm ~/.local/bin/parallax-nightly
```

Then delete the Parallax entry in `~/.local/share/applications` and its icons in `~/.local/share/icons`.

If you used the AUR package, run `pacman -R parallax-nightly-bin` as root.

### Terminal only

```sh
rm ~/.local/bin/parallax
```

## 4. Delete the data

This deletes every thread, worktree, log, and setting on this computer.

| What | macOS and Linux | Windows |
| --- | --- | --- |
| Data folder | `~/.parallax` | `%USERPROFILE%\.parallax` |
| Copy of `plxd` | `~/.parallax-plxd` | `%USERPROFILE%\.parallax-plxd` |

On macOS and Linux, computers that ran an early version may also have a link to the data folder at the old address: `~/Library/Application Support/parallax` on macOS, or `~/.local/share/parallax` on Linux.

Your repositories keep a record of worktrees that are gone, and any branches the threads made. To clean them up, run this in each repository:

```sh
git worktree prune
git branch --list 'parallax/*'
```

The second command lists the branches with the default prefix. Delete the ones you don't need.

## What stays

- The agents' own programs and sign-ins, such as Claude Code or Codex. Remove those the way their vendors describe.
- The GitHub CLI and its sign-in.
- Your Parallax account.
- `plxd` on your other computers. Remove it there the same way.
