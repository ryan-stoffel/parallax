//! Per-turn checkpoints' git calls (0062), after T3 Code's `GitVcsDriver` checkpoints: capture a
//! thread's folder into a ref, diff two refs, restore the folder to one, and delete refs.
//!
//! A capture never touches the folder's own index or branch. It copies the real index to a
//! temporary `GIT_INDEX_FILE`, so `add -A` reuses its stat data instead of hashing every file,
//! then writes that index's tree and a commit of it with no parent, and points the ref at it.
//! Writes are fsynced, as T3's are, since a torn ref under `refs/` breaks every later fetch.
//! Like every call in a run's folder, each runs pinned and hardened in a worktree (#166), and
//! hookless in a checkout ([`RunFolder`]).

use parallax_protocol::ReviewCommit;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use super::folder::RunFolder;
use super::ignore::{MOST_LEFT_OUT, rule};
use super::review::{list_paths, z_tokens};
use super::{
    DEFAULT_TIMEOUT, GitOutput, NO_DIFF_DRIVERS, NO_TRANSPORT, WorktreeError, WorktreeManager,
    collect_capped, git_failed, owned_args, timed_out,
};

/// `-c` overrides for a capture's writes: fsynced objects and refs, and no filesystem monitor,
/// which a checkout's own config could otherwise turn on.
const DURABLE: &[&str] = &[
    "-c",
    "core.fsync=objects,reference",
    "-c",
    "core.fsyncMethod=fsync",
    "-c",
    "core.fsmonitor=false",
];

/// The identity a checkpoint's commit is made as. It is never on a branch.
pub(super) const IDENTITY: &[&str] = &[
    "-c",
    "user.name=Parallax",
    "-c",
    "user.email=parallax@localhost",
];

/// Prefixes that win over a repository's `diff.noprefix` or `diff.mnemonicPrefix`, so a patch's
/// paths always start `a/` and `b/`.
const PREFIXES: &[&str] = &["--src-prefix=a/", "--dst-prefix=b/"];

/// How [`WorktreeManager::diff_checkpoints`] reports a diff.
#[derive(Clone, Copy, Debug)]
pub enum DiffFormat {
    /// A unified patch, whitespace changes left out when `ignore_whitespace`.
    Patch {
        /// Whether whitespace-only changes are left out.
        ignore_whitespace: bool,
    },
    /// `--numstat -z`, for [`parse_numstat_z`].
    Numstat,
}

/// One line of [`WorktreeManager::review_commits`]'s `git log`.
fn parse_review_commit(line: &str) -> Option<ReviewCommit> {
    let mut fields = line.split('\0');
    Some(ReviewCommit {
        sha: fields.next()?.to_owned(),
        subject: fields.next()?.to_owned(),
        author: fields.next()?.to_owned(),
        committed_at: fields.next()?.to_owned(),
    })
}

impl WorktreeManager {
    /// Captures `folder` as it is now into `reference`, replacing what it held.
    ///
    /// # Errors
    ///
    /// [`WorktreeError::GitFailed`], [`WorktreeError::Timeout`], [`WorktreeError::Spawn`], or
    /// [`WorktreeError::Io`] copying the index.
    pub async fn capture_checkpoint(
        &self,
        folder: RunFolder<'_>,
        reference: &str,
    ) -> Result<(), WorktreeError> {
        let temp = &self.temp_index(folder).await?.0;
        let with_index = |args: &[&str]| -> Vec<String> {
            DURABLE
                .iter()
                .chain(args)
                .map(|arg| (*arg).to_owned())
                .collect()
        };
        self.git_with_index(folder, temp, &with_index(&["add", "-A"]))
            .await?;
        let tree = self
            .git_with_index(folder, temp, &with_index(&["write-tree"]))
            .await?;
        let message = format!("parallax checkpoint {reference}");
        let mut commit = with_index(IDENTITY);
        commit.extend(
            ["commit-tree", tree.trim(), "-m", &message]
                .iter()
                .map(|arg| (*arg).to_owned()),
        );
        let commit = self.git_with_index(folder, temp, &commit).await?;
        let mut update: Vec<&str> = DURABLE.to_vec();
        update.extend(["update-ref", reference, commit.trim()]);
        self.folder_git_ok(folder, &update).await.map(drop)
    }

