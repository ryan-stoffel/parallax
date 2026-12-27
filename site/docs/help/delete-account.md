---
title: Delete your account
description: Delete your Parallax account from the phone, the desktop app or the web, and what is deleted and kept.
sources: [site/public/delete-account.html, site/public/privacy.html, relay/src/deletion.ts, apps/desktop/src/renderer/Account.tsx]
---

You can delete your Parallax account yourself, at any time. It doesn't touch your threads, code or files, which are on your own computers.

> [!WARNING]
> The account is deleted at once, and that can't be undone.

## From the desktop app

1. Open the profile menu at the bottom of the sidebar and choose **Manage account**.
2. Under **Security**, choose **Delete account**. Your account page opens in the browser.
3. Choose **Delete account** there, and type "Delete account" to confirm.

## From the phone app

1. Open **Settings** and tap your name at the top.
2. Under **Security**, tap **Delete** next to **Delete account**, then **Continue**.
3. On the page that opens, choose **Delete account**, and type "Delete account" to confirm.

## From the web

1. Open [your account's security page](https://accounts.parallax.codes/user/security) and sign in.
2. Choose **Delete account**, and type "Delete account" to confirm.

If you can't sign in, the [account deletion page](/delete-account) says how to reach support.

An account made before December 2026 may be on Parallax's earlier sign-in service. These steps don't delete that one. Contact support to have it deleted.

## What happens then

- Your sign-in ends on every device. Each app notices within a day.
- The relay deletes your list of computers, their registrations, webhook addresses, guest links and byte counts, and your phones' push tokens. If a step fails, it's tried again for about a day.
- Your computers can't reach each other through Parallax Connect anymore. You don't need to remove them first.

## What stays

| What | For how long |
| --- | --- |
| Threads, code and files on your computers | Until you delete them. See [Uninstall Parallax](/docs/start/uninstall) |
| What the browser client kept in a browser | Until you clear that browser's data for `app.parallax.codes` |
| A mark at the relay that the account was deleted | 25 hours, or longer if a computer couldn't be disconnected |
| Earlier states of the relay's storage, which Cloudflare keeps | Up to 30 days |
| Cloudflare's sample of requests, with IP addresses | At least 31 days |
| [Usage counts](/docs/security/usage-events) from the desktop app | 1 year from when each was sent |

The [privacy policy](/privacy) and the [account deletion page](/delete-account) have the full details.
