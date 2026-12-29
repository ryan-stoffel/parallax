//! `thread/inspectWork`, `thread/packWork`, `thread/finishMove`, `thread/undoMove`, and
//! `repo/hasCommits` (PLX-1992, 0104), behind the `threadMoveWork` capability: a thread's unpushed
//! commits and uncommitted changes go to another computer as a bundle, which the app reads here and
//! writes there. `thread/receive` takes it. The git side is [`crate::worktree::MoveError`]'s module.
//!
//! The run's actor packs, so no turn or commit of its changes the folder meanwhile. Between then and
//! `thread/finishMove` the thread is free to go on: the actor compares what it is with what was
//! packed and archives it in one step, or not at all.

use std::path::Path;
use std::sync::Arc;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    AgentOutputItem, ErrorKind, ReceivedWork, RepoHasCommitsParams, RepoHasCommitsResult,
    ThreadArchiveResult, ThreadDeleteResult, ThreadFinishMoveParams, ThreadInspectWorkParams,
    ThreadInspectWorkResult, ThreadPackWorkParams, ThreadPackWorkResult, ThreadUndoMoveParams,
};

use super::Context;
use super::bundle::{self, object_id};
use crate::agents;
use crate::server::Daemon;
use crate::worktree::{MoveError, MovedWork, PackedWork, WorktreeError};

/// The most commits `repo/hasCommits` and `thread/packWork` take.
const MAX_COMMITS: usize = 512;

/// The most file names `thread/inspectWork` lists.
const MAX_LISTED: usize = 200;

/// `error` as its method answers it.
pub(crate) fn failed(error: &MoveError) -> ErrorObject {
    let kind = match error {
        MoveError::Refused(_) => ErrorKind::GitRefused,
        MoveError::TooLarge(_) => ErrorKind::BundleTooLarge,
        MoveError::Git(WorktreeError::MissingCommits(_)) => ErrorKind::BundleMissingCommits,
        MoveError::Git(WorktreeError::BadBundle(_)) => ErrorKind::BundleFailed,
        MoveError::Git(_) => ErrorKind::WorktreeFailed,
    };
    ErrorObject::parallax(kind, error.to_string())
}

/// `thread/inspectWork`.
pub(crate) async fn inspect(
    daemon: &Arc<Daemon>,
    params: ThreadInspectWorkParams,
) -> Result<ThreadInspectWorkResult, ErrorObject> {
    let mut work = agents::inspect_work(daemon, params.run_id).await?;
    let (thread, cut) = crate::threads::exported(daemon, params.run_id).await?;
    let images = thread.transcript.iter().flatten().any(|item| match item {
        AgentOutputItem::TurnStarted { images, .. }
        | AgentOutputItem::ToolResult { images, .. } => !images.is_empty(),
        _ => false,
    });
    let untracked_count = work.untracked.len() as u64;
    work.untracked.truncate(MAX_LISTED);
    Ok(ThreadInspectWorkResult {
        branch: work.branch,
        pushed: work.pushed,
        commits: work.commits,
        pointers: work.pointers,
        filtered: work.filtered,
        untracked: work.untracked,
        untracked_count,
        images,
        cut,
    })
}

/// `thread/packWork`.
pub(crate) async fn pack(
    daemon: &Arc<Daemon>,
    params: ThreadPackWorkParams,
) -> Result<ThreadPackWorkResult, ErrorObject> {
    let ThreadPackWorkParams {
        run_id,
        have,
        branch_tip,
    } = params;
    check_ids("have", &have)?;
    if let Some(tip) = &branch_tip {
        object_id("branchTip", tip)?;
    }
    let (id, path) = daemon.bundles.new_file().await?;
    let packed = agents::pack_work(daemon, run_id, have, branch_tip, path.clone()).await;
    let (packed, turn) = match packed {
        Ok(packed) => packed,
        Err(error) => {
            let _ = tokio::fs::remove_file(&path).await;
            return Err(error);
        }
    };
    Ok(ThreadPackWorkResult {
        tip: packed.tip,
        branch: packed.branch,
        turn,
        bundle: bundle::made(daemon, id, path).await?,
    })
}

/// `thread/finishMove`.
pub(crate) async fn finish(
    daemon: &Arc<Daemon>,
    params: ThreadFinishMoveParams,
) -> Result<ThreadArchiveResult, ErrorObject> {
    let ThreadFinishMoveParams {
        run_id,
        tip,
        branch,
        turn,
    } = params;
    agents::finish_move(daemon, run_id, PackedWork { tip, branch }, turn).await
}

/// `thread/undoMove`, detached from the request as `thread/delete` is.
pub(super) async fn undo(
    context: &Context,
    params: ThreadUndoMoveParams,
) -> Result<ThreadDeleteResult, ErrorObject> {
    let ThreadUndoMoveParams { run_id, tip } = params;
    object_id("tip", &tip)?;
    context
        .detached(|daemon| async move { crate::threads::undo_move(&daemon, run_id, &tip).await })
        .await
}

/// `repo/hasCommits`.
pub(crate) async fn has_commits(
    daemon: &Arc<Daemon>,
    params: RepoHasCommitsParams,
) -> Result<RepoHasCommitsResult, ErrorObject> {
    let RepoHasCommitsParams {
        repo,
        pushed,
        commits,
        branch,
    } = params;
    check_ids("pushed", &pushed)?;
    check_ids("commits", &commits)?;
    let entry = crate::threads::start_entry(daemon, Some(repo)).await?;
    let held = daemon
        .agents
        .worktrees()
        .held_commits(
            Path::new(&entry.fields.path),
            &pushed,
            &commits,
            branch.as_deref(),
        )
        .await
        .map_err(|error| failed(&error.into()))?;
    Ok(RepoHasCommitsResult {
        commits: held.commits,
        branch_tip: held.branch_tip,
    })
}

/// The bundle `work` names, once it is whole and what `bundle/begin` promised. It's in no table
/// after this, so the caller removes the file.
pub(crate) async fn received(
    daemon: &Arc<Daemon>,
    work: ReceivedWork,
) -> Result<MovedWork, ErrorObject> {
    object_id("tip", &work.tip)?;
    Ok(MovedWork {
        bundle: bundle::take(daemon, work.bundle).await?.0,
        tip: work.tip,
        branch: work.branch,
    })
}

fn check_ids(name: &str, ids: &[String]) -> Result<(), ErrorObject> {
    if ids.len() > MAX_COMMITS {
        return Err(ErrorObject::invalid_params(format!(
            "{name} names {} commits; it may name at most {MAX_COMMITS}",
            ids.len()
        )));
    }
    ids.iter().try_for_each(|id| object_id(name, id).map(drop))
}
