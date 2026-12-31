//! This host's localhost sites on the user's other devices (PLX-1993, 0117): `port/list` finds the
//! servers running from a thread's folder, and `port/open` connects to a loopback port here and
//! carries its bytes over the connection that asked.
//!
//! - **Who**: only a full-access device. [`read_only`](crate::methods) refuses read-only devices,
//!   guests, and read-only browsers every method and notification here before this module runs.
//! - **Where**: `127.0.0.1`, then `::1`, and nothing else. The client sends only a port, so there's
//!   no address to check and no name to resolve. Ports below [`LOWEST`] are the system's, and
//!   plxd's own listeners ([`OwnListener`]) stay behind their own sign-in.
//! - **How long**: a stream ends when either side closes it, its connection stops, or the host's
//!   `localhostSites` setting goes off ([`Switch`]). Removing a device closes its connections, so
//!   it ends its streams too.
//! - **How much**: each side sends at most [`PORT_WINDOW`] bytes past the other's `port/ack`. So a
//!   client that stops reading one stream leaves the connection's queue free for the others, and
//!   plxd holds at most a window of one stream's upload. Through the relay, all of them together
//!   use at most [`RELAY_DAILY`] a day.

use std::collections::{BTreeMap, HashMap};
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::ops::Deref;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use data_encoding::BASE64;
use listeners::{Listener, Protocol, SocketState};
use parallax_protocol::jsonrpc::{ErrorObject, Notification};
use parallax_protocol::methods::{NotificationMethod, PortAck, PortClose, PortData, PortEnd};
use parallax_protocol::{
    ErrorKind, ListeningPort, PORT_WINDOW, PortAckParams, PortCloseParams, PortDataParams,
    PortEndParams, PortListParams, PortListResult, PortOpenParams, PortOpenResult,
};
use serde_json::Value;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tokio::io::AsyncWriteExt as _;
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::sync::{Notify, mpsc};
use tokio_util::sync::CancellationToken;
use tracing::debug;

use crate::methods::{Context, Reply};

/// The lowest port `port/open` takes: those below are for the system's services.
const LOWEST: u16 = 1024;

/// The most streams a connection has open at once.
const MAX_STREAMS: usize = 256;

/// The most of a site's bytes in one `port/data`, small enough that streams take turns.
const CHUNK: usize = 32 * 1024;

/// How much of a client's upload plxd passes on before it says so. A relay counts every frame as
/// at least 16 KiB, so acknowledging each small request would cost more than the request.
const ACK_EVERY: usize = PORT_WINDOW / 4;

/// How long a loopback connection may take. One is only slow when the server's backlog is full.
const CONNECT: Duration = Duration::from_secs(5);

/// How much of a day's traffic through the relay the streams may use, both ways: half of what the
/// relay gives a computer, since past that it ends chat and approvals too.
const RELAY_DAILY: usize = 1024 * 1024 * 1024;

/// The relay counts every frame as at least this much (`MIN_FRAME_BYTES` in relay/src/stream.ts).
const RELAY_FRAME: usize = 16 * 1024;

/// The ports of plxd's own listeners.
static OWN: Mutex<Vec<u16>> = Mutex::new(Vec::new());

/// A TCP listener of plxd's own, whose port `port/open` refuses for as long as it's held. plxd
/// keeps the list itself, since the system's table of listeners can come back empty.
#[derive(Debug)]
pub(crate) struct OwnListener {
    listener: TcpListener,
    // Dropped after the listener, so the port is on the list until it's closed.
    _port: OwnPort,
}

#[derive(Debug)]
struct OwnPort(u16);

