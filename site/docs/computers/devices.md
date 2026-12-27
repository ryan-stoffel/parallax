---
title: Devices and approval
description: How a device gets access to your computers, what it can do, and how to make it read-only or take it off.
sources: [daemon/src/server/remote/access.rs, daemon/src/server/remote.rs, apps/desktop/src/renderer/AccountPrompts.tsx, apps/desktop/src/renderer/settings/LanSettings.tsx, packages/plx/src/connect.mjs]
---

Signing in to your account isn't enough to use your computers. Each new device, whether a phone, a browser or another computer, has its own key, and one of your computers or approved devices has to approve that key.

## Approve a device

A new device asks one of your computers. Parallax then shows **Allow** and **Deny** with a 6-digit code on that computer and on your approved devices connected to it. The new device shows a code too.

1. Compare all six digits.
2. If they match and you started this, choose **Allow**.
3. If they differ, or you didn't start this, choose **Deny**.

> [!WARNING]
> A matching name isn't enough. The digits are what tells your device apart from something pretending to be it. An approved device gets full control of your computers.

With no app at hand, approve in a terminal on the computer:

```sh
npx plx-cli connect approve
```

It shows a waiting device's name and code. Press <kbd>Enter</kbd> to approve, or type `n` and press <kbd>Enter</kbd> to deny. With no device waiting, it shows a setup code to type on the new one.

One request can wait at a time. It lapses after 10 minutes. A computer takes at most 5 new requests an hour, so nobody can wear you down with prompts.

## One approval covers your account

When a device is approved on one of your computers, your approved devices pass that on to your account's other computers as they connect to them. You don't approve the same phone on each computer.

Removing a device, or making it read-only, is passed on too. A computer that's off or out of reach learns of it later.

## What an approved device can do

Everything you can do in the app on that computer: start agents, run commands, open terminals, change settings, and approve other devices. There are three narrower kinds:

| Kind | What it can do |
| --- | --- |
| Read-only device | Reads threads. Can't change anything |
| A computer's agents, listed under that computer's name and `agents` | Works on this computer while **Agents can work here** is on |
| Guest | Sees one thread through a [guest link](/docs/phone-and-browser/guests) |

## Make a device read-only

1. On the computer, open **Settings > Sharing & access > Devices with access**.
2. Choose **Make read-only** beside the device, and confirm.

Your other computers apply this too, once one of your devices tells them. It can't be undone for that key. To give the device full access again, revoke it and pair it again, or choose **Start over with a new key** on the device.

## Take a device off

1. Open **Settings > Sharing & access > Devices with access** on a computer that lists the device.
2. Choose **Revoke** beside it. Its connections to that computer close at once.

If the device signed in with your account, that computer refuses its key from then on, and so do the computers this app is connected to. The device can come back only with a new key and a new approval. A computer that wasn't connected can still accept the old key until it learns of the change, so look at its own list as well.

A device you only paired on your network loses its access to this computer, and can pair again with a new code.

## If you lose a phone or a computer

Use another of your computers, and do this as soon as you can.

### A lost or stolen phone

1. [Revoke it](#take-a-device-off).
2. Open the profile menu at the bottom of the sidebar, choose **Manage account**, and end any browser session from that phone. This signs out its browser, not the Parallax app.
3. Look at **Devices with access** on each of your other computers. If the phone is still listed, revoke it there too.

### A lost or stolen laptop or other computer

A computer can use your other computers, and your account lists it as one of them. So if you lose one, there's more to take away.

1. On your other computers, turn off **Agents can work here** in **Settings > Sharing & access**. This also cuts off agents from your other computers.
2. [Revoke it](#take-a-device-off) in **Devices with access**. Then stop any thread there that you didn't start.
3. In **Settings > Computers**, open its menu and choose **Remove…**. This takes it off your account.
4. Open the profile menu, choose **Manage account**, and end any browser session from that computer. This signs out its browser, not the Parallax app.
5. Look at **Devices with access** on each of your other computers. If it's still listed, revoke it there too.
6. Remove its key from `~/.ssh/authorized_keys` on every computer it could reach with SSH.
7. If you use Tailscale, remove the computer in Tailscale's admin console.
8. End its sign-ins to GitHub and to your AI providers on their own sites, and replace any API keys you saved on it.

If your system can lock or erase a lost device from afar, do that as well. None of these steps deletes what's on the lost computer.

## Limits

- 5 new device requests an hour for each computer, and one waiting at a time.
- 5 typed setup codes an hour for each computer.
- A same-network [pairing code](/docs/computers/network#pair-two-computers) locks after 5 wrong tries.
