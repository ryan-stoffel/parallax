---
title: Files and folders
description: Every place Parallax keeps files on each system, and the configuration files you can edit.
sources: [daemon/src/paths.rs, daemon/src/service.rs, daemon/src/setup_scripts.rs, daemon/src/remote.rs, apps/desktop/src/main/plxd.ts, apps/desktop/src/main/command.ts, apps/desktop/src/main/connectionLogFile.ts, scripts/install.sh, scripts/install-tui.sh, scripts/connect.sh]
---

## Folders

| What | macOS and Linux | Windows |
| --- | --- | --- |
| [Data folder](/docs/computers/data-folder): threads, worktrees, logs, settings | `~/.parallax` | `%USERPROFILE%\.parallax` |
| The app's own data, inside it | `~/.parallax/desktop` | `%USERPROFILE%\.parallax\desktop` |
| New repositories you make in the app | `~/.parallax/projects` | `%USERPROFILE%\.parallax\projects` |
| A copy of `plxd` outside the app | `~/.parallax-plxd` | `%USERPROFILE%\.parallax-plxd` |

`~/.parallax-plxd` also has `plxd.version`, the version of that copy, and `node/` if the setup script had to download Node.js.

## The app

| System | Where the app is |
| --- | --- |
| macOS | `/Applications/Parallax (Nightly).app` |
| Windows | A folder in `%LOCALAPPDATA%\Programs` |
| Linux, with the install script | `~/.local/share/parallax-nightly/Parallax.AppImage` |
| Linux, from the AUR | `/opt/parallax-nightly` |

## The terminal command

| System | File |
| --- | --- |
| macOS | `/usr/local/bin/parallax`, a link into the app |
| Linux | `~/.local/bin/parallax`, a link to a copy in `~/.local/share/parallax/app` |
| Windows | `%LOCALAPPDATA%\Parallax\bin\parallax.cmd` |
| Installed on its own, on macOS and Linux | `~/.local/bin/parallax`, a link to `~/.parallax-plxd/plxd` |

## The login service

| System | File |
| --- | --- |
| macOS | `~/Library/LaunchAgents/io.github.ryan-stoffel.parallax.plxd.plist` |
| Linux | `~/.config/systemd/user/io.github.ryan-stoffel.parallax.plxd.service` |
| Windows | `%LOCALAPPDATA%\io.github.ryan-stoffel.parallax.plxd.xml`, which describes the scheduled task of the same name |

## Logs

| Log | File, in the data folder |
| --- | --- |
| `plxd` | `logs/plxd.log` |
| The app's connections | `desktop/logs/connection.log`, with two older parts, `.1` and `.2`, of 1 MB each |

[Logs](/docs/help/logs) says how to read them.

## Configuration files

Parallax keeps its settings in the app and in `plxd`'s database. There's no settings file to edit. Two files are yours to make:

| File | Where | What it does |
| --- | --- | --- |
| `parallax.json` | The root of a repository | Offers [setup scripts](/docs/git/setup-scripts) to everyone who opens the repository in Parallax. They run only after you import them |
| `disable-direct` | The data folder | An empty file with this name turns [direct connections](/docs/computers/routes#turn-direct-connections-off) off |

Agents still read their own files, such as `CLAUDE.md` and `AGENTS.md` in a repository, and their own settings in your home folder.

## Keychain entries

API keys and saved secrets are stored under the name `io.github.ryan-stoffel.parallax`, in the login Keychain on macOS and in the Secret Service on Linux. [Secrets and credentials](/docs/security/secrets#where-credentials-are-kept) lists what goes where.
