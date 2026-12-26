//! `agent/diff` and `agent/file` (#157): what a reviewer sees of a run, read from git's objects
//! through the worktree's pinned git folder (#166). Both compare the run's latest commit, the one
//! `agent/accept` merges, with its worktree's base, so they never need the run's actor and never
//! touch the worktree's index or files while its agent runs.
//!
//! `agent/files` and `agent/file`'s `working` side (PLX-296) read the run's folder on disk
//! instead: its worktree, or a Current checkout thread's checkout. `agent/fileCreate`,
//! `agent/fileRename`, and `agent/fileDelete` (PLX-590) change entries there, for the Files view.
//! Each checks every folder on the way with `lstat`, so a symlink the agent leaves there can't
//! point them outside the folder. For an orchestrator, whose own folder is made again for each CLI
//! process, `agent/file`'s `working` side reads the files saved in its shared context's
//! `artifacts/` instead ([`artifacts_root`]), which is what its chat shows.

use std::io::{ErrorKind as IoErrorKind, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    AgentDiffFile, AgentDiffResult, AgentDiffStats, AgentEntry, AgentEntryKind,
    AgentFileCreateParams, AgentFileDeleteParams, AgentFileEditResult, AgentFileParams,
    AgentFileRenameParams, AgentFileResult, AgentFileSide, AgentFileStatus, AgentFileWriteParams,
    AgentFileWriteResult, AgentFilesParams, AgentFilesResult, ErrorKind, RunId, ScopeId,
};
use parallax_store::{Run as RunRow, Worktree};
use tokio::io::{AsyncReadExt as _, AsyncSeekExt as _};

use super::{
    convert, no_worktree, run_accepted, run_not_found, store, store_error, worktree_failed,
};
use crate::context;
use crate::server::Daemon;
use crate::worktree::{ChangeStatus, MAX_BLOB_BYTES, validate_repo_path};

/// A run's row and worktree, if it can still be reviewed.
async fn reviewable(daemon: &Arc<Daemon>, id: RunId) -> Result<(RunRow, Worktree), ErrorObject> {
    let (row, worktree) = store(daemon, move |db| {
        let row = db
            .get_run(id.into())
            .map_err(|error| store_error(&error))?
            .ok_or_else(|| run_not_found(id))?;
        let worktree = db
            .get_worktree(id.into())
            .map_err(|error| store_error(&error))?;
        Ok((row, worktree))
    })
    .await?;
    if row.state.status == convert::ACCEPTED {
        return Err(run_accepted(id));
    }
    let Some(worktree) = worktree else {
        if row.fields.policy == convert::NO_WRITE {
            return Err(ErrorObject::invalid_params(format!(
                "run {id} is an orchestrator, which changes no files to review"
            )));
        }
        return Err(no_worktree(id));
    };
    if worktree.git_dir.is_empty() {
        return Err(no_git_dir(id));
    }
    Ok((row, worktree))
}

/// For a run whose worktree was never pinned to its git folder (#166).
fn no_git_dir(id: RunId) -> ErrorObject {
    ErrorObject::parallax(
        ErrorKind::WorktreeFailed,
        format!("run {id}'s worktree has no recorded git folder, so plxd can't read it safely"),
    )
}

fn file_status(status: &ChangeStatus) -> AgentFileStatus {
    match status {
        ChangeStatus::Added => AgentFileStatus::Added,
        ChangeStatus::Modified => AgentFileStatus::Modified,
        ChangeStatus::Deleted => AgentFileStatus::Deleted,
        ChangeStatus::Renamed => AgentFileStatus::Renamed,
        ChangeStatus::Copied => AgentFileStatus::Copied,
        ChangeStatus::TypeChanged => AgentFileStatus::TypeChanged,
        ChangeStatus::Unmerged | ChangeStatus::Unknown(_) => AgentFileStatus::Unknown,
    }
}

