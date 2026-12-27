---
title: Commit and push
description: What Parallax commits for you, and how to commit, push, and read a branch's state from the app.
sources: [daemon/src/agents/actor.rs, daemon/src/worktree/folder.rs, daemon/src/worktree/mod.rs, apps/desktop/src/renderer/GitMenu.tsx, apps/desktop/src/renderer/ThreadBar.tsx]
---

A thread's changes end up as commits on its branch. In a worktree, Parallax makes those commits for you. You can also commit and push yourself, from **Thread details**.

## Automatic commits

When an agent in a [worktree](/docs/git/worktrees) stops and no message is waiting for it, Parallax commits whatever the agent left uncommitted. The commit is on the thread's branch and isn't pushed.

- Its message is `parallax:` and the first line of the agent's last reply, cut to 72 characters.
- Its author is the name and email that git has for that repository. If none is set, the turn ends with an error, and you need to set `user.name` and `user.email`.
- It includes new files, but not files that git ignores.
- An agent can also commit by itself with its own messages. Then there may be nothing left for Parallax to commit.

Parallax never commits by itself in the **Local checkout**, nor in an orchestrator's own worktree.

## The git card

Open **Thread details** to see the thread's branch, its state, its changes, and one button for the most useful next step.

| State | Meaning |
| --- | --- |
| **Synced** | Nothing to commit or push |
| "3 uncommitted" | Files that changed since the last commit |
| "2 to push" | Commits that aren't on the remote yet |
| **Not pushed** | The branch isn't on the remote |
| **No origin** | The repository has no remote named `origin` |
| **Detached HEAD** | No branch is checked out |

The **Changes** row opens the diff. The button is **Commit** when there's something to commit, **Push** when there's something to push, and **Create PR** otherwise. The menu beside it, **Git actions**, always has all three.

### Commit

1. Choose **Commit**.
2. Edit the message. It starts as the thread's title.
3. Choose **Commit** in the dialog.

This stages every change in the thread's folder, new files included, and commits it. You can't pick single files. To commit part of the changes, use a terminal or ask the agent.

### Push

**Push** sends the branch to `origin` and sets it to follow the branch there. Git runs on the thread's computer with that computer's keys or sign-in. Parallax never force-pushes from these buttons. If the remote has commits you don't have, git refuses the push, and you can ask the agent to rebase or merge.

### Create PR

This pushes the branch and opens a pull request. See [Pull requests](/docs/git/pull-requests).

## When a button is off

| Reason shown | What to do |
| --- | --- |
| **Wait for the turn to end** | The agent is working. Wait, or stop it. |
| **No changes** | There's nothing to commit. |
| **Nothing to push** | The remote has all commits. |
| **No origin remote** | Add one with `git remote add origin <address>`. |
| **Check out a branch** | The checkout has a detached HEAD. Check out a branch there. |
| **No commits yet** | The branch has no commit to open a pull request for. |
| **A pull request is already open** | Open it from the list below. |

## Hooks and signing

Your commit and push hooks don't run for the automatic commits or for these buttons, and the commits aren't signed. If your repository depends on a hook, such as a formatter, tell the agent to run it, or commit in a terminal. A branch rule on GitHub that requires signed commits will refuse these commits.
