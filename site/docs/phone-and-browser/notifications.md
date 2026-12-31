---
title: Notifications
description: When your phone tells you about a thread, what the notification contains, and what has to be on.
sources: [apps/mobile/src/push.ts, apps/mobile/src/alerts.ts, apps/mobile/src/Settings.tsx, apps/mobile/src/androidPush.ts, relay/src/push.ts, daemon/src/relay.rs, docs/decisions/0100-encrypted-push.md]
---

The phone app can tell you when a thread on any of your computers needs you, finishes or fails.

## Turn them on

Choose **Turn on notifications** when you first set up the app, or later in **Settings > General**. Each kind has its own switch:

| Kind | When it comes |
| --- | --- |
| **Needs you** | An agent asks for approval or an answer, or a [guest](/docs/phone-and-browser/guests#suggested-messages) suggests a message |
| **Finished** | A thread finishes and stays finished for 30 seconds |
| **Failed** | A thread stops on an error and stays stopped for 30 seconds |

The 30 seconds keep an agent that carries on by itself from notifying you too early. **Send** beside **Test notification** shows one.

## While the app is open

The app watches your computers itself and shows the notification, with the thread's title and the start of the agent's reply. This works for about 30 seconds after you leave the app too.

## While the app is closed

Your computer tells the Parallax relay that something happened, and the relay sends a notification through Apple or Google. This needs:

- Parallax Connect on that computer, with a working connection.
- **Publish agent activity** on under **Settings > Sharing & access** there. It's on by default.
- A phone signed in to your Parallax account, with notifications allowed.
- A phone app that Apple's or Google's service accepts. An iPhone app [you signed yourself](/docs/phone-and-browser/install-phone#your-own-iphone) isn't one.

Below the switches, the phone says whether this works. "It also notifies while closed." means the relay took the phone. Otherwise it gives the reason:

| Message | What it means |
| --- | --- |
| Notifications are off for Parallax in iOS Settings. | Allow them in the phone's own settings. Android has its own version |
| This build can't get a push token. It needs the App ID's push capability. | The app was built without Apple's or Google's push service |
| Sign in to get notifications while Parallax is closed. | Sign in to your account on the phone |
| Parallax Connect isn't reachable, so notifications come only while the app is open. | The phone couldn't reach the relay. It tries again when you reopen the page |

A computer paired only on your network can't notify a closed app.

## What a notification contains

The relay, Apple and Google can read a fixed line, such as "A thread finished.", and the ids of the computer and the thread's run. The title and the start of the reply are encrypted on your computer and opened on your phone. If your phone can't open them, you see the fixed line.

An account can have up to 20 phones registered. A newer one replaces the oldest.