/// `agent/diff`.
pub(crate) async fn diff(daemon: &Arc<Daemon>, id: RunId) -> Result<AgentDiffResult, ErrorObject> {
    let (row, worktree) = reviewable(daemon, id).await?;
    let head = row
        .state
        .commit_sha
        .clone()
        .unwrap_or_else(|| worktree.base.clone());
    let diff = daemon
        .agents
        .worktrees
        .diff_commits(
            Path::new(&worktree.path),
            Path::new(&worktree.git_dir),
            &worktree.base,
            &head,
        )
        .await
        .map_err(|error| worktree_failed(&error))?;
    let files = diff
        .files
        .into_iter()
        .map(|file| AgentDiffFile {
            status: file_status(&file.status),
            path: file.path,
            old_path: file.old_path,
            insertions: file.insertions,
            deletions: file.deletions,
            binary: file.binary,
            diff: file.diff,
            diff_truncated: file.diff_truncated,
        })
        .collect();
    Ok(AgentDiffResult {
        base: worktree.base,
        head,
        files,
        stats: AgentDiffStats {
            files: diff.stat.files,
            insertions: diff.stat.insertions,
            deletions: diff.stat.deletions,
        },
        truncated: diff.truncated,
    })
}

/// `agent/file`.
pub(crate) async fn file(
    daemon: &Arc<Daemon>,
    params: AgentFileParams,
) -> Result<AgentFileResult, ErrorObject> {
    let AgentFileParams {
        run_id,
        path,
        side,
        size_only,
        offset,
        length,
        hash,
    } = params;
    let size_only = size_only.unwrap_or(false);
    let hash = hash.unwrap_or(false);
    validate_repo_path(&path).map_err(ErrorObject::invalid_params)?;
    if side == AgentFileSide::Unknown {
        return Err(ErrorObject::invalid_params(
            "side must be base, head, or working",
        ));
    }
    let slice = crate::methods::host::slice(offset, length)?;
    if side == AgentFileSide::Working {
        let root = match artifacts_root(daemon, run_id, &path).await? {
            Some(root) => root,
            None => run_folder(daemon, run_id).await?.0,
        };
        return read_working(&root, path, size_only, slice, hash).await;
    }
    if hash {
        return Err(ErrorObject::invalid_params(
            "only the working side answers a hash",
        ));
    }
    if slice.is_some() {
        return Err(ErrorObject::invalid_params(
            "only the working side reads a slice",
        ));
    }
    let (row, worktree) = reviewable(daemon, run_id).await?;
    let commit = match side {
        AgentFileSide::Head => row
            .state
            .commit_sha
            .clone()
            .unwrap_or_else(|| worktree.base.clone()),
        _ => worktree.base.clone(),
    };
    let blob = daemon
        .agents
        .worktrees
        .read_blob(
            Path::new(&worktree.path),
            Path::new(&worktree.git_dir),
            &commit,
            &path,
            if size_only { 0 } else { MAX_BLOB_BYTES },
        )
        .await
        .map_err(|error| worktree_failed(&error))?;
    Ok(match blob {
        None => AgentFileResult {
            path,
            side,
            commit: Some(commit),
            exists: false,
            size: None,
            content: None,
            too_large: false,
            sha256: None,
        },
        Some(blob) => AgentFileResult {
            path,
            side,
            commit: Some(commit),
            exists: true,
            size: Some(blob.size),
            too_large: blob.size > MAX_BLOB_BYTES,
            content: blob
                .content
                .as_deref()
                .filter(|_| !size_only)
                .map(crate::images::encode),
            sha256: None,
        },
    })
}

/// The most entries one `agent/files` answer lists: names are at most 255 bytes, so this stays
/// well inside 0007's 8 MiB frame.
const MAX_ENTRIES: usize = 5000;

