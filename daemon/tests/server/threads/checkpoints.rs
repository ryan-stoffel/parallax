//! Per-turn checkpoints, their diffs, and revert (0062), on the fake CLI in a real repository.

use parallax_protocol::methods::{
    GitReviewCommits, GitReviewDiff, OrchestrationDispatch, OrchestrationGetFullThreadDiff,
    OrchestrationGetTurnDiff, OrchestrationThreadRuns, ThreadStart,
};
use parallax_protocol::{
    CheckpointFile, CheckpointStatus, DispatchMode, ErrorKind, EventsEventParams,
    FullThreadDiffParams, OrchestrationCommand, ParallaxEvent, ReviewCommitsParams,
    ReviewDiffParams, ReviewScope, RunId, ThreadRun, ThreadRunStatus, ThreadRunsParams,
    TurnCheckpoint, TurnDiffParams, TurnId,
};
use plxd::backend::fake::Step;

use super::{Conn, Host, fake, real_repo, scope, start_params};
use crate::agents::{end_turn, init};
use crate::orchestration::sent;

fn write(path: &str, content: &str) -> Step {
    Step::WriteFile {
        path: path.to_owned(),
        content: content.to_owned(),
    }
}

/// Three turns: the first adds `a.txt`, the second `b.txt` and a line to the README, the third
/// nothing.
fn three_turns() -> Vec<Step> {
    vec![
        init("checkpoints-1"),
        write("a.txt", "one\n"),
        end_turn("Turn 1."),
        Step::AwaitFollowUp,
        write("b.txt", "two\n"),
        write("README.md", "hello\nagain\n"),
        end_turn("Turn 2."),
        Step::AwaitFollowUp,
        end_turn("Turn 3."),
    ]
}

/// Waits for thread `run`'s checkpoint after run `ordinal`.
async fn checkpointed(runs: &mut Conn, run: RunId, ordinal: u32) -> TurnCheckpoint {
    let mut found = None;
    runs.until(|event: &EventsEventParams| match &event.event {
        ParallaxEvent::ThreadCheckpoint {
            run_id,
            ordinal: at,
            checkpoint,
            ..
        } if *run_id == run && *at == ordinal => {
            found = Some(checkpoint.clone());
            true
        }
        _ => false,
    })
    .await;
    found.unwrap()
}

async fn send(client: &mut Conn, thread_id: RunId, text: &str) {
    client
        .call::<OrchestrationDispatch>(sent(
            thread_id,
            TurnId::generate(),
            text,
            DispatchMode::QueueAfterActive,
        ))
        .await
        .unwrap();
}

async fn listed_runs(client: &mut Conn, thread_id: RunId, chat: bool) -> Vec<ThreadRun> {
    client
        .call::<OrchestrationThreadRuns>(ThreadRunsParams { thread_id, chat })
        .await
        .unwrap()
        .runs
}

async fn diff(client: &mut Conn, thread_id: RunId, from: u32, to: u32) -> String {
    client
        .call::<OrchestrationGetTurnDiff>(TurnDiffParams {
            thread_id,
            from,
            to,
            ignore_whitespace: None,
        })
        .await
        .unwrap()
        .diff
}

fn file(path: &str, additions: u32, deletions: u32) -> CheckpointFile {
    CheckpointFile {
        path: path.to_owned(),
        additions,
        deletions,
    }
}

