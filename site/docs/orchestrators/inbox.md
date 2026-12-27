---
title: The Orchestrator tab
description: See what each subagent is doing, what's waiting for you, and the orchestrator's plan.
sources: [apps/desktop/src/renderer/OrchestratorHome.tsx, apps/desktop/src/renderer/SidePanel.tsx, apps/desktop/src/renderer/alarms.ts, daemon/src/methods/inbox.rs]
---

The **Orchestrator** tab is the first tab in the side panel when an orchestrator is open. It's the place to look when you come back: a line at the top sums up the state, such as "2 threads need you, 1 working, 3 to review".

It has three cards: **Threads**, **Plan**, and **Context**. Click a card's title to fold it.

## Threads

Every subagent appears once, in the group that matters most.

| Group | What's in it |
| --- | --- |
| **Needs you** | A question, a permission request, a failure you haven't opened, or work that waits for your approval to land |
| **Working** | Subagents running now |
| **To review** | Finished, and you haven't opened it yet |
| **Earlier** | Finished, and you've opened it. Folded by default |

Click a row to open that subagent's chat. Opening a finished one moves it to **Earlier**.

**To review** is about what you have read, not about the orchestrator's review. The orchestrator reviews finished work without waiting for you.

### What can need you

| It says | What to do |
| --- | --- |
| A question, with what the subagent assumed | **Keep its pick**, or type another answer. See [Questions](/docs/orchestrators/questions) |
| "Wants to run", with a tool and a command | Allow or deny it. See [Permissions](/docs/orchestrators/permissions) |
| Ready to land, waiting for your approval | **Land** it, **See changes**, or **Send back** with a note. See [Approval](/docs/orchestrators/landing#approval) |
| A conflict or failing checks that came back twice | Open the subagent, or tell the orchestrator how to fix it. See [When landing fails](/docs/orchestrators/landing#when-landing-fails) |
| "The orchestrator proposes these checks" | Confirm or change them in settings. See [Checks](/docs/orchestrators/landing#checks) |
| Wake-ups paused | Send the orchestrator any message. See [Subagents](/docs/orchestrators/subagents#what-happens-when-one-finishes) |
| A failure | Open the thread to see why, then resume it or tell the orchestrator what to do |

## Plan

**Plan** shows the orchestrator's board: what's under way, what's next, and what's at risk. The orchestrator writes it, and it's empty until work starts. See [Board and shared files](/docs/orchestrators/board-and-context).

## Context

**Context** lists every shared file the orchestrator keeps. Click one to read it. The **Knowledge** tab shows the same material sorted by kind.

## Notifications

When something new needs you, Parallax shows a notification with the orchestrator's name and "Needs you:" followed by the text. Its **Open orchestrator** action takes you there. Whether it shows inside the app, as a system notification, or both is set in **Settings > General > Notifications**. See [Notifications](/docs/automation/notifications).

An orchestrator you archived or settled comes back to the sidebar when a subagent finishes or needs you.

## The side panel in an orchestrator

**Orchestrator** and **Knowledge** are always the first two tabs. The **+** button adds others: Changes, Agents, Terminal, Files, Device, Pull requests, and Browser. With a subagent open, the panel stays on the orchestrator, so you can move between subagents without losing your place.
