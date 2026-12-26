//! `present_files` (PLX-755): shows documents the agent made, from its thread's folder, as cards in
//! the transcript, images and videos large in it (PLX-785), and any other file as one to download
//! (0074). The app reads each through `agent/file`'s working side, in slices, and shows it,
//! view-only, with Download. An orchestrator's child's files are also copied into the
//! orchestrator's `artifacts/<thread>/`, so they outlive its worktree (PLX-941). An orchestrator
//! shows those copies in its own chat with the same tool ([`show`]).

use std::path::{Component, Path, PathBuf};

use parallax_protocol::methods::{AgentFile, AgentFiles, ContextSaveArtifact};
use parallax_protocol::{
    AgentFileParams, AgentFileResult, AgentFileSide, AgentFilesParams, ContextSaveArtifactParams,
    ScopeId,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::thread::Binding;
use super::{Reply, parse, pretty};

/// The tools this module serves.
pub const TOOLS: &[&str] = &["present_files"];

/// What every thread's agent is told at startup, through MCP's `instructions` (PLX-755): without
/// it, agents build files in /tmp, install office suites to convert them, and describe a file
/// instead of showing it.
pub const INSTRUCTIONS: &str = "Parallax shows documents in its chat. When the user wants a document, spreadsheet, slide deck, or PDF, build it in your working folder, not /tmp, with Python libraries, pip-installing any that are missing: python-docx for .docx, openpyxl for .xlsx, python-pptx for .pptx, and reportlab for .pdf. Don't install LibreOffice, pandoc, or another office suite. When the files are done, call present_files with their paths before your final reply. Present images and videos you make for the user, such as screenshots and recordings, the same way. When the user asks for an HTML artifact, page, or file, write it as one self-contained .html file with inline CSS and JavaScript in your working folder and present it the same way. The user previews and downloads them in Parallax, so don't explain how to open them.";

/// The largest file `present_files` takes, which the app reads in `agent/file` slices (0074).
const MAX_BYTES: u64 = 256 * 1024 * 1024;

/// The file types the app shows: documents as cards, images and videos inline. Any other file's
/// kind is `file`.
const KINDS: &[&str] = &[
    "docx", "xlsx", "pptx", "pdf", "png", "jpg", "jpeg", "gif", "webp", "mp4", "webm", "mov",
];
const MAX_FILES: usize = 10;

/// What `present_files` does for a thread, and its `paths`.
const FOR_THREADS: [&str; 2] = [
    "Show finished files to the reader in this thread. A document (.docx, .xlsx, .pptx, .pdf) shows as a card with a preview of its first pages, which the reader can open in Parallax's side panel; an image or video (.png, .jpg, .jpeg, .gif, .webp, .mp4, .webm, .mov) shows full width, playable; a Markdown (.md) or HTML (.html) file opens in the side panel rendered, with its source a click away; any other file, such as a .zip or .csv, shows as a file to download. The reader can download each. Call it after you create or rebuild the files and before your final reply, which should not repeat what they show. Takes files of at most 256 MiB. Save them in your working folder; a document, image, or video elsewhere, such as in /tmp, is copied into its top level first, replacing a file of the same name.",
    "The files, relative to your working folder or absolute, in the order to show them.",
];

/// What `present_files` does for an orchestrator, and its `paths`.
const FOR_ORCHESTRATORS: [&str; 2] = [
    "Show files to the user in your chat: images and videos inline, and documents and other files as cards they can open and download. Pass what your threads presented by its path in your shared context, artifacts/<thread>/..., which read_context lists, or a file you made in your own working folder. Call it when the user asks to see something, or when a thread's result is easier to see than to describe; message_user can't carry files. A file no thread presented isn't there yet: ask its thread to call present_files with it first.",
    "The files, in the order to show them: each a path under artifacts/ in your shared context, or in your own working folder, relative or absolute.",
];

/// `tools/list`'s entries for [`TOOLS`], for an orchestrator or any other thread.
#[must_use]
pub fn definitions(orchestrator: bool) -> Vec<Value> {
    let [description, paths] = if orchestrator {
        FOR_ORCHESTRATORS
    } else {
        FOR_THREADS
    };
    vec![json!({
        "name": "present_files",
        "title": "Present files",
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": {
                "paths": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_FILES,
                    "items": {"type": "string", "minLength": 1},
                    "description": paths,
                },
            },
            "required": ["paths"],
            "additionalProperties": false,
        },
        "annotations": {"readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false},
    })]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PresentArgs {
    paths: Vec<String>,
}

