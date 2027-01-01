# plx

Parallax's command line. `plx connect` sets a computer up for [Parallax](https://github.com/ryan-stoffel/parallax) Connect with one sign-in: it installs plxd with its login service, registers the computer with Parallax Relay under your Parallax account, and every device signed in to that account can reach it, with no Tailscale, sshd, keys, or open ports ([0091](../../docs/decisions/0091-connect-over-relay.md)).

It publishes as `plx-cli`, with a `plx` command, until the `plx` name on npm is Parallax's.

```sh
npx plx-cli connect
```

On a new computer, `plx connect` installs the newest stable release when it supports Parallax Relay, and otherwise the newest nightly. A computer that has plxd stays on that plxd's channel. A release comes out before all of its builds do, so plx takes the newest one that has the computer's build. An older plxd can't open the database of a newer one, so plx never installs one older than the plxd there, an app's own included: it keeps that plxd, says so, and carries on. In Windows PowerShell, use `npx.cmd`. On a computer without Node.js, use the commands in the Parallax app's Add a computer dialog, which bring it along.

Updating plxd, or setting up its login service where something else runs it, as a Parallax app does, restarts it, and that stops its agents. While any are working, plx says how many and asks first, and no is the default. When plxd doesn't say within 10 seconds, plx says that it can't tell, and asks too. After a no, plx connects the computer with the plxd that runs, then says what's left and the command for later. The new plxd is in place by then, so a login service that runs plxd already starts the new one at its next start. An idle agent's background command doesn't count as working yet.

Every download is checked against the SHA-256 its GitHub release reports, and plx refuses one that doesn't match or has none. plxd goes in `~/.parallax-plxd` (`%USERPROFILE%\.parallax-plxd` on Windows), and its login service runs it from there. On Linux, `~/.local/bin/plxd` links to it.

## Commands

