---
title: Parallax Connect
description: Reach your computers from anywhere with one account, and add, check, turn off and remove them.
sources: [apps/desktop/src/renderer/settings/ParallaxConnectSettings.tsx, apps/desktop/src/renderer/ConnectWizard.tsx, apps/desktop/src/renderer/AccountPrompts.tsx, packages/plx/src/connect.mjs, packages/plx/src/cli.mjs, daemon/src/relay.rs, scripts/connect.sh, scripts/connect.ps1]
---

Parallax Connect links the computers on your Parallax account. Your phone and your other computers can then reach each one from any network, with no port to open and no VPN.

It works through Parallax Relay, a server at `relay.parallax.codes`. Your computer keeps a connection open to it, and your devices meet it there. What passes through is encrypted from one end to the other, so the relay can't read your threads. [What the relay sees](/docs/security/relay) lists what it does learn. When there's a shorter way, such as your own network, devices use that instead: see [Routes](/docs/computers/routes).

You need a Parallax account. See [Your account](/docs/security/accounts).

## Publish this computer

Signing in to the app puts this computer on your account and connects it to the relay, for phone notifications and webhooks. Your devices can't open its threads that way. Publishing is what lets your devices in: it turns on [network access](/docs/computers/this-computer#network-access) too.

1. Open **Settings > Parallax Connect**. The page appears once you're signed in.
2. Turn on the switch beside this computer. A setup window opens. It also opens by itself after you sign in.
3. Leave **Publish this computer** on.
4. Decide about the two other switches. **Publish agent activity** sends phone notifications. **Agents can work here** lets agents on your other computers run commands here.
5. Choose **Continue**. The next step shows your account's other computers.
6. Choose **Done**.

> [!NOTE]
> Publishing from the app doesn't make `plxd` start when the computer does. After a restart, the computer is out of reach until you open Parallax there. [Keep plxd running](/docs/computers/keep-running) fixes that.

### Undo what signing in did

Closing the setup window leaves the connection to the relay on. To turn it off, choose **Turn off** beside **Parallax Connect** in **Settings > Parallax Connect**. It stays off when you sign in again. The computer stays on your account's list, shown as offline.

