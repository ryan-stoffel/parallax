//! Detecting installed vendor CLIs and their sign-in state (#114, decision record 0004), and the
//! GitHub CLI's (PLX-336).
//!
//! plxd never reads a CLI's credential files, and detection never starts a sign-in (`gh`'s, which
//! plxd may start since 0050, is in [`crate::github`]). It only:
//!
//! - Resolves the binary on the `PATH` it itself uses ([`find_program`], #96), which runs
//!   nothing.
//! - Runs the read-only status commands 0004 lists, through the same [`Launcher`] and
//!   environment scrubbing the agent backends use, with a timeout.
//!
//! The exact shape of `claude auth status` is undocumented, so
//! [`apply_json_status`] reads the fields these sources show and tolerates everything else,
//! mirroring 0007's forward-compatible parsing rule. A field plxd could not read is left `None`
//! rather than guessed, and [`DetectedCli::note`] says why when that happens.
//!
//! Plan/tier is available for Codex only through its `app-server`'s `account/read`, a JSON-RPC
//! server on stdio rather than a one-shot command. [`probe_codex_plan`] does the smallest useful
//! thing: the `initialize` handshake, one request, one response, then the process is killed.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use jiff::Timestamp;
use parallax_protocol::{AuthKind, CliKind, DetectedCli, GithubStatus};
use serde_json::Value;
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;
use tokio::time::Instant;

use crate::backend::process::{Launcher, Output, ProcessSpec, StdinMode, find_program};

/// How long a status command may run before plxd gives up on it.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

/// How long an `accounts/list` answer may be served from the cache before a fresh probe runs.
pub const CACHE_TTL: Duration = Duration::from_secs(30);

/// The result of a probe: every detected CLI and when the probe that produced them ran. Matches
/// `AccountsListResult`/`AccountsRefreshResult`'s shape.
#[derive(Clone, Debug, PartialEq)]
pub struct Probe {
    /// Every CLI plxd knows how to detect, in a stable order (`claude`, `codex`, `cursor`).
    pub clis: Vec<DetectedCli>,
    /// When this probe ran.
    pub checked_at: Timestamp,
}

/// Detects `claude`, `codex`, and `agent` (Cursor), and caches the answer briefly.
#[derive(Debug)]
pub struct CliDetector {
    launcher: Launcher,
    timeout: Duration,
    cache: Mutex<Option<(Instant, Probe)>>,
    /// CLIs probed alone by [`Self::get`], while the full `cache` is empty or stale.
    single: Mutex<HashMap<CliKind, (Instant, DetectedCli)>>,
    /// One lock per CLI, held while [`Self::get`] probes it, so many runs starting at once with a
    /// stale cache wait on one probe instead of each running their own.
    probing: Mutex<HashMap<CliKind, Arc<Mutex<()>>>>,
}

impl CliDetector {
    /// A detector that probes through `launcher`, giving up on a status command after `timeout`,
    /// with an empty cache. Production code passes [`PROBE_TIMEOUT`]; tests use a shorter one.
    #[must_use]
    pub fn new(launcher: Launcher, timeout: Duration) -> Self {
        Self {
            launcher,
            timeout,
            cache: Mutex::new(None),
            single: Mutex::new(HashMap::new()),
            probing: Mutex::new(HashMap::new()),
        }
    }

    /// The last probe, if one ran within [`CACHE_TTL`], else a fresh one.
    pub async fn list(&self) -> Probe {
        {
            let cache = self.cache.lock().await;
            if let Some((checked, probe)) = &*cache
                && checked.elapsed() < CACHE_TTL
            {
                return probe.clone();
            }
        }
        self.refresh().await
    }

