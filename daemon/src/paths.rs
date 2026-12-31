//! Where plxd keeps its files.
//!
//! Everything lives in one data folder (0009, 0023), which the editor shares:
//! `~/.parallax` (`%USERPROFILE%\.parallax` on Windows), or the older OS folder where the store is
//! still there (see [`DataDir::default_location`]). `serve` moves that folder to `~/.parallax` on
//! macOS and Linux, and leaves a symlink where it was (see [`move_to_default`]). plxd's own entries are:
//!
//! - `plxd.sock`: the socket, unless its path is too long (see [`DataDir::socket_path`]). Windows
//!   listens on a named pipe instead, so there it isn't in the folder.
//! - `plxd.lock`: locked (`flock`, or `LockFileEx` on Windows) while a `plxd serve` runs. It
//!   contains that process's pid.
//! - `plxd.sqlite3`: the project store and the event log, with SQLite's `-wal` and `-shm` files
//!   next to it.
//! - `worktrees/`: agent runs' git worktrees (#154), and `context/`: shared context (#155).
//! - `integration/` and `coordinators/`: each orchestrator's integration worktree (0045) and its
//!   orchestrator's detached worktree (0042).
//! - `left-out/`: for a thread's worktree, the files a revert left out of its work (PLX-2060).
//! - `tmp/`: files plxd writes for a run and deletes when it ends, such as a Claude worker's
//!   `CLAUDE_ENV_FILE` (PLX-126) and a Codex thread's prompt images (PLX-191). See
//!   [`DataDir::temp_dir`].
//! - `tools/`: CLIs plxd installs itself: `gh` (`tools/gh/`, PLX-423), and on Linux the `bwrap`
//!   and `socat` a release plxd carries (`tools/sandbox/`, PLX-895). See [`DataDir::tools_dir`].
//!   `tools/gh-shim/` holds the `gh` shim agents run, and `github-budget.json` the GitHub quota it
//!   checks (PLX-1023, [`gh_shim`](crate::gh_shim)).
//! - `logs/plxd.log`: the log, and `logs/connect/`: a file for each computer this one dials, with a
//!   line per try (PLX-1996, [`attempt`](crate::attempt)).
//! - `ci-logs/`: failed CI jobs' log excerpts, one file per head commit and job (PLX-1019). See
//!   [`DataDir::ci_logs_dir`].
//!
//! - `secrets/`: secrets the user gave an agent's commands, `<run>/<id>`, each deleted after 24
//!   hours (0098). See [`secret_files_dir`].
//!
//! One folder is outside it: `/tmp/parallax-<hash>/`, which holds each worker run's own temp folder
//! (PLX-130). See [`DataDir::run_temp_roots`].
//!
//! `--data-dir` or [`DATA_DIR_ENV`] moves the whole folder. Every subcommand that reaches the
//! socket must resolve the folder and the socket path with [`DataDir`], so that `serve` and
//! `attach` always agree. Every process plxd starts is built with [`DataDir::command`], which
//! passes the folder on, so a `plxd` that an agent runs reaches the same socket.

use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

use parallax_protocol::{RunId, ScopeId};

/// The environment variable that sets the data folder when `--data-dir` is not given.
pub const DATA_DIR_ENV: &str = "PLXD_DATA_DIR";

/// The longest socket path the OS accepts: `sun_path` holds 104 bytes on macOS, including the
/// final NUL.
#[cfg(target_os = "macos")]
pub const MAX_SOCKET_PATH_BYTES: usize = 103;
/// The longest socket path the OS accepts: `sun_path` holds 108 bytes on Linux, including the
/// final NUL.
#[cfg(target_os = "linux")]
pub const MAX_SOCKET_PATH_BYTES: usize = 107;

/// The data folder under the home folder.
const DEFAULT_DATA_DIR: &str = ".parallax";

/// `secrets/` in data folder `data_dir`: what `request_secret` wrote for shell commands (0098).
#[must_use]
pub fn secrets_root(data_dir: &Path) -> PathBuf {
    data_dir.join("secrets")
}

/// The folder of run `run`'s secret files in data folder `data_dir`, the only one of them its
/// sandbox can read.
#[must_use]
pub fn secret_files_dir(data_dir: &Path, run: RunId) -> PathBuf {
    secrets_root(data_dir).join(run.to_string())
}

