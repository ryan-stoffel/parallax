//! A thread's work as one git bundle, to move the thread to another computer (PLX-1992, 0104).
//!
//! The work is three states: the thread's commit, what is staged on it, and the files. The source
//! writes the last two as commits on top of the first, from a copy of the index as a checkpoint
//! does, so its folder, index, and branch aren't touched. The bundle holds those two and the
//! thread's commits the target lacks. The target takes them apart in a new worktree: the branch at
//! the thread's commit, the index from the first, and the files from the second.
//!
//! A move brings everything, or the source refuses it with the file it can't bring. What git would
//! leave out without a word is looked for first: an edit it was told to overlook, a folder it can't
//! read, a repository inside another folder, a submodule's unpushed commit, an uncommitted file a
//! filter changes.
//!
//! The bundle comes from another computer, so nothing in it is trusted. Git's own checks run on
//! every object as it's unpacked, which refuse a path like `.git/config` or `../x`. Every object it
//! needs has to be there, there are limits on their number and size and on the files they make, and
//! no hook or filter runs while those are written and checked. After that, committed files go
//! through the filters the target's own configuration has, as in any checkout there: see
//! [`WorktreeManager::filter_moved`]. A branch the target has is never moved or removed. A Git LFS
//! file arrives as the pointer git keeps.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::{Cursor, Read as _, SeekFrom};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

use parallax_protocol::RunId;
use sha2::{Digest as _, Sha256};
use tokio::io::{AsyncRead, AsyncSeekExt as _};
use tracing::warn;
use uuid::Uuid;

use super::bundle::BUNDLE_TIMEOUT;
use super::checkpoint::{IDENTITY, TempIndex};
use super::review::{IN_PROGRESS, list_paths};
use super::{
    CreatedWorktree, DEFAULT_TIMEOUT, GitOutput, NO_DIFF_DRIVERS, NO_TRANSPORT, RunFolder,
    WorktreeError, WorktreeManager, collect, create_parent, describe_failure, git_failed,
    project_dir_name, short_hash, timed_out,
};
use crate::backend::process::{Output, ProcessSpec, StdinMode};

/// How long fetching `origin` may take before a move goes on with what's here.
const FETCH_TIMEOUT: Duration = Duration::from_mins(2);

/// The longest branch name a move keeps, in bytes.
const MAX_BRANCH_BYTES: usize = 200;

/// The most of a thread's history [`WorktreeManager::inspect_work`] reads to pick commits from.
const MAX_HISTORY: &str = "--max-count=20000";

/// The newest commits of the history, each of which [`WorktreeManager::inspect_work`] names.
const NEWEST: usize = 64;

/// The most commits it names as pushed.
const MAX_PUSHED: usize = 32;

/// What [`IN_PROGRESS`] leaves out: a list of commits still to pick once the first is done, and a
/// search for one.
const ALSO_IN_PROGRESS: &[(&str, &str)] = &[
    ("sequencer", "a cherry-pick or revert of several commits"),
    ("BISECT_LOG", "a bisect"),
];

/// The name of Git LFS's filter, which a move never runs.
const LFS: &str = "lfs";

/// The file in a moved thread's private git folder with what each file that went through a filter
/// was then. It goes with the worktree.
const FILTERED: &str = "parallax-move-filtered.json";

/// Lists the filter of each path on stdin.
const FILTER_OF: [&str; 4] = ["check-attr", "-z", "--stdin", "filter"];

/// What to do about too much work, at the end of each [`MoveError::TooLarge`].
const SMALLER: &str = "Commit and push its work, or add what doesn't belong to .gitignore, then \
                       move the thread.";

/// How much work a move carries.
#[derive(Clone, Copy, Debug)]
pub struct MoveLimits {
    /// Files with uncommitted changes, untracked ones included.
    pub files: usize,
    /// Their size in bytes, all together, and the most one file has, committed or not.
    pub file_bytes: u64,
    /// The commits, folders, and files in the bundle.
    pub objects: usize,
    /// Their unpacked size in bytes, all together.
    pub object_bytes: u64,
    /// The bundle's size in bytes, which no `bundle/*` method takes more than.
    pub bundle_bytes: u64,
    /// How long the target's filters may take.
    pub filter_time: Duration,
}

impl Default for MoveLimits {
    fn default() -> Self {
        Self {
            files: 20_000,
            file_bytes: 256 * 1024 * 1024,
            objects: 200_000,
            object_bytes: 1024 * 1024 * 1024,
            bundle_bytes: crate::methods::bundle::MAX_BYTES,
            filter_time: Duration::from_mins(2),
        }
    }
}

/// Why a thread's work can't move. The message is for the user.
#[derive(Debug, thiserror::Error)]
pub enum MoveError {
    /// Something about it can't move as it is. The message says what to do first.
    #[error("{0}")]
    Refused(String),
    /// There is too much of it.
    #[error("{0}")]
    TooLarge(String),
    /// git failed or could not run.
    #[error(transparent)]
    Git(#[from] WorktreeError),
}

fn refused(why: impl Into<String>) -> MoveError {
    MoveError::Refused(why.into())
}

/// What [`WorktreeManager::inspect_work`] found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Work {
    /// The thread's commit.
    pub head: String,
    /// The branch it keeps: none on the default branch, which stays the user's, or no branch.
    pub branch: Option<String>,
    /// The newest commits of its history that `origin` has.
    pub pushed: Vec<String>,
    /// Commits of its history, newest first and further apart the older they are.
    pub commits: Vec<String>,
    /// Whether Git LFS stores some of its files.
    pub pointers: bool,
    /// A file that goes through another filter, if any does. The target gets what git keeps of it.
    pub filtered: Option<String>,
    /// The files git doesn't track yet, which the move takes along.
    pub untracked: Vec<String>,
    /// The files with uncommitted changes that only their owner can use.
    pub private: Vec<String>,
}

/// What [`WorktreeManager::held_commits`] found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeldCommits {
    /// The commits the repository has.
    pub commits: Vec<String>,
    /// Where its own copy of the branch is, unless a folder has it checked out.
    pub branch_tip: Option<String>,
}

/// What [`WorktreeManager::pack_work`] made.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PackedWork {
    /// The commit the bundle's ref is at.
    pub tip: String,
    /// The branch the thread keeps, as [`Work::branch`].
    pub branch: Option<String>,
}

/// A moving thread's work, for [`WorktreeManager::create_moved`].
#[derive(Clone, Debug)]
pub struct MovedWork {
    /// The bundle's file.
    pub bundle: PathBuf,
    /// As [`PackedWork::tip`], a full object id the caller checked is hex.
    pub tip: String,
    /// As [`PackedWork::branch`].
    pub branch: Option<String>,
}

/// The commits [`WorktreeManager::snapshot`] makes.
struct Snapshot {
    staged: String,
    tip: String,
}

/// A file git tracks, as `git ls-files -v` lists it.
struct Tracked<'a> {
    /// `S` for skip-worktree, and any letter in lower case for assume-unchanged.
    tag: char,
    path: &'a str,
}

/// A filter the user's configuration has, as `filter.<name>.<command>`.
#[derive(Default)]
struct Filter {
    clean: String,
    smudge: String,
    /// Git ignores the other two when this is set, even to nothing.
    process: Option<String>,
}

impl Filter {
    /// What git runs on a file's way from a commit to the disk: nothing when it's empty.
    fn smudge(&self) -> &str {
        self.process.as_deref().unwrap_or(&self.smudge)
    }

    /// Whether git runs it at all.
    fn runs(&self) -> bool {
        let to_commit = self.process.as_deref().unwrap_or(&self.clean);
        !(to_commit.is_empty() && self.smudge().is_empty())
    }
}

/// A branch in the target's repository.
struct LocalBranch {
    tip: String,
    checked_out: bool,
}

impl WorktreeManager {
    /// Overrides how much work a move carries.
    #[must_use]
    pub fn with_move_limits(mut self, limits: MoveLimits) -> Self {
        self.move_limits = limits;
        self
    }

