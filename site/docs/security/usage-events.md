---
title: Usage events
description: What the desktop app reports about its use (telemetry), and how to turn it off.
sources: [apps/desktop/src/main/telemetry.ts, site/public/privacy.html, README.md]
---

The installed desktop app sends usage events, also called telemetry, to PostHog, an analytics service. They tell Parallax's developer how many installs are in use and how much they do. You can turn this off.

`plxd`, `parallax` in a terminal, the phone app and the browser client send no usage events. Neither does an app you built yourself and run with `pnpm dev`.

## What's sent

| Event | When | What it says |
| --- | --- | --- |
| `app_active` | When you open the app, each time you sign in, and once a day while it runs | The app is in use |
| `prompt_sent` | Each time you send a prompt from the app | Whether it started a thread or followed one up |
| `tokens_used` | Every hour, and a minute after you open the app. Only while you're signed in | For each past hour and each model: the model's name, the tokens in and out, the tokens read from and written to its cache, their total, and the cost if the provider reported one |

Every event also has:

- The app's version, and whether it's a stable or a nightly one.
- The system, and the processor type.
- Whether you're signed in to a Parallax account.
- An id. Signed in, it's a SHA-256 hash of your account's id. It's the same on all your devices, so events under it show one account's activity over time. Signed out, it's a random id made for the install.

`tokens_used` counts more than this computer. It has the usage on every computer that the app is connected to through your account, including what you started from your phone or a terminal. The hours of all of them go under your account's id, without saying which computer they came from. Hours that couldn't be sent go later, and so do hours from while you were signed out.

No event has your name, your email address, a file path, a prompt or code. PostHog receives your IP address with the request, as any server does, and discards it. It keeps each event for a year.

## Turn it off

Set `DO_NOT_TRACK=1` in the environment the app starts in. An app that starts with it sends no usage events at all.

### macOS

An app opened from the Dock doesn't read your shell's settings. Run this, then quit Parallax and open it again:

```sh
launchctl setenv DO_NOT_TRACK 1
```

It lasts until you restart the Mac. Run it again then.

### Windows

Run this, sign out of Windows and in again, then open Parallax:

```powershell
setx DO_NOT_TRACK 1
```

### Linux

Start the AppImage with the variable set, or add it to the environment your desktop session uses:

```sh
DO_NOT_TRACK=1 ./Parallax.AppImage
```

Use your AppImage's own file name.

`DO_NOT_TRACK=0` counts as not set.
