//! One UDP socket per approved session. STUN only tells us where to send packets.
//! The trust anchors are the two disposable certificates exchanged inside pinned TLS.
//! Neither a forged STUN reply nor an address on its own authenticates a connection.

use std::io;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::Arc;
use std::time::Duration;

use data_encoding::BASE64URL_NOPAD;
use quinn::crypto::rustls::{QuicClientConfig, QuicServerConfig};
use quinn::{Endpoint, TransportConfig};
use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use serde::{Deserialize, Serialize};
use stun_types::attribute::XorMappedAddress;
use stun_types::message::{BINDING, Message, MessageClass, MessageWrite, MessageWriteVec};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UdpSocket;
use tokio::time::timeout;

const NAME: &str = "direct.parallax.invalid";
const ALPN: &[u8] = b"plxd-direct-v1";

pub(super) type Direct = tokio::io::Join<quinn::RecvStream, quinn::SendStream>;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Offer {
    address: SocketAddrV4,
    certificate: String,
    check: [u8; 16],
}

pub(super) struct Attempt {
    socket: UdpSocket,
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
    #[cfg(any(test, feature = "fake-backend"))]
    if loopback() && address.ip().is_loopback() && address.port() >= 1024 {
        return Ok(address);
    }
    if !public(*address.ip()) || address.port() < 10240 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(address)
}

async fn binding(socket: &UdpSocket, server: SocketAddr) -> io::Result<SocketAddrV4> {
    let request = Message::builder_request(BINDING, MessageWriteVec::new()).finish();
    let id = Message::from_bytes(&request)
        .map_err(io::Error::other)?
        .transaction_id();
    let mut buf = [0; 1500];
    for delay in [500, 1000] {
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
                let mapped = msg
                    .attribute::<XorMappedAddress>()
                    .map_err(io::Error::other)?;
                return match mapped.addr(id) {
                    SocketAddr::V4(address) => candidate(address),
                    SocketAddr::V6(_) => Err(io::ErrorKind::InvalidData.into()),
                };
            }
        };
        if let Ok(result) = timeout(Duration::from_millis(delay), response).await {
            return result;
        }
    }
    Err(io::ErrorKind::TimedOut.into())
}

async fn discover() -> io::Result<(UdpSocket, SocketAddrV4)> {
    #[cfg(any(test, feature = "fake-backend"))]
    if loopback() {
        return local_binding().await;
    }
    let server = tokio::net::lookup_host(("stun.cloudflare.com", 3478))
        .await?
        .find(|s| matches!(s.ip(), std::net::IpAddr::V4(ip) if public(ip)))
        .ok_or(io::ErrorKind::AddrNotAvailable)?;
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await?;
    let address = binding(&socket, server).await?;
    Ok((socket, address))
}

pub(super) async fn gather() -> io::Result<(Attempt, Offer)> {
    let (socket, address) = timeout(Duration::from_secs(3), discover()).await??;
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
            socket,
            certificate,
            key,
            check,
        },
        offer,
    ))
}

impl Attempt {
    // Open both NAT filters with small, locally generated packets. Do not send a QUIC
    // flight until the expected address sends the check from the protected exchange.
    async fn punch(&self, peer: &Offer) -> io::Result<()> {
        let mut buf = [0; 1500];
        for _ in 0..5 {
            self.socket.send_to(&self.check, peer.address).await?;
            let receive = async {
                loop {
                    let (n, source) = self.socket.recv_from(&mut buf).await?;
                    if source == SocketAddr::V4(peer.address) && buf[..n] == peer.check {
                        return Ok::<_, io::Error>(());
                    }
                }
            };
            if let Ok(result) = timeout(Duration::from_millis(250), receive).await {
                result?;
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
        let address = SocketAddr::V4(candidate(peer.address)?);
        let expected = CertificateDer::from(
            BASE64URL_NOPAD
                .decode(peer.certificate.as_bytes())
                .map_err(io::Error::other)?,
        );
        let mut roots = rustls::RootCertStore::empty();
        roots.add(expected.clone()).map_err(io::Error::other)?;
        self.punch(&peer).await?;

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
            loop {
                let incoming = endpoint
                    .accept()
                    .await
                    .ok_or(io::ErrorKind::ConnectionAborted)?;
                if incoming.remote_address() == address {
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
            endpoint
                .connect_with(client, address, NAME)
                .map_err(io::Error::other)?
                .await?
        };

        // Even a chain signed by the advertised key must not replace the exact leaf.
        let identity = connection
            .peer_identity()
            .and_then(|id| id.downcast::<Vec<CertificateDer<'static>>>().ok())
            .ok_or(io::ErrorKind::PermissionDenied)?;
        if identity.as_slice() != [expected] || connection.remote_address() != address {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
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
async fn local_binding() -> io::Result<(UdpSocket, SocketAddrV4)> {
    use stun_types::message::MessageWriteExt;
    let server = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let serve = async {
        let mut buf = [0; 1500];
        let (n, source) = server.recv_from(&mut buf).await?;
        let request = Message::from_bytes(&buf[..n]).map_err(io::Error::other)?;
        if request.class() != MessageClass::Request {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut reply = Message::builder_success(&request, MessageWriteVec::new());
        reply
            .add_attribute(&XorMappedAddress::new(source, request.transaction_id()))
            .map_err(io::Error::other)?;
        server.send_to(&reply.finish(), source).await?;
        Ok(())
    };
    let ((), address) = tokio::try_join!(serve, binding(&socket, server.local_addr()?))?;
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
    fn public_unicast_high_ports_only() {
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
        assert!(candidate("1.1.1.1:53".parse().unwrap()).is_err());
        assert!(candidate("1.1.1.1:50000".parse().unwrap()).is_ok());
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

    #[tokio::test]
    async fn punches_two_nat_filters_then_recovers_a_heartbeat_after_one_way_loss() {
        let (host, mut host_offer) = gather().await.unwrap();
        let (client, mut client_offer) = gather().await.unwrap();
        let inside = [host_offer.address, client_offer.address];
        let bind = || UdpSocket::bind((Ipv4Addr::LOCALHOST, 0));
        let outside = [bind().await.unwrap(), bind().await.unwrap()];
        host_offer
            .address
            .set_port(outside[0].local_addr().unwrap().port());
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
            let (host, mut host_offer) = gather().await.unwrap();
            let (client, mut client_offer) = gather().await.unwrap();
            let (_, other) = gather().await.unwrap();
            let forged = if replace_host {
                &mut host_offer
            } else {
                &mut client_offer
            };
            forged.certificate = other.certificate;
            let (host, client) = tokio::join!(
                host.connect(client_offer, true),
                client.connect(host_offer, false)
            );
            assert!(host.is_err() && client.is_err());
        }
    }
}
