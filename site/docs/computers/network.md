---
title: On your network and Tailscale
description: Add a computer with a one-time code on the same network and no account, or let your Tailscale devices in.
sources: [apps/desktop/src/renderer/settings/LanSettings.tsx, daemon/src/server/remote.rs, daemon/src/remote.rs, daemon/src/tailnet.rs, daemon/src/server/tailnet.rs, packages/plx/src/tailscale-setup.mjs]
---

Two ways to reach a computer need no Parallax account: pairing on the same network, and Tailscale.

## Pair two computers

Pairing uses a short code that you read from one screen and type on the other. It works while both computers are on the same network.

On the computer you want to reach:

1. Open **Settings > Sharing & access**.
2. Turn on **Network access** and confirm.
3. Under **Devices with access**, choose **Pair a device**. A code such as `7KQ-4M2` appears.

On the computer you're using:

1. Open **Settings > Computers**, choose **Add computer**, then **On this network**.
2. Pick the computer from the list. If it isn't there, choose **Enter an address instead** and type its address, such as `192.168.1.20`.
3. Type the code and choose **Pair**.

A code works once, for 5 minutes. After 5 wrong tries it locks, and you need a new one. The list finds computers by mDNS, which some networks and firewalls block. An address works without it.

> [!WARNING]
> A paired computer has full control of the other one. It can run agents and commands, open terminals, change settings and pair more devices, until you make it read-only. Share a code only with your own computers.

Pairing goes one way. To reach the first computer from the second and the second from the first, pair twice.

A paired computer is reachable on that network only. If its address changes, remove it and pair again, or use [Parallax Connect](/docs/computers/connect), which keeps addresses up to date.

## Tailscale

Tailscale is a private network between your own devices. Parallax can use it in two ways.

### As a route

If both computers are on your Parallax account and on Tailscale, there's nothing to do. Each computer reports its Tailscale address, and Parallax tries it along with the others. Approval works as it always does.

### Without an account

The **Tailscale** switch in **Settings > Sharing & access** lets every untagged device of your own Tailscale user in, with full access and no pairing.

- `plxd` listens on port 7340 of the computer's Tailscale address, and on no other address.
- For each connection it asks Tailscale who is calling. It refuses devices of other users, and devices with a tag. If this computer is tagged, it refuses everyone.
- Computers with the switch on find each other and appear in **Settings > Computers** by themselves.
- In the packaged app, turning it on also sets `plxd` up to [start when you sign in](/docs/computers/keep-running).

> [!WARNING]
> Anyone who can use one of your untagged Tailscale devices gets full control of this computer. There's no approval and no read-only mode for this way in.

This is an older way in that is being replaced by the account. The app offers **Turn on Parallax Connect** on a computer that is "Only on Tailscale".

In a terminal, `plxd connect on` and `plxd connect off` turn the same switch. A running `plxd` follows within 10 seconds.

### Set up a computer over Tailscale from a terminal

`plx devices` lists your Tailscale devices. `plx add` signs in to one over SSH, installs Parallax there, and turns on the **Tailscale** switch, with the full access described above. `plx setup` does the same on the computer you run it on.

```sh
npx plx-cli devices
npx plx-cli add build-box
```

See [the plx command](/docs/reference/plx#tailscale-commands).