impl OwnListener {
    pub(crate) fn bind(address: SocketAddr) -> io::Result<Self> {
        let socket = if address.is_ipv4() {
            TcpSocket::new_v4()?
        } else {
            TcpSocket::new_v6()?
        };
        // As `TcpListener::bind` does.
        #[cfg(unix)]
        socket.set_reuseaddr(true)?;
        socket.bind(address)?;
        // Held until the port is on the list, so whoever connects to it finds it there.
        let mut own = lock(&OWN);
        let listener = socket.listen(1024)?;
        let port = listener.local_addr()?.port();
        own.push(port);
        Ok(Self {
            listener,
            _port: OwnPort(port),
        })
    }
}

impl Deref for OwnListener {
    type Target = TcpListener;

    fn deref(&self) -> &TcpListener {
        &self.listener
    }
}

impl Drop for OwnPort {
    fn drop(&mut self) {
        let mut own = lock(&OWN);
        if let Some(at) = own.iter().position(|port| *port == self.0) {
            own.swap_remove(at);
        }
    }
}

/// What the streams of every connection through the relay used of [`RELAY_DAILY`], and on which
/// day, which starts at 00:00 UTC as the relay's does.
#[derive(Debug, Default)]
pub(crate) struct RelayDay(Mutex<(u64, usize)>);

impl RelayDay {
    /// Counts a message with `bytes` in it, and says whether the day had room.
    fn spend(&self, day: u64, bytes: usize) -> bool {
        let mut spent = lock(&self.0);
        if spent.0 != day {
            *spent = (day, 0);
        }
        // The rest of the message is under 128 bytes.
        spent.1 += (bytes + 128).next_multiple_of(RELAY_FRAME);
        spent.1 <= RELAY_DAILY
    }

    /// How many of the relay's smallest frames the day's messages came to.
    #[cfg(test)]
    pub(crate) fn frames(&self) -> usize {
        lock(&self.0).1 / RELAY_FRAME
    }
}

fn today() -> u64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    now.map_or(0, |now| now.as_secs() / (24 * 60 * 60))
}

/// The host's `localhostSites` setting: while it's on, a token that ends every stream when it goes
/// off. Off until plxd has read the setting.
#[derive(Debug, Default)]
pub(crate) struct Switch(Mutex<Option<CancellationToken>>);

impl Switch {
    pub(crate) fn set(&self, on: bool) {
        let mut token = lock(&self.0);
        if on {
            token.get_or_insert_default();
        } else if let Some(token) = token.take() {
            token.cancel();
        }
    }

    fn on(&self) -> Option<CancellationToken> {
        lock(&self.0).clone()
    }
}

/// One connection's open streams, by the client's numbers.
#[derive(Debug, Default)]
pub(crate) struct Streams {
    open: Mutex<HashMap<u32, Arc<Stream>>>,
    /// What the day has used, on a connection through the relay.
    relay: Option<Arc<RelayDay>>,
    /// Whether that connection is on a direct path now, whose traffic Connect doesn't carry. It
    /// does carry the UDP relay's (0118).
    direct: Arc<AtomicBool>,
}

/// What a stream's task and its connection's reader share.
#[derive(Debug, Default)]
struct Stream {
    state: Mutex<State>,
    /// Bytes came from the client, or it has no more.
    uploaded: Notify,
    /// The client acknowledged some of the site's bytes.
    acked: Notify,
    /// The client closed it.
    closed: CancellationToken,
}

#[derive(Debug, Default)]
struct State {
    /// The client's bytes that wait to be written to the site.
    upload: Vec<u8>,
    /// How many of the client's bytes it hasn't been told were passed on, `upload` included.
    taken: usize,
    /// The client has no more bytes, or broke the rules, and why.
    ended: Option<Result<(), String>>,
    /// How many of the site's bytes the client hasn't acknowledged.
    unacked: usize,
}

impl Stream {
    /// Takes the client's `bytes`, unless they go past its window.
    fn upload(&self, bytes: Result<Vec<u8>, String>) {
        let mut state = lock(&self.state);
        match bytes {
            Ok(bytes) if state.taken + bytes.len() <= PORT_WINDOW => {
                state.taken += bytes.len();
                state.upload.extend_from_slice(&bytes);
            }
            Ok(_) => state.ended = Some(Err("the client sent more than its window".to_owned())),
            Err(why) => state.ended = Some(Err(why)),
        }
        self.uploaded.notify_one();
    }

