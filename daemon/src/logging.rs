//! Logging with `tracing`, to `logs/plxd.log` in the data folder.

use std::fmt;
use std::fs::{DirBuilder, File, OpenOptions};
use std::io::{self, IsTerminal};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::Path;
use std::str::FromStr;
use std::sync::Mutex;

use parallax_protocol::jsonrpc::RequestId;
use tracing_subscriber::filter::filter_fn;
use tracing_subscriber::filter::{LevelFilter, Targets};
use tracing_subscriber::fmt as format;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

/// The environment variable that sets the log level when `--log-level` is not given.
pub const LOG_LEVEL_ENV: &str = "PLXD_LOG";

/// The log level when neither `--log-level` nor [`LOG_LEVEL_ENV`] is set.
pub const DEFAULT_LOG_LEVEL: &str = "info";

const MAX_LOGGED_CHARS: usize = 64;

/// Text from a client, ready for a log field with `?`.
///
/// It is quoted and escaped, so a newline in it can't start a forged log line. Past 64
/// characters it is cut, with its full length in bytes after it, so a huge value can't make a
/// huge line.
pub(crate) fn untrusted(text: &str) -> impl fmt::Debug + '_ {
    Untrusted(text)
}

/// A request id from a client, ready for a log field with `?`, cut like [`untrusted`] text.
pub(crate) fn untrusted_id(id: &RequestId) -> impl fmt::Debug + '_ {
    UntrustedId(id)
}

struct Untrusted<'a>(&'a str);

impl fmt::Debug for Untrusted<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.0.char_indices().nth(MAX_LOGGED_CHARS) {
            None => write!(f, "{:?}", self.0),
            Some((end, _)) => write!(f, "{:?}... ({} bytes)", &self.0[..end], self.0.len()),
        }
    }
}

struct UntrustedId<'a>(&'a RequestId);

impl fmt::Debug for UntrustedId<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.0 {
            RequestId::Number(id) => write!(f, "{id}"),
            RequestId::String(id) => Untrusted(id).fmt(f),
        }
    }
}

/// Which log lines to keep.
///
/// It is a level (`off`, `error`, `warn`, `info`, `debug`, or `trace`), or a comma-separated list
/// of `target=level` directives with an optional bare level for everything else, such as
/// `plxd=debug,warn`. Unlike `tracing-subscriber`'s own parser, a word that is not a level is an
/// error rather than a target name, so a typo can't silently turn logging off.
#[derive(Clone, Debug)]
pub struct LogFilter {
    spec: String,
    targets: Targets,
}

impl FromStr for LogFilter {
    type Err = String;

    fn from_str(spec: &str) -> Result<Self, String> {
        let mut targets = Targets::new();
        for directive in spec.split(',').map(str::trim) {
            targets = match directive.split_once('=') {
                Some((target, level)) if !target.is_empty() => {
                    targets.with_target(target, parse_level(level)?)
                }
                Some(_) => return Err(format!("{directive:?} has no target before `=`")),
                None => targets.with_default(parse_level(directive)?),
            };
        }
        Ok(Self {
            spec: spec.trim().to_owned(),
            targets,
        })
    }
}

impl fmt::Display for LogFilter {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.spec)
    }
}

fn parse_level(level: &str) -> Result<LevelFilter, String> {
    match level.trim().to_ascii_lowercase().as_str() {
        "off" => Ok(LevelFilter::OFF),
        "error" => Ok(LevelFilter::ERROR),
        "warn" => Ok(LevelFilter::WARN),
        "info" => Ok(LevelFilter::INFO),
        "debug" => Ok(LevelFilter::DEBUG),
        "trace" => Ok(LevelFilter::TRACE),
        _ => Err(format!(
            "unknown log level {level:?}; expected off, error, warn, info, debug, or trace"
        )),
    }
}

/// Opens the log file at `path` for appending. The file (0600) and its folder (0700) are created
/// if they are missing. On Windows, both inherit the data folder's ACL.
///
/// # Errors
///
/// If the folder or the file can't be created or opened.
pub fn open_log_file(path: &Path) -> io::Result<File> {
    if let Some(dir) = path.parent() {
        let mut builder = DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        builder.mode(0o700);
        builder.create(dir)?;
    }
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    options.mode(0o600);
    options.open(path)
}

/// Sends log lines to the file at `path`, appending, and to stderr as well when stderr is a
/// terminal.
///
/// Lines go only to the file otherwise, because `plxd attach` and launchd point `serve`'s
/// stderr at that same file to catch panics, and the lines would appear twice.
///
/// # Errors
///
/// If the file can't be opened, or logging was already started.
pub fn init(path: &Path, filter: &LogFilter) -> io::Result<()> {
    let file = open_log_file(path)?;
    let stderr = io::stderr()
        .is_terminal()
        .then(|| format::layer().with_writer(io::stderr));
    tracing_subscriber::registry()
        .with(filter.targets.clone())
        // UDP warnings can include peer addresses and WebSocket traces can
        // contain entire offers. Keep both out even with explicit overrides.
        .with(filter_fn(log_metadata))
        .with(format::layer().with_writer(Mutex::new(file)))
        .with(stderr)
        .try_init()
        .map_err(io::Error::other)
}

fn log_metadata(metadata: &tracing::Metadata<'_>) -> bool {
    !matches!(
        metadata.target().split("::").next(),
        Some(
            "quinn"
                | "quinn_udp"
                | "quinn_proto"
                | "stun_proto"
                | "stun_types"
                | "turn_client_proto"
                | "turn_types"
                | "tungstenite"
                | "tokio_tungstenite"
        )
    )
}

#[cfg(test)]
mod tests {
    use super::untrusted;

    #[test]
    fn direct_transport_libraries_do_not_log_peer_addresses() {
        use tracing::{Level, enabled};
        use tracing_subscriber::layer::SubscriberExt;

        let filter: super::LogFilter = "trace,tungstenite::protocol=trace,quinn_udp=trace"
            .parse()
            .unwrap();
        let subscriber = tracing_subscriber::registry()
            .with(filter.targets)
            .with(super::filter_fn(super::log_metadata));
        tracing::subscriber::with_default(subscriber, || {
            assert!(!enabled!(target: "quinn_udp", Level::WARN));
            assert!(!enabled!(target: "quinn_proto::connection", Level::TRACE));
            assert!(!enabled!(target: "stun_types::message", Level::TRACE));
            assert!(!enabled!(target: "stun_proto::agent", Level::TRACE));
            assert!(!enabled!(target: "turn_types", Level::TRACE));
            assert!(!enabled!(target: "turn_client_proto::protocol", Level::WARN));
            assert!(!enabled!(target: "tungstenite::protocol", Level::TRACE));
            assert!(!enabled!(target: "tungstenite::protocol::frame", Level::TRACE));
            assert!(!enabled!(target: "tokio_tungstenite", Level::TRACE));
            assert!(enabled!(target: "plxd::direct", Level::TRACE));
            assert!(enabled!(target: "tokio", Level::TRACE));
        });
    }

    #[test]
    fn client_text_is_escaped_so_it_cant_forge_a_line() {
        let forged = "parallax\n2026-09-24T00:00:00.000000Z ERROR forged";
        let logged = format!("{:?}", untrusted(forged));
        assert!(!logged.contains('\n'), "{logged}");
        assert!(logged.starts_with("\"parallax\\n2026"), "{logged}");
    }
}
