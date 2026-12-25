//! One advertised UDP socket per approved session. STUN only tells us where to send packets.
//! The trust anchors are the two disposable certificates exchanged inside pinned TLS.
//! Neither a forged STUN reply nor an address on its own authenticates a connection.

use std::io;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use data_encoding::BASE64URL_NOPAD;
use quinn::crypto::rustls::{QuicClientConfig, QuicServerConfig};
use quinn::{Endpoint, TransportConfig};
use ring::hmac;
use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use serde::{Deserialize, Serialize};
use stun_types::attribute::XorMappedAddress;
use stun_types::message::{BINDING, Message, MessageClass, MessageWrite, MessageWriteVec};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UdpSocket;
use tokio::time::{Instant, timeout, timeout_at};

const NAME: &str = "direct.parallax.invalid";
const ALPN: &[u8] = b"plxd-direct-v1";
const MIN_MAPPED_PORT: u16 = 1024;
const MIN_PROBE_PORT: u16 = 10_240;
const STUN_DELAYS_MS: &[u64] = &[500, 1000];
const PROBES: u32 = 5;
const INTERVAL: Duration = Duration::from_millis(250);

pub(super) type Direct = tokio::io::Join<quinn::RecvStream, quinn::SendStream>;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Offer {
    address: SocketAddrV4,
    certificate: String,
    check: [u8; 16],
}

// Only fixed stage labels and a flag survive cancellation or a timeout.
// Never retain packet data, endpoints or errors for logging.
#[derive(Clone, Copy, Default)]
pub(super) struct Snapshot {
    pub(super) stage: Option<&'static str>,
    pub(super) check_from_other_port: Option<bool>,
}

#[derive(Default)]
pub(super) struct Progress(Mutex<Snapshot>);

impl Progress {
    pub(super) fn mark(&self, stage: &'static str) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).stage = Some(stage);
    }