    /// The client's next bytes, or `None` once it has no more.
    async fn next_upload(&self) -> io::Result<Option<Vec<u8>>> {
        loop {
            {
                let mut state = lock(&self.state);
                if let Some(Err(why)) = &state.ended {
                    return Err(io::Error::other(why.clone()));
                }
                if !state.upload.is_empty() {
                    return Ok(Some(std::mem::take(&mut state.upload)));
                }
                if state.ended.is_some() {
                    return Ok(None);
                }
            }
            self.uploaded.notified().await;
        }
    }

    /// Waits until the client has room for more of the site's bytes, and says how much.
    async fn room(&self) -> usize {
        loop {
            let room = PORT_WINDOW - lock(&self.state).unacked;
            if room > 0 {
                return room;
            }
            self.acked.notified().await;
        }
    }
}

impl Streams {
    /// For a new connection, which has `relay` when it came through the relay, and `direct` while
    /// it's on a direct path (0091).
    pub(crate) fn new(relay: Option<Arc<RelayDay>>, direct: Arc<AtomicBool>) -> Self {
        Self {
            relay,
            direct,
            ..Self::default()
        }
    }

    /// Counts a message with `bytes` in it, or fails when the day has no room for it. Every
    /// `port/*` message counts, each way, as the relay counts them all.
    fn spend(&self, bytes: usize) -> Result<(), String> {
        match &self.relay {
            Some(relay) if !self.direct.load(Ordering::Relaxed) && !relay.spend(today(), bytes) => {
                Err(
                    "localhost sites used their share of the day's Parallax Connect traffic"
                        .to_owned(),
                )
            }
            _ => Ok(()),
        }
    }

    /// Counts a request and its answer, whatever the answer is.
    fn call(&self) -> Result<(), ErrorObject> {
        self.spend(0)
            .and_then(|()| self.spend(0))
            .map_err(|why| ErrorObject::parallax(ErrorKind::LocalhostSitesLimit, why))
    }

    /// A `port/*` notification from the client, in the order sent. One for a stream that's gone
    /// changes nothing.
    pub(crate) fn receive(&self, notification: &Notification) {
        let data = notification.params.as_ref().and_then(|p| p.get("data"));
        let room = self.spend(data.and_then(Value::as_str).map_or(0, str::len));
        match notification.method.as_str() {
            PortData::NAME => {
                if let Ok(PortDataParams { stream, data }) = notification.params()
                    && let Some(stream) = self.get(stream)
                {
                    let bytes = BASE64.decode(data.as_bytes());
                    let bytes = bytes.map_err(|_| "the client's bytes weren't base64".into());
                    stream.upload(room.and(bytes));
                }
            }
            PortAck::NAME => {
                // Without room, the site's next bytes end the stream.
                if let Ok(PortAckParams { stream, bytes }) = notification.params()
                    && let Some(stream) = self.get(stream)
                {
                    let mut state = lock(&stream.state);
                    let bytes = usize::try_from(bytes).unwrap_or(usize::MAX);
                    state.unacked = state.unacked.saturating_sub(bytes);
                    stream.acked.notify_one();
                }
            }
            PortEnd::NAME => {
                if let Ok(PortEndParams { stream }) = notification.params()
                    && let Some(stream) = self.get(stream)
                {
                    lock(&stream.state).ended.get_or_insert(Ok(()));
                    stream.uploaded.notify_one();
                }
            }
            PortClose::NAME => {
                if let Ok(PortCloseParams { stream, .. }) = notification.params()
                    && let Some(stream) = lock(&self.open).remove(&stream)
                {
                    stream.closed.cancel();
                }
            }
            _ => {}
        }
    }

