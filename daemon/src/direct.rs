//! Upgrade an approved Connect WebSocket in place (0091, PLX-1785).
//!
//! The pinned WebSocket stays open for control and revocation. Each direction puts a
//! barrier behind its last relayed text before writing text to QUIC. The receiver
//! won't read QUIC until it consumes that barrier. Flow-control pings follow the data. On fallback
//! we repeat the latest unanswered ping behind the recovered messages.
//!
//! QUIC delivers ordered, reliable messages while it lives. To survive a path failure,
//! retain a bounded suffix until the peer acknowledges it. On failure each side stops
//! reading QUIC and immediately resends that suffix on the original socket. The peer
//! discards the overlap with what it already delivered. Neither writer needs its
//! application to read first, even if both sides have a blocked request.

mod transport;

use std::collections::VecDeque;
use std::io;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll, Wake, Waker, ready};
use std::time::Duration;

use futures_util::future::{BoxFuture, Either};
use futures_util::task::AtomicWaker;
use futures_util::{Sink, SinkExt as _, Stream, StreamExt as _};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::oneshot;
use tokio::time::{Sleep, sleep};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::{Error, Message, protocol::Role as WsRole};

use crate::server::remote::tls::Handshake;
use transport::{Direct, Offer, Progress};

pub(crate) enum Role {
    Client,
    /// With what says whether the session is on the direct path now, both ways.
    Host(Arc<Handshake>, Arc<AtomicBool>),
}

type Quic = WebSocketStream<Direct>;

// One offer and one barrier per direction. A return is terminal even during setup.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum Control {
    Offer(Offer),
    Switch,
    Return { confirmed: u64, sent: u64 },
}

struct Setup {
    progress: Arc<Progress>,
    host: bool,
    local: Option<oneshot::Receiver<Offer>>,
    remote: Option<oneshot::Sender<Offer>>,
    opening: BoxFuture<'static, Result<Quic, &'static str>>,
}

impl Setup {
    fn new(role: Role) -> Self {
        let host = matches!(role, Role::Host(..));
        let (send, local) = oneshot::channel();
        let (remote, receive) = oneshot::channel();
        let progress = Arc::new(Progress::default());
        let current = Arc::clone(&progress);
        let opening = Box::pin(async move {
            // Only the host speaks first, after checking the client's TLS Finished.
            let gather = || async {
                let (attempt, offer) = transport::gather(Arc::clone(&current))
                    .await
                    .map_err(|_| "discovery")?;
                send.send(offer).map_err(|_| "cancelled")?;
                Ok::<_, &'static str>(attempt)
            };
            let peer = async {
                current.mark("wait_offer");
                receive.await.map_err(|_| "cancelled")
            };
            let (attempt, offer, side) = match role {
                Role::Host(handshake, _) => {
                    current.mark("tls_finished");
                    handshake.wait().await;
                    (gather().await?, peer.await?, WsRole::Server)
                }
                Role::Client => {
                    let offer = peer.await?;
                    (gather().await?, offer, WsRole::Client)
                }
            };
            let io = attempt
                .connect(offer, side == WsRole::Server)
                .await
                .map_err(|_| "unreachable")?;
            Ok(
                WebSocketStream::from_raw_socket(io, side, Some(crate::remote::websocket_config()))
                    .await,
            )
        });
        Self {
            progress,
            host,
            local: Some(local),
            remote: Some(remote),
            opening,
        }
    }
}

enum Path {
    Opening(Setup),
    Direct(Box<Quic>),
    Returning,
    Relay,
}

// Apart from one in-flight frame (bounded by the WebSocket's limit), retain at most
// this much. Acknowledgements are sent well before the window fills.
const WINDOW: usize = 1024 * 1024;
const COUNT: usize = 256;

#[derive(Default)]
struct Flight {
    sent: u64,
    pending: VecDeque<Message>,
    bytes: usize,
}

impl Flight {
    fn acknowledge(&mut self, count: u64) -> Result<(), Error> {
        let left = self.sent.checked_sub(count).ok_or_else(invalid)?;
        if left > self.pending.len() as u64 {
            return Err(invalid());
        }
        while self.pending.len() as u64 > left {
            self.bytes -= self.pending.pop_front().unwrap().len();
        }
        Ok(())
    }

