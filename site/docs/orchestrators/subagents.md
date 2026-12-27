---
title: Subagents
description: How an orchestrator splits work, where its subagents run, and how to watch, message, or start one yourself.
sources: [daemon/src/agents/orchestrator.md, daemon/src/agents/mod.rs, daemon/src/agents/wake.rs, daemon/src/agents/placement.rs, daemon/src/mcp/thread.rs, apps/desktop/src/renderer/OrchestratorAgents.tsx]
---

A subagent is a thread the orchestrator starts to do one task. It has its own chat, worktree, branch, and model, and it reports to the orchestrator instead of to you. You can open it, read everything it did, and send it messages at any time.

## How work is split

The orchestrator follows these rules when it plans:

- One task per subagent, about the size of one pull request that's easy to review.
- Tasks that run at the same time don't edit the same files. Overlapping work goes to one subagent.
- Work that needs another subagent's changes waits until those changes have landed.
- Independent tasks start in the same turn.

These are instructions to a model, not limits Parallax enforces. If it splits work badly, tell it so, and tell it to remember if it should always do otherwise.

## What a subagent starts with

- A written spec: the goal, the files to start from, the conventions that apply, what's out of scope, and which checks to run before it finishes. The first line is short, because Parallax uses it as the commit subject.
- The orchestrator's [brief](/docs/orchestrators/memory#the-brief) and an index of its [memory](/docs/orchestrators/memory).
- A new worktree, on a new branch, cut from the latest commit on the [integration branch](/docs/orchestrators/landing).

It doesn't see your chat with the orchestrator, the other subagents, or changes you haven't committed. If your repository needs dependencies installed in a new worktree, add a [setup script](/docs/git/setup-scripts). It doesn't run for a subagent that first has to wait for a free slot or a usage limit, so tell the orchestrator to put the install step in each task too.

Only the orchestrator and you start subagents. If a subagent starts a thread, that's an ordinary thread. It isn't part of the orchestrator, it doesn't land, and it has no repository unless the subagent names one.

A subagent always runs in the orchestrator's [permission mode](/docs/orchestrators/permissions), whatever the orchestrator asks for.

## What happens when one finishes

1. Parallax commits what the subagent changed, on its own branch.
2. It wakes the orchestrator with a message that says which subagent ended and quotes the end of its report.
3. The orchestrator reads the thread and its diff, and either asks for a fix or queues it to [land](/docs/orchestrators/landing).

Parallax gathers events for two seconds before it wakes the orchestrator, so several subagents that finish together arrive as one message.

> [!NOTE]
> An orchestrator can be woken 100 times in a row without a message from you. After that its wake-ups pause, and the inbox says "Wake-ups paused. Your next message to the orchestrator lets them through." This stops a loop from using up your plan overnight.

## Watch them

The **Agents** view in the side panel lists every subagent, with those that need you first, then those working, then done and failed ones. Each row says who started it: **by orchestrator** or **by you**. Click one to open its chat in place of the orchestrator's. The side panel stays on the orchestrator.

The [Orchestrator tab](/docs/orchestrators/inbox) shows the same threads, grouped by what they need from you.

## Message one directly

Open the subagent and write to it, as in any thread. It resumes in its worktree. Its orchestrator is told when it ends again.

Use this for a detail you want to settle yourself. For anything that changes the plan, tell the orchestrator instead, because it won't have read what you told the subagent.

## Start one yourself

1. Open the **Agents** view.
2. Type the task in the box and press <kbd>Enter</kbd>. <kbd>Shift</kbd>+<kbd>Enter</kbd> adds a line.

It starts in the orchestrator, on the computer's default provider for threads, in a new worktree. Parallax tells the orchestrator that you started it.

## How many run at once

**Children at once** in the orchestrator's settings sets how many subagents run at the same time. It's 10 by default and takes 1 to 100. One over the limit is created, and waits with the reason "Waiting for a free slot". It starts by itself when another ends.

Each running subagent is a full agent process with its own worktree, so the useful number depends on your computer's memory, your disk, and your plan's limits.

A subagent also waits when its provider's usage limit is reached. See [When a limit is reached](/docs/orchestrators/models-and-accounts#when-a-limit-is-reached).

## Clean up

A subagent's worktree and branch stay after it finishes, so you can go back to it. They're removed with the orchestrator when you [delete it](/docs/orchestrators/stop-and-recover#delete-an-orchestrator), and not before. The [cleanup rules](/docs/git/worktrees#clean-up-worktrees) in **Settings > Worktrees** don't apply to subagents, so an orchestrator that runs for months can use a lot of disk space.