    /// Checks that `folder`'s work, a thread's in the repository at `repo_path`, can move, and
    /// reads what the other computer needs to say which of its commits it has. Changes nothing.
    ///
    /// # Errors
    ///
    /// [`MoveError::Refused`] with no commit, an operation such as a merge under way, a conflict, or
    /// anything a move would leave behind: see the module documentation. [`MoveError::TooLarge`],
    /// or a git failure.
    pub async fn inspect_work(
        &self,
        folder: RunFolder<'_>,
        repo_path: &Path,
    ) -> Result<Work, MoveError> {
        let repo_root = self.repo_root(repo_path).await?;
        let args = ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"];
        let head = self.folder_git(folder, &args).await?;
        if !head.success() {
            return Err(refused(
                "This thread's folder has no commits yet. Commit something, then move the thread.",
            ));
        }
        let head = head.stdout.trim().to_owned();
        for (name, what) in IN_PROGRESS.iter().chain(ALSO_IN_PROGRESS) {
            let args = ["rev-parse", "--path-format=absolute", "--git-path", name];
            let path = self.folder_git_ok(folder, &args).await?;
            if tokio::fs::symlink_metadata(path.trim()).await.is_ok() {
                return Err(refused(format!(
                    "This thread's folder is in the middle of {what}. Finish or abort it, then \
                     move the thread."
                )));
            }
        }

        let settings = self.user_settings(&repo_root).await?;
        let mut changes = self.changes(folder, &settings).await?;
        let listed = self
            .folder_git_ok(folder, &["ls-files", "-v", "-z"])
            .await?;
        let tracked: Vec<Tracked> = fields(&listed)
            .filter_map(|entry| {
                let (tag, path) = entry.split_once(' ')?;
                let tag = tag.chars().next()?;
                Some(Tracked { tag, path })
            })
            .collect();
        let files = tracked.iter().map(|file| file.path);
        let files = files.chain(changes.paths.iter().map(String::as_str));
        let nested = nested_repositories(folder.path(), files);
        changes.repositories.extend(nested);
        changes.check()?;
        self.check_size(folder.path(), &changes.paths)?;
        self.check_overlooked(folder, &settings, &tracked).await?;

        let log = [
            "log",
            "-z",
            "--format=",
            "--raw",
            "--no-abbrev",
            "--no-renames",
            "HEAD",
            "--not",
            "--remotes=origin",
        ];
        let log = self.folder_git_ok(folder, &log).await?;
        let unpushed = raw_changes(&log);
        self.check_submodules(folder, &unpushed).await?;
        let (pointers, filtered) = self
            .check_filtered(folder, &repo_root, &tracked, &changes.paths, &unpushed)
            .await?;
        let default = self.origin_default(&repo_root).await?;
        let default = default.strip_prefix("origin/").unwrap_or(&default);
        let boundary = [
            "rev-list",
            "--boundary",
            "HEAD",
            "--not",
            "--remotes=origin",
        ];
        let unpushed = self.folder_git_ok(folder, &boundary).await?;
        let pushed = if unpushed.trim().is_empty() {
            vec![head.clone()]
        } else {
            unpushed
                .lines()
                .filter_map(|line| line.strip_prefix('-'))
                .take(MAX_PUSHED)
                .map(str::to_owned)
                .collect()
        };
        let history = ["rev-list", "--first-parent", MAX_HISTORY, "HEAD"];
        let history = self.folder_git_ok(folder, &history).await?;
        let mut private = changes.paths;
        private.retain(|path| owner_only(&folder.path().join(path)));
        Ok(Work {
            head,
            branch: changes.branch.filter(|branch| branch != default),
            pushed,
            commits: spaced(&history.lines().collect::<Vec<_>>()),
            pointers,
            filtered,
            untracked: changes.untracked,
            private,
        })
    }

    /// What `git status` lists in `folder`, with `settings` from [`Self::user_settings`]. A folder
    /// or file git can't read is refused, as git only warns about one.
    async fn changes(
        &self,
        folder: RunFolder<'_>,
        settings: &[String],
    ) -> Result<Changes, MoveError> {
        let mut status: Vec<&str> = settings.iter().map(String::as_str).collect();
        status.extend([
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ]);
        let mut spec = self.folder_spec(folder, &status).await?;
        spec.inject.set("LC_ALL", "C");
        let output = self
            .exec_output(&spec, folder.path(), &status, DEFAULT_TIMEOUT)
            .await?;
        let unread = |line: &&str| {
            line.contains("could not open directory") || line.contains("Permission denied")
        };
        if let Some(line) = output.exit.stderr_tail.lines().find(unread) {
            return Err(refused(format!(
                "Git can't read part of this thread's folder: {}. Make it readable, delete it, or \
                 add it to .gitignore, then move the thread.",
                line.trim_start_matches("warning: ")
            )));
        }
        Ok(Changes::parse(&output.ok(folder.path(), &status)?))
    }

    /// Refuses more uncommitted files than [`MoveLimits`] allows, before git reads any of them, and
    /// one plxd can't read.
    fn check_size(&self, folder: &Path, paths: &[String]) -> Result<(), MoveError> {
        let limits = self.move_limits;
        if paths.len() > limits.files {
            return Err(MoveError::TooLarge(format!(
                "This thread has {} uncommitted files, and a move carries at most {}. {SMALLER}",
                paths.len(),
                limits.files
            )));
        }
        let mut bytes = 0;
        for path in paths {
            let file = folder.join(path);
            let Ok(meta) = file.symlink_metadata() else {
                continue;
            };
            if meta.is_file()
                && let Err(error) = std::fs::File::open(&file)
            {
                return Err(refused(format!(
                    "Parallax can't read {path} in this thread's folder: {error}. Make it \
                     readable, delete it, or add it to .gitignore, then move the thread."
                )));
            }
            if !meta.is_dir() {
                bytes += meta.len();
            }
        }
        if bytes > limits.file_bytes {
            return Err(MoveError::TooLarge(format!(
                "This thread's uncommitted files are {} MiB, and a move carries at most {} MiB. \
                 {SMALLER}",
                mib(bytes),
                mib(limits.file_bytes)
            )));
        }
        Ok(())
    }

