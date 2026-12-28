use std::path::Path;

use jiff::Timestamp;
use parallax_protocol::{
    AgentApprovalBy, AgentApprovalDecision, AgentOutputItem, AgentToolStatus, ApprovalId,
    ParallaxEvent, QueuedMessage, RunId, ScopeId, ThreadRun, ThreadRunStatus, TurnId,
};
use parallax_store::{Store, StoredEvent};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::store::StoreHandle;

fn open(dir: &Path) -> StoreHandle {
    StoreHandle::open(&dir.join("plxd.sqlite3"), 1000, usize::MAX, usize::MAX)
}

/// Stages `events` for one thread in one job, as the actor stages a batch.
async fn stage(store: &StoreHandle, project: ScopeId, events: Vec<ParallaxEvent>) {
    store
        .run(&CancellationToken::new(), move |db| {
            for event in events {
                db.stage(Timestamp::now(), Some(project), event);
            }
            Ok(())
        })
        .await
        .unwrap();
}

fn output(thread: RunId, items: Vec<AgentOutputItem>) -> ParallaxEvent {
    ParallaxEvent::AgentOutput {
        run_id: thread,
        items,
        compacted: None,
    }
}

fn started(turn_id: Option<TurnId>, text: &str) -> AgentOutputItem {
    AgentOutputItem::TurnStarted {
        turn_id,
        text: Some(text.to_owned()),
        wake: false,
        hidden: false,
        from: None,
        images: Vec::new(),
        threads: Vec::new(),
        computers: Vec::new(),
        remote_threads: Vec::new(),
        models: Vec::new(),
    }
}

/// A thread's first turn starting, whose text the thread has.
fn opened() -> AgentOutputItem {
    let mut start = started(None, "");
    if let AgentOutputItem::TurnStarted { text, .. } = &mut start {
        *text = None;
    }
    start
}

fn finished(turn_id: Option<TurnId>) -> AgentOutputItem {
    AgentOutputItem::TurnFinished {
        turn_id,
        result: None,
        cursor: None,
        session_id: None,
    }
}

fn tool_call(call_id: &str) -> AgentOutputItem {
    AgentOutputItem::ToolCall {
        call_id: call_id.to_owned(),
        name: "Read".to_owned(),
        input: serde_json::json!({}),
    }
}

fn tool_result(call_id: &str, status: AgentToolStatus) -> AgentOutputItem {
    AgentOutputItem::ToolResult {
        call_id: call_id.to_owned(),
        status,
        output: None,
        images: Vec::new(),
    }
}

fn approval(approval_id: ApprovalId, interactive: bool) -> AgentOutputItem {
    AgentOutputItem::ApprovalRequested {
        approval_id,
        tool_name: "Bash".to_owned(),
        input: serde_json::json!({"command": "ls"}),
        call_id: None,
        reason: None,
        blocked_path: None,
        subagent: None,
        always_allow: Vec::new(),
        interactive,
        expires_at: Timestamp::now(),
    }
}

fn resolved(approval_id: ApprovalId) -> AgentOutputItem {
    AgentOutputItem::ApprovalResolved {
        approval_id,
        decision: AgentApprovalDecision::Allowed,
        by: AgentApprovalBy::User,
        always: false,
        message: None,
        answers: None,
    }
}

async fn runs(store: &StoreHandle, thread: RunId) -> Vec<ThreadRun> {
    store
        .run(&CancellationToken::new(), move |db| {
            super::runs(db, thread.into())
        })
        .await
        .unwrap()
}

/// `(kind, status)` of each of run `run`'s nodes, in the order they were made.
async fn nodes(store: &StoreHandle, thread: RunId, run: TurnId) -> Vec<(String, String)> {
    store
        .run(&CancellationToken::new(), move |db| {
            Ok(db
                .run_nodes(thread.into(), run.into())
                .unwrap()
                .into_iter()
                .map(|node| (node.kind, node.status))
                .collect())
        })
        .await
        .unwrap()
}

async fn attempts(store: &StoreHandle, thread: RunId, run: TurnId) -> Vec<(u32, String, String)> {
    store
        .run(&CancellationToken::new(), move |db| {
            Ok(db.run_attempts(thread.into(), run.into()).unwrap())
        })
        .await
        .unwrap()
}

fn pairs(nodes: &[(&str, &str)]) -> Vec<(String, String)> {
    nodes
        .iter()
        .map(|(kind, status)| ((*kind).to_owned(), (*status).to_owned()))
        .collect()
}

