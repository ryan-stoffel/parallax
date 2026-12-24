//! An orchestrator's inbox end to end (PLX-401, decision 0043): each source adds its item and
//! appends `inbox.added`, `inbox/list` and `inbox/seen` read and mark them, and `inbox.seen` follows
//! each one marked.

use std::sync::{Arc, Mutex};

use parallax_protocol::methods::{
    AgentApprove, AgentStart, InboxList, InboxSeen, OrchestrationSubscribeShell, OrchestratorList,
    OrchestratorStart,
};
use parallax_protocol::{
    AgentApprovalAnswer, AgentStartParams, AgentStatus, ErrorKind, InboxItem, InboxItemId,
    InboxKind, InboxListParams, InboxSeenParams, OrchestratorListParams, OrchestratorThreadId,
    ParallaxEvent, ScopeId, SubscribeShellParams,
};
use parallax_store::WakeState;
use plxd::backend::fake::Step;
use plxd::paths::DataDir;

use crate::agents::{Conn, Host, end_turn, fake, init, start_params, subscribe, until, updated_to};
use crate::approvals::{answer, asking, bash, requested};
use crate::orchestrator::{nth_launch, orchestrator_launches, roles, spawn};
use crate::support::{kind, temp_dir};

/// A run `orchestrator`'s orchestrator started, as its `spawn_agent` tool starts one.
fn child(orchestrator: ScopeId, task: &str) -> AgentStartParams {
    AgentStartParams {
        orchestrator_thread: Some(OrchestratorThreadId::generate()),
        ..start_params(orchestrator, task)
    }
}

/// The next `inbox.added`, checked to be on `orchestrator`'s events.
pub(crate) async fn added(client: &mut Conn, orchestrator: ScopeId) -> InboxItem {
    let events = until(client, |event| {
        matches!(event.event, ParallaxEvent::InboxAdded { .. })
    })
    .await;
    let event = events.last().unwrap();
    assert_eq!(event.project, Some(orchestrator));
    let ParallaxEvent::InboxAdded { item } = &event.event else {
        unreachable!();
    };
    item.clone()
}

/// The next `inbox.seen`'s items, checked to be on `orchestrator`'s events.
async fn marked(client: &mut Conn, orchestrator: ScopeId) -> Vec<InboxItem> {
    let events = until(client, |event| {
        matches!(event.event, ParallaxEvent::InboxSeen { .. })
    })
    .await;
    let event = events.last().unwrap();
    assert_eq!(event.project, Some(orchestrator));
    let ParallaxEvent::InboxSeen { items } = &event.event else {
        unreachable!();
    };
    items.clone()
}

async fn list(client: &mut Conn, orchestrator: ScopeId) -> Vec<InboxItem> {
    client
        .call::<InboxList>(InboxListParams { orchestrator })
        .await
        .unwrap()
        .items
}

/// The unseen items a shell subscription's snapshot starts from (0113).
async fn unread(client: &mut Conn) -> Option<Vec<InboxItem>> {
    client
        .call::<OrchestrationSubscribeShell>(SubscribeShellParams { after_seq: None })
        .await
        .unwrap()
        .snapshot
        .unwrap()
        .unread
}