    /// Refuses an edit to a file git was told to overlook, with skip-worktree or assume-unchanged:
    /// no status, diff, or commit shows it.
    async fn check_overlooked(
        &self,
        folder: RunFolder<'_>,
        settings: &[String],
        tracked: &[Tracked<'_>],
    ) -> Result<(), MoveError> {
        let overlooked: HashSet<&str> = tracked
            .iter()
            .filter(|file| file.tag == 'S' || file.tag.is_ascii_lowercase())
            // A sparse checkout leaves files out by marking them skip-worktree.
            .filter(|file| {
                !file.tag.eq_ignore_ascii_case(&'S')
                    || folder.path().join(file.path).symlink_metadata().is_ok()
            })
            .map(|file| file.path)
            .collect();
        if overlooked.is_empty() {
            return Ok(());
        }
        // Whether they differ, in an index that doesn't overlook them.
        let index = self.temp_index(folder).await?;
        let paths: String = overlooked.iter().flat_map(|path| [*path, "\0"]).collect();
        for flag in ["--no-skip-worktree", "--no-assume-unchanged"] {
            let args = ["update-index", "-z", flag, "--stdin"];
            let mut spec = self.folder_spec(folder, &args).await?;
            spec.inject.set("GIT_INDEX_FILE", index.0.as_os_str());
            self.exec_fed(
                spec,
                folder.path(),
                &args,
                DEFAULT_TIMEOUT,
                paths.as_bytes(),
            )
            .await?
            .ok(folder.path(), &args)?;
        }
        let mut status = settings.to_vec();
        status.extend(
            [
                "status",
                "--porcelain=v2",
                "-z",
                "--no-renames",
                "--untracked-files=no",
                "--ignore-submodules=all",
            ]
            .map(str::to_owned),
        );
        let changes = Changes::parse(&self.git_with_index(folder, &index.0, &status).await?);
        let mut edited = changes.paths;
        edited.retain(|path| overlooked.contains(path.as_str()));
        if edited.is_empty() {
            return Ok(());
        }
        Err(refused(format!(
            "Git was told to overlook edits to {}, with skip-worktree or assume-unchanged, so a \
             move can't carry them. Undo the edits, or have git update-index notice them again, \
             then move the thread.",
            list_paths(&edited)
        )))
    }

    /// Refuses a submodule whose version one of the thread's `unpushed` commits set, when none of
    /// the submodule's remotes has that version: it's only on this computer.
    async fn check_submodules(
        &self,
        folder: RunFolder<'_>,
        unpushed: &[RawChange<'_>],
    ) -> Result<(), MoveError> {
        const SUBMODULE: &str = "160000";
        let paths: HashSet<&str> = unpushed
            .iter()
            .filter(|change| change.mode == SUBMODULE)
            .map(|change| change.path)
            .collect();
        for path in paths {
            let args = ["rev-parse", "--verify", "--quiet", &format!("HEAD:{path}")];
            let version = self.folder_git(folder, &args).await?;
            let at = folder.path().join(path);
            let git_dir = at.join(".git");
            // Removed since, or never checked out here, so there's nothing of it to leave behind.
            if !version.success() || git_dir.symlink_metadata().is_err() {
                continue;
            }
            let args = [
                "rev-list",
                "--max-count=1",
                "--ignore-missing",
                version.stdout.trim(),
                "--not",
                "--remotes",
            ];
            let unpushed = self.run_worktree_git(&at, &git_dir, &args).await?;
            if !unpushed.success() || !unpushed.stdout.trim().is_empty() {
                return Err(refused(format!(
                    "This thread's commits use a version of the submodule {path} that isn't \
                     pushed, and a move can't carry it. Push it in the submodule, then move the \
                     thread."
                )));
            }
        }
        Ok(())
    }

    /// Whether Git LFS stores any of `folder`'s files, and one that goes through another filter, if
    /// any does.
    ///
    /// What Git LFS stores isn't in git's commits, so a file with a version `origin` may not have is
    /// refused: one of `changed`, or one an unpushed commit changes. Another filter changes a file
    /// on its way into a commit, so one of `changed` that goes through it is refused: the move would
    /// carry something other than what is on the disk.
    async fn check_filtered(
        &self,
        folder: RunFolder<'_>,
        repo_root: &Path,
        tracked: &[Tracked<'_>],
        changed: &[String],
        unpushed: &[RawChange<'_>],
    ) -> Result<(bool, Option<String>), MoveError> {
        let files = tracked.iter().map(|file| file.path);
        let paths = files.chain(changed.iter().map(String::as_str));
        let spec = self.folder_spec(folder, &FILTER_OF).await?;
        let attributes = self.attributes(spec, folder.path(), paths).await?;
        let filters = self.filters(repo_root).await?;
        let stored: HashSet<&str> = attributes
            .iter()
            .filter(|(_, filter)| filter == LFS)
            .map(|(path, _)| path.as_str())
            .collect();
        let at_risk = changed
            .iter()
            .map(String::as_str)
            .chain(unpushed.iter().map(|change| change.path))
            .find(|path| stored.contains(path));
        if let Some(path) = at_risk {
            return Err(refused(format!(
                "{path} is in Git LFS, and a move can't carry a version that isn't pushed. Commit \
                 and push it, then move the thread."
            )));
        }
        let filtered = through(&attributes, &filters);
        let changed: HashSet<&str> = changed.iter().map(String::as_str).collect();
        check_uncommitted("Git's", folder.path(), &filtered, &changed)?;
        let example = filtered.first().map(|(path, _)| (*path).to_owned());
        Ok((!stored.is_empty(), example))
    }

    /// The filter `.gitattributes` names for each of `paths`, by `spec`, a [`FILTER_OF`] in `cwd`.
    async fn attributes(
        &self,
        spec: ProcessSpec,
        cwd: &Path,
        paths: impl Iterator<Item = &str>,
    ) -> Result<Vec<(String, String)>, WorktreeError> {
        let paths: String = paths.flat_map(|path| [path, "\0"]).collect();
        let listed = self
            .exec_fed(spec, cwd, &FILTER_OF, DEFAULT_TIMEOUT, paths.as_bytes())
            .await?
            .ok(cwd, &FILTER_OF)?;
        let mut listed = listed.split('\0');
        let mut attributes = Vec::new();
        while let (Some(path), Some(_), Some(filter)) =
            (listed.next(), listed.next(), listed.next())
        {
            attributes.push((path.to_owned(), filter.to_owned()));
        }
        Ok(attributes)
    }

    /// Which of `pushed` and `commits`, full object ids the caller checked are hex, one of
    /// `repo_path`'s refs leads to, and where its own `branch` is. When it lacks one of `pushed`,
    /// `origin` is fetched first. A fetch that fails, as offline, is logged.
    ///
    /// # Errors
    ///
    /// [`WorktreeError::NotAGitRepo`] or a git failure.
    pub async fn held_commits(
        &self,
        repo_path: &Path,
        pushed: &[String],
        commits: &[String],
        branch: Option<&str>,
    ) -> Result<HeldCommits, WorktreeError> {
        let repo_root = self.repo_root(repo_path).await?;
        let mut wanted: Vec<&str> = pushed.iter().chain(commits).map(String::as_str).collect();
        wanted.sort_unstable();
        wanted.dedup();
        let mut held = self.present(&repo_root, &wanted).await?;
        if pushed.iter().any(|commit| !held.contains(commit)) {
            let args = ["fetch", "--quiet", "--no-tags", "origin"];
            match self.run_git_for(&repo_root, &args, FETCH_TIMEOUT).await {
                Ok(output) if output.success() => {}
                Ok(output) => {
                    warn!(detail = %describe_failure(&output), "could not fetch origin for a moving thread");
                }
                Err(error) => warn!(%error, "could not fetch origin for a moving thread"),
            }
            held = self.present(&repo_root, &wanted).await?;
        }
        // An object can be here with no ref that leads to it, as after a move that failed. Git
        // doesn't take a bundle that builds on one.
        if !held.is_empty() {
            let mut args = vec!["rev-list"];
            args.extend(held.iter().map(String::as_str));
            args.extend(["--not", "--all"]);
            let loose = self.offline(&repo_root, &args).await?;
            let loose: HashSet<&str> = loose.lines().collect();
            held.retain(|commit| !loose.contains(commit.as_str()));
        }
        let branch_tip = match branch {
            Some(name) if self.valid_branch(&repo_root, name).await? => self
                .local_branch(&repo_root, name)
                .await?
                .filter(|(found, branch)| found == name && !branch.checked_out)
                .map(|(_, branch)| branch.tip),
            _ => None,
        };
        Ok(HeldCommits {
            commits: held,
            branch_tip,
        })
    }

    /// The commits among `ids` that `repo_root` has.
    async fn present(&self, repo_root: &Path, ids: &[&str]) -> Result<Vec<String>, WorktreeError> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut args = vec!["rev-list", "--no-walk=unsorted", "--ignore-missing"];
        args.extend(ids);
        let found = self.offline(repo_root, &args).await?;
        Ok(found.lines().map(str::to_owned).collect())
    }

    /// `git args` in `repo_root`, without a partial clone fetching each object it lacks.
    async fn offline(&self, repo_root: &Path, args: &[&str]) -> Result<String, WorktreeError> {
        let spec = self.offline_spec(repo_root, args);
        self.exec_output(&spec, repo_root, args, DEFAULT_TIMEOUT)
            .await?
            .ok(repo_root, args)
    }

    fn offline_spec(&self, repo_root: &Path, args: &[&str]) -> ProcessSpec {
        // The variable is git 2.44's. Before it, the fetch git starts fails at once instead.
        let full: Vec<&str> = NO_TRANSPORT.iter().chain(args).copied().collect();
        let mut spec = self.git_spec(repo_root, &full);
        spec.inject.set("GIT_NO_LAZY_FETCH", "1");
        spec
    }

    /// Writes `folder`'s work, a thread's in the repository at `repo_path`, to `file` as a bundle,
    /// after the checks of [`Self::inspect_work`]. It leaves out the history of `have`, and refuses
    /// when the target's branch is at `branch_tip` and the thread's history lacks that commit. The
    /// folder, its index, and its branch aren't touched. The same work makes the same tip.
    ///
    /// # Errors
    ///
    /// As [`Self::inspect_work`].
    pub async fn pack_work(
        &self,
        folder: RunFolder<'_>,
        repo_path: &Path,
        run: RunId,
        have: &[String],
        branch_tip: Option<&str>,
        file: &Path,
    ) -> Result<PackedWork, MoveError> {
        let repo_root = self.repo_root(repo_path).await?;
        let work = self.inspect_work(folder, &repo_root).await?;
        if let (Some(tip), Some(branch)) = (branch_tip, &work.branch) {
            let known = !self.present(&repo_root, &[tip]).await?.is_empty();
            if !known || !self.is_ancestor(&repo_root, tip, &work.head).await? {
                return Err(branch_ahead(branch));
            }
        }
        let have: Vec<&str> = have.iter().map(String::as_str).collect();
        let have = self.present(&repo_root, &have).await?;
        let Snapshot { staged, tip } = self.snapshot(folder, &repo_root, &work).await?;
        let except: Vec<&str> = have.iter().map(String::as_str).collect();
        let base = self.check_objects(&repo_root, &tip, &except).await?;
        self.check_files(&repo_root, base.as_deref(), [&work.head, &staged, &tip])
            .await?;
        let reference = format!("refs/parallax/move/{run}");
        self.run_git_ok(&repo_root, &["update-ref", &reference, &tip])
            .await?;
        let bundled = self
            .create_bundle(&repo_root, &reference, &have, file)
            .await;
        let _ = self
            .run_git(&repo_root, &["update-ref", "-d", &reference])
            .await;
        let tip = bundled?.tip;
        let size = tokio::fs::metadata(file)
            .await
            .map_err(|source| WorktreeError::Io {
                path: file.to_owned(),
                source,
            })?
            .len();
        let limit = self.move_limits.bundle_bytes;
        if size > limit {
            return Err(MoveError::TooLarge(format!(
                "This thread's commits and files are {} MiB packed, and a move carries at most {} \
                 MiB. {SMALLER}",
                mib(size),
                mib(limit)
            )));
        }
        Ok(PackedWork {
            tip,
            branch: work.branch,
        })
    }

    /// What [`Self::pack_work`] would make of `folder`'s work now, without the bundle: the same as
    /// before when nothing changed since.
    ///
    /// # Errors
    ///
    /// As [`Self::inspect_work`].
    pub async fn packed_as(
        &self,
        folder: RunFolder<'_>,
        repo_path: &Path,
    ) -> Result<PackedWork, MoveError> {
        let repo_root = self.repo_root(repo_path).await?;
        let work = self.inspect_work(folder, &repo_root).await?;
        let Snapshot { tip, .. } = self.snapshot(folder, &repo_root, &work).await?;
        Ok(PackedWork {
            tip,
            branch: work.branch,
        })
    }

    /// Commits what is staged in `folder` on top of `work`'s commit, and its files on top of that.
    /// No ref points at either. Git keeps no more of a file's mode than whether it runs, so the
    /// second's message lists `work`'s private files, each as a line of JSON.
    async fn snapshot(
        &self,
        folder: RunFolder<'_>,
        repo_root: &Path,
        work: &Work,
    ) -> Result<Snapshot, WorktreeError> {
        let head = work.head.as_str();
        let settings = self.user_settings(repo_root).await?;
        let index = self.temp_index(folder).await?;
        let git = async |args: &[&str]| {
            let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
            let out = self.git_with_index(folder, &index.0, &args).await?;
            Ok::<_, WorktreeError>(out.trim().to_owned())
        };
        let staged = git(&["write-tree"]).await?;
        let mut add: Vec<&str> = settings.iter().map(String::as_str).collect();
        // `--sparse`, or git leaves out a file outside a sparse checkout, which status does list.
        add.extend(["-c", "core.fsmonitor=false", "add", "--sparse", "-A"]);
        git(&add).await?;
        let files = git(&["write-tree"]).await?;
        // The date of `head`, so the same work makes the same commits.
        let date = git(&["show", "--no-patch", "--format=%ct", head]).await?;
        let date = format!("@{date} +0000");
        let commit = async |tree: &str, parent: &str, message: &str| {
            let mut args = IDENTITY.to_vec();
            args.extend(["commit-tree", tree, "-p", parent, "-F", "-"]);
            let mut spec = self.folder_spec(folder, &args).await?;
            spec.inject.set("GIT_AUTHOR_DATE", date.as_str());
            spec.inject.set("GIT_COMMITTER_DATE", date.as_str());
            let (cwd, message) = (folder.path(), message.as_bytes());
            let made = self
                .exec_fed(spec, cwd, &args, DEFAULT_TIMEOUT, message)
                .await?
                .ok(folder.path(), &args)?;
            Ok::<_, WorktreeError>(made.trim().to_owned())
        };
        let staged = commit(&staged, head, "parallax move: staged\n").await?;
        let mut message = "parallax move: files\n\n".to_owned();
        for path in &work.private {
            message.push_str(&serde_json::Value::from(path.as_str()).to_string());
            message.push('\n');
        }
        let tip = commit(&files, &staged, &message).await?;
        Ok(Snapshot { staged, tip })
    }

    /// The `-c` flags that give a call in a worktree the user's own ignore file and line endings,
    /// since it doesn't read their configuration (#166). Without them a file they ignore everywhere
    /// would move, and an edited one would move with the line endings of the disk, as on Windows.
    async fn user_settings(&self, repo_root: &Path) -> Result<Vec<String>, WorktreeError> {
        let args = ["config", "--type=path", "--get", "core.excludesFile"];
        let set = self.run_git(repo_root, &args).await?;
        let path = set.stdout.trim();
        let path = if set.success() && !path.is_empty() {
            path.to_owned()
        } else {
            let base = self.launcher.base();
            let folder = |name| base.get(name).filter(|value| !value.is_empty());
            folder("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .or_else(|| {
                    folder("HOME")
                        .or_else(|| folder("USERPROFILE"))
                        .map(|home| Path::new(home).join(".config"))
                })
                .map(|config| config.join("git").join("ignore"))
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        };
        let mut settings = vec!["-c".to_owned(), format!("core.excludesFile={path}")];
        for key in ["core.autocrlf", "core.eol"] {
            let set = self.run_git(repo_root, &["config", "--get", key]).await?;
            if set.success() {
                settings.extend(["-c".to_owned(), format!("{key}={}", set.stdout.trim())]);
            }
        }
        Ok(settings)
    }

    /// Checks that `repo_root` has every object `tip` needs, and that those the commits `except`
    /// don't lead to are within [`MoveLimits`]. Returns a commit `tip` builds on that `except` do
    /// lead to, if any.
    async fn check_objects(
        &self,
        repo_root: &Path,
        tip: &str,
        except: &[&str],
    ) -> Result<Option<String>, MoveError> {
        let mut args = vec![
            "rev-list",
            "--objects",
            "--boundary",
            // A partial clone's own missing files don't count. Any other fails.
            "--missing=allow-promisor",
            tip,
            "--not",
        ];
        args.extend(except);
        let listed = self
            .run_git_for(repo_root, &args, BUNDLE_TIMEOUT)
            .await?
            .ok(repo_root, &args)?;
        let (base, ids): (Vec<&str>, Vec<&str>) = listed
            .lines()
            .filter_map(|line| line.split(' ').next())
            .partition(|id| id.starts_with('-'));
        let limits = self.move_limits;
        if ids.len() > limits.objects {
            return Err(MoveError::TooLarge(format!(
                "This thread's commits and files are {} Git objects, and a move carries at most \
                 {}. {SMALLER}",
                ids.len(),
                limits.objects
            )));
        }
        let sizes = self.sizes(repo_root, &ids).await?;
        let largest = sizes.values().copied().max().unwrap_or(0);
        if largest > limits.file_bytes {
            return Err(MoveError::TooLarge(format!(
                "One of this thread's files is {} MiB, and a move carries files of at most {} MiB. \
                 {SMALLER}",
                mib(largest),
                mib(limits.file_bytes)
            )));
        }
        let bytes: u64 = sizes.values().sum();
        if bytes > limits.object_bytes {
            return Err(MoveError::TooLarge(format!(
                "This thread's commits and files are {} MiB unpacked, and a move carries at most \
                 {} MiB. {SMALLER}",
                mib(bytes),
                mib(limits.object_bytes)
            )));
        }
        let base = base.first().map(|id| id.trim_start_matches('-').to_owned());
        Ok(base)
    }

    /// The size of each of `ids` that `repo_root` has.
    async fn sizes(
        &self,
        repo_root: &Path,
        ids: &[&str],
    ) -> Result<HashMap<String, u64>, WorktreeError> {
        let args = [
            "cat-file",
            "--batch-check=%(objectname) %(objectsize)",
            "--buffer",
        ];
        let input = Cursor::new(ids.join("\n") + "\n");
        let sizes = self
            .exec_fed(
                self.offline_spec(repo_root, &args),
                repo_root,
                &args,
                BUNDLE_TIMEOUT,
                input,
            )
            .await?
            .ok(repo_root, &args)?;
        Ok(sizes
            .lines()
            .filter_map(|line| {
                let (id, size) = line.split_once(' ')?;
                Some((id.to_owned(), size.parse().ok()?))
            })
            .collect())
    }

    /// Checks that the files of a moving thread's commits are within [`MoveLimits`], before any is
    /// written: a few small objects can make any number of them. `head` is held against `base`, a
    /// commit the repository had, and the two on top of it against `head`.
    async fn check_files(
        &self,
        repo_root: &Path,
        base: Option<&str>,
        [head, staged, tip]: [&str; 3],
    ) -> Result<(), MoveError> {
        let limits = self.move_limits;
        let mut before = match base {
            // What it had can be any size.
            Some(base) => self.tree(repo_root, base, usize::MAX).await?,
            None => HashMap::new(),
        };
        if base != Some(head) {
            let of = (limits.objects, limits.object_bytes);
            before = self.check_tree(repo_root, head, &before, of).await?;
        }
        for commit in [staged, tip] {
            let of = (limits.files, limits.file_bytes);
            self.check_tree(repo_root, commit, &before, of).await?;
        }
        Ok(())
    }

    /// Checks that `commit` has at most `files` files and folders, of at most `bytes`, beside those
    /// in `had`, and returns all it has, as [`Self::tree`] does.
    async fn check_tree(
        &self,
        repo_root: &Path,
        commit: &str,
        had: &HashMap<String, u64>,
        (files, bytes): (usize, u64),
    ) -> Result<HashMap<String, u64>, MoveError> {
        // Each new file can bring a folder.
        let most = had.values().sum::<u64>() + 2 * files as u64;
        let most = usize::try_from(most).unwrap_or(usize::MAX);
        let has = self.tree(repo_root, commit, most).await?;
        let more: Vec<(&str, u64)> = has
            .iter()
            .map(|(id, count)| {
                let before = had.get(id).copied().unwrap_or(0);
                (id.as_str(), count.saturating_sub(before))
            })
            .filter(|(_, more)| *more > 0)
            .collect();
        let ids: Vec<&str> = more.iter().map(|(id, _)| *id).collect();
        // ponytail: a partial clone's missing file has no size here, so it isn't counted.
        let sizes = self.sizes(repo_root, &ids).await?;
        let size = more.iter().fold(0_u64, |sum, (id, more)| {
            let size = sizes.get(*id).copied().unwrap_or(0);
            sum.saturating_add(size.saturating_mul(*more))
        });
        if size > bytes {
            return Err(MoveError::TooLarge(format!(
                "This thread's changes make {} MiB of files, and a move carries at most {} MiB. \
                 {SMALLER}",
                mib(size),
                mib(bytes)
            )));
        }
        Ok(has)
    }

    /// How many times `commit` has each file's and folder's object, stopping past `most` in all.
    async fn tree(
        &self,
        repo_root: &Path,
        commit: &str,
        most: usize,
    ) -> Result<HashMap<String, u64>, MoveError> {
        // Folders too, or ones with nothing but folders in them would never count.
        let args = ["ls-tree", "-r", "-t", commit];
        let mut process = self
            .launcher
            .spawn(&self.git_spec(repo_root, &args))
            .map_err(WorktreeError::from)?;
        let read = async {
            let mut objects = HashMap::new();
            let mut count = 0;
            loop {
                match process.next().await {
                    Some(Output::Line(line)) => {
                        count += 1;
                        if count > most {
                            return Err(MoveError::TooLarge(format!(
                                "This thread's changes make more files than a move carries. \
                                 {SMALLER}"
                            )));
                        }
                        let line = String::from_utf8_lossy(&line);
                        let id = line.split([' ', '\t']).nth(2).unwrap_or_default();
                        *objects.entry(id.to_owned()).or_insert(0) += 1;
                    }
                    Some(Output::Exited(exit)) if exit.info.success() => return Ok(objects),
                    Some(Output::Exited(exit)) => {
                        return Err(git_failed(repo_root, &args, exit.stderr_tail).into());
                    }
                    Some(Output::Oversized { .. }) | None => {
                        return Err(bad_bundle("it has a name too long to read"));
                    }
                }
            }
        };
        tokio::time::timeout(BUNDLE_TIMEOUT, read)
            .await
            .map_err(|_| timed_out(repo_root, &args, BUNDLE_TIMEOUT))?
    }

    /// Creates run `run_id`'s worktree of `repo_path` from `work`, another computer's
    /// [`Self::pack_work`]: its commits, what was staged, and its files. The caller knows no run
    /// `run_id` is recorded, and calls [`Self::keep_moved`] once one is. The branch keeps its name,
    /// unless one of that name is here: then it gets the short run id after it, and the one that is
    /// here isn't touched. A failure leaves no worktree and no branch, and what plxd left when it
    /// died partway goes with the next try.
    ///
    /// # Errors
    ///
    /// [`MoveError::Refused`] when the branch here has commits `work` lacks, or this computer can't
    /// hold the files as they were. [`MoveError::TooLarge`], [`WorktreeError::MissingCommits`],
    /// [`WorktreeError::BadBundle`], or another git failure.
    pub async fn create_moved(
        &self,
        repo_path: &Path,
        run_id: RunId,
        work: &MovedWork,
    ) -> Result<CreatedWorktree, MoveError> {
        let repo_root = self.repo_root(repo_path).await?;
        let base = self.unpack(&repo_root, work).await?;
        let staged = self.only_parent(&repo_root, &work.tip).await?;
        let head = self.only_parent(&repo_root, &staged).await?;
        self.check_files(&repo_root, base.as_deref(), [&head, &staged, &work.tip])
            .await?;

        let guard = self.lock_repo(&repo_root).await;
        let folder = self.root.join(project_dir_name(&repo_root));
        let mut path = folder.join(run_id.to_string());
        self.drop_moved(&repo_root, &path).await?;
        // A deleted thread's worktree can stay on disk (PLX-1524), and it isn't this one's to take.
        let mut n = 1;
        while path.symlink_metadata().is_ok() {
            n += 1;
            path = folder.join(format!("{run_id}-{n}"));
            self.drop_moved(&repo_root, &path).await?;
        }
        let branch = self
            .moved_branch(&repo_root, run_id, work.branch.as_deref(), &head)
            .await?;
        create_parent(&path).await?;
        let note = moving_note(&path);
        tokio::fs::write(&note, format!("{head} {branch}"))
            .await
            .map_err(|source| WorktreeError::Io { path: note, source })?;
        let path_arg = path.to_string_lossy();
        let add = [
            "worktree",
            "add",
            "--no-checkout",
            "-b",
            &*branch,
            &*path_arg,
            &*head,
        ];
        let added = self.run_git_ok(&repo_root, &add).await;
        drop(guard);
        let made = match added {
            Ok(_) => {
                self.write_moved(&repo_root, &path, [&head, &staged, &work.tip])
                    .await
            }
            Err(error) => Err(error.into()),
        };
        match made {
            Ok(git_dir) => Ok(CreatedWorktree {
                path,
                branch,
                base: head,
                git_dir,
                base_dirty: false,
            }),
            Err(error) => {
                let _guard = self.lock_repo(&repo_root).await;
                if let Err(cleanup) = self.drop_moved(&repo_root, &path).await {
                    warn!(path = %path.display(), %cleanup, "could not remove a moved thread's worktree");
                }
                Err(error)
            }
        }
    }

    /// Keeps `path`, a worktree of [`Self::create_moved`]'s, now that a run is recorded for it.
    pub async fn keep_moved(&self, path: &Path) {
        let _ = tokio::fs::remove_file(moving_note(path)).await;
    }

    /// Removes the worktree and branch [`Self::create_moved`] was making at `path`, however far it
    /// got, going by the note it left. Does nothing without one. The caller holds the repo's lock.
    async fn drop_moved(&self, repo_root: &Path, path: &Path) -> Result<(), WorktreeError> {
        let note = moving_note(path);
        let Ok(text) = tokio::fs::read_to_string(&note).await else {
            return Ok(());
        };
        let at = path.to_string_lossy();
        // Twice, for one git was still adding, which it keeps locked.
        let remove = ["worktree", "remove", "--force", "--force", &*at];
        if !self.run_git(repo_root, &remove).await?.success() {
            let _ = self.run_git(repo_root, &["worktree", "unlock", &at]).await;
            if path.symlink_metadata().is_ok() {
                self.remove_orphan(path).await?;
            }
            let _ = self.run_git(repo_root, &["worktree", "prune"]).await;
        }
        // The branch was new. One with commits since, or in use, has become someone's.
        if let Some((head, name)) = text.split_once(' ')
            && let Some((found, branch)) = self.local_branch(repo_root, name).await?
            && found == name
            && branch.tip == head
            && !branch.checked_out
        {
            let reference = format!("refs/heads/{name}");
            self.run_git_ok(repo_root, &["update-ref", "-d", &reference, head])
                .await?;
        }
        let _ = tokio::fs::remove_file(note).await;
        Ok(())
    }

    /// Checks `work`'s bundle and adds its objects to `repo_root`, where nothing refers to them yet.
    /// Returns what [`Self::check_objects`] does.
    async fn unpack(
        &self,
        repo_root: &Path,
        work: &MovedWork,
    ) -> Result<Option<String>, MoveError> {
        let pack = self
            .check_bundle(repo_root, &work.bundle, &work.tip)
            .await?;
        let io = |source| WorktreeError::Io {
            path: work.bundle.clone(),
            source,
        };
        let mut file = tokio::fs::File::open(&work.bundle).await.map_err(io)?;
        file.seek(SeekFrom::Start(pack)).await.map_err(io)?;
        // `git bundle unbundle` runs this without the check.
        let args = [
            "index-pack",
            "--stdin",
            "--fix-thin",
            "--fsck-objects",
            "--threads=1",
        ];
        let mut spec = self.git_spec(repo_root, &args);
        // The most memory git takes at once, since a pack only claims how big an object is.
        let most = self.move_limits.file_bytes + 1024 * 1024;
        spec.inject.set("GIT_ALLOC_LIMIT", most.to_string());
        let unpacked = self
            .exec_fed(spec, repo_root, &args, BUNDLE_TIMEOUT, file)
            .await?;
        if !unpacked.success() {
            return Err(bad_bundle(&describe_failure(&unpacked)));
        }
        match self.check_objects(repo_root, &work.tip, &["--all"]).await {
            Err(MoveError::Git(WorktreeError::GitFailed { detail, .. })) => {
                Err(bad_bundle(&detail))
            }
            checked => checked,
        }
    }

    /// The one parent of `commit`, one of the two [`Self::snapshot`] makes.
    async fn only_parent(&self, repo_root: &Path, commit: &str) -> Result<String, MoveError> {
        let args = ["rev-list", "--parents", "--max-count=1", commit];
        let line = self.run_git_ok(repo_root, &args).await?;
        let mut parents = line.split_whitespace().skip(1);
        match (parents.next(), parents.next()) {
            (Some(parent), None) => Ok(parent.to_owned()),
            _ => Err(bad_bundle("its commits aren't a moving thread's")),
        }
    }

    /// The new branch a moved thread at `head` gets for `wanted`. The caller holds the repo's lock.
    async fn moved_branch(
        &self,
        repo_root: &Path,
        run_id: RunId,
        wanted: Option<&str>,
        head: &str,
    ) -> Result<String, MoveError> {
        // The source leaves its default branch out, but this computer's can be another.
        let default = self.origin_default(repo_root).await?;
        let default = default.strip_prefix("origin/").unwrap_or(&default);
        let wanted = wanted.filter(|name| name.to_lowercase() != default.to_lowercase());
        let mut kept = None;
        if let Some(name) = wanted {
            if !self.valid_branch(repo_root, name).await? {
                return Err(refused("The thread's branch has a name Git doesn't allow."));
            }
            match self.local_branch(repo_root, name).await? {
                Some((found, branch)) if found == name => {
                    let in_it = self.is_ancestor(repo_root, &branch.tip, head).await?;
                    if !branch.checked_out && !in_it {
                        return Err(branch_ahead(name));
                    }
                    kept = Some(format!("{name}-{}", short_hash(&run_id.to_string())));
                }
                None if !self.folder_clash(repo_root, name).await? => kept = Some(name.to_owned()),
                // Its name can't be used beside a branch that is here.
                _ => {}
            }
        }
        let name = match kept {
            Some(name) => name,
            None => self.free_branch(repo_root, run_id, None).await?,
        };
        let mut free = name.clone();
        let mut n = 1;
        while self.local_branch(repo_root, &free).await?.is_some() {
            n += 1;
            free = format!("{name}-{n}");
        }
        Ok(free)
    }

    /// Whether `name` can be a branch and can't be read as an option.
    async fn valid_branch(&self, repo_root: &Path, name: &str) -> Result<bool, WorktreeError> {
        if name.len() > MAX_BRANCH_BYTES || name.starts_with('-') || name.contains('\0') {
            return Ok(false);
        }
        let args = ["check-ref-format", &format!("refs/heads/{name}")];
        Ok(self.run_git(repo_root, &args).await?.success())
    }

    /// The branch in `repo_root` called `name`, or one whose name differs only by case, which some
    /// disks can't tell apart, with its name.
    async fn local_branch(
        &self,
        repo_root: &Path,
        name: &str,
    ) -> Result<Option<(String, LocalBranch)>, WorktreeError> {
        let format = "--format=%(objectname) %(refname:lstrip=2) %(worktreepath)";
        let args = [
            "for-each-ref",
            "--ignore-case",
            format,
            &format!("refs/heads/{name}"),
        ];
        let listed = self.run_git_ok(repo_root, &args).await?;
        let mut found = None;
        for line in listed.lines() {
            let mut fields = line.splitn(3, ' ');
            let (Some(tip), Some(branch)) = (fields.next(), fields.next()) else {
                continue;
            };
            // It also lists the branches in a folder of that name.
            if branch.to_lowercase() != name.to_lowercase() {
                continue;
            }
            let exact = branch == name;
            if exact || found.is_none() {
                let branch = branch.to_owned();
                let checked_out = fields.next().is_some_and(|path| !path.is_empty());
                let tip = tip.to_owned();
                found = Some((branch, LocalBranch { tip, checked_out }));
            }
            if exact {
                break;
            }
        }
        Ok(found)
    }

    /// Fills the worktree at `path`, added at `head` with `--no-checkout`: its files from `tip`, its
    /// index from `staged`. Checks that git sees the same work there as on the computer it's from,
    /// then runs the filters of [`Self::filter_moved`].
    /// Returns the worktree's git folder, which is trusted now, before any worker has run (#166).
    async fn write_moved(
        &self,
        repo_root: &Path,
        path: &Path,
        [head, staged, tip]: [&str; 3],
    ) -> Result<PathBuf, MoveError> {
        let git_dir = self
            .run_git_ok(path, &["rev-parse", "--absolute-git-dir"])
            .await?;
        let git_dir = PathBuf::from(git_dir.trim());
        let filters_off = filters_off(&self.filters(path).await?);
        let run = async |args: &[&str]| {
            let mut spec = self.git_spec(path, args);
            for (name, value) in &filters_off {
                spec.inject.set(name, value);
            }
            self.exec_output(&spec, path, args, BUNDLE_TIMEOUT).await
        };
        let git = async |args: &[&str]| run(args).await?.ok(path, args);
        let workers = self.checkout_workers(path).await?;
        let mut files: Vec<&str> = workers.iter().map(String::as_str).collect();
        files.extend([
            // Every file, whichever ones the user's own checkout leaves out.
            "-c",
            "core.sparseCheckout=false",
            "-c",
            "submodule.recurse=false",
            "read-tree",
            "--reset",
            "-u",
            tip,
        ]);
        git(&files).await?;
        // A file this disk has something else in, line endings aside, which can be its own.
        let mut differ = vec!["diff-files", "--numstat", "-z", "--ignore-cr-at-eol"];
        differ.extend(["--no-renames", "--ignore-submodules=all"]);
        differ.extend(NO_DIFF_DRIVERS);
        let differ = git(&differ).await?;
        let lost: Vec<&str> = fields(&differ)
            .filter_map(|line| {
                let mut columns = line.splitn(3, '\t');
                let counts = [columns.next()?, columns.next()?];
                let name = columns.next()?;
                let there = counts == ["0", "0"] && path.join(name).symlink_metadata().is_ok();
                (!there).then_some(name)
            })
            .collect();
        if !lost.is_empty() {
            return Err(refused(format!(
                "The other computer's disk can't hold {} as it is here, as when two names differ \
                 only by case or by how an accent is written. Rename one, then move the thread.",
                list_paths(&lost)
            )));
        }
        let mut uncommitted = self.differing(path, head, staged).await?;
        uncommitted.extend(self.differing(path, staged, tip).await?);
        let uncommitted: HashSet<&str> = uncommitted.iter().map(String::as_str).collect();
        // The ones Self::snapshot says only their owner could use.
        let made = git(&["cat-file", "commit", tip]).await?;
        let private = made
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok());
        for name in private.filter(|name: &String| uncommitted.contains(name.as_str())) {
            let file = path.join(name);
            if is_file(&file) {
                keep_to_owner(&file).map_err(|source| WorktreeError::Io { path: file, source })?;
            }
        }
        git(&["read-tree", "--reset", staged]).await?;

        let index = git(&["write-tree"]).await?;
        let at = git(&["rev-parse", "HEAD", &format!("{staged}^{{tree}}")]).await?;
        if at.lines().collect::<Vec<_>>() != [head, index.trim()] {
            return Err(bad_bundle("the worktree doesn't match it"));
        }
        git(&["update-index", "-q", "--refresh"]).await?;
        let seen = git(&["diff-files", "--name-only", "-z", "--ignore-submodules=all"]).await?;
        let seen: HashSet<&str> = fields(&seen).collect();
        let edited = [
            "diff-tree",
            "-r",
            "--name-only",
            "-z",
            "--no-renames",
            // A new file isn't in the index.
            "--diff-filter=a",
            staged,
            tip,
        ];
        let edited = git(&edited).await?;
        let unseen: Vec<&str> = fields(&edited)
            .filter(|name| !seen.contains(name))
            .collect();
        if !unseen.is_empty() {
            return Err(refused(format!(
                "The other computer's Git doesn't see this thread's change to {}, because it \
                 converts line endings or ignores file modes there. Commit the change, then move \
                 the thread.",
                list_paths(&unseen)
            )));
        }
        self.filter_moved(repo_root, path, &git_dir, tip, &uncommitted)
            .await?;
        Ok(git_dir)
    }

    /// Passes the files at `path` through the filters of this computer's own configuration, as a
    /// checkout here does, so git-crypt's, say, are readable. They are there as git keeps them, and
    /// checked. The rule:
    ///
    /// - A filter's command comes from this computer's configuration and nowhere else. A
    ///   `.gitattributes` from the other computer only picks one by its name, and does nothing when
    ///   there's none of that name here. A command that runs a file of the repository is refused
    ///   when the thread, at `tip`, has another version of it than `repo_root`'s own checkout.
    /// - Only `smudge` runs, the way to the disk, and never `clean`, the way back. So a filter with
    ///   no `smudge` does nothing here.
    /// - Only a committed file goes through one. When one of the thread's `uncommitted` files has a
    ///   filter here, the move is refused.
    /// - Every filter not checked for these files is off, and Git LFS's always is.
    /// - A filter that fails, or takes longer than [`MoveLimits::filter_time`], is refused.
    ///
    /// What the files are then goes in [`FILTERED`] in `git_dir`, for [`Self::is_as_moved`].
    async fn filter_moved(
        &self,
        repo_root: &Path,
        path: &Path,
        git_dir: &Path,
        tip: &str,
        uncommitted: &HashSet<&str>,
    ) -> Result<(), MoveError> {
        let filters = self.filters(path).await?;
        let listed = self.run_git_ok(path, &["ls-files", "-z"]).await?;
        // A new file isn't in the index.
        let files: HashSet<&str> = fields(&listed).collect();
        let files = files.union(uncommitted).copied();
        let spec = self.git_spec(path, &FILTER_OF);
        let attributes = self.attributes(spec, path, files).await?;
        let mut filtered = through(&attributes, &filters);
        check_uncommitted("the other computer's", path, &filtered, uncommitted)?;
        filtered.retain(|(name, filter)| {
            !filters[*filter].smudge().is_empty()
                // Not one the thread deleted, nor a link or a submodule, which git passes through
                // none.
                && !uncommitted.contains(name)
                && is_file(&path.join(name))
        });
        if filtered.is_empty() {
            return Ok(());
        }

        let used: BTreeSet<&str> = filtered.iter().map(|(_, filter)| *filter).collect();
        for name in &used {
            let command = filters[*name].smudge();
            self.check_command(repo_root, path, tip, name, command)
                .await?;
        }

        let io = |path: PathBuf| move |source| WorktreeError::Io { path, source };
        let mut files = String::new();
        for (name, _) in &filtered {
            let file = path.join(name);
            // Git writes only a file that isn't as its index has it.
            tokio::fs::remove_file(&file).await.map_err(io(file))?;
            files.extend([*name, "\0"]);
        }
        // `-u` puts the files in the index as they are now, as a checkout does. Without it git
        // would run `clean` to see whether they changed.
        let args = ["checkout-index", "-u", "-z", "--stdin"];
        let mut spec = self.git_spec(path, &args);
        for (name, value) in only_smudge(&filters, &used) {
            spec.inject.set(name, value);
        }
        let limit = self.move_limits.filter_time;
        let written = self
            .exec_fed(spec, path, &args, limit, files.as_bytes())
            .await;
        let why = match written {
            Ok(output) if output.success() => None,
            Ok(output) => Some(format!("failed: {}", describe_failure(&output))),
            Err(WorktreeError::Timeout { .. }) => {
                Some(format!("took more than {} seconds", limit.as_secs()))
            }
            Err(error) => return Err(error.into()),
        };
        if let Some(why) = why {
            let used = Vec::from_iter(used).join(", ");
            return Err(refused(format!(
                "The other computer's Git filter {used} {why}. Fix the filter or turn it off \
                 there, then move the thread."
            )));
        }

        let names = filtered.iter().map(|(name, _)| (*name).to_owned());
        let prints = fingerprints(path, names.collect())
            .await
            .map_err(io(path.to_owned()))?;
        let prints = serde_json::json!(prints).to_string();
        let file = git_dir.join(FILTERED);
        tokio::fs::write(&file, prints).await.map_err(io(file))?;
        Ok(())
    }

    /// Refuses filter `name`, one of this computer's, when `command` runs a file of the repository
    /// that `tip`, in the worktree at `path`, has otherwise than `repo_root`'s own checkout.
    async fn check_command(
        &self,
        repo_root: &Path,
        path: &Path,
        tip: &str,
        name: &str,
        command: &str,
    ) -> Result<(), MoveError> {
        let checkout = ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"];
        let checkout = self.run_git(repo_root, &checkout).await?;
        let other = if checkout.success() {
            self.differing(path, checkout.stdout.trim(), tip).await?
        } else {
            let all = ["ls-tree", "-r", "--name-only", "-z", tip];
            let all = self.run_git_ok(path, &all).await?;
            fields(&all).map(str::to_owned).collect()
        };
        match runs_one(command, &other) {
            Some(file) => Err(refused(format!(
                "The other computer's Git filter {name} runs {file}, and this thread has another \
                 version of it than the checkout there. Make the two the same, then move the \
                 thread."
            ))),
            None => Ok(()),
        }
    }

    /// The files that commits `a` and `b` don't have the same.
    async fn differing(&self, cwd: &Path, a: &str, b: &str) -> Result<Vec<String>, WorktreeError> {
        let args = ["diff-tree", "-r", "--name-only", "-z", "--no-renames", a, b];
        let listed = self.run_git_ok(cwd, &args).await?;
        Ok(fields(&listed).map(str::to_owned).collect())
    }

    /// Whether the worktree at `path` is still what [`Self::create_moved`] made of `tip`: its
    /// commit, what is staged, and its files, with no other file there, an ignored one included. No
    /// filter runs: the files that went through one are held against what they were then.
    ///
    /// # Errors
    ///
    /// A git failure.
    pub async fn is_as_moved(&self, path: &Path, tip: &str) -> Result<bool, WorktreeError> {
        let head = ["rev-parse", "HEAD", &format!("{tip}~2")];
        let head = self.run_git_ok(path, &head).await?;
        let staged = ["diff-index", "--cached", "--quiet", &format!("{tip}~1")];
        let staged = self.run_git(path, &staged).await?;
        let same = |(now, then)| now == then;
        if !head.trim().split_once('\n').is_some_and(same) || !staged.success() {
            return Ok(false);
        }

        let git_dir = ["rev-parse", "--absolute-git-dir"];
        let git_dir = self.run_git_ok(path, &git_dir).await?;
        let git_dir = Path::new(git_dir.trim());
        // A new index, so git reads every file.
        let index = TempIndex(git_dir.join(format!("parallax-move-index-{}", Uuid::now_v7())));
        let filters_off = filters_off(&self.filters(path).await?);
        let git = async |args: &[&str]| {
            let mut spec = self.git_spec(path, args);
            for (name, value) in &filters_off {
                spec.inject.set(name, value);
            }
            spec.inject.set("GIT_INDEX_FILE", index.0.as_os_str());
            self.exec_output(&spec, path, args, BUNDLE_TIMEOUT)
                .await?
                .ok(path, args)
        };
        git(&["-c", "core.sparseCheckout=false", "read-tree", tip]).await?;
        git(&["update-index", "-q", "--ignore-submodules", "--refresh"]).await?;
        let changed = ["diff-files", "--name-only", "-z", "--ignore-submodules=all"];
        let changed = git(&changed).await?;
        let others = git(&["ls-files", "--others", "-z"]).await?;

        let filtered = tokio::fs::read(git_dir.join(FILTERED)).await;
        let filtered = filtered.unwrap_or_default();
        let filtered: BTreeMap<String, String> =
            serde_json::from_slice(&filtered).unwrap_or_default();
        let now = fingerprints(path, filtered.keys().cloned().collect()).await;
        Ok(fields(&others).next().is_none()
            && fields(&changed).all(|name| filtered.contains_key(name))
            && now.is_ok_and(|now| now == filtered))
    }

    /// Every filter the user's configuration has, by its name.
    async fn filters(&self, path: &Path) -> Result<HashMap<String, Filter>, WorktreeError> {
        let pattern = r"^filter\..*\.(clean|smudge|process)$";
        let args = ["config", "-z", "--get-regexp", pattern];
        let configured = self.run_git(path, &args).await?.stdout;
        let mut filters: HashMap<String, Filter> = HashMap::new();
        for entry in fields(&configured) {
            let (key, command) = entry.split_once('\n').unwrap_or((entry, ""));
            let Some((name, step)) = key
                .strip_prefix("filter.")
                .and_then(|rest| rest.rsplit_once('.'))
            else {
                continue;
            };
            let filter = filters.entry(name.to_owned()).or_default();
            let command = command.to_owned();
            match step {
                "clean" => filter.clean = command,
                "smudge" => filter.smudge = command,
                _ => filter.process = Some(command),
            }
        }
        Ok(filters)
    }

    /// [`Self::exec_output`] of `spec` with `input` on its stdin.
    async fn exec_fed(
        &self,
        mut spec: ProcessSpec,
        cwd: &Path,
        args: &[&str],
        limit: Duration,
        mut input: impl AsyncRead + Unpin,
    ) -> Result<GitOutput, WorktreeError> {
        spec.stdin = StdinMode::Piped;
        spec.limits.max_line_bytes = self.max_git_line_bytes;
        let mut process = self.launcher.spawn(&spec)?;
        let stdin = process.take_stdin();
        let feed = async {
            if let Some(mut stdin) = stdin {
                // A git that stops reading says why when it exits.
                let _ = tokio::io::copy(&mut input, &mut stdin).await;
            }
        };
        let run = async { tokio::join!(collect(process, cwd, args), feed).0 };
        let (stdout, exit) = tokio::time::timeout(limit, run)
            .await
            .map_err(|_| timed_out(cwd, args, limit))??;
        Ok(GitOutput {
            stdout: String::from_utf8_lossy(&stdout).into_owned(),
            exit,
        })
    }
}

fn bad_bundle(why: &str) -> MoveError {
    WorktreeError::BadBundle(format!("the thread's work can't be used here: {why}")).into()
}

fn branch_ahead(branch: &str) -> MoveError {
    refused(format!(
        "The other computer's branch {branch} has commits this thread doesn't. Bring them here, or \
         rename that branch there, then move the thread."
    ))
}

/// The files of `attributes`, each with its filter, that go through one of `filters` other than Git
/// LFS's.
fn through<'a>(
    attributes: &'a [(String, String)],
    filters: &HashMap<String, Filter>,
) -> Vec<(&'a str, &'a str)> {
    attributes
        .iter()
        // Git does nothing for a filter with no command.
        .filter(|(_, name)| name != LFS && filters.get(name).is_some_and(Filter::runs))
        .map(|(path, name)| (path.as_str(), name.as_str()))
        .collect()
}