    fn get(&self, stream: u32) -> Option<Arc<Stream>> {
        lock(&self.open).get(&stream).cloned()
    }

    fn add(&self, id: u32) -> Result<Arc<Stream>, ErrorObject> {
        let mut streams = lock(&self.open);
        if streams.contains_key(&id) {
            return Err(ErrorObject::invalid_params(format!(
                "stream {id} is already open"
            )));
        }
        if streams.len() >= MAX_STREAMS {
            return Err(ErrorObject::parallax(
                ErrorKind::LocalhostSitesFull,
                format!("a connection has at most {MAX_STREAMS} localhost streams open"),
            ));
        }
        Ok(Arc::clone(streams.entry(id).or_default()))
    }
}

/// `port/open`.
pub(crate) async fn open(
    context: &Context,
    params: PortOpenParams,
) -> Result<PortOpenResult, ErrorObject> {
    let PortOpenParams { stream: id, port } = params;
    context.ports.call()?;
    // Taken before connecting, so the setting going off from here on ends the stream.
    let on = context.daemon.localhost_sites.on().ok_or_else(|| {
        ErrorObject::parallax(
            ErrorKind::LocalhostSitesOff,
            "Opening this computer's localhost sites is off in its settings.",
        )
    })?;
    if port < LOWEST {
        return Err(ErrorObject::invalid_params(format!(
            "port: use {LOWEST} or above"
        )));
    }
    let site = connect(port).await.map_err(|error| {
        ErrorObject::parallax(
            ErrorKind::PortClosed,
            format!("Nothing answers on port {port}: {error}"),
        )
    })?;
    // Looked for once connected, so a listener plxd opened meanwhile counts too.
    if lock(&OWN).contains(&port) {
        return Err(ErrorObject::invalid_params("port: it's one of plxd's own"));
    }
    let stream = context.ports.add(id)?;
    debug!(port, "opened a localhost connection for a client");
    tokio::spawn(carry(
        site,
        stream,
        id,
        Arc::clone(&context.ports),
        context.replies.clone(),
        context.stopped_reading.clone(),
        on,
    ));
    Ok(PortOpenResult {})
}

async fn connect(port: u16) -> io::Result<TcpStream> {
    let to = |ip: IpAddr| async move {
        tokio::time::timeout(CONNECT, TcpStream::connect(SocketAddr::new(ip, port)))
            .await
            .unwrap_or_else(|_| Err(io::ErrorKind::TimedOut.into()))
    };
    let site = match to(Ipv4Addr::LOCALHOST.into()).await {
        Ok(site) => site,
        Err(error) => to(Ipv6Addr::LOCALHOST.into()).await.map_err(|_| error)?,
    };
    let _ = site.set_nodelay(true);
    Ok(site)
}