/// A child that finishes adds `done` with its diff stats, and `inbox/seen` marks the item once.
#[tokio::test]
async fn a_child_finishing_adds_done_with_its_diff_stats_and_seen_marks_it() {
    let host = Host::start(
        temp_dir(),
        fake(vec![
            init("session-1"),
            Step::WriteFile {
                path: "README.md".to_owned(),
                content: "# App\n".to_owned(),
            },
            end_turn("Done."),
        ]),
    );
    let (mut client, orchestrator) = host.orchestrator_client().await;
    assert_eq!(
        unread(&mut client).await,
        Some(Vec::new()),
        "a known zero, not an unknown count"
    );

    let run = client
        .call::<AgentStart>(child(
            orchestrator.id,
            "Rewrite the README.\nKeep it short.",
        ))
        .await
        .unwrap()
        .run
        .id;
    let item = added(&mut client, orchestrator.id).await;
    assert_eq!(item.kind, InboxKind::Done);
    assert_eq!(item.run, run);
    assert_eq!(item.text, "Rewrite the README.: done, 1 files (+1 -1)");
    assert_eq!(item.seen_at, None);
    assert_eq!(
        list(&mut client, orchestrator.id).await,
        std::slice::from_ref(&item)
    );
    assert_eq!(unread(&mut client).await, Some(vec![item.clone()]));

    let seen = client
        .call::<InboxSeen>(InboxSeenParams {
            orchestrator: orchestrator.id,
            items: vec![item.id],
        })
        .await
        .unwrap()
        .items;
    let seen_at = seen[0].seen_at.expect("marked seen");
    assert_eq!(marked(&mut client, orchestrator.id).await, seen);
    let again = client
        .call::<InboxSeen>(InboxSeenParams {
            orchestrator: orchestrator.id,
            items: vec![item.id],
        })
        .await
        .unwrap()
        .items;
    assert_eq!(again[0].seen_at, Some(seen_at), "the first time is kept");
    assert_eq!(list(&mut client, orchestrator.id).await, seen);
    assert_eq!(unread(&mut client).await, Some(Vec::new()));

    let unknown = client
        .call::<InboxList>(InboxListParams {
            orchestrator: ScopeId::generate(),
        })
        .await
        .unwrap_err();
    assert_eq!(kind(&unknown), ErrorKind::OrchestratorNotFound);
    host.server.stop().await;
}

/// A child's permission request asks the user only until it's answered: its item is then seen, with
/// no client marking it, and the item that says it finished stays unread (PLX-1765).
#[tokio::test]
async fn answering_a_childs_permission_request_marks_its_item_seen() {
    let host = Host::start(temp_dir(), fake(asking(bash())));
    let (mut client, orchestrator) = host.orchestrator_client().await;
    let params = AgentStartParams {
        approvals: true,
        ..child(orchestrator.id, "Run the tests")
    };
    let run_id = params.run_id;
    client.call::<AgentStart>(params).await.unwrap();
    // The request is logged before its item, so no client reads the item as already answered.
    let events = until(&mut client, |event| !requested(event).is_empty()).await;
    assert!(
        !events
            .iter()
            .any(|event| matches!(event.event, ParallaxEvent::InboxAdded { .. }))
    );
    let approval_id = events.iter().flat_map(requested).next().unwrap();
    let asked = added(&mut client, orchestrator.id).await;
    assert_eq!(asked.kind, InboxKind::NeedsYou);
    assert_eq!(asked.seen_at, None);

    client
        .call::<AgentApprove>(answer(run_id, approval_id, AgentApprovalAnswer::Allow))
        .await
        .unwrap();
    let seen = marked(&mut client, orchestrator.id).await;
    let ids: Vec<_> = seen.iter().map(|item| item.id).collect();
    assert_eq!(ids, [asked.id]);
    assert!(seen[0].seen_at.is_some());
    let done = added(&mut client, orchestrator.id).await;
    assert_eq!(done.kind, InboxKind::Done);
    assert_eq!(done.seen_at, None);
    assert_eq!(
        list(&mut client, orchestrator.id).await,
        [seen[0].clone(), done]
    );
    host.server.stop().await;
}

