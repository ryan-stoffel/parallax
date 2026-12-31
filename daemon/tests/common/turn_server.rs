//! A STUN and TURN server on loopback, for tests of the direct transport (0118). Unit tests and the
//! end-to-end tests both include this file.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use tokio::net::UdpSocket;
use tokio::sync::mpsc;
use tokio::time::{Instant, sleep_until};
use tokio_util::task::AbortOnDropHandle;
use turn_server_proto::api::{TurnServerApi as _, TurnServerPollRet};
use turn_server_proto::server::TurnServer as Protocol;
use turn_server_proto::stun::agent::Transmit;
use turn_server_proto::types::{Instant as Time, TransportType};

pub(crate) const USERNAME: &str = "user";
pub(crate) const CREDENTIAL: &str = "credential";

/// Runs until it's dropped, which takes its allocations with it.
pub(crate) struct TurnServer {
    pub(crate) address: SocketAddr,
    /// The packets it passed on, both ways together.
    relayed: Arc<AtomicUsize>,
    _task: AbortOnDropHandle<()>,
}

impl TurnServer {
    pub(crate) async fn start(address: SocketAddr) -> Self {
        let socket = Arc::new(UdpSocket::bind(address).await.unwrap());
        let address = socket.local_addr().unwrap();
        let relayed = Arc::<AtomicUsize>::default();
        let task = tokio::spawn(serve(socket, address, Arc::clone(&relayed)));
        Self {
            address,
            relayed,
            _task: AbortOnDropHandle::new(task),
        }
    }

    pub(crate) fn relayed(&self) -> usize {
        self.relayed.load(Ordering::SeqCst)
    }
}

type Read = (SocketAddr, SocketAddr, Vec<u8>);

/// Hands on what `socket`, bound to `at`, reads.
fn read(socket: Arc<UdpSocket>, at: SocketAddr, read: mpsc::Sender<Read>) -> AbortOnDropHandle<()> {
    AbortOnDropHandle::new(tokio::spawn(async move {
        let mut buf = [0; 2048];
        loop {
            if let Ok((n, from)) = socket.recv_from(&mut buf).await {
                let _ = read.send((from, at, buf[..n].to_vec())).await;
            }
        }
    }))
}

async fn serve(socket: Arc<UdpSocket>, address: SocketAddr, relayed: Arc<AtomicUsize>) {
    let mut server = Protocol::new(TransportType::Udp, address, "test".to_owned());
    server.add_user(USERNAME.to_owned(), CREDENTIAL.to_owned());
    let epoch = Instant::now();
    let (send, mut packets) = mpsc::channel(1024);
    let reading = read(Arc::clone(&socket), address, send.clone());
    let mut sockets = HashMap::from([(address, (socket, reading))]);
    loop {
        let now = Time::from_nanos(i64::try_from(epoch.elapsed().as_nanos()).unwrap());
        let next = loop {
            match server.poll(now) {
                TurnServerPollRet::WaitUntil(next) => break next,
                TurnServerPollRet::AllocateSocket {
                    transport,
                    listen_addr,
                    client_addr,
                    allocation_transport,
                    family,
                } => {
                    let socket = Arc::new(UdpSocket::bind((address.ip(), 0)).await.unwrap());
                    let at = socket.local_addr().unwrap();
                    server.allocated_socket(
                        transport,
                        listen_addr,
                        client_addr,
                        allocation_transport,
                        family,
                        Ok(at),
                        now,
                    );
                    let reading = read(Arc::clone(&socket), at, send.clone());
                    sockets.insert(at, (socket, reading));
                }
                TurnServerPollRet::SocketClose { listen_addr, .. } => {
                    sockets.remove(&listen_addr);
                }
                other => panic!("a TURN server over UDP has no {other:?}"),
            }
        };
        while let Some(reply) = server.poll_transmit(now) {
            let _ = sockets[&reply.from].0.send_to(&reply.data, reply.to).await;
        }
        tokio::select! {
            Some((from, to, data)) = packets.recv() => {
                let packet = Transmit::new(data, TransportType::Udp, from, to);
                if let Some(out) = server.recv(packet, now) {
                    let out = out.build();
                    if out.from != address || to != address {
                        relayed.fetch_add(1, Ordering::SeqCst);
                    }
                    if let Some((socket, _)) = sockets.get(&out.from) {
                        // The crate addresses its answer to a binding request to itself.
                        let to = if out.to == address { from } else { out.to };
                        let _ = socket.send_to(&out.data, to).await;
                    }
                }
            }
            () = sleep_until(epoch + next.duration_since(Time::ZERO)) => {}
        }
    }
}