/// The data folder's [`DataDir::uploads_dir`], by name.
pub const UPLOADS_DIR: &str = "uploads";
/// How the folder of a guest's file (0108) in `uploads/` starts, before its id. The app's
/// `isGuestFile` knows it, and draws no preview of a PDF there by itself.
pub const GUEST_UPLOAD: &str = "guest-";

/// Where in the data folder a Linux plxd built with its own `bwrap` and `socat` puts them for
/// Claude Code's worker sandbox (PLX-895, `linux_sandbox::bundled_dir`).
pub const SANDBOX_TOOLS_DIR: &str = "tools/sandbox";

/// The store's name in the data folder.
const STORE_FILE: &str = "plxd.sqlite3";

/// Whether `path` is the `legacy` folder's link to `default`.
fn links_to_default(path: &Path, legacy: &Path, default: &Path) -> bool {
    path == legacy
        && path.is_symlink()
        && std::fs::canonicalize(path).ok() == std::fs::canonicalize(default).ok()
}

/// `default`, unless only the `legacy` folder has a store. Other things create `default`, such as
/// New Repository's `projects/`, so the folder existing doesn't make it the data folder (PLX-1262).
fn pick_default(default: PathBuf, legacy: Option<PathBuf>) -> PathBuf {
    match legacy {
        Some(legacy) if !default.join(STORE_FILE).exists() && legacy.join(STORE_FILE).exists() => {
            legacy
        }
        _ => default,
    }
}

/// Where versions before `~/.parallax` kept the data folder: `~/Library/Application Support/parallax`
/// on macOS, `$XDG_DATA_HOME/parallax` (when absolute) or `~/.local/share/parallax` on Linux, and
/// `%LOCALAPPDATA%\parallax` on Windows.
fn legacy_location(home: &Path) -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        return Some(home.join("Library/Application Support/parallax"));
    }
    if cfg!(windows) {
        return std::env::var_os("LOCALAPPDATA").map(|local| Path::new(&local).join("parallax"));
    }
    let data_home = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| home.join(".local/share"));
    Some(data_home.join("parallax"))
}

/// Where [`move_to_default`] keeps what `~/.parallax` held while the older folder takes its place.
#[cfg(unix)]
const ASIDE_NAME: &str = ".parallax.pre-move";

/// The folder in `~/.parallax` for what the older folder also had a copy of, which wins.
#[cfg(unix)]
const COLLISIONS_DIR: &str = "pre-move";

/// The data folder to use: `data_dir`, unless it is the older OS folder with the only store, which
/// this moves to `~/.parallax`. A symlink takes its place, so the absolute paths in events, in
/// git's worktree links, and in agents' sessions still work. Only the store's worktree and repo
/// paths, which running code compares with real paths, change (PLX-1264).
/// The service's plist names that link until its next `service install --replace`, and
/// [`DataDir::resolve`] follows it. It holds the folder's instance lock during the move, and leaves a folder
/// another `serve` runs in where it is.
///
/// # Errors
///
/// If the rename or the symlink fails, as a rename to another volume does. Everything is put back,
/// so the caller keeps using `data_dir`.
#[cfg(unix)]
pub fn move_to_default(data_dir: &DataDir) -> io::Result<DataDir> {
    let Some(home) = std::env::home_dir().filter(|home| home.is_absolute()) else {
        return Ok(data_dir.clone());
    };
    let default = home.join(DEFAULT_DATA_DIR);
    if legacy_location(&home).as_deref() != Some(data_dir.root()) {
        return Ok(data_dir.clone());
    }
    if data_dir.root().is_symlink() {
        return Ok(data_dir.clone());
    }
    let Some(_held) = crate::server::lock_for_move(data_dir) else {
        return Ok(data_dir.clone());
    };
    // Another `serve` may have moved it before the lock was free.
    if data_dir.root().is_symlink() {
        return DataDir::resolve(Some(data_dir.root()));
    }
    if !data_dir.store_file().exists() || default.join(STORE_FILE).exists() {
        return Ok(data_dir.clone());
    }
    // Read before the folder is only a link.
    let real_legacy = std::fs::canonicalize(data_dir.root())?;
    move_folder(data_dir.root(), &default)?;
    let moved = DataDir::new(default)?;
    if let Err(error) = move_stored_paths(data_dir.root(), &real_legacy, &moved) {
        // Those paths still resolve through the link.
        eprintln!("plxd: couldn't update the store's paths after the move: {error}");
    }
    Ok(moved)
}