/// The folder to read `path` from when run `id` is an orchestrator and `path` one of the files
/// saved in its own shared context's `artifacts/` (PLX-941), which outlive the worktrees they came
/// from: that context folder. `None` for any other run or path. Nothing else in the folder is
/// served, and a symlink there, which a child can write, is refused.
async fn artifacts_root(
    daemon: &Arc<Daemon>,
    id: RunId,
    path: &str,
) -> Result<Option<PathBuf>, ErrorObject> {
    if !path.starts_with("artifacts/") {
        return Ok(None);
    }
    let orchestrator = store(daemon, move |db| {
        let row = db
            .get_run(id.into())
            .map_err(|error| store_error(&error))?
            .ok_or_else(|| run_not_found(id))?;
        let orchestrator = row.fields.policy == convert::NO_WRITE
            && db
                .get_orchestrator(row.fields.project_id)
                .map_err(|error| store_error(&error))?
                .is_some();
        Ok(ScopeId::try_from(row.fields.project_id)
            .ok()
            .filter(|_| orchestrator))
    })
    .await?;
    let Some(orchestrator) = orchestrator else {
        return Ok(None);
    };
    let name = context::validate_relative_path(path)?.to_owned();
    let root = daemon.data_dir.context_dir(orchestrator);
    let dir = root.clone();
    let opened = tokio::task::spawn_blocking(move || match context::open_file(&dir, &name) {
        // Deleted to make room, say: the read answers that it's missing.
        Err(error) if error.kind() != IoErrorKind::NotFound => {
            Err(context::io_error(&name, &error))
        }
        _ => Ok(()),
    });
    opened.await.map_err(|error| {
        ErrorObject::internal_error(format!("could not read {path}: {error}"))
    })??;
    Ok(Some(root))
}

/// The folder a run's files are read from, and the pinned git folder to read it with: its
/// worktree, or for a Current checkout thread, its repo entry's checkout or the worktree it shares
/// (0063), which has no pinned git folder. The folder itself must be a real folder, never a symlink; the
/// folders above it are the host's own, such as macOS's symlinked `/var`.
pub(crate) async fn run_folder(
    daemon: &Arc<Daemon>,
    id: RunId,
) -> Result<(PathBuf, Option<PathBuf>), ErrorObject> {
    let (root, git_dir) = store(daemon, move |db| {
        let row = db
            .get_run(id.into())
            .map_err(|error| store_error(&error))?
            .ok_or_else(|| run_not_found(id))?;
        if row.state.status == convert::ACCEPTED {
            return Err(run_accepted(id));
        }
        if let Some(worktree) = db
            .get_worktree(id.into())
            .map_err(|error| store_error(&error))?
        {
            if worktree.git_dir.is_empty() {
                return Err(no_git_dir(id));
            }
            return Ok((worktree.path.into(), Some(worktree.git_dir.into())));
        }
        if row.fields.checkout
            && let Ok(scope) = ScopeId::try_from(row.fields.project_id)
            && db
                .get_repo(row.fields.project_id)
                .map_err(|error| store_error(&error))?
                .is_some()
        {
            let path = crate::delegation::workdir(db, scope, id.into())?;
            return Ok((path.into(), None));
        }
        Err(ErrorObject::invalid_params(format!(
            "run {id} has no folder of files to browse"
        )))
    })
    .await?;
    let why = match tokio::fs::symlink_metadata(&root).await {
        Ok(meta) if meta.is_dir() => return Ok((root, git_dir)),
        Ok(_) => "isn't a folder",
        Err(error) if error.kind() == IoErrorKind::NotFound => "is gone",
        Err(error) => return Err(io_failed(&root, &error)),
    };
    Err(ErrorObject::parallax(
        ErrorKind::WorktreeFailed,
        format!("run {id}'s folder {} {why}", root.display()),
    ))
}

/// `path`, already checked by [`validate_repo_path`], under `root`, with every folder on the way
/// checked with `lstat` to be a real folder, so no symlink is followed, and whether one of them
/// holds a `.git`, as a submodule or a nested repository does. `None` when one is missing or isn't
/// a folder. The last component is left unchecked. On Windows, each component must also be one
/// plain name there ([`plain_on_windows`]).
async fn under(root: &Path, path: &str) -> Result<Option<(PathBuf, bool)>, ErrorObject> {
    let mut at = root.to_path_buf();
    let mut nested = false;
    let mut components = path.split('/').peekable();
    while let Some(component) = components.next() {
        if cfg!(windows) && !plain_on_windows(component) {
            return Err(ErrorObject::invalid_params(format!(
                "path {path:?} has a name Windows reads as something else"
            )));
        }
        at.push(component);
        if components.peek().is_none() {
            break;
        }
        match tokio::fs::symlink_metadata(&at).await {
            Ok(meta) if meta.is_dir() => {
                nested = nested || tokio::fs::symlink_metadata(at.join(".git")).await.is_ok();
            }
            Ok(meta) if meta.is_symlink() => {
                return Err(ErrorObject::invalid_params(format!(
                    "path {path:?} goes through a symlink"
                )));
            }
            Ok(_) => return Ok(None),
            Err(error) if error.kind() == IoErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(io_failed(&at, &error)),
        }
    }
    Ok(Some((at, nested)))
}

