//! A run's Git menu (PLX-298): `agent/gitStatus`, `agent/commit`, and `agent/push`, which the
//! run's actor runs between its other commands, so none races a turn or its commit. A push runs
//! off the actor's loop as its effect (PLX-458), so a slow `origin` holds up nothing else. A
//! status is read off the loop too (PLX-1898), and what changes or removes the folder waits for it.
//!
//! They work in the run's folder: its worktree, or a Current checkout thread's checkout. A push
//! always runs in the user's checkout, which shares the worktree's branches.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{ErrorKind, GitStatus, ThreadArchiveParams, ThreadArchiveResult, TurnId};
use tracing::info;

use super::{Actor, Finished, Reply};
use crate::agents::{run_accepted, store, store_error};
use crate::worktree::{MoveError, PackedWork, RunFolder, Work, WorktreeError};

/// What the Git menu asks a run's actor to do.
pub(crate) enum GitAction {
    /// `agent/gitStatus`: only read the status.
    Status,
    /// `agent/commit`, with its checked message.
    Commit(String),
    /// `agent/push`.
    Push,
}

/// What moving the run's thread to another computer asks of its folder (PLX-1992), with where the
/// answer goes.
pub(crate) enum WorkAction {
    /// `thread/inspectWork`.
    Inspect(Reply<Work>),
    /// `thread/packWork`, with its checked params, into `file`. Answers with the newest turn too.
    Pack {
        have: Vec<String>,
        branch_tip: Option<String>,
        file: PathBuf,
        reply: Reply<(PackedWork, Option<TurnId>)>,
    },
    /// `thread/finishMove`, with what `Pack` answered.
    Finish {
        packed: PackedWork,
        turn: Option<TurnId>,
        reply: Reply<ThreadArchiveResult>,
    },
}

/// A run's folder, owned: where its git calls run, the worktree's pinned git folder, and the
/// user's checkout, which pushes and gives the commit identity.
pub(super) struct Folder {
    path: PathBuf,
    git_dir: Option<PathBuf>,
    repo: PathBuf,
}

impl Folder {
    fn run_folder(&self) -> RunFolder<'_> {
        match &self.git_dir {
            Some(git_dir) => RunFolder::Worktree {
                path: &self.path,
                git_dir,
            },
            None => RunFolder::Checkout(&self.path),
        }
    }
}

impl WorkAction {
    /// Answers with `error` without running.
    pub(super) fn refuse(self, error: ErrorObject) {
        match self {
            Self::Inspect(reply) => drop(reply.send(Err(error))),
            Self::Pack { reply, .. } => drop(reply.send(Err(error))),
            Self::Finish { reply, .. } => drop(reply.send(Err(error))),
        }
    }
}

impl Actor {
    /// Whether other threads work in the run's worktree (0063), which then stays after Accept.
    /// One may have left edits the reviewed `commit` lacks, so Accept refuses, with
    /// `mergeRefused`, while that worktree has uncommitted changes or a `HEAD` past `commit`.
    pub(super) async fn check_shared_workspace(&self, commit: &str) -> Result<bool, ErrorObject> {
        if !crate::delegation::has_users(&self.daemon, self.id).await? {
            return Ok(false);
        }
        let folder = self.folder().await?;
        let worktrees = &self.daemon.agents.worktrees;
        let status = worktrees
            .status(folder.run_folder())
            .await
            .map_err(|e| ErrorObject::parallax(ErrorKind::MergeRefused, e.to_string()))?;
        let head = worktrees
            .head(folder.run_folder())
            .await
            .map_err(|e| ErrorObject::parallax(ErrorKind::MergeRefused, e.to_string()))?;
        if status.changes != 0 || head != commit {
            return Err(ErrorObject::parallax(
                ErrorKind::MergeRefused,
                "the worktree has changes beyond the reviewed commit; commit and review them before accepting",
            ));
        }
        Ok(true)
    }