    /// A copy of `folder`'s index beside it, for [`Self::git_with_index`].
    pub(super) async fn temp_index(
        &self,
        folder: RunFolder<'_>,
    ) -> Result<TempIndex, WorktreeError> {
        let index = self.own_index(folder).await?;
        let name = format!("parallax-checkpoint-index-{}", Uuid::now_v7());
        let temp = TempIndex(index.with_file_name(name));
        copy_index(&index, &temp.0).await?;
        Ok(temp)
    }

    /// Where `folder`'s own index is, for `copy_index`.
    pub(super) async fn own_index(&self, folder: RunFolder<'_>) -> Result<PathBuf, WorktreeError> {
        let index = self
            .folder_git_ok(
                folder,
                &["rev-parse", "--path-format=absolute", "--git-path", "index"],
            )
            .await?;
        Ok(PathBuf::from(index.trim()))
    }

    /// Runs `git args` in `folder` with `index` as its index, and returns its stdout.
    pub(super) async fn git_with_index(
        &self,
        folder: RunFolder<'_>,
        index: &Path,
        args: &[String],
    ) -> Result<String, WorktreeError> {
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let mut spec = self.folder_spec(folder, &args).await?;
        spec.inject
            .set("GIT_INDEX_FILE", index.to_string_lossy().into_owned());
        let cwd = folder.path();
        self.exec_output(&spec, cwd, &args, DEFAULT_TIMEOUT)
            .await?
            .ok(cwd, &args)
    }

    /// Points `reference` at `commit`, which holds a folder's files already: a new worktree's
    /// base, which is all a worktree has before its first turn.
    ///
    /// # Errors
    ///
    /// [`WorktreeError::GitFailed`], [`WorktreeError::Timeout`], or [`WorktreeError::Spawn`].
    pub async fn point_checkpoint(
        &self,
        folder: RunFolder<'_>,
        reference: &str,
        commit: &str,
    ) -> Result<(), WorktreeError> {
        let mut args: Vec<&str> = DURABLE.to_vec();
        args.extend(["update-ref", reference, commit]);
        self.folder_git_ok(folder, &args).await.map(drop)
    }

    /// Whether `reference` names a commit in `folder`'s repository.
    ///
    /// # Errors
    ///
    /// [`WorktreeError::Timeout`] or [`WorktreeError::Spawn`].
    pub async fn has_checkpoint(
        &self,
        folder: RunFolder<'_>,
        reference: &str,
    ) -> Result<bool, WorktreeError> {
        let commit = format!("{reference}^{{commit}}");
        let output = self
            .folder_git(folder, &["rev-parse", "--verify", "--quiet", &commit])
            .await?;
        Ok(output.success())
    }

    /// The diff from checkpoint `from` to `to`, cut at `max_bytes`, and whether it was cut.
    ///
    /// # Errors
    ///
    /// [`WorktreeError::GitFailed`] when either ref is missing, [`WorktreeError::Timeout`], or
    /// [`WorktreeError::Spawn`].
    pub async fn diff_checkpoints(
        &self,
        folder: RunFolder<'_>,
        from: &str,
        to: &str,
        format: DiffFormat,
        max_bytes: usize,
    ) -> Result<(String, bool), WorktreeError> {
        let (from, to) = (format!("{from}^{{commit}}"), format!("{to}^{{commit}}"));
        // A read must run nothing the repository configures, on a checkout too, where `folder_spec`
        // adds less. `diff.submodule=diff` runs a nested diff that ignores `--no-ext-diff`, and a
        // partial clone's missing blob starts a fetch through `core.sshCommand`, which now fails.
        let mut args = NO_TRANSPORT.to_vec();
        args.extend(["diff", "--no-color"]);
        args.extend_from_slice(NO_DIFF_DRIVERS);
        match format {
            DiffFormat::Patch { ignore_whitespace } => {
                args.push("--patch");
                args.extend_from_slice(PREFIXES);
                if ignore_whitespace {
                    args.push("--ignore-all-space");
                }
            }
            DiffFormat::Numstat => args.extend(["--numstat", "-z"]),
        }
        args.extend([from.as_str(), to.as_str()]);
        let spec = self.folder_spec(folder, &args).await?;
        let cwd = folder.path();
        let process = self.launcher.spawn(&spec)?;
        let (stdout, exit, truncated) = tokio::time::timeout(
            DEFAULT_TIMEOUT,
            collect_capped(process, cwd, &args, max_bytes),
        )
        .await
        .map_err(|_| timed_out(cwd, &args, DEFAULT_TIMEOUT))??;
        let stdout = String::from_utf8_lossy(&stdout).into_owned();
        // A cut diff's git was killed, so only a whole one's exit says anything.
        match exit {
            Some(exit) if !truncated => GitOutput { stdout, exit }
                .ok(cwd, &args)
                .map(|stdout| (stdout, false)),
            _ => Ok((stdout, truncated)),
        }
    }

