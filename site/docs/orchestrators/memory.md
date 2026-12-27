---
title: Memory
description: What an orchestrator and its agents remember, how entries are added, and how to edit, promote, or remove them.
sources: [daemon/src/methods/memory.rs, daemon/src/context/memory.rs, daemon/src/context/stale.rs, daemon/src/context/corrections.rs, daemon/src/context/you_sync.rs, daemon/src/mcp/memory.rs, apps/desktop/src/renderer/Knowledge.tsx, apps/desktop/src/renderer/MemoryPanel.tsx, apps/desktop/src/renderer/MiniPrompt.tsx]
---

Memory is a set of short notes that agents read before they work, so you don't have to repeat yourself. It's kept as plain Markdown files outside your repository. You see and change it in the **Knowledge** tab of the side panel.

## What's in the Knowledge tab

| Section | What it holds |
| --- | --- |
| **To review** | Proposals that wait for you to accept or dismiss |
| **Brief** | The goal, scope, and constraints. You write it. Parallax gives agents no tool that changes it |
| **Memory** | Entries, grouped as **Preferences**, **Conventions**, **Decisions**, and **Gotchas** |
| **Unused or stale** | Entries that may no longer hold |
| **Documents** | Longer files the orchestrator keeps |

The review sections and documents show only when there's something in them. Only orchestrators have a Knowledge tab. The repository's memory shows in the Knowledge tab of every orchestrator on that repository.

## The brief

The brief is the one file every subagent gets in full. Use it for what must hold for all the work: what you're building, what's out of scope, and rules such as "no new dependencies".

Click **Write the orchestrator's goal, scope, and constraints** to start it, or **Edit** to change it. The orchestrator can propose a change to the brief, and it waits in **To review**. Its tools refuse to change the brief directly.

## Three scopes

Every entry belongs to one scope.

| Scope | Who reads it |
| --- | --- |
| **Orchestrator** | This orchestrator and its subagents |
| **Repo** | Every orchestrator and thread in the repository |
| **You** | Every orchestrator you have, in any repository |

Threads outside an orchestrator read only the **Repo** scope.

## How entries are added

- **You tell the orchestrator.** "Remember that we deploy on Fridays" is saved at once, in the scope that fits, and it confirms in one line.
- **A subagent proposes one.** Its orchestrator checks it against what's already there and saves or drops it.
- **The orchestrator proposes one.** It waits in **To review** for you.
- **A thread outside an orchestrator proposes one.** It also waits for you in **To review**, in the Knowledge tab of any orchestrator on that repository.

In **To review**, **Accept** saves a proposal, **Edit** lets you change it first, and **Dismiss** drops it. If an entry with that name already exists, you're asked whether to **Replace** it.

Agents are told to save lasting facts only: preferences, conventions, decisions and why they were made, and traps to avoid.

## Change memory in plain words

The box at the bottom of the Knowledge tab takes a change in plain words, such as "we moved off Jest, use Vitest". It goes to the orchestrator, which finds the entries it affects and proposes a rewrite of each. The rewrites wait in **To review**.

You need to have started the orchestrator first. The message uses its model unless you pick another under the box, and the orchestrator then keeps the one you picked.

## Edit an entry yourself

Open an entry to **Edit** or **Delete** it. When an entry changes or is deleted, Parallax messages every subagent that's running and may have read it, so they don't go on with the old version.

### Move an entry to a wider scope

An entry's **Promote to Repo** or **Promote to You** button copies it up one scope: from the orchestrator to the repository, or from the repository to you.

## Entries that may be out of date

An entry moves to **Unused or stale** when either is true:

- No agent has read it for 60 days.
- It names a path in backticks, such as `src/billing/` or `src/api.ts`, that no longer exists on the branch. Parallax checks this after each landing. Only a path with a `/` in it counts, so a name alone, such as `Cargo.toml`, isn't checked.

**Keep** leaves it in memory. **Retire** deletes it.

## How agents use it

A subagent starts with the brief and an index of entry titles, and reads the full text of the entries it needs. The index can be up to 8 KiB. Past that, some entries are left out of it, and Parallax asks the orchestrator to merge entries that overlap.

A proposal can be up to 4 KiB, with a title of up to 256 bytes.

## Across your computers

Orchestrator and repository memory stay on the computer they were made on. The **You** scope syncs between your computers that are signed in to the same Parallax account, have approved each other, and let agents work on them. See [Agents across computers](/docs/automation/other-computers).

> [!NOTE]
> Memory is read by every agent in its scope. Don't put passwords, tokens, or keys in it. Use [saved secrets](/docs/agent-tools/secrets) instead.
