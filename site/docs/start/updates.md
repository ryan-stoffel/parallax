---
title: Updates and release channels
description: How the app, plxd, and your agents' own programs get updated, and what the nightly and stable channels are.
sources: [apps/desktop/src/main/updater.ts, apps/desktop/src/renderer/Update.tsx, apps/desktop/src/renderer/updateEverything.ts, apps/desktop/src/renderer/settings/AboutSettings.tsx, apps/desktop/src/renderer/settings/GeneralSettings.tsx, .github/workflows/release.yml, scripts/install-tui.sh]
---

Parallax looks for updates by itself and tells you when there is one. Nothing is downloaded or installed until you say so, unless you turn on automatic downloads or automatic provider updates.

## Update the app

The update button is at the bottom of the sidebar, next to your profile. When an update is out, it shows a download icon with a dot. Hover it to see what's new.

1. Choose the update button. The **Updates available** window lists everything that can be updated.
2. Uncheck what you don't want now.
3. Choose **Update all**, or the button that shows how many you selected.
4. If the Parallax app is among them, it downloads and then Parallax restarts, after everything else is done.

You can close the window while it works. A release that is already downloaded also installs when you quit Parallax.

The window can list:

- The Parallax app on this computer.
- `plxd` on your other computers.
- Claude Code and Codex on each connected computer.

Restarting `plxd` stops the threads that are running on that computer. The window says how many and offers **Continue threads after restarts**. With it, a thread that was working is told to continue where it left off. The box starts as the computer's own setting has it, which is off until you turn it on, here or in **Settings > Threads**. Queued messages wait until you choose **Resume** either way.

You can also check yourself in **Settings > About** with **Check for updates**.

### When Parallax checks

It checks when it starts, every 30 minutes, and when you bring its window to the front.

### Update settings

These are in **Settings > General**, under **Updates**.

| Setting | Default | What it does |
| --- | --- | --- |
| **Download updates automatically** | Off | Downloads a new release as soon as it's out, so updating only restarts the app |
| **Check for provider updates** | On | Checks each computer's Claude Code and Codex every 30 minutes and lists them under the update button |
| **Update providers automatically** | Off | Updates Claude Code and Codex as soon as a new release is found. Running threads keep going |

## Where updates don't come from the app

| Installed with | How to update |
| --- | --- |
| The AUR package | Update `parallax-nightly-bin` with your AUR helper |
| The terminal-only script | Run its [install command](/docs/start/install#only-the-terminal-version) again |

On Linux the app can update itself only when it runs as an AppImage.

## Release channels

| Channel | What it is |
| --- | --- |
| Nightly | A build of the newest code. A new one is published when there are changes and the last nightly is at least six hours old. |
| Stable | One nightly, chosen and published again as a standard release. GitHub marks the newest one Latest. |

The download link, the install commands, and the AUR package give you the nightly, named Parallax (Nightly). The stable release is a separate download, named Parallax. See [Install the stable release](/docs/start/install#install-the-stable-release).

A nightly build updates to newer nightlies, and a stable build to newer stable releases. The channel is part of the build you installed, and no setting changes it. To change channel, install the other build. On Windows, it replaces the one you have. Both use the same data folder, and an older build can't always open data that a newer one changed. See [Threads don't load after an install](/docs/computers/updates#threads-dont-load-after-an-install).

## Version numbers

A version is the time it was built, in UTC, such as `2612.12709.10530-nightly`:

- `2612` is the year and month, December 2026.
- `12709` is a 1, then the day and hour: the 27th, 09 hours.
- `10530` is a 1, then the minute and second: 05 minutes, 30 seconds.

Your version is in **Settings > About**. Choose it to copy it, for example for a bug report.

## Problems

- The update button offers nothing. Check in **Settings > About**. If it says "Parallax is up to date", there is no newer build for your system.
- It says "Updates work only in the AppImage." This copy of the Linux app isn't running as an AppImage. Update it the way you installed it.
- Another computer stays on an old `plxd`. It has to be connected to be updated. Open **Settings > Computers** and see [Updating connected computers](/docs/computers/updates).
