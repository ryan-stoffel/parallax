---
title: Parallax on the web
description: Open your computers in any browser at app.parallax.codes, and what you trust when you do.
sources: [apps/desktop/src/renderer/hosted.ts, apps/desktop/src/renderer/hosted/Boot.tsx, apps/desktop/src/renderer/hosted/flow.ts, apps/desktop/src/renderer/settings/LanSettings.tsx, apps/desktop/src/renderer/AccountPrompts.tsx, daemon/src/server/remote.rs, web/README.md, docs/decisions/0108-hosted-browser-client-guest-links.md]
---

`app.parallax.codes` runs Parallax in a web browser and reaches your computers through Parallax Connect. Use it on a computer where you can't install anything. Every computer refuses it until you turn it on there.

## Before you turn it on

The connection is encrypted from the browser to your computer, and the relay can't read it. But the page is one end of that encryption, and its code comes from our server each time you open it. Whoever can publish that site could change the page, read what the browser can read, and use the browser's access.

The desktop and phone apps don't load their code from that site. If you'd rather not depend on it, use them and leave this off.

You can check that the site serves the files of a public release:

```sh
npx plx-cli web verify
```

It compares every file with the hashes in the release. It shows what your own request got, so it can't rule out that someone else was served something different.

## Turn it on

On each computer you want to use this way:

1. Turn on [Parallax Connect](/docs/computers/connect).
2. Open **Settings > Sharing & access** and turn on **Parallax on the web**.

## Open it in a browser

1. On the computer, choose **Show link** beside **Open in a browser from anywhere**. It shows a link and a QR code. They hold the computer's id and no secret.
2. Open the link in the browser and choose **Sign in**. You sign in on your account's page and come back.
3. The page shows a 6-digit code. A device that already uses the computer shows one too.
4. If all six digits match, choose **Allow** on that device, and **All six digits match** in the browser.

> [!WARNING]
> Compare the code itself. A matching computer name proves nothing. If the codes differ, choose **They don't match**.

### Read-only or full control

**Read-only** is ticked when you allow a browser. It can then read threads but not send, run or change anything. Untick it to give full control.

You can't raise a read-only browser to full control later. Revoke it, sign in from that browser again, and allow it with **Read-only** unticked.

## Your other computers

**Settings > Computers** in the page lists the others this browser can open, one at a time. They must have **Parallax on the web** on too. Opening one for the first time can ask you to sign in again, since a computer takes only a sign-in from the last minute.

A sign-in lasts a day. After that, sign in again. You don't need to allow the browser again.

## What's different from the app

- One computer at a time.
- Images from other sites, such as those in pull requests, show as links, and GitHub pictures as initials.
- No themes from Open VSX.
- No notifications.
- You can't pair with a code there. If a page at that address asks for a pairing or setup code, don't type one.

## Sign out

**Sign out** in the menu at the foot of the sidebar deletes everything the page kept in the browser: its key, your sign-in, the list of computers and the settings. On a shared browser, do two more things:

- Clear the browser's data for the other addresses under `parallax.codes`, where your account sign-in is kept.
- [Revoke the browser](/docs/computers/devices#take-a-device-off) in **Devices with access**. It has a name such as "Browser on a Mac".

Safari can delete what the page kept after 7 days without a visit. You then allow the browser again as a new one.

## Turn it off

Turn off **Parallax on the web**. Every such browser loses that computer at once, and every guest link to it ends. They're refused until you turn it on again.
