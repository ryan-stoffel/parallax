//! The Codex backend: runs the user's own signed-in `codex` CLI headless (0004, PLX-38).
//!
//! plxd runs only threads on Codex (`RunRequest::full_agent`, 0017): a normal thread, an
//! orchestrator's child, or its orchestrator (0042), on `codex app-server` as full Codex, with the
//! user's own configuration, follow-ups, and approval requests. See [`app_server`] and 0035. The
//! `codex exec` worker 0013 described is gone (PLX-396).
//!
//! # Images
//!
//! The prompt's images (PLX-191) are files in a folder of their own in the data folder's `tmp/`,
//! which [`write_images`] makes and the thread deletes once it has left its app-server. The model
//! sees plxd's temp path, never the user's file name, which plxd never gets.
//!
//! # Credentials
//!
//! Every run drops inherited variables starting with [`SCRUBBED_PREFIXES`], which could pick
//! Codex's credentials, endpoint, or configuration folder. A subscription then gets only its
//! account's `CODEX_HOME`, if it has one.

pub mod app_server;
#[cfg(test)]
mod tests;

use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use tempfile::TempDir;

use super::commands::{self, CommandsProbe};
use super::event::FailureKind;
use super::limits::{self, LimitsProbe};
use super::namer::{self, NameProbe};
use super::process::{Environment, Launcher, Process};
use super::{
    AgentEffort, AgentPermission, Backend, Capabilities, ImageMediaType, Overrides, PromptImage,
    Rewind, RunRequest, StartError, Started, check_argument,
};
use crate::images;

/// The CLI's program name, looked up on the launcher's `PATH`.
pub const PROGRAM: &str = "codex";

/// The oldest Codex plxd starts, which the runner checks before it starts a run (0013).
pub const WORKER_MIN_VERSION: &str = "0.157.1";

/// The reasoning efforts a run may ask for: every level (checked with the default model on
/// codex-cli 0.157.1).
const EFFORTS: &[AgentEffort] = &[
    AgentEffort::Low,
    AgentEffort::Medium,
    AgentEffort::High,
    AgentEffort::Xhigh,
    AgentEffort::Max,
];

/// The context windows a run may ask for, in tokens: codex-cli 0.159.3's catalog gives its
/// models 272k by default, and all but `gpt-5.5` up to 872k through `model_context_window`.
const CONTEXT_WINDOWS: &[u32] = &[272_000, 872_000];

/// Prefixes of inherited variables no run gets: `OpenAI`'s and Codex's credentials, endpoints,
/// and configuration (`OPENAI_API_KEY`, `OPENAI_BASE_URL`, `CODEX_API_KEY`, `CODEX_HOME`, ...).
pub const SCRUBBED_PREFIXES: &[&str] = &["OPENAI_", "CODEX_"];

/// The variable that picks a second account's configuration folder.
pub const CONFIG_DIR_ENV: &str = "CODEX_HOME";

/// A [`Backend`] that runs Codex.
#[derive(Clone, Debug)]
pub struct CodexBackend {
    launcher: Launcher,
    overrides: Overrides,
    /// Its threads' shared app-servers, one per login (0060).
    servers: app_server::Servers,
}

impl CodexBackend {
    /// A backend that starts `codex` through `launcher`.
    #[must_use]
    pub fn new(launcher: Launcher) -> Self {
        Self {
            launcher,
            overrides: Overrides::default(),
            servers: app_server::Servers::default(),
        }
    }

    /// Runs as a provider instance (0040): its name, program, `CODEX_HOME`, arguments after
    /// `app-server`, and variables.
    #[must_use]
    pub fn with_overrides(mut self, overrides: Overrides) -> Self {
        self.overrides = overrides;
        self
    }

    /// `codex app-server` in `cwd` on this backend's login, and the input that initializes it and
    /// then asks `method` as [`commands::LIST_ID`], for a probe.
    fn app_server_probe(
        &self,
        cwd: &Path,
        method: &str,
        params: &Value,
    ) -> Result<(Process, Vec<Value>), StartError> {
        let home = self.overrides.home.as_deref();
        let spec = app_server::spec(&self.launcher, &self.overrides, cwd, home);
        let input = vec![
            commands::request(1, "initialize", &app_server::initialize_params()),
            json!({"jsonrpc": "2.0", "method": "initialized"}),
            commands::request(commands::LIST_ID, method, params),
        ];
        Ok((self.launcher.spawn(&spec)?, input))
    }
}

/// Codex's `model_reasoning_effort` for `effort`.
///
/// # Errors
///
/// [`StartError::Unsupported`] for an effort this version doesn't know.
pub fn effort_level(effort: AgentEffort) -> Result<&'static str, StartError> {
    super::effort_level(effort, "Codex has no such reasoning effort")
}

