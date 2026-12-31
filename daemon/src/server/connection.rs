//! One client connection: reading requests, answering them, and delivering events (0007).
//!
//! The reader parses frames and starts a task for each request, with at most
//! `max_requests_in_flight` at a time. Beyond that it stops reading, which pushes back on the
//! client. Every reply goes through a bounded queue to the writer. The writer empties that queue
//! before it writes any event, and it takes events from the event log through each
//! subscription's cursor rather than from a queue of its own, so a subscriber that lags reads from
//! the log until it catches up. A subscriber that falls behind the log's retention ends with
//! `events/resync` when its client declared `resyncNotice`; otherwise the connection closes. Before
//! plxd restarts for an update, the writer sends `host/updating` once `initialize` is answered.
//!
//! When the client closes its side, or the server starts shutting down, the reader stops, and the
//! connection closes once every request it read has been answered. When the client is gone, has
//! been silent too long, stops reading what plxd writes, or sends an oversized frame, the
//! connection closes at once and its requests are cancelled.
//!
//! Each connection's end gets one line in `plxd.log`, whose format [`Closed::log`] documents.

use std::collections::HashMap;
use std::future::Future;
use std::io;
use std::panic::AssertUnwindSafe;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures_util::{FutureExt, SinkExt, StreamExt};
use parallax_protocol::framing::{FrameCodec, FrameError};
use parallax_protocol::jsonrpc::{
    CancelRequestParams, ErrorObject, INVALID_REQUEST, Message, Notification, Request, RequestId,
    Response,
};
use parallax_protocol::legacy;
use parallax_protocol::methods::{
    CancelRequest, DeviceClose, DeviceSend, EventsEvent, EventsResync, GuestEvent, HostUpdating,
    Initialize, NotificationMethod, PortAck, PortClose, PortData, PortEnd, RequestMethod,
    TerminalDetach, TerminalResize, TerminalWrite,
};
use parallax_protocol::{
    ErrorKind, EventsResyncParams, GuestEventParams, HostUpdatingParams, RunId, TerminalKey,
    TerminalResizeParams, TerminalWriteParams,
};
use tokio::io::{AsyncRead, AsyncWrite, ReadHalf};
use tokio::sync::mpsc::error::TryRecvError;
use tokio::sync::{Semaphore, mpsc};
use tokio::task::{JoinError, JoinSet};
use tokio::time::{self, Instant};
use tokio_util::codec::{FramedRead, FramedWrite};
use tokio_util::sync::CancellationToken;
use tracing::{Instrument, debug, debug_span, error, info, warn};

use super::Daemon;
use crate::event_log::EventLog;
use crate::logging::{untrusted, untrusted_id};
use crate::methods::{self, Context, Cursors, Delivery, Reply, Session, read_only};
use crate::server::remote::guest;

type InFlight = Arc<Mutex<HashMap<RequestId, CancellationToken>>>;

/// How a client reached plxd. An SSH client comes through `plxd attach` and the socket, so it's
/// [`Route::Local`] here. Its desktop's own log says `ssh`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Route {
    Local,
    Lan,
    Tailnet,
    Relay,
}

impl Route {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Lan => "lan",
            Self::Tailnet => "tailnet",
            Self::Relay => "relay",
        }
    }
}

/// Why a connection ended, as [`Closed::log`] writes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Reason {
    /// The client closed its side cleanly: EOF, or a WebSocket close frame on the remote listener.
    ClientClosed,
    /// A remote client's transport ended without a WebSocket close frame.
    TransportClosed,
    /// Reading from the client failed.
    ReadError,
    /// Writing to the client failed.
    WriteError,
    /// A write made no progress until it timed out.
    ClientStoppedReading,
    /// Nothing arrived for `idle_timeout`.
    IdleTimeout,
    /// The client sent a frame over the limit.
    OversizedFrame,
    /// A subscriber without `resyncNotice` fell behind the event log's retention.
    SubscriberBehind,
    /// plxd is stopping. The lines before it say why, and the next `listening` has its version.
    Shutdown,
    /// plxd closed it while running: a revoked session, or the remote setting going off.
    HostClosed,
    /// The `relay` setting went off, which ends its streams.
    RelayOff,
    /// The relay closed the stream for its own reason, in `close_code` and `close_reason`.
    RelayClosed,
}

impl Reason {
    const fn as_str(self) -> &'static str {
        match self {
            Self::ClientClosed => "client_closed",
            Self::TransportClosed => "transport_closed",
            Self::ReadError => "read_error",
            Self::WriteError => "write_error",
            Self::ClientStoppedReading => "client_stopped_reading",
            Self::IdleTimeout => "idle_timeout",
            Self::OversizedFrame => "oversized_frame",
            Self::SubscriberBehind => "subscriber_behind",
            Self::Shutdown => "shutdown",
            Self::HostClosed => "host_closed",
            Self::RelayOff => "relay_off",
            Self::RelayClosed => "relay_closed",
        }
    }
}

/// A connection that ended and why. The listener that accepted it adds what only it knows, then
/// calls [`Closed::log`].
#[derive(Debug)]
pub(crate) struct Closed {
    pub(crate) session: Option<Session>,
    pub(crate) reason: Reason,
    /// The transport's error, when there was one. Never holds request data.
    pub(crate) error: Option<String>,
    /// The relay's close code and reason for this stream, on [`Route::Relay`].
    pub(crate) close_code: Option<u16>,
    pub(crate) close_reason: Option<String>,
    pub(crate) lived: Duration,
}