/// Points the store's paths under the older folder at `to`. With a link in the home folder's path,
/// the store has both spellings: worktrees under the data folder as given, and repositories' real
/// paths.
#[cfg(unix)]
fn move_stored_paths(
    legacy: &Path,
    real_legacy: &Path,
    to: &DataDir,
) -> Result<(), parallax_store::StoreError> {
    let real_to = std::fs::canonicalize(to.root())?;
    let mut store = parallax_store::Store::open(to.store_file())?;
    for (from, to) in [(legacy, to.root()), (real_legacy, real_to.as_path())] {
        if let (Some(from), Some(to)) = (from.to_str(), to.to_str()) {
            store.move_paths(from, to)?;
        }
    }
    Ok(())
}

/// Renames `legacy` to `default` and leaves a symlink at `legacy`, with what `default` held kept
/// inside it. A rename that fails, such as to another volume, puts everything back.
///
/// ponytail: a crash between the rename and the symlink, two syscalls apart, leaves old paths
/// without their link. Add a check at start if a report ever shows one.
#[cfg(unix)]
fn move_folder(legacy: &Path, default: &Path) -> io::Result<()> {
    let aside = default.with_file_name(ASIDE_NAME);
    if default.exists() {
        std::fs::rename(default, &aside)?;
    }
    let moved = std::fs::rename(legacy, default).and_then(|()| {
        std::os::unix::fs::symlink(default, legacy).inspect_err(|_| {
            let _ = std::fs::rename(default, legacy);
        })
    });
    if let Err(error) = moved {
        if aside.exists() {
            std::fs::rename(&aside, default)?;
        }
        return Err(error);
    }
    // The move stands by now, so a failure here only leaves those files in `aside`.
    if aside.exists()
        && let Err(error) = merge_aside(&aside, default)
    {
        eprintln!(
            "plxd: couldn't move everything back from {}: {error}",
            aside.display()
        );
    }
    Ok(())
}

/// Moves `aside`'s entries into `default`, and those whose names `default` already has into
/// [`COLLISIONS_DIR`] there, then removes `aside`.
#[cfg(unix)]
fn merge_aside(aside: &Path, default: &Path) -> io::Result<()> {
    for entry in std::fs::read_dir(aside)? {
        let entry = entry?;
        let mut to = default.join(entry.file_name());
        if to.symlink_metadata().is_ok() {
            let collisions = default.join(COLLISIONS_DIR);
            std::fs::create_dir_all(&collisions)?;
            to = collisions.join(entry.file_name());
        }
        std::fs::rename(entry.path(), to)?;
    }
    std::fs::remove_dir(aside)
}

/// Where desktop apps such as Cursor and Claude keep their files: `~/Library/Application Support`
/// on macOS, `%APPDATA%` on Windows, and `$XDG_CONFIG_HOME` (when absolute) or `~/.config` on
/// Linux.
pub(crate) fn app_config_dir() -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        return Some(std::env::home_dir()?.join("Library/Application Support"));
    }
    if cfg!(windows) {
        return std::env::var_os("APPDATA").map(PathBuf::from);
    }
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| std::env::home_dir().map(|home| home.join(".config")))
}

#[cfg(target_os = "macos")]
const GETCONF: &str = "/usr/bin/getconf";

/// plxd's data folder, as an absolute path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DataDir {
    root: PathBuf,
}

impl DataDir {
    /// The data folder at `path`.
    ///
    /// A relative path is taken from the current directory. Symlinks are not resolved, and `.`
    /// components and trailing slashes are dropped, so every spelling of a folder names the same
    /// socket.
    ///
    /// # Errors
    ///
    /// If `path` is empty, or the current directory is needed and can't be read.
    pub fn new(path: impl AsRef<Path>) -> io::Result<Self> {
        let absolute = std::path::absolute(path)?;
        Ok(Self {
            root: absolute.components().collect(),
        })
    }

