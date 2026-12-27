---
title: Providers
description: What a provider is, what each one supports in Parallax, and how to add, set up, and remove one.
sources: [daemon/src/providers.rs, apps/desktop/src/renderer/providerKinds.ts, apps/desktop/src/renderer/Settings.tsx, apps/desktop/src/renderer/AddProviderDialog.tsx, apps/desktop/src/renderer/settings/ProviderModels.tsx, daemon/src/backend/mod.rs]
---

A provider is an agent with the account and settings it runs on. Parallax doesn't come with an AI model. It runs the agents you already have, such as Claude Code with your Claude subscription, on your own computers.

Each computer has its own providers. A thread uses a provider of the computer it runs on.

## Compare providers

| Provider | Needs on the computer | Pays with | Go back to a turn | Asks you for permission |
| --- | --- | --- | --- | --- |
| [Claude Code](/docs/providers/claude-code) | `claude`, Node.js 22.16 or newer | Claude subscription or API key | Yes | Yes |
| [Codex](/docs/providers/codex) | `codex` | ChatGPT subscription | Yes | Yes |
| [Cursor](/docs/providers/cursor) | Node.js 22.13 or newer, npm | Cursor subscription or API key | No | No |
| [OpenCode](/docs/providers/opencode) | `opencode` | What you set up in OpenCode | No | Yes |
| [Ollama Cloud](/docs/providers/ollama-cloud) | `hermes` | Ollama API key | No | Yes |
| [Grok Build](/docs/providers/grok-build) | `grok` | Your Grok sign-in | No | Yes |
| [Pi](/docs/providers/pi) | `pi`, Node.js with `npx` | What you set up in Pi | No | If Pi asks |
| [Hermes Agent](/docs/providers/hermes) | `hermes` | Nous Portal, or what you set up in Hermes | No | Yes |
| [Antigravity](/docs/providers/antigravity) | Google's `agy_acp_server.par` | Your Google sign-in | No | Yes |
| [OpenRouter](/docs/providers/openrouter) | `claude`, Node.js 22.16 or newer | OpenRouter key | Yes | Yes |
| [Local model](/docs/providers/local-models) | `claude`, Node.js 22.16 or newer | Nothing, it's your server | Yes | Yes |
| [Other ACP agents](/docs/providers/acp-agents) | The agent | Depends on the agent | No | If the agent asks |

More differences:

| Feature | Claude Code | Codex | Cursor | OpenCode | ACP agents |
| --- | --- | --- | --- | --- | --- |
| Reasoning menu | Yes | Yes | No | No | No |
| Context window choice | Yes | Yes | No | No | No |
| Fast mode | On some models | Yes | No | No | No |
| A steer joins the running turn | Yes | Yes | No, it restarts | No, it restarts | No, it restarts |
| Compact context | Yes | Yes | No | No | No |
| Limits on the **Usage** page | Yes | Yes | No | No | No |
| Cost and tokens on the **Usage** page | Yes | Yes | Yes | No | No |

OpenRouter and local models run on Claude Code, but their models have no limits or context choice in Parallax. Pi, Grok Build, Hermes Agent, Ollama Cloud, and Antigravity are ACP agents, and so is OpenCode 2.x. Access levels are compared in [Access levels](/docs/threads/access#what-each-provider-supports).

## The providers page

Open **Settings > Providers**. If you have several computers, pick one at the top. The list has three groups:

| Group | Meaning |
| --- | --- |
| **Needs attention** | It's on, but it isn't installed, isn't signed in, or has another problem |
| **Ready** | It can run threads |
| **Off** | You turned it off |

The first time `plxd` runs on a computer, it lists Claude Code and Codex if it finds them, and Cursor.

Parallax keeps the result of a check for 30 seconds. After you install or sign in to something yourself, choose **Refresh**.

## Add a provider

1. Choose **Add provider**.
2. Pick a card, or search the ACP Registry under the cards and choose **Add**.
3. Give it a name and an id. The id can't change later.
4. Fill in what it asks for, such as a key. Then choose **Add provider**.
5. If it isn't installed, choose **Install** on its page. Then sign in.

The registry is a public list of agents that speak the Agent Client Protocol. OpenCode, Pi, Grok Build, Antigravity, and Cursor from the registry get the same setup as in the pages here.

## Settings of a provider

| Setting | What it does |
| --- | --- |
| **Display name** | The name in menus |
| Labels | Words you add to filter the list with |
| On or off | Off hides its models from new threads and menus. One provider stays on. |
| **Status** | Whether it's signed in, with **Sign in** or **Login**, and **Re-authenticate**. **Sign out** shows only for Cursor's browser sign-in. |
| **Version** | Which major version it runs, for OpenCode and Pi |
| **Binary path** | Which program to run. Leave it empty to use the one on the `PATH`. |
| Home folder, such as `CODEX_HOME` path | The folder with its sign-in and settings, for a [second account](/docs/providers/accounts) |
| **Launch arguments** | Extra arguments for the program. They're split at spaces, and quotes don't hold words together. |
| **Environment** | Variables its runs get, such as keys and addresses |
| **Models** | See below |
| **Usage** | What it used today or this week, for Claude Code and Codex |

A variable whose name has KEY, TOKEN, or SECRET in it is a secret unless you turn **Secret** off. Secrets are kept in the computer's keychain and not shown again. A Windows computer has no keychain `plxd` can use, so there a variable works only with **Secret** off.

> [!WARNING]
> With **Secret** off, the value is kept as plain text in `providers.json` on that computer. See [How keys are kept](/docs/providers/api-keys#how-keys-are-kept).

## Models

Parallax asks each provider which models your account can use. If a provider can't answer, Claude Code and Codex fall back to a list that comes with the app.

Under **Models** you can:

- Turn a model off to hide it from the menu, or use **Disable all** and **Enable all**.
- Choose the star to make it a favorite.
- Move it up or down in the menu.
- Choose **Add custom model** to add one the list doesn't have. Give the exact id the provider uses.

Hidden models, favorites, and the order are kept in this app. Custom models are kept on the computer.

## Remove a provider

Choose the remove button on its page and confirm. Its settings and secrets go. Its threads keep their transcripts, but they can't go on with it. Removing a provider doesn't uninstall the program.

## Problems

- **Not installed.** `plxd` can't find the program. Choose **Install**, or give its full path under **Binary path**. A program you installed in a shell's own folder may not be on the `PATH` that `plxd` uses.
- **Not authenticated.** Sign in again, on that computer.
- The model menu doesn't list a provider. It's off, not installed, or not signed in on the computer the thread runs on.
