---
title: How threads work
description: What a thread is, what it keeps, how a turn runs, and what happens when you archive or delete one.
sources: [daemon/src/agents/actor.rs, daemon/src/agents/cleanup.rs, daemon/src/naming.rs, daemon/src/worktree/mod.rs, apps/desktop/src/renderer/AgentChat.tsx, apps/desktop/src/renderer/ThreadDetails.tsx, apps/desktop/src/renderer/ThreadBar.tsx]
---

A thread is one agent working on one task. It runs on one computer and in one folder, and keeps its conversation, its changes, and its pull requests together. Start a new thread for each task, so each one has its own branch and its own context.

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## What a thread has

| Part | What it is |
| --- | --- |
| Computer | The computer whose `plxd` runs the agent. The thread stays on it unless you [move it](/docs/threads/fork-and-move#move-a-thread-to-another-computer). |
| Provider and model | The agent and the model that answer. You can change both between messages. |
| Folder | A worktree of the thread's own, your repository's checkout, or an empty folder when the thread has no repository. See [New threads](/docs/threads/new-threads). |
| Access level | What the agent may do without asking you. See [Access levels](/docs/threads/access). |
| Transcript | Your messages, the agent's replies, and each step it took. |
| Checkpoints | A copy of the folder after each turn. See [Checkpoints and undo](/docs/threads/checkpoints). |
| Pull requests | The pull requests it opened or that were linked to it. See [Git and pull requests](/docs/git). |

The agent runs in `plxd`, not in the window. It keeps working when you close the window or lose the connection to its computer, as long as that computer stays on.

## A turn

A turn is one message from you and everything the agent does to answer it.

1. You send a message. `plxd` hands it to the provider's own program in the thread's folder.
2. The transcript shows the agent's work: commands it ran, files it read and edited, and what it says along the way. **Working for** counts the time under your message.
3. When the turn ends, the steps fold into one line that says how long it worked. Choose the line to open them.
4. If files changed, a card under the last reply lists them with added and removed lines. Choose a file or **Open diff** to see the changes.
5. `plxd` commits what the agent left uncommitted, on the thread's own branch. The commit message starts with `parallax:`. In a **Local checkout** thread it never commits for you.

After a turn the agent's program stays loaded for up to 30 minutes, so your next message starts fast. A computer keeps at most five idle programs loaded and closes the least recently used one after that. A closed program costs nothing but a slower start: the next message picks the conversation up again.

## Read the transcript

- The transcript follows new output while you're at its end. Scroll up and it stays put. **Scroll to end** takes you back.
- Bars along the left edge stand for your messages. Hover over one to see the message and the start of the reply. Choose it to jump there.
- Choose a step to see a command's input and output.
- Select text in a reply and choose **Cite** to quote it in your next message, with a comment if you want one.
- Press <kbd>Mod</kbd>+<kbd>F</kbd> to [find text in the thread](/docs/threads/search#find-in-a-thread).
- Hover over a message for its copy button and **Fork from here**.

**Settings > Appearance > Tool calls** sets how much of the agent's work shows. **Settings > Threads > Response streaming** sets when a reply's text appears.

## The bar under the message box

In a repository thread, the bar under the message box shows the computer, whether the thread is in a **Worktree** or the **Local checkout**, its branch, and its pull requests. With no pull request yet, it shows **Create PR** once the thread has a commit.

## Thread details

The **Thread details** button in the top bar opens cards about the thread. They sit beside the conversation, or float over it when the window is too narrow.

| Card | What it shows |
| --- | --- |
| Workspace | The computer and folder, **Open in** for your editor and terminal, the repository's saved actions, and its Project |
| Git | The branch, the changes, and **Commit**, **Push**, and **Create PR** |
| **Pull requests** | The thread's linked pull requests |
| **Context** | How full the model's context is, and what the thread has used |
| **Lineage** | The threads and subagents it started, and the thread it came from |

Choose a card's heading to fold it, or drag the heading to move the card. The **Customize Thread details** button, or a right-click on the cards, hides and shows single rows. **Reset to default** undoes your changes. Each thread remembers whether its details are open.

### Saved actions

An action is a command you save for a repository, such as its test suite. It shows as a button under **Repository actions** in **Thread details** and runs in the thread's folder. See [Repository actions](/docs/git/actions).

## Titles and branch names

A new thread starts at once. Its branch is named after the first words of your message, and the sidebar shows the message itself. In the background, a small model then writes a title and a better branch name.

- The model reads your first message, at most about 8,000 bytes of it, and has 60 seconds. If it fails, the thread keeps its first name.
- The call runs on your own provider sign-in. **Settings > Threads > Naming model** picks the model. Only Claude Code and Codex models can name threads.
- The model doesn't replace a title you wrote. To write one, choose **Rename** in the thread's menu.
- A branch is renamed only while it has no upstream, so never after a push.

## Archive

Archiving takes a thread out of your list and keeps everything it has. Press <kbd>E</kbd> on its row, or choose **Archive** in its menu. To bring it back, choose **Unarchive**, or send it a message.

Parallax archives a thread for you when:

- its linked pull requests are all merged or closed, at least one was merged, and you haven't written to it since the merge;
- it finished longer ago than **Archive finished threads after** allows. This is off until you [turn it on](/docs/threads/sidebar#archive-finished-threads).

## Delete

**Delete** removes the thread, its transcript, and its checkpoints. What happens to its files depends on where it worked:

| It worked in | What goes |
| --- | --- |
| A worktree | The worktree and its branch, with changes that aren't committed or pushed. If **Delete worktrees with deleted threads** is off in **Settings > Worktrees**, both stay. |
| Your local checkout | Nothing in your folder |
| No repository | All of the thread's files. If that setting is off, they stay in `scratch/` in the [data folder](/docs/start#where-parallax-keeps-things). |

> [!WARNING]
> You can choose **Undo** for about five seconds. After that, deleting can't be undone. Push, merge, or copy work you want to keep first.
