---
title: Worktrees and branches
description: Where a thread's files live, how its branch is named, which branch it starts from, and when old worktrees are deleted.
sources: [daemon/src/worktree/mod.rs, daemon/src/agents/cleanup.rs, daemon/src/naming.rs, apps/desktop/src/renderer/settings/WorktreeSettings.tsx, apps/desktop/src/renderer/settings/ProjectSettings.tsx, apps/desktop/src/renderer/RefMenu.tsx]
---

A worktree is a second working folder of a git repository. It shares the repository's history but has its own files and its own branch. Parallax gives each new thread one by default, so several agents can work in one repository without getting in each other's way or in yours.

## Worktree or local checkout

You pick where a thread works under the message box on the New thread screen. **Settings > Worktrees > Workspace** sets what it starts on.

| Workspace | Good for | Keep in mind |
| --- | --- | --- |
| **New worktree** (default) | Running threads side by side, and work you want to review as a pull request | It holds only what's committed. Install packages with a [setup script](/docs/git/setup-scripts). |
| **Local checkout** | Tasks that need files git doesn't have, or that you want to see in your editor at once | The agent edits your own files, on the branch you have out. Parallax doesn't commit there by itself. |

Subagents of an [orchestrator](/docs/orchestrators/subagents) always get a worktree. Their orchestrator works in one too.

## What's in a new worktree

- Every file that's committed on the branch it starts from.
- Not your uncommitted changes.
- Not the files git ignores, such as `.env` or `node_modules`.

It's in Parallax's data folder, at `worktrees/<repository>-<code>/<thread id>`. The data folder is `.parallax` in your home folder unless you moved it. See [Data folder](/docs/computers/data-folder). Thread details can open the thread's folder in your editor, and copies its path with **Copy folder path**.

## Branch names

A thread's branch is `parallax/` followed by a few words from your first message, for example `parallax/fix-login-crash`. Shortly after the thread starts, a model writes its title and a better branch name, and Parallax renames the branch if it hasn't been pushed yet.

To change the first part, open **Settings > Worktrees** and edit **Branch prefix** under **Branches**:

- It can hold letters, digits, `.`, `_`, `-`, and `/`, up to 64 characters.
- It must end in `/` or `-`, such as `sam/` or `feat-`.
- If it's empty, the branch is named for the thread alone.

The setting belongs to each computer and applies to new threads.

## The branch it starts from

| Setting | Where | What it does |
| --- | --- | --- |
| **Start from** | **Settings > Worktrees** | **Default branch** takes the first of these that exists: `origin/develop`, `develop`, `origin/main`, `main`. With none of them, it takes the branch your checkout has out. **Current branch** always takes that one. |
| **Base branch** | **Settings > Projects**, for one repository | Starts from the branch you name there, as long as the repository has it. |
| The branch button | Under the message box of a new thread | Applies to that thread only. |

If your repository's default branch has another name, such as `master`, set **Base branch** in **Settings > Projects**.

> [!NOTE]
> A new thread starts from the branch as your computer last fetched it. Parallax doesn't fetch first. If your teammates merged something you need, run `git fetch` in the repository before you start.

## See and use the branch

**Thread details** shows the branch with its state, such as "Synced", "2 to push", or "3 uncommitted". The button next to it copies the name.

The branch is an ordinary one in your repository, so `git log parallax/fix-login-crash` or `git merge` work from your own checkout. Git doesn't let you check out a branch in two folders at once. To look at a thread's files, open its worktree, or push the branch and look at it on GitHub.

## Clean up worktrees

Worktrees take up disk space, mostly for packages and build output. Parallax looks for ones it can delete on its own. The rules are under **Cleanup** in **Settings > Worktrees**. They don't cover an orchestrator's [subagents](/docs/orchestrators/subagents#clean-up), whose worktrees stay until you delete the orchestrator.

| Setting | Default | What goes | What stays |
| --- | --- | --- | --- |
| **Delete worktrees with deleted threads** | On | When you delete a thread: its worktree and branch, uncommitted changes included | Nothing. Off, both stay on disk. |
| **Delete merged worktrees** | On | After a thread's pull request merges: its worktree and local branch | The thread and its transcript |
| **Delete inactive worktrees** | Off | The worktree of a thread with no activity for 1 to 90 days | The thread and the branch |
| **Delete archived worktrees** | Off | The worktree of a thread that was archived that long ago, or at the next cleanup | The thread and the branch |
| **Delete unchanged worktrees**, under **Advanced** | Off | A worktree with no commits beyond the default branch, once its thread was idle for an hour | The thread and the branch |

If a worktree is gone and you send its thread a message, Parallax makes the worktree again at the same place and carries on. It's a bare checkout:

- Files that were never committed don't come back. That includes installed packages and a copied `.env`.
- The [setup script](/docs/git/setup-scripts) doesn't run again. Run its command in the thread's terminal if the agent needs it.
- If the thread's branch is gone too, as after a merge, the new one starts from the remote's default branch.

### After a merge

When all of a thread's pull requests are merged or closed, and at least one is merged, Parallax archives the thread, unless you've sent it a message since the merge. This happens even with **Delete merged worktrees** off. Archiving closes the thread's terminals and browser tabs, so a dev server running there stops. Then the worktree goes, but only if everything in it is on GitHub: no uncommitted changes, and no commits that the merge or `origin` doesn't have.

Parallax checks for merges about once a minute, and right after you merge in the app. The other rules run about every 15 minutes.

### What's never deleted

The rules leave a worktree alone while its agent is working or waiting for you, or while another thread works in it. The rules for inactive, archived, and unchanged worktrees also leave one alone while its thread has a terminal open. An open terminal doesn't protect the worktree of a merged thread. The local checkout is never deleted.

**Keep worktrees with**, under **Advanced**, decides what else counts:

| Choice | A worktree stays if it has |
| --- | --- |
| **Any local files** | Any file that isn't committed, ignored ones included, except `node_modules` |
| **Uncommitted changes** (default) | Edits or new files that git doesn't ignore |
| **Edited tracked files** | Edits to files that git already tracks. New files go. |

> [!WARNING]
> With the default, files that git ignores go with the worktree, including a `.env` you wrote there by hand. Choose **Any local files** to keep them.

## Notes on how git runs

When Parallax itself runs git, your repository's hooks don't run, and commits aren't signed. When an agent or you run git in a terminal, hooks and signing work as you've set them up.

If a worktree was deleted by hand, Thread details says **Worktree no longer exists**. Send the thread a message to make it again.
