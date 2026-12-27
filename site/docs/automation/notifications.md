---
title: Notifications
description: What Parallax tells you about on your computer and phone, and how to turn it on or off.
sources: [apps/desktop/src/renderer/alarms.ts, apps/desktop/src/renderer/notifications.tsx, apps/desktop/src/renderer/prefs.ts, apps/desktop/src/renderer/settings/GeneralSettings.tsx, relay/src/push.ts]
---

Parallax tells you when a thread finishes, fails, or needs you, so you don't have to watch it. On your computer, notifications come from the app, which has to be open. A phone can get them while the app is closed.

## What you're told about

| Notification | When |
| --- | --- |
| **Thread needs your input** | The agent asks a question or wants permission |
| **Thread finished** | The agent is done and waits on nothing |
| **Thread failed** | The turn ended with an error, which is shown |
| **Thread hit a usage limit** | With the time it goes on, if resuming is on |
| "Needs you", from an orchestrator | Its inbox has a new item for you |
| "Back from its snooze." | A snoozed thread returned to the list |
| "Needs you, so it woke early from its snooze." | A snoozed thread needs an answer now |

A thread counts as finished only when nothing is left to wait for. If its turn ended but it watches a pull request or waits for a subagent, you hear nothing yet.

You also get messages about the app itself, such as a lost connection to a computer or a failed update. They appear only inside the app.

Click a system alert, or the link in a message, to go to the thread or orchestrator.

## When you're not told

- The thread is on screen and the window is in front.
- The thread is archived. A snoozed one is quiet too, until it needs you or its snooze ends.
- The app is closed. A snooze that ends meanwhile isn't announced later. The thread is back in the list.

## Two kinds on your computer

| Setting | Default | What it does |
| --- | --- | --- |
| **System notifications** | On | An alert from macOS, Windows, or Linux, while Parallax isn't the window in front |
| **In-app notifications** | On | A message in the top right of the window |

Change them in **Settings > General**, under **Notifications**. Messages in the window close after 8 seconds, unless something went wrong or needs you. Up to four show at a time.

If no system alerts appear, check that your operating system allows Parallax to send them.

They cover the threads of every computer the app is connected to.

## On your phone

The Parallax phone app can get a notification when a thread needs you, finishes, or fails, also while the app is closed. This goes through Parallax Connect. The computer that runs the thread must be connected to it, with **Publish agent activity** turned on in **Settings > Sharing & access**. The thread's title and a preview are encrypted so that only your phone can read them.

See [Phone and browser](/docs/phone-and-browser).
