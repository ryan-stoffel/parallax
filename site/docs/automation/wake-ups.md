---
title: What wakes what
description: Every event that can continue a thread without a message from you, and what pauses or prevents it.
sources: [daemon/src/agents/wake.rs, daemon/src/agents/resume.rs, daemon/src/agents/mod.rs, daemon/src/pr_watch.rs, daemon/src/schedules.rs, daemon/src/dispatcher/dispatch.rs, crates/parallax-store/src/settings.rs]
---

A thread's turn ends, and later something happens that the agent should know about. Parallax then starts a new turn with a message of its own. That is a wake-up. This page lists what causes one, so you can tell why a thread started working again.

## Events that wake a thread

| Event | Which thread | Needs a setting |
| --- | --- | --- |
| A delegated task or a child thread ends | The thread that started it | No |
| A thread on another computer ends | The thread that started it | The other computer must accept agents |
| A subagent finishes, fails, or asks a question | Its orchestrator | No |
| News on a watched pull request | The thread that watches it | No |
| A pull request was merged by Parallax, or couldn't be | The thread that asked | No |
| A scheduled task or webhook runs | The thread it belongs to, or a new one | No |
| A usage limit resets | The thread that hit it | **Resume after a usage limit**, off by default. Always on for orchestrators' threads |
| Parallax starts again after it was cut off | Threads that were working | **Continue threads after restarts**, off by default. Orchestrators always go on |
| Something other than Parallax kills the agent's program while it works, on macOS or Linux | The same thread, once. If it's killed again before a turn finishes, it stays stopped | No |
| A command that the agent left in the background ends | The same thread | No. This depends on the provider |

You find the two settings in **Settings > Threads**. See [Settings](/docs/settings).

## Events that don't

- Opening a thread, or connecting from another device.
- A comment on a pull request that is linked to the thread but not watched.
- A thread that you started yourself finishing. Only the thread that started another one hears about it.
- The end of a thread's snooze. It returns to the list, and you get a notification.

## How wake-ups arrive

- **During a turn**, news waits until the turn is over. It never interrupts the agent.
- **Several at once** are put together. Results from threads that end within two seconds of each other come as one message.
- **After a restart**, results that hadn't been delivered yet are delivered.

A thread that waits on something says so in the sidebar. **Monitoring** means a watched pull request. **Waiting** means background work. The line above the message box says what it is, and has a **Stop** button.

## What pauses them

These pause wake-ups from finished threads until you send the thread a message:

- You stopped the thread.
- One hundred wake-ups happened in a row without a message from you.
- A wake-up couldn't start the agent, for example because its provider is signed out.

An orchestrator's chat shows a notice when this happens.

Pull request watches and schedules have limits of their own. See [Pull request watches](/docs/automation/pull-request-watches#when-it-ends) and [Schedules](/docs/automation/schedules#limits).

## Settled and archived threads

| Thread | What happens |
| --- | --- |
| Settled or archived | Its pull request watches end |
| An archived orchestrator | Its watches and schedules go on. News brings it back into the list, with the reason |
