---
title: Permissions
description: What an orchestrator and its subagents may do without asking, and how to give them full access.
sources: [daemon/src/agents/mod.rs, daemon/src/methods/orchestrator.rs, daemon/src/agents/orchestrator.rs, apps/desktop/src/renderer/NewOrchestratorForm.tsx, apps/desktop/src/renderer/Sidebar.tsx, apps/desktop/src/renderer/settings/OrchestratorSettings.tsx]
---

An orchestrator has one permission mode, and every agent in it runs in that mode: the orchestrator itself and all its subagents. You set it for the orchestrator, not for each agent, so its composer has no **Access** menu.

Permissions are about what an agent may *do*. Who answers a subagent's *questions* is a separate setting. See [Questions and autonomy](/docs/orchestrators/questions).

## The two modes

| Mode | What agents do | When it fits |
| --- | --- | --- |
| Auto | They work by themselves and ask you before risky commands. The provider decides what counts as risky | You want to see risky steps first, and can answer during the day |
| Full access | They run commands and edit files without asking | Work that should continue while you're away, in a repository and on a computer you're comfortable with |

What each provider does in these modes is on [Permission modes](/docs/threads/access).

New orchestrators start with full access, unless you turn it off in the form or in **Settings > Orchestrators > New orchestrators**.

> [!WARNING]
> Full access is not limited to the worktree. An agent with full access can run any command your user account can: read files elsewhere, push, or delete. A worktree keeps agents out of each other's way. It isn't a sandbox.

## Give an orchestrator full access

1. Open the orchestrator's menu in the sidebar and choose **Full access…**, or open **Settings > Orchestrators**, choose it, and click **Give full access** under **General**.
2. Confirm.

New agents in the orchestrator then run without asking. Agents already running keep asking until they next start.

This can't be turned back. To work without full access again, create a new orchestrator with **Full access** off.

You need full access to run agents that have no Auto mode. See [Which providers can run in an orchestrator](/docs/orchestrators/models-and-accounts#which-providers-can-run-in-an-orchestrator).

## When an agent asks

In Auto, a request waits for you wherever you are in the orchestrator:

- In the subagent's own chat.
- In the **Orchestrator** tab, under **Needs you**, with the command it wants to run.
- In the orchestrator's chat, where requests from its other agents also show.

Parallax gives the orchestrator no tool to approve a request for a subagent. The agent waits until you answer.

## What the orchestrator itself may do

The orchestrator is told never to change files, and runs in a separate checkout that's reset each time it starts. Nothing it writes there is kept. It does run commands, such as `git log` and `git diff`, and in full access Parallax doesn't stop it from running others.

With Claude Code and Codex, Parallax's own tools, such as starting a subagent or updating the board, don't ask for permission. For other providers, see [What asks you first](/docs/agent-tools#what-asks-you-first).
