---
title: Schedules
description: Have Parallax send a prompt at a set time or on an interval, and manage the tasks you have.
sources: [daemon/src/schedules.rs, daemon/src/mcp/triggers.rs, daemon/src/dispatcher.rs, apps/desktop/src/renderer/settings/ScheduleSettings.tsx, apps/desktop/src/renderer/settings/shared.ts]
---

A scheduled task is a prompt that Parallax sends by itself. Use one for work that repeats, such as a morning summary, a nightly check, or a weekly cleanup.

A task has three kinds of trigger: an interval, a time of day, or a webhook. This page covers the first two. See [Webhooks](/docs/automation/webhooks) for the third.

## Create one

Ask an agent, in the thread where the work belongs:

```text
Every weekday at 09:00, summarize the pull requests that were merged yesterday.
```

```text
Every 30 minutes, check whether the staging deploy has finished. Delete the
schedule once it has.
```

The agent creates the task and tells you when it runs next. If you don't see a next run time in its answer, look in **Settings > Schedules**.

Any agent that has Parallax's tools can do this, in a thread or in an orchestrator. See [MCP tool reference](/docs/agent-tools/mcp-reference).

## When it runs

| Trigger | Example | Rules |
| --- | --- | --- |
| Interval | Every 60 minutes | At least one minute. The first run is one interval after you create it |
| Time of day | 09:00 on weekdays | 24-hour time, on the days you name, or every day |

A time of day uses the time zone of the computer the task lives on, not of the device you're looking at it from.

There's no cron syntax, no "first Monday of the month", and no task that runs once. For a single run, ask for a schedule and tell the agent to delete it after the first run, as in the example above.

## Where each run goes

| Set up | Each run |
| --- | --- |
| In a thread (the default) | Posts into that same thread, so the agent keeps the conversation's context |
| In a thread, with a fresh thread for each run | Starts a new thread with the repository, model, effort, and access that the first thread had when you set this up |
| In an orchestrator | Goes to the orchestrator, whichever session it's on. If you archived the orchestrator, the run brings it back into the list |

To get a fresh thread for each run, say so:

```text
Every night at 02:00, run the full test suite and report failures. Use a fresh
thread for each run.
```

Choose the same thread for work that builds on what came before. Choose fresh threads for work that repeats from zero, because a thread that gets a message every hour fills its context.

### When the last run is still working

Parallax doesn't check whether the last run is done before it starts the next one.

- **With a fresh thread for each run**, a new thread starts even if the last one is still working.
- **In one thread or an orchestrator**, runs that come due while it's busy queue up, and each is sent after the one before.

> [!WARNING]
> An interval that's shorter than the work keeps adding threads or prompts, and each one uses your plan or API credit. There's no setting that limits this.

To keep runs from piling up:

- Choose an interval that's clearly longer than the work, or a time of day.
- Tell the agent in the prompt to stop at once if an earlier run is still working. Agents can look at the other threads on the computer. Each run still costs a little.
- For a task that waits for something, have the agent delete the schedule when it's done.
- Pause the task in **Settings > Schedules** if runs do pile up. That stops new ones. Threads that have started and prompts that are already queued go on, so stop those yourself.

## What the agent gets

Each run sends the saved prompt, word for word. The prompt should say everything the agent needs, above all with a fresh thread for each run, since that agent has seen nothing else.

## See and manage tasks

Open **Settings > Schedules**. It lists the tasks on every connected computer. With several computers, choose one at the top to see only its tasks.

Each task shows its title, the start of its prompt, its trigger, and its state:

| State | Meaning |
| --- | --- |
| Next run in 5m | It's on, and when it runs next |
| Paused | It's off and won't run |
| Listening | It's a webhook, ready for requests |
| Not scheduled | It's on, but has no next run |
| Last run succeeded | The last prompt was sent |
| Last run failed | The last prompt couldn't be sent, followed by the reason |
| Last run running | The last prompt is on its way |

"Succeeded" means that Parallax delivered the prompt. It doesn't say whether the agent did the work. Open the thread for that.

You can:

- **Pause or resume** a task with its switch. A resumed task starts from now, and nothing is made up for the time it was off.
- **Run now**, also while it's paused. The next run of an interval then moves to one interval from now. Webhook tasks have no such button.
- **Delete** a task. This happens at once, without a confirmation.

You can't change a prompt or a time in Settings. Ask an agent instead, for example "change the 9:00 schedule to 8:30". Agents can list, change, pause, run, and delete every scheduled task on the computer, not only those of their own thread.

Changing a prompt or a time doesn't change a task's access:

- A task in a thread or an orchestrator saves no access of its own. Each run uses the access that the thread or orchestrator has at that moment. If you give the thread full access later, its schedules run with full access too.
- A task that starts a fresh thread for each run uses the access that was saved when it was set up.

## Missed runs

| What happened | What Parallax does |
| --- | --- |
| A time of day was missed by 10 minutes or less | Runs it late |
| A time of day was missed by more than 10 minutes | Skips it and waits for the next one |
| An interval came due while the computer slept | Runs once after it wakes, then goes on from there |
| The run couldn't be recorded | Tries again a minute later |
| The prompt couldn't be delivered, for example because the thread was deleted | Marks the run as failed, with the reason, and waits for the next one |

Deleting a thread or an orchestrator doesn't delete its schedules. They stay, and every run fails until you delete them in **Settings > Schedules**. A task that uses a fresh thread for each run goes on working and starting threads, even after you delete the thread you created it in.

A restart can't make the same run happen twice.

## Limits

- An interval is at least one minute.
- A prompt is at most 64 KiB, and a title at most 200 bytes.
- A task lives on one computer. It doesn't move to another one when its own is offline.