impl Closed {
    /// Writes the connection's one line. Counting client disconnects by reason and route reads
    /// it, so its message and field names are stable:
    ///
    /// ```text
    /// client disconnected route=relay reason=relay_closed lived_ms=660123 close_code=4409 close_reason="replaced" error="..." client="parallax" protocol=1
    /// ```
    ///
    /// `grep 'client disconnected' plxd.log`. `route` is a [`Route`] and `reason` a [`Reason`].
    /// `close_code`, `close_reason`, and `error` appear only when there's one. A connection that
    /// ended before `initialize` is no client session, so it logs at debug instead. Client text is
    /// quoted and cut by [`untrusted`], and no field holds a token.
    pub(crate) fn log(&self, route: Route) {
        let Some(session) = &self.session else {
            return debug!(
                route = %route.as_str(),
                reason = %self.reason.as_str(),
                "disconnected before initialize"
            );
        };
        info!(
            route = %route.as_str(),
            reason = %self.reason.as_str(),
            lived_ms = u64::try_from(self.lived.as_millis()).unwrap_or(u64::MAX),
            close_code = self.close_code,
            close_reason = self.close_reason.as_deref(),
            error = self.error.as_deref(),
            client = ?untrusted(&session.client.name),
            protocol = session.protocol,
            "client disconnected"
        );
    }
}

/// Serves one connection until it closes, and says why it did. `closing` closes it at once;
/// `stop_reading` stops reading and closes it after the requests already read are answered.
/// `over_connect` says it came through Parallax Connect's listener and its `whois` check
/// ([`Context::over_connect`]), and `over_remote` through the remote listener
/// ([`Context::over_remote`]). `read_only` says its device is limited to reads
/// ([`Context::read_only`]), `over_relay` that it came through a relay stream
/// ([`Context::over_relay`]), `direct` whether that one is on a direct path now, and `guest` that
/// it is a guest link's ([`Context::guest`]): it starts initialized, its events go out as the
/// `guest/event` entries [`guest::log_entry`] builds, and no other notification goes out.
#[expect(
    clippy::too_many_arguments,
    clippy::fn_params_excessive_bools,
    reason = "how the connection came, one flag each"
)]
pub(crate) async fn serve<S>(
    stream: S,
    daemon: Arc<Daemon>,
    stop_reading: CancellationToken,
    closing: CancellationToken,
    over_connect: bool,
    read_only: bool,
    over_relay: bool,
    direct: Arc<AtomicBool>,
    over_remote: bool,
    guest: Option<Arc<guest::Link>>,
) -> Closed
where
    S: AsyncRead + AsyncWrite + Send + 'static,
{
    let started = Instant::now();
    let (read, write) = tokio::io::split(stream);
    let (replies, queue) = mpsc::channel(daemon.limits.outbound_queue);
    let relay_day = over_relay.then(|| Arc::clone(&daemon.localhost_relay_day));
    let ports = Arc::new(crate::ports::Streams::new(relay_day, direct));
    let reader = Reader {
        frames: FramedRead::new(read, FrameCodec::new()),
        permits: Arc::new(Semaphore::new(daemon.limits.max_requests_in_flight)),
        daemon: Arc::clone(&daemon),
        replies,
        // A guest sends no `initialize`: plxd starts its connection (0108).
        session: guest.as_ref().map(|_| methods::guest::session()),
        in_flight: InFlight::default(),
        handlers: JoinSet::new(),
        stopped_reading: stop_reading.child_token(),
        stop_reading: stop_reading.clone(),
        closing: closing.clone(),
        over_connect,
        read_only,
        reason: Reason::HostClosed,
        error: None,
        over_relay,
        over_remote,
        guest: guest.clone(),
        ports,
    };
    let stall = Stall {
        timeout: daemon.limits.idle_timeout,
        stopping: stop_reading.clone(),
    };
    let writer = run_writer(
        FramedWrite::new(write, FrameCodec::new()),
        queue,
        Arc::clone(&daemon.log),
        daemon.self_update.update_notice.clone(),
        closing,
        stall,
        guest.map(|link| link.thread),
    );
    debug!("connected");
    let ((session, read_reason, read_error), written) = tokio::join!(reader.run(), writer);
    // The reader sees only `closing` when the writer gave up first, so the writer knows why.
    let (reason, error) = match written {
        Some((reason, error)) if read_reason == Reason::HostClosed => (reason, error),
        _ => (read_reason, read_error),
    };
    Closed {
        session,
        reason: if reason == Reason::HostClosed && stop_reading.is_cancelled() {
            Reason::Shutdown
        } else {
            reason
        },
        error,
        close_code: None,
        close_reason: None,
        lived: started.elapsed(),
    }
}

enum End {
    /// Answer what was read, then close.
    Drain,
    /// Close now and cancel what is in flight.
    Close,
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "how the connection came, one flag each"
)]
struct Reader<S> {
    frames: FramedRead<ReadHalf<S>, FrameCodec>,
    daemon: Arc<Daemon>,
    replies: mpsc::Sender<Reply>,
    session: Option<Session>,
    in_flight: InFlight,
    handlers: JoinSet<()>,
    permits: Arc<Semaphore>,
    stop_reading: CancellationToken,
    /// Cancelled once this connection stops reading, for any reason, so a request that waits
    /// on something else ends instead of holding the drain open ([`Context::stopped_reading`]).
    stopped_reading: CancellationToken,
    closing: CancellationToken,
    over_connect: bool,
    read_only: bool,
    /// Why reading stopped. [`Reason::HostClosed`] until something else ends it.
    reason: Reason,
    error: Option<String>,
    over_relay: bool,
    over_remote: bool,
    guest: Option<Arc<guest::Link>>,
    /// This connection's `port/open` streams ([`Context::ports`]).
    ports: Arc<crate::ports::Streams>,
}

