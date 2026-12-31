//! The two ways one session's UDP packets can go: straight to the peer, or through Cloudflare's
//! TURN server (0118).
//!
//! QUIC sees one socket and one peer address. Beneath it, each end sends on the direct path while
//! that answers, else on the relayed one, so moving between them drops nothing. An address carries
//! packets only after it answered a check of ours. A check's key comes from two secrets exchanged
//! inside the pinned TLS session, so neither a TURN server nor a NAT can answer one.
//!
//! Only the host allocates on the TURN server. The client sends plain UDP to the relayed address,
//! so the credential never leaves the host and each packet crosses one relay.

use std::collections::VecDeque;
use std::fmt;
use std::io::{self, IoSliceMut};
use std::net::{SocketAddr, SocketAddrV4};
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll};
use std::time::Duration;

use quinn::udp::{RecvMeta, Transmit};
use quinn::{AsyncUdpSocket, UdpPoller};
use ring::hmac;
use tokio::io::ReadBuf;
use tokio::net::UdpSocket;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::{Instant, sleep, sleep_until};
use turn_client_proto::api::{TurnConfig, TurnEvent, TurnPollRet, TurnRecvRet};
use turn_client_proto::prelude::*;
use turn_client_proto::stun::agent::Transmit as TurnTransmit;
use turn_client_proto::types::{Instant as TurnInstant, TransportType, TurnCredentials};
use turn_client_proto::udp::TurnClientUdp;

use super::{Ask, Progress, Why};

/// Below this a check may only answer, or go where the peer is known to listen: a lower port may
/// be a service that never asked for it.
pub(super) const MIN_PROBE_PORT: u16 = 10_240;

/// The first checks of an address, and the pause after each.
const BURST: u32 = 5;
const BURST_EVERY: Duration = Duration::from_millis(250);
/// How often the direct path is checked while it carries the session, and how long without an
/// answer before the relayed one takes over. QUIC gives up after 5 s without a packet.
const LIVE_EVERY: Duration = Duration::from_secs(1);
const LIVE_FOR: Duration = Duration::from_millis(2_500);
/// How often a path that isn't carrying the session is checked. NATs forget a mapping after 30 s.
const IDLE_EVERY: Duration = Duration::from_secs(20);
/// How long the direct path has to answer before the host asks for a TURN credential.
const HEAD_START: Duration = Duration::from_millis(500);
/// The session leaves the relayed path this long before its credential ends.
const EXPIRY_MARGIN: Duration = Duration::from_secs(60);
/// The checks a peer can have answered in a second.
const REPLIES: u32 = 20;

/// The packets waiting for QUIC. More are dropped, as a full socket buffer would.
const INBOUND: usize = 1024;

pub(super) const PING: u8 = 0;
pub(super) const PONG: u8 = 1;
pub(super) const ID: usize = 12;
const CHECK: usize = 1 + ID + 32;

/// Which way a session's packets go.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Way {
    Direct,
    Relayed,
}

/// Signs and verifies one end's checks.
pub(super) struct Keys {
    key: hmac::Key,
    host: bool,
}

impl Keys {
    pub(super) fn new(host: bool, host_secret: &[u8; 16], client_secret: &[u8; 16]) -> Self {
        let secret = [
            b"plxd-direct-v2:check".as_slice(),
            host_secret,
            client_secret,
        ]
        .concat();
        Self {
            key: hmac::Key::new(hmac::HMAC_SHA256, &secret),
            host,
        }
    }

    // Each check names its sender's role, so one reflected to its sender doesn't verify.
    fn signed(from_host: bool, kind: u8, id: &[u8]) -> [u8; 2 + ID] {
        let mut signed = [0; 2 + ID];
        signed[..2].copy_from_slice(&[u8::from(from_host), kind]);
        signed[2..].copy_from_slice(id);
        signed
    }

    pub(super) fn check(&self, kind: u8, id: &[u8; ID]) -> [u8; CHECK] {
        let mut check = [kind; CHECK];
        check[1..=ID].copy_from_slice(id);
        let tag = hmac::sign(&self.key, &Self::signed(self.host, kind, id));
        check[1 + ID..].copy_from_slice(tag.as_ref());
        check
    }