    /// Where one CLI is and its version, from the cache while it's fresh, else from
    /// [`Self::locate_one`]. For a run that starts on `cli`: [`Self::list`] would also wait on the
    /// other two, and Cursor's status command takes seconds.
    pub async fn get(&self, cli: CliKind) -> DetectedCli {
        if let Some(found) = self.cached(cli).await {
            return found;
        }
        let probing = Arc::clone(self.probing.lock().await.entry(cli).or_default());
        let _probing = probing.lock().await;
        // Another run may have probed it while this one waited.
        if let Some(found) = self.cached(cli).await {
            return found;
        }
        self.locate_one(cli).await
    }

    /// `cli`'s status from either cache, while it's fresh. Claude's and Codex's sign-in is `None`
    /// when only [`Self::locate_one`] read them.
    pub async fn cached(&self, cli: CliKind) -> Option<DetectedCli> {
        if let Some((checked, probe)) = &*self.cache.lock().await
            && checked.elapsed() < CACHE_TTL
            && let Some(found) = probe.clis.iter().find(|found| found.cli == cli)
        {
            return Some(found.clone());
        }
        if let Some((checked, found)) = self.single.lock().await.get(&cli)
            && checked.elapsed() < CACHE_TTL
        {
            return Some(found.clone());
        }
        None
    }

    /// Where `cli` is and its version, read fresh. Runs wait for it, so for Claude and Codex it
    /// skips the sign-in and plan, which take longer: Codex's plan starts an `app-server`
    /// (PLX-1867). [`Self::list`] keeps serving the ones it has.
    pub async fn locate_one(&self, cli: CliKind) -> DetectedCli {
        let program = match cli {
            CliKind::Claude => "claude",
            CliKind::Codex => "codex",
            CliKind::Cursor | CliKind::Unknown => return self.refresh_one(cli).await,
        };
        let found = locate(&self.launcher, cli, program, self.timeout).await;
        if let Some((_, probe)) = &mut *self.cache.lock().await
            && let Some(entry) = probe.clis.iter_mut().find(|entry| entry.cli == cli)
        {
            if found.installed {
                entry.installed = true;
                entry.path.clone_from(&found.path);
                entry.version.clone_from(&found.version);
            } else {
                // A CLI that's gone has no sign-in or plan to keep.
                entry.clone_from(&found);
            }
        }
        self.single
            .lock()
            .await
            .insert(cli, (Instant::now(), found.clone()));
        found
    }

    /// A fresh probe of `cli` alone, its sign-in and plan too, for a refresh the user asked for: they
    /// may have just signed in. Updates what [`Self::get`] and [`Self::list`] serve for it.
    pub async fn refresh_one(&self, cli: CliKind) -> DetectedCli {
        let found = match cli {
            CliKind::Claude => probe_claude(&self.launcher, self.timeout).await,
            CliKind::Codex => probe_codex(&self.launcher, self.timeout).await,
            CliKind::Cursor => probe_cursor(&self.launcher, self.timeout).await,
            CliKind::Unknown => return not_installed(cli),
        };
        if let Some((_, probe)) = &mut *self.cache.lock().await
            && let Some(entry) = probe.clis.iter_mut().find(|entry| entry.cli == cli)
        {
            entry.clone_from(&found);
        }
        self.single
            .lock()
            .await
            .insert(cli, (Instant::now(), found.clone()));
        found
    }

    /// A fresh probe of every CLI. Updates the cache [`Self::list`] reads from.
    pub async fn refresh(&self) -> Probe {
        let (claude, codex, cursor) = tokio::join!(
            probe_claude(&self.launcher, self.timeout),
            probe_codex(&self.launcher, self.timeout),
            probe_cursor(&self.launcher, self.timeout),
        );
        let probe = Probe {
            clis: vec![claude, codex, cursor],
            checked_at: Timestamp::now(),
        };
        *self.cache.lock().await = Some((Instant::now(), probe.clone()));
        probe
    }

    /// A fresh probe of the GitHub CLI, for `github/status`. Not cached.
    pub async fn github(&self) -> GithubStatus {
        probe_github(&self.launcher, self.timeout).await
    }

