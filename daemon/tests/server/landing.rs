//! An orchestrator's landing queue end to end (PLX-410, decision 0045): `land/queue`,
//! `land/approve`, and `land/sendBack` on the fake CLI, with two children touching the same file,
//! across a restart.

use std::path::{Path, PathBuf};
use std::time::Duration;

use parallax_protocol::methods::{
    AgentEvents, AgentList, AgentStart, InboxList, LandApprove, LandList, LandQueue, LandSendBack,
    OrchestratorUpdate,
};
use parallax_protocol::{
    AgentEventsParams, AgentListParams, AgentOutputItem, AgentRun, AgentStartParams, AgentStatus,
    ErrorKind, InboxItem, InboxKind, InboxListParams, LandApproveParams, LandListParams,
    LandQueueParams, LandSendBackParams, LandingStatus, OrchestratorUpdateParams, ParallaxEvent,
    RunId, ScopeId,
};
use plxd::backend::fake::Step;
use plxd::routing::BackendRegistry;
use tokio::time::{Instant, sleep};

use crate::agents::{
    Conn, Host, create, end_turn, fake, git, init, orchestrator_params, start_params, subscribe,
    until,
};
use crate::support::{PATIENCE, kind, orchestrator_update, temp_dir};

/// Every child's script: it writes `notes.txt` and finishes.
pub(crate) fn notes() -> BackendRegistry {
    fake(vec![
        init("land-1"),
        Step::WriteFile {
            path: "notes.txt".to_owned(),
            content: "from the agent\n".to_owned(),
        },
        end_turn("Done."),
    ])
}

async fn runs(client: &mut Conn, orchestrator: ScopeId) -> Vec<AgentRun> {
    client
        .call::<AgentList>(AgentListParams {
            project: Some(orchestrator),
        })
        .await
        .unwrap()
        .runs
}

/// Starts a run in `orchestrator` and waits until it has completed.
pub(crate) async fn finished(client: &mut Conn, params: AgentStartParams) -> AgentRun {
    let (orchestrator, id) = (params.project, params.run_id);
    client.call::<AgentStart>(params).await.unwrap();
    let deadline = Instant::now() + PATIENCE;
    loop {
        let run = runs(client, orchestrator)
            .await
            .into_iter()
            .find(|run| run.id == id)
            .unwrap();
        if run.status == AgentStatus::Completed {
            return run;
        }
        assert!(Instant::now() < deadline, "never completed: {run:?}");
        sleep(Duration::from_millis(50)).await;
    }
}

/// The first item of `orchestrator`'s inbox about `run` that `wanted` picks, once there is one.
pub(crate) async fn item(
    client: &mut Conn,
    orchestrator: ScopeId,
    run: RunId,
    mut wanted: impl FnMut(&InboxItem) -> bool,
) -> InboxItem {
    let deadline = Instant::now() + PATIENCE;
    loop {
        let items = client
            .call::<InboxList>(InboxListParams { orchestrator })
            .await
            .unwrap()
            .items;
        if let Some(item) = items.iter().find(|item| item.run == run && wanted(item)) {
            return item.clone();
        }
        assert!(Instant::now() < deadline, "no such item: {items:#?}");
        sleep(Duration::from_millis(50)).await;
    }
}

/// The text of the messages `run`'s turns started with.
pub(crate) async fn messages(client: &mut Conn, run_id: RunId) -> Vec<String> {
    let events = client
        .call::<AgentEvents>(AgentEventsParams {
            before: None,
            run_id,
            after: 0,
            limit: None,
        })
        .await
        .unwrap()
        .events;
    events
        .iter()
        .filter_map(|logged| match &logged.event {
            ParallaxEvent::AgentOutput { items, .. } => Some(items),
            _ => None,
        })
        .flatten()
        .filter_map(|item| match item {
            AgentOutputItem::TurnStarted {
                text: Some(text), ..
            } => Some(text.clone()),
            _ => None,
        })
        .collect()
}

