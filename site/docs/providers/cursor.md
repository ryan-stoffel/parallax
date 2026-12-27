---
title: Cursor
description: Run Cursor's agent in Parallax through the Cursor SDK.
sources: [daemon/src/backend/cursor_sdk.rs, daemon/src/backend/node_sdk.rs, daemon/src/methods/cursor.rs, daemon/src/providers.rs, daemon/src/methods/usage/cursor.rs]
---

Parallax runs Cursor's agent through the Cursor SDK. You don't need the Cursor app or its command line program.

## Requirements

- Node.js 22.13 or newer
- npm, to install the SDK

Choose **Install** on Cursor's page. `plxd` puts the SDK in the `tools` folder of its data folder.

## Sign in

1. Choose **Sign in**. Your browser opens Cursor's page.
2. Approve the sign-in within five minutes. After that, Settings stops waiting and you start again.

To use a Cursor API key instead, add a variable named `CURSOR_API_KEY` under **Environment**. It's used instead of the browser sign-in. A `CURSOR_API_KEY` in your shell is ignored.

## Models

The menu lists Cursor's models. A model's reasoning level is part of its name, such as High, so there's no separate reasoning menu.

## Access levels

| Level | What happens |
| --- | --- |
| **Supervised** | Not available, because Cursor can't ask you |
| **Auto-accept edits**, **Plan** | Work |
| **Auto** | Cursor decides which actions are safe and refuses the others |
| **Full access** | Runs everything |

## What doesn't work

- Going back to an earlier turn
- Adding a message to a running turn. A steer stops the turn, and your message starts the next one.
- `/compact`

## Limits and usage

Cursor doesn't say when a limit resets. If you turned on [automatic resuming](/docs/threads/usage-limits#resume-by-itself), `plxd` tries again after 15 minutes and then less and less often.

The **Usage** page can show what you used in Cursor. It reads that from Cursor's website with the sign-in of the Cursor desktop app on that computer, so the app must be installed and signed in there.
