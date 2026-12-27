---
title: Threads, groups, and memory
description: What agents can do with your other threads, the groups in the sidebar, computers, and saved notes.
sources: [daemon/src/mcp/thread.rs, daemon/src/linked.rs, daemon/src/mcp/delegation.rs, daemon/src/mcp/groups.rs, daemon/src/mcp/memory.rs, daemon/src/mcp/board.rs]
---

An agent can work with threads as you do. It can find an old conversation, start a second opinion, or tidy your sidebar.

## Ask for it

```text
Find the thread where we changed the date format, and tell me why.
```

```text
Put the three billing threads in a group called Billing.
```

```text
Have a second agent review this before you commit.
```

## Threads

| An agent can | Notes |
| --- | --- |
| List and search threads | All threads on that computer, not only its own. Search covers messages and answers, not commands |
| Read a thread | Its messages, answers, and a short form of its tool calls |
| Start a thread | See [Delegate work](/docs/automation/delegation) |
| Fork a thread | A copy of the conversation up to a turn that is finished |
| Message a thread | After its current turn, or into it. The message says which thread sent it |
| Wait for a thread | 5 minutes unless it asks for more, at most 30 |
| Stop a thread's turn | The other thread shows who stopped it |
| Rename, archive, or settle a thread | Settled means that nothing is left to do. The app has no button for it |

Agents can do most of this on your other computers too. See [Work across computers](/docs/automation/other-computers).

> [!NOTE]
> An agent can read every thread on its computer, also those of other repositories. If a conversation must stay apart, delete it or keep it on another computer.

## Groups

Agents can list, make, rename, move, and delete the thread groups in your sidebar, and put threads in them. Deleting a group keeps its threads. A thread that another thread started can't be in a group.

## Memory

Memory is a set of notes that later threads can start with, such as "Use pnpm, not npm".

| Who | What it can do |
| --- | --- |
| A thread in a repository | Read the repository's notes, and propose a new one |
| A thread that works for an orchestrator | Read the notes for you, the repository, and the orchestrator. Its proposals go to the orchestrator |
| An orchestrator | Read, write, and propose. You see what it wrote in your inbox |

The brief, an orchestrator's description of the work, is yours to write. These tools let an agent propose a change to it, but not make one. How to read, edit, and approve notes is in [Memory](/docs/orchestrators/memory). There you also see how to decide on a proposal from an ordinary thread, since the list of notes is part of an orchestrator's side panel.

This is separate from the memory a provider has itself, such as `CLAUDE.md` files.

## The board and shared files

An orchestrator keeps a board of its work, and it shares files such as `plan.md` with its threads. Ordinary threads have neither. See [Board and shared notes](/docs/orchestrators/board-and-context).

## Permission

With Claude Code and Codex, none of this asks you first. For other providers, see [What asks you first](/docs/agent-tools#what-asks-you-first).

The thread's [access level](/docs/threads/access) limits what an agent can do with a thread that has more freedom than its own:

| The agent wants to | On the same computer | On another computer |
| --- | --- | --- |
| Start a thread with more freedom | Refused | Refused |
| Fork a thread that has more freedom | Refused | Forking works only on the same computer |
| Send a message to a thread that has more freedom | Allowed. That thread acts on the message with its own access, and the message shows which thread sent it | Refused |
| Stop the running turn of a thread that has more freedom | Allowed. Messages that wait in that thread's queue are dropped | Allowed, with the same effect |
| Cancel a task it delegated, if you gave that task's thread more freedom since | Refused | Refused |
