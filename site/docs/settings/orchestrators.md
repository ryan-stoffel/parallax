---
title: Orchestrators
description: Defaults for new orchestrators, and the settings of each one.
sources: [apps/desktop/src/renderer/settings/OrchestratorSettings.tsx, apps/desktop/src/renderer/OrchestratorPermission.tsx, apps/desktop/src/renderer/prefs.ts]
---

An orchestrator is an agent that leads other agents. This page lists its settings. How one works is in [Orchestrators](/docs/orchestrators).

Open **Settings > Orchestrators**. Choose **New orchestrators** for the defaults, or one of your orchestrators.

## New orchestrators

What the form for a new orchestrator starts with. You can change it in the form.

| Setting | Default | What it does |
| --- | --- | --- |
| **Full access** | On | It and its agents run without asking. Off, they stay in **Auto**, which asks before risky commands. |
| **Autonomy** | **Routine** | Which of its agents' questions it answers for you |

Autonomy has three levels:

| Level | Who answers |
| --- | --- |
| **Ask me** | You answer every question |
| **Routine** | It answers what its memory or the code clearly settles, and asks you the rest |
| **Full** | It answers everything it can justify |

## One orchestrator

| Setting | What it does |
| --- | --- |
| **Name** | Its name in the sidebar |
| **Permissions** | **Give full access** lets it and its agents run without asking. This can't be turned back. |
| **Autonomy** | As above, for this one |
| **Base branch** | The branch its integration branch is made from, and that its pull request goes to |
| **Integration branch** | Where its agents' work lands. You can't change it. |
| **Land automatically** | Its agents' work lands without waiting for your approval |
| **Children at once** | How many of its agents run together, from 1 to 100. More wait in a queue. |
| **Allow API keys** | Whether its agents may use a stored API key. Off unless you turn it on. |
| **Checks** | A command that runs after each landing, for up to 30 minutes. Empty means that a merge without conflicts is enough. |

The Git settings and **Checks** show only for an orchestrator with a repository.
