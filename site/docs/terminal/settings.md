---
title: Settings in the terminal
description: Sign in to providers and GitHub, add API keys, and change this computer's settings without the app.
sources: [daemon/src/tui/settings.rs, daemon/src/tui.rs, daemon/src/keystore.rs]
---

Type `/settings`. The changes apply to this computer, in the app as well. `/login` opens the same screen at the first provider that isn't signed in.

## Providers

Each row shows whether the provider is installed and signed in.

- <kbd>Enter</kbd> signs in. A provider with its own sign-in command runs it in the terminal, and Parallax comes back when it ends. One without a command says to set it up in its own tool. Cursor signs in through a browser, and shows the address if none opens.
- <kbd>Enter</kbd> on Cursor when it's signed in signs it out.
- <kbd>Space</kbd> turns the provider on or off.

A provider that isn't installed can't be installed from here. [Providers](/docs/providers) says how.

## New threads

The provider that new threads run on. <kbd>Enter</kbd> moves to the next one.

## GitHub

<kbd>Enter</kbd> installs the GitHub CLI, `gh`, if it's missing. Press it again to sign in. The screen shows a code to enter on GitHub's page. Parallax uses `gh` for pull requests and their checks.

## API keys

Add a key for Anthropic, OpenAI or Cursor to run a provider on its API instead of your subscription. Give it a label, then paste the key, which shows as dots. Press <kbd>D</kbd> twice to remove one.

Keys go in the system keychain. On Linux that's the Secret Service, which many servers don't have. This screen can't save keys on Windows. See [What works on which system](/docs/computers/platforms#features).

## General

| Setting | Default | What it does |
| --- | --- | --- |
| **Resume after a usage limit** | Off | A thread that a usage limit stopped resumes when the limit resets |
| **Continue threads after restarts** | Off | A thread that was working when `plxd` restarted is told to carry on |
| **Clean up merged worktrees** | On | Deletes a settled or archived thread's worktree and branch once its pull requests merge |
| **Parallax Connect** | Off | Lets your other computers in over Tailscale. The app calls this [Tailscale](/docs/computers/network#tailscale) |
| **Remote access over HTTPS** | Off | Lets approved and paired devices in on port 7341. The app calls this **Network access** |
| **Web client** | Off | Serves Parallax to [browsers on your network](/docs/phone-and-browser/local-browser), while **Remote access over HTTPS** is on. It needs the desktop app's files: without the app, the address answers 404 |
| **Parallax Relay** | Off | Lets your devices in from anywhere, while **Remote access over HTTPS** is on. The app calls this [Parallax Connect](/docs/computers/connect) |
| **Device name** | The system's name | This computer's name on your other devices |

> [!WARNING]
> In the terminal, **Parallax Connect** means the **Tailscale** switch. It gives every untagged device of your Tailscale user full access to this computer.

The defaults are for a computer nobody has set up. Signing in to the app turns **Parallax Relay** on.

Turning on **Parallax Relay** isn't enough to publish a computer: it also has to be on your account, with **Remote access over HTTPS** on. Run `npx plx-cli connect --channel nightly` for that, which does both.

The app has many more settings, described under [Settings](/docs/settings).
