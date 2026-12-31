//! `guest/*` (0108), behind the `guestLinks` capability, and what a guest's connection may call.
//!
//! The owner, from a full-access session, makes a link with `guest/create`, reads them with
//! `guest/list`, ends one with `guest/revoke`, and sends or drops a guest's waiting message with
//! `guest/send` and `guest/dismiss`, reading the files with it first with `guest/readFile`. A guest
//! sends one with `guest/suggest` while its link allows it, its files before it with
//! `guest/attach`, and reads what became of it with `guest/suggestions`. Links themselves live in
//! [`crate::server::remote::guest`].
//!
//! [`admits`] runs before any method a guest's connection calls: a method its level allows
//! ([`read_only::allows_guest`]), on a live link, within its limits a minute, for the link's own
//! thread id.

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use parallax_protocol::jsonrpc::{ErrorObject, Request};
use parallax_protocol::methods::RequestName;
use parallax_protocol::{
    ClientInfo, ErrorKind, GuestAttachParams, GuestAttachResult, GuestCreateParams,
    GuestCreateResult, GuestEntry, GuestHistoryParams, GuestHistoryResult, GuestListParams,
    GuestListResult, GuestReadFileParams, GuestReadFileResult, GuestRevokeParams, GuestSnapshot,
    GuestSubscribeParams, GuestSubscribeResult, GuestSuggestParams, GuestSuggestResult,
    GuestSuggestionParams, GuestSuggestionsParams, GuestSuggestionsResult, GuestThread,
    LoggedEvent, PROTOCOL_VERSION, RunId, SubscribeThreadParams, ThreadHistoryParams,
    ThreadSnapshot,
};
use uuid::Uuid;

use super::agent::plain_message;
use super::{Context, Cursor, Session, read_only};
use crate::paths::GUEST_UPLOAD;
use crate::server::Daemon;
use crate::server::remote::guest::{self, Claimed, Link, refusal};
use crate::store::store_error;
use crate::{agents, images};

/// What a guest hears for a method outside its list, another thread, or an ended link.
const OUTSIDE: &str = "A guest link shows one thread and can't call this.";

/// Whether guest `link`'s connection may make `request`: a guest method, on a live link, within its
/// limits a minute, naming the link's thread wherever the method names one.
pub(super) fn admits(link: &Link, request: &Request) -> Result<(), ErrorObject> {
    let Some(method) =
        RequestName::from_name(&request.method).filter(|method| read_only::allows_guest(*method))
    else {
        return Err(refusal(OUTSIDE));
    };
    if !link.live() {
        return Err(refusal("This guest link has ended."));
    }
    let (within, limit) = match method {
        // A file goes in pieces, and a wait for the owner's answer ends about every minute.
        RequestName::GuestAttach | RequestName::GuestSuggestions => (
            link.take_piece(),
            "A guest gets 60 pieces of files a minute. Try again shortly.",
        ),
        _ => (
            link.take_read(),
            "A guest gets 10 reads a minute. Try again shortly.",
        ),
    };
    if !within {
        return Err(ErrorObject::parallax(ErrorKind::GuestRateLimited, limit));
    }
    let thread: Option<RunId> = match method {
        RequestName::GuestSubscribe => request
            .params::<GuestSubscribeParams>()
            .ok()
            .map(|p| p.thread_id),
        RequestName::GuestHistory => request
            .params::<GuestHistoryParams>()
            .ok()
            .map(|p| p.thread_id),
        RequestName::GuestSuggest => request
            .params::<GuestSuggestParams>()
            .ok()
            .map(|p| p.thread_id),
        RequestName::GuestAttach => request
            .params::<GuestAttachParams>()
            .ok()
            .map(|p| p.thread_id),
        RequestName::GuestSuggestions => request
            .params::<GuestSuggestionsParams>()
            .ok()
            .map(|p| p.thread_id),
        // Ends one of the connection's own subscriptions, which name no thread.
        RequestName::EventsUnsubscribe => return Ok(()),
        _ => None,
    };
    if thread != Some(link.thread) {
        return Err(refusal(OUTSIDE));
    }
    Ok(())
}

/// The session plxd gives a guest's connection, which sends no `initialize` (0108).
pub(crate) fn session() -> Session {
    Session {
        protocol: PROTOCOL_VERSION,
        client: ClientInfo {
            name: "guest".to_owned(),
            version: String::new(),
            machine_id: None,
        },
        resync_notice: false,
        legacy: false,
    }
}