    /// Runs `action`: a commit answers now, a status is read off the loop, and a push starts as the
    /// run's effect.
    pub(super) async fn on_git(&mut self, action: GitAction, reply: Reply<GitStatus>) {
        match action {
            GitAction::Status => {
                let folder = if self.accepted() {
                    Err(run_accepted(self.id))
                } else {
                    self.folder().await
                };
                match folder {
                    Ok(folder) => self.read_status(folder, reply),
                    Err(error) => {
                        let _ = reply.send(Err(error));
                    }
                }
            }
            GitAction::Commit(message) => {
                self.wait_for_status().await;
                let _ = reply.send(self.commit_folder(&message).await);
            }
            GitAction::Push => {
                self.wait_for_status().await;
                let effect = self.push_branch().await;
                self.start_effect(effect, reply, Finished::Push);
            }
        }
    }

    /// Runs `action` between the run's other commands, so no turn or commit changes the folder
    /// meanwhile.
    pub(super) async fn on_work(&mut self, action: WorkAction) {
        if let WorkAction::Finish {
            packed,
            turn,
            reply,
        } = action
        {
            let _ = reply.send(self.finish_move(&packed, turn).await);
            return;
        }
        let folder = self.movable().await;
        let worktrees = &self.daemon.agents.worktrees;
        let failed = |error| crate::methods::moving::failed(&error);
        match (action, folder) {
            (WorkAction::Inspect(reply), Ok(folder)) => {
                let work = worktrees.inspect_work(folder.run_folder(), &folder.repo);
                let _ = reply.send(work.await.map_err(failed));
            }
            (
                WorkAction::Pack {
                    have,
                    branch_tip,
                    file,
                    reply,
                },
                Ok(folder),
            ) => {
                let packed = worktrees.pack_work(
                    folder.run_folder(),
                    &folder.repo,
                    self.id,
                    &have,
                    branch_tip.as_deref(),
                    &file,
                );
                let packed = match packed.await {
                    Ok(packed) => self.latest_turn().await.map(|turn| (packed, turn)),
                    Err(error) => Err(failed(error)),
                };
                let _ = reply.send(packed);
            }
            (action, Err(error)) => action.refuse(error),
            (WorkAction::Finish { .. }, Ok(_)) => unreachable!("answered above"),
        }
    }

    /// `thread/finishMove`: archives the thread if it's still `packed`, at `turn`. A command of the
    /// run's waits meanwhile, so nothing it does comes between the check and the archiving.
    async fn finish_move(
        &self,
        packed: &PackedWork,
        turn: Option<TurnId>,
    ) -> Result<ThreadArchiveResult, ErrorObject> {
        let changed = || {
            refused(
                "This thread changed while it was moving. Try again to move it as it is now."
                    .to_owned(),
            )
        };
        let folder = self
            .movable()
            .await
            .map_err(|error| match error.parallax_data() {
                Some(data) if data.kind == ErrorKind::GitRefused => changed(),
                _ => error,
            })?;
        let worktrees = &self.daemon.agents.worktrees;
        let now = worktrees.packed_as(folder.run_folder(), &folder.repo).await;
        let same = match now {
            Ok(now) => now == *packed && self.latest_turn().await? == turn,
            Err(MoveError::Refused(_) | MoveError::TooLarge(_)) => false,
            Err(error) => return Err(crate::methods::moving::failed(&error)),
        };
        if !same {
            return Err(changed());
        }
        let params = ThreadArchiveParams {
            run_id: self.id,
            archived: true,
        };
        crate::threads::archive(&self.daemon, params, None).await
    }

    /// The thread's newest turn, or `None` with only its prompt's.
    async fn latest_turn(&self) -> Result<Option<TurnId>, ErrorObject> {
        let id = self.id.into();
        let turn = store(&self.daemon, move |db| {
            db.latest_turn(id).map_err(|e| store_error(&e))
        })
        .await?;
        turn.map(|turn| {
            TurnId::try_from(turn).map_err(|_| ErrorObject::internal_error("a turn id is corrupt"))
        })
        .transpose()
    }

