//! plxd's client of a plxd (0007): `plxd mcp`'s calls to its own plxd, and, over Parallax Connect,
//! another computer's (0056, 0057).
//!
//! Every call goes through one [`Plxd`], which keeps one connection and sends concurrent calls on
//! it, matched by id (PLX-488). How it opens a connection is its connector: [`Plxd::local`] for
//! the local socket, [`Plxd::tailnet`] for a tailnet device's TCP port, [`Plxd::relay`] for another
//! of the user's computers through the relay (0101). When plxd restarts or the connection drops, the next call opens a new one through the connector and reads plxd's
//! capabilities again. A call already sent fails with its connection, except `thread_wait`, which
//! keeps trying until its deadline. A call the MCP client cancels with `notifications/cancelled`
//! stops, gets no answer, and cancels its plxd request with `$/cancelRequest` (PLX-524). It never
//! starts plxd.
//!
//! A client stops using a connection it hasn't written to for 75 s, so `plxd mcp` needs no
//! heartbeat to stay under plxd's idle timeout. A connection to another computer can sit silent
//! while it waits for events, so [`Plxd::notify`] gives it a channel for `events/event`
//! notifications, and a connection with an `events/subscribe` on it is never dropped for idling.
//! A tailnet client sends `host/health` every 30 s on it to keep plxd from closing it, and closes
//! it when plxd stops answering. [`Peers`] keeps one client per device. [`Plxd::receive_bundle`]
//! and [`Plxd::send_bundle`] move a run's commits to and from a device as git bundles.
//!
//! [`Plxd::relay`] needs no account token (0101). It dials only a computer in this host's own
//! `approved_hosts`, proves itself to the relay with its host key, and runs TLS pinned to the
//! computer's relay id before anything else goes out, so the relay carries only ciphertext. It gets
//! a session with `POST /api/auth/peer`, kept in memory, and speaks 0007 over `/ws`, one message
//! per frame, which [`crate::remote::bridge`] joins to the lines this client reads and writes.
//! [`RelayPeers`] keeps one client per computer. [`Plxd::on_computer`] gives `plxd mcp` a client
//! whose calls go through its own plxd's `peer/call` to that computer.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant, SystemTime};

use futures_util::future::BoxFuture;
use futures_util::{SinkExt, StreamExt};
use parallax_protocol::framing::FrameCodec;
use parallax_protocol::jsonrpc::{
    CancelRequestParams, ErrorObject, Message, Notification, Request, RequestId, Response,
};
use parallax_protocol::methods::{
    BundleApply, BundleBegin, BundleDrop, BundlePrepare, BundleRead, BundleWrite, CancelRequest,
    EventsEvent, EventsSubscribe, HostHealth, Initialize, NotificationMethod, PeerCall,
    RequestMethod,
};
use parallax_protocol::{
    BundleApplyParams, BundleBeginParams, BundleDropParams, BundlePrepareParams, BundleReadParams,
    BundleWriteParams, ClientInfo, EventsEventParams, HostHealthParams, InitializeParams,
    InitializeResult, ProtocolRange, RelayHost, RelayHostsResult, RunId,
};
use serde::Serialize;
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite, DuplexStream, ReadHalf, WriteHalf};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};
use tokio_util::codec::{FramedRead, FramedWrite};
use tracing::debug;

use crate::images;
use crate::methods::host::CHUNK_BYTES;
use crate::relay::PeerError;
use crate::remote::{self, PeerRefusal};
use crate::server::Daemon;
use crate::tailnet::Tailnet;
use crate::transport;

/// How long a tailnet device's port has to accept a connection.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// How long plxd has to answer `initialize`. A plxd that accepts a connection and never answers
/// would otherwise hold up every call, which waits on the connection being opened.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// A byte stream to a plxd: the local socket, or a TCP connection.
trait Io: AsyncRead + AsyncWrite + Send + Unpin {}

impl<T: AsyncRead + AsyncWrite + Send + Unpin> Io for T {}

type Stream = Box<dyn Io>;

/// Opens a connection to the plxd a [`Plxd`] calls, each time it needs one, and says who the
/// client is. `Err` says why it couldn't, in words the model can read.
type Connector =
    Arc<dyn Fn() -> BoxFuture<'static, Result<(Stream, ClientInfo), String>> + Send + Sync>;

/// Where a [`Plxd`]'s `events/event` notifications go, from [`Plxd::notify`].
type Notify = Arc<Mutex<Option<mpsc::UnboundedSender<Incoming>>>>;

/// The longest a [`Plxd`] keeps using a connection it hasn't written to: under plxd's 90 s idle
/// timeout, so plxd never closes a connection just as a call is sent on it, and over the 60 s an
/// `agent/wait` takes, so a waiting `thread_wait` keeps its connection.
const IDLE: Duration = Duration::from_secs(75);

