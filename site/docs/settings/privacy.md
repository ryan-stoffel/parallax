---
title: Privacy and usage events
description: What leaves your computers, and how to turn off usage events and other connections.
sources: [apps/desktop/src/main/telemetry.ts, README.md, apps/desktop/src/renderer/settings/BrowserSettings.tsx]
---

Parallax runs on your computers. Your threads, code, and settings are kept there. This page lists what does leave them, and how to turn it off.

The policy for the app and the website is at [Privacy policy](/privacy).

## Usage events

The app sends three counts: that it's in use, that you sent a prompt, and, if you're signed in to Parallax, how many tokens each model used. They never hold your name, email address, prompts, code, or file paths. What each event says and how long it's kept is in [Usage events](/docs/security/usage-events).

There's no switch for this in the settings. To turn it off, set the environment variable `DO_NOT_TRACK` to `1` for the app, and open Parallax again. Do this on each computer where you use the app. The steps for each system are under [Turn it off](/docs/security/usage-events#turn-it-off).

## Other connections

These are part of what Parallax does and aren't usage events:

| Connection | When |
| --- | --- |
| Your providers, such as Anthropic or OpenAI | When an agent works. What they keep is up to their own terms. |
| Naming a thread | The start and end of your first message go to the [naming model](/docs/settings/threads#text-generation) |
| Cleaning up dictation | The text goes to a small model on one of your providers. The audio stays on your computer. You can [turn it off](/docs/settings/general#preferences). |
| GitHub | To look for new versions of Parallax, and for your pull requests and issues |
| Open VSX | When you look for or add a [theme](/docs/settings/appearance#add-a-theme) |
| Parallax Connect | Only if you sign in and turn it on. See [What the relay sees](/docs/security/relay). |

To delete what the browser in the side panel stored, see [Browser](/docs/settings/browser#privacy).