    /// The data folder for Parallax (0023): `~/.parallax`, with `%USERPROFILE%\.parallax` on Windows.
    /// A computer whose store is only in the folder older versions used keeps using that one until
    /// `serve` moves it ([`move_to_default`]): see [`legacy_location`].
    ///
    /// # Errors
    ///
    /// If the home folder is unknown.
    pub fn default_location() -> io::Result<Self> {
        let home = std::env::home_dir()
            .filter(|home| home.is_absolute())
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "the home folder is unknown"))?;
        Self::new(pick_default(
            home.join(DEFAULT_DATA_DIR),
            legacy_location(&home),
        ))
    }

    /// `path` if given, which is `--data-dir` or [`DATA_DIR_ENV`], else the default location. A
    /// `path` that is the link [`move_to_default`] left, as the service's plist names until its
    /// next `service install --replace`, means `~/.parallax`.
    ///
    /// # Errors
    ///
    /// See [`DataDir::new`] and [`DataDir::default_location`].
    pub fn resolve(path: Option<&Path>) -> io::Result<Self> {
        let Some(path) = path else {
            return Self::default_location();
        };
        let given = Self::new(path)?;
        let moved = std::env::home_dir().and_then(|home| {
            let default = home.join(DEFAULT_DATA_DIR);
            links_to_default(given.root(), &legacy_location(&home)?, &default).then_some(default)
        });
        moved.map_or(Ok(given), Self::new)
    }

    /// `path`, which an old message may name, under this folder if it is under the link
    /// [`move_to_default`] left, for checks that compare paths without following links.
    #[must_use]
    pub fn current_path(&self, path: &str) -> PathBuf {
        let inside = std::env::home_dir()
            .and_then(|home| legacy_location(&home))
            .filter(|legacy| links_to_default(legacy, legacy, &self.root))
            .and_then(|legacy| Some(self.root.join(Path::new(path).strip_prefix(legacy).ok()?)));
        inside.unwrap_or_else(|| path.into())
    }

    /// The folder itself.
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// `plxd.lock`, which a running `serve` holds locked.
    #[must_use]
    pub fn lock_file(&self) -> PathBuf {
        self.root.join("plxd.lock")
    }

    /// `plxd.sqlite3`, the project store.
    #[must_use]
    pub fn store_file(&self) -> PathBuf {
        self.root.join(STORE_FILE)
    }

    /// `logs/plxd.log`.
    #[must_use]
    pub fn log_file(&self) -> PathBuf {
        self.root.join("logs").join("plxd.log")
    }

    /// `tmp/`: files plxd writes for a run and deletes when the run ends, such as a Claude
    /// worker's `CLAUDE_ENV_FILE` (PLX-126) and a Codex thread's prompt images (PLX-191), and
    /// `serve` sweeps at startup. No worker's commands can write them or read another run's,
    /// since the data folder is unreadable to every worker (0013).
    #[must_use]
    pub fn temp_dir(&self) -> PathBuf {
        self.root.join("tmp")
    }

    /// Where each worker run gets its own temp folder (PLX-130), in order: `/tmp/parallax-<hash>`,
    /// then `parallax-<hash>` in `$TMPDIR`, for when `/tmp` can't be written, such as inside a
    /// worker's sandbox running plxd's own tests. `<hash>` is the socket fallback's, so each
    /// plxd has its own. They are outside the data folder because the path has to be short:
    /// Claude Code gives a worker's commands `$CLAUDE_CODE_TMPDIR/claude-<uid>` as `TMPDIR` only
    /// when that fits in 44 bytes. Windows, which runs no workers (0023), has only the second.
    #[must_use]
    pub fn run_temp_roots(&self) -> Vec<PathBuf> {
        let name = format!("parallax-{}", self.hash(4));
        let mut roots = vec![std::env::temp_dir().join(&name)];
        if cfg!(unix) {
            roots.insert(0, Path::new("/tmp").join(&name));
        }
        roots.dedup();
        roots
    }

    /// `tools/`: CLIs plxd installs itself, each in a folder of its own, such as `gh/` with
    /// `bin/gh` (PLX-423, 0050). Installs unpack into a temp folder inside it and are renamed into
    /// place.
    #[must_use]
    pub fn tools_dir(&self) -> PathBuf {
        self.root.join("tools")
    }

    /// `uploads/`: files attached to messages (PLX-779, 0071), each in a folder of its own, which
    /// is `<id>.partial` while its pieces arrive (0074). A worker's sandbox may read it, though
    /// the rest of the data folder stays unreadable.
    #[must_use]
    pub fn uploads_dir(&self) -> PathBuf {
        self.root.join(UPLOADS_DIR)
    }

    /// `ci-logs/`: `pr/failureLog`'s cache (PLX-1019), `<head sha>/<job id>.log`, each the
    /// trimmed log of a failed CI job.
    #[must_use]
    pub fn ci_logs_dir(&self) -> PathBuf {
        self.root.join("ci-logs")
    }

    /// The folder holding every project's shared context (0005, #155): `context/` in the data
    /// folder.
    #[must_use]
    pub fn context_root(&self) -> PathBuf {
        self.root.join("context")
    }

    /// One project's shared context folder: `context/<project-id>/` in the data folder. The
    /// runner (#156) makes it writable for the project's workers.
    #[must_use]
    pub fn context_dir(&self, project: ScopeId) -> PathBuf {
        self.context_root().join(project.to_string())
    }

    /// A command for `program` with [`DATA_DIR_ENV`] set to this folder.
    ///
    /// Every process plxd starts is built with it, so a `plxd attach` or `plxd mcp` that an
    /// agent starts reaches this plxd's socket even when `serve` was given `--data-dir`.
    /// (Setting the variable on plxd's own environment instead is `unsafe` in Rust 2024.)
    #[must_use]
    pub fn command(&self, program: impl AsRef<OsStr>) -> Command {
        let mut command = Command::new(program);
        command.env(DATA_DIR_ENV, &self.root);
        command
    }

    /// Where the socket goes.
    ///
    /// That is `plxd.sock` in the data folder, unless that path is longer than
    /// [`MAX_SOCKET_PATH_BYTES`], which on macOS happens when the home folder's path is longer
    /// than 56 bytes. Then it is `plxd-<hash>.sock` in a per-user, 0700 folder (0023): the one
    /// `getconf DARWIN_USER_TEMP_DIR` prints on macOS, and `$XDG_RUNTIME_DIR` on Linux. `<hash>`
    /// is the first 8 hex digits of the SHA-256 of the data folder's path, as [`DataDir::root`]
    /// spells it.
    ///
    /// # Errors
    ///
    /// When the fallback is needed and its folder can't be found, or the fallback path is too
    /// long too.
    #[cfg(unix)]
    pub fn socket_path(&self) -> io::Result<SocketPath> {
        let default = self.root.join("plxd.sock");
        if fits(&default) {
            return Ok(SocketPath {
                path: default,
                fallback: false,
            });
        }
        let path = fallback_socket_dir()?.join(format!("plxd-{}.sock", self.hash(4)));
        if !fits(&path) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!(
                    "the socket path {} is longer than {MAX_SOCKET_PATH_BYTES} bytes",
                    path.display()
                ),
            ));
        }
        Ok(SocketPath {
            path,
            fallback: true,
        })
    }

    /// The named pipe `serve` listens on (0023): `\\.\pipe\plxd-<hash>`, where `<hash>` is the
    /// first 16 hex digits of the SHA-256 of the data folder's path. Pipe names share one
    /// machine-wide namespace, hence twice the digits of the socket's fallback name. Only this
    /// user may connect; see [`crate::transport`].
    ///
    /// # Errors
    ///
    /// Never; the `Result` matches the Unix version.
    #[cfg(windows)]
    pub fn socket_path(&self) -> io::Result<SocketPath> {
        Ok(SocketPath {
            path: PathBuf::from(format!(r"\\.\pipe\plxd-{}", self.hash(8))),
            fallback: false,
        })
    }

    /// The first `bytes` bytes of the SHA-256 of the folder's path, in hex. On Windows, the path's
    /// bytes are its WTF-8 encoding, which is UTF-8 for any path that is valid Unicode.
    fn hash(&self, bytes: usize) -> String {
        crate::sha256_hex(self.root.as_os_str().as_encoded_bytes())[..bytes * 2].to_owned()
    }
}

