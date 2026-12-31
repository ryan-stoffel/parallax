---
title: Connections
description: The settings pages Parallax Connect, Computers, and Sharing & access.
sources: [apps/desktop/src/renderer/settings/ConnectSettings.tsx, apps/desktop/src/renderer/settings/AgentsAcrossComputers.tsx, apps/desktop/src/renderer/settings/SharingSettings.tsx, apps/desktop/src/renderer/settings/LanSettings.tsx, apps/desktop/src/renderer/settings/ParallaxConnectSettings.tsx, apps/desktop/src/renderer/loadBalancer.ts]
---

This page lists the settings. How to connect computers and what's safe is in [Computers](/docs/computers).

## Parallax Connect

Parallax Connect links your computers and devices through an account, from any network. **Settings > Parallax Connect** shows once you're signed in. It has the state of the connection, **Your computers**, and **Show setup code**, for adding this computer from another one. Showing a code also turns on Parallax Connect and **Network access** on this computer. See [Parallax Connect](/docs/computers/connect).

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
> A device with full access can do on this computer what you can, such as run commands. A device signed in to your account gets it by itself, unless **Require approval for new devices** is on.

| Setting | What it does |
| --- | --- |
| **Network access** | Lets your devices reach this computer on your local network. If you use Parallax Connect, even only for notifications or webhooks, they can reach it over the internet too. |
| **Parallax Connect** | Lets your account's devices reach this computer from anywhere. Turning it off doesn't turn off **Network access**. |
| **Require approval for new devices** | Makes a new device or computer on your account wait until you allow it. Off by default. Removing a device, or making one read-only, turns it on. See [Devices and approval](/docs/computers/devices#require-approval-for-new-devices). |
| **Publish agent activity** | Sends a thread's id and state to Parallax's relay, for notifications on your phone. Previews are encrypted. |
| **Webhooks** | Lets webhooks reach your scheduled prompts through Parallax Connect |
| **Parallax on the web** | Lets you use this computer in a browser at Parallax's site, and share a thread with a guest. See the warning below. |
| **Open in a browser from anywhere** | Shows a link and QR code for that. They hold no secret, and you still approve the browser here. |
| **Open in a browser on this network** | Lets a browser on your network use Parallax, once it's paired. Needs **Network access**. |
| **Agents can work here** | Lets agents on your other computers run commands on this one, as you. Needs Parallax Connect, and turns on pairing. |
| **Tailscale** | Gives your own Tailscale devices full access without pairing |
| **Devices with access** | Everything that's paired, with **Make read-only** and **Revoke**. **Pair a device** shows a code. |
| **SSH** | Not a setting. It says how to add this computer from another one over SSH, and what to turn on first. |

> [!WARNING]
> **Parallax on the web** loads its code from Parallax's site each time. The app warns that whoever publishes that site could read every thread a browser opens. **Open in a browser on this network** loads the code from your own computer instead. See [Parallax on the web](/docs/phone-and-browser/web).

A device that's made read-only can read threads but change nothing. How to approve and remove devices is in [Devices and approval](/docs/computers/devices), and using a phone or browser in [Phone and browser](/docs/phone-and-browser).
