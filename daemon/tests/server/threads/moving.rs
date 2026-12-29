//! `thread/export` and `thread/receive` (PLX-1538): a thread moves to another computer with its
//! conversation and its branch, and continues there by handoff.

use std::process::Command as Git;

use parallax_protocol::methods::{
    BundleApply, BundleBegin, BundleRead, BundleWrite, RepoHasCommits, TaskDelegate, ThreadExport,
    ThreadFinishMove, ThreadInspectWork, ThreadPackWork, ThreadReceive, ThreadUndoMove,
};
use parallax_protocol::{
    AgentBackgroundKind, AgentBackgroundTask, AgentDelivery, AgentOutputItem, BundleApplyParams,
    BundleBeginParams, BundleReadParams, BundleWriteParams, ImageMediaType, PromptImage,
    ReceivedWork, RepoHasCommitsParams, TaskDelegateParams, ThreadExportParams,
    ThreadFinishMoveParams, ThreadInspectWorkParams, ThreadPackWorkParams, ThreadReceiveParams,
    ThreadStartResult, ThreadUndoMoveParams,
};
use plxd::backend::{Event, LimitStatus, LimitWindow};

use super::*;

/// A thread with two turns in a worktree moves to a second host whose repository is a clone of the
/// first's: it shows the same conversation, works from the moved branch, and its first follow-up
/// is told the conversation, since the session stayed on the first host.
#[tokio::test]
async fn a_moved_thread_continues_on_the_other_host() {
    let (from, _, _) = super::fork::host();
    let path = real_repo(from.work.path(), "app");
    let mut client = from.client().await;
    let repo = client.add(&path).await;
    let (source, _) =
        super::fork::two_turns(&mut client, start_params(Some(repo.id), "Write the notes")).await;
    let exported = client
        .call::<ThreadExport>(ThreadExportParams {
            run_id: source.thread.id,
        })
        .await
        .unwrap();
    assert_eq!(exported.prompt, "Write the notes");
    assert_eq!(exported.backend, "fake");

    let (to, fake, _) = super::fork::host();
    let clone = to.work.path().join("app");
    let cloned = Git::new("git")
        .args(["clone", "--quiet"])
        .arg(&path)
        .arg(&clone)
        .status()
        .unwrap();
    assert!(cloned.success());
    let mut other = to.client().await;
    let there = other.add(&clone.canonicalize().unwrap()).await;
    let branch = source
        .run
        .branch
        .clone()
        .expect("a worktree thread has a branch");
    let params = ThreadReceiveParams {
        thread: exported,
        repo: Some(there.id),
        base: Some(format!("origin/{branch}")),
        work: None,
    };
    let moved = other.call::<ThreadReceive>(params.clone()).await.unwrap();
    assert_eq!(moved.run.status, AgentStatus::Completed, "no CLI yet");
    assert_eq!(moved.thread.repo, there.id);
    let worktree = PathBuf::from(moved.run.worktree_path.clone().unwrap());
    assert_eq!(
        std::fs::read_to_string(worktree.join("NOTES.md")).unwrap(),
        "Written in a thread.\n",
        "cut from the moved branch"
    );
    let (prompt, items) = super::fork::transcript(&mut other, moved.thread.id).await;
    assert_eq!(prompt, "Write the notes");
    assert_eq!(super::fork::follow_ups(&items), ["Now the tests"]);

    let again = other.call::<ThreadReceive>(params.clone()).await.unwrap();
    assert_eq!(again.thread.id, moved.thread.id, "receiving again finds it");
    // Before it runs here, its whole log is the history it copied, so it moves on whole.
    let onward = other
        .call::<ThreadExport>(ThreadExportParams {
            run_id: moved.thread.id,
        })
        .await
        .unwrap();
    assert_eq!(onward.transcript, params.thread.transcript);

    other.subscribe(0, Some(scope(there.id))).await;
    other
        .call::<AgentSend>(message(moved.thread.id, "Carry on"))
        .await
        .unwrap();
    other.until(super::fork::finished(moved.thread.id)).await;
    let last = fake.lock().unwrap().last().cloned().unwrap();
    assert_eq!(last.resume, None, "a new session: {last:?}");
    assert!(last.prompt.contains("Now the tests"), "{}", last.prompt);
    assert!(last.prompt.ends_with("Carry on"), "{}", last.prompt);
    from.server.stop().await;
    to.server.stop().await;
}

