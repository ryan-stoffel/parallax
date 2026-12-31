---
title: Accounts and devices
description: What a Parallax account is, what it holds, and what someone who signs in to it can reach.
sources: [site/public/privacy.html, daemon/src/clerk.rs, daemon/src/remote.rs, daemon/src/server/remote/access.rs, apps/desktop/src/main/account.ts, apps/desktop/src/renderer/Account.tsx, docs/decisions/0116-same-account-devices.md]
---

A Parallax account lets your devices find your computers. Signing in to the app puts the computer on your account and [connects it to the relay](/docs/computers/connect#undo-what-signing-in-did). You need one for [Parallax Connect](/docs/computers/connect), the phone app, and [the browser client](/docs/phone-and-browser/web). You don't need one to run agents on the computer you're on.

It's separate from your accounts with AI providers. Parallax's account service never gets those.

## What the account holds

[Clerk](https://clerk.com), a sign-in service, keeps it:

- Your email address, name and picture.
- How you sign in: GitHub, Google, Apple, or an email address with a password. You can add passkeys.
- Your sign-in sessions, with their device, browser, IP address and approximate location.

If you set a password, Clerk stores it hashed. The apps never see it.

## Keep it as safe as your computers

A phone or computer that signs in to your account [gets full access](/docs/computers/devices) to the computers you published. So someone who can sign in as you can use them too. Use a strong password or a passkey, and protect the GitHub, Google or Apple account you sign in with.

To be asked about each new device first, turn on [Require approval for new devices](/docs/computers/devices#require-approval-for-new-devices) on every computer. A stolen sign-in then gets only a request that waits for you.

The desktop app shows a notice when a device joins. If you don't know the device, choose **Remove**. If a request appears that you didn't start, choose **Deny**. In both cases, change your password, check your sign-in methods, and end the sessions you don't know. That stops a browser, not a Parallax app that's already signed in as you. **Remove** is what stops the app: your computers refuse its key, and ask you before they let in a new one.

## Where the sign-in is kept

| Where you signed in | Where it's kept |
| --- | --- |
| Desktop app | In the system keychain or the system's encrypted storage. On Linux without a keyring, only in memory, so you sign in again after you quit |
| Phone app | In the system keychain or encrypted storage |
| Browser client | In the browser's own storage, for a day |

`npx plx-cli` commands that change your account open a browser to sign in each time.

## See and change it

Open the profile menu at the bottom of the app's sidebar and choose **Manage account**. Changes to your email address, password, passkeys and browser sessions open your account page in the browser, at `accounts.parallax.codes`. Ending a browser session there signs out that browser, not a Parallax app. To take away a device's access, [revoke it](/docs/computers/devices#take-a-device-off). That doesn't sign it out of your account, but each computer that has heard of it asks you before it lets the device back in. [Delete your account](/docs/help/delete-account) explains how to remove the account.
