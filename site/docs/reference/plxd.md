---
title: The plxd command
description: The plxd commands you may run yourself, with their options and exit codes.
sources: [daemon/src/main.rs, daemon/src/attach.rs, daemon/src/remote.rs, daemon/src/server/mod.rs, daemon/src/self_update.rs, daemon/README.md]
---

`plxd` is the program that runs your agents and keeps your threads. The app, `parallax` and `plx` start it for you, so you seldom run it by hand. The commands you're most likely to need are the ones for its login service.

## Where it is

| Computer | Path |
| --- | --- |
| Set up with `plx connect`, over SSH, or with the terminal script | `~/.parallax-plxd/plxd`, or `%USERPROFILE%\.parallax-plxd\plxd.exe` on Windows |
| With the app's terminal command | `parallax`, followed by the same command, such as `parallax service status` |
| macOS, inside the app | `/Applications/Parallax.app/Contents/Resources/plxd`. For a nightly, the app is `Parallax (Nightly).app` |

## Commands

| Command | What it does |
| --- | --- |
| `plxd service status` | Shows whether the login service is installed and running |
| `plxd service install` | Installs or updates the service, then starts or restarts it. `--replace` takes over from a `plxd` that runs outside the service |
| `plxd service uninstall` | Stops the service and removes it |
| `plxd tui` | Opens [Parallax in this terminal](/docs/terminal). The same as `parallax` |
| `plxd serve` | Runs `plxd` in this terminal until you press <kbd>Ctrl C</kbd> |
| `plxd attach` | Connects its input and output to the running `plxd`, and starts one if there's none. The app uses it, also over SSH |
| `plxd connect on`, `plxd connect off` | Turns the [Tailscale switch](/docs/computers/network#tailscale) on or off. A running `plxd` follows within 10 seconds. It doesn't change the relay |
| `plxd dial` | Connects its input and output to another computer's `plxd`. The app uses it |

`plxd --help` and `plxd <command> --help` show the same in your terminal. `plxd --version` shows the version.

[Keep a computer reachable](/docs/computers/keep-running) explains the service on each system.

> [!WARNING]
> Restarting or uninstalling the service stops the agents that are running.

## Options

| Option | Goes with | Default | What it does |
| --- | --- | --- | --- |
| `--data-dir <folder>` | All commands | `~/.parallax` | Uses another [data folder](/docs/computers/data-folder). `service install` takes only the default one |
| `--log-level <level>` | `serve` | `info` | How much goes in the log: `off`, `error`, `warn`, `info`, `debug` or `trace`. It also takes a list, such as `plxd=debug,warn` |
| `--connect-timeout <seconds>` | `attach` | 10 | How long to wait for `plxd`, including starting it. At most 86400 |
| `--replace` | `service install` | Off | Stops a `plxd` that runs outside the service, and hands over to the service |

### Options of dial

`plxd dial <address>` takes one Tailscale address, with port 7340 unless you give another. With `--account` or `--remote`, it takes one or more addresses, with port 7341 unless you give another.

| Option | What it does |
| --- | --- |
| `--account <host id>` | Reaches a computer on your account. An address can be `relay:<host id>` |
| `--remote <fingerprint>` | Reaches a computer you paired on your network |
| `--pair` | Pairs with the computer at the address. It reads the code from its input |
| `--discover` | Lists computers on this network that wait for a pairing |
| `--name <name>` | This computer's name, sent with `--pair` and `--sign-in` |
| `--sign-in` | With `--account`, signs in there and shows how the approval stands |
| `--compare` | With `--sign-in`, lets you allow or deny after you compare codes |
| `--probe` | Only finds which address answers with the right key |
| `--in-order` | With `--account`, tries the addresses in the order given |
| `--device-key` | Prints the thumbprint of this computer's key |
| `--new-device-key` | Makes a new key for this computer. Your other computers have to approve it again |

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | It worked |
| 1 | It failed. The message says why |
| 2 | The command was wrong |
| 3 | `serve`: another `plxd` already runs with this data folder |
| 4 | `attach`, `dial`, `tui`: no `plxd` answered |
| 5 | `dial`: the other computer refused this one |
| 6 | `dial`: this computer was removed on the other one |