/// Carries thread `run_id`'s bundle and conversation from one host to the other, as the app does,
/// up to `thread/receive`'s params, and `thread/finishMove`'s for after it.
async fn carry(
    from: &mut Conn,
    to: &mut Conn,
    run_id: RunId,
    repo: Option<RepoId>,
) -> (ThreadReceiveParams, ThreadFinishMoveParams) {
    let inspected = from
        .call::<ThreadInspectWork>(ThreadInspectWorkParams { run_id })
        .await
        .unwrap();
    let (have, branch_tip) = match repo {
        Some(repo) => {
            let held = to
                .call::<RepoHasCommits>(RepoHasCommitsParams {
                    repo,
                    pushed: inspected.pushed,
                    commits: inspected.commits,
                    branch: inspected.branch,
                })
                .await
                .unwrap();
            assert!(!held.commits.is_empty());
            (held.commits, held.branch_tip)
        }
        None => (Vec::new(), None),
    };
    let packed = from
        .call::<ThreadPackWork>(ThreadPackWorkParams {
            run_id,
            have,
            branch_tip,
        })
        .await
        .unwrap();
    let (id, size) = (packed.bundle.id, packed.bundle.size);
    let read = BundleReadParams {
        id,
        offset: 0,
        length: size,
    };
    let data = from.call::<BundleRead>(read).await.unwrap().data;
    let id = to
        .call::<BundleBegin>(BundleBeginParams {
            run: None,
            size,
            sha256: packed.bundle.sha256,
        })
        .await
        .unwrap()
        .id;
    to.call::<BundleWrite>(BundleWriteParams {
        id,
        offset: 0,
        data,
    })
    .await
    .unwrap();
    let finish = ThreadFinishMoveParams {
        run_id,
        tip: packed.tip.clone(),
        branch: packed.branch.clone(),
        turn: packed.turn,
    };
    let receive = ThreadReceiveParams {
        thread: from
            .call::<ThreadExport>(ThreadExportParams { run_id })
            .await
            .unwrap(),
        repo,
        base: None,
        work: Some(ReceivedWork {
            bundle: id,
            tip: packed.tip,
            branch: packed.branch,
        }),
    };
    (receive, finish)
}

/// A clone of `path` on `host`, as a repo entry there.
async fn cloned(host: &Host, client: &mut Conn, path: &Path) -> RepoId {
    let clone = host.work.path().join("app");
    let paths = [path.to_str().unwrap(), clone.to_str().unwrap()];
    git(
        host.work.path(),
        &["clone", "-q", "--branch=main", paths[0], paths[1]],
    );
    git(&clone, &["config", "user.name", "Test User"]);
    git(&clone, &["config", "user.email", "test@example.com"]);
    client.add(&clone.canonicalize().unwrap()).await.id
}

fn worktree(started: &ThreadStartResult) -> PathBuf {
    PathBuf::from(started.run.worktree_path.clone().unwrap())
}