/// Whether Windows reads `component` as the name it spells. A drive prefix such as `D:` or `C:x`
/// would replace the whole path when pushed, `:` also names an alternate data stream, and Windows
/// drops trailing dots and spaces, so `.git.` would reach `.git`, and a short name such as `GIT~1`
/// can name `.git` too.
fn plain_on_windows(component: &str) -> bool {
    let short_name = component
        .split('~')
        .skip(1)
        .any(|after| after.starts_with(|c: char| c.is_ascii_digit()));
    !component.contains(':') && !component.ends_with(['.', ' ']) && !short_name
}

fn io_failed(path: &Path, error: &std::io::Error) -> ErrorObject {
    ErrorObject::internal_error(format!("could not read {}: {error}", path.display()))
}

/// `agent/file`'s `working` side: the file at `path` under `root` as it is now, or the slice of
/// it at `(offset, length)`. A symlink's content is its target, as git stores it, and is never
/// followed. `hash` answers its SHA-256, unless it's a slice or too large.
async fn read_working(
    root: &Path,
    path: String,
    size_only: bool,
    slice: Option<(u64, u64)>,
    hash: bool,
) -> Result<AgentFileResult, ErrorObject> {
    let missing = |path| AgentFileResult {
        path,
        side: AgentFileSide::Working,
        commit: None,
        exists: false,
        size: None,
        content: None,
        too_large: false,
        sha256: None,
    };
    let Some((at, _)) = under(root, &path).await? else {
        return Ok(missing(path));
    };
    let meta = match tokio::fs::symlink_metadata(&at).await {
        Ok(meta) => meta,
        Err(error) if error.kind() == IoErrorKind::NotFound => return Ok(missing(path)),
        Err(error) => return Err(io_failed(&at, &error)),
    };
    let not_a_file = || ErrorObject::invalid_params(format!("path {path:?} is not a file"));
    let (size, file) = if meta.is_symlink() {
        let target = tokio::fs::read_link(&at)
            .await
            .map_err(|error| io_failed(&at, &error))?;
        let target = target.to_string_lossy().into_owned().into_bytes();
        (target.len() as u64, Err(target))
    } else if meta.is_file() {
        // Checked again on the open handle: the agent can swap in a symlink or a FIFO meanwhile,
        // which this open refuses rather than follows, or doesn't block on.
        let mut options = tokio::fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        options.custom_flags(
            (rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK)
                .bits()
                .cast_signed(),
        );
        let file = options
            .open(&at)
            .await
            .map_err(|error| io_failed(&at, &error))?;
        let meta = file
            .metadata()
            .await
            .map_err(|error| io_failed(&at, &error))?;
        if !meta.is_file() {
            return Err(not_a_file());
        }
        (meta.len(), Ok(file))
    } else {
        return Err(not_a_file());
    };
    // A slice is read from a file of any size.
    let too_large = slice.is_none() && size > MAX_BLOB_BYTES;
    let hash = hash && slice.is_none();
    let content = match (file, slice) {
        _ if (size_only && !hash) || too_large => None,
        (Err(target), None) => Some(target),
        (Err(target), Some((offset, length))) => Some(
            target
                .into_iter()
                .skip(usize::try_from(offset).unwrap_or(usize::MAX))
                .take(usize::try_from(length).unwrap_or(usize::MAX))
                .collect(),
        ),
        // Past the end is empty, however far: a seek to 2^63 or more fails.
        (Ok(_), Some((offset, _))) if offset >= size => Some(Vec::new()),
        // On the handle checked above, never the path again.
        (Ok(mut file), Some((offset, length))) => {
            let mut bytes = Vec::new();
            file.seek(SeekFrom::Start(offset))
                .await
                .map_err(|error| io_failed(&at, &error))?;
            file.take(length)
                .read_to_end(&mut bytes)
                .await
                .map_err(|error| io_failed(&at, &error))?;
            Some(bytes)
        }
        (Ok(file), None) => {
            let mut bytes = Vec::new();
            // The agent can grow the file meanwhile; never read past the cap.
            file.take(MAX_BLOB_BYTES + 1)
                .read_to_end(&mut bytes)
                .await
                .map_err(|error| io_failed(&at, &error))?;
            (bytes.len() as u64 <= MAX_BLOB_BYTES).then_some(bytes)
        }
    };
    Ok(AgentFileResult {
        path,
        side: AgentFileSide::Working,
        commit: None,
        exists: true,
        size: Some(size),
        too_large: too_large || (!size_only && content.is_none()),
        sha256: content.as_deref().filter(|_| hash).map(crate::sha256_hex),
        content: content
            .as_deref()
            .filter(|_| !size_only)
            .map(crate::images::encode),
    })
}

