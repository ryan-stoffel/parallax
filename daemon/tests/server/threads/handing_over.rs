//! Threads and orchestrators changing hands (0114): `orchestrator/adopt`, `orchestrator/release`, and
//! `orchestrator/fork`, and going back in an orchestrator's chat.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use parallax_protocol::methods::{
    AgentEvents, AgentSend, OrchestrationDispatch, OrchestrationSubscribeThread,
    OrchestrationThreadRuns, OrchestratorAdopt, OrchestratorCreate, OrchestratorDelete,
    OrchestratorFork, OrchestratorRelease, OrchestratorStart, ThreadStart,
};
use parallax_protocol::{
    AccountChoice, AgentEventsParams, AgentOutputItem, AgentPermission, AgentRun, AgentStatus,
    OrchestrationCommand, OrchestratorAdoptParams, OrchestratorCreateParams,
    OrchestratorDeleteParams, OrchestratorForkParams, OrchestratorPermission,
    OrchestratorReleaseParams, OrchestratorStartParams, ParallaxEvent, RunId, ScopeId,
    SubscribeThreadParams, SubscribeThreadResult, ThreadRunStatus, ThreadRunsParams,
};
use plxd::backend::fake::Step;
use plxd::backend::{Event, RunRequest, ToolStatus};
use tokio::time::Instant;

use super::{Host, message, real_repo, start_params};
use crate::agents::{Conn, end_turn, init, until};
use crate::orchestrator::{nth_launch, orchestrator_launches, roles_mapping};
use crate::support::PATIENCE;

const MODES: &[AgentPermission] = &[AgentPermission::Auto, AgentPermission::Bypass];

/// Workers finish each turn at once, and each orchestrator launch says `said` through its tool.
fn host(seen: &Arc<Mutex<Vec<RunRequest>>>, said: &[&str]) -> Host {
    let orchestrator = said
        .iter()
        .enumerate()
        .map(|(n, text)| {
            vec![
                init(&format!("orchestrator-{n}")),
                Step::Emit(Event::ToolCall {
                    call_id: format!("call-{n}"),
                    name: "mcp__plxd__message_user".to_owned(),
                    input: serde_json::json!({ "text": text }),
                }),
                Step::Emit(Event::ToolResult {
                    call_id: format!("call-{n}"),
                    status: ToolStatus::Ok,
                    output: Some("Sent.".to_owned()),
                    images: Vec::new(),
                }),
                end_turn(""),
            ]
        })
        .collect();
    Host::start(roles_mapping(
        vec![init("worker-1"), end_turn("Fixed the login bug.")],
        orchestrator,
        seen,
        MODES,
    ))
}

async fn thread(client: &mut Conn, repo: parallax_protocol::RepoId, task: &str) -> AgentRun {
    let run = client
        .call::<ThreadStart>(start_params(Some(repo), task))
        .await
        .unwrap()
        .run;
    idle(client, run.id).await;
    run
}

/// Waits until `run` rests.
async fn idle(client: &mut Conn, run: RunId) {
    rests(client, run, 1).await;
}

