---
title: Environment variables
description: The variables that change how the app, plxd and plx behave, and how to set them.
sources: [daemon/src/main.rs, daemon/src/logging.rs, daemon/src/paths.rs, daemon/src/server/mod.rs, daemon/src/remote.rs, daemon/src/relay.rs, daemon/src/relay/proxy.rs, daemon/src/gh_shim.rs, daemon/src/setup_scripts.rs, apps/desktop/src/main/telemetry.ts, apps/desktop/src/main/plxd.ts, packages/plx/src/doctor.mjs]
---

You don't need any of these for normal use.

## For everyday use

| Variable | Read by | What it does |
| --- | --- | --- |
| `DO_NOT_TRACK` | The app | `1` turns [usage events](/docs/security/usage-events) off |
| `PLXD_DATA_DIR` | The app, `plxd`, `plx` | Uses another [data folder](/docs/computers/data-folder#use-another-folder). Give a full path |
| `PLXD_LOG` | `plxd` | How much goes in the log. The same values as [`--log-level`](/docs/reference/plxd#options) |
| `PLXD_DISABLE_DIRECT` | `plxd` | Set to anything, turns [direct connections](/docs/computers/routes#turn-direct-connections-off) off. A file named `disable-direct` in the data folder does the same, and also works for the login service |
| `HTTPS_PROXY`, `NO_PROXY` | `plxd` | The proxy for connections to the relay and the sign-in service, as an `http://` address, and the hosts to reach without it. Lowercase names work too. See [Through a proxy](/docs/computers/connect#through-a-proxy) |

## In commands that agents and scripts run

| Variable | What it does |
| --- | --- |
| `PARALLAX_PROJECT_ROOT`, `PARALLAX_WORKTREE_PATH` | Set for a repository's [setup scripts](/docs/git/setup-scripts): the repository's own folder, and the new worktree |
| `PARALLAX_GH_SHIM` | Agents run `gh` through a small wrapper that points them at Parallax's own tools for some commands, and saves GitHub's request limit. `off` runs the real `gh` for everything |

## For running a server differently

| Variable | Read by | What it does |
| --- | --- | --- |
| `PLXD_REMOTE_PORT` | `plxd serve` | Listens for your devices on another port than 7341 |
| `PLXD_WEB_DIR` | `plxd serve` | The folder with the web page that a [browser link](/docs/phone-and-browser/local-browser) opens |
| `PLXD_RELAY_URL` | `plxd` | Uses another relay |

## For development

| Variable | Read by | What it does |
| --- | --- | --- |
| `PLXD_PATH` | The app | Runs this `plxd` instead of its own |
| `PLX_CONNECT_PATH` | The app | Runs this `plx` instead of its own |
| `PLX_CLERK_PUBLISHABLE_KEY`, `PLX_CLERK_CLIENT_ID` | The app | Uses another sign-in service |
| `PLXD_CLERK_ISSUER`, `PLXD_CLERK_CLIENT_IDS`, `PLXD_CLERK_HOSTED_CLIENT_IDS` | `plxd` | Accepts sign-ins from another sign-in service |

Other variables that start with `PLXD_` or `PLX_` are for Parallax's own tests, or are set by one part for another.

## Set a variable

`plxd` reads its variables when it starts. It keeps running after you quit the app, so a new value counts only once `plxd` restarts.

- For the app on macOS, `launchctl setenv PLXD_LOG debug` sets one until you restart the Mac. Quit the app and open it again.
- For the app on Windows, `setx PLXD_LOG debug` sets one for your user. Sign out and in again.
- For a command in a terminal, put it in front: `PLXD_LOG=debug plxd serve`.
- The [login service](/docs/computers/keep-running) doesn't read your shell's settings.
