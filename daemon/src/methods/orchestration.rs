//! `orchestration/*` (0059 phase 2, PLX-644), behind the `orchestration` capability: commands
//! through [`crate::dispatcher::dispatch_command`], and the shell and thread subscriptions,
//! which answer with a snapshot at a `seq` and then send the events after it on the connection's
//! cursors, as `events/subscribe` does, or replay a short gap instead.

use std::collections::BTreeMap;
use std::sync::Arc;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    AgentOutputItem, DispatchResult, LoggedEvent, MAX_REPLAY_BYTES, MAX_REPLAY_EVENTS,
    OrchestrationCommand, ParallaxEvent, RunId, RunWaiting, ScopeId, ShellSnapshot,
    SubscribeShellParams, SubscribeShellResult, SubscribeThreadParams, SubscribeThreadResult,
    SubscriptionId, ThreadHistoryParams, ThreadHistoryResult, ThreadPromptsParams,
    ThreadPromptsResult, ThreadSnapshot,
};
use parallax_store::Store;

use super::agent::{MAX_EVENTS_PAGE_BYTES, logged};
use super::{Context, Cursor};
use crate::agents::{self, orchestrator};
use crate::event_log::entry;
use crate::store::{self, store_error};
use crate::{graph, threads};

/// The most events a snapshot or history page carries, as `agent/events`' default page.
pub(super) const PAGE_EVENTS: usize = 500;

/// About the most event bytes a thread's snapshot carries. Opening a thread waits on it, and over
/// a slow link, such as Connect through Tailscale's relay, a 4 MiB page takes seconds; older
/// events follow as `orchestration/threadHistory` pages (PLX-1001).
pub(super) const SNAPSHOT_PAGE_BYTES: usize = 128 * 1024;

/// Chat opens with a smaller page. Keep enough replies to avoid an immediate history request
/// when most of the bytes are queue edits or tools that collapse into one row (PLX-1932).
const CHAT_OPEN_BYTES: usize = 48 * 1024;
const MIN_CHAT_REPLIES: usize = 10;

pub(super) async fn dispatch(
    context: &Context,
    command: OrchestrationCommand,
) -> Result<DispatchResult, ErrorObject> {
    crate::dispatcher::dispatch_command(&context.daemon, context.command_id, command).await
}

/// `orchestration/subscribeShell`: every project's and the host's events, cut down as
/// `events/subscribe`'s `shell` filter cuts them (PLX-454).
pub(super) async fn subscribe_shell(
    context: &Context,
    params: SubscribeShellParams,
) -> Result<(SubscribeShellResult, Cursor), ErrorObject> {
    let mut cursor = Cursor {
        subscription: SubscriptionId::generate(),
        project: None,
        all: true,
        after: 0,
        run: None,
        shell: true,
        legacy: false,
    };
    if let Some(after) = params.after_seq
        && replays(context, after, &cursor)
    {
        cursor.after = after;
        let result = SubscribeShellResult {
            subscription: cursor.subscription,
            snapshot: None,
        };
        return Ok((result, cursor));
    }
    let ((projects, repos, threads, runs, requests, watches, groups), seq) =
        at_seq(context, |db, _| {
            let error = |error| store_error(&error);
            let projects = db
                .list_orchestrators()
                .map_err(error)?
                .into_iter()
                .map(|row| {
                    let orchestrator = orchestrator::orchestrator_of(db, row.id)?;
                    store::orchestrator(row, orchestrator)
                })
                .collect::<Result<Vec<_>, _>>()?;
            let repos = db
                .list_repos()
                .map_err(error)?
                .into_iter()
                .map(threads::repo_entry)
                .collect::<Result<Vec<_>, _>>()?;
            let threads = db
                .list_threads()
                .map_err(error)?
                .iter()
                .map(threads::thread_entry)
                .collect::<Result<Vec<_>, _>>()?;
            let runs = db
                .list_runs_with_worktrees(None)
                .map_err(error)?
                .iter()
                .map(|(row, worktree)| agents::snapshot(row, worktree.as_ref()))
                .collect::<Result<Vec<_>, _>>()?;
            let requests = graph::requests(db, None)?;
            let watches = db.pr_watches().map_err(error)?;
            let groups = crate::thread_groups::groups(db)?;
            Ok((projects, repos, threads, runs, requests, watches, groups))
        })
        .await?;
    cursor.after = seq;
    let mut waiting: BTreeMap<RunId, RunWaiting> = agents::backgrounds(&context.daemon)
        .into_iter()
        .map(|(run_id, background)| {
            let run = RunWaiting {
                run_id,
                background,
                watching: Vec::new(),
            };
            (run_id, run)
        })
        .collect();
    for (run, url, _) in watches {
        let run_id = RunId::try_from(run)
            .map_err(|_| ErrorObject::internal_error("a stored run id is not a UUIDv7"))?;
        waiting
            .entry(run_id)
            .or_insert_with(|| RunWaiting {
                run_id,
                background: Vec::new(),
                watching: Vec::new(),
            })
            .watching
            .push(url);
    }
    let result = SubscribeShellResult {
        subscription: cursor.subscription,
        snapshot: Some(ShellSnapshot {
            seq,
            orchestrators: projects,
            repos,
            threads,
            runs,
            requests,
            waiting: waiting.into_values().collect(),
            groups,
        }),
    };
    Ok((result, cursor))
}

