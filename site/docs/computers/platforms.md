---
title: What works on which system
description: The systems Parallax runs on, and the features that are missing or different on each.
sources: [daemon/src/backend/claude.rs, daemon/src/backend/codex.rs, daemon/src/agents/worker.rs, daemon/src/keystore.rs, daemon/src/browser.rs, daemon/src/computer.rs, daemon/src/devices.rs, apps/desktop/src/main/terminal.ts, apps/desktop/src/main/installPlxd.ts, scripts/install.sh, scripts/install.ps1]
---

## Systems

| System | Processor | App | `plxd` without the app |
| --- | --- | --- | --- |
| macOS | Apple silicon | Yes | Yes |
| macOS | Intel | No | No |
| Windows | x64, arm64 | Yes | Yes, with `plx connect` |
| Linux | x64, arm64 | Yes | Yes |

The app isn't signed on Windows and Linux. Windows may warn you when you install it.

A phone or a browser can control these computers. It can't run agents itself.

## Features

| Feature | macOS | Windows | Linux |
| --- | --- | --- | --- |
| Threads with every provider that runs there | Yes | Yes | Yes |
| Sandboxed workers | Claude Code only | No | Claude Code only, with `bwrap` and `socat` |
| API keys | In the login Keychain | No | In the Secret Service, which must be running and unlocked |
| The headless browser agents can use | Yes | No | Yes |
| Computer use, controlling other apps | Yes | No | No |
| iPhone simulators | Yes, with Xcode | No | No |
| Android emulators | Yes, with Android Studio | Yes, with Android Studio | Yes, with Android Studio |
| Installing `plxd` on it over SSH | Yes | No | Yes |
| Signing in to an SSH computer with a password | Yes | No | Yes |
| [Login service](/docs/computers/keep-running) | LaunchAgent | Scheduled task | systemd |
| Starts before you log in | No | No | Yes, with lingering |

What matters is the system of the computer that runs the thread. A Windows laptop can use a Mac's simulators through a thread on the Mac.

### Windows

- A sandboxed worker is refused, because Claude Code has no sandbox on Windows. A thread that asks you before it acts, or one with full access, runs normally. [Sandboxes and access levels](/docs/security/sandbox) explains the difference.
- API keys can't be stored, so providers that need one can't be used on a Windows computer. Providers you sign in to work.

### Linux

- Parallax's own builds of `plxd` include `bwrap` and `socat`, which the sandbox needs. Some systems block it with an AppArmor rule. The error says what to do.
- The Secret Service comes from a program such as GNOME Keyring or KeePassXC. A server without a desktop usually has none, so API keys can't be stored there.
- The login service needs systemd.

## The terminal and plx

`parallax` in a terminal runs on macOS, Windows and Linux. The one-line installer that brings only the terminal version is for macOS and Linux. See [Parallax in a terminal](/docs/terminal).

`plx` needs Node.js 20 or newer. The setup scripts download it if it's missing.
