---
title: The plx command
description: Every plx command, option and exit code.
sources: [packages/plx/src/cli.mjs, packages/plx/src/connect.mjs, packages/plx/src/doctor.mjs, packages/plx/src/web.mjs, packages/plx/package.json, scripts/connect.sh]
---

`plx` sets a computer up for [Parallax Connect](/docs/computers/connect) from a terminal, and checks an installation. It's the npm package `plx-cli`, and needs Node.js 20 or newer.

Run it without installing it:

```sh
npx plx-cli connect --channel nightly
```

Or install it, and use the short name:

```sh
npm install -g plx-cli
plx connect --channel nightly
```

## Commands

| Command | What it does |
| --- | --- |
| `plx connect` | Signs you in, installs `plxd` with its [login service](/docs/computers/keep-running), and adds this computer to your account |
| `plx connect add <ssh destination>` | Does the same on another computer, over SSH. You sign in here |
| `plx connect approve` | Approves a device that's waiting. If none is, shows a [setup code](/docs/computers/connect#the-setup-code) to type on the new device |
| `plx connect status` | Shows the account, the relay, the routes and the approved devices, tests a real connection through the relay, and lists the last try at each of your other computers |
| `plx connect trace <id>` | Shows [one try at connecting](/docs/help/logs#find-out-where-a-connection-stopped) from this computer's logs, and where it stopped |
| `plx connect unlink` | Turns the relay off here, but keeps the computer on your account. **Network access** stays on |
| `plx connect remove` | Signs you in, and takes this computer off your account. **Network access** and the login service stay on |
| `plx doctor` | [Checks Parallax](/docs/help/doctor) on this computer, and offers to fix what it can |
| `plx web verify [url]` | Compares the hosted browser client with a release. See [below](#check-the-browser-client) |

## Options

| Option | Goes with | What it does |
| --- | --- | --- |
| `--channel stable` or `nightly` | `connect`, `connect add` | Which release to install. Without it, a computer that has `plxd` stays on its channel, and a new one gets the newest stable release. See [below](#which-channel-to-use) |
| `--allow-older` | `connect`, `connect add` | Replaces `plxd` even with an older one. See [below](#go-back-to-an-older-release) |
| `--stop-agents` | `connect`, `connect add` | Restarts `plxd` without asking, even while agents are working there. See [below](#while-agents-are-working) |
| `--no-browser` | `connect`, `connect add`, `connect remove` | Shows a link and a short code to sign in on any device. `plx` does this by itself over SSH, or with no display or terminal |
| `--device=<key>` | `connect`, `connect add` | The device whose **Allow** is enough. The command that the app's **Add computer** shows you has it filled in |
| `--user <user>` | `connect add`, `add` | The SSH user. You can also write `user@` before the destination |
| `--port <port>` | `connect add`, `add` | The SSH port |
| `--json` | `connect status`, `devices` | Prints JSON instead of a table |
| `--agent claude` or `codex` | `doctor` | Which agent to hand over to, without asking |
| `--model <model>` | `doctor` | The model that agent uses |
| `--release <tag>` | `web verify` | The release to compare with |
| `-h`, `--help` | | Shows the help |
| `-v`, `--version` | | Shows the version of `plx` |

[What the command changes](/docs/computers/connect#what-the-command-changes) lists everything `plx connect` leaves on a computer, and how to undo it.

## Which channel to use

Without `--channel`, a computer that already has `plxd` or the Parallax app stays on its channel. A new computer gets the newest stable release, or the newest nightly when there's no stable one, or that one is too old for the relay.

On a new computer, give the channel your other computers run. The commands in this documentation use `nightly`.

A release comes out before the builds for every system are ready. `plx connect` then takes the newest release that has the build for that computer.

`plx connect` never puts an older `plxd` over a newer one, whatever channel you give. It says it kept the newer one, sets that one up as a [login service](/docs/computers/keep-running) if it wasn't, and connects the computer with it. If only the Parallax app has the newer one, `plx` installs that version.

The other `connect` commands, `approve`, `status`, `trace`, `unlink` and `remove`, install nothing.

### Go back to an older release

Add `--allow-older`:

```sh
npx plx-cli connect --channel stable --allow-older
```

> [!WARNING]
> An older `plxd` can't open threads that a newer one has saved, and may not be reachable until a newer one is back. [What that looks like, and how to fix it](/docs/computers/updates#threads-dont-load-after-an-install).

## While agents are working

Updating `plxd` or setting up its login service restarts it, which stops its agents. If any are working on that computer, `plx connect` says how many and asks first:

```text
! 2 agents are working on this computer. Finishing the update restarts plxd, which stops them.
Restart plxd now? [y/N]
```

Press Enter to leave them working. `plx` then connects the computer with the `plxd` that's running, and tells you what to run once they're done. It asks the same way when it can't tell whether any are working.

With no terminal, as in a script, `plx` can't ask, so it leaves them working. Add `--stop-agents` to restart `plxd` without being asked.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | It worked |
| 1 | It failed. For `doctor`, a check failed. For `web verify`, a file differs. For `connect trace`, no log names the id |
| 2 | The command was wrong. It prints what, and the help |

`plx connect status` exits with 0 whenever `plxd` answers, also when the computer isn't connected. In a script, read `check` or `relay.connected` from its JSON.

When `plx doctor` opens an agent, it ends with that agent's own exit code.

## Status as JSON

```sh
npx plx-cli connect status --json
```

| Field | What it holds |
| --- | --- |
| `account` | The account's id, or `null` |
| `hostId` | This computer's id |
| `relay` | `on`, `connected`, and `problem`, which is text or `null` |
| `remote` | `on`, `listening`, and `problem`. This is the listener that devices reach |
| `routes` | The addresses other devices can try |
| `approvedDevices` | How many devices are approved |
| `waitingDevice` | The name of a device that waits for approval, or `null` |
| `check` | The result of the test connection |

## Check the browser client

```sh
npx plx-cli web verify
```

This downloads the files that `app.parallax.codes` serves, and compares each with the list that the release published. It exits with 1 if any differ.

It tells you about a change after it happened. It can't stop one, and it only sees what the site sends to your computer at that moment. [What you trust](/docs/phone-and-browser/web#before-you-turn-it-on) explains why this matters.

## Tailscale commands

These set up computers over [Tailscale](/docs/computers/network#tailscale), without a Parallax account. They're from before Parallax Connect used a relay, and will be removed. `connect` is the way to add a computer now.

> [!WARNING]
> `plx add` and `plx setup` turn on the **Tailscale** switch. Every untagged device of your Tailscale user then gets full access to that computer, with no approval.

| Command | What it does |
| --- | --- |
| `plx devices` | Lists the devices on your tailnet, and which ones run Parallax |
| `plx add <device>` | Installs Parallax on a device over SSH, and turns the **Tailscale** switch on there |
| `plx setup` | The same on this computer, without SSH |

| Option | What it does |
| --- | --- |
| `--headless` | Installs `plxd` without the app. Linux always gets it this way |
| `--dry-run` | Prints the steps and the script, and installs nothing |
| `--channel` | Defaults to the newest nightly |

## Without Node.js

These scripts run `plx connect` for you. They use Node.js if it's there, and otherwise download it from `nodejs.org` into `~/.parallax-plxd/node`, and check it.

```sh
curl -fsSL https://raw.githubusercontent.com/ryan-stoffel/parallax/develop/scripts/connect.sh | sh -s -- --channel nightly
```

```powershell
irm https://raw.githubusercontent.com/ryan-stoffel/parallax/develop/scripts/connect.ps1 | iex; Connect-Parallax --channel nightly
```