/// Waits until `run` rests with at least `turns` turns recorded.
async fn rests(client: &mut Conn, run: RunId, turns: usize) {
    let deadline = Instant::now() + PATIENCE;
    loop {
        let runs = client
            .call::<OrchestrationThreadRuns>(ThreadRunsParams { thread_id: run })
            .await
            .unwrap()
            .runs;
        let busy = runs.iter().any(|run| {
            matches!(
                run.status,
                ThreadRunStatus::Queued | ThreadRunStatus::Starting | ThreadRunStatus::Running
            )
        });
        if runs.len() >= turns && !busy {
            return;
        }
        assert!(Instant::now() < deadline, "{run} never came to rest");
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
}

async fn orchestrator(client: &mut Conn, path: &Path) -> (ScopeId, RunId) {
    let id = ScopeId::generate();
    client
        .call::<OrchestratorCreate>(OrchestratorCreateParams {
            id,
            name: "Login".to_owned(),
            repo_path: Some(path.to_string_lossy().into_owned()),
            icon: None,
            permission: Some(OrchestratorPermission::Auto),
            autonomy: None,
            base_branch: None,
        })
        .await
        .unwrap();
    let run_id = RunId::generate();
    client
        .call::<OrchestratorStart>(OrchestratorStartParams {
            orchestrator: id,
            run_id,
            prompt: "Look after the login work.".to_owned(),
            account: Some(AccountChoice::Subscription {
                backend: "fake".to_owned(),
            }),
            model: None,
            effort: None,
            permission: None,
            images: Vec::new(),
            approvals: true,
        })
        .await
        .unwrap();
    idle(client, run_id).await;
    (id, run_id)
}

async fn parent(client: &mut Conn, thread: RunId) -> Option<RunId> {
    let listed = client.list().await;
    listed
        .threads
        .iter()
        .find(|row| row.id == thread)
        .expect("the thread is listed")
        .parent
}

async fn items(client: &mut Conn, run_id: RunId) -> Vec<AgentOutputItem> {
    client
        .call::<AgentEvents>(AgentEventsParams {
            before: None,
            run_id,
            after: 0,
            limit: None,
        })
        .await
        .unwrap()
        .events
        .into_iter()
        .flat_map(|logged| match logged.event {
            ParallaxEvent::AgentOutput { items, .. } => items,
            _ => Vec::new(),
        })
        .collect()
}

/// A thread dropped on an orchestrator becomes its child, and the orchestrator hears of it. Taken
/// back, it is the user's again, and outlives the orchestrator.
#[tokio::test]
async fn a_thread_is_handed_to_an_orchestrator_and_taken_back() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let host = host(&seen, &["Hi.", "Got it."]);
    let path = real_repo(host.work.path(), "app");
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let thread = thread(&mut client, repo.id, "Fix the login bug.").await;
    let (id, run) = orchestrator(&mut client, &path).await;

    let adopt = OrchestratorAdoptParams {
        orchestrator: id,
        threads: vec![thread.id],
        quiet: None,
    };
    let adopted = client
        .call::<OrchestratorAdopt>(adopt.clone())
        .await
        .unwrap();
    assert_eq!(adopted.adopted, [thread.id]);
    assert_eq!(parent(&mut client, thread.id).await, Some(run));
    let told = nth_launch(&seen, 1).await.prompt;
    assert!(told.contains("The user handed you these threads"), "{told}");
    assert!(told.contains(&thread.id.to_string()), "{told}");
    assert!(told.contains("Fix the login bug."), "{told}");
    idle(&mut client, run).await;
    let again = client.call::<OrchestratorAdopt>(adopt).await.unwrap();
    assert_eq!(again.adopted, [], "it is in it already");

    let released = client
        .call::<OrchestratorRelease>(OrchestratorReleaseParams {
            orchestrator: id,
            threads: vec![thread.id],
            quiet: Some(true),
        })
        .await
        .unwrap();
    assert_eq!(released.released, [thread.id]);
    assert_eq!(parent(&mut client, thread.id).await, None);
    client
        .call::<OrchestratorDelete>(OrchestratorDeleteParams { orchestrator: id })
        .await
        .unwrap();
    assert_eq!(parent(&mut client, thread.id).await, None, "still there");
    assert!(Path::new(thread.worktree_path.as_deref().unwrap()).is_dir());
    client
        .call::<AgentSend>(message(thread.id, "Go on."))
        .await
        .unwrap();
    idle(&mut client, thread.id).await;
    assert_eq!(
        orchestrator_launches(&seen).len(),
        2,
        "a quiet release wakes nobody, and it has no parent to wake"
    );
    host.server.stop().await;
}

/// Threads on another repository stay out.
#[tokio::test]
async fn an_orchestrator_only_takes_threads_on_its_repository() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let host = host(&seen, &["Hi."]);
    let app = real_repo(host.work.path(), "app");
    let lib = real_repo(host.work.path(), "lib");
    let mut client = host.client().await;
    let repo = client.add(&lib).await;
    let thread = thread(&mut client, repo.id, "Fix the parser.").await;
    let (id, _) = orchestrator(&mut client, &app).await;
    let refused = client
        .call::<OrchestratorAdopt>(OrchestratorAdoptParams {
            orchestrator: id,
            threads: vec![thread.id],
            quiet: None,
        })
        .await
        .unwrap_err();
    assert!(
        refused.message.contains("the orchestrator is on"),
        "{refused:?}"
    );
    assert_eq!(parent(&mut client, thread.id).await, None);
    host.server.stop().await;
}

