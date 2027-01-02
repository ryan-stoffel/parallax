//! Parallax Relay's plxd side (PLX-652, decision 0068).
//!
//! While the host's `relay` setting is on, plxd keeps one WebSocket open to the relay ([`run`]),
//! opened with the time signed by its host key. Then:
//!
//! - While `remote` is on too, for each client the relay announces, plxd opens a WebSocket for
//!   that client's stream and joins it to a loopback connection to its own remote listener. The
//!   client's TLS ends in plxd, at the certificate it pinned (0065, 0091), so the relay carries
//!   only ciphertext. plxd also keeps one spare stream open (0091): the relay joins the next client
//!   to it without asking plxd first, and plxd asks for another once it's taken. A stream the
//!   relay marks as the hosted browser client's or a guest's ([`Mark`], 0108) is joined only while
//!   `hostedClient` is on, a guest's only for a live link, and the listener serves it less. plxd
//!   sends the relay its live guest links (`guests`) whenever they change, and on connecting when
//!   it has any.
//! - It answers the webhooks the relay forwards, held ones included, with the same check as
//!   `/api/hooks` ([`crate::schedules::hook`]), keyed by the relay's delivery id so a redelivery
//!   fires once.
//! - It tells the relay when a run needs the user, finishes, or fails, for push, with the thread's
//!   title and the start of its reply sealed with a key only the user's phones get ([`seal`], 0100).
//! - It tells the account's other online hosts when a device or a computer is removed here, in a
//!   statement signed by its host key, and takes theirs
//!   ([`crate::server::remote::access::receive_statement`], 0091, 0115). In the same way it says
//!   what it has removed and asks them for theirs, before anything new joins (0116, [`reports`]).
//!
//! It reconnects with jittered exponential backoff, and at once after a wake or a change of network
//! ([`Link`]). Clients' streams each have their own socket, so they stay open through a reconnect
//! (PLX-1419): plxd lists the ones it holds when it reconnects, and the relay closes the rest. It
//! pings every socket, which the relay answers without waking, to notice a silently dead link and
//! to keep Cloudflare's idle timer from closing it.
//!
//! A client reaches a host over a `relay:<hostId>` route: [`open_stream`] is the byte stream its
//! TLS runs over, opened with the Clerk session [`sign_in`] keeps in its `Authorization` header.
//!
//! Every connection honors `HTTPS_PROXY` ([`proxy`]). The relay's TLS also trusts the OS's root
//! certificates, so it works through a TLS-inspecting proxy, which then sees what the relay does
//! and no more: clients' streams are still TLS to a pinned certificate. Clerk's doesn't ([`Roots`]).
//!
//! [`check`] opens such a stream back to this host, to prove the whole path works (PLX-1356).
//!
//! plxd itself reaches another of its user's hosts with no token: [`peer_hosts`] and
//! [`peer_stream`] prove it with the time and route signed by its host key (0101).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, SystemTime};

use futures_util::{SinkExt as _, StreamExt as _};
use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    AgentOutcome, AgentOutputItem, AgentStatus, ErrorData, ErrorKind, ParallaxEvent, RelayHost,
    RelayHostsResult, RelaySignResult, RelayStatus, RunId,
};
use rustls::pki_types::ServerName;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _, DuplexStream};
use tokio::net::{TcpSocket, TcpStream};
use tokio::sync::{Notify, mpsc, oneshot, watch};
use tokio::time::{self, Instant, MissedTickBehavior};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::{self, Message};
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};

pub(crate) mod check;
#[cfg(feature = "host-routing-proof")]
mod host_proof;
pub(crate) mod moving;
mod proxy;
pub(crate) mod reports;
#[cfg(all(feature = "host-routing-proof", not(debug_assertions)))]
compile_error!("host-routing-proof is for disposable debug builds only");
mod seal;
pub(crate) mod turn;
pub mod warm;

use self::proxy::Proxy;
use self::reports::{Reports, Turn};
use crate::attempt::{Reason, Stage};
use crate::event_log::{Entry, EventLog};
use crate::remote::{self, DpopKey, Error};
use crate::server::Daemon;
use crate::store::store_error;

/// Where the relay is unless `PLXD_RELAY_URL` says otherwise.
pub const DEFAULT_URL: &str = "https://relay.parallax.codes";

/// The most plxd corrects its clock by from the relay's: a day, in milliseconds.
const MAX_CLOCK_OFFSET_MS: i64 = 24 * 60 * 60 * 1000;

/// How often plxd pings the relay over its control socket, with the text the relay's object answers
/// without waking. Unanswered until the next one ends the connection, so a silent link is noticed
/// within two of these, 8 s. With the reconnect after it, that's inside the 10 s a client's dial
/// waits for a stream the relay asked plxd to join over the dead link (PLX-1547). A false alarm
/// costs only a reconnect. Each ping is a twentieth of a billed Durable Object request: 1,080 a day
/// per host. The relay lists a computer as online only while these arrive (PLX-1943).
const PING: Duration = Duration::from_secs(4);
/// How often a host or direct-capable client sends a protocol ping, which Cloudflare's runtime
/// answers without waking the stream's object or charging for it. Slower than [`PING`], since ending
/// a working stream is what a client would see, and its answer can queue behind a transfer.
const STREAM_PING: Duration = Duration::from_secs(30);
/// How long a stream has to answer a ping once the link is in doubt: after a wake, a change of
/// network, or a failed control connection.
const STREAM_CHECK: Duration = Duration::from_secs(10);
/// The longest one stream frame may take to send before the link counts as dead. A ping can't tell
/// while a send is stuck, since the socket's writes go in order.
const STREAM_SEND: Duration = Duration::from_mins(1);
/// How often [`Link`] looks for a wake or a change of network. Each look stays on this computer.
const LINK_CHECK: Duration = Duration::from_secs(5);
/// How far ahead of or behind [`LINK_CHECK`] after the last look the wall clock must be to count as
/// a jump.
const LINK_JUMP: Duration = Duration::from_secs(20);
/// How long a run must stay finished or failed before its push goes (PLX-1337): an agent that
/// goes again within it wasn't done. The phone holds its own notification as long (`HOLD_MS`).
const HOLD: Duration = Duration::from_secs(30);

/// The first wait before reconnecting, doubled after each failure up to [`longest_wait`].
const FIRST_BACKOFF: Duration = Duration::from_secs(1);
/// The longest wait when trying sooner wouldn't help: the relay doesn't know this host, or another
/// plxd with its key keeps taking its place.
const MAX_BACKOFF: Duration = Duration::from_mins(5);
/// The longest wait when the relay can't be reached or the link died. The network can come back
/// with the same address, which [`Link`] can't see, and until plxd tries again no other device can
/// reach this computer through the relay (PLX-1941).
const MAX_OFFLINE_BACKOFF: Duration = Duration::from_secs(30);
/// How long plxd asks nothing of a relay that says Parallax Connect is paused ([`Error::Paused`]), a
/// random half to all of it. A pause can last weeks, and every computer waits for the same moment:
/// this has them all back within 10 minutes of it, spread over at least 5. Settings > Connections
/// asks at once whatever this says.
const PAUSED_WAIT: Duration = Duration::from_mins(10);
/// The relay's code for that.
const PAUSED: &str = "paused";

/// A connection that lasted this long, past two pings, starts the backoff over, so a link that
/// worked and then dropped is back within about 1 s, while a client may be waiting (PLX-1547). One
/// that keeps dying sooner, such as two plxds with one key replacing each other, still backs off.
const STEADY: Duration = Duration::from_secs(10);

/// What plxd's ES256 signature opening its control socket covers, with the time in milliseconds,
/// as relay/src/host.ts has it.
fn host_message(host_id: &str, at: i64) -> String {
    format!("parallax-relay-host\n{host_id}\n{at}")
}

/// The header plxd's proof goes in when it opens its control socket.
const PROOF_HEADER: &str = "x-parallax-host-proof";

/// The header the relay's time comes back in when it refuses a proof for its time.
const TIME_HEADER: &str = "x-parallax-relay-time";

/// The header plxd lists the streams it still holds in when it opens its control socket, as
/// relay/src/host.ts has it. A relay from before PLX-1419 ignores it and closes them all.
const STREAMS_HEADER: &str = "x-parallax-host-streams";

/// What plxd signs to register under the user of a Clerk token with SHA-256 `token_hash`.
fn register_message(host_id: &str, token_hash: &str) -> String {
    format!("parallax-relay-register\n{host_id}\n{token_hash}")
}

/// The relay's URL: `PLXD_RELAY_URL`, else [`DEFAULT_URL`].
#[must_use]
pub fn url() -> String {
    std::env::var("PLXD_RELAY_URL")
        .ok()
        .filter(|url| !url.is_empty())
        .unwrap_or_else(|| DEFAULT_URL.to_owned())
}

/// What a byte stream to or through the relay is.
pub trait Io: AsyncRead + AsyncWrite + Unpin + Send + std::fmt::Debug {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + std::fmt::Debug> Io for T {}

/// A connection to the relay, or to a host through it.
pub type Stream = Box<dyn Io>;

/// The relay and Clerk session a client's `relay:` routes use.
static CLIENT: OnceLock<(String, String)> = OnceLock::new();

/// Keeps the relay at `url` and the Clerk session `token` for this process's `relay:` routes.
/// `plxd dial` takes them from `PLXD_RELAY_URL` and `PLXD_RELAY_TOKEN`. Only the first call counts.
pub fn sign_in(url: String, token: String) {
    let _ = CLIENT.set((url, token));
}

/// The relay and Clerk session for this task's `relay:` routes: its dial's, inside a plxd that
/// dials for `plxd dial` (PLX-1585), or else this process's.
fn client() -> Option<(String, String)> {
    match crate::local_dial::current() {
        Some(scope) => scope.relay(),
        None => CLIENT.get().cloned(),
    }
}

/// A direct UDP path must not bypass the proxy selected for this relay connection.
pub(crate) fn unproxied(url: &str) -> bool {
    Base::parse(url).is_ok_and(|base| matches!(base.proxy(), Ok(None)))
}

/// The relay's scheme, host, and port.
struct Base {
    tls: bool,
    host: String,
    port: u16,
}

impl Base {
    /// `https://host[:port]`, or `http://` to this computer only, for `wrangler dev`.
    fn parse(url: &str) -> io::Result<Self> {
        let bad = |why: &str| io::Error::new(io::ErrorKind::InvalidInput, format!("{url}: {why}"));
        let (tls, rest) = if let Some(rest) = url.strip_prefix("https://") {
            (true, rest)
        } else if let Some(rest) = url.strip_prefix("http://") {
            (false, rest)
        } else {
            return Err(bad("not an http(s) URL"));
        };
        let authority = rest.split('/').next().unwrap_or_default();
        let (host, port) = match authority.rsplit_once(':') {
            Some((host, port)) => (host, port.parse().map_err(|_| bad("a bad port"))?),
            None => (authority, default_port(tls)),
        };
        if !tls && !local_host(host) {
            return Err(bad("plain HTTP reaches only this computer"));
        }
        Ok(Self {
            tls,
            host: host.to_owned(),
            port,
        })
    }

    fn authority(&self) -> String {
        if self.port == default_port(self.tls) {
            self.host.clone()
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }

    /// A connection to this host: through `HTTPS_PROXY` unless `NO_PROXY` names it or it's this
    /// computer, with TLS checked against `roots`, or plain to loopback.
    async fn connect(&self, roots: Roots) -> io::Result<Stream> {
        crate::connect_timing::mark("outer_connect_start");
        let tcp = self.tcp().await?;
        crate::connect_timing::mark("outer_tcp_proxy_ready");
        if !self.tls {
            return Ok(Box::new(tcp));
        }
        let name = ServerName::try_from(self.host.clone()).map_err(io::Error::other)?;
        // Mozilla's roots first, unless this process already needed the OS's: reading the OS's
        // store took 69 ms of each `plxd dial` on macOS (PLX-1462).
        let with_os = matches!(roots, Roots::WithOs);
        let read = OS_ROOTS.get().cloned().filter(|_| with_os);
        let retry = with_os && read.is_none();
        let config = match read {
            Some(config) => config,
            None => tls_config(mozilla_roots())?,
        };
        let connector = tokio_rustls::TlsConnector::from(config);
        match connector.connect(name.clone(), tcp).await {
            // A certificate Mozilla's roots refuse for any reason, such as a TLS-inspecting
            // proxy's, gets what it got before: the same full check against both sets of roots.
            Err(error) if retry && refused_certificate(&error) => {
                let connector = tokio_rustls::TlsConnector::from(relay_tls().await?);
                Ok(Box::new(connector.connect(name, self.tcp().await?).await?))
            }
            tls => Ok(Box::new(tls?)),
        }
    }

    fn proxy(&self) -> io::Result<Option<Proxy>> {
        if local_host(&self.host) {
            Ok(None)
        } else {
            Proxy::from_env(&self.host, self.port)
        }
    }

    /// A TCP connection to this host, through `HTTPS_PROXY` unless `NO_PROXY` names it or it's
    /// this computer.
    async fn tcp(&self) -> io::Result<TcpStream> {
        let tcp = match self.proxy()? {
            Some(proxy) => proxy.tunnel(&self.host, self.port).await?,
            None => TcpStream::connect(resolve(&self.host, self.port).await?.as_slice()).await?,
        };
        let _ = tcp.set_nodelay(true);
        Ok(tcp)
    }
}

/// The addresses of `host`, or an error that says what to check when this computer can't look it
/// up: the OS's own says nothing a person can act on (PLX-1604).
async fn resolve(host: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
    match tokio::net::lookup_host((host, port)).await {
        Ok(addresses) => Ok(addresses.collect()),
        Err(_) => Err(io::Error::new(
            io::ErrorKind::NotFound,
            format!(
                "this computer couldn't look up {host}; check its internet connection and any VPN or DNS filter"
            ),
        )),
    }
}

/// Whether a TLS handshake failed on the server's certificate, rather than on the network.
fn refused_certificate(error: &io::Error) -> bool {
    let rustls = error
        .get_ref()
        .and_then(|inner| inner.downcast_ref::<rustls::Error>());
    matches!(rustls, Some(rustls::Error::InvalidCertificate(_)))
}

/// Which root certificates a connection's TLS is checked against (0091).
#[derive(Clone, Copy, Debug)]
enum Roots {
    /// Mozilla's alone, for Clerk's keys: a proxy's certificate must not vouch for what checks
    /// sign-ins.
    Mozilla,
    /// Mozilla's and the OS's, for the relay: a TLS-inspecting proxy's certificate may vouch for
    /// the outer connection, since what matters inside it is TLS to a pinned certificate.
    WithOs,
}

fn mozilla_roots() -> rustls::RootCertStore {
    rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    }
}

fn tls_config(roots: rustls::RootCertStore) -> io::Result<Arc<rustls::ClientConfig>> {
    let config = rustls::ClientConfig::builder_with_provider(remote::provider())
        .with_safe_default_protocol_versions()
        .map_err(io::Error::other)?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Arc::new(config))
}

/// [`relay_tls`]'s config, once a connection needed the OS's roots.
static OS_ROOTS: tokio::sync::OnceCell<Arc<rustls::ClientConfig>> =
    tokio::sync::OnceCell::const_new();

/// The config for [`Roots::WithOs`] when Mozilla's roots alone refused the relay: the OS's roots
/// beside them, read once, so reconnects don't wait on the store again. A root added later counts
/// once plxd restarts. `SSL_CERT_FILE` and `SSL_CERT_DIR` replace the OS's store when set. A store
/// that can't be read leaves Mozilla's roots.
async fn relay_tls() -> io::Result<Arc<rustls::ClientConfig>> {
    let config = OS_ROOTS.get_or_try_init(|| async {
        let os = tokio::task::spawn_blocking(rustls_native_certs::load_native_certs)
            .await
            .map_err(io::Error::other)?;
        for error in &os.errors {
            warn!(%error, "could not read some of this computer's root certificates");
        }
        let mut roots = mozilla_roots();
        let (added, ignored) = roots.add_parsable_certificates(os.certs);
        info!(
            added,
            ignored, "read this computer's root certificates for the relay"
        );
        tls_config(roots)
    });
    config.await.cloned()
}

/// Whether `host` names this computer, which no proxy stands in front of.
fn local_host(host: &str) -> bool {
    host == "localhost" || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// HTTPS's port, or HTTP's.
fn default_port(tls: bool) -> u16 {
    if tls { 443 } else { 80 }
}

/// What a relay call signed in with the user's Clerk session answers when the relay refuses it.
const SIGN_IN_REFUSED: &str = "The relay didn't accept this sign-in.";

/// The header a plxd's proof of itself comes in on another plxd's routes (0101).
const PEER_HEADER: &str = "x-parallax-peer";

/// The header with this host's id on a `GET /v1/hosts` for its app: the relay then says on the control
/// socket when that list changes (PLX-2016).
const WATCH_HEADER: &str = "x-parallax-watch";

/// What plxd signs, with the time in milliseconds, to use `route` as itself: `hosts`, or
/// `connect/<target host id>`.
fn peer_message(host_id: &str, route: &str, at: i64) -> String {
    format!("parallax-relay-peer\n{host_id}\n{route}\n{at}")
}

/// This computer's proof for `route`, by the relay's clock as last measured.
fn peer_proof(key: &DpopKey, relay: &Relay, route: &str) -> String {
    let host_id = key.thumbprint();
    let at = now_ms() + relay.clock_offset.load(Ordering::Relaxed);
    let signature = key.sign(peer_message(&host_id, route, at).as_bytes());
    format!("{host_id}.{at}.{}", remote::base64url(&signature))
}

/// Why plxd couldn't reach another of its user's hosts through the relay (0101).
#[derive(Debug)]
pub enum PeerError {
    /// The computer isn't connected to the relay now.
    Offline,
    /// The relay knows no such computer of this user's, so it left the account.
    NotOnAccount,
    /// The relay refused this computer's proof, which a relay from before 0101 does.
    ProofRefused,
    /// The relay's limits, for now.
    Limited,
    /// Anything else, in words.
    Failed(String),
}

impl std::fmt::Display for PeerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Offline => write!(f, "it's offline"),
            Self::NotOnAccount => write!(f, "it's no longer on this account"),
            Self::ProofRefused => write!(
                f,
                "the relay refused this computer's proof, so this computer isn't registered, or \
                 the relay needs updating"
            ),
            Self::Limited => write!(f, "the relay's limits say to try again in a minute"),
            Self::Failed(why) => write!(f, "{why}"),
        }
    }
}

/// `relay`'s measure of the relay's clock from `relay_ms`, its refusal of a proof for its time:
/// the offset to sign with, kept for later proofs. A clock off by more than a day isn't a drift to
/// correct for, and keeps the sums from overflowing.
fn adopt_clock(relay: &Relay, relay_ms: i64) -> Result<i64, Error> {
    let Some(offset) = relay_ms
        .checked_sub(now_ms())
        .filter(|offset| offset.abs() <= MAX_CLOCK_OFFSET_MS)
    else {
        warn!(
            relay_ms,
            "the relay's time is over a day from this computer's; not using it"
        );
        return Err(Error::Clock(relay_ms));
    };
    warn!(
        seconds = offset / 1000,
        "this computer's clock is off from the relay's; signing with the relay's time"
    );
    relay.clock_offset.store(offset, Ordering::Relaxed);
    Ok(offset)
}

/// The hosts this computer's user has on the relay, and those that left the account, with no token:
/// proven by the host key, and the relay's clock adopted once if it says this one is off (0101).
///
/// # Errors
///
/// [`PeerError`].
pub(crate) async fn peer_hosts(daemon: &Daemon) -> Result<RelayHostsResult, PeerError> {
    let key = signer(daemon)
        .await
        .map_err(|e| PeerError::Failed(e.to_string()))?;
    let own = key.thumbprint();
    let relay = &daemon.relay;
    relay.unless_paused()?;
    let mut retried = false;
    let body = loop {
        let header = format!("{PEER_HEADER}: {}\r\n", peer_proof(&key, relay, "hosts"));
        let answered = request(
            &relay.url,
            Roots::WithOs,
            "GET",
            "/v1/hosts",
            Some(&header),
            None,
        )
        .await;
        match answered {
            Ok((200, body, _)) => break body,
            Ok((401, body, _)) => {
                let now = body["now"].as_i64();
                if retried || now.is_none_or(|now| adopt_clock(relay, now).is_err()) {
                    return Err(PeerError::ProofRefused);
                }
                retried = true;
            }
            Ok((429, _, _)) => return Err(PeerError::Limited),
            Ok((status, _, _)) => {
                return Err(PeerError::Failed(format!("the relay answered {status}")));
            }
            Err(error) => return Err(relay.peer_failed(&error)),
        }
    };
    Ok(RelayHostsResult {
        hosts: listed_hosts(&body, Some(&own)),
        removed: removed_hosts(&body),
        version: None,
    })
}

/// A byte stream to the host `host_id`, with no token: proven by the host key, the relay's clock
/// adopted once if it says this one is off (0101). The relay can't read it: the caller runs TLS
/// to the host's pinned certificate over it.
///
/// # Errors
///
/// [`PeerError`].
pub(crate) async fn peer_stream(daemon: &Daemon, host_id: &str) -> Result<DuplexStream, PeerError> {
    let key = signer(daemon)
        .await
        .map_err(|e| PeerError::Failed(e.to_string()))?;
    let relay = &daemon.relay;
    let path = format!("/v1/hosts/{host_id}/connect");
    let route = format!("connect/{host_id}");
    relay.unless_paused()?;
    let mut retried = false;
    let mut socket = loop {
        let proof = peer_proof(&key, relay, &route);
        match upgrade(&relay.url, &path, &[(PEER_HEADER, proof.as_str())]).await {
            Ok(socket) => break socket,
            Err((_, Error::Clock(now))) if !retried && adopt_clock(relay, now).is_ok() => {
                retried = true;
            }
            Err((Some(401), _)) => return Err(PeerError::ProofRefused),
            Err((Some(404), _)) => return Err(PeerError::NotOnAccount),
            Err((Some(503), _)) => return Err(PeerError::Offline),
            Err((Some(429), _)) => return Err(PeerError::Limited),
            Err((_, error)) => return Err(relay.peer_failed(&error)),
        }
    };
    // The relay says so once the host joined the stream, which one with `remote` off never does.
    match time::timeout(remote::REQUEST_TIMEOUT, socket.next()).await {
        Ok(Some(Ok(Message::Text(text)))) if text.as_str() == "ready" => {
            Ok(pipe(socket, None, EndSlot::default()).0)
        }
        _ => Err(PeerError::Failed(
            "it didn't answer. It may be asleep or off the network, or its remote access may be off"
                .to_owned(),
        )),
    }
}

/// The status while plxd has no link to the relay and keeps trying. The LAN, Tailscale, and this
/// computer's own connections to others may work meanwhile, so it says so.
fn offline(error: &Error) -> String {
    let why = cant_reach(error);
    if matches!(error, Error::Paused) {
        return why;
    }
    format!("{why}. It keeps trying, and connections that don't use the relay may still work.")
}

/// What a relay call answers when it couldn't reach the relay.
fn cant_reach(error: &Error) -> String {
    match error {
        Error::Paused => error.to_string(),
        _ => format!("Parallax couldn't reach the relay: {error}"),
    }
}

/// [`cant_reach`] as an app reads it. `detail.paused` says that Parallax Connect is paused, which an
/// app from before PLX-2017 shows as the relay being down.
fn unreachable(error: &Error) -> ErrorObject {
    let kind = ErrorKind::RelayUnreachable;
    let detail = matches!(error, Error::Paused).then(|| json!({ PAUSED: true }));
    let mut answer = ErrorObject::parallax(kind, cant_reach(error));
    answer.data = serde_json::to_value(ErrorData { kind, detail }).ok();
    answer
}

