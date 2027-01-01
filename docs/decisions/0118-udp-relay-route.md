# 0118: A UDP relay for computers with no direct path

- Status: accepted; amends [0091](0091-connect-over-relay.md) (how a direct Connect session is set up, and what it does when no direct path works)
- Date: 2026-12-30
- Issue: PLX-1994, PLX-2008 for the limits, PLX-2036 for connections that drop, PLX-2050 for giving it to every account, PLX-2052 for showing how full it is, and PLX-2080 for how late Cloudflare's count is
- Changed on 2026-12-31 (PLX-2050): every account gets the route. Until then it was to be only for accounts on a list
- Changed on 2027-01-01 (PLX-2080): each credential holds back 21 GB, not 15, since Cloudflare's count turned out to run up to 3 minutes behind, not 30 s. That makes 42 places, not 60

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
- **What waits for less than 3 s stays on UDP**, however slow that is. Reads of 128 KiB that follow one another do at 1 Mbit/s, where each takes 1.1 s, and so does a long run of reads at 1.6 Mbit/s, since the host sends them 512 KiB at a time. Three rules that caught those were tried. Each also gave up good routes: 2.5 Mbit/s with a second of packets in the router, or 25 Mbit/s with round trips of 400 ms. The rule looks only while 128 KiB or more waits, so many small reads on a very slow network stay on UDP too (PLX-2037).
- **The host tries UDP again** 1 s after a session's first try fails, and 1 s after a route that had lasted five minutes ends. Otherwise it waits 30 s, doubling up to an hour, since a route that keeps dying stalls the session each time.
- **The relay hands out the credentials.** `plxd` asks over its control socket, which proved the host's key, and names the session's stream. The relay asks Cloudflare for a credential that lasts 15 minutes, and gives it only for a stream that is open, belongs to that host, and is neither a guest's nor the hosted browser client's. The session leaves the route a minute before the credential ends and takes a new one.
- **Every account gets it, also one made a minute ago.** The route is on for the whole relay when its TURN key and the token that reads the key's use are set. Without either, nobody gets a credential, and `plxd` isn't told the route exists. Until 2026-12-31 a Worker secret listed the accounts that got it, and others were to follow once the count had been seen to work. Ryan decided that day that whoever sets up Parallax Connect gets the same route, with nothing to switch on and nobody to ask (PLX-2050). The limits below keep the cost down, and treat every account alike.
- **A session goes to `turn.cloudflare.com` only once it has a credential.** Its address question stays with `stun.cloudflare.com`, so a session that gets none sends the TURN server nothing. The question goes to UDP port 3478, then to 443 if that gets no answer, and the sign-in later goes to the port that answered, from the same socket. The TURN server also answers STUN, but not from every socket: on one network 15 of 900 new sockets on port 3478 and 54 of 600 on 443 never heard from it, however long they asked, while a second socket nearly always did. `stun.cloudflare.com` answered all 400 tried there.
- `disable-direct` and `PLXD_DISABLE_DIRECT` turn both UDP routes off. Phones, browsers, guests, and sessions through a proxy don't use them, as before.
- **`plxd dial` says how the session goes** in a `carried over relay`, `udp`, or `direct` line, each with the reason there's no direct path once that's known. The app shows the route as "Direct" or "Fast route through Parallax Connect".

### What Cloudflare sees

On this route Cloudflare's TURN server sees both computers' public addresses, when packets go by, and their sizes. It can't read or change them: QUIC's TLS runs between the two computers, and each accepts only the certificate the other sent inside the pinned session. The request for a credential carries an opaque id for the account, which groups its use in Cloudflare's analytics, and no name, email address, or Clerk id. Cloudflare already learns each computer's address from the WebSocket and from STUN.

### What it costs

Cloudflare charges $0.05 per GB that its TURN server sends to the end that signed in, after 1,000 GB a month free for the whole Cloudflare account. That end is the host. So what goes from the host to the app, which is most of a thread's traffic, is free, and only what the app sends to the host counts. Cloudflare's SFU shares the 1,000 GB, and nothing of ours uses it.

