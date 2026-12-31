---
title: Devices and approval
description: How a device gets access to your computers, how to be asked first, what it can do, and how to make it read-only or take it off.
sources: [daemon/src/server/remote/access.rs, daemon/src/server/remote.rs, apps/desktop/src/renderer/AccountPrompts.tsx, apps/desktop/src/renderer/settings/LanSettings.tsx, packages/plx/src/connect.mjs, docs/decisions/0116-same-account-devices.md]
---

A phone or computer signed in to your account reaches your computers by itself, with full access. You approve a browser, and with **Require approval for new devices** on, every new device.

## How a device joins

When you sign in, your browser asks you to allow Parallax twice. The first signs you in. In the second, the sign-in service signs that device's own key. Your computers check the signature, so they know the device is yours and ask you nothing. Your computers trust each other the same way.

If you closed the browser before the second step, choose **Finish signing in**. A device you signed in with an older version needs it once too. Until then it keeps what it could reach, and a new computer asks you to finish signing in or shows a code.

A new device takes a code while one of your online computers doesn't answer, which is usually one with an older version of Parallax. The app names it, so update Parallax there. It also takes a code on a computer where you signed out of Parallax, until you sign in on it again.

The desktop app shows a notice when a device joins. If you don't know it, choose **Remove**.

> [!WARNING]
> Anyone who can sign in to your account gets full control of your computers this way. [Keep the account safe](/docs/security/accounts#keep-it-as-safe-as-your-computers), or turn on the setting below.

A server you set up over SSH can't show that it's yours by signing in. Your devices can use it, but it takes its [setup code](/docs/computers/connect#the-setup-code) before agents can work across it and your other computers.

## Require approval for new devices

To be asked about each new device, turn on **Require approval for new devices** in **Settings > Sharing & access**. It's off by default. It covers that one computer, so turn it on for each of them. What's already in stays in.

Parallax turns it on for all your computers when you remove a device or a computer, or make a device read-only. That device may still be signed in to your account, and could otherwise come back under a new key.

## Approve a device

A browser asks one of your computers, and so does any new device where the setting above is on. Parallax then shows **Allow** and **Deny** with a 6-digit code on that computer and on your approved devices connected to it. The new device shows a code too.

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

When you approve a device on one of your computers, your other devices pass that on to your account's other computers as they connect to them. You don't approve the same phone on each computer.

Removing a device or a computer, or making a device read-only, is passed on too. A computer that's off or out of reach learns of it once it's back and another of your computers is online, or when one of your devices connects to it.

## What a device can do

Everything you can do in the app on that computer: start agents, run commands, open terminals, change settings, and approve other devices. There are three narrower kinds:

| Kind | What it can do |
| --- | --- |
| Read-only device | Reads threads. Can't change anything |
| A computer's agents, listed under that computer's name and `agents` | Works on this computer while **Agents can work here** is on |
| Guest | Sees one thread through a [guest link](/docs/phone-and-browser/guests) |

## Make a device read-only

1. On the computer, open **Settings > Sharing & access > Devices with access**.
2. Choose **Make read-only** beside the device, and confirm.

Your other computers apply this too, once one of your devices tells them. It can't be undone for that key. To give the device full access again, revoke it and pair it again, or choose **Start over with a new key** on the device. You then have to allow it, because this also turns on [Require approval for new devices](#require-approval-for-new-devices).

## Take a device off

1. Open **Settings > Sharing & access > Devices with access** on a computer that lists the device.
2. Choose **Revoke** beside it.
3. If Parallax asks **Which of your computers is it?**, choose that computer, or **None of them** for a phone. Parallax picks the one with the same name.
4. Choose **Revoke**, or **Revoke device only** if you picked a computer. Its connections to that computer close at once.

A browser is revoked as soon as you choose **Revoke**, with no questions.

**Cut off everything** is for a computer you've lost. See [below](#a-lost-or-stolen-laptop-or-other-computer).

If the device signed in with your account, that computer refuses its key from then on, and so do the computers this app is connected to. The device can come back only with a new key and a new approval. A computer that wasn't connected can still accept the old key until it learns of the change, so look at its own list as well. Your computers also [ask you](#require-approval-for-new-devices) before letting in any new device from then on.

A device you only paired on your network loses its access to this computer, and can pair again with a new code.

## If you lose a phone or a computer

Use another of your computers, and do this as soon as you can. Turn on your other computers too, so each one hears of it. The lost device can still be signed in to your account, and a computer that hasn't heard could let it in.

### A lost or stolen phone

1. [Revoke it](#take-a-device-off).
2. Open the profile menu at the bottom of the sidebar, choose **Manage account**, and end any browser session from that phone. This signs out its browser, not the Parallax app.
3. Look at **Devices with access** on each of your other computers. If the phone is still listed, revoke it there too.

### A lost or stolen laptop or other computer

A computer can use your other computers, and your account lists it as one of them. So if you lose one, there's more to take away.

1. On another of your computers, open **Settings > Sharing & access > Devices with access** and choose **Revoke** beside the lost one.
2. Check that **Which of your computers is it?** shows it, and choose **Cut off everything**. This revokes its key, takes the computer off your account, and stops its agents from working on your other computers. Its connections close at once.
3. Stop any thread on your other computers that you didn't start.
4. Open the profile menu, choose **Manage account**, and end any browser session from that computer. This signs out its browser, not the Parallax app.
5. Look at **Devices with access** on each of your computers, the one you're using too. If the lost one is still listed, revoke it there. A computer that was off learns of the change once it's back and another of your computers is online, or when one of your devices connects to it.
6. Remove its key from `~/.ssh/authorized_keys` on every computer it could reach with SSH.
7. If you use Tailscale, remove the computer in Tailscale's admin console.
8. End its sign-ins to GitHub and to your AI providers on their own sites, and replace any API keys you saved on it.

If the lost computer isn't in **Devices with access**, open its menu in **Settings > Computers** and choose **Remove…** instead of steps 1 and 2.

If you paired your phone with the lost computer on your local network, open that computer in the phone app and choose **Remove from this phone** too.

A removed computer stays off your account until you [set it up again](/docs/computers/connect) with its code. An older version of Parallax on one of your other computers learns of the removal only from an updated app that connects to it, so keep them all up to date.

If your system can lock or erase a lost device from afar, do that as well. None of these steps deletes what's on the lost computer.

## Limits

- 5 new device requests an hour for each computer, and one waiting at a time.
- 5 typed setup codes an hour for each computer.
- A same-network [pairing code](/docs/computers/network#pair-two-computers) locks after 5 wrong tries.