    fn full(&self) -> bool {
        self.bytes >= WINDOW || self.pending.len() >= COUNT
    }
}

fn invalid() -> Error {
    Error::Io(io::ErrorKind::InvalidData.into())
}

// Reads flush internal controls and ACKs, so both halves of a split Link can
// wait on one socket's write readiness. Never replace one task's waker with the other's.
#[derive(Default)]
struct WakeBoth {
    reader: AtomicWaker,
    sender: AtomicWaker,
}

impl Wake for WakeBoth {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        self.reader.wake();
        self.sender.wake();
    }
}

struct Link<S> {
    relay: WebSocketStream<S>,
    path: Path,
    direct: Arc<AtomicBool>,
    deadline: Pin<Box<Sleep>>,
    switched: bool,
    controls: VecDeque<Message>,
    flight: Flight,
    deferred: VecDeque<Message>,
    deferred_bytes: usize,
    skip: u64,
    received: u64,
    received_bytes: usize,
    ack: Option<u64>,
    wake: Arc<WakeBoth>,
    ping: Option<Message>,
    close_wait: Option<Pin<Box<Sleep>>>,
}

pub(crate) fn adapt<S>(
    socket: WebSocketStream<S>,
    role: Option<Role>,
) -> impl Stream<Item = Result<Message, Error>> + Sink<Message, Error = Error> + Unpin + Send
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let Some(role) = role else {
        return Either::Left(socket);
    };
    Either::Right(Box::new(Link::new(socket, role)))
}

impl<S: AsyncRead + AsyncWrite + Unpin> Link<S> {
    fn new(relay: WebSocketStream<S>, role: Role) -> Self {
        let direct = match &role {
            Role::Client => Arc::default(),
            Role::Host(_, direct) => Arc::clone(direct),
        };
        Self {
            relay,
            direct,
            path: Path::Opening(Setup::new(role)),
            deadline: Box::pin(sleep(Duration::from_secs(15))),
            switched: false,
            controls: VecDeque::new(),
            flight: Flight::default(),
            deferred: VecDeque::new(),
            deferred_bytes: 0,
            skip: 0,
            received: 0,
            received_bytes: 0,
            ack: None,
            wake: Arc::default(),
            ping: None,
            close_wait: None,
        }
    }

    fn writer(&self, cx: &Context<'_>) -> Waker {
        self.wake.sender.register(cx.waker());
        Waker::from(Arc::clone(&self.wake))
    }

    fn queue(&mut self, control: &Control) {
        let bytes = serde_json::to_vec(control).expect("offer and counts serialize");
        self.controls.push_back(Message::binary(bytes));
    }

    fn fallback(&mut self, reason: &'static str) {
        if matches!(self.path, Path::Returning | Path::Relay) {
            return;
        }
        // A peer Return can cancel our attempt before our own timeout.
        let transport::Snapshot {
            stage,
            check_from_other_port,
        } = match &self.path {
            Path::Opening(setup) => setup.progress.snapshot(),
            _ => transport::Snapshot::default(),
        };
        self.path = Path::Returning;
        self.direct.store(false, Ordering::Relaxed);
        // Deferred frames were never acknowledged. They will arrive on the relay.
        self.deferred.clear();
        self.deferred_bytes = 0;
        self.queue(&Control::Return {
            confirmed: self.flight.sent - self.flight.pending.len() as u64,
            sent: self.flight.sent,
        });
        self.controls.append(&mut self.flight.pending);
        self.flight.bytes = 0;
        // Window::pong uses the highest byte count seen, so a duplicate is safe.
        self.controls.extend(self.ping.take());
        self.wake.sender.wake();
        if reason == "closing" {
            tracing::debug!("draining direct writes on close");
        } else {
            tracing::info!(reason, stage, check_from_other_port, "direct_fallback");
        }
    }

    fn connected(&self) {
        self.direct.store(true, Ordering::Relaxed);
        tracing::info!("direct_ready");
    }

