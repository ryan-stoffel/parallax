# 0118: A UDP relay for computers with no direct path

- Status: accepted; amends [0091](0091-connect-over-relay.md) (how a direct Connect session is set up, and what it does when no direct path works)
- Date: 2026-12-30
- Issue: PLX-1994

## Context

Two approved computers move their Connect session from the relay's WebSocket to a direct UDP path when their networks allow it (0091, PLX-1785). Some never do: both behind one router that doesn't pass packets back in, or behind two that drop each other's packets. Those sessions stay on Parallax Relay, where every message goes through a Worker and a Durable Object. That adds time to each call.

Cloudflare runs a TURN server, which passes UDP packets between two ends that can't reach each other. It is on the same network as the relay, needs no server of ours, and answers STUN too.

## Decision

- **Three routes, in this order: direct, UDP relay, WebSocket.** A session still starts on the WebSocket, and that stays open under the others for control and revocation. The host asks for the UDP relay only when the direct path hasn't answered within 500 ms.
- **QUIC runs over both UDP routes as one connection.** Beneath it, each end sends on the direct path while that answers and on the relayed one otherwise, so a move between those two drops nothing. An address gets data only after it answered a check signed with secrets exchanged inside the pinned TLS session. A direct path that starts to work later takes over.
- **Only the host signs in to the TURN server.** The client sends plain UDP to the address Cloudflare gave the host. The credential never leaves the host, and each packet crosses one Cloudflare server.
- **Moving between UDP and the WebSocket keeps every message**, with the markers, acknowledgements, and resent messages of 0091. When the UDP route dies without a word, QUIC gives up after 5 s, and the session carries on over the WebSocket. A call in flight waits those 5 s and then gets its answer. The host tries UDP again after 1 s if the route had lasted a minute, else after 30 s, doubling up to an hour.
- **The relay hands out the credentials.** `plxd` asks over its control socket, which proved the host's key, and names the session's stream. The relay asks Cloudflare for a credential that lasts an hour, and gives it only for a stream that is open, belongs to that host, and is neither a guest's nor the hosted browser client's. The session leaves the route a minute before the credential ends and takes a new one.
- **Only listed accounts get it.** The Worker's `TURN_USERS` secret holds Clerk user ids. Missing or empty, nobody gets a credential, and `plxd` isn't told the route exists. Until there is an automatic daily cut-off on what the route costs, the list holds only the relay probe's test account and Ryan's.
- **The address question goes to `turn.cloudflare.com` for everyone**, on UDP port 3478 and then 443, in place of `stun.cloudflare.com`. The same socket then serves both routes.
- `disable-direct` and `PLXD_DISABLE_DIRECT` turn both UDP routes off. Phones, browsers, guests, and sessions through a proxy don't use them, as before.
- **`plxd dial` says how the session goes** in a `carried over relay`, `udp`, or `direct` line, each with the reason there's no direct path once that's known. The app shows the route as "Direct" or "Fast route through Parallax Connect".

### What Cloudflare sees

On this route Cloudflare's TURN server sees both computers' public addresses, when packets go by, and their sizes. It can't read or change them: QUIC's TLS runs between the two computers, and each accepts only the certificate the other sent inside the pinned session. The request for a credential carries an opaque id for the account, which groups its use in Cloudflare's analytics, and no name, email address, or Clerk id. Cloudflare already learns each computer's address from the WebSocket and from STUN.

### What it costs

Cloudflare charges $0.05 per GB that its TURN server sends to the end that signed in, after 1,000 GB a month free for the whole Cloudflare account. That end is the host. So what goes from the host to the app, which is most of a thread's traffic, is free, and only what the app sends to the host counts.

The relay limits credentials to 300 a day per account and 20 a minute per host. That bounds how many sessions run, not how much each sends, which is why the list stays short until the cut-off exists.

## Measurements

One Mac to itself on Wi-Fi, through Cloudflare, on 2026-12-30: a release `plxd` at both ends, the staging relay, a quiet computer, and 300 small calls on each route per window in rounds that change the order. "Plain STUN" is a bare STUN question to the same server from the same socket type, so it shows what the network alone takes. Times are in ms.

| Window | Route | Median | p95 | Calls over 100 ms | Slowest |
| --- | --- | --- | --- | --- | --- |
| 1 | Failed, none timed | | | | |
| 2 | WebSocket | 75.7 | 123.6 | 52 | 309 |
| 2 | Plain STUN | 45.5 | 69.6 | 1 | 137 |
| 2 | UDP relay | 47.2 | 70.7 | 7 | 160 |
| 3 | WebSocket | 66.6 | 137.7 | 42 | 218 |
| 3 | Plain STUN | 46.9 | 123.2 | 34 | 570 |
| 3 | UDP relay | 50.1 | 108.1 | 30 | 247 |

- In window 1 the timing script's own STUN socket got no answer to 29 questions on port 3478, the only port it tried. It tries 443 too since then, as `plxd` does.
- Round by round, the UDP relay was 27.3 ms faster than the WebSocket in window 2 (95% interval 12.4 to 43.0, faster in 30 of 30 rounds) and 17.0 ms in window 3 (9.0 to 24.5, 24 of 30).
- It was 1.2 ms slower than plain STUN in window 2 (interval from 0.6 faster to 3.9 slower) and 2.0 ms in window 3 (1.3 faster to 4.6 slower). Both intervals include zero, so these windows show no cost over the network itself.
- **These windows say nothing about T3 Code.** Its tunnel had a median of 43.7 ms and a p95 of 66.0 ms on this Mac on 2026-12-24. Plain STUN alone missed both numbers in both windows, so the network was slower than on that day and the two can't be compared. The Mac's router took 7 to 11 ms to answer a ping at the median and up to 1.9 s at worst.
- A 20 MiB transfer took about as long as on the WebSocket, in two runs on a busy computer: 17 and 23 Mbit/s from the host against 17 and 21, and 29 and 30 to it against 31 and 33.

This is one Mac and one Cloudflare location. It doesn't show other regions, or two computers on two networks.

## Older versions

Both computers need a `plxd` with this change for either UDP route. With an older one at one end, the session stays on the WebSocket, including between two that connected directly before, until both are updated. A relay without this change, or one whose list doesn't have the account, gives no credential, and a session with no direct path stays on the WebSocket.

## Considered

- **Making the WebSocket route faster.** 0091 has the steps already cut from it. Each message still goes through a Durable Object, which runs in one place.
- **A Cloudflare Tunnel to the host**, as T3 Code uses (PLX-1940). It took 48.8 ms at the median in a test, but `plxd` sees what comes through it as a local client, which drops the guest limits and the relay's pairing rules. The UDP relay keeps every check a direct session has.
- **A TURN server of our own.** It would be one place in the world and one more server to run, and the packets would cross more of the open internet.
- **Both ends signing in to TURN.** Each packet would cross two allocations, the client would need a credential too, and what goes to the app would be charged.
- **TURN over TCP or TLS**, for networks that block UDP. It would run QUIC's resending on top of TCP's, and those networks have the WebSocket.
- **Giving it to every account at once.** One account could send without a limit that Cloudflare or the relay would stop.

## Consequences

- On a network that blocks UDP on both 3478 and 443, a session stays on the WebSocket. The client also needs UDP out to any port, since Cloudflare picks the port the host is reached at.
- A UDP route that dies stalls the session for about 5 s. The router's slowest answer above took 1.9 s, so a much shorter wait would give up on routes that work.
- The relay's daily byte limit doesn't count what goes over either UDP route.
- Changing the list deploys the Worker, which drops every connection to the relay, so it takes effect at once, on running sessions too.
