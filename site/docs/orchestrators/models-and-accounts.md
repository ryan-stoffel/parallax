---
title: Models and accounts
description: Which model and provider the orchestrator and its subagents run on, and what happens when a usage limit is reached.
sources: [daemon/src/agents/placement.rs, daemon/src/providers.rs, daemon/src/backend/claude.rs, daemon/src/methods/defaults.rs, daemon/src/mcp/thread.rs, apps/desktop/src/renderer/OrchestratorChat.tsx, apps/desktop/src/renderer/settings/OrchestratorSettings.tsx]
---

An orchestrator and its subagents can run on different models and providers. You choose the orchestrator's. The orchestrator chooses each subagent's, unless you tell it which to use.

## The orchestrator's model

Pick the model and effort in the composer under the orchestrator's chat, as in a thread. You can change the model between messages. The choice lasts until you change it.

The orchestrator plans, writes specs, and reviews diffs. A stronger model there affects every subagent's work, and it runs far fewer edits than they do.

If the computer has no default set for orchestrators, the first message runs on Claude Code: your signed-in Claude Code login first, then an Anthropic API key saved in Parallax.

## A subagent's model

With no instruction from you, a subagent runs on the computer's default provider and that provider's default model. The orchestrator can name a provider, model, and effort for each one it starts, so you can ask for what you want:

```text
Use Codex for the backend tasks and Claude Code for anything in the UI.
Do the migration at high effort. The rest can use the default.
```

To make it a rule, ask it to remember, or put it in the [brief](/docs/orchestrators/memory#the-brief).

Effort levels are `low`, `medium`, `high`, `xhigh`, and `max`. Not every model has all of them. See [Models and effort](/docs/providers).

## Which providers can run in an orchestrator

Every agent in an orchestrator runs in one of two modes, Auto or Full access. A provider that has no Auto mode works only in an orchestrator with [full access](/docs/orchestrators/permissions).

| Provider | Auto | Full access |
| --- | --- | --- |
| Claude Code | Yes | Yes |
| Codex | Yes | Yes |
| Cursor | Yes | Yes |
| OpenCode, Pi, Grok Build, Hermes Agent, Antigravity | No | Yes |
| Ollama Cloud, OpenRouter, local models | No | Yes |
| Any other agent you added over ACP | No | Yes |

If the orchestrator asks for a provider that lacks the mode, the start is refused with a message such as "OpenCode has no Auto. Set the orchestrator to Bypass to use it." Bypass is the internal name for full access.

## API keys

A subagent runs on your subscription login. It never starts on an API key account, and never falls back to one at a usage limit, unless you allow it.

To allow it, open **Settings > Orchestrators**, choose the orchestrator, and turn on **Allow API keys** under **Children**. API keys are billed by the provider for what they use, and an orchestrator can use a lot.

## When a limit is reached

Parallax decides where each new subagent starts, with fixed rules and no model involved:

1. It uses the provider the orchestrator asked for, or the default, if it's on, signed in, has the orchestrator's mode, and has room left in every usage window it reports.
2. If that one is out of room, it uses another account of the same kind that serves the model, picking the one with the most room. This needs a second account of that provider. See [Providers](/docs/providers).
3. If only usage limits stand in the way, the subagent waits, and its row says why: "Waiting for Claude Code quota, resets at 3:40 PM PDT".

A waiting subagent starts by itself when there's room. Parallax checks when another subagent ends, when the orchestrator's settings change, and every 30 seconds. To start it at once on the provider it was meant for, open it and choose **Resume now** or send it a message. To drop it, choose **Cancel**.

A provider that reports no limits always counts as having room.

A subagent that hits a limit in the middle of its work continues once the limit resets. Subagents in an orchestrator always do this, whatever **Resume after a usage limit** says for your other threads.