/// Refuses a file of `folder` in both `filtered`, a [`through`], and `uncommitted`. `whose` is the
/// computer with the filter. A deleted file or a link doesn't go through it.
fn check_uncommitted(
    whose: &str,
    folder: &Path,
    filtered: &[(&str, &str)],
    uncommitted: &HashSet<&str>,
) -> Result<(), MoveError> {
    let found = filtered
        .iter()
        .find(|(path, _)| uncommitted.contains(path) && is_file(&folder.join(path)));
    match found {
        Some((path, filter)) => Err(refused(format!(
            "{path} has uncommitted changes, and {whose} {filter} filter changes what a commit keeps \
             of it, so a move can't carry it as it is here. Commit it, then move the thread."
        ))),
        None => Ok(()),
    }
}

/// The file among `files`, paths in a repository, that `command` runs or reads, going by its words.
/// Git runs it at the top of the worktree.
fn runs_one<'a>(command: &str, files: &'a [String]) -> Option<&'a str> {
    let words = command
        .split(|c: char| c.is_whitespace() || "\"'`;|&()$={}<>".contains(c))
        // Not one that names a file elsewhere on this computer.
        .filter(|word| !word.starts_with("~/"))
        .filter(|word| !(Path::new(word).is_absolute() && Path::new(word).exists()));
    for word in words {
        let word = word.trim_start_matches("./");
        let found = files.iter().find(|file| {
            // As in `$PWD/tools/strip`.
            word.strip_suffix(file.as_str())
                .is_some_and(|before| before.is_empty() || before.ends_with('/'))
        });
        if let Some(file) = found {
            return Some(file);
        }
    }
    None
}

