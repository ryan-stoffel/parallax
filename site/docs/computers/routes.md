---
title: Routes and direct connections
description: The ways Parallax reaches a computer on your account, the order it tries them, and how to change or turn them off.
sources: [apps/desktop/src/preload/routeList.ts, apps/desktop/src/renderer/settings/Routes.tsx, apps/desktop/src/main/accountHosts.ts, daemon/src/remote.rs, daemon/src/direct/transport.rs, daemon/src/local_dial.rs]
---

A route is one way to reach a computer: its address on your network, its Tailscale address, or Parallax Connect. Parallax tries them for you and keeps the one that answers. You only need this page to add an address of your own or to change the order.

Routes are for computers on your Parallax account. Every route leads to the same key, which your device checks before it sends anything, so a wrong address can't pose as your computer.

## Kinds of route

Open a computer's card in **Settings > Computers** to see its routes.

| Kind | What it is |
| --- | --- |
| Same network | An address on a private network, which the computer reports itself |
| Tailscale | The computer's Tailscale address, also reported by the computer |
| Direct | An address you added that is neither of those, or a connection that left Parallax Connect for a direct path |
| Parallax Connect | Through the relay, from anywhere |

## The order Parallax tries them

1. It tries every address route at once.
2. It starts Parallax Connect 200 milliseconds later. On macOS and Linux it starts right away when none of the addresses could be on a network you're connected to, as when you're away from home.
3. The first route that answers with the right key wins, and the others are dropped.

While you're connected through Parallax Connect, Parallax checks the address routes again every 60 seconds, when your network changes, and when you return to the app. If one answers, the connection moves to it. A route that worked and then failed is left alone for 5 minutes.

## Change the order

Drag a route by its handle, or focus the handle and press <kbd>↑</kbd> or <kbd>↓</kbd>. Parallax then tries them from top to bottom, starting each one 200 milliseconds after the one above it.

The order, and any route you add or remove, is saved on this device only.

## Add a route

Add an address when the computer has one it doesn't report, such as a DNS name on a VPN.

1. Open the computer's card and choose **Add route**.
2. Type a DNS name or an address, such as `studio.example.com`. Add a port only if it isn't 7341. Leave out `https://` and any path. Put an IPv6 address with a port in square brackets.
3. Choose **Add**.

> [!NOTE]
> `plxd` accepts connections only from private, link-local, loopback and Tailscale addresses. Forwarding a port on your router to 7341 doesn't work: connections from the internet are closed at once. Use Parallax Connect for that.

## Remove a route

Choose the X beside it. Any route except Parallax Connect can go. A route the computer reports is hidden on this device until you choose **Reset routes** in the computer's menu. That also restores the usual order, and keeps the routes you added.

## Direct connections over the internet

When two of your computers are connected through Parallax Connect, they also try to open a direct encrypted connection to each other. If it works, your data stops passing through the relay, which makes answers faster and doesn't count against the [daily limit](/docs/computers/limits#traffic). If it doesn't, nothing changes: the relay carries on.

The connection through the relay stays open beside it. It carries on if the direct path breaks, and closes both if the device loses its access.

A direct connection is tried only when all of these hold:

- Both ends are computers. Phones, web browsers and guests never use one.
- The device has full access, and it trusts the other computer. Two computers signed in to your account do, once both have [finished signing in](/docs/computers/devices#how-a-device-joins). A server you signed in over SSH [needs its setup code typed first](/docs/computers/connect#compare-a-code-or-type-one).
- You haven't set your own route order.
- Neither end reaches the relay through a proxy.
- Neither end has turned direct connections off.

To set it up, each computer asks `stun.cloudflare.com` for its own public address. The two then tell each other their addresses inside the encrypted connection. Some networks and routers block this, and then the relay is used.

### When there's no direct path

When two computers can't connect directly, their data goes through Cloudflare's servers in a faster way than through the relay. Every account has this, with nothing to turn on, inside [its limits](/docs/computers/limits#traffic). The app shows **Fast route through Parallax Connect**. The same rules as above apply, and both computers need a Parallax version that has it.

The data stays encrypted between the two computers. [What the relay sees](/docs/security/relay#direct-connections-between-computers) says what Cloudflare can see.

You have nothing to set up. If this route stops working, or reaches [a limit of its own](/docs/computers/limits#traffic), the connection goes back to the relay by itself. A request sent at that moment can take about 5 seconds longer. If the network is too slow for it, a large message goes over the relay after about 3 seconds, and the faster ways, direct connections too, rest for at least 30 minutes.

### Turn direct connections off

Create an empty file named `disable-direct` in the computer's [data folder](/docs/computers/data-folder), then reconnect.

```sh
touch ~/.parallax/disable-direct
```

```powershell
New-Item "$env:USERPROFILE\.parallax\disable-direct"
```

This also turns off the route for when there's no direct path. Either computer can refuse, so one file is enough for any connection to that computer. Delete the file and reconnect to allow them again. Your network, Tailscale and relay routes aren't affected.
