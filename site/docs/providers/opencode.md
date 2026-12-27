---
title: OpenCode
description: Run OpenCode in Parallax, with a server Parallax starts or one of your own.
sources: [daemon/src/backend/opencode.rs, daemon/src/providers.rs, apps/desktop/src/renderer/providerKinds.ts, apps/desktop/src/main/terminal.ts]
---

OpenCode is an open agent that works with many model services. Parallax runs it with the services and settings you set up in OpenCode.

## Requirements

You need the `opencode` program, version 1.x. **Install** installs it with npm. On macOS and Linux it goes into `~/.local`.

`plxd` talks to OpenCode with `curl`, which macOS and Windows include. A small Linux server may need it installed.

## Sign in

Choose **Sign in**. Parallax runs `opencode auth login` in a terminal on that computer. There you pick a model service and give its key.

## Use your own server

OpenCode runs as a server. By default Parallax starts one for each run, reachable only from that computer and protected by a password, and stops it afterwards.

To use a server that runs already:

1. Set **Server URL** to its address, starting with `http://` or `https://`.
2. If it has a password, set **Server password**. It's kept in the keychain.

The thread's folder must exist on the computer that server runs on.

## OpenCode 2.x

Set **Version** to **2.x** to run the `opencode2` program instead. Install it yourself. It runs as an [ACP agent](/docs/providers/acp-agents), so the server settings don't apply.

## Access levels

OpenCode has every level but **Auto**.

| Level | Commands | File edits |
| --- | --- | --- |
| **Supervised** | Asks | Asks |
| **Auto-accept edits** | Asks | Allowed |
| **Plan** | Asks | Refused |
| **Full access** | Allowed | Allowed |

Below **Full access**, OpenCode can't start its own subagents.

## What doesn't work

- Going back to an earlier turn
- Adding a message to a running turn. A steer stops the turn, and your message starts the next one.
- OpenCode's own questions. It's told to go on without an answer, so ask it to write its questions as a message.
- The reasoning menu. Set reasoning in OpenCode's configuration.