/// The arguments that keep `codex exec` from starting the user's MCP servers, for a CLI started with
/// `env`: plugins off, and each server in its `config.toml` off by name, since
/// `-c mcp_servers={}` stops none (codex-cli 0.180.0). A config that can't be read adds no names.
fn no_servers(env: &Environment) -> Vec<OsString> {
    let mut args: Vec<OsString> = vec!["-c".into(), "features.plugins=false".into()];
    let config = config_home(env)
        .and_then(|home| std::fs::read_to_string(home.join("config.toml")).ok())
        .unwrap_or_default();
    for name in server_names(&config) {
        args.extend([
            "-c".into(),
            format!("mcp_servers.{name}.enabled=false").into(),
        ]);
    }
    args
}

/// The configuration folder of a Codex started with `env`: its `CODEX_HOME`, else `~/.codex`.
fn config_home(env: &Environment) -> Option<PathBuf> {
    let folder = |name: &str| {
        env.get(name)
            .filter(|dir| !dir.is_empty())
            .map(PathBuf::from)
    };
    folder(CONFIG_DIR_ENV).or_else(|| {
        // Windows' home folder doesn't come from `HOME`.
        let home = if cfg!(windows) { None } else { folder("HOME") };
        Some(home.or_else(std::env::home_dir)?.join(".codex"))
    })
}

/// The MCP servers with a `[mcp_servers.NAME]` line in `config`, a `config.toml`. Codex refuses the
/// whole call for a name it can't match, so a quoted or dotted name is left out, and so is a line
/// inside a multi-line string.
fn server_names(config: &str) -> Vec<&str> {
    let mut names = Vec::new();
    let mut in_string = false;
    for line in config.lines() {
        let name = line
            .trim_start()
            .strip_prefix("[mcp_servers.")
            .and_then(|rest| rest.split_once(']'))
            .map(|(name, _)| name);
        if let Some(name) = name
            && !in_string
            && !name.is_empty()
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            names.push(name);
        }
        let quotes = line.matches("\"\"\"").count() + line.matches("'''").count();
        in_string ^= quotes % 2 == 1;
    }
    names
}

/// Writes `images` as files into a new folder in `dir` (plxd's data folder's `tmp/`), named by
/// their order and file type, and returns the folder, which deletes them when dropped, with their
/// paths. `None` for no images. Only the folder's owner may open it (0700).
///
/// # Errors
///
/// If an image isn't base64, or `dir` or a file can't be written.
pub fn write_images(
    dir: &Path,
    images: &[PromptImage],
) -> io::Result<Option<(TempDir, Vec<PathBuf>)>> {
    if images.is_empty() {
        return Ok(None);
    }
    std::fs::create_dir_all(dir)?;
    let mut builder = tempfile::Builder::new();
    builder.prefix("codex-images-");
    #[cfg(unix)]
    builder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700));
    let folder = builder.tempdir_in(dir)?;
    let mut paths = Vec::with_capacity(images.len());
    for (n, image) in (1..).zip(images) {
        let bytes = images::decode(&image.data).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("image {n} isn't base64"),
            )
        })?;
        let extension = match image.media_type {
            ImageMediaType::Png => "png",
            ImageMediaType::Jpeg => "jpg",
            ImageMediaType::Gif => "gif",
            ImageMediaType::Webp => "webp",
            ImageMediaType::Html | ImageMediaType::Webm | ImageMediaType::Unknown => "bin",
        };
        let path = folder.path().join(format!("{n}.{extension}"));
        std::fs::write(&path, bytes)?;
        paths.push(path);
    }
    Ok(Some((folder, paths)))
}

/// The failure a failed turn's message points to. Codex often reports only the message, so
/// routing's fallback (0012) depends on these phrases: an HTTP 401, or a login that has to be
/// made again, is [`FailureKind::NotSignedIn`]; a usage limit, quota, or rate limit, or a plain
/// HTTP 429 that outlasted Codex's retries ("exceeded retry limit, last status: 429 Too Many
/// Requests"), is [`FailureKind::RateLimited`]. A plan that doesn't include Codex ("upgrade to
/// Plus") stays a [`FailureKind::VendorError`], so it isn't quietly billed to a paid key instead.
pub(super) fn classify(message: &str) -> FailureKind {
    let lower = message.to_lowercase();
    let any = |phrases: &[&str]| phrases.iter().any(|phrase| lower.contains(phrase));
    if any(&[
        "401 unauthorized",
        "not logged in",
        "sign in again",
        "signing in again",
    ]) {
        FailureKind::NotSignedIn
    } else if any(&[
        "usage limit",
        "rate limit",
        "too many requests",
        "quota exceeded",
        "out of credits",
        "spend cap",
    ]) {
        FailureKind::RateLimited
    } else {
        FailureKind::VendorError
    }
}

