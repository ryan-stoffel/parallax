---
title: Agent tools
description: What Parallax adds to the agents you already use, and what each tool asks you before it acts.
sources: [daemon/src/mcp/thread.rs, daemon/src/mcp/computer.rs, daemon/src/browser.rs, daemon/src/secrets.rs, daemon/src/backend/claude.rs, daemon/src/backend/codex/app_server.rs, daemon/src/backend/acp.rs, daemon/src/backend/opencode.rs, daemon/src/backend/cursor_sdk.rs, apps/desktop/src/renderer/steps.ts]
---

An agent such as Claude Code or Codex brings its own tools: it reads and edits files, runs commands, and searches the web. Parallax gives it more, so it can test the page it built, show you a chart, start a second thread, or ask you for a password without seeing it in the chat.

You don't call these tools yourself. Ask for what you want in plain words, and the agent picks one:

```text
Open the dev server, go through the sign-up form on a phone-sized page, and show me a recording.
```

## What there is

| Tool | What it does | Works on |
| --- | --- | --- |
| [Browser](/docs/agent-tools/browser) | Opens pages, clicks, types, takes screenshots, and records | macOS and Linux |
| [HTML pages](/docs/agent-tools/html) | Shows a chart, diagram, or mockup inside the conversation | Showing works everywhere. Checking the page first needs macOS or Linux |
| [Files](/docs/agent-tools/files) | Shows documents, images, videos, and other files for you to open or download | macOS, Windows, and Linux |
| [Simulators and emulators](/docs/agent-tools/devices) | Runs an app in the iOS Simulator or the Android Emulator | iOS on macOS. Android where its SDK is installed |
| [Computer use](/docs/agent-tools/computer-use) | Reads and controls apps on a Mac | macOS |
| [Questions](/docs/agent-tools/questions) | Asks you to choose | Depends on the provider |
| [Secrets](/docs/agent-tools/secrets) | Gets a password, key, or `.env` file from you outside the chat | macOS and Linux |
| [Threads, groups, and memory](/docs/agent-tools/threads-and-memory) | Starts, reads, and messages other threads, and keeps notes | macOS, Windows, and Linux |
| [Schedules and webhooks](/docs/automation) | Sets up work that runs later | macOS, Windows, and Linux |
| [Pull requests](/docs/git) | Watches, reviews, comments on, and merges pull requests | macOS, Windows, and Linux |

The system that counts is the one the thread runs on. If you sit at a Windows computer and the thread runs on a Mac, the agent has what the Mac offers.

[MCP tool reference](/docs/agent-tools/mcp-reference) lists every tool by name.

## Which agents have them

Every thread and every orchestrator gets these tools, whichever provider it uses. Parallax hands them over through MCP, the Model Context Protocol, which is a common way to give an agent extra tools. The agent's program has to support it. Your own MCP servers and settings keep working next to them.

Orchestrators and the threads they start have a few more, for the plan, the board, questions, and landing work. The reference says which.

## What asks you first

Parallax's tools mostly run without a permission request, also in a thread that asks before each command. It depends on the program that runs the agent:

| Program | Parallax's tools |
| --- | --- |
| Claude Code and Codex | Run without asking. Parallax tells the program to allow all of them |
| OpenCode | Follow OpenCode's own permission settings. Parallax sets rules for commands and edits by access level, but none for these tools. With full access, Parallax approves whatever OpenCode asks, also for a tool you set to ask. Otherwise the request is shown to you |
| Agents connected over [ACP](/docs/providers/acp-agents), such as Pi, Grok Build, Hermes Agent, and Antigravity | Run without asking with full access. Otherwise the agent's program decides whether to ask. Parallax approves a request by itself when the program identifies it as one of the [thread tools](/docs/agent-tools/mcp-reference#threads). The rest are shown to you to answer |
| Cursor | Cursor's own program decides |

These are the exceptions, where something always stops and waits for you:

| Tool | What you're asked |
| --- | --- |
| Computer use | Whether the thread may use an app, the first time it wants to |
| A new secret | The value itself, on a card you can decline |
| Questions | Your answer |

Two rules limit the rest:

- A thread that an agent starts or forks can't start with more freedom than the agent's own thread has. An agent can send a message to a thread on the same computer that has more, but not to one on another computer. See [Threads, groups, and memory](/docs/agent-tools/threads-and-memory#permission).
- Commands stay commands. When an agent drives a simulator with `xcrun` or installs a package, that goes through the thread's normal [access level](/docs/threads/access).

> [!NOTE]
> Plan mode limits what the agent's own tools change. It doesn't switch Parallax's tools off. An agent in Plan mode can still open a page in its browser or read another thread.

## What you see

Each use shows as one line in the conversation, such as "Opened a preview", "Clicked in Notes", or "Asked you for a secret". Select the line to see more. Pages, files, pictures, and recordings show in full.

## Turning them off

There's no switch for the tools as a whole, or for one tool. **Settings > Devices** shows the device tools as **Always on**. What you can do:

| Tool | How to keep agents from it |
| --- | --- |
| Computer use | Turn off Accessibility for `plxd` in the Mac's settings, or answer **Deny**. See [Computer use](/docs/agent-tools/computer-use#turn-it-off). |
| Simulators and emulators | Without Xcode and the Android SDK there's nothing to open |
| Saved secrets | Delete them in **Settings > Secrets** |
| Browser | Choose **Take over** to stop an agent from acting in a tab. It can still read the page |
| Anything else | Say so in your message, or in the instructions file your agent reads, such as `AGENTS.md` or `CLAUDE.md` |

An instruction is a request, not a lock. An agent can miss it.
