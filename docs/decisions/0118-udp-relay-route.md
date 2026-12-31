# 0118: A UDP relay for computers with no direct path

- Status: accepted; amends [0091](0091-connect-over-relay.md) (how a direct Connect session is set up, and what it does when no direct path works)
- Date: 2026-12-30
- Issue: PLX-1994

## Context

Two approved computers move their Connect session from the relay's WebSocket to a direct UDP path when their networks allow it (0091, PLX-1785). Some never do: both behind one router that doesn't pass packets back in, or behind two that drop each other's packets. Those sessions stay on Parallax Relay, where every message goes through a Worker and a Durable Object. That adds time to each call.

Cloudflare runs a TURN server, which passes UDP packets between two ends that can't reach each other. It is on the same network as the relay and needs no server of ours.

## Decision

- **Three routes, in this order: direct, UDP relay, WebSocket.** A session still starts on the WebSocket, and that stays open under the others for control and revocation. The host asks for the UDP relay only when the direct path hasn't answered within 500 ms.
- **QUIC runs over both UDP routes as one connection.** Beneath it, each end sends on the direct path while that answers and on the relayed one otherwise, so a move between those two drops nothing. An address gets data only after it answered a check signed with secrets exchanged inside the pinned TLS session. A direct path that starts to work later takes over. The address in use stays while it answers. When a computer's address changes, the other end follows it as soon as the old one has given no answer for 2.5 s.
- **Only the host signs in to the TURN server.** The client sends plain UDP to the address Cloudflare gave the host. The credential never leaves the host, and each packet crosses one Cloudflare server.
- **Moving between UDP and the WebSocket keeps every message**, with the markers, acknowledgements, and resent messages of 0091. When the UDP route dies without a word, QUIC gives up after 5 s, and the session carries on over the WebSocket. A call in flight waits those 5 s and then gets its answer.
- **A slow UDP route gives its messages back.** Some networks slow UDP and not TCP. While 128 KiB or more waits, either UDP route has to take 750 KB in 3 s, about 2 Mbit/s. Under that, the messages go over the WebSocket, and the session leaves UDP alone for at least 30 minutes, so that a network that is slow altogether costs it those 3 s once. A host has little more than 512 KiB on the way at a time, so waiting for a full window (1 MiB) missed most of what it sends. The receiver now acknowledges every 64 KiB, so that messages it has read don't look like waiting ones. Between two `plxd` processes, 24 reads of 128 KiB at 1 Mbit/s went from 26 s to 3.1 s, and one of 900 KiB at 0.2 Mbit/s from 38 s to 3.1 s. When the router holds a second of packets, 1.6 Mbit/s takes 6 s to notice.
- **A pause doesn't make a route slow.** Those 3 s leave out each half second in which the other end acknowledged nothing. Without that, a stall of 0.5 to 3.5 s, as Wi-Fi has, ended a good route in 18 of 42 runs at 2.5, 5, and 25 Mbit/s. With it, the rule ended none of 84. After 5 s without an answer the messages go back too, but UDP may start again sooner.
- **What waits for less than 3 s stays on UDP**, however slow that is. Reads of 128 KiB that follow one another do at 1 Mbit/s, where each takes 1.1 s, and so does a long run of reads at 1.6 Mbit/s, since the host sends them 512 KiB at a time. Three rules that caught those were tried. Each also gave up good routes: 2.5 Mbit/s with a second of packets in the router, or 25 Mbit/s with round trips of 400 ms.
- **The host tries UDP again** 1 s after a session's first try fails, and 1 s after a route that had lasted five minutes ends. Otherwise it waits 30 s, doubling up to an hour, since a route that keeps dying stalls the session each time.
- **The relay hands out the credentials.** `plxd` asks over its control socket, which proved the host's key, and names the session's stream. The relay asks Cloudflare for a credential that lasts an hour, and gives it only for a stream that is open, belongs to that host, and is neither a guest's nor the hosted browser client's. The session leaves the route a minute before the credential ends and takes a new one.
- **Only listed accounts get it.** The Worker's `TURN_USERS` secret holds Clerk user ids. Missing or empty, nobody gets a credential, and `plxd` isn't told the route exists. The route must not be opened to everyone before PLX-2008, which adds a monthly stop for all accounts together and a daily limit for each. Until then production's list holds only Ryan's account, and not the relay probe's test account.
- **A session goes to `turn.cloudflare.com` only once it has a credential.** Its address question stays with `stun.cloudflare.com`, so an account without the route sends the TURN server nothing. The question goes to UDP port 3478, then to 443 if that gets no answer, and the sign-in later goes to the port that answered, from the same socket. The TURN server also answers STUN, but not from every socket: on one network 15 of 900 new sockets on port 3478 and 54 of 600 on 443 never heard from it, however long they asked, while a second socket nearly always did. `stun.cloudflare.com` answered all 400 tried there.
- `disable-direct` and `PLXD_DISABLE_DIRECT` turn both UDP routes off. Phones, browsers, guests, and sessions through a proxy don't use them, as before.
- **`plxd dial` says how the session goes** in a `carried over relay`, `udp`, or `direct` line, each with the reason there's no direct path once that's known. The app shows the route as "Direct" or "Fast route through Parallax Connect".

### What Cloudflare sees