/// `guest/subscribe`: the thread's subscription, as `orchestration/subscribeThread` makes it,
/// with a snapshot built from scratch by [`snapshot`]. Its events go out as `guest/event`, which
/// the connection builds the same way.
pub(super) async fn subscribe(
    context: &Context,
    params: GuestSubscribeParams,
) -> Result<(GuestSubscribeResult, Cursor), ErrorObject> {
    let GuestSubscribeParams {
        thread_id,
        after_seq,
    } = params;
    let full = SubscribeThreadParams {
        chat: false,
        thread_id,
        after_seq,
    };
    let (result, cursor) = super::orchestration::subscribe_thread(context, full).await?;
    let snapshot = match result.snapshot {
        Some(full) => {
            let title = title(context, thread_id).await?;
            Some(snapshot(&full, title))
        }
        None => None,
    };
    let result = GuestSubscribeResult {
        subscription: result.subscription,
        snapshot,
    };
    Ok((result, cursor))
}

/// `guest/history`: the page `orchestration/threadHistory` reads, built from scratch.
pub(super) async fn history(
    context: &Context,
    params: GuestHistoryParams,
) -> Result<GuestHistoryResult, ErrorObject> {
    let GuestHistoryParams { thread_id, before } = params;
    let full = ThreadHistoryParams {
        known_compacted: None,
        thread_id,
        before,
        chat: false,
        outline: false,
    };
    let page = super::orchestration::thread_history(context, full).await?;
    Ok(GuestHistoryResult {
        entries: entries(&page.events, thread_id),
        more: page.more,
    })
}

/// What `full` shows a guest: the thread's id, title, status, and age, and its events as
/// [`guest::guest_entry`] builds them. Nothing else of it is read.
fn snapshot(full: &ThreadSnapshot, title: Option<String>) -> GuestSnapshot {
    let thread = full.thread.id;
    GuestSnapshot {
        seq: full.seq,
        thread: GuestThread {
            id: thread,
            title,
            status: full.thread.status,
            created_at: full.thread.created_at,
        },
        entries: entries(&full.events, thread),
        more: full.more,
    }
}

fn entries(events: &[LoggedEvent], thread: RunId) -> Vec<GuestEntry> {
    events
        .iter()
        .filter_map(|logged| guest::guest_entry(&logged.event, logged.seq, logged.time, thread))
        .collect()
}

/// Thread `thread`'s title, if it has one.
async fn title(context: &Context, thread: RunId) -> Result<Option<String>, ErrorObject> {
    let row = context
        .daemon
        .reader
        .run(&context.cancel, move |db| {
            db.get_thread(thread.into()).map_err(|e| store_error(&e))
        })
        .await?;
    Ok(match row {
        Some(row) => crate::threads::thread_entry(&row)?.title,
        None => None,
    })
}

/// `guest/create`.
pub(super) async fn create(
    context: &Context,
    params: GuestCreateParams,
) -> Result<GuestCreateResult, ErrorObject> {
    let GuestCreateParams {
        thread_id,
        can_suggest,
    } = params;
    guest::create(&context.daemon, thread_id, can_suggest).await
}

/// `guest/list`.
pub(super) fn list(context: &Context, _: GuestListParams) -> GuestListResult {
    GuestListResult {
        links: context.daemon.guests.list(),
    }
}

/// `guest/revoke`: Stop sharing. Ending a link that already ended changes nothing.
pub(super) fn revoke(context: &Context, params: &GuestRevokeParams) -> GuestListResult {
    guest::end(&context.daemon, &params.link, "its owner stopped sharing");
    list(context, GuestListParams {})
}

/// The link of the guest that calls, which [`admits`] checked.
fn own(context: &Context) -> Result<&Arc<Link>, ErrorObject> {
    let link = context.guest.as_ref();
    link.ok_or_else(|| refusal("Only a guest suggests a message."))
}

/// The live link `id`, for its owner.
fn live(context: &Context, id: &str) -> Result<Arc<Link>, ErrorObject> {
    let link = context.daemon.guests.get(id);
    link.ok_or_else(|| refusal("This guest link has ended."))
}

/// `guest/suggest`: only from a guest.
pub(super) fn suggest(
    context: &Context,
    params: GuestSuggestParams,
) -> Result<GuestSuggestResult, ErrorObject> {
    let suggestion = own(context)?.suggest(params.text, params.draft)?;
    Ok(GuestSuggestResult { suggestion })
}

/// `guest/attach`: only from a guest.
pub(super) fn attach(
    context: &Context,
    params: &GuestAttachParams,
) -> Result<GuestAttachResult, ErrorObject> {
    let link = own(context)?;
    let piece = images::decode(&params.data)
        .ok_or_else(|| ErrorObject::invalid_params("data is not standard base64 with padding"))?;
    let elsewhere = context.daemon.guests.held_elsewhere(&link.id);
    let draft = link.attach(params.draft, &params.name, params.offset, &piece, elsewhere)?;
    Ok(GuestAttachResult { draft })
}

