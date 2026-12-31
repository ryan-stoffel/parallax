//! The user's ignore file, for git in a thread's worktree (PLX-2060).
//!
//! A call there reads none of the user's configuration (#166), so without this it would take a file
//! that only their global ignore file covers, such as a `.env`, for the thread's work.
//! [`WorktreeManager::ignore_file`] asks git, as the user, which file it uses in that worktree, and
//! [`super::worktree_argv`] passes the answer on each call. So git's own order decides, as in the
//! user's terminal: the worktree's own configuration, the repository's, the user's, the computer's,
//! then git's default place. It asks for nothing else, and `git config --get` runs nothing any of
//! those configure.
//!
//! A revert can take away the `.gitignore` that covered a file. The file stays, and
//! [`WorktreeManager::leave_out`] keeps it out of the thread's work from then on: git takes one
//! ignore file, so the one passed is then the user's with those files added.

use std::collections::{BTreeSet, HashMap};
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, PoisonError};
use std::time::{Duration, Instant};

use uuid::Uuid;

use super::review::z_tokens;
use super::{
    DEFAULT_TIMEOUT, GIT_SCRUBBED, GitOutput, RunFolder, WorktreeError, WorktreeManager,
    create_dir_all,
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

/// In a worktree's git folder, so it goes with the worktree: what
/// [`WorktreeManager::leave_out`] leaves out, as ignore rules.
const LEFT_OUT: &str = "parallax-left-out";

/// Beside it: the user's ignore file and [`LEFT_OUT`] in one.
const WITH_LEFT_OUT: &str = "parallax-ignore";

/// Git's last answer for each worktree, by its git folder, and when it came.
pub(super) type IgnoreFiles = Arc<StdMutex<HashMap<PathBuf, (Instant, OsString)>>>;

impl WorktreeManager {
    /// The `core.excludesFile` git uses for the user in the worktree at `work_tree`, whose pinned
    /// git folder is `git_dir`, or git's default place for the file, which may not exist. Empty,
    /// which git takes as no file, when it is set to nothing. With [`Self::leave_out`]'s files, it
    /// is a file that has both.
    ///
    /// An error fails the call it is for: going on without the file could commit what it covers,
    /// or delete it. Git itself only warns about one it can't read.
    pub(super) async fn ignore_file(
        &self,
        work_tree: &Path,
        git_dir: &Path,
    ) -> Result<OsString, WorktreeError> {
        let path = self.their_ignore_file(git_dir).await?;
        let rules = if path.is_empty() {
            Vec::new()
        } else {
            // As git takes a relative one.
            read_rules(&work_tree.join(&path)).await?
        };
        // Read for each call, so what a revert just left out counts at once.
        let _writing = self.left_out.lock().await;
        let left_out = read_rules(&git_dir.join(LEFT_OUT)).await?;
        if left_out.is_empty() {
            return Ok(path);
        }
        let both = git_dir.join(WITH_LEFT_OUT);
        write_rules(&both, &[rules.as_slice(), b"\n", &left_out].concat()).await?;
        Ok(both.into())
    }

    /// The user's own [`Self::ignore_file`], as git last said.
    async fn their_ignore_file(&self, git_dir: &Path) -> Result<OsString, WorktreeError> {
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

    /// Keeps `paths`, from [`Self::ignored_paths`], out of the work of the thread whose worktree
    /// has the git folder `git_dir`, whatever its `.gitignore` files say later, in place of what
    /// an earlier call left out. A tracked file is never left out, as with any ignore rule.
    pub(super) async fn leave_out(
        &self,
        git_dir: &Path,
        paths: &BTreeSet<String>,
    ) -> Result<(), WorktreeError> {
        let rules: String = paths.iter().map(|path| rule(path) + "\n").collect();
        let _writing = self.left_out.lock().await;
        write_rules(&git_dir.join(LEFT_OUT), rules.as_bytes()).await
    }

    /// Which of `paths` the ignore rules on disk and the user's own cover, without
    /// [`Self::leave_out`]'s.
    pub(super) async fn covered(
        &self,
        work_tree: &Path,
        git_dir: &Path,
        paths: &BTreeSet<String>,
    ) -> Result<BTreeSet<String>, WorktreeError> {
        let theirs = self.their_ignore_file(git_dir).await?;
        let theirs = format!("core.excludesFile={}", theirs.to_string_lossy());
        let paths: Vec<String> = paths.iter().cloned().collect();
        let covered = self
            .check_ignore(work_tree, Some(git_dir), &["-c", &theirs], &paths)
            .await?;
        Ok(covered.into_iter().collect())
    }

    /// What git ignores in `folder`, relative to it. A folder that a rule names ends in `/` and
    /// stands for all it holds, so `node_modules` is one entry.
    pub(super) async fn ignored_paths(
        &self,
        folder: RunFolder<'_>,
    ) -> Result<BTreeSet<String>, WorktreeError> {
        let args = [
            "--no-optional-locks",
            "status",
            "--porcelain",
            "-z",
            "--no-renames",
            "--ignore-submodules=all",
            "--untracked-files=all",
            "--ignored=matching",
        ];
        let status = self.folder_git_ok(folder, &args).await?;
        Ok(z_tokens(&status)
            .filter_map(|entry| entry.strip_prefix("!! "))
            .map(str::to_owned)
            .collect())
    }

    /// The files git ignores in `folder` that would be lost if git wrote `files` there: git writes
    /// over one, puts a folder where one is, and removes the ones in a folder that a file replaces,
    /// all without a word.
    pub(super) async fn ignored_in_the_way(
        &self,
        folder: RunFolder<'_>,
        files: impl Iterator<Item = &str>,
    ) -> Result<Vec<String>, WorktreeError> {
        let ignored = self.ignored_paths(folder).await?;
        let covers = |path: &str| {
            let mut folders = path.match_indices('/').map(|(end, _)| &path[..=end]);
            ignored.contains(path) || folders.any(|folder| ignored.contains(folder))
        };
        let mut lost = BTreeSet::new();
        for file in files {
            let ends = file.match_indices('/').map(|(end, _)| end);
            // Each folder on the way to the file, then the file.
            for end in ends.chain([file.len()]) {
                let path = &file[..end];
                let Ok(there) = folder.path().join(path).symlink_metadata() else {
                    break;
                };
                if !there.is_dir() {
                    lost.extend(covers(path).then(|| path.to_owned()));
                    break;
                }
                if end == file.len() {
                    let inside = format!("{path}/");
                    if covers(&inside) {
                        lost.insert(inside);
                    } else {
                        let held = ignored.range(inside.clone()..);
                        lost.extend(held.take_while(|one| one.starts_with(&inside)).cloned());
                    }
                }
            }
        }
        Ok(lost.into_iter().collect())
    }
}

/// The rules in the ignore file at `path`, none when there is no such file.
async fn read_rules(path: &Path) -> Result<Vec<u8>, WorktreeError> {
    // Git reads a device or a pipe itself, within its call's time limit, and refuses a folder.
    if tokio::fs::metadata(path)
        .await
        .is_ok_and(|found| !found.is_file())
    {
        return Ok(Vec::new());
    }
    match tokio::fs::read(path).await {
        Err(error)
            if !matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            Err(WorktreeError::IgnoreFile {
                path: path.to_owned(),
                source: error,
            })
        }
        read => Ok(read.unwrap_or_default()),
    }
}

/// Makes `rules` the whole of the file at `path`, which a git call may be reading.
async fn write_rules(path: &Path, rules: &[u8]) -> Result<(), WorktreeError> {
    if read_rules(path).await? == rules {
        return Ok(());
    }
    let temp = path.with_extension(Uuid::now_v7().to_string());
    let written = async {
        tokio::fs::write(&temp, rules).await?;
        tokio::fs::rename(&temp, path).await
    };
    if let Err(source) = written.await {
        let _ = tokio::fs::remove_file(&temp).await;
        let path = path.to_owned();
        return Err(WorktreeError::Io { path, source });
    }
    Ok(())
}

/// The ignore rule for `path` alone, relative to the worktree.
pub(super) fn rule(path: &str) -> String {
    let mut rule = String::from("/");
    for part in path.chars() {
        match part {
            // A rule is one line, and a name that isn't UTF-8 came through `from_utf8_lossy`.
            '\n' | '\r' | char::REPLACEMENT_CHARACTER => rule.push('*'),
            '\\' | '*' | '?' | '[' | ' ' => rule.extend(['\\', part]),
            _ => rule.push(part),
        }
    }
    rule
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