impl Backend for CodexBackend {
    fn name(&self) -> &str {
        self.overrides.name.as_deref().unwrap_or(PROGRAM)
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            // A thread on app-server runs in Codex's own mode sandbox, not 0013's.
            worker_sandbox: false,
            fork: true,
            rewind: true,
            resume_at: false,
            // Each `turn/start` takes a model and mode ([`app_server`]).
            switch_in_session: true,
        }
    }

    fn efforts(&self) -> &'static [AgentEffort] {
        EFFORTS
    }

    /// A thread's modes ([`app_server::mode`]).
    fn full_thread(&self) -> bool {
        true
    }

    fn cli(&self) -> Option<parallax_protocol::CliKind> {
        Some(parallax_protocol::CliKind::Codex)
    }

    fn permissions(&self) -> &[AgentPermission] {
        app_server::PERMISSIONS
    }

    fn context_windows(&self) -> &'static [u32] {
        CONTEXT_WINDOWS
    }

    fn fast_mode(&self) -> bool {
        true
    }

    /// A failed `thread/resume` starts a new thread ([`app_server`]).
    fn resume_fallback(&self) -> bool {
        true
    }

    /// `codex app-server` on the default login, asked for `skills/list` ([`commands::codex`]).
    fn commands(&self, cwd: &Path) -> Result<Option<CommandsProbe>, StartError> {
        let params = json!({"cwds": [cwd]});
        let (process, input) = self.app_server_probe(cwd, "skills/list", &params)?;
        Ok(Some(CommandsProbe {
            process,
            input,
            parse: commands::codex,
        }))
    }

    /// `codex app-server` on this backend's login, asked for `account/rateLimits/read`
    /// ([`limits::codex`]).
    fn limits(&self, cwd: &Path) -> Result<Option<LimitsProbe>, StartError> {
        let (process, input) =
            self.app_server_probe(cwd, "account/rateLimits/read", &json!(null))?;
        Ok(Some(LimitsProbe {
            process,
            input,
            parse: limits::codex,
        }))
    }

    /// `codex exec` on this backend's login, ephemeral and read-only, answering in the shape of
    /// the schema in `dir` ([`namer::codex`]). The instance's arguments are `app-server`'s,
    /// so it gets only its program and variables. The user's MCP servers stay off
    /// (`no_servers`), unless Codex exits over those arguments: a wrapper can pick another home, and
    /// a managed configuration can pin plugins on. Then it runs once more without them.
    fn namer(
        &self,
        dir: &Path,
        model: &str,
        effort: Option<AgentEffort>,
    ) -> Result<Option<NameProbe>, StartError> {
        check_argument("model", model)?;
        let home = self.overrides.home.as_deref();
        let mut spec = app_server::spec(&self.launcher, &self.overrides, dir, home);
        let schema = dir.join(namer::SCHEMA_FILE);
        spec.args = vec![
            "exec".into(),
            "--ephemeral".into(),
            "--skip-git-repo-check".into(),
            "-s".into(),
            "read-only".into(),
            "--json".into(),
            "--model".into(),
            model.into(),
        ];
        let parse = if schema.exists() {
            spec.args.extend(["--output-schema".into(), schema.into()]);
            namer::codex
        } else {
            namer::codex_text
        };
        if let Some(effort) = effort {
            let level = effort_level(effort)?;
            spec.args.extend([
                "--config".into(),
                format!("model_reasoning_effort=\"{level}\"").into(),
            ]);
        }
        let mut fallback = spec.clone();
        fallback.args.push("-".into());
        let env = self.launcher.environment(&spec);
        spec.args.extend(no_servers(&env));
        spec.args.push("-".into());
        Ok(Some(NameProbe {
            process: self.launcher.spawn(&spec)?,
            parse,
            fallback: Some((self.launcher.clone(), fallback)),
        }))
    }

    fn start(&self, request: RunRequest) -> Result<Started, StartError> {
        if !request.full_agent() {
            return Err(StartError::Unsupported(
                "plxd runs only threads and orchestrators on Codex (decisions 0035, 0042)".into(),
            ));
        }
        app_server::start(&self.launcher, &self.overrides, &self.servers, request)
    }

    fn rewind(
        &self,
        rewind: Rewind,
    ) -> std::pin::Pin<Box<dyn Future<Output = Result<String, String>> + Send>> {
        let (launcher, overrides, servers) = (
            self.launcher.clone(),
            self.overrides.clone(),
            std::sync::Arc::clone(&self.servers),
        );
        Box::pin(async move { app_server::revert(&launcher, &overrides, &servers, rewind).await })
    }
}
