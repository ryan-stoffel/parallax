---
title: Claude Code
description: Run Claude Code in Parallax with your Claude subscription or an Anthropic API key.
sources: [daemon/src/backend/claude.rs, daemon/src/backend/node_sdk.rs, daemon/src/providers.rs, daemon/src/remote_control.rs, daemon/src/backend/claude/remote.rs, apps/desktop/src/main/terminal.ts, apps/desktop/src/renderer/catalog.ts]
---

Parallax runs the `claude` program on your computer, through Anthropic's Agent SDK. Your Claude Code settings, rules, skills, hooks, and MCP servers work as they do in a terminal.

## Requirements

| Need | Notes |
| --- | --- |
| Claude Code | **Install** runs Anthropic's installer |
| Node.js 22.16 or newer | For the Agent SDK |
| npm | To install the SDK the first time |

**Install** runs one of these in a terminal:

```sh
curl -fsSL https://claude.ai/install.sh | bash
```

```powershell
irm https://claude.ai/install.ps1 | iex
```

`plxd` installs the SDK by itself, into the `tools` folder of its data folder (`~/.parallax/tools`), the first time it needs it. The provider's page shows that it's installing.

## Sign in

Choose **Sign in**. Parallax runs `claude auth login` in a terminal on that computer. If you already use Claude Code there, you're signed in.

Parallax ignores `ANTHROPIC_` variables from your shell, so a key you have set there doesn't change which account pays. To use a key, add it as described in [API keys](/docs/providers/api-keys), and read there first when it's billed.

## Models

The model menu shows what your account can use. Models can offer reasoning levels, a context window of 200K or 1M tokens, and **Fast mode**. See [Models](/docs/threads/models).

## Access levels

All five levels work. They're Claude Code's own permission modes.

| Level | Claude Code's mode |
| --- | --- |
| **Supervised** | `default` |
| **Auto-accept edits** | `acceptEdits` |
| **Auto** | `auto` |
| **Plan** | `plan` |
| **Full access** | `bypassPermissions` |

Rules in your own Claude Code settings still apply.

## Commands

Type `/` to see Claude Code's commands and your skills. `/compact` summarizes the conversation.

## Remote Control

Claude Code's Remote Control lets claude.ai drive a session on one of your computers. If you use it, Parallax shows those sessions as threads.

- `plxd` looks for them every three minutes, or every 30 minutes if you have none. It adds sessions that were active in the past seven days.
- In such a thread you can send text and text files, up to 100 KB of files in a message. Images don't work, and Stop and permission prompts stay in Claude.
- **Move it to Parallax Connect** turns it into a normal thread on the computer that runs it. See [Move a thread](/docs/threads/fork-and-move#claude-remote-control-sessions).
- A session you archive or delete in Parallax doesn't come back.

## Limits

When your subscription reaches a limit, the thread stops and shows when it resets. See [Usage limits](/docs/threads/usage-limits).

> [!WARNING]
> With an Anthropic key saved, the thread doesn't stop. It goes on with the key by itself, which is billed by use, and stays on it for later messages, also after the limit resets. See [Go back to your subscription](/docs/providers/api-keys#go-back-to-your-subscription).

## Problems

- **Node.js 22.16 or newer is required.** Install a newer Node.js on that computer, then choose **Refresh**.
- The SDK doesn't install. It needs npm and a connection to the npm registry.
- It says **Not authenticated** though `claude` works in your terminal. The provider has a home folder of its own. Clear the `CLAUDE_CONFIG_DIR` field, or sign in for that folder.