    /// The launcher probes run through, whose environment agents' CLIs start from.
    pub(crate) fn launcher(&self) -> &Launcher {
        &self.launcher
    }
}

/// The result of running a status command to completion within the timeout.
pub(crate) struct Ran {
    pub(crate) stdout: String,
    pub(crate) stderr_tail: String,
    pub(crate) exit_code: Option<i32>,
}

/// Resolves `program` on `launcher`'s effective `PATH` (#96), without running it.
pub(crate) fn resolve(launcher: &Launcher, program: &str) -> Option<PathBuf> {
    let spec = probe_spec(program);
    let env = launcher.environment(&spec);
    find_program(program.as_ref(), env.get("PATH")).ok()
}

fn not_installed(cli: CliKind) -> DetectedCli {
    DetectedCli {
        cli,
        installed: false,
        path: None,
        version: None,
        signed_in: None,
        auth_kind: None,
        plan: None,
        note: None,
    }
}

fn installed(cli: CliKind, path: &Path) -> DetectedCli {
    DetectedCli {
        installed: true,
        path: Some(path.display().to_string()),
        ..not_installed(cli)
    }
}

/// A spec for probing `program` in the user's home, which is absolute on every OS, unlike `/` on
/// Windows (PLX-144), and which only they can write to. `/` if the home folder is unknown or
/// missing.
pub(crate) fn probe_spec(program: &str) -> ProcessSpec {
    let home = std::env::home_dir().filter(|home| home.is_absolute() && home.is_dir());
    ProcessSpec::new(program, home.unwrap_or_else(|| PathBuf::from("/")))
}

