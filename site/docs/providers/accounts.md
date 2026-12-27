---
title: Several accounts
description: Use two accounts of the same provider side by side, and what to watch out for.
sources: [daemon/src/providers.rs, apps/desktop/src/renderer/SeveralAccounts.tsx, apps/desktop/src/renderer/AddProviderDialog.tsx, apps/desktop/src/renderer/ModelMenu.tsx, daemon/src/agents/placement.rs]
---

You can add the same provider more than once, for example with a work and a private account. Each one is a provider of its own with its own sign-in.

> [!WARNING]
> Several accounts of one vendor in one app aren't supported, and vendors can flag or block accounts used that way. Parallax warns when you add a second account of Claude Code, Codex, Cursor, Grok Build, or Antigravity. For many accounts, it suggests a [hub](/docs/providers/hubs).

## Add a second account

1. In **Settings > Providers**, choose **Add provider** and pick the same card again.
2. Read the warning, then give it another name, such as "Work".
3. Give it a home folder of its own, as below, so it has its own sign-in and settings.
4. Finish, then sign in on its page.

| Provider | Field | Example |
| --- | --- | --- |
| Claude Code | `CLAUDE_CONFIG_DIR` | `~/.claude-work` |
| Codex | `CODEX_HOME` | `~/.codex-work` |
| OpenCode | `OPENCODE_CONFIG_DIR` | `~/.opencode-work` |
| Hermes Agent | `HERMES_HOME` | `~/.hermes-work` |
| Antigravity | `GEMINI_HOME` | `~/.gemini-work` |

OpenCode has no such field in the add window. Add it first, then fill in the field under **Runtime** on its page.

These have no folder field:

| Provider | A second account |
| --- | --- |
| Cursor | Each Cursor provider keeps its own browser sign-in, so sign in on its page. Or give it a `CURSOR_API_KEY` variable. |
| Grok Build | Parallax doesn't separate its sign-ins. Both providers use the one that `grok` has on that computer. |

Parallax makes the home folder. Settings, rules, and skills in your first folder don't apply to the second one.

## Pick an account

The model menu shows an **Account** switch above the models of a provider with several accounts. The choice goes with your message.

When you change the account in a thread, a new session starts there with the conversation as text, because a session belongs to one account.

## What Parallax does by itself

- A Claude Code thread moves to an Anthropic API key if you saved one, when the subscription is signed out or at its limit. That costs money, and the thread stays on the key. See [API keys](/docs/providers/api-keys#a-fallback-for-claude-code).
- Apart from that, a thread you started stays on the account you picked.
- An [orchestrator](/docs/orchestrators/models-and-accounts) can place its agents on another account of the same provider when the first one is at its limit.
