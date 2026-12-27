---
title: Pi
description: Run the Pi agent in Parallax.
sources: [daemon/src/providers.rs, apps/desktop/src/renderer/providerKinds.ts, apps/desktop/src/main/terminal.ts]
---

Pi is a small coding agent that works with several model services. Parallax runs it through `pi-acp`, an adapter that makes it an [ACP agent](/docs/providers/acp-agents).

## Requirements

- The `pi` program. **Install** installs it with npm, on macOS and Linux into `~/.local`.
- Node.js with `npx`, which downloads the adapter when it first runs

## Sign in

1. Choose **Login**. Pi opens in a terminal.
2. Type `/login` and follow its steps, then quit Pi.

You can also set an API key in Pi's own configuration in `~/.pi/agent`.

## Versions

| **Version** | Adapter | Program |
| --- | --- | --- |
| **1.0**, the default | `pi-acp@0.0.34` | `pi` |
| **0.x** | `pi-acp@0.0.27` | `pi-0.73` |

Pick **0.x** only if you still use an old Pi under that name.

**Binary path** for Pi is the path of `pi` itself, not of the adapter.

## Limits

- Parallax can only answer what Pi asks. If Pi runs a command without asking, **Supervised** doesn't stop it.
- **Auto** and **Plan** don't work, you can't go back to an earlier turn, and a steer stops the running turn.

## Problems

- **Pi has no usable models.** Run `pi` and use `/login`, or set an API key in `~/.pi/agent`. Then choose **Refresh**.
