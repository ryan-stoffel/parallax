---
title: Install, update and remove the parallax command
description: How to get parallax with the app or on its own, keep it current, and take it off again.
sources: [apps/desktop/src/main/command.ts, apps/desktop/src/main/main.ts, apps/desktop/src/renderer/settings/GeneralSettings.tsx, scripts/install-tui.sh]
---

The desktop app brings `parallax` with it. On a computer without the app, such as a server, install it on its own.

## With the app

| System | How it's installed | Where it is |
| --- | --- | --- |
| macOS | The app asks once, the first time you open it. macOS asks for your password | `/usr/local/bin/parallax` |
| Linux | By itself when you open the app | `~/.local/bin/parallax` |
| Windows | By itself when you open the app | `parallax.cmd` in `%LOCALAPPDATA%\Parallax\bin`, which is added to your `PATH` |

To install or remove it later, use the terminal command row in **Settings > General**.

- On macOS, move the app to your Applications folder first. A copy run from the disk image can't install the command.
- On Linux, `~/.local/bin` must be on your `PATH`. **Settings** says so if it isn't.
- On Windows, open a new terminal after the app adds it.

If something else named `parallax` is already in that place, the app leaves it alone.

## On its own

On macOS with Apple silicon, and Linux on x64 or arm64:

```sh
curl -fsSL https://raw.githubusercontent.com/ryan-stoffel/parallax/develop/scripts/install-tui.sh | sh
```

The script:

1. Downloads `plxd` from the newest nightly release, and checks its SHA-256 and that it runs.
2. Puts it in `~/.parallax-plxd`.
3. Links `~/.local/bin/parallax` to it.

It needs no administrator and doesn't change your shell's files. If `~/.local/bin` isn't on your `PATH`, it tells you.

There's no script like this for Windows. Install the app there.

`parallax` needs `git` for threads in a repository, and at least one [provider](/docs/providers) installed on the computer.

## Update

- With the app, `parallax` updates when the app does.
- On its own, run the install command again.

A `plxd` that's already running keeps its old version until it restarts, and the script tells you. If the computer has [a login service](/docs/computers/keep-running), wait until no agent is running, then restart it with:

```sh
~/.parallax-plxd/plxd service install
```

## Remove

If the app installed it, remove it in **Settings > General**. The app then doesn't put it back.

If you used the script, remove the link:

```sh
rm ~/.local/bin/parallax
```

`~/.parallax-plxd` holds `plxd` itself. If the computer has a login service, [remove that first](/docs/computers/keep-running#remove-it), then delete the folder. Your threads are in [the data folder](/docs/computers/data-folder), which neither step touches.

## Problems with the script

| Message | What to do |
| --- | --- |
| `parallax is already there and isn't this installer's` | Something else has that name, such as the command the app installed. Remove or move it, then run the script again |
| `The download's SHA-256 doesn't match` | Nothing was installed. Run it again |
| `The downloaded plxd doesn't run here` | Nothing was installed. [Report it](/docs/help/report) with your system and processor |
| `No Parallax build for` your system | There's no `plxd` for it. See [What works on which system](/docs/computers/platforms) |
