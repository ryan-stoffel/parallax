---
title: How Parallax is put together
description: What runs on your computers, what Parallax's services do, and what each part can see.
sources: [site/public/privacy.html, daemon/src/server/remote.rs, daemon/src/relay.rs, daemon/src/server/setup.rs, daemon/src/windows.rs, relay/src/host.ts]
---

Your threads, prompts, code and files stay on your computers. Agents run there, as your user. Parallax's own services hold your account and connect your devices to each other. They can't read your threads.

[The privacy policy](/privacy) is the full statement of what's collected. This section explains how it works.

## The parts

| Part | Where it runs | What it holds or sees |
| --- | --- | --- |
| `plxd` | On each computer that runs agents | Everything: threads, files, settings, and the devices that may use it |
| The desktop app, phone app and terminal | On your devices | What they show you, read from `plxd` |
| The browser client | In a browser, with its code from `app.parallax.codes` or from your own `plxd` | What it shows you. See [Parallax on the web](/docs/phone-and-browser/web) for what you trust |
| Your account | At Clerk, a sign-in service | Your email address, name, picture and sign-in methods. See [Accounts and devices](/docs/security/accounts) |
| Parallax Relay | On Cloudflare, at `relay.parallax.codes` | Which of your computers are online, and how much they send. See [What the relay sees](/docs/security/relay) |
| AI providers | At Anthropic, OpenAI and others | The prompts and code your agents send them, straight from your computer, on your own accounts |

You can use Parallax on one computer without an account. Then nothing goes through the relay.

## Who can reach plxd

| From | How it's protected |
| --- | --- |
| The same computer | A socket, or a named pipe on Windows, that only your user can open. Every program running as you can use it |
| Your network, with **Network access** on | TLS 1.3, and only devices on your account, or ones you approved or paired |
| Anywhere, once the computer is published with Parallax Connect | The same TLS connection, carried by the relay |
| Tailscale, with the **Tailscale** switch on | Your tailnet. Every untagged device of your Tailscale user gets in, with full access |
| SSH | Your SSH server's own sign-in |
| A guest link | One thread, for up to 24 hours |

**Network access**, **Open in a browser on this network**, the **Tailscale** switch and guest links are off until you turn them on.

Parallax Connect is different. Signing in puts this computer on your account and connects it to the relay, for notifications and webhooks. Your devices can't reach it until you publish it, which turns on **Network access** too. To keep it off the relay, [undo what signing in did](/docs/computers/connect#undo-what-signing-in-did).

A device that's let in has full control of the computer, as you do, unless you made it [read-only](/docs/computers/devices#make-a-device-read-only). A phone or computer signed in to your account is let in by itself, unless you [require approval](/docs/computers/devices#require-approval-for-new-devices). So keep [your account](/docs/security/accounts) safe.

## End-to-end encryption

Each computer makes its own key the first time it needs one. A device that connects accepts only that key, so nobody in between can pose as your computer. The encrypted connection runs from the device to the computer. The relay passes it on without being able to open it.

A device shows your computers that it's yours with a signature from the sign-in service, which names the device's own key. The relay can't make one, so it can't let a device in. Your computers show each other the same before their agents work on one another. So if the relay were taken over and added a made-up computer to your list, your agents wouldn't use it. Where you use a code instead, the digits prove that both ends are talking to each other.

[Direct connections](/docs/computers/routes#direct-connections-over-the-internet) use the same encryption. To set one up, two of your computers each ask `stun.cloudflare.com` for their public address, and tell each other the answer. So Cloudflare, and the other computer, see those addresses. Computers with [no direct path](/docs/computers/routes#when-theres-no-direct-path) send their data through another Cloudflare server, `turn.cloudflare.com`, encrypted in the same way.