    /// The commit `folder`'s branch is compared with: `base` when it has one, as a worktree does,
    /// else where it left `origin`'s default branch. `None` when it has neither.
    pub async fn review_base(&self, folder: RunFolder<'_>, base: Option<&str>) -> Option<String> {
        if let Some(base) = base {
            return Some(base.to_owned());
        }
        let found = self
            .folder_git_ok(folder, &["merge-base", "HEAD", "refs/remotes/origin/HEAD"])
            .await
            .ok()?;
        Some(found.trim().to_owned())
    }

    /// `folder`'s commits since `base`, newest first, the newest 100.
    ///
    /// # Errors
    ///
    /// [`WorktreeError::GitFailed`], [`WorktreeError::Timeout`], or [`WorktreeError::Spawn`].
    pub async fn review_commits(
        &self,
        folder: RunFolder<'_>,
        base: &str,
    ) -> Result<Vec<ReviewCommit>, WorktreeError> {
        let range = format!("{base}..HEAD");
        let log = self
            .folder_git_ok(
                folder,
                &[
                    "log",
                    "--format=%H%x00%s%x00%aN%x00%cI",
                    "--max-count=100",
                    &range,
                    "--",
                ],
            )
            .await?;
        Ok(log.lines().filter_map(parse_review_commit).collect())
    }

    /// `folder`'s files as they are now against its latest commit, untracked ones included, read
    /// through a checkpoint in `reference`, which is gone again after. The real index isn't touched.
    ///
    /// # Errors
    ///
    /// As [`Self::capture_checkpoint`] and [`Self::diff_checkpoints`].
    pub async fn review_uncommitted(
        &self,
        folder: RunFolder<'_>,
        reference: &str,
        max_bytes: usize,
    ) -> Result<(String, bool), WorktreeError> {
        self.capture_checkpoint(folder, reference).await?;
        let patch = DiffFormat::Patch {
            ignore_whitespace: false,
        };
        let diff = self
            .diff_checkpoints(folder, "HEAD", reference, patch, max_bytes)
            .await;
        // Left behind, it's only a ref no one reads.
        let _ = self
            .folder_git_ok(folder, &["update-ref", "-d", reference])
            .await;
        diff
    }

    /// Why [`Self::restore_checkpoint`] would refuse to restore checkpoint `reference` in `folder`,
    /// if it would, for a file git ignores: the checkpoint has another version of it, or a file or
    /// folder where it is, and git keeps no copy of it. Or a `!` rule would put it in the thread's
    /// work, or too many would be left out of that.
    ///
    /// # Errors
    ///
    /// As [`Self::capture_checkpoint`].
    pub async fn restore_refused(
        &self,
        folder: RunFolder<'_>,
        reference: &str,
    ) -> Result<Option<String>, WorktreeError> {
        Ok(self.plan_restore(folder, reference).await?.err())
    }