/// How often a tailnet client sends `host/health` on a subscribed connection: three times within
/// plxd's idle timeout.
const HEARTBEAT: Duration = Duration::from_secs(30);

/// What a [`Plxd`] hands its [`Plxd::notify`] channel.
#[derive(Debug)]
pub enum Incoming {
    /// An `events/event` notification.
    Event(Box<EventsEventParams>),
    /// A connection opened after an earlier one was lost. The old connection's subscriptions
    /// ended with it, so the caller subscribes again.
    ///
    /// Only the next call opens a connection, so nothing signals a drop before then: a caller
    /// that waits on the channel makes a periodic call, such as `host/health`.
    // PR 5, the watcher, settles three things this client leaves open: the drop signal above, a
    // live subscribed connection is not checked against the device filter again until it drops,
    // and only subscribed connections get a heartbeat.
    Reconnected,
}

/// When a [`Plxd`] drops a silent connection and when it sends `host/health`.
#[derive(Clone, Copy)]
struct Timing {
    idle: Duration,
    /// `None` for a client that sends no heartbeat.
    heartbeat: Option<Duration>,
}

/// A client of one plxd, shared by every call: one connection, opened by the first call, and
/// again by the next call after it closes. Calls on it run concurrently, matched to
/// their answers by id. Past plxd's limit of requests in flight on one connection, plxd stops
/// reading, and later calls wait.
#[derive(Clone)]
pub struct Plxd {
    connector: Connector,
    connection: Arc<tokio::sync::Mutex<Option<Arc<Connection>>>>,
    next_id: Arc<AtomicI64>,
    timing: Timing,
    notify: Notify,
    /// A connection has opened, so the next one is a reconnect.
    opened: Arc<AtomicBool>,
    /// The computer `peer/call` forwards every call to, set by [`Plxd::on_computer`].
    computer: Option<String>,
}

/// One `initialize`d connection to plxd. Its reader task hands each answer to its caller.
struct Connection {
    writer: tokio::sync::Mutex<FramedWrite<WriteHalf<Stream>, FrameCodec>>,
    state: Arc<Mutex<State>>,
    reader: tokio::task::AbortHandle,
    /// plxd has `agent/wait` (`agentWait`, PLX-451).
    agent_wait: bool,
    /// plxd has `memory/syncList` and `memory/syncRead` (`youSync`, 0082).
    you_sync: bool,
    /// An `events/subscribe` was answered on it. A subscribed connection is never idle.
    subscribed: AtomicBool,
    idle: Duration,
}

struct State {
    /// Each request's caller, by id, until its answer arrives. `None` once the connection is lost.
    waiting: Option<HashMap<RequestId, oneshot::Sender<Response>>>,
    /// When a request was last written.
    written: Instant,
}

