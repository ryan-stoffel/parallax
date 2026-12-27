---
title: The data folder
description: Where Parallax keeps threads, worktrees, settings and logs on each system, and how to move, back up or delete them.
sources: [daemon/src/paths.rs, apps/desktop/src/main/plxd.ts, apps/desktop/src/main/storage.ts, apps/desktop/src/renderer/settings/StorageSettings.tsx, daemon/src/secrets.rs]
---

Everything Parallax keeps on a computer is in one folder in your home folder. Nothing in it is synced to other computers.

| System | Folder |
| --- | --- |
| macOS, Linux | `~/.parallax` |
| Windows | `%USERPROFILE%\.parallax` |

Stable and nightly versions of the app share it.

Settings > Storage shows how much space the threads, worktrees, logs and app data take, and opens each folder.

## What's inside

| Path | What it holds |
| --- | --- |
| `plxd.sqlite3`, and the `-wal` and `-shm` files beside it | Your threads, their history, projects, and this computer's settings and access lists |
| `worktrees/` | The [worktrees](/docs/git) threads work in, with any uncommitted changes |
| `logs/` | `plxd.log`. See [Logs](/docs/help/logs) |
| `desktop/` | The app's own data: its settings, window state and browser data |
| `uploads/` | Files you attached to messages |
| `context/` | Notes shared by the threads of a project |
| `integration/`, `coordinators/` | Working copies that projects and orchestrators use |
| `tools/` | Tools Parallax installs for itself, such as GitHub's `gh` and a headless browser |
| `ci-logs/` | Cached logs of failed checks |
| `secrets/` | Secrets you gave a thread as a file. Each is deleted after 24 hours |
| `tmp/` | Files for runs in progress |
| `plxd.lock`, `plxd.sock` | Show that `plxd` is running, and where the app reaches it. Windows uses a named pipe instead of `plxd.sock` |

Some folders appear only once something needs them.

Two things live outside it: the copy of `plxd` that a login service or an SSH install runs, in `~/.parallax-plxd`, and the temporary files of sandboxed workers, in a folder in `/tmp` whose name starts with `parallax-`.

> [!WARNING]
> Don't open the data folder to other people or copy it to a shared place. It holds your conversations and the keys that identify this computer.

## Older installs

Early versions kept the folder elsewhere:

| System | Older folder |
| --- | --- |
| macOS | `~/Library/Application Support/parallax` |
| Linux | `$XDG_DATA_HOME/parallax`, or `~/.local/share/parallax` |
| Windows | `%LOCALAPPDATA%\parallax` |

On macOS and Linux, `plxd` moves it to `~/.parallax` when it starts, and leaves a link in the old place so existing paths still work. On Windows, a computer with only the older folder keeps using it.

## Use another folder

Set `PLXD_DATA_DIR` to an absolute path before you start the app. `plxd` commands also take `--data-dir`. The app doesn't move what's already there.

The [login service](/docs/computers/keep-running) serves only the default folder.

## Back it up

1. Quit Parallax and stop `plxd`, so the database isn't being written. With a login service, run `~/.parallax-plxd/plxd service uninstall`.
2. Copy the folder.

Uncommitted work in `worktrees/` is only in this folder. A worktree refers to its repository by its full path, so a copy on another computer isn't a way to move threads. [Move the threads](/docs/computers/across-computers#move-a-thread-to-another-computer) instead.

## Free up space

- Settings > Storage clears the app's cache, and deletes archived threads.
- Settings > Worktrees decides when unused worktrees go. See [Settings](/docs/settings).

## Delete everything

Uninstalling the app leaves this folder. To delete your threads, worktrees, history and settings for good, quit Parallax, stop `plxd`, and delete the folder. There's no way back.