/// PLX-1992: what the thread left uncommitted moves with it. Moving it again finds the thread it
/// made, unless it went on where it was, and its first turn there starts from what arrived.
#[tokio::test]
async fn a_thread_moves_with_its_uncommitted_work() {
    let (from, _, _) = super::fork::host();
    let path = real_repo(from.work.path(), "app");
    let mut client = from.client().await;
    let repo = client.add(&path).await;
    let (source, _) =
        super::fork::two_turns(&mut client, start_params(Some(repo.id), "Write the notes")).await;
    let run_id = source.thread.id;
    let folder = worktree(&source);
    std::fs::write(folder.join("README.md"), "edited\n").unwrap();
    git(&folder, &["add", "README.md"]);
    std::fs::write(folder.join("new.txt"), "new\n").unwrap();

    let (to, _, _) = super::fork::host();
    let mut other = to.client().await;
    let there = cloned(&to, &mut other, &path).await;

    let (params, _) = carry(&mut client, &mut other, run_id, Some(there)).await;
    let moved = other.call::<ThreadReceive>(params.clone()).await.unwrap();
    assert_eq!(moved.run.branch, source.run.branch);
    let arrived = worktree(&moved);
    let read = |name: &str| std::fs::read_to_string(arrived.join(name));
    assert_eq!(read("NOTES.md").unwrap(), "Written in a thread.\n");
    assert_eq!(read("README.md").unwrap(), "edited\n");
    assert_eq!(read("new.txt").unwrap(), "new\n");

    // The bundle went with the first try, so an app that never heard back sends it again.
    let gone = other.call::<ThreadReceive>(params).await.unwrap_err();
    assert_eq!(kind(&gone), ErrorKind::BundleFailed);
    let (params, _) = carry(&mut client, &mut other, run_id, Some(there)).await;
    let again = other.call::<ThreadReceive>(params).await.unwrap();
    assert_eq!(again.thread.id, moved.thread.id);
    std::fs::write(folder.join("new.txt"), "newer\n").unwrap();
    let (params, _) = carry(&mut client, &mut other, run_id, Some(there)).await;
    let newer = other.call::<ThreadReceive>(params).await.unwrap();
    assert_ne!(newer.thread.id, moved.thread.id);

    // Its first turn there starts from what arrived, so undoing it, or reading what it changed,
    // leaves the moved work alone.
    let mut events = to.client().await;
    events.subscribe(0, Some(scope(there))).await;
    std::fs::remove_file(arrived.join("NOTES.md")).unwrap();
    let thread_id = moved.thread.id;
    other
        .call::<AgentSend>(message(thread_id, "Carry on"))
        .await
        .unwrap();
    let mut changed = Vec::new();
    events
        .until(|event| match &event.event {
            ParallaxEvent::ThreadCheckpoint {
                run_id, checkpoint, ..
            } if *run_id == thread_id => {
                changed.clone_from(&checkpoint.files);
                true
            }
            _ => false,
        })
        .await;
    let changed: Vec<&str> = changed.iter().map(|file| &*file.path).collect();
    assert_eq!(changed, ["NOTES.md"]);
    from.server.stop().await;
    to.server.stop().await;
}

/// A thread with no repo takes its files too, into a scratch repository there.
#[tokio::test]
async fn a_thread_with_no_repo_moves_with_its_files() {
    let (from, _, _) = super::fork::host();
    let (to, _, _) = super::fork::host();
    let (mut client, mut other) = (from.client().await, to.client().await);
    let (source, _) = super::fork::two_turns(&mut client, start_params(None, "A sketch")).await;
    std::fs::write(worktree(&source).join("draft.txt"), "a draft\n").unwrap();
    let (params, _) = carry(&mut client, &mut other, source.thread.id, None).await;
    let moved = other.call::<ThreadReceive>(params).await.unwrap();
    let arrived = worktree(&moved);
    assert!(arrived.join("NOTES.md").exists());
    let draft = std::fs::read_to_string(arrived.join("draft.txt")).unwrap();
    assert_eq!(draft, "a draft\n");
    from.server.stop().await;
    to.server.stop().await;
}

#[tokio::test]
async fn a_running_thread_keeps_its_work() {
    let host = Host::start(fake(hang()));
    let path = real_repo(host.work.path(), "app");
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let started = client
        .call::<ThreadStart>(start_params(Some(repo.id), "Work"))
        .await
        .unwrap();
    let run_id = started.thread.id;
    let error = client
        .call::<ThreadInspectWork>(ThreadInspectWorkParams { run_id })
        .await
        .unwrap_err();
    assert_eq!(kind(&error), ErrorKind::GitRefused);
    assert!(error.message.contains("still running"), "{}", error.message);
    let pack = ThreadPackWorkParams {
        run_id,
        have: Vec::new(),
        branch_tip: None,
    };
    let error = client.call::<ThreadPackWork>(pack).await.unwrap_err();
    assert_eq!(kind(&error), ErrorKind::GitRefused);

    // A moving thread's bundle isn't one for a run's repository.
    let begin = BundleBeginParams {
        run: None,
        size: 0,
        sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".to_owned(),
    };
    let id = client.call::<BundleBegin>(begin).await.unwrap().id;
    let tip = "0".repeat(40);
    let error = client
        .call::<BundleApply>(BundleApplyParams { id, tip })
        .await
        .unwrap_err();
    assert_eq!(error.code, INVALID_PARAMS);
    host.server.stop().await;
}

