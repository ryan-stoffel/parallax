---
title: Grok Build
description: Run xAI's Grok Build agent in Parallax.
sources: [daemon/src/providers.rs, daemon/src/backend/acp.rs, apps/desktop/src/renderer/AddProviderDialog.tsx, apps/desktop/src/main/terminal.ts]
---

Grok Build is xAI's coding agent. Parallax runs its `grok` program as an [ACP agent](/docs/providers/acp-agents).

## Set it up

1. In **Settings > Providers**, choose **Add provider**.
2. Search the ACP Registry for Grok Build and choose **Add**. It has no card of its own.
3. Name it and finish.
4. Choose **Install** if you don't have `grok`. On macOS and Linux this runs xAI's installer. On Windows it uses npm.
5. Choose **Sign in**, which runs `grok login` in a terminal.

The commands behind **Install** are:

```sh
curl -fsSL https://x.ai/cli/install.sh | bash
```

```powershell
npm install -g @xai-official/grok
```

`XAI_` variables in your shell are ignored. To use a key, add the variable under **Environment**.

## Access levels

| Level | Works |
| --- | --- |
| **Supervised**, **Auto-accept edits** | Yes. Parallax answers what Grok asks, or passes it to you. |
| **Full access** | Yes. Grok starts with its option to approve everything. |
| **Auto**, **Plan** | No |

## Limits

- You can't go back to an earlier turn.
- A steer stops the running turn.
- The **Usage** page doesn't show Grok Build.