    /// The run's folder, unless something is still working in it, or soon will.
    async fn movable(&self) -> Result<Folder, ErrorObject> {
        if self.accepted() {
            return Err(run_accepted(self.id));
        }
        if self.busy() {
            return Err(refused(
                "This thread is still running. Move it once its turn ends.".to_owned(),
            ));
        }
        self.effect_busy(ErrorKind::GitRefused)?;
        if !super::listed(&self.queued).is_empty() {
            return Err(refused(
                "This thread has messages waiting to be sent. Let them run or remove them, then \
                 move the thread."
                    .to_owned(),
            ));
        }
        if self.resume_due().is_some() {
            return Err(refused(
                "This thread carries on by itself once its usage limit resets. Turn off Resume \
                 after usage limits in its menu, then move the thread."
                    .to_owned(),
            ));
        }
        if self.wants_slot() || self.pending_revert.is_some() {
            return Err(refused(
                "This thread is about to carry on. Move it once its turn ends.".to_owned(),
            ));
        }
        if !crate::agents::background(&self.daemon, self.id).is_empty() {
            return Err(refused(
                "This thread has a background task running. Stop it or let it finish, then move \
                 the thread."
                    .to_owned(),
            ));
        }
        let id = self.id.into();
        let users = store(&self.daemon, move |db| {
            crate::delegation::busy_users(db, id)
        })
        .await?;
        if !users.is_empty() {
            return Err(refused(
                "Another thread is still working in this thread's folder. Stop it or let it \
                 finish, then move the thread."
                    .to_owned(),
            ));
        }
        self.folder().await
    }

    /// Answers `reply` with `folder`'s git status, read in a task off the actor's loop, so the run
    /// keeps taking commands and output meanwhile (PLX-1898). It waits for the status asked for
    /// before it, so a run reads one at a time. plxd drops it when it stops.
    fn read_status(&mut self, folder: Folder, reply: Reply<GitStatus>) {
        let (daemon, before) = (Arc::clone(&self.daemon), self.status_read.take());
        self.status_read = Some(self.daemon.agents.background(async move {
            if let Some(before) = before {
                let _ = before.await;
            }
            let status = daemon
                .agents
                .worktrees
                .status(folder.run_folder())
                .await
                .map_err(|error| status_failed(&error));
            let _ = reply.send(status);
        }));
    }

    /// Waits for every status being read, before the loop commits, changes, or removes the run's
    /// folder. Only the loop starts one, so none starts until its current command ends.
    pub(super) async fn wait_for_status(&mut self) {
        if let Some(status) = self.status_read.take() {
            let _ = status.await;
        }
    }

    /// Commits the run's folder with `message`, and returns its git status afterward.
    async fn commit_folder(&mut self, message: &str) -> Result<GitStatus, ErrorObject> {
        if self.accepted() {
            return Err(run_accepted(self.id));
        }
        self.changes_refused()?;
        let folder = self.folder().await?;
        let daemon = Arc::clone(&self.daemon);
        let worktrees = &daemon.agents.worktrees;
        let committed = if folder.git_dir.is_some() {
            // A worktree's commit is the run's, as a turn's end makes it: Accept and Open PR
            // take it from the run.
            let diff = self
                .commit(message)
                .await
                .map_err(|why| ErrorObject::parallax(ErrorKind::CommitFailed, why))?;
            let committed = diff.is_some();
            if let Some(diff) = diff {
                self.record_diff(diff);
                self.save().await;
            }
            committed
        } else {
            worktrees
                .commit(folder.run_folder(), &folder.repo, message)
                .await
                .map_err(|error| ErrorObject::parallax(ErrorKind::CommitFailed, error.to_string()))?
                .is_some()
        };
        if !committed {
            return Err(refused(format!("run {} has no changes to commit", self.id)));
        }
        info!(run = %self.id, "committed an agent run's folder");
        worktrees
            .status(folder.run_folder())
            .await
            .map_err(|error| status_failed(&error))
    }

