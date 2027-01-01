---
title: Keep plxd running
description: Make plxd start when the computer does, so its threads, schedules and remote access don't wait for the app.
sources: [daemon/src/service.rs, daemon/src/service/launchd.rs, daemon/src/service/systemd.rs, daemon/src/service/task_scheduler.rs, daemon/src/main.rs, apps/desktop/src/main/hosts.ts, packages/plx/src/scripts.mjs]
---

`plxd` keeps running when you quit the app. It stops when the computer shuts down, and by default nothing starts it again until you open Parallax. For a computer you reach from elsewhere, or one with [schedules](/docs/automation), set it up as a login service.

## Is it set up already?

| How you set the computer up | Login service |
| --- | --- |
| `plx connect`, the terminal command from **Add computer** | Yes |
| `plx connect add` from another computer | Yes |
| The **Tailscale** switch in the app | Yes, in the packaged app |
| Publishing it in the app's **Settings > Parallax Connect** | No |
| Adding it over SSH | No |

To check, run the copy of `plxd` in your home folder:

```sh
~/.parallax-plxd/plxd service status
```

```powershell
& "$env:USERPROFILE\.parallax-plxd\plxd.exe" service status
```

It prints whether the service is installed, loaded and running, which `plxd` it runs, and whether that `plxd` answers.

If the file isn't there, a service can still exist that runs another copy. Ask with the app's [terminal command](/docs/terminal/install) instead: `parallax service status`.

## Set it up

On a computer on your account, run this once. It installs `plxd` with its service, and signs you in again:

```sh
npx plx-cli connect --channel nightly
```

If your computers run the stable release, read [which channel to use](/docs/reference/plx#which-channel-to-use) first.

On a computer that already has `~/.parallax-plxd/plxd`, such as one you added over SSH, run:

```sh
~/.parallax-plxd/plxd service install
```

If `plxd` is already running outside the service, it says so and stops. Add `--replace` to take over from it.

> [!WARNING]
> `--replace` restarts `plxd`, which stops its running agents. `plx connect` [asks first](/docs/reference/plx#while-agents-are-working).

Once a service exists, the app keeps it on the app's version. It waits until no agent is running before it restarts it.

## What it installs

No system needs an administrator for this. The service belongs to your user.

| System | What it is | When it runs |
| --- | --- | --- |
| macOS | A LaunchAgent, `~/Library/LaunchAgents/io.github.ryan-stoffel.parallax.plxd.plist` | From when you log in. macOS restarts it if it stops |
| Linux | A systemd user service, `~/.config/systemd/user/io.github.ryan-stoffel.parallax.plxd.service` | From startup, before you log in, if lingering is on. systemd restarts it after 5 seconds |
| Windows | A scheduled task named `io.github.ryan-stoffel.parallax.plxd` | From when you log in. Windows checks every 5 minutes and starts it again if it stopped |

On macOS and Windows, a computer that restarts and waits at its login screen isn't running `plxd` yet.

### Lingering on Linux

Lingering lets a user's services run with nobody logged in. The install turns it on. If it can't, it prints a warning, and `plxd` stops when you log out. Turn it on yourself:

```sh
sudo loginctl enable-linger "$USER"
```

Linux needs systemd for the service. On a system without it, start `plxd serve` with whatever starts your other programs.

## Remove it

```sh
~/.parallax-plxd/plxd service uninstall
```

```powershell
& "$env:USERPROFILE\.parallax-plxd\plxd.exe" service uninstall
```

If that file isn't there, use `parallax service uninstall`. This stops `plxd` and removes the service. Your threads and settings stay. The next time you open the app, it starts `plxd` as usual.

If the **Tailscale** switch is on, the app sets the service up again. Turn the switch off first.

## Stop plxd

Quitting the app doesn't stop `plxd`. You need to stop it before you copy, move or delete [the data folder](/docs/computers/data-folder).

> [!WARNING]
> Stopping `plxd` stops the agents that are working on this computer. Wait until they're done.

First quit the app, and `parallax` in any terminal. They start `plxd` again when they find it gone. So does an app on another computer that reaches this one over SSH.

### With a login service

[Remove the service](#remove-it), which stops `plxd` too. Ending the process isn't enough, because the service starts it again. To go back, run the same command with `install` instead of `uninstall`.

### Without one, on macOS and Linux

`plxd` writes its process id in `plxd.lock`. After a crash that number can belong to another program, so look first:

```sh
ps -o pid=,args= -p "$(cat ~/.parallax/plxd.lock)"
```

If the line shows `plxd serve`, stop it:

```sh
kill "$(cat ~/.parallax/plxd.lock)"
```

It shuts down cleanly. If there's no such file, or `ps` prints nothing, `plxd` isn't running. With `PLXD_DATA_DIR`, the file is in that folder.

### Without one, on Windows

Windows has no way to ask `plxd` to finish first, so this ends it at once. Removing the login service ends it the same way.

1. List what's running, in PowerShell:

   ```powershell
   Get-CimInstance Win32_Process -Filter "Name = 'plxd.exe'" | Format-List ProcessId, CommandLine
   ```
2. Find the one whose command line has `serve` in it, and end it by its number:

   ```powershell
   Stop-Process -Force -Id 1234
   ```

## Keep the computer awake

A sleeping computer runs nothing, whatever starts `plxd`. Set your system's power settings so a computer you rely on doesn't sleep.
