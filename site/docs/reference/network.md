---
title: Ports and addresses
description: The ports Parallax listens on, and the servers each part contacts, for a firewall or a proxy.
sources: [daemon/src/relay.rs, daemon/src/remote.rs, daemon/src/direct/transport.rs, daemon/src/tailnet.rs, daemon/src/clerk.rs, daemon/src/browser.rs, daemon/src/providers, daemon/src/methods/provider_updates.rs, apps/desktop/src/main/account.ts, apps/desktop/src/main/telemetry.ts, apps/desktop/src/main/updater.ts, apps/desktop/src/main/main.ts, scripts/connect.sh, site/public/privacy.html]
---

Parallax opens no port to the network until you turn on a feature that needs one. For Parallax Connect you don't open any port on your router: every connection goes out.

## Ports it listens on

| Port | When | Who can connect |
| --- | --- | --- |
| 7341, TCP | [Network access](/docs/computers/this-computer#network-access) is on. Publishing with [Parallax Connect](/docs/computers/connect) turns it on | Devices on private networks, and only ones you approved or paired |
| 7340, TCP | The [Tailscale switch](/docs/computers/network#tailscale) is on | Your own untagged devices, on the computer's Tailscale address |
| A random port, UDP | A device makes a [direct connection](/docs/computers/routes#direct-connections-over-the-internet) | That device |
| mDNS, `_parallax._tcp` | Only while a pairing or setup code is waiting | Announces the computer to the local network |

`PLXD_REMOTE_PORT` changes 7341.

## Servers Parallax runs

Allow these for Parallax Connect. They use HTTPS and WebSockets on port 443.

| Address | Used by | For |
| --- | --- | --- |
| `relay.parallax.codes` | `plxd`, the apps, the browser client | The [relay](/docs/security/relay) |
| `clerk.parallax.codes` | The apps, `plx`, `plxd`, the browser client | Signing in |
| `accounts.parallax.codes` | Your browser | Your account page |
| `app.parallax.codes` | Your browser | [Parallax on the web](/docs/phone-and-browser/web) |

## Other servers

| Address | Used by | For |
| --- | --- | --- |
| `stun.cloudflare.com`, UDP port 3478 | `plxd` | Finding a computer's public address for a direct connection |
| `github.com`, `api.github.com`, and the address GitHub sends downloads from | The apps, `plxd`, `plx`, the install scripts | Releases, updates, and pull requests |
| `raw.githubusercontent.com` | Your terminal | The install scripts |
| `registry.npmjs.org` | `npx`, `plxd` | `plx-cli`, and the packages that run Claude Code and Cursor |
| `nodejs.org` | The connect scripts | Node.js, when the computer has none |
| `storage.googleapis.com` | `plxd` | The headless browser that agents can use, the first time |
| `us.i.posthog.com` | The desktop app | [Usage events](/docs/security/usage-events), which you can turn off |
| `cdn.agentclientprotocol.com` | The desktop app | The list of agents, when you add a provider |
| `open-vsx.org`, `openvsx.eclipsecontent.org` | The desktop app | Finding and installing themes |
| `clients2.google.com`, `chromewebstore.google.com` | The desktop app | Extensions you install in the app's browser |
| GitHub's image servers | The desktop and phone apps | Pictures of a pull request's authors |
| Any server that hosts an image in a pull request | The desktop and phone apps | The images in its text and comments. Whoever wrote the text chose the server, and it sees your IP address |
| The image servers of Clerk or the service you sign in with | The apps | Your profile picture |
| Google's Firebase | The phone app on Android | Registering for notifications |
| `api.linear.app`, or your Atlassian site | `plxd` | Issues, if you connect Linear or Jira |
| `api.anthropic.com`, `chatgpt.com`, `cursor.com` and other providers' addresses | `plxd` | Your account and [usage limits](/docs/threads/usage-limits) with a provider you signed in to |

Agents contact their own providers, and any address their commands use.

## Behind a proxy

`plxd` uses `HTTPS_PROXY` for the relay and the sign-in service. `plx` doesn't use a proxy for its own requests. [Through a proxy](/docs/computers/connect#through-a-proxy) lists which proxies work.