    /// The kind and id of the peer's check in `packet`, if it is one.
    pub(super) fn verify(&self, packet: &[u8]) -> Option<(u8, [u8; ID])> {
        let packet: &[u8; CHECK] = packet.try_into().ok()?;
        let kind = packet[0];
        let id: [u8; ID] = packet[1..=ID].try_into().ok()?;
        let signed = Self::signed(!self.host, kind, &id);
        hmac::verify(&self.key, &signed, &packet[1 + ID..]).ok()?;
        (kind <= PONG).then_some((kind, id))
    }
}

struct Ping {
    id: [u8; ID],
    to: SocketAddrV4,
}

/// One way's addresses and checks.
struct Path {
    /// Where to send checks unasked, once the rules allow that address.
    target: Option<SocketAddrV4>,
    sent: VecDeque<Ping>,
    left: u32,
    due: Instant,
    /// The last address to answer a check, and when.
    proven: Option<(SocketAddrV4, Instant)>,
    /// Another that answered while that one still did, to turn to when it stops.
    other: Option<SocketAddrV4>,
}

impl Path {
    fn new(target: Option<SocketAddrV4>, now: Instant) -> Self {
        Self {
            target,
            sent: VecDeque::new(),
            left: BURST,
            due: now,
            proven: None,
            other: None,
        }
    }

    fn aim(&mut self, target: SocketAddrV4, now: Instant) {
        self.target = Some(target);
        self.left = BURST;
        self.due = now;
    }

    fn proven(&self) -> Option<SocketAddrV4> {
        self.proven.map(|(address, _)| address)
    }

    fn answers(&self, now: Instant) -> bool {
        self.proven.is_some_and(|(_, at)| now - at < LIVE_FOR)
    }
}

/// The host's allocation on the TURN server.
struct Turn {
    client: TurnClientUdp,
    server: SocketAddr,
    local: SocketAddr,
    epoch: Instant,
    /// Takes the relayed address once the peer may send to it.
    ready: Option<oneshot::Sender<SocketAddrV4>>,
    expires: Instant,
}

impl Turn {
    fn now(&self, now: Instant) -> TurnInstant {
        TurnInstant::from_nanos(i64::try_from((now - self.epoch).as_nanos()).unwrap_or(i64::MAX))
    }

    fn send(
        &mut self,
        udp: &UdpSocket,
        packet: &[u8],
        to: SocketAddrV4,
        now: Instant,
    ) -> io::Result<()> {
        let now = self.now(now);
        // Without a permission yet, the packet is lost, as the network might have.
        if let Ok(Some(packet)) = self
            .client
            .send_to(TransportType::Udp, to.into(), packet, now)
        {
            udp.try_send_to(&packet.build().data, self.server)?;
        }
        Ok(())
    }
}

struct State {
    keys: Keys,
    peer: SocketAddrV4,
    direct: Path,
    relayed: Path,
    turn: Option<Turn>,
    /// The checks answered in the second that started then.
    replies: (Instant, u32),
}

impl State {
    fn path(&mut self, way: Way) -> &mut Path {
        match way {
            Way::Direct => &mut self.direct,
            Way::Relayed => &mut self.relayed,
        }
    }

    /// The way the next packet goes.
    fn way(&self, now: Instant) -> Option<Way> {
        if self.direct.answers(now) {
            Some(Way::Direct)
        } else if self.relayed.proven.is_some() {
            Some(Way::Relayed)
        } else {
            self.direct.proven.map(|_| Way::Direct)
        }
    }

    fn send(
        &mut self,
        udp: &UdpSocket,
        packet: &[u8],
        way: Way,
        to: SocketAddrV4,
        now: Instant,
    ) -> io::Result<()> {
        match (&mut self.turn, way) {
            (Some(turn), Way::Relayed) => turn.send(udp, packet, to, now),
            _ => udp.try_send_to(packet, to.into()).map(drop),
        }
    }

    fn ping(&mut self, udp: &UdpSocket, way: Way, to: SocketAddrV4, now: Instant) {
        let mut id = [0; ID];
        if getrandom::fill(&mut id).is_err() {
            return;
        }
        let path = self.path(way);
        if path.sent.len() == 8 {
            path.sent.pop_front();
        }
        path.sent.push_back(Ping { id, to });
        let check = self.keys.check(PING, &id);
        // A lost check is sent again soon, whatever lost it.
        let _ = self.send(udp, &check, way, to, now);
    }

