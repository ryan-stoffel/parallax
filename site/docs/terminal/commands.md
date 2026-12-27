---
title: Slash commands
description: Every command you can type in parallax, and what it does.
sources: [daemon/src/tui.rs]
---

Type `/` at the start of the prompt to list the commands. <kbd>↑</kbd> and <kbd>↓</kbd> choose, <kbd>Enter</kbd> runs one, and <kbd>Tab</kbd> completes its name so you can add to it.

| Command | What it does |
| --- | --- |
| `/new` | Starts a new thread where the open one works. `/new <name>` starts it in the repository or project of that name |
| `/threads` | Opens the sidebar |
| `/provider` | Chooses the provider. Lists those that are installed and turned on, signed in first |
| `/model` | Chooses the model. `/model <id>` also takes an id that isn't in the list |
| `/effort` | Chooses how hard the model thinks: low, medium, high, xhigh or max |
| `/mode` | Chooses what the agent may do without asking |
| `/stop` | Stops the turn that's under way |
| `/settings` | Opens [the settings](/docs/terminal/settings) |
| `/login` | Opens the settings at the first provider that isn't signed in |
| `/help` | Shows the main keys |
| `/quit` | Quits. `plxd` and your agents keep running |

`/clear` is the same as `/new`, `/resume` as `/threads`, and `/exit` as `/quit`.

`/provider`, `/effort` and `/mode` open a list, or pick directly by name:

```text
/provider codex
/effort high
/mode plan mode
```

They change the next message and what follows, not a turn that's already running.

Text that starts with `/` is always taken as a command. The commands of a provider's own tool, such as Claude Code's, don't work here.
