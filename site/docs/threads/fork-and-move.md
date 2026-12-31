---
title: Fork, hand off, and move
description: Branch a conversation, continue it on another provider, or move a thread to another computer.
sources: [apps/desktop/src/renderer/Fork.tsx, apps/desktop/src/renderer/MoveThread.tsx, daemon/src/agents/handoff.rs, daemon/src/agents/mod.rs, apps/desktop/src/renderer/ShareWithGuest.tsx, apps/desktop/src/renderer/MoveRemoteControl.tsx]
---

A thread doesn't have to stay where it started. You can fork it to try something else, change its provider, or move it to another computer.

## Fork a thread

A fork is a new thread that starts with a copy of this one's conversation. The original stays as it is. Fork to compare two approaches or two models from the same point.

1. Hover over a message and choose **Fork from here**. To fork at the latest turn, choose **Fork…** in the thread's menu in the sidebar.
2. Choose **Keep** to stay on the same model, or pick another model, of any provider.

The fork opens. It waits for your first message, and no agent runs until you send one. The history it copied is shown muted.

### What a fork starts with

| The original works in | The fork gets |
| --- | --- |
| A worktree | A new worktree, from the original's latest commit |
| The local checkout | The same checkout |
| No repository | An empty repository's copy of its own, from the original's latest commit |

`plxd` commits a thread's changes when a turn ends, so the latest commit has them. Files that git ignores aren't in it.

How much the agent remembers depends on where and how you fork:

| Fork | What the agent knows |
| --- | --- |
| The latest turn of a Claude Code or Codex thread, on the same provider and account | Everything, with the steps it took |
| Anything else: an earlier turn, another provider, or a thread of another provider | What was said, as text, without the steps, cut to about 64 KiB |

You can't fork a turn that's still running.

## Hand off to another provider

To go on with another provider in the same thread, pick one of its models and send a message. Its agent gets the conversation as text, as in the second row above, and works in the same folder. See [Models](/docs/threads/models#change-the-model-in-a-thread).

You can switch back later. Going back to an earlier turn doesn't work across a switch.

## Move a thread to another computer

Moving continues a thread on another of your computers, for example from a laptop to a machine that stays on.

Before you start:

- Both computers are connected, and run a version that can move threads.
- The agent isn't working.
- The thread's repository has a remote named `origin` that the other computer can reach. A thread without a repository can move too.

Then:

1. In the sidebar, open the thread's menu and choose **Move to another computer…**.
2. Choose **Move here** beside the computer.
3. If that computer doesn't have the repository, choose **Clone and move**.

Parallax makes a worktree there with the thread's commits, staged and unstaged changes, deletions, and new files, and copies the conversation. Nothing is pushed to `origin`. The thread here is archived, not deleted, once the other computer has everything. On the other computer, a new session starts with your next message and gets the conversation as text.

The window lists the new files that git doesn't track yet, so check there for one that shouldn't go. Files that git ignores, such as `.env`, stay on the first computer. Git LFS files arrive as pointers: run `git lfs pull` in the thread's folder there. If the repository uses another Git filter, such as nbstripout or git-crypt, commit the files it changes before you move the thread. They go through the other computer's own filters when they arrive.

| Message | What to do |
| --- | --- |
| The thread is still running, or has a background task | Wait for it to finish, or stop it |
| The thread changed while it was moving | It's still here. Try again to move it with the change |
| The thread's work is too large | A move carries up to 64 MiB of packed changes. Commit and push them, or add what doesn't belong to `.gitignore` |
| The other computer has a copy of this thread that was changed there | Both copies are kept. The message says which folder the other one is in |
| The branch on the other computer has commits this thread doesn't | Merge or rebase onto them here, or rename the branch |
| The folder is in the middle of a merge or rebase, or has conflicts | Finish or abort it |
| It has no origin to move through | Add a remote named `origin` that both computers can reach |
| **It has uncommitted changes. Commit or discard them, then move it.** | One of the computers has an older version, which moves only pushed commits. Update Parallax there, or commit in **Thread details** |

A message can also name a file a move can't bring, such as one in another repository inside the folder, and says what to do about it. A move that's refused changes nothing on either computer.

## Claude Remote Control sessions

Claude Code sessions that you started elsewhere with Remote Control can show up as threads. Their agent runs on another computer, so they have fewer controls. The first time you send a message, Parallax asks what to do:

| Choice | What it means |
| --- | --- |
| **Move it to Parallax Connect** | Parallax finds the computer that runs the session and continues it there as a normal thread, in the same folder |
| **Keep it on Remote Control** | Your messages go through claude.ai. You can send text and text files only. Stop and permission prompts stay in Claude. |

See [Claude Code](/docs/providers/claude-code#remote-control).

## Share a thread with a guest

**Share with guest…** in a thread's menu makes a link that shows one thread in one browser for 24 hours. The guest sees the whole transcript, including everything the agent read or printed. Read the thread for passwords and private data before you share it. **Stop sharing** ends the link sooner. See [Phone and browser](/docs/phone-and-browser).