/// A thread takes over: the orchestrator's chat starts with the thread's, its first session is told
/// it, and the thread and the others are its children.
#[tokio::test]
async fn an_orchestrator_goes_on_from_a_threads_chat() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let host = host(&seen, &["I've got both."]);
    let path = real_repo(host.work.path(), "app");
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let first = thread(&mut client, repo.id, "Fix the login bug.").await;
    let other = thread(&mut client, repo.id, "Add a test for it.").await;
    let params = OrchestratorForkParams {
        id: ScopeId::generate(),
        run_id: RunId::generate(),
        name: "Login".to_owned(),
        source: first.id,
        turn_id: None,
        threads: vec![first.id, other.id],
        permission: Some(OrchestratorPermission::Auto),
    };
    let made = client
        .call::<OrchestratorFork>(params.clone())
        .await
        .unwrap();
    assert_eq!(made.orchestrator.repo_path, repo.path);
    assert_eq!(made.run.prompt, "Fix the login bug.");
    assert_eq!(made.run.status, AgentStatus::Completed);
    for thread in [first.id, other.id] {
        assert_eq!(parent(&mut client, thread).await, Some(params.run_id));
    }
    let told = nth_launch(&seen, 0).await.prompt;
    assert!(told.contains("## This chat so far"), "{told}");
    assert!(told.contains("Fixed the login bug."), "{told}");
    assert!(told.contains("You are the orchestrator now"), "{told}");
    assert!(told.contains(&other.id.to_string()), "{told}");
    idle(&mut client, params.run_id).await;
    let copied = items(&mut client, params.run_id).await;
    assert!(
        copied.iter().any(|item| matches!(item,
            AgentOutputItem::TurnFinished { result: Some(text), .. } if text == "Fixed the login bug.")),
        "{copied:?}"
    );
    let again = client.call::<OrchestratorFork>(params).await.unwrap();
    assert_eq!(again.run.id, made.run.id, "idempotent");
    host.server.stop().await;
}

/// A copy of an orchestrator has its chat and none of its threads, and says nothing until spoken to.
/// Going back in it drops what was undone from what its next session is told.
#[tokio::test]
async fn an_orchestrators_chat_forks_and_goes_back() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let host = host(
        &seen,
        &["Hi there.", "Use a cookie.", "In the copy.", "Back again."],
    );
    let path = real_repo(host.work.path(), "app");
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let (id, run) = orchestrator(&mut client, &path).await;
    let worker = thread(&mut client, repo.id, "Fix the login bug.").await;
    client
        .call::<OrchestratorAdopt>(OrchestratorAdoptParams {
            orchestrator: id,
            threads: vec![worker.id],
            quiet: Some(true),
        })
        .await
        .unwrap();
    client
        .call::<AgentSend>(message(run, "How should sessions work?"))
        .await
        .unwrap();
    nth_launch(&seen, 1).await;
    rests(&mut client, run, 2).await;

    let copy = OrchestratorForkParams {
        id: ScopeId::generate(),
        run_id: RunId::generate(),
        name: "Login (copy)".to_owned(),
        source: run,
        turn_id: None,
        threads: Vec::new(),
        permission: None,
    };
    client.call::<OrchestratorFork>(copy.clone()).await.unwrap();
    assert_eq!(parent(&mut client, worker.id).await, Some(run), "it stays");
    client
        .call::<AgentSend>(message(copy.run_id, "And here?"))
        .await
        .unwrap();
    let told = nth_launch(&seen, 2).await;
    assert_eq!(told.run_id, copy.run_id, "the copy waited for a message");
    assert!(told.prompt.contains("Use a cookie."), "{}", told.prompt);
    idle(&mut client, copy.run_id).await;

    client
        .call::<OrchestrationDispatch>(OrchestrationCommand::CheckpointRollback {
            thread_id: run,
            ordinal: 1,
            restore_files: false,
        })
        .await
        .unwrap();
    client
        .call::<AgentSend>(message(run, "Start again."))
        .await
        .unwrap();
    let told = nth_launch(&seen, 3).await;
    assert!(told.resume.is_none(), "a new session");
    assert!(told.prompt.contains("Hi there."), "{}", told.prompt);
    assert!(!told.prompt.contains("Use a cookie."), "{}", told.prompt);
    assert!(
        !told.prompt.contains("How should sessions work?"),
        "{}",
        told.prompt
    );
    host.server.stop().await;
}

async fn adopt(client: &mut Conn, orchestrator: ScopeId, thread: RunId) {
    let adopted = client
        .call::<OrchestratorAdopt>(OrchestratorAdoptParams {
            orchestrator,
            threads: vec![thread],
            quiet: Some(true),
        })
        .await
        .unwrap();
    assert_eq!(adopted.adopted, [thread]);
}

async fn release(client: &mut Conn, orchestrator: ScopeId, thread: RunId) {
    let released = client
        .call::<OrchestratorRelease>(OrchestratorReleaseParams {
            orchestrator,
            threads: vec![thread],
            quiet: Some(true),
        })
        .await
        .unwrap();
    assert_eq!(released.released, [thread]);
}

