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
//!
//! QUIC runs over a direct path, or over one through Cloudflare's TURN server where no direct one
//! works, and moves between the two on its own ([`paths`], 0118).
//!
//! All of that is one round, which the host starts with its offer and which ends when each side
//! has sent its return. The session is then on the WebSocket as before, and the host starts
//! another round later: at once after the first and after one that lasted, else less and less often.

mod paths;
mod transport;

use std::collections::VecDeque;
use std::fmt;
use std::io;
use std::net::SocketAddrV4;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, Wake, Waker, ready};
use std::time::Duration;

use futures_util::future::{BoxFuture, Either};
use futures_util::task::AtomicWaker;
use futures_util::{Sink, SinkExt as _, Stream, StreamExt as _};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{oneshot, watch};
use tokio::time::{Instant, Sleep, sleep, sleep_until};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::{Error, Message, protocol::Role as WsRole};

use crate::server::remote::tls::Handshake;
use paths::Way;
use transport::{Direct, Lab, Offer, Relayed, Running};

/// A TURN credential, good for `ttl` from now. It has no `Debug`, so it can't be logged.
pub(crate) struct Credential {
    pub(crate) username: String,
    pub(crate) password: String,
    pub(crate) ttl: Duration,
}

/// Asks for a [`Credential`] for this session, or says in a word why there is none.
pub(crate) type Ask =
    Arc<dyn Fn() -> BoxFuture<'static, Result<Credential, &'static str>> + Send + Sync>;

pub(crate) enum Role {
    /// The computer that dialed, which is told how its session goes.
    Client(watch::Sender<Carried>),
    /// The computer dialed.
    Host {
        handshake: Arc<Handshake>,
        ask: Ask,
        /// Set while the session is on a direct path. Its messages count toward the day's Connect
        /// traffic on any other route (0117).
        on_direct: Arc<AtomicBool>,
    },
}

/// How a session's messages go.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Route {
    /// Over the relay's WebSocket.
    #[default]
    Relay,
    /// Over Cloudflare's TURN server.
    Udp,
    Direct,
}

/// Why a session has no direct path.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Why {
    /// Nothing answers UDP from one of the two networks.
    Blocked,
    /// Both computers are behind one public address, and its router doesn't pass packets back in.
    SameNetwork,
    /// The two networks' routers drop each other's packets.
    NoAnswer,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Carried {
    pub(crate) route: Route,
    /// Set once the session has looked for a direct path and found none.
    pub(crate) why: Option<Why>,
}

impl fmt::Display for Carried {
    /// As the app reads it from `plxd dial`: the route's word, then the reason's, if there is one.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self.route {
            Route::Relay => "relay",
            Route::Udp => "udp",
            Route::Direct => "direct",
        })?;
        f.write_str(match self.why {
            None => "",
            Some(Why::Blocked) => " (blocked)",
            Some(Why::SameNetwork) => " (sameNetwork)",
            Some(Why::NoAnswer) => " (noAnswer)",
        })
    }
}

/// What a session's transport is doing. Only fixed words are kept, never packet data, addresses
/// or errors, since it's what the log gets.
struct Progress {
    state: Mutex<Seen>,
    carried: watch::Sender<Carried>,
    on_direct: Arc<AtomicBool>,
}

#[derive(Default)]
struct Seen {
    stage: Option<&'static str>,
    /// Why the relayed path failed.
    relayed: Option<&'static str>,
    way: Option<Way>,
    why: Option<Why>,
    /// Whether both sides switched to QUIC.
    switched: bool,
}