pub(crate) fn worktree(run: &AgentRun) -> PathBuf {
    PathBuf::from(run.worktree_path.as_deref().expect("a worktree"))
}

/// Turns on `orchestrator`'s automatic landing.
pub(crate) async fn lands_automatically(client: &mut Conn, orchestrator: ScopeId) {
    let updated = client
        .call::<OrchestratorUpdate>(OrchestratorUpdateParams {
            auto_land: Some(true),
            ..orchestrator_update(orchestrator)
        })
        .await
        .unwrap()
        .orchestrator;
    assert!(updated.auto_land);
}

/// Commits `content` as `notes.txt` and `extra` in `dir`, as the user would by hand.
fn commit(dir: &Path, content: &str, extra: &str) {
    std::fs::write(dir.join("notes.txt"), content).unwrap();
    std::fs::write(dir.join(extra), "more\n").unwrap();
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-q", "-m", "by hand"]);
}

/// Two children write the same file. The first lands as one commit after approval, across a
/// restart. The second conflicts: it gets a message with the merge started in its worktree, and
/// is queued again when that turn ends. When it conflicts again, it goes to the user.
#[tokio::test]
#[expect(clippy::too_many_lines, reason = "one landing story, step by step")]
async fn two_children_touching_one_file_land_in_turn_and_a_conflict_goes_back_then_to_the_user() {
    let host = Host::start(temp_dir(), notes());
    let mut client = host.client().await;
    let orchestrator = create(&mut client, orchestrator_params(host.dir.path())).await;
    let repo = PathBuf::from(&orchestrator.repo_path);
    let integration = host
        .dir
        .path()
        .join("integration")
        .join(orchestrator.id.to_string());
    let a = finished(
        &mut client,
        start_params(orchestrator.id, "Write the notes\nShort ones."),
    )
    .await;
    let b = finished(
        &mut client,
        start_params(orchestrator.id, "Rewrite the notes"),
    )
    .await;
    commit(&worktree(&b), "from b\n", "b.txt");

    let queued = client
        .call::<LandQueue>(LandQueueParams { run_id: a.id })
        .await
        .unwrap()
        .landing;
    assert_eq!(queued.status, LandingStatus::Waiting, "off by default");
    let waiting = item(&mut client, orchestrator.id, a.id, |item| {
        item.kind == InboxKind::NeedsYou
    })
    .await;
    assert_eq!(
        waiting.text,
        "Write the notes: ready to land, waiting for your approval"
    );
    let tip = git(&repo, &["rev-parse", "parallax/app"]);

    // The queue is stored: a restart keeps the child waiting.
    let host = host.restart(notes()).await;
    let mut client = host.client().await;
    let approved = client
        .call::<LandApprove>(LandApproveParams { run_id: a.id })
        .await
        .unwrap()
        .landing;
    assert_eq!(approved.status, LandingStatus::Queued);
    let done = item(&mut client, orchestrator.id, a.id, |item| {
        item.text.contains("landed on the integration branch")
    })
    .await;
    let landed = git(&repo, &["rev-parse", "parallax/app"]);
    assert_eq!(
        done.text,
        format!(
            "Write the notes: landed on the integration branch, as {}",
            &landed[..7]
        )
    );
    assert_eq!(
        git(&repo, &["rev-parse", "parallax/app^"]),
        tip,
        "one commit"
    );
    assert_eq!(
        git(&repo, &["log", "-1", "--format=%s", "parallax/app"]),
        "Write the notes"
    );
    let body = git(&repo, &["log", "-1", "--format=%b", "parallax/app"]);
    assert!(body.contains(&a.id.to_string()), "names the run: {body}");
    let again = client
        .call::<LandApprove>(LandApproveParams { run_id: a.id })
        .await
        .unwrap_err();
    assert_eq!(kind(&again), ErrorKind::LandRefused, "it isn't waiting");

    // The second child conflicts on notes.txt: plxd starts the merge in its worktree and sends it
    // back. Its turn writes the file, which resolves it, and plxd commits the merge.
    client
        .call::<LandQueue>(LandQueueParams { run_id: b.id })
        .await
        .unwrap();
    client
        .call::<LandApprove>(LandApproveParams { run_id: b.id })
        .await
        .unwrap();
    let requeued = item(&mut client, orchestrator.id, b.id, |item| {
        item.text.ends_with("again, waiting for your approval")
    })
    .await;
    assert_eq!(requeued.kind, InboxKind::NeedsYou);
    assert_eq!(
        git(&repo, &["rev-parse", "parallax/app"]),
        landed,
        "the conflict left the branch untouched"
    );
    let sent = messages(&mut client, b.id).await;
    assert!(
        sent.last()
            .unwrap()
            .contains("conflicts with the orchestrator's integration branch"),
        "{sent:?}"
    );
    let b_head = &worktree(&b);
    assert_eq!(
        git(b_head, &["rev-parse", "HEAD^2"]),
        landed,
        "the merge is concluded"
    );

    send_back_then_conflict_again(&mut client, orchestrator.id, &b, &integration).await;
    host.server.stop().await;
}