/// Carries a stream until it ends, and tells the client unless the client ended it.
async fn carry(
    site: TcpStream,
    stream: Arc<Stream>,
    id: u32,
    streams: Arc<Streams>,
    replies: mpsc::Sender<Reply>,
    stopped: CancellationToken,
    on: CancellationToken,
) {
    let (read, mut write) = site.into_split();
    let download = async {
        loop {
            let room = stream.room().await;
            // Only a stream with bytes to read holds a buffer.
            read.readable().await?;
            let mut bytes = vec![0; room.min(CHUNK)];
            let count = match read.try_read(&mut bytes) {
                Ok(count) => count,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => continue,
                Err(error) => return Err(error),
            };
            if count == 0 {
                streams.spend(0).map_err(io::Error::other)?;
                return send::<PortEnd>(&replies, PortEndParams { stream: id }).await;
            }
            lock(&stream.state).unacked += count;
            let data = BASE64.encode(&bytes[..count]);
            streams.spend(data.len()).map_err(io::Error::other)?;
            send::<PortData>(&replies, PortDataParams { stream: id, data }).await?;
        }
    };
    let upload = async {
        let mut unsaid = 0;
        while let Some(bytes) = stream.next_upload().await? {
            write.write_all(&bytes).await?;
            unsaid += bytes.len();
            if unsaid >= ACK_EVERY {
                lock(&stream.state).taken -= unsaid;
                let bytes = u32::try_from(unsaid).unwrap_or(u32::MAX);
                unsaid = 0;
                streams.spend(0).map_err(io::Error::other)?;
                send::<PortAck>(&replies, PortAckParams { stream: id, bytes }).await?;
            }
        }
        write.shutdown().await
    };
    let error = tokio::select! {
        biased;
        () = stopped.cancelled() => return,
        () = stream.closed.cancelled() => return,
        () = on.cancelled() => Some("localhost sites were turned off".to_owned()),
        ended = async { tokio::try_join!(download, upload) } => {
            ended.err().map(|error| error.to_string())
        }
    };
    lock(&streams.open).remove(&id);
    // Sent without room too, since the client has to hear of it.
    let _ = streams.spend(0);
    let _ = send::<PortClose>(&replies, PortCloseParams { stream: id, error }).await;
}

async fn send<M: NotificationMethod>(
    replies: &mpsc::Sender<Reply>,
    params: M::Params,
) -> io::Result<()> {
    let notification = Notification {
        method: M::NAME.to_owned(),
        params: serde_json::to_value(params).ok(),
    };
    replies
        .send(Reply::Notification(notification))
        .await
        .map_err(|_| io::ErrorKind::BrokenPipe.into())
}

/// `port/list`.
pub(crate) async fn list(
    context: &Context,
    params: PortListParams,
) -> Result<PortListResult, ErrorObject> {
    context.ports.call()?;
    if context.daemon.localhost_sites.on().is_none() {
        return Ok(PortListResult {
            on: false,
            ports: Vec::new(),
        });
    }
    if !Path::new(&params.folder).is_absolute() {
        return Err(ErrorObject::invalid_params("folder: use an absolute path"));
    }
    let ports = blocking(move || servers_in(Path::new(&params.folder))).await?;
    Ok(PortListResult { on: true, ports })
}

/// The servers whose program works in `folder` or below: a dev server runs from the project it
/// serves, whoever started it, in a terminal or an agent's command.
fn servers_in(folder: &Path) -> io::Result<Vec<ListeningPort>> {
    let Ok(folder) = folder.canonicalize() else {
        return Ok(Vec::new());
    };
    // Every program of the user's works somewhere below home, so there it would say nothing.
    if std::env::home_dir().is_some_and(|home| home.starts_with(&folder)) {
        return Ok(Vec::new());
    }
    let servers: Vec<_> = listening()?
        .into_iter()
        .filter(|l| l.process.pid != std::process::id())
        .filter(|l| l.socket.port() >= LOWEST && reachable(l.socket.ip()))
        // The server plxd runs an OpenCode agent through, in the thread's folder.
        .filter(|l| l.process.name.trim_end_matches(".exe") != "opencode")
        .collect();
    let pids: Vec<_> = servers
        .iter()
        .map(|l| Pid::from_u32(l.process.pid))
        .collect();
    let mut system = System::new().map_err(io::Error::other)?;
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&pids),
        true,
        ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always),
    );
    let inside = |pid| {
        let cwd = system.process(pid).and_then(sysinfo::Process::cwd);
        cwd.and_then(|cwd| cwd.canonicalize().ok())
            .is_some_and(|cwd| cwd.starts_with(&folder))
    };
    let ports: BTreeMap<_, _> = servers
        .into_iter()
        .filter(|l| inside(Pid::from_u32(l.process.pid)))
        .map(|l| (l.socket.port(), l.process.name))
        .collect();
    Ok(ports
        .into_iter()
        .map(|(port, process)| ListeningPort { port, process })
        .collect())
}