/// Runs `program args` in [`probe_spec`]'s folder, with `launcher`'s scrubbing, stdin closed, and
/// no output beyond plxd's usual limits. Waits at most `timeout`; on a timeout, the process's
/// group is killed (dropping it does that) and `Err` explains why.
pub(crate) async fn run(
    launcher: &Launcher,
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Result<Ran, String> {
    let mut spec = probe_spec(program);
    spec.args = args.iter().map(|arg| (*arg).into()).collect();
    run_spec(launcher, &spec, b"", timeout).await
}

/// [`run`] for a caller that builds its own `spec`, such as one that scrubs more of the
/// environment. When `spec` pipes stdin, `input` is written to it and it's closed, within the
/// timeout: the way to hand a process a secret, which `ps` would show in its arguments.
pub(crate) async fn run_spec(
    launcher: &Launcher,
    spec: &ProcessSpec,
    input: &[u8],
    timeout: Duration,
) -> Result<Ran, String> {
    let mut process = match launcher.spawn(spec) {
        Ok(process) => process,
        Err(error) => {
            let program = spec.program.to_string_lossy();
            return Err(format!("could not start {program}: {error}"));
        }
    };
    let mut stdout = String::new();
    let mut exit_code = None;
    let mut stderr_tail = String::new();
    let stdin = process.take_stdin();
    let collected = tokio::time::timeout(timeout, async {
        if let Some(mut stdin) = stdin {
            // A process that exits without reading it all is still answered below.
            let _ = stdin.write_all(input).await;
        }
        while let Some(output) = process.next().await {
            match output {
                Output::Line(bytes) => {
                    stdout.push_str(&String::from_utf8_lossy(&bytes));
                    stdout.push('\n');
                }
                Output::Oversized { .. } => {}
                Output::Exited(exit) => {
                    exit_code = exit.info.code;
                    stderr_tail = exit.stderr_tail;
                    break;
                }
            }
        }
    })
    .await;
    if collected.is_ok() {
        Ok(Ran {
            stdout,
            stderr_tail,
            exit_code,
        })
    } else {
        drop(process);
        Err(format!("timed out after {}s", timeout.as_secs()))
    }
}

/// Reads a status command's JSON object, tolerating unknown fields and outright garbage.
/// `signed_in`, `auth_kind`, `plan`, and `version` are read under several plausible key names,
/// since the real shape is undocumented (0004); an unparseable body falls back to 0004's
/// documented convention that exit 0 means signed in and exit 1 means signed out.
fn apply_json_status(detected: &mut DetectedCli, ran: &Ran) {
    let parsed = serde_json::from_str::<Value>(ran.stdout.trim()).ok();
    let Some(Value::Object(map)) = parsed else {
        fallback_from_exit_code(
            detected,
            ran.exit_code,
            "output plxd could not parse as JSON",
        );
        return;
    };
    let signed_in = ["loggedIn", "signedIn", "authenticated", "isAuthenticated"]
        .iter()
        .find_map(|key| map.get(*key))
        .and_then(Value::as_bool);
    detected.signed_in = signed_in.or_else(|| exit_code_signed_in(ran.exit_code));
    detected.version = map
        .get("version")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if detected.signed_in == Some(true) {
        detected.auth_kind = Some(
            ["authType", "authKind", "loginType"]
                .iter()
                .find_map(|key| map.get(*key))
                .and_then(Value::as_str)
                .map_or(AuthKind::Unknown, parse_auth_kind),
        );
        detected.plan = ["subscriptionType", "plan", "tier"]
            .iter()
            .find_map(|key| map.get(*key))
            .and_then(Value::as_str)
            .map(str::to_owned);
    }
}

fn exit_code_signed_in(exit_code: Option<i32>) -> Option<bool> {
    match exit_code {
        Some(0) => Some(true),
        Some(1) => Some(false),
        _ => None,
    }
}

fn fallback_from_exit_code(detected: &mut DetectedCli, exit_code: Option<i32>, why: &str) {
    match exit_code_signed_in(exit_code) {
        Some(signed_in) => detected.signed_in = Some(signed_in),
        None => {
            detected.note = Some(match exit_code {
                Some(code) => format!("exited with code {code}; {why}"),
                None => format!("exited from a signal; {why}"),
            });
        }
    }
}

fn parse_auth_kind(text: &str) -> AuthKind {
    let text = text.to_ascii_lowercase();
    if text.contains("subscription") || text.contains("oauth") || text.contains("login") {
        AuthKind::Subscription
    } else if text.contains("key") || text.contains("token") {
        AuthKind::ApiKey
    } else {
        AuthKind::Unknown
    }
}

/// Where `program` is and its version: all a run's version check needs (0013).
async fn locate(
    launcher: &Launcher,
    cli: CliKind,
    program: &str,
    timeout: Duration,
) -> DetectedCli {
    let Some(path) = resolve(launcher, program) else {
        return not_installed(cli);
    };
    DetectedCli {
        version: read_version(launcher, program, timeout).await,
        ..installed(cli, &path)
    }
}

/// The version `program --version` prints: `2.1.281` in `2.1.281 (Claude Code)`, and `0.157.1` in
/// `codex-cli 0.157.1`.
async fn read_version(launcher: &Launcher, program: &str, timeout: Duration) -> Option<String> {
    let ran = run(launcher, program, &["--version"], timeout).await.ok()?;
    if ran.exit_code != Some(0) {
        return None;
    }
    ran.stdout
        .split_whitespace()
        .find(|word| crate::backend::claude::parse_version(word).is_some())
        .map(str::to_owned)
}

async fn probe_claude(launcher: &Launcher, timeout: Duration) -> DetectedCli {
    let Some(path) = resolve(launcher, "claude") else {
        return not_installed(CliKind::Claude);
    };
    let mut detected = installed(CliKind::Claude, &path);
    match run(launcher, "claude", &["auth", "status"], timeout).await {
        Ok(ran) => apply_json_status(&mut detected, &ran),
        Err(note) => detected.note = Some(note),
    }
    // #156 refuses a worker on a Claude Code older than the sandbox needs, so the version must be
    // known; `auth status` doesn't always report it, and `--version` does.
    if detected.version.is_none() {
        detected.version = read_version(launcher, "claude", timeout).await;
    }
    detected
}

async fn probe_codex(launcher: &Launcher, timeout: Duration) -> DetectedCli {
    let mut detected = locate(launcher, CliKind::Codex, "codex", timeout).await;
    if !detected.installed {
        return detected;
    }
    match run(launcher, "codex", &["login", "status"], timeout).await {
        Ok(ran) => {
            detected.signed_in = exit_code_signed_in(ran.exit_code);
            match detected.signed_in {
                Some(true) => {
                    detected.auth_kind = Some(AuthKind::Subscription);
                    detected.plan = probe_codex_plan(launcher, timeout).await;
                }
                Some(false) => {}
                None => {
                    let hint = ran.stderr_tail.lines().next().unwrap_or_default();
                    detected.note = Some(match ran.exit_code {
                        Some(code) => {
                            format!("`codex login status` exited with code {code}: {hint}")
                        }
                        None => "`codex login status` exited from a signal".to_owned(),
                    });
                }
            }
        }
        Err(note) => detected.note = Some(note),
    }
    detected
}

/// Asks a running `codex app-server` for the signed-in account's plan, over one NDJSON
/// request/response on stdio after its `initialize` handshake, without which it answers "Not
/// initialized" (checked with 0.160.0). Best-effort: any failure, including a malformed reply, is `None`
/// rather than an error, since a subscription's plan is metadata, not a fact plxd depends on.
/// The process is killed once this returns, whether or not it answered in time.
async fn probe_codex_plan(launcher: &Launcher, timeout: Duration) -> Option<String> {
    let mut spec = probe_spec("codex");
    spec.args = vec!["app-server".into()];
    spec.stdin = StdinMode::Piped;
    let mut process = launcher.spawn(&spec).ok()?;
    let plan = tokio::time::timeout(timeout, async {
        let mut stdin = process.take_stdin()?;
        stdin
            .write_all(concat!(
                r#"{"id":0,"method":"initialize","params":{"clientInfo":{"name":"plxd","version":"0"}}}"#,
                "\n",
                r#"{"method":"initialized"}"#,
                "\n",
                r#"{"id":1,"method":"account/read","params":{}}"#,
                "\n",
            ).as_bytes())
            .await
            .ok()?;
        while let Some(output) = process.next().await {
            let Output::Line(bytes) = output else {
                continue;
            };
            let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
                continue;
            };
            if value.get("id").and_then(Value::as_i64) != Some(1) {
                continue;
            }
            return value
                .pointer("/result/account/planType")
                .and_then(Value::as_str)
                .map(str::to_owned);
        }
        None
    })
    .await
    .ok()
    .flatten();
    drop(process);
    plan
}

