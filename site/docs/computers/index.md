---
title: Computers
description: How Parallax uses this computer and your other ones, and which way of adding a computer to choose.
sources: [apps/desktop/src/renderer/settings/ConnectSettings.tsx, apps/desktop/src/main/hosts.ts, daemon/src/main.rs, daemon/src/paths.rs]
---

Every computer that runs your agents runs `plxd`, Parallax's background program. `plxd` starts the agents, keeps their threads, and owns the files they work in. The app is a window onto one or more `plxd`s: the one on the computer you're sitting at, and any others you add.

A thread lives on the computer it runs on. Its messages, its files and its agent are all there. Quitting the app doesn't stop it, and closing your laptop doesn't stop a thread on another computer.

## Choose how to add a computer

| Way | Works from | Needs | Use it when |
| --- | --- | --- | --- |
| [Parallax Connect](/docs/computers/connect) | Anywhere | A Parallax account on both computers | You want your computers and phone to find each other wherever they are |
| [On the same network](/docs/computers/network) | The same local network | The other computer's app, or its `plxd`, with network access on | You don't want an account |
| [SSH](/docs/computers/ssh) | Anywhere `ssh` reaches | A working `ssh` login | It's a server you already sign in to |
| [Tailscale](/docs/computers/network#tailscale) | Your Tailscale network | Tailscale on both, on the same Tailscale user | You already use Tailscale and trust every untagged device on it |

You can mix them. Each computer you add has its own card in **Settings > Computers**.

To add one, open **Settings > Computers** and choose **Add computer**. The menu offers Parallax Connect, **On this network** and **Over SSH**. If you're signed out, the first choice signs you in.

## Read a computer's card

The line under the name says whether it's connected and how, such as "Same network", "Through Parallax Connect", "Fast route through Parallax Connect" or "Direct". When something is wrong, the next line says what, with one button for the fix.

| You see | What it means | The button |
| --- | --- | --- |
| Needs its setup code | The computer is on your account but hasn't let this one in | **Enter code** |
| Parallax isn't installed there yet | SSH works, but `plxd` isn't there | **Install** |
| It needs an update to work with this version of Parallax | The `plxd` there is older than this app | **Update** |
| Not reachable | It may be asleep, offline or signed out, or Parallax Connect is off there. It reconnects once that's fixed | **Try again** |
| Needs you to sign in | SSH needs a password or a second factor | **Sign in** |
| Only on Tailscale | It's reachable over Tailscale and not through your account | **Turn on Parallax Connect** |
| Off, with no connection or threads here | You turned the computer off in this app | None. Use its switch |

Open the card to see the computer's system and processor, its `plxd` version, how long an answer takes, how long `plxd` has run, and how many agents are running. While the card is open the app asks again every 15 seconds.

The card's menu holds what you can change:

| Item | What it does |
| --- | --- |
| **Icon** | Picks the icon your devices show for the computer |
| **Rename** | Changes its name |
| **Reset routes** | Undoes your changes to its [routes](/docs/computers/routes) |
| **Edit** | Changes an SSH computer's address, user, port or name |
| **Remove…** | Removes it. What that does depends on how you added it: see [Remove a computer](/docs/computers/connect#remove-a-computer) |

Not every card has every item. **Icon** and **Rename** are for account and Tailscale computers, and need a connection to them. **Reset routes** is for account computers, and **Edit** for SSH ones. A paired computer's menu only has **Remove…**.

The switch on an account or Tailscale computer turns it off in this app only. Its threads leave your sidebar, and it keeps running.

## Pick where a thread runs

When you start a thread, the bar under the message box says which computer it runs on. Choose another one there. The [Load Balancer](/docs/computers/across-computers#let-parallax-pick-the-computer) can choose for you.

Agents use the tools, sign-ins and files of the computer they run on. A provider you signed in to on your laptop isn't signed in on your server. See [Providers](/docs/providers).