/// Sends `thread` a message and waits for its `turns`th turn to end.
async fn turn(client: &mut Conn, thread: RunId, text: &str, turns: usize) {
    client
        .call::<AgentSend>(message(thread, text))
        .await
        .unwrap();
    rests(client, thread, turns).await;
}

async fn subscribe(
    client: &mut Conn,
    thread_id: RunId,
    after_seq: Option<u64>,
) -> SubscribeThreadResult {
    client
        .call::<OrchestrationSubscribeThread>(SubscribeThreadParams {
            thread_id,
            after_seq,
        })
        .await
        .unwrap()
}

/// Checks that `subscribed`, whose one subscription is to `thread` from `after`, gets every event
/// `thread` has stored since, and no other, and that they were logged in each of `scopes`.
async fn gets_all_since(
    subscribed: &mut Conn,
    client: &mut Conn,
    thread: RunId,
    after: u64,
    scopes: &[ScopeId],
) {
    let stored: Vec<u64> = client
        .call::<AgentEvents>(AgentEventsParams {
            before: None,
            run_id: thread,
            after,
            limit: None,
        })
        .await
        .unwrap()
        .events
        .iter()
        .map(|logged| logged.seq)
        .collect();
    let last = *stored.last().expect("the thread has worked since");
    let sent = until(subscribed, |event| event.seq >= last).await;
    let seqs: Vec<u64> = sent.iter().map(|event| event.seq).collect();
    assert_eq!(seqs, stored);
    for scope in scopes {
        assert!(
            sent.iter().any(|event| event.project == Some(*scope)),
            "nothing from {scope}"
        );
    }
}

/// PLX-1902: joining an orchestrator changes a thread's scope, and its open subscription follows.
#[tokio::test]
async fn an_open_thread_stays_live_when_it_joins_an_orchestrator() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let host = host(&seen, &["Hi.", "Noted.", "Noted."]);
    let path = real_repo(host.work.path(), "app");
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let thread = thread(&mut client, repo.id, "Fix the login bug.").await;
    let (id, _) = orchestrator(&mut client, &path).await;
    let mut open = host.client().await;
    let opened = subscribe(&mut open, thread.id, None).await;
    let after = opened.snapshot.unwrap().seq;

    adopt(&mut client, id, thread.id).await;
    turn(&mut client, thread.id, "Go on.", 2).await;
    gets_all_since(&mut open, &mut client, thread.id, after, &[id]).await;
    host.server.stop().await;
}

/// The same when it goes back to its repository.
#[tokio::test]
async fn an_open_thread_stays_live_when_it_leaves_an_orchestrator() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let host = host(&seen, &["Hi.", "Noted.", "Noted."]);
    let path = real_repo(host.work.path(), "app");
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let thread = thread(&mut client, repo.id, "Fix the login bug.").await;
    let (id, _) = orchestrator(&mut client, &path).await;
    adopt(&mut client, id, thread.id).await;
    let mut open = host.client().await;
    let opened = subscribe(&mut open, thread.id, None).await;
    let after = opened.snapshot.unwrap().seq;

    release(&mut client, id, thread.id).await;
    turn(&mut client, thread.id, "Go on.", 2).await;
    gets_all_since(&mut open, &mut client, thread.id, after, &[thread.project]).await;
    host.server.stop().await;
}

/// A client that was away while the thread moved gets what it missed on both sides of the move.
#[tokio::test]
async fn a_resume_replays_a_threads_events_from_before_and_after_it_moved() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let host = host(&seen, &["Hi.", "Noted.", "Noted."]);
    let path = real_repo(host.work.path(), "app");
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let thread = thread(&mut client, repo.id, "Fix the login bug.").await;
    let (id, _) = orchestrator(&mut client, &path).await;
    let mut away = host.client().await;
    let opened = subscribe(&mut away, thread.id, None).await;
    let after = opened.snapshot.unwrap().seq;
    drop(away);

    turn(&mut client, thread.id, "Before the move.", 2).await;
    adopt(&mut client, id, thread.id).await;
    turn(&mut client, thread.id, "After the move.", 3).await;

    let mut back = host.client().await;
    let resumed = subscribe(&mut back, thread.id, Some(after)).await;
    assert!(resumed.snapshot.is_none(), "a short gap replays");
    let scopes = [thread.project, id];
    gets_all_since(&mut back, &mut client, thread.id, after, &scopes).await;
    host.server.stop().await;
}