/// `orchestration/subscribeThread`: one thread's events, as `events/subscribe`'s `run` filter
/// keeps them (PLX-454).
pub(super) async fn subscribe_thread(
    context: &Context,
    params: SubscribeThreadParams,
) -> Result<(SubscribeThreadResult, Cursor), ErrorObject> {
    let SubscribeThreadParams {
        thread_id,
        after_seq,
        chat,
    } = params;
    let daemon = &context.daemon;
    let project = daemon
        .reader
        .run(&context.cancel, move |db| {
            let row = db
                .get_run(thread_id.into())
                .map_err(|error| store_error(&error))?
                .ok_or_else(|| agents::run_not_found(thread_id))?;
            ScopeId::try_from(row.fields.project_id)
                .map_err(|_| ErrorObject::internal_error("a stored project id is not a UUIDv7"))
        })
        .await?;
    let mut cursor = Cursor {
        subscription: SubscriptionId::generate(),
        project: Some(project),
        all: false,
        after: 0,
        run: Some(thread_id),
        shell: false,
        legacy: false,
    };
    if let Some(after) = after_seq
        && replays(context, after, &cursor)
    {
        cursor.after = after;
        let result = SubscribeThreadResult {
            subscription: cursor.subscription,
            snapshot: None,
        };
        return Ok((result, cursor));
    }
    // A thread from before the graph gets its runs now, ahead of the background import.
    daemon
        .store
        .run(&context.cancel, move |db| {
            db.import_thread(thread_id.into())
        })
        .await?;
    let ((thread, runs, requests, watching, (events, more)), seq) =
        at_seq(context, move |db, seq| {
            let error = |error| store_error(&error);
            let row = db
                .get_run(thread_id.into())
                .map_err(error)?
                .ok_or_else(|| agents::run_not_found(thread_id))?;
            let worktree = db.get_worktree(row.id).map_err(error)?;
            let thread = agents::snapshot(&row, worktree.as_ref())?;
            let runs = graph::listed_runs(db, thread_id.into(), chat)?;
            let requests = graph::requests(db, Some(thread_id.into()))?;
            let watching = crate::pr_watch::urls(db, thread_id.into())?;
            let page = snapshot_events(db, thread_id, seq, chat, &requests)?;
            Ok((thread, runs, requests, watching, page))
        })
        .await?;
    cursor.after = seq;
    let background = agents::background(daemon, thread_id);
    let result = SubscribeThreadResult {
        subscription: cursor.subscription,
        snapshot: Some(ThreadSnapshot {
            seq,
            thread,
            runs,
            events,
            more,
            requests,
            background,
            watching,
        }),
    };
    Ok((result, cursor))
}

/// Keep a contiguous suffix so history can resume before its oldest event. The approval
/// controls read the transcript itself, so keep any pending requests in the original window.
fn snapshot_events(
    db: &Store,
    thread: RunId,
    seq: u64,
    chat: bool,
    requests: &[LoggedEvent],
) -> Result<(Vec<LoggedEvent>, bool), ErrorObject> {
    let (stored, mut more) = db
        .run_events_before(
            thread.into(),
            seq + 1,
            PAGE_EVENTS,
            SNAPSHOT_PAGE_BYTES,
            None,
        )
        .map_err(|error| store_error(&error))?;
    let mut events = Vec::with_capacity(stored.len());
    let mut bytes = 0;
    let mut replies = 0;
    let mut counted_result = None;
    for row in stored {
        bytes += row.payload.len();
        if chat
            && bytes > CHAT_OPEN_BYTES
            && replies >= MIN_CHAT_REPLIES
            && requests.iter().all(|request| request.seq > row.seq)
        {
            more = true;
            break;
        }
        let event = logged(&entry(row, true));
        if chat
            && replies < MIN_CHAT_REPLIES
            && let ParallaxEvent::AgentOutput { items, .. } = &event.event
        {
            // Newest first: a streamed reply may have only a final result. If it repeats
            // a whole message in this or an earlier batch, count the reply just once.
            let mut reply = false;
            for item in items.iter().rev() {
                match item {
                    AgentOutputItem::TurnFinished { result, .. } => {
                        counted_result = result
                            .as_deref()
                            .map(str::trim)
                            .filter(|text| !text.is_empty())
                            .map(str::to_owned);
                        reply |= counted_result.is_some();
                    }
                    AgentOutputItem::Text { text, .. } => {
                        reply |= counted_result.take().as_deref() != Some(text.trim());
                    }
                    AgentOutputItem::TurnStarted { .. } => counted_result = None,
                    _ => {}
                }
            }
            replies += usize::from(reply);
        }
        events.push(event);
    }
    events.reverse();
    Ok((events, more))
}