#[tokio::test]
async fn each_turn_is_checkpointed_diffed_and_revertible_with_its_files() {
    let host = Host::start(fake(three_turns()));
    let path = real_repo(host.work.path(), "app");
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let mut runs = host.client().await;
    runs.subscribe(0, Some(scope(repo.id))).await;
    let started = client
        .call::<ThreadStart>(start_params(Some(repo.id), "Add a"))
        .await
        .unwrap()
        .run;
    let (thread, worktree) = (started.id, started.worktree_path.unwrap());
    let worktree = std::path::Path::new(&worktree);

    let first = checkpointed(&mut runs, thread, 1).await;
    assert_eq!(first.status, CheckpointStatus::Ready);
    assert_eq!(first.files, [file("a.txt", 1, 0)]);
    send(&mut client, thread, "Add b").await;
    let second = checkpointed(&mut runs, thread, 2).await;
    assert_eq!(second.files, [file("README.md", 1, 0), file("b.txt", 1, 0)]);

    let cards = listed_runs(&mut client, thread, true).await;
    assert_eq!(cards.len(), 2);
    assert_eq!(cards[0].ordinal, Some(1));
    assert_eq!(cards[0].checkpoint.as_ref(), Some(&first));
    assert_eq!(cards[1].checkpoint.as_ref(), Some(&second));
    assert!(
        cards
            .iter()
            .all(|r| r.text.is_none() && r.cursor.is_none() && r.session_id.is_none())
    );

    let turn = diff(&mut client, thread, 1, 2).await;
    assert!(
        turn.contains("+++ b/b.txt") && !turn.contains("a.txt"),
        "{turn}"
    );
    let whole = client
        .call::<OrchestrationGetFullThreadDiff>(FullThreadDiffParams {
            thread_id: thread,
            to: 2,
            ignore_whitespace: None,
        })
        .await
        .unwrap()
        .diff;
    assert!(
        whole.contains("+++ b/a.txt") && whole.contains("+++ b/b.txt"),
        "{whole}"
    );

    // Back to the first turn, files and all: the second turn's edits go, the first's stay.
    client
        .call::<OrchestrationDispatch>(OrchestrationCommand::CheckpointRollback {
            thread_id: thread,
            ordinal: 1,
            restore_files: true,
        })
        .await
        .unwrap();
    assert!(worktree.join("a.txt").exists());
    assert!(!worktree.join("b.txt").exists());
    assert_eq!(
        std::fs::read_to_string(worktree.join("README.md")).unwrap(),
        "hello\n"
    );
    let listed = listed_runs(&mut client, thread, false).await;
    let statuses: Vec<_> = listed.iter().map(|run| run.status).collect();
    assert_eq!(
        statuses,
        [ThreadRunStatus::Completed, ThreadRunStatus::RolledBack]
    );
    assert_eq!(
        listed[1].checkpoint.as_ref().unwrap().status,
        CheckpointStatus::Stale
    );
    let stale = client
        .call::<OrchestrationDispatch>(OrchestrationCommand::CheckpointRollback {
            thread_id: thread,
            ordinal: 2,
            restore_files: false,
        })
        .await
        .unwrap_err();
    assert_eq!(
        stale.parallax_data().unwrap().kind,
        ErrorKind::RevertRefused
    );

    // The next turn starts from the reverted folder, and its diff is its own.
    send(&mut client, thread, "Carry on").await;
    let third = checkpointed(&mut runs, thread, 3).await;
    assert_eq!(third.status, CheckpointStatus::Ready);
    let after = listed_runs(&mut client, thread, true).await;
    assert_eq!(
        after,
        cards[..1],
        "reverted and empty checkpoints have no card"
    );
    assert_eq!(diff(&mut client, thread, 2, 3).await, "");
    assert!(!diff(&mut client, thread, 0, 3).await.contains("b.txt"));
}

/// Counts provider mutations independently of graph events.
struct CountingRewind {
    fake: plxd::backend::fake::FakeBackend,
    calls: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    uncertain: bool,
}

