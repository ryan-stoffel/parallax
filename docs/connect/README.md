# Parallax Connect

Parallax Connect lets every device signed in to your Parallax account use your computers, wherever they are. It needs no Tailscale, sshd, SSH keys, or open ports.

Run this on the computer you want to add. It needs Node.js 20 or newer:

```sh
npx plx-cli connect
```

In Windows PowerShell, use `npx.cmd plx-cli connect`.

With no Node.js on the computer, these commands bring it along.

macOS or Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/ryan-stoffel/parallax/develop/scripts/connect.sh | sh -s -- --channel nightly
```

Windows:

```powershell
powershell -c "irm https://raw.githubusercontent.com/ryan-stoffel/parallax/develop/scripts/connect.ps1 | iex; Connect-Parallax --channel nightly"
```

The command signs you in, installs `plxd`, the Parallax daemon, with its background service, and connects the computer to your account. The devices signed in to your account then connect to it by themselves, with no code. A server you set up over SSH also shows a 6-digit code, which you need only for agents to work across it and your other computers. See [Add a computer](guide.md#add-a-computer).

## Direct connections over the internet

Two computers can start on the encrypted relay and then send data directly to each other. This works across different networks when both run a compatible `plxd`, the device has full access to the host, and the device trusts the host, as computers on one account do once each has finished signing in. A server set up over SSH needs its setup code typed first. Phones, browsers and guests do not use this new path.

Each computer asks Cloudflare's STUN service (`stun.cloudflare.com`, UDP port 3478 or 443) for its public IP address and UDP port. The computers exchange those addresses inside the encrypted session, even if the direct connection fails. If the network blocks direct traffic, they keep using the relay. No router changes are needed.

Two computers with no direct path get a faster route: their data goes through another Cloudflare server (`turn.cloudflare.com`) by UDP, encrypted between the two computers ([0118](../decisions/0118-udp-relay-route.md)). Cloudflare sees both public addresses, the times, and the sizes, and can't read the data. The app shows it as "Fast route through Parallax Connect". Every account has it, with nothing to turn on. It has [limits of its own](guide.md#limits). Past those, or when it stops working, the session goes back to the relay by itself. A request sent at that moment can take about 5 seconds longer. Both computers need a `plxd` that has it.

To turn this off on a computer, create an empty file named `disable-direct` in its Parallax data folder (normally `~/.parallax` or `%USERPROFILE%\.parallax` on Windows), then reconnect. Remove the file and reconnect to allow it again. This turns off both routes above and leaves LAN, Tailscale and relay routes available.

## Docs

- [User guide](guide.md): adding computers and devices, using a browser, sharing a thread with a guest, opening another computer's localhost sites, routes, limits, and removing them.
- [Troubleshooting](troubleshooting.md): every error, what it means, and what to do, and where the logs are.

## What's available

- The desktop app for macOS (Apple silicon), Windows, and Linux, from the [install steps](../../README.md#install) or the [releases page](https://github.com/ryan-stoffel/parallax/releases).
- Stable and nightly releases. The install steps get the newest nightly, and new Connect work reaches nightlies first.
- A web browser, at [app.parallax.codes](https://app.parallax.codes), for the computers you turn it on for. See [Use a web browser](guide.md#use-a-web-browser).
- Guest links, which show one thread to someone with no Parallax account. See [Share a thread with a guest](guide.md#share-a-thread-with-a-guest).
- iOS and Android apps, whose source is in [`apps/mobile`](../../apps/mobile). Neither is on the App Store or Play Store yet.