/// `orchestration/threadHistory`: the page of a thread's events before `before` (PLX-490's
/// paging).
pub(super) async fn thread_history(
    context: &Context,
    params: ThreadHistoryParams,
) -> Result<ThreadHistoryResult, ErrorObject> {
    if params.outline {
        return super::outline::history(context, params).await;
    }
    let (events, more) = page(context, params).await?;
    Ok(ThreadHistoryResult {
        events,
        more,
        before: None,
        cut: Vec::new(),
    })
}

/// `orchestration/threadPrompts`.
pub(super) async fn thread_prompts(
    context: &Context,
    params: ThreadPromptsParams,
) -> Result<ThreadPromptsResult, ErrorObject> {
    let thread = params.thread_id;
    let prompts = context
        .daemon
        .reader
        .run(&context.cancel, move |db| {
            let row = db
                .get_run(thread.into())
                .map_err(|error| store_error(&error))?
                .ok_or_else(|| agents::run_not_found(thread))?;
            graph::prompts(db, thread.into(), &row.fields.prompt)
        })
        .await?;
    Ok(ThreadPromptsResult { prompts })
}

/// Thread `thread`'s newest events before `before`, oldest first, within a page's limits, and
/// whether older ones remain. Reads through the log's own connection, as `agent/events` does.
async fn page(
    context: &Context,
    params: ThreadHistoryParams,
) -> Result<(Vec<LoggedEvent>, bool), ErrorObject> {
    let log = Arc::clone(&context.daemon.log);
    let (max_bytes, known_compacted) = if params.chat {
        (SNAPSHOT_PAGE_BYTES, params.known_compacted)
    } else {
        (MAX_EVENTS_PAGE_BYTES, None)
    };
    let (entries, more) = tokio::task::spawn_blocking(move || {
        log.run_events_before(
            params.thread_id,
            params.before,
            PAGE_EVENTS,
            max_bytes,
            known_compacted,
        )
    })
    .await
    .map_err(ErrorObject::internal_error)?
    .map_err(|error| store_error(&error))?;
    Ok((
        entries.iter().rev().map(|entry| logged(entry)).collect(),
        more,
    ))
}

/// Runs `read` in one read transaction on the reader, with the `seq` of the newest event it
/// sees, so what it reads stands at exactly that `seq`. Then waits for the event log to publish
/// up to that `seq`, which follows its commit at once, so a cursor can start after it.
async fn at_seq<T: Send + 'static>(
    context: &Context,
    read: impl FnOnce(&Store, u64) -> Result<T, ErrorObject> + Send + 'static,
) -> Result<(T, u64), ErrorObject> {
    let (value, seq) = context
        .daemon
        .reader
        .run(&context.cancel, move |db| {
            db.begin_read().map_err(|error| store_error(&error))?;
            let read = db
                .event_head()
                .map_err(|error| store_error(&error))
                .and_then(|seq| Ok((read(db, seq)?, seq)));
            let _ = db.rollback();
            read
        })
        .await?;
    let mut head = context.daemon.log.watch();
    while *head.borrow_and_update() < seq {
        if head.changed().await.is_err() {
            break;
        }
    }
    Ok((value, seq))
}

/// Whether a resume after `after` replays the gap: it is still in the window, and small enough
/// for `cursor` (0059).
fn replays(context: &Context, after: u64, cursor: &Cursor) -> bool {
    context.daemon.log.fits(
        after,
        |entry| cursor.keeps(entry),
        MAX_REPLAY_EVENTS,
        MAX_REPLAY_BYTES,
    )
}
