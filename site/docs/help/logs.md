---
title: Logs
description: Where Parallax's logs are, how to read them, and how to find out why a connection dropped.
sources: [daemon/src/logging.rs, daemon/src/attempt.rs, daemon/src/server/connection.rs, daemon/src/relay.rs, apps/desktop/src/main/connectionLogFile.ts, packages/plx/src/doctor.mjs, packages/plx/src/attempts.mjs, apps/desktop/src/i18n/locales/en.json]
---

Parallax's logs stay on your devices. Parallax doesn't send them anywhere.

| Log | Where | What's in it |
| --- | --- | --- |
| `plxd` | `~/.parallax/logs/plxd.log` on each computer | What `plxd` does: agents, the relay, and each device that connected |
| Tries at connecting | `~/.parallax/logs/connect/`, a file for each of your other computers | How each try from this computer went |
| Desktop app | `~/.parallax/desktop/logs/connection.log` | Each connection the app made and lost, and tries that failed. Older parts are in `connection.log.1` and `.2` |
| Phone app | **Settings > About > Connection log** on the phone | The same for the phone. **Copy log** copies it |

On Windows, `~` is `%USERPROFILE%`. If you [use another data folder](/docs/computers/data-folder#use-another-folder), `plxd.log` and `connect/` are in that one. The installed app's logs stay in `~/.parallax/desktop`.

## Read plxd's log

Follow it while you repeat the problem:

```sh
tail -f ~/.parallax/logs/plxd.log
```

```powershell
Get-Content "$HOME\.parallax\logs\plxd.log" -Tail 50 -Wait
```

Show only warnings and errors:

```sh
grep -E ' (WARN|ERROR) ' ~/.parallax/logs/plxd.log
```

## Log more

`plxd` logs at the level `info`. Set `PLXD_LOG=debug` to see more. It counts once `plxd` restarts. [Environment variables](/docs/reference/environment#set-a-variable) says how to set it.

## Find out why a connection dropped

On the computer that lost its devices:

```sh
grep 'client disconnected' ~/.parallax/logs/plxd.log
grep 'relay link' ~/.parallax/logs/plxd.log
```

| Line | What it means |
| --- | --- |
| `client disconnected` | A device left. `route` is how it was connected, and `reason` is why it ended |
| `relay link lost` | `plxd`'s own connection to the relay broke. `cause` says how. Devices that were connected may not have noticed |
| `relay link lost` with `close_reason="replaced"` | Another `plxd` connected as this computer. Check that only one copy runs with this data folder |

## Find out where a connection stopped

Each try at connecting to another computer has a random id, which is in the logs of both computers. List the last try at each of your computers:

```sh
npx plx-cli connect status
```

Then show one, with its own id:

```sh
npx plx-cli connect trace 5c2fb50bc68232a3
```

It shows each stage the try passed and how long that took, then where it stopped and why. Run the same command on the other computer to see its side. If it finds nothing there, the try never got that far, or Parallax is too old on that computer.

Only the id is safe to paste in public, since it says nothing about you or your computers. What `trace` prints also has names of computers and network addresses.

## Before you share a log

Logs can hold names of computers and folders, network addresses and ids. Read them first, and take out what you don't want others to see.

**Copy diagnostics**, next to **Check connection** in **Settings > Sharing & access**, gives a short report on the connection to paste into a bug report.