Cloudflare has no limit to set on this. Its spending limits cover Workers and Durable Objects, and a [budget alert](https://developers.cloudflare.com/billing/manage/budget-alerts/) is only an email. So the relay stops the route itself.

### How it stops at a limit

- **One Durable Object, `TurnMeter`, gives out every credential.** Once a minute the Worker's schedule has it read [Cloudflare's own count](https://developers.cloudflare.com/realtime/turn/analytics/) of what crossed the TURN server, by day and by account. Nothing a client or `plxd` says is part of it. A request for a credential reads only what was saved. Each reading asks for the use up to its own moment, so none asks the same question as an earlier one. Asked every 4 s, the same question got the same old answer for 6 and a half minutes, while another one got the new figures.
- **All accounts together: 900 GB in any 31 days in a row** (`TURN_MONTHLY_GB`). Cloudflare's billing month starts on [the account's own day](https://developers.cloudflare.com/billing/understand/how-billing-works/#billing-cycles), so a count that started again on the 1st could let nearly two months' worth into one bill. Any billing month fits in 31 days.
- **Each account: 0.5 GB a UTC day** (`TURN_DAILY_GB`), for all its computers together. The heaviest use seen so far is about 0.14 GB a day.
- **Both limits count both directions**, though Cloudflare says it charges for one. That stays until a day of real use shows it on the bill.
- **Each credential holds back 21 GB of the 900**, from when it's given until 6 minutes after its own end, so for 21 minutes. A revoke doesn't shorten that, since one that Cloudflare confirms may stop nothing. The 21 GB is all that a session can pass on a credential at 100 Mbit/s each way, [about where Cloudflare starts to drop its packets](https://developers.cloudflare.com/realtime/turn/). A session leaves the route a minute before the credential's end, so it uses one for 14 minutes at most, and a credential that is handed on keeps its end. The place is free 7 minutes later, and by then the use has to be counted. A reading can be 150 s old, which leaves 270 s for use to show in the analytics. The longest measured was 3 minutes (below). None of this needs a revoke to work. So at most 42 credentials count at once, 21 when half the month is used, and none past 879 GB. A session that stays on the route takes about one and a half, since its last credential still counts for 7 minutes after it has the next one. So the 42 are about 28 lasting sessions at a time, for all accounts together. The 100 GB up to Cloudflare's 1,000 is for what these numbers leave out, such as a count that is [sampled](https://developers.cloudflare.com/analytics/faq/graphql-api-inconsistent-results/).
- **A credential lasts 15 minutes, not an hour**, since its own end is the one stop that needs nothing of ours to work. A session leaves the route a minute before that, with nothing lost and no stall, and is back on it about 2 s later. In those 2 s of every 14 minutes, a call takes about 25 ms longer.
- **An account has six that work at most, and 12 that count**, for all its computers together. The 12 are a fair share per account.
- **A session that is over leaves its credential to the computer's next one.** When a computer asks for one, it gets the last one whose session is over, if that has 8 minutes or more left, and otherwise a new one. The others whose sessions are over, with less than that left, are revoked first. A credential that is handed on keeps its own end and counts once, so the totals below stay the same. It goes only to the same account's same computer, and none is handed on past a limit. 8 minutes, because a route that lasts under five makes `plxd` wait before the next. The meter stores a credential's password while it can be handed on, and removes it at the next write after that. The schedule makes one every minute, and without it the meter's own alarm does after 150 s, so a password is stored for less than 10 minutes. When a limit ends the credential, the password goes at once. A password works for 15 minutes at most and decrypts nothing.
- **So connections that drop often keep the route.** Two sessions, or three, that drop together every minute are never refused one, and six are refused 22% of the time, where it was 90%. Before, an account with two had used its 12 after six minutes, and its sessions then stayed on the WebSocket for up to 33. One case is left: when a connection dies without a word, the relay can take up to 90 s to see it close, and until then its credential isn't free. If that happens every minute, one session still always gets one, but of two sessions' requests 13% are refused, and of three sessions' 42%. It was 70% and 80%. And when several sessions on one computer drop and only one comes back, the others' credentials still count among the account's six, so another computer on the account can be refused for up to 15 minutes.
- **There's no limit on credentials a day.** The first version had one of 300 for each account. A session that stays on the route all day takes 103, so with three of them the account would lose the route until the next day. That limit was there to bound how many sessions run, and the 12 that count now do that: at most 12 in any 21 minutes, about 820 a day, where six lasting sessions take 618. What an account may use is its 0.5 GB, however many credentials it had. 820 a day would cost about 8 cents a month.
- **At a limit, the relay gives out no more and [revokes](https://developers.cloudflare.com/realtime/turn/generate-credentials/#revoke-credentials) the ones in use.** Those sessions go back to the WebSocket when Cloudflare stops their packets, as they do when the route dies, after about 5 s and with no error shown. `plxd` asks again by itself, after 30 s and then less often, down to once an hour, so the route comes back the next day, or once enough of the 31 days has passed.
- **When every place is taken, a session stays where it started, on the WebSocket.** It asks for a credential only after 500 ms without a direct path, and carries its messages meanwhile, so the refusal costs it no time and shows no error. Two `plxd` processes on one Mac, with the relay under `wrangler dev`, connected in 29 and 37 ms at the median in two runs of 12 dials with the route full, and in 44 and 46 ms in two with it off. It asks again as after a limit, and gets a place that has come free. Each time it asks takes two requests to Durable Objects, so 100 sessions that are always open and always refused cost about 2 cents a month. A new session asks more often, 8 times in its first hour. So 10,000 users who each start ten sessions of an hour a day, all refused, cost about $7 a month.
- **No count, no route.** With no good reading for 150 s, the relay gives out nothing and revokes every credential. A missing token, an error, a page that may lack rows, or a figure it can't read isn't a good reading. A day's figure never goes down, and a limit that isn't a number above 0 is a limit of 0.
- **It doesn't depend on the schedule.** Cloudflare skipped or delayed Workers' schedules for hours on [October 23](https://www.cloudflarestatus.com/incidents/3ts1mfzs0khz) and [October 26](https://www.cloudflarestatus.com/incidents/97y1vy5nsjrn), 2026. While any credential works, the object also has an alarm of its own for when the last reading gets too old.
- **The relay's owner sees it** in a `turn_usage` log line every minute ([relay/README.md](../../relay/README.md#limits)).
- **The meter keeps how full each of the last 31 days was**: the most places taken at once, how many requests found none, and the GB. Production keeps no logs, so a full route would otherwise show only while somebody watches, and a session that is refused shows no error. The numbers are for all accounts together and say nothing about one. They come out under the `turn_usage` line, which only somebody signed in to the Cloudflare account can read. When a day reaches three quarters of the places, the meter emails the relay's owner, once that day. It tries three times at most, since an email that arrived can still answer with an error, and nothing else waits for it: only one alarm runs at a time, and one that waited for an email could hold up the next revoke. It takes no request per session and no alarm of its own. It adds one stored row a minute, one for each of a day's first 100 refusals, and one for every 100 after those.
- **The schedule costs under $0.25 a month** at Cloudflare's list prices, however many people use the route. The time limit on each call to Cloudflare ends with its answer. One that ran on kept the meter loaded 5 s longer after every reading, which is 29,000 of the [400,000 GB-s a month](https://developers.cloudflare.com/durable-objects/platform/pricing/) that Cloudflare includes for the whole account (PLX-2041). A session that is always on the route costs about 1 cent a month, for a credential every 15 minutes.
- **Handing credentials on costs next to nothing.** A new credential writes four rows to the meter's storage, and one that is handed on writes one, so a session that is always on the route writes about 13,000 a month of the 50 million included. It needs no timer, so it doesn't keep the meter loaded.

**How soon Cloudflare stops a connection.** It documents neither, so this was measured on 2026-12-31 against its TURN server, from the same Mac, with 5 small packets a second each way:

| After | Tries | Packets stopped after | Median |
| --- | --- | --- | --- |
| A revoke, answered with a 204 | 28 | 20 to 286 s | 167 s |
| The credential's own end | 16 | 10 to 115 s | 55 s |

A request with a credential that ended by itself was refused within half a second. Cloudflare says it [doesn't charge](https://developers.cloudflare.com/realtime/turn/faq/) for what passes after that. Traffic at full speed wasn't measured.

**How late Cloudflare's count is.** Cloudflare says [30 s](https://developers.cloudflare.com/realtime/turn/faq/). It was measured in production on 2027-01-01, right after the route was turned on:

| Sent | In the count after |
| --- | --- |
| 46 times 1 MB, one every 13 s, with the count read every 5 s | 77 to 165 s. The median was 115 s and the 95th percentile 152 s |
| 8 MB, the latest of four | 151 to 179 s |
| One file of 100 MB | 89 to 149 s |

The file counted as 137.6 MB out and 0.5 MB in. A file goes as base64, which makes it a third larger, and only one way, here from the app to the host.

**The most that the app as it ships can send**, with all 42 credentials in use, every session at 100 Mbit/s each way without a pause, and use that shows after 180 s:

| What fails | What passes | Holds up to |
| --- | --- | --- |
| Nothing, or the schedule | 0 GB past the 900, both ways counted | 102 Mbit/s each way, or use that shows in the analytics after 270 s. How long packets go on after a revoke makes no difference |
| Every revoke, refused or confirmed without effect, so each credential runs out its 15 minutes and 2 more | 536 GB each way, inside the free 1,000 for the one way Cloudflare charges for | 168 Mbit/s each way, or packets that go on for 13 minutes after a credential's end. It passes 900 GB at 169 Mbit/s and 1,000 GB at 187 |

The meter's own code, run against a model of Cloudflare with 5,000 accounts that all want the route, one session each, gave the same. In it, sessions start at any time of day, use shows after 180 s, a revoke takes 20 s, and packets go on for 6 minutes after that:

| Run | Result |
| --- | --- |
| Nothing fails, or the schedule doesn't run | At most 42 credentials at once, and 896 GB counted, 448 of them each way. No more with every session reconnecting each minute, or with 1,000 accounts of six sessions |
| Every revoke refused or without effect | 42 credentials, and 536 GB each way |
| 70 days on end | At most 896 GB in any 31 days, and the route opened again by itself each time |
| One session sending all day, against the 0.5 GB | At most 0.68 GB in a UTC day at 1 Mbit/s each way, 2.27 at 10, and 18.25 at 100, since the count runs behind |
| Every session at the heaviest use seen, 0.14 GB a day | The 42 places are what runs out, not the month: full all the time, they carry about 110 GB in 31 days |

The first row doesn't depend on `TURN_DAILY_GB`. At 900, which is no daily limit, the count reached 896 GB too. With the 15 GB for each credential from before PLX-2080, it reached 1,211 GB.

With credentials of an hour and 6 GB held back for each, as first planned, the second row was 150 credentials and about 6,750 GB each way, or $290.

**Not known yet:**

- Whether the count is ever later than that, since it was measured within one hour. Figures that are old but look new keep the route open. The 100 GB left over covers a delay of 6 hours at up to 37 Mbit/s for all accounts together.
- Which direction is on the bill. If it were both, the worst case above would be 1,071 GB, about $4.

[relay/README.md](../../relay/README.md#checks-on-real-use) has the steps to check both, and says which results mean turning the route off.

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

Both computers need a `plxd` with this change for either UDP route. With an older one at one end, the session stays on the WebSocket, including between two that connected directly before, until both are updated. A relay without this change, or with the route turned off, gives no credential, and a session with no direct path stays on the WebSocket.

## Considered

- **Making the WebSocket route faster.** 0091 has the steps already cut from it. Each message still goes through a Durable Object, which runs in one place.
- **A Cloudflare Tunnel to the host**, as T3 Code uses (PLX-1940). It took 48.8 ms at the median in a test, but `plxd` sees what comes through it as a local client, which drops the guest limits and the relay's pairing rules. The UDP relay keeps every check a direct session has.
- **A TURN server of our own.** It would be one place in the world and one more server to run, and the packets would cross more of the open internet.
- **Both ends signing in to TURN.** Each packet would cross two allocations, the client would need a credential too, and what goes to the app would be charged.
- **TURN over TCP or TLS**, for networks that block UDP. It would run QUIC's resending on top of TCP's, and those networks have the WebSocket.
- **A list of the accounts that get it**, as this record first had. Somebody would have to add each new user, and each change drops every connection to the relay. The limits keep the cost down however many accounts there are, so a list would only choose who gets the places.
- **Counting the bytes ourselves.** They never pass through the relay, and what `plxd` reports is only its own word.
- **Reading Cloudflare's count for each request.** It adds a call to every session, and Cloudflare allows [300 of them in 5 minutes](https://developers.cloudflare.com/analytics/graphql-api/limits/).
- **Another way to show how full it is** (PLX-2052). A page on the relay takes one more secret and is one more public address to protect. [Workers Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/) takes a token and an SQL query to read, and a [monitor](https://developers.cloudflare.com/notifications/monitors) made by hand in the dashboard to send an email.
- **Short credentials alone, with nothing revoked.** Each would have to hold back its whole life both ways, 26 GB in place of 21.

## Consequences

- On a network that blocks UDP on both 3478 and 443, a session stays on the WebSocket. The client also needs UDP out to any port, since Cloudflare picks the port the host is reached at.
- When the direct path dies and the UDP relay is up, the session moves to it 2.5 s after the last answer. QUIC then sends again on its own schedule, so a call in flight waited 1.6 to 4.8 s in all in 35 runs on a test network with 5 to 60 ms each way.
- A UDP route that dies with no other stalls the session for about 5 s. The router's slowest answer above took 1.3 s, so a much shorter wait would give up on routes that work.
- The relay's daily limit of 2 GiB doesn't count what goes over either UDP route. The UDP relay has its own, above. The part of a day that localhost sites may use (0117) does count the UDP relay, and leaves out only the direct path.
- With more than about 28 lasting sessions that have no direct path, the others stay on the WebSocket until a place comes free. The relay's owner gets an email before that is regular.
- Turning the route on or off deploys the Worker, which drops every connection to the relay, so it takes effect at once, on running sessions too.