impl<S: AsyncRead + AsyncWrite + Send + 'static> Reader<S> {
    async fn run(mut self) -> (Option<Session>, Reason, Option<String>) {
        let end = self.read().await;
        self.stopped_reading.cancel();
        match end {
            End::Drain => self.drain().await,
            End::Close => self.closing.cancel(),
        }
        // Cancelling first means a store job still queued for an aborted handler is skipped.
        for cancel in lock(&self.in_flight).values() {
            cancel.cancel();
        }
        self.handlers.shutdown().await;
        (self.session.take(), self.reason, self.error.take())
    }

    async fn read(&mut self) -> End {
        let idle = self.daemon.limits.idle_timeout;
        let mut deadline = Instant::now() + idle;
        loop {
            let next = tokio::select! {
                biased;
                () = self.closing.cancelled() => return End::Close,
                () = self.stop_reading.cancelled() => {
                    self.reason = Reason::Shutdown;
                    return End::Drain;
                }
                Some(joined) = self.handlers.join_next() => {
                    log_join(joined);
                    continue;
                }
                () = time::sleep_until(deadline) => {
                    info!(?idle, "closing a connection that has been silent too long");
                    self.reason = Reason::IdleTimeout;
                    return End::Close;
                }
                next = self.frames.next() => next,
            };
            deadline = Instant::now() + idle;
            let frame = match next {
                None => {
                    debug!("the client closed its side");
                    self.reason = Reason::ClientClosed;
                    return End::Drain;
                }
                Some(Ok(frame)) => frame,
                Some(Err(FrameError::TooLarge { max_frame_bytes })) => {
                    warn!(
                        max_frame_bytes,
                        "closing a connection that sent an oversized frame"
                    );
                    self.reason = Reason::OversizedFrame;
                    return End::Close;
                }
                Some(Err(error)) => {
                    debug!(%error, "reading failed");
                    self.reason = Reason::ReadError;
                    self.error = Some(error.to_string());
                    return End::Close;
                }
            };
            if !self.frame(&frame).await {
                return End::Close;
            }
        }
    }

    async fn drain(&mut self) {
        loop {
            tokio::select! {
                biased;
                () = self.closing.cancelled() => return,
                joined = self.handlers.join_next() => match joined {
                    Some(joined) => log_join(joined),
                    None => return,
                },
            }
        }
    }

    /// Handles one frame. Returns false when the connection has to close.
    async fn frame(&mut self, frame: &[u8]) -> bool {
        match Message::from_frame(frame) {
            Ok(Message::Request(request)) => self.request(request).await,
            Ok(Message::Notification(notification)) => {
                self.notification(&notification);
                true
            }
            Ok(Message::Response(response)) => {
                debug!(
                    id = ?response.id.as_ref().map(untrusted_id),
                    "ignored a response; plxd sends no requests"
                );
                true
            }
            Err(malformed) => {
                debug!(
                    error = ?untrusted(&malformed.error.message),
                    "answered a malformed message"
                );
                self.reply(Reply::Response(malformed.into_response())).await
            }
        }
    }

    async fn request(&mut self, mut request: Request) -> bool {
        if self.session.is_none() {
            return self.before_initialize(request).await;
        }
        let old_client = self.session.as_ref().is_some_and(|session| session.legacy);
        // 0093's old method names run as the new ones: an old client's `project/*` is an
        // orchestrator's, and a new client's is a Project's.
        if let Some(new) = legacy::new_method(&request.method, old_client) {
            new.clone_into(&mut request.method);
        }
        // For a client from before 0093, the method its reply's names depend on.
        let legacy = old_client.then(|| request.method.clone());
        if lock(&self.in_flight).contains_key(&request.id) {
            let error = ErrorObject::new(
                INVALID_REQUEST,
                "Invalid request: a request with this id is still in flight",
            );
            let response = Response::error(Some(request.id), error);
            return self.reply(Reply::Response(response)).await;
        }
        let permit = tokio::select! {
            biased;
            () = self.closing.cancelled() => return false,
            permit = Arc::clone(&self.permits).acquire_owned() => match permit {
                Ok(permit) => permit,
                Err(_) => return false,
            },
        };
        let cancel = CancellationToken::new();
        lock(&self.in_flight).insert(request.id.clone(), cancel.clone());
        let listed = crate::commands::keeps_receipt(&request.method);
        // A listed method runs on a task the connection never cancels or aborts (0052).
        let (cancel, stopped_reading) = if listed {
            (CancellationToken::new(), CancellationToken::new())
        } else {
            (cancel, self.stopped_reading.clone())
        };
        let context = Context {
            daemon: Arc::clone(&self.daemon),
            cancel,
            stopped_reading,
            command_id: None,
            replies: self.replies.clone(),
            over_connect: self.over_connect,
            read_only: self.read_only,
            over_relay: self.over_relay,
            over_remote: self.over_remote,
            guest: self.guest.clone(),
            ports: Arc::clone(&self.ports),
        };
        let in_flight = Arc::clone(&self.in_flight);
        let replies = self.replies.clone();
        let span = debug_span!(
            "request",
            id = ?untrusted_id(&request.id),
            method = ?untrusted(&request.method)
        );
        let id = request.id.clone();
        if listed {
            let work = self.daemon.commands.spawn(async move {
                let _permit = permit;
                let reply = dispatch_reply(context, request).await;
                in_names(reply, legacy.as_deref())
            });
            self.handlers.spawn(
                async move {
                    let reply = work.await.unwrap_or_else(|_| panic_reply(&id));
                    lock(&in_flight).remove(&id);
                    debug!("answered");
                    let _ = replies.send(reply).await;
                }
                .instrument(span),
            );
        } else {
            self.handlers.spawn(
                async move {
                    let reply = dispatch_reply(context, request).await;
                    let reply = in_names(reply, legacy.as_deref());
                    lock(&in_flight).remove(&id);
                    debug!("answered");
                    let _ = replies.send(reply).await;
                    drop(permit);
                }
                .instrument(span),
            );
        }
        true
    }

    // Requests before `initialize` run in order, right here, so a request pipelined behind
    // `initialize` already sees the connection initialized.
    async fn before_initialize(&mut self, request: Request) -> bool {
        let reply = if request.method == Initialize::NAME {
            match methods::initialize(&self.daemon, &request) {
                Ok((session, result)) => {
                    let resync_notice = session.resync_notice;
                    self.session = Some(session);
                    Reply::Initialized {
                        response: methods::success(request.id, &result),
                        resync_notice,
                    }
                }
                Err(error) => Reply::Response(Response::error(Some(request.id), error)),
            }
        } else {
            let error = ErrorObject::parallax(
                ErrorKind::NotInitialized,
                "initialize must be the first request",
            );
            Reply::Response(Response::error(Some(request.id), error))
        };
        self.reply(reply).await
    }

    fn notification(&self, notification: &Notification) {
        if self.read_only && !read_only::allows_notification(&notification.method) {
            let method = untrusted(&notification.method);
            return debug!(?method, "ignored a read-only device's notification");
        }
        // A terminal's input is written here, so it reaches the terminal in the order it was
        // sent, and a detach lands before a later open.
        let terminals = &self.daemon.terminals;
        let initialized = self.session.is_some();
        match notification.method.as_str() {
            TerminalWrite::NAME if initialized => {
                if let Ok(TerminalWriteParams {
                    thread_id,
                    terminal_id,
                    data,
                }) = notification.params()
                {
                    terminals.write(thread_id, terminal_id, data);
                }
            }
            TerminalResize::NAME if initialized => {
                if let Ok(TerminalResizeParams {
                    thread_id,
                    terminal_id,
                    cols,
                    rows,
                }) = notification.params()
                {
                    terminals.resize(thread_id, terminal_id, cols, rows);
                }
            }
            TerminalDetach::NAME if initialized => {
                if let Ok(TerminalKey {
                    thread_id,
                    terminal_id,
                }) = notification.params()
                {
                    terminals.detach(thread_id, terminal_id, &self.replies);
                }
            }
            DeviceSend::NAME if initialized => {
                if let Ok(params) = notification.params() {
                    self.daemon.devices.send(&self.replies, params);
                }
            }
            DeviceClose::NAME if initialized => {
                if let Ok(params) = notification.params() {
                    self.daemon.devices.close(&self.replies, &params);
                }
            }
            PortData::NAME | PortAck::NAME | PortEnd::NAME | PortClose::NAME if initialized => {
                self.ports.receive(notification);
            }
            CancelRequest::NAME => self.cancel(notification),
            method => debug!(method = ?untrusted(method), "ignored a notification"),
        }
    }

    /// `$/cancelRequest`: cancels the request in flight with its id.
    fn cancel(&self, notification: &Notification) {
        match notification.params::<<CancelRequest as NotificationMethod>::Params>() {
            Ok(CancelRequestParams { id }) => {
                if let Some(cancel) = lock(&self.in_flight).get(&id) {
                    debug!(id = ?untrusted_id(&id), "cancelling a request");
                    cancel.cancel();
                } else {
                    debug!(
                        id = ?untrusted_id(&id),
                        "ignored a cancel for a request that is not in flight"
                    );
                }
            }
            Err(error) => debug!(
                error = ?untrusted(&error.message),
                "ignored a malformed $/cancelRequest"
            ),
        }
    }

    async fn reply(&self, reply: Reply) -> bool {
        tokio::select! {
            biased;
            () = self.closing.cancelled() => false,
            sent = self.replies.send(reply) => sent.is_ok(),
        }
    }
}

