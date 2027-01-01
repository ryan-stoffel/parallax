---
title: Parallax Connect messages
description: Every message Parallax Connect shows, what it means and what to do.
sources: [daemon/src/relay/check.rs, daemon/src/relay.rs, daemon/src/remote.rs, daemon/src/server/remote.rs, daemon/src/server/remote/access.rs, daemon/src/clerk.rs, packages/plx/src/connect.mjs, packages/plx/src/signin.mjs, packages/plx/src/releases.mjs, apps/mobile/src/accountHosts.ts, apps/desktop/src/i18n/locales/en.json, docs/connect/troubleshooting.md]
---

Start on the computer you can't reach. This names the first part that failed:

```sh
npx plx-cli connect status
```

In the app on that computer, **Check connection** in **Settings > Sharing & access** does the same. Then find the message here. An ellipsis (…) stands for text that varies.

Commands on this page that can install `plxd` have `--channel nightly`. If your computers run the stable release, read [which channel to use](/docs/reference/plx#which-channel-to-use) first.

> [!NOTE]
> Some messages use older names. "Reach from anywhere" in the app's messages is the **Parallax Connect** switch. "Pair computers on this network" and "Same network" are **Network access**. "Settings > Connections" is now **Computers**, **Parallax Connect** and **Sharing & access**.

## Connection check

The check has four parts, and stops at the first that fails. The app writes "Relay failed.", then the message. `plx connect status` writes "failed at the relay:".

### Sign-in

| Message | What to do |
| --- | --- |
| The relay didn't accept this sign-in. | Sign in again from the profile menu at the bottom of the sidebar |
| The relay can't reach Clerk to check this sign-in. | Clerk, the sign-in service, is out of reach. Try again in a few minutes |
| This computer isn't on the account you're signed in to. | Run `npx plx-cli connect --channel nightly` here, or turn the **Parallax Connect** switch off and on |
| The relay doesn't know this computer. | The same |

### Relay

| Message | What to do |
| --- | --- |
| This computer's connection to the relay is off. | Turn on Parallax Connect, or run `npx plx-cli connect --channel nightly` |
| plxd can't read its host key: … | Run `npx plx-cli connect --channel nightly` here |
| The relay is limiting this account's requests for now. | Wait a minute, then check again |
| The relay answered … | Check the internet connection and the clock. If both are fine, the relay may be down. Try again in a few minutes |
| Parallax couldn't reach the relay: … | The same. Also check that a proxy or firewall lets `relay.parallax.codes` through. See [Through a proxy](/docs/computers/connect#through-a-proxy) |
| this computer's clock is too far off the relay's; set it to the right time | Set the clock to the right time |
| this computer couldn't look up … check its internet connection and any VPN or DNS filter | The name of the relay can't be found from here. Check that you're online. Then turn off a VPN, DNS filter or ad blocker, or allow `parallax.codes` in it |
| The relay didn't answer in time. | Check the internet connection, then check again |
| plxd isn't connected to the relay. | The same |
| The relay stopped answering over plxd's connection. | The same |
| The relay is too old to run this check. | Only Parallax can update the relay. Your connection may still work |

### Listener

Connections from the relay end at `plxd`'s listener on this computer, on port 7341.

| Message | What to do |
| --- | --- |
| This computer's listener is off, so a stream has nowhere to go. | Turn on **Network access** in **Settings > Sharing & access**, or run `npx plx-cli connect --channel nightly` |
| plxd isn't listening yet. | Check again. If it keeps failing, restart Parallax |
| Port … is in use by another program. | Quit that program. On macOS and Linux, `lsof -i :7341` finds it |
| Parallax couldn't listen on port … | Check again. If it keeps failing, restart Parallax |
| Another program answers on plxd's port, with a different key. | Quit that program, or restart Parallax |
| plxd's listener didn't answer: … | Check again. If it keeps failing, restart Parallax |
| plxd's listener didn't answer in time. | The same |

### Stream

A stream is one connection through the relay. The check opens a real one, back to this computer.

| Message | What to do |
| --- | --- |
| The relay refused a new stream: this computer opened 30 this minute. | Wait a minute, then check again |
| This computer used its 2 GiB through the relay for today. | The relay carries it again at midnight UTC. Computers on the same network still connect. See [Limits](/docs/computers/limits#traffic) |
| The relay refused the stream: this computer has 16 open, or this network made … | Close a connection or wait a minute, then check again |
| The relay refused a new stream. | Check that a firewall or proxy doesn't block WebSockets to the relay, then restart Parallax |
| The relay refused the stream with HTTP … | The same |
| The relay didn't open the stream in time. | The same |
| The relay opened a stream, but this computer's plxd didn't join it. | The same |
| The stream opened, but no answer came back: … | The same |
| The stream opened, but no answer came back in time. | The same |
| A different key answered inside the stream, so nothing was sent through it. | Something else answered in this computer's place. Don't sign in from this computer until you know why. Choose **Copy diagnostics** and [report it](/docs/help/report) |

### When the check can't run

| Message | What to do |
| --- | --- |
| Sign in to Parallax from Profile in the sidebar first. | Sign in, then check again |
| Parallax can't reach Clerk, its sign-in service. Try again once it's back. | Try again later. Computers on your network keep working |
| Parallax isn't connected to this computer's plxd. | Restart Parallax. If that doesn't help, run the [doctor](/docs/help/doctor) |

## The rows of plx connect status

| Row | What it shows | What to do |
| --- | --- | --- |
| Account | not signed in (run plx connect) | Run `npx plx-cli connect --channel nightly` |
| Relay | off | Turn on Parallax Connect, or run `npx plx-cli connect --channel nightly` |
| Relay | on, not connected: … | Look for the reason under [Relay](#relay) |
| Reach from anywhere | off | This row is **Network access**, not the relay. Turn that on, or run `npx plx-cli connect --channel nightly` |
| Reach from anywhere | on, not listening: … | Look for the reason under [Listener](#listener) |
| Routes | none | The listener isn't up. Fix that first |

If a device is waiting, a line says so. Run `npx plx-cli connect approve`.

Below that is the last try this computer made at each of your others, and where it stopped if it failed. [Logs](/docs/help/logs#find-out-where-a-connection-stopped) says how to look into one.

## In the desktop app

### Notices

| Message | What to do |
| --- | --- |
| Finish signing in | Choose it, and allow Parallax once more in your browser. Your computers then trust this one with no code. What it reached before keeps working meanwhile |
| Can't reach Parallax Connect | Wait. Computers on your network keep working, and the others come back with it. If only this computer shows it, check its internet connection |
| This computer isn't on your account | Choose **Set up again**, unless you removed it on purpose |
| This computer was removed | Choose **Start over with a new key** in **Settings > Computers**, then allow this computer on another device |
| This computer is read-only | One of your devices limited this one. For full control, choose **Start over with a new key**, and allow it again |
| … is near its daily Parallax Connect limit | Nothing yet. A computer on the same network doesn't use the limit |
| … reached its daily Parallax Connect limit | The relay won't connect to it until the time shown. It still works on the same network |

### Adding a computer

| Message | What to do |
| --- | --- |
| Enter the 6 digits it shows. | Enter all six |
| That code is wrong, used, or expired. Check it, then type it again. | A code works once, for 10 minutes. `npx plx-cli connect approve` on that computer shows a new one |
| Couldn't reach it. Check that it's on and still showing its code. | Do what it says |
| That's 5 tries with this computer this hour. Try again later. | Wait. Make sure you type the code that this computer shows |
| That request ended. Type the code it shows instead. | Choose **Type a code instead** |
| Parallax couldn't record this here, so it isn't allowed. Type the code instead. | Type the code. If it happens again, update Parallax on this computer |
| It hasn't let this computer in. Ask again. | Choose **Ask again**, then allow it on another device |
| It didn't let this computer in: the request was denied or lapsed. | Choose **Ask again**, and allow it within 10 minutes. Also check that computer's clock |
| It removed this computer. Start over with a new key above. | Choose **Start over with a new key** |
| It says it removed this computer, but nothing shows it's really yours, so Parallax doesn't act on that. | Choose **Ask again** if you want to use it |
| Parallax couldn't sign in there: … | Check that computer's network and [its log](/docs/help/logs) |
| Couldn't reach … Check that it's on, and that `plx connect status` there says it's connected. | Do what it says |
| … hasn't let this computer in yet. | Allow it on a device that already uses that computer |
| That computer isn't on your account anymore. | Add it again if you want it back |

### Finishing the sign-in

| Message | What to do |
| --- | --- |
| Clerk didn't finish the sign-in. Try again in a minute. | Choose **Finish signing in** again shortly. You're still signed in |
| Clerk's answer doesn't name this device. | Try again. If it repeats, [report it](/docs/help/report) |
| That was another account. Use the one you're signed in with here. | Your browser is signed in to another account. Sign out there, or pick the right one, then try again |
| Parallax couldn't read this device's key. Try again. | Try again. If it repeats, restart Parallax |

If a new device still has to wait for an **Allow** after that, check [Require approval for new devices](/docs/computers/devices#require-approval-for-new-devices) on that computer, and update Parallax there.

### Turning it on

| Message | What to do |
| --- | --- |
| Couldn't turn Parallax Connect on, with "too_many_hosts" | Your account already has 10 computers. Remove one in **Settings > Computers** |
| Couldn't turn Parallax Connect on, with "The relay didn't accept this sign-in." | Sign in again |
| This computer's plxd doesn't have Parallax Connect yet. Update Parallax. | Update Parallax on this computer |

## In plx

Each failure is on a line that starts with ✗.

| Message | What to do |
| --- | --- |
| Parallax has no stable release yet. Run again with --channel nightly. | `plx` found no stable release. Run it with `--channel nightly` |
| Kept plxd … | Nothing. The computer's `plxd` is newer than the release you asked for, so [it stays](/docs/reference/plx#which-channel-to-use) |
| Can't tell which release … is from, so nothing was changed. … | That `plxd` doesn't run, or was built on that computer. To replace it, add `--allow-older --channel nightly` |
| GitHub answered … | GitHub refused or failed. Try again later |
| Parallax has no build for Intel Macs, only Apple silicon. | Use another computer |
| … is newer, but its … build isn't ready. | Nothing. `plx` carries on with the release before it. Run it again later for the newer one |
| No … release that works with Parallax Connect has a … build ready. Try again later. | Try again later. Nothing was changed |
| plxd … is there, but its release has no … build ready. … | Try again later. Nothing was changed. To install the older release anyway, add `--allow-older` and the channel it names |
| The release has no SHA-256 for …, so plx won't install it. | The download can't be checked. Try again when there's a newer release |
| The install failed on …, or plxd didn't start on … | Read the lines above it |
| … is online until it restarts or you sign out there, since … | The computer works for now, but `plxd` won't start by itself. [Set up its login service](/docs/computers/keep-running#set-it-up) on that computer, which says why it can't |
| … is online until it restarts or you sign out there. Once no agent is working there, … | The computer works for now. Setting up the login service would stop its agents, so run the command it names once they're done |
| … is ready. … Once no agent is working there, … | The computer works with the `plxd` it had. Run the command it names once its agents are done, to finish the update |
| Stopped. … wasn't restarted. … | You pressed Ctrl-C at the question. The agents are still working, and `plx` stopped before it connected the computer. Run the command it names once they're done |
| … agents are working on …, or plx can't tell whether agents are working on … | `plx` is about to restart `plxd`, which stops them. Press Enter to leave them working. See [While agents are working](/docs/reference/plx#while-agents-are-working) |
| plx can't connect … yet, since plxd doesn't answer there. … | The `plxd` that's running gave no answer. Once its agents are done, run the command it names |
| plx can't connect … yet, since plxd … runs there, which is too old for Parallax Connect. … | The new `plxd` is installed, but the old one is still running. Once its agents are done, run the command it names |
| plxd can't open its database. …, or the project store is unavailable | The installed `plxd` may be older than the one that saved the threads. See [Threads don't load after an install](/docs/computers/updates#threads-dont-load-after-an-install) |
| Couldn't start plxd: … | Run the [doctor](/docs/help/doctor) |
| plxd stopped answering: … | The same |
| The relay answered 403: too_many_hosts | Your account already has 10 computers. Remove one |
| It isn't online: … | `plxd` didn't reach the relay within 60 seconds. Run `npx plx-cli connect status` |
| SSH couldn't connect to … | Turn on SSH on that computer, or run `npx plx-cli connect --channel nightly` on it instead |
| Input ended before an answer. | `connect approve` needs a terminal to answer in. Nothing was allowed or denied |

### Signing in with plx

| Message | What to do |
| --- | --- |
| Couldn't reach Clerk to sign in. Check this computer's network and run it again. | Check the network. `plx` doesn't use proxy settings |
| Clerk didn't start the sign-in: … | Clerk may be down. Try again in a few minutes |
| The code expired before it was approved. Run it again. | Run it again, and approve sooner |
| The sign-in was denied. Run it again to try once more. | Run it again, and allow it |
| Clerk didn't finish the sign-in: … | Run it again |
| Sign-in timed out. Run it again. | Finish in the browser within 10 minutes. Without a browser here, add `--no-browser` |
| Clerk didn't accept the code: … | Run it again |

## On the phone and in the browser

| Message | What to do |
| --- | --- |
| That computer is offline or asleep. | Wake it, or check its network. Run `npx plx-cli connect status` there |
| Too many connections to that computer this minute. Try again shortly. | Wait a minute |
| Parallax Connect didn't take this phone's sign-in. | Sign in again. A browser says "this browser's" |
| Parallax Connect doesn't know that computer. | Run `npx plx-cli connect --channel nightly` on it |
| Parallax Connect refused the connection … | Try again in a few minutes |
| Sign in to Parallax again. | Sign in |
| Couldn't reach that computer. | Check the phone's network, then the computer's |
| Another computer answered for that one. | The key doesn't match. Don't use it until you know why, and [report it](/docs/help/report) |
| That computer refused this phone's sign-in. | Look at that computer's [log](/docs/help/logs) |
| That request wasn't allowed. | Ask again, then allow it within 10 minutes |
| That request wasn't allowed in time. | The same |
| That computer showed no code to compare. Type the code it shows. | Run `npx plx-cli connect approve` there, and type its code |
| This phone was removed | Choose **Start over with a new key**, then allow this phone on another device |
| This phone is read-only | The same, for full control |

## Reasons a computer gives

A computer that refuses a device can say why, in these words.

| Reason | What to do |
| --- | --- |
| Reach from anywhere is off on this computer | Turn on Parallax Connect there, or run `npx plx-cli connect --channel nightly` there |
| this computer isn't signed in to an account | Run `npx plx-cli connect --channel nightly` there |
| this computer's clock is off; set it to the right time | Set that computer's clock |
| too many new devices asked this hour | A computer takes 5 requests an hour. Wait, or use its [setup code](/docs/computers/connect#the-setup-code) |
| a token issued too long ago | Set the clocks on both devices, and sign in again |
| a token issued in the future | Set the clocks on both devices |
| the account's signing keys are out of reach | That computer can't reach `clerk.parallax.codes`. Check its network. A proxy that inspects HTTPS must leave that address alone |