/// Errors from plxd are its message: the model reads them, and nothing matches on them.
impl Plxd {
    /// A client of the plxd that `connector` reaches, and the [`ClientInfo`] it names itself with.
    /// It connects on its first call.
    #[must_use]
    pub fn new<F, Fut, S>(connector: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<(S, ClientInfo), String>> + Send + 'static,
        S: AsyncRead + AsyncWrite + Send + Unpin + 'static,
    {
        Self {
            connector: Arc::new(move || {
                let opening = connector();
                Box::pin(async move {
                    let (stream, client) = opening.await?;
                    Ok((Box::new(stream) as Stream, client))
                })
            }),
            connection: Arc::default(),
            next_id: Arc::default(),
            timing: Timing {
                idle: IDLE,
                heartbeat: None,
            },
            notify: Arc::default(),
            opened: Arc::default(),
            computer: None,
        }
    }

    /// A client of the plxd at `socket`.
    #[must_use]
    pub fn local(socket: PathBuf) -> Self {
        Self::new(move || {
            let socket = socket.clone();
            async move {
                let stream = transport::connect(&socket).await.map_err(|error| {
                    format!("could not reach plxd at {}: {error}", socket.display())
                })?;
                let client = ClientInfo {
                    name: "plxd mcp".to_owned(),
                    version: crate::version().to_owned(),
                    machine_id: None,
                };
                Ok((stream, client))
            }
        })
    }

    /// A client of the plxd on the tailnet device with node ID `node`, on its Tailscale IPv4 at
    /// `port` (0056). Each connection looks the device up in `tailnet` again, so a changed
    /// address is followed, and refuses a node that isn't one of this node's own devices. The
    /// device decides whether to serve this node. Prefer [`Peers::client`], so a device has one.
    #[must_use]
    pub fn tailnet(tailnet: Arc<dyn Tailnet>, node: String, port: u16) -> Self {
        let mut client = Self::new(move || {
            let tailnet = Arc::clone(&tailnet);
            let node = node.clone();
            async move { dial(&*tailnet, &node, port).await }
        });
        client.timing.heartbeat = Some(HEARTBEAT);
        client
    }

    /// A client of the computer with relay id `host_id`, through the relay, with no account token:
    /// see the module documentation. Prefer [`RelayPeers::client`], so a computer has one.
    pub(crate) fn relay(daemon: Weak<Daemon>, host_id: String, link: Arc<RelayLink>) -> Self {
        Self::new(move || {
            let (daemon, host_id, link) = (daemon.clone(), host_id.clone(), Arc::clone(&link));
            async move {
                let daemon = daemon.upgrade().ok_or("plxd is stopping")?;
                dial_relay(&daemon, &host_id, &link).await
            }
        })
    }

    /// This client, with every call sent to the computer `computer` (its relay id or name) through
    /// this plxd's `peer/call` (0101). It shares this client's connection.
    #[must_use]
    pub fn on_computer(&self, computer: &str) -> Self {
        let mut client = self.clone();
        client.computer = Some(computer.to_owned());
        client
    }

    /// This client with other timing, so a test needn't wait out [`IDLE`] and [`HEARTBEAT`].
    #[must_use]
    pub fn with_timing(mut self, idle: Duration, heartbeat: Option<Duration>) -> Self {
        self.timing = Timing { idle, heartbeat };
        self
    }

    /// Sends every `events/event` notification on any connection of this client to `sender`,
    /// replacing an earlier channel, and [`Incoming::Reconnected`] when a connection replaces a
    /// lost one. The caller subscribes first, after the first call, and again on each
    /// [`Incoming::Reconnected`].
    // ponytail: unbounded, because the reader task can't wait on the caller; bound it and close
    // the connection past a backlog if a caller ever falls behind.
    pub fn notify(&self, sender: mpsc::UnboundedSender<Incoming>) {
        *lock(&self.notify) = Some(sender);
    }

    /// Whether plxd has `agent/wait`, as it said when the connection opened.
    pub(crate) async fn agent_wait(&self) -> Result<bool, String> {
        Ok(self.connect().await?.agent_wait)
    }

    /// Whether plxd syncs You memory (`youSync`, 0082), as it said when the connection opened.
    pub(crate) async fn you_sync(&self) -> Result<bool, String> {
        Ok(self.connect().await?.you_sync)
    }

    /// Sends one request.
    ///
    /// # Errors
    ///
    /// plxd's error message, or why the connection failed.
    pub async fn call<M: RequestMethod>(&self, params: M::Params) -> Result<M::Result, String> {
        self.request::<M>(params)
            .await?
            .map_err(|error| error.message)
    }

    /// Sends one request: plxd's answer, or `Err` when the connection fails first. A request
    /// that couldn't be written is sent once more, on a new connection; one that was written
    /// fails with its connection. Dropped while plxd is answering, it cancels the request with
    /// `$/cancelRequest` (PLX-524).
    pub(crate) async fn request<M: RequestMethod>(
        &self,
        params: M::Params,
    ) -> Result<Result<M::Result, ErrorObject>, String> {
        let params = crate::commands::with_command_id(M::NAME, params);
        let response = match &self.computer {
            Some(computer) => {
                let forwarded = serde_json::json!({
                    "computer": computer,
                    "method": M::NAME,
                    "params": params,
                });
                self.send_request(PeerCall::NAME, forwarded).await?
            }
            None => self.send_request(M::NAME, params).await?,
        };
        Ok(response.into_result())
    }

    /// Sends `method` with `params` as they stand: the answer's value, or `Err` when the
    /// connection fails first. As [`Plxd::request`] for a method only known by name, as `peer/call`
    /// forwards it.
    pub(crate) async fn forward(
        &self,
        method: &str,
        params: Value,
    ) -> Result<Result<Value, ErrorObject>, String> {
        Ok(self.send_request(method, params).await?.into_result())
    }

    /// Closes the connection, if one is open, so the next call opens a new one: for a connection
    /// that stopped answering without closing.
    pub(crate) async fn reset(&self) {
        if let Some(connection) = self.connection.lock().await.take() {
            connection.close();
        }
    }

    /// See [`Plxd::request`].
    async fn send_request(&self, method: &str, params: Value) -> Result<Response, String> {
        let request = Request {
            id: next_request_id(&self.next_id),
            method: method.to_owned(),
            params: Some(params),
        };
        let mut retried = false;
        loop {
            let connection = self.connect().await?;
            match connection.send(&request).await {
                Ok(answer) => {
                    let mut in_flight =
                        InFlight(Some((Arc::clone(&connection), request.id.clone())));
                    let answered = answer.await;
                    in_flight.0 = None;
                    let response = answered.map_err(|_| lost(&"plxd closed it"))?;
                    if method == EventsSubscribe::NAME && response.result.is_ok() {
                        connection.subscribed.store(true, Ordering::Relaxed);
                    }
                    return Ok(response);
                }
                Err(error) if retried => return Err(lost(&error)),
                Err(_) => {
                    connection.close();
                    retried = true;
                }
            }
        }
    }

    /// The open connection, or a new one when it closed or has been idle. A connection that
    /// can't be opened, such as to a device that is no longer one of this node's own, leaves
    /// no connection behind.
    async fn connect(&self) -> Result<Arc<Connection>, String> {
        let mut current = self.connection.lock().await;
        if let Some(connection) = current.as_ref()
            && connection.usable()
        {
            return Ok(Arc::clone(connection));
        }
        let connection =
            match Connection::open(&self.connector, &self.notify, self.timing.idle).await {
                Ok(connection) => Arc::new(connection),
                Err(error) => {
                    *current = None;
                    return Err(error);
                }
            };
        *current = Some(Arc::clone(&connection));
        if let Some(period) = self.timing.heartbeat {
            tokio::spawn(heartbeat(
                Arc::downgrade(&connection),
                Arc::clone(&self.next_id),
                period,
            ));
        }
        if self.opened.swap(true, Ordering::Relaxed)
            && let Some(sender) = lock(&self.notify).as_ref()
        {
            let _ = sender.send(Incoming::Reconnected);
        }
        Ok(connection)
    }

    /// Reads run `run`'s branch from this plxd into a bundle file at `path`, leaving out the
    /// history of `exclude`'s commits (0057): `bundle/prepare`, then `bundle/read` 1 MiB at a
    /// time, then `bundle/drop`, and the file's SHA-256 checked. Returns the tip the bundle holds,
    /// or `None` when `exclude` already has the branch's tip and nothing was written. A bundle
    /// over `max_bytes`, this plxd's own cap, is refused before any of it is read.
    ///
    /// # Errors
    ///
    /// plxd's error message, such as for a bundle over its cap, a bundle over `max_bytes`, why
    /// the connection failed, or a bundle whose bytes don't match its SHA-256.
    pub async fn receive_bundle(
        &self,
        run: RunId,
        exclude: Vec<String>,
        path: &Path,
        max_bytes: u64,
    ) -> Result<Option<String>, String> {
        let prepared = self
            .call::<BundlePrepare>(BundlePrepareParams { run, exclude })
            .await?;
        let Some(bundle) = prepared.bundle else {
            return Ok(None);
        };
        let read = async {
            if bundle.size > max_bytes {
                return Err(crate::methods::bundle::too_large(bundle.size, max_bytes));
            }
            let mut bytes = Vec::new();
            while (bytes.len() as u64) < bundle.size {
                let offset = bytes.len() as u64;
                let length = CHUNK_BYTES.min(bundle.size - offset);
                let chunk = self
                    .call::<BundleRead>(BundleReadParams {
                        id: bundle.id,
                        offset,
                        length,
                    })
                    .await?;
                let chunk = images::decode(&chunk.data)
                    .ok_or_else(|| "plxd sent a chunk that isn't base64".to_owned())?;
                if chunk.is_empty() || chunk.len() as u64 > length {
                    return Err(format!(
                        "plxd sent {} bytes at {offset} of the bundle's {}, where {length} were asked for",
                        chunk.len(),
                        bundle.size
                    ));
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(bytes)
        }
        .await;
        let _ = self
            .call::<BundleDrop>(BundleDropParams { id: bundle.id })
            .await;
        let bytes = read?;
        if bytes.len() as u64 != bundle.size || crate::sha256_hex(&bytes) != bundle.sha256 {
            return Err(
                "the bundle doesn't match its SHA-256, so it changed on the way".to_owned(),
            );
        }
        tokio::fs::write(path, &bytes)
            .await
            .map_err(|error| format!("could not save the bundle: {error}"))?;
        Ok(Some(prepared.tip))
    }

    /// Sends the bundle file at `path` to this plxd, for run `run`'s repository (0057):
    /// `bundle/begin` with its size and SHA-256, `bundle/write` 1 MiB at a time, then
    /// `bundle/apply`, which points `refs/parallax-sync/<run id>` there at `tip`.
    ///
    /// # Errors
    ///
    /// plxd's error message, such as for a bundle over 64 MiB, one whose SHA-256 doesn't match,
    /// or one the repository lacks commits for, why the connection failed, or why `path` couldn't
    /// be read.
    pub async fn send_bundle(&self, run: RunId, path: &Path, tip: &str) -> Result<(), String> {
        let bytes = tokio::fs::read(path)
            .await
            .map_err(|error| format!("could not read the bundle: {error}"))?;
        let id = self
            .call::<BundleBegin>(BundleBeginParams {
                run: Some(run),
                size: bytes.len() as u64,
                sha256: crate::sha256_hex(&bytes),
            })
            .await?
            .id;
        let mut offset = 0;
        for chunk in bytes.chunks(usize::try_from(CHUNK_BYTES).unwrap_or(usize::MAX)) {
            let params = BundleWriteParams {
                id,
                offset,
                data: images::encode(chunk),
            };
            if let Err(error) = self.call::<BundleWrite>(params).await {
                let _ = self.call::<BundleDrop>(BundleDropParams { id }).await;
                return Err(error);
            }
            offset += chunk.len() as u64;
        }
        let tip = tip.to_owned();
        self.call::<BundleApply>(BundleApplyParams { id, tip })
            .await
            .map(drop)
    }
}

impl Connection {
    async fn open(connector: &Connector, notify: &Notify, idle: Duration) -> Result<Self, String> {
        let (stream, client) = connector().await?;
        let (read, write) = tokio::io::split(stream);
        let state = Arc::new(Mutex::new(State {
            waiting: Some(HashMap::new()),
            written: Instant::now(),
        }));
        let reader = tokio::spawn(answer_callers(
            FramedRead::new(read, FrameCodec::new()),
            Arc::clone(&state),
            Arc::clone(notify),
        ));
        let mut connection = Self {
            writer: tokio::sync::Mutex::new(FramedWrite::new(write, FrameCodec::new())),
            state,
            reader: reader.abort_handle(),
            agent_wait: false,
            you_sync: false,
            subscribed: AtomicBool::new(false),
            idle,
        };
        let request = Request::new::<Initialize>(
            0,
            InitializeParams {
                protocol: ProtocolRange::SUPPORTED,
                client,
                capabilities: parallax_protocol::legacy::client_capabilities(),
            },
        );
        let handshake = async {
            let answer = connection
                .send(&request)
                .await
                .map_err(|error| lost(&error))?;
            answer.await.map_err(|_| lost(&"plxd closed it"))
        };
        let initialized: InitializeResult = tokio::time::timeout(HANDSHAKE_TIMEOUT, handshake)
            .await
            .map_err(|_| format!("plxd didn't answer within {HANDSHAKE_TIMEOUT:?}"))??
            .into_result()
            .map_err(|error| error.message)?;
        connection.agent_wait = initialized.capabilities.0.contains_key("agentWait");
        connection.you_sync = initialized.capabilities.0.contains_key("youSync");
        Ok(connection)
    }

    /// Writes `request`: a receiver for its answer, or `Err` when it wasn't written.
    async fn send<P: Serialize>(
        &self,
        request: &Request<P>,
    ) -> Result<oneshot::Receiver<Response>, String> {
        let (answer, answered) = oneshot::channel();
        lock(&self.state)
            .waiting
            .as_mut()
            .ok_or("plxd closed it")?
            .insert(request.id.clone(), answer);
        let sent = self.writer.lock().await.send(request).await;
        let mut state = lock(&self.state);
        if let Err(error) = sent {
            if let Some(waiting) = state.waiting.as_mut() {
                waiting.remove(&request.id);
            }
            return Err(error.to_string());
        }
        state.written = Instant::now();
        Ok(answered)
    }

    fn usable(&self) -> bool {
        let state = lock(&self.state);
        state.waiting.is_some()
            && (self.subscribed.load(Ordering::Relaxed) || state.written.elapsed() < self.idle)
    }

    /// Fails every call waiting on this connection, keeps more from using it, and stops reading,
    /// so nothing from it reaches the notification channel after its replacement's
    /// [`Incoming::Reconnected`].
    fn close(&self) {
        lock(&self.state).waiting = None;
        self.reader.abort();
    }
}

/// A request written on a connection, until its answer arrives. Dropped before then, because its
/// tool call was cancelled, it sends plxd `$/cancelRequest`. plxd still answers it, and
/// [`answer_callers`] drops that answer.
struct InFlight(Option<(Arc<Connection>, RequestId)>);

impl Drop for InFlight {
    fn drop(&mut self) {
        let Some((connection, id)) = self.0.take() else {
            return;
        };
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        runtime.spawn(async move {
            let cancel = Notification::new::<CancelRequest>(CancelRequestParams { id });
            let _ = connection.writer.lock().await.send(&cancel).await;
        });
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.reader.abort();
    }
}

/// Reads `frames` until the connection ends, giving each answer to its caller and each
/// `events/event` to `notify`'s channel, then fails the calls still waiting.
async fn answer_callers(
    mut frames: FramedRead<ReadHalf<Stream>, FrameCodec>,
    state: Arc<Mutex<State>>,
    notify: Notify,
) {
    while let Some(Ok(frame)) = frames.next().await {
        match Message::from_frame(&frame) {
            Ok(Message::Response(response)) => {
                let caller = response
                    .id
                    .as_ref()
                    .and_then(|id| lock(&state).waiting.as_mut()?.remove(id));
                if let Some(caller) = caller {
                    let _ = caller.send(response);
                }
            }
            Ok(Message::Notification(notification)) if notification.method == EventsEvent::NAME => {
                if let Ok(event) = notification.params()
                    && let Some(sender) = lock(&notify).as_ref()
                {
                    let _ = sender.send(Incoming::Event(Box::new(event)));
                }
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }
    lock(&state).waiting = None;
}

/// Sends `host/health` on `connection` every `period` while it is subscribed, so plxd's idle
/// timeout doesn't close a connection that only listens. Closes the connection when plxd doesn't
/// answer within `period`, and ends with it.
async fn heartbeat(connection: Weak<Connection>, next_id: Arc<AtomicI64>, period: Duration) {
    loop {
        tokio::time::sleep(period).await;
        let Some(connection) = connection.upgrade() else {
            return;
        };
        if lock(&connection.state).waiting.is_none() {
            return;
        }
        if !connection.subscribed.load(Ordering::Relaxed) {
            continue;
        }
        let request = Request::new::<HostHealth>(next_request_id(&next_id), HostHealthParams {});
        let Ok(answer) = connection.send(&request).await else {
            connection.close();
            return;
        };
        let answered = tokio::time::timeout(period, answer).await;
        if !matches!(answered, Ok(Ok(_))) {
            connection.close();
            return;
        }
    }
}

/// The next id from a client's counter. `initialize` is 0, so ids start at 1.
fn next_request_id(next_id: &AtomicI64) -> RequestId {
    RequestId::Number(next_id.fetch_add(1, Ordering::Relaxed) + 1)
}

fn lost(error: &dyn std::fmt::Display) -> String {
    format!("the connection to plxd failed: {error}")
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A TCP connection to the device `id` on `tailnet`, from its current status. The device has to
/// pass 0056's filter every time: a peer of this node's own user, untagged, while this node is
/// untagged too ([`Status::own_peer`](crate::tailnet::Status::own_peer)). One that was re-tagged
/// or shared out since gets no connection. The client names itself with this node's ID, so the
/// device's log names the peer.
async fn dial(
    tailnet: &dyn Tailnet,
    id: &str,
    port: u16,
) -> Result<(TcpStream, ClientInfo), String> {
    let status = tailnet.status().await.map_err(|error| error.to_string())?;
    let node = status
        .own_peer(id)
        .ok_or_else(|| format!("{id} isn't one of this computer's devices"))?;
    if !node.online {
        return Err(format!("{} is offline", node.host_name));
    }
    let ip = node
        .ipv4()
        .ok_or_else(|| format!("{} has no Tailscale IPv4 address", node.host_name))?;
    let address = SocketAddr::new(ip, port);
    let stream = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(address))
        .await
        .map_err(|_| {
            format!(
                "{} didn't accept a connection at {address} within {CONNECT_TIMEOUT:?}",
                node.host_name
            )
        })?
        .map_err(|error| format!("could not reach {} at {address}: {error}", node.host_name))?;
    let _ = stream.set_nodelay(true);
    let client = ClientInfo {
        name: "plxd".to_owned(),
        version: crate::version().to_owned(),
        machine_id: Some(status.this.id),
    };
    Ok((stream, client))
}

/// The clients of this node's tailnet devices, one per device (0057). 0056 lets a peer address
/// have two pending `whois` checks, so several clients of one device reconnecting at once would
/// be closed.
pub struct Peers {
    tailnet: Arc<dyn Tailnet>,
    port: u16,
    clients: Mutex<HashMap<String, Plxd>>,
}

impl Peers {
    /// Clients of the devices of `tailnet`, each at `port`.
    #[must_use]
    pub fn new(tailnet: Arc<dyn Tailnet>, port: u16) -> Self {
        Self {
            tailnet,
            port,
            clients: Mutex::default(),
        }
    }

    /// The client of the device with node ID `node`: the same one on every call.
    #[must_use]
    pub fn client(&self, node: &str) -> Plxd {
        lock(&self.clients)
            .entry(node.to_owned())
            .or_insert_with(|| Plxd::tailnet(Arc::clone(&self.tailnet), node.to_owned(), self.port))
            .clone()
    }
}

/// What a [`Plxd::relay`] client keeps between connections.
#[derive(Debug, Default)]
pub(crate) struct RelayLink {
    /// The session the computer gave it. Lost with plxd, and asked for again.
    token: Mutex<Option<String>>,
    /// Why the computer won't take this one, set by a refusal that lasts until its user changes
    /// something, and cleared by a connection.
    refused: Mutex<Option<String>>,
    /// When the computer itself last refused this one a session for good, cleared by a connection.
    session_refused: Mutex<Option<Instant>>,
    /// When a dial last went out to it, cleared by a connection. By the wall clock, since an
    /// [`Instant`] stops while this computer sleeps.
    dialed: Mutex<Option<SystemTime>>,
}

impl RelayLink {
    /// Why the computer won't take this one, when it said so for good.
    pub(crate) fn refused(&self) -> Option<String> {
        lock(&self.refused).clone()
    }

    /// Whether the computer refused this one a session for good within the last `wait`, so a
    /// caller that tries on a schedule, such as You memory sync, can wait before dialing again.
    pub(crate) fn session_refused_within(&self, wait: Duration) -> bool {
        lock(&self.session_refused).is_some_and(|at| at.elapsed() < wait)
    }

    /// Whether a dial that went out within the last `wait` hasn't connected, for the same callers.
    pub(crate) fn dial_failed_within(&self, wait: Duration) -> bool {
        lock(&self.dialed).is_some_and(|at| at.elapsed().is_ok_and(|ago| ago < wait))
    }
}

/// How long opening a connection to another computer may take: two relay streams, TLS, and a
/// session.
const RELAY_DIAL_TIMEOUT: Duration = Duration::from_secs(30);

/// A connection to the computer `id` through the relay, as the module documentation says. `Err`
/// names the computer and says why, for the model to read.
async fn dial_relay(
    daemon: &Arc<Daemon>,
    id: &str,
    link: &RelayLink,
) -> Result<(DuplexStream, ClientInfo), String> {
    // The last list will do for a name, so a dial reads one only when there's none yet.
    let name = daemon.relay_peers.name_of(daemon, id, Duration::MAX).await;
    let opened = tokio::time::timeout(RELAY_DIAL_TIMEOUT, open_relay(daemon, id, link))
        .await
        .unwrap_or_else(|_| {
            Err(RelayFailure::Failed(format!(
                "it didn't answer within {RELAY_DIAL_TIMEOUT:?}"
            )))
        });
    match opened {
        Ok(stream) => {
            *lock(&link.refused) = None;
            *lock(&link.session_refused) = None;
            *lock(&link.dialed) = None;
            let client = ClientInfo {
                name: "plxd".to_owned(),
                version: crate::version().to_owned(),
                machine_id: None,
            };
            Ok((stream, client))
        }
        Err(RelayFailure::ForGood(why)) => {
            *lock(&link.refused) = Some(why.clone());
            Err(format!("can't work on {name}: {why}"))
        }
        Err(RelayFailure::Failed(why)) => Err(format!("can't reach {name}: {why}")),
    }
}

/// Why a [`Plxd::relay`] client has no connection.
enum RelayFailure {
    /// It will stay this way until the user changes something.
    ForGood(String),
    Failed(String),
}

impl From<PeerError> for RelayFailure {
    fn from(error: PeerError) -> Self {
        match error {
            PeerError::NotOnAccount => Self::ForGood(error.to_string()),
            other => Self::Failed(other.to_string()),
        }
    }
}

async fn open_relay(
    daemon: &Arc<Daemon>,
    id: &str,
    link: &RelayLink,
) -> Result<DuplexStream, RelayFailure> {
    let failed = |error: &dyn std::fmt::Display| RelayFailure::Failed(error.to_string());
    let approved = crate::server::remote::access::approved_host(daemon, id)
        .await
        .map_err(|error| failed(&error.message))?;
    if !approved {
        return Err(RelayFailure::ForGood(
            "this computer hasn't approved it".to_owned(),
        ));
    }
    if !crate::relay::wanted(daemon).await {
        return Err(RelayFailure::Failed(
            "Reach from anywhere is off on this computer".to_owned(),
        ));
    }
    let key = crate::relay::signer(daemon).await.map_err(|e| failed(&e))?;
    let label = crate::server::remote::host_name(daemon).await;
    // Before the first request, so a dial its caller gave up on counts as failed.
    *lock(&link.dialed) = Some(SystemTime::now());
    // A saved session it no longer takes gets one new try.
    for _ in 0..2 {
        let saved = lock(&link.token).clone();
        let token = if let Some(token) = saved {
            token
        } else {
            let stream: crate::relay::Stream =
                Box::new(crate::relay::peer_stream(daemon, id).await?);
            let token = remote::peer_session(stream, id, &key, &label)
                .await
                .map_err(|refusal| match refusal {
                    PeerRefusal::ForGood(why) => {
                        *lock(&link.session_refused) = Some(Instant::now());
                        RelayFailure::ForGood(why)
                    }
                    PeerRefusal::Failed(error) => failed(&error),
                })?;
            *lock(&link.token) = Some(token.clone());
            token
        };
        let stream: crate::relay::Stream = Box::new(crate::relay::peer_stream(daemon, id).await?);
        match remote::peer_socket(stream, id, &token, &key).await {
            Ok(socket) => {
                let (ours, theirs) = tokio::io::duplex(64 * 1024);
                let (input, output) = tokio::io::split(theirs);
                tokio::spawn(async move {
                    let input = remote::Input::new(input);
                    if let Err(error) = remote::bridge(socket, input, output).await {
                        debug!(%error, "a connection to another computer ended");
                    }
                });
                return Ok(ours);
            }
            Err(remote::Error::Refused) => *lock(&link.token) = None,
            Err(error) => return Err(failed(&error)),
        }
    }
    Err(RelayFailure::Failed(
        "it refused the session it just gave".to_owned(),
    ))
}

/// How old a list of this user's computers from the relay may be for an agent's tools and messages.
pub(crate) const HOSTS_FRESH: Duration = Duration::from_secs(15);

/// The clients of this user's other computers through the relay (0101), one per computer, and the
/// relay's list of them.
#[derive(Default)]
pub(crate) struct RelayPeers {
    clients: Mutex<HashMap<String, (Plxd, Arc<RelayLink>)>>,
    /// The last list and when it came, by the wall clock, which runs on while this computer sleeps.
    hosts: tokio::sync::Mutex<Option<(SystemTime, RelayHostsResult)>>,
    /// Wakes [`crate::linked::run`] when a remote run needs following.
    pub followers: tokio::sync::Notify,
}

impl RelayPeers {
    /// The client of the computer with relay id `id`: the same one on every call.
    pub(crate) fn client(&self, daemon: &Arc<Daemon>, id: &str) -> (Plxd, Arc<RelayLink>) {
        lock(&self.clients)
            .entry(id.to_owned())
            .or_insert_with(|| {
                let link = Arc::new(RelayLink::default());
                let client = Plxd::relay(Arc::downgrade(daemon), id.to_owned(), Arc::clone(&link));
                (client, link)
            })
            .clone()
    }

    /// Drops the client of the computer `id`, which the user removed, and closes its connection,
    /// waiting out a dial under way. Whoever still holds the client can't dial with it, as
    /// `approved_hosts` no longer names the computer.
    pub(crate) fn forget(&self, id: &str) {
        let gone = lock(&self.clients).remove(id);
        if let Some((client, _)) = gone {
            tokio::spawn(async move { client.reset().await });
        }
    }

    /// The relay's list of this user's computers, this one marked, as [`Self::listed`] has it.
    ///
    /// # Errors
    ///
    /// Why the relay wouldn't say.
    pub(crate) async fn hosts(
        &self,
        daemon: &Daemon,
        max_age: Duration,
    ) -> Result<Vec<RelayHost>, PeerError> {
        Ok(self.listed(daemon, max_age).await?.hosts)
    }

    /// The relay's list of this user's computers and of those that left the account: the last one
    /// read while it's at most `max_age` old, else a new one. One dated later than now, after the
    /// clock was set back, counts as old.
    ///
    /// # Errors
    ///
    /// Why the relay wouldn't say.
    pub(crate) async fn listed(
        &self,
        daemon: &Daemon,
        max_age: Duration,
    ) -> Result<RelayHostsResult, PeerError> {
        if !crate::relay::wanted(daemon).await {
            return Err(PeerError::Failed(
                "Reach from anywhere is off on this computer".to_owned(),
            ));
        }
        let mut hosts = self.hosts.lock().await;
        if let Some((at, listed)) = hosts.as_ref()
            && at.elapsed().unwrap_or(Duration::MAX) <= max_age
        {
            return Ok(listed.clone());
        }
        let listed = crate::relay::peer_hosts(daemon).await?;
        *hosts = Some((SystemTime::now(), listed.clone()));
        Ok(listed)
    }

    /// The name of the computer with relay id `id` in a list at most `max_age` old, or the id when
    /// the relay can't say soon.
    pub(crate) async fn name_of(&self, daemon: &Daemon, id: &str, max_age: Duration) -> String {
        let listed = self.hosts(daemon, max_age);
        let listed = tokio::time::timeout(Duration::from_secs(2), listed).await;
        listed
            .ok()
            .and_then(Result::ok)
            .and_then(|hosts| hosts.into_iter().find(|host| host.host_id == id))
            .map_or_else(|| id.to_owned(), |host| host.name)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::{Duration, SystemTime};

    use tokio_util::sync::CancellationToken;

    use crate::server::Daemon;
    use crate::store::store_error;

    /// A list from before this computer slept is read again: its age goes by the wall clock, which
    /// runs on in sleep.
    #[tokio::test]
    async fn a_list_of_computers_ages_by_the_wall_clock() {
        let dir = tempfile::tempdir().unwrap();
        let mut daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        // There's no relay to ask, so a list that has to be read again is an error.
        Arc::get_mut(&mut daemon).unwrap().relay = crate::relay::Relay::new("none".to_owned());
        daemon
            .store
            .run(&CancellationToken::new(), |db| {
                db.set_relay(true).map_err(|e| store_error(&e))
            })
            .await
            .unwrap();
        let peers = &daemon.relay_peers;
        let now = SystemTime::now();
        for (listed, kept) in [
            (now - Duration::from_mins(4), true),
            (now - Duration::from_mins(6), false),
            // The clock was set back since.
            (now + Duration::from_hours(1), false),
        ] {
            *peers.hosts.lock().await = Some((listed, super::RelayHostsResult::default()));
            let read = peers.hosts(&daemon, Duration::from_mins(5)).await;
            assert_eq!(read.is_ok(), kept, "{read:?}");
            // A dial takes a name from any of them.
            assert!(peers.hosts(&daemon, Duration::MAX).await.is_ok());
        }
    }
}
