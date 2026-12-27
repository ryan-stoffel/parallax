---
title: Automation
description: The ways Parallax starts or continues work without you, and where each one is described.
sources: [daemon/src/schedules.rs, daemon/src/pr_watch.rs, daemon/src/delegation.rs, daemon/src/agents/wake.rs, daemon/src/linked.rs, apps/desktop/src/renderer/alarms.ts]
---

An agent usually works because you sent it a message. Automation covers the other reasons: a time arrives, a web request comes in, a pull request changes, or another agent finishes. Use it for work that repeats, and for work that has to wait on something.

## What can start or continue work

| Trigger | What happens | Page |
| --- | --- | --- |
| A time or an interval | A saved prompt is sent to a thread, or starts a new one | [Schedules](/docs/automation/schedules) |
| A web request | The same, with details from the request in the prompt | [Webhooks](/docs/automation/webhooks) |
| News on a pull request | The thread that watches it is told about failed checks, comments, or conflicts | [Pull request watches](/docs/automation/pull-request-watches) |
| Another thread finishing | The thread that started it gets the result and goes on | [Delegation between threads](/docs/automation/delegation) |
| A thread on another computer finishing | The same, across computers | [Agents across computers](/docs/automation/other-computers) |

[What wakes what](/docs/automation/wake-ups) lists every event that can continue a thread, and what stops it.

## You set it up by asking

There's no form for creating a schedule or a watch. You tell an agent what you want in a normal message, and it uses Parallax's own tools to set it up. For example:

```text
Every weekday at 9:00, check for new dependency updates in this repository and
open a pull request if there are any.
```

```text
Watch this pull request and fix whatever CI or reviewers bring up.
```

The agent reports what it created. Scheduled tasks also appear in **Settings > Schedules**, where you can pause, run, or delete them. A watched pull request shows above the thread's message box, with a **Stop** button.

## Where it runs

Automation belongs to the computer it was set up on. A small background program, `plxd`, runs it there. It keeps going when you close the Parallax window. It doesn't run while that computer is asleep or off. See [Sleep, restarts, and being offline](/docs/automation/sleep-and-offline).

## What it can do

An automated message has the same access as any message in that thread, which is the access the thread has at that moment. Only a task that starts a fresh thread for each run [saves an access of its own](/docs/automation/schedules#see-and-manage-tasks). A schedule in a thread that runs without asking will run commands without asking, with nobody watching. A thread that asks for permission still asks, and waits until you answer. See [Permissions](/docs/threads/access).

Every run uses your provider account and counts toward its limits, as if you had sent the message.
