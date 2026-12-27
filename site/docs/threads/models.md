---
title: Models and reasoning
description: Pick a thread's model, how hard it thinks, its context window, and its speed.
sources: [apps/desktop/src/renderer/ModelMenu.tsx, apps/desktop/src/renderer/EffortMenu.tsx, apps/desktop/src/renderer/catalog.ts, daemon/src/backend/claude.rs, daemon/src/backend/codex.rs, daemon/src/backend/cursor_sdk.rs]
---

Two menus under the message box set which model answers and how it works. What you pick goes with your next message, so you can change it at any time.

## Pick a model

Choose the model's name, or type `/model`. The menu lists the models of every provider that is turned on for this computer.

- Type to search.
- The icons at the side filter the list by provider. The star shows your favorites.
- Choose the star on a model to make it a favorite. Favorites are kept in this app, for each computer.
- A provider with more than one account shows an **Account** switch above its models.
- **New** marks a model that was released, or that Parallax first saw, in the past week.

The lists come from the providers themselves, so they match what your accounts can use. **Settings > Providers** hides models, reorders them, and adds ones by name. See [Providers](/docs/providers#models).

New threads start on the model in **Settings > Threads > Model**, or on the repository's own in **Settings > Projects**.

## Change the model in a thread

Pick another model and send your next message. The transcript shows a line where the model changed.

- Within one provider account, the agent keeps its full context.
- On another provider or account, a new session starts. It gets the conversation as text, without the steps the agent took, cut to about 64 KiB. The first message and the newest turns are kept.

Some threads can't change provider. An orchestrator can only use providers that can run one.

## Reasoning

Choose the gauge, or type `/effort`.

| Level | Meaning |
| --- | --- |
| **Low** | A little thought first |
| **Medium** | Thinks it over |
| **High** | Digs in on the hard parts. This is the default. |
| **Extra high** | Takes its time on the hardest parts |
| **Max** | Everything the model offers |

A model shows only the levels it takes. Higher levels take longer and use more of your plan.

| Provider | Reasoning in Parallax |
| --- | --- |
| Claude Code, Codex | The levels above, by model |
| Cursor | None. Cursor's models carry their effort in the name. |
| OpenCode and ACP agents | None. Set it in the agent's own configuration, if it has one. |

## Context window

Where a model offers a choice, the same menu has **Context window**.

| Provider | Choices |
| --- | --- |
| Claude Code | 200K or 1M tokens |
| Codex | 272K or 872K tokens |

A larger window lets a thread run longer before the provider has to summarize it, and each request can use more of your plan.

## Fast mode

| Provider | Name in the menu | Choices |
| --- | --- | --- |
| Claude Code | **Fast mode** | **On** or **Off**, on the models that have it |
| Codex | **Speed** | **Fast** or **Standard** |

`/fast` switches it from the keyboard. Fast answers sooner and uses more of your plan. The provider sets the price.

## Problems

- **No models available.** No provider is ready on this computer. Check **Settings > Providers**.
- A provider is dimmed or missing in an open thread. This thread can't move to it, or the provider is turned off.
- The menus can't be opened while the agent works. The computer's `plxd` is older than the app. Update it.