impl plxd::backend::Backend for CountingRewind {
    fn name(&self) -> &str {
        self.fake.name()
    }
    fn capabilities(&self) -> plxd::backend::Capabilities {
        self.fake.capabilities()
    }
    fn start(
        &self,
        request: plxd::backend::RunRequest,
    ) -> Result<plxd::backend::Started, plxd::backend::StartError> {
        self.fake.start(request)
    }
    fn rewind(
        &self,
        rewind: plxd::backend::Rewind,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<String, String>> + Send>> {
        self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if self.uncertain {
            Box::pin(std::future::ready(Err(
                "provider disconnected after mutation".to_owned(),
            )))
        } else {
            self.fake.rewind(rewind)
        }
    }
}

fn counting_backend(
    calls: &std::sync::Arc<std::sync::atomic::AtomicUsize>,
    uncertain: bool,
) -> plxd::routing::BackendRegistry {
    let mut backends = plxd::routing::BackendRegistry::new();
    backends.register(
        parallax_protocol::Provider::Anthropic,
        std::sync::Arc::new(CountingRewind {
            fake: super::fake_backend(three_turns()),
            calls: std::sync::Arc::clone(calls),
            uncertain,
        }),
    );
    backends
}

async fn assert_pending_actions(client: &mut Conn, thread: RunId) {
    // While local completion is pending, no new provider turn or stale branch action is allowed.
    let pending = client
        .call::<OrchestrationDispatch>(sent(
            thread,
            TurnId::generate(),
            "must wait",
            DispatchMode::QueueAfterActive,
        ))
        .await
        .unwrap_err();
    assert_eq!(
        pending.parallax_data().unwrap().kind,
        ErrorKind::RevertRefused
    );
    let accept = client
        .call::<parallax_protocol::methods::AgentAccept>(parallax_protocol::AgentAcceptParams {
            run_id: thread,
            id: parallax_protocol::AcceptId::generate(),
            commit: None,
        })
        .await
        .unwrap_err();
    assert_eq!(
        accept.parallax_data().unwrap().kind,
        ErrorKind::RevertRefused
    );
    let push = client
        .call::<parallax_protocol::methods::AgentPush>(parallax_protocol::AgentPushParams {
            run_id: thread,
        })
        .await
        .unwrap_err();
    assert_eq!(push.parallax_data().unwrap().kind, ErrorKind::RevertRefused);
    let pr = client
        .call::<parallax_protocol::methods::AgentOpenPr>(crate::open_pr::open(
            thread,
            "must wait",
            None,
        ))
        .await
        .unwrap_err();
    assert_eq!(pr.parallax_data().unwrap().kind, ErrorKind::RevertRefused);
}

/// Sends thread `thread` its second turn, `two`, and waits for its commit and its checkpoint.
async fn second_turn(client: &mut Conn, events: &mut Conn, thread: RunId) {
    send(client, thread, "two").await;
    // The turn's commit holds the real index.lock until its agent.finished, and its checkpoint
    // can come first.
    let (mut started, mut finished, mut captured) = (false, false, false);
    events
        .until(|event| {
            match &event.event {
                ParallaxEvent::AgentOutput { run_id, items, .. } if *run_id == thread => {
                    started |= items.iter().any(|item| {
                        matches!(item, parallax_protocol::AgentOutputItem::TurnStarted { text: Some(text), .. } if text == "two")
                    });
                }
                ParallaxEvent::AgentFinished { run_id, .. } if *run_id == thread => {
                    finished |= started;
                }
                ParallaxEvent::ThreadCheckpoint {
                    run_id, ordinal, ..
                } if *run_id == thread && *ordinal == 2 => captured = true,
                _ => {}
            }
            finished && captured
        })
        .await;
}

async fn failed_restore(restart: bool) {
    let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let host = Host::start(counting_backend(&calls, false));
    let path = real_repo(host.work.path(), "retry");
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let mut events = host.client().await;
    events.subscribe(0, Some(scope(repo.id))).await;
    let started = client
        .call::<ThreadStart>(start_params(Some(repo.id), "one"))
        .await
        .unwrap()
        .run;
    let thread = started.id;
    let worktree = std::path::PathBuf::from(started.worktree_path.unwrap());
    checkpointed(&mut events, thread, 1).await;
    second_turn(&mut client, &mut events, thread).await;
    let git_dir = super::git(&worktree, &["rev-parse", "--absolute-git-dir"]);
    let lock = std::path::Path::new(&git_dir).join("index.lock");
    std::fs::write(&lock, "test lock").unwrap();
    let command = OrchestrationCommand::CheckpointRollback {
        thread_id: thread,
        ordinal: 1,
        restore_files: true,
    };
    let command_id = uuid::Uuid::now_v7();
    assert!(
        client
            .command::<OrchestrationDispatch>(command.clone(), command_id)
            .await
            .is_err()
    );
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert_pending_actions(&mut client, thread).await;
    let host = if restart {
        host.restart(counting_backend(&calls, false)).await
    } else {
        host
    };
    let mut client = if restart { host.client().await } else { client };
    std::fs::remove_file(lock).unwrap();
    let first = client
        .command::<OrchestrationDispatch>(command.clone(), command_id)
        .await
        .unwrap();
    let again = client
        .command::<OrchestrationDispatch>(command, command_id)
        .await
        .unwrap();
    assert_eq!(first.seq, again.seq);
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert!(worktree.join("a.txt").exists());
    assert!(!worktree.join("b.txt").exists());
    let runs = listed_runs(&mut client, thread, false).await;
    assert_eq!(runs[1].status, ThreadRunStatus::RolledBack);
}

#[tokio::test]
async fn a_failed_restore_survives_restart_without_rewinding_twice() {
    failed_restore(true).await;
}

/// A revert that would write over a file git ignores, whose only copy it is, is refused before the
/// provider or a file is touched, and goes through once the file is moved.
#[tokio::test]
async fn a_revert_that_would_lose_an_ignored_file_changes_nothing() {
    let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let host = Host::start(counting_backend(&calls, false));
    let path = real_repo(host.work.path(), "ignored");
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let mut events = host.client().await;
    events.subscribe(0, Some(scope(repo.id))).await;
    let started = client
        .call::<ThreadStart>(start_params(Some(repo.id), "one"))
        .await
        .unwrap()
        .run;
    let thread = started.id;
    let worktree = std::path::PathBuf::from(started.worktree_path.unwrap());
    checkpointed(&mut events, thread, 1).await;
    second_turn(&mut client, &mut events, thread).await;
    super::git(&worktree, &["rm", "-q", "--cached", "a.txt"]);
    std::fs::write(worktree.join(".gitignore"), "a.txt\n").unwrap();
    super::git(&worktree, &["add", ".gitignore"]);
    super::git(&worktree, &["commit", "-q", "-m", "ignore a.txt"]);
    let head = super::git(&worktree, &["rev-parse", "HEAD"]);
    std::fs::write(worktree.join("a.txt"), "mine\n").unwrap();

    let revert = OrchestrationCommand::CheckpointRollback {
        thread_id: thread,
        ordinal: 1,
        restore_files: true,
    };
    let refused = client
        .call::<OrchestrationDispatch>(revert.clone())
        .await
        .unwrap_err();
    assert_eq!(
        refused.parallax_data().unwrap().kind,
        ErrorKind::RevertRefused
    );
    assert!(refused.message.contains("a.txt"), "{}", refused.message);
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 0);
    assert_eq!(super::git(&worktree, &["rev-parse", "HEAD"]), head);
    let file = || std::fs::read_to_string(worktree.join("a.txt")).unwrap();
    assert_eq!(file(), "mine\n");

