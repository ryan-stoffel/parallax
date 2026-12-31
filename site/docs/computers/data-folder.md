---
title: The data folder
description: Where Parallax keeps threads, worktrees, settings and logs on each system, and how to move, back up or delete them.
sources: [daemon/src/paths.rs, daemon/src/threads.rs, daemon/src/projects.rs, apps/desktop/src/main/repos.ts, apps/desktop/src/main/plxd.ts, apps/desktop/src/main/storage.ts, apps/desktop/src/renderer/settings/StorageSettings.tsx, daemon/src/secrets.rs]
---

Parallax keeps almost everything on a computer in one folder in your home folder, including some repositories and files that are your own work. Nothing in it is synced to other computers.

| System | Folder |
| --- | --- |
| macOS, Linux | `~/.parallax` |
| Windows | `%USERPROFILE%\.parallax` |

Stable and nightly versions of the app share it. An older version can't open threads that a newer one has saved, so don't go [from a nightly back to an older stable release](/docs/computers/updates#threads-dont-load-after-an-install).

**Settings > Storage** shows how much space the threads, worktrees, logs and app data take, and opens each folder.

## What's inside

| Path | What it holds |
| --- | --- |
| `plxd.sqlite3`, and the `-wal` and `-shm` files beside it | Your threads, their history, projects, and this computer's settings and access lists |
| `projects/` | Repositories you made with **New repository**. They're yours, and may exist nowhere else |
| `worktrees/` | The [worktrees](/docs/git) threads work in, with any uncommitted changes |
| `providers.json` | Your provider settings, with the value of each variable that has **Secret** off, as plain text |
| `cursor-sdk/` | Cursor's sign-in, and its agents' data |
| `scratch/` | The files of threads that have no repository, one folder for each thread. This is the only copy |
| `spaces/` | The repository that Parallax makes for each project, in a folder named after the project's id. Its threads' commits are in the hidden `.git` folder in there |
| `logs/` | `plxd.log`, and in `connect/`, this computer's tries at reaching your others. See [Logs](/docs/help/logs) |
| `desktop/` | The app's own data: its settings, window state and browser data |
| `uploads/` | Files you attached to messages |
| `context/` | Notes shared by the threads of a project |
| `integration/`, `coordinators/` | Working copies that orchestrators use |
| `tools/` | Tools Parallax installs for itself, such as GitHub's `gh` and a headless browser |
| `ci-logs/` | Cached logs of failed checks |
| `secrets/` | Secrets you gave a thread as a file. Each is deleted after 24 hours |
| `tmp/` | Files for runs in progress |
| `remote-key`, `remote-device-key`, `relay-push-key`, `remote-hosts/` | The keys that identify this computer to your devices, and its sign-ins to your other computers |
| `plxd.lock`, `plxd.sock` | Show that `plxd` is running, and where the app reaches it. Windows uses a named pipe instead of `plxd.sock` |

Some of these appear only once something needs them, and you may see others that hold copies or temporary files.

These live outside it: API keys and saved secrets, in the [system's keychain](/docs/security/secrets#where-credentials-are-kept), the copy of `plxd` that a login service or an SSH install runs, in `~/.parallax-plxd`, and temporary files of running agents, in a folder in `/tmp` whose name starts with `parallax-`.

> [!WARNING]
> Don't open the data folder to other people or copy it to a shared place. It holds your conversations, the keys that identify this computer, and provider keys and sign-ins.

## Older installs

Early versions kept the folder elsewhere:

| System | Older folder |
| --- | --- |
| macOS | `~/Library/Application Support/parallax` |
| Linux | `$XDG_DATA_HOME/parallax`, or `~/.local/share/parallax` |
| Windows | `%LOCALAPPDATA%\parallax` |

On macOS and Linux, `plxd` moves it to `~/.parallax` when it starts, and leaves a link in the old place so existing paths still work. On Windows, a computer with only the older folder keeps using it.

## Use another folder

Set `PLXD_DATA_DIR` to an absolute path, [stop `plxd`](/docs/computers/keep-running#stop-plxd), and start the app. `plxd` commands also take `--data-dir`. Nothing that's already in `~/.parallax` moves.

Only what `plxd` keeps goes in the new folder. Two folders stay in `~/.parallax`:

- `desktop/`, with the installed app's own data and its connection log.
- `projects/`, with the repositories you make with **New repository**.

The [login service](/docs/computers/keep-running) serves only the default folder.

## Back it up

1. Wait until no agent is working.
2. Quit Parallax and [stop `plxd`](/docs/computers/keep-running#stop-plxd), so nothing writes to the database. Quitting the app alone leaves `plxd` running.
3. Copy the folder. If you use `PLXD_DATA_DIR`, copy that folder and `~/.parallax`.
4. If you removed a login service to stop `plxd`, [set it up again](/docs/computers/keep-running#set-it-up). Otherwise open Parallax, which starts `plxd`.

A copy doesn't include what's in the keychain. A worktree refers to its repository by its full path, so a copy on another computer isn't a way to move threads. [Move the threads](/docs/computers/across-computers#move-a-thread-to-another-computer) instead.

## Free up space

- In **Settings > Storage**, you can clear the app's cache and delete a computer's archived threads.
- **Settings > Worktrees** decides when unused worktrees go. See [Settings](/docs/settings).

> [!WARNING]
> Deleting a thread also deletes its worktree and branch, with changes you didn't commit, unless you turned that off in **Settings > Worktrees**. The same setting, **Delete worktrees with deleted threads**, decides about the files of a thread without a repository. This can't be undone.

## Delete everything

Uninstalling the app leaves this folder. Delete it only when you want nothing back.

> [!WARNING]
> This folder holds your own work, not only Parallax's data. Before you delete it, move your repositories out of `projects/`, commit your work in `worktrees/`, and copy the folders you want from `scratch/` and `spaces/` whole. They may exist nowhere else, and a deleted folder can't be brought back.

1. In each worktree under `worktrees/` with work you want, commit it. The commits are kept in the repository the worktree belongs to. For a thread in a project, that repository is in `spaces/`, and for one without a repository, it's in `scratch/`. So the next step matters for those too. If a repository has a remote, you can also push the branch.
2. Copy each folder you want from `scratch/` and `spaces/` whole, with its hidden `.git` folder. A project's commits can be there on branches, even when the folder looks empty. In the copy, `git branch` lists them.
3. Move the repositories in `~/.parallax/projects` to another folder. They're there also when you use `PLXD_DATA_DIR`.
4. If the computer is on your account, [remove it](/docs/computers/connect#remove-a-computer). Otherwise it stays listed as offline and counts as one of your 10 computers.
5. Remove your API keys in **Settings > Providers**, and your saved secrets in **Settings > Secrets**. This takes them out of the keychain.
6. Quit Parallax, and [stop `plxd`](/docs/computers/keep-running#stop-plxd). If there's a login service, this step removes it.
7. Delete the folder.

These stay behind:

| What | How to remove it |
| --- | --- |
| The login service, if you didn't remove it. It starts `plxd` again, which makes a new, empty folder | [Remove it](/docs/computers/keep-running#remove-it) |
| `~/.parallax-plxd`, the copy of `plxd` that the login service runs | Delete the folder, after the login service |
| Keychain entries you didn't remove, named `io.github.ryan-stoffel.parallax` | Delete them in Keychain Access on macOS, or in your keyring's own program on Linux |
| This computer's entry on your account, if you skipped step 4 | [Remove it](/docs/computers/connect#remove-a-computer) from another computer |
| In your repositories, branches that threads made, and records of worktrees that are gone | `git worktree prune` clears the records. Delete the branches you don't need |
| What `plx connect` changed, such as a firewall rule on Windows | [Undo it](/docs/computers/connect#what-the-command-changes) |

[Uninstall Parallax](/docs/start/uninstall) covers the app itself.
