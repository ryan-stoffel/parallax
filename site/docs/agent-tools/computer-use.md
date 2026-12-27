---
title: Computer use
description: Let agents read and control apps on a Mac, what they ask first, and which apps are always off limits.
sources: [daemon/src/computer.rs, daemon/src/mcp/computer.rs, apps/desktop/src/renderer/Approval.tsx, apps/desktop/src/renderer/settings/ComputerSettings.tsx]
---

With computer use, an agent can work in the apps on your Mac: read a window, click, type, scroll, and press keys. It's for tasks that have no better way, such as checking your own Mac app or copying something out of an app without an export.

It works on macOS only. On Windows and Linux agents don't have these tools.

For a web page, agents use [their own browser](/docs/agent-tools/browser) instead.

## Turn it on

`plxd`, the part of Parallax that runs in the background, needs two permissions from macOS:

| Permission | What for |
| --- | --- |
| **Accessibility** | Reads app windows, and clicks, types, and scrolls in them. Nothing works without it |
| **Screen Recording** | Takes a screenshot of the window. Without it the agent works from the text of the window alone |

1. Open **Settings > Computer use**.
2. Choose **Grant access**.
3. In the Mac's settings, under **Privacy & Security**, turn on the program that Parallax names, for each permission.

The page updates by itself. It shows the Mac you're sitting at. For a thread on another Mac, do this on that Mac.

## The first use of an app

The first time a thread wants an app, a card asks whether Parallax may use it.

| Button | What it does |
| --- | --- |
| **Allow** | Allows the app for this thread, for as long as the agent's program runs. Parallax ends that program when a thread has been idle for a while, so a thread that you come back to later asks again |
| **Always allow** | Allows the app for every thread on this Mac, also threads that start later |
| **Deny** | Refuses. The agent is told not to ask again |

The agent waits as long as you take. In an [orchestrator](/docs/orchestrators), the request also shows under **Needs you**. An app that isn't open is opened only after you allow it.

To take back **Always allow**, choose **Remove** next to the app in **Settings > Computer use**.

> [!WARNING]
> The card allows the whole app, not one task in it. An agent that may use Mail can read the messages on screen and could send one. Agents are told never to type passwords, and not to buy, pay, send messages, or delete data unless you asked for it in that thread. Nothing enforces that. Use **Always allow** only for apps where a mistake is harmless.

## Apps no agent can control

Parallax refuses these, whatever you answer:

| Kind | Apps |
| --- | --- |
| Terminals | Terminal, iTerm2, Warp, Ghostty, Alacritty, kitty, WezTerm, Hyper |
| Script runners | Script Editor, Automator, Shortcuts |
| The keychain | Keychain Access |
| Parallax | Parallax itself |

They would let an agent get around the thread's own permissions. Other apps that can run commands, such as an editor with a built-in terminal, aren't on the list. Think about that before you allow one.

## How it works

The agent reads the window at the front of the app as a numbered list of buttons, fields, and texts, with a screenshot. It then acts on a number, or on a point in the picture, and gets the new state back.

Clicks and keys go straight to the app. Your pointer doesn't move, and you can keep working in another app. If you use the same app at the same time, you and the agent disturb each other.

In the conversation you see lines such as "Looked at Notes" and "Clicked in Notes".

## Turn it off

- Turn off **Accessibility** for `plxd` in the Mac's settings, under **Privacy & Security**. No agent can use any app then.
- Or answer **Deny** and remove the apps under **Always allowed**.

## Limits

| Limit | Value |
| --- | --- |
| Elements an agent sees in one window | 600 |
| Text typed at once | 10,000 characters |
| Windows | Only the app's front window |

Some apps tell macOS little about their windows. The agent then has only the picture to go by and is less exact, and without Screen Recording it has almost nothing.
