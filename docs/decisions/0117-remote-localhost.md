# 0117: Another computer's localhost sites open here

- Status: accepted; replaces the private preview of PLX-1800 (#1350), which never merged
- Date: 2026-12-27
- Issue: PLX-1993

## Context

An agent on another computer starts a dev server and says it runs at `http://localhost:5173`. In the desktop app's browser panel here, that address meant this computer, so the page couldn't open.

#1350 showed such a site with scripts off, for one device and 15 minutes at a time, after a grant. A device with full access can already open a terminal on that computer and reach any of its ports. Forwarding a port gives it nothing new, so there's nothing to grant, and a dev server's page needs its scripts and WebSocket.

A dev server also expects its page to be on `localhost`. Cookies, CORS, hot reload, sign-in redirects, and absolute links depend on it.

## Decision

### `plxd` carries connections to its own loopback ports

- **`port/open` takes a port and nothing else.** `plxd` connects to `127.0.0.1`, then `::1`. There's no address to check and no name to resolve, so its network can't be reached. It refuses ports below 1024, and those its own listeners hold, which it keeps a list of.
- **Only a full-access device may ask.** Read-only devices, guests, and read-only browsers are refused every `port/*` method and notification by the same rule that refuses them a terminal. A hosted browser approved with full control may ask, since it can run a terminal there already, though its pages have no way to show a site yet.
- **Each connection has a window.** Bytes go both ways as `port/data` in base64, and each side sends at most 256 KiB past what the other acknowledged with `port/ack`. `port/end` closes one direction and `port/close` both. A stalled connection fills only its own window. A client has at most 256 connections open, past which `plxd` answers `localhostSitesFull` and the panel says so. Each side ends a connection whose other side breaks these rules.
- **A forward ends with its access.** `plxd` closes a device's connections when it's removed or made read-only, and a forward lives inside one. Turning the switch off ends the open ones too.
- **`port/list` finds a thread's servers**: programs that listen on loopback, or on every address, and whose working folder is in the thread's. That covers a server started by an agent, a terminal, or an Action. `plxd` looks only when asked, and the app asks every 3 seconds while a new browser tab shows the list.
- **`localhostSites` is the switch**, "Let your devices open this computer's localhost sites", in Settings › Sharing & access. It's on by default, and each computer has its own. `plxd` lists `localhostSites` in its capabilities, and the app says to update a computer that doesn't.

### The app uses a second connection

Port traffic goes over a connection of its own to the same computer, by the same routes, with the same pinning and encryption. When the first one moves to a better route, the next sites open there too. It has its own queue in `plxd`, so a large download doesn't hold up chat or approvals. It opens with the first site and closes after 60 seconds with none open.

Over Parallax Connect it takes one of the computer's 16 streams, however many connections the page opens. Base64 adds a third to the traffic, which counts toward the 2 GiB a day there.

Past those 2 GiB, Connect stops chat and approvals too, and it counts a small message as 16 KiB. So `plxd` lets sites use at most 1 GiB of a UTC day through Connect, for all devices together, and counts each message as Connect does. After that it ends their connections and refuses new ones as `localhostSitesLimit`. The panel says when they open again, and the app doesn't ask again until then, unless it connects anew. The count starts over when `plxd` restarts. Direct routes have no limit, and neither does a session from Connect while it's on a direct path (0091). One on the UDP relay (0118) has the limit.

Every message counts, whatever its answer. The app refuses ports below 1024 without asking `plxd`. When one port doesn't open within a second of another, the page is told a second later, so one that keeps asking slows down.

### The panel's pages stay on `localhost`

Each computer's sites get a browser session of their own in the app, whose only way out is an HTTP proxy that the app runs on `127.0.0.1`. The proxy takes loopback addresses to that computer, and `0.0.0.0` and `[::]`, which a server on every address may print as its own. So the page is at `http://localhost:5173`, whatever runs on that port here, and two computers' `localhost:3000` share no cookies or storage. The proxy asks for a random password that only the app has, so no other program or page on this computer can use it.

Everything else a site loads, such as fonts from the web, goes through the proxy too, to public addresses alone. The proxy resolves each name itself, refuses it when any of its addresses is this computer's or on a local network, and connects only to the addresses it checked. These are the rules of the agents' browser (`daemon/src/public_proxy.rs`).

The proxy keeps a connection for 4 seconds, for the next request to the same host and port, as browsers do. Opening one costs a trip to the other computer: a page of 300 small files took 2.2 s on kept connections and 4.4 s on one per request, with a simulated 40 ms there and back. When a site says something between two requests, its connection isn't used again, and neither is one that carried a request's body. What a site says while the next request is on its way can't be told from that request's answer, in a browser either.

In a thread on another computer, a web page's link or redirect to localhost, such as after a sign-in, opens from that computer too. The app's main process refuses the navigation before anything is sent, and the tab then opens the address in the session above.

A site opens only in the panel, whose session is kept apart from this computer's own sites. Opening one in the default browser is PLX-2010.

## What remains

- **The other computer's sites see a request from their own loopback.** A server that trusts everything on localhost trusts the user's full-access devices too.

## Considered

- **One Connect stream per browser connection.** A page opens dozens, and an account has 16 streams per computer.
- **Port traffic on the first connection.** Windows keep it fair, but a full queue of site data would still sit in front of chat.
- **A plain local port for the panel.** Any program here could use it, its number would often differ from the site's, and two computers' sites would share cookies.
- **Raw bytes instead of base64.** `plxd dial`, `plxd attach`, and SSH all carry lines of JSON, and raw frames would need a change in each. It's the next step if the extra third matters.
- **Reading addresses out of a terminal's output.** It misses servers that print none and keeps ones that stopped.

## Consequences

- A thread on another computer lists and opens its dev servers, with scripts, WebSockets, hot reload, and uploads.
- Localhost pages from another computer aren't signed in to the panel's other sites and run no browser extensions. Going from a web page to a localhost one swaps the session, so the tab's history starts again there.
- A site's page can't load anything from this computer's local networks or tailnet, such as an API at `192.168.1.20`.
- The bytes pass through the app's main process.
- The phone and the web client don't open localhost sites.