/// A turn is a run with an attempt and a root node; its tool calls and permission requests are
/// nodes under it, a request waits as a runtime request and makes the run wait until it is
/// answered, and the turn's end completes the run and its root.
#[tokio::test]
async fn a_turn_becomes_a_run_with_its_tools_and_requests_as_nodes() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(dir.path());
    let (thread, project) = (RunId::generate(), ScopeId::generate());
    let approval_id = ApprovalId::generate();
    stage(
        &store,
        project,
        vec![output(
            thread,
            vec![
                started(None, "Fix the bug"),
                tool_call("1"),
                approval(approval_id, false),
            ],
        )],
    )
    .await;
    let run = runs(&store, thread).await.remove(0);
    assert_eq!(
        (run.status, run.ordinal, run.attempt, run.text.as_deref()),
        (
            ThreadRunStatus::Waiting,
            Some(1),
            Some(1),
            Some("Fix the bug")
        )
    );
    let pending = store
        .run(&CancellationToken::new(), move |db| {
            super::requests(db, Some(thread.into()))
        })
        .await
        .unwrap();
    assert_eq!(pending.len(), 1);
    assert!(
        matches!(&pending[0].event, ParallaxEvent::AgentOutput { items, .. }
        if matches!(items[..], [AgentOutputItem::ApprovalRequested { approval_id: id, .. }] if id == approval_id))
    );

    stage(
        &store,
        project,
        vec![output(
            thread,
            vec![
                resolved(approval_id),
                tool_result("1", AgentToolStatus::Ok),
                tool_call("2"),
                tool_result("2", AgentToolStatus::Error),
                finished(None),
            ],
        )],
    )
    .await;
    let run = runs(&store, thread).await.remove(0);
    assert_eq!(run.status, ThreadRunStatus::Completed);
    assert!(run.completed_at.is_some());
    assert_eq!(
        nodes(&store, thread, run.id).await,
        pairs(&[
            ("root_turn", "completed"),
            ("tool_call", "completed"),
            ("approval_request", "completed"),
            ("tool_call", "failed"),
        ])
    );
    assert_eq!(
        attempts(&store, thread, run.id).await,
        [(1, "initial".to_owned(), "completed".to_owned())]
    );
    let pending = store
        .run(&CancellationToken::new(), move |db| {
            super::requests(db, Some(thread.into()))
        })
        .await
        .unwrap();
    assert!(pending.is_empty());
}

/// A store from before the graph: the first event staged for a thread folds its stored events
/// first, compacted turns included, so its runs are numbered from the start, and tags each event
/// with its run.
#[tokio::test]
async fn a_thread_from_before_the_graph_is_imported_on_its_next_event() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("plxd.sqlite3");
    let (thread, project) = (RunId::generate(), ScopeId::generate());
    let second = TurnId::generate();
    {
        let store = Store::open(&path).unwrap();
        let old = [
            output(thread, vec![started(None, "Old"), tool_call("x")]),
            output(
                thread,
                vec![tool_result("x", AgentToolStatus::Ok), finished(None)],
            ),
            output(
                thread,
                vec![
                    started(Some(second), "Older follow-up"),
                    finished(Some(second)),
                ],
            ),
        ];
        for (seq, event) in (1..).zip(old) {
            store
                .append_event(&StoredEvent {
                    seq,
                    time: Timestamp::now(),
                    project_id: Some(project.into()),
                    thread_id: Some(thread.into()),
                    kind: "agent.output".to_owned(),
                    payload: serde_json::to_string(&event).unwrap(),
                    command_id: None,
                    run_id: None,
                })
                .unwrap();
        }
    }
    let store = open(dir.path());
    let third = TurnId::generate();
    stage(
        &store,
        project,
        vec![output(thread, vec![started(Some(third), "New")])],
    )
    .await;
    let summary: Vec<_> = runs(&store, thread)
        .await
        .into_iter()
        .map(|run| (run.ordinal, run.status, run.text))
        .collect();
    assert_eq!(
        summary,
        [
            (Some(1), ThreadRunStatus::Completed, Some("Old".to_owned())),
            (
                Some(2),
                ThreadRunStatus::Completed,
                Some("Older follow-up".to_owned())
            ),
            (Some(3), ThreadRunStatus::Running, Some("New".to_owned())),
        ]
    );
    let tagged: Vec<Option<String>> = rusqlite::Connection::open(&path)
        .unwrap()
        .prepare("SELECT run_id FROM events ORDER BY seq")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(tagged.len(), 4);
    assert!(tagged.iter().all(Option::is_some), "{tagged:?}");
    assert_eq!(tagged[2], Some(Uuid::from(second).to_string()));
    assert_eq!(tagged[3], Some(Uuid::from(third).to_string()));
}