/// The user sends `b`, waiting again after its conflict, back with a message: its turn ends, and
/// it waits again. Then both sides change `notes.txt` again, and the second conflict goes to the
/// user.
async fn send_back_then_conflict_again(
    client: &mut Conn,
    orchestrator: ScopeId,
    b: &AgentRun,
    integration: &Path,
) {
    let sent_back = client
        .call::<LandSendBack>(LandSendBackParams {
            run_id: b.id,
            text: "Keep both notes.".to_owned(),
        })
        .await
        .unwrap()
        .landing;
    assert_eq!(sent_back.status, LandingStatus::SentBack);
    let deadline = Instant::now() + PATIENCE;
    while !messages(client, b.id)
        .await
        .contains(&"Keep both notes.".to_owned())
    {
        assert!(Instant::now() < deadline, "the child never got it");
        sleep(Duration::from_millis(50)).await;
    }
    let deadline = Instant::now() + PATIENCE;
    loop {
        let waiting = client
            .call::<LandQueue>(LandQueueParams { run_id: b.id })
            .await
            .unwrap()
            .landing;
        if waiting.status == LandingStatus::Waiting {
            break;
        }
        assert!(Instant::now() < deadline, "never queued again: {waiting:?}");
        sleep(Duration::from_millis(50)).await;
    }

    commit(integration, "from the tip\n", "tip.txt");
    commit(&worktree(b), "from b again\n", "b2.txt");
    client
        .call::<LandApprove>(LandApproveParams { run_id: b.id })
        .await
        .unwrap();
    let stuck = item(client, orchestrator, b.id, |item| {
        item.text.ends_with("again, in notes.txt")
    })
    .await;
    assert_eq!(stuck.kind, InboxKind::NeedsYou);
    assert_eq!(
        stuck.text,
        "Rewrite the notes: conflicts with the integration branch again, in notes.txt"
    );
}

