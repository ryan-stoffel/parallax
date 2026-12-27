---
title: Delegation between threads
description: How one thread hands work to others, where they work, and how the results come back.
sources: [daemon/src/mcp/delegation.rs, daemon/src/mcp/thread.rs, daemon/src/delegation.rs, daemon/src/dispatcher/dispatch.rs, daemon/src/agents/wake.rs, apps/desktop/src/renderer/Lineage.tsx]
---

An agent in an ordinary thread can start other threads and give them work. Use this for a second opinion from another model, a review of finished work, research that would fill the chat, or a few tasks at the same time.

For a larger job with many tasks, a plan, and a branch where everything comes together, use an [orchestrator](/docs/orchestrators) instead.

## Ask for it

Say what you want done and by whom:

```text
Have Codex review these changes, then fix what it finds.
```

```text
Start a thread in its own worktree that tries the same change with SQLite.
```

To name a model exactly, type `@` in the message box and pick it. An agent whose message names a model this way is told to give that model the work. You can name up to eight.

## The ways to hand off work

| | Works in | Tells the first thread when it ends | Use it for |
| --- | --- | --- | --- |
| A delegated task | The same worktree and branch as the thread that started it | Yes | Reviews, research, and small changes to the same work |
| A child thread | A new worktree and branch of its own | Yes, unless the agent chose otherwise | Separate work that shouldn't touch the same files |
| Separate threads | The same worktree and branch | No | Only when you ask for several threads that you'll run yourself. Up to 20 at once |

Many agents also have subagents of their own, such as Claude Code's. Those run inside the agent's session and aren't Parallax threads. The kinds in the table are real threads: you can open them, read them, and send them messages.

> [!NOTE]
> Threads that share a worktree see each other's changes at once, and can overwrite them. For two tasks that change the same files, ask for worktrees of their own.

## What a delegated thread gets

It gets only the task that the agent writes for it. It doesn't see the conversation, so a good task explains itself.

The provider, model, effort, and permissions are the same as the first thread's, unless the agent picks others. A delegated thread can't start with more freedom than the thread that started it. If the first thread asks before it runs commands, the delegated one does too, and you answer in that thread.

The agent can give it a role: implementation, research, review, design, test, or general.

## Follow the work

Threads that were started by another thread appear in the **Lineage** section of its details, with their state. Finished ones move to a group of previous agents. Click one to open it.

While the first thread waits, its turn is usually over. When a delegated thread ends, Parallax sends the first thread a message with the last part of the answer, and it goes on by itself. Results that arrive within two seconds of each other come as one message. The agent can also wait inside its turn, for 10 minutes by default and at most an hour. If the time runs out, the task goes on, and its end wakes the thread as usual.

## Get more of the context back

A result is the delegated thread's last answer. To bring more of its conversation back, ask the agent to merge the thread back. Everything that was said there, without the tool calls, goes along with the first thread's next message. This also works for a thread that you forked. See [Threads](/docs/threads).

## Stop a thread and its tasks

**Stop** on an ordinary thread also stops the threads it started, and the threads those started. Their results no longer wake the first thread, and its queued messages wait until you resume them.

To stop only one task, open that thread and stop it there, or tell the agent to cancel it. If you gave the task's thread more freedom than the first thread has, the agent can't cancel the task. It can still stop the turn that's running there. That also drops the messages that wait in that thread's queue, and leaves that thread's own tasks running. To stop those too, stop the thread yourself.

An orchestrator is different: stopping it stops only its own turn. See [Stop and recover](/docs/orchestrators/stop-and-recover).

## Limits

| Limit | Value |
| --- | --- |
| Threads that run at the same time in shared worktrees, on one computer | 8. Another one can't start until one ends, and the agent is told so |
| Threads created in one request | 20 |
| Length of a task | 64 KiB |
| Wake-ups in a row without a message from you | 100, then they pause until you write |

In an orchestrator, neither the orchestrator nor its subagents can start a thread in their own worktree. The orchestrator starts [subagents](/docs/orchestrators/subagents) instead, each with a worktree of its own. A subagent can start an ordinary thread, which isn't part of the orchestrator and doesn't land. It has no repository unless the subagent names one.

A thread can only delegate while its agent is working on a turn.