/// Every message the user sent is a prompt, at the event its turn starts with. What plxd or
/// another thread sent, a turn the CLI started, what waits, and what a revert undid aren't.
#[tokio::test]
async fn prompts_are_the_messages_the_user_sent() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(dir.path());
    let (thread, project) = (RunId::generate(), ScopeId::generate());
    let [long, woken, sent, undone, last] = std::array::from_fn(|_| TurnId::generate());
    let mut turns = vec![vec![opened(), finished(None)]];
    turns.push(turns[0].clone());
    for (id, text) in [
        (long, "é".repeat(300).as_str()),
        (woken, "A check failed"),
        (sent, "From another thread"),
        (undone, "Undo this"),
        (last, "Last"),
    ] {
        let mut start = started(Some(id), text);
        if let AgentOutputItem::TurnStarted { wake, from, .. } = &mut start {
            *wake = id == woken;
            *from = (id == sent).then(RunId::generate);
        }
        turns.push(vec![start, finished(Some(id))]);
    }
    let mut events: Vec<_> = turns.into_iter().map(|turn| output(thread, turn)).collect();
    events.insert(
        6,
        ParallaxEvent::ThreadReverted {
            run_id: thread,
            ordinal: 5,
            turns: vec![undone],
            restore_files: false,
        },
    );
    events.push(ParallaxEvent::QueueUpdated {
        run_id: thread,
        messages: vec![QueuedMessage {
            id: TurnId::generate(),
            text: "Waiting".to_owned(),
            images: 0,
            threads: Vec::new(),
        }],
        held: false,
    });
    stage(&store, project, events).await;
    let prompts = store
        .run(&CancellationToken::new(), move |db| {
            super::prompts(db, thread.into(), "Fix the bug")
        })
        .await
        .unwrap();
    let shown: Vec<_> = prompts
        .iter()
        .map(|p| (p.seq, p.end, p.text.as_str()))
        .collect();
    assert_eq!(
        shown,
        [
            (0, Some(2), "Fix the bug"),
            (3, Some(4), "é".repeat(200).as_str()),
            (8, None, "Last")
        ]
    );
    let turns: Vec<_> = prompts.iter().map(|p| p.turn_id).collect();
    assert_eq!(turns, [None, Some(long), Some(last)]);
}

/// Thread `events`' prompts, opened with "Fix the bug", as where each starts and ends and its text.
async fn prompts_after(events: Vec<ParallaxEvent>) -> Vec<(u64, Option<u64>, String)> {
    let dir = tempfile::tempdir().unwrap();
    let store = open(dir.path());
    let ParallaxEvent::AgentOutput { run_id: thread, .. } = events[0] else {
        panic!("starts with output");
    };
    stage(&store, ScopeId::generate(), events).await;
    store
        .run(&CancellationToken::new(), move |db| {
            super::prompts(db, thread.into(), "Fix the bug")
        })
        .await
        .unwrap()
        .into_iter()
        .map(|p| (p.seq, p.end, p.text))
        .collect()
}

#[tokio::test]
async fn prompts_that_start_in_one_event_both_end_after_it() {
    let thread = RunId::generate();
    let [stopped, steered, last] = std::array::from_fn(|_| Some(TurnId::generate()));
    let shown = prompts_after(vec![
        output(thread, vec![opened(), finished(None)]),
        output(
            thread,
            vec![
                started(stopped, "Stop this"),
                started(steered, "Do this"),
                finished(stopped),
                finished(steered),
            ],
        ),
        output(thread, vec![started(last, "Last"), finished(last)]),
    ])
    .await;
    assert_eq!(
        shown,
        [
            (0, Some(2), "Fix the bug".to_owned()),
            (2, Some(3), "Stop this".to_owned()),
            (2, Some(3), "Do this".to_owned()),
            (3, None, "Last".to_owned()),
        ]
    );
}

#[tokio::test]
async fn the_opening_prompt_goes_with_a_revert_and_stays_after_a_failed_start() {
    let thread = RunId::generate();
    let [first, second] = std::array::from_fn(|_| TurnId::generate());
    // The thread failed to start, so the first turn is the next message's.
    let turns = vec![
        output(
            thread,
            vec![started(Some(first), "Again"), finished(Some(first))],
        ),
        ParallaxEvent::ThreadReverted {
            run_id: thread,
            ordinal: 0,
            turns: vec![first],
            restore_files: false,
        },
        output(
            thread,
            vec![started(Some(second), "Anew"), finished(Some(second))],
        ),
    ];
    assert_eq!(
        prompts_after(turns[..1].to_vec()).await,
        [
            (0, Some(1), "Fix the bug".to_owned()),
            (1, None, "Again".to_owned()),
        ]
    );
    assert_eq!(prompts_after(turns).await, [(3, None, "Anew".to_owned())]);
}
