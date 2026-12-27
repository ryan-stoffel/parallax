---
title: Codex
description: Run OpenAI's Codex in Parallax with your ChatGPT sign-in.
sources: [daemon/src/backend/codex.rs, daemon/src/backend/codex/app_server.rs, daemon/src/providers.rs, apps/desktop/src/main/terminal.ts, apps/desktop/src/renderer/catalog.ts]
---

Parallax runs the `codex` program on your computer, through the server Codex offers to other apps. Your own Codex configuration, instructions, and MCP servers apply.

## Requirements

You need the `codex` program. **Install** runs this, which needs npm:

```sh
npm install -g @openai/codex
```

## Sign in

Choose **Sign in**. Parallax runs `codex login` in a terminal on that computer, and your browser opens. For a computer you reach over SSH, the sign-in page's answer is sent back through the connection. It uses port 1455 on the computer you're sitting at, so nothing else may use that port.

> [!NOTE]
> Threads run on your Codex sign-in only. Settings lets you save an OpenAI API key, but Codex threads can't use it. Parallax also ignores `OPENAI_` and `CODEX_` variables from your shell.

## Models

The menu shows the models your account can use. Codex models have reasoning levels, a context window of 272K or 872K tokens on most of them, and **Speed**, which is **Standard** or **Fast**. See [Models](/docs/threads/models).

## Access levels

Codex has every level but **Plan**.

| Level | Codex asks | Sandbox |
| --- | --- | --- |
| **Supervised** | For anything but commands it trusts | Can write in the thread's folder |
| **Auto-accept edits** | When it wants to leave the sandbox | Can write in the thread's folder |
| **Auto** | Its own reviewer instead of you | Can write in the thread's folder |
| **Full access** | Never | None |

## Commands

- `/compact` summarizes the conversation.
- `/goal` and a goal keep Codex working until the goal is met. See [Goals](/docs/threads/plans-and-goals#goals).

## Limits

Codex reports its limits, so Parallax shows them and knows when a stopped thread can go on. See [Usage limits](/docs/threads/usage-limits).

## Problems

- The sign-in over SSH fails at once. Another program uses port 1455 on your computer. Close it, such as another `codex login`, and try again.
- **Install** fails. npm isn't installed, or it can't write to its global folder. Install Codex yourself and choose **Refresh**.
