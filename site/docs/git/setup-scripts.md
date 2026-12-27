---
title: Setup scripts
description: Run a command in each new worktree, for example to install packages or copy an environment file, and another when a thread settles.
sources: [daemon/src/setup_scripts.rs, daemon/src/terminals.rs, crates/parallax-protocol/src/scripts.rs, apps/desktop/src/renderer/settings/ScriptSettings.tsx]
---

A setup script is a command that runs in each new worktree before or while the agent starts. Use one to install packages, copy a local environment file, or create a database. A new [worktree](/docs/git/worktrees) has only committed files, so most repositories need one.

## Add a script

1. Open **Settings > Projects** and pick the repository.
2. Under **Scripts**, choose **Add script**.
3. Give it a **Name** and a **Command**.
4. Turn on **On a new worktree**.
5. Turn on **Agent waits for it** if the agent can't work before the script is done.
6. Choose **Save**.

A repository's scripts are stored on each computer, not in the app. If a repository is on two computers, add the script on both.

## Options

| Option | What it does |
| --- | --- |
| **On a new worktree** | Runs the script in each new worktree of the repository. This includes the worktrees of an orchestrator's subagents. |
| **Agent waits for it** | Holds the thread's first message until the script ends. If the script fails, the thread fails and says so. Without it, the agent starts at once and the script runs beside it. |
| **When a thread settles** | Runs the script when a thread is marked settled, for example to stop a server. It's skipped for a thread that has no worktree of its own. |

Only one script runs for each occasion. If two have **On a new worktree** on, the first one in the list runs. Put several steps in one command, or call a script file in the repository. A repository can have up to 50 scripts.

Scripts don't run for a thread in the **Local checkout**.

## Where it runs

The command runs in a terminal of the thread, in the new worktree. On macOS and Linux it uses your login shell, with the settings from your shell's profile. On Windows it uses Windows PowerShell. It has two extra variables:

| Variable | Value |
| --- | --- |
| `PARALLAX_PROJECT_ROOT` | The repository's own folder, where your files that git ignores are |
| `PARALLAX_WORKTREE_PATH` | The new worktree |

The thread shows when the script starts and how it ends. When it succeeds, its terminal closes. When it fails, the terminal stays open so you can read what happened.

## Examples

Copy an environment file and install packages, on macOS or Linux:

```sh
cp "$PARALLAX_PROJECT_ROOT/.env" .env && npm ci
```

The same on Windows. Windows PowerShell doesn't know `&&`, so separate commands with `;`:

```powershell
Copy-Item "$env:PARALLAX_PROJECT_ROOT\.env" .env; npm ci
```

## Share scripts in the repository

You can suggest scripts to everyone who uses the repository. Put a file named `parallax.json` at its root:

```json
{
  "scripts": [
    {
      "name": "Install",
      "command": "npm ci",
      "runOnWorktreeCreate": true,
      "async": false
    }
  ]
}
```

| Key | Meaning |
| --- | --- |
| `name` | What it's called in the list |
| `command` | The command |
| `runOnWorktreeCreate` | The same as **On a new worktree** |
| `async` | `false` is the same as **Agent waits for it** |
| `runOnSettle` | The same as **When a thread settles** |

Parallax ignores other keys. The file can be up to 1 MiB.

The scripts then appear under **From parallax.json** in the repository's settings. They never run by themselves. Choose **Import** and then **Save** to use one. That way, a freshly cloned repository can't run a command on your computer without your say.

After you import a script, it's a copy. Changes to `parallax.json` don't change it.

## Problems

- **The agent starts before packages are there.** Turn on **Agent waits for it**.
- **A command isn't found.** Open a terminal in the thread and run the command there. It's the same shell, so the same thing goes wrong, and you can try fixes.
- **The thread failed at once.** The script that the agent waits for ended with an error. Open its terminal from the thread, fix the command in Settings, and send the message again.
- **Parallax restarted while a script ran.** The script counts as interrupted and isn't started again.
