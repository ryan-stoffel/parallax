---
title: Ollama Cloud
description: Run open models on Ollama Cloud with an API key.
sources: [daemon/src/providers.rs, apps/desktop/src/renderer/providerKinds.ts, apps/desktop/src/main/terminal.ts]
---

Ollama Cloud runs open models on Ollama's servers. In Parallax, the agent program is Hermes Agent, which talks to Ollama Cloud for you. To run models on your own computer instead, see [Local models](/docs/providers/local-models).

## Set it up

1. Make an API key in your Ollama account.
2. In **Settings > Providers**, choose **Add provider**, then **Ollama Cloud**.
3. Give the key for `OLLAMA_API_KEY`, and finish.
4. If it isn't installed, choose **Install**. This installs Hermes Agent.

The key is kept in the computer's keychain. `plxd` can't use a keychain on Windows, so there it works only with **Secret** off, which [keeps the key as plain text](/docs/providers/api-keys#how-keys-are-kept).

Parallax keeps Ollama Cloud's Hermes folder apart from your own, so it shares no settings or sessions with a Hermes Agent you use yourself.

## Models

The menu lists what Ollama Cloud offers, read from `https://ollama.com/v1/models`. You can add others by name under **Models**.

## Access levels

**Supervised**, **Auto-accept edits**, and **Full access** work. **Auto** and **Plan** don't.

## Limits

- You can't go back to an earlier turn.
- A steer stops the running turn.
- The **Usage** page doesn't show Ollama Cloud. Look in your Ollama account.
