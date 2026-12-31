---
title: First launch
description: What the setup steps do the first time you open Parallax, and how to skip them.
sources: [apps/desktop/src/renderer/Onboarding.tsx, apps/desktop/src/renderer/firstRun.ts, apps/desktop/src/renderer/ProfileMenu.tsx, apps/desktop/src/main/terminal.ts]
---

The first time you open Parallax, a setup window walks you through five steps. Each one is optional, and you can change everything later in Settings.

To leave setup, choose the X at the top, whose label is **Skip setup**, or press <kbd>Escape</kbd>. It doesn't come back once you finish or skip it.

## Step 1: Account

A Parallax account links your computers and your phone. You don't need one to run threads on this computer.

- **Create your Parallax account** opens your browser, where you sign up.
- **I already have an account** opens your browser, where you sign in.
- **Not now** goes on without an account.

Your browser asks you to allow Parallax twice: once to sign in, and once so your computers trust this one. Then go back to the app. Setup continues by itself. Signing in also puts this computer on your account and connects it to Parallax's relay, for notifications and webhooks. See [Undo what signing in did](/docs/computers/connect#undo-what-signing-in-did).

To sign in later, open **Profile** in the sidebar and choose **Sign in** or **Create an account**.

## Step 2: Agents

Parallax looks for coding agents on this computer: Claude Code, Codex, Cursor, Pi, OpenCode, Hermes Agent, and Grok Build. Each one shows its state:

| State | What it means | What to do |
| --- | --- | --- |
| **Ready** | Installed and signed in. Parallax turned it on. | Nothing |
| **Installed, but not signed in** | The agent is there without an account. | Choose **Sign in** |
| Not installed | Parallax didn't find it. | Choose **Install** if you want it |

You need one ready agent to start a thread. **Install** runs the vendor's own installer or npm. Cursor, Pi, and OpenCode install in the background, and the others open a terminal in the window so you can follow along.

Cursor signs in through your browser. The others open their own sign-in in a terminal. See [Sign in to a provider](/docs/start/sign-in).

## Step 3: Import

You can bring in past sessions from the Claude, Codex, and Cursor desktop apps, and chats from a ChatGPT or Claude export. They become archived threads that you can continue. See [Import past sessions](/docs/start/import).

You can do this at any time in **Settings > Threads**.

## Step 4: Tour

Four slides show threads, orchestrator threads, reviewing changes, and working on other computers. Move between them with **Next** and **Back** or the arrow keys.

## Step 5: Start

The last step sums up your account and agents and shows a few shortcuts.

- **Start a thread** opens the picker for your first thread. See [Your first thread](/docs/start/first-thread).
- **Explore on my own** closes setup.

## Problems

- No agent is ready. Install one or sign in to one in this step, or later in **Settings > Providers**. You can finish setup without one.
- An agent you installed isn't found. Parallax looks for the agent's command on your `PATH`. If it's elsewhere, add the provider in **Settings > Providers** and set its **Binary path**.
- npm isn't installed. Codex, Cursor, Pi, and OpenCode install with npm. Install Node.js from [nodejs.org](https://nodejs.org), then try again.
- Parallax couldn't start on this computer. `plxd` didn't answer. You can go on and set up agents later. See [Help](/docs/help).
