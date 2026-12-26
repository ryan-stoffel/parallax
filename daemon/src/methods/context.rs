//! `context/list`, `context/read`, and `context/write` (0005, #155), and behind
//! `orchestratorArtifacts`, `context/readBytes` and `context/saveArtifact` (PLX-941), and behind
//! `orchestratorFiles`, `context/addFile` and `context/removeFile` (0111).
//!
//! File I/O runs on tokio's blocking pool (`spawn_blocking`), not the request's own task, since
//! reading, writing, and listing a project's shared context folder are ordinary blocking
//! filesystem calls, just like `parallax_store`'s calls are blocking SQLite ones.

use std::sync::Arc;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    ContextAddFileParams, ContextListParams, ContextListResult, ContextReadBytesParams,
    ContextReadBytesResult, ContextReadParams, ContextReadResult, ContextRemoveFileParams,
    ContextSaveArtifactParams, ContextWriteParams, ContextWriteResult, ErrorKind, InboxKind,
    ParallaxEvent, RunId, ScopeId,
};
use parallax_store::StoreError;
use tracing::info;

use super::Context;
use crate::context::{self, Existing};
use crate::store::store_error;

pub(crate) async fn list(
    context: &Context,
    params: ContextListParams,
) -> Result<ContextListResult, ErrorObject> {
    let project = params.project;
    ensure_orchestrator_exists(context, project).await?;
    let daemon = Arc::clone(&context.daemon);
    run_blocking(move || {
        let dir = context::ensure_dir(&daemon.data_dir, project).map_err(io_error(""))?;
        let files = context::list_files(&dir)
            .map_err(io_error(""))?
            .into_iter()
            .map(|(name, metadata)| {
                let writer = daemon.context.writer_of(project, &name);
                context::context_file(&name, &metadata, writer)
            })
            .collect();
        Ok(ContextListResult { files })
    })
    .await
}

/// The largest file the user added that `context/read` answers whole, as text.
const MAX_ADDED_TEXT_BYTES: u64 = 512 * 1024;

pub(crate) async fn read(
    context: &Context,
    params: ContextReadParams,
) -> Result<ContextReadResult, ErrorObject> {
    let name = context::validate_relative_path(&params.path)?.to_owned();
    // An artifact can be hundreds of MiB and is rarely text.
    if name.starts_with("artifacts/") {
        return Err(ErrorObject::invalid_params(format!(
            "{name} is an artifact; read it in slices with context/readBytes"
        )));
    }
    let project = params.project;
    ensure_orchestrator_exists(context, project).await?;
    let daemon = Arc::clone(&context.daemon);
    run_blocking(move || {
        let dir = context::ensure_dir(&daemon.data_dir, project).map_err(io_error(&name))?;
        // What the user added can be as large, and of any type (0111).
        let added = name.starts_with(context::FILES);
        let not_text = || {
            ErrorObject::invalid_params(format!(
                "{name} isn't text of at most {} KiB; read it in slices with context/readBytes",
                MAX_ADDED_TEXT_BYTES / 1024
            ))
        };
        if added {
            let (_, metadata) = context::open_file(&dir, &name).map_err(io_error(&name))?;
            if metadata.len() > MAX_ADDED_TEXT_BYTES {
                return Err(not_text());
            }
        }
        let (bytes, metadata) = context::read_file(&dir, &name).map_err(io_error(&name))?;
        let text = String::from_utf8(bytes).map_err(|_| {
            if added {
                not_text()
            } else {
                ErrorObject::internal_error(format!("{name} is not valid UTF-8 text"))
            }
        })?;
        let writer = daemon.context.writer_of(project, &name);
        let file = context::context_file(&name, &metadata, writer);
        Ok(ContextReadResult {
            file,
            content: text,
        })
    })
    .await
}

