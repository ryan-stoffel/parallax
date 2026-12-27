---
title: Settings and limits
description: Every setting of an orchestrator with its default, and the limits Parallax applies.
sources: [apps/desktop/src/renderer/settings/OrchestratorSettings.tsx, daemon/src/methods/orchestrator.rs, daemon/src/agents/wake.rs, daemon/src/agents/placement.rs, daemon/src/agents/packet.rs, daemon/src/context/mod.rs, daemon/src/board.rs, daemon/src/worktree/checks.rs]
---

**Settings > Orchestrators** has one page for new orchestrators and one for each orchestrator you have. A change applies to that orchestrator only. Subagents already running aren't restarted for it.

## New orchestrators

What the create form starts with. The form can change both.

| Setting | Default | Meaning |
| --- | --- | --- |
| **Full access** | On | Agents run commands and edit files without asking |
| **Autonomy** | **Routine** | Who answers subagents' questions |

## One orchestrator

### General

| Setting | Default | Meaning |
| --- | --- | --- |
| **Name** | The repository's folder name | The name in the sidebar. The integration branch keeps the name it was cut with |
| **Permissions** | From the form | Auto, or full access. **Give full access** can't be turned back. See [Permissions](/docs/orchestrators/permissions) |
| **Autonomy** | From the form | **Ask me**, **Routine**, or **Full**. See [Questions and autonomy](/docs/orchestrators/questions) |

### Git

Shown only for an orchestrator with a repository.

| Setting | Default | Meaning |
| --- | --- | --- |
| **Base branch** | The remote's default branch | Which branch is merged into the integration branch. Changing it doesn't move an integration branch, which is cut when you create the orchestrator |
| **Integration branch** | `parallax/<name>` | Where work lands. You can't change it |
| **Land automatically** | Off | Work lands without waiting for your approval. See [Approval](/docs/orchestrators/landing#approval) |

### Children

| Setting | Default | Meaning |
| --- | --- | --- |
| **Children at once** | 10 | How many subagents run together, from 1 to 100. More than that wait |
| **Allow API keys** | Off | Whether a subagent may run on an API key account, which is billed by use |

### Checks

| Setting | Default | Meaning |
| --- | --- | --- |
| **Checks command** | Empty | A command run after each landing. Empty means a clean merge is enough. See [Checks](/docs/orchestrators/landing#checks) |

## Limits

| Limit | Value |
| --- | --- |
| Subagents running at once | 10 by default, 100 at most, for each orchestrator |
| Wake-ups in a row with no message from you | 100, then they pause |
| Time Parallax gathers events before waking it | 2 seconds |
| Checks | 30 minutes, command of up to 4,096 bytes |
| A question, assumption, or answer | 4 KiB each |
| A memory proposal | 4 KiB |
| The memory index a subagent starts with | 8 KiB |
| A shared file | 1 MiB |
| All shared files, without history | 20 MiB |
| History and old versions | 2 GiB |
| A board item | 2 KiB of text, 20 threads, 20 files |
| What a fresh session starts from | 24 KiB, with up to 10 of your last messages |
| Repositories | One for each orchestrator |

Your computer's memory and your plan's usage limits are often reached before these. See [How many run at once](/docs/orchestrators/subagents#how-many-run-at-once).