    /// Handles the peer's check, if `packet` is one that verifies.
    fn check(
        &mut self,
        udp: &UdpSocket,
        packet: &[u8],
        way: Way,
        from: SocketAddrV4,
        now: Instant,
    ) {
        let Some((kind, id)) = self.keys.verify(packet) else {
            return;
        };
        if kind == PONG {
            let path = self.path(way);
            let Some(ping) = path.sent.iter().position(|p| p.id == id && p.to == from) else {
                return;
            };
            path.sent.remove(ping);
            let moved = path.proven() != Some(from);
            // The direct path's address stays while it answers, unless this is the one the peer
            // offered. The relayed path's never changes, as the peer's packets reach it one way.
            let stays = match way {
                Way::Direct => path.answers(now) && path.target != Some(from),
                Way::Relayed => path.proven.is_some(),
            };
            if moved && stays {
                path.other = Some(from);
                return;
            }
            path.proven = Some((from, now));
            if way == Way::Relayed && moved {
                self.relayed_answered(from, now);
            }
            return;
        }
        if now - self.replies.0 >= Duration::from_secs(1) {
            self.replies = (now, 0);
        }
        if self.replies.1 == REPLIES {
            return;
        }
        self.replies.1 += 1;
        // Ours first: its answer then reaches us before the peer's first packet on this path. The
        // peer's NAT may give it another port here than its STUN server saw, where only this looks
        // for a direct path that stopped answering.
        let quiet = way == Way::Direct && !self.direct.answers(now);
        if quiet || self.path(way).proven() != Some(from) {
            self.ping(udp, way, from, now);
        }
        let pong = self.keys.check(PONG, &id);
        let _ = self.send(udp, &pong, way, from, now);
    }

    /// The peer answered at `from` through TURN.
    fn relayed_answered(&mut self, from: SocketAddrV4, now: Instant) {
        let Some(turn) = &mut self.turn else { return };
        let at = turn.now(now);
        // A channel only makes each packet's header smaller.
        let _ = turn
            .client
            .bind_channel(TransportType::Udp, from.into(), at);
        // It's no service that never asked: it answered a check. So the direct path may start
        // towards it even at a low port, which opens our NAT for a peer on a phone's hotspot.
        if from == self.peer && self.direct.target.is_none() {
            self.direct.aim(from, now);
        }
    }

    /// Sends the checks and TURN requests that are due. When to come back.
    fn tick(&mut self, udp: &UdpSocket, now: Instant, progress: &Progress) -> Instant {
        let using = self.way(now);
        if !self.direct.answers(now)
            && let Some(other) = self.direct.other.take()
        {
            self.ping(udp, Way::Direct, other, now);
        }
        let mut next = now + IDLE_EVERY;
        for way in [Way::Direct, Way::Relayed] {
            let path = self.path(way);
            let Some(to) = path.proven().or(path.target) else {
                continue;
            };
            // One that just took the session over was last checked as an idle one.
            if way == Way::Direct && using == Some(way) {
                path.due = path.due.min(now + LIVE_EVERY);
            }
            if path.due <= now {
                path.left = path.left.saturating_sub(1);
                path.due = now
                    + if path.left > 0 && path.proven.is_none() {
                        BURST_EVERY
                    } else if way == Way::Direct && using == Some(way) {
                        LIVE_EVERY
                    } else {
                        IDLE_EVERY
                    };
                // A path that stopped answering is looked for where it was first offered.
                let to = if path.answers(now) {
                    to
                } else {
                    path.target.unwrap_or(to)
                };
                self.ping(udp, way, to, now);
            }
            next = next.min(self.path(way).due);
        }
        // Wakes when the direct path has been quiet too long. After that it has nothing to wait for.
        if let Some((_, at)) = self.direct.proven
            && self.direct.answers(now)
        {
            next = next.min(at + LIVE_FOR);
        }
        next.min(self.turn(udp, now, progress))
    }