/// Every TCP listener this user can see.
fn listening() -> io::Result<Vec<Listener>> {
    let all = listeners::get_all().map_err(|error| io::Error::other(error.to_string()))?;
    Ok(all
        .into_iter()
        .filter(|l| l.protocol == Protocol::TCP && l.state == SocketState::Listen)
        .collect())
}

/// Whether a server listening on `ip` answers on an address [`connect`] tries.
fn reachable(ip: IpAddr) -> bool {
    let ip = ip.to_canonical();
    ip.is_unspecified() || ip == Ipv4Addr::LOCALHOST || ip == Ipv6Addr::LOCALHOST
}

async fn blocking<T: Send + 'static>(
    look: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, ErrorObject> {
    tokio::task::spawn_blocking(look)
        .await
        .map_err(ErrorObject::internal_error)?
        .map_err(|error| {
            ErrorObject::internal_error(format!("couldn't read the listening ports: {error}"))
        })
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead as _, BufReader, Read as _, Write as _};
    use std::net::TcpListener;
    use std::process::{Command, Stdio};

    use super::*;
    use crate::server::Daemon;

    #[test]
    fn a_connection_has_at_most_its_streams() {
        let streams = Streams::default();
        for id in 0..u32::try_from(MAX_STREAMS).unwrap() {
            streams.add(id).unwrap();
        }
        assert!(streams.add(7).unwrap_err().message.contains("already open"));
        let full = streams.add(1000).unwrap_err().parallax_data().unwrap();
        assert_eq!(full.kind, ErrorKind::LocalhostSitesFull);
        streams.receive(&Notification {
            method: PortClose::NAME.to_owned(),
            params: Some(serde_json::json!({ "stream": 7 })),
        });
        streams.add(1000).unwrap();
    }

    #[test]
    fn sites_use_at_most_their_share_of_a_relay_day() {
        let day = RelayDay::default();
        // A small message costs a whole frame there.
        let small = RELAY_DAILY / RELAY_FRAME;
        assert!((0..small).all(|_| day.spend(1, 1)));
        assert!(!day.spend(1, 1));
        assert!(day.spend(2, 1), "the next day starts over");
        assert!(day.spend(3, RELAY_DAILY - 128));
        assert!(!day.spend(3, 0));

        // Once it's used, a stream's upload ends it, and one straight to this host has no limit.
        let spent = Arc::new(RelayDay(Mutex::new((today(), RELAY_DAILY))));
        for (relay, ends) in [(Some(spent), true), (None, false)] {
            let streams = Streams::new(relay, Arc::default());
            let stream = streams.add(1).unwrap();
            streams.receive(&Notification {
                method: PortData::NAME.to_owned(),
                params: Some(serde_json::json!({ "stream": 1, "data": "aGk=" })),
            });
            assert_eq!(lock(&stream.state).ended.is_some(), ends);
        }
    }

    #[tokio::test]
    async fn every_message_counts_whatever_its_answer() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        let day = Arc::new(RelayDay::default());
        let direct = Arc::<AtomicBool>::default();
        let used = || day.frames();
        let (replies, mut told) = mpsc::channel(32);
        let context = Context {
            daemon: Arc::clone(&daemon),
            cancel: CancellationToken::new(),
            stopped_reading: CancellationToken::new(),
            command_id: None,
            replies,
            over_connect: false,
            read_only: false,
            over_relay: true,
            over_remote: true,
            guest: None,
            ports: Arc::new(Streams::new(Some(Arc::clone(&day)), Arc::clone(&direct))),
        };
        let ask = async |stream, port| open(&context, PortOpenParams { stream, port }).await;
        let site = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = site.local_addr().unwrap().port();
        let own = OwnListener::bind((Ipv4Addr::LOCALHOST, 0).into()).unwrap();
        let own_port = own.local_addr().unwrap().port();

        ask(1, port).await.unwrap_err();
        assert_eq!(used(), 2, "the setting is off");
        let folder = String::new();
        list(&context, PortListParams { folder }).await.unwrap();
        assert_eq!(used(), 4, "a list");
        // The relay carries nothing of a session that's on a direct path.
        direct.store(true, Ordering::Relaxed);
        ask(1, port).await.unwrap_err();
        direct.store(false, Ordering::Relaxed);
        assert_eq!(used(), 4, "a direct path");
        daemon.localhost_sites.set(true);
        for (count, refused) in [(6, 0), (8, 81), (10, own_port)] {
            ask(1, refused).await.unwrap_err();
            assert_eq!(used(), count, "port {refused}");
        }

        // One that opens, whose site answers and hangs up, then the same number again.
        ask(1, port).await.unwrap();
        ask(1, port).await.unwrap_err();
        site.accept().unwrap().0.write_all(b"hi").unwrap();
        let client = |method: &str| {
            context.ports.receive(&Notification {
                method: method.to_owned(),
                params: Some(serde_json::json!({ "stream": 1, "data": "aGk=", "bytes": 2 })),
            });
        };
        client(PortAck::NAME);
        client(PortEnd::NAME);
        let mut heard = Vec::new();
        while heard.last().is_none_or(|last| last != PortClose::NAME) {
            if let Some(Reply::Notification(it)) = told.recv().await {
                heard.push(it.method);
            }
        }
        assert_eq!(heard, [PortData::NAME, PortEnd::NAME, PortClose::NAME]);
        assert_eq!(used(), 10 + 4 + 2 + 3);
        // For a stream that's gone.
        client(PortData::NAME);
        client(PortClose::NAME);
        assert_eq!(used(), 10 + 4 + 2 + 3 + 2);
    }

    #[tokio::test]
    async fn plxds_own_ports_are_listed_while_it_holds_them() {
        let listener = OwnListener::bind((Ipv4Addr::LOCALHOST, 0).into()).unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(lock(&OWN).contains(&port));
        drop(listener);
        assert!(!lock(&OWN).contains(&port));
    }

    /// Not a test of its own: a copy of this binary runs it as a server for
    /// [`a_folder_lists_the_servers_that_run_from_it`], until its stdin closes.
    #[test]
    fn server_in_a_folder() {
        if std::env::var_os("PLXD_TEST_PORT_SERVER").is_none() {
            return;
        }
        let server = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        println!("PORT={}", server.local_addr().unwrap().port());
        let _ = std::io::stdin().read_to_end(&mut Vec::new());
    }

    #[test]
    fn a_folder_lists_the_servers_that_run_from_it() {
        let (thread, other) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let web = thread.path().join("web");
        std::fs::create_dir(&web).unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["ports::tests::server_in_a_folder", "--exact", "--nocapture"])
            .env("PLXD_TEST_PORT_SERVER", "1")
            .current_dir(&web)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let port: u16 = BufReader::new(child.stdout.as_mut().unwrap())
            .lines()
            .find_map(|line| Some(line.unwrap().split_once("PORT=")?.1.parse().unwrap()))
            .unwrap();
        // This process listens too, as plxd's own servers do.
        let own_server = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let own_port = own_server.local_addr().unwrap().port();

        let ports = |folder: &Path| -> Vec<u16> {
            let servers = servers_in(folder).unwrap();
            servers.iter().map(|server| server.port).collect()
        };
        assert_eq!(ports(thread.path()), [port]);
        assert!(ports(other.path()).is_empty());
        let here = std::env::current_dir().unwrap();
        assert!(!ports(&here).contains(&own_port), "plxd's own is left out");
        if let Some(home) = std::env::home_dir() {
            assert!(ports(&home).is_empty(), "home says nothing about a thread");
        }

        drop(child.stdin.take());
        child.wait().unwrap();
        assert!(ports(thread.path()).is_empty(), "it stopped");
    }
}
