---
title: Phone and browser
description: The ways to use Parallax away from the desktop app, and how to choose one.
sources: [apps/mobile/src/App.tsx, apps/desktop/src/renderer/web.ts, apps/desktop/src/renderer/hosted.ts, daemon/src/server/remote/guest.rs]
---

Agents always run on your computers. A phone or a browser shows you their threads and lets you answer.

| Way | Good for | Needs |
| --- | --- | --- |
| [The phone app](/docs/phone-and-browser/phone) | Following every thread on every computer | Building the app yourself, and a Parallax account |
| [A browser on your network](/docs/phone-and-browser/local-browser) | Using one computer from another device at home, with no account | The Parallax app on that computer |
| [Parallax on the web](/docs/phone-and-browser/web) | Using your computers from any browser, anywhere | A Parallax account and [Parallax Connect](/docs/computers/connect) |
| [A guest link](/docs/phone-and-browser/guests) | Showing one thread to someone else for a day | The same, on your side. The guest needs nothing |

## What each one can do

| | Phone app | Browser on your network | Parallax on the web | Guest |
| --- | --- | --- | --- | --- |
| Computers at once | All of yours | The one that served the page | One at a time | None, only a thread |
| Works away from home | Yes | No | Yes | Yes |
| Access | Full, until you make it read-only | Full, until you make it read-only | Read-only, unless you choose full control | One thread, read-only |
| Notifications | Yes | No | No | No |

## Before you use one

The computer must be on, awake and running `plxd`. If it restarts, `plxd` has to start again too. [Keep plxd running](/docs/computers/keep-running) covers that.

A device with full access can do anything you can on that computer: run agents and commands, open terminals and change settings. Allow only your own devices, and [remove one](/docs/computers/devices) that you lose.