/// A JSON `GET` of `path` at `url`, with no credential, such as Clerk's JWKS (0091): its status,
/// JSON body, and `Cache-Control` `max-age`. HTTPS checked against [`Roots::Mozilla`], or plain
/// HTTP to this computer.
pub(crate) async fn get(url: &str, path: &str) -> Result<Answer, Error> {
    request(url, Roots::Mozilla, "GET", path, None, None).await
}

/// An HTTP answer: its status, JSON body, and `Cache-Control` `max-age`.
pub(crate) type Answer = (u16, Value, Option<Duration>);

/// One JSON request to the relay, signed in with `token` when given: its status and JSON body.
async fn http(
    url: &str,
    method: &str,
    path: &str,
    token: Option<&str>,
    body: Option<&Value>,
) -> Result<(u16, Value), Error> {
    let authorization = token.map(|token| format!("Authorization: Bearer {token}\r\n"));
    let (status, body, _) = request(
        url,
        Roots::WithOs,
        method,
        path,
        authorization.as_deref(),
        body,
    )
    .await?;
    Ok((status, body))
}

/// One JSON request, with `credential` as whole header lines when given: its status, JSON body, and
/// `Cache-Control` `max-age`.
async fn request(
    url: &str,
    roots: Roots,
    method: &str,
    path: &str,
    credential: Option<&str>,
    body: Option<&Value>,
) -> Result<Answer, Error> {
    let base = Base::parse(url)?;
    let mut stream = base.connect(roots).await?;
    let body = body.map(ToString::to_string).unwrap_or_default();
    let credential = credential.unwrap_or_default();
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: {}\r\n{credential}\
         Connection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
        base.authority(),
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body.as_bytes()).await?;
    stream.flush().await?;
    // Read until the body is whole, since a server may keep the connection open regardless.
    let mut answer = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let read = match stream.read(&mut chunk).await {
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => 0,
            Err(error) => return Err(error.into()),
        };
        answer.extend_from_slice(&chunk[..read]);
        if let Some(parsed) = parse_response(&answer, read == 0) {
            let parsed = parsed?;
            if parsed.1["error"] == PAUSED {
                crate::attempt::relay_refused(Some(PAUSED));
                return Err(Error::Paused);
            }
            return Ok(parsed);
        }
        if read == 0 {
            return Err(Error::Protocol(
                "the relay sent an answer that isn't HTTP".to_owned(),
            ));
        }
    }
}

/// The status, JSON body, and `Cache-Control` `max-age` of `answer`, once it's whole, or at the
/// end of the connection.
fn parse_response(answer: &[u8], ended: bool) -> Option<Result<Answer, Error>> {
    let mut headers = [httparse::EMPTY_HEADER; 32];
    let mut response = httparse::Response::new(&mut headers);
    let Ok(httparse::Status::Complete(length)) = response.parse(answer) else {
        return None;
    };
    let header = |name: &str| {
        response
            .headers
            .iter()
            .find(|h| h.name.eq_ignore_ascii_case(name))
            .map(|h| String::from_utf8_lossy(h.value).into_owned())
    };
    let rest = &answer[length..];
    let body = if header("transfer-encoding").is_some_and(|v| v.contains("chunked")) {
        if !ended && !rest.ends_with(b"0\r\n\r\n") {
            return None;
        }
        dechunk(rest)
    } else if let Some(size) = header("content-length").and_then(|v| v.trim().parse().ok()) {
        if rest.len() < size {
            return ended
                .then(|| Err(Error::Protocol("the relay's answer was cut off".to_owned())));
        }
        rest[..size].to_vec()
    } else if ended {
        rest.to_vec()
    } else {
        return None;
    };
    let status = response.code.unwrap_or(0);
    let max_age = header("cache-control").and_then(|value| {
        let (_, rest) = value.split_once("max-age=")?;
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        digits.parse().ok().map(Duration::from_secs)
    });
    let body = if status >= 400 && edge_paused(&body) {
        json!({ "error": PAUSED })
    } else {
        serde_json::from_slice(&body).unwrap_or(Value::Null)
    };
    Some(Ok((status, body, max_age)))
}

/// Whether `body`, which came with a refusal, is the error 1103 that Cloudflare answers in the
/// relay's place while it doesn't run Workers, as at a spending limit. Its docs give no status for
/// it, and say that it can be text, JSON or a page. Its own sample,
/// <https://www.cloudflare.com/cdn-cgi/error/1103>, is the text `error code: 1103`.
/// `connectPause.ts` has the same rule.
fn edge_paused(body: &[u8]) -> bool {
    let letters: Vec<u8> = body
        .iter()
        .filter(|byte| byte.is_ascii_alphanumeric())
        .map(u8::to_ascii_lowercase)
        .collect();
    let code = b"errorcode1103";
    letters.windows(code.len()).any(|part| part == code)
}

/// A chunked body's bytes.
fn dechunk(mut rest: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    while let Some(end) = rest.windows(2).position(|w| w == b"\r\n") {
        let size = std::str::from_utf8(&rest[..end])
            .ok()
            .and_then(|line| usize::from_str_radix(line.split(';').next()?.trim(), 16).ok())
            .unwrap_or(0);
        let start = end + 2;
        if size == 0 || rest.len() - start < size {
            break;
        }
        body.extend_from_slice(&rest[start..start + size]);
        rest = rest.get(start + size + 2..).unwrap_or_default();
    }
    body
}

