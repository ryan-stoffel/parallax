---
title: Subagents and child threads
description: Follow the agents an agent starts, hand part of the work to another model, and stop them.
sources: [apps/desktop/src/renderer/Subagents.tsx, apps/desktop/src/renderer/ChildStrip.tsx, apps/desktop/src/renderer/Lineage.tsx, apps/desktop/src/renderer/Mention.tsx, daemon/src/mcp/thread.rs, daemon/src/agents/attached.rs, daemon/src/agents/actor.rs]
---

An agent can start other agents to do part of its work. There are two kinds, and Parallax shows both under the thread that started them.

| | Subagent | Child thread |
| --- | --- | --- |
| Started by | The provider's own feature, such as Claude Code's Agent tool | Parallax's tools, which every agent in a thread has |
| Runs on | The same provider | Any provider and model that's set up |
| You can write to it | No, it's read-only | Yes, it's a full thread |
| Folder | The provider decides, most often the same folder | The parent's folder or a worktree of its own |

You don't have to do anything for either. To get one, ask: "use a subagent to look through the logs", or "start a thread on Codex to review this".

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Watch subagents

The transcript shows subagents as a card: how many there are, how many work, and for how long. Open it for a row for each one with its task and last words. Choose a row to read that subagent's own transcript. **Open parent** goes back.

**Thread details > Lineage** lists the thread's subagents and child threads with their state. Finished ones move under **Previous agents**.

Child threads don't get rows of their own in the sidebar. When one needs you, its parent's row says so.

## Name a model

You can choose which model gets part of the work.

1. Type `@` and the model's name, such as `@GPT-6 Sol`.
2. Pick it under **Models**.
3. Say what it should do: "have `@GPT-6 Sol` review the migration, then fix what it finds".

The agent starts a child thread on that model with that part of the work, and brings the result back. The agent decides how to split the work, so check what it asked for in the child thread. This uses the plan of that model's account.

## Move between threads

| Shortcut | What it does |
| --- | --- |
| <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Up</kbd> | Opens the parent thread |
| <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Right</kbd> | Opens the next thread with the same parent |
| <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Left</kbd> | Opens the previous one |

In a child thread, a strip over the message box names its parent.

## Rules for child threads

- A child can't have more access than its parent.
- A child that works in its parent's folder edits the same files. Its changes are committed on the parent's branch.
- When a child finishes, its parent hears about it and goes on.
- Stopping a parent stops the children it started. Stopping a child leaves the parent running.
- At most eight threads that share another thread's folder run at once on a computer.
- After 100 turns in a row that were started this way, with no message from you, these updates pause. Your next message lets them through.

For work that needs many agents over a long time, use an [orchestrator](/docs/orchestrators). For threads that hand work to other threads, see [Delegation](/docs/automation/delegation).