/// `guest/suggestions`: only from a guest. A cancelled request ends its wait.
pub(super) async fn suggestions(
    context: &Context,
    params: GuestSuggestionsParams,
) -> Result<GuestSuggestionsResult, ErrorObject> {
    let link = own(context)?;
    tokio::select! {
        () = context.cancel.cancelled() => Err(ErrorObject::request_cancelled()),
        result = link.suggestions(params.after, &context.stopped_reading) => Ok(result),
    }
}

/// `guest/readFile`.
pub(super) fn read_file(
    context: &Context,
    params: &GuestReadFileParams,
) -> Result<GuestReadFileResult, ErrorObject> {
    live(context, &params.link)?.read_file(
        params.suggestion,
        params.file,
        params.offset.unwrap_or(0),
    )
}

/// `guest/send`: sends a guest's waiting message to its thread as the owner's own, with its files
/// saved to `uploads/`, the first time anything of it reaches the disk or an agent. One that can't
/// be sent waits again.
pub(super) async fn send(
    context: &Context,
    params: GuestSuggestionParams,
) -> Result<GuestListResult, ErrorObject> {
    let link = live(context, &params.link)?;
    let claimed = link.claim(params.suggestion, params.files.unwrap_or(0))?;
    context
        .detached(|daemon| async move {
            let id = claimed.id;
            let sent = deliver(daemon, link.thread, claimed).await;
            link.settle(id, sent.is_ok());
            sent
        })
        .await?;
    Ok(list(context, GuestListParams {}))
}

/// Saves `claimed`'s files, then sends it to `thread` with them listed after its text (0071).
async fn deliver(daemon: Arc<Daemon>, thread: RunId, claimed: Claimed) -> Result<(), ErrorObject> {
    let uploads = daemon.data_dir.uploads_dir();
    let Claimed {
        id,
        text,
        names,
        files,
    } = claimed;
    let (text, folders) = super::context::run_blocking(move || {
        let (paths, folders) = save(&uploads, &names, &files)?;
        Ok((guest::with_files(&text, &paths), folders))
    })
    .await?;
    let sent = agents::send(daemon, plain_message(thread, id, text, None)).await;
    if sent.is_err() && !folders.is_empty() {
        let _ = tokio::task::spawn_blocking(move || remove(&folders)).await;
    }
    sent.map(|_| ())
}

/// Writes each of `files` as `<uploads>/guest-<new id>/<its name>`, which `host/readUpload` serves as
/// it does the owner's own. The paths, and the folders made for them. The names are plxd's own
/// (`safe_name`), so none leaves its folder. If one can't be written, none stays.
fn save(
    uploads: &std::path::Path,
    names: &[String],
    files: &[Vec<u8>],
) -> Result<(Vec<String>, Vec<PathBuf>), ErrorObject> {
    let (mut paths, mut folders) = (Vec::new(), Vec::new());
    for (name, bytes) in names.iter().zip(files) {
        let folder = uploads.join(format!("{GUEST_UPLOAD}{}", Uuid::now_v7()));
        folders.push(folder.clone());
        let path = folder.join(name);
        if let Err(error) = fs::create_dir_all(&folder).and_then(|()| fs::write(&path, bytes)) {
            remove(&folders);
            return Err(ErrorObject::internal_error(format!(
                "could not save the file: {error}"
            )));
        }
        paths.push(path.to_string_lossy().into_owned());
    }
    Ok((paths, folders))
}

/// Removes folders [`save`] made.
fn remove(folders: &[PathBuf]) {
    for folder in folders {
        if let Err(error) = fs::remove_dir_all(folder) {
            tracing::warn!(%error, "could not remove a guest's unsent file");
        }
    }
}

/// `guest/dismiss`.
pub(super) fn dismiss(
    context: &Context,
    params: &GuestSuggestionParams,
) -> Result<GuestListResult, ErrorObject> {
    live(context, &params.link)?.dismiss(params.suggestion)?;
    Ok(list(context, GuestListParams {}))
}

#[cfg(test)]
mod tests {
    use parallax_protocol::RunId;

    use super::snapshot;
    use crate::server::remote::guest::fixtures::{self, SHOWN, private_in};

    #[test]
    fn a_guests_snapshot_has_its_threads_transcript_and_no_private_field() {
        let (thread, other) = (RunId::generate(), RunId::generate());
        let full = fixtures::snapshot(thread, other);
        let sent = serde_json::to_string(&snapshot(&full, Some("The title".to_owned()))).unwrap();
        assert_eq!(private_in(&sent, other), Vec::<String>::new(), "{sent}");
        for text in SHOWN.iter().chain(&["The title"]) {
            assert!(sent.contains(text), "{text} in {sent}");
        }
        // The full snapshot had every one of them.
        let full = serde_json::to_string(&full).unwrap();
        assert!(full.contains("/Users/s3cr3t-user") && full.contains("queued s3cr3t run"));
    }
}
