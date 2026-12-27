---
title: Connections
description: The settings pages Parallax Connect, Computers, and Sharing & access.
sources: [apps/desktop/src/renderer/settings/ConnectSettings.tsx, apps/desktop/src/renderer/settings/AgentsAcrossComputers.tsx, apps/desktop/src/renderer/settings/SharingSettings.tsx, apps/desktop/src/renderer/settings/LanSettings.tsx, apps/desktop/src/renderer/settings/ParallaxConnectSettings.tsx, apps/desktop/src/renderer/loadBalancer.ts]
---

This page lists the settings. How to connect computers and what's safe is in [Computers](/docs/computers).

## Parallax Connect

Parallax Connect links your computers and devices through an account, from any network. **Settings > Parallax Connect** shows once you're signed in. It has the state of the connection, **Your computers**, and **Show setup code**, for adding this computer from another one. See [Parallax Connect](/docs/computers/connect).

## Computers

**Settings > Computers** lists the other computers this app uses. **Add computer** has three ways:

| Way | For |
| --- | --- |
| **Parallax Connect** | A computer signed in to your account |
| **On this network** | A computer on the same network, paired with a one-time code |
| **Over SSH** | A server you already reach with `ssh` |

### Load Balancer

The Load Balancer starts each new thread on the computer with the most free processor time and memory. It's off by default.

| Control | What it does |
| --- | --- |
| **Balance new threads across my computers** | Turns it on |
| **Prefer**, **Normal**, **Less often** | How often a computer takes threads. The default is **Normal**. |
| The switch of a computer | Leaves it out |

A computer is skipped if it's offline, doesn't have the repository, can't run the provider, or uses 95% or more of its processor or memory. You can still pick a computer yourself.

## Sharing & access

**Settings > Sharing & access** decides who can reach this computer.

> [!WARNING]
> A paired device with full access can do on this computer what you can, such as run commands. Allow only your own devices.

| Setting | What it does |
| --- | --- |
| **Parallax Connect** | Lets your account's devices reach this computer from anywhere, after you approve each one |
| **Publish agent activity** | Sends a thread's id and state to Parallax's relay, for notifications on your phone. Previews are encrypted. |
| **Webhooks** | Lets webhooks reach your scheduled prompts through Parallax Connect |
| **Parallax on the web** | Lets you use this computer in a browser at Parallax's site, and share a thread with a guest |
| **Browser link** | Shows a link and QR code for that. They hold no secret, and you still approve the browser here. |
| **Network access** | Lets devices on your network pair with this computer |
| **Open in a browser** | Lets a browser on your network use Parallax, once it's paired. Needs **Network access**. |
| **Agents can work here** | Lets agents on your other computers start work on this one |
| **Tailscale** | Gives your own Tailscale devices full access without pairing |
| **Devices with access** | Everything that's paired, with **Make read-only** and **Revoke**. **Pair a device** shows a code. |

A device that's made read-only can read threads but change nothing. How to approve and remove devices is in [Devices and approval](/docs/computers/devices), and using a phone or browser in [Phone and browser](/docs/phone-and-browser).
