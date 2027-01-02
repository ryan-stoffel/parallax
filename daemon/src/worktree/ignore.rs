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
//! ignore file, so the one passed is then the user's with those files added. That list belongs to a
//! thread's own worktree, and plxd keeps it in its data folder, where a sandboxed command can't
//! change it (0013).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, PoisonError};
use std::time::{Duration, Instant};

use tracing::warn;
use uuid::Uuid;

use super::review::z_tokens;
use super::{
    DEFAULT_TIMEOUT, GIT_SCRUBBED, GitOutput, RunFolder, WorktreeError, WorktreeManager,
    create_dir_all, owned_args,
};
use crate::backend::process::{Environment, ProcessSpec};
use crate::context::{parent_dir, read_file, write_file};

/// How long git's answer is kept: a turn's many calls ask once, and a change to the configuration
/// counts without a restart.
const KEPT: Duration = Duration::from_secs(10);

/// Where the user's own environment says their configuration is, which every other call scrubs.
const CONFIG_FILES: [&str; 3] = [
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_SYSTEM",
    "GIT_CONFIG_NOSYSTEM",
];

/// The folder under the data directory with a folder for each worktree that has files left out.
pub(super) const LEFT_OUT_DIR: &str = "left-out";

/// In a worktree's folder there: what [`WorktreeManager::leave_out`] leaves out, each path with a
/// NUL after it.
pub(super) const PATHS: &str = "paths";

/// Beside it: the user's ignore file, then a rule for each of [`PATHS`].
const RULES: &str = "ignore";

/// How many files and folders are left out at most. Git tries each against every path, so a
/// `status` takes up to a second with this many.
pub(super) const MOST_LEFT_OUT: usize = if cfg!(test) { 40 } else { 10_000 };

