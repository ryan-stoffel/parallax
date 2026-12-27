---
title: Start an orchestrator
description: Create an orchestrator, give it its first task, and set what new ones start with.
sources: [apps/desktop/src/renderer/NewThreadPicker.tsx, apps/desktop/src/renderer/NewOrchestratorForm.tsx, apps/desktop/src/renderer/OrchestratorChat.tsx, apps/desktop/src/renderer/prefs.ts, apps/desktop/src/renderer/Sidebar.tsx, daemon/src/agents/orchestrator.rs]
---

You create an orchestrator once for a repository or a body of work, then keep giving it tasks in the same chat. You need a repository in Parallax and a provider that can run one. See [Models and accounts](/docs/orchestrators/models-and-accounts).

## Create one

1. Press <kbd>Cmd</kbd>+<kbd>N</kbd> on macOS or <kbd>Ctrl</kbd>+<kbd>N</kbd> on Windows and Linux. The **New thread in** picker opens.
2. Press <kbd>Tab</kbd>, or click **Orchestrator** at the top.
3. Pick a repository under **New orchestrator in**. To go back to an orchestrator you already have, pick it under **Continue**.
4. Fill in the form and click **Create orchestrator**.

| Field | Default | What it sets |
| --- | --- | --- |
| **Choose icon** | The standard icon | The icon in the sidebar and in the orchestrator's header |
| **Name** | The repository's folder name | Its name, and the name of its integration branch |
| **Workspace** | The repository you picked | The repository it works on. It can be on any computer you're connected to, and the orchestrator and its subagents run there |
| **Autonomy** | **Routine** | Which of its subagents' questions it answers itself. See [Questions](/docs/orchestrators/questions) |
| **Full access** | On | Whether its agents run commands and edit files without asking. See [Permissions](/docs/orchestrators/permissions) |

> [!WARNING]
> **Full access** is on in the form unless you change the default. With it on, every agent in the orchestrator runs commands as you, without asking. You can turn full access on later, but you can't turn it off for an orchestrator that has it.

### Pick with the keyboard

In the picker, type to search. Every word you type must appear in the repository's name or path.

| Key | What it does |
| --- | --- |
| <kbd>Tab</kbd> | Switch between **Thread** and **Orchestrator** |
| <kbd>Up</kbd>, <kbd>Down</kbd> | Move through the list |
| <kbd>Page Up</kbd>, <kbd>Page Down</kbd> | Move further at once |
| <kbd>Home</kbd>, <kbd>End</kbd> | Go to the first or last row, while the search box is empty |
| <kbd>Enter</kbd> | Pick the highlighted row |
| <kbd>Cmd</kbd> or <kbd>Ctrl</kbd> with <kbd>1</kbd> to <kbd>9</kbd> | Pick one of the first nine rows |
| <kbd>Esc</kbd> | Close the picker |

**Picker options** sorts repositories by **Recently used**, **Name**, or **Date added**, turns on **Compact rows**, and can also list your orchestrators while **Thread** is selected.

## Give it work

The chat opens empty, with the line "Describe a feature or a bug and the orchestrator starts an agent on it. Send several back to back to run them together."

Your first message starts it. You don't have to wait for it to finish before you send the next one. Messages you send while it works are queued, and it starts a subagent for each task you describe.

Good first messages name an outcome and any limits. For example:

```text
Add CSV export to the invoices page of acme-web. Match the filters the table is using.
Also fix the date picker, which shows yesterday for anyone west of UTC.
Don't add a new dependency for either.
```

That's two tasks, so it starts two subagents. You can also ask for agents directly, such as "start two subagents on Claude Code and one on Codex", and it starts those.

Parallax cuts the integration branch, where the work comes together, from your remote's default branch when you create the orchestrator. The branch menu under the composer changes the base branch. That doesn't move the integration branch. It changes which branch is merged in from then on. See [Landing work](/docs/orchestrators/landing#the-integration-branch).

### Tell it how to work

An orchestrator reads instructions from these places:

- Your repository's own files, such as `AGENTS.md` and `CLAUDE.md`.
- The **Brief** in its Knowledge tab, which only you write. See [Memory](/docs/orchestrators/memory#the-brief).
- What it and you have saved to [memory](/docs/orchestrators/memory).
- The instructions of the [Project](/docs/orchestrators/projects) it's in, if it's in one.

To save something while you chat, say so: "Remember that we deploy on Fridays". It saves it at once and confirms in one line.

## Change what new ones start with

**Settings > Orchestrators > New orchestrators** sets the **Autonomy** and **Full access** that the form starts with. They start as **Routine** and on. The form can still change both for each orchestrator.

## The orchestrator's menu

Right-click an orchestrator in the sidebar, or open its menu, for these actions.

| Action | What it does |
| --- | --- |
| **Rename…** | Changes its name. The integration branch keeps its old name |
| **Change icon…** | Changes its icon |
| **Full access…** | Gives its agents full access. Shown only while it doesn't have it |
| **Autonomy…** | Changes who answers its subagents' questions |
| **Fresh session** | Starts a new session on its next message. See [Start a fresh session](/docs/orchestrators/stop-and-recover#start-a-fresh-session) |
| **Delete…** | Deletes it and everything its agents did. See [Delete an orchestrator](/docs/orchestrators/stop-and-recover#delete-an-orchestrator) |

You can pin, settle, and archive an orchestrator like any thread. One that's settled or archived comes back by itself when a subagent finishes or needs you, when one of its schedules runs, or when a pull request it watches changes.

## If it doesn't start

- **"No account can run the orchestrator yet. Sign in to Claude Code, or add an API key, then try again."** No provider on that computer is ready. Sign in to one under [Providers](/docs/providers).
- **The repository isn't in the list.** Add it first. An orchestrator also needs the computer that holds the repository to be connected.
- **"This host's plxd can't run an orchestrator yet"** The computer runs an older version of Parallax. [Update it](/docs/computers).