// No safe wrapper for confstr(_CS_DARWIN_USER_TEMP_DIR) exists, and the workspace denies unsafe
// code, so this asks getconf, as 0007 spells the rule. Only long home folders get here.
#[cfg(target_os = "macos")]
fn fallback_socket_dir() -> io::Result<PathBuf> {
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;

    let output = Command::new(GETCONF).arg("DARWIN_USER_TEMP_DIR").output()?;
    let mut dir = output.stdout;
    while dir.last() == Some(&b'\n') {
        dir.pop();
    }
    if !output.status.success() || !dir.starts_with(b"/") {
        return Err(io::Error::other(format!(
            "`{GETCONF} DARWIN_USER_TEMP_DIR` failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    Ok(PathBuf::from(OsString::from_vec(dir)))
}

// logind deletes the runtime folder at the last logout, while a `serve` that attach started keeps
// running, which is why it is only the fallback (0023). The server's check that rebinds a missing
// socket covers that.
#[cfg(target_os = "linux")]
fn fallback_socket_dir() -> io::Result<PathBuf> {
    std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                format!(
                    "the socket path in the data folder is longer than {MAX_SOCKET_PATH_BYTES} \
                     bytes, and XDG_RUNTIME_DIR isn't set to an absolute path for the fallback"
                ),
            )
        })
}

/// Where the socket goes, from [`DataDir::socket_path`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SocketPath {
    /// The socket's path, or on Windows the pipe's name.
    pub path: PathBuf,
    /// Whether this is the fallback in the per-user temporary or runtime folder. macOS deletes
    /// old files there, and logind deletes the runtime folder at the last logout, so the server
    /// checks that the socket still exists. Never on Windows.
    pub fallback: bool,
}

