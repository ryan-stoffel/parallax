---
title: Checkpoints and undo
description: See what each turn changed, and undo turns in a Claude Code or Codex thread, with or without the files.
sources: [daemon/src/checkpoints.rs, apps/desktop/src/renderer/ChangesPanel.tsx, apps/desktop/src/renderer/ChangesDiff.tsx, apps/desktop/src/renderer/TurnChanges.tsx, daemon/src/backend/mod.rs]
---

Parallax saves a checkpoint of the thread's folder when a turn ends, also when you stopped the turn. With checkpoints you can see what one turn changed. In a Claude Code or Codex thread you can also undo changes: go back to before a turn, with or without its files.

A turn that failed gets its checkpoint later, right before the next turn starts. Edits you make in between count as part of the failed turn.

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Review changes

Open the side panel with <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>B</kbd> and choose **Diff**. Or choose **Open diff** under a reply to go to that turn's changes.

The **Show** menu picks what the diff covers:

| Choice | What it shows |
| --- | --- |
| **All turns** | Everything the thread changed since it started |
| Turn 1, Turn 2, and so on | What that turn changed |
| **Changes** | The thread's branch against the commit it started from |
| **Uncommitted** | Changes that aren't committed yet |
| A commit | What that commit changed |

Diffs ignore changes in white space, and a diff over 10 MiB is cut.

## Go back to before a turn

1. In **Diff**, pick the turn in the **Show** menu.
2. Choose **Edit from here**.
3. Choose one:

| Choice | Conversation | Files |
| --- | --- | --- |
| **Revert files too** | Goes back to before the turn | Go back to how they were before the turn |
| **Revert and keep changes** | Goes back to before the turn | Stay as they are |

The turn's message returns to the message box, so you can change it and send it again. The turns after it are gone from the agent's memory and from the thread.

> [!WARNING]
> **Revert files too** makes the thread's worktree look as it did before the turn. It undoes later edits, yours too, and deletes files that were made since, by you or the agent. You can't undo this in Parallax. Copy or commit what you want to keep first. Files that git ignores stay as they are.

## Limits

| Situation | What works |
| --- | --- |
| Claude Code and Codex threads | You can go back |
| Cursor, OpenCode, and ACP agent threads | You can't go back. The provider can't undo part of a conversation. Start a new thread or [fork](/docs/threads/fork-and-move) this one. |
| A **Local checkout** thread, or a worktree that other threads work in | Only **Revert and keep changes** |
| The agent is working | Stop it first |
| A Claude Code turn from before the thread changed providers | You can't go back that far |
| The start of a fork | You can't go back past the fork's own first turn in Claude Code |
| A turn that a steered message joined | Go back to before the whole turn, or after it |

Reverting files doesn't undo what else a command did, such as a push, a database change, or a deployed release.

## Where checkpoints are

A checkpoint is a git ref in your repository, `refs/parallax/checkpoints/<thread>/<turn>`. Saving one doesn't touch your branches, your staged changes, or your history. `git push` doesn't send them. Deleting the thread deletes its checkpoints.

Files that git ignores aren't in a checkpoint.
