---
title: Parallax in a terminal
description: What the parallax command is, what it can do, and what needs the app.
sources: [daemon/src/tui.rs, daemon/src/tui/draw.rs, daemon/src/tui/settings.rs, daemon/src/main.rs, scripts/install-tui.sh]
---

`parallax` runs Parallax in a terminal. It shows the same threads as the app, live in both: a thread you start in one appears in the other. It suits a server you reach over SSH, or anyone who prefers a terminal.

It talks to `plxd` on the computer it runs on, and starts it if it isn't running. Quitting `parallax` leaves `plxd` and your agents running.

```sh
parallax
```

- [Install and update it](/docs/terminal/install)
- [Start and follow threads](/docs/terminal/using)
- [Slash commands](/docs/terminal/commands)
- [Keys](/docs/terminal/keys)
- [Settings](/docs/terminal/settings)

## What needs the app

`parallax` covers threads, approvals, provider sign-in and the main settings. These need the desktop app, or the phone app for some:

| To do this | Use |
| --- | --- |
| Answer an agent's question that has choices | The desktop or phone app. The terminal shows it as a plain request with Yes and No |
| Attach a picture or a file from outside the repository | The desktop or phone app |
| Send a message into a turn that's under way, called steering | The desktop or phone app. In the terminal, messages wait for the turn to end |
| See threads on your other computers | The desktop or phone app. The terminal shows this computer's |
| Review diffs and pull requests | The desktop or phone app |
| Create a project or an orchestrator | The desktop app. The terminal opens a project's threads |
| Install a provider's command-line tool | The desktop app, or the provider's own instructions |

## The same program under two names

`parallax` is `plxd` under another name. With nothing after it, it opens the terminal version, as `plxd tui` does. With a command after it, it's `plxd`: `parallax service status` is `plxd service status`. [The plxd command](/docs/reference/plxd) lists them.