async fn dispatch_reply(context: Context, request: Request) -> Reply {
    let id = request.id.clone();
    AssertUnwindSafe(methods::dispatch(context, request))
        .catch_unwind()
        .await
        .unwrap_or_else(|_| panic_reply(&id))
}

fn panic_reply(id: &RequestId) -> Reply {
    error!("the request's handler panicked");
    Reply::Response(Response::error(
        Some(id.clone()),
        ErrorObject::internal_error("the request failed unexpectedly"),
    ))
}

fn log_join(joined: Result<(), JoinError>) {
    if let Err(error) = joined
        && error.is_panic()
    {
        error!("a request task panicked");
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

async fn run_writer<W: AsyncWrite + Unpin>(
    sink: FramedWrite<W, FrameCodec>,
    queue: mpsc::Receiver<Reply>,
    log: Arc<EventLog>,
    update_notice: CancellationToken,
    closing: CancellationToken,
    stall: Stall,
    guest: Option<RunId>,
) -> Option<(Reason, Option<String>)> {
    let ended = tokio::select! {
        biased;
        () = closing.cancelled() => None,
        written = write_loop(sink, queue, &log, &update_notice, &stall, guest) => match written {
            Ok(behind) => behind.then_some((Reason::SubscriberBehind, None)),
            Err(error) => {
                debug!(%error, "writing failed");
                let stalled = matches!(&error, FrameError::Io(io) if io.kind() == io::ErrorKind::TimedOut);
                let reason = if stalled { Reason::ClientStoppedReading } else { Reason::WriteError };
                Some((reason, Some(error.to_string())))
            }
        }
    };
    closing.cancel();
    ended
}

/// When a write that makes no progress gives up: after `timeout`, or [`SHUTDOWN_WRITE_TIMEOUT`]
/// after a shutdown starts. A client that stops reading is dropped rather than holding its
/// connection, and the shutdown, open forever.
struct Stall {
    timeout: Duration,
    stopping: CancellationToken,
}

/// How long a stalled write may still wait once a shutdown has started.
const SHUTDOWN_WRITE_TIMEOUT: Duration = Duration::from_secs(1);

impl Stall {
    async fn guard<T>(
        &self,
        write: impl Future<Output = Result<T, FrameError>>,
    ) -> Result<T, FrameError> {
        let stalled = async {
            tokio::select! {
                () = time::sleep(self.timeout) => {}
                () = async {
                    self.stopping.cancelled().await;
                    time::sleep(SHUTDOWN_WRITE_TIMEOUT).await;
                } => {}
            }
        };
        tokio::select! {
            written = write => written,
            () = stalled => {
                info!("closing a connection whose client stopped reading");
                Err(FrameError::Io(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "the client stopped reading",
                )))
            }
        }
    }
}

/// `reply` in 0093's old names, for a client from before it: `method` is its request's method
/// then, and `None` for any other client.
fn in_names(mut reply: Reply, method: Option<&str>) -> Reply {
    let Some(method) = method else {
        return reply;
    };
    let response = match &mut reply {
        Reply::Response(response)
        | Reply::Initialized { response, .. }
        | Reply::Unsubscribe { response, .. } => response,
        Reply::Subscribe { response, cursor } => {
            cursor.legacy = true;
            response
        }
        Reply::Notification(_) => return reply,
    };
    match &mut response.result {
        Ok(result) => legacy::to_legacy(method, result),
        Err(error) => {
            if let Some(serde_json::Value::Object(data)) = &mut error.data
                && let Some(serde_json::Value::String(kind)) = data.get_mut("kind")
                && let Some(old) = legacy::old_error_kind(kind)
            {
                old.clone_into(kind);
            }
        }
    }
    reply
}

/// Writes until the connection ends. True means it closed because a subscriber fell behind. On a
/// guest connection of thread `guest` (0108), an event goes out only as the `guest/event` entry
/// [`guest::log_entry`] builds from it, and no other notification goes out, `host/updating` among
/// them.
async fn write_loop<W: AsyncWrite + Unpin>(
    mut sink: FramedWrite<W, FrameCodec>,
    mut queue: mpsc::Receiver<Reply>,
    log: &EventLog,
    update_notice: &CancellationToken,
    stall: &Stall,
    guest: Option<RunId>,
) -> Result<bool, FrameError> {
    let mut appended = log.watch();
    let mut cursors = Cursors::default();
    let mut resync_notice = false;
    let mut initialized = false;
    // A guest is never told of an update, which is the host's.
    let mut told_of_update = guest.is_some();
    loop {
        if initialized && !told_of_update && update_notice.is_cancelled() {
            told_of_update = true;
            let updating = Notification::new::<HostUpdating>(HostUpdatingParams {});
            stall.guard(sink.feed(updating)).await?;
        }
        match queue.try_recv() {
            Ok(Reply::Notification(_)) if guest.is_some() => continue,
            Ok(reply) => {
                initialized |= matches!(reply, Reply::Initialized { .. });
                stall
                    .guard(send_reply(
                        &mut sink,
                        reply,
                        &mut cursors,
                        &mut resync_notice,
                    ))
                    .await?;
                continue;
            }
            Err(TryRecvError::Disconnected) => break,
            Err(TryRecvError::Empty) => {}
        }
        match cursors.next(log) {
            Ok(Some(event)) => {
                match guest {
                    // A guest gets only the entry built for it, and nothing for the rest.
                    Some(thread) => {
                        if let Some(entry) = guest::log_entry(&event.entry, thread) {
                            let subscription = event.subscription;
                            let params = GuestEventParams {
                                subscription,
                                entry,
                            };
                            let notification = Notification::new::<GuestEvent>(params);
                            stall.guard(sink.feed(notification)).await?;
                        }
                    }
                    None => stall.guard(send_event(&mut sink, event)).await?,
                }
                // A long replay may never wait on the socket; let other tasks run.
                tokio::task::consume_budget().await;
                continue;
            }
            Ok(None) => {}
            Err(subscription) if resync_notice => {
                info!(
                    %subscription,
                    "a subscriber fell behind the event log's retention; ending it with events/resync"
                );
                let resync = Notification::new::<EventsResync>(EventsResyncParams { subscription });
                stall.guard(sink.feed(resync)).await?;
                continue;
            }
            Err(subscription) => {
                warn!(
                    %subscription,
                    "a subscriber fell behind the event log's retention; closing the connection so it resubscribes"
                );
                return Ok(true);
            }
        }
        // FramedWrite is a Sink for every serializable item, so flush and close name one.
        stall.guard(SinkExt::<Response>::flush(&mut sink)).await?;
        tokio::select! {
            // First, so a shutdown closing the queue right after it can't lose the notice.
            biased;
            () = update_notice.cancelled(), if initialized && !told_of_update => {}
            reply = queue.recv() => match reply {
                Some(Reply::Notification(_)) if guest.is_some() => {}
                Some(reply) => {
                    initialized |= matches!(reply, Reply::Initialized { .. });
                    stall
                        .guard(send_reply(&mut sink, reply, &mut cursors, &mut resync_notice))
                        .await?;
                }
                None => break,
            },
            changed = appended.changed() => if changed.is_err() {
                break;
            },
        }
    }
    stall.guard(SinkExt::<Response>::close(&mut sink)).await?;
    Ok(false)
}

async fn send_reply<W: AsyncWrite + Unpin>(
    sink: &mut FramedWrite<W, FrameCodec>,
    reply: Reply,
    cursors: &mut Cursors,
    resync_notice: &mut bool,
) -> Result<(), FrameError> {
    match reply {
        Reply::Response(response) => send_response(sink, response).await,
        Reply::Initialized {
            response,
            resync_notice: declared,
        } => {
            *resync_notice = declared;
            send_response(sink, response).await
        }
        Reply::Subscribe { response, cursor } => {
            send_response(sink, response).await?;
            cursors.add(cursor);
            Ok(())
        }
        Reply::Unsubscribe {
            response,
            subscription,
        } => {
            cursors.remove(subscription);
            send_response(sink, response).await
        }
        Reply::Notification(notification) => sink.feed(notification).await,
    }
}

async fn send_response<W: AsyncWrite + Unpin>(
    sink: &mut FramedWrite<W, FrameCodec>,
    response: Response,
) -> Result<(), FrameError> {
    match sink.feed(&response).await {
        Err(FrameError::TooLarge { max_frame_bytes }) => {
            warn!(
                id = ?response.id.as_ref().map(untrusted_id),
                "a response was larger than the frame limit"
            );
            let error = ErrorObject::internal_error(format!(
                "the result is larger than the {max_frame_bytes}-byte frame limit"
            ));
            sink.feed(Response::error(response.id, error)).await
        }
        sent => sent,
    }
}

// An event too large for a frame fails the connection rather than being skipped, so a subscriber
// never goes on with a gap it can't see. Orchestrator fields have size limits, which keep M1's
// events far below the frame limit.
async fn send_event<W: AsyncWrite + Unpin>(
    sink: &mut FramedWrite<W, FrameCodec>,
    event: Delivery,
) -> Result<(), FrameError> {
    let seq = event.entry.seq;
    let sent = sink
        .feed(Notification {
            method: EventsEvent::NAME.to_owned(),
            params: Some(event.params()),
        })
        .await;
    if let Err(FrameError::TooLarge { max_frame_bytes }) = &sent {
        error!(
            seq,
            max_frame_bytes, "an event is larger than the frame limit; closing the connection"
        );
    }
    sent
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::sync::Arc;
    use std::time::Duration;

    use futures_util::StreamExt;
    use jiff::Timestamp;
    use parallax_protocol::framing::FrameCodec;
    use parallax_protocol::jsonrpc::Message;
    use parallax_protocol::{Orchestrator, ParallaxEvent, RunId, ScopeId};
    use serde_json::{Value, json};
    use tokio::io::{AsyncWriteExt, DuplexStream, ReadHalf, WriteHalf};
    use tokio::time::timeout;
    use tokio_util::codec::FramedRead;
    use tokio_util::sync::CancellationToken;

    use super::{Closed, Reason, serve};
    use crate::server::Daemon;

    const PATIENCE: Duration = Duration::from_secs(10);

    type Frames = FramedRead<ReadHalf<DuplexStream>, FrameCodec>;

    fn daemon(dir: &Path, retention: usize) -> Arc<Daemon> {
        Daemon::for_tests(dir, retention, Duration::from_secs(90))
    }

    /// A new project named `name`, on `repo_path`, with nothing else set.
    fn project(name: &str, repo_path: &str) -> Orchestrator {
        Orchestrator {
            id: ScopeId::generate(),
            name: name.to_owned(),
            icon: None,
            repo_path: repo_path.to_owned(),
            branch: None,
            run: None,
            permission: None,
            autonomy: None,
            created_at: Timestamp::now(),
            updated_at: Timestamp::now(),
            base_branch: None,
            integration_branch: None,
            auto_land: false,
            allow_api_keys: None,
            max_children: None,
            checks: None,
            proposed_checks: None,
            computer: None,
        }
    }

    async fn append(daemon: &Daemon, count: usize) {
        for _ in 0..count {
            let project = project("parallax", "/src/parallax");
            daemon
                .store
                .append(
                    Timestamp::now(),
                    None,
                    ParallaxEvent::OrchestratorCreated {
                        orchestrator: project,
                    },
                )
                .await;
        }
    }

    // The pipe holds only 1 KiB each way, so the server's writes back up quickly. The write half
    // is returned so the connection stays open, as a live editor's does.
    async fn connect(daemon: Arc<Daemon>, requests: &[Value]) -> (Frames, WriteHalf<DuplexStream>) {
        let (client, server) = tokio::io::duplex(1024);
        tokio::spawn(serve(
            server,
            daemon,
            CancellationToken::new(),
            CancellationToken::new(),
            false,
            false,
            false,
            Arc::default(),
            false,
            None,
        ));
        let (read, mut write) = tokio::io::split(client);
        for request in requests {
            let mut line = serde_json::to_vec(request).unwrap();
            line.push(b'\n');
            write.write_all(&line).await.unwrap();
        }
        (FramedRead::new(read, FrameCodec::new()), write)
    }

    fn requests_with(after: u64, capabilities: &Value) -> [Value; 3] {
        [
            json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
                "protocol": {"min": 1, "max": 1},
                "client": {"name": "test", "version": "0"},
                "capabilities": capabilities
            }}),
            json!({"jsonrpc": "2.0", "id": 2, "method": "events/subscribe", "params": {"after": after}}),
            json!({"jsonrpc": "2.0", "id": 3, "method": "host/health"}),
        ]
    }

    async fn next(frames: &mut Frames) -> Option<Message> {
        let frame = timeout(PATIENCE, frames.next())
            .await
            .expect("a message or the end")?;
        Some(Message::from_frame(&frame.ok()?).unwrap())
    }

    #[tokio::test]
    async fn a_connection_says_why_it_ended() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = daemon(dir.path(), 5);
        let start = |daemon: &Arc<Daemon>| {
            let (client, server) = tokio::io::duplex(1024);
            let (stop, closing) = (CancellationToken::new(), CancellationToken::new());
            let serve = tokio::spawn(serve(
                server,
                Arc::clone(daemon),
                stop.clone(),
                closing.clone(),
                false,
                false,
                false,
                Arc::default(),
                false,
                None,
            ));
            (client, stop, closing, serve)
        };
        let ended = async |serve: tokio::task::JoinHandle<Closed>| {
            timeout(PATIENCE, serve).await.unwrap().unwrap().reason
        };

        let (client, _stop, _closing, serve) = start(&daemon);
        drop(client);
        assert_eq!(ended(serve).await, Reason::ClientClosed);

        let (_client, stop, _closing, serve) = start(&daemon);
        stop.cancel();
        assert_eq!(ended(serve).await, Reason::Shutdown);

        let (_client, _stop, closing, serve) = start(&daemon);
        closing.cancel();
        assert_eq!(ended(serve).await, Reason::HostClosed);

        // An abort during a shutdown is the shutdown.
        let (_client, stop, closing, serve) = start(&daemon);
        closing.cancel();
        stop.cancel();
        assert_eq!(ended(serve).await, Reason::Shutdown);
    }

    /// The next frame's request id, method, and subscription, whichever it has.
    async fn summary(frames: &mut Frames) -> (Option<Value>, Option<String>, Value) {
        match next(frames).await.expect("a message") {
            Message::Response(r) => {
                let id = r.id.map(|id| serde_json::to_value(id).unwrap());
                let subscription = r.result.map_or(Value::Null, |v| v["subscription"].clone());
                (id, None, subscription)
            }
            Message::Notification(n) => {
                let subscription = n.params.map_or(Value::Null, |p| p["subscription"].clone());
                (None, Some(n.method), subscription)
            }
            request @ Message::Request(_) => panic!("unexpected {request:?}"),
        }
    }

    // The apps send their subscriptions right behind `initialize` (PLX-1480).
    #[tokio::test]
    async fn a_subscription_sent_behind_initialize_is_answered_after_it_then_replays() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = daemon(dir.path(), 5);
        append(&daemon, 1).await;
        let (mut frames, _write) = connect(daemon, &requests_with(0, &json!({}))[..2]).await;
        assert_eq!(summary(&mut frames).await.0, Some(json!(1)));
        let (id, _, subscription) = summary(&mut frames).await;
        assert_eq!(id, Some(json!(2)));
        assert!(subscription.is_string());
        let event = summary(&mut frames).await;
        assert_eq!(
            (event.1.as_deref(), event.2),
            (Some("events/event"), subscription)
        );
    }

    #[tokio::test]
    async fn a_subscription_behind_a_failed_initialize_fails_and_makes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = daemon(dir.path(), 5);
        append(&daemon, 1).await;
        let [mut initialize, subscribe, mut health] = requests_with(0, &json!({}));
        let mut incompatible = initialize.clone();
        incompatible["params"]["protocol"] = json!({"min": 99, "max": 99});
        initialize["id"] = json!(3);
        health["id"] = json!(4);
        let mut again = subscribe.clone();
        again["id"] = json!(5);
        let requests = [incompatible, subscribe, initialize, health, again];
        let (mut frames, _write) = connect(daemon, &requests).await;
        for id in 1..=2 {
            let Some(Message::Response(refused)) = next(&mut frames).await else {
                panic!("expected an answer");
            };
            assert_eq!(refused.id, Some(id.into()));
            assert!(refused.result.is_err());
        }
        // Only the subscription made after a good `initialize` replays the log's event.
        let mut seen = Vec::new();
        let mut made = Value::Null;
        loop {
            let (id, method, subscription) = summary(&mut frames).await;
            if id == Some(json!(5)) {
                made = subscription;
            } else if method.is_some() {
                assert_eq!(
                    subscription, made,
                    "an event for a subscription that failed"
                );
                break;
            }
            seen.push(id.and_then(|id| id.as_u64()));
        }
        // `health` and the new subscription run concurrently, so either may answer first.
        seen.sort_unstable();
        assert_eq!(seen, [Some(3), Some(4), Some(5)]);
        assert!(
            timeout(Duration::from_millis(300), frames.next())
                .await
                .is_err()
        );
    }

    /// What a connection's writer sends for a subscription to every event, after `initialize` and
    /// a terminal's output, with an update announced, on a guest connection of `guest` or not:
    /// each frame.
    async fn written(guest: Option<RunId>, log: &Arc<crate::event_log::EventLog>) -> Vec<Value> {
        use parallax_protocol::SubscriptionId;
        use parallax_protocol::jsonrpc::{Notification, RequestId, Response};
        use tokio_util::codec::FramedWrite;

        use crate::methods::{Cursor, Reply};

        let (client, server) = tokio::io::duplex(64 * 1024);
        let (replies, queue) = tokio::sync::mpsc::channel(8);
        let updating = CancellationToken::new();
        updating.cancel();
        let response = |id: i64| Response::success(RequestId::from(id), json!({}));
        let terminal = || Notification {
            method: "terminal/output".to_owned(),
            params: Some(json!({ "threadId": "t", "terminalId": "t", "data": "secret" })),
        };
        let cursor = Cursor {
            subscription: SubscriptionId::generate(),
            project: None,
            all: true,
            after: 0,
            run: None,
            shell: false,
            legacy: false,
        };
        for reply in [
            Reply::Initialized {
                response: response(1),
                resync_notice: false,
            },
            Reply::Notification(terminal()),
            Reply::Subscribe {
                response: response(2),
                cursor,
            },
        ] {
            replies.send(reply).await.unwrap();
        }
        let stall = super::Stall {
            timeout: PATIENCE,
            stopping: CancellationToken::new(),
        };
        let sink = FramedWrite::new(server, FrameCodec::new());
        let closing = CancellationToken::new();
        let writer = super::run_writer(
            sink,
            queue,
            Arc::clone(log),
            updating,
            closing.clone(),
            stall,
            guest,
        );
        tokio::spawn(writer);
        // Another while the writer waits, which it takes on its other path.
        tokio::time::sleep(Duration::from_millis(100)).await;
        replies.send(Reply::Notification(terminal())).await.unwrap();
        let mut frames = FramedRead::new(client, FrameCodec::new());
        let mut seen = Vec::new();
        while let Ok(Some(Ok(frame))) = timeout(Duration::from_millis(300), frames.next()).await {
            seen.push(serde_json::from_slice(&frame).unwrap());
        }
        closing.cancel();
        drop(replies);
        seen
    }

    /// Each frame's method, or `response`.
    fn methods(frames: &[Value]) -> Vec<&str> {
        frames
            .iter()
            .map(|frame| frame["method"].as_str().unwrap_or("response"))
            .collect()
    }

    #[tokio::test]
    async fn a_guests_writer_sends_only_its_threads_entries_and_no_other_notification() {
        let log = Arc::new(crate::event_log::EventLog::new(50));
        let (thread, other) = (RunId::generate(), RunId::generate());
        let scope = Some(ScopeId::generate());
        let output = |run_id, text: &str| ParallaxEvent::AgentOutput {
            run_id,
            items: vec![parallax_protocol::AgentOutputItem::Text {
                message_id: None,
                text: text.to_owned(),
            }],
            compacted: None,
        };
        let host_wide = ParallaxEvent::OrchestratorCreated {
            orchestrator: project("parallax", "/src/parallax"),
        };
        for (scope, event) in [
            (scope, output(other, "another thread's")),
            (None, host_wide),
            // The owner's own, even about the guest's thread (PLX-1626).
            (
                None,
                ParallaxEvent::GuestChanged {
                    run_id: thread,
                    suggested: true,
                },
            ),
            (scope, ParallaxEvent::AgentWakeupsPaused { run_id: thread }),
            (scope, output(thread, "mine")),
        ] {
            log.append_in_memory(Timestamp::now(), scope, event);
        }
        let sent = written(Some(thread), &log).await;
        assert_eq!(
            methods(&sent),
            ["response", "response", "guest/event"],
            "another thread's event, a host-wide one, its own link's changes, an unlisted kind, a \
             terminal's output, and host/updating never reach a guest"
        );
        assert_eq!(
            sent[2]["params"]["entry"]["items"],
            json!([{ "kind": "text", "text": "mine" }])
        );
        // Any other connection gets them all.
        let all = written(None, &log).await;
        let methods = methods(&all);
        let terminal = methods.iter().filter(|m| **m == "terminal/output");
        assert_eq!(terminal.count(), 2, "{methods:?}");
        assert!(methods.contains(&"host/updating"), "{methods:?}");
        assert_eq!(methods.iter().filter(|m| **m == "events/event").count(), 5);
        assert!(
            all.iter()
                .any(|frame| frame["params"]["event"]["kind"] == "guest.changed")
        );
    }

    #[tokio::test]
    async fn a_guests_live_events_carry_no_private_field() {
        use crate::server::remote::guest::fixtures::{SECRET, SHOWN, events, private_in};

        let log = Arc::new(crate::event_log::EventLog::new(50));
        let (thread, other) = (RunId::generate(), RunId::generate());
        let scope = Some(ScopeId::generate());
        for event in events(thread, other) {
            log.append_in_memory(Timestamp::now(), scope, event);
        }
        let sent = serde_json::to_string(&written(Some(thread), &log).await).unwrap();
        assert_eq!(private_in(&sent, other), Vec::<String>::new(), "{sent}");
        for text in SHOWN {
            assert!(sent.contains(text), "{text} in {sent}");
        }
        let all = serde_json::to_string(&written(None, &log).await).unwrap();
        assert!(all.contains(SECRET), "the events had them");
    }

    #[tokio::test]
    async fn a_lagging_subscriber_with_resync_notice_gets_events_resync_and_keeps_its_connection() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = daemon(dir.path(), 5);
        let capabilities = json!({"resyncNotice": {}});
        let (mut frames, mut write) =
            connect(Arc::clone(&daemon), &requests_with(0, &capabilities)).await;
        let mut subscription = None;
        for _ in 0..3 {
            let Some(Message::Response(response)) = next(&mut frames).await else {
                panic!("expected a response");
            };
            if response.id == Some(2.into()) {
                subscription = Some(response.result.unwrap()["subscription"].clone());
            }
        }
        append(&daemon, 1_000).await;

        let resync = loop {
            match next(&mut frames).await.expect("the connection stays open") {
                Message::Notification(n) if n.method == "events/resync" => break n,
                Message::Notification(n) => assert_eq!(n.method, "events/event"),
                other => panic!("unexpected {other:?}"),
            }
        };
        assert_eq!(
            resync.params.unwrap()["subscription"],
            subscription.unwrap()
        );

        // The connection still answers, and the ended subscription sends nothing more.
        write
            .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"host/health\"}\n")
            .await
            .unwrap();
        let Some(Message::Response(health)) = next(&mut frames).await else {
            panic!("expected the health answer");
        };
        assert_eq!(health.id, Some(4.into()));
        assert!(health.result.is_ok());
    }
}
