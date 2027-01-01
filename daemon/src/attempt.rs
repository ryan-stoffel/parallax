//! One try at reaching another of the user's computers, under one random id in every log it reaches
//! (PLX-1996, 0091).
//!
//! The app makes the id as it starts `plxd dial` and passes it in [`TRACE_ENV`], and
//! [`Attempt::new`] makes one when there's none. All the routes a dial races share it, as does the
//! sign-in that follows a refusal. It goes to the relay in the [`HEADER`] of the upgrade a dial
//! sends anyway, never in a URL, and to the other computer's plxd in the same header, inside TLS
//! pinned to its key. Each only logs it.
//!
//! The plxd that dials appends one JSON line per try to `logs/connect/<computer>.log`
//! ([`log_path`]), with the checkpoints of [`crate::connect_timing`] each route passed and where it
//! stopped. `plx connect status` and `plx connect trace` read it. The lines name a route by its
//! kind, never its address.

use std::fmt;
use std::fs;
use std::future::Future;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use serde::Serialize;
use tracing::debug;

use crate::remote::{Error, RELAY_ROUTE};

/// The id of the try `plxd dial` is, from the app. A flag would stop an older plxd.
const TRACE_ENV: &str = "PLXD_CONNECT_TRACE";

/// The name the app shows for the computer `plxd dial` reaches, for the log.
const NAME_ENV: &str = "PLXD_CONNECT_NAME";

/// The request header with the id, to the relay and to the other plxd.
pub(crate) const HEADER: &str = "x-parallax-trace";

/// How large a computer's log gets before it replaces the older part beside it.
const MAX_LOG_BYTES: u64 = 512 * 1024;

/// The most files kept, since the account's list, which names the computers, comes from the relay.
const MAX_LOGS: usize = 128;

/// The most checkpoints one route keeps.
const MAX_MARKS: usize = 64;

/// `text` if it's an id: 16 lowercase hex characters. Anything else from a peer is dropped.
pub(crate) fn id(text: &str) -> Option<&str> {
    let hex = |byte: u8| matches!(byte, b'0'..=b'9' | b'a'..=b'f');
    (text.len() == 16 && text.bytes().all(hex)).then_some(text)
}

/// The part of the way to the other computer that a try stopped at. The first four are the
/// connection check's ([`parallax_protocol::RelayCheckPart`]), and the rest come after them. In
/// order, so the furthest is the greatest.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Stage {
    /// The account's sign-in, which the relay takes.
    SignIn,
    /// This computer's connection to the relay.
    Relay,
    /// The other computer's end of the relay's stream.
    Stream,
    /// The other plxd's listener, on any route.
    Listener,
    /// The other computer's key.
    Key,
    /// Whether the other computer lets this one in, by the session this one keeps for it.
    Access,
    /// The session after it did.
    Session,
}

/// Why a try stopped at its [`Stage`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Reason {
    /// The app gave no token to send: it isn't signed in, or it has no fresh one yet.
    NoToken,
    /// The relay didn't take the sign-in.
    Refused,
    RateLimited,
    DailyLimit,
    /// Parallax Connect is paused ([`Error::Paused`]).
    Paused,
    /// The other computer has too many streams open.
    Busy,
    /// Nothing took the connection. At the sign-in, the relay couldn't reach Clerk to check it.
    Unreachable,
    /// It took more than its time.
    Timeout,
    /// The relay says the other computer isn't connected to it.
    Offline,
    /// The other computer was told of the stream and didn't join it.
    NoAnswer,
    /// The account has no such computer.
    NotFound,
    /// Another key answered.
    WrongKey,
    /// The other computer has no session for this one, or refused the one it has.
    NotApproved,
    /// The other computer removed this one.
    Removed,
    /// Anything else. The error's text is in `plxd dial`'s output.
    Failed,
}

/// `value` as its JSON name.
fn named(value: &impl Serialize) -> String {
    let name = serde_json::to_value(value).ok();
    name.and_then(|name| name.as_str().map(str::to_owned))
        .unwrap_or_default()
}

/// Where a try stopped.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stop {
    trace: String,
    pub(crate) stage: Stage,
    pub(crate) reason: Reason,
}