impl Progress {
    fn new(carried: watch::Sender<Carried>, on_direct: Arc<AtomicBool>) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::default(),
            carried,
            on_direct,
        })
    }

    fn state(&self) -> MutexGuard<'_, Seen> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn mark(&self, stage: &'static str) {
        self.state().stage = Some(stage);
    }

    fn stage(&self) -> Option<&'static str> {
        self.state().stage
    }

    /// The first reason stays.
    fn relayed_failed(&self, reason: &'static str) {
        self.state().relayed.get_or_insert(reason);
    }

    /// Packets now go `way`. `why` is the reason there's no direct path, once that's known.
    fn moved(&self, way: Option<Way>, why: Option<Why>) {
        let mut seen = self.state();
        seen.way = way;
        if way == Some(Way::Direct) {
            seen.why = None;
        } else if why.is_some() {
            seen.why = why;
        }
        self.publish(&seen);
    }

    fn switched(&self, switched: bool) {
        let mut seen = self.state();
        seen.switched = switched;
        self.publish(&seen);
    }

    fn publish(&self, seen: &Seen) {
        let route = match seen.way {
            Some(Way::Direct) if seen.switched => Route::Direct,
            Some(Way::Relayed) if seen.switched => Route::Udp,
            _ => Route::Relay,
        };
        self.on_direct
            .store(route == Route::Direct, Ordering::Relaxed);
        let why = seen.why;
        let moved = self.carried.send_if_modified(|last| {
            let now = Carried { route, why };
            std::mem::replace(last, now) != now
        });
        if moved && seen.switched {
            tracing::info!(?route, ?why, "direct_route");
        }
    }
}

type Quic = WebSocketStream<Direct>;

// Of each round. Only `Unavailable` comes outside one.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum Control {
    Offer(Offer),
    /// The host's address on the TURN server.
    Relayed(SocketAddrV4),
    Switch,
    Return {
        confirmed: u64,
        sent: u64,
        /// The round ended because its route was [`Pace`]'s slow, so the host waits [`SLOW`].
        slow: bool,
    },
    /// Why the host has no offer to make.
    Unavailable(Why),
}

/// Which end this is, and what each of its rounds needs.
enum Side {
    Client,
    Host { handshake: Arc<Handshake>, ask: Ask },
}

/// The relayed address, between the round's controls and its paths.
enum Address {
    Coming(oneshot::Receiver<SocketAddrV4>),
    Wanted(oneshot::Sender<SocketAddrV4>),
}

struct Setup {
    local: Option<oneshot::Receiver<Offer>>,
    remote: Option<oneshot::Sender<Offer>>,
    opening: BoxFuture<'static, Result<(Quic, Running), &'static str>>,
}

impl Setup {
    /// A client's starts no sooner than `after`, whatever the host sends.
    fn new(
        side: &Side,
        after: Instant,
        lab: Option<Lab>,
        progress: &Arc<Progress>,
    ) -> (Self, Address) {
        let (send, local) = oneshot::channel();
        let (remote, receive) = oneshot::channel();
        let (tell, told) = oneshot::channel();
        let current = Arc::clone(progress);
        let (handshake, relayed, address) = match side {
            Side::Client => (None, Relayed::Client(told), Address::Wanted(tell)),
            Side::Host { handshake, ask } => (
                Some(Arc::clone(handshake)),
                Relayed::Host(Arc::clone(ask), tell),
                Address::Coming(told),
            ),
        };
        let opening = Box::pin(async move {
            let ws = if let Some(handshake) = handshake {
                // Only the host speaks first, after checking the client's TLS Finished.
                current.mark("tls_finished");
                handshake.wait().await;
                WsRole::Server
            } else {
                sleep_until(after).await;
                WsRole::Client
            };
            let (attempt, offer) = transport::gather(lab, Arc::clone(&current))
                .await
                .map_err(|_| "discovery")?;
            send.send(offer).map_err(|_| "cancelled")?;
            current.mark("wait_offer");
            let peer = receive.await.map_err(|_| "cancelled")?;
            let (io, running) = attempt
                .connect(peer, relayed)
                .await
                .map_err(|_| "unreachable")?;
            let config = Some(crate::remote::websocket_config());
            let quic = WebSocketStream::from_raw_socket(io, ws, config).await;
            Ok((quic, running))
        });
        let setup = Self {
            local: Some(local),
            remote: Some(remote),
            opening,
        };
        (setup, address)
    }
}

enum Path {
    Opening(Setup),
    Direct(Box<Quic>, Running),
    Returning,
    Relay,
}

/// How long the host waits to start another round: this after its first one and after one that
/// lasted [`LASTED`], then a time that doubles from the first to the second of [`RETRY`]. A first
/// failure says little about a network: on one, 1 in 60 new sockets never heard from Cloudflare's
/// TURN server, and a second nearly always did. A route that keeps ending sooner than that stalls
/// the session each time.
const RESUME: Duration = Duration::from_secs(1);
const LASTED: Duration = Duration::from_mins(5);
const RETRY: [Duration; 2] = [Duration::from_secs(30), Duration::from_hours(1)];
/// The least time between two rounds' starts on the client, which the host's waits are well over.
const SPACING: Duration = Duration::from_secs(5);

