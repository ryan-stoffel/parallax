---
title: Several computers
description: Where an orchestrator and its subagents run, and how to use one on another computer.
sources: [apps/desktop/src/renderer/NewOrchestratorForm.tsx, daemon/src/mcp/thread.rs, daemon/src/linked.rs, daemon/src/context/you_sync.rs, daemon/src/agents/wake.rs]
---

An orchestrator lives on one computer: the one that holds its repository. It runs there, its subagents run there, and its worktrees, board, and memory are kept there. You can use it from any device connected to that computer.

## Create one on another computer

Pick a repository on that computer in the **Workspace** field when you [create the orchestrator](/docs/orchestrators/start#create-one). With more than one computer connected, the list shows each one's repositories.

It uses that computer's providers and accounts, so sign in to them there. See [Computers](/docs/computers).

This is how to keep work going while your laptop is closed: put the orchestrator on a computer that stays on. Your laptop only shows it.

## Work across two computers

A subagent can't run on a different computer from its orchestrator. An orchestrator can still hand a task to another computer you've allowed agents to work on, for example to test on Windows. That task is an ordinary thread on the other computer, not a subagent:

- It starts from the repository's default branch on GitHub or your other remote, not from the integration branch. The orchestrator must push anything it needs first.
- It uses that computer's accounts.
- It never lands. Its result is its last message and whatever it pushes.
- When it ends, it wakes the orchestrator, as a subagent does.

This is off until you turn it on for each computer. See [Agents across computers](/docs/automation/other-computers).

## If the computer sleeps or goes offline

Nothing in the orchestrator runs while its computer is asleep or off. The work isn't lost. After a sleep it goes on where it was. After the computer was off, Parallax picks it up as after a restart. See [Stop and recover](/docs/orchestrators/stop-and-recover#after-a-restart).

If only your own device goes offline, nothing changes for the orchestrator. It goes on, and you see what it did when you reconnect.
