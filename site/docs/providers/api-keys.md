---
title: API keys
description: Where API keys go for each provider, and how a Claude Code thread falls back to one.
sources: [daemon/src/routing.rs, daemon/src/backend/key_account.rs, daemon/src/backend/codex/app_server.rs, daemon/src/keystore.rs, apps/desktop/src/renderer/Settings.tsx]
---

Most people run agents on a subscription. An API key is billed by use instead. Parallax uses keys in two ways: as a fallback for Claude Code, and as the only credential for some other providers.

## A fallback for Claude Code

Save an Anthropic API key, and a thread can go on when your Claude subscription can't.

1. Open **Settings > Providers** and choose **Claude Code**.
2. Choose **Add API key**.
3. Give it a label and the key, then choose **Add key**.

From then on, when a Claude Code thread fails because you're signed out or your plan's limit is reached, `plxd` starts that turn once more on the key. The transcript says so. The thread doesn't wait for the limit to reset, and the key is billed.

> [!WARNING]
> There's no separate switch for this. While a key is saved, any Claude Code thread on that computer can use it. Remove the key if you'd rather wait for the limit to reset. Agents of an [orchestrator](/docs/orchestrators/models-and-accounts) use a key only if **Allow API keys** is on for it.

The fallback covers the Claude Code that Parallax set up by itself. It doesn't cover a second Claude account, a hub, or OpenRouter. If you save several keys, `plxd` uses the oldest.

## OpenAI keys

The Codex page also lets you save an OpenAI key. Codex threads can't run on one, so saving it has no effect today.

## Keys for other providers

| Provider | Variable under **Environment** |
| --- | --- |
| Cursor | `CURSOR_API_KEY`, in place of the browser sign-in |
| Ollama Cloud | `OLLAMA_API_KEY` |
| OpenRouter | `ANTHROPIC_AUTH_TOKEN` |
| Local model | `ANTHROPIC_AUTH_TOKEN`, if your server checks one |
| OpenCode and Pi | Set keys in the agent's own sign-in |

To add one, choose **Add variable**, give its name and value, and keep **Secret** on.

## How keys are kept

| System | Where |
| --- | --- |
| macOS | Your login keychain |
| Linux | The Secret Service, such as GNOME Keyring or KWallet. It must be unlocked. |
| Windows | Not possible. `plxd` can't keep keys or secret variables there yet. |

A key is never shown again after you save it, only its last characters. `plxd` reads it when a run starts and gives it to that agent's program. It never leaves that computer, so add it on each computer that needs it.

Keys in your shell, such as `ANTHROPIC_API_KEY`, are not used. This keeps an old variable from being billed by surprise.

## Problems

- **This host's keychain isn't available.** On Linux, unlock the keyring. A server without a desktop session often has none. On Windows, keys can't be saved.