/// `agent/files`.
pub(crate) async fn files(
    daemon: &Arc<Daemon>,
    params: AgentFilesParams,
) -> Result<AgentFilesResult, ErrorObject> {
    let AgentFilesParams { run_id, path } = params;
    if let Some(path) = &path {
        validate_repo_path(path).map_err(ErrorObject::invalid_params)?;
    }
    let (root, git_dir) = run_folder(daemon, run_id).await?;
    let shown = path.as_deref().unwrap_or("");
    let not_a_folder = || ErrorObject::invalid_params(format!("path {shown:?} is not a folder"));
    let (dir, mut nested) = match &path {
        Some(path) => under(&root, path).await?.ok_or_else(not_a_folder)?,
        None => (root.clone(), false),
    };
    match tokio::fs::symlink_metadata(&dir).await {
        Ok(meta) if meta.is_dir() => {}
        Ok(meta) if meta.is_symlink() => {
            return Err(ErrorObject::invalid_params(format!(
                "path {shown:?} is a symlink"
            )));
        }
        Ok(_) => return Err(not_a_folder()),
        Err(error) if error.kind() == IoErrorKind::NotFound => return Err(not_a_folder()),
        Err(error) => return Err(io_failed(&dir, &error)),
    }

    let mut entries = Vec::new();
    let mut read_dir = tokio::fs::read_dir(&dir)
        .await
        .map_err(|error| io_failed(&dir, &error))?;
    while let Some(entry) = read_dir
        .next_entry()
        .await
        .map_err(|error| io_failed(&dir, &error))?
    {
        // ponytail: a name that isn't UTF-8 can't travel in the protocol's strings, so it's
        // left out; send it as bytes if a real repository needs one.
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.eq_ignore_ascii_case(".git") {
            // Below the run's folder, a `.git` means a submodule or a nested repository.
            nested = nested || path.is_some();
            continue;
        }
        // `DirEntry::metadata` is `lstat`'s: a symlink stays a symlink.
        let Ok(meta) = entry.metadata().await else {
            continue;
        };
        let (kind, size) = if meta.is_symlink() {
            (AgentEntryKind::Symlink, None)
        } else if meta.is_dir() {
            (AgentEntryKind::Dir, None)
        } else if meta.is_file() {
            (AgentEntryKind::File, Some(meta.len()))
        } else {
            continue;
        };
        entries.push(AgentEntry { name, kind, size });
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));

    let relative = |name: &str| match &path {
        Some(path) => format!("{path}/{name}"),
        None => name.to_owned(),
    };
    // Inside a submodule, the run's repository can't say what's ignored (`check-ignore` fails
    // there), so its folders list everything.
    if !nested {
        let paths: Vec<String> = entries.iter().map(|entry| relative(&entry.name)).collect();
        let ignored = daemon
            .agents
            .worktrees
            .ignored(&root, git_dir.as_deref(), &paths)
            .await
            .map_err(|error| worktree_failed(&error))?;
        entries.retain(|entry| !ignored.contains(&relative(&entry.name)));
    }
    let truncated = entries.len() > MAX_ENTRIES;
    entries.truncate(MAX_ENTRIES);
    Ok(AgentFilesResult {
        entries,
        truncated,
        folder: Some(root.to_string_lossy().into_owned()),
    })
}

