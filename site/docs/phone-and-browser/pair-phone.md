---
title: Pair a phone on the same network
description: Connect the phone app to a computer that isn't on your Parallax account, with a one-time code.
sources: [apps/mobile/src/PairScreen.tsx, apps/mobile/src/pairing.ts, apps/mobile/src/machines.ts, daemon/src/server/remote.rs]
---

A computer on your Parallax account doesn't need pairing. Use this for one that isn't, while your phone is on the same network.

1. On the computer, open **Settings > Sharing & access** and turn on **Network access**.
2. Under **Devices with access**, choose **Pair a device**. It shows a code such as `7KQ-4M2`.
3. On the phone, open **Settings > Connections > Add computer**, then choose **Pair a computer on this Wi‑Fi instead**.
4. Pick the computer, or type its address, such as `192.168.1.20`.
5. Type the code and tap **Pair**.

The code works once, for 5 minutes, and locks after 5 wrong tries.

> [!WARNING]
> A paired phone has full control of that computer until you make it read-only there.

## Limits

- It works only on that network. For anywhere else, use [Parallax Connect](/docs/computers/connect).
- The phone keeps one computer paired this way at a time. Pairing a second replaces the first.
- You still sign in to a Parallax account to use the app.
- Notifications come only while the app is open, or for about 30 seconds after.

If the phone finds no computers, allow Parallax to use the local network in the phone's settings, or type the address.
