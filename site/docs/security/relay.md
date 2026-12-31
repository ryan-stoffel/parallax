---
title: What the relay sees
description: What Parallax Relay stores, what it can and can't see, and what notifications give away.
sources: [site/public/privacy.html, relay/src/host.ts, relay/src/user.ts, relay/src/turn.ts, relay/src/meter.ts, relay/src/push.ts, relay/src/stream.ts, relay/src/log.ts, daemon/src/relay.rs, daemon/src/attempt.rs, daemon/src/relay/seal.rs]
---

Parallax Relay is the server at `relay.parallax.codes` that carries connections between your devices when they aren't on the same network. It runs on Cloudflare. [Parallax Connect](/docs/computers/connect) is the feature that uses it.

## What it can't see

The relay carries your threads encrypted from your device to your computer. It can't read or change prompts, replies, code, files, terminal output or attachments, and it stores none of them.

## What it can see

- Which of your computers are online.
- When a connection opens and closes, and how many bytes it carries.
- The IP address of a device that connects. It uses it to limit how many requests one address can make, and doesn't store it.
- A random id for each try at connecting, which lets you [match the logs on both computers](/docs/help/logs#find-out-where-a-connection-stopped). It's new each time and says nothing about you or your computers. The relay keeps it only until that connection closes.
- What your computers tell each other about access: the key ids of the devices and computers you removed or made read-only, whether new devices need approval, and each computer's proof that it's on your account. The proof is signed by our sign-in service and holds your account's id and the key ids of the computer and its app. The relay passes these on without storing them, and can't change them.
- The contents of a webhook, if you use one for a [schedule](/docs/automation). The service that sends it sends it to the relay, which passes it on.

## What it stores

| For | What | How long |
| --- | --- | --- |
| Your account | Its id, the ids of up to 10 computers, and the ids of up to 100 you removed | Until you delete the account. A removed computer's id goes sooner if you set it up again or remove 100 more after it |
| The route for when [there's no direct path](#direct-connections-between-computers) | Each password, so that a connection that dropped can use it again. Its name, your account's random-looking id, the computer and connection it's for, and when it ends. And whether your account used its share of the day | A password, for up to about 10 minutes. The rest about it, for up to about 25. The day's share, until the next day |
| Each phone | The push token Apple or Google gave the app, up to 20 | Until it stops working, newer ones replace it, or you delete the account |
| Each computer | Its id, public key, name, account, when it last connected, and the bytes it sent on the last day it sent any | Until you remove it or delete the account |
| Open connections | Random ids | Until each closes |
| Webhooks | A hash of the address, and a request that came while your computer was offline or didn't answer in time | A held request, up to 24 hours |
| Guest links | The link's id, a hash of its pass, when it expires, and the bytes used on the last day | Until the link ends or your computer disconnects. The byte counts stay longer, as [the privacy policy](/privacy) explains |

What the relay deletes can stay in Cloudflare's own history of the storage for up to 30 days.

The relay keeps no log lines. Cloudflare keeps its own sample of requests, with IP addresses and paths, for at least 31 days.

## What a notification gives away

When a thread needs you, finishes or fails, your computer asks the relay to notify your phones. The relay, and Apple or Google, see:

- The phone's push token.
- A fixed line, such as "A thread finished".
- The ids of the computer and the run.

The thread's title and the start of the reply travel sealed with a key your computer made, which only your phones have. Your phone opens them. [Notifications](/docs/phone-and-browser/notifications) says what you see on each system.

## The browser client is different

The connection is encrypted in the same way, but the page's code comes from `app.parallax.codes` each time you open it. Whoever can publish that site could change the code and read what the browser can. The installed apps don't have this weakness. [Parallax on the web](/docs/phone-and-browser/web#before-you-turn-it-on) explains the choice.

## Direct connections between computers

Two of your computers that are connected through the relay also try to [connect directly](/docs/computers/routes#direct-connections-over-the-internet). For that, each asks Cloudflare's address service, `stun.cloudflare.com`, for its own public IP address, and they tell each other their addresses inside the encrypted connection. Cloudflare sees that a computer at that address asked. The relay doesn't see the addresses they exchange.

Two computers with [no direct path](/docs/computers/routes#when-theres-no-direct-path) send their data through another Cloudflare server, `turn.cloudflare.com`. This is the same for every account. Cloudflare then sees both computers' public addresses, when data passes and how much. It can't read or change the data, which is encrypted between the two computers. To allow the route, the relay asks Cloudflare for a password that works for 15 minutes, and for another as long as the connection uses the route. It sends Cloudflare a random-looking id for your account, not your name or email address. Cloudflare counts how much data passes under that id, and the relay reads that count to keep the route inside [its limits](/docs/computers/limits#traffic).

You can [turn both off](/docs/computers/routes#turn-direct-connections-off).

## Use Parallax without the relay

Signing in to the app connects a computer to the relay, before you publish it. To stay off the relay, don't sign in, or [undo what signing in did](/docs/computers/connect#undo-what-signing-in-did). If the computer is published, [turn Parallax Connect off](/docs/computers/connect#turn-it-off).

You can still connect on [your own network](/docs/computers/network), over Tailscale, or over [SSH](/docs/computers/ssh).
