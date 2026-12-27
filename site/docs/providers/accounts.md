---
title: Several accounts
description: Use two accounts of the same provider side by side, and what to watch out for.
sources: [daemon/src/providers.rs, apps/desktop/src/renderer/SeveralAccounts.tsx, apps/desktop/src/renderer/AddProviderDialog.tsx, apps/desktop/src/renderer/ModelMenu.tsx, daemon/src/agents/placement.rs]
---

You can add the same provider more than once, for example with a work and a private account. Each one is a provider of its own with its own sign-in.

> [!WARNING]
> Vendors can flag or block accounts that one app switches between. Parallax warns when you add a second account of Claude Code, Codex, Cursor, Grok Build, or Antigravity. If you have many accounts, a [hub](/docs/providers/hubs) is the way Parallax supports.

## Add a second account

1. In **Settings > Providers**, choose **Add provider** and pick the same card again.
2. Read the warning, then give it another name, such as "Work".
3. Give it a home folder of its own, which holds its sign-in and settings:

| Provider | Field | Example |
| --- | --- | --- |
| Claude Code | `CLAUDE_CONFIG_DIR` | `~/.claude-work` |
| Codex | `CODEX_HOME` | `~/.codex-work` |
| OpenCode | `OPENCODE_CONFIG_DIR` | `~/.opencode-work` |
| Hermes Agent | `HERMES_HOME` | `~/.hermes-work` |
| Antigravity | `GEMINI_HOME` | `~/.gemini-work` |

4. Finish, then sign in on its page.

Parallax makes the folder. Settings, rules, and skills in your first folder don't apply to the second one.

## Pick an account

The model menu shows an **Account** switch above the models of a provider with several accounts. The choice goes with your message.

When you change the account in a thread, a new session starts there with the conversation as text, because a session belongs to one account.

## What Parallax does by itself

- A normal thread never changes its account by itself.
- An [orchestrator](/docs/orchestrators/models-and-accounts) can place its agents on another account of the same provider when the first one is at its limit.