/// `path` under `root`, for a change: checked by [`validate_repo_path`] and reached through real
/// folders only. The entry itself may be missing; its folder may not.
async fn editable(root: &Path, path: &str) -> Result<PathBuf, ErrorObject> {
    validate_repo_path(path).map_err(ErrorObject::invalid_params)?;
    Ok(under(root, path)
        .await?
        .ok_or_else(|| ErrorObject::invalid_params(format!("path {path:?}'s folder is missing")))?
        .0)
}

/// What a failed change of `path` tells the user.
fn edit_failed(path: &str, error: &std::io::Error) -> ErrorObject {
    match error.kind() {
        IoErrorKind::AlreadyExists => {
            ErrorObject::invalid_params(format!("{path:?} already exists"))
        }
        IoErrorKind::NotFound => ErrorObject::invalid_params(format!("{path:?} isn't there")),
        _ => ErrorObject::internal_error(format!("could not change {path:?}: {error}")),
    }
}

/// `agent/fileCreate`: an empty file or folder, never over an existing entry.
pub(crate) async fn create_entry(
    daemon: &Arc<Daemon>,
    params: AgentFileCreateParams,
) -> Result<AgentFileEditResult, ErrorObject> {
    let AgentFileCreateParams {
        run_id,
        path,
        folder,
    } = params;
    let (root, _) = run_folder(daemon, run_id).await?;
    let at = editable(&root, &path).await?;
    let created = if folder {
        tokio::fs::create_dir(&at).await
    } else {
        // `create_new` fails on any existing entry, a symlink included, rather than following it.
        tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&at)
            .await
            .map(drop)
    };
    created.map_err(|error| edit_failed(&path, &error))?;
    Ok(AgentFileEditResult {})
}

/// `agent/fileRename`: moves an entry, a symlink itself rather than its target, never over
/// another entry or into itself.
pub(crate) async fn rename_entry(
    daemon: &Arc<Daemon>,
    params: AgentFileRenameParams,
) -> Result<AgentFileEditResult, ErrorObject> {
    let AgentFileRenameParams { run_id, from, to } = params;
    if to == from || to.starts_with(&format!("{from}/")) {
        return Err(ErrorObject::invalid_params(format!(
            "{from:?} can't move into itself"
        )));
    }
    let (root, _) = run_folder(daemon, run_id).await?;
    let source = editable(&root, &from).await?;
    let target = editable(&root, &to).await?;
    let source_meta = tokio::fs::symlink_metadata(&source)
        .await
        .map_err(|error| edit_failed(&from, &error))?;
    // ponytail: checked, then renamed, so an entry the agent makes at `to` in between is
    // replaced; PLX-594 moves this and `under`'s checks to opened folders.
    match tokio::fs::symlink_metadata(&target).await {
        Ok(meta) if !same_entry(&source_meta, &meta, &from, &to) => {
            return Err(ErrorObject::invalid_params(format!(
                "{to:?} already exists"
            )));
        }
        Ok(_) => {}
        Err(error) if error.kind() == IoErrorKind::NotFound => {}
        Err(error) => return Err(edit_failed(&to, &error)),
    }
    tokio::fs::rename(&source, &target)
        .await
        .map_err(|error| edit_failed(&from, &error))?;
    Ok(AgentFileEditResult {})
}

/// Whether `to` names the entry `from` does, as a change of case does on a case-insensitive file
/// system, so a rename that only changes case isn't refused.
#[cfg(unix)]
fn same_entry(a: &std::fs::Metadata, b: &std::fs::Metadata, _: &str, _: &str) -> bool {
    use std::os::unix::fs::MetadataExt as _;
    (a.dev(), a.ino()) == (b.dev(), b.ino())
}

#[cfg(not(unix))]
fn same_entry(_: &std::fs::Metadata, _: &std::fs::Metadata, from: &str, to: &str) -> bool {
    from.eq_ignore_ascii_case(to)
}