/// The environment that sets `settings` over the user's configuration.
fn config_over(settings: Vec<(String, &str)>) -> Vec<(String, String)> {
    let mut environment = vec![("GIT_CONFIG_COUNT".to_owned(), settings.len().to_string())];
    for (n, (key, value)) in settings.into_iter().enumerate() {
        environment.push((format!("GIT_CONFIG_KEY_{n}"), key));
        environment.push((format!("GIT_CONFIG_VALUE_{n}"), value.to_owned()));
    }
    environment
}

/// The settings that turn filter `name` off.
fn off(name: &str) -> [(String, &'static str); 4] {
    [
        ("clean", ""),
        ("smudge", ""),
        ("process", ""),
        ("required", "false"),
    ]
    .map(|(key, value)| (format!("filter.{name}.{key}"), value))
}

/// The environment that turns off all of `filters`, so a `.gitattributes` from another computer
/// runs none.
fn filters_off(filters: &HashMap<String, Filter>) -> Vec<(String, String)> {
    config_over(filters.keys().flat_map(|name| off(name)).collect())
}

/// The environment for a git that runs those of `filters` in `used`, and only to write files. Git
/// goes on without a filter that fails, unless it's required.
fn only_smudge(filters: &HashMap<String, Filter>, used: &BTreeSet<&str>) -> Vec<(String, String)> {
    let mut settings = Vec::new();
    for name in filters.keys() {
        if used.contains(name.as_str()) {
            settings.push((format!("filter.{name}.clean"), ""));
            settings.push((format!("filter.{name}.required"), "true"));
        } else {
            settings.extend(off(name));
        }
    }
    config_over(settings)
}

/// What each of `files`, paths in `folder`, is now: its permissions and its contents' hash.
async fn fingerprints(
    folder: &Path,
    files: Vec<String>,
) -> std::io::Result<BTreeMap<String, String>> {
    let folder = folder.to_owned();
    let read = move || {
        let mut buffer = vec![0; 64 * 1024];
        let mut prints = BTreeMap::new();
        for name in files {
            let path = folder.join(&name);
            if !is_file(&path) {
                return Err(std::io::ErrorKind::NotFound.into());
            }
            let mut file = std::fs::File::open(path)?;
            let mut hash = Sha256::new();
            loop {
                match file.read(&mut buffer)? {
                    0 => break,
                    read => hash.update(&buffer[..read]),
                }
            }
            let hash = data_encoding::HEXLOWER.encode(&hash.finalize());
            let permissions = file.metadata()?.permissions();
            prints.insert(name, format!("{hash} {permissions:?}"));
        }
        Ok(prints)
    };
    tokio::task::spawn_blocking(read)
        .await
        .unwrap_or_else(|error| Err(std::io::Error::other(error)))
}

/// Whether `path` is a file, and not a link to one.
fn is_file(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|meta| meta.is_file())
}

