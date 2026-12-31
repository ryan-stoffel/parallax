---
title: Limits
description: How many computers, connections, requests and bytes Parallax Connect and pairing allow, and what happens at each limit.
sources: [relay/src/host.ts, relay/src/user.ts, relay/src/stream.ts, relay/src/meter.ts, daemon/src/server/remote.rs, daemon/src/server/remote/access.rs, daemon/src/server/remote/guest.rs, daemon/src/remote.rs, apps/desktop/src/renderer/relayCap.ts]
---

These limits apply to Parallax Connect and to devices that connect to your computers. Working on the computer in front of you, or over SSH, has none of them.

## Your account

| What | Limit |
| --- | --- |
| Computers on one account | 10 |
| Phones that get notifications | 20 |

To add an eleventh computer, [remove one](/docs/computers/connect#remove-a-computer) first.

## Traffic

Each computer can send and receive 2 GiB a day through the relay, both directions together. The day resets at 00:00 UTC. Each message counts as at least 16 KiB.

At 80% the app shows a notice with the time it resets. Past the limit, the relay closes that computer's connections and refuses new ones until the reset. Connections over your own network or Tailscale don't count and keep working.

What goes over a [direct connection](/docs/computers/routes#direct-connections-over-the-internet) or the [fast route](/docs/computers/routes#when-theres-no-direct-path) doesn't count either. Both need the connection through the relay, so past the limit they stop with it.

The fast route has limits of its own: 0.5 GB a day and 6 connections at once, for all of an account's computers together. The day resets at 00:00 UTC. All accounts together also share a monthly limit, and a number of connections at a time. Past any of these, connections use the relay, with no error, and the fast route comes back by itself once there's room.

## Connections

For each computer, through the relay:

| What | Limit |
| --- | --- |
| Open at once | 16 |
| New ones a minute | 30 |

Past these, a device waits and tries again. A connection check counts as one new connection.

## Approving devices

| What | Limit |
| --- | --- |
| Requests waiting on a computer | 1 |
| How long a request waits | 10 minutes |
| New requests an hour, for each computer | 5 |
| Setup code | Works once, for 10 minutes |
| Setup codes typed an hour, for each computer | 5 |
| Pairing code on your network | Works once, for 5 minutes, and locks after 5 wrong tries |

The two hourly counts and a waiting request survive a restart of `plxd`. Codes don't: after a restart, show a new one.

## Webhooks and notifications

| What | Limit |
| --- | --- |
| Size of a webhook | 1 MiB |
| Webhooks a minute, for each computer | 600 |
| Webhooks a minute, for each address | 60 |
| Webhooks held while a computer is offline | 1,000 in all, 100 for each address, and 50 MiB |
| How long they're held | 24 hours |
| Phone notifications a minute, for each computer | 60 |

## Guest links

| What | Limit |
| --- | --- |
| Links at once, for each computer | 20 |
| How long a link works | 24 hours |
| Open connections for each link, and for all links on a computer | 2 and 4 |
| Traffic a day for each link, and for all links on a computer | 128 MiB and 256 MiB |
| Messages waiting on each link | 5 |
| Files with a message | 4, and 10 MB together |

[Guest links](/docs/phone-and-browser/guests) explains what they're for.