/// Cursor's account, from the SDK sidecar (0053), not from `agent status`. The SDK reports an
/// email and no subscription tier.
async fn probe_cursor(launcher: &Launcher, timeout: Duration) -> DetectedCli {
    let report = crate::backend::cursor_sdk::inspect(launcher, "cursor", &[], timeout).await;
    DetectedCli {
        cli: CliKind::Cursor,
        installed: report.installed,
        path: report.path,
        version: report.version,
        signed_in: report.signed_in,
        auth_kind: (report.signed_in == Some(true)).then_some(AuthKind::Subscription),
        plan: None,
        note: report.note,
    }
}

/// Runs `gh --version` and `gh auth status --hostname github.com`, never with `--show-token`, so
/// no token is printed, and with prompts off. `gh auth status` exits 0 when signed in and 1 when
/// not. A `gh` in plxd's tools folder is `managed`. What [`crate::github`] is doing is left for it
/// to fill in.
async fn probe_github(launcher: &Launcher, timeout: Duration) -> GithubStatus {
    let path = resolve(launcher, "gh");
    let mut status = GithubStatus {
        installed: path.is_some(),
        version: None,
        signed_in: None,
        account: None,
        note: None,
        managed: path.is_some_and(|path| path.starts_with(launcher.data_dir().tools_dir())),
        installing: false,
        signing_in: None,
        setup_note: None,
        checked_at: Timestamp::now(),
    };
    if !status.installed {
        return status;
    }
    let gh = |args: &[&str]| {
        let mut spec = probe_spec("gh");
        spec.args = args.iter().map(|arg| (*arg).into()).collect();
        spec.inject.set("GH_PROMPT_DISABLED", "1");
        spec
    };
    match run_spec(launcher, &gh(&["--version"]), b"", timeout).await {
        Ok(ran) => status.version = gh_version(&ran.stdout),
        Err(note) => status.note = Some(note),
    }
    // `--active` (gh 2.57.0 and later) checks only the active account, so a stale second one
    // doesn't read as signed out. Older gh refuses the flag.
    let parse = crate::backend::claude::parse_version;
    let active = status
        .version
        .as_deref()
        .is_some_and(|v| parse(v) >= parse("2.57.0"));
    let mut args = vec!["auth", "status", "--hostname", "github.com"];
    if active {
        args.push("--active");
    }
    match run_spec(launcher, &gh(&args), b"", timeout).await {
        Ok(ran) => {
            status.signed_in = exit_code_signed_in(ran.exit_code);
            if status.signed_in == Some(true) {
                // Older gh prints the status to stderr.
                status.account = gh_account(&ran.stdout).or_else(|| gh_account(&ran.stderr_tail));
            } else if status.signed_in.is_none() {
                status.note = Some(match ran.exit_code {
                    Some(code) => format!("`gh auth status` exited with code {code}"),
                    None => "`gh auth status` exited from a signal".to_owned(),
                });
            }
        }
        Err(note) => status.note = Some(note),
    }
    status
}