    /// Runs the TURN client's requests and timers.
    fn turn(&mut self, udp: &UdpSocket, now: Instant, progress: &Progress) -> Instant {
        let Some(turn) = &mut self.turn else {
            return now + IDLE_EVERY;
        };
        let at = turn.now(now);
        let mut next = turn.expires;
        // Its poll wants its events and requests taken first, and each can bring another.
        loop {
            while let Some(request) = turn.client.poll_transmit(at) {
                let _ = udp.try_send_to(&request.data, turn.server);
            }
            let Some(event) = turn.client.poll_event() else {
                break;
            };
            match event {
                TurnEvent::AllocationCreated(..) => {
                    let peer = (*self.peer.ip()).into();
                    let _ = turn.client.create_permission(TransportType::Udp, peer, at);
                }
                TurnEvent::PermissionCreated(..) => {
                    if let Some((_, SocketAddr::V4(relayed))) =
                        turn.client.relayed_addresses().next()
                        && let Some(ready) = turn.ready.take()
                    {
                        let _ = ready.send(relayed);
                    }
                }
                TurnEvent::AllocationCreateFailed(_) | TurnEvent::PermissionCreateFailed(..) => {
                    progress.relayed_failed("refused");
                }
                _ => {}
            }
        }
        if let TurnPollRet::WaitUntil(until) = turn.client.poll(at) {
            next = next.min(now + until.saturating_duration_since(at));
        } else {
            if turn.ready.is_some() {
                progress.relayed_failed("turn_timeout");
            }
            self.turn = None;
            self.relayed.proven = None;
        }
        next
    }
}

/// The socket QUIC runs on, and what both its paths share.
pub(super) struct Socket {
    udp: UdpSocket,
    /// The one address QUIC knows the peer by, wherever its packets go.
    peer: SocketAddr,
    state: Mutex<State>,
    inbound: Mutex<mpsc::Receiver<Vec<u8>>>,
    /// Why there's no direct path, while there is none.
    why: Why,
}

impl fmt::Debug for Socket {
    // Holds addresses and keys.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Socket").finish_non_exhaustive()
    }
}

/// How each end gets its relayed path.
pub(super) enum Join {
    /// The host allocates on the TURN server that goes with `stun`, and gives `ready` the address
    /// once the client may use it.
    Allocate {
        stun: SocketAddr,
        ask: Ask,
        ready: oneshot::Sender<SocketAddrV4>,
    },
    /// The client is told that address.
    Told(oneshot::Receiver<SocketAddrV4>),
}

/// A session's two paths, starting.
pub(super) struct Paths<F> {
    pub(super) socket: Arc<Socket>,
    /// The way packets go, none until a path answers.
    pub(super) way: watch::Receiver<Option<Way>>,
    /// Takes the connection, which the driver closes when the only path ends under it.
    pub(super) connected: oneshot::Sender<quinn::Connection>,
    /// Runs both paths until it's dropped.
    pub(super) driver: F,
}

/// `peer` is the address the peer offered, already checked to be one packets may go to.
pub(super) fn start(
    udp: UdpSocket,
    keys: Keys,
    peer: SocketAddrV4,
    why: Why,
    join: Join,
    progress: Arc<Progress>,
) -> Paths<impl Future<Output = ()> + Send + use<>> {
    let now = Instant::now();
    let target = (peer.port() >= MIN_PROBE_PORT).then_some(peer);
    let (send, inbound) = mpsc::channel(INBOUND);
    let socket = Arc::new(Socket {
        udp,
        peer: peer.into(),
        state: Mutex::new(State {
            keys,
            peer,
            direct: Path::new(target, now),
            relayed: Path::new(None, now),
            turn: None,
            replies: (now, 0),
        }),
        inbound: Mutex::new(inbound),
        why,
    });
    let (moved, way) = watch::channel(None);
    let (connected, connection) = oneshot::channel();
    let driver = Arc::clone(&socket).drive(send, moved, connection, join, progress);
    Paths {
        socket,
        way,
        connected,
        driver,
    }
}