// Apart from one in-flight frame (bounded by the WebSocket's limit), retain at most
// this much. Acknowledgements are sent well before the window fills.
const WINDOW: usize = 1024 * 1024;
const COUNT: usize = 256;
/// How much has to wait before the route's speed is looked at. A host stops once its client hasn't
/// read half a window, so it seldom fills one. An acknowledgement goes after each half of this, so
/// that messages the peer has read never add up to it.
const LARGE: usize = 128 * 1024;

/// What the route has to take in each [`SPAN`] while that much waits, about 2 Mbit/s. Else its
/// messages go over the relay, since some networks slow UDP and not TCP.
const LEAST: u64 = 750_000;
/// How often that's looked at. A span is 3 s of looks that each found a new answer from the peer.
const LOOK: Duration = Duration::from_millis(500);
const SPAN: u32 = 6;
/// The looks without one don't count, so a pause doesn't make a route slow. After this many, 5 s
/// in all, the messages go over the relay too. QUIC gives up by itself after 5 s in a row.
const SILENT: u32 = 10;
/// How long a session leaves UDP alone after a slow route: where the whole network is slow, each
/// round would hold a large message for another [`SPAN`].
const SLOW: Duration = Duration::from_mins(30);

/// How the route does while much waits.
struct Pace {
    /// What it had taken by the start of this span.
    taken: u64,
    /// The peer's answers by the last look, and the looks that found a new one, or none.
    answers: u64,
    answered: u32,
    silent: u32,
}

impl Pace {
    fn new((taken, answers): (u64, u64)) -> Self {
        Self {
            taken,
            answers,
            answered: 0,
            silent: 0,
        }
    }

    /// Looks again. Fails when a span took too little.
    fn look(&mut self, traffic: (u64, u64)) -> Result<(), &'static str> {
        let (taken, answers) = traffic;
        if answers == self.answers {
            self.silent += 1;
        } else {
            self.answered += 1;
        }
        self.answers = answers;
        let reason = match (self.answered, self.silent) {
            (SPAN.., _) => "slow",
            (_, SILENT..) => "timeout",
            _ => return Ok(()),
        };
        if taken.saturating_sub(self.taken) < LEAST {
            return Err(reason);
        }
        *self = Self::new(traffic);
        Ok(())
    }
}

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

    /// Whether so much waits that the route has to be fast enough for it.
    fn large(&self) -> bool {
        self.bytes >= LARGE || self.pending.len() >= COUNT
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
    side: Side,
    lab: Option<Lab>,
    progress: Arc<Progress>,
    path: Path,
    address: Option<Address>,
    /// When the host starts another round, how long it waits after one more that doesn't last, and
    /// when this one switched.
    next: Option<Pin<Box<Sleep>>>,
    retry: Duration,
    since: Option<Instant>,
    /// The soonest a client starts another round.
    after: Instant,
    /// When this round is over unless both ends switched.
    deadline: Pin<Box<Sleep>>,
    /// While much waits, and when it's looked at next.
    pace: Option<Pace>,
    look: Pin<Box<Sleep>>,
    /// This round's route was too slow.
    slow: bool,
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
    Either::Right(Box::new(Link::new(socket, role, transport::lab())))
}

impl<S: AsyncRead + AsyncWrite + Unpin> Link<S> {
    fn new(relay: WebSocketStream<S>, role: Role, lab: Option<Lab>) -> Self {
        let (side, carried, on_direct) = match role {
            Role::Client(carried) => (Side::Client, carried, Arc::default()),
            Role::Host {
                handshake,
                ask,
                on_direct,
            } => {
                let side = Side::Host { handshake, ask };
                (side, watch::Sender::default(), on_direct)
            }
        };
        let mut link = Self {
            relay,
            side,
            lab,
            progress: Progress::new(carried, on_direct),
            path: Path::Relay,
            address: None,
            next: None,
            retry: RESUME,
            since: None,
            after: Instant::now(),
            deadline: Box::pin(sleep(Duration::ZERO)),
            pace: None,
            look: Box::pin(sleep(Duration::ZERO)),
            slow: false,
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
        };
        if matches!(link.side, Side::Host { .. }) {
            link.start();
        }
        link
    }

