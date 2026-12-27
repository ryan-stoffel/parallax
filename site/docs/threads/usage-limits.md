---
title: Usage limits and resuming
description: What happens when a plan's limit stops a thread, and how to have it continue by itself.
sources: [daemon/src/agents/resume.rs, daemon/src/store.rs, apps/desktop/src/renderer/settings/ThreadSettings.tsx, apps/desktop/src/renderer/alarms.ts]
---

Provider plans limit how much you can use in a period, such as five hours or a week. When you reach the limit, the provider refuses more work and the thread stops. Its conversation, files, and queue stay as they are.

> [!WARNING]
> A Claude Code thread doesn't stop if you saved an Anthropic API key on that computer. It goes on with the key by itself, which is billed by use, and stays on the key after the limit resets. See [API keys](/docs/providers/api-keys#a-fallback-for-claude-code).

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## When a limit stops a thread

The transcript says **Usage limit reached.** and when the limit resets, if the provider says so. The thread's row in the sidebar shows the time.

You can:

- wait, and send a message after the reset;
- let the thread resume by itself, as below;
- go on now with another provider. See [Fork, hand off, and move](/docs/threads/fork-and-move#hand-off-to-another-provider);
- switch to another account, if you [have one](/docs/providers/accounts).

## Resume by itself

Automatic resuming is off by default. Turn it on for one thread or for all of them:

| Where | What it covers |
| --- | --- |
| **Resume after usage limits** in a thread's menu | That thread |
| **Settings > Threads > Resume after a usage limit** | All threads on a computer. A thread's own choice wins. |

Threads in an orchestrator resume by themselves whatever that setting says, unless you turned it off in the thread's own menu.

A stopped thread then shows "Resumes at" and the time. When the limit resets, `plxd` waits up to a minute longer, and sends the agent a message to continue where it left off. If the provider doesn't say when the limit resets, as Cursor doesn't, `plxd` tries again after 15 minutes, then waits twice as long each time, up to four hours.

- **Resume now** tries right away.
- **Cancel** stops waiting. The thread stays stopped until you write to it.

This works while the app is closed and after `plxd` restarts. The computer must be on and awake.

## See how much is left

The ring and bars in the message box show the account's limits as the provider last reported them. The **Usage** page, <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>U</kbd>, shows them for every account. See [Usage and cost](/docs/providers/usage).