/// `agent/fileDelete`: removes a file, a symlink itself, or a folder with everything in it.
pub(crate) async fn delete_entry(
    daemon: &Arc<Daemon>,
    params: AgentFileDeleteParams,
) -> Result<AgentFileEditResult, ErrorObject> {
    let AgentFileDeleteParams { run_id, path } = params;
    let (root, _) = run_folder(daemon, run_id).await?;
    let at = editable(&root, &path).await?;
    let meta = tokio::fs::symlink_metadata(&at)
        .await
        .map_err(|error| edit_failed(&path, &error))?;
    // `remove_dir_all` removes symlinks inside the folder without following them.
    let removed = if meta.is_dir() {
        tokio::fs::remove_dir_all(&at).await
    } else {
        tokio::fs::remove_file(&at).await
    };
    removed.map_err(|error| edit_failed(&path, &error))?;
    Ok(AgentFileEditResult {})
}

/// `agent/fileWrite`: replaces a file's content, unless it no longer matches `expected_sha256`.
pub(crate) async fn write_file(
    daemon: &Arc<Daemon>,
    params: AgentFileWriteParams,
) -> Result<AgentFileWriteResult, ErrorObject> {
    let AgentFileWriteParams {
        run_id,
        path,
        content,
        expected_sha256,
    } = params;
    let bytes = crate::images::decode(&content)
        .ok_or_else(|| ErrorObject::invalid_params("content isn't base64"))?;
    if bytes.len() as u64 > MAX_BLOB_BYTES {
        return Err(ErrorObject::invalid_params(format!(
            "{path:?} is too large to save"
        )));
    }
    let (root, _) = run_folder(daemon, run_id).await?;
    let at = editable(&root, &path).await?;
    let meta = match tokio::fs::symlink_metadata(&at).await {
        Ok(meta) => Some(meta),
        Err(error) if error.kind() == IoErrorKind::NotFound => None,
        Err(error) => return Err(edit_failed(&path, &error)),
    };
    if let Some(meta) = &meta
        && !meta.is_file()
    {
        return Err(ErrorObject::invalid_params(format!(
            "{path:?} is not a regular file"
        )));
    }
    let current = match &meta {
        Some(_) => Some(crate::sha256_hex(
            &tokio::fs::read(&at)
                .await
                .map_err(|error| edit_failed(&path, &error))?,
        )),
        None => None,
    };
    if current != expected_sha256 {
        return Ok(AgentFileWriteResult {
            conflict: true,
            sha256: current,
        });
    }
    // ponytail: checked, then renamed, so a write the agent lands in between is replaced; a lock
    // can't help, since the agent's tools don't take one.
    replace_file(&at, &bytes, meta.as_ref())
        .await
        .map_err(|error| edit_failed(&path, &error))?;
    Ok(AgentFileWriteResult {
        conflict: false,
        sha256: Some(crate::sha256_hex(&bytes)),
    })
}

/// Writes `bytes` to a new file beside `at`, with `meta`'s permissions, and renames it over `at`,
/// so nothing ever reads half of it.
async fn replace_file(
    at: &Path,
    bytes: &[u8],
    meta: Option<&std::fs::Metadata>,
) -> std::io::Result<()> {
    use tokio::io::AsyncWriteExt as _;
    let name = at.file_name().unwrap_or_default().to_string_lossy();
    let temp = at.with_file_name(format!(
        ".{name}.{}.plx-save",
        uuid::Uuid::new_v4().simple()
    ));
    let written = async {
        let mut file = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .await?;
        file.write_all(bytes).await?;
        file.sync_all().await?;
        drop(file);
        if let Some(meta) = meta {
            tokio::fs::set_permissions(&temp, meta.permissions()).await?;
        }
        tokio::fs::rename(&temp, at).await
    }
    .await;
    if written.is_err() {
        let _ = tokio::fs::remove_file(&temp).await;
    }
    written
}

#[cfg(test)]
mod tests {
    use super::plain_on_windows;

    #[test]
    fn windows_refuses_drives_streams_short_names_and_trailing_dots_or_spaces() {
        for name in [
            "D:",
            "C:x",
            "a:b",
            "file.txt:stream",
            ".git.",
            ".git ",
            "x.",
            "x ",
            "GIT~1",
            "PROGRA~2.TXT",
        ] {
            assert!(!plain_on_windows(name), "{name:?}");
        }
        for name in [
            ".gitignore",
            "src",
            "a.b",
            ".env",
            "notes.md",
            "~backup",
            "a~b",
        ] {
            assert!(plain_on_windows(name), "{name:?}");
        }
    }
}
