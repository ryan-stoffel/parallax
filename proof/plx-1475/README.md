# PLX-1475 host-only experiment

Start pin: `98c78ca4e5a735c22c12c24148e6eed126fd88c4` (cap fix #1200).
Historical #1199 and the earlier client-carrier proposal are not included.
See TRANSITIONS.md for state transitions and unsupported invariants.

Production uses its existing entry point, bindings and native features. Only
`relay/proof.toml` imports ProofHost. `host-routing-proof` refuses release builds.
The subclass delegates admission, durable pending reservations, common capacity,
publication, teardown and delta accounting to HostRelay. A legacy spare stays in
that same ledger. Client opens allocate a new outer TCP/TLS/WS and pinned inner
TLS/DPoP WS. The host alone retains a data socket. Native logical sockets feed
stream(), including registration in Relay.streams before the loopback connect,
unchanged authenticated listener and final-byte pipe/Holding cleanup.

Removed candidate dependency: the separate StreamRelay arm/client-fetch/host-join
object boundary. Remaining candidate dependency: host control OPEN -> data JOIN
-> both ends READY for each fresh client. This may cost more than a ready legacy
spare. The experiment does not assert an RTT reduction or production speedup.

## Run

On a disposable Linux checkout with normal PR dependencies/build cache:

```
cd relay
node --test scripts/delay-duplex.test.mjs scripts/host-proof-check.test.mjs
pnpm exec tsc -p proof/tsconfig.json
pnpm exec vitest run --config proof/vitest.config.ts
node scripts/host-proof.mjs
```

`host-proof.mjs` runs 0, 20 and 50 ms at the same time, each on two hosts (PLX-1886). Name
delays to run only those, as in `node scripts/host-proof.mjs 20`. It compiles first, and
`node scripts/host-proof.mjs build` does only that.

Each host is a relay, a delay proxy and a plxd of its own, with its own HOME, port, certificate
and host id, so the six share only the runner. Their data is in memory, in `/dev/shm`, because on
a runner with a slow disk they held up each other's clients. Each runs every gate, and half of its
delay's clients. The run fails, and its last lines say which host and which gate or client, unless
every host passed every gate in order and every client of every delay made its 50 calls on one of
them. Hosts that leaked come first in those lines, since a leak can be why a client failed. A host
that ended without a panic gets the signal that killed it, why its relay didn't start, or its last
line of output. One that was killed or stopped also gets its opens and dials so far (PLX-1912).

The runner removes inherited credentials/proxy configuration but keeps cargo's
build settings, so it reuses what the job already built. It uses a temporary
HOME/XDG/data, puts a failing tailscale first in PATH, and invokes the existing
fake-RSA/JWKS e2e harness with local-only Wrangler. A separate ephemeral CA
(CA:TRUE, certificate-signing usage) signs the localhost/IP-SAN server leaf
(CA:FALSE, digitalSignature/keyEncipherment, serverAuth EKU). Only the CA goes
in the isolated SSL_CERT_FILE; the HTTPS server serves the leaf. Before native
registration, the actual fixture checks CA/end-entity roles and runs OpenSSL
strict chain/server-purpose verification for both localhost and 127.0.0.1 using
only this CA. These preflights do not replace acceptance by rustls in Linux CI.
Ordered raw TCP directional delivery adds 0/20/50 ms to each leg. Both routes use the same listener, host, handler and payload. No remote
Wrangler, real identity, real daemon, tailnet or secret is needed.

On each PR that changes Rust, CI runs every delay in one `host-proof` job (PLX-1886). The relay
gates run there first, before the native proof. The actual delay
helper is covered at 0/20/50 ms with each side half-closing first. Ordered Transform
pipelines finish pending writes before forwarding EOF; both sockets allow half-close.

Each counted sample launches the already-built test executable as a fresh child
process. The host stays resident. The child opens a fresh outer TCP/TLS/WS and
inner pinned TLS/authenticated WS, then initializes, receives an actual replay
event and runs 50 identical health RPCs. AB/BA alternates over 30 pairs per delay, of
which each of its two hosts runs 15.
The parent clock begins before spawn and records launch-to-ready, initialize and
replay markers received over stdout, including process-launch and IPC overhead.
Each sample includes a child PID and child-measured network-connect duration.
No helper, client process, TLS configuration or client socket is shared between
counted samples. Admission pacing is outside intent and preserves real limits:
Limiter::allow uses a 60-second fixed window with 30 host opens/minute, for each host apart.
A host makes at most 20 opens in any 60 seconds, its correctness gates' among them, and the
21st waits (PLX-1886). Before each client, the proof asks the relay how many it counted, so a
second open by the same client takes up room too. The spares plxd keeps ready for legacy
clients count against a limit of their own, also 30 a minute. The proof fails if the relay
refused anything. A host's clients start at the earliest 15 seconds after its first open, when
the last host is up too.

Counted clients overlap since PLX-1813. Each starts 3 seconds after the one before, or
later when the 60 seconds are full, whether or not that one has finished. So up to four
run at once at 50 ms and two at 20 ms. At 0 ms a client finishes before the next starts.
Until PLX-1813 they ran one at a time, with a 3-second pause before each. Clients that
overlap share the host, the delay proxy and the runner, and candidates also share the one
carrier, so one client can slow another a little. Don't compare numbers from before
PLX-1813 with numbers from after it. Samples print in the order their clients finish, so
match a pair by its `pair` number.

Since PLX-1886 the six hosts share a runner too, and take turns to start a client, half a
second apart. With their data in memory, no timing includes a wait for the disk. That alone
makes a candidate's dial at 50 ms about 40 ms faster, so don't compare candidates' dials from
before PLX-1886 with later ones. Its pull request compares each route's p50 and p95 with ten
runs from before it. The startup timing, one per host, is higher than before, since the hosts
start at the same time.

Before the first counted client and again after the last, the proof reads what the host and
its relay hold for clients: streams, spares, pending opens and joins, tickets, sockets, and
the tasks of plxd's process. Every count must be back where it was, and no stream may be left,
the earlier gates' included. The first reading counts once no stream is left and nothing changed for
a second, so a gate's stream that ends late isn't in it. If one is still there after 10 seconds, the
host fails (PLX-1912). PLX-1605 left streams in plxd's carrier, which failed a client only
once 16 were stuck, after 22 to 29 candidates on one host. A host now runs 15 candidates, so all
of them would pass with such a leak, and this check is what fails, from the first stream left
behind.

PLX-1605 also had every candidate open a second stream. So the proof compares the opens the
relay counted with the dials it made itself, and fails when there are over a quarter more. When it
passes, its last line has both numbers and names each host with any extra opens (PLX-1912).

Startup records control-online separately from host-start through the first usable
candidate connection in a fresh child. This startup case explicitly includes fake
fixture enrollment/pairing and replay-event seeding; it is not an attribution of
carrier-only setup cost. Native correctness gates (wrong pin, final HTTP body/EOF,
and carrier-only loss/replacement) precede comparative trials. Data-only loss must
close old logical connections, refuse candidate opens while control/legacy routing
remain online, and recover through a new authenticated connection. Replacement
timing includes token issuance, observed carrier readiness and child launch to ready.
The check of what is still held and live-session revoke/redial assertions follow the trials. Existing published
benchmark markers are unchanged. No T3 or production comparison is claimed.

The job retains source SHA256, exact merge HEAD, native binary SHA256, the authority JSON and
unedited native stdout/stderr in its artifact, host-routing-proof: native.log as the step
printed it, and native-<delay>ms-host<n>.log for each host. Raw samples
are JSON following `host-proof sample`; failures remain explicit. A panic or
missing artifact means unsupported validation, not pass. Stage values are not
summed, and local/CI delay results do not predict deployed latency.

## Validation status before Linux CI

- Standard relay suite: 74 passed, exit 0. Existing injected-failure tests log
  expected exceptions and the suite logged Network connection lost while exiting 0.
- Candidate real-DO tests: 4 passed, exit 0. Shared cap/final bytes with delayed
  reporting, authority reconnect with live traffic/usage preserved, and peer carrier
  loss/replacement with control online/unchanged proof epoch and stale logical ids.
- Actual delay helper: 6 Node tests passed at 0/20/50 ms with both half-close orders.
- Prior head `3849c7c5df253dffec923c355f8f1fc83e4ba87c` failed Clippy before native
  execution in run `42343135560`. Its in-process client timings were not executed
  and would not satisfy fresh-process sampling. This revision extracts stream
  identity validation without lint suppression. Run `42383198803` on subsequent
  head `4abe9191e3305322c2622027ec256ef5870e264b` passed that lint boundary and
  the other four Rust platforms. Linux passed 13 existing native relay tests and
  6 actual-delay tests, then rejected the proof's first registration with rustls
  `CaUsedAsEndEntity`. No proof samples were produced. The fixture had served its
  CA as the leaf; this focused revision separates them with explicit constraints.
- Corrected fixture: local strict OpenSSL purpose/chain/name preflight and isolated
  TLS smoke inspecting the actual served leaf passed. Node-only TLS smoke on the
  old certificate did not exercise rustls's rejection and was insufficient.
- Production and fixture TypeScript checks, Node syntax, Rust format and diff
  whitespace checks passed.
- Head `dc601f9b6e789e1de984be4b06813e44af3b3f69`, run `42384175655`, Linux job
  `128438007266`, accepted the corrected certificate and reached native 0 ms trials.
  It printed all 30 pairs, then failed the post-trial local admin send with BrokenPipe.
  These are partial experiment records, not an accepted complete proof. The 20/50 ms
  runs and completion of all lifecycle gates remain pending new-head CI.
- No security parity or adoption recommendation. No production gain established.

Beyond the implemented slice, unproved invariants include DPoP replay/approval
races, owner change during OPEN/report, duplicate report/commit-ack loss, durable
crash debt, quota exhaustion/UTC rollover, pending expiry races, hibernation and
restart reconciliation, slow-reader/control-flood bounds and fairness, proxy
coverage and total resident memory. The carrier is a serial feasibility adapter
with shared head-of-line blocking, not a deployable transport.

## Reconnect accounting provenance

The interrupted review probe hit send-after-close before reaching accounting, so
it did not establish accounting loss. After guarding token sends, an isolated
negative run retained the old candidate close(report=false) callback: two forwarded
frames left no saved traffic after authority reconnect, versus 32,768 bytes expected.
The candidate callback now reports its buffered count through HostRelay.report
before discarding the local slot. A passing reconnect test reads saved usage before
unregister, then proves a fresh generation adds exactly its own two frames. This is
a bounded fixture correction. Legacy StreamRelay.close and inherited delta-report
retry/ack-loss semantics are unchanged and are not claimed safe under new failures.

## Post-trial admin channel

The admin is a local Unix protocol connection, separate from the remote app under
test. Config::new defaults to a 90-second input-idle timeout; connection::read closes
that connection when no frame arrives. Client has no heartbeat. Before the failed
RemoteSessions send, the original two 35-second waits and 60 three-second gaps
alone kept it unused for at least 250 seconds. The last child still completed its
remote RPCs, consistent with a live daemon and expired admin channel. This source
trace explains the cached BrokenPipe; it is not a new local native reproduction.

The revised proof checks the stale channel's EOF, reconnects local administration,
initializes the actual remote app, and requires health before session lookup and
revocation. It still requires that same remote app to close and fresh redial to be
refused. Phase logs and backtraces distinguish daemon reachability from admin idle
closure and remote revocation failures. New-head CI must confirm the full sequence.