    std::fs::remove_file(worktree.join("a.txt")).unwrap();
    client.call::<OrchestrationDispatch>(revert).await.unwrap();
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert_eq!(file(), "one\n");
}

#[tokio::test]
async fn reverting_files_commits_the_restored_branch_and_accept_uses_it() {
    let tools = crate::open_pr::Tools::new();
    let dir = crate::support::temp_dir();
    let mut config = crate::support::InProcess::config(dir.path());
    config.backends = Some(fake(three_turns()));
    config.agent_environment = Some(tools.environment());
    let host = Host {
        dir,
        work: crate::support::temp_dir(),
        server: crate::support::InProcess::start(config),
    };
    let path = real_repo(host.work.path(), "accept-revert");
    let origin = crate::open_pr::add_origin(&path, host.work.path());
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let mut events = host.client().await;
    events.subscribe(0, Some(scope(repo.id))).await;
    let started = client
        .call::<ThreadStart>(start_params(Some(repo.id), "one"))
        .await
        .unwrap()
        .run;
    let thread = started.id;
    let branch = started.branch.unwrap();
    let worktree = std::path::PathBuf::from(started.worktree_path.unwrap());
    checkpointed(&mut events, thread, 1).await;
    send(&mut client, thread, "two").await;
    checkpointed(&mut events, thread, 2).await;
    client
        .call::<OrchestrationDispatch>(OrchestrationCommand::CheckpointRollback {
            thread_id: thread,
            ordinal: 1,
            restore_files: true,
        })
        .await
        .unwrap();
    let restored_head = super::git(&worktree, &["rev-parse", "HEAD"]);
    assert_eq!(super::git(&worktree, &["status", "--porcelain"]), "");
    assert!(!super::git(&worktree, &["ls-tree", "--name-only", "HEAD"]).contains("b.txt"));
    // Push and Open PR read this branch HEAD; Accept reads the actor's refreshed commit.
    client
        .call::<parallax_protocol::methods::AgentPush>(parallax_protocol::AgentPushParams {
            run_id: thread,
        })
        .await
        .unwrap();
    assert_eq!(super::git(&origin, &["rev-parse", &branch]), restored_head);
    assert_eq!(
        super::git(&origin, &["show", &format!("{branch}:a.txt")]),
        "one"
    );
    client
        .call::<parallax_protocol::methods::AgentOpenPr>(crate::open_pr::open(
            thread,
            "Restored turn",
            None,
        ))
        .await
        .unwrap();
    assert_eq!(super::git(&origin, &["rev-parse", &branch]), restored_head);
    assert!(
        tools
            .log()
            .iter()
            .any(|call| call.contains("pr create") && call.contains(&branch))
    );
    let accepted = client
        .call::<parallax_protocol::methods::AgentAccept>(parallax_protocol::AgentAcceptParams {
            run_id: thread,
            id: parallax_protocol::AcceptId::generate(),
            commit: Some(restored_head.clone()),
        })
        .await
        .unwrap();
    assert_eq!(accepted.run.diff.unwrap().commit, restored_head);
    assert!(path.join("a.txt").exists());
    assert!(!path.join("b.txt").exists());
    assert_eq!(
        std::fs::read_to_string(path.join("README.md")).unwrap(),
        "hello\n"
    );
}