    fn control(&mut self, data: &[u8]) -> Result<(), Error> {
        if data.len() > 2048 {
            return Err(invalid());
        }
        let control = serde_json::from_slice(data).map_err(|_| invalid())?;
        match control {
            Control::Return { confirmed, sent } if !matches!(self.path, Path::Relay) => {
                if (sent > 0 && !self.switched)
                    || confirmed > self.received
                    || self.received > sent
                    || sent - confirmed > COUNT as u64
                {
                    return Err(invalid());
                }
                self.fallback("peer");
                self.skip = self.received - confirmed;
                self.path = Path::Relay;
            }
            // A control the peer sent before receiving our Return.
            Control::Offer(_) if matches!(self.path, Path::Returning) => {}
            Control::Offer(offer) => {
                let Path::Opening(setup) = &mut self.path else {
                    return Err(invalid());
                };
                if setup.host && setup.local.is_some() {
                    return Err(invalid());
                }
                setup
                    .remote
                    .take()
                    .ok_or_else(invalid)?
                    .send(offer)
                    .map_err(|_| invalid())?;
            }
            Control::Switch if !self.switched && !matches!(self.path, Path::Relay) => {
                if matches!(&self.path, Path::Opening(setup) if setup.remote.is_some()) {
                    return Err(invalid());
                }
                self.switched = true;
                if matches!(self.path, Path::Direct(_)) {
                    self.connected();
                }
            }
            _ => return Err(invalid()),
        }
        Ok(())
    }

    fn advance(&mut self, cx: &mut Context<'_>) {
        if let Path::Opening(setup) = &mut self.path {
            let opened = setup.opening.as_mut().poll(cx);
            if let Some(local) = &mut setup.local
                && let Poll::Ready(Ok(offer)) = Pin::new(local).poll(cx)
            {
                setup.local = None;
                self.queue(&Control::Offer(offer));
            }
            match opened {
                Poll::Ready(Ok(direct)) => {
                    self.path = Path::Direct(Box::new(direct));
                    self.queue(&Control::Switch);
                    if self.switched {
                        self.connected();
                    }
                }
                Poll::Ready(Err(reason)) => self.fallback(reason),
                Poll::Pending => {}
            }
        }
        self.check_deadline(cx);
    }

    fn check_deadline(&mut self, cx: &mut Context<'_>) {
        let waiting = match self.path {
            Path::Returning | Path::Relay => false,
            Path::Opening(_) => true,
            Path::Direct(_) => !self.switched || self.flight.full(),
        };
        if waiting && self.deadline.as_mut().poll(cx).is_ready() {
            self.fallback("timeout");
        }
    }

    // Keep polling the flush even when the application only reads. Pending
    // acknowledgements collapse to the most recent cumulative count.
    fn flush_direct(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        if let Path::Direct(direct) = &mut self.path {
            if let Some(n) = self.ack {
                ready!(direct.poll_ready_unpin(cx))?;
                direct.start_send_unpin(Message::binary(n.to_be_bytes().to_vec()))?;
                self.ack = None;
            }
            return direct.poll_flush_unpin(cx);
        }
        Poll::Ready(Ok(()))
    }

    fn flush_relay(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        while !self.controls.is_empty() {
            ready!(self.relay.poll_ready_unpin(cx))?;
            self.relay
                .start_send_unpin(self.controls.pop_front().unwrap())?;
        }
        self.relay.poll_flush_unpin(cx)
    }
}

impl<S: AsyncRead + AsyncWrite + Unpin> Stream for Link<S> {
    type Item = Result<Message, Error>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        this.wake.reader.register(cx.waker());
        let waker = Waker::from(Arc::clone(&this.wake));
        let frame = this.poll_frame(&mut Context::from_waker(&waker));
        if matches!(
            frame,
            Poll::Ready(None | Some(Err(_) | Ok(Message::Close(_))))
        ) {
            // There is no trusted recovery channel once the relay closes or a
            // peer violates the protocol. Stop direct I/O and let the pump end.
            this.path = Path::Relay;
            this.flight = Flight::default();
            this.controls.clear();
            this.deferred.clear();
            this.wake.sender.wake();
        }
        frame
    }
}

