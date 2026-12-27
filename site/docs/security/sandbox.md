---
title: Sandboxes and access levels
description: What limits an agent on your computer, what doesn't, and how to choose an access level.
sources: [daemon/src/agents/mod.rs, daemon/src/agents/actor.rs, daemon/src/backend/claude.rs, daemon/src/backend/sandbox.rs, daemon/src/backend/codex/app_server.rs, daemon/src/backend/acp.rs, daemon/src/delegation.rs, apps/desktop/src/renderer/catalog.ts]
---

An agent runs as your user on your computer. Two things limit it: the access level you choose, which decides what it asks about, and any sandbox its provider has.

> [!WARNING]
> Parallax doesn't put a sandbox of its own around an agent. A command that you or the access level allows can read and change what you can, inside the repository or out of it. A [worktree](/docs/git) keeps an agent's edits apart from yours. It isn't a wall.

## Access levels

The levels go from the most supervised to the least:

| Level | What the agent does without asking |
| --- | --- |
| **Supervised** | Only what the provider holds to be safe, such as commands that only read |
| **Auto-accept edits** | Edits files, and does what the provider holds to be safe. Codex can also run commands inside its own sandbox. This is where a new thread starts |
| **Auto** | What the provider judges to be routine. The provider blocks or asks about the rest |
| **Full access** | Everything |

There's also **Plan**, where the agent is meant to write a plan and not edit files. [Access levels](/docs/threads/access) covers how to pick one, and which providers have which.

In a terminal, the levels have the names in [Choose the provider, model and mode](/docs/terminal/using#choose-the-provider-model-and-mode).

## What each provider adds

| Provider | What limits it |
| --- | --- |
| Claude Code | Its own permission modes and your own Claude Code settings. No sandbox from Parallax |
| Codex | Codex's own `workspace-write` sandbox, at every level but **Full access** |
| Cursor | Cursor's own modes. It can't ask you, so it has no **Supervised** |
| Others | Parallax answers the requests the agent makes, by the level you chose |

Parallax can only answer what an agent asks. If an agent's own configuration allows everything, it never asks, and the level doesn't hold it back.

## Agents that start agents

An agent can start others. It can't give one a level that needs less approval than its own. The agents of an [orchestrator](/docs/orchestrators/permissions) all run at the orchestrator's level.

## Older Claude Code threads

A Claude Code thread started before Parallax could show approval requests still runs in a sandbox, at every level but **Full access**. It can write only in its worktree and a temporary folder, and can't read places such as `~/.ssh`. This needs macOS or Linux. Threads you start now don't use it.

## Keep risk down

- Use **Supervised** or **Auto-accept edits** for work you haven't tried an agent on.
- Keep **Full access** for repositories and computers you could restore.
- Give an agent a password through [a secret](/docs/security/secrets), not in a message.
- For real isolation, run `plxd` in a virtual machine or on a separate computer, and [connect to it](/docs/computers).
- Text an agent reads, such as a web page or an issue, can try to steer it. A lower level gives you the chance to say no.