    /// Starts a round: the host's own, or the one the host's offer started. The last one's messages
    /// are all on the relay by now, though the peer may not have read them.
    fn start(&mut self) {
        let (setup, address) = Setup::new(&self.side, self.after, self.lab, &self.progress);
        self.path = Path::Opening(setup);
        self.address = Some(address);
        self.next = None;
        self.after = Instant::now() + SPACING;
        self.deadline = Box::pin(sleep(Duration::from_secs(15)));
        self.pace = None;
        self.slow = false;
        self.switched = false;
        self.flight = Flight::default();
        self.received = 0;
        self.received_bytes = 0;
        self.ack = None;
    }

    /// Leaves the session on the relay, until the host's next round.
    fn rest(&mut self) {
        self.path = Path::Relay;
        if matches!(self.side, Side::Host { .. }) && self.close_wait.is_none() {
            let lasted = self
                .since
                .take()
                .is_some_and(|since| since.elapsed() >= LASTED);
            if lasted {
                self.retry = RESUME;
            }
            let wait = if self.slow {
                self.retry.max(SLOW)
            } else {
                self.retry
            };
            self.retry = (wait * 2).clamp(RETRY[0], RETRY[1]);
            self.next = Some(Box::pin(sleep(wait)));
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
        self.address = None;
        self.progress.switched(false);
        let (stage, relayed, why) = {
            let mut seen = self.progress.state();
            (seen.stage.take(), seen.relayed.take(), seen.why)
        };
        if reason == "closing" {
            tracing::debug!("draining direct writes on close");
        } else {
            // A peer Return can cancel our attempt before our own timeout.
            tracing::info!(reason, stage, relayed, ?why, "direct_fallback");
        }
        // The peer knows of no round before the host's offer.
        if matches!((&self.side, &self.path), (Side::Host { .. }, Path::Opening(setup)) if setup.local.is_some())
        {
            if let Some(why) = why {
                self.queue(&Control::Unavailable(why));
            }
            return self.rest();
        }
        self.path = Path::Returning;
        self.slow = reason == "slow";
        // Deferred frames were never acknowledged. They will arrive on the relay.
        self.deferred.clear();
        self.deferred_bytes = 0;
        self.queue(&Control::Return {
            confirmed: self.flight.sent - self.flight.pending.len() as u64,
            sent: self.flight.sent,
            slow: self.slow,
        });
        self.controls.append(&mut self.flight.pending);
        self.flight.bytes = 0;
        // Window::pong uses the highest byte count seen, so a duplicate is safe.
        self.controls.extend(self.ping.take());
        self.wake.sender.wake();
    }

    fn connected(&mut self) {
        self.since = Some(Instant::now());
        self.progress.switched(true);
    }

    fn control(&mut self, data: &[u8]) -> Result<(), Error> {
        if data.len() > 2048 {
            return Err(invalid());
        }
        let host = matches!(self.side, Side::Host { .. });
        let control = serde_json::from_slice(data).map_err(|_| invalid())?;
        match control {
            Control::Return {
                confirmed,
                sent,
                slow,
            } if !matches!(self.path, Path::Relay) => {
                let offered =
                    !matches!(&self.path, Path::Opening(setup) if host && setup.local.is_some());
                if !offered
                    || (sent > 0 && !self.switched)
                    || confirmed > self.received
                    || self.received > sent
                    || sent - confirmed > COUNT as u64
                {
                    return Err(invalid());
                }
                self.fallback("peer");
                self.slow |= slow;
                self.skip = self.received - confirmed;
                self.rest();
            }
            // Controls the peer sent before receiving our Return.
            Control::Offer(_) | Control::Relayed(_) if matches!(self.path, Path::Returning) => {}
            Control::Offer(offer) => {
                // The last round's messages all come before the next one's offer.
                if !host && matches!(self.path, Path::Relay) && self.skip == 0 {
                    self.start();
                }
                let Path::Opening(setup) = &mut self.path else {
                    return Err(invalid());
                };
                if host && setup.local.is_some() {
                    return Err(invalid());
                }
                setup
                    .remote
                    .take()
                    .ok_or_else(invalid)?
                    .send(offer)
                    .map_err(|_| invalid())?;
            }
            Control::Relayed(address) => {
                let Some(Address::Wanted(wanted)) = self.address.take() else {
                    return Err(invalid());
                };
                // Without one that packets may go to, the session has only the direct path.
                if transport::candidate(address).is_ok() {
                    // Its paths may have closed already.
                    let _ = wanted.send(address);
                }
            }
            Control::Switch if !self.switched && !matches!(self.path, Path::Relay) => {
                if matches!(&self.path, Path::Opening(setup) if setup.remote.is_some()) {
                    return Err(invalid());
                }
                self.switched = true;
                if matches!(self.path, Path::Direct(..)) {
                    self.connected();
                }
            }
            Control::Unavailable(why) if !host && matches!(self.path, Path::Relay) => {
                self.progress.moved(None, Some(why));
            }
            _ => return Err(invalid()),
        }
        Ok(())
    }

    fn advance(&mut self, cx: &mut Context<'_>) {
        if let Some(next) = &mut self.next
            && self.close_wait.is_none()
            && next.as_mut().poll(cx).is_ready()
        {
            self.start();
        }
        if let Path::Opening(setup) = &mut self.path {
            let opened = setup.opening.as_mut().poll(cx);
            if let Some(local) = &mut setup.local
                && let Poll::Ready(Ok(offer)) = Pin::new(local).poll(cx)
            {
                setup.local = None;
                self.queue(&Control::Offer(offer));
            }
            match opened {
                Poll::Ready(Ok((direct, running))) => {
                    self.path = Path::Direct(Box::new(direct), running);
                    self.queue(&Control::Switch);
                    if self.switched {
                        self.connected();
                    }
                }
                Poll::Ready(Err(reason)) => self.fallback(reason),
                Poll::Pending => {}
            }
        }
        if let Some(Address::Coming(address)) = &mut self.address
            && let Poll::Ready(address) = Pin::new(address).poll(cx)
        {
            self.address = None;
            if let Ok(address) = address {
                self.queue(&Control::Relayed(address));
            }
        }
        self.check_deadline(cx);
    }

    fn check_deadline(&mut self, cx: &mut Context<'_>) {
        let waiting = match self.path {
            Path::Returning | Path::Relay => false,
            Path::Opening(_) => true,
            Path::Direct(..) => !self.switched,
        };
        if waiting && self.deadline.as_mut().poll(cx).is_ready() {
            return self.fallback("timeout");
        }
        while let (Path::Direct(_, running), Some(pace)) = (&self.path, &mut self.pace)
            && self.look.as_mut().poll(cx).is_ready()
        {
            if let Err(reason) = pace.look(running.traffic()) {
                return self.fallback(reason);
            }
            self.look = Box::pin(sleep(LOOK));
        }
    }

    // Keep polling the flush even when the application only reads. Pending
    // acknowledgements collapse to the most recent cumulative count.
    fn flush_direct(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        if let Path::Direct(direct, _) = &mut self.path {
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
            // What the peer sent on the relay before its `Switch` comes first.
            if !self.switched {
                return Poll::Pending;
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
                if self.received_bytes >= LARGE / 2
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
        let Path::Direct(direct, _) = &mut self.path else {
            return Poll::Pending;
        };
        match ready!(direct.poll_next_unpin(cx)) {
            Some(Ok(Message::Binary(data))) => {
                let count = u64::from_be_bytes(data.as_ref().try_into().map_err(|_| invalid())?);
                self.flight.acknowledge(count)?;
                if !self.flight.large() {
                    self.pace = None;
                }
                self.wake.sender.wake();
            }
            Some(Ok(frame @ (Message::Text(_) | Message::Ping(_) | Message::Pong(_)))) => {
                return Poll::Ready(Ok(Some(frame)));
            }
            _ => self.fallback("lost"),
        }
        Poll::Ready(Ok(None))
    }

    // A request can be blocked entering the daemon until a response goes out, with
    // the peer's `Switch` behind it on the relay. Read through one peer window to
    // reach our ACKs, without acknowledging any queued requests until the actual
    // reader takes them.
    fn room(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        while self.flight.large() {
            if matches!(self.flush_direct(cx), Poll::Ready(Err(_))) {
                self.fallback("flush");
                break;
            }
            let read = self.poll_direct(cx);
            if read.is_pending() && !self.flight.full() {
                break;
            }
            if let Some(frame) = ready!(read)? {
                // Pings and pongs are small, and come on top of the peer's window.
                let full = self.deferred_bytes >= WINDOW && frame.is_text();
                if full || self.deferred.len() >= 2 * COUNT {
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
        if let Path::Direct(direct, _) = &mut self.path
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
        if let Path::Direct(direct, running) = &mut this.path
            && (item.is_text() || item.is_ping())
        {
            if item.is_ping() {
                this.ping = Some(item.clone());
            } else {
                this.flight.sent += 1;
                this.flight.bytes += item.len();
                this.flight.pending.push_back(item.clone());
                if this.flight.large() && this.pace.is_none() {
                    this.pace = Some(Pace::new(running.traffic()));
                    this.look = Box::pin(sleep(LOOK));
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
        if matches!(self.path, Path::Direct(..)) && !self.flight.pending.is_empty() {
            self.fallback("closing");
        }
        ready!(self.as_mut().poll_ready(cx))?;
        let waker = self.writer(cx);
        self.relay
            .poll_close_unpin(&mut Context::from_waker(&waker))
    }
}

#[cfg(test)]
#[path = "../tests/common/turn_server.rs"]
pub(crate) mod turn_server;

/// Runs a test's `session`, whose sockets go through [`adapt`], on `server`'s network. `direct`
/// says whether the two ends reach each other there without it.
#[cfg(test)]
pub(crate) fn on_network<F: Future>(
    server: &turn_server::TurnServer,
    direct: bool,
    session: F,
) -> impl Future<Output = F::Output> {
    let server = server.address;
    transport::LAB.scope(Lab { server, direct }, session)
}

#[cfg(test)]
mod tests {
    use super::turn_server::{CREDENTIAL, TurnServer, USERNAME};
    use super::*;
    use std::future::poll_fn;
    use std::net::Ipv4Addr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use tokio::io::{DuplexStream, duplex};
    use tokio::time::timeout;
    use tokio_util::task::AbortOnDropHandle;

    type Peer = Link<DuplexStream>;

    fn no_credential() -> Ask {
        Arc::new(|| Box::pin(async { Err("unavailable") }))
    }

    /// Credentials for a [`TurnServer`], good for `ttl`.
    fn credentials(ttl: Duration) -> Ask {
        Arc::new(move || {
            Box::pin(async move {
                Ok(Credential {
                    username: USERNAME.to_owned(),
                    password: CREDENTIAL.to_owned(),
                    ttl,
                })
            })
        })
    }

    async fn turn_server() -> TurnServer {
        TurnServer::start((Ipv4Addr::LOCALHOST, 0).into()).await
    }

    /// Both ends of a session, on `server`'s network. `direct` says whether they reach each other
    /// there without it.
    async fn pair_on(server: &TurnServer, direct: bool, ask: Ask) -> (Peer, Peer, Arc<Handshake>) {
        let (a, b) = duplex(16 * 1024);
        let handshake = Arc::<Handshake>::default();
        let a = WebSocketStream::from_raw_socket(a, WsRole::Client, None).await;
        let b = WebSocketStream::from_raw_socket(b, WsRole::Server, None).await;
        let lab = Lab {
            server: server.address,
            direct,
        };
        let host = Role::Host {
            handshake: handshake.clone(),
            ask,
            on_direct: Arc::default(),
        };
        (
            Link::new(a, Role::Client(watch::Sender::default()), Some(lab)),
            Link::new(b, host, Some(lab)),
            handshake,
        )
    }

    async fn pair() -> (Peer, Peer, Arc<Handshake>) {
        // Runs as long as the test does.
        let server = Box::leak(Box::new(turn_server().await));
        pair_on(server, true, no_credential()).await
    }

    async fn switched(peer: &mut Peer) {
        poll_fn(|cx| {
            assert!(peer.poll_next_unpin(cx).is_pending());
            if matches!(peer.path, Path::Direct(..)) && peer.switched {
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
        assert!(!b.progress.on_direct.load(Ordering::Relaxed));
        handshake.finish();
        tokio::join!(switched(&mut a), switched(&mut b));
        assert!(b.progress.on_direct.load(Ordering::Relaxed));
        (a, b)
    }

    /// The end that opens the route first sends on it before it hears from the other, whose reader
    /// is busy for longer than a look.
    #[tokio::test]
    async fn a_large_message_sent_before_the_peer_switches_stays_on_the_route() {
        timeout(Duration::from_secs(20), async {
            let (mut a, mut b, handshake) = pair().await;
            handshake.finish();
            let first = poll_fn(|cx| {
                for (i, peer) in [&mut a, &mut b].into_iter().enumerate() {
                    assert!(peer.poll_next_unpin(cx).is_pending());
                    if matches!(peer.path, Path::Direct(..)) {
                        assert!(!peer.switched);
                        return Poll::Ready(i);
                    }
                }
                Poll::Pending
            })
            .await;
            let (from, to) = if first == 0 {
                (&mut a, &mut b)
            } else {
                (&mut b, &mut a)
            };
            let message = Message::text("x".repeat(300 * 1024));
            from.send(message.clone()).await.unwrap();
            let busy = timeout(Duration::from_secs(1), from.next()).await;
            assert!(busy.is_err(), "{busy:?}");
            let frame = tokio::select! {
                item = from.next() => panic!("{item:?}"),
                frame = to.next() => frame.unwrap().unwrap(),
            };
            assert!(frame == message, "another message");
            for peer in [from, to] {
                assert!(matches!(peer.path, Path::Direct(..)));
            }
        })
        .await
        .unwrap();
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
            assert!(matches!(host.path, Path::Direct(..)));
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
        timeout(Duration::from_secs(15), async {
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
            let Path::Direct(io, _) = &mut a.path else {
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
            assert!(!b.progress.on_direct.load(Ordering::Relaxed));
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
    async fn a_relayed_address_is_used_only_if_packets_may_go_there() {
        let (mut client, _host, _) = pair().await;
        for (address, used) in [
            ("1.1.1.1:9230", true),
            ("1.1.1.1:443", false),
            ("192.168.1.1:9230", false),
        ] {
            let (tell, mut told) = oneshot::channel();
            client.address = Some(Address::Wanted(tell));
            let relayed = Control::Relayed(address.parse().unwrap());
            let control = serde_json::to_vec(&relayed).unwrap();
            client.control(&control).unwrap();
            assert_eq!(told.try_recv().is_ok(), used, "{address}");
        }
    }

    #[tokio::test]
    async fn a_session_tries_again_soon_after_its_first_try_fails() {
        let server = turn_server().await;
        let ask = credentials(Duration::from_hours(1));
        let (mut a, mut b, handshake) = pair_on(&server, false, ask).await;
        let address = server.address;
        drop(server);
        handshake.finish();
        let mut carried = a.progress.carried.subscribe();
        // Nothing answers until the host has given up on the first try.
        let server = async {
            let failed = carried.wait_for(|now| now.why == Some(Why::Blocked));
            drop(failed.await.unwrap());
            TurnServer::start(address).await
        };
        let moved = async { tokio::join!(server, switched(&mut a), switched(&mut b)) };
        timeout(Duration::from_secs(10), moved).await.unwrap();
    }

    /// A session in use, with no direct path: every request gets its own answer while the session
    /// moves to the UDP relay, and back to the WebSocket when its credential ends.
    #[tokio::test]
    async fn a_session_moves_to_the_udp_relay_and_back_without_losing_a_message() {
        let server = turn_server().await;
        // A minute is left over for the next credential, so this one is good for two seconds.
        let ask = credentials(Duration::from_secs(62));
        let (mut a, mut b, handshake) = pair_on(&server, false, ask).await;
        handshake.finish();
        let echo = async move {
            while let Some(Ok(message)) = b.next().await {
                b.send(message).await.unwrap();
            }
        };
        let _echo = AbortOnDropHandle::new(tokio::spawn(echo));
        let carried = a.progress.carried.subscribe();
        let mut routes = vec![Route::Relay];
        let calls = async {
            for call in 0.. {
                let request = Message::text(call.to_string());
                a.send(request.clone()).await.unwrap();
                assert_eq!(a.next().await.unwrap().unwrap(), request);
                let now = *carried.borrow();
                if routes.last() != Some(&now.route) {
                    routes.push(now.route);
                }
                if routes.len() == 3 {
                    return now.why;
                }
                sleep(Duration::from_millis(5)).await;
            }
            unreachable!()
        };
        let why = timeout(Duration::from_secs(15), calls).await.unwrap();
        assert_eq!(routes, [Route::Relay, Route::Udp, Route::Relay]);
        assert_eq!(why, Some(Why::SameNetwork));
        assert!(server.relayed() > 100);
    }

    /// A credential that ends while much waits says nothing about the route's speed.
    #[tokio::test]
    async fn a_session_with_much_waiting_is_soon_back_on_the_udp_relay_with_a_new_credential() {
        let server = turn_server().await;
        // Good for two seconds, as above.
        let ask = credentials(Duration::from_secs(62));
        let (mut a, mut b, handshake) = pair_on(&server, false, ask).await;
        handshake.finish();
        let large = Message::text("x".repeat(300 * 1024));
        timeout(Duration::from_secs(20), async {
            tokio::join!(switched(&mut a), switched(&mut b));
            while !matches!(b.path, Path::Relay) {
                // Sends while the client reads, as both do in use. If the credential ends during it,
                // the host first hands what's unread to the relay, and waits for the client there.
                let sending = async {
                    b.send(large.clone()).await.unwrap();
                    b.next().await
                };
                let frame = tokio::select! {
                    item = sending => panic!("{item:?}"),
                    frame = a.next() => frame.unwrap().unwrap(),
                };
                assert!(frame == large, "another message");
            }
            tokio::join!(switched(&mut a), switched(&mut b));
        })
        .await
        .unwrap();
    }

    /// A session busy both ways, with no direct path, whose TURN server then goes silent. Every
    /// message arrives once, whole and in order, across the move to it and the move back, and a
    /// request sent before both gets its answer after them.
    #[tokio::test]
    async fn a_running_call_and_a_large_transfer_survive_a_udp_relay_that_dies() {
        /// The messages, of 32 KiB each, that cross on each route before the next step.
        const PARTS: usize = 500;
        let part = |n: usize| Message::text(format!("{n:08}").repeat(4096));
        let [call, answer, end] = ["call", "answer", "end"].map(Message::text);
        let mut server = Some(turn_server().await);
        let ask = credentials(Duration::from_hours(1));
        let (mut a, mut b, handshake) = pair_on(server.as_ref().unwrap(), false, ask).await;
        handshake.finish();
        a.send(call.clone()).await.unwrap();
        assert_eq!(b.next().await.unwrap().unwrap(), call);
        let carried = a.progress.carried.subscribe();
        let ((mut a_send, mut a_read), (mut b_send, mut b_read)) = (a.split(), b.split());
        let done = AtomicBool::new(false);
        let sending = async |to: &mut futures_util::stream::SplitSink<Peer, Message>, last| {
            for n in 0.. {
                if done.load(Ordering::SeqCst) {
                    break;
                }
                to.send(part(n)).await.unwrap();
            }
            to.send(last).await.unwrap();
        };
        let upload = async {
            for n in 0.. {
                let message = b_read.next().await.unwrap().unwrap();
                if message == end {
                    break;
                }
                assert!(message == part(n), "part {n} of the upload");
            }
        };
        let download = async {
            let mut routes = vec![(Route::Relay, 0)];
            for n in 0.. {
                let message = a_read.next().await.unwrap().unwrap();
                if message == answer {
                    break;
                }
                assert!(message == part(n), "part {n} of the download");
                let route = carried.borrow().route;
                if routes.last().unwrap().0 != route {
                    routes.push((route, 0));
                }
                let step = routes.len();
                let parts = &mut routes.last_mut().unwrap().1;
                *parts += 1;
                match (step, *parts) {
                    (2, PARTS) => drop(server.take()),
                    (3, PARTS) => done.store(true, Ordering::SeqCst),
                    _ => {}
                }
            }
            routes
        };
        let all = async {
            tokio::join!(
                sending(&mut a_send, end.clone()),
                sending(&mut b_send, answer.clone()),
                upload,
                download
            )
        };
        let ((), (), (), routes) = timeout(Duration::from_mins(1), all).await.unwrap();
        let ways: Vec<_> = routes.iter().map(|&(route, _)| route).collect();
        assert_eq!(ways, [Route::Relay, Route::Udp, Route::Relay]);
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
