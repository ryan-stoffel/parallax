---
title: The doctor
description: What plx doctor checks, what it can fix, and how it hands a problem to an agent.
sources: [packages/plx/src/doctor.mjs, packages/plx/src/doctor-prompt.mjs, packages/plx/src/doctor-playbook.md, apps/desktop/src/renderer/drafts.ts]
---

The doctor checks Parallax on one computer. Use it when something is wrong and you don't know which part. Run it on the computer that has the problem. It needs Node.js 20 or newer:

```sh
npx plx-cli doctor
```

In Windows PowerShell, use `npx.cmd` if `npx` is blocked.

## What it checks

It starts by printing each check, with a mark: ✓ fine, ! worth a look, ✗ failed, - doesn't apply.

| Check | It fails or warns when |
| --- | --- |
| plxd | It isn't installed |
| Running | It isn't running, or doesn't answer within 15 seconds |
| Restart | The running `plxd` is another version than the file on disk. Quit Parallax and open it again |
| Up to date | There's a newer release |
| Project store | The database has a problem, or writes to it wait for more than 5 seconds |
| Each agent you have on | It isn't signed in, or `plxd` has a note about it. An agent that isn't installed is skipped |
| Relay | Parallax Connect is on, but not connected |
| Remote access | **Network access** is on, but `plxd` isn't listening |
| Tailscale | The **Tailscale** switch is on, but it doesn't work |
| git | It isn't on your `PATH` |
| Disk | Less than 10 GB is free. Under 2 GB is a failure |
| plxd log | There were errors in the last 24 hours. It shows the latest |

Relay, Remote access and Tailscale show only when they're on.

## What it can fix

It asks before each fix, and then checks again. It can:

- Start `plxd`.
- Sign in to an agent.

For the rest, the check says what to do.

## Hand it to an agent

At the end, the doctor offers to open Claude Code or Codex. The agent asks what went wrong, looks into it, and can file an issue for you.

Two files are for that agent, in `doctor/` in [the data folder](/docs/computers/data-folder):

- `context.md` has your versions, system, paths, the checks, and recent warnings and errors from `plxd`'s log.
- `prompt.md` has the instructions.

You can also give `prompt.md` to another agent. Read `context.md` before you share it: it can hold names of folders and accounts.

| Option | What it does |
| --- | --- |
| `--agent claude` or `--agent codex` | Opens that agent without asking |
| `--model <model>` | The model it uses |

## From the app

Open the command menu and choose **Diagnose a problem**. It opens a new thread with a message that tells the agent to run the doctor. Add what went wrong, and send it.

> [!WARNING]
> That thread has **Full access**, because the doctor needs to read Parallax's data folder. The message tells the agent to ask you before it changes or posts anything, but nothing enforces that. You can pick another [access level](/docs/threads/access) before you send it.
