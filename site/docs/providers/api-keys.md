---
title: API keys
description: Where API keys go for each provider, and how a Claude Code thread falls back to one.
sources: [daemon/src/routing.rs, daemon/src/backend/key_account.rs, daemon/src/backend/codex/app_server.rs, daemon/src/keystore.rs, apps/desktop/src/renderer/Settings.tsx]
---

A subscription has a fixed price and a limit. An API key is billed for everything an agent uses, and an agent can use a lot without you watching. Parallax uses keys in two ways: as a fallback for Claude Code, and as the credential of some other providers.

## A fallback for Claude Code

Save an Anthropic API key, and a thread goes on when your Claude subscription can't.

> [!WARNING]
> This costs money by itself. While a key is saved, any Claude Code thread on that computer can move to it, without asking you first. The thread then stays on the key: every later message is billed too, also after your limit resets.

1. Open **Settings > Providers** and choose **Claude Code**.
2. Choose **Add API key**.
3. Give it a label and the key, then choose **Add key**.

From then on, when a Claude Code thread fails because you're signed out or your plan's limit is reached, `plxd` starts that turn once more on the key and keeps the thread there. The transcript says so. The thread doesn't wait for the limit to reset.

There's no switch that keeps a key and turns this off. To wait for the limit instead, don't save a key, or remove it. The agents an orchestrator starts use a key only if [**Allow API keys**](/docs/orchestrators/models-and-accounts) is on for it, and that's off by default. The orchestrator's own thread can move to the key like any other.

The fallback covers the Claude Code that Parallax set up by itself. It doesn't cover a second Claude account, a hub, or OpenRouter. If you save several keys, `plxd` uses the oldest.

### Go back to your subscription

Once your limit has reset, or you've signed in again, new threads use the subscription, unless you [made the key the default](#when-parallax-asks-for-an-account). A thread that moved to the key has no button to go back. Neither another Claude model nor a fork that keeps Claude Code moves it.

- The surest way is a new thread.
- To keep the thread, change its provider and change back. Pick a model of another provider and send a message. Then pick a Claude Code model and send the next one. Each change starts a new session, which gets the conversation as text, without the steps the agent took. If the limit hasn't reset yet, the thread moves to the key again.

To be sure that nothing more is billed, remove the key. A thread that is on the key then can't go on until you change its provider as above. Other threads stop at the limit, as described in [Usage limits](/docs/threads/usage-limits). They go on by themselves after the reset only if you turned that on. It's off by default.

### When Parallax asks for an account

If a computer has both a Claude sign-in and a key, and neither is its default yet, New thread asks you to **Choose an account to run this thread**. The choice holds for every new Claude Code thread on that computer. Pick the key there only if you want all of them billed.

To change it later, type `/settings` in the [terminal version](/docs/terminal), and set **Provider** under **New threads** to Claude Code. That puts new threads back on the subscription.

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

These keys are billed by the service they belong to, or count against your plan there. Look up the price before you add one.

To add one, choose **Add variable**, give its name and value, and keep **Secret** on. On Windows, only **Secret** off works. See the next section for what that means.

## How keys are kept

| System | Where |
| --- | --- |
| macOS | Your login keychain |
| Linux | The Secret Service, such as GNOME Keyring or KWallet. It must be unlocked. |
| Windows | Not possible. `plxd` can't use a keychain there yet, so it refuses Anthropic keys and secret variables. |

> [!WARNING]
> With **Secret** off, a variable's value is kept as plain text in `providers.json` in the [data folder](/docs/start#where-parallax-keeps-things), and Parallax shows it. Every program that runs as you can read it, and so can anyone who gets a copy of the folder.

Parallax doesn't show a saved key or secret variable again. `plxd` reads it when a run starts and gives it to that agent's program, which sends it to the service. Parallax doesn't copy it to your other computers, so add it on each one that needs it.

Keys in your shell, such as `ANTHROPIC_API_KEY`, are not used. This keeps an old variable from being billed by surprise.

## Problems

- **This host's keychain isn't available.** On Linux, unlock the keyring. A server without a desktop session often has none. On Windows, Anthropic keys can't be saved, and a variable only with **Secret** off.