/// `context/readBytes`: one slice of a file of any type, as `agent/file`'s working side reads one.
pub(crate) async fn read_bytes(
    context: &Context,
    params: ContextReadBytesParams,
) -> Result<ContextReadBytesResult, ErrorObject> {
    let name = context::validate_relative_path(&params.path)?.to_owned();
    let (offset, length) =
        super::host::slice(params.offset, params.length)?.unwrap_or((0, super::host::CHUNK_BYTES));
    let project = params.project;
    ensure_orchestrator_exists(context, project).await?;
    let daemon = Arc::clone(&context.daemon);
    run_blocking(move || {
        let dir = context::ensure_dir(&daemon.data_dir, project).map_err(io_error(&name))?;
        let (bytes, metadata) =
            context::read_slice(&dir, &name, offset, length).map_err(io_error(&name))?;
        let writer = daemon.context.writer_of(project, &name);
        Ok(ContextReadBytesResult {
            file: context::context_file(&name, &metadata, writer),
            content: crate::images::encode(&bytes),
        })
    })
    .await
}

/// The largest artifact `context/saveArtifact` copies: `present_files`' own cap.
const MAX_ARTIFACT_BYTES: u64 = 256 * 1024 * 1024;

/// `context/saveArtifact`: copies `path` from an orchestrator child's working folder into the
/// orchestrator's `artifacts/<run id>/<path>`, deleting the oldest artifacts first when the bulk
/// folders would pass their cap, with a `needsYou` inbox item saying so. An orchestrator's own file
/// is copied the same way, from its worktree, which is made again for each CLI process.
pub(crate) async fn save_artifact(
    context: &Context,
    params: ContextSaveArtifactParams,
) -> Result<ContextWriteResult, ErrorObject> {
    let ContextSaveArtifactParams { run_id, path } = params;
    crate::worktree::validate_repo_path(&path).map_err(ErrorObject::invalid_params)?;
    let name = format!("artifacts/{run_id}/{path}");
    context::validate_relative_path(&name)?;
    let (project, orchestrator) = orchestrator_of(context, run_id).await?;
    let daemon = Arc::clone(&context.daemon);
    let root = if orchestrator {
        daemon.agents.orchestrator_folder(project)
    } else {
        crate::agents::review::run_folder(&daemon, run_id).await?.0
    };
    let (pruned, saved) = run_blocking(move || {
        let (source, metadata) = context::open_file(&root, &path).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                ErrorObject::invalid_params(format!("{path} isn't a file in run {run_id}'s folder"))
            } else {
                context::io_error(&path, &error)
            }
        })?;
        let too_large = || {
            ErrorObject::parallax(
                ErrorKind::ContextTooLarge,
                format!("{path} would be over the artifacts size cap"),
            )
        };
        if metadata.len() > MAX_ARTIFACT_BYTES {
            return Err(too_large());
        }
        let dir = context::ensure_dir(&daemon.data_dir, project).map_err(io_error(&name))?;
        let pruned = context::make_room(&dir, &name, metadata.len())
            .map_err(io_error(&name))?
            .ok_or_else(too_large)?;
        // Never more than was counted above, so a file growing meanwhile can't pass the caps.
        let saved = match context::copy_file(&dir, &name, source, metadata.len()) {
            Ok(metadata) => {
                let file = context::context_file(&name, &metadata, None);
                let seq = daemon.store.append_blocking(
                    jiff::Timestamp::now(),
                    Some(project),
                    ParallaxEvent::ContextChanged { file: file.clone() },
                );
                info!(project = %project, path = name, seq, "saved an artifact");
                Ok(file)
            }
            Err(error) if error.kind() == std::io::ErrorKind::FileTooLarge => {
                Err(ErrorObject::parallax(
                    ErrorKind::ContextTooLarge,
                    format!("{path} grew while it was copied"),
                ))
            }
            Err(error) => Err(context::io_error(&name, &error)),
        };
        Ok((pruned, saved))
    })
    .await?;
    // Reported whether or not the copy then worked: the deletions happened either way.
    pruned_item(&context.daemon, project, run_id, &pruned).await;
    Ok(ContextWriteResult { file: saved? })
}