On this route Cloudflare's TURN server sees both computers' public addresses, when packets go by, and their sizes. It can't read or change them: QUIC's TLS runs between the two computers, and each accepts only the certificate the other sent inside the pinned session. The request for a credential carries an opaque id for the account, which groups its use in Cloudflare's analytics, and no name, email address, or Clerk id. Cloudflare already learns each computer's address from the WebSocket and from STUN.

### What it costs

Cloudflare charges $0.05 per GB that its TURN server sends to the end that signed in, after 1,000 GB a month free for the whole Cloudflare account. That end is the host. So what goes from the host to the app, which is most of a thread's traffic, is free, and only what the app sends to the host counts.

The relay limits credentials to 300 a day per account and 20 a minute per host. That bounds how many sessions run, not how much each sends, which is why the list stays short until PLX-2008.

## Measurements

One quiet Mac on Wi-Fi on 2026-12-30, from 20:38 to 20:53, with both ends on it: a release `plxd`, the staging relay, and T3 Code 0.1.18 over its own tunnel. Each window has 300 small calls on each route, in rounds that change the order. "Plain STUN" is a bare STUN question to Cloudflare's TURN server, so it shows what the network alone takes. Times are in ms.

| Window | Route | Median | p95 | Calls over 100 ms | Slowest |
| --- | --- | --- | --- | --- | --- |
| 1 | Failed: the session didn't move to the UDP relay within 30 s, so nothing was timed | | | | |
| 2 | UDP relay | 42.5 | 70.4 | 7 | 142 |
| 2 | T3 Code | 44.0 | 68.1 | 4 | 149 |
| 2 | WebSocket | 68.7 | 93.2 | 12 | 366 |
| 2 | Plain STUN | 39.5 | 61.5 | 5 | 256 |
| 3 | UDP relay | 42.0 | 91.6 | 13 | 242 |
| 3 | T3 Code | 48.9 | 116.7 | 22 | 309 |
| 3 | WebSocket | 67.5 | 110.3 | 26 | 249 |
| 3 | Plain STUN | 42.8 | 94.9 | 12 | 250 |
| 4 | UDP relay | 42.5 | 64.0 | 2 | 135 |
| 4 | T3 Code | 45.6 | 68.0 | 2 | 110 |
| 4 | WebSocket | 76.4 | 104.4 | 28 | 218 |
| 4 | Plain STUN | 42.0 | 63.6 | 4 | 549 |

- **Against T3 Code:** over the three windows the UDP relay was 3.8 ms faster round by round (95% interval 2.6 to 5.0, faster in 67 of 90 rounds). Window 2 on its own is a tie: 0.1 ms, with an interval from 1.7 slower to 3.2 faster.
- **Against the WebSocket:** 26.7 ms faster (23.9 to 29.5, faster in 88 of 90 rounds).
- **Against plain STUN:** 1.0 ms slower, with an interval from 0.4 faster to 2.3 slower. So these windows show no clear cost over the network itself.
- **The issue's target was met only in part.** It was a median of 43.7 ms, a p95 of 66.0 ms, and at most 1 call in 300 over 100 ms, which is what T3 Code did on this Mac on 2026-12-24. The median was met in all three windows, the p95 only in window 4, and the slow calls in none. T3 Code missed all three in every window that evening.
- **Why window 1 failed** is inferred, since its logs weren't kept. Most likely one end's socket was one that `turn.cloudflare.com` never answers, and the host then waited 30 s for its next try. Since then sessions ask `stun.cloudflare.com` for their address, and the second try comes after 1 s. Before those two changes, 130 of 130 sessions in a row moved, in 1.3 s at the median and 2.9 s at most.
- **The Mac's own Wi-Fi was uneven.** Its router answered pings in 6.6 to 7.7 ms at the median, but the p95 was 291 ms in window 1 and 98 to 135 ms in the others, and the slowest took 0.6 to 1.3 s.
- An earlier run that evening, from 19:22 and without T3 Code, also had one failed window of three: the timing script's own STUN socket got no answer. In the other two the UDP relay took 47.2 and 50.1 ms at the median, and the WebSocket 75.7 and 66.6.
- A 20 MiB transfer took about as long as on the WebSocket, in two runs on a busy computer: 17 and 23 Mbit/s from the host against 17 and 21, and 29 and 30 to it against 31 and 33.
- **The direct path itself costs more CPU than before.** Between two sessions in one release test process, with no network, it moved 1.5 Gbit/s of 64 KiB messages against 2.1 Gbit/s on `develop`, over 15 runs each in turns. A small call took 46 µs at the median on both. Packets are now QUIC's smallest, so that they fit every path, and they cross a socket of our own. Both are far over what an internet link carries. Only macOS was measured, not Linux.

This is one Mac, one evening, and one Cloudflare location. It doesn't show other regions, or two computers on two networks.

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
- When the direct path dies and the UDP relay is up, the session moves to it 2.5 s after the last answer. QUIC then sends again on its own schedule, so a call in flight waited 1.6 to 4.8 s in all in 35 runs on a test network with 5 to 60 ms each way.
- A UDP route that dies with no other stalls the session for about 5 s. The router's slowest answer above took 1.3 s, so a much shorter wait would give up on routes that work.
- The relay's daily limit of 2 GiB doesn't count what goes over either UDP route today. PLX-2008 gives the UDP relay a daily limit of its own. The part of a day that localhost sites may use (0117) does count the UDP relay, and leaves out only the direct path.
- Changing the list deploys the Worker, which drops every connection to the relay, so it takes effect at once, on running sessions too.
