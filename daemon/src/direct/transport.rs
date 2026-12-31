//! One UDP socket per approved session. STUN only tells us where to send packets.
//! The trust anchors are the two disposable certificates exchanged inside pinned TLS.
//! Neither a forged STUN reply nor an address on its own authenticates a connection, and a TURN
//! server only passes on packets it can't read.

use std::future::poll_fn;
use std::io;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use data_encoding::BASE64URL_NOPAD;
use quinn::crypto::rustls::{QuicClientConfig, QuicServerConfig};
use quinn::{Endpoint, EndpointConfig, TransportConfig};
use rustls::RootCertStore;
use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use serde::{Deserialize, Serialize};
use stun_types::attribute::XorMappedAddress;
use stun_types::message::{BINDING, Message, MessageClass, MessageWrite, MessageWriteVec};
use tokio::io::{AsyncReadExt, AsyncWriteExt, ReadBuf};
use tokio::net::UdpSocket;
use tokio::sync::oneshot;
use tokio::time::{sleep, timeout};
use tokio_util::task::AbortOnDropHandle;

use super::paths::{self, Join, Keys, Paths};
use super::{Ask, Progress, Why};

const NAME: &str = "direct.parallax.invalid";
const ALPN: &[u8] = b"plxd-direct-v2";
const MIN_MAPPED_PORT: u16 = 1024;

/// Cloudflare's servers: the first tells each session its address, and only a session with a
/// credential goes to the second. Their second port gets through networks that only let UDP out to
/// 443.
const STUN: &str = "stun.cloudflare.com";
const TURN: &str = "turn.cloudflare.com";
const PORTS: [u16; 2] = [3478, 443];

pub(super) type Direct = tokio::io::Join<quinn::RecvStream, quinn::SendStream>;

/// What an open session needs for as long as it lasts. Its paths end with it.
pub(super) struct Running {
    connection: quinn::Connection,
    _paths: AbortOnDropHandle<()>,
}

