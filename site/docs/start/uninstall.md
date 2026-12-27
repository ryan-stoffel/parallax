---
title: Uninstall Parallax
description: Remove the app, its background program, and its data from macOS, Windows, or Linux, without losing work you want to keep.
sources: [scripts/install.sh, scripts/install-tui.sh, scripts/ci/package-app, apps/desktop/electron-builder.yml, apps/desktop/src/main/command.ts, apps/desktop/src/main/hosts.ts, daemon/src/paths.rs, daemon/src/threads.rs, daemon/src/projects.rs, daemon/src/keystore.rs]
---

Removing the app leaves your threads and files on disk, so you can install Parallax again later and continue. For that, do steps 1 to 3 and stop there. Step 4 deletes your data for good.

> [!WARNING]
> Quitting or removing the app doesn't stop the agents. They run in `plxd`, a separate program, and go on using your plan until you stop it. Do step 2 before you remove or delete anything.

## 1. Prepare in the app

Some things can only be undone while Parallax still runs. Skip the ones you never set up. If you plan to install Parallax again, do only the first.

1. Wait until no agent is working on this computer, or stop the threads that are.
2. If this computer is on your Parallax account, [remove it from the account](/docs/computers/connect#remove-a-computer). Turning Parallax Connect off isn't enough: the computer stays listed, and **Network access** stays on.
3. Remove what Parallax keeps in your system's keychain: API keys, secret variables, and hubs in **Settings > Providers**, and saved secrets in **Settings > Secrets**.
4. If you added the terminal command, [check for a login service](/docs/computers/keep-running#is-it-set-up-already) before you remove the command. If there is a service and your home folder has no `.parallax-plxd` folder, run `parallax service uninstall` now, because step 2 would need the command. Then choose **Remove** next to **Terminal command** in **Settings > General**.

If you ran `plx connect` on this computer, it changed more than the app does. [What the command changes](/docs/computers/connect#what-the-command-changes) lists each change and how to undo it.

## 2. Stop plxd

1. Quit Parallax, and `parallax` in any terminal.
2. Follow [Stop plxd](/docs/computers/keep-running#stop-plxd) for your system. It covers computers with and without a login service.

## 3. Remove the app

There are two builds, and each has its own name. On macOS and Linux you may have both. On Windows, installing one replaces the other.

| | Nightly | Stable |
| --- | --- | --- |
| macOS | `/Applications/Parallax (Nightly).app` | `/Applications/Parallax.app` |
| Windows | Parallax (Nightly) | Parallax |

Both use the same data folder. If you keep one of them, stop after this step.

### macOS

Move the app from Applications to the Trash.

### Windows

Open Windows Settings, then Apps, find the app by its name, and uninstall it.

### Linux

If you used the install script, remove its files:

```sh
rm -r ~/.local/share/parallax-nightly
rm ~/.local/bin/parallax-nightly
```

Then delete the Parallax entry in `~/.local/share/applications` and its icons in `~/.local/share/icons`.

If you downloaded an AppImage, delete that file. If you used the AUR package, run `pacman -R parallax-nightly-bin` as root.

If you had added the terminal command, a copy of the app is still in `~/.local/share/parallax/app`. Delete that `app` folder.

### Terminal only

```sh
rm ~/.local/bin/parallax
```

The command is only a link. The program itself is in `~/.parallax-plxd`.

## 4. Delete the data

> [!WARNING]
> This can't be undone, and the data folder holds work that may exist nowhere else. Deleting it loses:
>
> - every conversation on this computer;
> - changes in worktrees that aren't committed, and files there that git ignores;
> - repositories you made with **New repository**, in `projects/`;
> - the files of threads without a repository, in `scratch/`;
> - the repository of each Project, in `spaces/`.

Commits that threads made in your other repositories stay, on their branches in those repositories.

[Delete everything](/docs/computers/data-folder#delete-everything) has the steps for saving what you want to keep, and says what to delete and what is left afterwards. You have already removed the computer from your account, removed the keys, and stopped `plxd`, so skip those steps there.

The folders in `scratch/` and `spaces/` are git repositories. Copy each one whole, with its hidden `.git` folder, or you lose its history and any work on other branches.

The folders to delete are:

| What | macOS and Linux | Windows |
| --- | --- | --- |
| Data folder | `~/.parallax` | `%USERPROFILE%\.parallax` |
| Copy of `plxd`, on some computers | `~/.parallax-plxd` | `%USERPROFILE%\.parallax-plxd` |

A computer that ran an early version may have [an older folder](/docs/computers/data-folder#older-installs) too.

In each of your repositories, you can then clear the records of worktrees that are gone, and list the branches that threads made with the default prefix:

```sh
git worktree prune
git branch --list 'parallax/*'
```

Check a branch before you delete it. It may hold work you never merged.

## What stays

- The agents' own programs and sign-ins, such as Claude Code or Codex. Remove those the way their vendors describe.
- The GitHub CLI, if you installed it yourself, and its sign-in.
- Branches that threads made in your repositories, and pull requests on GitHub.
- Your Parallax account. See [Delete your account](/docs/help/delete-account).
- `plxd` on your other computers. Remove it there the same way.
