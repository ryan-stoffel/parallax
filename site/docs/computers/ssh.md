---
title: SSH
description: Run agents on any computer you can sign in to with ssh, with nothing opened on its network.
sources: [apps/desktop/src/renderer/settings/SshHostDialog.tsx, apps/desktop/src/main/connection.ts, apps/desktop/src/main/installPlxd.ts, apps/desktop/src/main/terminal.ts, apps/desktop/src/main/sshConfig.ts]
---

If `ssh` already works to a server, Parallax can use it. It runs your own `ssh` program with your own config, keys and agent, and starts `plxd` at the other end. No account is needed and no port besides SSH's is used.

## Before you start

- `ssh` on this computer must reach the other one. Try `ssh build-box` in a terminal first.
- The other computer must be macOS on Apple silicon, or Linux on x64 or arm64, for Parallax to install `plxd` on it. It needs `curl` or `wget`.
- On Windows, a server with `plxd` on the `PATH` that SSH commands see can work, but Parallax can't install or update `plxd` there.

## Add a computer over SSH

1. Open **Settings > Computers**, choose **Add computer**, then **Over SSH**.
2. Fill in the form. As you type, Parallax suggests names from your SSH config and known hosts. Press <kbd>⌘ 1</kbd> to <kbd>⌘ 9</kbd> on macOS, or <kbd>Ctrl 1</kbd> to <kbd>Ctrl 9</kbd> elsewhere, to pick one.
3. Choose **Add host**.
4. If the card says "plxd isn't installed", choose **Install plxd**.

| Field | Default | Meaning |
| --- | --- | --- |
| **SSH host or alias** | | An address, or a `Host` name from your SSH config |
| **Username** | "From your ssh config" | The user to sign in as |
| **Port** | 22 | The SSH port |

To change any of these, or the name shown in Parallax, choose **Edit** in the computer's menu.

## Passwords and second factors

Parallax connects in the background, where `ssh` can't ask you anything. A key without a passphrase, or one loaded in your SSH agent, works by itself.

If the computer needs a password, a second factor, or its host key accepted, the card says "Needs you to sign in". On macOS and Linux:

1. Choose **Sign in**. A terminal opens and runs `ssh`.
2. Answer its questions.

Parallax then shares that login for as long as it lasts, through a socket in `~/.ssh` whose name starts with `parallax-`. When the network drops or your computer sleeps long enough, the login ends and you sign in again.

Windows' `ssh` can't share a login, so there's no **Sign in** on Windows. Use a key: start the `ssh-agent` service and run `ssh-add`. To accept a new host key, run `ssh` to the computer once in a terminal.

## What Install plxd does

It downloads the `plxd` of your app's version from GitHub Releases onto the other computer, checks its SHA-256, checks that it runs, and puts it in `~/.parallax-plxd`. If `plxd` is already set up there as a login service, the service moves to the new copy.

> [!WARNING]
> Installing or updating restarts `plxd` there, which stops its running agents. **Update plxd** asks before it goes ahead.

Parallax looks for `plxd` in this order: `~/.parallax-plxd/plxd`, the `PATH` that SSH commands see, `~/.local/bin/plxd`, and then the Parallax app in the computer's or the user's `Applications` folder.

A development build of the app has no release to install, so it doesn't offer this.

## What happens when the connection drops

`plxd` and its agents keep running on the other computer. Parallax reconnects and shows you what you missed.

SSH doesn't make `plxd` start when that computer restarts. The next time you connect, Parallax starts it. For threads on a schedule, set up [a login service](/docs/computers/keep-running) there.

## Limits

- Your phone, web browsers and guests can't use an SSH computer. Add it with [Parallax Connect](/docs/computers/connect) for those.
- An SSH computer is saved in this app only. Add it again on your other computers.
- **Move to another computer…** works to and from an SSH computer. **Agents can work here** doesn't work over SSH: it needs Parallax Connect.

[SSH problems](/docs/help/computers#ssh) explains each error.