impl<S: AsyncRead + AsyncWrite + Unpin> Link<S> {
    fn poll_frame(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Message, Error>>> {
        loop {
            self.advance(cx);
            if let Poll::Ready(Err(e)) = self.flush_relay(cx) {
                return Poll::Ready(Some(Err(e)));
            }
            if matches!(self.flush_direct(cx), Poll::Ready(Err(_))) {
                self.fallback("flush");
                continue;
            }
            match self.relay.poll_next_unpin(cx) {
                Poll::Ready(Some(Ok(Message::Binary(data)))) => {
                    self.control(&data)?;
                    continue;
                }
                Poll::Ready(Some(Ok(Message::Text(_))))
                    if self.switched && !matches!(self.path, Path::Relay) =>
                {
                    return Poll::Ready(Some(Err(invalid())));
                }
                Poll::Ready(Some(Ok(Message::Text(_)))) if self.skip > 0 => {
                    self.skip -= 1;
                    continue;
                }
                Poll::Ready(frame) => return Poll::Ready(frame),
                Poll::Pending => {}
            }
            let frame = if let Some(frame) = self.deferred.pop_front() {
                self.deferred_bytes -= frame.len();
                frame
            } else if let Some(frame) = ready!(self.poll_direct(cx))? {
                frame
            } else {
                continue;
            };
            if matches!((&self.ping, &frame), (Some(Message::Ping(sent)), Message::Pong(reply)) if sent == reply)
            {
                self.ping = None;
            }
            if frame.is_text() {
                self.received += 1;
                self.received_bytes += frame.len();
                if self.received_bytes >= WINDOW / 2
                    || self.received.is_multiple_of((COUNT / 2) as u64)
                {
                    self.received_bytes = 0;
                    self.ack = Some(self.received);
                    if matches!(self.flush_direct(cx), Poll::Ready(Err(_))) {
                        self.fallback("ack");
                    }
                }
            }
            return Poll::Ready(Some(Ok(frame)));
        }
    }

    fn poll_direct(&mut self, cx: &mut Context<'_>) -> Poll<Result<Option<Message>, Error>> {
        let Path::Direct(direct) = &mut self.path else {
            return Poll::Pending;
        };
        if !self.switched {
            return Poll::Pending;
        }
        match ready!(direct.poll_next_unpin(cx)) {
            Some(Ok(Message::Binary(data))) => {
                let count = u64::from_be_bytes(data.as_ref().try_into().map_err(|_| invalid())?);
                self.flight.acknowledge(count)?;
                self.wake.sender.wake();
            }
            Some(Ok(frame @ (Message::Text(_) | Message::Ping(_) | Message::Pong(_)))) => {
                return Poll::Ready(Ok(Some(frame)));
            }
            _ => self.fallback("lost"),
        }
        Poll::Ready(Ok(None))
    }

    // A request can be blocked entering the daemon until a response goes out.
    // Read through one peer window to reach our ACKs, without acknowledging any
    // queued requests until the actual reader takes them.
    fn room(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        while self.flight.full() {
            if matches!(self.flush_direct(cx), Poll::Ready(Err(_))) {
                self.fallback("flush");
                break;
            }
            if let Some(frame) = ready!(self.poll_direct(cx))? {
                if self.deferred_bytes >= WINDOW || self.deferred.len() >= COUNT {
                    self.fallback("backpressure");
                    break;
                }
                self.deferred_bytes += frame.len();
                self.deferred.push_back(frame);
                self.wake.reader.wake();
            }
        }
        Poll::Ready(Ok(()))
    }
}

impl<S: AsyncRead + AsyncWrite + Unpin> Sink<Message> for Link<S> {
    type Error = Error;

    fn poll_ready(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        let waker = self.writer(cx);
        let cx = &mut Context::from_waker(&waker);
        self.check_deadline(cx);
        ready!(self.room(cx))?;
        // Drain pending controls first, otherwise let the pump batch a
        // response and its flow-control ping in one flush.
        if !self.controls.is_empty() {
            ready!(self.flush_relay(cx))?;
        }
        if let Path::Direct(direct) = &mut self.path
            && ready!(direct.poll_ready_unpin(cx)).is_err()
        {
            self.fallback("write");
            cx.waker().wake_by_ref();
            return Poll::Pending;
        }
        self.relay.poll_ready_unpin(cx)
    }