/// Every `.gitignore`, as a pathspec.
const GITIGNORES: &str = ":(glob)**/.gitignore";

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
        // As git takes a relative one.
        let file = work_tree.join(&path);
        let mut rules = if path.is_empty() {
            Vec::new()
        } else {
            read_rules(&file).await?
        };
        let Some(folder) = self.left_out_folder(work_tree) else {
            return Ok(path);
        };
        // Read for each call, so what a revert just left out counts at once.
        let _writing = self.left_out.lock().await;
        let left_out = read_left_out(&folder).await?;
        if left_out.is_empty() {
            return Ok(path);
        }
        // Git follows a link there, but nothing in the worktree says what is copied out of it.
        if !rules.is_empty() && !Path::new(&path).has_root() {
            let found = read_own(work_tree, &path.to_string_lossy()).await;
            rules = found.map_err(|source| WorktreeError::IgnoreFile { path: file, source })?;
        }
        for path in &left_out {
            rules.extend([b"\n", rule(path).as_bytes()].concat());
        }
        rules.push(b'\n');
        write_own(&folder, RULES, &rules).await?;
        Ok(folder.join(RULES).into())
    }

    /// Where the list for the worktree at `work_tree` is, or nothing for any folder but a thread's
    /// own worktree, such as a submodule in one.
    fn left_out_folder(&self, work_tree: &Path) -> Option<PathBuf> {
        // `<root>/<project>/<run id>`.
        let project = work_tree.parent()?;
        let (root, project, run) = (
            project.parent()?,
            project.file_name()?,
            work_tree.file_name()?,
        );
        // The data folder can be opened through a link.
        let same = || {
            let real = (root.canonicalize(), self.root.canonicalize());
            matches!(real, (Ok(one), Ok(other)) if one == other)
        };
        (root == self.root || same()).then(|| self.left_out_root.join(project).join(run))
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

    /// Keeps `paths`, from [`Self::ignored_paths`], out of the work of the thread whose worktree is
    /// `work_tree`, whatever its `.gitignore` files say later, in place of what an earlier call left
    /// out. A tracked file is never left out, as with any ignore rule.
    pub(super) async fn leave_out(
        &self,
        work_tree: &Path,
        paths: &BTreeSet<String>,
    ) -> Result<(), WorktreeError> {
        let Some(folder) = self.left_out_folder(work_tree) else {
            return Err(WorktreeError::Io {
                path: work_tree.to_owned(),
                source: io::Error::new(io::ErrorKind::InvalidInput, "not a thread's own worktree"),
            });
        };
        let _writing = self.left_out.lock().await;
        write_left_out(&folder, paths).await
    }

    /// Takes what is no longer at `work_tree` off the list, so what is made there later is the
    /// thread's work. Only when a turn ends: a file can be gone for a moment while it is saved.
    pub(super) async fn forget_gone(&self, work_tree: &Path) -> Result<(), WorktreeError> {
        let Some(folder) = self.left_out_folder(work_tree) else {
            return Ok(());
        };
        let _writing = self.left_out.lock().await;
        let mut paths = read_left_out(&folder).await?;
        let listed = paths.len();
        paths.retain(|path| {
            // A name that isn't UTF-8 can't be looked up.
            path.contains(char::REPLACEMENT_CHARACTER)
                || !matches!(work_tree.join(path).symlink_metadata(), Err(error) if is_gone(&error))
        });
        if paths.len() < listed {
            write_left_out(&folder, &paths).await?;
        }
        Ok(())
    }

    /// Forgets the list of the worktree at `work_tree`, which is gone.
    pub(super) async fn forget_left_out(&self, work_tree: &Path) {
        let Some(folder) = self.left_out_folder(work_tree) else {
            return;
        };
        let _writing = self.left_out.lock().await;
        if let Err(error) = tokio::fs::remove_dir_all(&folder).await
            && !is_gone(&error)
        {
            warn!(path = %folder.display(), %error, "could not remove a worktree's list of left-out files");
        }
    }

    /// What the ignore rules say of `ignored`, from [`Self::ignored_paths`], once `path` has the
    /// files of `commit`, which `index` holds: those no rule covers any more, and those a `!` rule
    /// takes back, which [`Self::leave_out`] can't change.
    pub(super) async fn uncovered(
        &self,
        path: &Path,
        git_dir: &Path,
        index: &Path,
        commit: &str,
        ignored: &BTreeSet<String>,
    ) -> Result<(BTreeSet<String>, Vec<String>), WorktreeError> {
        let temp = self.launcher.data_dir().temp_dir();
        create_dir_all(&temp).await?;
        let io = |source| WorktreeError::Io {
            path: temp.clone(),
            source,
        };
        // Only the `.gitignore` files, those of `commit` and the ignored ones, which stay.
        let rules = tempfile::tempdir_in(&temp).map_err(io)?;
        let folder = RunFolder::Worktree {
            path: rules.path(),
            git_dir,
        };
        let list = owned_args(&["ls-files", "-z", "--", GITIGNORES]);
        let listed = self.git_with_index(folder, index, &list).await?;
        if z_tokens(&listed).next().is_some() {
            let write = ["restore", "--source", commit, "--worktree", "--"];
            let write = owned_args(&[&write[..], &[GITIGNORES]].concat());
            self.git_with_index(folder, index, &write).await?;
        }
        let (from, to, all) = (path.to_owned(), rules.path().to_owned(), ignored.clone());
        let copied = tokio::task::spawn_blocking(move || {
            for one in &all {
                if one.ends_with('/') {
                    // Some rules cover only a folder.
                    parent_dir(&to, one, true)?;
                } else if one.rsplit('/').next() == Some(".gitignore") {
                    // Git takes one it can't read, or that is a link, for one with no rules.
                    let text = read_file(&from, one).map(|(text, _)| text);
                    write_file(&to, one, &text.unwrap_or_default())?;
                }
            }
            Ok(())
        });
        copied
            .await
            .map_err(io::Error::other)
            .flatten()
            .map_err(io)?;
        let names: Vec<String> = ignored
            .iter()
            .map(|path| path.trim_end_matches('/').to_owned())
            .collect();
        let said = self
            .check_ignore(folder.path(), Some(git_dir), &["-v", "--no-index"], &names)
            .await?;
        let theirs = self.their_ignore_file(git_dir).await?;
        let theirs = theirs.to_string_lossy();
        let (mut covered, mut taken_back) = (HashSet::new(), HashSet::new());
        // For each path a rule is about: the rule's file, its line, the rule, and the path.
        for [from, _, rule, path] in said.as_chunks().0 {
            let path = path.strip_prefix("./").unwrap_or(path);
            if !rule.starts_with('!') {
                covered.insert(path);
            } else if *from != theirs {
                // What is left out goes after the user's own rules, so it wins over those.
                taken_back.insert(path);
            }
        }
        let is_in = |paths: &HashSet<&str>, path: &str| paths.contains(path.trim_end_matches('/'));
        let left = ignored.iter().filter(|path| !is_in(&covered, path));
        let (back, left): (Vec<_>, Vec<_>) =
            left.cloned().partition(|path| is_in(&taken_back, path));
        Ok((left.into_iter().collect(), back))
    }

    /// What git ignores in `folder`, relative to it, with `index` as its index, else its own. A
    /// folder that a rule names ends in `/` and stands for all it holds, so `node_modules` is one
    /// entry. With `untracked`, also every other file git doesn't track.
    pub(super) async fn ignored_paths(
        &self,
        folder: RunFolder<'_>,
        index: Option<&Path>,
        untracked: bool,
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
        let status = if let Some(index) = index {
            let args = owned_args(&args);
            self.git_with_index(folder, index, &args).await?
        } else {
            // `untracked` is for a switch, which may take this long itself on a slow disk.
            let limit = if untracked {
                self.merge_timeout
            } else {
                DEFAULT_TIMEOUT
            };
            let (spec, cwd) = (self.folder_spec(folder, &args).await?, folder.path());
            let status = self.exec_output(&spec, cwd, &args, limit).await?;
            status.ok(cwd, &args)?
        };
        Ok(z_tokens(&status)
            .filter_map(|entry| {
                let other = || entry.strip_prefix("?? ").filter(|_| untracked);
                entry.strip_prefix("!! ").or_else(other)
            })
            .map(str::to_owned)
            .collect())
    }

    /// The files git ignores in `folder` that would be lost if git wrote `files` there: git writes
    /// over one, puts a folder where one is, and removes the ones in a folder that a file replaces,
    /// all without a word. With `untracked`, as for [`Self::ignored_paths`], any file git doesn't
    /// track.
    pub(super) async fn ignored_in_the_way(
        &self,
        folder: RunFolder<'_>,
        untracked: bool,
        files: impl Iterator<Item = &str>,
    ) -> Result<Vec<String>, WorktreeError> {
        let ignored = self.ignored_paths(folder, None, untracked).await?;
        // A worktree has a `.git`, so on a disk that ignores case it has a `.GIT` too, and writing
        // `.ENV` there writes over `.env`.
        let any_case = folder.path().join(".GIT").symlink_metadata().is_ok();
        let key = |path: &str| {
            if any_case {
                path.to_lowercase()
            } else {
                path.to_owned()
            }
        };
        let ignored: BTreeMap<String, String> =
            ignored.into_iter().map(|path| (key(&path), path)).collect();
        // The ignored file that `path` is, or `path` itself when it is in an ignored folder.
        let covers = |path: &str| {
            let name = key(path);
            let mut folders = name.match_indices('/').map(|(end, _)| &name[..=end]);
            let inside = folders.any(|folder| ignored.contains_key(folder));
            let same = ignored.get(&name).cloned();
            same.or_else(|| inside.then(|| path.to_owned()))
        };
        let mut lost = BTreeSet::new();
        for file in files {
            let ends = file.match_indices('/').map(|(end, _)| end);
            // Each folder on the way to the file, then the file.
            for end in ends.chain([file.len()]) {
                let path = &file[..end];
                let Ok(there) = folder.path().join(path).symlink_metadata() else {
                    // A name that isn't UTF-8 can't be looked up, so git's word has to do.
                    if path.contains(char::REPLACEMENT_CHARACTER) {
                        lost.extend(covers(file));
                    }
                    break;
                };
                if !there.is_dir() {
                    lost.extend(covers(path));
                    break;
                }
                if end == file.len() {
                    let inside = format!("{path}/");
                    if let Some(whole) = covers(&inside) {
                        lost.insert(whole);
                    } else {
                        let inside = key(&inside);
                        let held = ignored.range(inside.clone()..);
                        let held = held.take_while(|(name, _)| name.starts_with(&inside));
                        lost.extend(held.map(|(_, path)| path.clone()));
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
        Err(source) if !is_gone(&source) => Err(WorktreeError::IgnoreFile {
            path: path.to_owned(),
            source,
        }),
        read => Ok(read.unwrap_or_default()),
    }
}

/// What [`WorktreeManager::leave_out`] put in `folder`, in git's order.
async fn read_left_out(folder: &Path) -> Result<BTreeSet<String>, WorktreeError> {
    let read = read_own(folder, PATHS).await;
    let paths = read.map_err(|source| WorktreeError::Io {
        path: folder.join(PATHS),
        source,
    })?;
    let paths = String::from_utf8_lossy(&paths);
    Ok(z_tokens(&paths).map(str::to_owned).collect())
}

async fn write_left_out(folder: &Path, paths: &BTreeSet<String>) -> Result<(), WorktreeError> {
    let paths: String = paths.iter().flat_map(|path| [path, "\0"]).collect();
    write_own(folder, PATHS, paths.as_bytes()).await
}

/// The file `name` in `folder`, empty when there is no such file. A link to one, or on the way to
/// one in `folder`, is an error.
async fn read_own(folder: &Path, name: &str) -> io::Result<Vec<u8>> {
    let (folder, name) = (folder.to_owned(), name.to_owned());
    let read = tokio::task::spawn_blocking(move || read_file(&folder, &name)).await;
    match read.map_err(io::Error::other)? {
        Ok((text, _)) => Ok(text),
        Err(error) if is_gone(&error) => Ok(Vec::new()),
        Err(error) => Err(error),
    }
}

/// Makes `text` the whole of the file `name` in `folder`, which a git call may be reading.
async fn write_own(folder: &Path, name: &str, text: &[u8]) -> Result<(), WorktreeError> {
    let path = folder.join(name);
    let written = async {
        if read_own(folder, name).await? == text {
            return Ok(());
        }
        tokio::fs::create_dir_all(folder).await?;
        let temp = path.with_extension(Uuid::now_v7().to_string());
        let written = async {
            tokio::fs::write(&temp, text).await?;
            tokio::fs::rename(&temp, &path).await
        };
        let written = written.await;
        if written.is_err() {
            let _ = tokio::fs::remove_file(&temp).await;
        }
        written
    };
    let written: io::Result<()> = written.await;
    written.map_err(|source| WorktreeError::Io { path, source })
}

/// Whether `error` says that there is nothing at a path.
fn is_gone(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

/// The ignore rule for `path` alone, relative to the worktree.
pub(super) fn rule(path: &str) -> String {
    let mut rule = String::from("/");
    for part in path.chars() {
        match part {
            // A rule is one line, and git has no escape for these.
            '\n' | '\r' => rule.push_str("[[:cntrl:]]"),
            // One or more bytes of a name that isn't UTF-8, which came through `from_utf8_lossy`.
            char::REPLACEMENT_CHARACTER => rule.push_str("[^ -~]*"),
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
pub(super) mod tests;
