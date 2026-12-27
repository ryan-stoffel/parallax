---
title: Queue and steer
description: Send messages while an agent works, change their order, and stop a turn.
sources: [apps/desktop/src/renderer/QueueStrip.tsx, apps/desktop/src/renderer/WaitingBar.tsx, apps/desktop/src/renderer/Composer.tsx, daemon/src/agents/actor.rs, daemon/src/backend/codex/app_server.rs, daemon/src/backend/cursor_sdk.rs, daemon/src/backend/opencode.rs, daemon/src/backend/acp.rs]
---

You don't have to wait for an agent to finish before you write to it. A message you send while it works either waits in a queue or steers the work that is under way.

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Queue a message

Press <kbd>Enter</kbd> while the agent works. The message waits and becomes the next turn. Use the queue for follow-up work: "then update the changelog".

Waiting messages show over the message box under **Queued**. The first one is marked **Next turn**. For each message you can:

| Action | What it does |
| --- | --- |
| Edit | Changes its text. Its images stay. |
| Drag, or the up and down buttons | Changes the order |
| **Steer now** | Gives it to the agent now, ahead of the queue |
| Cancel | Removes it |

The queue is stored on the thread's computer, so it survives closing the app and restarting `plxd`.

## Steer

Press <kbd>Mod</kbd>+<kbd>Enter</kbd> while the agent works. The message goes into the running turn. Steer to correct course: "use the existing helper instead".

What that does to the turn depends on the provider:

| Provider | What a steer does |
| --- | --- |
| Claude Code, Codex | The message joins the running turn |
| Cursor, OpenCode, ACP agents | The turn is stopped, and your message starts the next one |

A steer can't change the model or the reasoning. A message that does waits for the turn to end.

If [Send shortcut](/docs/settings/general) is set to <kbd>Mod</kbd>+<kbd>Enter</kbd>, steering is <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd>.

## Stop

Press <kbd>Escape</kbd> in the message box, or choose **Stop**. The agent stops, and what it changed so far stays in the folder.

Stopping also:

- holds the queue, which then says **Paused**;
- stops the threads and tasks this thread's agent started;
- puts your message back in the box if the agent hadn't answered it yet.

Send a message to continue.

## A paused queue

The queue pauses after you stop a turn, and after `plxd` restarts. Choose **Resume** to let it go on. Until then, nothing in it is sent.

A restart is different for the agent itself. With **Settings > Threads > Continue threads after restarts** on, a thread that was working continues on its own. The setting is off by default, and each computer has its own.

## Waiting on something else

An agent can end its turn while something it started is still going, such as a command in the background, a subagent, or a pull request it watches. A line over the message box then reads **Running**, **Monitoring**, or **Waiting**, and names what it waits on. The agent picks up again when one of them ends or changes. **Stop** ends them all.