#[cfg(unix)]
fn fits(path: &Path) -> bool {
    path.as_os_str().len() <= MAX_SOCKET_PATH_BYTES
}

/// `path` as Windows programs and the vendors' sandbox settings spell it, without the verbatim
/// `\\?\` prefix that [`Path::canonicalize`] puts on every path on Windows (PLX-109): `\\?\C:\x`
/// becomes `C:\x`, and `\\?\UNC\server\share\x` becomes `\\server\share\x`. A path without the
/// prefix is returned as it is, and so is every path on macOS and Linux.
///
/// A long path keeps its plain spelling: Rust's standard library puts the prefix back itself when
/// a path is too long for the Win32 limit.
///
/// `None` if only a verbatim path can name it, since removing the prefix would name another file:
/// a volume with no drive letter (`\\?\Volume{...}`), a device (`\\.\`), a drive's volume itself
/// (`\\?\C:`, not its root folder `\\?\C:\`), a UNC path with no share, or a component that ends
/// in a dot or a space, is `.` or `..`, holds a `/` or `:`, or is a reserved device name such as
/// `CON` or `NUL.txt`.
#[must_use]
pub fn without_verbatim_prefix(path: &Path) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        windows_plain(path)
    }
    #[cfg(not(windows))]
    {
        Some(path.to_owned())
    }
}

#[cfg(windows)]
fn windows_plain(path: &Path) -> Option<PathBuf> {
    use std::ffi::OsString;
    use std::path::{Component, Prefix};

    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Some(path.to_owned());
    };
    let mut plain = match prefix.kind() {
        Prefix::Disk(_) | Prefix::UNC(..) => return Some(path.to_owned()),
        Prefix::Verbatim(_) | Prefix::DeviceNS(_) => return None,
        // `\\?\C:` is the volume, and `C:\` its root folder.
        Prefix::VerbatimDisk(_) if path.as_os_str().len() == prefix.as_os_str().len() => {
            return None;
        }
        Prefix::VerbatimDisk(letter) => PathBuf::from(format!("{}:\\", char::from(letter))),
        Prefix::VerbatimUNC(server, share) if server.is_empty() || share.is_empty() => {
            return None;
        }
        Prefix::VerbatimUNC(server, share) => {
            let mut root = OsString::from(r"\\");
            root.push(server);
            root.push(r"\");
            root.push(share);
            root.push(r"\");
            PathBuf::from(root)
        }
    };
    for component in components {
        match component {
            Component::RootDir => {}
            Component::Normal(name) if plain_name(name) => plain.push(name),
            _ => return None,
        }
    }
    Some(plain)
}

/// Device names Win32 reserves in every folder, alone or before an extension (`NUL.txt`).
#[cfg(windows)]
const RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "COM0", "COM1", "COM2", "COM3", "COM4",
    "COM5", "COM6", "COM7", "COM8", "COM9", "COM¹", "COM²", "COM³", "LPT0", "LPT1", "LPT2", "LPT3",
    "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "LPT¹", "LPT²", "LPT³",
];

