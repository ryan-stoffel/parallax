---
title: Sleep, restarts, and being offline
description: What happens to threads, schedules, webhooks, and watches when a computer sleeps, restarts, or loses its connection.
sources: [daemon/src/schedules.rs, daemon/src/service.rs, daemon/src/service/systemd.rs, daemon/src/agents/mod.rs, daemon/src/agents/resume.rs, daemon/src/pr_watch.rs, daemon/src/linked.rs, relay/src/host.ts]
---

Threads and automation run on the computer they belong to, in a background program named `plxd`. This page says what goes on, what waits, and what's lost in each case.

## You close the app

Nothing stops. `plxd` is a separate program that your operating system starts for you. Agents, schedules, webhooks, and watches go on. Only [notifications](/docs/automation/notifications) on that computer stop, since the app sends those.

| System | When `plxd` runs |
| --- | --- |
| macOS | While you're logged in |
| Windows | From when you log in |
| Linux | From when the computer starts, also while nobody is logged in, if the system allows it |

On Linux this needs a systemd setting called lingering, which Parallax tries to turn on. If it can't, `plxd` runs only while you're logged in, and `sudo loginctl enable-linger $USER` turns it on. See [Keep a computer running](/docs/computers/keep-running).

## The computer sleeps

Everything on that computer stands still. Parallax doesn't keep the computer awake. When it wakes:

| What | After waking |
| --- | --- |
| A working agent | Goes on. If its connection to the provider was cut, the turn may fail, and you can send it a message to continue |
| An interval schedule | Runs once if it came due, within about a minute |
| A time of day | Runs if it's 10 minutes late or less, otherwise skipped until the next one |
| A watched pull request | Is read again within a couple of minutes. News from that time still arrives, because Parallax compares it with what the agent was told last |
| A webhook through Parallax Connect | Requests from up to the last 24 hours arrive in order |
| A webhook on your network | Requests from that time are lost |
| A usage limit that has reset | The thread goes on if **Resume after a usage limit** is on. It's off by default. An orchestrator's threads always go on |

For work that has to happen on time, use a computer that stays on, or change its energy settings.

## The computer or Parallax restarts

A restart ends the agents' programs, but not the threads. Everything that was written to the chat and to the worktree stays.

| What | After a restart |
| --- | --- |
| A thread that was working | Is marked as interrupted. With **Continue threads after restarts** on, it goes on by itself |
| Queued messages of an ordinary thread | Wait until you press **Resume** |
| An orchestrator | Is told which subagents were cut off, and goes on |
| Schedules, webhooks, watches, and waiting merges | Go on as before |
| Results that hadn't reached the thread that waits for them | Are delivered |

**Continue threads after restarts** is in **Settings > Threads** and is off by default. An update of Parallax also restarts `plxd`. See [Update Parallax](/docs/start/updates).

## The internet is down

Agents need their provider, so a turn fails or waits, depending on the provider. Only a model that runs on your own computer keeps working. Pull request watches allow for eight failed reads in a row, about a quarter of an hour, and then end. The agent has to start them again.

## You're offline, but the computer isn't

Nothing changes for the work. Your app or phone shows the last state it knew, and catches up when it's connected again.

## Another computer is away

A thread that waits for work on another computer keeps waiting, and tries again until that computer is back. New work for a computer that's away is refused with an error.
