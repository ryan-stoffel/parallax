---
title: Orchestrators
description: What an orchestrator thread is, how it differs from a thread, and when to use one.
sources: [daemon/src/agents/orchestrator.md, daemon/src/agents/orchestrator.rs, daemon/src/methods/orchestrator.rs, apps/desktop/src/renderer/OrchestratorChat.tsx, apps/desktop/src/renderer/OrchestratorHome.tsx]
---

An orchestrator is a chat that doesn't write code itself. You tell it what you want, it splits the work into tasks, and it starts a separate thread for each one. It reads what those threads did, asks them for fixes, and collects the finished work on one branch.

The threads it starts are called its **subagents**, or its children. Each has its own worktree (a separate checkout of your repository) and its own branch, so several can work at the same time without touching each other's files or yours.

## When to use one

| Use a [thread](/docs/threads) when | Use an orchestrator when |
| --- | --- |
| You have one change to make and want to follow it closely | You have several changes, or one that splits into parts |
| You want to steer the agent edit by edit | You'd rather describe outcomes and read results |
| The work must happen in your own checkout | Each piece can happen in its own worktree |
| You need to be finished in one sitting | The work goes on for days, and the plan and decisions must outlast one session |

An orchestrator uses more of your plan than a thread doing the same small task, because it reads and reviews as well as the agents that do the work. For one small fix, start a thread.

An ordinary thread can also start other threads, without being an orchestrator. See [Delegation between threads](/docs/automation/delegation).

## What an orchestrator does

1. It reads your message, your repository's instructions for agents (such as `AGENTS.md` or `CLAUDE.md`), its shared notes, and the code the work touches.
2. It starts one subagent per task, in the same turn, without waiting for you to say go. Each gets a written spec, because a subagent can't see your chat.
3. It ends its turn. When a subagent finishes, fails, or asks a question, Parallax wakes the orchestrator with a message.
4. It reads the subagent's report and its diff. If something is wrong, it sends the subagent a message with what to fix.
5. When a review passes, it queues the work to land on its [integration branch](/docs/orchestrators/landing).
6. It keeps a [board](/docs/orchestrators/board-and-context) with what's under way, what's next, and what's at risk, and tells you what changed.

It asks you first when your request is ambiguous, when a choice changes what users see, or before a new dependency or a breaking change. For anything else it picks a default and says which one.

It's told to open or merge a pull request only when you ask. This and the points above are instructions that the model follows, not limits that Parallax enforces.

## What it can't do

- It's told not to edit files, not even for a one-line fix. Every change should be a subagent's.
- It works in a checkout of its own, at the tip of its integration branch. It doesn't see changes you haven't committed.
- It has one repository. For work across two repositories, use two orchestrators.
- Its subagents run on the same computer as the orchestrator. Work it sends to another computer runs there as an ordinary thread and doesn't land on the integration branch. See [Several computers](/docs/orchestrators/computers).

## The parts of an orchestrator

| Part | What it is |
| --- | --- |
| Chat | Where you give it work and read its reports |
| **Orchestrator** tab | Its threads, grouped by what needs you, with the plan. See [The Orchestrator tab](/docs/orchestrators/inbox) |
| **Knowledge** tab | The brief, memory, and documents its agents share. See [Memory](/docs/orchestrators/memory) |
| **Agents** view | Every subagent, and a box to start one by hand. See [Subagents](/docs/orchestrators/subagents) |
| Integration branch | Where finished work lands. See [Landing work](/docs/orchestrators/landing) |
| Settings | Permissions, autonomy, checks, and limits. See [Settings and limits](/docs/orchestrators/settings) |

## Names you may have seen before

Older versions used other names for the same things. An orchestrator was called a Project, with a coordinator inside it. What's now called a [Project](/docs/orchestrators/projects), a set of threads that share instructions and files, was called a Space.
