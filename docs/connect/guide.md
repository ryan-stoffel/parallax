# Parallax Connect user guide

[Install command](README.md) · [Troubleshooting](troubleshooting.md)

In this guide, `plx` means `npx plx-cli`, or `npx.cmd plx-cli` in Windows PowerShell. For example, `plx connect status` is `npx plx-cli connect status`. npx can reuse an old copy, and `npx -y plx-cli@latest connect` always gets the newest.

## How it works

Each computer runs `plxd`, which keeps one outgoing connection to Parallax Relay (`relay.parallax.codes`). Your account lists your computers, so a signed-in device finds them without a pairing step.

When you sign in, your browser asks you to allow Parallax twice. The first signs you in. In the second, Clerk, the sign-in service, signs your device's own key, which shows your computers that the device is yours. So they let it in with full access and no code, and they trust each other the same way. The relay can't make such a signature, so it can't let anything in.

A device tries these routes to reach a computer:

1. The computer's LAN addresses, and its Tailscale address if it has one.
2. The relay, 200 ms later if none of those has answered.

While on the relay, a device checks the direct routes again every minute and moves over when one answers.

Every route is TLS from your device to `plxd`, pinned to that computer's key. The relay passes only encrypted traffic, so it can't read your threads.

## Add a computer

**With the app.** On the new computer, install Parallax and sign in to the same account. Your computers and it then connect by themselves.

**In a terminal.** Run `npx plx-cli connect` on the new computer. Or go to Settings > Computers > Add computer in the desktop app, or Settings > Connections > Add computer on the phone, and copy the command for its system, which needs nothing installed except `curl` on Linux. With a browser on that computer, sign in there and you're done.

**A server with no browser.** Over SSH, plx signs in with a link you open on another device. Your devices connect to the server by themselves, and you can use everything on it. The one thing left is agents that work across the server and your other computers, since nothing yet shows those computers that the server is yours. If the desktop app also has it as an SSH host, the app takes care of that. It doesn't ask first, even with Require approval for new devices on, so add only servers you trust as SSH hosts. Otherwise, in the desktop app, type the 6-digit code the terminal shows, for that server in Settings > Connections. A code lasts 10 minutes and works once. `plx connect approve` shows a new one.

**Over SSH from this computer.** `plx connect add <ssh destination>` runs the same setup on another computer, with the sign-in here. `--user <user>` and `--port <port>` set the SSH user and port. It uses SSH only that once.