    /// What becomes of the files git ignores in `folder` when checkpoint `reference` is restored,
    /// or why it isn't restored.
    async fn plan_restore(
        &self,
        folder: RunFolder<'_>,
        reference: &str,
    ) -> Result<Result<Ignored, String>, WorktreeError> {
        let RunFolder::Worktree { path, git_dir } = folder else {
            return Ok(Err("only a thread's own worktree is restored".to_owned()));
        };
        let temp = &self.temp_index(folder).await?.0;
        let commit = format!("{reference}^{{commit}}");
        let read = owned_args(&["read-tree", "--reset", "-i", &commit]);
        self.git_with_index(folder, temp, &read).await?;
        let written = ["diff", "--name-only", "-z", "--no-renames"];
        let written = owned_args(&[&written[..], NO_DIFF_DRIVERS].concat());
        let written = self.git_with_index(folder, temp, &written).await?;
        // With the checkpoint's index, what the checkpoint lacks is untracked.
        let (lost, all) = tokio::try_join!(
            self.ignored_in_the_way(folder, false, z_tokens(&written)),
            self.ignored_paths(folder, Some(temp), false),
        )?;
        if !lost.is_empty() {
            return Ok(Err(format!(
                "Files Git ignores are in the way of the checkpoint's files: {}. Move them, then \
                 try again.",
                list_paths(&lost)
            )));
        }
        let (left_out, taken_back) = if all.is_empty() {
            Default::default()
        } else {
            self.uncovered(path, git_dir, temp, &commit, &all).await?
        };
        if !taken_back.is_empty() {
            return Ok(Err(format!(
                "Going back would put files Git ignores into the thread's work, since a `!` rule in \
                 a .gitignore asks for them there: {}. Move them, then try again.",
                list_paths(&taken_back)
            )));
        }
        if left_out.len() > MOST_LEFT_OUT {
            return Ok(Err(format!(
                "Going back would take away the ignore rules for {} files and folders, and Parallax \
                 can leave out at most {MOST_LEFT_OUT}. Delete the ones you don't need, then try \
                 again.",
                left_out.len()
            )));
        }
        Ok(Ok(Ignored { all, left_out }))
    }

    /// Restores the files of `folder`, a thread's own worktree, to checkpoint `reference`, as T3
    /// Code does: the checkpoint's files back, and files it doesn't have removed. The index is
    /// left at the checkpoint, so the next commit holds exactly its files.
    ///
    /// Every file git ignored before this stays on disk, also one the checkpoint's own rules don't
    /// cover, or that a commit from before git knew to ignore it has (PLX-2060). What no rule
    /// covers any more is left out of the thread's later work ([`Self::leave_out`]).
    ///
    /// # Errors
    ///
    /// [`WorktreeError::GitFailed`], also with [`Self::restore_refused`]'s reason and for a
    /// checkout, [`WorktreeError::Timeout`], [`WorktreeError::Spawn`], or [`WorktreeError::Io`].
    pub async fn restore_checkpoint(
        &self,
        folder: RunFolder<'_>,
        reference: &str,
    ) -> Result<(), WorktreeError> {
        let refused = |why| Err(git_failed(folder.path(), &["restore", reference], why));
        let RunFolder::Worktree { path, git_dir } = folder else {
            return refused("only a thread's own worktree is restored".to_owned());
        };
        let ignored = match self.plan_restore(folder, reference).await? {
            Ok(ignored) => ignored,
            Err(why) => return refused(why),
        };
        let commit = self
            .folder_git_ok(
                folder,
                &["rev-parse", "--verify", &format!("{reference}^{{commit}}")],
            )
            .await?;
        let commit = commit.trim();
        // First, so a restore that is cut short and tried again still knows them. The checkpoint's
        // own rules are back before anything is deleted.
        self.leave_out(path, &ignored.left_out).await?;
        // What the checkpoint lacks is untracked from here on. A file the index knows is unchanged
        // keeps that, and isn't written again. `-i` as in `uncommitted_lines`.
        self.folder_git_ok(folder, &["read-tree", "--reset", "-i", commit])
            .await?;
        let files = self
            .folder_git_ok(folder, &["ls-files", "--cached", "-z"])
            .await?;
        // An empty checkpoint has nothing for restore's pathspec to match.
        if !files.trim().is_empty() {
            self.folder_git_ok(
                folder,
                &[
                    "restore",
                    "--source",
                    commit,
                    "--worktree",
                    "--staged",
                    "--",
                    ".",
                ],
            )
            .await?;
        }
        // The turns' own `.gitignore` files are there until `clean` ends. A `!` rule in one wins over
        // what is left out, but not over `clean`'s own.
        let paths: Vec<String> = ignored.all.into_iter().collect();
        let left = self.ignored(path, Some(git_dir), &paths).await?;
        let kept = paths.iter().filter(|path| !left.contains(*path));
        let kept: Vec<String> = kept
            .map(|path| format!("--exclude={}", rule(path)))
            .collect();
        let mut clean = vec!["clean", "-fd"];
        clean.extend(kept.iter().map(String::as_str));
        clean.extend(["--", "."]);
        self.folder_git_ok(folder, &clean).await.map(drop)
    }

