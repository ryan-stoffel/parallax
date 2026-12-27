---
title: Commands and terminals
description: The difference between the commands an agent runs and the terminals you open, and what happens to each.
sources: [daemon/src/terminals.rs, apps/desktop/src/renderer/ThreadTerminal.tsx, daemon/src/setup_scripts.rs]
---

Agents run commands with their own tool, the one that comes with Claude Code, Codex, or the provider you use. Parallax shows each command in the conversation and passes on its permission requests. It doesn't give agents a terminal of its own.

The terminals in the side panel and under the conversation are yours.

## Commands an agent runs

- They run in the thread's folder, on the computer the thread runs on.
- Each shows as a line in the conversation. Select it to see the command and its output.
- Whether the agent asks first depends on the thread's [access level](/docs/threads/access). Your answers are described in [Approvals and questions](/docs/threads/approvals).
- An agent that needs a password for a command, such as `sudo` or `ssh`, asks with a [secret card](/docs/agent-tools/secrets) on macOS and Linux.

## Your terminals

Open **Terminal** in the side panel, or press <kbd>Cmd</kbd>+<kbd>J</kbd> on macOS or <kbd>Ctrl</kbd>+<kbd>J</kbd> on Windows and Linux for the drawer under the conversation. **New terminal** opens another next to it.

| | |
| --- | --- |
| Folder | The thread's folder. Before a thread exists, the repository's |
| Computer | The one the thread runs on |
| Shell | Your login shell. PowerShell on Windows |
| When you close the app | It keeps running, and shows its output when you come back |
| When `plxd` restarts | The programs in it stop |
| When you archive or delete the thread | It closes |
| Output it keeps | The last 5,000 lines, up to 8 MB |

Agents have no tool to read your terminals or type in them. To show an agent what you see there, copy the text into your message.

A thread's setup script also runs in a terminal, which you can open from the conversation while it runs or when it failed. See [Setup scripts](/docs/git/setup-scripts).

[Terminal](/docs/terminal) is something else: it's about using Parallax itself from a terminal.