impl Running {
    /// How many bytes QUIC has sent, but for those it knows were lost, and how many times the peer's
    /// end has acknowledged some. Apart from a start, that's about what the route delivers.
    pub(super) fn traffic(&self) -> (u64, u64) {
        let stats = self.connection.stats();
        let taken = stats.udp_tx.bytes.saturating_sub(stats.path.lost_bytes);
        (taken, stats.frame_rx.acks)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Offer {
    address: SocketAddrV4,
    certificate: String,
    check: [u8; 16],
}

impl Offer {
    /// The peer's certificate, and a store that trusts it alone.
    fn trusted(&self) -> io::Result<(CertificateDer<'static>, RootCertStore)> {
        let certificate = BASE64URL_NOPAD
            .decode(self.certificate.as_bytes())
            .map_err(io::Error::other)?;
        let certificate = CertificateDer::from(certificate);
        let mut roots = RootCertStore::empty();
        roots.add(certificate.clone()).map_err(io::Error::other)?;
        Ok((certificate, roots))
    }
}

/// A test's own STUN and TURN server, in place of Cloudflare's.
#[derive(Clone, Copy)]
pub(super) struct Lab {
    pub(super) server: SocketAddr,
    /// Whether the two ends can reach each other without it.
    pub(super) direct: bool,
}

/// How the two ends' relayed path is set up, once both have offered.
pub(super) enum Relayed {
    /// The host asks for a credential, and says the address it was given.
    Host(Ask, oneshot::Sender<SocketAddrV4>),
    /// The client waits for that address.
    Client(oneshot::Receiver<SocketAddrV4>),
}

pub(super) struct Attempt {
    progress: Arc<Progress>,
    socket: UdpSocket,
    server: SocketAddr,
    address: SocketAddrV4,
    certificate: CertificateDer<'static>,
    key: PrivatePkcs8KeyDer<'static>,
    check: [u8; 16],
}

fn public(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    (1..224).contains(&a)
        && !ip.is_private()
        && !ip.is_link_local()
        && !ip.is_loopback()
        && !ip.is_documentation()
        && !matches!(
            (a, b, c),
            (100, 64..=127, _) | (192, 0, 0) | (192, 88, 99) | (198, 18..=19, _)
        )
}

/// An address packets may go to at all. Going there first also takes a port of at least
/// [`paths::MIN_PROBE_PORT`].
pub(super) fn candidate(address: SocketAddrV4) -> io::Result<SocketAddrV4> {
    if address.port() < MIN_MAPPED_PORT {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    #[cfg(any(test, feature = "fake-backend"))]
    if address.ip().is_loopback() && (cfg!(test) || lab().is_some()) {
        return Ok(address);
    }
    if !public(*address.ip()) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(address)
}

#[cfg(test)]
tokio::task_local! {
    /// The test server of a unit test's whole session.
    pub(super) static LAB: Lab;
}

/// The test server the environment names, for the end-to-end tests: its address, with `!` before
/// it to keep the two ends from reaching each other without it.
pub(super) fn lab() -> Option<Lab> {
    #[cfg(test)]
    if let Ok(lab) = LAB.try_with(|lab| *lab) {
        return Some(lab);
    }
    #[cfg(feature = "fake-backend")]
    if let Ok(server) = std::env::var("PLXD_TEST_TURN") {
        let relayed = server.strip_prefix('!');
        return Some(Lab {
            server: relayed.unwrap_or(&server).parse().ok()?,
            direct: relayed.is_none(),
        });
    }
    None
}

async fn binding(
    socket: &UdpSocket,
    server: SocketAddr,
    waits: [u64; 2],
    progress: &Progress,
) -> io::Result<SocketAddrV4> {
    let read = |cx: &mut Context<'_>, buf: &mut ReadBuf<'_>| socket.poll_recv_from(cx, buf);
    question(socket, read, server, waits, progress).await
}

/// Asks `server` for `socket`'s address from outside, once for each of `waits`. `read` is how the
/// socket reads, which a test can make fail.
async fn question(
    socket: &UdpSocket,
    mut read: impl FnMut(&mut Context<'_>, &mut ReadBuf<'_>) -> Poll<io::Result<SocketAddr>>,
    server: SocketAddr,
    waits: [u64; 2],
    progress: &Progress,
) -> io::Result<SocketAddrV4> {
    progress.mark("stun");
    let request = Message::builder_request(BINDING, MessageWriteVec::new()).finish();
    let id = Message::from_bytes(&request)
        .map_err(io::Error::other)?
        .transaction_id();
    let mut buf = [0; 1500];
    for wait in waits {
        // Windows reports here, or at a read, that something refused an earlier packet. The socket
        // still works, so that's no more than a question without an answer.
        let _ = socket.send_to(&request, server).await;
        let response = async {
            loop {
                let mut packet = ReadBuf::new(&mut buf);
                let Ok(source) = poll_fn(|cx| read(cx, &mut packet)).await else {
                    sleep(Duration::from_millis(50)).await;
                    continue;
                };
                if source != server {
                    continue;
                }
                let Ok(msg) = Message::from_bytes(packet.filled()) else {
                    continue;
                };
                if msg.transaction_id() != id
                    || msg.method() != BINDING
                    || msg.class() != MessageClass::Success
                {
                    continue;
                }
                progress.mark("mapping");
                let mapped = msg
                    .attribute::<XorMappedAddress>()
                    .map_err(io::Error::other)?;
                return match mapped.addr(id) {
                    SocketAddr::V4(address) => {
                        if address.port() < MIN_MAPPED_PORT {
                            progress.mark("mapping_port");
                        }
                        candidate(address)
                    }
                    SocketAddr::V6(_) => Err(io::ErrorKind::InvalidData.into()),
                };
            }
        };
        if let Ok(result) = timeout(Duration::from_millis(wait), response).await {
            return result;
        }
    }
    progress.mark("stun_timeout");
    Err(io::ErrorKind::TimedOut.into())
}

async fn resolve(name: &str, port: u16) -> io::Result<SocketAddr> {
    tokio::net::lookup_host((name, port))
        .await?
        .find(|s| matches!(s.ip(), std::net::IpAddr::V4(ip) if public(ip)))
        .ok_or_else(|| io::ErrorKind::AddrNotAvailable.into())
}

/// The TURN server for a session whose address came from `stun`, on the port that got through. A
/// test's own, on this computer, is both.
pub(super) async fn turn_server(stun: SocketAddr) -> io::Result<SocketAddr> {
    if stun.ip().is_loopback() {
        return Ok(stun);
    }
    resolve(TURN, stun.port()).await
}

/// A socket, its address from outside, and the server that said so.
async fn discover(
    lab: Option<Lab>,
    progress: &Progress,
) -> io::Result<(UdpSocket, SocketAddrV4, SocketAddr)> {
    if let Some(lab) = lab {
        let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let mut address = binding(&socket, lab.server, [500, 1000], progress).await?;
        if !lab.direct {
            // Neither end may send to so low a port unasked, nor hears from the other there.
            address.set_port(MIN_MAPPED_PORT);
        }
        return Ok((socket, address, lab.server));
    }
    progress.mark("dns");
    let server = resolve(STUN, PORTS[0]).await?;
    progress.mark("socket");
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await?;
    let mut failed = io::ErrorKind::TimedOut.into();
    for (port, waits) in PORTS.into_iter().zip([[250, 500], [500, 1000]]) {
        let server = SocketAddr::new(server.ip(), port);
        match binding(&socket, server, waits, progress).await {
            Ok(address) => return Ok((socket, address, server)),
            Err(error) => failed = error,
        }
    }
    Err(failed)
}

pub(super) async fn gather(
    lab: Option<Lab>,
    progress: Arc<Progress>,
) -> io::Result<(Attempt, Offer)> {
    let found = timeout(Duration::from_secs(4), discover(lab, &progress)).await;
    let (socket, address, server) = match found {
        Ok(Ok(found)) => found,
        Ok(Err(error)) => {
            if progress.stage() == Some("stun_timeout") {
                progress.moved(None, Some(Why::Blocked));
            }
            return Err(error);
        }
        Err(_) => return Err(io::ErrorKind::TimedOut.into()),
    };
    progress.mark("local_setup");
    offer(socket, address, server, progress)
}

fn offer(
    socket: UdpSocket,
    address: SocketAddrV4,
    server: SocketAddr,
    progress: Arc<Progress>,
) -> io::Result<(Attempt, Offer)> {
    let cert = rcgen::generate_simple_self_signed(vec![NAME.into()]).map_err(io::Error::other)?;
    let certificate = CertificateDer::from(cert.cert);
    let key = PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der());
    let mut check = [0; 16];
    getrandom::fill(&mut check).map_err(io::Error::other)?;
    let offer = Offer {
        address,
        certificate: BASE64URL_NOPAD.encode(&certificate),
        check,
    };
    Ok((
        Attempt {
            progress,
            socket,
            server,
            address,
            certificate,
            key,
            check,
        },
        offer,
    ))
}

/// How the session's QUIC connection behaves, on the host or the client.
fn transport(host: bool) -> Arc<TransportConfig> {
    let mut transport = TransportConfig::default();
    transport
        .max_concurrent_uni_streams(0u8.into())
        .max_concurrent_bidi_streams(u8::from(host).into())
        .datagram_receive_buffer_size(None)
        // Every path takes QUIC's smallest packet, and the session can change path at any time.
        .mtu_discovery_config(None)
        .keep_alive_interval(Some(Duration::from_secs(2)))
        // Leave time for a keepalive and relay recovery within the desktop's 10 s.
        .max_idle_timeout(Some(quinn::VarInt::from_u32(5_000).into()));
    Arc::new(transport)
}

fn endpoint(socket: Arc<paths::Socket>) -> io::Result<Endpoint> {
    // Keeps a bit set in every packet that tells QUIC's from the paths' own.
    let mut config = EndpointConfig::default();
    config.grease_quic_bit(false);
    let runtime = Arc::new(quinn::TokioRuntime);
    Endpoint::new_with_abstract_socket(config, None, socket, runtime)
}

/// Even a chain signed by the advertised key must not replace the exact leaf, `expected`.
fn identified(connection: &quinn::Connection, expected: CertificateDer<'static>) -> io::Result<()> {
    let identity = connection
        .peer_identity()
        .and_then(|id| id.downcast::<Vec<CertificateDer<'static>>>().ok())
        .ok_or(io::ErrorKind::PermissionDenied)?;
    if identity.as_slice() != [expected] {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

impl Attempt {
    /// Opens the session to `peer` over whichever path answers first.
    pub(super) async fn connect(
        self,
        peer: Offer,
        relayed: Relayed,
    ) -> io::Result<(Direct, Running)> {
        timeout(Duration::from_secs(12), self.open(peer, relayed)).await?
    }

    async fn open(self, peer: Offer, relayed: Relayed) -> io::Result<(Direct, Running)> {
        let progress = self.progress;
        progress.mark("offer");
        let address = candidate(peer.address)?;
        let (expected, roots) = peer.trusted()?;

        progress.mark("probe");
        let host = matches!(relayed, Relayed::Host(..));
        let keys = if host {
            Keys::new(host, &self.check, &peer.check)
        } else {
            Keys::new(host, &peer.check, &self.check)
        };
        // Few routers pass a packet from their network back into it.
        let why = if address.ip() == self.address.ip() {
            Why::SameNetwork
        } else {
            Why::NoAnswer
        };
        let join = match relayed {
            Relayed::Host(ask, ready) => Join::Allocate {
                stun: self.server,
                ask,
                ready,
            },
            Relayed::Client(address) => Join::Told(address),
        };
        let Paths {
            socket,
            mut way,
            connected,
            driver,
        } = paths::start(self.socket, keys, address, why, join, Arc::clone(&progress));
        let paths = AbortOnDropHandle::new(tokio::spawn(driver));
        way.wait_for(Option::is_some)
            .await
            .map_err(io::Error::other)?;

        progress.mark("quic_setup");
        let endpoint = endpoint(socket)?;
        let transport = transport(host);
        let connection = if host {
            let verifier = rustls::server::WebPkiClientVerifier::builder(Arc::new(roots))
                .build()
                .map_err(io::Error::other)?;
            let mut tls = rustls::ServerConfig::builder()
                .with_client_cert_verifier(verifier)
                .with_single_cert(vec![self.certificate], self.key.into())
                .map_err(io::Error::other)?;
            tls.alpn_protocols = vec![ALPN.to_vec()];
            let crypto = QuicServerConfig::try_from(tls).map_err(io::Error::other)?;
            let mut server = quinn::ServerConfig::with_crypto(Arc::new(crypto));
            server
                .migration(false)
                .max_incoming(1)
                .transport_config(transport);
            endpoint.set_server_config(Some(server));
            progress.mark("quic_incoming");
            let incoming = endpoint
                .accept()
                .await
                .ok_or(io::ErrorKind::ConnectionAborted)?;
            progress.mark("quic_handshake");
            let accepted = incoming.accept()?;
            endpoint.set_server_config(None);
            accepted.await?
        } else {
            let mut tls = rustls::ClientConfig::builder()
                .with_root_certificates(roots)
                .with_client_auth_cert(vec![self.certificate], self.key.into())
                .map_err(io::Error::other)?;
            tls.alpn_protocols = vec![ALPN.to_vec()];
            let crypto = QuicClientConfig::try_from(tls).map_err(io::Error::other)?;
            let mut client = quinn::ClientConfig::new(Arc::new(crypto));
            client.transport_config(transport);
            progress.mark("quic_handshake");
            endpoint
                .connect_with(client, address.into(), NAME)
                .map_err(io::Error::other)?
                .await?
        };

        progress.mark("quic_identity");
        identified(&connection, expected)?;
        progress.mark("quic_confirmation");
        let (send, recv) = if host {
            connection.accept_bi().await?
        } else {
            connection.open_bi().await?
        };
        let mut direct = tokio::io::join(recv, send);
        // Opening a stream alone sends no packet. Confirm both peers accepted before
        // returning it to the WebSocket switch.
        direct.write_u8(1).await?;
        if direct.read_u8().await? != 1 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let _ = connected.send(connection.clone());
        let running = Running {
            connection,
            _paths: paths,
        };
        Ok((direct, running))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::direct::turn_server::TurnServer;
    use crate::direct::{Carried, Credential, Link, Path, Role, Route, WsRole};
    use futures_util::{SinkExt as _, StreamExt as _};
    use std::cell::Cell;
    use std::collections::{BTreeSet, VecDeque};
    use std::ops::Range;
    use std::sync::Mutex;
    use std::sync::atomic::Ordering;
    use tokio::sync::watch;
    use tokio::time::{Instant, sleep_until};
    use tokio_tungstenite::{WebSocketStream, tungstenite::Message as Frame};

    const LOW: Range<u16> = 9_000..paths::MIN_PROBE_PORT;
    const HIGH: Range<u16> = paths::MIN_PROBE_PORT..12_000;

    #[test]
    fn public_unicast_unprivileged_ports_only() {
        for ip in [
            "0.1.1.1",
            "10.0.0.1",
            "100.64.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.1.2",
            "192.0.0.10",
            "192.0.2.1",
            "192.88.99.1",
            "192.168.1.1",
            "198.18.0.1",
            "224.0.0.1",
            "240.0.0.1",
            "255.255.255.255",
        ] {
            assert!(!public(ip.parse().unwrap()));
        }
        for port in [0, 53, 1023, 1024, 10239, 10240, 65535] {
            let address = |ip| SocketAddrV4::new(ip, port);
            assert!(candidate(address(Ipv4Addr::new(10, 0, 0, 1))).is_err());
            for ip in [Ipv4Addr::new(1, 1, 1, 1), Ipv4Addr::LOCALHOST] {
                assert_eq!(candidate(address(ip)).is_ok(), port >= 1024);
            }
        }
    }

    /// A socket on the highest free port in `ports` that no test had yet. After a port's socket
    /// closed, packets may still come for it, such as QUIC's last ones or checks of a peer that's
    /// gone, and another test would take them for its own.
    async fn bound(mut ports: Range<u16>) -> UdpSocket {
        static HAD: Mutex<BTreeSet<u16>> = Mutex::new(BTreeSet::new());
        loop {
            let port = ports.next_back().unwrap();
            let new = HAD.lock().unwrap().insert(port);
            if new && let Ok(socket) = UdpSocket::bind((Ipv4Addr::LOCALHOST, port)).await {
                return socket;
            }
        }
    }

    fn v4(address: SocketAddr) -> SocketAddrV4 {
        let SocketAddr::V4(address) = address else {
            unreachable!()
        };
        address
    }

    /// One end whose address from outside is `outside`, with the server at `server`.
    fn end(
        socket: UdpSocket,
        outside: SocketAddr,
        server: SocketAddr,
    ) -> (Attempt, Offer, watch::Receiver<Carried>) {
        let (send, carried) = watch::channel(Carried::default());
        let (attempt, offer) = offer(
            socket,
            v4(outside),
            server,
            Progress::new(send, Arc::default()),
        )
        .unwrap();
        (attempt, offer, carried)
    }

    async fn plain(ports: Range<u16>) -> (Attempt, Offer) {
        let socket = bound(ports).await;
        let address = socket.local_addr().unwrap();
        let (attempt, offer, _) = end(socket, address, address);
        (attempt, offer)
    }

    fn unavailable() -> Ask {
        Arc::new(|| Box::pin(async { Err("unavailable") }))
    }

    fn issued(ttl: u64) -> Ask {
        use crate::direct::turn_server::{CREDENTIAL, USERNAME};
        Arc::new(move || {
            Box::pin(async move {
                Ok(Credential {
                    username: USERNAME.to_owned(),
                    password: CREDENTIAL.to_owned(),
                    ttl: Duration::from_secs(ttl),
                })
            })
        })
    }

    type Opened = (Direct, Running);

    /// Connects both ends, with the relayed address passed from the host to the client.
    async fn exchange(
        (host, host_offer): (Attempt, Offer),
        (client, client_offer): (Attempt, Offer),
        ask: Ask,
    ) -> io::Result<(Opened, Opened)> {
        let encoded = serde_json::to_vec(&host_offer).unwrap();
        assert!(encoded.len() < 2048);
        let (tell, told) = oneshot::channel();
        let (mut a, mut b) = tokio::try_join!(
            host.connect(client_offer, Relayed::Host(ask, tell)),
            client.connect(
                serde_json::from_slice(&encoded).unwrap(),
                Relayed::Client(told)
            ),
        )?;
        echo(&mut a.0, &mut b.0).await;
        Ok((a, b))
    }

    async fn echo(a: &mut Direct, b: &mut Direct) {
        let mut buf = [0; 5];
        for text in [b"hello", b"world"] {
            a.write_all(text).await.unwrap();
            b.read_exact(&mut buf).await.unwrap();
            assert_eq!(&buf, text);
            b.write_all(text).await.unwrap();
            a.read_exact(&mut buf).await.unwrap();
            assert_eq!(&buf, text);
        }
    }

    #[tokio::test]
    async fn silent_stun_is_blocked_udp_and_unanswered_checks_are_not() {
        let silent = bound(HIGH).await;
        let lab = Lab {
            server: silent.local_addr().unwrap(),
            direct: true,
        };
        let (send, carried) = watch::channel(Carried::default());
        let progress = Progress::new(send, Arc::default());
        let error = gather(Some(lab), Arc::clone(&progress)).await.err();
        assert_eq!(error.unwrap().kind(), io::ErrorKind::TimedOut);
        assert_eq!(progress.stage(), Some("stun_timeout"));
        assert_eq!(carried.borrow().why, Some(Why::Blocked));

        let (attempt, _, carried) = end(bound(HIGH).await, lab.server, lab.server);
        let (_, unanswered) = plain(HIGH).await;
        let progress = Arc::clone(&attempt.progress);
        let (_tell, told) = oneshot::channel();
        assert!(
            attempt
                .connect(unanswered, Relayed::Client(told))
                .await
                .is_err()
        );
        assert_eq!(progress.stage(), Some("probe"));
        assert_eq!(carried.borrow().why, Some(Why::SameNetwork));
    }

    /// Windows fails a read when something refused an earlier packet, once for each.
    #[tokio::test]
    async fn a_refused_question_is_one_without_an_answer() {
        let server = TurnServer::start((Ipv4Addr::LOCALHOST, 0).into()).await;
        let nobody = bound(HIGH).await;
        for (server, refused, stage) in [
            (server.address, 1, "mapping"),
            (nobody.local_addr().unwrap(), 2, "stun_timeout"),
        ] {
            let socket = bound(HIGH).await;
            let progress = Progress::new(watch::Sender::default(), Arc::default());
            let mut left = refused;
            let read = |cx: &mut Context<'_>, buf: &mut ReadBuf<'_>| {
                if left > 0 {
                    left -= 1;
                    return Poll::Ready(Err(io::ErrorKind::ConnectionReset.into()));
                }
                socket.poll_recv_from(cx, buf)
            };
            let found = question(&socket, read, server, [200, 200], &progress).await;
            assert_eq!(progress.stage(), Some(stage));
            assert_eq!(found.is_ok(), stage == "mapping");
        }
    }

    #[tokio::test]
    async fn a_lower_port_can_initiate_in_either_role() {
        for (host, client) in [(LOW, HIGH), (HIGH, LOW)] {
            let ends = exchange(plain(host).await, plain(client).await, unavailable());
            assert!(ends.await.is_ok());
        }
    }

    #[tokio::test]
    async fn a_low_port_gets_only_answers_to_checks_its_owner_signed() {
        let (host, host_offer) = plain(HIGH).await;
        let to = host_offer.address;
        let (low, low_offer) = plain(LOW).await;
        let client = Keys::new(false, &host.check, &low.check);
        let stranger = Keys::new(false, &low.check, &host.check);
        let itself = Keys::new(true, &host.check, &low.check);
        let low = low.socket;
        let mut buf = [0; 1500];
        let mut read = async || {
            let read = timeout(Duration::from_millis(400), low.recv(&mut buf)).await;
            read.ok().map(|n| buf[..n.unwrap()].to_vec())
        };
        let probe = async {
            assert!(read().await.is_none(), "sent to a low port unasked");
            let id = [7; paths::ID];
            let forged = stranger.check(paths::PING, &id);
            let reflected = itself.check(paths::PING, &id);
            for packet in [&forged[..], &reflected, &[0; 20], &[0x40; 1200], &[]] {
                low.send_to(packet, to).await.unwrap();
            }
            assert!(
                read().await.is_none(),
                "answered a check its peer didn't sign"
            );
            // Its own check of the address, then the answer.
            low.send_to(&client.check(paths::PING, &id), to)
                .await
                .unwrap();
            let ping = read().await.unwrap();
            assert_eq!(client.verify(&ping).unwrap().0, paths::PING);
            assert_eq!(
                client.verify(&read().await.unwrap()),
                Some((paths::PONG, id))
            );
            // A flood gets a bounded answer.
            for _ in 0..50 {
                low.send_to(&client.check(paths::PING, &id), to)
                    .await
                    .unwrap();
            }
            let mut answers = 0;
            while read().await.is_some() {
                answers += 1;
            }
            assert!(answers <= 2 * 20, "{answers}");
        };
        let (tell, _told) = oneshot::channel();
        tokio::select! {
            _ = host.connect(low_offer, Relayed::Host(unavailable(), tell)) => panic!("connected"),
            () = probe => {}
        }
    }

    const FAST: u32 = u32::MAX;

    /// Each device sends to the other NAT's public socket. Forwards from the sender's public
    /// socket, but drops inbound packets until the recipient sent one out. Passes `rate` bytes a
    /// second, with a queue of 150 ms, and nothing at 0.
    async fn forward(outside: &[UdpSocket; 2], inside: [SocketAddr; 2], rate: &Cell<u32>) {
        let mut open = [false; 2];
        let mut buffers = [vec![0; 65536], vec![0; 65536]];
        let [a, b] = &mut buffers;
        let mut queue = VecDeque::<(Instant, usize, Vec<u8>)>::new();
        let mut free = Instant::now();
        loop {
            let next = queue.front().map_or(free, |(at, ..)| *at);
            let (to, (n, source)) = tokio::select! {
                result = outside[0].recv_from(a) => (0, result.unwrap()),
                result = outside[1].recv_from(b) => (1, result.unwrap()),
                () = sleep_until(next), if !queue.is_empty() => {
                    let (_, to, packet) = queue.pop_front().unwrap();
                    outside[1 - to].send_to(&packet, inside[to]).await.unwrap();
                    continue;
                }
            };
            let from = 1 - to;
            assert_eq!(source, inside[from]);
            open[from] = true;
            let now = Instant::now();
            if open[to] && rate.get() > 0 && free < now + Duration::from_millis(150) {
                let bytes = if to == 0 { &a[..n] } else { &b[..n] };
                free = free.max(now) + Duration::from_secs(n as u64) / rate.get();
                queue.push_back((free, to, bytes.to_vec()));
            }
        }
    }

    /// Two ends behind such NATs, whose public ports are in `ports`.
    async fn behind_nats(
        server: SocketAddr,
        ports: [Range<u16>; 2],
    ) -> (
        [UdpSocket; 2],
        [SocketAddr; 2],
        [(Attempt, Offer, watch::Receiver<Carried>); 2],
    ) {
        let [host, client] = ports;
        let outside = [bound(host).await, bound(client).await];
        let sockets = [bound(12_000..15_000).await, bound(12_000..15_000).await];
        let inside = sockets
            .each_ref()
            .map(|socket| socket.local_addr().unwrap());
        let [host, client] = sockets;
        let public = outside
            .each_ref()
            .map(|socket| socket.local_addr().unwrap());
        let ends = [end(host, public[0], server), end(client, public[1], server)];
        (outside, inside, ends)
    }

    async fn becomes(carried: &mut watch::Receiver<Carried>, route: Route) -> Carried {
        *carried
            .wait_for(|carried| carried.route == route)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn punches_two_nat_filters_then_recovers_a_heartbeat_when_the_path_is_lost() {
        let silent = bound(HIGH).await.local_addr().unwrap();
        let (outside, inside, [host, client]) = behind_nats(silent, [HIGH, HIGH]).await;
        let rate = Cell::new(FAST);
        tokio::select! {
            () = forward(&outside, inside, &rate) => unreachable!(),
            () = async {
                let ends = exchange((host.0, host.1), (client.0, client.1), unavailable());
                let (a, b) = ends.await.unwrap();
                rate.set(0);
                timeout(Duration::from_secs(10), heartbeat(a, b)).await.unwrap();
            } => {}
        }
    }

    /// Sends a message of `kib` KiB and another behind it over a route that passes `rate` bytes a
    /// second, but for a `pause` soon after the start, from the client or, with `down`, from the
    /// host. Then an answer. Each has to arrive once. Says how long the two took, and how long the
    /// host then waits for its next round if this one ended.
    async fn large_message(
        rate: u32,
        kib: usize,
        down: bool,
        pause: Duration,
    ) -> (Duration, Option<Duration>) {
        let silent = bound(HIGH).await.local_addr().unwrap();
        let (outside, inside, [host, client]) = behind_nats(silent, [HIGH, HIGH]).await;
        let speed = Cell::new(FAST);
        let session = async {
            let ends = exchange((host.0, host.1), (client.0, client.1), unavailable());
            let (a, b) = ends.await.unwrap();
            let (mut host, mut client) = linked(a, b).await;
            let (from, to) = if down {
                (&mut host, &mut client)
            } else {
                (&mut client, &mut host)
            };
            speed.set(rate);
            let large = Frame::text("x".repeat(kib * 1024));
            let [next, answer] = ["next", "answer"].map(Frame::text);
            let started = Instant::now();
            let sending = async {
                from.send(large.clone()).await.unwrap();
                // Waits for room in the window, if the first one filled it.
                from.send(next.clone()).await.unwrap();
                assert_eq!(from.next().await.unwrap().unwrap(), answer);
            };
            let reading = async {
                let message = to.next().await.unwrap().unwrap();
                assert!(message == large, "another message");
                assert_eq!(to.next().await.unwrap().unwrap(), next);
                let took = started.elapsed();
                to.send(answer.clone()).await.unwrap();
                took
            };
            let pausing = async {
                if !pause.is_zero() {
                    sleep(Duration::from_millis(400)).await;
                    speed.set(0);
                    sleep(pause).await;
                    speed.set(rate);
                }
            };
            let ((), took, ()) = tokio::join!(sending, reading, pausing);
            let on_relay = [&host.path, &client.path].map(|path| matches!(path, Path::Relay));
            assert_eq!(on_relay, [host.next.is_some(); 2]);
            (took, host.next.map(|next| next.deadline() - Instant::now()))
        };
        tokio::select! {
            () = forward(&outside, inside, &speed) => unreachable!(),
            done = timeout(Duration::from_secs(20), session) => done.unwrap(),
        }
    }

    /// At 1.6, 1 and 0.2 Mbit/s, where they would take 7 s to a minute.
    #[tokio::test]
    async fn a_slow_route_gives_a_large_message_back_soon_and_rests_for_half_an_hour() {
        let slow = [
            (25_000, 200, true),
            (25_000, 400, false),
            (25_000, 1536, false),
            (125_000, 900, true),
            (200_000, 1536, false),
        ];
        for (rate, kib, down) in slow {
            let (took, rest) = large_message(rate, kib, down, Duration::ZERO).await;
            assert!(took < Duration::from_secs(6), "{rate}, {kib}: {took:?}");
            let rest = rest.expect("the route is given up");
            assert!(rest > Duration::from_mins(29), "{rate}, {kib}: {rest:?}");
        }
    }

    /// At 2.5 Mbit/s it takes longer than one look at how the route does.
    #[tokio::test]
    async fn a_large_message_gets_the_time_a_route_just_over_the_limit_needs() {
        let (took, rest) = large_message(312_500, 1536, false, Duration::ZERO).await;
        assert!(took > Duration::from_secs(4), "{took:?}");
        assert_eq!(rest, None);
    }

    /// At 5 Mbit/s, as when Wi-Fi stalls.
    #[tokio::test]
    async fn a_pause_does_not_make_a_route_slow() {
        let pause = Duration::from_millis(2500);
        let (took, rest) = large_message(625_000, 900, true, pause).await;
        assert!(took > pause, "{took:?}");
        assert_eq!(rest, None);
    }

    /// The client's packets leave from either of two public addresses, or both, as when its network
    /// changes. The host stays with the first while that answers, follows to the second when it
    /// doesn't, and goes back to the first, the one it was offered.
    #[tokio::test]
    async fn the_direct_path_follows_a_peer_whose_address_changes() {
        let silent = bound(HIGH).await.local_addr().unwrap();
        let (outside, inside, [host, client]) = behind_nats(silent, [HIGH, HIGH]).await;
        let [host_outside, first] = &outside;
        let second = bound(HIGH).await;
        let open = Cell::new([true, false]);
        let by_second = Cell::new(0);
        let network = async {
            let mut buffers = [[0; 2048]; 3];
            let [a, b, c] = &mut buffers;
            loop {
                let (way, bytes) = tokio::select! {
                    n = host_outside.recv(a) => {
                        let bytes = &a[..n.unwrap()];
                        for (way, address) in [first, &second].into_iter().enumerate() {
                            if open.get()[way] {
                                address.send_to(bytes, inside[0]).await.unwrap();
                            }
                        }
                        continue;
                    }
                    n = first.recv(b) => (0, &b[..n.unwrap()]),
                    n = second.recv(c) => (1, &c[..n.unwrap()]),
                };
                // QUIC's, not a check.
                if way == 1 && bytes[0] & 0x40 != 0 {
                    by_second.set(by_second.get() + 1);
                }
                if open.get()[way] {
                    host_outside.send_to(bytes, inside[1]).await.unwrap();
                }
            }
        };
        let session = async {
            let ends = exchange((host.0, host.1), (client.0, client.1), unavailable());
            let (mut a, mut b) = ends.await.unwrap();
            open.set([true, true]);
            sleep(Duration::from_secs(3)).await;
            echo(&mut a.0, &mut b.0).await;
            assert_eq!(by_second.get(), 0);

            open.set([false, true]);
            // QUIC would give up after 5 s, and this with it.
            echo(&mut a.0, &mut b.0).await;
            assert!(by_second.get() > 0);

            open.set([true, true]);
            sleep(Duration::from_secs(2)).await;
            by_second.set(0);
            echo(&mut a.0, &mut b.0).await;
            assert_eq!(by_second.get(), 0);
        };
        tokio::select! {
            () = network => unreachable!(),
            () = session => {}
        }
    }

    /// The whole of 0118 beneath the session: it starts through the TURN server while the two
    /// networks drop each other's packets, moves to the direct path when they stop, and moves back
    /// when that path is lost, with the same QUIC stream carrying bytes throughout.
    #[tokio::test]
    async fn one_quic_session_moves_between_the_relayed_and_direct_paths() {
        let server = TurnServer::start((Ipv4Addr::LOCALHOST, 0).into()).await;
        let (outside, inside, ends) = behind_nats(server.address, [HIGH, HIGH]).await;
        let [mut host, mut client] = ends;
        let rate = Cell::new(0);
        // What the host's daily count for localhost sites goes by (0117).
        let flag = Arc::clone(&host.0.progress.on_direct);
        let on_direct = || flag.load(Ordering::Relaxed);
        let session = async {
            for end in [&host, &client] {
                end.0.progress.switched(true);
            }
            let started = exchange((host.0, host.1), (client.0, client.1), issued(3600));
            let (mut a, mut b) = started.await.unwrap();
            for carried in [&mut host.2, &mut client.2] {
                let settled = carried.wait_for(|carried| carried.why.is_some()).await;
                let expected = Carried {
                    route: Route::Udp,
                    why: Some(Why::SameNetwork),
                };
                assert_eq!(*settled.unwrap(), expected);
            }
            assert!(!on_direct());
            let before = server.relayed();
            echo(&mut a.0, &mut b.0).await;
            assert!(server.relayed() > before);

            rate.set(FAST);
            for carried in [&mut host.2, &mut client.2] {
                assert_eq!(becomes(carried, Route::Direct).await.why, None);
            }
            assert!(on_direct());
            // It keeps being checked, so it's still in use later.
            sleep(Duration::from_secs(3)).await;
            for carried in [&host.2, &client.2] {
                assert_eq!(carried.borrow().route, Route::Direct);
            }
            let before = server.relayed();
            echo(&mut a.0, &mut b.0).await;
            assert!(
                server.relayed() - before <= 4,
                "only the idle path's checks"
            );

            rate.set(0);
            echo(&mut a.0, &mut b.0).await;
            for carried in [&mut host.2, &mut client.2] {
                becomes(carried, Route::Udp).await;
            }
            assert!(!on_direct());
        };
        let session = timeout(Duration::from_secs(40), session);
        tokio::select! {
            () = forward(&outside, inside, &rate) => unreachable!(),
            done = session => done.unwrap(),
        }
    }

    /// A phone's hotspot gives low ports, which the host may not send to unasked, and a home router
    /// drops what comes from where nothing was sent. The client's check through TURN ends that.
    #[tokio::test]
    async fn a_low_port_that_answered_through_turn_is_reached_directly() {
        let server = TurnServer::start((Ipv4Addr::LOCALHOST, 0).into()).await;
        // What the client sends to the host's public address goes nowhere.
        let router = bound(HIGH).await;
        let public = router.local_addr().unwrap();
        let (host, host_offer, mut carried) = end(bound(HIGH).await, public, server.address);
        let client = bound(LOW).await;
        let public = client.local_addr().unwrap();
        let (client, client_offer, _) = end(client, public, server.address);
        host.progress.switched(true);
        let ends = exchange((host, host_offer), (client, client_offer), issued(3600));
        let _ends = ends.await.unwrap();
        let direct = becomes(&mut carried, Route::Direct);
        timeout(Duration::from_secs(5), direct).await.unwrap();
    }

    /// The host's and the client's end of a session that switched to QUIC.
    async fn linked(
        a: Opened,
        b: Opened,
    ) -> (Link<tokio::io::DuplexStream>, Link<tokio::io::DuplexStream>) {
        let (left, right) = tokio::io::duplex(4096);
        let link = async |relay, (direct, running): Opened, side, role| {
            let relay = WebSocketStream::from_raw_socket(relay, side, None).await;
            let mut link = Link::new(relay, role, None);
            let ws = WebSocketStream::from_raw_socket(direct, side, None).await;
            link.path = Path::Direct(Box::new(ws), running);
            link.switched = true;
            link
        };
        let host = Role::Host {
            handshake: Arc::default(),
            ask: unavailable(),
            on_direct: Arc::default(),
        };
        let client = Role::Client(watch::Sender::default());
        let host = link(left, a, WsRole::Server, host).await;
        (host, link(right, b, WsRole::Client, client).await)
    }

    async fn heartbeat(a: Opened, b: Opened) {
        let (mut host, mut client) = linked(a, b).await;
        let request = Frame::text("host/health");
        client.send(request.clone()).await.unwrap();
        assert_eq!(client.flight.sent, 1);
        let respond = async {
            assert_eq!(host.next().await.unwrap().unwrap(), request);
            host.send(Frame::text("healthy")).await.unwrap();
        };
        let ((), response) = tokio::join!(respond, client.next());
        assert_eq!(response.unwrap().unwrap(), Frame::text("healthy"));
        assert!(matches!(host.path, Path::Relay));
        assert!(matches!(client.path, Path::Relay));
    }

    #[tokio::test]
    async fn either_mismatched_identity_prevents_the_switch() {
        for replace_host in [true, false] {
            let mut host = plain(HIGH).await;
            let mut client = plain(HIGH).await;
            let (_, other) = plain(HIGH).await;
            let forged = if replace_host { &mut host } else { &mut client };
            forged.1.certificate = other.certificate;
            let verifier = if replace_host { &client } else { &host };
            let progress = Arc::clone(&verifier.0.progress);
            assert!(exchange(host, client, unavailable()).await.is_err());
            assert_eq!(progress.stage(), Some("quic_handshake"));
        }
    }

    #[tokio::test]
    async fn a_session_ends_with_its_credential() {
        let server = TurnServer::start((Ipv4Addr::LOCALHOST, 0).into()).await;
        let (_outside, _, [host, client]) = behind_nats(server.address, [HIGH, HIGH]).await;
        // A minute is left over for the next credential, so this one is good for two seconds.
        let ends = exchange((host.0, host.1), (client.0, client.1), issued(62));
        let (_host, mut client) = ends.await.unwrap();
        let mut buf = [0; 1];
        let read = timeout(Duration::from_secs(4), client.0.read_exact(&mut buf));
        assert!(
            read.await
                .expect("closed before QUIC's 5 s timeout")
                .is_err()
        );
    }
}