/// A WebSocket to the relay's `path`, with `headers`. A 404 is [`Error::Refused`]: no such host,
/// or stream.
async fn websocket(
    url: &str,
    path: &str,
    headers: &[(&'static str, &str)],
) -> Result<WebSocketStream<Stream>, Error> {
    upgrade(url, path, headers)
        .await
        .map_err(|(_, error)| error)
}

#[cfg(feature = "host-routing-proof")]
static PROOF_CLIENT: AtomicBool = AtomicBool::new(false);
/// Selects the local proof route for fresh client opens in disposable integration tests.
#[cfg(feature = "host-routing-proof")]
pub fn host_proof_client(candidate: bool) {
    PROOF_CLIENT.store(candidate, Ordering::Relaxed);
}

/// Controls/observes only the local fixture's host data socket, leaving control online.
#[cfg(feature = "host-routing-proof")]
pub async fn host_proof_carrier(host_id: &str, replace: Option<bool>) -> Result<bool, Error> {
    Ok(proof_carrier(host_id, replace).await?["ready"] == true)
}

/// What the plxd in this process holds for its clients, then what the relay holds for the host's,
/// by name. Each count is back where it was once they're gone (PLX-1886).
///
/// # Errors
///
/// When the relay can't be reached, or doesn't answer with its counts.
#[cfg(feature = "host-routing-proof")]
pub async fn host_proof_held(host_id: &str) -> Result<[Value; 2], Error> {
    let relay = proof_carrier(host_id, None).await?["held"].take();
    Ok([host_proof::held().await, relay])
}

/// What the relay counted against each of the host's limits, by name, refused ones too: `all` of it,
/// the `fullest` minute, and the `limit` for a minute. `opens` are its clients' streams (PLX-1886).
///
/// # Errors
///
/// When the relay can't be reached, or doesn't answer.
#[cfg(feature = "host-routing-proof")]
pub async fn host_proof_limits(host_id: &str) -> Result<Value, Error> {
    Ok(proof_carrier(host_id, None).await?["limits"].take())
}

#[cfg(feature = "host-routing-proof")]
async fn proof_carrier(host_id: &str, replace: Option<bool>) -> Result<Value, Error> {
    let (url, token) = CLIENT
        .get()
        .ok_or_else(|| Error::Protocol("proof not signed in".into()))?;
    let body = replace.map(|replace| json!({ "replace": replace }));
    let (status, answer) = http(
        url,
        if replace.is_some() { "POST" } else { "GET" },
        &format!("/v1/hosts/{host_id}/proof-carrier"),
        Some(token),
        body.as_ref(),
    )
    .await?;
    if status != 200 {
        return Err(Error::Protocol(format!(
            "proof carrier control refused: {status}"
        )));
    }
    Ok(answer)
}

/// [`websocket`], with the HTTP status the relay refused the upgrade with, if it answered one.
async fn upgrade(
    url: &str,
    path: &str,
    headers: &[(&'static str, &str)],
) -> Result<WebSocketStream<Stream>, (Option<u16>, Error)> {
    upgrade_with(url, path, headers, &[]).await
}

/// [`upgrade`], with `first`, unless it's empty, sent as a binary frame right behind the request.
async fn upgrade_with(
    url: &str,
    path: &str,
    headers: &[(&'static str, &str)],
    first: &[u8],
) -> Result<WebSocketStream<Stream>, (Option<u16>, Error)> {
    let base = Base::parse(url).map_err(|e| (None, e.into()))?;
    let stream = base
        .connect(Roots::WithOs)
        .await
        .map_err(|e| (None, e.into()))?;
    upgrade_over(&base, stream, path, headers, first).await
}

/// [`upgrade_with`] over `stream`, a connection to `base` that's already open.
async fn upgrade_over(
    base: &Base,
    stream: Stream,
    path: &str,
    headers: &[(&'static str, &str)],
    first: &[u8],
) -> Result<WebSocketStream<Stream>, (Option<u16>, Error)> {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
    crate::connect_timing::mark("outer_tls_ready");
    let stream: Stream = if first.is_empty() {
        stream
    } else {
        Box::new(Behind::new(stream, masked_binary(first)))
    };
    let scheme = if base.tls { "wss" } else { "ws" };
    #[cfg(feature = "host-routing-proof")]
    let path = if PROOF_CLIENT.load(Ordering::Relaxed) {
        path.replace("/connect", "/proof-connect")
    } else {
        path.to_owned()
    };
    let address = format!("{scheme}://{}{path}", base.authority());
    let mut request = address
        .into_client_request()
        .map_err(|e| (None, Error::Protocol(e.to_string())))?;
    for (name, value) in headers {
        let value = value
            .parse()
            .map_err(|_| (None, Error::Protocol(format!("a bad {name} header"))))?;
        request.headers_mut().insert(*name, value);
    }
    if crate::connect_timing::enabled() {
        request
            .headers_mut()
            .insert("x-parallax-timing", "1".parse().expect("a header"));
    }
    let config = Some(remote::websocket_config());
    let (socket, response) = tokio_tungstenite::client_async_with_config(request, stream, config)
        .await
        .map_err(|error| {
            let tungstenite::Error::Http(response) = error else {
                let error = Error::Protocol(format!("the relay's WebSocket failed: {error}"));
                return (None, error);
            };
            let status = response.status().as_u16();
            let code = refusal(&response);
            crate::attempt::relay_refused(code.as_deref());
            let error = match status {
                _ if code.as_deref() == Some(PAUSED) => Error::Paused,
                404 => Error::Refused,
                401 => match relay_clock(&response) {
                    Some(relay_ms) => Error::Clock(relay_ms),
                    None => Error::Protocol("the relay refused this host's proof".to_owned()),
                },
                _ => Error::Protocol(format!("the relay's WebSocket failed: HTTP {status}")),
            };
            (Some(status), error)
        })?;
    if crate::connect_timing::enabled()
        && let Some(value) = response
            .headers()
            .get("server-timing")
            .and_then(|h| h.to_str().ok())
    {
        crate::connect_timing::server(value);
    }
    Ok(socket)
}

/// The code in the relay's answer to an upgrade it refused, `{"error": code}`. `response` holds only
/// what came with its head. That can be none of the body or a part, and then a 503 or a 500 typed as
/// JSON is still the relay's: `host_offline` and `paused` are the only ones it answers an upgrade
/// with. It can also be more than the body, as `wrangler dev` answers a frame sent right behind the
/// request as a second one.
fn refusal(response: &tungstenite::http::Response<Option<Vec<u8>>>) -> Option<String> {
    let says = |name, value: &str| {
        let header = response.headers().get(name).and_then(|h| h.to_str().ok());
        header.is_some_and(|header| header.starts_with(value))
    };
    let mut body = response.body().clone().unwrap_or_default();
    if says("transfer-encoding", "chunked") {
        body = dechunk(&body);
    }
    if edge_paused(&body) {
        return Some(PAUSED.to_owned());
    }
    match serde_json::Deserializer::from_slice(&body)
        .into_iter::<Value>()
        .next()
    {
        Some(Ok(answer)) => answer["error"].as_str().map(str::to_owned),
        Some(Err(error)) if !error.is_eof() => None,
        _ if !says("content-type", "application/json") => None,
        _ => match response.status().as_u16() {
            503 => Some("host_offline".to_owned()),
            500 => Some(PAUSED.to_owned()),
            _ => None,
        },
    }
}

/// When plxd pings the relay over its control socket, every [`PING`], and whether the relay has
/// sent anything since the last ping. Any frame counts as an answer.
struct ControlPing {
    tick: time::Interval,
    heard: bool,
}

impl ControlPing {
    fn new() -> Self {
        let mut tick = time::interval_at(Instant::now() + PING, PING);
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
        Self { tick, heard: true }
    }

    /// Waits until the next ping should go. Fails if the last one went unanswered, so a silent
    /// link ends within two pings of the last frame heard. Cancel safe.
    async fn due(&mut self) -> Result<(), Lost> {
        self.tick.tick().await;
        if !std::mem::replace(&mut self.heard, false) {
            return Err(Lost::new(
                "ping_timeout",
                "the relay stopped answering".to_owned(),
            ));
        }
        Ok(())
    }
}

/// When plxd's end of a stream pings, and whether the stream has answered. The stream's own socket
/// is all that tells plxd it's gone, since a stream outlives the control connection.
struct Keepalive {
    tick: time::Interval,
    heard: Arc<AtomicBool>,
    /// Marked when the link is in doubt, as a stream may have died with it.
    check: watch::Receiver<()>,
}

impl Keepalive {
    fn new(check: watch::Receiver<()>) -> Self {
        let mut tick = time::interval_at(Instant::now() + STREAM_PING, STREAM_PING);
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
        Self {
            tick,
            heard: Arc::new(AtomicBool::new(true)),
            check,
        }
    }

    /// Waits until the next ping should go. Fails if the last one went unanswered. Cancel safe.
    async fn due(&mut self) -> io::Result<()> {
        tokio::select! {
            _ = self.tick.tick() => {
                if self.heard.swap(false, Ordering::Relaxed) {
                    Ok(())
                } else {
                    Err(io::Error::new(io::ErrorKind::TimedOut, "the stream stopped answering"))
                }
            }
            Ok(()) = self.check.changed() => {
                self.heard.store(false, Ordering::Relaxed);
                self.tick.reset_after(STREAM_CHECK);
                Ok(())
            }
        }
    }
}

/// How the relay's end of a stream ended, when it ended first.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StreamEnd {
    /// A close frame's code and reason, or no code when the WebSocket ended without one.
    Closed {
        /// The close code.
        code: Option<u16>,
        /// The close reason.
        reason: String,
    },
    /// The WebSocket failed. A transport error, with no bytes of the stream in it.
    Failed(String),
}

/// `plxd dial` prints this, and the app parses it (`relayEnd` in the app's connection.ts).
impl std::fmt::Display for StreamEnd {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Closed {
                code: Some(code),
                reason,
            } => write!(f, "code={code} reason={reason:?}"),
            Self::Closed { code: None, .. } => f.write_str("reason=\"no close frame\""),
            Self::Failed(error) => write!(f, "error={error:?}"),
        }
    }
}

pub(crate) type EndSlot = Arc<Mutex<Option<StreamEnd>>>;

fn keep(slot: &EndSlot, end: StreamEnd) {
    *slot.lock().unwrap_or_else(PoisonError::into_inner) = Some(end);
}

/// The most bytes one frame on a stream carries. The relay counts each frame as at least 16 KiB
/// (`relay/src/stream.ts`), so a transfer that fills its frames counts its real size.
const MAX_STREAM_FRAME: usize = 64 * 1024;

/// Joins a WebSocket's binary frames to a byte stream: what's written to the answer goes out in
/// frames, and frames come out of it. Either side's end ends both, as does `keepalive` finding the
/// socket dead. A client has its own heartbeat, so needs none. Why the stream ended goes in `end`
/// before the byte stream ends, so whoever reads the stream's end can read that. The task ends once
/// the socket's last frames went and, at plxd's end, the relay answered its close or didn't in time.
fn pipe(
    socket: WebSocketStream<Stream>,
    keepalive: Option<Keepalive>,
    end: EndSlot,
) -> (DuplexStream, tokio::task::JoinHandle<()>) {
    let (ours, theirs) = tokio::io::duplex(MAX_STREAM_FRAME);
    (ours, pipe_into(socket, keepalive, end, theirs))
}

/// [`pipe`], to `theirs`, one end of a byte stream whose other end the caller already handed out.
fn pipe_into(
    socket: WebSocketStream<Stream>,
    mut keepalive: Option<Keepalive>,
    end: EndSlot,
    theirs: DuplexStream,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let (mut sink, mut frames) = socket.split();
        let (mut reader, mut writer) = tokio::io::split(theirs);
        let heard = keepalive.as_ref().map(|k| Arc::clone(&k.heard));
        let failed = |error: tungstenite::Error| {
            keep(&end, StreamEnd::Failed(error.to_string()));
            io::Error::other(error)
        };
        let gave_up = |error: io::Error| {
            keep(&end, StreamEnd::Failed(error.to_string()));
            error
        };
        let outgoing = async {
            let mut buffer = vec![0; MAX_STREAM_FRAME];
            loop {
                let due = async {
                    match &mut keepalive {
                        Some(keepalive) => keepalive.due().await,
                        None => std::future::pending().await,
                    }
                };
                let frame = tokio::select! {
                    read = reader.read(&mut buffer) => match read? {
                        0 => break,
                        read => Message::binary(buffer[..read].to_vec()),
                    },
                    due = due => {
                        due.map_err(gave_up)?;
                        Message::Ping(tungstenite::Bytes::new())
                    }
                };
                time::timeout(STREAM_SEND, sink.send(frame))
                    .await
                    .map_err(|elapsed| gave_up(elapsed.into()))?
                    .map_err(failed)?;
            }
            let _ = sink.close().await;
            Ok::<_, io::Error>(())
        };
        let incoming = async {
            let mut ended = StreamEnd::Closed {
                code: None,
                reason: String::new(),
            };
            while let Some(frame) = frames.next().await {
                if let Some(heard) = &heard {
                    heard.store(true, Ordering::Relaxed);
                }
                match frame.map_err(failed)? {
                    Message::Binary(bytes) => writer.write_all(&bytes).await?,
                    Message::Close(frame) => {
                        if let Some(frame) = frame {
                            ended = StreamEnd::Closed {
                                code: Some(frame.code.into()),
                                reason: frame.reason.to_string(),
                            };
                        }
                        break;
                    }
                    _ => {}
                }
            }
            keep(&end, ended);
            writer.shutdown().await
        };
        tokio::pin!(incoming);
        // `incoming` first, so an answer that's waiting counts before `outgoing` judges a ping.
        let (ended, closed_here) = tokio::select! {
            biased;
            ended = &mut incoming => (ended, false),
            ended = outgoing => (ended, true),
        };
        // plxd's end closed the stream. The relay's object answers that close only once it has
        // passed on every frame before it, so the answer, kept in `end`, says the client got them
        // and needs no `gone` (PLX-1456). A dead link never answers.
        let ended = if closed_here && ended.is_ok() && heard.is_some() {
            time::timeout(STREAM_CHECK, incoming)
                .await
                .unwrap_or(Ok(()))
        } else {
            ended
        };
        if let Err(error) = ended {
            debug!(%error, "a relay stream ended");
        }
    })
}

/// How this process's last client stream through the relay ended, for `plxd dial` to report.
static CLIENT_STREAM_END: OnceLock<EndSlot> = OnceLock::new();

fn client_slot() -> EndSlot {
    if let Some(scope) = crate::local_dial::current() {
        return scope.end();
    }
    Arc::clone(CLIENT_STREAM_END.get_or_init(EndSlot::default))
}

/// How the last stream [`open_stream`] opened ended, if the relay ended it. That's the stream
/// `plxd dial` keeps for its session, which it opens after any it used for a request.
#[must_use]
pub fn client_stream_end() -> Option<StreamEnd> {
    client_slot()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// How long a client's stream waits for its caller's first bytes, the pinned TLS's `ClientHello`,
/// which the caller writes as soon as it has the stream. Without them by then, the stream opens as
/// before PLX-1568 and sends them once the host joined.
const FIRST_BYTES: Duration = Duration::from_millis(100);

/// A byte stream to the host with relay id `host_id`, through the relay [`sign_in`] named, opened
/// with the Clerk token in the `Authorization` header and no ticket first (0091). The relay can't
/// read it: the caller runs TLS to the host's pinned certificate over it.
///
/// # Errors
///
/// When there's no sign-in. The relay refusing the stream or being out of reach, or the host being
/// offline or not this user's, fail the stream's reads and writes instead ([`ClientStream`]).
#[expect(
    clippy::unused_async,
    reason = "callers await it, and the stream opens behind the one it answers (PLX-1568)"
)]
pub async fn open_stream(host_id: &str) -> Result<ClientStream, Error> {
    let Some((url, token)) = client() else {
        crate::attempt::stopped(Stage::SignIn, Reason::NoToken);
        return Err(Error::Protocol(
            "the relay route needs a sign-in (PLXD_RELAY_TOKEN)".to_owned(),
        ));
    };
    Ok(stream_at(&url, &token, host_id))
}

/// [`open_stream`] through the relay at `url`, signed in with `token`. It answers at once and opens
/// the stream behind it ([`open_client`]), so the caller's `ClientHello` can go behind the upgrade
/// request (PLX-1568).
fn stream_at(url: &str, token: &str, host_id: &str) -> ClientStream {
    crate::connect_timing::mark("relay_route_start");
    // Taken here, since the race keeps its early connection in a task local (PLX-1549).
    let early = warm::take(url);
    let (mut ours, theirs) = tokio::io::duplex(MAX_STREAM_FRAME);
    let failure = Arc::new(Mutex::new(None));
    let stop = CancellationToken::new();
    let (url, token, host_id) = (url.to_owned(), token.to_owned(), host_id.to_owned());
    let failed = Arc::clone(&failure);
    let stopped = stop.clone();
    let (end, scope) = (client_slot(), crate::local_dial::current());
    let opening = crate::attempt::carried(async move {
        let opened = tokio::select! {
            // The caller dropped the stream, as a race does to a route that lost.
            () = stopped.cancelled() => return,
            opened = open_client(&url, &token, &host_id, early, &mut ours) => opened,
        };
        match opened {
            Ok(socket) => {
                *end.lock().unwrap_or_else(PoisonError::into_inner) = None;
                // App heartbeats switch to QUIC too. Keep the fallback WebSocket alive
                // independently, without the host's control-link change notifications.
                let keepalive = crate::local_dial::current()
                    .filter(|scope| {
                        scope.wants_direct(&format!("{}{host_id}", remote::RELAY_ROUTE))
                    })
                    .map(|_| Keepalive::new(watch::channel(()).1));
                pipe_into(socket, keepalive, end, ours);
            }
            // Kept before `ours` drops, so the caller reads why the stream ended.
            Err(error) => {
                *failed.lock().unwrap_or_else(PoisonError::into_inner) = Some(error.to_string());
            }
        }
    });
    tokio::spawn(crate::local_dial::within(scope, opening));
    ClientStream {
        inner: theirs,
        failure,
        _stop: stop.drop_guard(),
    }
}

/// Opens a client's stream to `host_id` through the relay at `url`, and answers its WebSocket once
/// the host joined and the first bytes the caller wrote to `ours` went.
///
/// Those bytes, the pinned TLS's `ClientHello`, go as a binary frame right behind the upgrade
/// request, so they don't wait a round trip for the relay's 101 (PLX-1568). The relay passes them
/// to plxd's end after `ready`. Two kinds of relay get one more stream in the old order (upgrade,
/// `ready`, then the bytes): one that closes the stream before `ready`, as a relay from before
/// PLX-1568 does when plxd hadn't joined yet, and one whose connection broke with no answer, as a
/// server or proxy that refuses bytes behind a request does, though Cloudflare passes them. A relay
/// from before 0091 refuses the header with 401, 404, or 426, and reads nothing behind it. Then
/// this asks it for a ticket and opens `/connect?ticket=`, as such a relay expects. The first
/// request goes over `early`, the connection the race opened during the direct routes' head start
/// ([`warm`]), when it has one. Each carries the id of the try it's part of, which the relay only
/// logs ([`crate::attempt`]).
async fn open_client(
    url: &str,
    token: &str,
    host_id: &str,
    early: Option<warm::Connecting>,
    ours: &mut DuplexStream,
) -> Result<WebSocketStream<Stream>, Error> {
    let path = format!("/v1/hosts/{host_id}/connect");
    let authorization = format!("Bearer {token}");
    let trace = crate::attempt::trace();
    let mut headers = vec![("authorization", authorization.as_str())];
    headers.extend(trace.as_deref().map(|id| (crate::attempt::HEADER, id)));
    let mut first = vec![0; MAX_STREAM_FRAME];
    let read = time::timeout(FIRST_BYTES, ours.read(&mut first))
        .await
        .unwrap_or(Ok(0))?;
    first.truncate(read);
    let mut went_early = !first.is_empty();
    let mut upgraded = match early {
        Some(early) => warm::upgrade(early, url, &path, &headers, &first).await,
        None => upgrade_with(url, &path, &headers, &first).await,
    };
    if went_early && matches!(upgraded, Err((None, _))) {
        debug!("the relay's connection broke with an early frame, so one opens in the old order");
        went_early = false;
        upgraded = upgrade(url, &path, &headers).await;
    }
    let mut socket = match upgraded {
        Ok(socket) => socket,
        Err((Some(401 | 404 | 426), _)) => {
            went_early = false;
            // Not yet the sign-in's or the host's fault: the relay answers 401 when it can't reach
            // Clerk too, and only what it says to the ticket's request tells them apart.
            crate::attempt::stopped(Stage::Relay, Reason::Failed);
            ticketed(url, token, host_id).await?
        }
        Err((_, error)) => return Err(error),
    };
    crate::connect_timing::mark("relay_upgrade_ready");
    if let Err(error) = joined(&mut socket).await {
        if !went_early {
            return Err(error);
        }
        debug!(%error, "the relay closed a stream that had an early frame, so one opens in the old order");
        went_early = false;
        socket = upgrade(url, &path, &headers)
            .await
            .map_err(|(_, error)| error)?;
        joined(&mut socket).await?;
    }
    crate::connect_timing::mark("stream_ready");
    if !went_early && !first.is_empty() {
        socket
            .send(Message::binary(first))
            .await
            .map_err(|error| Error::Protocol(format!("the relay's WebSocket failed: {error}")))?;
    }
    Ok(socket)
}

/// A client's byte stream through the relay, from [`open_stream`]. It takes writes at once, while
/// the stream opens behind it. If the stream fails to open, its reads and writes fail with why.
/// Dropping it stops a stream that's still opening.
#[derive(Debug)]
pub struct ClientStream {
    inner: DuplexStream,
    failure: Arc<Mutex<Option<String>>>,
    _stop: tokio_util::sync::DropGuard,
}

impl ClientStream {
    /// Why the stream failed to open, if it did.
    fn failed(&self) -> Option<io::Error> {
        let failure = self.failure.lock().unwrap_or_else(PoisonError::into_inner);
        failure.clone().map(io::Error::other)
    }
}

impl AsyncRead for ClientStream {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<io::Result<()>> {
        let before = buf.filled().len();
        let read = std::task::ready!(std::pin::Pin::new(&mut self.inner).poll_read(cx, buf));
        // The end of a stream that failed to open is its failure.
        if read.is_ok() && buf.filled().len() == before && buf.remaining() > 0 {
            return std::task::Poll::Ready(self.failed().map_or(Ok(()), Err));
        }
        std::task::Poll::Ready(read)
    }
}

impl AsyncWrite for ClientStream {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<io::Result<usize>> {
        let wrote = std::task::ready!(std::pin::Pin::new(&mut self.inner).poll_write(cx, buf));
        std::task::Poll::Ready(wrote.map_err(|error| self.failed().unwrap_or(error)))
    }

    /// In one write, so TLS records written together go as one frame: a resumed `ClientHello`
    /// and its early data behind the relay's request (PLX-1585).
    fn poll_write_vectored(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        bufs: &[io::IoSlice<'_>],
    ) -> std::task::Poll<io::Result<usize>> {
        let joined: Vec<u8> = bufs.iter().flat_map(|buf| buf.iter().copied()).collect();
        self.poll_write(cx, &joined)
    }

    fn is_write_vectored(&self) -> bool {
        true
    }

    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<io::Result<()>> {
        std::pin::Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<io::Result<()>> {
        std::pin::Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// A connection that sends `pending` before its first read, so a frame queued behind a request
/// goes right after it, before the answer comes. A WebSocket client writes nothing else before it
/// reads the answer, so nothing passes the frame.
#[derive(Debug)]
struct Behind {
    inner: Stream,
    pending: Vec<u8>,
    sent: usize,
    flushed: bool,
}

impl Behind {
    fn new(inner: Stream, pending: Vec<u8>) -> Self {
        Self {
            inner,
            pending,
            sent: 0,
            flushed: false,
        }
    }
}

impl AsyncRead for Behind {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<io::Result<()>> {
        let this = &mut *self;
        while this.sent < this.pending.len() {
            let rest = &this.pending[this.sent..];
            let wrote =
                std::task::ready!(std::pin::Pin::new(&mut this.inner).poll_write(cx, rest))?;
            if wrote == 0 {
                return std::task::Poll::Ready(Err(io::ErrorKind::WriteZero.into()));
            }
            this.sent += wrote;
        }
        if !this.flushed {
            std::task::ready!(std::pin::Pin::new(&mut this.inner).poll_flush(cx))?;
            this.flushed = true;
            this.pending = Vec::new();
        }
        std::pin::Pin::new(&mut this.inner).poll_read(cx, buf)
    }
}

impl AsyncWrite for Behind {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<io::Result<usize>> {
        std::pin::Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<io::Result<()>> {
        std::pin::Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<io::Result<()>> {
        std::pin::Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// `payload` as one binary WebSocket frame from a client, masked as RFC 6455 requires.
fn masked_binary(payload: &[u8]) -> Vec<u8> {
    let mut mask = [0; 4];
    getrandom::fill(&mut mask).expect("the OS's random numbers");
    // FIN and binary, then the mask bit with the length, or with 126 or 127 for a longer one next.
    let mut frame = vec![0x82];
    if let Ok(len) = u8::try_from(payload.len())
        && len < 0x7e
    {
        frame.push(0x80 | len);
    } else if let Ok(len) = u16::try_from(payload.len()) {
        frame.push(0x80 | 0x7e);
        frame.extend_from_slice(&len.to_be_bytes());
    } else {
        frame.push(0x80 | 0x7f);
        frame.extend_from_slice(&(payload.len() as u64).to_be_bytes());
    }
    frame.extend_from_slice(&mask);
    frame.extend(
        payload
            .iter()
            .zip(mask.iter().cycle())
            .map(|(byte, key)| byte ^ key),
    );
    frame
}

/// Waits for the relay to say the host joined a client's stream.
async fn joined(socket: &mut WebSocketStream<Stream>) -> Result<(), Error> {
    match socket.next().await {
        Some(Ok(Message::Text(text))) if text.as_str() == "ready" => Ok(()),
        other => {
            // The relay's code for the host's daily limit.
            let limit = matches!(&other, Some(Ok(Message::Close(Some(close)))) if u16::from(close.code) == 4429);
            if limit {
                crate::attempt::stopped(Stage::Relay, Reason::DailyLimit);
            } else {
                crate::attempt::stopped(Stage::Stream, Reason::NoAnswer);
            }
            Err(Error::Protocol(
                "the host didn't join the relay's stream".to_owned(),
            ))
        }
    }
}

/// A WebSocket to `host_id` opened with a ticket, as a relay from before 0091 expects.
async fn ticketed(url: &str, token: &str, host_id: &str) -> Result<WebSocketStream<Stream>, Error> {
    let path = format!("/v1/hosts/{host_id}/tickets");
    let (status, body) = http(url, "POST", &path, Some(token), None).await?;
    let Some(ticket) = body["ticket"].as_str().filter(|_| status == 200) else {
        crate::attempt::relay_refused(body["error"].as_str());
        let error = body["error"].as_str().unwrap_or("no ticket");
        return Err(Error::Protocol(format!(
            "the relay answered {status}: {error}"
        )));
    };
    let path = format!("/v1/hosts/{host_id}/connect?ticket={ticket}");
    upgrade(url, &path, &[]).await.map_err(|(status, error)| {
        if matches!(status, Some(401 | 404)) {
            // The ticket it refused was its own, so this says nothing of the sign-in or the host.
            crate::attempt::stopped(Stage::Relay, Reason::Failed);
        }
        match error {
            Error::Refused => Error::Protocol("the relay refused the ticket".to_owned()),
            other => other,
        }
    })
}

/// The relay connection's state, and the wake-up for setting changes.
#[derive(Debug)]
pub(crate) struct Relay {
    #[cfg(feature = "host-routing-proof")]
    proof: tokio::sync::Mutex<Option<host_proof::Carrier>>,
    /// The relay's URL.
    pub url: String,
    /// Wakes [`run`] when `relay` or `remote` changes, or a registration succeeds.
    pub changed: Notify,
    /// Events after this sequence may be pushed. None while notifications are disabled.
    push_since: watch::Sender<Option<u64>>,
    webhooks: AtomicBool,
    /// Resend the public webhook list after a task or its publishing setting changes.
    pub hooks_changed: Notify,
    /// Wakes the connection to send the relay the live guest links again, after one starts or
    /// ends (0108).
    pub(crate) guests_changed: Notify,
    /// How far the relay's clock is ahead of this computer's, in milliseconds, once the relay
    /// refused a proof for its time. Proofs are signed by the relay's clock from then on.
    clock_offset: AtomicI64,
    status: Mutex<Status>,
    /// While Parallax Connect is paused, when plxd next asks it for something on its own.
    paused_until: Mutex<Option<Instant>>,
    /// Counts what may have changed the account's list since an app read it: the relay's word that it
    /// did, and each loss of the link that word comes on (PLX-2016).
    pub(crate) hosts_version: watch::Sender<u64>,
    /// What this computer has to tell the account's others, and what they answered.
    pub(crate) reports: Reports,
    /// When the relay was last heard from, in milliseconds since the epoch by this computer's
    /// clock, which unlike [`Instant`] goes on while it sleeps.
    heard_at: AtomicI64,
    /// The streams joined to the remote listener, by the address each connects from.
    streams: Mutex<HashMap<SocketAddr, Arc<RelayStream>>>,
    /// Wakes the connection to ask the relay for a connection check's ticket.
    check_asked: Notify,
    /// Who waits for the relay's answer to that.
    check_answer: Mutex<Option<oneshot::Sender<Value>>>,
    /// Lets one connection check run at a time, since the relay's answer names no check.
    check_running: tokio::sync::Mutex<()>,
    /// Wakes the connection to ask the relay for a session's TURN credential (0118).
    turn_asked: Notify,
    turns: Mutex<Turns>,
}

/// Who waits for a TURN credential, by their session's stream, and whether it was asked for.
type Turns = HashMap<String, (bool, oneshot::Sender<Value>)>;

/// A client's stream through the relay, as the remote listener reads it when that client's
/// connection ends. Its end is set before the listener can see the connection end.
#[derive(Debug)]
pub(crate) struct RelayStream {
    /// The relay's id for it.
    pub(crate) id: String,
    /// Cancelled when `relay` turns off or plxd stops, which ends this stream. It outlives the
    /// control connection (PLX-1419).
    pub(crate) stop: CancellationToken,
    pub(crate) end: EndSlot,
    /// Who the relay says opened it (0108).
    pub(crate) mark: Mark,
    /// Ends this stream alone, as `hostedClient` turning off does to a marked one.
    pub(crate) cut: CancellationToken,
}

/// Who opened a stream, as the relay's `open` frame marks it (0108): the hosted browser client, a
/// guest link's holder, or neither. A mark only narrows what plxd serves on the stream, so a relay
/// that drops one gains nothing it lacked, and one that adds one only takes away.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) enum Mark {
    /// An ordinary stream: the user's own devices, or plxd itself.
    #[default]
    None,
    /// `client: "hosted"`.
    Hosted,
    /// `guest: <linkId>`, the narrowest, so it wins over `client`.
    Guest(String),
}

impl Mark {
    /// The mark of the stream the `open` frame `message` announces.
    pub(crate) fn of(message: &Value) -> Self {
        if let Some(guest) = message.get("guest").filter(|guest| !guest.is_null()) {
            // A link id that isn't text still marks a guest's stream, which plxd serves least.
            return Self::Guest(guest.as_str().unwrap_or_default().to_owned());
        }
        if message["client"] == "hosted" {
            return Self::Hosted;
        }
        Self::None
    }

    /// Whether the stream is the hosted client's or a guest's, which plxd serves only while
    /// `hostedClient` is on.
    pub(crate) fn marked(&self) -> bool {
        *self != Self::None
    }
}

impl RelayStream {
    /// Whether plxd ended this stream because `relay` turned off.
    pub(crate) fn relay_off(&self) -> bool {
        self.stop.is_cancelled()
    }

    /// How the relay ended it, if it did.
    pub(crate) fn end(&self) -> Option<StreamEnd> {
        self.end
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

/// Keeps a stream listed in [`Relay::streams`] while it's joined.
struct Listed<'a> {
    relay: &'a Relay,
    from: SocketAddr,
}

impl Drop for Listed<'_> {
    fn drop(&mut self) {
        self.relay.listed().remove(&self.from);
    }
}

#[derive(Clone, Debug, Default)]
struct Status {
    /// This host's relay id while connected.
    connected: Option<String>,
    problem: Option<String>,
    /// The relay refused the last connection because it doesn't know this host's key.
    unregistered: bool,
    /// The connected relay answers the connection check. An older one doesn't say so.
    checks: bool,
    /// It hands out TURN credentials (0118). An older one, or one with no TURN key, doesn't say so.
    turn: bool,
    /// When it connected, while connected.
    since: Option<Instant>,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Relay {
    pub(crate) fn new(url: String) -> Self {
        Self {
            url,
            #[cfg(feature = "host-routing-proof")]
            proof: tokio::sync::Mutex::new(None),
            changed: Notify::new(),
            push_since: watch::channel(Some(0)).0,
            webhooks: AtomicBool::new(true),
            hooks_changed: Notify::new(),
            guests_changed: Notify::new(),
            clock_offset: AtomicI64::new(0),
            status: Mutex::default(),
            paused_until: Mutex::default(),
            hosts_version: watch::channel(0).0,
            reports: Reports::default(),
            heard_at: AtomicI64::new(0),
            streams: Mutex::default(),
            check_asked: Notify::new(),
            check_answer: Mutex::default(),
            check_running: tokio::sync::Mutex::const_new(()),
            turn_asked: Notify::new(),
            turns: Mutex::default(),
        }
    }

    /// Whether this computer has had time to hear, on this connection, what the others removed
    /// while it was off (0116): it's been connected for `settle`, and the link isn't one that died
    /// as this computer slept.
    pub(crate) fn is_settled(&self, settle: Duration) -> bool {
        let quiet = now_ms().saturating_sub(self.heard_at.load(Ordering::Relaxed));
        let live = u128::try_from(quiet).is_ok_and(|quiet| quiet < (3 * PING).as_millis());
        let since = self.get().since;
        live && since.is_some_and(|since| since.elapsed() >= settle)
    }

    fn listed(&self) -> std::sync::MutexGuard<'_, HashMap<SocketAddr, Arc<RelayStream>>> {
        self.streams.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The relay stream the remote listener accepted as `accepted`, if it is one. It takes the
    /// connection as accepted, before TLS owns it, so the listener can only ask at accept, while
    /// the stream is still listed (PLX-1629).
    ///
    /// # Errors
    ///
    /// When the connection's peer address can't be read, so nothing can say it's direct.
    pub(crate) fn joined(&self, accepted: &TcpStream) -> io::Result<Option<Arc<RelayStream>>> {
        let peer = canonical(accepted.peer_addr()?);
        Ok(self.listed().get(&peer).cloned())
    }

    /// Ends every joined stream the relay marked as the hosted client's or a guest's, as
    /// `hostedClient` turning off does (0108).
    pub(crate) fn cut_marked(&self) {
        for stream in self.listed().values() {
            if stream.mark.marked() {
                stream.cut.cancel();
            }
        }
    }

    /// Ends every joined stream the relay marked as guest link `link`'s, as the link ending does
    /// (0108).
    pub(crate) fn cut_guest(&self, link: &str) {
        for stream in self.listed().values() {
            if matches!(&stream.mark, Mark::Guest(id) if id == link) {
                stream.cut.cancel();
            }
        }
    }

    pub(crate) fn set_push(&self, on: bool, log: &EventLog) {
        self.push_since.send_if_modified(|since| {
            if on == since.is_some() {
                return false;
            }
            *since = on.then(|| log.head());
            true
        });
    }

    pub(crate) fn set_webhooks(&self, on: bool) {
        if self.webhooks.swap(on, Ordering::Relaxed) != on {
            self.hooks_changed.notify_one();
        }
    }

    fn set(&self, status: Status) {
        // A link that just came up was heard from as it did.
        if status.connected.is_some() {
            self.heard_at.store(now_ms(), Ordering::Relaxed);
        }
        let before = std::mem::replace(&mut *lock(&self.status), status);
        if before.connected.is_some() {
            self.hosts_changed();
        }
    }

    /// The account's list may have changed: answers each `relay/hostsChanged` that waits.
    fn hosts_changed(&self) {
        self.hosts_version.send_modify(|version| *version += 1);
    }

    /// Parallax Connect is paused: how long until plxd asks it again on its own.
    fn pause(&self) -> Duration {
        let wait = jittered(PAUSED_WAIT);
        *lock(&self.paused_until) = Some(Instant::now() + wait);
        wait
    }

    fn is_paused(&self) -> bool {
        lock(&self.paused_until).is_some()
    }

    /// The relay isn't paused, or can't be asked. Answers whether it was.
    fn resume(&self) -> bool {
        lock(&self.paused_until).take().is_some()
    }

    /// Spares a paused relay what plxd asks for its own links to other computers, which try often.
    fn unless_paused(&self) -> Result<(), PeerError> {
        match *lock(&self.paused_until) {
            Some(until) if Instant::now() < until => {
                Err(PeerError::Failed(Error::Paused.to_string()))
            }
            _ => Ok(()),
        }
    }

    /// Why a link to another computer failed, with a pause kept for the next ones.
    fn peer_failed(&self, error: &Error) -> PeerError {
        if matches!(error, Error::Paused) {
            self.pause();
        }
        PeerError::Failed(cant_reach(error))
    }

    fn get(&self) -> Status {
        self.status
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// `remote/sessions`' `relay`, while the setting is on.
    pub(crate) fn status(&self) -> RelayStatus {
        let status = self.get();
        RelayStatus {
            connected: status.connected.is_some(),
            hook_url: status
                .connected
                .filter(|_| self.webhooks.load(Ordering::Relaxed))
                .map(|id| format!("{}/v1/hooks/{id}", self.url)),
            problem: status.problem,
        }
    }

    /// This host's `relay:` route while it's connected.
    pub(crate) fn route(&self) -> Option<String> {
        let id = self.get().connected?;
        Some(format!("{}{id}", remote::RELAY_ROUTE))
    }

    /// How far the relay's clock is ahead of this computer's, in milliseconds, as last measured.
    /// Zero until the relay refused a proof for its time.
    pub(crate) fn clock_offset_ms(&self) -> i64 {
        self.clock_offset.load(Ordering::Relaxed)
    }
}

/// Whether plxd should be connected. Push, webhooks and remote access each have their own switch.
pub(crate) async fn wanted(daemon: &Daemon) -> bool {
    daemon
        .reader
        .run(&CancellationToken::new(), |db| {
            Ok(db.relay().unwrap_or(false))
        })
        .await
        .unwrap_or(false)
}

/// Whether plxd serves clients' streams: `remote` on, since they end at its remote listener.
async fn serving(daemon: &Daemon) -> bool {
    daemon
        .reader
        .run(&CancellationToken::new(), |db| {
            db.remote().map_err(|e| store_error(&e))
        })
        .await
        .unwrap_or_else(|error| {
            warn!(error = %error.message, "could not read the remote setting, so it counts as off");
            false
        })
}

/// Turns `relay` on for a host whose user never set it, so signing in is enough for phone
/// notifications (PLX-1146), and reconnects. One turned off stays off.
async fn on_unless_chosen(daemon: &Daemon) {
    let turned = daemon
        .store
        .run(&CancellationToken::new(), |db| {
            Ok(!db.relay_chosen().unwrap_or(true) && db.set_relay(true).is_ok())
        })
        .await
        .unwrap_or(false);
    if turned {
        info!("turned the relay on for this computer");
    }
    daemon.relay.changed.notify_one();
}

/// `relay/sign`: this host's registration with the relay, signed with its key over `token_hash`,
/// the SHA-256 of a Clerk session token that stays on another computer, which posts it with
/// [`register`] (PLX-1146). Records `user`, the token's Clerk user that the caller names, as this
/// host's account (0091), on the instance `issuer`, which a caller from before PLX-1465 doesn't
/// name: its user is the development instance's. A `cancel` before that starts skips it and the
/// rest. Turns `relay` on unless its user chose.
pub(crate) async fn sign(
    daemon: &Daemon,
    cancel: &CancellationToken,
    token_hash: &str,
    user: Option<&str>,
    issuer: Option<&str>,
) -> Result<RelaySignResult, ErrorObject> {
    let key = signer(daemon)
        .await
        .map_err(|e| ErrorObject::invalid_params(e.to_string()))?;
    let host_id = key.thumbprint();
    let (x, y) = key.coordinates();
    let signature = key.sign(register_message(&host_id, token_hash).as_bytes());
    if let Some(user) = user {
        let legacy = daemon
            .clerk
            .legacy_issuer()
            .unwrap_or(daemon.clerk.issuer());
        let issuer = crate::server::remote::access::issuer_for(daemon, issuer, legacy);
        crate::server::remote::access::record_account(daemon, cancel, user, &issuer).await?;
    } else if cancel.is_cancelled() {
        return Err(ErrorObject::request_cancelled());
    }
    on_unless_chosen(daemon).await;
    Ok(RelaySignResult {
        host_id,
        x,
        y,
        name: crate::server::remote::host_name(daemon).await,
        signature: remote::base64url(&signature),
    })
}

/// The host key as the relay knows it.
pub(crate) async fn signer(daemon: &Daemon) -> Result<DpopKey, Error> {
    let key = crate::server::remote::host_key(daemon).await?;
    key.signer()
        .ok_or_else(|| Error::Protocol("the host key isn't P-256".to_owned()))
}

/// `relay/register`: registers a host's key with the relay under the user of the Clerk session
/// `token`: `signed`, another computer's from its `relay/sign`, else this host's, signed now. This
/// host's records the token's user as its account (0091), from the token the caller handed it,
/// never from the relay, turns `relay` on unless its user chose, and reconnects. What it does here
/// once the relay answered is detached from the request (`Agents::detached`); the wait for the relay
/// isn't. Answers why it couldn't, for people: a relay it couldn't reach as
/// [`ErrorKind::RelayUnreachable`].
pub(crate) async fn register(
    daemon: &Arc<Daemon>,
    token: &str,
    signed: Option<RelaySignResult>,
) -> Result<(), ErrorObject> {
    let own = signed.is_none();
    // An app still signed in to development doesn't take back a computer that moved (PLX-1465).
    if own && let Some(named) = crate::clerk::issuer_of(token) {
        crate::server::remote::access::refuse_going_back(daemon, &named)
            .await
            .map_err(ErrorObject::invalid_params)?;
    }
    let signed = if let Some(signed) = signed {
        signed
    } else {
        let token_hash = remote::base64url(&remote::sha256(token.as_bytes()));
        sign(daemon, &CancellationToken::new(), &token_hash, None, None).await?
    };
    let RelaySignResult {
        host_id,
        x,
        y,
        name,
        signature,
    } = signed;
    let body = json!({
        "hostId": host_id,
        "jwk": { "kty": "EC", "crv": "P-256", "x": x, "y": y },
        "name": name,
        "signature": signature,
    });
    let relay = &daemon.relay;
    let answered = http(&relay.url, "POST", "/v1/hosts", Some(token), Some(&body)).await;
    match answered {
        Ok((200, _)) => {
            info!(%host_id, own, "registered with the relay");
            if own {
                let user = crate::clerk::subject(token);
                let named = crate::clerk::issuer_of(token);
                let signing_in = Arc::clone(daemon);
                let work = async move {
                    let daemon = &signing_in;
                    if let Some(user) = user {
                        let issuer = crate::server::remote::access::issuer_for(
                            daemon,
                            named.as_deref(),
                            daemon.clerk.issuer(),
                        );
                        let go = CancellationToken::new();
                        crate::server::remote::access::record_account(daemon, &go, &user, &issuer)
                            .await?;
                        crate::server::remote::access::signed_in(daemon).await?;
                    }
                    daemon.relay.changed.notify_one();
                    Ok(())
                };
                daemon.agents.detached(work).await?;
            }
            Ok(())
        }
        Ok((401, _)) => Err(ErrorObject::invalid_params(SIGN_IN_REFUSED)),
        Ok((status, body)) => Err(ErrorObject::invalid_params(format!(
            "The relay answered {status}: {}",
            body["error"].as_str().unwrap_or("no reason")
        ))),
        Err(error) => Err(unreachable(&error)),
    }
}

/// `relay/hosts`: the hosts the user of the Clerk session `token` has on the relay, this one
/// marked, and those that left the account, as the relay says. An outage answers with its own
/// [`ErrorKind`], so an app can say what's down (PLX-1351). Anything else answers why not, for
/// people.
pub(crate) async fn hosts(daemon: &Daemon, token: &str) -> Result<RelayHostsResult, ErrorObject> {
    let own = signer(daemon).await.ok().map(|key| key.thumbprint());
    let relay = &daemon.relay;
    // Before the link is looked at and the list is read, so a change meanwhile counts as one since.
    let version = *relay.hosts_version.borrow();
    let watch = relay
        .get()
        .connected
        .map(|host_id| format!("{WATCH_HEADER}: {host_id}\r\n"))
        .unwrap_or_default();
    let headers = format!("Authorization: Bearer {token}\r\n{watch}");
    let path = "/v1/hosts";
    let answered = request(&relay.url, Roots::WithOs, "GET", path, Some(&headers), None).await;
    let body = match answered.map(|(status, body, _)| (status, body)) {
        Ok((200, body)) => body,
        Ok((401, _)) => return Err(ErrorObject::invalid_params(SIGN_IN_REFUSED)),
        Ok((503, body)) if body["error"] == "clerk_unreachable" => {
            return Err(ErrorObject::parallax(
                ErrorKind::ClerkUnreachable,
                "The relay can't reach Clerk to check this sign-in.",
            ));
        }
        Ok((status @ 500.., _)) => {
            return Err(ErrorObject::parallax(
                ErrorKind::RelayUnreachable,
                format!("The relay answered {status}."),
            ));
        }
        Ok((status, _)) => {
            return Err(ErrorObject::invalid_params(format!(
                "The relay answered {status}."
            )));
        }
        Err(error) => return Err(unreachable(&error)),
    };
    // The app asked sooner than this computer's own link would have.
    if relay.resume() {
        relay.changed.notify_one();
    }
    if !body["hosts"].is_array() {
        return Err(ErrorObject::invalid_params(
            "The relay's answer didn't list any hosts.",
        ));
    }
    Ok(RelayHostsResult {
        hosts: listed_hosts(&body, own.as_deref()),
        removed: removed_hosts(&body),
        version: (body["watching"] == true).then_some(version),
    })
}

/// The hosts that left the account, in the relay's answer `body`.
fn removed_hosts(body: &Value) -> Option<Vec<String>> {
    let ids = body["removed"].as_array()?.iter();
    Some(
        ids.filter_map(|id| id.as_str().map(str::to_owned))
            .collect(),
    )
}

/// The hosts in the relay's answer `body`, the one named `own` marked.
fn listed_hosts(body: &Value, own: Option<&str>) -> Vec<RelayHost> {
    body["hosts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|host| {
            let host_id = host["hostId"].as_str()?.to_owned();
            Some(RelayHost {
                this_computer: own == Some(host_id.as_str()),
                name: host["name"].as_str().unwrap_or_default().to_owned(),
                online: host["online"].as_bool().unwrap_or(false),
                usage: serde_json::from_value(host["usage"].clone()).ok(),
                host_id,
            })
        })
        .collect()
}

/// `relay/remove`: removes the user's host `host_id` from the relay, which frees its place. One
/// already gone counts as removed. Answers why not, for people.
pub(crate) async fn remove(daemon: &Daemon, token: &str, host_id: &str) -> Result<(), String> {
    let id_like = host_id.len() == 43
        && host_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !id_like {
        return Err("That isn't a host on the relay.".to_owned());
    }
    let path = format!("/v1/hosts/{host_id}");
    match http(&daemon.relay.url, "DELETE", &path, Some(token), None).await {
        Ok((200 | 404, _)) => {
            info!(%host_id, "removed a host from the relay");
            Ok(())
        }
        Ok((401, _)) => Err(SIGN_IN_REFUSED.to_owned()),
        Ok((status, _)) => Err(format!("The relay answered {status}.")),
        Err(error) => Err(cant_reach(&error)),
    }
}

/// How a connection to the relay ended, other than failing.
enum Ended {
    /// plxd is shutting down.
    Stopped,
    /// `relay` turned off.
    Off,
    /// The computer woke or changed networks, so the link may be dead.
    Moved,
    /// The relay link was up, then went. [`connected`] logged why.
    Lost(Lost),
}

/// The addresses this computer would reach the internet from now, IPv4 then IPv6. None when it has
/// no route. Connecting a UDP socket only picks the route, and sends nothing.
type Outward = (Option<IpAddr>, Option<IpAddr>);

fn outward() -> Outward {
    let from = |bind: &str, to: &str| {
        let socket = std::net::UdpSocket::bind(bind).ok()?;
        socket.connect(to).ok()?;
        Some(socket.local_addr().ok()?.ip())
    };
    (
        from("0.0.0.0:0", "1.1.1.1:443"),
        from("[::]:0", "[2606:4700:4700::1111]:443"),
    )
}

/// Whether the wall clock's jump from `before` to `now` means the computer slept. Timers on macOS
/// and Linux stop in sleep, so only the wall clock shows it. A clock set forward looks the same,
/// and one set back counts too: either costs a reconnect, which measures the clock against the
/// relay's again, as account sign-in needs.
fn slept(before: SystemTime, now: SystemTime) -> bool {
    let expected = before + LINK_CHECK;
    now.duration_since(expected)
        .unwrap_or_else(|behind| behind.duration())
        >= LINK_JUMP
}

/// Notices a wake or a change of network, the same way on every OS: with the wall clock and the
/// route to the internet, looked at every [`LINK_CHECK`], which sends nothing and needs no OS hook.
struct Link {
    tick: time::Interval,
    wall: SystemTime,
    outward: Outward,
    /// [`outward`], other than in tests.
    look: Box<dyn Fn() -> Outward + Send>,
}

impl Link {
    fn new(look: Box<dyn Fn() -> Outward + Send>) -> Self {
        let mut tick = time::interval_at(Instant::now() + LINK_CHECK, LINK_CHECK);
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
        Self {
            tick,
            wall: SystemTime::now(),
            outward: look(),
            look,
        }
    }

    /// Take the route the handshake starts on, since nothing looked while `relay` was off.
    fn start_over(&mut self) {
        self.wall = SystemTime::now();
        self.outward = (self.look)();
    }

    /// Waits for the computer to wake or change networks. Cancel safe.
    async fn changed(&mut self) {
        loop {
            self.tick.tick().await;
            let (wall, outward) = (SystemTime::now(), (self.look)());
            let woke = slept(self.wall, wall);
            let moved = outward != self.outward;
            self.wall = wall;
            self.outward = outward;
            if woke || moved {
                info!(woke, moved, "the link to the relay may have changed");
                return;
            }
        }
    }
}

/// The spare stream (0091), asked for while `remote` is on.
struct Spare {
    stop: CancellationToken,
    /// Whether the relay announced it. One it didn't by the end of a connection never will.
    opened: bool,
}

/// The ids of the streams plxd holds, shared with each stream's task.
type Held = Arc<Mutex<BTreeSet<String>>>;

/// What the control socket's [`STREAMS_HEADER`] says.
fn listed(held: &Held) -> String {
    let held = held.lock().unwrap_or_else(PoisonError::into_inner);
    held.iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join(",")
}

/// A stream's place in [`Held`], while its task runs. Giving it up says the stream is gone, which
/// the control socket passes on to the relay, unless `end` holds the relay's own close. The relay
/// then knows already, and `gone`, which travels on another socket, could overtake the stream's
/// last frames and end the client's end before they arrive (PLX-1456).
struct Holding {
    held: Held,
    gone: mpsc::UnboundedSender<String>,
    id: String,
    end: EndSlot,
}

impl Holding {
    fn new(held: Held, gone: mpsc::UnboundedSender<String>, id: &str, end: EndSlot) -> Self {
        held.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id.to_owned());
        Self {
            held,
            gone,
            id: id.to_owned(),
            end,
        }
    }
}

impl Drop for Holding {
    fn drop(&mut self) {
        self.held
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.id);
        let end = self.end.lock().unwrap_or_else(PoisonError::into_inner);
        if !matches!(*end, Some(StreamEnd::Closed { code: Some(_), .. })) {
            let _ = self.gone.send(std::mem::take(&mut self.id));
        }
    }
}

/// The clients' streams plxd holds. They outlive a control connection (PLX-1419), and end when
/// `relay` turns off, plxd stops, or their own sockets do.
struct Streams {
    stop: CancellationToken,
    held: Held,
    check: watch::Sender<()>,
    spare: Option<Spare>,
    /// Told when the spare stream is taken or ends.
    spare_done: mpsc::Sender<()>,
    spare_ended: mpsc::Receiver<()>,
    /// The ids of streams whose tasks ended, for the relay. No stream opens while control is down,
    /// so what waits for the next connection is bounded by the streams that were open, and the
    /// next connection's list has already left them out.
    gone: mpsc::UnboundedSender<String>,
    ended: mpsc::UnboundedReceiver<String>,
}

impl Streams {
    fn new(stop: &CancellationToken) -> Self {
        let (spare_done, spare_ended) = mpsc::channel(4);
        let (gone, ended) = mpsc::unbounded_channel();
        Self {
            stop: stop.child_token(),
            held: Held::default(),
            check: watch::channel(()).0,
            spare: None,
            spare_done,
            spare_ended,
            gone,
            ended,
        }
    }

    /// The link may have died: every stream answers a ping soon, and the spare, which has no client
    /// to lose, goes, so the relay can't hand it to the next client while it's dead. A spare a
    /// client took while control was down is that client's stream now, so it's only forgotten.
    fn doubt_link(&mut self) {
        self.check.send_replace(());
        while self.spare_ended.try_recv().is_ok() {
            self.spare = None;
        }
        if let Some(spare) = self.spare.take() {
            spare.stop.cancel();
        }
    }
}

impl Drop for Streams {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

/// The relay's close code when another plxd took this host's place.
const REPLACED: u16 = 4409;

/// Why a relay link was lost, as [`connected`] logs it.
#[derive(Debug)]
struct Lost {
    cause: &'static str,
    close_code: Option<u16>,
    close_reason: Option<String>,
    error: Error,
}

impl Lost {
    fn new(cause: &'static str, error: String) -> Self {
        Self {
            cause,
            close_code: None,
            close_reason: None,
            error: Error::Protocol(error),
        }
    }

    /// The relay closed the link: with its code and reason, such as 4409 when another plxd took
    /// this host's place, or with no frame.
    fn closed(frame: Option<tungstenite::protocol::CloseFrame>) -> Self {
        let error = "the relay closed the connection".to_owned();
        let Some(frame) = frame else {
            return Self::new("relay_closed", error);
        };
        Self {
            close_code: Some(frame.code.into()),
            close_reason: Some(frame.reason.to_string()),
            ..Self::new("relay_closed", error)
        }
    }

    fn from_socket(error: &tungstenite::Error) -> Self {
        use tungstenite::error::ProtocolError;
        let cause = match error {
            tungstenite::Error::Io(io) if io.kind() == io::ErrorKind::ConnectionReset => {
                "tcp_reset"
            }
            tungstenite::Error::Io(_) => "io_error",
            // The TCP connection ended in order, with no WebSocket close.
            tungstenite::Error::Protocol(ProtocolError::ResetWithoutClosingHandshake) => "tcp_eof",
            _ => "websocket_error",
        };
        Self::new(cause, error.to_string())
    }
}

/// Keeps plxd connected to the relay while `relay` is on, until `stop`.
pub(crate) async fn run(daemon: Arc<Daemon>, stop: CancellationToken) {
    let relay = &daemon.relay;
    let mut failures = 0_u32;
    let mut pushes = Pushes::new(daemon.log.head());
    let mut streams = Streams::new(&stop);
    let mut link = Link::new(Box::new(outward));
    loop {
        if !wanted(&daemon).await {
            relay.set(Status::default());
            // Unlinked: a new device's request waiting for approval goes too (0091).
            daemon.remote.access.clear();
            streams = Streams::new(&stop);
            tokio::select! {
                () = stop.cancelled() => return,
                () = relay.changed.notified() => continue,
            }
        }
        let started = Instant::now();
        let ended = connected(&daemon, &stop, &mut pushes, &mut streams, &mut link).await;
        let longest = longest_wait(&ended);
        let wait = match ended {
            Ok(Ended::Stopped) => return,
            Ok(Ended::Off) => {
                pushes.holds.clear();
                continue;
            }
            Ok(Ended::Moved) => {
                failures = 0;
                continue;
            }
            // Waits for `relay/register` here, or tries again on backoff, since another computer
            // may register this one with its `relay/sign` (PLX-1146).
            Err(Error::Refused) => {
                let problem = "This computer isn't registered with the relay yet. Sign in to Parallax to register it.";
                relay.set(Status {
                    problem: Some(problem.to_owned()),
                    unregistered: true,
                    ..Status::default()
                });
                failures += 1;
                Some(backoff(failures, longest))
            }
            Ok(Ended::Lost(lost)) => {
                if started.elapsed() >= STEADY {
                    failures = 0;
                }
                failures += 1;
                relay.set(Status {
                    problem: Some(offline(&lost.error)),
                    ..Status::default()
                });
                Some(backoff(failures, longest))
            }
            Err(error) => {
                warn!(%error, "could not connect to the relay");
                failures += 1;
                relay.set(Status {
                    problem: Some(offline(&error)),
                    ..Status::default()
                });
                Some(if matches!(error, Error::Paused) {
                    relay.pause()
                } else {
                    relay.resume();
                    backoff(failures, longest)
                })
            }
        };
        tokio::select! {
            () = stop.cancelled() => return,
            () = relay.changed.notified() => failures = 0,
            () = link.changed() => {
                failures = 0;
                streams.doubt_link();
            }
            () = time::sleep(wait.unwrap_or_default()), if wait.is_some() => {}
        }
    }
}

/// The longest [`backoff`] after a connection that `ended` this way.
fn longest_wait(ended: &Result<Ended, Error>) -> Duration {
    match ended {
        Err(Error::Refused) => MAX_BACKOFF,
        // Two plxds with one key would replace each other every few seconds.
        Ok(Ended::Lost(lost)) if lost.close_code == Some(REPLACED) => MAX_BACKOFF,
        _ => MAX_OFFLINE_BACKOFF,
    }
}

/// The wait after `failures` failures in a row: doubling from [`FIRST_BACKOFF`] up to `longest`,
/// then [`jittered`], so hosts don't reconnect in step.
fn backoff(failures: u32, longest: Duration) -> Duration {
    let full = FIRST_BACKOFF
        .saturating_mul(1 << failures.saturating_sub(1).min(16))
        .min(longest);
    jittered(full)
}

/// A random half to all of `full`.
fn jittered(full: Duration) -> Duration {
    let mut random = [0; 4];
    let _ = getrandom::fill(&mut random);
    let fraction = f64::from(u32::from_le_bytes(random)) / f64::from(u32::MAX);
    full.mul_f64(0.5 + fraction / 2.0)
}

/// One connection to the relay: opened with a proof of the host key, then streams, webhooks, and
/// pushes until it ends. Its end gets one line in `plxd.log`, with stable names so link losses per
/// day and their causes can be counted:
///
/// ```text
/// relay link lost cause=relay_closed lived_ms=990123 close_code=4409 close_reason="replaced" error="the relay closed the connection"
/// relay link closed cause=shutdown lived_ms=990123
/// ```
///
/// `relay link lost` is a link that was up and went. Its `cause` is `relay_closed`, `tcp_reset`,
/// `tcp_eof` (TCP ended with no WebSocket close), `ping_timeout` (nothing heard for a ping's
/// round), `io_error`, or `websocket_error`. `relay link closed` is plxd ending it, for a
/// `shutdown`, the setting going `off`, or a wake or network change (`moved`). Clients' streams
/// outlive the link (PLX-1419), so neither line means a client dropped. A failed handshake logs
/// `could not connect to the relay` unless the host is unregistered. An interrupted handshake
/// logs no connection failure.
async fn connected(
    daemon: &Arc<Daemon>,
    stop: &CancellationToken,
    pushes: &mut Pushes,
    streams: &mut Streams,
    link: &mut Link,
) -> Result<Ended, Error> {
    let key = signer(daemon).await?;
    let host_id = key.thumbprint();
    let url = &daemon.relay.url;
    // The time in milliseconds, signed: the relay takes each proof once, from 5 minutes behind its
    // clock to 30 s ahead, so there's no challenge to wait on and no pending socket a stranger can
    // push out. Signed by the relay's clock once it said this one is off.
    let held = Arc::clone(&streams.held);
    let handshake = |at: i64| {
        let signature = key.sign(host_message(&host_id, at).as_bytes());
        let proof = format!("{at}.{}", remote::base64url(&signature));
        let path = format!("/v1/hosts/{host_id}/host");
        let listed = listed(&held);
        async move {
            let headers = [(PROOF_HEADER, proof.as_str()), (STREAMS_HEADER, &listed)];
            let mut socket = websocket(url, &path, &headers).await?;
            let ready = next_json(&mut socket).await?;
            if ready["t"] != "ready" {
                return Err(Error::Protocol(
                    "the relay didn't accept the host key".to_owned(),
                ));
            }
            Ok((socket, (ready["check"] == true, ready["turn"] == true)))
        }
    };
    let timed = |at| async move {
        time::timeout(remote::REQUEST_TIMEOUT, handshake(at))
            .await
            .map_err(|_| Error::Protocol("the relay didn't answer in time".to_owned()))?
    };
    let relay = &daemon.relay;
    // A route change can strand the upgrade until its timeout. Watch the same signals as
    // an established link, including while waiting for ready or retrying a clock correction.
    link.start_over();
    let (socket, (checks, turn)) = {
        let opening = async {
            match timed(now_ms() + relay.clock_offset.load(Ordering::Relaxed)).await {
                Err(Error::Clock(relay_ms)) => {
                    timed(now_ms() + adopt_clock(relay, relay_ms)?).await
                }
                other => other,
            }
        };
        tokio::pin!(opening);
        let mut changed = false;
        loop {
            tokio::select! {
                biased;
                () = stop.cancelled() => return Ok(Ended::Stopped),
                () = link.changed() => {
                    streams.doubt_link();
                    return Ok(Ended::Moved);
                }
                () = relay.changed.notified() => {
                    if !wanted(daemon).await {
                        return Ok(Ended::Off);
                    }
                    changed = true;
                }
                result = &mut opening => {
                    // A registration during a failed attempt still wakes the retry in run.
                    if changed && result.is_err() {
                        relay.changed.notify_one();
                    }
                    break result?;
                }
            }
        }
    };
    let linked = now_connected(daemon, &host_id, checks, turn);
    let ended = serve(daemon, socket, &host_id, stop, pushes, streams, link).await;
    daemon.relay.set(Status::default());
    if matches!(ended, Ok(Ended::Moved) | Err(_)) {
        streams.doubt_link();
    }
    let lived_ms = u64::try_from(linked.elapsed().as_millis()).unwrap_or(u64::MAX);
    Ok(match ended {
        Ok(ended) => {
            let cause = match ended {
                Ended::Off => "off",
                Ended::Moved => "moved",
                Ended::Stopped | Ended::Lost(_) => "shutdown",
            };
            info!(cause = %cause, lived_ms, "relay link closed");
            ended
        }
        Err(lost) => {
            warn!(
                cause = %lost.cause,
                lived_ms,
                close_code = lost.close_code,
                close_reason = lost.close_reason.as_deref(),
                error = ?lost.error.to_string(),
                "relay link lost"
            );
            Ended::Lost(lost)
        }
    })
}

/// Says this computer is connected to the relay as `host_id`, since now. What the other computers
/// told it on an earlier connection stops counting first ([`reports`]).
fn now_connected(daemon: &Daemon, host_id: &str, checks: bool, turn: bool) -> Instant {
    info!(%host_id, "connected to the relay");
    daemon.relay.resume();
    daemon.relay.reports.start();
    daemon.remote.access.now_unanswered(BTreeMap::new());
    let since = Instant::now();
    daemon.relay.set(Status {
        connected: Some(host_id.to_owned()),
        checks,
        turn,
        since: Some(since),
        ..Status::default()
    });
    since
}

/// How many keys one removal statement names, which keeps it well under
/// [`remote::MAX_REMOVAL_BYTES`].
const MAX_REMOVALS: usize = 100;

/// How many statements from the relay wait while one is checked. The rest are dropped, and then
/// this computer asks everyone again before anything joins ([`Reports::lost`]).
const MAX_WAITING_REMOVALS: usize = 64;

/// The longest text frame plxd reads from the relay: a removal statement of
/// [`remote::MAX_REMOVAL_BYTES`], with each character escaped at worst.
const MAX_TEXT_FRAME: usize = 2 * remote::MAX_REMOVAL_BYTES + 64;

/// A queue of the relay's removal statements, checked one at a time until the sender drops. A relay
/// sending many therefore costs one task, a bounded amount of memory, and one store read at a time.
fn removal_queue(daemon: &Arc<Daemon>) -> mpsc::Sender<String> {
    let (queue, mut statements) = mpsc::channel::<String>(MAX_WAITING_REMOVALS);
    let daemon = Arc::clone(daemon);
    tokio::spawn(async move {
        while let Some(statement) = statements.recv().await {
            crate::server::remote::access::receive_statement(&daemon, &statement).await;
        }
    });
    queue
}

/// Queues `statement` unless it's too long or `queue` is full: whether it did. Nothing is copied
/// for one it refuses.
fn queue_removal(queue: &mpsc::Sender<String>, statement: &str) -> bool {
    if statement.len() > remote::MAX_REMOVAL_BYTES {
        debug!("ignored a statement too long to check");
        return false;
    }
    let Ok(place) = queue.try_reserve() else {
        debug!("dropped a statement: too many are waiting");
        return false;
    };
    place.send(statement.to_owned());
    true
}

/// Sends what's due of what this computer has to tell the others ([`reports`]). With no account to
/// sign for, removals are dropped, and other computers learn of them from a client.
async fn send_statements<S>(daemon: &Daemon, sink: &mut S) -> Result<(), tungstenite::Error>
where
    S: futures_util::Sink<Message, Error = tungstenite::Error> + Unpin,
{
    use crate::server::remote::access;
    let reports = &daemon.relay.reports;
    let Some(turn) = reports.turn() else {
        return Ok(());
    };
    let (keys, hosts) = (reports.removed(MAX_REMOVALS), reports.hosts(MAX_REMOVALS));
    let account = access::account(daemon).await;
    let statements = match (turn, account, signer(daemon).await.ok()) {
        (Turn::Report, _, _) => {
            let (ask, answers) = reports.take_report();
            access::report(daemon, ask, answers).await
        }
        (Turn::Removed, Some(account), Some(key)) => {
            vec![remote::signed_removal(&key, &account, &keys)]
        }
        (Turn::Hosts, Some(account), Some(key)) => {
            vec![remote::signed_host_removal(&key, &account, &hosts)]
        }
        (Turn::Removed | Turn::Hosts, _, _) => Vec::new(),
    };
    for statement in statements {
        let frame = json!({ "t": "removed", "statement": statement });
        sink.send(Message::text(frame.to_string())).await?;
        reports.count();
    }
    match turn {
        Turn::Removed => reports.told_removed(&keys),
        Turn::Hosts => reports.told_hosts(&hosts),
        Turn::Report => {}
    }
    Ok(())
}

/// Milliseconds since the epoch, by this computer's clock.
fn now_ms() -> i64 {
    let since = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
}

/// The relay's clock, in milliseconds, from its refusal of a proof for its time.
fn relay_clock<T>(response: &tungstenite::http::Response<T>) -> Option<i64> {
    response
        .headers()
        .get(TIME_HEADER)?
        .to_str()
        .ok()?
        .parse()
        .ok()
}

/// The next text frame as JSON.
async fn next_json(socket: &mut WebSocketStream<Stream>) -> Result<Value, Error> {
    loop {
        match socket.next().await {
            Some(Ok(Message::Text(text))) => {
                return Ok(serde_json::from_str(&text).unwrap_or(Value::Null));
            }
            Some(Ok(Message::Close(_))) | None => {
                return Err(Error::Protocol(
                    "the relay closed the connection".to_owned(),
                ));
            }
            Some(Ok(_)) => {}
            Some(Err(error)) => return Err(Error::Protocol(error.to_string())),
        }
    }
}

/// Serves an accepted connection until it ends.
#[expect(
    clippy::too_many_lines,
    reason = "one select over the relay's messages, plxd's events, and the spare stream"
)]
async fn serve(
    daemon: &Arc<Daemon>,
    socket: WebSocketStream<Stream>,
    host_id: &str,
    stop: &CancellationToken,
    pushes: &mut Pushes,
    streams: &mut Streams,
    link: &mut Link,
) -> Result<Ended, Lost> {
    let (mut sink, mut frames) = socket.split();
    let (replies, mut answered) = mpsc::channel::<String>(16);
    let removals = removal_queue(daemon);
    let local = local_listener(daemon);
    let mut events = daemon.log.watch();
    let mut publishing = daemon.relay.push_since.subscribe();
    pushes.publish(*publishing.borrow_and_update());
    pushes.catch_up(&daemon.log, Instant::now());
    // A spare asked for on the last connection that the relay didn't announce never will be.
    if streams.spare.as_ref().is_some_and(|spare| !spare.opened) {
        streams.spare = None;
    }
    let mut ping = ControlPing::new();
    let failed = |error: tungstenite::Error| Lost::from_socket(&error);
    // The webhook URLs this plxd serves, so the relay refuses the rest for free.
    let hooks = || async {
        let mut keys = if daemon.relay.webhooks.load(Ordering::Relaxed) {
            crate::schedules::hook_keys(daemon).await
        } else {
            Vec::new()
        };
        // The host can withdraw its URLs while the store is reading the tasks.
        if !daemon.relay.webhooks.load(Ordering::Relaxed) {
            keys.clear();
        }
        Message::text(json!({ "t": "hooks", "keys": keys }).to_string())
    };
    sink.send(hooks().await).await.map_err(failed)?;
    // The live guest links, so the relay counts their guests and refuses the rest (0108). The relay
    // forgets them when this socket closes, so none to send is none.
    let guests = || Message::text(daemon.guests.relay_frame());
    if daemon.guests.any_live() {
        sink.send(guests()).await.map_err(failed)?;
    }
    let ended = loop {
        // `remote` on with no spare asks for one; `remote` off closes it.
        match (serving(daemon).await, &streams.spare) {
            (true, None) => {
                streams.spare = Some(Spare {
                    stop: streams.stop.child_token(),
                    opened: false,
                });
                sink.send(Message::text(r#"{"t":"spare"}"#))
                    .await
                    .map_err(failed)?;
            }
            (false, Some(spare)) => {
                spare.stop.cancel();
                streams.spare = None;
            }
            _ => {}
        }
        let held = pushes.next_due();
        // In order, with the ping last: an answer that's waiting must count before a missed one is
        // judged, or a stall of one ping calls a live relay silent (PLX-1426).
        tokio::select! {
            biased;
            () = stop.cancelled() => break Ended::Stopped,
            () = daemon.relay.changed.notified() => {
                if !wanted(daemon).await {
                    break Ended::Off;
                }
            }
            Some(()) = streams.spare_ended.recv() => streams.spare = None,
            Some(stream) = streams.ended.recv() => {
                let gone = json!({ "t": "gone", "stream": stream }).to_string();
                sink.send(Message::text(gone)).await.map_err(failed)?;
            }
            () = link.changed() => return Ok(Ended::Moved),
            Some(reply) = answered.recv() => sink.send(Message::text(reply)).await.map_err(failed)?,
            () = daemon.relay.check_asked.notified() => {
                sink.send(Message::text(r#"{"t":"check"}"#)).await.map_err(failed)?;
            }
            () = daemon.relay.turn_asked.notified() => {
                for request in daemon.relay.turn_requests() {
                    sink.send(Message::text(request)).await.map_err(failed)?;
                }
            }
            () = daemon.relay.hooks_changed.notified() => {
                sink.send(hooks().await).await.map_err(failed)?;
            }
            () = daemon.relay.guests_changed.notified() => {
                sink.send(guests()).await.map_err(failed)?;
            }
            () = daemon.relay.reports.due() => {
                send_statements(daemon, &mut sink).await.map_err(failed)?;
            }
            Ok(()) = publishing.changed() => {
                pushes.publish(*publishing.borrow_and_update());
            }
            () = async {
                tokio::select! {
                    _ = events.changed() => {}
                    () = time::sleep_until(held.unwrap_or_else(Instant::now)), if held.is_some() => {}
                }
            } => {
                // Read first, since a new event may cancel a hold even when the timer wins.
                let now = Instant::now();
                let immediate = pushes.read(&daemon.log, now);
                for (run, state) in immediate.into_iter().chain(pushes.due(now)) {
                    let push = message(daemon, host_id, run, state).await;
                    // Sealing may have waited on the store while publishing was switched off.
                    if publishing.has_changed().unwrap_or(true) {
                        break;
                    }
                    sink.send(Message::text(push)).await.map_err(failed)?;
                    // An immediate approval may precede a new hold in the same batch.
                    if sent_state(state) != "needsYou" {
                        pushes.holds.remove(&run);
                    }
                }
            }
            frame = frames.next() => {
                ping.heard = true;
                daemon.relay.heard_at.store(now_ms(), Ordering::Relaxed);
                match frame {
                    Some(Ok(Message::Text(text))) => {
                        // No frame the relay sends plxd is this long, so none costs a parse.
                        let message: Value = if text.len() > MAX_TEXT_FRAME {
                            Value::Null
                        } else {
                            serde_json::from_str(&text).unwrap_or(Value::Null)
                        };
                        #[cfg(feature = "host-routing-proof")]
                        if message["t"] == "proof" {
                            if let Some(token) = message["token"].as_str() {
                                let carrier = host_proof::start(&daemon.relay.url, host_id, token, stop.child_token()).await;
                                *daemon.relay.proof.lock().await = carrier.ok();
                                host_proof::count_for(daemon);
                            }
                            continue;
                        }
                        let open = message["t"] == "open";
                        if message["t"] == "check" {
                            daemon.relay.check_answered(message);
                        } else if message["t"] == "turn" {
                            daemon.relay.turn_answered(message);
                        } else if message["t"] == "hosts" {
                            daemon.relay.hosts_changed();
                        } else if open && !serving(daemon).await {
                            debug!(stream = %message["stream"], "ignored a stream while remote is off");
                        } else if open {
                            // A hosted client's or guest's stream, while `hostedClient` is off, is
                            // never joined, nor a guest's for a link that isn't live, and the relay
                            // hears at once that it's gone (0108).
                            let mark = Mark::of(&message);
                            let dead_link = matches!(&mark, Mark::Guest(link) if daemon.guests.get(link).is_none());
                            if dead_link
                                || (mark.marked() && !crate::server::remote::hosted_on(daemon).await)
                            {
                                if let Some((id, _)) = stream_identity(&message) {
                                    info!(stream = id, dead_link, "refused a hosted client's or guest's stream");
                                    let gone = json!({ "t": "gone", "stream": id }).to_string();
                                    sink.send(Message::text(gone)).await.map_err(failed)?;
                                }
                                continue;
                            }
                            let daemon = Arc::clone(daemon);
                            let host_id = host_id.to_owned();
                            let (stop, done) = match &mut streams.spare {
                                Some(spare) if message["spare"] == true => {
                                    spare.opened = true;
                                    (spare.stop.clone(), Some(streams.spare_done.clone()))
                                }
                                _ => (streams.stop.clone(), None),
                            };
                            let held = Arc::clone(&streams.held);
                            let gone = streams.gone.clone();
                            let check = streams.check.subscribe();
                            let ties = (held, gone, check);
                            tokio::spawn(stream(daemon, host_id, message, local, stop, done, ties));
                        } else if message["t"] == "removed"
                            && let Some(statement) = message["statement"].as_str()
                            && !queue_removal(&removals, statement)
                        {
                            daemon.relay.reports.lost();
                        }
                    }
                    Some(Ok(Message::Binary(frame))) => {
                        let daemon = Arc::clone(daemon);
                        let replies = replies.clone();
                        tokio::spawn(async move {
                            if let Some(reply) = hook(&daemon, &frame).await {
                                let _ = replies.send(reply.to_string()).await;
                            }
                        });
                    }
                    Some(Ok(Message::Close(frame))) => return Err(Lost::closed(frame)),
                    None => {
                        return Err(Lost::new("tcp_eof", "the relay closed the connection".to_owned()));
                    }
                    Some(Ok(_)) => {}
                    Some(Err(error)) => return Err(failed(error)),
                }
            }
            due = ping.due() => {
                due?;
                sink.send(Message::text("ping")).await.map_err(failed)?;
            }
        }
    };
    // Closing can win the select before hooks_changed, including when both switches
    // changed together. Flush the empty allowlist before closing the control socket.
    if !daemon.relay.webhooks.load(Ordering::Relaxed) {
        let _ = sink.send(Message::text(r#"{"t":"hooks","keys":[]}"#)).await;
    }
    let _ = sink.close().await;
    Ok(ended)
}

/// Where this computer reaches its own remote listener.
fn local_listener(daemon: &Daemon) -> SocketAddr {
    let remote = &daemon.remote;
    SocketAddr::new(dialed(remote.address), remote.port)
}

/// `address` with an IPv4-mapped IPv6 address as plain IPv4, as relay streams are listed and looked
/// up, whichever family the listener's socket reports.
fn canonical(address: SocketAddr) -> SocketAddr {
    SocketAddr::new(address.ip().to_canonical(), address.port())
}

/// The address plxd dials its own listener on, when it binds `bound`: loopback for every address
/// or none named, which is also where a relay stream's connection comes from as the listener sees
/// it, so [`Relay::joined`] finds the stream (PLX-1629).
fn dialed(bound: Option<IpAddr>) -> IpAddr {
    match bound {
        Some(IpAddr::V6(ip)) if ip.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
        Some(ip) if !ip.is_unspecified() => ip,
        _ => IpAddr::V4(Ipv4Addr::LOCALHOST),
    }
}

/// Joins a client's stream, which the relay announced with `message`, to the remote listener at
/// `local`, until either ends or `stop`. The spare stream, with `spare` to say when it's taken or
/// ended, waits for the relay's `ready`, sent when a client joins it, before it dials `local`.
/// `held` lists it while this runs, `gone` hears when it ends, and `check` asks it to prove it's
/// alive.
async fn stream(
    daemon: Arc<Daemon>,
    host_id: String,
    message: Value,
    local: SocketAddr,
    stop: CancellationToken,
    spare: Option<mpsc::Sender<()>>,
    (held, gone, check): (Held, mpsc::UnboundedSender<String>, watch::Receiver<()>),
) {
    let Some((id, token)) = stream_identity(&message) else {
        return warn!("the relay announced a stream with a bad id or token");
    };
    let end = EndSlot::default();
    let holding = Holding::new(held, gone, id, Arc::clone(&end));
    let path = format!("/v1/hosts/{host_id}/streams/{id}?token={token}");
    let mut unused = spare.clone();
    let relay = &daemon.relay;
    let cut = CancellationToken::new();
    let joined = async {
        #[cfg(feature = "host-routing-proof")]
        let mut socket = if message["proof"] == true {
            let carrier = relay.proof.lock().await;
            carrier
                .as_ref()
                .ok_or_else(|| Error::Protocol("proof carrier unavailable".into()))?
                .open(id, token)
                .await?
        } else {
            websocket(&relay.url, &path, &[]).await?
        };
        #[cfg(not(feature = "host-routing-proof"))]
        let mut socket = websocket(&relay.url, &path, &[]).await?;
        let mut keepalive = Keepalive::new(check);
        if spare.is_some() || (cfg!(feature = "host-routing-proof") && message["proof"] == true) {
            loop {
                tokio::select! {
                    biased;
                    frame = socket.next() => {
                        keepalive.heard.store(true, Ordering::Relaxed);
                        match frame {
                            Some(Ok(Message::Text(text))) if text.as_str() == "ready" => break,
                            // Not waiting for the socket to end, which can take the relay 10 s.
                            Some(Ok(Message::Close(_)) | Err(_)) | None => {
                                return Err(Error::Protocol("the spare stream closed".to_owned()));
                            }
                            Some(Ok(_)) => {}
                        }
                    }
                    due = keepalive.due() => {
                        due?;
                        let ping = socket.send(Message::Ping(tungstenite::Bytes::new()));
                        ping.await.map_err(|error| Error::Protocol(error.to_string()))?;
                    }
                }
            }
            // Taken: the next client gets a new spare.
            if let Some(done) = unused.take() {
                let _ = done.send(()).await;
            }
        }
        // Bound first and listed canonical, so the listener knows a relay stream when it accepts.
        let out = if local.is_ipv4() {
            TcpSocket::new_v4()?
        } else {
            TcpSocket::new_v6()?
        };
        out.bind(SocketAddr::new(local.ip(), 0))?;
        let from = canonical(out.local_addr()?);
        relay.listed().insert(
            from,
            Arc::new(RelayStream {
                id: id.to_owned(),
                stop: stop.clone(),
                end: Arc::clone(&end),
                mark: Mark::of(&message),
                cut: cut.clone(),
            }),
        );
        let _listed = Listed { relay, from };
        let mut tcp = out.connect(local).await?;
        let _ = tcp.set_nodelay(true);
        let (mut piped, piping) = pipe(socket, Some(keepalive), Arc::clone(&end));
        let copied = tokio::io::copy_bidirectional_with_sizes(
            &mut piped,
            &mut tcp,
            MAX_STREAM_FRAME,
            MAX_STREAM_FRAME,
        )
        .await;
        // Even when the listener's side failed, what it wrote still goes, and the relay's answer to
        // the close decides `gone` (PLX-1456).
        drop(piped);
        let _ = piping.await;
        copied?;
        Ok::<_, Error>(())
    };
    tokio::select! {
        () = stop.cancelled() => {}
        () = cut.cancelled() => debug!(stream = id, "ended a marked relay stream"),
        joined = joined => if let Err(error) = joined {
            debug!(stream = id, %error, "a relay stream ended");
        }
    }
    drop(holding);
    // A spare that ended before a client took it is asked for again, after a pause so a relay
    // that keeps refusing it isn't asked in a loop. One that was stopped, even during the pause, is
    // already forgotten, and saying so could clear the spare after it.
    if let Some(done) = unused {
        tokio::select! {
            () = stop.cancelled() => {}
            () = time::sleep(FIRST_BACKOFF) => {
                let _ = done.send(()).await;
            }
        }
    }
}

/// A stream's id and one-time token go into a path, so accept only their alphabets.
fn stream_identity(message: &Value) -> Option<(&str, &str)> {
    let id = message["stream"].as_str()?;
    let token = message["token"].as_str()?;
    let plain = |text: &str, extra: &[u8]| {
        !text.is_empty()
            && text
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || extra.contains(&b))
    };
    (plain(id, b"-") && plain(token, b"-_")).then_some((id, token))
}

/// plxd's answer to a webhook frame from the relay: the head's JSON length (u32, big-endian), the
/// head, then the raw body, as relay/src/host.ts sends it. `None` for a frame that isn't one.
async fn hook(daemon: &Daemon, frame: &[u8]) -> Option<Value> {
    #[derive(Deserialize)]
    struct Head {
        id: String,
        method: String,
        path: String,
        headers: HashMap<String, String>,
    }
    let (length, rest) = frame.split_first_chunk::<4>()?;
    let length = usize::try_from(u32::from_be_bytes(*length)).ok()?;
    let head: Head = serde_json::from_slice(rest.get(..length)?).ok()?;
    let body = &rest[length..];
    let delivery = uuid::Uuid::parse_str(&head.id).ok()?;
    // A delivery may already be queued when we withdraw its URL. A 503 keeps such a
    // delivery in the relay's retry queue until publishing resumes or the delivery expires.
    let (status, answer) = if !daemon.relay.webhooks.load(Ordering::Relaxed) {
        (503, json!({ "error": "webhooks_disabled" }))
    } else if head.path.starts_with("/api/hooks/") {
        let headers = head
            .headers
            .into_iter()
            .map(|(name, value)| (name.to_ascii_lowercase(), value))
            .collect();
        let method = &head.method;
        crate::schedules::hook(daemon, method, &head.path, &headers, body, Some(delivery)).await
    } else {
        (404, json!({ "error": "hook_not_found" }))
    };
    Some(json!({ "t": "hook", "id": head.id, "status": status, "body": answer }))
}

/// The runs whose agent still waits on background work (a subagent, command, or Monitor) or on
/// pull requests plxd watches (PLX-777). A turn that ends while its run waits isn't done: the
/// agent usually wakes for what it waits on and carries on. If it doesn't, the run is done once
/// the wait clears and [`HOLD`] passes.
#[derive(Default)]
struct Waiting {
    background: HashSet<RunId>,
    watching: HashSet<RunId>,
}

impl Waiting {
    fn on(&self, run: RunId) -> bool {
        self.background.contains(&run) || self.watching.contains(&run)
    }
}

/// Puts `run` in `set` or takes it out.
fn mark(set: &mut HashSet<RunId>, run: RunId, on: bool) {
    if on {
        set.insert(run);
    } else {
        set.remove(&run);
    }
}

/// A push to send: the run and the state it reached.
type Push = (RunId, &'static str);

/// A push for a guest's message that waits on `run`'s thread (0108). The relay and the phone know no
/// such state, so it goes as `needsYou`, with a text of its own and `guest`, which keeps it from
/// replacing the thread's own notification.
const GUEST: &str = "guest";

/// A run's `done` or `failed` push, waiting out [`HOLD`].
struct Hold {
    /// The status it holds at: any other cancels it.
    status: AgentStatus,
    due: Instant,
}

/// What plxd has told the relay about runs, which outlives a connection, so a hold goes on through
/// a reconnect, and a run that waits still does.
struct Pushes {
    since: Option<u64>,
    /// The last event read: [`Pushes::read`] moves past each, so none goes twice.
    after: u64,
    waiting: Waiting,
    /// The runs whose last turn completed and that haven't gone again since.
    completed: HashSet<RunId>,
    holds: HashMap<RunId, Hold>,
}

impl Pushes {
    fn new(after: u64) -> Self {
        Self {
            since: Some(0),
            after,
            waiting: Waiting::default(),
            completed: HashSet::new(),
            holds: HashMap::new(),
        }
    }

    /// An off/on pair can happen entirely between connections. Cancel pending notifications,
    /// leaving the run's state intact so a later end to its last wait is still news.
    fn publish(&mut self, since: Option<u64>) {
        if self.since != since {
            self.holds.clear();
            self.since = since;
        }
    }

    /// The pushes to send now for the events after `after`, a run asking for approval, and the
    /// holds those events start and cancel.
    fn read(&mut self, log: &EventLog, now: Instant) -> Vec<Push> {
        let mut pushes = Vec::new();
        loop {
            let (holds, completed) = (&self.holds, &self.completed);
            let kept = |e: &Entry| {
                // A wait ending after re-enabling publication may finish an earlier turn.
                e.approvals
                    || match e.kind() {
                        "agent.background" | "pr.watches" | "agent.finished" | "guest.changed" => {
                            true
                        }
                        "agent.updated" => e.run.is_some_and(|run| {
                            holds.contains_key(&run) || completed.contains(&run)
                        }),
                        _ => false,
                    }
            };
            match log.next_matching(self.after, kept) {
                Ok((Some(entry), seq)) => {
                    self.after = seq;
                    let push = self.apply(&entry.event(), now);
                    if self.since.is_some_and(|since| entry.seq > since) {
                        pushes.extend(push);
                    } else {
                        // Keep state, but never send or hold an alert for a muted event.
                        self.holds.clear();
                    }
                }
                Ok((None, head)) => {
                    self.after = head;
                    return pushes;
                }
                // What a hold waited to hear may be among what's gone, so it can't say.
                Err(_) => {
                    self.after = log.head();
                    self.holds.clear();
                    self.completed.clear();
                    return pushes;
                }
            }
        }
    }

    /// Reads what happened while no socket was open. A held run follows it, and `waiting` stays
    /// right, but nothing else that happened then is pushed: it would all arrive at once, late.
    fn catch_up(&mut self, log: &EventLog, now: Instant) {
        let held: HashSet<RunId> = self.holds.keys().copied().collect();
        self.read(log, now);
        self.holds.retain(|run, _| held.contains(run));
    }

    /// Takes in `event`: the push it sends at once, if any.
    fn apply(&mut self, event: &ParallaxEvent, now: Instant) -> Option<Push> {
        match event {
            ParallaxEvent::AgentBackground { run_id, tasks } => {
                let was = self.waiting.on(*run_id);
                mark(&mut self.waiting.background, *run_id, !tasks.is_empty());
                self.wait_changed(*run_id, was, now);
            }
            ParallaxEvent::PrWatches { run_id, urls } => {
                let was = self.waiting.on(*run_id);
                mark(&mut self.waiting.watching, *run_id, !urls.is_empty());
                self.wait_changed(*run_id, was, now);
            }
            ParallaxEvent::AgentUpdated { run_id, state } => {
                if state.status != AgentStatus::Completed {
                    self.completed.remove(run_id);
                }
                if self
                    .holds
                    .get(run_id)
                    .is_some_and(|hold| hold.status != state.status)
                {
                    self.holds.remove(run_id);
                }
            }
            ParallaxEvent::AgentFinished { run_id, outcome } => {
                let done = matches!(outcome, AgentOutcome::Completed { .. });
                mark(&mut self.completed, *run_id, done);
                let status = match outcome {
                    AgentOutcome::Completed { .. } if !self.waiting.on(*run_id) => {
                        Some(AgentStatus::Completed)
                    }
                    AgentOutcome::Failed { .. } => Some(AgentStatus::Failed),
                    _ => None,
                };
                if let Some(status) = status {
                    let due = now + HOLD;
                    self.holds.insert(*run_id, Hold { status, due });
                } else {
                    self.holds.remove(run_id);
                }
            }
            // A compacted turn repeats requests that were already pushed.
            ParallaxEvent::AgentOutput {
                run_id,
                items,
                compacted: None,
                ..
            } if items
                .iter()
                .any(|item| matches!(item, AgentOutputItem::ApprovalRequested { .. })) =>
            {
                self.holds.remove(run_id);
                return Some((*run_id, "needsYou"));
            }
            ParallaxEvent::GuestChanged {
                run_id,
                suggested: true,
            } => return Some((*run_id, GUEST)),
            _ => {}
        }
        None
    }

    /// What `run`'s waiting means now, `was` being whether it waited before this event. A run
    /// that waits isn't done, though a failure is news whatever it waits on, and its hold ends only
    /// when the run goes again, as the phone's does. A completed run's last wait clearing may bring
    /// no new turn, as when its CLI exits, so that starts a hold, which a new turn cancels.
    fn wait_changed(&mut self, run: RunId, was: bool, now: Instant) {
        if self.waiting.on(run) {
            if self
                .holds
                .get(&run)
                .is_some_and(|hold| hold.status == AgentStatus::Completed)
            {
                self.holds.remove(&run);
            }
        } else if was && self.completed.contains(&run) {
            let status = AgentStatus::Completed;
            let due = now + HOLD;
            self.holds.insert(run, Hold { status, due });
        }
    }

    /// When the next hold ends.
    fn next_due(&self) -> Option<Instant> {
        self.holds.values().map(|hold| hold.due).min()
    }

    /// The pushes whose holds ended by `now`. The caller removes each once it's sent.
    fn due(&self, now: Instant) -> Vec<Push> {
        self.holds
            .iter()
            .filter(|(_, hold)| hold.due <= now)
            .map(|(run, hold)| {
                let state = if hold.status == AgentStatus::Failed {
                    "failed"
                } else {
                    "done"
                };
                (*run, state)
            })
            .collect()
    }
}

/// What tells the relay that `run` reached `state`, with its title and text sealed for the phone,
/// or with neither when they can't be read, so the phone shows the relay's fixed text.
async fn message(daemon: &Daemon, host_id: &str, run: RunId, state: &str) -> String {
    let mut push = json!({ "t": "push", "run": run.to_string(), "state": sent_state(state) });
    if state == GUEST {
        push["guest"] = true.into();
    }
    if let Some(sealed) = sealed(daemon, host_id, run, state).await {
        push["sealed"] = sealed.into();
    } else {
        debug!(%run, "this push goes with the fixed text only");
    }
    push.to_string()
}

/// `state` as the relay takes it.
fn sent_state(state: &str) -> &str {
    if state == GUEST { "needsYou" } else { state }
}

/// How many of a run's newest events are searched for its last reply, as the phone does.
const REPLY_EVENTS: usize = 200;
const REPLY_BYTES: usize = 1 << 20;

/// `run`'s title and the start of its last reply, sealed with this host's push key (0100).
async fn sealed(daemon: &Daemon, host_id: &str, run: RunId, state: &str) -> Option<String> {
    let title = daemon
        .reader
        .run(&CancellationToken::new(), move |db| {
            let thread = db.get_thread(run.into()).map_err(|e| store_error(&e))?;
            let row = db.get_run(run.into()).map_err(|e| store_error(&e))?;
            Ok(thread
                .and_then(|thread| thread.fields.title)
                .or_else(|| row.map(|row| seal::first_line(&row.fields.prompt))))
        })
        .await
        .ok()??;
    let log = Arc::clone(&daemon.log);
    let data_dir = daemon.data_dir.root().to_owned();
    let (key, reply) = tokio::task::spawn_blocking(move || {
        let key = remote::push_key(&data_dir).ok()?;
        let head = log.head();
        let (entries, _) = log
            .run_events_before(run, head + 1, REPLY_EVENTS, REPLY_BYTES, None)
            .ok()?;
        Some((
            key,
            seal::last_reply(entries.iter().map(|e| e.event().into_owned())),
        ))
    })
    .await
    .ok()??;
    let text = seal::text_for(state, reply);
    seal::seal(
        &key,
        host_id,
        &run.to_string(),
        sent_state(state),
        &title,
        &text,
    )
}

#[cfg(test)]
mod tests {
    use parallax_protocol::{AgentBackgroundKind, AgentBackgroundTask, AgentFailureKind};

    use super::*;

    #[test]
    fn plxd_dials_its_listener_on_loopback_when_it_binds_every_address() {
        let ip = |text: &str| text.parse::<IpAddr>().unwrap();
        assert_eq!(dialed(None), ip("127.0.0.1"));
        assert_eq!(dialed(Some(ip("0.0.0.0"))), ip("127.0.0.1"));
        assert_eq!(dialed(Some(ip("::"))), ip("::1"));
        assert_eq!(dialed(Some(ip("127.0.0.1"))), ip("127.0.0.1"));
        assert_eq!(dialed(Some(ip("192.168.1.5"))), ip("192.168.1.5"));
    }

    /// A computer that slept keeps the time it connected, over a link that died meanwhile.
    #[test]
    fn a_link_that_went_quiet_is_not_settled() {
        let relay = Relay::new(String::new());
        let settled = || relay.is_settled(Duration::ZERO);
        assert!(!settled(), "it never connected");
        relay.set(Status {
            connected: Some("here".to_owned()),
            since: Some(Instant::now()),
            ..Status::default()
        });
        assert!(settled());
        assert!(!relay.is_settled(Duration::from_mins(1)), "it just did");
        let quiet = i64::try_from((3 * PING).as_millis()).unwrap();
        relay.heard_at.store(now_ms() - quiet, Ordering::Relaxed);
        assert!(!settled());
    }

    /// An app that waits for word of a change (PLX-2016) would otherwise wait on a link that's gone.
    #[test]
    fn losing_the_link_counts_as_a_change_of_the_list() {
        let relay = Relay::new(String::new());
        let version = || *relay.hosts_version.borrow();
        relay.set(Status {
            connected: Some("here".to_owned()),
            ..Status::default()
        });
        assert_eq!(version(), 0);
        relay.set(Status::default());
        assert_eq!(version(), 1);
        relay.set(Status::default());
        assert_eq!(version(), 1, "it was gone already");
    }

    #[test]
    fn only_an_unknown_or_replaced_host_waits_minutes_to_reconnect() {
        let closed = |code: u16| {
            Lost::closed(Some(tungstenite::protocol::CloseFrame {
                code: code.into(),
                reason: "".into(),
            }))
        };
        let silent = || Lost::new("ping_timeout", "the relay stopped answering".to_owned());
        let unreachable = || Error::Protocol("the relay didn't answer in time".to_owned());
        for (ended, longest) in [
            (Err(Error::Refused), MAX_BACKOFF),
            (Ok(Ended::Lost(closed(REPLACED))), MAX_BACKOFF),
            // Cloudflare restarting, as in a deploy.
            (Ok(Ended::Lost(closed(1001))), MAX_OFFLINE_BACKOFF),
            (Ok(Ended::Lost(silent())), MAX_OFFLINE_BACKOFF),
            (Err(unreachable()), MAX_OFFLINE_BACKOFF),
        ] {
            assert_eq!(longest_wait(&ended), longest);
            // Long into an outage, the jitter keeps a wait between half the longest and all of it.
            let wait = backoff(40, longest);
            assert!(wait >= longest / 2 && wait <= longest, "{wait:?}");
        }
        assert!(backoff(1, MAX_OFFLINE_BACKOFF) <= FIRST_BACKOFF);
    }

    /// A log, the pushes reading it, one run's events, and a clock moved by hand.
    struct Fixture {
        log: EventLog,
        pushes: Pushes,
        run: RunId,
        now: Instant,
    }

    impl Fixture {
        fn new() -> Self {
            let log = EventLog::new(100);
            let pushes = Pushes::new(log.head());
            Self {
                log,
                pushes,
                run: RunId::generate(),
                now: Instant::now(),
            }
        }

        fn log(&self, event: ParallaxEvent) {
            self.log
                .append_in_memory(jiff::Timestamp::now(), None, event);
        }

        /// Logs `event` and reads it: the states pushed at once.
        fn see(&mut self, event: ParallaxEvent) -> Vec<String> {
            self.log(event);
            let pushes = self.pushes.read(&self.log, self.now);
            pushes
                .iter()
                .map(|(_, state)| (*state).to_owned())
                .collect()
        }

        /// Moves on by `by`: the states of the holds that ended, each sent.
        fn wait(&mut self, by: Duration) -> Vec<String> {
            self.now += by;
            let due = self.pushes.due(self.now);
            for (run, _) in &due {
                self.pushes.holds.remove(run);
            }
            due.iter().map(|(_, state)| (*state).to_owned()).collect()
        }

        fn completed(&self) -> ParallaxEvent {
            ParallaxEvent::AgentFinished {
                run_id: self.run,
                outcome: AgentOutcome::Completed { result: None },
            }
        }

        fn failed(&self) -> ParallaxEvent {
            ParallaxEvent::AgentFinished {
                run_id: self.run,
                outcome: AgentOutcome::Failed {
                    failure: AgentFailureKind::SpawnFailed,
                    message: "no CLI".to_owned(),
                },
            }
        }

        fn status(&self, status: &str) -> ParallaxEvent {
            ParallaxEvent::AgentUpdated {
                run_id: self.run,
                state: serde_json::from_value(json!({
                    "status": status,
                    "accountId": "a",
                    "updatedAt": "2026-01-01T00:00:00Z",
                }))
                .unwrap(),
            }
        }

        fn background(&self, on: bool) -> ParallaxEvent {
            ParallaxEvent::AgentBackground {
                run_id: self.run,
                tasks: on
                    .then(|| AgentBackgroundTask {
                        task_id: "t1".to_owned(),
                        kind: AgentBackgroundKind::Monitor,
                        description: "Watching the build".to_owned(),
                        call_id: None,
                    })
                    .into_iter()
                    .collect(),
            }
        }

        fn watches(&self, on: bool) -> ParallaxEvent {
            ParallaxEvent::PrWatches {
                run_id: self.run,
                urls: on
                    .then(|| "https://github.com/o/r/pull/1".to_owned())
                    .into_iter()
                    .collect(),
            }
        }

        fn approval(&self) -> ParallaxEvent {
            serde_json::from_value(json!({
                "kind": "agent.output",
                "runId": self.run,
                "items": [{
                    "kind": "approvalRequested",
                    "approvalId": "01a0f1c2-3d4e-7f50-8a61-7b8c9d0e1f21",
                    "toolName": "Bash",
                    "input": {},
                    "expiresAt": "2026-01-01T00:00:00Z",
                }],
            }))
            .unwrap()
        }
    }

    const NOTHING: [String; 0] = [];
    const JUST_UNDER: Duration = HOLD.saturating_sub(Duration::from_secs(1));

    #[test]
    fn a_links_end_cuts_its_own_streams_alone() {
        let relay = Relay::new(DEFAULT_URL.to_owned());
        let marks = [
            Mark::Guest("a".to_owned()),
            Mark::Guest("b".to_owned()),
            Mark::Hosted,
            Mark::None,
        ];
        let streams: Vec<_> = marks
            .into_iter()
            .enumerate()
            .map(|(port, mark)| {
                let stream = Arc::new(RelayStream {
                    id: port.to_string(),
                    stop: CancellationToken::new(),
                    end: EndSlot::default(),
                    mark,
                    cut: CancellationToken::new(),
                });
                let from = SocketAddr::from(([127, 0, 0, 1], u16::try_from(port).unwrap() + 1));
                relay.listed().insert(from, Arc::clone(&stream));
                stream
            })
            .collect();
        relay.cut_guest("a");
        let cut: Vec<_> = streams.iter().map(|s| s.cut.is_cancelled()).collect();
        assert_eq!(cut, [true, false, false, false]);
    }

    #[test]
    fn an_open_frame_marks_its_stream_and_a_guest_mark_wins() {
        let mark = |open: Value| Mark::of(&open);
        assert_eq!(mark(json!({ "t": "open", "stream": "s" })), Mark::None);
        assert_eq!(mark(json!({ "client": "hosted" })), Mark::Hosted);
        assert_eq!(
            mark(json!({ "client": "other", "guest": null })),
            Mark::None
        );
        let guest = Mark::Guest("link".to_owned());
        assert_eq!(mark(json!({ "guest": "link" })), guest);
        assert_eq!(mark(json!({ "client": "hosted", "guest": "link" })), guest);
        assert_eq!(mark(json!({ "guest": 7 })), Mark::Guest(String::new()));
        assert!(!Mark::None.marked() && Mark::Hosted.marked() && guest.marked());
    }

    #[test]
    fn a_run_that_stays_finished_or_failed_pushes_once_when_the_hold_ends() {
        let mut f = Fixture::new();
        assert_eq!(f.see(f.completed()), NOTHING);
        // The state saved with `agent.finished` isn't the run going again.
        assert_eq!(f.see(f.status("completed")), NOTHING);
        assert_eq!(f.wait(JUST_UNDER), NOTHING);
        assert_eq!(f.wait(Duration::from_secs(1)), ["done"]);
        assert_eq!(f.wait(HOLD), NOTHING);
        assert_eq!(f.pushes.next_due(), None);

        assert_eq!(f.see(f.failed()), NOTHING);
        assert_eq!(f.pushes.next_due(), Some(f.now + HOLD));
        assert_eq!(f.wait(HOLD), ["failed"]);
    }

    #[test]
    fn a_run_going_again_within_the_hold_cancels_it() {
        let mut f = Fixture::new();
        let again = [
            f.status("running"),
            f.status("waiting"),
            f.background(true),
            f.watches(true),
        ];
        for event in again {
            assert_eq!(f.see(f.completed()), NOTHING);
            assert_eq!(f.see(event), NOTHING);
            assert_eq!(f.wait(HOLD), NOTHING);
            // Back as it was for the next.
            assert_eq!(f.see(f.background(false)), NOTHING);
            assert_eq!(f.see(f.watches(false)), NOTHING);
        }

        // Finished again later, the hold starts over.
        assert_eq!(f.see(f.completed()), NOTHING);
        assert_eq!(f.wait(JUST_UNDER), NOTHING);
        assert_eq!(f.see(f.status("running")), NOTHING);
        assert_eq!(f.see(f.completed()), NOTHING);
        assert_eq!(f.wait(JUST_UNDER), NOTHING);
        assert_eq!(f.wait(Duration::from_secs(1)), ["done"]);
    }

    #[test]
    fn an_approval_request_pushes_at_once_and_ends_the_hold() {
        let mut f = Fixture::new();
        assert_eq!(f.see(f.completed()), NOTHING);
        assert_eq!(f.see(f.approval()), ["needsYou"]);
        assert_eq!(f.wait(HOLD), NOTHING);
    }

    #[test]
    fn a_guests_message_pushes_at_once_and_leaves_the_hold() {
        let mut f = Fixture::new();
        assert_eq!(f.see(f.completed()), NOTHING);
        let changed = |suggested| ParallaxEvent::GuestChanged {
            run_id: f.run,
            suggested,
        };
        let (arrived, answered) = (changed(true), changed(false));
        assert_eq!(f.see(arrived), [GUEST]);
        assert_eq!(f.see(answered), NOTHING);
        assert_eq!(f.wait(HOLD), ["done"]);
    }

    #[test]
    fn a_turn_that_ends_while_its_run_waits_is_not_done() {
        let mut f = Fixture::new();
        f.see(f.background(true));
        f.see(f.completed());
        assert_eq!(f.wait(HOLD), NOTHING, "a Monitor still runs");
        f.see(f.background(false));
        f.see(f.watches(true));
        f.see(f.completed());
        assert_eq!(f.wait(HOLD), NOTHING, "a pull request is still watched");
        f.see(f.watches(false));
        f.see(f.completed());
        assert_eq!(f.wait(HOLD), ["done"]);
        // A failure is news whatever the run waits on, unless the run goes again.
        f.see(f.background(true));
        f.see(f.failed());
        f.see(f.watches(true));
        assert_eq!(f.wait(HOLD), ["failed"]);
        f.see(f.failed());
        f.see(f.status("running"));
        assert_eq!(f.wait(HOLD), NOTHING);
    }

    #[test]
    fn publishing_resumes_with_waits_preserved_and_disabled_events_skipped() {
        let mut f = Fixture::new();
        f.see(f.background(true));
        f.pushes.publish(None);
        f.see(f.completed());
        assert_eq!(f.see(f.approval()), NOTHING);
        f.log(f.watches(true)); // The socket was down when this watch began.
        f.log(f.failed());
        f.pushes.publish(Some(f.log.head()));
        f.see(f.completed());
        assert!(f.pushes.waiting.background.contains(&f.run));
        assert_eq!(f.wait(HOLD), NOTHING, "a Monitor and a watch are active");
        f.see(f.background(false));
        assert_eq!(f.wait(HOLD), NOTHING, "the watch is still active");
        f.see(f.watches(false));
        assert_eq!(f.wait(HOLD), ["done"]);

        f.see(f.background(true));
        f.pushes.publish(None);
        f.log(f.background(false));
        f.pushes.publish(Some(f.log.head()));
        f.see(f.completed());
        assert_eq!(f.wait(HOLD), ["done"], "the Monitor stopped while off");
    }

    #[test]
    fn only_a_last_wait_ending_after_reenable_sends_done() {
        let mut f = Fixture::new();
        f.see(f.watches(true));
        f.see(f.completed());
        f.pushes.publish(None);
        f.pushes.publish(Some(f.log.head()));
        f.see(f.watches(false));
        assert_eq!(f.wait(HOLD), ["done"]);

        f.see(f.watches(true));
        f.pushes.publish(None);
        f.log(f.completed());
        f.log(f.watches(false));
        f.pushes.publish(Some(f.log.head()));
        f.pushes.read(&f.log, f.now);
        assert_eq!(f.wait(HOLD), NOTHING);
    }

    #[test]
    fn a_reconnect_keeps_holds_and_waiting_and_sends_nothing_old() {
        let mut f = Fixture::new();
        let held = f.run;
        assert_eq!(f.see(f.completed()), NOTHING);

        // While the socket is down, a second run starts waiting, asks for approval, and finishes.
        f.run = RunId::generate();
        f.log(f.watches(true));
        f.log(f.approval());
        f.log(f.completed());
        f.pushes.catch_up(&f.log, f.now);
        assert_eq!(
            f.pushes.holds.len(),
            1,
            "what happened meanwhile isn't pushed"
        );
        assert!(f.pushes.holds.contains_key(&held));
        // Its waiting is still known, so its next turn isn't done.
        assert_eq!(f.see(f.completed()), NOTHING);
        assert_eq!(f.pushes.holds.len(), 1);

        // The first run's hold ends on the new connection, and only once.
        assert_eq!(f.wait(HOLD), ["done"]);
        f.pushes.catch_up(&f.log, f.now);
        assert_eq!(f.wait(HOLD), NOTHING);

        // A held run that goes again while the socket is down doesn't push.
        f.run = held;
        assert_eq!(f.see(f.completed()), NOTHING);
        f.log(f.status("running"));
        f.pushes.catch_up(&f.log, f.now);
        assert_eq!(f.wait(HOLD), NOTHING);
    }

    #[test]
    fn a_completed_run_whose_last_wait_clears_is_done_with_no_new_turn() {
        let mut f = Fixture::new();
        f.see(f.background(true));
        f.see(f.watches(true));
        f.see(f.completed());
        assert_eq!(f.wait(HOLD), NOTHING);
        f.see(f.background(false));
        assert_eq!(f.wait(HOLD), NOTHING, "a pull request is still watched");
        f.see(f.watches(false));
        assert_eq!(f.wait(JUST_UNDER), NOTHING);
        assert_eq!(f.wait(Duration::from_secs(1)), ["done"]);
        // Empty again, nothing cleared.
        f.see(f.watches(false));
        assert_eq!(f.wait(HOLD), NOTHING);
        // A hold cancelled by a wait starts over when that wait clears.
        f.see(f.completed());
        f.see(f.background(true));
        f.see(f.background(false));
        assert_eq!(f.wait(HOLD), ["done"]);
        // The agent woke within the hold.
        f.see(f.background(true));
        f.see(f.background(false));
        f.see(f.status("running"));
        assert_eq!(f.wait(HOLD), NOTHING);
        // A run going again isn't tracked: its next finish decides.
        f.see(f.background(true));
        f.see(f.background(false));
        assert_eq!(f.wait(HOLD), NOTHING);
    }

    /// Both ends of a socket to the relay, in memory.
    async fn socket() -> (WebSocketStream<Stream>, WebSocketStream<Stream>) {
        let (plxd, relay) = tokio::io::duplex(4096);
        let end = |io: DuplexStream, role| {
            WebSocketStream::from_raw_socket(Box::new(io) as Stream, role, None)
        };
        (
            end(plxd, tungstenite::protocol::Role::Client).await,
            end(relay, tungstenite::protocol::Role::Server).await,
        )
    }

    /// What outlasts a connection in `serve`, on a computer that never moves.
    fn lasting(stop: &CancellationToken) -> (Streams, Link) {
        (Streams::new(stop), Link::new(Box::new(|| (None, None))))
    }

    /// The relay's next frame other than a ping, which it answers as its object does.
    async fn next_frame(relay: &mut WebSocketStream<Stream>) -> Value {
        loop {
            let frame = relay.next().await.expect("a frame").unwrap();
            if frame.to_text().is_ok_and(|text| text == "ping") {
                relay.send(Message::text("pong")).await.unwrap();
            } else {
                return serde_json::from_str(frame.to_text().unwrap()).unwrap();
            }
        }
    }

    /// A stream's plxd end and the relay's, joined by `pipe`, with `check` to ask for a ping now.
    async fn piped() -> (DuplexStream, WebSocketStream<Stream>, watch::Sender<()>) {
        let (plxd, relay) = socket().await;
        let (check, watched) = watch::channel(());
        let end = EndSlot::default();
        (
            pipe(plxd, Some(Keepalive::new(watched)), end).0,
            relay,
            check,
        )
    }

    /// Reads `relay` for `time`, as the runtime does: a ping gets a pong. Answers how many came.
    async fn answer_pings(relay: &mut WebSocketStream<Stream>, time: Duration) -> usize {
        let mut pings = 0;
        let _ = time::timeout(time, async {
            while let Some(Ok(frame)) = relay.next().await {
                pings += usize::from(frame.is_ping());
                // tungstenite queues the pong; a flush sends it.
                relay.flush().await.unwrap();
            }
        })
        .await;
        pings
    }

    #[tokio::test(start_paused = true)]
    async fn a_stream_that_answers_stays_and_one_that_stops_ends_within_two_pings() {
        let (mut plxd, mut relay, check) = piped().await;
        // An upgraded client's relay socket has no control link to trigger a check.
        drop(check);
        assert_eq!(answer_pings(&mut relay, STREAM_PING * 5 / 2).await, 2);
        plxd.write_all(b"hi").await.unwrap();
        plxd.flush().await.unwrap();
        assert_eq!(relay.next().await.unwrap().unwrap().into_data(), &b"hi"[..]);

        // Silent now. `relay` stays open, as a socket on a dead link does.
        let started = Instant::now();
        let mut read = [0; 1];
        assert!(!matches!(plxd.read(&mut read).await, Ok(read) if read > 0));
        assert!(
            started.elapsed() <= STREAM_PING * 2,
            "{:?}",
            started.elapsed()
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_check_gives_a_stream_little_time_to_answer() {
        let (mut plxd, mut relay, check) = piped().await;
        check.send_replace(());
        assert_eq!(answer_pings(&mut relay, STREAM_CHECK / 2).await, 1);
        // It answered, so it lives on.
        assert_eq!(answer_pings(&mut relay, STREAM_CHECK).await, 1);

        check.send_replace(());
        let started = Instant::now();
        let mut read = [0; 1];
        assert!(!matches!(plxd.read(&mut read).await, Ok(read) if read > 0));
        assert!(started.elapsed() <= STREAM_CHECK, "{:?}", started.elapsed());
    }

    #[tokio::test(start_paused = true)]
    async fn a_stream_plxd_closes_is_gone_only_when_the_relay_never_answers_the_close() {
        for answers in [true, false] {
            let (plxd, mut relay) = socket().await;
            let (_check, watched) = watch::channel(());
            let end = EndSlot::default();
            let (mut ours, _) = pipe(plxd, Some(Keepalive::new(watched)), Arc::clone(&end));
            let (gone, mut told) = mpsc::unbounded_channel();
            let holding = Holding::new(Held::default(), gone, "s", Arc::clone(&end));
            ours.write_all(b"answer").await.unwrap();
            ours.shutdown().await.unwrap();
            let frame = relay.next().await.unwrap().unwrap();
            assert_eq!(frame.into_data(), &b"answer"[..]);
            if answers {
                // As the stream's object does, once it passed the answer on.
                let closed = tungstenite::protocol::CloseFrame {
                    code: 1000.into(),
                    reason: "closed".into(),
                };
                relay.close(Some(closed)).await.unwrap();
            }
            // The stream's task ends with the byte stream, and gives up its place.
            let _ = ours.read_to_end(&mut Vec::new()).await;
            drop(holding);
            assert_eq!(told.try_recv().is_ok(), !answers, "answered: {answers}");
        }
    }

    #[test]
    fn only_a_big_jump_of_the_wall_clock_counts_as_a_wake() {
        let before = SystemTime::now();
        assert!(!slept(before, before + LINK_CHECK));
        assert!(!slept(
            before,
            before + LINK_CHECK + LINK_JUMP - Duration::from_secs(1)
        ));
        assert!(slept(before, before + LINK_CHECK + LINK_JUMP));
        // Set back, which has the clock measured against the relay's again.
        let back = before + LINK_CHECK - LINK_JUMP;
        assert!(slept(before, back));
        assert!(!slept(before, back + Duration::from_secs(1)));
    }

    /// Take the host's upgrade but never answer it. Only the route lookup is simulated.
    async fn stalled_upgrade(interrupt: Ended) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let mut daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        Arc::get_mut(&mut daemon).unwrap().relay.url =
            format!("http://{}", listener.local_addr().unwrap());
        let stop = CancellationToken::new();
        let mut pushes = Pushes::new(daemon.log.head());
        let mut streams = Streams::new(&stop);
        let check = streams.check.subscribe();
        let moved = Arc::new(AtomicBool::new(false));
        let route = Arc::clone(&moved);
        let mut link = Link::new(Box::new(move || {
            let ip = route
                .load(Ordering::Relaxed)
                .then_some(IpAddr::V4(Ipv4Addr::LOCALHOST));
            (ip, None)
        }));
        let attempt = connected(&daemon, &stop, &mut pushes, &mut streams, &mut link);
        tokio::pin!(attempt);
        let _socket = tokio::select! {
            _ = &mut attempt => panic!("ended before the upgrade"),
            socket = async {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut byte = [0];
                socket.read_exact(&mut byte).await.unwrap();
                socket
            } => socket,
        };
        match interrupt {
            Ended::Stopped => stop.cancel(),
            Ended::Off => daemon.relay.changed.notify_one(), // Off in the test store.
            Ended::Moved => {
                moved.store(true, Ordering::Relaxed);
                time::pause();
                time::advance(LINK_CHECK).await;
            }
            Ended::Lost(_) => unreachable!(),
        }
        let ended = time::timeout(Duration::from_secs(1), attempt)
            .await
            .expect("still waiting for the stale upgrade")
            .unwrap();
        assert!(matches!(
            (&interrupt, ended),
            (Ended::Stopped, Ended::Stopped)
                | (Ended::Off, Ended::Off)
                | (Ended::Moved, Ended::Moved)
        ));
        assert_eq!(
            check.has_changed().unwrap(),
            matches!(interrupt, Ended::Moved)
        );
        assert!(!daemon.relay.status().connected);
    }

    #[tokio::test]
    async fn a_route_change_interrupts_a_stalled_upgrade() {
        stalled_upgrade(Ended::Moved).await;
    }

    #[tokio::test]
    async fn shutdown_interrupts_a_stalled_upgrade() {
        stalled_upgrade(Ended::Stopped).await;
    }

    #[tokio::test]
    async fn unlink_interrupts_a_stalled_upgrade() {
        stalled_upgrade(Ended::Off).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_route_to_the_internet_ends_the_connection_and_leaves_its_streams() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        let stop = CancellationToken::new();
        let mut pushes = Pushes::new(daemon.log.head());
        let source = Arc::new(Mutex::new(None));
        let looked = Arc::clone(&source);
        let mut link = Link::new(Box::new(move || (*looked.lock().unwrap(), None)));
        let mut streams = Streams::new(&stop);
        let gone = streams.gone.clone();
        let holding = Holding::new(Arc::clone(&streams.held), gone, "kept", EndSlot::default());
        let (plxd, mut relay) = socket().await;
        let serving = serve(
            &daemon,
            plxd,
            "host",
            &stop,
            &mut pushes,
            &mut streams,
            &mut link,
        );
        let (ended, ()) = tokio::join!(serving, async {
            assert_eq!(next_frame(&mut relay).await["t"], "hooks");
            *source.lock().unwrap() = Some(IpAddr::V4(Ipv4Addr::LOCALHOST));
            // Held open, so only the change can end it.
            let _ = time::timeout(LINK_CHECK * 2, relay.next()).await;
        });
        assert!(matches!(ended, Ok(Ended::Moved)));
        assert!(
            !streams.stop.is_cancelled(),
            "streams outlive the connection"
        );
        assert_eq!(listed(&streams.held), "kept");
        drop(holding);
        assert_eq!(listed(&streams.held), "");
    }

    #[tokio::test(start_paused = true)]
    async fn the_relay_hears_of_a_stream_that_ended_on_this_connection_or_between_two() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        let stop = CancellationToken::new();
        let mut pushes = Pushes::new(daemon.log.head());
        let (mut streams, mut link) = lasting(&stop);
        let hold = |id| {
            let (held, gone) = (Arc::clone(&streams.held), streams.gone.clone());
            Holding::new(held, gone, id, EndSlot::default())
        };
        let (live, between) = (hold("live"), hold("between"));
        drop(between);
        let (plxd, mut relay) = socket().await;
        let serving = serve(
            &daemon,
            plxd,
            "host",
            &stop,
            &mut pushes,
            &mut streams,
            &mut link,
        );
        let (ended, ()) = tokio::join!(serving, async move {
            assert_eq!(next_frame(&mut relay).await["t"], "hooks");
            let told = next_frame(&mut relay).await;
            assert_eq!(told, json!({ "t": "gone", "stream": "between" }));
            drop(live);
            let told = next_frame(&mut relay).await;
            assert_eq!(told, json!({ "t": "gone", "stream": "live" }));
            drop(relay);
        });
        assert!(ended.is_err());
        assert_eq!(listed(&streams.held), "");
    }

    #[test]
    fn doubting_the_link_stops_an_idle_spare_and_leaves_a_taken_one_running() {
        let stop = CancellationToken::new();
        let mut streams = Streams::new(&stop);
        let idle = streams.stop.child_token();
        streams.spare = Some(Spare {
            stop: idle.clone(),
            opened: true,
        });
        streams.doubt_link();
        assert!(idle.is_cancelled());
        assert!(streams.spare.is_none());

        let taken = streams.stop.child_token();
        streams.spare = Some(Spare {
            stop: taken.clone(),
            opened: true,
        });
        streams.spare_done.try_send(()).unwrap();
        streams.doubt_link();
        assert!(!taken.is_cancelled());
        assert!(streams.spare.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_spare_the_relay_never_announced_is_forgotten_and_an_announced_one_kept() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        let stop = CancellationToken::new();
        let mut pushes = Pushes::new(daemon.log.head());
        let (mut streams, mut link) = lasting(&stop);
        daemon
            .store
            .run(&stop, |db| db.set_remote(true).map_err(|e| store_error(&e)))
            .await
            .unwrap();
        let mut connect = async |streams: &mut Streams, asks: bool| {
            let (plxd, mut relay) = socket().await;
            let serving = serve(
                &daemon,
                plxd,
                "host",
                &stop,
                &mut pushes,
                streams,
                &mut link,
            );
            let (ended, ()) = tokio::join!(serving, async move {
                assert_eq!(next_frame(&mut relay).await["t"], "hooks");
                if asks {
                    assert_eq!(next_frame(&mut relay).await["t"], "spare");
                }
                drop(relay);
            });
            assert!(ended.is_err());
        };
        connect(&mut streams, true).await;
        // Asked for, and the socket dropped first, so the next connection asks again.
        connect(&mut streams, true).await;
        // Announced, so it's the spare still: the next connection doesn't ask.
        streams.spare.as_mut().unwrap().opened = true;
        connect(&mut streams, false).await;
        assert!(streams.spare.is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn switching_off_cancels_held_pushes_and_skips_events_until_reenabled() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let stop = CancellationToken::new();
        let (mut streams, mut link) = lasting(&stop);
        let mut pushes = Pushes::new(daemon.log.head());
        let append = |event| {
            daemon
                .log
                .append_in_memory(jiff::Timestamp::now(), None, event);
        };
        append(Fixture::new().completed());
        pushes.read(&daemon.log, Instant::now());
        assert!(pushes.next_due().is_some());

        let (plxd, mut relay) = socket().await;
        let after = Fixture::new();
        let (ended, ()) = tokio::join!(
            serve(
                &daemon,
                plxd,
                "host",
                &stop,
                &mut pushes,
                &mut streams,
                &mut link
            ),
            async {
                assert_eq!(next_frame(&mut relay).await["t"], "hooks");
                daemon.relay.set_push(false, &daemon.log);
                append(Fixture::new().approval());
                append(Fixture::new().completed());
                daemon.relay.set_push(true, &daemon.log);
                time::advance(HOLD).await;
                append(after.approval());
                let push = next_frame(&mut relay).await;
                assert_eq!(push["run"], after.run.to_string());
                assert_eq!(push["state"], "needsYou");
                stop.cancel();
            }
        );
        assert!(matches!(ended, Ok(Ended::Stopped)));
        assert_eq!(pushes.next_due(), None);
    }

    #[tokio::test]
    async fn a_queued_webhook_is_retryable_when_publishing_is_off() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        daemon.relay.set_webhooks(false);
        let id = uuid::Uuid::new_v4().to_string();
        let header =
            json!({"id":id,"method":"POST","path":"/api/hooks/id/token","headers":{}}).to_string();
        let mut frame = u32::try_from(header.len()).unwrap().to_be_bytes().to_vec();
        frame.extend_from_slice(header.as_bytes());
        let reply = hook(&daemon, &frame).await.unwrap();
        assert_eq!(reply["id"], id);
        assert_eq!(reply["status"], 503);
    }

    #[tokio::test(start_paused = true)]
    async fn a_held_push_goes_out_on_the_next_connection_when_its_hold_ends() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        let stop = CancellationToken::new();
        let run = RunId::generate();
        let mut pushes = Pushes::new(daemon.log.head());
        let (mut streams, mut link) = lasting(&stop);
        daemon.log.append_in_memory(
            jiff::Timestamp::now(),
            None,
            ParallaxEvent::AgentFinished {
                run_id: run,
                outcome: AgentOutcome::Completed { result: None },
            },
        );
        let finished = Instant::now();
        pushes.read(&daemon.log, finished);

        // The socket drops long before the hold ends.
        let (plxd, mut relay) = socket().await;
        let (ended, ()) = tokio::join!(
            serve(
                &daemon,
                plxd,
                "host",
                &stop,
                &mut pushes,
                &mut streams,
                &mut link
            ),
            async move { assert_eq!(next_json(&mut relay).await.unwrap()["t"], "hooks") }
        );
        assert!(ended.is_err());
        assert!(finished.elapsed() < HOLD);

        let (plxd, mut relay) = socket().await;
        let (ended, ()) = tokio::join!(
            serve(
                &daemon,
                plxd,
                "host",
                &stop,
                &mut pushes,
                &mut streams,
                &mut link
            ),
            async {
                assert_eq!(next_json(&mut relay).await.unwrap()["t"], "hooks");
                let push = next_frame(&mut relay).await;
                assert_eq!(push["t"], "push");
                assert_eq!(push["run"], run.to_string());
                assert_eq!(push["state"], "done");
                assert!(finished.elapsed() >= HOLD);
                stop.cancel();
            }
        );
        assert!(matches!(ended, Ok(Ended::Stopped)));
        assert_eq!(pushes.next_due(), None);
    }

    #[tokio::test]
    async fn a_push_carries_the_threads_title_and_reply_sealed_or_goes_without() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        let host = "host";

        // A run plxd can't read goes with the fixed text.
        let unknown = RunId::generate();
        let push: Value =
            serde_json::from_str(&message(&daemon, host, unknown, "done").await).unwrap();
        assert_eq!(push["run"], unknown.to_string());
        assert_eq!(push.get("sealed"), None);

        let run = crate::agents::orchestrator::tests::plain_thread(&daemon).await;
        daemon
            .store
            .run(&CancellationToken::new(), move |db| {
                let update = parallax_store::ThreadUpdate {
                    title: Some(Some("Fix the bug".to_owned())),
                    ..Default::default()
                };
                db.update_thread(run.into(), &update)
                    .map_err(|e| store_error(&e))?;
                Ok(())
            })
            .await
            .unwrap();
        daemon
            .store
            .append(
                jiff::Timestamp::now(),
                None,
                ParallaxEvent::AgentOutput {
                    run_id: run,
                    items: vec![AgentOutputItem::Text {
                        message_id: None,
                        text: "**All** done".to_owned(),
                    }],
                    compacted: None,
                },
            )
            .await;

        let key = remote::push_key(dir.path()).ok();
        let sealed_for = async |state: &str| -> Value {
            let push: Value =
                serde_json::from_str(&message(&daemon, host, run, state).await).unwrap();
            let sent = sent_state(state);
            assert_eq!(push["state"], sent);
            assert_eq!(push.get("guest").is_some(), state == GUEST);
            seal::open(
                key.as_ref().unwrap(),
                &format!("{host}:{run}:{sent}"),
                push["sealed"].as_str().unwrap(),
            )
            .unwrap()
        };
        assert_eq!(
            sealed_for("done").await,
            json!({ "title": "Fix the bug", "text": "All done" })
        );
        assert_eq!(
            sealed_for("needsYou").await,
            json!({ "title": "Fix the bug", "text": "Needs your approval" })
        );
        assert_eq!(
            sealed_for(GUEST).await,
            json!({ "title": "Fix the bug", "text": "A guest suggested a message" })
        );
    }

    /// The relay's answer and the next ping ready at once, for enough rounds that a random pick
    /// between them would call the relay silent.
    #[tokio::test(start_paused = true)]
    async fn an_answer_ready_with_the_next_ping_counts() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        let stop = CancellationToken::new();
        let mut pushes = Pushes::new(daemon.log.head());
        let (mut streams, mut link) = lasting(&stop);
        let (plxd, mut relay) = socket().await;
        let (ended, ()) = tokio::join!(
            serve(
                &daemon,
                plxd,
                "host",
                &stop,
                &mut pushes,
                &mut streams,
                &mut link
            ),
            async {
                assert_eq!(next_json(&mut relay).await.unwrap()["t"], "hooks");
                for _ in 0..32 {
                    let ping = relay.next().await.unwrap().unwrap();
                    assert_eq!(ping.to_text().unwrap(), "ping");
                    relay.send(Message::text("pong")).await.unwrap();
                    time::advance(PING).await;
                }
                stop.cancel();
            }
        );
        assert!(matches!(ended, Ok(Ended::Stopped)));
    }

    /// A link that goes silent with no close, as when Cloudflare's edge or a router drops it, ends
    /// within 10 s of the last frame the relay sent (PLX-1547). The worst case: the last answer
    /// comes just after a ping went. Only the pings' timer runs here, since `serve` also reads the
    /// store on another thread, and paused time jumps ahead while it waits.
    #[tokio::test(start_paused = true)]
    async fn a_silent_relay_is_noticed_within_10_s() {
        let mut ping = ControlPing::new();
        // Answered for a while, then nothing more, though the socket stays open.
        for _ in 0..3 {
            ping.due().await.unwrap();
            ping.heard = true;
        }
        let last_heard = Instant::now();
        let lost = loop {
            if let Err(lost) = ping.due().await {
                break lost;
            }
        };
        assert_eq!(lost.cause, "ping_timeout");
        let noticed = last_heard.elapsed();
        assert!(
            noticed <= Duration::from_secs(10),
            "noticed after {noticed:?}"
        );
        assert!(noticed > PING, "noticed after {noticed:?}");
    }

    /// `select!` picks among ready arms at random, so a few rounds, each with a hold's deadline
    /// and the event that cancels it ready at once. An approval logged with them still goes.
    #[tokio::test(start_paused = true)]
    async fn an_event_ready_with_a_holds_deadline_is_read_first() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let stop = CancellationToken::new();
        let append = |event| {
            daemon
                .log
                .append_in_memory(jiff::Timestamp::now(), None, event);
        };
        let (f, asking) = (Fixture::new(), Fixture::new());
        let mut pushes = Pushes::new(daemon.log.head());
        let (mut streams, mut link) = lasting(&stop);
        for _ in 0..16 {
            append(f.completed());
            pushes.read(&daemon.log, Instant::now());

            let (plxd, mut relay) = socket().await;
            let (running, approval) = (f.status("running"), asking.approval());
            let (ended, ()) = tokio::join!(
                serve(
                    &daemon,
                    plxd,
                    "host",
                    &stop,
                    &mut pushes,
                    &mut streams,
                    &mut link
                ),
                async move {
                    assert_eq!(next_json(&mut relay).await.unwrap()["t"], "hooks");
                    append(running);
                    append(approval);
                    time::advance(HOLD).await;
                    let push = next_frame(&mut relay).await;
                    assert_eq!(push["state"], "needsYou");
                }
            );
            assert!(ended.is_err());
            assert_eq!(pushes.next_due(), None);
        }
    }

    #[test]
    fn the_removal_queue_refuses_what_is_too_long_and_what_it_has_no_room_for() {
        let (queue, _statements) = mpsc::channel(2);
        let too_long = "x".repeat(remote::MAX_REMOVAL_BYTES + 1);
        assert!(!queue_removal(&queue, &too_long));
        assert!(queue_removal(&queue, "one"));
        assert!(queue_removal(&queue, "two"), "the long one took no room");
        assert!(!queue_removal(&queue, "three"));
    }

    /// A compromised relay floods plxd with statements, each costing a signature check and store
    /// reads. They run one at a time, and a real one still lands once there's room.
    #[tokio::test]
    async fn a_flood_of_removals_from_the_relay_is_checked_one_at_a_time() {
        use crate::server::remote::access;
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let stop = CancellationToken::new();
        let issuer = daemon.clerk.issuer().to_owned();
        access::record_account(&daemon, &stop, "user", &issuer)
            .await
            .unwrap();
        let computer = DpopKey::generate();
        let phone = DpopKey::generate().thumbprint();
        let tablet = DpopKey::generate().thumbprint();
        let lists = parallax_protocol::AccessMergeParams {
            approved_clients: vec![phone.clone(), tablet.clone()],
            approved_hosts: vec![computer.thumbprint()],
            ..Default::default()
        };
        access::merge(&daemon, &stop, lists).await.unwrap();
        let frame =
            |statement: String| json!({ "t": "removed", "statement": statement }).to_string();
        let stranger = DpopKey::generate();
        let forged = frame(remote::signed_removal(
            &stranger,
            "user",
            std::slice::from_ref(&phone),
        ));
        let huge = frame("x".repeat(4 * remote::MAX_REMOVAL_BYTES));
        let real = frame(remote::signed_removal(
            &computer,
            "user",
            std::slice::from_ref(&tablet),
        ));
        let mut pushes = Pushes::new(daemon.log.head());
        let (mut streams, mut link) = lasting(&stop);
        let (plxd, mut relay) = socket().await;
        let (ended, ()) = tokio::join!(
            serve(
                &daemon,
                plxd,
                "host",
                &stop,
                &mut pushes,
                &mut streams,
                &mut link
            ),
            async {
                assert_eq!(next_json(&mut relay).await.unwrap()["t"], "hooks");
                let metrics = tokio::runtime::Handle::current().metrics();
                let mut most = 0;
                for sent in 0..2000 {
                    let flood = if sent % 100 == 0 { &huge } else { &forged };
                    relay.send(Message::text(flood.as_str())).await.unwrap();
                    most = most.max(metrics.num_alive_tasks());
                }
                assert!(most <= 2, "{most} tasks were alive at once");
                let removed = |state: &parallax_protocol::AccessState, key: &str| {
                    state.removed_clients.iter().any(|k| k == key)
                };
                let deadline = Instant::now() + Duration::from_secs(20);
                loop {
                    relay.send(Message::text(real.as_str())).await.unwrap();
                    let state = access::state(&daemon, None, &stop).await.unwrap();
                    if removed(&state, &tablet) {
                        assert!(!removed(&state, &phone), "the flood changed nothing");
                        break;
                    }
                    assert!(Instant::now() < deadline, "the real one never landed");
                    time::sleep(Duration::from_millis(10)).await;
                }
                drop(relay);
            }
        );
        assert!(ended.is_err());
    }

    /// A relay from before 0091, on loopback: `/connect` without a ticket is 401, `POST
    /// /tickets` with the token answers `t1`, and `/connect?ticket=t1` says `ready` and echoes.
    /// Each request's first line goes to `seen`. Like a real server, it reads a request whole
    /// before answering and closes only after the client does: closing with unread bytes resets
    /// the connection, and on Windows the client then loses the answer.
    async fn ticket_only_relay(seen: Arc<Mutex<Vec<String>>>) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let (tcp, _) = listener.accept().await.unwrap();
                tokio::spawn(answer_like_a_ticket_relay(tcp, Arc::clone(&seen)));
            }
        });
        url
    }

    /// One request to [`ticket_only_relay`]. The client's requests here have no body.
    async fn answer_like_a_ticket_relay(mut tcp: TcpStream, seen: Arc<Mutex<Vec<String>>>) {
        // Peeked, not read, so a WebSocket handshake can still read it.
        let mut buffer = vec![0; 8192];
        let head = loop {
            let peeked = tcp.peek(&mut buffer).await.unwrap();
            let text = String::from_utf8_lossy(&buffer[..peeked]);
            if let Some(end) = text.find("\r\n\r\n") {
                break text[..end + 4].to_owned();
            }
            assert!(peeked > 0, "the client closed mid-request");
            time::sleep(Duration::from_millis(1)).await;
        };
        let line = head.lines().next().unwrap_or_default().to_owned();
        seen.lock().unwrap().push(line.clone());
        if line.starts_with("GET /v1/hosts/h/connect?ticket=t1 ") {
            let mut socket = tokio_tungstenite::accept_async(tcp).await.unwrap();
            socket.send(Message::text("ready")).await.unwrap();
            while let Some(Ok(frame)) = socket.next().await {
                if frame.is_binary() {
                    socket.send(frame).await.unwrap();
                }
            }
            return;
        }
        tcp.read_exact(&mut vec![0; head.len()]).await.unwrap();
        let (status, body) = if !line.starts_with("POST /v1/hosts/h/tickets ") {
            ("401 Unauthorized", "")
        } else if head.contains("Authorization: Bearer tok\r\n") {
            ("200 OK", r#"{"ticket":"t1"}"#)
        } else {
            ("401 Unauthorized", r#"{"error":"unauthorized"}"#)
        };
        let answer = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        tcp.write_all(answer.as_bytes()).await.unwrap();
        let _ = tcp.shutdown().await;
        // Until the client closes its side.
        let _ = tcp.read_to_end(&mut Vec::new()).await;
    }

    #[tokio::test]
    async fn a_relay_that_only_knows_tickets_gets_one_after_refusing_the_header() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let url = ticket_only_relay(Arc::clone(&seen)).await;
        let mut stream = stream_at(&url, "tok", "h");
        stream.write_all(b"ping").await.unwrap();
        let mut echoed = [0; 4];
        stream.read_exact(&mut echoed).await.unwrap();
        assert_eq!(&echoed, b"ping");
        assert_eq!(
            *seen.lock().unwrap(),
            [
                "GET /v1/hosts/h/connect HTTP/1.1",
                "POST /v1/hosts/h/tickets HTTP/1.1",
                "GET /v1/hosts/h/connect?ticket=t1 HTTP/1.1",
            ]
        );
    }

    /// Where a dial of a relay that refuses `/connect` with `connect`, and then `/tickets` with
    /// `tickets`, stops, and the ids of the try that came with its requests. Each answer is a
    /// status line's end, a content type, and a body.
    async fn refused_by(
        connect: (&'static str, &'static str, &'static str),
        tickets: (&'static str, &'static str, &'static str),
    ) -> (String, Vec<Option<String>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let ids = Arc::clone(&seen);
        tokio::spawn(async move {
            loop {
                let (mut tcp, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(tcp.read_u8().await.unwrap());
                }
                let head = String::from_utf8(request).unwrap();
                let (status, typed, body) = if head.starts_with("GET /v1/hosts/h/connect ") {
                    let id = head
                        .lines()
                        .find_map(|line| line.strip_prefix("x-parallax-trace: "));
                    ids.lock().unwrap().push(id.map(str::to_owned));
                    connect
                } else {
                    tickets
                };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {typed}\r\nContent-Length: {}\r\n\r\n",
                    body.len()
                );
                // The body comes in a packet of its own, as the real relay's does, and not
                // Cloudflare's own error's.
                if body.starts_with("error code") {
                    tcp.write_all((head + body).as_bytes()).await.unwrap();
                } else {
                    tcp.write_all(head.as_bytes()).await.unwrap();
                    time::sleep(Duration::from_millis(20)).await;
                    tcp.write_all(body.as_bytes()).await.unwrap();
                }
                let _ = tcp.shutdown().await;
                let _ = tcp.read_to_end(&mut Vec::new()).await;
            }
        });
        let attempt = crate::attempt::Attempt::new(Some("0123456789abcdef"), None, false);
        let dialing = crate::attempt::on_route("relay:h", async {
            let mut stream = stream_at(&url, "tok", "h");
            stream.write_all(b"client hello").await?;
            stream.read_exact(&mut [0; 1]).await?;
            Ok(())
        });
        let error = attempt.run(dialing).await.unwrap_err();
        let dir = tempfile::tempdir().unwrap();
        let stop = attempt.end(dir.path(), "h", Some(&error)).unwrap();
        let ids = seen.lock().unwrap().clone();
        (stop.to_string(), ids)
    }

    #[tokio::test]
    async fn a_refused_dial_stops_where_the_relay_says_and_nowhere_a_proxys_page_does() {
        const JSON: &str = "application/json";
        const PAGE: (&str, &str) = ("text/html", "<html>host_offline</html>");
        let unasked = ("500 Internal Server Error", PAGE.0, PAGE.1);
        let unauthorized = ("401 Unauthorized", JSON, r#"{"error":"unauthorized"}"#);
        let paused = ("500 Internal Server Error", JSON, r#"{"error":"paused"}"#);
        for (connect, tickets, expected) in [
            (
                (
                    "503 Service Unavailable",
                    JSON,
                    r#"{"error":"host_offline"}"#,
                ),
                unasked,
                "stream: offline",
            ),
            (
                ("503 Service Unavailable", PAGE.0, PAGE.1),
                unasked,
                "relay: failed",
            ),
            (("403 Forbidden", PAGE.0, PAGE.1), unasked, "relay: failed"),
            (paused, unasked, "relay: paused"),
            (unauthorized, paused, "relay: paused"),
            (
                ("500 Internal Server Error", "text/plain", PAUSED_PAGE),
                unasked,
                "relay: paused",
            ),
            (
                (
                    "500 Internal Server Error",
                    "text/plain",
                    "error code: 1101\n",
                ),
                unasked,
                "relay: failed",
            ),
            (unauthorized, unauthorized, "signIn: refused"),
            // Clerk is down: the upgrade says only 401, and the ticket's answer says why.
            (
                unauthorized,
                (
                    "503 Service Unavailable",
                    JSON,
                    r#"{"error":"clerk_unreachable"}"#,
                ),
                "signIn: unreachable",
            ),
            (
                unauthorized,
                ("503 Service Unavailable", PAGE.0, PAGE.1),
                "relay: failed",
            ),
        ] {
            let (stop, ids) = refused_by(connect, tickets).await;
            let expected = format!("attempt 0123456789abcdef stopped at {expected}");
            assert_eq!(stop, expected, "{connect:?} {tickets:?}");
            assert_eq!(ids, [Some("0123456789abcdef".to_owned())]);
        }
    }

    /// What Cloudflare answers in the relay's place at the account's limit for Workers.
    const PAUSED_PAGE: &str = "error code: 1103\n";

    /// A daemon with `relay` on, whose relay answers each request with what `answers` holds then, as
    /// a status line's end and a body: the daemon, what it's asked, and the folder it keeps.
    async fn answered_by(
        answers: Arc<Mutex<(&'static str, &'static str)>>,
    ) -> (Arc<Daemon>, Arc<Mutex<Vec<String>>>, tempfile::TempDir) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let mut daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        Arc::get_mut(&mut daemon).unwrap().relay.url =
            format!("http://{}", listener.local_addr().unwrap());
        let never = CancellationToken::new();
        let on = daemon.store.run(&never, |db| {
            db.set_relay(true)
                .map_err(|e| crate::store::store_error(&e))
        });
        on.await.unwrap();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&asked);
        tokio::spawn(async move {
            while let Ok((mut tcp, _)) = listener.accept().await {
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(tcp.read_u8().await.unwrap());
                }
                let request = String::from_utf8(request).unwrap();
                let (status, body) = *answers.lock().unwrap();
                let answer = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                tcp.write_all(answer.as_bytes()).await.unwrap();
                let path = request.split(' ').nth(1).unwrap();
                seen.lock().unwrap().push(path.to_owned());
            }
        });
        (daemon, asked, dir)
    }

    #[tokio::test]
    async fn a_paused_relay_is_left_alone_until_an_app_finds_it_back() {
        let answers = Arc::new(Mutex::new(("500 Internal Server Error", PAUSED_PAGE)));
        let (daemon, asked, _dir) = answered_by(Arc::clone(&answers)).await;
        let stop = CancellationToken::new();
        let link = tokio::spawn(run(Arc::clone(&daemon), stop.clone()));
        let links = || {
            asked
                .lock()
                .unwrap()
                .iter()
                .filter(|p| p.ends_with("/host"))
                .count()
        };
        let linked = async |count: usize| {
            while links() < count {
                time::sleep(Duration::from_millis(10)).await;
            }
        };
        time::timeout(Duration::from_secs(10), linked(1))
            .await
            .unwrap();
        // A relay that's out of reach is asked again within 1 s, then 2.
        time::sleep(Duration::from_secs(3)).await;
        assert_eq!(links(), 1);
        assert_eq!(
            daemon.relay.status().problem,
            Some(Error::Paused.to_string())
        );
        // Nor do its links to other computers ask.
        for _ in 0..2 {
            let error = peer_hosts(&daemon).await.unwrap_err().to_string();
            assert_eq!(error, Error::Paused.to_string());
            peer_stream(&daemon, "h").await.unwrap_err();
        }
        assert_eq!(asked.lock().unwrap().len(), 1);

        // The user's app asks whenever they do, and while it's paused wakes nothing.
        hosts(&daemon, "tok").await.unwrap_err();
        assert!(daemon.relay.is_paused());
        *answers.lock().unwrap() = ("200 OK", r#"{"hosts":[]}"#);
        hosts(&daemon, "tok").await.unwrap();
        time::timeout(Duration::from_secs(10), linked(2))
            .await
            .unwrap();
        assert!(peer_hosts(&daemon).await.is_ok());
        stop.cancel();
        link.await.unwrap();
    }

    #[test]
    fn a_paused_relay_is_asked_again_within_minutes_and_not_by_all_at_once() {
        let relay = Relay::new(String::new());
        let waits: Vec<_> = (0..50).map(|_| relay.pause()).collect();
        let (soonest, latest) = (waits.iter().min().unwrap(), waits.iter().max().unwrap());
        assert!(*soonest >= PAUSED_WAIT / 2 && *latest <= PAUSED_WAIT);
        assert!(*latest > *soonest + PAUSED_WAIT / 10, "{waits:?}");
    }

    #[test]
    fn a_refusals_code_is_read_from_as_much_of_the_answer_as_came() {
        let code = |status: u16, headers: &[(&str, &str)], body: &str| {
            let mut response = tungstenite::http::Response::builder().status(status);
            for (name, value) in headers {
                response = response.header(*name, *value);
            }
            refusal(&response.body(Some(body.as_bytes().to_vec())).unwrap())
        };
        let json = ("content-type", "application/json");
        let offline = Some("host_offline".to_owned());
        assert_eq!(code(503, &[json], r#"{"error":"host_offline"}"#), offline);
        let chunked = [json, ("transfer-encoding", "chunked")];
        let body = "18\r\n{\"error\":\"host_offline\"}\r\n0\r\n\r\n";
        assert_eq!(code(503, &chunked, body), offline);
        // A chunk said to be longer than what came is one that's still on its way.
        for size in ["ffffffffffffffff", "fffffffffffffff0", "1000"] {
            let body = format!("{size}\r\n{{\"error\":\"host_offline\"}}\r\n0\r\n\r\n");
            assert_eq!(code(503, &chunked, &body), offline, "{size}");
            assert_eq!(code(429, &chunked, &body), None, "{size}");
            let answer = format!("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{body}");
            let (status, read, _) = parse_response(answer.as_bytes(), true).unwrap().unwrap();
            assert_eq!((status, read), (200, Value::Null), "{size}");
        }
        // The answer to the frame sent behind the request comes right behind it.
        let body = "{\"error\":\"host_offline\"}HTTP/1.1 400 Bad Request\r\n";
        assert_eq!(code(503, &[json], body), offline);
        // The body, or its end, is still on its way.
        assert_eq!(code(503, &[json], ""), offline);
        assert_eq!(code(503, &[json], "{\"error\":\"host"), offline);
        assert_eq!(code(429, &[json], ""), None);
        assert_eq!(code(503, &[("content-type", "text/html")], ""), None);
        let paused = Some("paused".to_owned());
        assert_eq!(code(500, &[json], r#"{"error":"paused"}"#), paused);
        assert_eq!(code(500, &[json], ""), paused);
        // Cloudflare's own error, in any of its forms and with any status.
        for (status, page) in [
            (500, PAUSED_PAGE),
            (403, PAUSED_PAGE),
            (429, PAUSED_PAGE),
            (
                503,
                r#"{"title":"Error 1103","status":503,"error_code":1103}"#,
            ),
            (530, r#"<html><span class="cf-error-code">1103</span>"#),
        ] {
            assert_eq!(code(status, &[], page), paused, "{status} {page}");
            assert_eq!(code(status, &[json], page), paused, "{status} {page}");
        }
        assert_eq!(code(500, &[], "error code: 1101\n"), None);
        assert_eq!(code(500, &[], ""), None);
        assert_eq!(
            code(503, &[json], r#"{"message":"no healthy upstream"}"#),
            None
        );
    }

    #[tokio::test]
    async fn the_link_tries_again_after_a_refusal_whose_chunk_is_cut_short() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let mut daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        Arc::get_mut(&mut daemon).unwrap().relay.url =
            format!("http://{}", listener.local_addr().unwrap());
        let stop = CancellationToken::new();
        let on = daemon.store.run(&stop, |db| {
            db.set_relay(true)
                .map_err(|e| crate::store::store_error(&e))
        });
        on.await.unwrap();
        let link = tokio::spawn(run(Arc::clone(&daemon), stop.clone()));
        for _ in 0..2 {
            let accepted = time::timeout(Duration::from_secs(10), listener.accept());
            let (mut tcp, _) = accepted.await.expect("no other try").unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(tcp.read_u8().await.unwrap());
            }
            let answer = b"HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\n\
                           Transfer-Encoding: chunked\r\n\r\nffffffffffffffff\r\n{}\r\n";
            tcp.write_all(answer).await.unwrap();
            // Tries again now, not after the backoff.
            daemon.relay.changed.notify_one();
        }
        stop.cancel();
        link.await.unwrap();
    }

    #[tokio::test]
    async fn a_stream_the_relay_closes_at_the_daily_limit_says_so() {
        for (close, expected) in [(4429, "relay: dailyLimit"), (4408, "stream: noAnswer")] {
            let attempt = crate::attempt::Attempt::new(None, None, false);
            let joining = crate::attempt::on_route("relay:h", async {
                let (mut client, mut relay) = socket().await;
                let close = tungstenite::protocol::CloseFrame {
                    code: close.into(),
                    reason: "".into(),
                };
                relay.close(Some(close)).await.unwrap();
                joined(&mut client).await
            });
            let error = attempt.run(joining).await.unwrap_err();
            let dir = tempfile::tempdir().unwrap();
            let stop = attempt.end(dir.path(), "h", Some(&error)).unwrap();
            assert!(stop.to_string().ends_with(expected), "{stop}");
        }
    }

    /// Accepts a WebSocket as Cloudflare does, keeping the frames a client sent right behind its
    /// request, before the 101 (PLX-1568). Tungstenite's own handshake refuses them.
    pub(super) async fn accept(mut tcp: TcpStream) -> WebSocketStream<TcpStream> {
        let mut read = Vec::new();
        let end = loop {
            if let Some(end) = read.windows(4).position(|w| w == b"\r\n\r\n") {
                break end + 4;
            }
            let mut chunk = [0; 4096];
            let got = tcp.read(&mut chunk).await.unwrap();
            assert!(got > 0, "the client closed mid-request");
            read.extend_from_slice(&chunk[..got]);
        };
        let head = String::from_utf8_lossy(&read[..end]).into_owned();
        let key = head
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("sec-websocket-key")
                    .then(|| value.trim().to_owned())
            })
            .unwrap();
        let accept = tungstenite::handshake::derive_accept_key(key.as_bytes());
        let answer = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
        );
        tcp.write_all(answer.as_bytes()).await.unwrap();
        let rest = read[end..].to_vec();
        WebSocketStream::from_partially_read(tcp, rest, tungstenite::protocol::Role::Server, None)
            .await
    }

    /// What [`early_frame_relay`] does with a frame that came behind the request.
    #[derive(Clone, Copy, PartialEq)]
    enum EarlyFrame {
        /// Passes it on after `ready`, as the relay does from PLX-1568 on.
        Passes,
        /// Closes the stream with 4400 before `ready`, as a relay from before PLX-1568 does when
        /// plxd hasn't joined yet.
        ClosesStream,
        /// Refuses the request, as tungstenite's handshake does.
        RefusesRequest,
    }

    /// A relay on loopback whose `/connect` says `ready` and echoes binary frames. For each
    /// connection, `early` gets whether a frame came behind the request before the 101, and
    /// `frames` says what it does with one.
    async fn early_frame_relay(frames: EarlyFrame) -> (String, Arc<Mutex<Vec<bool>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let early = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&early);
        tokio::spawn(async move {
            loop {
                let (tcp, _) = listener.accept().await.unwrap();
                let seen = Arc::clone(&seen);
                tokio::spawn(async move {
                    // Peeked, not read, so the WebSocket handshake can still read it.
                    let mut buffer = vec![0; 8192];
                    let deadline = Instant::now() + Duration::from_millis(300);
                    let came_early = loop {
                        let peeked = tcp.peek(&mut buffer).await.unwrap();
                        let head = buffer[..peeked].windows(4).position(|w| w == b"\r\n\r\n");
                        if head.is_some_and(|end| peeked > end + 4) {
                            break true;
                        }
                        if Instant::now() > deadline {
                            break false;
                        }
                        time::sleep(Duration::from_millis(1)).await;
                    };
                    seen.lock().unwrap().push(came_early);
                    let mut socket = if frames == EarlyFrame::RefusesRequest {
                        let Ok(socket) = tokio_tungstenite::accept_async(tcp).await else {
                            return;
                        };
                        socket
                    } else {
                        accept(tcp).await
                    };
                    if frames == EarlyFrame::ClosesStream && came_early {
                        let _ = socket.next().await;
                        let close = tungstenite::protocol::CloseFrame {
                            code: 4400.into(),
                            reason: "bad frame".into(),
                        };
                        let _ = socket.close(Some(close)).await;
                        return;
                    }
                    socket.send(Message::text("ready")).await.unwrap();
                    while let Some(Ok(frame)) = socket.next().await {
                        if frame.is_binary() {
                            socket.send(frame).await.unwrap();
                        }
                    }
                });
            }
        });
        (url, early)
    }

    /// Writes to `stream` and reads the echo.
    async fn echoes(mut stream: ClientStream) {
        stream.write_all(b"client hello").await.unwrap();
        let mut echoed = [0; 12];
        stream.read_exact(&mut echoed).await.unwrap();
        assert_eq!(&echoed, b"client hello");
    }

    #[tokio::test]
    async fn the_first_bytes_go_behind_the_upgrade_request() {
        let (url, early) = early_frame_relay(EarlyFrame::Passes).await;
        echoes(stream_at(&url, "tok", "h")).await;
        assert_eq!(*early.lock().unwrap(), [true]);
    }

    #[tokio::test]
    async fn a_relay_that_closes_on_an_early_frame_gets_them_after_ready() {
        let (url, early) = early_frame_relay(EarlyFrame::ClosesStream).await;
        echoes(stream_at(&url, "tok", "h")).await;
        assert_eq!(*early.lock().unwrap(), [true, false]);
    }

    #[tokio::test]
    async fn a_server_that_refuses_an_early_frame_gets_them_after_ready() {
        let (url, early) = early_frame_relay(EarlyFrame::RefusesRequest).await;
        echoes(stream_at(&url, "tok", "h")).await;
        assert_eq!(*early.lock().unwrap(), [true, false]);
    }

    #[tokio::test]
    async fn a_caller_that_writes_nothing_in_time_gets_the_old_order() {
        let (url, early) = early_frame_relay(EarlyFrame::Passes).await;
        let stream = stream_at(&url, "tok", "h");
        time::sleep(FIRST_BYTES * 2).await;
        echoes(stream).await;
        assert_eq!(*early.lock().unwrap(), [false]);
    }

    #[tokio::test]
    async fn dropping_a_stream_stops_its_open() {
        // A relay that reads the request and never answers, and says when the client hangs up.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (asked, mut heard) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let (mut tcp, _) = listener.accept().await.unwrap();
            let mut read = Vec::new();
            while !read.windows(4).any(|w| w == b"\r\n\r\n") {
                let mut chunk = [0; 1024];
                let got = tcp.read(&mut chunk).await.unwrap();
                assert!(got > 0, "the client closed mid-request");
                read.extend_from_slice(&chunk[..got]);
            }
            asked.send("asked").unwrap();
            let _ = tcp.read_to_end(&mut Vec::new()).await;
            asked.send("hung up").unwrap();
        });
        let mut stream = stream_at(&url, "tok", "h");
        stream.write_all(b"client hello").await.unwrap();
        let within = Duration::from_secs(5);
        let asked = time::timeout(within, heard.recv()).await.ok().flatten();
        assert_eq!(asked, Some("asked"));
        drop(stream);
        let hung_up = time::timeout(within, heard.recv()).await.ok().flatten();
        assert_eq!(hung_up, Some("hung up"));
    }

    #[test]
    fn an_early_frame_reads_back_at_each_length_form() {
        // A short length, a ClientHello's with 16 bits, and one past 16 bits.
        for len in [5_usize, 1800, 70_000] {
            let payload: Vec<u8> = (0..len).map(|i| u8::try_from(i % 251).unwrap()).collect();
            let bytes = io::Cursor::new(masked_binary(&payload));
            let mut socket = tungstenite::WebSocket::from_raw_socket(
                bytes,
                tungstenite::protocol::Role::Server,
                None,
            );
            assert_eq!(socket.read().unwrap(), Message::binary(payload));
        }
    }

    #[tokio::test]
    async fn a_stream_that_fails_to_open_says_why() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut tcp, _) = listener.accept().await.unwrap();
            let mut head = Vec::new();
            while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                let mut byte = [0; 1];
                tcp.read_exact(&mut byte).await.unwrap();
                head.push(byte[0]);
            }
            let answer = b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n";
            tcp.write_all(answer).await.unwrap();
            // Until the client closes its side.
            let _ = tcp.read_to_end(&mut Vec::new()).await;
        });
        let mut stream = stream_at(&url, "tok", "h");
        stream.write_all(b"client hello").await.unwrap();
        let error = stream.read(&mut [0; 16]).await.unwrap_err();
        assert!(error.to_string().contains("HTTP 503"), "{error}");
    }

    #[test]
    fn a_lost_link_names_its_cause() {
        use tungstenite::error::ProtocolError;
        let cause = |error| Lost::from_socket(&error).cause;
        let io_error = |kind| tungstenite::Error::Io(io::Error::from(kind));
        assert_eq!(cause(io_error(io::ErrorKind::ConnectionReset)), "tcp_reset");
        assert_eq!(cause(io_error(io::ErrorKind::TimedOut)), "io_error");
        assert_eq!(
            cause(tungstenite::Error::Protocol(
                ProtocolError::ResetWithoutClosingHandshake
            )),
            "tcp_eof"
        );
        assert_eq!(
            cause(tungstenite::Error::ConnectionClosed),
            "websocket_error"
        );

        let frame = tungstenite::protocol::CloseFrame {
            code: 4409.into(),
            reason: "replaced".into(),
        };
        let closed = Lost::closed(Some(frame));
        assert_eq!(closed.cause, "relay_closed");
        assert_eq!(closed.close_code, Some(4409));
        assert_eq!(closed.close_reason.as_deref(), Some("replaced"));
        assert_eq!(Lost::closed(None).close_code, None);
    }

    // The app parses this line (relayEnd in the app's connection.ts).
    #[test]
    fn a_stream_end_prints_as_the_app_reads_it() {
        let closed = StreamEnd::Closed {
            code: Some(4429),
            reason: "daily limit".to_owned(),
        };
        assert_eq!(closed.to_string(), r#"code=4429 reason="daily limit""#);
        let none = StreamEnd::Closed {
            code: None,
            reason: String::new(),
        };
        assert_eq!(none.to_string(), r#"reason="no close frame""#);
        assert_eq!(
            StreamEnd::Failed("reset".to_owned()).to_string(),
            r#"error="reset""#
        );
    }

    #[test]
    fn urls_are_https_or_plain_http_to_this_computer() {
        let base = Base::parse("https://relay.parallax.codes").unwrap();
        assert_eq!(
            (base.tls, base.authority(), base.port),
            (true, "relay.parallax.codes".to_owned(), 443)
        );
        let local = Base::parse("http://127.0.0.1:8787").unwrap();
        assert_eq!(
            (local.tls, local.authority()),
            (false, "127.0.0.1:8787".to_owned())
        );
        assert!(Base::parse("http://relay.parallax.codes").is_err());
        assert!(Base::parse("ftp://relay.parallax.codes").is_err());
    }
}