impl Socket {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn drive(
        self: Arc<Self>,
        inbound: mpsc::Sender<Vec<u8>>,
        way: watch::Sender<Option<Way>>,
        mut connection: oneshot::Receiver<quinn::Connection>,
        join: Join,
        progress: Arc<Progress>,
    ) {
        // By then the first direct checks were answered or weren't.
        let settled = Instant::now() + BURST_EVERY * (BURST + 1);
        let mut buf = [0; 2048];
        let joining = self.join(join, &progress);
        tokio::pin!(joining);
        let mut joined = false;
        loop {
            let now = Instant::now();
            let mut next = {
                let mut state = self.state();
                let next = state.tick(&self.udp, now, &progress);
                let using = state.way(now);
                let why = (using != Some(Way::Direct) && now >= settled).then_some(self.why);
                progress.moved(using, why);
                way.send_if_modified(|last| std::mem::replace(last, using) != using);
                if state.turn.as_ref().is_some_and(|turn| now >= turn.expires) {
                    if using == Some(Way::Relayed) {
                        break;
                    }
                    state.release(&self.udp, now);
                }
                next
            };
            if now < settled {
                next = next.min(settled);
            }
            tokio::select! {
                read = self.udp.recv_from(&mut buf) => match read {
                    Ok((n, SocketAddr::V4(from))) => {
                        if let Some(packet) = self.receive(&buf[..n], from) {
                            let _ = inbound.try_send(packet);
                        }
                    }
                    Ok(_) => {}
                    // Windows reports a port that refused an earlier packet here. Whatever else it
                    // is, QUIC times out if it lasts.
                    Err(_) => sleep(Duration::from_millis(50)).await,
                },
                () = &mut joining, if !joined => joined = true,
                () = sleep_until(next) => {}
            }
        }
        // The credential ends, so the session goes back to the WebSocket and starts over.
        if let Ok(connection) = connection.try_recv() {
            connection.close(0u8.into(), b"");
        }
    }

    /// Starts this end's relayed path. The host asks for a credential only if the direct path
    /// doesn't answer first.
    async fn join(&self, join: Join, progress: &Progress) {
        let (stun, ask, ready) = match join {
            Join::Told(told) => {
                if let Ok(address) = told.await {
                    self.state().relayed.aim(address, Instant::now());
                }
                return;
            }
            Join::Allocate { stun, ask, ready } => (stun, ask, ready),
        };
        sleep(HEAD_START).await;
        if self.state().direct.proven.is_some() {
            return;
        }
        let credential = match ask().await {
            Ok(credential) => credential,
            Err(reason) => return progress.relayed_failed(reason),
        };
        let Ok(server) = super::transport::turn_server(stun).await else {
            return progress.relayed_failed("dns");
        };
        let Ok(local) = self.udp.local_addr() else {
            return;
        };
        let mut config = TurnConfig::new(TurnCredentials::new(
            &credential.username,
            &credential.password,
        ));
        // 3 s in all for each request, as the session waits for the first two.
        config.set_request_retransmits(
            Duration::from_millis(250),
            Duration::from_secs(1),
            4,
            Duration::from_secs(1),
        );
        let now = Instant::now();
        let life = credential.ttl.saturating_sub(EXPIRY_MARGIN);
        self.state().turn = Some(Turn {
            client: TurnClientUdp::allocate(local, server, config),
            server,
            local,
            epoch: now,
            ready: Some(ready),
            expires: now + life,
        });
    }

    /// A packet for QUIC in what the socket read, having handled anything else.
    fn receive(&self, packet: &[u8], from: SocketAddrV4) -> Option<Vec<u8>> {
        let now = Instant::now();
        let mut state = self.state();
        let state = &mut *state;
        if let Some(turn) = &mut state.turn
            && turn.server == SocketAddr::V4(from)
        {
            let at = turn.now(now);
            let read = TurnTransmit::new(packet, TransportType::Udp, turn.server, turn.local);
            let TurnRecvRet::PeerData(data) = turn.client.recv(read, at) else {
                return None;
            };
            let SocketAddr::V4(peer) = data.peer else {
                return None;
            };
            return state.packet(&self.udp, data.data(), Way::Relayed, peer, now);
        }
        // The client knows the relayed path by the address it comes from.
        let way = if state.turn.is_none() && state.relayed.target == Some(from) {
            Way::Relayed
        } else {
            Way::Direct
        };
        state.packet(&self.udp, packet, way, from, now)
    }
}

impl State {
    fn packet(
        &mut self,
        udp: &UdpSocket,
        packet: &[u8],
        way: Way,
        from: SocketAddrV4,
        now: Instant,
    ) -> Option<Vec<u8>> {
        // Every QUIC packet has this bit set, since both ends turn greasing it off.
        if packet.first()? & 0x40 != 0 {
            return (self.path(way).proven() == Some(from)).then(|| packet.to_vec());
        }
        if super::transport::candidate(from).is_ok() {
            self.check(udp, packet, way, from, now);
        }
        None
    }

