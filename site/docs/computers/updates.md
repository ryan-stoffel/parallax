---
title: Updating connected computers
description: How plxd on your other computers stays on the app's version, and what to do when an update fails.
sources: [apps/desktop/src/main/hostUpdate.ts, daemon/src/self_update.rs, apps/desktop/src/renderer/updateEverything.ts, apps/desktop/src/main/installPlxd.ts, apps/desktop/src/main/hosts.ts]
---

When you update the app, it updates `plxd` on this computer, and then brings `plxd` on your other computers up to the same version. You don't need to visit each one.

## The computer you update the app on

Updating the app restarts `plxd` on this computer, so it runs the app's version.

> [!WARNING]
> Without a login service, that stops agents that are running here, on every system. Wait for them first.

On macOS and Linux with a [login service](/docs/computers/keep-running), the app waits until no agent is running before it restarts `plxd`.

## Your other computers

After an update, once `plxd` on this computer runs the app's version, the app looks at every connected computer. If the `plxd` there is older, the app asks it to update, once each time you open the app.

The other computer downloads the release from GitHub, checks its SHA-256, and checks that it runs. It then waits until no agent is working before it restarts into the new version, unless you choose [to update now](#update-now). The app reconnects by itself. An update asked for this way never moves a computer to an older version.

| How the computer is connected | What the app does |
| --- | --- |
| Parallax Connect, same network, Tailscale | Asks `plxd` there to update itself |
| SSH | The same. If that `plxd` is too old to update itself, the app installs the new one over SSH once no agent is running |

This needs the installed app. A development build doesn't update other computers.

## Update now

**Update all** updates the app, `plxd` on each connected computer, and the agents' command-line tools, all from one window. See [Updating Parallax](/docs/start/updates) for the app itself.

> [!WARNING]
> An update you start this way restarts `plxd` on the other computers straight away, which interrupts threads that are running there. The window says how many first.

For an SSH computer, **Update plxd** on its card in **Settings > Computers** does the same for that one. It asks before it goes ahead.

## A computer with its own app

A computer that has the Parallax app also updates through that app. On macOS and Linux without a login service, its app replaces a `plxd` it started when the version isn't its own, whether that's older or newer. So don't open an older stable app on a computer that has run a nightly: [its threads won't load](#threads-dont-load-after-an-install).

## When an update fails

| Message | What to do |
| --- | --- |
| `plxd` there is too old to update itself. Update Parallax on that computer | Open Parallax there and update it |
| `plxd` there is too old to update itself. On that computer, run… | Run `npx plx-cli connect --channel nightly` there instead of the command it shows. See below |
| `plxd` didn't come back within 3 minutes of restarting | Check the computer is on. Look at [its log](/docs/help/logs) |
| `plxd` restarted, but it's still the old version | Something else starts an older `plxd` there. Run `plxd service status` and check the program it names |

> [!WARNING]
> The command in that message, `plx setup`, also turns on the [Tailscale switch](/docs/computers/network#tailscale), which gives every untagged device of your Tailscale user full access to that computer. `plx connect` updates `plxd` without that.

The notice has a button to try again. If nothing helps, run this on that computer. It puts the computer on your account and installs `plxd` from the newest nightly. If agents are working there, it [asks before it stops them](/docs/reference/plx#while-agents-are-working):

```sh
npx plx-cli connect --channel nightly
```

If your computers run the stable release, read [which channel to use](/docs/reference/plx#which-channel-to-use) first.

## Threads don't load after an install

An older `plxd` can't open threads that a newer one has saved. This can happen when you open an older stable app on a computer that ran a nightly, or use `plx connect --allow-older`. You then see one or more of these:

- Threads on that computer don't load, or something you do there fails with "the project store is unavailable".
- The computer is no longer reachable through Parallax Connect.
- [`plxd.log`](/docs/help/logs) says "could not open the project store", and that the database is newer than this build supports.

Your threads are still there. The older `plxd` leaves the database as it was. Install the nightly again:

- If the computer has the Parallax app, install the [nightly app](/docs/start/install) and open it. On Windows, [stop `plxd`](/docs/computers/keep-running#stop-plxd) before you open it.
- If it has only `plxd`, run this on it:

```sh
npx plx-cli connect --channel nightly
```

## Versions that don't match

A small difference is fine: the two sides agree on what both understand, and newer features stay hidden for the older computer. If they can't understand each other at all, the card says to update `plxd` or to update the app.
