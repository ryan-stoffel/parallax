---
title: Notifications
description: What Parallax tells you about, where notifications show, and how to turn them off.
sources: [apps/desktop/src/renderer/alarms.ts, apps/desktop/src/renderer/notifications.tsx, apps/desktop/src/renderer/settings/GeneralSettings.tsx]
---

Parallax tells you when a thread needs you or stops, so you don't have to watch it.

## What you're told about

| Notification | When |
| --- | --- |
| **Thread needs your input** | An agent asks for permission or has a question |
| **Thread finished** | A turn ended, and the agent waits on nothing else |
| **Thread failed** | A turn ended with an error |
| **Thread hit a usage limit** | Your plan's limit stopped the turn |
| A snoozed thread is back | Its snooze ended, or it woke early because it needs you |
| An orchestrator needs you | It put something in your inbox |
| A computer lost or regained its connection | The app can't reach one of your computers |
| `plxd` is out of date | A computer runs a version the app can't fully work with |

You aren't told about the thread you're looking at, archived threads, or threads that are still snoozed.

## Where they show

- In the app, as a card at the top right. News such as a finished thread goes away after eight seconds. Failures, and threads that need you, stay until you close them or open the thread.
- As a notification of your system, only while the Parallax window isn't in front.

Choose a notification to open its thread.

The app must be open to send any. If you quit it, agents go on working, and you see what happened the next time you open the app.

## Turn them off

Both settings are in **Settings > General > Notifications** and are on by default.

| Setting | What it controls |
| --- | --- |
| **System notifications** | Notifications of your system |
| **In-app notifications** | The cards in the app about threads that finish, fail, or need you |

To quiet one thread, [snooze](/docs/threads/sidebar#snooze-a-thread) it.

If you see nothing from your system with the setting on, check that your system allows notifications from Parallax and that no focus mode hides them.
