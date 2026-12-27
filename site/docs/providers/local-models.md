---
title: Local models
description: Run Claude Code against a model server on your own computer or network.
sources: [daemon/src/providers.rs, apps/desktop/src/renderer/providerKinds.ts]
---

If you run a model on your own hardware, Parallax can use it. Claude Code is the agent, and your server answers in place of Anthropic. The conversation goes to your server and not to a model service. Tools the agent uses can still reach the network, and so can the two helpers below.

## What the server must do

- Offer Anthropic's Messages API. A server that only has OpenAI's API doesn't work.
- Support tool use, with a model that's good at it.
- List its models at `/v1/models`, or you add them by name.

## Set it up

1. Start your server.
2. Install Claude Code and Node.js, as for [Claude Code](/docs/providers/claude-code#requirements). You don't need a Claude subscription.
3. In **Settings > Providers**, choose **Add provider**, then **Local model**.
4. Change the variables if your server isn't at the default address:

| Variable | Default | Meaning |
| --- | --- | --- |
| `ANTHROPIC_BASE_URL` | `http://127.0.0.1:8080` | The server's address |
| `ANTHROPIC_AUTH_TOKEN` | `local` | Its token, if it checks one |

The address is seen from the computer the thread runs on. `127.0.0.1` on another computer is that computer.

## Keep everything local

Two small jobs use another model, even in a thread on your own server:

- Naming a new thread sends your first message, up to about 8,000 bytes of it, to the model in **Settings > Threads > Naming model**. The default is a Codex model, so if Codex is set up on that computer, the message goes to OpenAI. To stop it, turn off the naming model's provider on that computer in **Settings > Providers**. The thread is then named after your first words.
- Cleaning up dictation sends the text of what you said to a small model of Claude Code or Codex, if either is on on that computer. Turn off **Settings > General > Clean up dictation** to stop it.

## Problems

- No models are listed. Check that the address with `/v1/models` after it answers in a browser on that computer. Or choose **Add custom model** and give the model's id.
- Replies break off or tools fail. The model's context may be too small. Claude Code's instructions and tools take many thousand tokens before your message.
