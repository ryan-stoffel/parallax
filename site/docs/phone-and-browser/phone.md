---
title: The phone app
description: What the Parallax phone app does, how it connects to your computers, and what stays on the desktop.
sources: [apps/mobile/src/App.tsx, apps/mobile/src/Onboarding.tsx, apps/mobile/src/Sidebar.tsx, apps/mobile/src/Thread.tsx, apps/mobile/src/Settings.tsx, apps/mobile/src/SettingsComputer.tsx, apps/mobile/src/routes.ts, apps/mobile/src/fleet.tsx]
---

The phone app shows the threads of all your computers in one list. You can read them, reply, approve commands and start new ones. It runs on iPhone and Android phones.

> [!NOTE]
> The app isn't in the App Store, TestFlight or Google Play. To use it today you [build it yourself](/docs/phone-and-browser/install-phone).

## Connect it to your computers

1. Open the app and sign in with the same Parallax account as your computers. Your browser asks you to allow Parallax twice: once to sign in, and once so your computers trust this phone.
2. The app connects to the computers on your account by itself.
3. Choose **Turn on notifications** or **Not now**.

If the account has no computers yet, the app shows the command that adds one.

If the app shows a 6-digit code, a computer [requires approval for new devices](/docs/computers/devices#require-approval-for-new-devices) or one of your computers runs an older version of Parallax. Compare the code on one of your computers and choose **Allow**, or run `npx plx-cli connect approve` there. You allow the phone once, and the other computers accept it from there. If the app shows **Finish signing in**, choose that first.

A computer that isn't on your account can be [paired on the same network](/docs/phone-and-browser/pair-phone). You still need to be signed in to use the app.

## What you can do

| Part | What it covers |
| --- | --- |
| Threads | Every thread on every connected computer, by day or by repository. Search, filter to one computer or repository, pin, rename, archive, and wake a snoozed one |
| Reading | Messages, the agent's steps, subagents, diffs, and the files a thread presents |
| Replying | Write or dictate, attach photos and files, and change the model, reasoning effort and access. **Steer** a running agent, or **Queue** a message for after |
| Answering | Allow or deny a command, answer the agent's questions, and give or decline a secret it asks for |
| Starting | A thread in any repository on any computer, a thread without a repository, or an orchestrator |
| Pull requests | Those linked to your threads, with their checks, diff and review. You can comment, approve and merge |
| Projects and usage | Your projects, and usage across computers |
| Sharing | **Share with guest** in a thread's menu makes a [guest link](/docs/phone-and-browser/guests) |

Pull requests use the GitHub sign-in on the computer, so you don't sign in to GitHub on the phone.

## The widget

A home screen widget shows recent threads and their state. On iPhone a Live Activity shows how many threads are working or need you, without their names. On Android a quiet ongoing notification does the same.

## Settings on the phone

**General** and **Appearance** are the phone's own: notifications, dictation, language and color scheme. **Connections** lists the phone's computers and lets you add one.

The other pages change a computer's settings, for every device that uses it. A picker at the top chooses the computer. They cover **Providers**, **Threads**, **Schedules**, **Source control**, **Scripts** and **Storage**, and **Computer use** on a Mac.

### A computer's page

Open **Connections** and tap a computer. There you can:

- See its status and the last connection error.
- Update Parallax on it when there's a newer release.
- See and reorder its [routes](/docs/computers/routes), or add an address. On iPhone, a route must be an IP address or a `.local` name.
- Make it the default computer for new threads.
- Choose **Reconnect**, or **Remove from this phone**.

The phone uses a computer's own network address when it can, and Parallax Connect otherwise. It doesn't use Tailscale addresses that a computer reports, and it never makes [direct connections over the internet](/docs/computers/routes#direct-connections-over-the-internet).

## Dictation

Your phone turns speech into text, on the phone where it can for your language, and otherwise through Apple's or Google's speech service. Your computers get the text, never the audio.

**Clean up dictation** in **General** is on by default. It has a small model from one of your computer's providers fix punctuation, remove filler words and restore code names.

## What stays on the desktop

- Installing a provider, or signing in to one through a terminal.
- Terminals, the built-in browser and the device panel.
- Keybindings, editors and other settings of the desktop app itself.

## If the phone was removed or made read-only

**Connections** says "This phone was removed" or "This phone is read-only". Its old key can't get full access back. Choose **Start over with a new key**, then allow the phone again on one of your computers.

## If a computer doesn't connect

Open **Settings**, tap the info button, then **Connection log**. **Copy log** copies it for a bug report. [Connection problems](/docs/help/connect) explains the messages.

## Sign out or delete the app

**Sign out** on the account page signs this phone out only, and removes its notification keys and recent threads. Your computers stay listed for the next sign-in. To take away the phone's access as well, [revoke it](/docs/computers/devices#take-a-device-off) on a computer.
