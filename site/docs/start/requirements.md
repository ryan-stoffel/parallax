---
title: Requirements
description: The systems Parallax runs on, and the programs each part of it needs.
sources: [apps/desktop/electron-builder.yml, scripts/install.sh, scripts/install.ps1, scripts/install-tui.sh, daemon/src/worktree/mod.rs, daemon/src/keystore.rs, apps/desktop/src/renderer/Settings.tsx, packaging/aur/PKGBUILD, .github/workflows/release.yml]
---

Parallax needs a supported system, git, and at least one coding agent. Check this page before you install, or when something is reported as missing.

## Systems

| System | Processor | Package |
| --- | --- | --- |
| macOS 13 or newer | Apple silicon | App in a `.dmg`, signed and notarized |
| Windows | x64 or arm64 | Installer (`.exe`), unsigned |
| Linux | x86_64 or arm64 | AppImage, unsigned |

Macs with an Intel processor aren't supported. The install script stops with "Parallax needs a Mac with Apple silicon."

The terminal version without the app installs on macOS with Apple silicon and on Linux with x86_64 or arm64. On Windows it comes only with the app.

## git

`plxd` uses git for every thread, including threads without a repository of yours. Install it from [git-scm.com](https://git-scm.com/downloads) on each computer that runs threads. Without it, starting a thread fails with "git isn't installed on this host".

## A coding agent

You need at least one provider that is installed and signed in on the computer that runs the work. The app can install most of them for you. Each has its own needs:

| Provider | Also needs |
| --- | --- |
| Claude Code | Node.js 22.16 or newer |
| Cursor | Node.js 22.13 or newer |
| Codex | npm, when Parallax installs it for you |
| Pi, OpenCode | npm, when Parallax installs them for you |

npm comes with Node.js from [nodejs.org](https://nodejs.org). The pages under [Providers](/docs/providers) list what each agent needs in full.

## GitHub

Opening and following pull requests needs the GitHub CLI, `gh`, on the computer that runs the thread. Parallax can install it and sign it in. See [Git and pull requests](/docs/git).

## A keychain for secrets

API keys, saved secrets, and a provider's variables with **Secret** on are kept in the operating system's keychain. Signing in with a subscription doesn't need one.

| System | Where secrets go |
| --- | --- |
| macOS | The login keychain |
| Linux | The Secret Service, such as GNOME Keyring or KeePassXC, which must be installed and unlocked |
| Windows | Not supported yet. Use a provider's own sign-in, or a variable with **Secret** off, which [keeps the key as plain text](/docs/providers/api-keys#how-keys-are-kept) |

A Linux server without a desktop session usually has no unlocked Secret Service. Secrets can't be saved there until you set one up.

## A Parallax account

An account is optional. You need one for [Parallax Connect](/docs/computers/connect), which links your computers over the internet. Threads on this computer, computers over SSH, and computers paired on the same network work without an account.