/// Whether `path` is a file only its owner can use.
#[cfg(unix)]
fn owner_only(path: &Path) -> bool {
    let meta = path.symlink_metadata();
    meta.is_ok_and(|meta| {
        let mode = meta.permissions().mode();
        meta.is_file() && mode & 0o777 == mode & 0o700
    })
}

#[cfg(not(unix))]
fn owner_only(_: &Path) -> bool {
    false
}

/// Makes `file` one only its owner can use.
#[cfg(unix)]
fn keep_to_owner(file: &Path) -> std::io::Result<()> {
    let mode = file.symlink_metadata()?.permissions().mode() & 0o700;
    std::fs::set_permissions(file, std::fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
#[expect(clippy::unnecessary_wraps, reason = "it can fail on unix")]
fn keep_to_owner(_: &Path) -> std::io::Result<()> {
    Ok(())
}

/// `bytes` in MiB, rounded up.
fn mib(bytes: u64) -> u64 {
    bytes.div_ceil(1024 * 1024)
}

/// The newest [`NEWEST`] of `history`, then ever fewer, and its oldest.
fn spaced(history: &[&str]) -> Vec<String> {
    let mut picked = Vec::new();
    let mut at = 0;
    while at < history.len() {
        picked.push(history[at].to_owned());
        at += if at < NEWEST { 1 } else { at / 8 };
    }
    if let Some(oldest) = history.last()
        && picked.last().is_none_or(|last| last != oldest)
    {
        picked.push((*oldest).to_owned());
    }
    picked
}

/// Where [`WorktreeManager::create_moved`] notes the commit and branch of the worktree it's making
/// at `path`, until a run is recorded for it.
fn moving_note(path: &Path) -> PathBuf {
    path.with_extension("moving")
}

/// The entries of a `-z` output, which plxd reads with a line end after the last.
fn fields(output: &str) -> impl Iterator<Item = &str> {
    let entries = output.trim_end_matches('\n').split('\0');
    entries.filter(|entry| !entry.is_empty())
}

/// A file a commit changed, as `git log --raw` lists it.
struct RawChange<'a> {
    /// Its mode since.
    mode: &'a str,
    path: &'a str,
}

/// What `git log -z --format= --raw` lists.
fn raw_changes(log: &str) -> Vec<RawChange<'_>> {
    let mut entries = fields(log);
    let mut changes = Vec::new();
    while let Some(entry) = entries.next() {
        let mode = entry
            .trim_start()
            .strip_prefix(':')
            .and_then(|modes| modes.split(' ').nth(1));
        if let Some(mode) = mode
            && let Some(path) = entries.next()
        {
            changes.push(RawChange { mode, path });
        }
    }
    changes
}