/// The version in `gh --version`'s first line, such as `2.100.0` in `gh version 2.100.0
/// (2026-09-01)`.
fn gh_version(stdout: &str) -> Option<String> {
    let word = stdout
        .lines()
        .next()?
        .strip_prefix("gh version ")?
        .split_whitespace()
        .next()?;
    crate::backend::claude::parse_version(word).map(|_| word.to_owned())
}

/// The active account's login in `gh auth status`, which lists it first: `Logged in to github.com
/// account octocat (keyring)`, or `Logged in to github.com as octocat (oauth_token)` before gh
/// 2.40.
fn gh_account(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let (_, rest) = line.split_once("Logged in to github.com ")?;
        let rest = rest
            .strip_prefix("account ")
            .or_else(|| rest.strip_prefix("as "))?;
        rest.split_whitespace().next().map(str::to_owned)
    })
}

#[cfg(all(test, unix))]
mod tests;

#[cfg(all(test, windows))]
mod windows_tests {
    use std::time::Duration;

    use parallax_protocol::CliKind;

    use super::CliDetector;
    use crate::backend::process::{Environment, Launcher};
    use crate::paths::DataDir;

    /// A probe starts on Windows, where `/` isn't absolute (PLX-144): a fake `codex.cmd` that
    /// exits 0 to `codex login status` reads as signed in.
    #[tokio::test]
    async fn a_cmd_cli_is_probed() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("codex.cmd"), "@exit 0\r\n").unwrap();
        let mut env = Environment::inherited();
        env.set("PATH", dir.path());
        let launcher = Launcher::new(DataDir::new(dir.path().join("data")).unwrap(), env);
        let probe = CliDetector::new(launcher, Duration::from_secs(10))
            .refresh()
            .await;
        let codex = probe
            .clis
            .iter()
            .find(|cli| cli.cli == CliKind::Codex)
            .unwrap();
        assert_eq!(codex.signed_in, Some(true), "{codex:?}");
        assert_eq!(codex.note, None, "{codex:?}");
    }
}
