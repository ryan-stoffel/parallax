---
title: What Parallax is
description: Parallax runs coding agents such as Claude Code, Codex, and Cursor side by side on computers you own.
sources: [README.md, daemon/src/main.rs, daemon/src/paths.rs, apps/desktop/src/renderer/Onboarding.tsx, apps/desktop/src/renderer/NewThread.tsx, apps/desktop/src/renderer/threads.ts]
---

Parallax is an open-source app for running coding agents on computers you own. You give an agent a task, it works in its own copy of your repository, and you review the changes when it's done. You can run many agents at once, from several vendors, without them editing each other's files.

Parallax doesn't sell or host models. It runs the agents you already have, such as Claude Code, Codex, or Cursor, with your own subscription or API key.

There are three ways to use it:

- The desktop app, for macOS, Windows, and Linux.
- The `parallax` command, which runs Parallax in a terminal. See [Terminal](/docs/terminal).
- A browser or phone connected to one of your computers. See [Phone and browser](/docs/phone-and-browser).

All of them show the same threads, because the threads live on the computer that runs them.

> [!NOTE]
> These pages describe the current nightly build, which is what the download link and the install commands give you. The stable release is older, so it can lack things you read about here. See [Release channels](/docs/start/updates#release-channels).

## How the parts fit together

The app is the window you see. The work happens in `plxd`, a background program that comes with the app. `plxd` starts the agents, manages their folders and branches, keeps every conversation, and answers the app.

Each computer you use with Parallax runs its own `plxd`. The app can show several computers at once, so an agent can work on a server while you watch from a laptop. A thread on another computer keeps running when you close the app or your laptop.

## Terms

| Term | Meaning |
| --- | --- |
| Thread | One agent's conversation about one task, with its files, changes, and pull requests. Most work in Parallax happens in threads. See [How threads work](/docs/threads). |
| Orchestrator thread | A thread whose agent plans bigger work and starts other threads, called children, to do the parts. See [Orchestrators](/docs/orchestrators). |
| Project | A group of threads that share instructions and files. It isn't a repository. Projects are off until you turn them on in **Settings > Beta**. |
| Repository | A git repository you added to Parallax, on one of your computers. |
| Provider | What runs a thread's agent, such as Claude Code, Codex, Cursor, or OpenCode, with its sign-in and its models. See [Providers](/docs/providers). |
| Model | The AI model a provider runs, which you pick for each message. |
| Worktree | A second folder for the same git repository, with its own branch. Each new thread gets one by default, so your own checkout stays as it is. See [New threads](/docs/threads/new-threads). |
| Local checkout | Your repository's own folder. A thread can work there instead of in a worktree. |
| Computer | A machine that runs `plxd`: this one, one you reach over SSH, or one on your Parallax account. Some messages in the app call it a host. See [Computers](/docs/computers). |
| `plxd` | The Parallax daemon, the background program that runs agents and keeps threads. |
| Parallax Connect | The service that reaches your other computers through your Parallax account. See [Parallax Connect](/docs/computers/connect). |
| Turn | One message from you and everything the agent does in answer to it. |
| Side panel | The panel to the right of a thread with its changes, files, terminals, and more. See [The side panel](/docs/threads/side-panel). |

## Where Parallax keeps things

`plxd` keeps its data in `~/.parallax` on macOS and Linux and in `%USERPROFILE%\.parallax` on Windows. Set the `PLXD_DATA_DIR` environment variable to use another folder.

| Path in the data folder | What it holds |
| --- | --- |
| `plxd.sqlite3` | Threads, messages, and settings of that computer |
| `worktrees/` | The threads' worktrees |
| `projects/` | Repositories you made with **New repository** |
| `scratch/` | The files of threads without a repository, one folder for each thread |
| `spaces/` | The repository that Parallax makes for each Project |
| `uploads/` | Files you attached to messages |
| `logs/` | `plxd`'s log, `plxd.log` |
| `desktop/` | The app's own data, such as window settings and the side panel browser's profile |

> [!WARNING]
> `projects/`, `scratch/`, `spaces/`, and changes in `worktrees/` that aren't committed exist only here. Read [Uninstall Parallax](/docs/start/uninstall) before you delete this folder.

On Windows, a computer that ran an early version may still use `%LOCALAPPDATA%\parallax` instead. [The data folder](/docs/computers/data-folder) lists everything in it.

API keys and secrets you save go in the operating system's keychain. Some sensitive things are in this folder all the same, so don't share it:

- A provider's variables with **Secret** off, as plain text in `providers.json`. See [API keys](/docs/providers/api-keys#how-keys-are-kept).
- A secret that an agent's commands use, in a private file under `secrets/` that is deleted after 24 hours. See [Secrets](/docs/agent-tools/secrets).
- Your sign-in to Cursor, and the keys that identify this computer to your devices.

## Next steps

1. Check the [requirements](/docs/start/requirements).
2. [Install Parallax](/docs/start/install).
3. Go through the [first launch](/docs/start/first-launch).
4. Run [your first thread](/docs/start/first-thread).
