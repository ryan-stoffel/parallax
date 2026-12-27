---
title: Problems with a computer
description: What to do when a computer over SSH, on your network or over Tailscale doesn't connect.
sources: [apps/desktop/src/main/connection.ts, apps/desktop/src/main/installPlxd.ts, apps/desktop/src/main/hostUpdate.ts, apps/desktop/src/i18n/locales/en.json, daemon/src/server/remote.rs]
---

The computer's card in **Settings > Computers** shows the message. For a computer you added with Parallax Connect, see [Parallax Connect messages](/docs/help/connect).

## SSH

Parallax runs your own `ssh` in the background. So first try `ssh` with the same name in a terminal. If that asks a question or fails, Parallax fails too.

| Message | What to do |
| --- | --- |
| …'s host key isn't trusted yet. | Run `ssh` to it once in a terminal, compare the key, and accept it |
| …'s host key has changed. | Find out why first. A reinstalled server has a new key, but so does something that pretends to be your server. If you expected it, remove the old key with `ssh-keygen -R <host>`, then run `ssh` once |
| ssh couldn't log in to … without a prompt. | If it needs a password, choose **Sign in**. If your key has a passphrase, run `ssh-add`. On Windows, start the ssh-agent service first |
| Couldn't find … Check its name, or your ssh config. | The name can't be found. Check the spelling and your SSH config |
| Couldn't reach … Check that it's on and accepts ssh. | The computer is off, asleep or on another network, or doesn't run an SSH server |
| Parallax couldn't find plxd on … | Choose **Install plxd** on the computer's card. See [What Install plxd does](/docs/computers/ssh#what-install-plxd-does) |
| plxd couldn't be reached or started on … | Run `~/.parallax-plxd/plxd attach` there, and read what it prints. Press <kbd>Ctrl C</kbd> to stop |
| …'s shell printed text before plxd started. | A startup file such as `.bashrc` prints something. Make it print only in an interactive shell |
| plxd attach exited with … | Look at [the log](/docs/help/logs) on that computer |

### When plxd can't be installed

The message starts with "Parallax couldn't install plxd on".

| Reason | What to do |
| --- | --- |
| Parallax has no plxd for Intel Macs. | Use another computer |
| Parallax has no plxd for … | That system or processor isn't supported. See [Supported systems](/docs/computers/platforms) |
| Installing plxd needs curl or wget on the host. | Install one of them there |
| Couldn't download … | The computer must reach `github.com`. Check its network and firewall |

## On the same network

| Message | What to do |
| --- | --- |
| Couldn't reach … on this network. | Check that both are on the same network, and that **Network access** is on there. A guest Wi-Fi often keeps devices apart |
| … doesn't know this computer anymore. Remove it, then pair again with a new code. | Do what it says |
| Couldn't reach the other computer. Check that it's on this network and still showing its code. | The same. A pairing code lasts 5 minutes |
| No computer on this network is showing a code. | Choose **Pair a device** on the other computer, or type its address |

A firewall on the other computer can block port 7341.

## Tailscale

| Message | What to do |
| --- | --- |
| Couldn't reach … over Tailscale. Check that it's on, and that Parallax Connect is on there. | Check that Tailscale is connected on both. "Parallax Connect" here means the [Tailscale switch](/docs/computers/network#tailscale) on that computer |

The Tailscale path is being replaced. [Parallax Connect](/docs/computers/connect) works without Tailscale.

## It connects, and then drops

- A computer that sleeps can't answer. See [Keep the computer awake](/docs/computers/keep-running#keep-the-computer-awake).
- After a restart, `plxd` may not be running. See [Keep a computer reachable](/docs/computers/keep-running).
- [The logs](/docs/help/logs#find-out-why-a-connection-dropped) on both sides say why a connection ended.

Agents keep working while you're disconnected. The app shows what they did once it's back.

## An update fails

See [When an update fails](/docs/computers/updates#when-an-update-fails).