/// The thread it came from is archived only while it's still what was packed. One that changed
/// stays, and the copy goes, with its worktree and branch even on a host that keeps deleted
/// threads'. A copy that has gone on, or that someone changed by hand, stays.
#[tokio::test]
async fn a_thread_that_changed_while_it_moved_stays() {
    let (from, _, _) = super::fork::host();
    let path = real_repo(from.work.path(), "app");
    let mut client = from.client().await;
    let repo = client.add(&path).await;
    let (source, _) =
        super::fork::two_turns(&mut client, start_params(Some(repo.id), "Write the notes")).await;
    let run_id = source.thread.id;
    let (to, _, _) = super::fork::host();
    let mut other = to.client().await;
    let there = cloned(&to, &mut other, &path).await;
    let clone = to.work.path().join("app");
    let keep = HostSettingsSetParams {
        deleted_thread_worktrees: Some(false),
        ..HostSettingsSetParams::default()
    };
    other.call::<HostSettingsSet>(keep).await.unwrap();
    let branches = || {
        let listed = Git::new("git")
            .args(["for-each-ref", "refs/heads"])
            .current_dir(&clone)
            .output()
            .unwrap();
        String::from_utf8(listed.stdout).unwrap()
    };
    let before = branches();

    // An edit, then a turn that leaves the files as they were.
    for edit in [true, false] {
        let (receive, finish) = carry(&mut client, &mut other, run_id, Some(there)).await;
        let moved = other.call::<ThreadReceive>(receive).await.unwrap();
        let tip = finish.tip.clone();
        if edit {
            std::fs::write(worktree(&source).join("new.txt"), "since\n").unwrap();
        } else {
            client
                .call::<AgentSend>(message(run_id, "Once more"))
                .await
                .unwrap();
            client.until(super::fork::finished(run_id)).await;
        }
        let error = client.call::<ThreadFinishMove>(finish).await.unwrap_err();
        assert_eq!(kind(&error), ErrorKind::GitRefused);
        assert!(error.message.contains("changed while"), "{}", error.message);
        assert!(!client.list().await.threads[0].archived);
        let undo = ThreadUndoMoveParams {
            run_id: moved.thread.id,
            tip,
        };
        // Not while someone's work is in it.
        let by_hand = worktree(&moved).join("by-hand.txt");
        std::fs::write(&by_hand, "since it arrived\n").unwrap();
        let error = other.call::<ThreadUndoMove>(undo.clone()).await;
        let error = error.unwrap_err();
        assert_eq!(kind(&error), ErrorKind::GitRefused);
        let place = moved.run.worktree_path.clone().unwrap();
        assert!(error.message.contains(&place), "{}", error.message);
        assert_eq!(other.list().await.threads.len(), 1);
        std::fs::remove_file(by_hand).unwrap();
        other.call::<ThreadUndoMove>(undo).await.unwrap();
        assert!(other.list().await.threads.is_empty());
        assert!(!worktree(&moved).exists());
        assert_eq!(branches(), before);
    }

    let (receive, finish) = carry(&mut client, &mut other, run_id, Some(there)).await;
    let moved = other.call::<ThreadReceive>(receive).await.unwrap();
    let tip = finish.tip.clone();
    client.call::<ThreadFinishMove>(finish).await.unwrap();
    assert!(client.list().await.threads[0].archived);
    assert!(worktree(&source).exists(), "archiving keeps its folder");
    other.subscribe(0, Some(scope(there))).await;
    let run_id = moved.thread.id;
    other
        .call::<AgentSend>(message(run_id, "Carry on"))
        .await
        .unwrap();
    other.until(super::fork::finished(run_id)).await;
    let undo = ThreadUndoMoveParams { run_id, tip };
    let error = other.call::<ThreadUndoMove>(undo).await.unwrap_err();
    assert_eq!(kind(&error), ErrorKind::GitRefused);
    assert!(worktree(&moved).exists());
    from.server.stop().await;
    to.server.stop().await;
}

