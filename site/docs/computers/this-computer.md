---
title: This computer
description: What plxd does on the computer you're using, and the settings that decide who else can reach it.
sources: [apps/desktop/src/renderer/settings/SharingSettings.tsx, apps/desktop/src/renderer/settings/LanSettings.tsx, daemon/src/methods/host.rs, crates/parallax-store/src/settings.rs, apps/desktop/src/main/plxd.ts]
---

The app starts `plxd` on this computer the first time it needs it. You don't install it separately: the desktop app contains it.

Out of the box, nothing else can reach this computer. `plxd` listens only on a local socket that your own user can open. That stays so until you turn on one of the ways in on this page, or publish the computer with [Parallax Connect](/docs/computers/connect).

Signing in to a Parallax account doesn't let anything in either, but it does connect this computer to the relay, for phone notifications and webhooks. [Undo what signing in did](/docs/computers/connect#undo-what-signing-in-did) says how to turn that off.

## Name and icon

**Settings > Sharing & access** starts with this computer. Its menu has **Icon** and **Rename**. Your other devices show the name and icon you pick. A name can't hold control characters. Clear it to go back to the system's own name.

## Network access

**Network access** makes `plxd` listen on TCP port 7341, so other devices can connect. The app asks you to confirm before it turns on.

- It accepts connections from private and local networks only. A connection from a public internet address is closed before `plxd` reads anything from it.
- A device still has to be signed in to your account, paired or approved. Being on your network isn't enough.
- Turning it off closes every connection it accepted, also those that came through Parallax Connect, and turns off **Agents can work here**.

Two more switches build on it:

| Setting | Default | What it does |
| --- | --- | --- |
| **Open in a browser on this network** | Off | Serves the app to a paired web browser on your network. See [In a browser on your network](/docs/phone-and-browser/local-browser) |
| **Agents can work here** | Off | Lets agents on your other computers run commands on this one, as you. See [Across computers](/docs/computers/across-computers#let-agents-work-on-another-computer) |

## Tailscale

The **Tailscale** switch lets untagged devices signed in as your own Tailscale user control this computer with no pairing at all. Read [Tailscale](/docs/computers/network#tailscale) before you turn it on.

## Parallax Connect card

This card on **Sharing & access** shows whether the computer is connected to Parallax Connect and how many of your account's 10 computers are used. It also has:

| Row | Default | What it does |
| --- | --- | --- |
| **Require approval for new devices** | Off | Makes a new device or computer on your account wait until you allow it. Off, it gets in by itself with full access. Removing a device, or making one read-only, turns it on. See [Devices and approval](/docs/computers/devices#require-approval-for-new-devices) |
| **Check connection** | | Opens a real connection through Parallax Connect back to this computer and says which part failed, if one did |
| **Copy diagnostics** | | Copies the last check's result as text, with no secret in it |
| **Publish agent activity** | On | Sends run ids and states for phone notifications. The preview text is encrypted |
| **Webhooks** | On | Lets a [schedule's webhook](/docs/automation) arrive through Parallax Connect |
| **Show setup code** | | Shows the 6-digit code another device uses to add this computer |
| **Parallax on the web** | Off | Lets the hosted browser client use this computer. See [Parallax on the web](/docs/phone-and-browser/web) |
| **Open in a browser from anywhere** | | Shows a link and QR code for the hosted browser client |

The two settings that default to on do nothing until the computer is connected to the relay. Signing in connects it.

## Devices with access

The list of phones, browsers and computers that can use this computer. [Devices and approval](/docs/computers/devices) explains how a device gets there, what it can do, and how to take it off.

## When plxd runs

`plxd` keeps running after you quit the app, so your threads keep going. It doesn't start by itself when the computer restarts unless it's set up as a login service. See [Keep plxd running](/docs/computers/keep-running).
