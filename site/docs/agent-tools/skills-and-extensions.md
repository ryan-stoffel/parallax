---
title: Skills, MCP servers, and extensions
description: How the skills, commands, plugins, and MCP servers of your provider work in Parallax, and where browser extensions apply.
sources: [daemon/src/backend/commands.rs, daemon/src/backend/mod.rs, daemon/src/backend/acp.rs, daemon/src/backend/codex.rs, apps/desktop/src/renderer/Composer.tsx, apps/desktop/src/renderer/Extensions.tsx]
---

Parallax has no store of skills or plugins for agents. It runs the program of your provider, such as Claude Code or Codex, and what you set up there keeps working in your threads.

## Skills and commands

A skill is a set of instructions that an agent loads when it needs them. You add skills to your provider, not to Parallax, for example in `~/.claude/skills` or in the repository's `.claude/skills` for Claude Code.

To use one, type `/` in the message box. **Commands and skills** lists what the provider reports for the thread's folder. Pick one and add the rest of your message. The agent can also load a skill by itself, and the conversation then says so.

| Provider | What the list has |
| --- | --- |
| Claude Code | Its commands, your skills, and those of your plugins. Prompts from MCP servers aren't in the list |
| Codex | `/compact`, `/goal`, and your skills. Codex's other commands belong to its own terminal screen and don't work here |
| Cursor and OpenCode | Nothing. Parallax doesn't read a list from them |
| Other agents | The commands and skills the agent reports |

The rest of the `/` menu is described in [Write to an agent](/docs/threads/composer).

If a skill is missing, check that it's on the computer the thread runs on. A thread on another computer uses that computer's skills, and a worktree has only what is committed to the repository.

## MCP servers

MCP servers give an agent more tools, such as access to a database. You add them in your provider's own settings or in the repository. Parallax loads them with the rest and adds one of its own, named `plxd`. Don't give another server that name.

An agent asks before it uses your MCP servers the way its program does. With full access, Parallax approves what OpenCode and agents connected over ACP ask. The tools of `plxd` run without asking on Claude Code and Codex. See [What asks you first](/docs/agent-tools#what-asks-you-first).

Parallax has no page to add, remove, or turn off MCP servers.

## Browser extensions

You can add Chrome extensions to the browser in the side panel, for your own tabs. See [Browser](/docs/threads/browser#extensions). Agents' tabs run in a separate browser without extensions.