/// A child whose conflict resolution leaves a marker in a file is refused, and goes to the user.
/// Two children conflict on `notes.txt`, which the second one's turn rewrites, and on `extra.txt`,
/// which it leaves as plxd's merge left it.
#[tokio::test]
async fn a_resolution_that_leaves_a_conflict_marker_goes_to_the_user() {
    let host = Host::start(temp_dir(), notes());
    let mut client = host.client().await;
    let orchestrator = create(&mut client, orchestrator_params(host.dir.path())).await;
    lands_automatically(&mut client, orchestrator.id).await;
    let repo = PathBuf::from(&orchestrator.repo_path);
    let a = finished(
        &mut client,
        start_params(orchestrator.id, "Write the notes"),
    )
    .await;
    let b = finished(
        &mut client,
        start_params(orchestrator.id, "Rewrite the notes"),
    )
    .await;
    for (run, side) in [(&a, "a"), (&b, "b")] {
        let dir = worktree(run);
        std::fs::write(dir.join("notes.txt"), format!("from {side}\n")).unwrap();
        std::fs::write(dir.join("extra.txt"), format!("{side}\n")).unwrap();
        git(&dir, &["add", "-A"]);
        git(&dir, &["commit", "-q", "-m", "by hand"]);
    }
    for run in [&a, &b] {
        client
            .call::<LandQueue>(LandQueueParams { run_id: run.id })
            .await
            .unwrap();
    }
    item(&mut client, orchestrator.id, a.id, |item| {
        item.text.contains("landed on the integration branch")
    })
    .await;
    let landed = git(&repo, &["rev-parse", "parallax/app"]);

    let refused = item(&mut client, orchestrator.id, b.id, |item| {
        item.kind == InboxKind::NeedsYou
    })
    .await;
    assert_eq!(
        refused.text,
        "Rewrite the notes: its conflict resolution left conflict markers, at extra.txt:1, extra.txt:3, extra.txt:5"
    );
    assert_eq!(
        git(&worktree(&b), &["rev-parse", "HEAD^2"]),
        landed,
        "it was sent back"
    );
    assert_eq!(
        git(&repo, &["rev-parse", "parallax/app"]),
        landed,
        "nothing landed"
    );

    // Queued again, it is refused again: the check follows its branch, not the landing's count.
    let again = client
        .call::<LandQueue>(LandQueueParams { run_id: b.id })
        .await
        .unwrap()
        .landing;
    assert_eq!(again.status, LandingStatus::Queued);
    let deadline = Instant::now() + PATIENCE;
    loop {
        let items = client
            .call::<InboxList>(InboxListParams {
                orchestrator: orchestrator.id,
            })
            .await
            .unwrap()
            .items;
        if items
            .iter()
            .filter(|item| item.text == refused.text)
            .count()
            == 2
        {
            break;
        }
        assert!(Instant::now() < deadline, "never refused again: {items:#?}");
        sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(git(&repo, &["rev-parse", "parallax/app"]), landed);
    host.server.stop().await;
}

/// `orchestrator`'s landings, by run.
async fn landings(client: &mut Conn, orchestrator: ScopeId) -> Vec<(RunId, LandingStatus)> {
    client
        .call::<LandList>(LandListParams { orchestrator })
        .await
        .unwrap()
        .landings
        .into_iter()
        .map(|landing| (landing.run_id, landing.status))
        .collect()
}

/// Waits until `run`'s landing is `status`.
async fn lands_as(client: &mut Conn, orchestrator: ScopeId, run: RunId, status: LandingStatus) {
    let deadline = Instant::now() + PATIENCE;
    loop {
        let landings = landings(client, orchestrator).await;
        if landings.contains(&(run, status)) {
            return;
        }
        assert!(Instant::now() < deadline, "not {status:?}: {landings:?}");
        sleep(Duration::from_millis(50)).await;
    }
}

/// Queues `run` and returns the item asking the user to approve it.
async fn queued_for_approval(client: &mut Conn, orchestrator: ScopeId, run: RunId) -> InboxItem {
    client
        .call::<LandQueue>(LandQueueParams { run_id: run })
        .await
        .unwrap();
    item(client, orchestrator, run, waits_for_approval).await
}

fn waits_for_approval(item: &InboxItem) -> bool {
    item.kind == InboxKind::NeedsYou
        && item.seen_at.is_none()
        && item.text.ends_with("waiting for your approval")
}

/// The items of the next `inbox.seen`, checked to be on `orchestrator`'s events.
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

/// Approving and sending back each mark the item that asked seen, on every device (PLX-1956). Of
/// the two children, only the one answered is marked, and a child sent back asks again once its
/// turn ends.
#[tokio::test]
async fn answering_a_waiting_landing_marks_its_item_seen_on_every_device() {
    let host = Host::start(temp_dir(), notes());
    let mut client = host.client().await;
    let orchestrator = create(&mut client, orchestrator_params(host.dir.path())).await;
    let id = orchestrator.id;
    let a = finished(&mut client, start_params(id, "Write the notes"))
        .await
        .id;
    let b = finished(&mut client, start_params(id, "Check the notes"))
        .await
        .id;
    let first = queued_for_approval(&mut client, id, a).await;
    let second = queued_for_approval(&mut client, id, b).await;
    assert_eq!(
        landings(&mut client, id).await,
        [(a, LandingStatus::Waiting), (b, LandingStatus::Waiting)]
    );
    let mut phone = host.client().await;
    subscribe(&mut phone, id, 0).await;

    client
        .call::<LandApprove>(LandApproveParams { run_id: a })
        .await
        .unwrap();
    let seen = marked(&mut phone, id).await;
    assert_eq!(seen.len(), 1, "only the approved child's: {seen:?}");
    assert_eq!(seen[0].id, first.id);
    assert!(seen[0].seen_at.is_some());
    lands_as(&mut client, id, a, LandingStatus::Landed).await;

    // Whoever answers second is told it was answered, and changes nothing.
    let late = phone
        .call::<LandSendBack>(LandSendBackParams {
            run_id: a,
            text: "Not yet.".to_owned(),
        })
        .await
        .unwrap_err();
    assert_eq!(kind(&late), ErrorKind::LandRefused);

    client
        .call::<LandSendBack>(LandSendBackParams {
            run_id: b,
            text: "Say why.".to_owned(),
        })
        .await
        .unwrap();
    let seen = marked(&mut phone, id).await;
    assert_eq!(seen.len(), 1, "{seen:?}");
    assert_eq!(seen[0].id, second.id);
    let again = item(&mut client, id, b, waits_for_approval).await;
    assert_ne!(again.id, second.id);
    assert_eq!(
        again.text,
        "Check the notes: ready to land again, waiting for your approval"
    );

    let unknown = client
        .call::<LandList>(LandListParams {
            orchestrator: ScopeId::generate(),
        })
        .await
        .unwrap_err();
    assert_eq!(kind(&unknown), ErrorKind::OrchestratorNotFound);
    host.server.stop().await;
}

/// Turning automatic landing on never lands what already waits by itself: the user lands each with
/// `land/approve`, as the app offers to, while a child queued from then on lands on its own.
#[tokio::test]
async fn turning_automatic_landing_on_leaves_waiting_work_for_the_user_to_approve() {
    let host = Host::start(temp_dir(), notes());
    let mut client = host.client().await;
    let orchestrator = create(&mut client, orchestrator_params(host.dir.path())).await;
    let id = orchestrator.id;
    let a = finished(&mut client, start_params(id, "Write the notes"))
        .await
        .id;
    let b = finished(&mut client, start_params(id, "Check the notes"))
        .await
        .id;
    let c = finished(&mut client, start_params(id, "Print the notes"))
        .await
        .id;
    queued_for_approval(&mut client, id, a).await;
    queued_for_approval(&mut client, id, b).await;

    lands_automatically(&mut client, id).await;
    client
        .call::<LandQueue>(LandQueueParams { run_id: c })
        .await
        .unwrap();
    lands_as(&mut client, id, c, LandingStatus::Landed).await;
    for run in [a, b] {
        lands_as(&mut client, id, run, LandingStatus::Waiting).await;
        client
            .call::<LandApprove>(LandApproveParams { run_id: run })
            .await
            .unwrap();
    }
    for run in [a, b] {
        lands_as(&mut client, id, run, LandingStatus::Landed).await;
    }
    let items = client
        .call::<InboxList>(InboxListParams { orchestrator: id })
        .await
        .unwrap()
        .items;
    assert!(!items.iter().any(waits_for_approval), "{items:#?}");
    host.server.stop().await;
}
