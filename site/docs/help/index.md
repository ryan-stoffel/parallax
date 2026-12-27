---
title: Troubleshooting
description: Find a problem by what you see, and what to do about it.
sources: [daemon/src/worktree/mod.rs, daemon/src/keystore.rs, packages/plx/src/doctor.mjs, apps/desktop/src/main/connection.ts, apps/desktop/src/main/command.ts, apps/desktop/src/renderer/ConnectionStatus.tsx, apps/desktop/src/i18n/locales/en.json]
---

Look for what you see below. If nothing fits, run the [doctor](/docs/help/doctor). It checks `plxd`, your agents, git, disk space and the connection, and offers to fix what it can:

```sh
npx plx-cli doctor
```

## The app

| What you see | What to do |
| --- | --- |
| "Connecting to plxd…" doesn't go away, or "Disconnected from plxd" | Quit Parallax and open it again. If that doesn't help, restart the computer, then run the doctor |
| "plxd wasn't found" | A part of the app is missing. [Install Parallax](/docs/start/install) again. Your threads stay |
| Threads don't load after you installed or changed something | An older `plxd` may have replaced a newer one. See [Threads don't load after an install](/docs/computers/updates#threads-dont-load-after-an-install) |
| Something says it needs a newer `plxd` | Update that computer. See [Update connected computers](/docs/computers/updates) |
| The update button offers nothing, or an update fails | See [Updates and release channels](/docs/start/updates) |
| macOS or Windows warns about the app | The Windows installer isn't signed. See [Install Parallax](/docs/start/install) |

## Threads and agents

| What you see | What to do |
| --- | --- |
| "git isn't installed on this host…" | Install git from [git-scm.com](https://git-scm.com) on the computer that runs the thread, then try again |
| An agent is "Not signed in" | Sign it in, in **Settings > Providers** on that computer. See [Providers](/docs/providers) |
| An agent isn't found, but works in your terminal | See [Providers](/docs/providers). `plxd` may look in other folders than your shell |
| The agent stopped and waits | It may be asking you something. Open the thread and answer. See [Approvals](/docs/threads/approvals) |
| "Interrupted when plxd stopped." | `plxd` restarted, for example for an update. Send a message to continue. **Continue threads after restarts** in **Settings > Threads** does it for you |
| "Nobody answered in time, so plxd denied it." | An approval ran out. Ask the agent to try again |
| The agent reached a usage limit | That's your plan with the provider. See [Usage limits](/docs/threads/usage-limits) |
| A thread's folder is gone | A cleanup rule may have removed it. Its branch usually stays, but the rule for merged pull requests, and deleting a thread, delete the branch too. See [Worktrees](/docs/git/worktrees) |
| An API key can't be saved | On Windows, Parallax has no keychain to keep keys in. A provider's variable can be saved there with **Secret** off, as plain text. On Linux, the Secret Service must be installed and unlocked. See [Secrets and credentials](/docs/security/secrets) |
| The computer is short of space | **Settings > Storage** shows what takes it. See [The data folder](/docs/computers/data-folder#free-up-space) |

## Automation

| What you see | What to do |
| --- | --- |
| A schedule didn't run | The computer was off or asleep, or `plxd` wasn't running. See [Sleep and offline](/docs/automation/sleep-and-offline) and [Keep a computer reachable](/docs/computers/keep-running) |
| A webhook does nothing | [Parallax Connect](/docs/computers/connect) must be on. See [Automation](/docs/automation) |

## Computers and devices

| What you see | What to do |
| --- | --- |
| A message from Parallax Connect | [Every Connect message](/docs/help/connect), with what to do |
| A computer over SSH or on your network doesn't connect | [Problems with a computer](/docs/help/computers) |
| No notifications on the phone | See [Notifications](/docs/phone-and-browser/notifications) |
| The browser warns about the certificate | Expected for a browser link on your network. [Compare the fingerprint](/docs/phone-and-browser/local-browser#check-the-certificate) before you continue |

## The terminal

| What you see | What to do |
| --- | --- |
| `parallax: command not found` | The command's folder isn't on your `PATH`, or the command isn't installed. See [Install the terminal version](/docs/terminal/install) |
| `plxd: command not found` | `plxd` isn't put on your `PATH`. [Where it is](/docs/reference/plxd#where-it-is) lists the full path |

## Still stuck

- [Read the logs](/docs/help/logs), or [report a bug](/docs/help/report).
- Ask in [Q&A](https://github.com/ryan-stoffel/parallax/discussions/categories/q-a) on GitHub.
- For a question about your account, use the [support page](/support).