/// Runs `name`, one of [`TOOLS`], for an orchestrator's child when `child` is set.
///
/// # Errors
///
/// What went wrong, for the model.
pub async fn call(
    binding: &Binding,
    child: bool,
    name: &str,
    arguments: Value,
) -> Result<Reply, String> {
    if name != "present_files" {
        return Err(format!("no tool is named {name:?}"));
    }
    let args = present_args(arguments)?;
    // plxd's word for the thread's folder, since a CLI may start this server elsewhere, as Codex
    // does in plxd's data folder. ponytail: lists the folder's top level to learn its path; add a
    // method of its own if that's ever slow.
    let listed = binding
        .plxd
        .call::<AgentFiles>(AgentFilesParams {
            run_id: binding.run,
            path: None,
        })
        .await?;
    let folder = PathBuf::from(
        listed
            .folder
            .ok_or("this plxd is too old to tell its thread's folder; restart it")?,
    );
    let mut files = Vec::new();
    let mut copied = Vec::new();
    for asked in &args.paths {
        let known = known_kind(asked);
        let path = if let Some(path) = relative(&folder, asked)? {
            path
        } else {
            // Only the kinds it always copied in, so a call can't pull a key or a credentials
            // file into the folder, where the next commit would take it.
            if known.is_none() {
                return Err(format!(
                    "{asked} is outside your working folder; copy it in first, since only a document, image, or video is copied in for you"
                ));
            }
            // Up to 256 MiB, so off this server's one thread, where other calls run.
            let (into, source) = (folder.clone(), PathBuf::from(asked));
            let path = tokio::task::spawn_blocking(move || copy_in(&into, &source))
                .await
                .map_err(|error| {
                    format!("couldn't copy {asked} into your working folder: {error}")
                })??;
            copied.push(format!("{asked} to {path}"));
            path
        };
        let file = stat(binding, &path).await?;
        if !file.exists {
            return Err(format!("{asked} isn't in your working folder"));
        }
        if file.size.unwrap_or(0) > MAX_BYTES {
            return Err(format!("{asked} is over 256 MiB, too large to show"));
        }
        files.push(shown(&path));
    }
    let mut message = if copied.is_empty() {
        "Shown to the reader above your reply.".to_owned()
    } else {
        format!(
            "Shown to the reader above your reply. Copied into your working folder: {}. Work on those copies from now on.",
            copied.join(", ")
        )
    };
    if child {
        message.push_str(&save_artifacts(binding, &files).await);
    }
    Ok(pretty(&json!({
        "presentedFiles": files,
        "message": message,
    }))
    .into())
}

/// `present_files`' arguments, with as many paths as it takes.
fn present_args(arguments: Value) -> Result<PresentArgs, String> {
    let args: PresentArgs = parse(arguments)?;
    if args.paths.is_empty() || args.paths.len() > MAX_FILES {
        return Err(format!("paths must list 1 to {MAX_FILES} files"));
    }
    Ok(args)
}

/// The one of [`KINDS`] a file at `path` is, by its extension.
fn known_kind(path: &str) -> Option<String> {
    Path::new(path)
        .extension()
        .map(|ext| ext.to_string_lossy().to_lowercase())
        .filter(|ext| KINDS.contains(&ext.as_str()))
}

/// The file at `path` as the app reads it from a result.
fn shown(path: &str) -> Value {
    let name = path.rsplit('/').next().unwrap_or(path);
    let kind = known_kind(path).unwrap_or_else(|| "file".to_owned());
    json!({"path": path, "name": name, "kind": kind})
}

/// Whether the caller has a file at `path`, and its size, as the app will read it.
async fn stat(binding: &Binding, path: &str) -> Result<AgentFileResult, String> {
    binding
        .plxd
        .call::<AgentFile>(AgentFileParams {
            run_id: binding.run,
            path: path.to_owned(),
            side: AgentFileSide::Working,
            size_only: Some(true),
            offset: None,
            length: None,
            hash: None,
        })
        .await
}

/// `present_files` for `orchestrator`'s own thread: shows files saved in its shared context's
/// `artifacts/`, which plxd serves as that thread's own through `agent/file`, so its cards last as
/// long as the saved copies do. A file in its working folder, which is made again for each CLI
/// process, is saved there first.
///
/// # Errors
///
/// What went wrong and what to do instead, for the model.
pub async fn show(
    binding: &Binding,
    orchestrator: ScopeId,
    arguments: Value,
) -> Result<Reply, String> {
    let args = present_args(arguments)?;
    let context = binding.data_dir.context_dir(orchestrator);
    let own = binding
        .data_dir
        .root()
        .join(crate::worktree::ORCHESTRATORS_DIR)
        .join(orchestrator.to_string());
    let mut files = Vec::new();
    for asked in &args.paths {
        let refused = |why: String| {
            format!(
                "Can't show {asked}: {why}. You can show what your threads presented, by its path under artifacts/ in your shared context, which read_context lists, and files in your own working folder. For any other file, ask the thread that has it to call present_files with it, then show the copy that saves."
            )
        };
        let artifact = relative(&context, asked)
            .map_err(&refused)?
            .filter(|path| path.starts_with("artifacts/"));
        let path = if let Some(path) = artifact {
            path
        } else {
            let path = relative(&own, asked)
                .map_err(&refused)?
                .ok_or_else(|| refused("it's in neither place you can show files from".into()))?;
            let params = ContextSaveArtifactParams {
                run_id: binding.run,
                path,
            };
            let saved = binding.plxd.call::<ContextSaveArtifact>(params).await;
            saved.map_err(&refused)?.file.path
        };
        let file = stat(binding, &path).await.map_err(&refused)?;
        if !file.exists {
            return Err(refused("no such file is saved".to_owned()));
        }
        if file.size.unwrap_or(0) > MAX_BYTES {
            return Err(refused("it's over 256 MiB".to_owned()));
        }
        files.push(shown(&path));
    }
    Ok(pretty(&json!({
        "presentedFiles": files,
        "message": "Shown to the user in your chat.",
    }))
    .into())
}