    fn start_send(self: Pin<&mut Self>, item: Message) -> Result<(), Error> {
        let this = self.get_mut();
        if let Path::Direct(direct) = &mut this.path
            && (item.is_text() || item.is_ping())
        {
            if item.is_ping() {
                this.ping = Some(item.clone());
            } else {
                this.flight.sent += 1;
                this.flight.bytes += item.len();
                this.flight.pending.push_back(item.clone());
                if this.flight.full() {
                    this.deadline = Box::pin(sleep(Duration::from_millis(500)));
                }
            }
            if direct.start_send_unpin(item).is_err() {
                this.fallback("write");
            }
            return Ok(());
        }
        this.relay.start_send_unpin(item)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        let waker = self.writer(cx);
        let cx = &mut Context::from_waker(&waker);
        self.check_deadline(cx);
        if ready!(self.flush_direct(cx)).is_err() {
            self.fallback("flush");
        }
        self.flush_relay(cx)
    }

    fn poll_close(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        let wait = self
            .close_wait
            .get_or_insert_with(|| Box::pin(sleep(Duration::from_secs(10))));
        if wait.as_mut().poll(cx).is_ready() {
            return Poll::Ready(Err(Error::Io(io::ErrorKind::TimedOut.into())));
        }
        if matches!(self.path, Path::Direct(_)) && !self.flight.pending.is_empty() {
            self.fallback("closing");
        }
        ready!(self.as_mut().poll_ready(cx))?;
        let waker = self.writer(cx);
        self.relay
            .poll_close_unpin(&mut Context::from_waker(&waker))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::poll_fn;
    use tokio::io::{DuplexStream, duplex};
    use tokio::time::timeout;

    type Peer = Link<DuplexStream>;

    async fn pair() -> (Peer, Peer, Arc<Handshake>) {
        let (a, b) = duplex(16 * 1024);
        let handshake = Arc::<Handshake>::default();
        let a = WebSocketStream::from_raw_socket(a, WsRole::Client, None).await;
        let b = WebSocketStream::from_raw_socket(b, WsRole::Server, None).await;
        (
            Link::new(a, Role::Client),
            Link::new(b, Role::Host(handshake.clone(), Arc::default())),
            handshake,
        )
    }

    async fn switched(peer: &mut Peer) {
        poll_fn(|cx| {
            assert!(peer.poll_next_unpin(cx).is_pending());
            if matches!(peer.path, Path::Direct(_)) && peer.switched {
                Poll::Ready(())
            } else {
                Poll::Pending
            }
        })
        .await;
    }

    async fn active() -> (Peer, Peer) {
        let (mut a, mut b, handshake) = pair().await;
        a.send(Message::text("early")).await.unwrap();
        assert_eq!(b.next().await.unwrap().unwrap(), Message::text("early"));
        assert!(matches!(&b.path, Path::Opening(setup) if setup.local.is_some()));
        assert!(!b.direct.load(Ordering::Relaxed));
        handshake.finish();
        tokio::join!(switched(&mut a), switched(&mut b));
        assert!(b.direct.load(Ordering::Relaxed));
        (a, b)
    }

    #[tokio::test]
    async fn direct_acknowledges_a_saturated_stream_and_rejects_invalid_counts() {
        timeout(Duration::from_secs(12), async {
            let (a, mut b) = active().await;
            let (mut write, mut read) = a.split();
            let sending = async {
                for i in 0..COUNT * 3 {
                    write.send(Message::text(i.to_string())).await.unwrap();
                }
            };
            let receiving = async {
                for i in 0..COUNT * 3 {
                    assert_eq!(
                        b.next().await.unwrap().unwrap(),
                        Message::text(i.to_string())
                    );
                }
            };
            tokio::select! {
                item = read.next() => panic!("unexpected response {item:?}"),
                () = async {tokio::join!(sending,receiving);} => {}
            }
            assert_eq!(b.received, (COUNT * 3) as u64);
            let mut a = write.reunite(read).unwrap_or_else(|_| panic!());
            assert!(a.flight.acknowledge(0).is_err());
            assert!(a.flight.acknowledge(a.flight.sent + 1).is_err());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_blocked_request_does_not_stop_responses_or_acknowledge_unread_requests() {
        timeout(Duration::from_secs(10), async {
            let (mut client, mut host) = active().await;
            for i in 0..COUNT {
                client.send(Message::text(i.to_string())).await.unwrap();
            }
            // The host cannot hand off another request until it finishes writing.
            let responses = async {
                for i in 0..COUNT * 3 {
                    host.send(Message::text(i.to_string())).await.unwrap();
                }
            };
            let read = async {
                for i in 0..COUNT * 3 {
                    assert_eq!(
                        client.next().await.unwrap().unwrap(),
                        Message::text(i.to_string())
                    );
                }
            };
            tokio::join!(responses, read);
            assert!(matches!(host.path, Path::Direct(_)));
            assert_eq!(host.received, 0);
            assert_eq!(host.deferred.len(), COUNT);
            assert!(client.flight.full());
            for i in 0..COUNT {
                assert_eq!(
                    host.next().await.unwrap().unwrap(),
                    Message::text(i.to_string())
                );
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn two_full_writers_can_return_without_either_reader_and_never_repeat_a_request() {
        timeout(Duration::from_secs(10), async {
            let (mut a, mut b) = active().await;
            for peer in [&mut a, &mut b] {
                for i in 0..COUNT {
                    peer.send(Message::text(i.to_string())).await.unwrap();
                }
            }
            // Both sides already handled one request, neither sent an ACK.
            for peer in [&mut a, &mut b] {
                assert_eq!(peer.next().await.unwrap().unwrap(), Message::text("0"));
            }
            tokio::try_join!(a.send(Message::text("more")), b.send(Message::text("more"))).unwrap();
            for peer in [&mut a, &mut b] {
                assert!(matches!(peer.path, Path::Returning));
                for i in 1..COUNT {
                    assert_eq!(
                        peer.next().await.unwrap().unwrap(),
                        Message::text(i.to_string())
                    );
                }
                assert_eq!(peer.next().await.unwrap().unwrap(), Message::text("more"));
                assert!(matches!(peer.path, Path::Relay));
            }
        })
        .await
        .unwrap();
    }

    async fn drain(peer: &mut Peer) -> Message {
        let item = peer.next().await.unwrap().unwrap();
        peer.flush().await.unwrap();
        item
    }

    #[tokio::test]
    async fn simultaneous_loss_recovers_only_the_unread_suffix_in_both_directions() {
        timeout(Duration::from_secs(12), async {
            let (mut a, mut b) = active().await;
            for peer in [&mut a, &mut b] {
                peer.send(Message::text("consumed")).await.unwrap();
            }
            for peer in [&mut a, &mut b] {
                assert_eq!(
                    peer.next().await.unwrap().unwrap(),
                    Message::text("consumed")
                );
                assert_eq!(peer.received, 1);
                assert_eq!(peer.flight.pending.len(), 1);
            }
            let last = Message::text("x".repeat(WINDOW));
            for peer in [&mut a, &mut b] {
                peer.send(last.clone()).await.unwrap();
                assert!(peer.flight.full());
            }
            a.fallback("test");
            b.fallback("test");
            let (x, y) = tokio::join!(drain(&mut a), drain(&mut b));
            for item in [x, y] {
                assert_eq!(item, last);
            }
            for peer in [&mut a, &mut b] {
                assert!(matches!(peer.path, Path::Relay));
                assert!(!peer.flight.full());
                peer.send(Message::text("next")).await.unwrap();
            }
            for peer in [&mut a, &mut b] {
                assert_eq!(peer.next().await.unwrap().unwrap(), Message::text("next"));
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn relay_stays_usable_when_direct_setup_fails() {
        let (mut a, mut b, _) = pair().await;
        a.fallback("test");
        let (mut send, mut recv) = a.split();
        let round_trip = async {
            assert_eq!(b.next().await.unwrap().unwrap(), Message::text("request"));
            b.send(Message::text("response")).await.unwrap();
        };
        let read = async {
            assert_eq!(
                recv.next().await.unwrap().unwrap(),
                Message::text("response")
            );
        };
        timeout(Duration::from_secs(2), async {
            let ((), (), result) =
                tokio::join!(round_trip, read, send.send(Message::text("request")));
            result.unwrap();
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn one_side_losing_quic_returns_both_to_the_same_relay() {
        use futures_util::FutureExt as _;
        timeout(Duration::from_secs(12), async {
            let (mut a, mut b) = active().await;
            let Path::Direct(io) = &mut a.path else {
                unreachable!()
            };
            io.close().await.unwrap();
            // A request crosses the close. Its response goes straight to the relay.
            b.send(Message::text("request")).await.unwrap();
            assert_eq!(a.next().await.unwrap().unwrap(), Message::text("request"));
            a.send(Message::text("response")).await.unwrap();
            assert!(matches!(a.path, Path::Returning));
            // A writer that has stopped reading can still recover the reply.
            assert_eq!(b.next().await.unwrap().unwrap(), Message::text("response"));
            assert!(a.next().now_or_never().is_none());
            assert!(matches!(b.path, Path::Relay));
            assert!(!b.direct.load(Ordering::Relaxed));
            assert!(matches!(a.path, Path::Relay));
            // The next response and its ping still share one relay flush.
            let ping = Message::Ping(8u64.to_be_bytes().to_vec().into());
            a.feed(Message::text("next")).await.unwrap();
            a.feed(ping.clone()).await.unwrap();
            assert!(b.relay.next().now_or_never().is_none());
            a.flush().await.unwrap();
            assert_eq!(b.next().await.unwrap().unwrap(), Message::text("next"));
            assert_eq!(b.next().await.unwrap().unwrap(), ping);
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn split_reader_flushing_controls_does_not_steal_a_blocked_writers_wakeup() {
        use futures_util::FutureExt as _;
        let (mut a, b, _) = pair().await;
        let (mut write, mut read) = b.split();
        let data = Message::text("x".repeat(WINDOW / 2));
        let expected = data.clone();
        let (started, waiting) = oneshot::channel();
        let task = tokio::spawn(async move {
            let mut sending = Box::pin(write.send(data));
            poll_fn(|cx| {
                assert!(sending.as_mut().poll(cx).is_pending());
                Poll::Ready(())
            })
            .await;
            started.send(()).unwrap();
            sending.await.unwrap();
        });
        waiting.await.unwrap();
        // Install an unrelated no-op waker while the duplex buffer is full.
        assert!(read.next().now_or_never().is_none());
        timeout(Duration::from_secs(2), async {
            assert_eq!(a.next().await.unwrap().unwrap(), expected);
            task.await.unwrap();
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn flow_control_uses_direct_and_recovers_a_lost_pong() {
        use futures_util::FutureExt as _;
        timeout(Duration::from_secs(12), async {
            let (mut a, mut b) = active().await;
            let data = Message::text("x".repeat(WINDOW / 2));
            for i in 1..=3u64 {
                let payload = i.to_be_bytes().to_vec();
                let ping = Message::Ping(payload.clone().into());
                b.send(data.clone()).await.unwrap();
                b.send(ping.clone()).await.unwrap();
                assert!(a.relay.next().now_or_never().is_none());
                assert_eq!(a.next().await.unwrap().unwrap(), data);
                assert_eq!(a.next().await.unwrap().unwrap(), ping);
                if i == 3 {
                    // Lose the direct pong before it reaches b.
                    b.fallback("test");
                    let (reply, retried) = tokio::join!(b.next(), async {
                        let retried = a.next().await.unwrap().unwrap();
                        a.flush().await.unwrap();
                        retried
                    });
                    assert_eq!(retried, ping);
                    assert_eq!(reply.unwrap().unwrap(), Message::Pong(payload.into()));
                } else {
                    a.flush().await.unwrap();
                    assert_eq!(
                        b.next().await.unwrap().unwrap(),
                        Message::Pong(payload.into())
                    );
                    assert!(b.ping.is_none());
                }
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn rejects_a_switch_before_the_peer_sent_its_offer() {
        let (mut a, mut b, _) = pair().await;
        a.queue(&Control::Switch);
        a.flush().await.unwrap();
        assert!(
            matches!(b.next().await, Some(Err(Error::Io(error))) if error.kind() == io::ErrorKind::InvalidData)
        );
        assert!(matches!(b.path, Path::Relay));
    }

    #[tokio::test]
    async fn close_does_not_wait_forever_for_a_peer_that_stopped_reading() {
        let (mut a, _b) = timeout(Duration::from_secs(10), active()).await.unwrap();
        a.send(Message::text("x".repeat(WINDOW / 2))).await.unwrap();
        tokio::time::pause();
        let error = timeout(Duration::from_secs(11), a.close())
            .await
            .unwrap()
            .unwrap_err();
        assert!(matches!(error, Error::Io(e) if e.kind()==io::ErrorKind::TimedOut));
    }
}
