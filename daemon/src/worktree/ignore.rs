//! The user's ignore file, for git in a thread's worktree (PLX-2060).
//!
//! A call there reads none of the user's configuration (#166), so without this it would take a file
//! that only their global ignore file covers, such as a `.env`, for the thread's work.
//! [`WorktreeManager::ignore_file`] asks git, as the user, which file it uses in that worktree, and
//! [`super::worktree_argv`] passes the answer on each call. So git's own order decides, as in the
//! user's terminal: the worktree's own configuration, the repository's, the user's, the computer's,
//! then git's default place. It asks for nothing else, and `git config --get` runs nothing any of
//! those configure.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, PoisonError};
use std::time::{Duration, Instant};

use super::{
    DEFAULT_TIMEOUT, GIT_SCRUBBED, GitOutput, WorktreeError, WorktreeManager, create_dir_all,
};
use crate::backend::process::{Environment, ProcessSpec};

/// How long git's answer is kept: a turn's many calls ask once, and a change to the configuration
/// counts without a restart.
const KEPT: Duration = Duration::from_secs(10);

/// Where the user's own environment says their configuration is, which every other call scrubs.
const CONFIG_FILES: [&str; 3] = [
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_SYSTEM",
    "GIT_CONFIG_NOSYSTEM",
];

/// Git's last answer for each worktree, by its git folder, and when it came.
pub(super) type IgnoreFiles = Arc<StdMutex<HashMap<PathBuf, (Instant, OsString)>>>;

impl WorktreeManager {
    /// The `core.excludesFile` git uses for the user in the worktree whose pinned git folder is
    /// `git_dir`, or git's default place for the file, which may not exist. Empty, which git takes
    /// as no file, when it is set to nothing.
    ///
    /// An error fails the call it is for: going on without the file could commit what it covers,
    /// or delete it.
    pub(super) async fn ignore_file(&self, git_dir: &Path) -> Result<OsString, WorktreeError> {
        let files = || {
            self.ignore_files
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
        };
        let kept = files().get(git_dir).cloned();
        if let Some((asked, path)) = kept
            && asked.elapsed() < KEPT
        {
            return Ok(path);
        }
        let path = self.ask_ignore_file(git_dir).await?;
        let mut files = files();
        files.retain(|_, (asked, _)| asked.elapsed() < KEPT);
        files.insert(git_dir.to_owned(), (Instant::now(), path.clone()));
        Ok(path)
    }

    async fn ask_ignore_file(&self, git_dir: &Path) -> Result<OsString, WorktreeError> {
        let cwd = self.git_safe_home.as_path();
        create_dir_all(cwd).await?;
        let args = ["config", "--type=path", "-z", "--get", "core.excludesFile"];
        let mut spec = ProcessSpec::new("git", cwd);
        spec.args = args.map(OsString::from).to_vec();
        if let Some(default) = default_ignore(self.launcher.base()) {
            // Options go before the name.
            spec.args.splice(1..1, ["--default".into(), default]);
        }
        spec.scrub = GIT_SCRUBBED
            .iter()
            .filter(|name| !CONFIG_FILES.contains(name))
            .map(OsString::from)
            .collect();
        // Pinned, as every call in the worktree is, so git never looks for a repository itself.
        spec.inject.set("GIT_DIR", git_dir);
        let (stdout, exit) = self.exec(&spec, cwd, &args, DEFAULT_TIMEOUT).await?;
        // 1: it isn't set, and there is no default.
        if !matches!(exit.info.code, Some(0 | 1)) {
            let stdout = String::new();
            return Err(GitOutput { stdout, exit }.failure(cwd, &args));
        }
        // `collect` ends the one NUL-terminated line with `\n`.
        let path = stdout.strip_suffix(b"\n").unwrap_or(&stdout);
        Ok(os_string(path.strip_suffix(b"\0").unwrap_or(path)))
    }
}

/// Where git looks for the ignore file when `core.excludesFile` isn't set, for a process with
/// `environment`. Git fills in the `~`, since on Windows it can know a home folder the environment
/// doesn't name.
fn default_ignore(environment: &Environment) -> Option<OsString> {
    let folder = |name| {
        environment
            .get(name)
            .filter(|value| !value.is_empty())
            .map(Path::new)
    };
    if let Some(config) = folder("XDG_CONFIG_HOME") {
        return Some(config.join("git").join("ignore").into());
    }
    // Git for Windows takes this one first, when it is there.
    if cfg!(windows)
        && let Some(data) = folder("APPDATA")
    {
        let file = data.join("Git").join("ignore");
        if file.exists() {
            return Some(file.into());
        }
    }
    (cfg!(windows) || folder("HOME").is_some()).then(|| "~/.config/git/ignore".into())
}

/// A path as git wrote it: any bytes on Unix, and UTF-8 on Windows.
#[cfg(unix)]
fn os_string(path: &[u8]) -> OsString {
    std::os::unix::ffi::OsStringExt::from_vec(path.to_vec())
}

#[cfg(not(unix))]
fn os_string(path: &[u8]) -> OsString {
    String::from_utf8_lossy(path).into_owned().into()
}

#[cfg(test)]
mod tests;
