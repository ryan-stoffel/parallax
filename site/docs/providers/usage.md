---
title: Usage and cost
description: See what your agents used, what it would cost at API prices, and how much of your plans is left.
sources: [apps/desktop/src/renderer/UsagePage.tsx, apps/desktop/src/renderer/usageStats.ts, daemon/src/methods/usage.rs, daemon/src/methods/usage/ccusage.rs, daemon/src/methods/usage/cursor.rs, daemon/src/backend/limits.rs]
---

The **Usage** page adds up what you used on all your connected computers. Open it with <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>U</kbd>, where <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux, or from the command menu.

## Views

| View | What it shows |
| --- | --- |
| **Cost** | What the tokens cost at API prices, by provider and model |
| **Tokens** | Processed tokens, cached and uncached input, cache writes, and output |
| **Limits** | How much is left in each limit of your subscriptions, and when it resets |

**Cost** and **Tokens** cover **Today**, **7 days**, **30 days**, or **90 days**, and compare with the period before. **Breakdown** lists the numbers by model or by day.

> [!NOTE]
> With a subscription you don't pay these costs. They show what the same work would cost with an API key. Work that ran on an API key is billed, also in a Claude Code thread that [moved to a key](/docs/providers/api-keys#a-fallback-for-claude-code) at a limit.

## Where the numbers come from

| Provider | Source |
| --- | --- |
| Claude Code and Codex | Their own logs on each computer, read with a tool named `ccusage`. If you haven't installed it, `plxd` runs `npx -y ccusage@20`, which needs Node.js. |
| Cursor | Cursor's website, with the sign-in of the Cursor desktop app on that computer |

This counts everything you did with those programs on the computer, also outside Parallax. Other providers aren't on the page.

**Limits** asks Claude Code and Codex directly.

## Usage of one thread

- The ring in the message box shows the thread's context, tokens, and cost where the provider reports them. See [The composer](/docs/threads/composer#context-and-usage).
- **Settings > Providers** shows what a Claude Code or Codex provider used today or this week in Parallax.

## Problems

- No Claude Code or Codex numbers. The computer has no Node.js, or the first download of `ccusage` took longer than a minute. Refresh to try again.
- Cursor is missing. The Cursor desktop app isn't installed or signed in on that computer.
- A computer is missing. It isn't connected, or its `plxd` is too old.
