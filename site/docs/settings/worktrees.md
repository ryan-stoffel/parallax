---
title: Worktrees
description: Where threads work, how their branches are named, and when Parallax deletes old worktrees.
sources: [apps/desktop/src/renderer/settings/WorktreeSettings.tsx, apps/desktop/src/renderer/prefs.ts, daemon/src/agents/cleanup.rs]
---

A worktree is a second folder of a Git repository with its own branch. Parallax gives each new thread one, so threads don't get in each other's way. See [Worktrees and branches](/docs/git/worktrees).

Open **Settings > Worktrees**.

## New worktrees

| Setting | Default | What it does |
| --- | --- | --- |
| **Workspace** | **New worktree** | Where a new thread works. **Local checkout** uses the repository's own folder. |
| **Start from** | **Default branch** | The branch a new worktree starts from. **Current branch** uses what the repository's folder has checked out. |

You can change both for one thread in the message box, and for one repository in [Projects](/docs/settings/projects).

## Branches

**Branch prefix** goes before the name of each new branch. The default is `parallax/`. It can have up to 64 letters, digits, and the characters `.`, `_`, `-`, and `/`, and has to end with `/` or `-`. It can also be empty.

## Cleanup

Worktrees take up disk space, so Parallax can delete them. These settings are kept on each computer.

| Setting | Default | What it does |
| --- | --- | --- |
| **Delete worktrees with deleted threads** | On | Deleting a thread deletes its worktree and branch, with uncommitted changes, or all its files if it has no repository. Off, they stay on disk. |
| **Delete merged worktrees** | On | When a thread's pull requests are merged, its worktree and local branch go. The merge also archives the thread. |
| **Delete inactive worktrees** | **Off** | A worktree goes when its thread had no activity for 1, 3, 7, 14, 30, 60, or 90 days |
| **Delete archived worktrees** | **Off** | The same for the time a thread has been archived. **At the next cleanup** doesn't wait at all. |

Under **Advanced**:

| Setting | Default | What it does |
| --- | --- | --- |
| **Delete unchanged worktrees** | Off | A worktree without commits of its own goes once its thread has been idle for an hour |
| **Keep worktrees with** | **Uncommitted changes** | Which local files protect a worktree. See the next table. |

| **Keep worktrees with** | A worktree stays if it has |
| --- | --- |
| **Uncommitted changes** | Edits or new files that Git doesn't ignore |
| **Any local files** | Any of those, or ignored files such as `.env`. Files in `node_modules` don't count. |
| **Edited tracked files** | Edits to files Git already tracks. New files don't count. |

> [!WARNING]
> With the default, an ignored file such as `.env` is deleted with its worktree. Choose **Any local files** if you keep something there that you can't make again.

A worktree is never deleted by these rules while its thread works or waits for you, or while another thread works in the same worktree. The merged rule also keeps it if it has commits that aren't in the merged pull request or on the remote.

The rules for inactive, archived, and unchanged worktrees keep the branch and the thread. When you send a message to such a thread, its worktree comes back from the branch. Parallax checks for merged ones every minute, and for the other rules every 15 minutes.

A merged pull request also archives its thread, whatever you set here, unless you wrote in it after the merge. See [The sidebar](/docs/threads/sidebar).