/// Whether a path without the verbatim prefix still names the file called `name`: Win32 drops a
/// trailing dot or space, reads `/` as a separator and `D:` as a drive, and turns a reserved name
/// into a device. A name that isn't Unicode is checked with its unpaired surrogates replaced,
/// which keeps every character these rules look at.
#[cfg(windows)]
fn plain_name(name: &OsStr) -> bool {
    let name = name.to_string_lossy();
    let stem = name
        .split_once('.')
        .map_or(name.as_ref(), |(stem, _)| stem)
        .trim_end_matches(' ');
    !name.ends_with(['.', ' '])
        && !name.contains(['/', ':'])
        && !RESERVED_NAMES
            .iter()
            .any(|reserved| stem.eq_ignore_ascii_case(reserved))
}

/// plxd's own executable, for a process plxd starts to run it, such as a run's `plxd mcp`. On
/// Linux `/proc/<pid>/exe`, which still runs this binary after a self-update renamed a new one
/// over it, where `current_exe` reads `… (deleted)`. It lives as long as this process does.
///
/// # Errors
///
/// If `current_exe` can't tell, off Linux.
pub fn own_exe() -> io::Result<PathBuf> {
    if cfg!(target_os = "linux") {
        Ok(proc_exe(std::process::id()))
    } else {
        std::env::current_exe()
    }
}