    pub(super) fn snapshot(&self) -> Snapshot {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn discovery_timeout(&self) {
        if self.snapshot().stage == Some("stun") {
            self.mark("stun_timeout");
        }
    }

    fn ignored(&self, peer: &Offer, source: SocketAddr, packet: &[u8]) {
        if source.ip() == *peer.address.ip()
            && source.port() != peer.address.port()
            && packet == peer.check
        {
            self.0
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .check_from_other_port = Some(true);
        }
    }
}

pub(super) struct Attempt {
    progress: Arc<Progress>,
    socket: UdpSocket,
    low_port: bool,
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

fn candidate(address: SocketAddrV4) -> io::Result<SocketAddrV4> {
    if address.port() < MIN_MAPPED_PORT {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    #[cfg(any(test, feature = "fake-backend"))]
    if loopback() && address.ip().is_loopback() {
        return Ok(address);
    }
    if !public(*address.ip()) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(address)
}

async fn binding(
    socket: &UdpSocket,
    server: SocketAddr,
    progress: &Progress,
    delays_ms: &[u64],
) -> io::Result<SocketAddrV4> {
    progress.mark("stun");
    let request = Message::builder_request(BINDING, MessageWriteVec::new()).finish();
    let id = Message::from_bytes(&request)
        .map_err(io::Error::other)?
        .transaction_id();
    let mut buf = [0; 1500];
    for &delay in delays_ms {
        socket.send_to(&request, server).await?;
        let response = async {
            loop {
                let (n, source) = socket.recv_from(&mut buf).await?;
                if source != server {
                    continue;
                }
                let Ok(msg) = Message::from_bytes(&buf[..n]) else {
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
        if let Ok(result) = timeout(Duration::from_millis(delay), response).await {
            return result;
        }
    }
    progress.mark("stun_timeout");
    Err(io::ErrorKind::TimedOut.into())
}

async fn select_mapping(
    server: SocketAddr,
    progress: &Progress,
    deadline: Instant,
) -> io::Result<(UdpSocket, SocketAddrV4)> {
    let mapped = async |delays_ms: &[u64]| {
        progress.mark("socket");
        let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await?;
        let address = binding(&socket, server, progress, delays_ms).await?;
        io::Result::Ok((socket, address))
    };
    let first = timeout_at(deadline, mapped(STUN_DELAYS_MS))
        .await
        .inspect_err(|_| progress.discovery_timeout())??;
    // A lower port cannot receive the peer's first probe. Keep this socket live
    // while trying one fresh mapping that would let both NATs open simultaneously.
    let now = Instant::now();
    if first.1.port() < MIN_PROBE_PORT
        && now < deadline
        && let Ok(Ok(next)) = timeout_at(
            deadline.min(now + Duration::from_millis(250)),
            mapped(&STUN_DELAYS_MS[..1]),
        )
        .await
        && next.1.port() >= MIN_PROBE_PORT
    {
        return Ok(next);
    }
    Ok(first)
}

async fn discover(progress: &Progress) -> io::Result<(UdpSocket, SocketAddrV4)> {
    let deadline = Instant::now() + Duration::from_secs(3);
    #[cfg(any(test, feature = "fake-backend"))]
    if loopback() {
        progress.mark("socket");
        return timeout_at(deadline, local_binding(progress))
            .await
            .inspect_err(|_| progress.discovery_timeout())?;
    }
    progress.mark("dns");
    let lookup = tokio::net::lookup_host(("stun.cloudflare.com", 3478));
    let server = timeout_at(deadline, lookup)
        .await??
        .find(|s| matches!(s.ip(), std::net::IpAddr::V4(ip) if public(ip)))
        .ok_or(io::ErrorKind::AddrNotAvailable)?;
    select_mapping(server, progress, deadline).await
}

pub(super) async fn gather(progress: Arc<Progress>) -> io::Result<(Attempt, Offer)> {
    let (socket, address) = discover(&progress).await?;
    progress.mark("local_setup");
    offer(socket, address, progress)
}

fn offer(
    socket: UdpSocket,
    address: SocketAddrV4,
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
            low_port: address.port() < MIN_PROBE_PORT,
            certificate,
            key,
            check,
        },
        offer,
    ))
}

// A plain echo service must not be able to complete the challenge.
fn proof_key(low: &[u8; 16], high: &[u8; 16]) -> hmac::Key {
    let key = [b"plxd-direct-v1:return".as_slice(), low, high].concat();
    hmac::Key::new(hmac::HMAC_SHA256, &key)
}

impl Attempt {
    // A lower port can only receive replies. Even the sender of a valid offer
    // must receive our fresh challenge on that socket before we start QUIC.
    async fn answer_low(&self, peer: &Offer) -> io::Result<()> {
        self.progress.mark("wait_probe");
        let key = proof_key(&peer.check, &self.check);
        let mut challenge = [0; 16];
        getrandom::fill(&mut challenge).map_err(io::Error::other)?;
        let mut replies = 0;
        let mut buf = [0; 1500];
        loop {
            let (n, source) = self.socket.recv_from(&mut buf).await?;
            if source != SocketAddr::V4(peer.address) {
                self.progress.ignored(peer, source, &buf[..n]);
                continue;
            }
            if buf[..n] == peer.check && replies < PROBES {
                self.socket.send_to(&challenge, source).await?;
                replies += 1;
                self.progress.mark("wait_proof");
            } else if replies > 0 && n == 32 && hmac::verify(&key, &challenge, &buf[..n]).is_ok() {
                // Two copies tolerate one lost reply and fit the 32-byte proof.
                for _ in 0..2 {
                    self.socket.send_to(&self.check, source).await?;
                }
                return Ok(());
            }
        }
    }

    async fn punch(&self, peer: &Offer) -> io::Result<()> {
        if peer.address.port() < MIN_PROBE_PORT {
            if self.low_port {
                self.progress.mark("both_low");
                return Err(io::ErrorKind::InvalidInput.into());
            }
            // Our offer may still be in transit. Let connect's deadline bound the wait.
            return self.answer_low(peer).await;
        }
        // The lower port initiates. Only answer one challenge per probe, and
        // require the high side's original check after we send a proof.
        let mut buf = [0; 1500];
        self.progress.mark(if self.low_port {
            "wait_challenge"
        } else {
            "probe"
        });
        let mut proof_sent = false;
        for _ in 0..PROBES {
            self.socket.send_to(&self.check, peer.address).await?;
            let receive = async {
                let mut answered = false;
                loop {
                    let (n, source) = self.socket.recv_from(&mut buf).await?;
                    if source != SocketAddr::V4(peer.address) || n != 16 {
                        self.progress.ignored(peer, source, &buf[..n]);
                        continue;
                    }
                    if buf[..n] == peer.check {
                        if !self.low_port || proof_sent {
                            return Ok::<_, io::Error>(());
                        }
                    } else if self.low_port && !answered {
                        let key = proof_key(&self.check, &peer.check);
                        let proof = hmac::sign(&key, &buf[..n]);
                        self.socket.send_to(proof.as_ref(), source).await?;
                        answered = true;
                        proof_sent = true;
                        self.progress.mark("wait_proof_reply");
                    }
                }
            };
            if let Ok(result) = timeout(INTERVAL, receive).await {
                result?;
                if self.low_port {
                    return Ok(());
                }
                // The first packet may have hit a closed NAT. Allow one lost reply
                // before handing this socket to QUIC, which won't answer checks.
                for _ in 0..2 {
                    self.socket.send_to(&self.check, peer.address).await?;
                }
                return Ok(());
            }
        }
        Err(io::ErrorKind::TimedOut.into())
    }

    pub(super) async fn connect(self, peer: Offer, host: bool) -> io::Result<Direct> {
        timeout(Duration::from_secs(5), self.open(peer, host)).await?
    }

    async fn open(self, peer: Offer, host: bool) -> io::Result<Direct> {
        self.progress.mark("offer");
        let address = SocketAddr::V4(candidate(peer.address)?);
        let expected = CertificateDer::from(
            BASE64URL_NOPAD
                .decode(peer.certificate.as_bytes())
                .map_err(io::Error::other)?,
        );
        let mut roots = rustls::RootCertStore::empty();
        roots.add(expected.clone()).map_err(io::Error::other)?;
        self.punch(&peer).await?;

        self.progress.mark("quic_setup");
        let mut transport = TransportConfig::default();
        transport
            .max_concurrent_uni_streams(0u8.into())
            .max_concurrent_bidi_streams(u8::from(host).into())
            .datagram_receive_buffer_size(None)
            .keep_alive_interval(Some(Duration::from_secs(2)))
            // Leave time for a keepalive and relay recovery within the desktop's 10 s.
            .max_idle_timeout(Some(quinn::VarInt::from_u32(5_000).into()));
        let endpoint = Endpoint::new(
            quinn::EndpointConfig::default(),
            None,
            self.socket.into_std()?,
            Arc::new(quinn::TokioRuntime),
        )?;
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
                .transport_config(Arc::new(transport));
            endpoint.set_server_config(Some(server));
            self.progress.mark("quic_incoming");
            loop {
                let incoming = endpoint
                    .accept()
                    .await
                    .ok_or(io::ErrorKind::ConnectionAborted)?;
                if incoming.remote_address() == address {
                    self.progress.mark("quic_handshake");
                    let accepted = incoming.accept()?;
                    endpoint.set_server_config(None);
                    break accepted.await?;
                }
                incoming.ignore();
            }
        } else {
            let mut tls = rustls::ClientConfig::builder()
                .with_root_certificates(roots)
                .with_client_auth_cert(vec![self.certificate], self.key.into())
                .map_err(io::Error::other)?;
            tls.alpn_protocols = vec![ALPN.to_vec()];
            let crypto = QuicClientConfig::try_from(tls).map_err(io::Error::other)?;
            let mut client = quinn::ClientConfig::new(Arc::new(crypto));
            client.transport_config(Arc::new(transport));
            self.progress.mark("quic_handshake");
            endpoint
                .connect_with(client, address, NAME)
                .map_err(io::Error::other)?
                .await?
        };

        // Even a chain signed by the advertised key must not replace the exact leaf.
        self.progress.mark("quic_identity");
        let identity = connection
            .peer_identity()
            .and_then(|id| id.downcast::<Vec<CertificateDer<'static>>>().ok())
            .ok_or(io::ErrorKind::PermissionDenied)?;
        if identity.as_slice() != [expected] || connection.remote_address() != address {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        self.progress.mark("quic_confirmation");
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
        Ok(direct)
    }
}

#[cfg(any(test, feature = "fake-backend"))]
fn loopback() -> bool {
    cfg!(test) || std::env::var("PLXD_TEST_DIRECT_LOOPBACK").is_ok_and(|s| s == "1")
}

#[cfg(any(test, feature = "fake-backend"))]
async fn reply(server: &UdpSocket, mapping: Option<SocketAddr>) -> io::Result<SocketAddr> {
    use stun_types::message::MessageWriteExt;
    let mut buf = [0; 1500];
    let (n, source) = server.recv_from(&mut buf).await?;
    let request = Message::from_bytes(&buf[..n]).map_err(io::Error::other)?;
    if request.class() != MessageClass::Request {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut reply = Message::builder_success(&request, MessageWriteVec::new());
    reply
        .add_attribute(&XorMappedAddress::new(
            mapping.unwrap_or(source),
            request.transaction_id(),
        ))
        .map_err(io::Error::other)?;
    server.send_to(&reply.finish(), source).await?;
    Ok(source)
}

#[cfg(any(test, feature = "fake-backend"))]
async fn local_binding(progress: &Progress) -> io::Result<(UdpSocket, SocketAddrV4)> {
    let server = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let (_, address) = tokio::try_join!(
        reply(&server, None),
        binding(&socket, server.local_addr()?, progress, STUN_DELAYS_MS)
    )?;
    Ok((socket, address))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::direct::{Link, Path, Role, WsRole};
    use futures_util::{SinkExt as _, StreamExt as _};
    use std::cell::Cell;
    use tokio_tungstenite::{WebSocketStream, tungstenite::Message as Frame};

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

    async fn mapping(ports: std::ops::Range<u16>) -> (Attempt, Offer) {
        let addrs: Vec<_> = ports
            .rev()
            .map(|port| SocketAddr::from((Ipv4Addr::LOCALHOST, port)))
            .collect();
        let socket = UdpSocket::bind(addrs.as_slice()).await.unwrap();
        let SocketAddr::V4(address) = socket.local_addr().unwrap() else {
            unreachable!()
        };
        offer(socket, candidate(address).unwrap(), Arc::default()).unwrap()
    }

    #[tokio::test(start_paused = true)]
    async fn distinguishes_silent_stun_from_unanswered_direct_checks() {
        let (low, _) = mapping(9000..MIN_PROBE_PORT).await;
        let (high, higher) = mapping(MIN_PROBE_PORT..12_000).await;
        let server = high.socket.local_addr().unwrap();
        let progress = Arc::clone(&low.progress);
        let err = binding(&low.socket, server, &progress, STUN_DELAYS_MS)
            .await
            .unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::TimedOut);
        assert_eq!(progress.snapshot().stage, Some("stun_timeout"));

        assert!(low.connect(higher, true).await.is_err());
        assert_eq!(progress.snapshot().stage, Some("wait_challenge"));
        assert_eq!(progress.snapshot().check_from_other_port, None);
    }

    #[tokio::test]
    async fn a_lower_port_can_initiate_in_either_role() {
        for host_is_low in [true, false] {
            let (low, lower) = mapping(9000..MIN_PROBE_PORT).await;
            let (high, higher) = mapping(MIN_PROBE_PORT..12_000).await;
            if host_is_low {
                exchange(low, lower, high, higher).await;
            } else {
                exchange(high, higher, low, lower).await;
            }
        }
    }

    #[tokio::test]
    async fn lower_ports_require_an_inbound_check_and_return_proof() {
        let (low, lower) = mapping(9000..MIN_PROBE_PORT).await;
        let (high, higher) = mapping(MIN_PROBE_PORT..12_000).await;
        let (other, _) = mapping(9000..MIN_PROBE_PORT).await;
        let rejected = timeout(Duration::from_secs(1), other.punch(&lower))
            .await
            .unwrap();
        assert_eq!(rejected.unwrap_err().kind(), io::ErrorKind::InvalidInput);
        assert_eq!(other.progress.snapshot().stage, Some("both_low"));
        let probe = async {
            low.socket.connect(higher.address).await.unwrap();
            other.socket.connect(higher.address).await.unwrap();
            let read = || async {
                let mut data = [0; 1500];
                let n = low.socket.recv(&mut data).await.unwrap();
                data[..n].to_vec()
            };
            let quiet = || async {
                let mut data = [0; 1500];
                tokio::select! {
                    _ = read() => panic!("unexpected reply to lower port"),
                    _ = other.socket.recv(&mut data) => panic!("reply to wrong address"),
                    () = tokio::time::sleep(Duration::from_millis(50)) => {}
                }
            };
            other.socket.send(&lower.check).await.unwrap();
            low.socket.send(&[0; 16]).await.unwrap();
            quiet().await;
            low.socket.send(&lower.check).await.unwrap();
            let challenge = read().await;
            assert_eq!(challenge.len(), 16);
            assert_ne!(challenge, higher.check);
            let proof = hmac::sign(&proof_key(&lower.check, &higher.check), &challenge);
            low.socket.send(&challenge).await.unwrap();
            low.socket.send(&[0; 32]).await.unwrap();
            other.socket.send(proof.as_ref()).await.unwrap();
            quiet().await;

            // Retry after a lost challenge or proof, then exhaust the reply budget.
            for _ in 1..PROBES {
                low.socket.send(&lower.check).await.unwrap();
                assert_eq!(read().await, challenge);
            }
            low.socket.send(&lower.check).await.unwrap();
            quiet().await;
            low.socket.send(proof.as_ref()).await.unwrap();
            for _ in 0..2 {
                assert_eq!(read().await, higher.check);
            }
        };
        let (result, ()) = timeout(Duration::from_secs(3), async {
            tokio::join!(high.punch(&lower), probe)
        })
        .await
        .unwrap();
        result.unwrap();
        assert_eq!(high.progress.snapshot().check_from_other_port, Some(true));
    }

    // Each device sends to the other NAT's public socket. Forward from the sender's
    // public socket, but drop inbound packets until the recipient sent one out.
    async fn forward(outside: &[UdpSocket; 2], inside: [SocketAddrV4; 2], cut: &Cell<bool>) {
        let mut open = [false; 2];
        let mut lose_reply = None;
        let mut buffers = [vec![0; 65536], vec![0; 65536]];
        let [a, b] = &mut buffers;
        loop {
            let (to, (n, source)) = tokio::select! {
                result = outside[0].recv_from(a) => (0, result.unwrap()),
                result = outside[1].recv_from(b) => (1, result.unwrap()),
            };
            let from = 1 - to;
            assert_eq!(source, SocketAddr::V4(inside[from]));
            open[from] = true;
            if !open[to] {
                // Also lose this sender's first check after both NATs open.
                lose_reply = Some(from);
                continue;
            }
            if lose_reply == Some(from) && n == 16 {
                lose_reply = None;
                continue;
            }
            if cut.get() && to == 0 {
                continue;
            }
            let bytes = if to == 0 { &a[..n] } else { &b[..n] };
            outside[from].send_to(bytes, inside[to]).await.unwrap();
        }
    }

    async fn mapped_socket(ports: &[u16], expected: usize) -> (UdpSocket, SocketAddrV4) {
        let server = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let progress = Progress::default();
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut requests = vec![];
        let selected = select_mapping(server.local_addr().unwrap(), &progress, deadline);
        let responses = async {
            for &port in ports {
                let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
                requests.push(reply(&server, Some(addr)).await.unwrap());
            }
            loop {
                let (_, from) = server.recv_from(&mut [0; 1500]).await.unwrap();
                requests.push(from);
                assert!(requests.len() <= 2);
            }
        };
        let (socket, address) = tokio::select! {
            () = responses => unreachable!(),
            result = selected => result.unwrap(),
        };
        assert_eq!(
            requests.len(),
            if ports[0] >= MIN_PROBE_PORT { 1 } else { 2 }
        );
        if requests.len() == 2 {
            assert_ne!(requests[0], requests[1]);
        }
        assert_eq!(
            socket.local_addr().unwrap().port(),
            requests[expected].port()
        );
        assert_eq!(address.port(), ports[expected]);
        (socket, address)
    }

    #[tokio::test]
    async fn keeps_the_first_mapping_when_high_or_no_better_one_answers() {
        mapped_socket(&[MIN_PROBE_PORT], 0).await;
        mapped_socket(&[1024, 10239], 0).await;
        mapped_socket(&[1024, 53], 0).await;
        mapped_socket(&[1024], 0).await;
    }

    #[tokio::test]
    async fn second_mapping_punches_two_nat_filters_then_recovers_after_one_way_loss() {
        let bind = || UdpSocket::bind((Ipv4Addr::LOCALHOST, 0));
        let outside = [bind().await.unwrap(), bind().await.unwrap()];
        let host_port = outside[0].local_addr().unwrap().port();
        let (socket, address) = mapped_socket(&[10239, host_port], 1).await;
        let inside_host =
            SocketAddrV4::new(Ipv4Addr::LOCALHOST, socket.local_addr().unwrap().port());
        let (host, host_offer) = offer(socket, address, Arc::default()).unwrap();
        let (client, mut client_offer) = gather(Arc::default()).await.unwrap();
        let inside = [inside_host, client_offer.address];
        client_offer
            .address
            .set_port(outside[1].local_addr().unwrap().port());
        let cut = Cell::new(false);
        tokio::select! {
            () = forward(&outside, inside, &cut) => unreachable!(),
            () = async {
                let (a, b) = exchange(host, host_offer, client, client_offer).await;
                cut.set(true);
                timeout(Duration::from_secs(10), heartbeat(a, b)).await.unwrap();
            } => {}
        }
    }

    async fn exchange(
        host: Attempt,
        host_offer: Offer,
        client: Attempt,
        client_offer: Offer,
    ) -> (Direct, Direct) {
        let encoded = serde_json::to_vec(&host_offer).unwrap();
        assert!(encoded.len() < 2048);
        let (mut a, mut b) = tokio::try_join!(
            host.connect(client_offer, true),
            client.connect(serde_json::from_slice(&encoded).unwrap(), false),
        )
        .unwrap();
        a.write_all(b"hello").await.unwrap();
        let mut buf = [0; 5];
        b.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"hello");
        b.write_all(b"world").await.unwrap();
        a.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"world");
        (a, b)
    }

    async fn heartbeat(a: Direct, b: Direct) {
        let (left, right) = tokio::io::duplex(4096);
        let link = async |relay, direct, side, role| {
            let relay = WebSocketStream::from_raw_socket(relay, side, None).await;
            let mut link = Link::new(relay, role);
            let ws = WebSocketStream::from_raw_socket(direct, side, None).await;
            link.path = Path::Direct(Box::new(ws));
            link.switched = true;
            link
        };
        let mut host = link(left, a, WsRole::Server, Role::Host(Arc::default())).await;
        let mut client = link(right, b, WsRole::Client, Role::Client).await;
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
            let (host, mut host_offer) = gather(Arc::default()).await.unwrap();
            let (client, mut client_offer) = gather(Arc::default()).await.unwrap();
            let (_, other) = gather(Arc::default()).await.unwrap();
            let forged = if replace_host {
                &mut host_offer
            } else {
                &mut client_offer
            };
            forged.certificate = other.certificate;
            let verifier = if replace_host { &client } else { &host };
            let progress = Arc::clone(&verifier.progress);
            let (host, client) = tokio::join!(
                host.connect(client_offer, true),
                client.connect(host_offer, false)
            );
            assert!(host.is_err() && client.is_err());
            assert_eq!(progress.snapshot().stage, Some("quic_handshake"));
        }
    }
}
