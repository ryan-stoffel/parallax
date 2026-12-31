---
title: Ports and addresses
description: The ports Parallax listens on, and the servers each part contacts, for a firewall or a proxy.
sources: [daemon/src/relay.rs, daemon/src/remote.rs, daemon/src/direct/transport.rs, daemon/src/tailnet.rs, daemon/src/clerk.rs, daemon/src/browser.rs, daemon/src/providers, daemon/src/methods/provider_updates.rs, apps/desktop/src/main/account.ts, apps/desktop/src/main/telemetry.ts, apps/desktop/src/main/updater.ts, apps/desktop/src/main/main.ts, scripts/connect.sh, site/public/privacy.html]
---

Parallax opens no port to the network until you turn on a feature that needs one. For Parallax Connect you don't open any port on your router: every connection goes out.

## Ports it listens on

| Port | When | Who can connect |
| --- | --- | --- |
| 7341, TCP | [Network access](/docs/computers/this-computer#network-access) is on. Publishing with [Parallax Connect](/docs/computers/connect) turns it on | Devices on private networks, and only ones on your account, or that you approved or paired |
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
| `stun.cloudflare.com`, UDP port 3478, or 443 if that one doesn't answer | `plxd` | Finding a computer's public address for a [direct connection](/docs/computers/routes#direct-connections-over-the-internet) |
| `turn.cloudflare.com`, on the same ports | `plxd` on the computer you connect to | Carrying the data when [there's no direct path](/docs/computers/routes#when-theres-no-direct-path) |
| Cloudflare's relay addresses, any UDP port | `plxd` on the computer you connect from | The same route when there's no direct path |
| `github.com`, `api.github.com`, and the address GitHub sends downloads from | The apps, `plxd`, `plx`, the install scripts | Releases, updates, the `gh` tool, and your repositories, pull requests, and issues |
| `raw.githubusercontent.com` | Your terminal | The install scripts |
| `registry.npmjs.org` | `npx`, `npm`, `plxd` | `plx-cli`, agents and their updates, the packages that run Claude Code and Cursor, and the tool that counts your usage |
| Homebrew's servers | `brew` | Updates to Claude Code and Codex, if Homebrew installed them |
| PyPI | `uvx` | Agents published as Python packages |
| An agent's own site, such as `claude.ai` or `x.ai` | A terminal, `plxd` | Installing or updating that agent |
| `nodejs.org` | The connect scripts | Node.js, when the computer has none |
| `storage.googleapis.com` | `plxd` | The headless browser that agents can use, the first time and when Parallax updates it |
| Any site an agent opens | `plxd`'s headless browser, and the desktop app | The page, and for the app, the site's icon |
| `us.i.posthog.com` | The desktop app | [Usage events](/docs/security/usage-events), which you can turn off |
| `cdn.agentclientprotocol.com`, and the servers that host the agents' icons | The desktop app | The list of agents, when you add a provider |
| `openrouter.ai`, `ollama.com` | `plxd` | Lists of models, if you added them as providers |
| `open-vsx.org`, `openvsx.eclipsecontent.org` | The desktop app | Finding and installing themes |
| `clients2.google.com`, `chromewebstore.google.com` | The desktop app | Extensions you install in the app's browser |
| `accounts.google.com` | The desktop app | Which Google account is signed in to the app's browser, at each start and when you sign in or out there |
| `redirector.gvt1.com`, and the address it sends downloads from | The desktop app on Linux, and on Windows when Windows can't check the spelling itself | The spell checker's dictionary |
| Any site you open in the app's browser | The desktop app | The page |
| Any site linked in a thread, or in some of the documents the app shows | The desktop app | The site's icon |
| GitHub's image servers | The desktop and phone apps | Pictures of a pull request's authors |
| Any server that hosts an image in a pull request | The desktop and phone apps | The images in its text and comments. Whoever wrote the text chose the server, and it sees your IP address |
| The image servers of Clerk or the service you sign in with | The apps | Your profile picture |
| Google's Firebase | The phone app on Android | Registering for notifications |
| `api.linear.app`, or your Atlassian site | `plxd` | Issues, if you connect Linear or Jira |
| `api.anthropic.com`, `chatgpt.com`, `cursor.com` and other providers' addresses | `plxd` | Your account and [usage limits](/docs/threads/usage-limits) with a provider you signed in to |

Agents contact their own providers, and any address their commands use.

## Behind a proxy

`plxd` uses `HTTPS_PROXY` for the relay and the sign-in service. `plx` doesn't use a proxy for its own requests. [Through a proxy](/docs/computers/connect#through-a-proxy) lists which proxies work.
