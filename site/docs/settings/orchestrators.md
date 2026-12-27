---
title: Orchestrators
description: Defaults for new orchestrators, and the settings of each one.
sources: [apps/desktop/src/renderer/settings/OrchestratorSettings.tsx, apps/desktop/src/renderer/OrchestratorPermission.tsx, apps/desktop/src/renderer/prefs.ts]
---

An orchestrator is an agent that leads other agents. This page lists its settings. How one works is in [Orchestrators](/docs/orchestrators).

Open **Settings > Orchestrators**. Choose **New orchestrators** for the defaults, or one of your orchestrators.

## New orchestrators

What the form for a new orchestrator starts with. You can change both in the form.

| Setting | Default | What it does |
| --- | --- | --- |
| **Full access** | On | It and its agents run without asking. Off, they stay in **Auto**, where the provider decides what is risky, and refuses that or asks you. See [Permissions](/docs/orchestrators/permissions). |
| **Autonomy** | **Routine** | Which of its agents' questions it answers for you: none with **Ask me**, the clearly settled ones with **Routine**, or all it can justify with **Full**. See [Questions and autonomy](/docs/orchestrators/questions). |

> [!WARNING]
> **Full access** is on unless you turn it off here or in the form. An orchestrator and every agent it starts can then run any command your user account can run, without asking you.

## One orchestrator

Each of your orchestrators has a page with its name, permissions, autonomy, base branch, landing, number of agents, API keys, and checks. Every one of these is explained, with its default, in [Settings and limits](/docs/orchestrators/settings).