/// No permission request outlives plxd, so after a crash each one's item is seen, whether its run
/// was going or had ended its turn, as with a background subagent's. Other news stays unread, a
/// question that says the same words included (PLX-1765).
#[tokio::test]
async fn a_crash_while_a_permission_request_waits_marks_its_item_seen() {
    let host = Host::start(temp_dir(), fake(asking(bash())));
    let (mut client, orchestrator) = host.orchestrator_client().await;
    let params = AgentStartParams {
        approvals: true,
        ..child(orchestrator.id, "Run the tests")
    };
    client.call::<AgentStart>(params).await.unwrap();
    let asked = added(&mut client, orchestrator.id).await;
    drop(client);
    let Host {
        mut dir,
        mut server,
    } = host;
    for status in ["running", "completed"] {
        server.stop().await;
        // What a crash leaves: the run as it was, its item unread, and nothing said of its end.
        let db =
            rusqlite::Connection::open(DataDir::new(dir.path()).unwrap().store_file()).unwrap();
        db.execute("UPDATE runs SET status = ?1", [status]).unwrap();
        db.execute("DELETE FROM inbox WHERE id != ?1", [asked.id.to_string()])
            .unwrap();
        db.execute("UPDATE inbox SET seen_at = NULL", []).unwrap();
        for (kind, text) in [
            ("learned", "Memory: a fact"),
            (
                "needsYou",
                "Run the tests asks: waiting for permission to use Bash, or not?",
            ),
        ] {
            db.execute(
                "INSERT INTO inbox (id, orchestrator_id, run_id, kind, text, created_at)
                 SELECT ?1, orchestrator_id, run_id, ?2, ?3, created_at FROM inbox WHERE id = ?4",
                [
                    &InboxItemId::generate().to_string(),
                    kind,
                    text,
                    &asked.id.to_string(),
                ],
            )
            .unwrap();
        }
        drop(db);

        let host = Host::start(dir, fake(vec![]));
        let mut client = host.client().await;
        let items = list(&mut client, orchestrator.id).await;
        let seen: Vec<_> = items
            .iter()
            .filter(|item| item.seen_at.is_some())
            .map(|item| item.id)
            .collect();
        assert_eq!(items.len(), 3, "{status}");
        assert_eq!(seen, [asked.id], "{status}");
        drop(client);
        Host { dir, server } = host;
    }
    server.stop().await;
}

/// 0043: an orchestrator takes 100 wake-up turns in a row with no message from the user. The next
/// one pauses its wake-ups instead, and that adds `needsYou` about the orchestrator.
#[tokio::test]
async fn the_wake_up_after_the_hundredth_in_a_row_pauses_and_adds_needs_you() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let done = || vec![init("worker-1"), end_turn("Done.")];
    let turn = |result: &str| vec![init("orchestrator-1"), end_turn(result)];
    let host = Host::start(temp_dir(), roles(done(), vec![turn("Planned.")], &seen));
    let (mut client, orchestrator) = host.orchestrator_client().await;
    let orchestrator_run = client
        .call::<OrchestratorStart>(crate::orchestrator::start_params(orchestrator.id, "Plan."))
        .await
        .unwrap()
        .run;
    until(&mut client, updated_to(AgentStatus::Completed)).await;
    host.server.stop().await;
    let store =
        parallax_store::Store::open(DataDir::new(host.dir.path()).unwrap().store_file()).unwrap();
    let state = WakeState {
        in_a_row: 99,
        paused: false,
        ..store.wake_state(orchestrator_run.id.into()).unwrap()
    };
    store
        .set_wake_state(orchestrator_run.id.into(), state)
        .unwrap();
    drop(store);

    let backends = roles(done(), vec![turn("Reviewed.")], &seen);
    let host = Host::start(host.dir, backends);
    let mut client = host.client().await;
    let seq = client
        .call::<OrchestratorList>(OrchestratorListParams {})
        .await
        .unwrap()
        .seq;
    subscribe(&mut client, orchestrator.id, seq).await;
    spawn(&mut client, &orchestrator_run, "Add a README.").await;
    nth_launch(&seen, 1).await;
    until(&mut client, |event| {
        matches!(&event.event, ParallaxEvent::AgentUpdated { run_id, state }
            if *run_id == orchestrator_run.id && state.status == AgentStatus::Completed)
    })
    .await;

    spawn(&mut client, &orchestrator_run, "Add a license.").await;
    let paused = loop {
        let item = added(&mut client, orchestrator.id).await;
        if item.kind == InboxKind::NeedsYou {
            break item;
        }
    };
    assert_eq!(paused.run, orchestrator_run.id);
    assert!(
        paused.text.starts_with("Wake-ups paused."),
        "{}",
        paused.text
    );
    assert_eq!(
        orchestrator_launches(&seen).len(),
        2,
        "the hundredth woke it"
    );
    host.server.stop().await;
    let store =
        parallax_store::Store::open(DataDir::new(host.dir.path()).unwrap().store_file()).unwrap();
    let state = store.wake_state(orchestrator_run.id.into()).unwrap();
    assert_eq!((state.in_a_row, state.paused), (100, true));
}
