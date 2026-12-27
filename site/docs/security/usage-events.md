---
title: Usage events
description: What the desktop app reports about its use, what it never includes, and how to turn it off.
sources: [apps/desktop/src/main/telemetry.ts, site/public/privacy.html, README.md]
---

The installed desktop app sends a few counts to PostHog, an analytics service, so Parallax's developer can tell how many installs are in use. You can turn this off.

`plxd`, `parallax` in a terminal, the phone app and the browser client send no usage events.

## What's sent

| Event | What it says |
| --- | --- |
| `app_active` | The app is in use |
| `prompt_sent` | You sent a prompt from the app, and whether it started a thread or followed one up |
| `tokens_used` | How many tokens each model used in an hour, and the cost if the provider reported one. Only while you're signed in |

Each has the app's version and channel, the system, the processor type, and an id.

- Signed in, the id is a SHA-256 hash of your account's id. It's the same on all your devices, so events under it show one account's activity over time.
- Signed out, it's a random id made for the install.

No event has your name, your email address, a file path, a prompt or code. PostHog receives your IP address with the request, as any server does, and discards it. It keeps each event for a year.

## Turn it off

Set `DO_NOT_TRACK=1` in the environment the app starts in. Nothing is sent from then on.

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
