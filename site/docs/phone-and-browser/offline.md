---
title: When a device is offline
description: What keeps working when your phone, your browser or a computer loses its connection.
sources: [apps/mobile/src/outbox.ts, apps/mobile/src/fleet.tsx, apps/desktop/src/renderer/ConnectionStatus.tsx, apps/desktop/src/renderer/Composer.tsx, relay/src/host.ts, daemon/src/relay.rs]
---

Agents run on your computers, not on the device you look at them with. If your phone or laptop loses its connection, agents on another computer carry on. When you reconnect, you see what you missed.

## If your device is offline

| Device | What happens |
| --- | --- |
| Phone app | Messages you send wait on the phone and go out in order when the computer connects. Files can't be attached until then |
| Desktop app | You can't send to a computer that isn't connected. What you typed stays in the box |
| Browser | The same as the desktop app. The page itself needs a connection to load |

Parallax reconnects by itself. When the phone sends a waiting message again because the answer got lost, the computer takes it only once.

## If a computer is off or asleep

Nothing runs on it, and its threads can't be opened from elsewhere. Your account still lists it as offline.

- Messages from the phone wait on the phone.
- Webhooks are held by the relay for up to 24 hours, then delivered when the computer is back.
- Notifications aren't sent, since the computer sends them.

Agents that were working when it went to sleep are stopped or paused along with it. Set the computer not to sleep if you rely on it.

## If Parallax Connect is down

Computers on your own network and on Tailscale keep working, and so do SSH ones. Those you reach only through the relay come back when it does. `plxd` retries more slowly the longer it's down, up to every 5 minutes.

## If your internet is down

Connections inside your network keep working without the internet. Adding or approving a device on your account needs it. Agents need their provider's service, so they usually can't work.