    /// `agent/push`: checks the run's folder has a branch, and returns the push for the actor to
    /// run as its effect. It pushes the branch from the user's checkout, then reads the folder's
    /// git status.
    async fn push_branch(
        &self,
    ) -> Result<impl Future<Output = Result<GitStatus, ErrorObject>> + Send + 'static, ErrorObject>
    {
        if self.accepted() {
            return Err(run_accepted(self.id));
        }
        self.changes_refused()?;
        let folder = self.folder().await?;
        let status = self
            .daemon
            .agents
            .worktrees
            .status(folder.run_folder())
            .await
            .map_err(|error| status_failed(&error))?;
        let Some(branch) = status.branch else {
            return Err(refused(format!(
                "run {}'s folder has a detached HEAD; check out a branch to push",
                self.id
            )));
        };
        let (daemon, run) = (Arc::clone(&self.daemon), self.id);
        Ok(async move {
            let worktrees = &daemon.agents.worktrees;
            worktrees
                .push(&folder.repo, &branch)
                .await
                .map_err(|error| ErrorObject::parallax(ErrorKind::PushFailed, error.0))?;
            info!(%run, branch, "pushed an agent run's branch");
            worktrees
                .status(folder.run_folder())
                .await
                .map_err(|error| status_failed(&error))
        })
    }

    /// Commit and push refuse a running run, and one whose push or Open PR still runs
    /// (`gitRefused`).
    fn changes_refused(&self) -> Result<(), ErrorObject> {
        if self.busy() {
            return Err(refused(format!(
                "run {} is still running; try again once its turn ends",
                self.id
            )));
        }
        self.effect_busy(ErrorKind::GitRefused)
    }

    /// A Current checkout thread's checkout: its repo entry's path, or the worktree of the thread
    /// whose workspace it shares (0063).
    pub(super) async fn checkout_path(&self) -> Result<PathBuf, ErrorObject> {
        let (project, id) = (self.project, self.id);
        store(&self.daemon, move |db| {
            crate::delegation::workdir(db, project, id.into())
        })
        .await
        .map(PathBuf::from)
    }

    pub(super) async fn folder(&self) -> Result<Folder, ErrorObject> {
        if self.row.fields.checkout {
            let path = self.checkout_path().await?;
            return Ok(Folder {
                repo: path.clone(),
                path,
                git_dir: None,
            });
        }
        let Some(worktree) = &self.worktree else {
            return Err(run_accepted(self.id));
        };
        if worktree.git_dir.is_empty() {
            return Err(ErrorObject::internal_error(format!(
                "run {}'s worktree has no recorded git folder, so plxd can't use it safely",
                self.id
            )));
        }
        if let Err(error) = tokio::fs::metadata(&worktree.path).await {
            if error.kind() == std::io::ErrorKind::NotFound {
                return Err(ErrorObject::parallax(
                    ErrorKind::WorktreeMissing,
                    format!(
                        "The thread's worktree no longer exists: {} ({error})",
                        worktree.path
                    ),
                ));
            }
            return Err(ErrorObject::parallax(
                ErrorKind::WorktreeFailed,
                error.to_string(),
            ));
        }
        Ok(Folder {
            path: PathBuf::from(&worktree.path),
            git_dir: Some(PathBuf::from(&worktree.git_dir)),
            repo: Path::new(&worktree.repo_path).to_owned(),
        })
    }
}

fn refused(why: String) -> ErrorObject {
    ErrorObject::parallax(ErrorKind::GitRefused, why)
}

fn status_failed(error: &WorktreeError) -> ErrorObject {
    ErrorObject::parallax(
        ErrorKind::WorktreeFailed,
        format!("could not read the run's git status: {error}"),
    )
}
