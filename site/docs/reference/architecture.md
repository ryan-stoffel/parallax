---
title: Architecture
description: The programs that make up Parallax, how they talk to each other, and where the code for each is.
sources: [docs/PLAN.md, docs/decisions/README.md, daemon/README.md, daemon/src/lib.rs, daemon/src/relay.rs, daemon/src/remote.rs, relay/README.md, relay/src/index.ts, apps/desktop/src/main/plxd.ts, apps/mobile/package.json, web/wrangler.toml]
---

Parallax is two main programs: an app that shows you things, and `plxd`, which does everything else. That's why an agent keeps working when you close the app, and why the app, a phone and a terminal can show the same thread at once.

```text
 Desktop app ─┐                    ┌─ Claude Code, Codex, Cursor
 Terminal ────┤                    │  and other agents
              ├──── plxd ──────────┤
 Phone app ───┤      │             ├─ git worktrees
 Browser ─────┘      │             └─ gh
      │              │
      └─── relay ────┘
```

## plxd

`plxd` is written in Rust. One runs for each user on each computer. It:

- Starts agents, keeps their sessions, and passes on what they say.
- Makes worktrees, and saves a checkpoint of each turn.
- Keeps threads, projects and settings in a SQLite database in [the data folder](/docs/computers/data-folder).
- Runs schedules and watches pull requests.
- Lets your other devices in, once they show they're yours.

Every change is an event in the database. A device that connects gets the state, and then each new event as it happens.

## Agents

Agents are the providers' own programs, such as Claude Code, or their official libraries. `plxd` starts them on the computer, with the sign-in you made there. For Claude Code and Cursor it uses a small Node.js program beside it, which is why those need Node.js.

`plxd` also gives each agent [tools](/docs/agent-tools), for example to start another thread or to use a browser.

## The clients

| Client | Built with | How it reaches `plxd` |
| --- | --- | --- |
| Desktop app | Electron and React | Runs `plxd attach` on this computer or over SSH, and `plxd dial` for others |
| Terminal | Part of `plxd` | Its socket |
| Phone app | React Native, with Expo | An encrypted WebSocket, on the network or through the relay |
| Browser | The desktop app's interface as a web page | The same |

## The protocol

Clients and `plxd` exchange JSON-RPC 2.0 messages, one JSON object on each line. When a client connects, both sides say which version and features they support, so an app and a `plxd` of different ages can work together. The app turns off what the other side doesn't have.

The protocol is for Parallax's own programs. It isn't a public API and can change.

## The relay

The relay is a Cloudflare Worker. Each computer with Parallax Connect on keeps one connection open to it. When a device wants that computer, the relay asks `plxd` to open a second connection, and joins the two. The device then sets up TLS with `plxd` through it, so the relay only passes on encrypted bytes.

The relay also hands on [webhooks](/docs/automation) and asks Apple or Google to send [notifications](/docs/phone-and-browser/notifications). [What the relay sees](/docs/security/relay) lists what it stores.

Once connected, two computers may move to a [direct connection](/docs/computers/routes#direct-connections-over-the-internet).

## Where the code is

Everything is in [one repository](https://github.com/ryan-stoffel/parallax).

| Folder | What's in it |
| --- | --- |
| `apps/desktop` | The desktop app |
| `apps/mobile` | The phone app |
| `daemon` | `plxd` and the terminal version |
| `crates` | Rust libraries, with the protocol in `parallax-protocol` |
| `sidecar` | The Node.js programs that run Claude Code and Cursor |
| `relay` | The relay |
| `web` | What serves the browser client at `app.parallax.codes` |
| `site` | This website and these docs |
| `packages/plx` | The `plx` command |
| `scripts` | Install scripts, and tools for tests and releases |
| `docs/decisions` | Why things are the way they are, one record for each decision |