/// `plxd dial` prints this, and the app parses it (`protocol/attempt.ts`).
impl fmt::Display for Stop {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (stage, reason) = (named(&self.stage), named(&self.reason));
        write!(f, "attempt {} stopped at {stage}: {reason}", self.trace)
    }
}

/// One route of a try.
#[derive(Debug, Serialize)]
struct Tried {
    /// Its kind ([`kind`]).
    route: &'static str,
    /// The checkpoints it passed, each with its milliseconds since the try started.
    stages: Vec<(&'static str, u64)>,
    #[serde(flatten)]
    stop: Option<Stopped>,
}

#[derive(Clone, Copy, Debug, Serialize)]
struct Stopped {
    stage: Stage,
    reason: Reason,
}

impl Tried {
    /// When it last passed `stage`, as a place in `stages`.
    fn last(&self, stage: &str) -> Option<usize> {
        self.stages.iter().rposition(|(passed, _)| *passed == stage)
    }

    fn passed(&self, stage: &str) -> bool {
        self.last(stage).is_some()
    }

    /// Whether it had a connection to the relay. One kept from before can turn out to be dead, and
    /// the route then starts another.
    fn reached_relay(&self) -> bool {
        self.passed("outer_tls_ready")
            && self.last("outer_connect_start") <= self.last("outer_tls_ready")
    }

    /// Where `error` stopped this route, by how far it had come. `after` is the stage that follows
    /// the pinned TLS.
    fn stopped_by(&self, error: &Error, after: Stage) -> Stopped {
        let timed_out = matches!(error, Error::Io(e) if e.kind() == io::ErrorKind::TimedOut);
        let or_timeout = |reason| if timed_out { Reason::Timeout } else { reason };
        let relay = self.route == "relay";
        let (stage, reason) = match error {
            Error::WrongHost => (Stage::Key, Reason::WrongKey),
            Error::Removed => (Stage::Access, Reason::Removed),
            Error::Refused => (Stage::Access, Reason::NotApproved),
            _ if self.passed("pinned_tls_ready") => (after, or_timeout(Reason::Failed)),
            _ if relay && !self.reached_relay() => (Stage::Relay, or_timeout(Reason::Unreachable)),
            _ if relay && !self.passed("relay_upgrade_ready") => {
                (Stage::Relay, or_timeout(Reason::Failed))
            }
            _ if relay && !self.passed("stream_ready") => (Stage::Stream, Reason::NoAnswer),
            // A direct route starts TLS once its TCP connection is up.
            _ if relay || self.passed("pinned_tls_start") => {
                (Stage::Listener, or_timeout(Reason::Failed))
            }
            _ => (Stage::Listener, or_timeout(Reason::Unreachable)),
        };
        Stopped { stage, reason }
    }
}

/// One try. See the module's description.
#[derive(Debug)]
pub struct Attempt {
    trace: String,
    name: Option<String>,
    /// It signs in to the other computer, rather than opening a session there.
    signs_in: bool,
    at: jiff::Timestamp,
    start: Instant,
    tried: Mutex<Routes>,
}

#[derive(Debug, Default)]
struct Routes {
    all: Vec<Tried>,
    /// The one whose TLS opened, which the try goes on with.
    won: Option<usize>,
}

tokio::task_local! {
    /// The try this task is part of, and which of its routes.
    static CURRENT: (Arc<Attempt>, Option<usize>);
}

impl Attempt {
    /// A try with the id `trace`, or a new one without a valid one, at the computer called `name`.
    #[must_use]
    pub fn new(trace: Option<&str>, name: Option<String>, signs_in: bool) -> Arc<Self> {
        let trace = trace.and_then(id).map_or_else(random, str::to_owned);
        Arc::new(Self {
            trace,
            name: name.map(|name| name.chars().take(100).collect()),
            signs_in,
            at: jiff::Timestamp::now(),
            start: Instant::now(),
            tried: Mutex::default(),
        })
    }

    /// The try the app started this process for ([`TRACE_ENV`]).
    #[must_use]
    pub fn from_env(signs_in: bool) -> Arc<Self> {
        let trace = std::env::var(TRACE_ENV).ok();
        Self::new(trace.as_deref(), std::env::var(NAME_ENV).ok(), signs_in)
    }

