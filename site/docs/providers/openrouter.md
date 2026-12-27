---
title: OpenRouter
description: Run Claude Code on any OpenRouter model that can use tools.
sources: [daemon/src/providers.rs, apps/desktop/src/renderer/providerKinds.ts, daemon/src/routing.rs]
---

OpenRouter sells access to models of many companies with one key. In Parallax, Claude Code is the agent, and OpenRouter answers in place of Anthropic.

## Set it up

1. Make a key in your OpenRouter account.
2. In **Settings > Providers**, choose **Add provider**, then **OpenRouter**.
3. Give the key for `ANTHROPIC_AUTH_TOKEN`, and finish.

You need `claude` and Node.js on the computer, as for [Claude Code](/docs/providers/claude-code#requirements), but no Claude subscription. 

The key is kept in the computer's keychain. `plxd` can't use a keychain on Windows, so there it works only with **Secret** off, which [keeps the key as plain text](/docs/providers/api-keys#how-keys-are-kept).

> [!NOTE]
> OpenRouter bills each request to your key, also what an agent does while you're away.

The provider sets these variables:

| Variable | Value |
| --- | --- |
| `ANTHROPIC_BASE_URL` | `https://openrouter.ai/api` |
| `ANTHROPIC_AUTH_TOKEN` | Your key |

You can point `ANTHROPIC_BASE_URL` at another service that offers Anthropic's API.

## Models

The menu lists the models that OpenRouter says can use tools. An agent can't work without tools. The list is long, so turn off what you don't use under **Models**.

Claude Code is written for Claude. Other models can handle its tools less well.

## Access, limits, and cost

Threads have Claude Code's [access levels](/docs/threads/access) and can go back to earlier turns. Look up your spending in your OpenRouter account.