    /// Gives the allocation back.
    fn release(&mut self, udp: &UdpSocket, now: Instant) {
        self.relayed.proven = None;
        if let Some(mut turn) = self.turn.take() {
            let at = turn.now(now);
            if turn.client.delete(at).is_ok()
                && let Some(request) = turn.client.poll_transmit(at)
            {
                let _ = udp.try_send_to(&request.data, turn.server);
            }
        }
    }
}

impl Drop for Socket {
    fn drop(&mut self) {
        let state = self.state.get_mut().unwrap_or_else(PoisonError::into_inner);
        state.release(&self.udp, Instant::now());
    }
}

/// Waits for the socket to take another packet.
#[derive(Debug)]
struct Writable(Arc<Socket>);

impl UdpPoller for Writable {
    fn poll_writable(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.0.udp.poll_send_ready(cx)
    }
}

impl AsyncUdpSocket for Socket {
    fn create_io_poller(self: Arc<Self>) -> Pin<Box<dyn UdpPoller>> {
        // One connection per socket, so one waiter is enough.
        Box::pin(Writable(self))
    }

    fn try_send(&self, transmit: &Transmit<'_>) -> io::Result<()> {
        let now = Instant::now();
        let mut state = self.state();
        let Some(way) = state.way(now) else {
            return Ok(());
        };
        let Some(to) = state.path(way).proven() else {
            return Ok(());
        };
        match state.send(&self.udp, transmit.contents, way, to, now) {
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => Err(error),
            // QUIC sends it again, or gives up when nothing gets through.
            _ => Ok(()),
        }
    }

    fn poll_recv(
        &self,
        cx: &mut Context<'_>,
        bufs: &mut [IoSliceMut<'_>],
        meta: &mut [RecvMeta],
    ) -> Poll<io::Result<usize>> {
        let mut inbound = self.inbound.lock().unwrap_or_else(PoisonError::into_inner);
        let mut read = 0;
        while read < bufs.len().min(meta.len()) {
            let packet = match inbound.poll_recv(cx) {
                Poll::Ready(Some(packet)) => packet,
                Poll::Ready(None) | Poll::Pending if read > 0 => break,
                // The driver ended, and closed the connection as it did.
                Poll::Ready(None) | Poll::Pending => return Poll::Pending,
            };
            let mut buf = ReadBuf::new(&mut bufs[read]);
            let len = packet.len().min(buf.remaining());
            buf.put_slice(&packet[..len]);
            meta[read] = RecvMeta {
                addr: self.peer,
                len,
                stride: len,
                ecn: None,
                dst_ip: None,
            };
            read += 1;
        }
        Poll::Ready(Ok(read))
    }

    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.udp.local_addr()
    }
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use super::*;

    async fn socket() -> (UdpSocket, SocketAddrV4) {
        let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let SocketAddr::V4(address) = socket.local_addr().unwrap() else {
            unreachable!()
        };
        (socket, address)
    }

    /// Neither end's own checks may find a path again whose peer has another port than it offered.
    #[tokio::test]
    async fn a_check_on_a_quiet_direct_path_is_answered_with_one() {
        let (udp, _) = socket().await;
        let (peer, from) = socket().await;
        let start = Instant::now();
        let mut offered = from;
        offered.set_port(from.port() ^ 1);
        let mut state = State {
            keys: Keys::new(true, &[1; 16], &[2; 16]),
            peer: offered,
            direct: Path::new(Some(offered), start),
            relayed: Path::new(None, start),
            turn: None,
            replies: (start, 0),
        };
        state.direct.proven = Some((from, start));
        udp.writable().await.unwrap();
        let check = Keys::new(false, &[1; 16], &[2; 16]).check(PING, &[3; ID]);
        let mut buf = [0; 100];
        for (after, answers) in [(LIVE_EVERY, &[PONG][..]), (LIVE_FOR, &[PING, PONG])] {
            state.check(&udp, &check, Way::Direct, from, start + after);
            for answer in answers {
                assert_eq!(peer.recv(&mut buf).await.unwrap(), CHECK);
                assert_eq!(buf[0], *answer);
            }
        }
    }
}
