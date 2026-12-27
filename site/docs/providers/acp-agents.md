---
title: ACP agents
description: Add any agent that speaks the Agent Client Protocol, from the registry or by hand.
sources: [daemon/src/backend/acp.rs, apps/desktop/src/renderer/AddProviderDialog.tsx, daemon/src/providers.rs]
---

The Agent Client Protocol, ACP, is a common way for apps to run coding agents. If an agent speaks it, Parallax can run it.

## Add one from the registry

1. In **Settings > Providers**, choose **Add provider**.
2. Under **Or choose from ACP Registry**, search for the agent and choose **Add**.
3. Name it and finish.

What it needs depends on how the agent is published:

| Published as | What you need |
| --- | --- |
| An npm package | Node.js with `npx` |
| A Python package | `uvx` |
| A download | Install the program yourself, then give its full path |

**Add** can't be chosen when the agent has no build for your system.

## Add one by hand

1. Choose **Enter manually**. This opens the last step, with the name "ACP agent".
2. To give it another name and id, choose **Back**. You can change the name later, but not the id.
3. Give the program under **Binary path**, and under **Arguments** what makes it speak ACP, such as `acp`. Arguments are split at spaces, and quotes don't hold words together.
4. Add variables it needs under **Environment**.

## Sign in

If the agent tells Parallax how to sign in, its page has **Sign in**. Otherwise sign in with the agent's own program in a terminal.

## Access levels

| Level | What Parallax does |
| --- | --- |
| **Supervised** | Passes every request to you |
| **Auto-accept edits** | Allows edits, deletes, and moves. Passes the rest to you. |
| **Full access** | Allows every request |
| **Auto** and **Plan** | Only for agents that Parallax knows have such a mode |

> [!WARNING]
> These levels only work if the agent asks. An agent that is set up to run everything never asks, whatever you pick.

## What to expect

- The agent's own configuration, rules, and MCP servers load as usual.
- Parallax's [tools](/docs/agent-tools) are given to the agent too.
- A steer stops the running turn, and your message starts the next one.
- You can't go back to an earlier turn. A fork gets the conversation as text.
- Token counts show only if the agent reports them.
- When a turn ends and nothing waits, the agent's program stops. Your next message starts it again in the same session, if the agent can load one.
