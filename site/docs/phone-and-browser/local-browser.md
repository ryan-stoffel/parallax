---
title: A browser on your network
description: Use Parallax in a web browser, served by your own computer, with no account.
sources: [daemon/src/server/remote.rs, daemon/src/server/mod.rs, apps/desktop/src/renderer/web.ts, apps/desktop/src/renderer/webBridge.ts, apps/desktop/src/renderer/settings/LanSettings.tsx, apps/desktop/src/main/plxd.ts]
---

Your computer can serve Parallax as a web page to other devices on your network. The page comes from your own `plxd`, so nothing passes through a server of ours.

The computer needs the Parallax app installed. One set up only with `plx connect` doesn't have the page's files.

## Turn it on

1. On the computer, open **Settings > Sharing & access**.
2. Turn on **Network access**, then **Open in a browser on this network**. The row shows the page's address, such as `https://192.168.1.20:7341`.
3. On the other device, open that address.

## Check the certificate

The browser warns that it doesn't know the certificate, since your computer made it itself. Before you continue:

1. Open the certificate's details in the browser's warning.
2. Compare its SHA-256 fingerprint with the one under **Open in a browser on this network**.
3. Continue only if they match. A different one means something else is answering.

## Pair the browser

1. On the computer, choose **Pair a device** under **Devices with access**.
2. Type the code on the page.

The code works once, for 5 minutes. The browser stays paired after that.

> [!WARNING]
> A paired browser has full control of the computer until you make it read-only or revoke it.

## What it can and can't do

It shows the same app as the desktop, for this one computer. It can't:

- Reach your other computers.
- Open files in your editors, or use the desktop app's built-in browser.
- Make a link for [Parallax on the web](/docs/phone-and-browser/web).
- Change the desktop app itself, such as its updates.

## Turn it off

Turning off **Open in a browser on this network** disconnects paired browsers. They work again when you turn it back on. To remove one for good, choose **Revoke** on it.
