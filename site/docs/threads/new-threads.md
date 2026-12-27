---
title: New threads
description: Start a thread, and choose its computer, its folder, and the branch it starts from.
sources: [apps/desktop/src/renderer/NewThread.tsx, apps/desktop/src/renderer/NewThreadPicker.tsx, apps/desktop/src/renderer/RunTargetMenu.tsx, apps/desktop/src/renderer/RefMenu.tsx, daemon/src/worktree/mod.rs]
---

The New thread screen starts an agent on a task. It has a message box, and under it the computer, the folder, and the branch the thread will use.

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Start a thread

1. Press <kbd>Mod</kbd>+<kbd>N</kbd>. A picker lists your repositories, then your orchestrator threads.
2. Pick a repository. Type to filter the list, or press <kbd>Mod</kbd>+<kbd>1</kbd> to <kbd>Mod</kbd>+<kbd>9</kbd> to pick a row.
3. Check the computer, the workspace, and the branch under the box.
4. Pick a model, its reasoning, and an access level.
5. Write your message and press <kbd>Enter</kbd>.

<kbd>Mod</kbd>+<kbd>Enter</kbd> starts the thread in the background and keeps you on New thread, so you can write the next one.

In the picker, <kbd>Tab</kbd> switches between starting a thread and starting an [orchestrator](/docs/orchestrators).

A message you don't send is kept under **Drafts** in the sidebar until you quit the app.

## Without a repository

Press <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd>, or pick **No repo**. The thread gets a git repository of its own that starts empty. The agent can still run commands and reach other files on the computer, within its access level.

## Which computer

The menu under the box lists your computers under **Runs on**, each with whether it's connected.

- If a computer doesn't have the repository, picking it clones the repository there. You can write your message while it clones.
- With the Load Balancer on, Parallax picks the computer. Pick one yourself to override it, or choose **Let the Load Balancer choose** to give the choice back. See [Let Parallax pick the computer](/docs/computers/across-computers#let-parallax-pick-the-computer).

## Where it works

| Workspace | What happens |
| --- | --- |
| **New worktree** | The default. Parallax makes a new folder and branch, so your checkout stays as it is. |
| **Local checkout** | The agent works in your repository's folder, on the branch you have out. |

Use a worktree when you run more than one thread in a repository, or want to keep working yourself. Use the local checkout when the task needs files that git doesn't have, or when you want to see changes in your own editor at once. Two threads in one checkout edit the same files.

**Settings > Worktrees > Workspace** sets the default. **Settings > Projects** can set another default for one repository.

A worktree is a second working folder of the same git repository, with its own branch. It holds committed files only: not your uncommitted changes, and not files git ignores, such as `.env` or `node_modules`. Where worktrees are kept, how branches are named, and when old ones are deleted is in [Worktrees and branches](/docs/git/worktrees).

### The branch it starts from

The branch button names the branch the worktree starts from. Until you pick one, a new worktree starts from the first of these that the repository has:

1. The repository's own **Base branch**, if you set one in **Settings > Projects**
2. `origin/develop`
3. `develop`
4. `origin/main`
5. `main`
6. The branch your checkout has out

If **Settings > Worktrees > Start from** is **Current branch**, a worktree starts from your checkout's branch instead of steps 2 to 5.

Choose the button to search every ref. In a local checkout, picking a branch checks it out when the thread starts. Git refuses if that would overwrite your changes.

## Setup scripts

A setup script runs in each new worktree, for example to install packages or copy an environment file. You add it to a repository in **Settings > Projects**. See [Setup scripts](/docs/git/setup-scripts).

## Problems

- **Worktree no longer exists.** Something removed the folder. Send a message and Parallax makes it again.
- The agent can't find a dependency or an environment file. Git doesn't have it, so the worktree doesn't. Add a [setup script](/docs/git/setup-scripts).
- **No computer can take this thread. Pick one.** The Load Balancer found none that is connected, set up, and allowed.