/// The folders that one of `files`, paths in `folder`, is in and that are repositories of their
/// own. Git lists the files of one that has any it tracks, and never its `.git`.
fn nested_repositories<'a>(folder: &Path, files: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut looked = HashSet::new();
    let mut found = Vec::new();
    for mut path in files {
        while let Some((parent, _)) = path.rsplit_once('/') {
            if !looked.insert(parent) {
                break;
            }
            if folder.join(parent).join(".git").symlink_metadata().is_ok() {
                found.push(parent.to_owned());
            }
            path = parent;
        }
    }
    found
}

/// What `git status --porcelain=v2 --branch -z --no-renames` lists.
#[derive(Default)]
struct Changes {
    branch: Option<String>,
    /// Every path with a change, untracked ones included.
    paths: Vec<String>,
    untracked: Vec<String>,
    conflicts: Vec<String>,
    submodules: Vec<String>,
    /// Folders that are repositories of their own.
    repositories: Vec<String>,
}

impl Changes {
    fn parse(status: &str) -> Self {
        let mut changes = Self::default();
        for record in status.trim_end_matches('\n').split('\0') {
            let Some((kind, rest)) = record.split_once(' ') else {
                continue;
            };
            // How many fields come before the path.
            let path = |fields: usize| rest.splitn(fields + 1, ' ').nth(fields).map(str::to_owned);
            match kind {
                "#" => {
                    if let Some(branch) = rest.strip_prefix("branch.head ") {
                        changes.branch = (branch != "(detached)").then(|| branch.to_owned());
                    }
                }
                "1" => {
                    let submodule = rest
                        .split(' ')
                        .nth(1)
                        .is_some_and(|sub| sub.starts_with('S'));
                    let list = if submodule {
                        &mut changes.submodules
                    } else {
                        &mut changes.paths
                    };
                    list.extend(path(7));
                }
                "u" => changes.conflicts.extend(path(9)),
                "?" if rest.ends_with('/') => changes
                    .repositories
                    .push(rest.trim_end_matches('/').to_owned()),
                "?" => {
                    changes.paths.push(rest.to_owned());
                    changes.untracked.push(rest.to_owned());
                }
                _ => {}
            }
        }
        changes
    }

    /// Refuses what a move can't carry.
    fn check(&self) -> Result<(), MoveError> {
        if !self.conflicts.is_empty() {
            return Err(refused(format!(
                "This thread's folder has merge conflicts in {}. Resolve them, then move the \
                 thread.",
                list_paths(&self.conflicts)
            )));
        }
        if !self.submodules.is_empty() {
            return Err(refused(format!(
                "This thread has changes in a submodule, which a move can't carry: {}. Commit and \
                 push them in the submodule, commit its new version here, then move the thread.",
                list_paths(&self.submodules)
            )));
        }
        if !self.repositories.is_empty() {
            return Err(refused(format!(
                "This thread's folder has another Git repository inside it, which a move can't \
                 carry: {}. Move it out, delete it, or add it to .gitignore, then move the thread.",
                list_paths(&self.repositories)
            )));
        }
        Ok(())
    }
}
