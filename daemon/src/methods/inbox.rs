//! An orchestrator's inbox (PLX-401, decision 0043): `inbox/list` and `inbox/seen`, behind the
//! `inbox` capability, and [`add`], which every source of an item calls, with [`settle`] for an
//! item whose request was answered.

use std::collections::HashMap;
use std::sync::Arc;

use jiff::Timestamp;
use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    ErrorKind, InboxItem, InboxItemId, InboxKind, InboxListParams, InboxListResult,
    InboxSeenParams, InboxSeenResult, ParallaxEvent, RunId, ScopeId, WakeReason,
};
use parallax_store::Store;
use tokio_util::sync::CancellationToken;
use tracing::{info, warn};

use super::Context;
use crate::agents::wake;
use crate::server::Daemon;
use crate::store::Tx;
use crate::store::store_error;

/// `orchestrator`'s inbox, oldest first, with the event log's `seq` from before the read, to
/// subscribe after.
pub(crate) async fn list(
    context: &Context,
    params: InboxListParams,
) -> Result<InboxListResult, ErrorObject> {
    let (items, seq) = context
        .daemon
        .reader
        .snapshot(&context.cancel, move |store| {
            found(store, params.orchestrator)?;
            store
                .inbox(params.orchestrator.into())
                .map_err(|error| store_error(&error))?
                .into_iter()
                .map(item)
                .collect::<Result<_, _>>()
        })
        .await?;
    Ok(InboxListResult { items, seq })
}

/// Marks items of `orchestrator`'s inbox seen now, and returns them as they stand.
pub(crate) async fn seen(
    context: &Context,
    params: InboxSeenParams,
) -> Result<InboxSeenResult, ErrorObject> {
    context
        .daemon
        .store
        .run(&context.cancel, move |store| {
            found(store, params.orchestrator)?;
            let items = mark(store, params.orchestrator, &params.items)?;
            Ok(InboxSeenResult { items })
        })
        .await
}

/// Marks `ids` of `orchestrator`'s inbox seen, and stages `inbox.seen` for those that weren't, so
/// every client's list follows. Returns them all as they stand.
fn mark(
    store: &mut Tx,
    orchestrator: ScopeId,
    ids: &[InboxItemId],
) -> Result<Vec<InboxItem>, ErrorObject> {
    let now = Timestamp::now();
    let unseen: Vec<_> = store
        .inbox(orchestrator.into())
        .map_err(|error| store_error(&error))?
        .into_iter()
        .filter(|row| row.seen_at.is_none())
        .map(|row| row.id)
        .collect();
    let ids: Vec<_> = ids.iter().map(|&id| id.into()).collect();
    let items = store
        .mark_inbox_seen(orchestrator.into(), &ids, now)
        .map_err(|error| store_error(&error))?
        .into_iter()
        .map(item)
        .collect::<Result<Vec<_>, _>>()?;
    let marked: Vec<_> = items
        .iter()
        .filter(|item| unseen.contains(&item.id.into()))
        .cloned()
        .collect();
    if !marked.is_empty() {
        let event = ParallaxEvent::InboxSeen { items: marked };
        store.stage(now, Some(orchestrator), event);
    }
    Ok(items)
}

/// Marks `item` of `orchestrator`'s inbox seen, as what it waited for was answered. Never fails its
/// caller: a store error is logged.
pub(crate) async fn settle(daemon: &Arc<Daemon>, orchestrator: ScopeId, item: InboxItemId) {
    let settled = daemon
        .store
        .run(&CancellationToken::new(), move |store| {
            mark(store, orchestrator, &[item])
        })
        .await;
    if let Err(error) = settled {
        warn!(%orchestrator, %item, error = %error.message, "could not mark an inbox item seen");
    }
}

/// What a permission request's item says between the task and the tool.
const WAITING_FOR_PERMISSION: &str = ": waiting for permission to use ";

/// The text of the item for a permission request to use `tool`, from the child given `task`.
pub(crate) fn request_text(task: &str, tool: &str) -> String {
    format!("{task}{WAITING_FOR_PERMISSION}{tool}")
}

