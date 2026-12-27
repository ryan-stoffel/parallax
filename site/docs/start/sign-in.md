---
title: Sign in to a provider
description: Sign in to Claude Code, Codex, Cursor, or another agent so Parallax can run it.
sources: [apps/desktop/src/renderer/Settings.tsx, apps/desktop/src/renderer/SignInTerminal.tsx, daemon/src/providers.rs, apps/desktop/src/main/terminal.ts, apps/desktop/src/renderer/settings/shared.ts]
---

A provider is an agent with its account, such as Claude Code with your Claude subscription. You sign in on the computer that runs the agent. If you use three computers, you sign in on each of them.

Your sign-in belongs to the vendor's own program. Parallax starts that program's sign-in and later reads whether it's signed in and on which plan. Cursor is the exception: `plxd` signs in through Cursor's SDK and keeps that sign-in in its data folder.

## Sign in

1. Open **Settings > Providers**.
2. If you use more than one computer, pick the computer at the top.
3. Choose the provider in the list. If it isn't there, choose **Add provider**.
4. Under **Status**, choose **Sign in** or **Login**.
5. Follow the vendor's steps, in the terminal that opens or in your browser.

When it works, the status reads **Authenticated**, with your plan if the vendor reports one.

## What each provider does

| Provider | How it signs in |
| --- | --- |
| Claude Code | Runs `claude auth login` in a terminal in Settings |
| Codex | Runs `codex login` in a terminal in Settings |
| Cursor | Opens your browser and waits for you to approve |
| OpenCode | Runs `opencode auth login` in a terminal in Settings |
| Pi | Opens `pi` in a terminal, where you type `/login` |
| Grok Build | Runs `grok login` in a terminal in Settings |
| Hermes Agent | Runs `hermes setup --portal` in a terminal in Settings |
| Ollama Cloud, OpenRouter, local models | No sign-in. They use a key or an address in the provider's variables |

If you signed in to one of these programs in your own terminal before, Parallax uses that sign-in and there is nothing to do here.

## Use an API key

Claude Code can go on with an Anthropic API key when your subscription is signed out or at its limit. You add the key in the provider's page with **Add API key**. Codex threads can't use an API key.

> [!WARNING]
> An API key costs money by itself. With an Anthropic key saved, a Claude Code thread moves to the key without asking you, and every message is then billed by use. The thread stays on the key, also after your limit resets. See [what the key costs and how to get back](/docs/providers/api-keys#go-back-to-your-subscription).

This key needs a [keychain](/docs/start/requirements#a-keychain-for-secrets), so it can't be saved on Windows. Some other providers take a key as a variable. See [API keys](/docs/providers/api-keys).

## Sign in again or sign out

- **Re-authenticate** in the provider's page starts the sign-in again. Use it when a session expired or you want another account.
- **Sign out** is there only for Cursor's browser sign-in. For the other providers, sign out in the vendor's own program, in a terminal on that computer.
- To keep two accounts of the same provider side by side, see [Several accounts](/docs/providers/accounts).

## Problems

- It still says **Not authenticated**. Choose **Refresh**. Parallax keeps a check's result for 30 seconds.
- It says **Not installed**. Choose **Install**, or install the program yourself, then choose **Refresh**.
- The browser didn't open on a server. Copy the address from the terminal into a browser on any computer and follow the vendor's steps.
