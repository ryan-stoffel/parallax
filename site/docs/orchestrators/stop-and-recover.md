---
title: Stop and recover
description: Stop an orchestrator or a subagent, start a fresh session, recover after a restart, and delete an orchestrator.
sources: [daemon/src/dispatcher/dispatch.rs, daemon/src/agents/wake.rs, daemon/src/agents/packet.rs, daemon/src/agents/mod.rs, daemon/src/agents/orchestrator.rs, daemon/src/dispatcher.rs, apps/desktop/src/renderer/Sidebar.tsx]
---

An orchestrator keeps its state in Parallax, not in the agent's session. The board, memory, threads, questions, and landing queue all survive a stop, a restart, or a new session.

## Stop

**Stop** in the orchestrator's chat ends its current turn. It doesn't stop its subagents. They keep working, and their results wait: after you stop an orchestrator, its wake-ups pause until you send it a message.

| To stop | Do this |
| --- | --- |
| The orchestrator's current turn | Stop it in its chat |
| One subagent | Open it and stop it there |
| Everything | Stop the orchestrator, then stop each subagent that's working. The **Agents** view lists them |
| Everything, including new work | Ask the orchestrator to stop its subagents and not start new ones |

An ordinary thread that started other threads is different: stopping it stops them too. See [Delegation between threads](/docs/automation/delegation#stop-a-thread-and-its-tasks).

## Continue

Send the orchestrator a message. It gets everything that happened while it was paused, then your message.

## Start a fresh session

A long chat fills the model's context, and the provider then summarizes it, which can lose detail. A fresh session replaces the agent's session and keeps the chat.

Choose **Fresh session** in the orchestrator's menu. Its next message starts a new session, which gets a summary of up to 24 KiB made from Parallax's own records:

- the brief and the memory index
- the board
- the orchestrator's own checkpoint note, if it wrote one
- open threads, open questions, and the landing queue
- your newest messages, up to ten, as many as fit

The chat shows "New session, picked up from the orchestrator's state". Earlier messages stay readable, and the orchestrator can search them.

Parallax does the same by itself when the provider has lost the old session. After a provider summarizes a session, the next message carries the board and open threads again.

A fresh session is worth trying when the orchestrator forgets decisions, repeats finished work, or gets slow.

## After a restart

When Parallax or the computer restarts:

- The landing queue, the board, memory, and waiting subagents are where they were.
- Subagents that were cut off are marked as interrupted. The orchestrator is woken with a list of them, along with questions that are still open, and decides how to go on.
- A subagent waiting for a usage limit or a free slot starts when there's room.
- A pause stays in place until you write.

## Subagents that failed

Open a failed subagent to see the error. You can send it a message to go on in the same worktree, or tell the orchestrator what to do. Its commits stay on its branch either way.

## Delete an orchestrator

Choose **Delete…** in its menu and confirm.

| Deleted | Kept |
| --- | --- |
| The orchestrator's chat, and its subagents' chats | Your repository and your base branch |
| Its subagents' worktrees and branches, unless you keep them (see below) | The integration branch, with everything that landed |
| Its board, brief, and memory | Memory in the **Repo** and **You** scopes |
| | Pull requests and anything pushed |

Running agents are stopped first. If deleted threads' worktrees are set to stay on disk, the subagents' worktrees and branches stay too, and the confirmation says so. See [Worktrees and branches](/docs/git/worktrees).

> [!WARNING]
> This can't be undone. Work that never landed and was never pushed goes with the subagents' branches. To put an orchestrator away and keep everything, archive it instead.
