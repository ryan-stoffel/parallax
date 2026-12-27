---
title: Logs
description: Where Parallax's logs are, how to read them, and how to find out why a connection dropped.
sources: [daemon/src/logging.rs, daemon/src/server/connection.rs, daemon/src/relay.rs, apps/desktop/src/main/connectionLogFile.ts, packages/plx/src/doctor.mjs, apps/desktop/src/i18n/locales/en.json]
---

Parallax's logs stay on your devices. Parallax doesn't send them anywhere.

| Log | Where | What's in it |
| --- | --- | --- |
| `plxd` | `~/.parallax/logs/plxd.log` on each computer | What `plxd` does: agents, the relay, and each device that connected |
| Desktop app | `~/.parallax/desktop/logs/connection.log` | Each connection the app made and lost. Older parts are in `connection.log.1` and `.2` |
| Phone app | **Settings > About > Connection log** on the phone | The same for the phone. **Copy log** copies it |

On Windows, `~` is `%USERPROFILE%`. If you [use another data folder](/docs/computers/data-folder#use-another-folder), `plxd.log` is in that one. The installed app's log stays in `~/.parallax/desktop`.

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

## Before you share a log

Logs can hold names of computers and folders, network addresses and ids. Read them first, and take out what you don't want others to see.

**Copy diagnostics**, next to **Check connection** in **Settings > Sharing & access**, gives a short report on the connection to paste into a bug report.