/// `context/addFile` (0111): copies an uploaded file into the orchestrator's `files/<path>`,
/// deleting the oldest artifacts first when the bulk folders would pass their cap, with a
/// `needsYou` inbox item saying so.
pub(crate) async fn add_file(
    context: &Context,
    params: ContextAddFileParams,
) -> Result<ContextWriteResult, ErrorObject> {
    let ContextAddFileParams {
        project,
        upload,
        path,
    } = params;
    let name = format!("{}{path}", context::FILES);
    context::validate_relative_path(&name)?;
    ensure_orchestrator_exists(context, project).await?;
    let daemon = Arc::clone(&context.daemon);
    let (pruned, saved) = run_blocking(move || {
        let source = crate::projects::check_files(&daemon.data_dir.uploads_dir(), &[upload])?
            .into_iter()
            .next()
            .ok_or_else(|| ErrorObject::invalid_params("upload must name a file"))?;
        let source = std::fs::File::open(source).map_err(io_error(&name))?;
        let size = source.metadata().map_err(io_error(&name))?.len();
        let too_large = || {
            ErrorObject::parallax(
                ErrorKind::ContextTooLarge,
                format!("the orchestrator has no room for {name}"),
            )
        };
        if size > MAX_ARTIFACT_BYTES {
            return Err(too_large());
        }
        let dir = context::ensure_dir(&daemon.data_dir, project).map_err(io_error(&name))?;
        let pruned = context::make_room(&dir, &name, size)
            .map_err(io_error(&name))?
            .ok_or_else(too_large)?;
        let saved = context::copy_file(&dir, &name, source, size)
            .map_err(io_error(&name))
            .map(|metadata| {
                let file = context::context_file(&name, &metadata, None);
                let seq = daemon.store.append_blocking(
                    jiff::Timestamp::now(),
                    Some(project),
                    ParallaxEvent::ContextChanged { file: file.clone() },
                );
                info!(project = %project, path = name, seq, "added a file to an orchestrator");
                file
            });
        Ok((pruned, saved))
    })
    .await?;
    // Only an orchestrator's children make artifacts, so one with some to delete has a run.
    if !pruned.is_empty()
        && let Some(run) = context
            .daemon
            .reader
            .run(&context.cancel, move |db| {
                crate::agents::orchestrator::orchestrator_of(db, project.into())
            })
            .await?
    {
        pruned_item(&context.daemon, project, run, &pruned).await;
    }
    Ok(ContextWriteResult { file: saved? })
}

