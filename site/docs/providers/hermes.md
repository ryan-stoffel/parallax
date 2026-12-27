---
title: Hermes Agent
description: Run Nous Research's Hermes Agent in Parallax.
sources: [daemon/src/providers.rs, daemon/src/backend/acp.rs, apps/desktop/src/main/terminal.ts]
---

Hermes Agent is an open agent from Nous Research. Parallax runs it as an [ACP agent](/docs/providers/acp-agents), with the models and settings you gave it.

## Set it up

1. In **Settings > Providers**, choose **Add provider**, then **Hermes Agent**.
2. Choose **Install** if you don't have `hermes`.
3. Choose **Sign in**, which runs `hermes setup --portal` in a terminal. This connects it to Nous Portal.

The commands behind **Install** are:

```sh
curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash
```

```powershell
iex (irm https://hermes-agent.nousresearch.com/install.ps1)
```

If you already use Hermes with another model service, you don't have to sign in to the portal.

For a second setup, give the provider a folder of its own in the `HERMES_HOME` field.

## Access levels

| Level | Hermes's mode |
| --- | --- |
| **Supervised** | `default` |
| **Auto-accept edits** | `accept_edits` |
| **Full access** | `dont_ask` |

**Auto** and **Plan** don't work.

## Limits

You can't go back to an earlier turn, and a steer stops the running turn. The **Usage** page doesn't show Hermes Agent.