| Command | What it does |
| --- | --- |
| `plx connect` | Signs in, installs plxd here, registers it with the relay, and turns on `relay` and `remote`. With a browser here, a second Allow has your account vouch for this computer. Devices signed in to your account then connect to it by themselves ([0116](../../docs/decisions/0116-same-account-devices.md)), and plx is done. With no browser, plx also shows a setup code. Your devices connect without it. Typing it in the desktop app on another of your computers lets agents on your other computers work here too. plx says when a device joined, and exits. Where Require approval for new devices is on, your other device and plx show the same 6-digit code instead. Allow it there if they match. With the command from that device's Add computer, which names it with `--device`, that's all. Otherwise you also press Enter here. |
| `plx connect add <ssh destination>` | The same on another computer over SSH, with the sign-in here. |
| `plx connect approve` | Approves a device waiting to sign in, once its code matches, or shows a new code to type on a device. |
| `plx connect status [--json]` | Prints the account, host id, relay state, and routes, then opens a real stream through the relay back to this computer and says whether sign-in, the relay, the listener, or the stream failed, and what to do. It exits 0 either way. plx holds no token, so a Clerk sign-in is checked only in Settings. It also lists the last try this computer made at each of your others: when, its id, and how it went. See [Scripts](#scripts) for `--json`. |
| `plx connect trace <id>` | Prints what this computer's logs have on one try at connecting: each route's stages in order, where it stopped and why, and the lines that name it in the app's log and `plxd.log`. The id is the same on the other computer, where it prints that end. It only reads files, so it works while plxd is stopped. It exits 1 when no log names the id. |
| `plx connect unlink` | Turns the relay off here and keeps the registration, so the host id and webhook URLs stay. Signed-in devices keep their sessions until removed in Settings. |
| `plx connect remove` | Signs in again and removes this computer from your account. |
| `plx doctor` | Checks Parallax on this computer and hands what's left to your coding agent. See [Doctor](#doctor). |
| `plx web verify [url]` | Checks the hosted client at `https://app.parallax.codes`, or `url`, against a release ([0108](../../docs/decisions/0108-hosted-browser-client-guest-links.md)). It fetches every file the release's `parallax-web-<version>.sha256` lists, its manifest, and the pages a browser lands on, which must be the release's `guest.html` at `/g` and its `index.html` at `/`, `/oauth/callback`, and a random path. It checks that each page's CSP header is its own meta CSP, and every other response's is `index.html`'s. It reports each difference and exits 1 on any. The release is the one whose manifest the site serves, among the newest 30 and the newest stable, unless `--release` names one. When that isn't the newest stable, as after a rollback, it says so. It detects a swap after the fact, when you run it, doesn't stop one, and sees an added file only at the paths it fetches. |

Until the release after this one, the Tailscale commands stay: `plx devices [--json]`, `plx add <device>`, and `plx setup` ([0056](../../docs/decisions/0056-parallax-connect.md)).

Options:

- `--channel stable|nightly`: which release to install. Without it, `connect` and `connect add` choose as above, and the Tailscale `add` and `setup` install the nightly. `plx connect` stops before sign-in when that release is older than Parallax Relay, and says what to run instead.
- `--allow-older`: for `connect` and `connect add`, replace the plxd there even with an older one, or one whose release plx can't tell. plx warns first. If the newer plxd changed the database, threads don't load until a newer one is back, and `plx connect --channel nightly` brings it back.
- `--stop-agents`: for `connect` and `connect add`, restart plxd without asking, even while agents are working, which stops them.
- `--no-browser`: sign in on any device, with a link and a short code printed here. This is automatic over SSH, on Linux without a display, and with no terminal.
- `--device=<key>`: for `connect` and `connect add`, the signed-in device whose Allow is enough where new devices need approval, by its key. Add computer's command fills this in. It isn't a secret. It works because it reaches this computer through you, not the relay.
- `--user <user>` and `--port <port>`: the SSH user and port for `add`.
- `--headless`: install plxd alone, without the app, for the Tailscale `add` and `setup`. `connect` always installs plxd alone.
- `--dry-run`: print the Tailscale steps and install script without installing anything.
- `--json`: print `plx devices` or `plx connect status` as JSON.
- `--agent claude|codex` and `--model <model>`: the agent `doctor` hands off to, without asking, and its model.
- `--release <tag>`: the release `web verify` checks against. Without it, the one whose manifest the site serves.

## Sign-in

`plx connect` uses the Parallax app's Clerk OAuth application. With a browser on this computer, sign-in uses PKCE and returns to a listener on 127.0.0.1. Otherwise plx uses Clerk's device authorization grant: it prints a link and a short code, you approve on any device, and plx carries on by itself. The code is useless without the device code plx holds. If Clerk refuses the grant, plx stops and says so, with Clerk's reason. The pasted code that used to fill in for it, and the relay's `/connect/code` page, are gone. From a computer with a browser, `plx connect add` still works. The token goes to plxd once, to register, and nothing keeps it.

With a browser, plx then opens a second page, of an OAuth application named Parallax Devices. Clerk signs this computer's key into an ID token there, which plxd keeps and shows your other computers ([0116](../../docs/decisions/0116-same-account-devices.md)). Closing that page leaves the computer online, as with no browser. The device grant has no room for the key.

## Scripts

`plx connect`, `scripts/connect.sh`, and `scripts/connect.ps1` run with no terminal, which for plx means stdin isn't one. With no terminal, both scripts need plx-cli 0.7.0 or newer on npm, and fail without it.

On Windows, don't start `powershell.exe` with `DETACHED_PROCESS` (Node's `detached`). It exits 0 without running anything, so nothing of `connect.ps1` runs and the exit code means nothing. Use a hidden console (`CREATE_NO_WINDOW`, Node's `windowsHide`). Going through `cmd` also runs it and passes on the exit code, but PowerShell gets a new console as its stdin there, so the script takes that for a terminal.

- No browser opens. plx prints the sign-in link and a short code, each on its own indented line. Approve on any device and plx carries on, with nothing needed on stdin. When the code expires first, it exits 1.
- If Clerk refuses the grant, plx prints no link and exits 1, with the reason on stderr.
- While agents are working, or when plx can't tell, it doesn't restart plxd. It says so on a line starting `!`, names `--stop-agents`, which restarts it anyway, and carries on with the plxd that runs. It exits 1 when that one doesn't answer, or is from before Parallax Connect.
- Once the computer is online, plx prints one setup code and exits 0, rather than waiting for a device. plxd keeps the code for 10 minutes, and `plx connect approve` shows a new one. With `--device=<key>`, that device's Allow is also enough while the code lasts. Without it, Allow gets no session, since nobody is here to confirm it, so the code has to be typed. Where devices connect by themselves, which is the default, neither is needed for that.
- `plx connect approve` with a device waiting reads its answer from stdin too. When input ends first, it exits 1 and neither approves nor denies.

Read these from stdout, along with the exit code: 0 when it worked, 1 when it failed, and 2 for a bad command line.

| Line | Meaning |
| --- | --- |
| `  https://...` | The sign-in link. |
| `  Code: ABCD-EFGH` | The short code to approve at that link. |
| `Setup code: 482911 (works until 2026-11-04T12:00:00Z). ...` | The code to type in Parallax on a signed-in device, and when it stops working. |

Lines starting with `→`, `✓`, or `✗` are progress for people. Their wording can change, and the symbols may not survive a Windows console's encoding, so don't test for them. When sign-in fails, its `✗` line, with the reason, goes to stderr.

`plx connect status --json` prints one object, and these field names are stable. It exits 0 whenever plxd answered, connected or not. When plxd doesn't answer, stdout is empty, the reason goes to stderr, and it exits 1.

Each `plx connect status` that gets as far as the stream spends one of this computer's 30 stream opens a minute, in text or with `--json`, and every client on this computer shares them. So poll `--json` slowly, no more than once a minute.

| Field | Type | Meaning |
| --- | --- | --- |
| `account` | string or null | The Parallax account's user id, or null when not signed in. |
| `hostId` | string | This computer's host id. |
| `relay.on` | boolean | The `relay` setting. |
| `relay.connected` | boolean | Whether plxd is connected to the relay. |
| `relay.problem` | string or null | Why it isn't connected, for people. |
| `remote.on` | boolean | The `remote` setting, which the app calls Network access. |
| `remote.listening` | boolean | Whether plxd's remote listener is bound. |
| `remote.problem` | string or null | Why it isn't listening, for people. |
| `routes` | string array | Where clients can reach this computer, best first. Empty unless it's listening. |
| `approvedDevices` | number | How many devices may sign in, approved or by themselves. |
| `waitingDevice` | string or null | The name of a device waiting for approval. |
| `check.ok` | boolean | Whether a real stream through the relay reached this computer. |
| `check.failed` | string or null | The first part that failed: `signIn`, `relay`, `listener`, or `stream`. Null when it passed, or when plxd couldn't run the check. |
| `check.problem` | string or null | What went wrong, for people. |
| `check.fix` | string or null | What to do about it, for people. |
| `check.roundTripMs` | number or null | How long the stream took, when it passed. |
| `check.diagnostics` | string or null | The result as text for a bug report. It holds no token, ticket, session, or user id. |

## Doctor

```sh
npx plx-cli doctor
```

It asks the running plxd for its version, health, and agents, then checks:

- plxd is installed, running, answering, and running the binary on disk, not one a self-update replaced.
- It's the newest release on its channel.
- The project store is ok and its writes aren't queuing.
- Each agent Parallax uses is installed and signed in.
- When they're on, the relay is connected, plxd is listening for other devices, and the Tailscale route is up.
- git is on PATH, the disk has room, and plxd's log has no errors from the last 24 hours.

For each failed check it can fix, it asks first: it starts plxd or runs an agent's own sign-in. Then it writes `context.md` (this computer's facts and the results) and `prompt.md` (the [playbook](src/doctor-playbook.md)) to `doctor/<time>/` in the data folder. It offers to open Claude Code or Codex on them, as T3 Code's `t3 triage` does. The agent asks what went wrong, reads the logs and the store, checks Parallax's source and issues, and helps you file an issue with the `via-doctor` template. It posts only after you approve the text. Without either agent, the doctor prints the two files' paths to paste into any agent.

In the app, **Diagnose a problem** in the command menu opens a new thread that runs this command. It opens on Full access, which its prompt says and the model menu shows, since the sandbox blocks plxd's data folder.

## Requirements

- Node 20 or newer on the computer that runs plx, unless the Parallax app or Add a computer's command brings it.
- For `add`, SSH on the other computer: Remote Login on macOS, OpenSSH Server on Windows, or sshd on Linux. On macOS and Linux, SSH asks for the password at most once.
- Parallax builds for macOS on Apple silicon, Windows x64 and arm64, and Linux x64 and arm64.
- On Linux, plxd brings the bubblewrap and socat Claude Code's sandbox needs. Ubuntu 24.04 and later also need the distro's `bubblewrap` and the AppArmor profile from Claude Code's sandboxing docs. NixOS needs `programs.nix-ld.enable = true;` to run agent CLIs.
