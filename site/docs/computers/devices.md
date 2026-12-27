---
title: Devices and approval
description: How a device gets access to your computers, what it can do, and how to make it read-only or take it off.
sources: [daemon/src/server/remote/access.rs, daemon/src/server/remote.rs, apps/desktop/src/renderer/AccountPrompts.tsx, apps/desktop/src/renderer/settings/LanSettings.tsx, packages/plx/src/connect.mjs]
---

Signing in to your account isn't enough to use your computers. Each new device, whether a phone, a browser or another computer, has its own key, and one of your computers has to approve that key once.

## Approve a device

A new device asks one of your computers. Parallax then shows Allow and Deny with a 6-digit code on that computer and on your approved devices connected to it. The new device shows a code too.

1. Compare all six digits.
2. If they match and you started this, choose Allow.
3. If they differ, or you didn't start this, choose Deny.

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

The same goes for removing a device and for making it read-only.

## What an approved device can do

Everything you can do in the app on that computer: start agents, run commands, open terminals, change settings, and approve other devices. There are three narrower kinds:

| Kind | What it can do |
| --- | --- |
| Read-only device | Reads threads. Can't change anything |
| A computer's agents, listed under that computer's name and `agents` | Works on this computer while Agents can work here is on |
| Guest | Sees one thread through a [guest link](/docs/phone-and-browser/guests) |

## Make a device read-only

1. On the computer, open Settings > Sharing & access > Devices with access.
2. Choose Make read-only beside the device, and confirm.

This applies on all your computers and can't be undone for that key. To give the device full access again, revoke it and pair it again, or choose Start over with a new key on the device.

## Take a device off

Choose Revoke beside it in Devices with access. Its connections to that computer close at once.

For a device signed in to your account, its key is refused from then on, and the removal is passed to your other computers. Those that are online get it straight away through the relay. The device can come back only with a new key and a new approval.

A device you only paired on your network loses its access to this computer, and can pair again with a new code.

If you lose a phone or laptop, revoke it on any one of your computers.

## Limits

- 5 new device requests an hour for each computer, and one waiting at a time.
- 5 typed setup codes an hour for each computer.
- A same-network [pairing code](/docs/computers/network#pair-two-computers) locks after 5 wrong tries.
