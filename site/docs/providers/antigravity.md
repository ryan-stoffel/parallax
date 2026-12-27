---
title: Antigravity
description: Run Google's Antigravity agent in Parallax on macOS, Linux, or Windows.
sources: [daemon/src/providers.rs, apps/desktop/src/renderer/AddProviderDialog.tsx, apps/desktop/src/main/terminal.ts]
---

Google offers a server that lets other apps run its Antigravity agent. Parallax runs that server as an [ACP agent](/docs/providers/acp-agents).

## Set it up

1. In **Settings > Providers**, choose **Add provider**.
2. Search the ACP Registry for Antigravity and choose **Add**.
3. For **Binary path**, give the full path of `agy_acp_server.par`. If you want Parallax to install it in the next step, give only the name, `agy_acp_server.par`.
4. On macOS and Linux, choose **Install** if it isn't installed. This downloads version 1.3.0 from Google into `~/.local/opt/agy-acp-server`.
5. Choose **Sign in** and follow Google's steps.

On Windows, Parallax can't install it. Download the archive that the ACP Registry links to, and set **Binary path** to the program in it.

`GEMINI_` and `GOOGLE_` variables in your shell are ignored. To use one, add it under **Environment**. For a second account, give the provider a folder in the `GEMINI_HOME` field.

## Limits

- **Supervised**, **Auto-accept edits**, and **Full access** work by answering what the agent asks. **Auto** and **Plan** don't work.
- You can't go back to an earlier turn, and a steer stops the running turn.
- The **Usage** page doesn't show Antigravity.
