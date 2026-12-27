---
title: Updating connected computers
description: How plxd on your other computers stays on the app's version, and what to do when an update fails.
sources: [apps/desktop/src/main/hostUpdate.ts, daemon/src/self_update.rs, apps/desktop/src/renderer/updateEverything.ts, apps/desktop/src/main/installPlxd.ts, apps/desktop/src/main/hosts.ts]
---

When you update the app, it brings `plxd` on your other computers up to the same version. You don't need to visit each one.

## What happens by itself

After an update, once `plxd` on this computer runs the app's version, the app looks at every connected computer. If the `plxd` there is older, the app asks it to update, once each time you open the app.

The other computer downloads the release from GitHub, checks its SHA-256, and checks that it runs. It then waits until no agent is working before it restarts into the new version. The app reconnects by itself.

`plxd` never moves to an older version. It never updates while an agent is in the middle of a turn, unless you ask it to.

| How the computer is connected | What the app does |
| --- | --- |
| Parallax Connect, same network, Tailscale | Asks `plxd` there to update itself |
| SSH | The same. If that `plxd` is too old to update itself, the app installs the new one over SSH once no agent is running |

This needs the installed app. A development build doesn't update other computers.

## Update now

Update all updates the app, `plxd` on each connected computer, and the agents' command-line tools, all from one window. See [Updating Parallax](/docs/start/updating) for the app itself.

> [!WARNING]
> An update you start this way restarts `plxd` on the other computers straight away, which interrupts threads that are running there. The window says how many first.

For an SSH computer, Update plxd on its card in Settings > Computers does the same for that one. It asks before it goes ahead.

## A computer with its own app

A computer that has the Parallax app also updates through that app. Its app keeps the version of `plxd` it came with, and replaces an older one.

## When an update fails

| Message | What to do |
| --- | --- |
| `plxd` there is too old to update itself. Update Parallax on that computer | Open Parallax there and update it |
| `plxd` there is too old to update itself. On that computer, run… | Run the command it shows |
| `plxd` didn't come back within 3 minutes of restarting | Check the computer is on. Look at [its log](/docs/help/logs) |
| `plxd` restarted, but it's still the old version | Something else starts an older `plxd` there. Run `plxd service status` and check the program it names |

The notice has a button to try again. If nothing helps, run the setup again on that computer. It installs the newest release, and stops the agents running there:

```sh
npx plx-cli connect
```

## Versions that don't match

A small difference is fine: the two sides agree on what both understand, and newer features stay hidden for the older computer. If they can't understand each other at all, the card says to update `plxd` or to update the app.