/// The Changes view's scopes (PLX-694): the branch against its base, uncommitted changes with
/// untracked files, and one commit, in a thread's real worktree.
#[tokio::test]
async fn a_thread_s_branch_uncommitted_changes_and_commits_are_reviewable() {
    let host = Host::start(fake(vec![
        init("review-1"),
        write("a.txt", "one\n"),
        end_turn("Turn 1."),
    ]));
    let path = real_repo(host.work.path(), "review");
    let mut client = host.client().await;
    let repo = client.add(&path).await;
    let mut runs = host.client().await;
    runs.subscribe(0, Some(scope(repo.id))).await;
    let started = client
        .call::<ThreadStart>(start_params(Some(repo.id), "Add a"))
        .await
        .unwrap()
        .run;
    let (thread, folder) = (started.id, started.worktree_path.unwrap());
    let folder = std::path::Path::new(&folder);
    checkpointed(&mut runs, thread, 1).await;

    let review = async |client: &mut Conn, scope| {
        client
            .call::<GitReviewDiff>(ReviewDiffParams {
                thread_id: thread,
                scope,
            })
            .await
            .unwrap()
            .diff
    };
    let branch = review(&mut client, ReviewScope::Branch).await;
    assert!(branch.contains("+one"), "the turn's commit: {branch}");

    let listed = client
        .call::<GitReviewCommits>(ReviewCommitsParams { thread_id: thread })
        .await
        .unwrap();
    assert!(listed.has_base);
    assert_eq!(listed.commits.len(), 1);
    let one = review(
        &mut client,
        ReviewScope::Commit {
            sha: listed.commits[0].sha.clone(),
        },
    )
    .await;
    assert!(one.contains("+one"), "that commit alone: {one}");

    client
        .call::<GitReviewDiff>(ReviewDiffParams {
            thread_id: thread,
            scope: ReviewScope::Commit {
                sha: "--output=/tmp/x".to_owned(),
            },
        })
        .await
        .expect_err("a flag isn't a commit's hash");

    // Nothing is uncommitted once the turn has committed, until a file changes by hand.
    assert_eq!(review(&mut client, ReviewScope::Uncommitted).await, "");
    std::fs::write(folder.join("untracked.txt"), "new\n").unwrap();
    let uncommitted = review(&mut client, ReviewScope::Uncommitted).await;
    assert!(uncommitted.contains("+new"), "untracked too: {uncommitted}");
    let index = std::process::Command::new("git")
        .args(["status", "--porcelain"])
        .current_dir(folder)
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&index.stdout).trim(),
        "?? untracked.txt",
        "the real index isn't touched"
    );
}