/// `context/removeFile` (0111): deletes a file the user added, and the folders it leaves empty.
pub(crate) async fn remove_file(
    context: &Context,
    params: ContextRemoveFileParams,
) -> Result<ContextListResult, ErrorObject> {
    let ContextRemoveFileParams { project, path } = params;
    context::validate_relative_path(&path)?;
    if !path.starts_with(context::FILES) {
        return Err(ErrorObject::invalid_params(
            "context/removeFile takes a file under files/, which the user added",
        ));
    }
    ensure_orchestrator_exists(context, project).await?;
    let daemon = Arc::clone(&context.daemon);
    run_blocking(move || {
        let dir = context::ensure_dir(&daemon.data_dir, project).map_err(io_error(&path))?;
        match context::delete_file(&dir, &path) {
            Ok(()) => info!(project = %project, path, "removed a file from an orchestrator"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(context::io_error(&path, &error)),
        }
        context::remove_empty_folders(&dir, &path);
        Ok(())
    })
    .await?;
    list(context, ContextListParams { project }).await
}

/// The Orchestrator `run` is in, and whether it is its orchestrator rather than a child, or
/// `invalidParams` for a run in a repo entry.
async fn orchestrator_of(context: &Context, run: RunId) -> Result<(ScopeId, bool), ErrorObject> {
    context
        .daemon
        .store
        .run(&context.cancel, move |store| {
            let row = store
                .get_run(run.into())
                .map_err(|error| store_error(&error))?
                .ok_or_else(|| store_error(&StoreError::NotFound { id: run.into() }))?;
            let in_orchestrator = store
                .get_orchestrator(row.fields.project_id)
                .map_err(|error| store_error(&error))?
                .is_some();
            match ScopeId::try_from(row.fields.project_id) {
                Ok(project) if in_orchestrator => {
                    Ok((project, row.fields.policy == crate::agents::NO_WRITE))
                }
                _ => Err(ErrorObject::invalid_params(format!(
                    "run {run} isn't in an orchestrator, so it has no artifacts"
                ))),
            }
        })
        .await
}

/// Adds a `needsYou` item to `project`'s inbox about `run` when [`context::make_room`] deleted
/// artifacts.
pub(crate) async fn pruned_item(
    daemon: &Arc<crate::server::Daemon>,
    project: ScopeId,
    run: RunId,
    pruned: &[String],
) {
    if pruned.is_empty() {
        return;
    }
    let text = format!(
        "Deleted the {} oldest artifacts to keep this orchestrator's history and artifacts under 2 GiB",
        pruned.len()
    );
    super::inbox::add(daemon, project, run, InboxKind::NeedsYou, text).await;
}

/// The logic behind `context/write`, apart from plxd's blocking pool, so a test can call it
/// directly.
///
/// Idempotent on `id`: a retry with the same `project`, `path`, `content`, and `writer` returns
/// the file unchanged, without writing again or emitting a second `context.changed` event; a
/// retry with different params fails with `idConflict`. The last write to a path wins when two
/// race, since each runs independently and the later one's atomic rename is simply the one that
/// lands last (0005).
///
/// A path in `history/` skips [`context::MAX_PROJECT_BYTES`]: its caller makes room under
/// [`context::MAX_BULK_BYTES`] with [`context::make_room`] first.
pub(crate) fn write_context_file(
    daemon: &crate::server::Daemon,
    project: ScopeId,
    name: &str,
    content: &str,
    writer: Option<String>,
    write_id: parallax_protocol::ContextWriteId,
) -> Result<ContextWriteResult, ErrorObject> {
    if content.len() as u64 > context::MAX_FILE_BYTES {
        return Err(ErrorObject::parallax(
            ErrorKind::ContextTooLarge,
            format!("{name} would be over the per-file shared context size cap"),
        ));
    }
    let dir = context::ensure_dir(&daemon.data_dir, project).map_err(io_error(name))?;
    match daemon.context.check(
        project,
        name,
        write_id,
        content.as_bytes(),
        writer.as_deref(),
    ) {
        Existing::SameRetry => {
            let (_, metadata) = context::read_file(&dir, name).map_err(io_error(name))?;
            let file = context::context_file(name, &metadata, writer);
            return Ok(ContextWriteResult { file });
        }
        Existing::Conflict => {
            return Err(ErrorObject::parallax(
                ErrorKind::IdConflict,
                format!("context write {write_id} exists with different content or writer"),
            ));
        }
        Existing::New => {}
    }
    let other_total = context::other_files_total(&dir, name).map_err(io_error(name))?;
    let exempt = context::is_bulk(name) || crate::board::LEGACY.contains(&name);
    if !exempt && other_total + content.len() as u64 > context::MAX_PROJECT_BYTES {
        return Err(ErrorObject::parallax(
            ErrorKind::ContextTooLarge,
            format!("{name} would be over the shared context size cap"),
        ));
    }
    let metadata = daemon
        .context
        .write_protocol(
            project,
            name,
            write_id,
            writer.clone(),
            content.as_bytes(),
            || context::write_file(&dir, name, content.as_bytes()),
        )
        .map_err(io_error(name))?;
    let file = context::context_file(name, &metadata, writer);
    let seq = daemon.store.append_blocking(
        jiff::Timestamp::now(),
        Some(project),
        ParallaxEvent::ContextChanged { file: file.clone() },
    );
    info!(project = %project, path = name, seq, "wrote a shared context file");
    Ok(ContextWriteResult { file })
}

/// Whether some file system Parallax runs on could open `kept`, an ASCII name, by `name`. macOS's
/// and Windows' ignore case, and macOS's by Unicode's rules, where `ſ` is an `s` and `ﬆ` is `st`:
/// lowering, raising, and lowering again folds each of those to ASCII. Windows also gives a long
/// name a short one, such as `INSTRU~1.MD`.
fn same_file_name(name: &str, kept: &str) -> bool {
    let folded = name.to_lowercase().to_uppercase().to_lowercase();
    let short = || {
        let (start, _) = folded.split_once('~')?;
        Some(!start.is_empty() && kept.starts_with(start))
    };
    folded == kept || (cfg!(windows) && short().unwrap_or(false))
}

pub(crate) async fn write(
    context: &Context,
    params: ContextWriteParams,
) -> Result<ContextWriteResult, ErrorObject> {
    let ContextWriteParams {
        id,
        project,
        path,
        content,
        writer,
    } = params;
    let name = context::validate_relative_path(&path)?.to_owned();
    // 0044's folders hold memory, which only `memory/*` and the memory tools write, so a child
    // can't skip `memory_propose` and an orchestrator's write always adds its `learned` item. The
    // brief is the user's, written or approved by them, so it goes through `memory/*` too, and so
    // do their instructions (0112).
    if name.contains('/')
        || ["brief.md", context::memory::INSTRUCTIONS]
            .iter()
            .any(|users| same_file_name(&name, users))
    {
        return Err(ErrorObject::invalid_params(
            "context/write takes one file name other than brief.md and instructions.md; the \
             brief, instructions, memory, knowledge, history, and proposals are written through \
             memory/*",
        ));
    }
    // plxd renders the board from its items (0081), so a write here would be lost at the next
    // render, and rewriting it whole is what dropped items before. Its legacy copies are plxd's
    // and skip the size cap.
    if [crate::board::NOTES, crate::board::ARCHIVED]
        .iter()
        .chain(&crate::board::LEGACY)
        .any(|board| same_file_name(&name, board))
    {
        return Err(ErrorObject::invalid_params(format!(
            "Parallax keeps {name} for the status board, from its items; change the board with \
             board_add, board_update, and board_remove instead"
        )));
    }
    // A fast, redundant check: `write_context_file` enforces this cap too, but failing here skips
    // a project lookup and a trip to the blocking pool for a request that is invalid regardless.
    if content.len() as u64 > context::MAX_FILE_BYTES {
        return Err(ErrorObject::parallax(
            ErrorKind::ContextTooLarge,
            format!("{name} would be over the per-file shared context size cap"),
        ));
    }
    ensure_orchestrator_exists(context, project).await?;
    let daemon = Arc::clone(&context.daemon);
    run_blocking(move || write_context_file(&daemon, project, &name, &content, writer, id)).await
}

async fn ensure_orchestrator_exists(
    context: &Context,
    project: ScopeId,
) -> Result<(), ErrorObject> {
    context
        .daemon
        .store
        .run(&context.cancel, move |store| {
            let found = store
                .get_orchestrator(project.into())
                .map_err(|error| store_error(&error))?
                .is_some();
            if found {
                Ok(())
            } else {
                Err(store_error(&StoreError::NotFound { id: project.into() }))
            }
        })
        .await
}

/// Runs `job` on tokio's blocking pool, for `context/*` and `memory/*`, turning a panic or a
/// dropped task into an internal error rather than losing it silently.
pub(super) async fn run_blocking<T, F>(job: F) -> Result<T, ErrorObject>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, ErrorObject> + Send + 'static,
{
    match tokio::task::spawn_blocking(job).await {
        Ok(result) => result,
        Err(error) => Err(ErrorObject::internal_error(format!(
            "shared context task failed: {error}"
        ))),
    }
}

pub(super) fn io_error(path: &str) -> impl Fn(std::io::Error) -> ErrorObject {
    let path = path.to_owned();
    move |error| context::io_error(&path, &error)
}

#[cfg(test)]
mod tests {
    use parallax_protocol::{ContextWriteId, ScopeId};

    use super::write_context_file;
    use crate::server::Daemon;

    fn daemon() -> (tempfile::TempDir, std::sync::Arc<Daemon>) {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 10, std::time::Duration::from_secs(90));
        (dir, daemon)
    }

    /// History counts toward the bulk cap, not the 20 MiB one (PLX-941).
    #[test]
    fn a_history_write_is_not_held_to_the_per_orchestrator_cap() {
        let (_dir, daemon) = daemon();
        let project = ScopeId::generate();
        let full = "a".repeat(usize::try_from(super::context::MAX_FILE_BYTES).unwrap());
        let write = |path: &str, content: &str| {
            write_context_file(
                &daemon,
                project,
                path,
                content,
                None,
                ContextWriteId::generate(),
            )
        };
        for n in 0..20 {
            write(&format!("{n}.md"), &full).unwrap();
        }
        assert!(write("20.md", "x").is_err());
        write("history/run.md", "Run: x").unwrap();
    }
}