    /// The refs under `prefix` in `folder`'s repository.
    ///
    /// # Errors
    ///
    /// [`WorktreeError::GitFailed`], [`WorktreeError::Timeout`], or [`WorktreeError::Spawn`].
    pub async fn list_refs(
        &self,
        folder: RunFolder<'_>,
        prefix: &str,
    ) -> Result<Vec<String>, WorktreeError> {
        let refs = self
            .folder_git_ok(folder, &["for-each-ref", "--format=%(refname)", prefix])
            .await?;
        Ok(refs.lines().map(str::to_owned).collect())
    }

    /// Deletes `reference`. One already gone is deleted.
    ///
    /// # Errors
    ///
    /// [`WorktreeError::GitFailed`], [`WorktreeError::Timeout`], or [`WorktreeError::Spawn`].
    pub async fn delete_ref(
        &self,
        folder: RunFolder<'_>,
        reference: &str,
    ) -> Result<(), WorktreeError> {
        self.folder_git_ok(folder, &["update-ref", "-d", reference])
            .await
            .map(drop)
    }
}

/// What git ignores in a worktree about to go back to a checkpoint, and doesn't track there.
struct Ignored {
    all: BTreeSet<String>,
    /// Those no rule covers any more.
    left_out: BTreeSet<String>,
}

/// A temporary index file, removed when dropped.
pub(super) struct TempIndex(pub(super) PathBuf);

impl Drop for TempIndex {
    fn drop(&mut self) {
        // A killed git can leave its lock beside the temporary index.
        for path in [self.0.clone(), self.0.with_extension("lock")] {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Copies the real index to `temp` with its modification time, so git's racy-clean check
/// trusts the same entries in the copy as in the original. A repository with no index yet
/// starts from an empty one.
pub(super) async fn copy_index(index: &Path, temp: &Path) -> Result<(), WorktreeError> {
    let io = |source| WorktreeError::Io {
        path: index.to_owned(),
        source,
    };
    let modified = match tokio::fs::metadata(index).await {
        Ok(metadata) => metadata.modified().map_err(io)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(io(error)),
    };
    tokio::fs::copy(index, temp).await.map_err(io)?;
    let temp = temp.to_owned();
    tokio::task::spawn_blocking(move || {
        std::fs::File::options()
            .write(true)
            .open(&temp)?
            .set_modified(modified)
    })
    .await
    .map_err(|error| io(std::io::Error::other(error)))?
    .map_err(io)
}

/// Reads `git diff --numstat -z`: each file's added and removed lines, a binary file's as 0, by
/// path, with a rename under its new path.
#[must_use]
pub fn parse_numstat_z(output: &str) -> Vec<(String, u32, u32)> {
    let mut records = output.trim_end_matches('\n').split('\0');
    let mut files = Vec::new();
    while let Some(record) = records.next() {
        let mut fields = record.splitn(3, '\t');
        let (Some(added), Some(removed), Some(path)) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        // A rename's record has no path: its old and new paths are the next two.
        let path = if path.is_empty() {
            records.next();
            records.next().unwrap_or_default()
        } else {
            path
        };
        if path.is_empty() {
            continue;
        }
        let count = |n: &str| n.parse().unwrap_or(0);
        files.push((path.to_owned(), count(added), count(removed)));
    }
    files.sort();
    files
}