    pub(crate) fn trace(&self) -> &str {
        &self.trace
    }

    pub(crate) fn name(&self) -> Option<&str> {
        self.name.as_deref()
    }

    /// Runs `dial` as this try.
    pub async fn run<F: Future>(self: &Arc<Self>, dial: F) -> F::Output {
        CURRENT.scope((Arc::clone(self), None), dial).await
    }

    fn routes(&self) -> MutexGuard<'_, Routes> {
        self.tried.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn elapsed_ms(&self) -> u64 {
        u64::try_from(self.start.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    /// The stage that follows the pinned TLS.
    fn after_tls(&self) -> Stage {
        if self.signs_in {
            Stage::Access
        } else {
            Stage::Session
        }
    }

    /// Ends the try at `computer`, which `error` stopped if there's one: writes its line to the log
    /// in `data_dir`, and answers where it stopped.
    ///
    /// The relay route's stop is the try's when it had one, since only the relay knows whether that
    /// computer is there: an address on this network may be another's by now. Otherwise the direct
    /// route that got furthest is.
    pub fn end(&self, data_dir: &Path, computer: &str, error: Option<&Error>) -> Option<Stop> {
        let mut routes = self.routes();
        let won = routes.won;
        let stopped = error.map(|error| {
            if let Some(won) = won.map(|won| &mut routes.all[won]) {
                *won.stop
                    .get_or_insert(won.stopped_by(error, self.after_tls()))
            } else {
                let failed = routes.all.iter().filter_map(|tried| {
                    let stop = tried.stop?;
                    Some(((tried.route == "relay", stop.stage), stop))
                });
                let furthest = failed.max_by_key(|(rank, _)| *rank).map(|(_, stop)| stop);
                // It dialed nothing: there's no session saved for that computer, or a damaged one.
                furthest.unwrap_or(Stopped {
                    stage: Stage::Access,
                    reason: match error {
                        Error::Refused => Reason::NotApproved,
                        _ => Reason::Failed,
                    },
                })
            }
        });
        let line = Line {
            at: self.at.to_string(),
            trace: &self.trace,
            does: if self.signs_in { "signIn" } else { "connect" },
            name: self.name(),
            ok: stopped.is_none(),
            stop: stopped,
            over: won
                .filter(|_| stopped.is_none())
                .map(|won| routes.all[won].route),
            ms: self.elapsed_ms(),
            routes: &routes.all,
        };
        if let Err(error) = append(data_dir, computer, &line) {
            debug!(%error, "could not log a connection attempt");
        }
        stopped.map(|Stopped { stage, reason }| Stop {
            trace: self.trace.clone(),
            stage,
            reason,
        })
    }
}

/// One try's line in the log.
#[derive(Serialize)]
struct Line<'a> {
    at: String,
    trace: &'a str,
    does: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<&'a str>,
    ok: bool,
    #[serde(flatten)]
    stop: Option<Stopped>,
    /// The route it connected over.
    #[serde(skip_serializing_if = "Option::is_none")]
    over: Option<&'static str>,
    ms: u64,
    routes: &'a [Tried],
}

fn random() -> String {
    let mut bytes = [0; 8];
    getrandom::fill(&mut bytes).expect("the OS's random numbers");
    crate::remote::hex(&bytes)
}

/// Where the tries at `computer` are kept, by its relay id or its certificate's fingerprint, or
/// nothing for a name that isn't one.
fn log_path(data_dir: &Path, computer: &str) -> Option<PathBuf> {
    let plain = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_');
    let named = (1..=128).contains(&computer.len()) && computer.bytes().all(plain);
    let folder = data_dir.join("logs").join("connect");
    named.then(|| folder.join(format!("{computer}.log")))
}

/// The older part beside the log at `path`.
fn older(path: &Path) -> PathBuf {
    path.with_extension("log.1")
}

fn append(data_dir: &Path, computer: &str, line: &Line<'_>) -> io::Result<()> {
    let Some(path) = log_path(data_dir, computer) else {
        return Ok(());
    };
    if fs::metadata(&path).is_ok_and(|file| file.len() >= MAX_LOG_BYTES) {
        fs::rename(&path, older(&path))?;
    }
    let mut json = serde_json::to_vec(line)?;
    json.push(b'\n');
    if !path.exists() {
        make_room(&path);
    }
    crate::logging::open_log_file(&path)?.write_all(&json)
}

/// Deletes the logs untouched the longest, so that one more at `path` leaves at most [`MAX_LOGS`].
fn make_room(path: &Path) {
    let folder = path.parent().and_then(|folder| fs::read_dir(folder).ok());
    let mut logs: Vec<_> = (folder.into_iter().flatten().flatten())
        .filter_map(|file| Some((file.metadata().ok()?.modified().ok()?, file.path())))
        .collect();
    logs.sort();
    for (_, old) in logs.iter().take((logs.len() + 1).saturating_sub(MAX_LOGS)) {
        let _ = fs::remove_file(old);
    }
}

/// Deletes the tries at `computer`, which the user removed.
pub(crate) fn forget(data_dir: &Path, computer: &str) {
    if let Some(path) = log_path(data_dir, computer) {
        let _ = fs::remove_file(older(&path));
        let _ = fs::remove_file(path);
    }
}

/// The id of the try this task is part of, for a request's [`HEADER`].
pub(crate) fn trace() -> Option<String> {
    CURRENT.try_with(|(attempt, _)| attempt.trace.clone()).ok()
}

/// Runs `opening`, which opens TLS to the other computer over `route`, and keeps how it went for
/// the try this task is part of.
pub(crate) async fn on_route<T>(
    route: &str,
    opening: impl Future<Output = Result<T, Error>>,
) -> Result<T, Error> {
    let Ok(attempt) = CURRENT.try_with(|(attempt, _)| Arc::clone(attempt)) else {
        return opening.await;
    };
    let at = {
        let mut routes = attempt.routes();
        // A sign-in goes on to its next route when the one that opened failed after.
        if let Some(won) = routes.won.take() {
            routes.all[won].stop.get_or_insert(Stopped {
                stage: attempt.after_tls(),
                reason: Reason::Failed,
            });
        }
        routes.all.push(Tried {
            route: kind(route),
            stages: Vec::new(),
            stop: None,
        });
        routes.all.len() - 1
    };
    let opened = CURRENT
        .scope((Arc::clone(&attempt), Some(at)), opening)
        .await;
    let mut routes = attempt.routes();
    match &opened {
        Ok(_) => routes.won = Some(at),
        Err(error) => {
            let tried = &mut routes.all[at];
            let stop = tried.stopped_by(error, attempt.after_tls());
            tried.stop.get_or_insert(stop);
        }
    }
    opened
}

/// `task`, for a task this one starts, as part of the same try and route.
pub(crate) fn carried<F: Future>(task: F) -> impl Future<Output = F::Output> {
    let current = CURRENT.try_with(Clone::clone).ok();
    async move {
        match current {
            Some(current) => CURRENT.scope(current, task).await,
            None => task.await,
        }
    }
}

/// Runs `change` on this task's route, or on the one that won, for what comes after the race.
fn on_this_route(change: impl FnOnce(&Attempt, &mut Tried)) {
    let _ = CURRENT.try_with(|(attempt, at)| {
        let mut routes = attempt.routes();
        if let Some(at) = at.or(routes.won) {
            change(attempt, &mut routes.all[at]);
        }
    });
}

/// Keeps that this task's route passed the checkpoint `stage`. What stopped it before didn't, as
/// when the relay's stream opened on a second try. The marks about a kept connection to the relay
/// say nothing of that: one can come after the refusal the route ends with ([`crate::relay::warm`]).
pub(crate) fn mark(stage: &'static str) {
    on_this_route(|attempt, tried| {
        if !matches!(stage, "kept_raced" | "kept_gave_way") {
            tried.stop = None;
        }
        if tried.stages.len() < MAX_MARKS {
            tried.stages.push((stage, attempt.elapsed_ms()));
        }
    });
}

/// Keeps why this task's route stopped, from where that's known. Its error may say less by the time
/// the race sees it, as a relay stream's is only text.
pub(crate) fn stopped(stage: Stage, reason: Reason) {
    on_this_route(|_, tried| tried.stop = Some(Stopped { stage, reason }));
}

/// [`stopped`], for the relay refusing a stream with the error `code`. There's none when the answer
/// isn't the relay's, as a proxy's or Cloudflare's page isn't, whatever its status says.
pub(crate) fn relay_refused(code: Option<&str>) {
    let (stage, reason) = match code {
        Some("unauthorized" | "user_not_allowed") => (Stage::SignIn, Reason::Refused),
        Some("clerk_unreachable") => (Stage::SignIn, Reason::Unreachable),
        Some("not_found") => (Stage::Stream, Reason::NotFound),
        Some("rate_limited") => (Stage::Relay, Reason::RateLimited),
        Some("daily_limit") => (Stage::Relay, Reason::DailyLimit),
        Some("paused") => (Stage::Relay, Reason::Paused),
        Some("too_many_streams") => (Stage::Stream, Reason::Busy),
        Some("host_offline") => (Stage::Stream, Reason::Offline),
        _ => (Stage::Relay, Reason::Failed),
    };
    stopped(stage, reason);
}

/// A route's kind, which is all the log says of it.
fn kind(route: &str) -> &'static str {
    if route.starts_with(RELAY_ROUTE) {
        return "relay";
    }
    let host = crate::remote::with_port(route);
    let host = host.rsplit_once(':').map_or("", |(host, _)| host);
    let host = host.trim_matches(['[', ']']);
    match host.parse::<std::net::IpAddr>().map(|ip| ip.to_canonical()) {
        Ok(ip) if ip.is_loopback() => "local",
        Ok(std::net::IpAddr::V4(v4)) if matches!(v4.octets(), [100, b, ..] if b & 0xc0 == 64) => {
            "tailnet"
        }
        Ok(std::net::IpAddr::V6(v6)) if v6.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0] => "tailnet",
        Err(_) if host.ends_with(".ts.net") => "tailnet",
        Err(_) if host == "localhost" => "local",
        _ => "lan",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TRACE: &str = "0123456789abcdef";

