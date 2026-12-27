---
title: Privacy and usage events
description: What leaves your computers, and how to turn off usage events and other connections.
sources: [apps/desktop/src/main/telemetry.ts, README.md, apps/desktop/src/renderer/settings/BrowserSettings.tsx, site/public/privacy.html]
---

Parallax runs on your computers. Your threads, code, and settings are kept there. Some things do leave them, because an agent, a service you use, or an update needs it. This page covers the main ones. [Ports and addresses](/docs/reference/network) lists the servers Parallax contacts.

The policy for the app and the website is at [Privacy policy](/privacy).

## Usage events

The installed desktop app sends three kinds of usage events to PostHog, an analytics service:

- that the app is in use;
- that you sent a prompt, and whether it started a thread;
- if you're signed in to Parallax, how many tokens each model used per hour on your computers, and the cost if the provider reports one. Hours from while you were signed out are included.

They hold no prompts, code, file paths, name, or email address. Signed in, they carry a hash of your account's id, which is the same on all your devices. It's a pseudonym, not anonymous. Signed out, they carry a random id made for the install. PostHog also receives your IP address with each event, and discards it. What else each event says and how long it's kept is in [Usage events](/docs/security/usage-events).

There's no switch for this in the settings. To turn it off, set the environment variable `DO_NOT_TRACK` to `1` for the app, and open Parallax again. Do this on each computer where you use the app. The steps for each system are under [Turn it off](/docs/security/usage-events#turn-it-off).

## Other connections

These are part of what Parallax does and aren't usage events. The list isn't complete: an agent's commands can contact any address.

| Connection | When |
| --- | --- |
| Your providers, such as Anthropic or OpenAI | When an agent works. What they keep is up to their own terms. |
| Naming a thread | Your first message goes to the [naming model](/docs/settings/threads#text-generation), up to about 8,000 bytes of it. This can be another company than the thread's own. See below. |
| Cleaning up dictation | The text goes to a small Claude Code or Codex model on one of your providers. The audio stays on your computer. You can [turn it off](/docs/settings/general#preferences). |
| Your plan and limits | Claude Code and Codex are asked how much of your plan is left, and they ask Anthropic and OpenAI |
| GitHub | To look for new versions of Parallax, to download them and the GitHub CLI, and for your pull requests and issues |
| Linear and Jira | If you connect them for [issues](/docs/settings/source-control) |
| The npm registry, or Homebrew | To look for updates of Claude Code and Codex, and to install agents and the kits that run Claude Code and Cursor |
| The **Usage** page | Runs `ccusage`, which npm may have to download, and asks Cursor's website what you used. See [Usage and cost](/docs/providers/usage). |
| claude.ai | For [Remote Control sessions](/docs/providers/claude-code#remote-control) |
| The ACP Registry | When you add a provider |
| OpenRouter, Ollama Cloud | For their lists of models, if you added them |
| Open VSX | When you look for or add a [theme](/docs/settings/appearance#add-a-theme) |
| The browser | Sites that you or an agent open, the search engine you chose, and the Chrome Web Store for extensions. The browser that agents use without a window is downloaded from Google the first time, and again when Parallax updates it. |
| Parallax's sign-in service and relay | Only if you sign in to a Parallax account. Signing in connects this computer to the relay, for notifications and webhooks. See [What the relay sees](/docs/security/relay) and [Undo what signing in did](/docs/computers/connect#undo-what-signing-in-did). |

To delete what the browser in the side panel stored, see [Browser](/docs/settings/browser#privacy).

### Who sees a thread's first message

The default naming model is GPT-6 Luna on Codex. If Codex is set up on the thread's computer, the first message of each new thread you start goes to OpenAI, also in a thread on Claude Code or another provider. If Codex isn't there or fails, it goes to a small model of the thread's own provider, if that's Claude Code or Codex. Otherwise to none.

To keep it with one company, choose a model of that provider in **Settings > Threads > Naming model**, and use the same provider for your threads.