/// plxd died after it recorded a received thread and before its conversation was copied. The next
/// try copies it, since the thread it's from is archived after that.
#[tokio::test]
async fn a_conversation_cut_off_arrives_with_the_next_try() {
    let (from, _, _) = super::fork::host();
    let mut client = from.client().await;
    let (source, _) = super::fork::two_turns(&mut client, start_params(None, "A sketch")).await;
    let run_id = source.thread.id;
    let (to, _, _) = super::fork::host();
    let mut other = to.client().await;
    let (params, _) = carry(&mut client, &mut other, run_id, None).await;
    let moved = other.call::<ThreadReceive>(params).await.unwrap();
    let whole = super::fork::transcript(&mut other, moved.thread.id).await;
    assert_eq!(super::fork::follow_ups(&whole.1), ["Now the tests"]);
    drop(other);
    let to = {
        let Host { dir, work, server } = to;
        server.stop().await;
        let db = rusqlite::Connection::open(dir.path().join("plxd.sqlite3")).unwrap();
        let lost = db.execute("DELETE FROM events WHERE type = 'agent.output'", []);
        assert!(lost.unwrap() > 0);
        let server = serve(&dir, fake(editing()));
        Host { dir, work, server }
    };
    let mut other = to.client().await;
    let cut = super::fork::transcript(&mut other, moved.thread.id).await;
    assert!(cut.1.is_empty());

    let (params, _) = carry(&mut client, &mut other, run_id, None).await;
    let again = other.call::<ThreadReceive>(params).await.unwrap();
    assert_eq!(again.thread.id, moved.thread.id);
    let arrived = super::fork::transcript(&mut other, moved.thread.id).await;
    assert_eq!(arrived, whole);
    from.server.stop().await;
    to.server.stop().await;
}

/// Why thread `run_id` can't move.
async fn refusal(client: &mut Conn, run_id: RunId) -> String {
    let inspect = ThreadInspectWorkParams { run_id };
    let error = client.call::<ThreadInspectWork>(inspect).await.unwrap_err();
    assert_eq!(kind(&error), ErrorKind::GitRefused);
    error.message
}

/// A thread whose own turn has ended, with something that would still change it: a background task,
/// another thread in its folder, or a message that waits.
#[tokio::test]
async fn a_thread_with_work_to_come_stays() {
    let watching = AgentBackgroundTask {
        task_id: "watch".to_owned(),
        kind: AgentBackgroundKind::Command,
        description: "Watching the tests".to_owned(),
        call_id: None,
    };
    let host = Host::start(fake(vec![
        init("watch-1"),
        Step::Emit(Event::BackgroundTasks {
            tasks: vec![watching],
        }),
        end_turn("Watching."),
        Step::Hang,
    ]));
    let mut client = host.client().await;
    let params = start_params(None, "Watch the tests");
    let started = client.call::<ThreadStart>(params).await.unwrap();
    let run_id = started.thread.id;
    client.subscribe(0, Some(scope(started.thread.repo))).await;
    client.until(super::fork::finished(run_id)).await;
    let why = refusal(&mut client, run_id).await;
    assert!(why.contains("has a background task running"), "{why}");
    host.server.stop().await;

    let mut backends = fake(vec![
        init("parent-1"),
        text("Working"),
        Step::AwaitFollowUp,
        end_turn("Started."),
        end_turn("Steered."),
    ]);
    let hanging = Other::new(fake_backend(hang()), &Arc::default());
    backends.register(Provider::Openai, Arc::new(hanging));
    let host = Host::start(backends);
    let mut client = host.client().await;
    let params = start_params(None, "Split the work");
    let started = client.call::<ThreadStart>(params).await.unwrap();
    let run_id = started.thread.id;
    client.subscribe(0, Some(scope(started.thread.repo))).await;
    let working = |event: &EventsEventParams| {
        matches!(&event.event, ParallaxEvent::AgentOutput { items, .. }
            if items.iter().any(|item| matches!(item, AgentOutputItem::Text { .. })))
    };
    client.until(working).await;
    client
        .call::<TaskDelegate>(TaskDelegateParams {
            run_id: RunId::generate(),
            owner: run_id,
            prompt: "Keep editing.".to_owned(),
            title: None,
            account: Some(AccountChoice::Subscription {
                backend: "other".to_owned(),
            }),
            model: None,
            effort: None,
            permission: None,
            completion_wake: None,
        })
        .await
        .unwrap();
    let wrap_up = AgentSendParams {
        delivery: Some(AgentDelivery::Steer),
        ..message(run_id, "Wrap up")
    };
    client.call::<AgentSend>(wrap_up).await.unwrap();
    client.until(super::fork::finished(run_id)).await;
    let why = refusal(&mut client, run_id).await;
    assert!(why.contains("Another thread is still working"), "{why}");
    host.server.stop().await;

    // plxd holds a thread's messages when it starts again, until the user sends one.
    let host = Host::start(fake(hang()));
    let mut client = host.client().await;
    let params = start_params(None, "Work");
    let started = client.call::<ThreadStart>(params).await.unwrap();
    let run_id = started.thread.id;
    client
        .call::<AgentSend>(message(run_id, "Then this"))
        .await
        .unwrap();
    drop(client);
    let host = host.restart(fake(hang())).await;
    let mut client = host.client().await;
    let why = refusal(&mut client, run_id).await;
    assert!(why.contains("messages waiting to be sent"), "{why}");
    host.server.stop().await;
}

