---
title: Accounts and devices
description: What a Parallax account is, what it holds, and why signing in isn't enough to reach a computer.
sources: [site/public/privacy.html, daemon/src/clerk.rs, daemon/src/remote.rs, daemon/src/server/remote/access.rs, apps/desktop/src/main/account.ts, apps/desktop/src/renderer/Account.tsx]
---

A Parallax account lets your devices find your computers. Signing in to the app puts the computer on your account and [connects it to the relay](/docs/computers/connect#undo-what-signing-in-did). You need one for [Parallax Connect](/docs/computers/connect), the phone app, and [the browser client](/docs/phone-and-browser/web). You don't need one to run agents on the computer you're on.

It's separate from your accounts with AI providers. Parallax's account service never gets those.

## What the account holds

[Clerk](https://clerk.com), a sign-in service, keeps it:

- Your email address, name and picture.
- How you sign in: GitHub, Google, Apple, or an email address with a password. You can add passkeys.
- Your sign-in sessions, with their device, browser, IP address and approximate location.

If you set a password, Clerk stores it hashed. The apps never see it.

## Signing in isn't enough

An account alone doesn't open a computer. Each new device has its own key, and one of your computers or approved devices has to [approve it](/docs/computers/devices#approve-a-device). Someone who got into your account could see your computers' names, and could ask to connect. They couldn't open a thread unless you allowed them.

So if a request appears that you didn't start, choose **Deny** and check your account's sign-in methods.

## Where the sign-in is kept

| Where you signed in | Where it's kept |
| --- | --- |
| Desktop app | In the system keychain or the system's encrypted storage. On Linux without a keyring, only in memory, so you sign in again after you quit |
| Phone app | In the system keychain or encrypted storage |
| Browser client | In the browser's own storage, for a day |

`npx plx-cli` commands that change your account open a browser to sign in each time.

## See and change it

Open the profile menu at the bottom of the app's sidebar and choose **Manage account**. Changes to your email address, password, passkeys and browser sessions open your account page in the browser, at `accounts.parallax.codes`. Ending a browser session there signs out that browser, not a Parallax app. To take away a device's access, [revoke it](/docs/computers/devices#take-a-device-off). [Delete your account](/docs/help/delete-account) explains how to remove the account.
