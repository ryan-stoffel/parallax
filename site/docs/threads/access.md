---
title: Access levels
description: Set what an agent may do without asking, and see which levels each provider supports.
sources: [apps/desktop/src/renderer/catalog.ts, apps/desktop/src/renderer/Composer.tsx, daemon/src/backend/claude.rs, daemon/src/backend/codex/app_server.rs, daemon/src/backend/cursor_sdk.rs, daemon/src/backend/opencode.rs, daemon/src/backend/acp.rs]
---

The access level sets what an agent may do without asking you. It's the menu with the shield under the message box, and `/permissions` opens it. New threads start on **Auto-accept edits**.

## The levels

| Level | What the agent may do |
| --- | --- |
| **Supervised** | Asks you before commands and file changes. |
| **Auto-accept edits** | Accepts file edits, asks before other actions. This is the default. |
| **Auto** | The provider approves routine actions for you. It decides what is risky, and refuses that or asks you. |
| **Plan** | Explores and writes a plan without editing files. |
| **Full access** | Runs commands and edits files without asking. |

> [!WARNING]
> With **Full access**, an agent can run any command your user account can run, in or out of the thread's folder. Use it on work you could redo, in a worktree, and on a computer where that's acceptable.

A worktree keeps an agent's edits away from your checkout. It isn't a wall: a command the agent runs can still reach other files on the computer. See [Sandboxes and access levels](/docs/security/sandbox).

## What each provider supports

| Provider | Supervised | Auto-accept edits | Auto | Plan | Full access |
| --- | --- | --- | --- | --- | --- |
| Claude Code | Yes | Yes | Yes | Yes | Yes |
| Codex | Yes | Yes | Yes | No | Yes |
| Cursor | No | Yes | Yes | Yes | Yes |
| OpenCode | Yes | Yes | No | Yes | Yes |
| ACP agents | Yes | Yes | If the agent has such a mode | If the agent has such a mode | Yes |

OpenRouter and local models run on Claude Code, so they follow its row. Pi, Grok Build, Hermes Agent, Ollama Cloud, Antigravity, and OpenCode 2 are ACP agents.

### How the levels work in each

| Provider | What Parallax does |
| --- | --- |
| Claude Code | Uses Claude Code's own permission modes. |
| Codex | Uses Codex's approval policy and sandbox. All levels but **Full access** run in its `workspace-write` sandbox. **Auto** lets Codex's own reviewer approve. **Full access** turns the sandbox off. |
| Cursor | Uses Cursor's own modes. Cursor has no way to ask you, so there is no **Supervised**. |
| OpenCode | Answers OpenCode's permission requests by level, or passes them to you. |
| ACP agents | Answers the agent's permission requests by level, or passes them to you. **Auto-accept edits** allows edits, deletes, and moves. |

Parallax can only answer what an agent asks. If an ACP agent's own settings allow everything, it never asks, and **Supervised** doesn't limit it. Check the agent's own configuration.

## Change the level

- For one thread, pick another level under the message box. If the agent is working, the change applies to the running turn where the provider allows it, and otherwise from your next message.
- For new threads, set **Settings > Threads > Permissions**.
- For new threads in one repository, set **Permissions** in **Settings > Projects**.

An agent that starts another agent can't give it more access than it has itself.

## Plan mode

**Plan** is an older level that the menu hides. To show it, turn on **Settings > Threads > Legacy Plan mode**. Threads that already use it keep it. You can also ask an agent to write a plan first in any level.

## Orchestrators

An orchestrator has its own switch, **Full access**, which its agents inherit. It's on by default. Agents of a provider without **Auto** can work for an orchestrator only when it's on. See [Permissions of an orchestrator](/docs/orchestrators/permissions) and [which providers can run in one](/docs/orchestrators/models-and-accounts#which-providers-can-run-in-an-orchestrator).