/// So does one that waits for its usage limit to reset.
#[tokio::test]
async fn a_thread_that_carries_on_by_itself_stays() {
    let finished = serde_json::json!({
        "kind": "finished",
        "outcome": {"status": "failed", "failure": "rateLimited", "message": "You've hit your limit"},
    });
    let host = Host::start(fake(vec![
        init("limited-1"),
        Step::Emit(Event::RateLimit(LimitWindow {
            window: "five_hour".to_owned(),
            duration_minutes: Some(300),
            used_percent: Some(100.0),
            status: LimitStatus::Rejected,
            resets_at: Some(jiff::Timestamp::now() + jiff::SignedDuration::from_hours(1)),
        })),
        Step::Emit(serde_json::from_value(finished).unwrap()),
        Step::Exit(1),
    ]));
    let mut client = host.client().await;
    let resume = HostSettingsSetParams {
        auto_resume: Some(true),
        ..HostSettingsSetParams::default()
    };
    client.call::<HostSettingsSet>(resume).await.unwrap();
    let params = start_params(None, "Work");
    let started = client.call::<ThreadStart>(params).await.unwrap();
    client.subscribe(0, Some(scope(started.thread.repo))).await;
    client.until(updated_to(AgentStatus::Waiting)).await;
    let why = refusal(&mut client, started.thread.id).await;
    assert!(why.contains("once its usage limit resets"), "{why}");
    host.server.stop().await;
}

/// A picture in the conversation stays, and so does the oldest part of a conversation too long for
/// one frame. The dialog says so before the move.
#[tokio::test]
async fn what_of_a_conversation_stays_is_known_first() {
    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let host = Host::start(fake(editing()));
    let mut client = host.client().await;
    let mut params = start_params(None, "What's wrong here?");
    params.images = vec![PromptImage {
        media_type: ImageMediaType::Png,
        data: PNG.to_owned(),
    }];
    let started = client.call::<ThreadStart>(params).await.unwrap();
    let run_id = started.thread.id;
    client.subscribe(0, Some(scope(started.thread.repo))).await;
    client.until(super::fork::finished(run_id)).await;
    let inspect = ThreadInspectWorkParams { run_id };
    let work = client.call::<ThreadInspectWork>(inspect).await.unwrap();
    assert_eq!((work.images, work.cut), (true, false));
    drop(client);

    let Host { dir, work, server } = host;
    server.stop().await;
    let reply = "x".repeat(7 * 1024 * 1024);
    rusqlite::Connection::open(dir.path().join("plxd.sqlite3"))
        .unwrap()
        .execute(
            "UPDATE events SET payload = replace(payload, 'Done.', ?1) WHERE type = 'agent.output'",
            [reply],
        )
        .unwrap();
    let server = serve(&dir, fake(editing()));
    let host = Host { dir, work, server };
    let mut client = host.client().await;
    let inspect = ThreadInspectWorkParams { run_id };
    let work = client.call::<ThreadInspectWork>(inspect).await.unwrap();
    assert!(work.cut);
    host.server.stop().await;
}