/// Marks every item for a permission request seen, whichever run asked and however it ended. For
/// startup, when no request waits any more.
pub(crate) fn settle_requests(store: &mut Tx) -> Result<(), ErrorObject> {
    let mut requests: HashMap<_, Vec<_>> = HashMap::new();
    for row in store.unseen_inbox().map_err(|error| store_error(&error))? {
        if row.kind != kind_name(InboxKind::NeedsYou) {
            continue;
        }
        let run = store
            .get_run(row.run_id)
            .map_err(|error| store_error(&error))?;
        // By how its text starts, since a question's may say the same words further on.
        let asked = run.is_some_and(|run| {
            let task = wake::task(&run.fields.prompt);
            row.text.starts_with(&request_text(&task, ""))
        });
        if asked {
            let orchestrator = row.orchestrator_id;
            requests
                .entry(orchestrator)
                .or_default()
                .push(item(row)?.id);
        }
    }
    for (orchestrator, items) in requests {
        let orchestrator = ScopeId::try_from(orchestrator).map_err(|_| {
            ErrorObject::internal_error(format!("orchestrator {orchestrator} has an invalid id"))
        })?;
        mark(store, orchestrator, &items)?;
    }
    Ok(())
}

/// Adds an item about `run` to `orchestrator`'s inbox and stages `inbox.added` in the row's
/// transaction (0052), so a subscriber after `inbox/list`'s `seq` never misses it. Never fails
/// its caller: a store error is logged, and there is no item to return.
pub(crate) async fn add(
    daemon: &Arc<Daemon>,
    orchestrator: ScopeId,
    run: RunId,
    kind: InboxKind,
    text: String,
) -> Option<InboxItemId> {
    let added = daemon
        .store
        .run(&CancellationToken::new(), move |store| {
            record(store, orchestrator, run, kind, text)
        })
        .await;
    added
        .inspect_err(|error| {
            warn!(%orchestrator, %run, error = %error.message, "could not add an inbox item");
        })
        .ok()
}

/// [`add`]'s work, for a caller already in a store job.
pub(crate) fn record(
    store: &mut Tx,
    orchestrator: ScopeId,
    run: RunId,
    kind: InboxKind,
    text: String,
) -> Result<InboxItemId, ErrorObject> {
    let row = parallax_store::InboxItem {
        id: InboxItemId::generate().into(),
        orchestrator_id: orchestrator.into(),
        run_id: run.into(),
        kind: kind_name(kind),
        text,
        created_at: Timestamp::now(),
        seen_at: None,
    };
    store
        .add_inbox_item(&row)
        .map_err(|error| store_error(&error))?;
    let item = item(row)?;
    let id = item.id;
    let seq = store.stage(
        item.created_at,
        Some(orchestrator),
        ParallaxEvent::InboxAdded { item },
    );
    info!(%orchestrator, %run, seq, "added an inbox item");
    // A child's end, or something that waits on the user, wakes the orchestrator thread (0093).
    let reason = match kind {
        InboxKind::Done | InboxKind::Failed => Some(WakeReason::ChildFinished { child: run }),
        InboxKind::NeedsYou => Some(WakeReason::NeedsYou { run }),
        InboxKind::Decided | InboxKind::Learned | InboxKind::Unknown => None,
    };
    if let Some(reason) = reason {
        crate::threads::wake_orchestrator(store, orchestrator.into(), &reason)?;
    }
    Ok(id)
}

/// Every orchestrator's unseen items, oldest first, for the shell's snapshot.
pub(super) fn unread(store: &Store) -> Result<Vec<InboxItem>, ErrorObject> {
    store
        .unseen_inbox()
        .map_err(|error| store_error(&error))?
        .into_iter()
        .map(item)
        .collect()
}

/// `orchestratorNotFound` unless `orchestrator` exists.
fn found(store: &Store, orchestrator: ScopeId) -> Result<(), ErrorObject> {
    match store.get_orchestrator(orchestrator.into()) {
        Ok(Some(_)) => Ok(()),
        Ok(None) => Err(ErrorObject::parallax(
            ErrorKind::OrchestratorNotFound,
            format!("no orchestrator has id {orchestrator}"),
        )),
        Err(error) => Err(store_error(&error)),
    }
}

fn item(row: parallax_store::InboxItem) -> Result<InboxItem, ErrorObject> {
    let invalid =
        |_| ErrorObject::internal_error(format!("inbox item {} has an invalid id", row.id));
    Ok(InboxItem {
        id: InboxItemId::try_from(row.id).map_err(invalid)?,
        run: RunId::try_from(row.run_id).map_err(invalid)?,
        kind: serde_json::from_value(row.kind.into()).unwrap_or(InboxKind::Unknown),
        text: row.text,
        created_at: row.created_at,
        seen_at: row.seen_at,
    })
}

/// `kind`'s name on the wire, which the store keeps.
fn kind_name(kind: InboxKind) -> String {
    serde_json::to_value(kind)
        .ok()
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_default()
}