Signing in does the same for each computer this app reaches through the [Tailscale switch](/docs/computers/network#tailscale). Turn it off on those too if you don't want it.

## Add another computer

Do this on the computer you're using. Both computers sign in to the same account.

### With the app

1. On the other computer, install Parallax and sign in. Your browser asks you to allow Parallax twice: once to sign in, and once so your computers trust that one.
2. Publish it as above.

The two then connect by themselves, both ways, with nothing to allow. The new computer appears in **Settings > Computers** on this one.

### Compare a code, or type one

You need a code only when:

- One of the two computers has [Require approval for new devices](/docs/computers/devices#require-approval-for-new-devices) on.
- One of them shows **Finish signing in**.
- Any computer on your account is online with an older version of Parallax. The app names it, so update Parallax there.
- It's a server you signed in over SSH, with a link. Your devices can use it without a code, but agents on your other computers can't work with it yet.

| Way | What you do | When |
| --- | --- | --- |
| **Allow** | Compare the code on both screens. If all six digits match, choose **Allow** | Both computers finished signing in |
| **Setup code** | Type the code the other computer shows | Always works. A server signed in with a link needs it for the two things below |

A server that you let in with no code, or with **Allow** alone, can't work with your agents on other computers, and doesn't use [direct connections](/docs/computers/routes#direct-connections-over-the-internet). Nothing yet shows your other computers that the server is yours. Typing the code does, because only someone looking at the server could know it. In **Settings > Computers**, choose **Enter code** under **Agents can work on** for that server. If the desktop app also has it as an SSH host, the app takes care of this by itself. It doesn't ask first, even with **Require approval for new devices** on, so add only servers you trust as SSH hosts.

### In a terminal

Use this for a server, or any computer where you don't want the app. It installs `plxd` alone, sets it up to start by itself, and puts the computer on your account.

1. Open **Settings > Computers**, choose **Add computer**, then **Parallax Connect**, then **In a terminal**.
2. Pick the other computer's system and copy the command. If a code is needed, the command names the device you copied it from, so allowing the code there is enough.
3. Run it on the other computer and follow the sign-in. With a browser there, you allow Parallax twice. Over SSH, or with no display, it prints a link and a short code you can open on any device.
4. The computer connects by itself. If both show six digits, compare them and choose **Allow** on this one.

Without the app's command, run one of these instead:

```sh
curl -fsSL https://raw.githubusercontent.com/ryan-stoffel/parallax/develop/scripts/connect.sh | sh -s -- --channel nightly
```

```powershell
irm https://raw.githubusercontent.com/ryan-stoffel/parallax/develop/scripts/connect.ps1 | iex; Connect-Parallax --channel nightly
```

These run `plx connect` and pass the option on. The command from **Add computer** uses your app's channel. A computer that already has a newer `plxd` [keeps it](/docs/reference/plx#which-channel-to-use).

If the computer has no Node.js 20 or newer, they first download Node.js into `~/.parallax-plxd/node` and check it against the SHA-256 that nodejs.org lists.

The command does this, in order: finds the newest release with a build for that computer, signs you in, installs `plxd` and its login service, registers the computer, turns on Parallax Connect, waits up to 60 seconds for it to come online, and then has your account vouch for the computer if there's a browser on it. If it still needs a code, it shows a setup code and waits for your device.

> [!WARNING]
> Installing `plxd` restarts the one that's running, which stops its agents. If any are working on that computer, `plx` asks first. [What happens if you say no](/docs/reference/plx#while-agents-are-working).

### Over SSH from a terminal

To set up a computer you can already `ssh` to, and sign in on the one in front of you:

```sh
npx plx-cli connect add dev@build-box --channel nightly
```

The other computer needs no app and no browser. [The plx command](/docs/reference/plx) lists every option.

### What the command changes

This goes for `plx connect`, for `plx connect add` on the other computer, and for the commands above. Turning Parallax Connect off changes only that setting, and removing the computer also takes it off your account. The rest stays until you undo it.

| What it changes | Where | How to undo it |
| --- | --- | --- |
| Puts `plxd` in `~/.parallax-plxd`, and Node.js if it had to download it | Everywhere | [Remove the login service](/docs/computers/keep-running#remove-it), then delete the folder |
| Installs `plxd`'s login service | Everywhere | [Remove it](/docs/computers/keep-running#remove-it) |
| Adds the computer to your account | Everywhere | [Remove it](#remove-a-computer) |
| Turns on Parallax Connect and **Network access** | Everywhere | [Turn both off](#turn-it-off) |
| Installs the `plx` command, if npm is there | macOS, Linux | `npm uninstall -g --prefix ~/.local plx-cli` |
| | Windows | `npm uninstall -g plx-cli` |
| Links `~/.local/bin/plxd` to that `plxd` | Linux | `rm ~/.local/bin/plxd` |
| Turns on [lingering](/docs/computers/keep-running#lingering-on-linux) for your user | Linux | `loginctl disable-linger`, unless other services of yours need it |
| Adds a firewall rule that lets devices reach that `plxd` on TCP port 7341, if Windows allows it | Windows | Remove the rule, as below |

The rule is named after the release it installed, `Parallax plxd` or `Parallax (Nightly) plxd`. In PowerShell, opened as an administrator:

```powershell
Get-NetFirewallRule -DisplayName "Parallax*plxd" | Remove-NetFirewallRule
```

## The setup code

A computer can show a 6-digit setup code. Typing it proves you're looking at that computer's screen. It's for a server you signed in over SSH, and for when a computer [asks for approval](#compare-a-code-or-type-one) and you can't compare codes.

- To show it, choose **Show setup code** in **Settings > Parallax Connect** on that computer. In a terminal there, run `npx plx-cli connect approve`.
- To type it, choose **Type a code instead** when the code question comes up, or **Enter code** on the computer's card.
- A code works once, for 10 minutes. The app replaces it with a new one when it runs out.
- A computer takes 5 typed codes an hour. After that, wait or compare codes.

## Check the connection

In the app, open **Settings > Sharing & access** and choose **Check connection**. In a terminal on the computer you want to check:

```sh
npx plx-cli connect status
```

It prints the account, the computer's id, whether it's connected to the relay, its routes, its approved devices, and the result of a real connection sent out and back. If a part fails, the last rows say which one and what to do. [Parallax Connect problems](/docs/help/connect) explains each message.

A check counts as one of the 30 connections a computer may take each minute, so don't run it in a tight loop.

## Turn it off

Turn off the **Parallax Connect** switch in **Settings > Parallax Connect**, or run this on the computer:

```sh
npx plx-cli connect unlink
```

The computer leaves the relay and stays on your account's list, shown as offline. Turning it on again needs no new code. Phone notifications and webhooks stop too.

This doesn't turn off **Network access**. Devices you approved can still connect on your own network until you turn that off as well, in **Settings > Sharing & access**.

## Remove a computer

Removing takes a computer off your account.

- From another computer: open **Settings > Computers**, open the computer's menu, and choose **Remove…**. You can't remove the computer you're on this way. From then on, your computers [ask you](/docs/computers/devices#require-approval-for-new-devices) before letting in a new device.
- On the computer itself: run `npx plx-cli connect remove` and sign in again when it asks.

The computer stops being reachable through the relay, and your other devices drop it the next time they read your account's list. Nothing on it is deleted: its threads, files and `plxd` stay. Adding it back takes a code.

> [!NOTE]
> Removing a computer leaves **Network access** on there, and its login service. Devices you approved can still connect to it on the same network. To stop that, turn off **Network access** on that computer as well.

A computer you added another way is only forgotten by this app. Removing an SSH or paired computer changes nothing on that computer.

To delete your whole account, see [Delete your account](/docs/help/delete-account).

## Notices you may see

| Notice | What to do |
| --- | --- |
| Finish signing in | Choose it and allow Parallax once more in your browser, so your computers trust this one without a code. What it reached before keeps working |
| This computer was removed | Another of your computers removed this one's key. Choose **Start over with a new key**, then allow it again on another device |
| This computer is read-only | One of your computers made this one read-only. **Start over with a new key** is the way back to full access |
| A computer is near its daily limit | It has used 80% of its relay traffic for the day. See [Limits](/docs/computers/limits#traffic) |

Starting over deletes this computer's key and its access to your account's computers. The old key can't come back.

## Through a proxy

`plxd` uses the proxy in `HTTPS_PROXY` for the relay and the sign-in service, unless `NO_PROXY` names the host.

- The proxy's address must start with `http://`.
- The [login service](/docs/computers/keep-running) doesn't read the setting from your shell.
- A proxy that inspects HTTPS works for the relay if your system trusts its certificate. The encryption between your devices is separate, and such a proxy can't read it.
- That proxy must leave `clerk.parallax.codes` alone. `plxd` doesn't accept the proxy's certificate for the sign-in service, and refuses new sign-ins until it can reach it. Devices that are already in keep working.
- `plx` doesn't use a proxy for its own requests.
- [Direct connections](/docs/computers/routes#direct-connections-over-the-internet) aren't used through a proxy.