/// Process `pid`'s executable, as Linux's `/proc` names it.
fn proc_exe(pid: u32) -> PathBuf {
    PathBuf::from(format!("/proc/{pid}/exe"))
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    use super::{COLLISIONS_DIR, links_to_default, move_folder};
    use super::{STORE_FILE, pick_default};

    #[cfg(unix)]
    #[test]
    fn only_the_moved_folders_link_means_the_default_folder() {
        let root = tempfile::tempdir().unwrap();
        let (legacy, default) = (root.path().join("legacy"), root.path().join(".parallax"));
        let other = root.path().join("other");
        std::fs::create_dir(&default).unwrap();
        std::fs::create_dir(&other).unwrap();
        std::os::unix::fs::symlink(&default, &legacy).unwrap();
        assert!(links_to_default(&legacy, &legacy, &default));
        assert!(!links_to_default(&other, &legacy, &default));

        std::fs::remove_file(&legacy).unwrap();
        std::os::unix::fs::symlink(&other, &legacy).unwrap();
        assert!(!links_to_default(&legacy, &legacy, &default));
    }

    #[cfg(unix)]
    #[test]
    fn moving_leaves_a_link_and_keeps_what_the_default_folder_held() {
        let root = tempfile::tempdir().unwrap();
        let (legacy, default) = (root.path().join("legacy"), root.path().join(".parallax"));
        std::fs::create_dir_all(default.join("projects/repo")).unwrap();
        std::fs::write(default.join("remote-device-key"), "default").unwrap();
        std::fs::create_dir_all(legacy.join("worktrees/run")).unwrap();
        std::fs::write(legacy.join(STORE_FILE), "").unwrap();
        std::fs::write(legacy.join("remote-device-key"), "legacy").unwrap();

        move_folder(&legacy, &default).unwrap();

        assert!(legacy.is_symlink());
        assert!(legacy.join("worktrees/run").is_dir());
        assert!(default.join(STORE_FILE).exists());
        assert!(default.join("projects/repo").is_dir());
        let key = |path: std::path::PathBuf| std::fs::read_to_string(path).unwrap();
        assert_eq!(key(default.join("remote-device-key")), "legacy");
        assert_eq!(
            key(default.join(COLLISIONS_DIR).join("remote-device-key")),
            "default"
        );
        assert!(!root.path().join(".parallax.pre-move").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_move_puts_everything_back() {
        let root = tempfile::tempdir().unwrap();
        let (legacy, default) = (root.path().join("legacy"), root.path().join(".parallax"));
        std::fs::create_dir_all(default.join("projects")).unwrap();
        // A rename fails on a missing folder, as it does across volumes.
        move_folder(&legacy, &default).unwrap_err();
        assert!(default.join("projects").is_dir());
        assert!(!root.path().join(".parallax.pre-move").exists());
    }

    #[test]
    fn the_default_folder_gives_way_only_to_a_legacy_store() {
        let root = tempfile::tempdir().unwrap();
        let default = root.path().join(".parallax");
        let legacy = root.path().join("legacy");
        assert_eq!(pick_default(default.clone(), Some(legacy.clone())), default);
        // A legacy folder without a store, like Linux's, which also holds the `parallax` command.
        std::fs::create_dir(&legacy).unwrap();
        assert_eq!(pick_default(default.clone(), Some(legacy.clone())), default);
        std::fs::write(legacy.join(STORE_FILE), "").unwrap();
        assert_eq!(pick_default(default.clone(), Some(legacy.clone())), legacy);
        // New Repository created the default folder: the store still decides (PLX-1262).
        std::fs::create_dir_all(default.join("projects")).unwrap();
        assert_eq!(pick_default(default.clone(), Some(legacy.clone())), legacy);
        std::fs::write(default.join(STORE_FILE), "").unwrap();
        assert_eq!(pick_default(default.clone(), Some(legacy)), default);
    }

    #[cfg(windows)]
    #[test]
    fn verbatim_paths_lose_their_prefix() {
        use std::path::Path;

        use super::without_verbatim_prefix;

        let plain = |path: &str| without_verbatim_prefix(Path::new(path));
        for (verbatim, expected) in [
            (r"\\?\C:\Users\runneradmin", r"C:\Users\runneradmin"),
            (r"\\?\d:\", r"D:\"),
            (r"\\?\C:\a b\.git\x.y", r"C:\a b\.git\x.y"),
            (r"\\?\UNC\server\share\repo", r"\\server\share\repo"),
            (r"\\?\UNC\server\share", r"\\server\share\"),
            // Already plain
            (r"C:\Users\me", r"C:\Users\me"),
            (r"\\server\share\repo", r"\\server\share\repo"),
        ] {
            assert_eq!(
                plain(verbatim).as_deref(),
                Some(Path::new(expected)),
                "{verbatim}"
            );
        }
        let long = format!(r"\\?\C:\{}", "a".repeat(300));
        assert_eq!(plain(&long).unwrap().as_os_str(), &long[4..]);
    }

    /// Paths a plain spelling would send to another file, or to a device.
    #[cfg(windows)]
    #[test]
    fn a_path_only_a_verbatim_prefix_can_name_is_refused() {
        use std::path::Path;

        use super::without_verbatim_prefix;

        for verbatim in [
            r"\\?\Volume{0b8e7c8d-0000-0000-0000-100000000000}\repo",
            r"\\?\GLOBALROOT\Device\HarddiskVolume1\repo",
            r"\\.\COM1",
            r"\\?\C:\repo.",
            r"\\?\C:\repo \x",
            r"\\?\C:\a\..\b",
            r"\\?\C:\a\.\b",
            r"\\?\C:\a/b",
            r"\\?\C:\CON",
            r"\\?\C:\x\nul.txt",
            r"\\?\C:\Lpt1\x",
            r"\\?\C:\com¹",
            r"\\?\UNC\server\share\aux",
            // `PathBuf::push` reads `a:` as a drive and drops what came before it
            r"\\?\C:\x\a:b",
            r"\\?\C:\x\D:",
            // Win32 reads `CON:` as the console
            r"\\?\C:\x\CON:s",
            // The volume, not its root folder
            r"\\?\C:",
            r"\\?\UNC\server",
            r"\\?\UNC\server\",
        ] {
            assert_eq!(
                without_verbatim_prefix(Path::new(verbatim)),
                None,
                "{verbatim}"
            );
        }
        for fine in [
            r"\\?\C:\console",
            r"\\?\C:\CONFIG",
            r"\\?\C:\com10",
            r"\\?\C:\.con",
        ] {
            assert!(without_verbatim_prefix(Path::new(fine)).is_some(), "{fine}");
        }
    }

    /// A process started from `own_exe`'s path runs this very binary.
    #[cfg(target_os = "linux")]
    #[test]
    fn own_exe_runs_this_binary_from_another_process() {
        let exe = super::own_exe().unwrap();
        assert!(exe.starts_with("/proc"), "{}", exe.display());
        let listed = std::process::Command::new(&exe)
            .args(["--list", "own_exe_runs_this_binary"])
            .output()
            .unwrap();
        assert!(
            String::from_utf8_lossy(&listed.stdout).contains("own_exe_runs_this_binary"),
            "{listed:?}"
        );
    }
}
