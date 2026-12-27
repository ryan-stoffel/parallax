---
title: Privacy and usage events
description: What Parallax sends about your use, what it never sends, and how to turn it off.
sources: [apps/desktop/src/main/telemetry.ts, README.md, apps/desktop/src/renderer/settings/BrowserSettings.tsx]
---

Parallax runs on your computers. Your threads, code, and settings are kept there. The installed desktop app sends a few usage events, so the project can count how many people use it. This page says exactly what's in them.

The policy for the app and the website is at [Privacy policy](/privacy).

## What's sent

Events go to PostHog, a service for product statistics, on servers in the United States.

| Event | When | What it says |
| --- | --- | --- |
| `app_active` | When the app starts, when you sign in, and once a day while it runs | That the app is in use |
| `prompt_sent` | When you send a prompt | Whether it began a thread or followed one up |
| `tokens_used` | Once an hour, only if you're signed in to Parallax | For each hour and model: the number of tokens, and the cost if the provider reported one. It covers this computer and the others on your account. |

Each event also carries:

- the app's version, and whether it's a nightly or a stable version
- your operating system and the kind of processor
- whether you're signed in to Parallax
- an id

If you're signed out, the id is a random one made for this installation. If you're signed in, it's a one-way hash of your Parallax account's id, which is the same on all your devices.

## What's never sent in these events

Your name, email address, account id, prompts, answers, code, file names, and paths aren't in them. PostHog is told not to look up a location and not to keep a profile.

## Turn usage events off

Set `DO_NOT_TRACK` to `1` for the app. There's no switch in the settings. Do this on each computer where you use the app.

### Turn them off on macOS

Run this in Terminal, then quit Parallax and open it again:

```sh
launchctl setenv DO_NOT_TRACK 1
```

This lasts until you restart your Mac. After that, run it again before you open Parallax. A line in your shell profile isn't enough, because apps opened from the Dock or Finder don't read it.

### Turn them off on Windows

Run this in PowerShell, then quit Parallax and open it again:

```powershell
[Environment]::SetEnvironmentVariable("DO_NOT_TRACK", "1", "User")
```

If you open Parallax from a program that was already running, such as a terminal, restart that program first.

### Turn them off on Linux

Set the variable where your desktop session reads its environment, then sign out and in. With systemd, that can be a file such as `~/.config/environment.d/parallax.conf` with this line:

```text
DO_NOT_TRACK=1
```

## Other connections

These are part of what Parallax does and aren't usage events:

| Connection | When |
| --- | --- |
| Your providers, such as Anthropic or OpenAI | When an agent works. What they keep is up to their own terms. |
| Naming a thread | The start and end of your first message go to the [naming model](/docs/settings/threads#text-generation) |
| Cleaning up dictation | The text goes to a small model on one of your providers. The audio stays on your computer. You can [turn it off](/docs/settings/general#preferences). |
| GitHub | To look for new versions of Parallax, and for your pull requests and issues |
| Open VSX | When you look for or add a [theme](/docs/settings/appearance#add-a-theme) |
| Parallax Connect | Only if you sign in and turn it on. See [Security](/docs/security). |

To delete what the browser in the side panel stored, see [Browser](/docs/settings/browser#privacy).