/// Copies each of `files` into the orchestrator's `artifacts/<thread>/`, and what to tell the model
/// about it. A failure doesn't fail the presentation, which already happened.
async fn save_artifacts(binding: &Binding, files: &[Value]) -> String {
    let mut failed = Vec::new();
    for path in files.iter().filter_map(|file| file["path"].as_str()) {
        let params = ContextSaveArtifactParams {
            run_id: binding.run,
            path: path.to_owned(),
        };
        if let Err(error) = binding.plxd.call::<ContextSaveArtifact>(params).await {
            failed.push(format!("{path} ({error})"));
        }
    }
    if failed.is_empty() {
        " Saved in your orchestrator's artifacts.".to_owned()
    } else {
        format!(
            " Not saved in your orchestrator's artifacts: {}.",
            failed.join(", ")
        )
    }
}

/// `asked` as a `/`-separated path relative to `folder`, by `agent/file`'s rules, or `None` for an
/// absolute path outside `folder`. A relative path may not climb out of it.
fn relative(folder: &Path, asked: &str) -> Result<Option<String>, String> {
    let outside = || {
        format!(
            "{asked} is outside your working folder {}",
            folder.display()
        )
    };
    let path = Path::new(asked);
    let inner = if path.is_absolute() {
        // Either side may run through a symlink, such as macOS's /var.
        let folder = folder
            .canonicalize()
            .unwrap_or_else(|_| folder.to_path_buf());
        let path = path
            .canonicalize()
            .map_err(|_| format!("{asked} doesn't exist"))?;
        match path.strip_prefix(&folder) {
            Ok(inner) => inner.to_path_buf(),
            Err(_) => return Ok(None),
        }
    } else {
        path.to_path_buf()
    };
    let mut parts = Vec::new();
    for part in inner.components() {
        match part {
            Component::Normal(name) => parts.push(name.to_string_lossy().into_owned()),
            Component::CurDir => {}
            _ => return Err(outside()),
        }
    }
    if parts.is_empty() {
        return Err(outside());
    }
    Ok(Some(parts.join("/")))
}

/// A file saved outside `folder`, copied into its top level under its own name, replacing an
/// earlier copy, so the app can read it. Its name. Never writes through a symlink or over a folder.
fn copy_in(folder: &Path, source: &Path) -> Result<String, String> {
    let shown = source.display();
    let meta = std::fs::metadata(source).map_err(|_| format!("{shown} doesn't exist"))?;
    if !meta.is_file() {
        return Err(format!("{shown} is not a file"));
    }
    if meta.len() > MAX_BYTES {
        return Err(format!("{shown} is over 256 MiB, too large to show"));
    }
    let name = source
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| format!("{shown} has no usable file name"))?;
    let target = folder.join(name);
    match std::fs::symlink_metadata(&target) {
        Ok(existing) if !existing.is_file() => {
            return Err(format!("{name} in your working folder is not a file"));
        }
        _ => {}
    }
    std::fs::copy(source, &target)
        .map_err(|error| format!("couldn't copy {shown} into your working folder: {error}"))?;
    Ok(name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::relative;

    #[test]
    fn paths_resolve_inside_the_folder_only() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        std::fs::create_dir(folder.join("out")).unwrap();
        std::fs::write(folder.join("out/a.docx"), b"").unwrap();
        let inside = |asked: &str| relative(folder, asked).unwrap();
        assert_eq!(inside("out/a.docx").as_deref(), Some("out/a.docx"));
        assert_eq!(inside("./out/a.docx").as_deref(), Some("out/a.docx"));
        let absolute = folder.join("out/a.docx");
        assert_eq!(
            inside(absolute.to_str().unwrap()).as_deref(),
            Some("out/a.docx")
        );
        assert!(relative(folder, "../a.docx").is_err());
        assert!(relative(folder, "out/../../a.docx").is_err());
        // Outside the folder, by an absolute path on any OS: copied in, not refused.
        let elsewhere = tempfile::tempdir().unwrap();
        let outside = elsewhere.path().join("b.docx");
        std::fs::write(&outside, b"").unwrap();
        assert_eq!(relative(folder, outside.to_str().unwrap()), Ok(None));
    }
}