**From a script.** With no terminal on stdin, plx prints one line starting `Setup code:` and exits 0. See [Scripts in plx's README](../../packages/plx/README.md#scripts).

### Signing in

With a browser on the computer, plx opens it. You sign in there, and allow Parallax a second time so your other computers trust this one.

Over SSH, without a display, or with `--no-browser`, plx prints a link and a short code. Open the link on any device, sign in, and allow the computer. plx continues by itself.

If Clerk refuses that flow, plx stops and says so. Run `plx connect add` from a computer that can open a browser instead.

plx gives its sign-in to `plxd` once to register the computer, and nothing keeps it.

### Releases

On a new computer, plx installs the newest stable release when it supports Parallax Relay, from `v2610.13019.13940` on, and otherwise the newest nightly. A computer that already has `plxd` stays on its channel. `--channel stable` or `--channel nightly` picks one. A release comes out before all of its builds do, so plx takes the newest one that has the computer's build and its SHA-256.

plx never puts an older `plxd` over a newer one, which counts the `plxd` inside a Parallax app too, since an older one can't open threads that a newer one saved. It keeps the newer one, says so, gives it its login service if it had none, and connects the computer with it. When only an app has the newer one, plx installs that version. `--allow-older` goes back anyway. If threads don't load after that, `plx connect --channel nightly` brings them back.

Updating `plxd` or setting up its login service restarts it, which stops its agents. While any are working there, plx says how many and asks first. If you say no, it connects the computer with the `plxd` that's running, and names the command to run once they're done. With no terminal to ask in, it does the same as after a no. `--stop-agents` restarts `plxd` without asking.

## Add a phone or another device

Sign in to the same account, and allow Parallax both times your browser asks. The device then reaches all your computers by itself. The Parallax desktop app shows a notice when a device joins. If you don't know it, choose Remove.

If you closed the browser before the second step, choose Finish signing in. A device that was signed in before this needs it once too. Until then it keeps what it could reach, and new computers ask it for a code.

Before something new joins, each of your computers that's online has to answer that you removed nothing. If one doesn't, the new device takes a code, and Parallax names the computer that was silent. It's usually one with an older Parallax, so update it. A computer where you signed out of Parallax takes a code too, until you sign in on it again.

### Require approval for new devices

Anyone who can sign in to your account can reach your computers, so keep that account safe. To be asked about each new device first, turn on Require approval for new devices in Settings > Parallax Connect. Each computer keeps its own setting, and that one switch sets it on every computer that's connected. Removing a device or a computer, or making a device read-only, turns it on by itself, because someone holding a lost device may still be signed in.

With it on, a new device asks the first computer that answers, and a device that already uses that computer shows Allow with a code. Check that both show the same code, then allow it. Allow it on a device that also reaches your other computers, and they let it in too. A new computer shows the same kind of code. For one you set up with a bare `npx plx-cli connect`, also press Enter in its terminal.

With no other device at hand, run `plx connect approve` on one of your computers. It shows the waiting request's code. Enter approves and `n` denies. A request lasts 10 minutes. A denied or lapsed request doesn't try again until you choose Ask again.

Pairing with a code still works for a computer that isn't on your account, or on a LAN with no internet. On the desktop, use Pair a device in Settings > Sharing & access, and Add computer, On this network, in Settings > Computers. On the phone, use Settings > Connections.

## Use a web browser

[app.parallax.codes](https://app.parallax.codes) runs Parallax in a browser, with nothing to install.

1. On each computer you want to reach, turn on Parallax on the web in Settings > Sharing & access. It's off until you do, and it needs Parallax Connect.
2. Beside Open in a browser from anywhere, choose Show link. Open that link in the browser, or scan its QR code, and sign in to the same account.
3. The browser and a device you already use show six digits. If they all match, choose Allow on the device and All six digits match in the browser.

The desktop's Allow has Read-only ticked, so the browser can read threads and can't change anything. Untick it to give the browser full control. On the phone, choose Allow Read-Only or Allow Full Control. To give a read-only browser full control later, choose Sign out in the page's profile menu, then connect it again from Open in a browser from anywhere and untick Read-only. If you revoked it first, clear the browser's data for app.parallax.codes instead.

The browser shows one computer at a time. The others are in Settings > Computers on the page. Each asks you to sign in the first time you open it, and a sign-in lasts a day.

The connection is encrypted between the browser and your computer, as on every other device. But a browser loads the app from the website each time, so whoever publishes that site could read anything the browser can read. If you gave the browser full control, they could also control your computers. Leave the setting off on a computer where that matters.

On your own network, Open in a browser on this network in Settings > Sharing & access serves the app from your computer instead, and uses neither the website nor the relay. It needs Network access on, and the browser pairs with a code from Pair a device.

## Share a thread with a guest

A guest link opens one thread in a browser, for someone with no Parallax account. The thread's computer needs Parallax on the web turned on.

1. In the thread's menu, choose Share with guest.
2. Untick Guest can suggest messages if the guest should only read.
3. Choose Create link, then Copy link, and send it. Copy it before you close the window, because Parallax doesn't keep it.

The link works in the first browser that opens it, until 24 hours after you create it. The guest sees the thread's title, your messages, the agent's replies, and its tool calls with their output, live. That includes anything the agent read, printed, or edited, so check the thread first. A file you attached to a message shows by its name. A guest can't open files, the thread's changes, images, or other threads, and can't start, stop, or approve anything.

A message a guest suggests waits in the thread until you choose Send or Dismiss. Up to 5 can wait at once. The thread shows Needs you, and your apps notify you with the thread's name and never the message. On the phone, the Needs you switch turns that off.

You read all of a message before you can send it. A long one scrolls, with Show more under it while there's more below, and Send comes at its end. What you read is what the agent gets. `plxd` takes out characters that don't show, except the ones that letters, flags, and emoji need. It keeps as many marks on a letter as the letter's script uses, keeps one blank line where there are several, and narrows very wide gaps. A message can be up to 64 KB, with each quote, backslash, tab, and line break counted twice. For all of this, keep Parallax up to date on the thread's computer and on the device you read messages on.

A message can carry up to 4 files, 10 MB together: images, PDFs, and plain text. The images can be 50 megapixels together. Look at the files before you choose Send. An agent can read more in a PDF than its pages show, such as white text. Until you send them they're only in `plxd`'s memory. Send saves them on the computer and gives them to the agent, as if you had attached them. Dismiss, Stop sharing, and the link's end delete them. An older app shows a message without its files and can't send it, so update it.

The guest's page says whether each message is waiting, was sent, or was dismissed.

Choose Stop sharing to end the link at once. These end it too:

- creating a new link for the same thread
- archiving or deleting the thread
- turning off Parallax on the web
- `plxd` restarting, as it does for an app update

## Open another computer's localhost sites

When a thread on another computer starts a dev server, you can open it from the desktop app here. Open the thread, then Browser in the side panel. A new tab lists the servers running from the thread's folder, and a click opens one. You can also type its address, such as `localhost:5173`. The page is the other computer's, with its scripts, WebSockets, hot reload, and forms, whatever runs on that port here. It can load from the internet, but not from this computer or its local networks.

Each device needs full access. Read-only devices, guests, and read-only browsers can't open these sites. Only the other computer's own localhost can be reached, not its network, and not ports below 1024.

To turn this off, use Localhost sites in Settings > Sharing & access on the computer that runs the sites. It's on by default, and turning it off also ends any that are open.

While a site is in use through the relay, it takes one of the computer's open streams, and its traffic counts toward the daily limit. All of a computer's sites together can use 1 GiB of the 2 GiB a day, so that chat keeps the rest. Each message counts as at least 16 KiB, so a page that sends many small ones uses it faster. After that, they open again at 00:00 UTC. LAN and Tailscale have no such limit.

The phone and app.parallax.codes can't open them yet.

## Routes

You can add a direct address to a computer and change the order of its routes. Both stay on that device and don't sync.

- Desktop: Settings > Computers, the computer's menu, Routes.
- Phone: Settings > Connections, the computer's page, Routes.

An added route is an IP address or DNS name, with a port if it isn't 7341. The phone takes only IP addresses and `.local` names. The relay can move in the list, but you can't remove it. Only a route you added can be removed.

`plxd` closes any connection from outside a private network. So a port forward works only when the client arrives from a private address, as over a VPN.

## When the connection drops

Streams already open stay up when `plxd` loses its connection to the relay, and `plxd` reconnects by itself. After a computer wakes or changes network, `plxd` notices within about 5 seconds and reconnects. When `plxd`'s end of a stream is gone, the relay closes the stream, so your device reconnects right away rather than waiting to notice.

Updating the relay ends every stream, and apps reconnect by themselves.

If the relay or Clerk, the sign-in service, is down, the app says so. Computers on the same network keep working.

## Move a thread to another computer

In the desktop app, open the thread's menu in the sidebar, choose **Move to another computer…**, then **Move here** beside a computer. The thread continues there in a new worktree, with its unpushed commits, staged and unstaged changes, and new files. Nothing is pushed to `origin`, and the thread here is archived once the other computer has it all. If that computer doesn't have the repository, Parallax offers to clone it.

Files Git ignores, such as `.env`, stay behind, and the window lists the new files that go along. If the thread changes while it moves, it stays where it is, and **Try again** moves it as it is then. A thread has to stop working before it moves, and a move carries up to 64 MiB of packed changes. If either computer runs an older `plxd`, the thread's changes have to be committed, and its branch goes through `origin`.

## Limits

| Limit | Value |
| --- | --- |
| Computers on an account | 10. Phones and browsers don't count |
| Open streams per computer | 16 |
| New streams per computer | 30 a minute |
| Traffic through the relay per computer | 2 GiB a day, resetting at 00:00 UTC |
| Of that, for localhost sites | 1 GiB a day |
| Traffic over the fast route, for all of an account's computers together | 0.5 GB a day, resetting at 00:00 UTC |
| Connections on the fast route, for all of an account's computers together | 6 |
| Waiting device requests per computer | 1 at a time, 5 an hour |

The apps warn at 80% of the daily traffic limit. LAN and Tailscale traffic doesn't count toward it, and neither does what goes over a [direct connection or the fast route](README.md#direct-connections-over-the-internet).

All accounts together also share a monthly limit on the fast route, and a number of connections at a time. Past any of its limits, connections use the relay instead, with no error, and the fast route comes back by itself once there's room.

## Read-only devices

A device has full access or is read-only. A read-only device can read threads, their files and diffs, and pull requests. It can't start or message agents, approve anything, open a terminal, change settings, or manage devices.

To mark a device, choose Make read-only beside it in Settings > Sharing & access on the desktop, or Read-only on a computer's page on the phone. Its connections close and come back read-only, and the mark spreads to your other computers.

You can't undo this for that device's key. To get full access back, choose Start over with a new key on that device, in Settings > Computers on the desktop or Settings > Connections on the phone. That device then asks as a new device, and you have to allow it. Making a device read-only also turns on [Require approval](#require-approval-for-new-devices), or it could get full access back by itself.

Read-only limits that key only. It doesn't limit Tailscale on port 7340, `plxd attach` over SSH, or a shell on the computer.

## Remove a computer or a device

**A computer.** In Settings > Computers, open the computer's menu and choose Remove. It leaves your account and your devices stop reaching it. Your computers ask you before letting in a new device from then on. You can't remove the computer you're on from its own app. To do that, run `plx connect remove` there, which signs in again. To add a computer back, run the setup on it again.

**A device.** Choose Revoke beside it in Settings > Sharing & access. Your computer signs a removal and the relay passes it to your other online computers, which end that device's sessions right away. A computer that's offline catches up when it's back and another of your computers is online, or when one of your devices reaches it. Until then the session there still works. A removed key can't come back, and your computers [ask you](#require-approval-for-new-devices) before letting in a new one. That device can choose Start over with a new key, and you have to allow it again.

Removing a device doesn't sign it out of your account. Until a computer hears of the removal, whoever has the device may get into it, even with a new key, and can do anything there. Turn on your other computers while one that knows of the removal is on.

**Stop using the relay but stay registered.** `plx connect unlink` turns the relay off on that computer and keeps its id and webhook URLs. Devices already signed in keep their sessions until you remove them. Run `plx connect` to turn it back on. With the relay off, the computer gets no webhooks or phone notifications. The relay holds webhooks for up to 24 hours.

## Tailscale

Tailscale is optional. A computer with Tailscale reports its address as one more direct route, and a desktop on the same tailnet uses it with no relay traffic. The phone doesn't use Tailscale. The Tailscale switch in Settings > Sharing & access also finds computers on your tailnet, and `plx devices`, `plx add <device>`, and `plx setup` keep working until a later release removes that path.

## Proxies

`plxd` uses `https_proxy` or `HTTPS_PROXY` to reach the relay and Clerk, unless `no_proxy` or `NO_PROXY` names the host. It takes an `http://` proxy only. These limits apply:

- A background service doesn't get your shell's setting on macOS or Linux.
- plx's own requests ignore the proxy.
- A proxy limited to TLS 1.2 fails.
- Behind a proxy that inspects TLS, the computer refuses new account sign-ins until Clerk's host is exempt from inspection. Existing sessions and pairing with a code still work.

## Check a connection

- `plx connect status` prints the account, host id, relay state, and routes, then opens a real stream through the relay back to the computer. Each run spends one of its 30 new streams a minute. `--json` prints the same as one object.
- Check connection in Settings > Sharing & access does the same, and also checks your sign-in. Copy diagnostics copies a report with no token or user id in it, for a bug report.
- `plx connect status` also lists the last try this computer made at each of your others, with its id. `plx connect trace <id>` shows that try's stages and where it stopped. Run it on the other computer to see its end. See [A failed try](troubleshooting.md#a-failed-try).
- `npx plx-cli doctor` checks Parallax on this computer. It can fix some problems and hand the rest to Claude Code or Codex. In the app, it's Diagnose a problem in the command menu.

Older copies of plx, including plx-cli 0.7.0 on npm, print no connection check. Older apps have no Check connection.

## plx commands

| Command | What it does |
| --- | --- |
| `plx connect` | Signs in, installs `plxd` here, and connects this computer to your account |
| `plx connect add <ssh destination>` | The same on another computer over SSH |
| `plx connect approve` | Approves a waiting device, or shows a new code to type |
| `plx connect status [--json]` | Shows this computer's state and checks a real stream through the relay |
| `plx connect trace <id>` | Shows one try at connecting to another computer, from this computer's logs |
| `plx connect unlink` | Turns the relay off here and keeps the registration |
| `plx connect remove` | Signs in again and removes this computer from your account |
| `plx doctor` | Checks Parallax on this computer |

`plx --help` lists every option.