    /// The lines kept for `computer`.
    fn lines(data_dir: &Path, computer: &str) -> Vec<serde_json::Value> {
        let log = fs::read_to_string(log_path(data_dir, computer).unwrap()).unwrap();
        log.lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn unreachable() -> Error {
        Error::Io(io::ErrorKind::ConnectionRefused.into())
    }

    #[test]
    fn only_the_fixed_shape_is_an_id() {
        assert_eq!(id(TRACE), Some(TRACE));
        assert_eq!(id(&random()).map(str::len), Some(16));
        let forged = [
            "",
            "0123456789abcde",
            "0123456789abcdef0",
            "0123456789ABCDEF",
            "0123456789abcde\n",
            "0123456789abcdé",
        ];
        for text in forged {
            assert_eq!(id(text), None, "{text:?}");
            let attempt = Attempt::new(Some(text), None, false);
            assert_eq!(id(attempt.trace()), Some(attempt.trace()));
        }
    }

    #[tokio::test]
    async fn the_relays_stop_is_the_trys_and_the_log_keeps_each_route_by_kind() {
        let dir = tempfile::tempdir().unwrap();
        let attempt = Attempt::new(Some(TRACE), Some("mini".to_owned()), false);
        let failed = attempt
            .run(async {
                let direct = on_route("192.168.1.20", async {
                    mark("pinned_tls_start");
                    Err::<(), _>(Error::WrongHost)
                });
                assert!(direct.await.is_err());
                on_route("relay:abc", async {
                    mark("relay_route_start");
                    // In the task the stream opens in, as `relay::stream_at` starts it.
                    let opening = carried(async {
                        mark("outer_tls_ready");
                        relay_refused(Some("host_offline"));
                        // The kept connection asked beside a new one, and never answered.
                        mark("kept_gave_way");
                    });
                    tokio::spawn(opening).await.unwrap();
                    Err::<(), _>(unreachable())
                })
                .await
            })
            .await;
        let stop = attempt.end(dir.path(), "computer", failed.as_ref().err());
        assert_eq!(
            stop.unwrap().to_string(),
            "attempt 0123456789abcdef stopped at stream: offline"
        );
        let line = &lines(dir.path(), "computer")[0];
        assert_eq!(line["trace"], TRACE);
        assert_eq!(line["name"], "mini");
        assert_eq!(line["ok"], false);
        assert_eq!(line["stage"], "stream");
        assert_eq!(line["reason"], "offline");
        let route = |at: usize| {
            let route = &line["routes"][at];
            let stages = route["stages"].as_array().unwrap().iter();
            let stages: Vec<_> = stages.map(|stage| stage[0].as_str().unwrap()).collect();
            (
                route["route"].as_str().unwrap(),
                stages,
                route["stage"].as_str().unwrap(),
            )
        };
        assert_eq!(route(0), ("lan", vec!["pinned_tls_start"], "key"));
        let relay = vec!["relay_route_start", "outer_tls_ready", "kept_gave_way"];
        assert_eq!(route(1), ("relay", relay, "stream"));
        assert!(!line.to_string().contains("192.168"), "{line}");
    }

    #[tokio::test]
    async fn a_refusal_after_the_race_is_the_winners_and_an_earlier_stop_of_its_is_forgotten() {
        let dir = tempfile::tempdir().unwrap();
        let attempt = Attempt::new(None, None, false);
        attempt
            .run(async {
                let opened = on_route("relay:abc", async {
                    // The first stream closed before the host joined, and a second one opened.
                    stopped(Stage::Stream, Reason::NoAnswer);
                    mark("pinned_tls_ready");
                    Ok(())
                });
                opened.await.unwrap();
                mark("ws_upgrade_start");
            })
            .await;
        let stop = attempt.end(dir.path(), "computer", Some(&Error::Refused));
        let stop = stop.unwrap();
        assert_eq!(
            (stop.stage, stop.reason),
            (Stage::Access, Reason::NotApproved)
        );
        let line = &lines(dir.path(), "computer")[0];
        assert_eq!(line["routes"][0]["stages"][1][0], "ws_upgrade_start");
    }

    #[tokio::test]
    async fn a_refusal_is_read_from_the_relays_own_code() {
        for (code, expected) in [
            (Some("unauthorized"), (Stage::SignIn, Reason::Refused)),
            (Some("user_not_allowed"), (Stage::SignIn, Reason::Refused)),
            (
                Some("clerk_unreachable"),
                (Stage::SignIn, Reason::Unreachable),
            ),
            (Some("not_found"), (Stage::Stream, Reason::NotFound)),
            (Some("rate_limited"), (Stage::Relay, Reason::RateLimited)),
            (Some("daily_limit"), (Stage::Relay, Reason::DailyLimit)),
            (Some("too_many_streams"), (Stage::Stream, Reason::Busy)),
            (Some("host_offline"), (Stage::Stream, Reason::Offline)),
            (Some("a_newer_one"), (Stage::Relay, Reason::Failed)),
            (None, (Stage::Relay, Reason::Failed)),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let attempt = Attempt::new(None, None, false);
            let refused = on_route("relay:abc", async {
                mark("outer_tls_ready");
                relay_refused(code);
                Err::<(), _>(unreachable())
            });
            let error = attempt.run(refused).await.unwrap_err();
            let stop = attempt.end(dir.path(), "computer", Some(&error)).unwrap();
            assert_eq!((stop.stage, stop.reason), expected, "{code:?}");
        }
    }

    #[test]
    fn a_try_that_dialed_nothing_stops_at_the_saved_session() {
        let dir = tempfile::tempdir().unwrap();
        let damaged = Error::Protocol("the saved DPoP key is damaged".to_owned());
        for (error, expected) in [
            (Error::Refused, Reason::NotApproved),
            (damaged, Reason::Failed),
        ] {
            let attempt = Attempt::new(None, None, false);
            let stop = attempt.end(dir.path(), "computer", Some(&error)).unwrap();
            assert_eq!((stop.stage, stop.reason), (Stage::Access, expected));
        }
    }

    #[test]
    fn a_computers_name_is_cut_to_100_characters() {
        // By characters: a byte too many would split one, and panic.
        let attempt = Attempt::new(None, Some("é".repeat(101)), false);
        assert_eq!(attempt.name(), Some("é".repeat(100).as_str()));
    }

    #[test]
    fn a_route_stops_by_how_far_it_came() {
        let timeout = || Error::Io(io::ErrorKind::TimedOut.into());
        let stop = |route, stages: &[&'static str], error: &Error| {
            let stages = stages.iter().map(|&stage| (stage, 0)).collect();
            let stop = None;
            let tried = Tried {
                route,
                stages,
                stop,
            };
            let stopped = tried.stopped_by(error, Stage::Session);
            (stopped.stage, stopped.reason)
        };
        let (relay, joined) = (["outer_tls_ready", "relay_upgrade_ready"], "stream_ready");
        let mut all = relay.to_vec();
        all.push(joined);
        for (route, stages, error, expected) in [
            (
                "lan",
                &[][..],
                unreachable(),
                (Stage::Listener, Reason::Unreachable),
            ),
            ("lan", &[], timeout(), (Stage::Listener, Reason::Timeout)),
            (
                "lan",
                &["pinned_tls_ready"],
                timeout(),
                (Stage::Session, Reason::Timeout),
            ),
            (
                "relay",
                &[],
                unreachable(),
                (Stage::Relay, Reason::Unreachable),
            ),
            (
                "relay",
                &relay[..1],
                timeout(),
                (Stage::Relay, Reason::Timeout),
            ),
            // A kept connection was dead, and nothing took the new one.
            (
                "relay",
                &["outer_tls_ready", "outer_connect_start"],
                unreachable(),
                (Stage::Relay, Reason::Unreachable),
            ),
            (
                "relay",
                &relay,
                timeout(),
                (Stage::Stream, Reason::NoAnswer),
            ),
            ("relay", &all, timeout(), (Stage::Listener, Reason::Timeout)),
            (
                "relay",
                &all,
                Error::WrongHost,
                (Stage::Key, Reason::WrongKey),
            ),
        ] {
            assert_eq!(stop(route, stages, &error), expected, "{route} {stages:?}");
        }
    }

    #[test]
    fn a_computers_log_stays_bounded_and_only_a_plain_name_gets_one() {
        let dir = tempfile::tempdir().unwrap();
        let path = log_path(dir.path(), "computer").unwrap();
        let attempt = Attempt::new(None, None, false);
        attempt.end(dir.path(), "computer", None);
        for old in ["older", "newer"] {
            let full = usize::try_from(MAX_LOG_BYTES).unwrap();
            fs::write(&path, format!("{old}{}", "x".repeat(full))).unwrap();
            attempt.end(dir.path(), "computer", Some(&Error::Refused));
            assert_eq!(lines(dir.path(), "computer").len(), 1);
            assert!(fs::read_to_string(older(&path)).unwrap().starts_with(old));
        }
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 2);
        forget(dir.path(), "computer");
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 0);
        for name in ["", "../up", "a/b", &"a".repeat(129)] {
            assert_eq!(log_path(dir.path(), name), None, "{name:?}");
        }
        for n in 0..=MAX_LOGS {
            attempt.end(dir.path(), &format!("computer-{n}"), None);
        }
        let kept = fs::read_dir(path.parent().unwrap()).unwrap().count();
        assert_eq!(kept, MAX_LOGS);
        assert_eq!(lines(dir.path(), &format!("computer-{MAX_LOGS}")).len(), 1);
    }

    #[test]
    fn a_route_is_named_by_its_kind() {
        for (route, expected) in [
            ("relay:abc", "relay"),
            ("192.168.1.20", "lan"),
            ("mini.local", "lan"),
            ("[fe80::1]:7341", "lan"),
            ("100.87.92.42:7340", "tailnet"),
            ("fd7a:115c:a1e0::1", "tailnet"),
            ("mini.tail1.ts.net", "tailnet"),
            ("127.0.0.1:9", "local"),
        ] {
            assert_eq!(kind(route), expected, "{route}");
        }
    }
}
