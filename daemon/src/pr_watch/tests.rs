use std::cell::{Cell, RefCell};
use std::time::{Duration, Instant};

use jiff::{SignedDuration, Timestamp};
use tokio_util::sync::CancellationToken;

use super::{
    Change, Check, CheckState, Detail, Merging, Rechecks, Remark, Report, Target, Watch, Watches,
    blockers, compare_may_be_why, evaluate, judged, merge_news, message, parse, still_asked,
    verdict, viewed,
};
use crate::pr_write::Refusal;
use crate::worktree::PrError;
use parallax_protocol::{
    PrCheckState, PrCommentKind, PrDiffSide, PrFileViewed, PrMergeMethod, PrMergeState,
    PrReviewDecision, PrReviewState, PrState, PrStatusCheck, PrStatusFile, PrStatusThread,
};

fn start() -> Timestamp {
    "2026-10-09T10:00:00Z".parse().unwrap()
}

fn check(name: &str, state: CheckState, required: bool) -> Check {
    Check {
        name: name.to_owned(),
        state,
        required,
        url: None,
        run_id: None,
    }
}

fn remark(id: &str, author: &str, minutes: i64) -> Remark {
    Remark {
        id: id.to_owned(),
        author: Some(author.to_owned()),
        body: format!("comment {id}"),
        at: start() + SignedDuration::from_mins(minutes),
        url: None,
        path: None,
        review: None,
    }
}

fn open(checks: Vec<Check>, remarks: Vec<Remark>, mergeable: &str) -> Detail {
    Detail {
        state: "OPEN".to_owned(),
        head_sha: Some("abc1234def".to_owned()),
        base_branch: "develop".to_owned(),
        checks,
        mergeable: mergeable.to_owned(),
        viewer: Some("agent-bot".to_owned()),
        author: Some("ryan".to_owned()),
        remarks,
        ..Detail::default()
    }
}

/// The watch after a first quiet read of the head with `checks` pending.
fn seen(checks: &[Check]) -> Watch {
    let first = evaluate(
        &Watch::new(start()),
        &open(checks.to_vec(), Vec::new(), "MERGEABLE"),
    );
    assert!(first.changes.is_empty(), "{:?}", first.changes);
    first.next
}

#[test]
fn a_check_that_fails_wakes_once_and_a_rerun_that_fails_again_wakes_again() {
    let pending = [check("lint", CheckState::Pending, true)];
    let watch = seen(&pending);
    let failed = vec![check("lint", CheckState::Failed("failure"), true)];
    let report = evaluate(&watch, &open(failed.clone(), Vec::new(), "MERGEABLE"));
    assert_eq!(report.changes, [Change::ChecksFailed(failed.clone())]);
    let again = evaluate(&report.next, &open(failed.clone(), Vec::new(), "MERGEABLE"));
    assert!(again.changes.is_empty(), "told already");
    let rerun = evaluate(
        &again.next,
        &open(pending.to_vec(), Vec::new(), "MERGEABLE"),
    );
    let refailed = evaluate(&rerun.next, &open(failed.clone(), Vec::new(), "MERGEABLE"));
    assert_eq!(refailed.changes, [Change::ChecksFailed(failed)]);
}

#[test]
fn only_someone_elses_new_comments_wake() {
    let watch = seen(&[]);
    let remarks = vec![
        remark("old", "reviewer", -5),
        remark("own", "agent-bot", 1),
        remark("new", "reviewer", 2),
    ];
    let report = evaluate(&watch, &open(Vec::new(), remarks.clone(), "MERGEABLE"));
    assert_eq!(report.changes, [Change::Remarks(vec![remarks[2].clone()])]);
    assert_eq!(report.next.wakes, 1);
    let quiet = evaluate(
        &report.next,
        &open(Vec::new(), remarks.clone(), "MERGEABLE"),
    );
    assert!(quiet.changes.is_empty(), "told already");

    // Another at the same second is told apart by its id; an edit counts as new.
    let mut more = remarks;
    more.push(remark("same-second", "reviewer", 2));
    let mut edited = remark("old", "reviewer", 3);
    edited.body = "edited".to_owned();
    more.push(edited.clone());
    let report = evaluate(&quiet.next, &open(Vec::new(), more, "MERGEABLE"));
    let Change::Remarks(told) = &report.changes[0] else {
        panic!("{:?}", report.changes);
    };
    let ids: Vec<&str> = told.iter().map(|remark| remark.id.as_str()).collect();
    assert_eq!(ids, ["same-second", "old"]);
}

/// GitHub's answer to `QUERY` for a pull request with a bit of everything.
const ANSWER: &str = r#"{"data": {
      "viewer": {"login": "agent-bot"},
      "repository": {"pullRequest": {
        "title": "Add a thing", "body": "Adds it.\n\nLinear: PLX-1",
        "state": "OPEN", "author": {"login": "ryan"}, "baseRefName": "develop",
        "headRefName": "feature/PLX-1-thing", "headRefOid": "abc1234def",
        "mergeable": "CONFLICTING", "isDraft": false,
        "mergeStateStatus": "DIRTY", "reviewDecision": "CHANGES_REQUESTED",
        "files": {"nodes": [{"path": "src/main.rs", "additions": 3, "deletions": 1}]},
        "commits": {"nodes": [{"commit": {"statusCheckRollup": {"contexts": {"nodes": [
          {"__typename": "CheckRun", "name": "lint", "status": "COMPLETED", "conclusion": "FAILURE",
           "detailsUrl": "https://ci/1", "isRequired": true,
           "checkSuite": {"workflowRun": {"databaseId": 42}}},
          {"__typename": "CheckRun", "name": "test", "status": "IN_PROGRESS", "conclusion": null,
           "detailsUrl": null, "isRequired": false, "checkSuite": {"workflowRun": null}},
          {"__typename": "StatusContext", "context": "deploy", "state": "SUCCESS",
           "targetUrl": null, "isRequired": false},
          null
        ]}}}}]},
        "comments": {"nodes": [{"id": "c1", "author": {"login": "reviewer"}, "body": "Looks good",
          "createdAt": "2026-10-09T10:05:00Z", "lastEditedAt": null, "url": "https://gh/c1"}]},
        "reviews": {"nodes": [
          {"id": "r1", "author": {"login": "reviewer"}, "body": "", "state": "COMMENTED",
           "submittedAt": "2026-10-09T10:06:00Z", "lastEditedAt": null, "url": null},
          {"id": "r2", "author": {"login": "reviewer"}, "body": "", "state": "CHANGES_REQUESTED",
           "submittedAt": "2026-10-09T10:07:00Z", "lastEditedAt": null, "url": null}
        ]},
        "reviewThreads": {"nodes": [
          {"id": "th1", "path": "src/main.rs", "isResolved": false, "comments": {"nodes": [
            {"id": "t1", "author": null, "body": "nit", "createdAt": "2026-10-09T10:04:00Z",
             "lastEditedAt": "2026-10-09T10:08:00Z", "url": null}
          ]}},
          {"id": "th2", "path": "src/lib.rs", "isResolved": true, "comments": {"nodes": [
            {"id": "t2", "author": {"login": "reviewer"}, "body": "done", "createdAt":
             "2026-10-09T10:03:00Z", "lastEditedAt": null, "url": null}
          ]}}
        ]}
      }}
    }}"#;

#[test]
fn githubs_answer_reads_into_a_detail() {
    let detail = parse(ANSWER).unwrap();
    assert_eq!(detail.state, "OPEN");
    assert_eq!(detail.title, "Add a thing");
    assert_eq!(detail.body, "Adds it.\n\nLinear: PLX-1");
    assert_eq!(detail.head_branch, "feature/PLX-1-thing");
    assert_eq!(
        detail.files,
        [PrStatusFile {
            path: "src/main.rs".to_owned(),
            additions: 3,
            deletions: 1,
        }]
    );
    assert_eq!(detail.viewer.as_deref(), Some("agent-bot"));
    assert_eq!(detail.mergeable, "CONFLICTING");
    assert_eq!(
        detail.checks,
        [
            Check {
                name: "lint".to_owned(),
                state: CheckState::Failed("failure"),
                required: true,
                url: Some("https://ci/1".to_owned()),
                run_id: Some(42),
            },
            check("test", CheckState::Pending, false),
            check("deploy", CheckState::Passed, false),
        ]
    );
    let ids: Vec<&str> = detail
        .remarks
        .iter()
        .map(|remark| remark.id.as_str())
        .collect();
    assert_eq!(
        ids,
        ["t2", "c1", "r2", "t1"],
        "oldest first; an empty COMMENTED review is skipped"
    );
    assert_eq!(detail.remarks[3].path.as_deref(), Some("src/main.rs"));
    assert_eq!(detail.merge_state, "DIRTY");
    assert_eq!(detail.review_decision.as_deref(), Some("CHANGES_REQUESTED"));
    assert_eq!(
        detail.unresolved,
        [PrStatusThread {
            id: Some("th1".to_owned()),
            path: Some("src/main.rs".to_owned()),
            author: None,
            body: "nit".to_owned(),
            url: None,
        }],
        "a resolved thread is left out"
    );

    let report = evaluate(&Watch::new(start()), &detail);
    let text = message("https://github.com/me/app/pull/1", &detail, &report);
    assert!(
        text.contains("- Checks failed on abc1234:\n  - lint https://ci/1"),
        "{text}"
    );
    assert!(text.contains("  - reviewer: changes_requested"), "{text}");
    assert!(
        text.contains("  - someone on src/main.rs: \"nit\""),
        "{text}"
    );
    assert!(
        text.contains("- The branch now conflicts with develop."),
        "{text}"
    );

    let error =
        parse(r#"{"data": null, "errors": [{"message": "API rate limit exceeded"}]}"#).unwrap_err();
    assert!(error.to_string().contains("rate limit"));
}

#[test]
fn a_pull_request_is_ready_only_when_nothing_holds_it_back() {
    let url = "https://github.com/me/app/pull/1".to_owned();
    let green = vec![Check {
        url: Some("https://ci/2".to_owned()),
        run_id: Some(7),
        ..check("lint", CheckState::Passed, true)
    }];
    let mut detail = open(green.clone(), Vec::new(), "MERGEABLE");
    detail.title = "Add a thing".to_owned();
    detail.head_branch = "feature/PLX-1-thing".to_owned();
    let ready = verdict(url.clone(), detail, 0, true);
    assert!(ready.ready, "{:?}", ready.reasons);
    assert!(ready.watching);
    assert_eq!(ready.title.as_deref(), Some("Add a thing"));
    assert_eq!(ready.body, None, "an empty body is left out");
    assert_eq!(ready.head_branch.as_deref(), Some("feature/PLX-1-thing"));
    assert_eq!(ready.passed, ["lint"]);
    assert_eq!(
        ready.checks,
        [PrStatusCheck {
            name: "lint".to_owned(),
            how: "passed".to_owned(),
            required: true,
            url: Some("https://ci/2".to_owned()),
            run_id: Some(7),
        }]
    );

    let mut held = open(
        vec![
            check("test", CheckState::Pending, false),
            Check {
                url: Some("https://ci/1".to_owned()),
                ..check("lint", CheckState::Failed("timed out"), true)
            },
        ],
        Vec::new(),
        "CONFLICTING",
    );
    held.draft = true;
    held.review_decision = Some("CHANGES_REQUESTED".to_owned());
    held.unresolved = vec![PrStatusThread {
        id: Some("th1".to_owned()),
        path: None,
        author: None,
        body: "nit".to_owned(),
        url: None,
    }];
    let held = verdict(url.clone(), held, 1, false);
    assert!(!held.ready);
    assert_eq!(
        held.reasons,
        [
            "it is a draft",
            "it conflicts with develop",
            "1 commit behind develop",
            "failing: lint",
            "pending: test",
            "1 unresolved review thread",
            "changes requested",
        ]
    );
    assert_eq!(
        held.failing,
        [PrStatusCheck {
            name: "lint".to_owned(),
            how: "timed out".to_owned(),
            required: true,
            url: Some("https://ci/1".to_owned()),
            run_id: None,
        }]
    );

    // Right after a push the head has no checks yet: that is not green.
    let fresh = verdict(
        url.clone(),
        open(Vec::new(), Vec::new(), "UNKNOWN"),
        0,
        false,
    );
    assert_eq!(
        fresh.reasons,
        [
            "GitHub is still working out whether it conflicts",
            "no checks have reported on its head yet",
        ]
    );

    let mut merged = open(green, Vec::new(), "UNKNOWN");
    merged.state = "MERGED".to_owned();
    assert_eq!(verdict(url, merged, 0, false).reasons, ["it is merged"]);
}

#[test]
fn a_read_serves_every_read_of_its_pull_request_for_thirty_seconds() {
    let url = "https://github.com/me/app/pull/1";
    let watches = Watches::default();
    let at = Instant::now();
    watches.share(url, at, &open(Vec::new(), Vec::new(), "MERGEABLE"));

    let later = at + Duration::from_secs(29);
    assert!(watches.shared(url, later).is_some());
    assert!(
        watches
            .shared("https://github.com/me/app/pull/2", later)
            .is_none()
    );
    assert!(watches.shared(url, at + Duration::from_secs(30)).is_none());

    // A status's comparison sticks to the read it compared, and not to a newer head's.
    watches.compared(url, "abc1234def", Ok(2));
    assert_eq!(watches.shared(url, later).unwrap().compared, Some(Ok(2)));
    watches.compared(url, "pushed", Ok(5));
    assert_eq!(watches.shared(url, later).unwrap().compared, Some(Ok(2)));

    // A read that started earlier but finished later doesn't replace a newer one.
    let mut older = open(Vec::new(), Vec::new(), "MERGEABLE");
    older.head_sha = Some("older".to_owned());
    let before = at.checked_sub(Duration::from_secs(1)).unwrap();
    watches.share(url, before, &older);
    assert_eq!(
        watches.shared(url, later).unwrap().head_sha.as_deref(),
        Some("abc1234def")
    );

    // A newer read drops ones too old to share.
    let next = at + Duration::from_secs(31);
    watches.share("https://github.com/me/app/pull/2", next, &Detail::default());
    assert!(!watches.reads().contains_key(url));
}

#[tokio::test]
async fn a_shared_read_never_answers_ready() {
    let url = "https://github.com/me/app/pull/1";
    let green = open(
        vec![check("lint", CheckState::Passed, true)],
        Vec::new(),
        "MERGEABLE",
    );
    // Pushed since the shared read: a new head with no checks yet.
    let mut pushed = green.clone();
    pushed.head_sha = Some("pushed".to_owned());
    pushed.checks.clear();
    let reads = Cell::new(0);
    let fetch = |detail: Detail| {
        let reads = &reads;
        move || {
            reads.set(reads.get() + 1);
            async move { Ok::<_, ()>(detail) }
        }
    };
    let judge = move |detail: Detail| async move { Ok(verdict(url.to_owned(), detail, 0, false)) };

    let result = judged(Some(green.clone()), fetch(pushed.clone()), judge)
        .await
        .unwrap();
    assert!(!result.ready, "judged from the fresh read");
    assert_eq!(result.head_sha.as_deref(), Some("pushed"));
    assert_eq!(reads.get(), 1);

    // A shared read that isn't ready answers alone, and no shared read means one read.
    let result = judged(Some(pushed.clone()), fetch(green.clone()), judge)
        .await
        .unwrap();
    assert!(!result.ready);
    assert_eq!(reads.get(), 1);
    let result = judged(None, fetch(green), judge).await.unwrap();
    assert!(result.ready);
    assert_eq!(reads.get(), 2);
}

#[test]
fn a_field_github_cant_answer_leaves_the_rest_of_the_read() {
    let partial = ANSWER
        .replace(
            r#""checkSuite": {"workflowRun": {"databaseId": 42}}"#,
            r#""checkSuite": {"workflowRun": {"databaseId": null}}"#,
        )
        .replace(
            r#""files": {"nodes": [{"path": "src/main.rs", "additions": 3, "deletions": 1}]}"#,
            r#""files": null"#,
        );
    let partial = format!(
        r#"{}, "errors": [{{"message": "Resource not accessible by integration"}}]}}"#,
        partial.trim_end().strip_suffix('}').unwrap()
    );
    let detail = parse(&partial).unwrap();
    assert_eq!(detail.title, "Add a thing");
    assert!(detail.files.is_empty());
    assert_eq!(detail.checks[0].run_id, None);

    let error = parse(
        r#"{"data": {"viewer": null, "repository": {"pullRequest": null}},
            "errors": [{"message": "Could not resolve to a PullRequest"}]}"#,
    )
    .unwrap_err();
    assert!(error.to_string().contains("Could not resolve"), "{error}");
}

/// [`super::try_merge`] in a sweep of its own that nothing stops.
async fn try_merge<Fetch, Merge>(
    url: &str,
    shared: &Detail,
    fetch: impl Fn() -> Fetch,
    merge: impl FnOnce(String) -> Merge,
) -> Merging
where
    Fetch: Future<Output = Result<Detail, PrError>>,
    Merge: Future<Output = Result<(), Refusal>>,
{
    let stop = CancellationToken::new();
    let known = shared.head_sha.as_deref();
    super::try_merge(url, shared, known, &mut Rechecks::new(&stop), fetch, merge).await
}

#[tokio::test]
async fn merge_when_ready_waits_for_green() {
    let url = "https://github.com/me/app/pull/1";
    let green = Detail {
        merge_state: "CLEAN".to_owned(),
        ..open(
            vec![check("lint", CheckState::Passed, true)],
            Vec::new(),
            "MERGEABLE",
        )
    };
    assert!(blockers(url, &green).is_empty());
    let held = |change: fn(&mut Detail)| {
        let mut detail = green.clone();
        change(&mut detail);
        blockers(url, &detail)
    };
    assert_eq!(
        held(|d| d.checks.push(check("test", CheckState::Pending, false))),
        ["pending: test"]
    );
    assert_eq!(
        held(|d| d.checks[0].state = CheckState::Failed("failure")),
        ["failing: lint"]
    );
    assert_eq!(
        held(|d| d.checks.clear()),
        ["no checks have reported on its head yet"]
    );
    assert_eq!(held(|d| d.draft = true), ["it is a draft"]);
    assert_eq!(
        held(|d| d.review_decision = Some("CHANGES_REQUESTED".to_owned())),
        ["changes requested"]
    );
    assert_eq!(
        held(|d| d.mergeable = "CONFLICTING".to_owned()),
        ["it conflicts with develop"]
    );
    // Behind its base holds a merge only where the base requires an up-to-date branch.
    assert!(held(|d| d.compared = Some(Ok(3))).is_empty());
    assert_eq!(
        held(|d| d.merge_state = "BEHIND".to_owned()),
        ["develop requires it to be up to date"]
    );
    assert_eq!(held(|d| d.merge_state = "BLOCKED".to_owned()).len(), 1);

    let mut pending = green.clone();
    pending.checks[0].state = CheckState::Pending;
    let mut pushed = green.clone();
    pushed.head_sha = Some("pushed".to_owned());
    pushed.checks.clear();
    let reads = Cell::new(0);
    let merges = RefCell::new(Vec::<String>::new());
    let fetch = |detail: &Detail| {
        let (reads, detail) = (&reads, detail.clone());
        move || {
            reads.set(reads.get() + 1);
            let detail = detail.clone();
            async move { Ok(detail) }
        }
    };
    let merge = |answer: fn() -> Result<(), Refusal>| {
        let merges = &merges;
        move |head: String| {
            merges.borrow_mut().push(head);
            async move { answer() }
        }
    };

    // Not green: no fresh read, no merge.
    let waiting = try_merge(url, &pending, fetch(&green), merge(|| Ok(()))).await;
    assert_eq!(waiting, Merging::Waiting(vec!["pending: lint".to_owned()]));
    assert_eq!(reads.get(), 0);
    assert!(merges.borrow().is_empty());

    // Green in a shared read, but pushed since: the fresh read decides, and it isn't green.
    let waiting = try_merge(url, &green, fetch(&pushed), merge(|| Ok(()))).await;
    assert!(matches!(waiting, Merging::Waiting(_)), "{waiting:?}");
    assert_eq!(reads.get(), 1);
    assert!(merges.borrow().is_empty());

    // Green in both: merged, pinned to the head the fresh read judged.
    let done = try_merge(url, &green, fetch(&green), merge(|| Ok(()))).await;
    assert_eq!(done, Merging::Merged("abc1234def".to_owned()));
    assert_eq!(*merges.borrow(), ["abc1234def"]);

    let later = || Err(Refusal::Later("secondary rate limit".to_owned()));
    let refused = || Err(Refusal::Final("Pull request is not mergeable".to_owned()));
    let again = try_merge(url, &green, fetch(&green), merge(later)).await;
    assert_eq!(again, Merging::Later);
    let refused = try_merge(url, &green, fetch(&green), merge(refused)).await;
    assert_eq!(
        refused,
        Merging::Refused("Pull request is not mergeable".to_owned())
    );
}

#[tokio::test]
async fn merge_when_ready_tells_a_merge_made_elsewhere_queued_or_unsure() {
    let url = "https://github.com/me/app/pull/1";
    let green = Detail {
        merge_state: "CLEAN".to_owned(),
        ..open(
            vec![check("lint", CheckState::Passed, true)],
            Vec::new(),
            "MERGEABLE",
        )
    };
    let read = |detail: &Detail| {
        let detail = detail.clone();
        move || {
            let detail = detail.clone();
            async move { Ok(detail) }
        }
    };
    let answer = |answer: fn() -> Result<(), Refusal>| move |_: String| async move { answer() };

    // Another run's merge got there first, before this pass merged or as it did.
    let gone = Detail {
        state: "MERGED".to_owned(),
        ..green.clone()
    };
    let first = try_merge(url, &green, read(&gone), answer(|| Ok(()))).await;
    assert_eq!(first, Merging::AlreadyMerged);
    let raced = || {
        Err(Refusal::Final(
            "Pull request #1 was already merged".to_owned(),
        ))
    };
    let raced = try_merge(url, &green, read(&green), answer(raced)).await;
    assert_eq!(raced, Merging::AlreadyMerged);

    // A merge that ran out of time is told by a read after it.
    let unsure = || Err(Refusal::Unsure("timed out".to_owned()));
    let still_open = try_merge(url, &green, read(&green), answer(unsure)).await;
    assert_eq!(still_open, Merging::Later);
    let landed = try_merge(url, &green, read_twice(&green, &gone), answer(unsure)).await;
    assert_eq!(landed, Merging::Merged("abc1234def".to_owned()));

    // A base with a merge queue queues it rather than merging it.
    let queue = Detail {
        merge_queue: true,
        ..green.clone()
    };
    let queued = try_merge(url, &queue, read(&queue), answer(|| Ok(()))).await;
    assert_eq!(queued, Merging::Queued("abc1234def".to_owned()));
}

/// A fetch that reads `first`, then `then` ever after.
fn read_twice(
    first: &Detail,
    then: &Detail,
) -> impl Fn() -> std::future::Ready<Result<Detail, crate::worktree::PrError>> {
    let reads = Cell::new(0);
    let (first, then) = (first.clone(), then.clone());
    move || {
        reads.set(reads.get() + 1);
        std::future::ready(Ok(if reads.get() == 1 {
            first.clone()
        } else {
            then.clone()
        }))
    }
}

/// [`open`]'s head, as an earlier pass saw it.
const HEAD: Option<&str> = Some("abc1234def");

/// A green pull request, and the same one while GitHub works out whether it can merge.
fn green_and_undecided() -> (Detail, Detail) {
    let checks = vec![check("lint", CheckState::Passed, true)];
    let green = Detail {
        merge_state: "CLEAN".to_owned(),
        ..open(checks, Vec::new(), "MERGEABLE")
    };
    let undecided = Detail {
        mergeable: "UNKNOWN".to_owned(),
        merge_state: "UNKNOWN".to_owned(),
        ..green.clone()
    };
    (green, undecided)
}

/// Runs a merge from `shared` whose fresh reads are `then`, the last one ever after, for a watch
/// whose last pass saw head `known`. Returns what
/// became of it, how long it took, its fresh reads, and the heads it merged.
async fn merge_from(
    rechecks: &mut Rechecks<'_>,
    known: Option<&str>,
    shared: &Detail,
    then: &[&Detail],
) -> (Merging, Duration, usize, Vec<String>) {
    let reads = Cell::new(0);
    let merges = RefCell::new(Vec::new());
    let fetch = || {
        let detail = then[reads.get().min(then.len() - 1)].clone();
        reads.set(reads.get() + 1);
        std::future::ready(Ok(detail))
    };
    let merge = |head: String| {
        merges.borrow_mut().push(head);
        std::future::ready(Ok(()))
    };
    let url = "https://github.com/me/app/pull/1";
    let start = tokio::time::Instant::now();
    let done = super::try_merge(url, shared, known, rechecks, fetch, merge).await;
    (done, start.elapsed(), reads.get(), merges.take())
}

/// PLX-1888: after a merge moves the base, GitHub needs a few seconds to say whether the next pull
/// request still merges, so the same pass reads it again instead of leaving it to the next one.
#[tokio::test(start_paused = true)]
async fn a_merge_waits_a_few_seconds_for_github_to_decide() {
    let secs = Duration::from_secs;
    let stop = CancellationToken::new();
    let mut rechecks = Rechecks::new(&stop);
    let (green, undecided) = green_and_undecided();
    let head = "abc1234def".to_owned();
    let merged = |took, reads| {
        (
            Merging::Merged(head.clone()),
            took,
            reads,
            vec![head.clone()],
        )
    };

    // Undecided in the shared read, then in a fresh one: only a fresh, clean read merges.
    let done = merge_from(&mut rechecks, HEAD, &undecided, &[&undecided, &green]).await;
    assert_eq!(done, merged(secs(6), 2));
    let done = merge_from(&mut rechecks, HEAD, &green, &[&undecided, &green]).await;
    assert_eq!(done, merged(secs(3), 2));

    // Something else holds it: at once when known already, or once GitHub decides.
    let waiting = |reason: &str| Merging::Waiting(vec![reason.to_owned()]);
    let conflicting = Detail {
        mergeable: "CONFLICTING".to_owned(),
        ..undecided.clone()
    };
    let done = merge_from(&mut rechecks, HEAD, &conflicting, &[&green]).await;
    let conflicts = waiting("it conflicts with develop");
    assert_eq!(done, (conflicts, secs(0), 0, Vec::new()));
    let behind = Detail {
        merge_state: "BEHIND".to_owned(),
        ..green.clone()
    };
    let done = merge_from(&mut rechecks, HEAD, &undecided, &[&behind]).await;
    let outdated = waiting("develop requires it to be up to date");
    assert_eq!(done, (outdated, secs(3), 1, Vec::new()));

    // Three more reads at most, and then nothing waits for the rest of the sweep.
    let done = merge_from(&mut rechecks, HEAD, &undecided, &[&undecided]).await;
    assert_eq!(done, (Merging::Deciding, secs(9), 3, Vec::new()));
    let done = merge_from(&mut rechecks, HEAD, &undecided, &[&green]).await;
    assert_eq!(done, (Merging::Deciding, secs(0), 0, Vec::new()));
    let done = merge_from(&mut rechecks, HEAD, &green, &[&green]).await;
    assert_eq!(done, merged(secs(0), 1));

    // A long queue waits 30 s in all.
    let mut rechecks = Rechecks::new(&stop);
    let slow = [&undecided, &undecided, &green];
    for _ in 0..3 {
        let done = merge_from(&mut rechecks, HEAD, &undecided, &slow).await;
        assert_eq!(done, merged(secs(9), 3));
    }
    let done = merge_from(&mut rechecks, HEAD, &undecided, &slow).await;
    assert_eq!(done, (Merging::Deciding, secs(3), 1, Vec::new()));
}

/// Just after a push, one fast check can have passed before the others are listed, so a head no
/// earlier pass saw isn't waited for or merged while GitHub is undecided.
#[tokio::test(start_paused = true)]
async fn a_new_head_is_left_for_the_next_pass_while_github_is_undecided() {
    let secs = Duration::from_secs;
    let stop = CancellationToken::new();
    let mut rechecks = Rechecks::new(&stop);
    let (green, undecided) = green_and_undecided();
    let pushed = |detail: &Detail| Detail {
        head_sha: Some("pushed".to_owned()),
        ..detail.clone()
    };
    let left = |took, reads| (Merging::Deciding, took, reads, Vec::new());

    // New since the last pass, or never seen by one.
    for known in [Some("older"), None] {
        let done = merge_from(&mut rechecks, known, &undecided, &[&green]).await;
        assert_eq!(done, left(secs(0), 0));
    }
    // Pushed during the wait, or before the first fresh read.
    let done = merge_from(&mut rechecks, HEAD, &undecided, &[&pushed(&green)]).await;
    assert_eq!(done, left(secs(3), 1));
    let done = merge_from(&mut rechecks, HEAD, &green, &[&pushed(&undecided)]).await;
    assert_eq!(done, left(secs(0), 1));
}

#[tokio::test(start_paused = true)]
async fn shutdown_ends_the_wait_for_github_to_decide() {
    let stop = CancellationToken::new();
    let mut rechecks = Rechecks::new(&stop);
    let (green, undecided) = green_and_undecided();
    let shutdown = async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        stop.cancel();
    };
    let then = [&green];
    let (done, ()) = tokio::join!(merge_from(&mut rechecks, HEAD, &undecided, &then), shutdown);
    assert_eq!(
        done,
        (Merging::Deciding, Duration::from_secs(1), 0, Vec::new())
    );
}

/// What a pass that read `detail` tells `watch`'s run when its merge came to `outcome`.
fn told(watch: &Watch, detail: &Detail, outcome: Merging) -> Report {
    let url = "https://github.com/me/app/pull/1";
    let mut report = evaluate(watch, detail);
    let ended = merge_news(url, detail, PrMergeMethod::Squash, outcome, &mut report);
    assert_eq!(ended, None);
    report
}

/// While GitHub is undecided, passed checks wake nobody and are told by a later pass, unless they
/// were told before.
#[test]
fn passed_checks_are_told_once_github_decides() {
    let (green, undecided) = green_and_undecided();
    let watch = seen(&[check("lint", CheckState::Pending, true)]);
    let passed = || Change::ChecksPassed {
        count: 1,
        required: true,
    };
    let held = told(&watch, &undecided, Merging::Deciding);
    assert!(held.changes.is_empty(), "{:?}", held.changes);
    let decided = told(&held.next, &green, Merging::Later);
    assert_eq!(decided.changes, [passed()]);
    let again = told(&decided.next, &undecided, Merging::Deciding);
    let after = told(&again.next, &green, Merging::Later);
    assert!(after.changes.is_empty(), "told already");

    // GitHub never decides: told after three passes, once.
    let mut watch = watch;
    for _ in 0..3 {
        let held = told(&watch, &undecided, Merging::Deciding);
        assert!(held.changes.is_empty(), "{:?}", held.changes);
        watch = held.next;
    }
    let late = told(&watch, &undecided, Merging::Deciding);
    assert_eq!(late.changes.len(), 2, "{:?}", late.changes);
    assert_eq!(late.changes[0], passed());
    let after = told(&late.next, &undecided, Merging::Deciding);
    assert!(after.changes.is_empty(), "told already");
}

/// A merge refused because the base moved is told with what holds the next one, or after three
/// refusals of the same head in a row, which end the merge.
#[test]
fn a_merge_refused_because_the_base_moved_is_told() {
    let (green, undecided) = green_and_undecided();
    let refused = || Merging::BaseMoved("Base branch was modified".to_owned());
    let watch = Watch {
        merge: Some(PrMergeMethod::Squash),
        ..evaluate(&seen(&[]), &green).next
    };

    let once = told(&watch, &green, refused());
    assert!(once.changes.is_empty(), "{:?}", once.changes);
    let behind = Detail {
        merge_state: "BEHIND".to_owned(),
        ..green.clone()
    };
    let waiting = || Merging::Waiting(vec!["develop requires it to be up to date".to_owned()]);
    let held = told(&once.next, &behind, waiting());
    let [Change::Merge(line)] = held.changes.as_slice() else {
        panic!("{:?}", held.changes);
    };
    assert!(line.contains("up to date"), "{line}");
    let after = told(&held.next, &behind, waiting());
    assert!(after.changes.is_empty(), "told already");

    // An undecided pass between two refusals doesn't start the count over.
    let twice = told(&once.next, &green, refused());
    let between = told(&twice.next, &undecided, Merging::Deciding);
    assert!(between.changes.is_empty(), "{:?}", between.changes);
    assert!(between.next.merge.is_some());
    let thrice = told(&between.next, &green, refused());
    let [Change::Merge(line)] = thrice.changes.as_slice() else {
        panic!("{:?}", thrice.changes);
    };
    assert!(line.contains("3 times in a row"), "{line}");
    assert_eq!(thrice.next.merge, None);

    // A new head does.
    let pushed = Detail {
        head_sha: Some("pushed".to_owned()),
        ..green
    };
    let first = told(&twice.next, &pushed, refused());
    assert!(first.changes.is_empty(), "{:?}", first.changes);
    assert_eq!(first.next.refusals, 1);
}

/// An unwatch, or another `merge_when_ready`, since the pass read the watch stops its merge.
#[tokio::test]
async fn a_watch_that_ended_or_changed_during_a_pass_isnt_merged() {
    use crate::agents::orchestrator::tests::orchestrator;

    let dir = tempfile::tempdir().unwrap();
    let daemon = crate::server::Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
    let (_, run) = orchestrator(&daemon, Some("/src/app")).await;
    let url = "https://github.com/o/r/pull/1";
    let asks = |method| Watch {
        merge: Some(method),
        ..Watch::new(start())
    };
    let target = Target {
        run: run.into(),
        watch: asks(PrMergeMethod::Squash),
        ended: false,
    };
    for (method, asked) in [
        (PrMergeMethod::Squash, true),
        (PrMergeMethod::Rebase, false),
    ] {
        let payload = serde_json::to_string(&asks(method)).unwrap();
        crate::threads::store(&daemon, move |db| {
            db.put_pr_watch(run.into(), url, &payload)
                .map_err(|e| crate::store::store_error(&e))
        })
        .await
        .unwrap();
        assert_eq!(still_asked(&daemon, url, &target).await, asked);
    }
    let unwatched = parallax_protocol::PrViewParams {
        run_id: run,
        url: url.to_owned(),
    };
    super::unwatch(&daemon, unwatched).await.unwrap();
    assert!(!still_asked(&daemon, url, &target).await);
}

/// Jobs behind `needs:` aren't checks until they start, so after the first wave every listed
/// check can pass while the workflow still runs: its check suite holds the merge.
#[tokio::test]
async fn merge_when_ready_waits_for_a_running_workflow() {
    let url = "https://github.com/me/app/pull/1";
    let suites = |status: &str| {
        with_suites(&format!(
            r#"{{"nodes": [
              {{"status": "{status}", "workflowRun": {{"databaseId": 42}}}},
              {{"status": "QUEUED", "workflowRun": null}}
            ]}}"#
        ))
    };
    let running = parse(&suites("IN_PROGRESS")).unwrap();
    assert!(running.actions_hold.is_some());
    assert!(
        running
            .checks
            .iter()
            .all(|check| check.state == CheckState::Passed)
    );
    let merges = Cell::new(0);
    let merge = |_head: String| {
        merges.set(merges.get() + 1);
        async { Ok(()) }
    };
    let held = try_merge(url, &running, || async { Ok(running.clone()) }, merge).await;
    assert_eq!(
        held,
        Merging::Waiting(vec![
            "a GitHub Actions workflow on its head is still running".to_owned()
        ])
    );
    assert_eq!(merges.get(), 0);

    // Done, with an app's suite left queued: that one never holds it.
    let done = parse(&suites("COMPLETED")).unwrap();
    assert_eq!(done.actions_hold, None);
    let finished = try_merge(url, &done, || async { Ok(done.clone()) }, merge).await;
    assert_eq!(finished, Merging::Merged("abc1234def".to_owned()));
}

/// [`ANSWER`] made green: mergeable, clean, every listed check passed, nothing unresolved, as
/// after a workflow's first wave of jobs. Its commit has no `checkSuites`.
fn first_wave() -> String {
    ANSWER
        .replace(
            r#""mergeable": "CONFLICTING""#,
            r#""mergeable": "MERGEABLE""#,
        )
        .replace(
            r#""mergeStateStatus": "DIRTY""#,
            r#""mergeStateStatus": "CLEAN""#,
        )
        .replace(
            r#""reviewDecision": "CHANGES_REQUESTED""#,
            r#""reviewDecision": null"#,
        )
        .replace(r#""state": "CHANGES_REQUESTED""#, r#""state": "COMMENTED""#)
        .replace(r#""isResolved": false"#, r#""isResolved": true"#)
        .replace(r#""conclusion": "FAILURE""#, r#""conclusion": "SUCCESS""#)
        .replace(
            r#""status": "IN_PROGRESS", "conclusion": null"#,
            r#""status": "COMPLETED", "conclusion": "SUCCESS""#,
        )
}

/// [`first_wave`] with its head's `checkSuites` as `suites`, JSON.
fn with_suites(suites: &str) -> String {
    first_wave().replace(
        r#""commit": {"statusCheckRollup""#,
        &format!(r#""commit": {{"checkSuites": {suites}, "statusCheckRollup""#),
    )
}

/// The check-suite gate fails closed: suites GitHub left out, or more than one page of them,
/// hold a merge as a running workflow does.
#[tokio::test]
async fn merge_when_ready_holds_when_it_cant_read_every_suite() {
    let url = "https://github.com/me/app/pull/1";
    let done = r#"{"status": "COMPLETED", "workflowRun": {"databaseId": 1}}"#;
    let many = vec![done; 50].join(", ");
    for (answer, reason) in [
        (first_wave(), "GitHub didn't list its head's check suites"),
        (
            with_suites(&format!(
                r#"{{"pageInfo": {{"hasNextPage": true}}, "nodes": [{done}]}}"#
            )),
            "its head has more than 50 check suites, more than Parallax reads",
        ),
        (
            with_suites(&format!(
                r#"{{"pageInfo": {{"hasNextPage": false}}, "nodes": [{many}]}}"#
            )),
            "its head has more than 50 check suites, more than Parallax reads",
        ),
    ] {
        let detail = parse(&answer).unwrap();
        let merges = Cell::new(0);
        let merge = |_: String| {
            merges.set(merges.get() + 1);
            async { Ok(()) }
        };
        let held = try_merge(url, &detail, || async { Ok(detail.clone()) }, merge).await;
        assert_eq!(held, Merging::Waiting(vec![reason.to_owned()]));
        assert_eq!(merges.get(), 0);
    }
}

#[test]
fn a_watch_stored_before_merge_when_ready_still_reads() {
    let stored = serde_json::to_string(&Watch::new(start())).unwrap();
    assert!(!stored.contains("merge"), "{stored}");
    let read: Watch = serde_json::from_str(&stored).unwrap();
    assert_eq!(read.merge, None);

    // Before PLX-1888 it had no counts either.
    let mut older: serde_json::Value = serde_json::from_str(&stored).unwrap();
    let fields = older.as_object_mut().unwrap();
    assert!(fields.remove("held").is_some() && fields.remove("refusals").is_some());
    assert_eq!(serde_json::from_value::<Watch>(older).unwrap(), read);
}

/// GitHub's answer to `QUERY` with everything `pr/view` reads (PLX-1151).
const FULL: &str = r#"{"data": {
      "viewer": {"login": "agent-bot"},
      "rateLimit": {"remaining": 4990, "resetAt": "2026-10-09T11:00:00Z"},
      "repository": {
        "mergeCommitAllowed": false, "squashMergeAllowed": true, "rebaseMergeAllowed": true,
        "pullRequest": {
          "id": "PR_9", "number": 7, "url": "https://github.com/me/app/pull/7", "title": "Add a thing",
          "body": "Adds it.", "state": "OPEN", "isDraft": false,
          "createdAt": "2026-10-09T09:00:00Z", "updatedAt": "2026-10-09T10:09:00Z",
          "closedAt": null, "mergedAt": null, "mergedBy": null,
          "mergeStateStatus": "BLOCKED", "reviewDecision": "CHANGES_REQUESTED",
          "author": {"login": "ryan", "avatarUrl": "https://avatars/ryan"},
          "baseRefName": "develop", "headRefName": "feature/PLX-7-thing",
          "headRefOid": "abc1234def", "headRepository": {"nameWithOwner": "me/app"},
          "mergeable": "MERGEABLE", "isMergeQueueEnabled": false,
          "additions": 3, "deletions": 1, "changedFiles": 1,
          "autoMergeRequest": {"mergeMethod": "SQUASH"},
          "labels": {"nodes": [{"name": "daemon", "color": "0e8a16"}]},
          "reviewRequests": {"nodes": [
            {"requestedReviewer": {"login": "rev"}},
            {"requestedReviewer": {"name": "docs"}},
            {"requestedReviewer": null}
          ]},
          "files": {"nodes": [
            {"path": "src/main.rs", "additions": 3, "deletions": 1, "viewerViewedState": "DISMISSED"},
            {"path": "src/lib.rs", "additions": 1, "deletions": 0, "viewerViewedState": "VIEWED"},
            {"path": "README.md", "additions": 1, "deletions": 0, "viewerViewedState": "UNVIEWED"},
            {"path": "new.md", "additions": 1, "deletions": 0}
          ]},
          "history": {"nodes": [
            {"commit": {"oid": "abc1234def", "messageHeadline": "feat: a thing",
              "committedDate": "2026-10-09T09:58:00Z",
              "author": {"name": "Ryan", "user": {"login": "ryan"}}}},
            {"commit": {"oid": "fff0000", "messageHeadline": "fix: it",
              "committedDate": "2026-10-09T09:59:00Z", "author": {"name": "Ann", "user": null}}}
          ]},
          "commits": {"nodes": [{"commit": {
            "checkSuites": {"pageInfo": {"hasNextPage": false}, "nodes": []},
            "statusCheckRollup": {"contexts": {"nodes": [
              {"__typename": "CheckRun", "name": "lint", "status": "COMPLETED",
               "conclusion": "FAILURE", "detailsUrl": "https://ci/1", "databaseId": 501,
               "startedAt": "2026-10-09T10:01:00Z", "completedAt": "2026-10-09T10:03:00Z",
               "isRequired": true,
               "checkSuite": {"workflowRun": {"databaseId": 42, "workflow": {"name": "CI"}}}},
              {"__typename": "CheckRun", "name": "docs", "status": "COMPLETED",
               "conclusion": "SKIPPED", "detailsUrl": "", "databaseId": 502,
               "startedAt": null, "completedAt": null, "isRequired": false,
               "checkSuite": {"workflowRun": {"databaseId": 42, "workflow": {"name": "CI"}}}},
              {"__typename": "CheckRun", "name": "app", "status": "QUEUED", "conclusion": null,
               "detailsUrl": null, "databaseId": 900, "isRequired": false,
               "checkSuite": {"workflowRun": null}},
              {"__typename": "StatusContext", "context": "deploy", "state": "SUCCESS",
               "targetUrl": "https://deploy/1", "createdAt": "2026-10-09T10:02:00Z",
               "isRequired": false}
            ]}}
          }}]},
          "comments": {"nodes": [
            {"id": "IC_1", "author": {"login": "bot", "avatarUrl": "https://avatars/bot"},
             "body": "Deployed.", "createdAt": "2026-10-09T10:05:00Z", "lastEditedAt": null,
             "url": "https://github.com/me/app/pull/7#issuecomment-1"}
          ]},
          "reviews": {"nodes": [
            {"id": "PRR_1", "author": {"login": "rev", "avatarUrl": "https://avatars/rev"},
             "body": "Please split it.", "state": "CHANGES_REQUESTED",
             "submittedAt": "2026-10-09T10:04:00Z", "lastEditedAt": null,
             "url": "https://github.com/me/app/pull/7#pullrequestreview-1"},
            {"id": "PRR_2", "author": {"login": "rev"}, "body": "draft", "state": "PENDING",
             "submittedAt": null, "lastEditedAt": null, "url": null}
          ]},
          "reviewThreads": {"pageInfo": {"hasPreviousPage": true}, "nodes": [
            {"id": "PRRT_1", "path": "src/main.rs", "line": 12, "originalLine": 10,
             "diffSide": "LEFT", "isOutdated": false, "isResolved": false, "comments": {
              "pageInfo": {"hasNextPage": true}, "nodes": [
              {"id": "PRRC_1", "author": {"login": "rev", "avatarUrl": "https://avatars/rev"},
               "body": "nit", "createdAt": "2026-10-09T10:04:00Z", "lastEditedAt": null,
               "url": "https://github.com/me/app/pull/7#discussion_r1",
               "diffHunk": "@@ -8,3 +8,5 @@ fn main() {"},
              {"id": "PRRC_2", "author": null, "body": "fixed", "createdAt":
               "2026-10-09T10:06:00Z", "lastEditedAt": null, "url": null,
               "diffHunk": "@@ -8,3 +8,5 @@ fn main() {"}
            ]}},
            {"id": "PRRT_2", "path": "src/lib.rs", "line": null, "originalLine": 4,
             "isOutdated": true, "isResolved": true, "comments": {"nodes": [
              {"id": "PRRC_3", "author": {"login": "rev"}, "body": "done", "createdAt":
               "2026-10-09T10:03:00Z", "lastEditedAt": null, "url": null, "diffHunk": "@@"}
            ]}}
          ]}
        }
      }
    }}"#;

#[test]
fn githubs_answer_reads_into_what_pr_view_serves() {
    let detail = parse(FULL).unwrap();
    assert_eq!(detail.head_repo.as_deref(), Some("me/app"));
    let pr = viewed("https://github.com/me/app/pull/7", detail, Some(3)).unwrap();
    assert_eq!((pr.number, pr.repo.as_str()), (7, "me/app"));
    assert_eq!(pr.state, PrState::Open);
    assert_eq!(pr.author, "ryan");
    assert_eq!(pr.head_sha.as_deref(), Some("abc1234def"));
    assert_eq!(pr.review_decision, Some(PrReviewDecision::ChangesRequested));
    assert_eq!(pr.mergeable, Some(true));
    assert_eq!(pr.merge_state, Some(PrMergeState::Blocked));
    assert_eq!(pr.auto_merge, Some(PrMergeMethod::Squash));
    assert_eq!(
        pr.merge_methods,
        [PrMergeMethod::Squash, PrMergeMethod::Rebase]
    );
    assert_eq!(pr.labels, ["daemon"]);
    assert_eq!(pr.label_colors[0].color, "0e8a16");
    assert_eq!(pr.review_requests, ["rev", "docs"]);
    let commits: Vec<_> = pr
        .commits
        .iter()
        .map(|commit| (commit.oid.as_str(), commit.author.as_str()))
        .collect();
    assert_eq!(commits, [("abc1234def", "ryan"), ("fff0000", "Ann")]);
    assert_eq!(pr.behind_by, Some(3));
    assert_eq!(pr.ready, Some(false));
    assert_eq!(
        pr.reasons,
        [
            "3 commits behind develop",
            "failing: lint",
            "pending: app",
            "1 unresolved review thread",
            "changes requested"
        ]
    );
}

/// The `pr/view` that [`FULL`] reads into, with its head 3 commits behind its base.
fn full() -> parallax_protocol::PullRequest {
    viewed(
        "https://github.com/me/app/pull/7",
        parse(FULL).unwrap(),
        Some(3),
    )
    .unwrap()
}

#[test]
fn pr_view_s_checks_carry_whether_required_and_their_run_and_job() {
    let pr = full();
    let checks: Vec<_> = pr
        .checks
        .iter()
        .map(|check| {
            (
                check.name.as_str(),
                check.state,
                check.required,
                check.run_id,
                check.job_id,
            )
        })
        .collect();
    assert_eq!(
        checks,
        [
            ("lint", PrCheckState::Failed, true, Some(42), Some(501)),
            ("docs", PrCheckState::Skipped, false, Some(42), Some(502)),
            ("app", PrCheckState::Pending, false, None, None),
            ("deploy", PrCheckState::Passed, false, None, None),
        ],
        "only an Actions check run is a job"
    );
    assert_eq!(pr.checks[0].workflow.as_deref(), Some("CI"));
    assert_eq!(pr.checks[0].conclusion.as_deref(), Some("failure"));
    assert_eq!(pr.checks[1].url, None, "an empty link is none");
    assert_eq!(
        pr.checks[3].started_at,
        Some("2026-10-09T10:02:00Z".parse().unwrap())
    );
    assert_eq!(pr.checks_state, Some(PrCheckState::Failed));
}

/// FULL with its reviews and review threads as `reviews` and `threads`.
fn with_review_threads(reviews: &str, threads: &str) -> Detail {
    let mut json: serde_json::Value = serde_json::from_str(FULL).unwrap();
    let pr = json.pointer_mut("/data/repository/pullRequest").unwrap();
    pr["reviews"] =
        serde_json::json!({ "nodes": serde_json::from_str::<serde_json::Value>(reviews).unwrap() });
    pr["reviewThreads"] =
        serde_json::json!({ "nodes": serde_json::from_str::<serde_json::Value>(threads).unwrap() });
    parse(&json.to_string()).unwrap()
}

const PENDING_THREADS: &str = r#"[
  {"id": "PRRT_mine", "path": "a.rs", "line": 9, "startLine": 7, "diffSide": "LEFT",
   "subjectType": "LINE", "comments": {"nodes": [
     {"id": "PRRC_mine", "author": {"login": "me"}, "body": "soon",
      "createdAt": "2026-10-09T10:04:00Z", "state": "PENDING",
      "pullRequestReview": {"id": "PRR_mine"}}
  ]}},
  {"id": "PRRT_file", "path": "b.rs", "line": 1, "diffSide": "RIGHT", "subjectType": "FILE",
   "comments": {"nodes": [
     {"id": "PRRC_file", "author": {"login": "me"}, "body": "whole file",
      "createdAt": "2026-10-09T10:04:00Z", "state": "PENDING",
      "pullRequestReview": {"id": "PRR_mine"}}
  ]}},
  {"id": "PRRT_one", "path": "c.rs", "line": 3, "startLine": 3, "diffSide": "LEFT",
   "subjectType": "LINE", "comments": {"nodes": [
     {"id": "PRRC_one", "author": {"login": "rev"}, "body": "sent",
      "createdAt": "2026-10-09T10:04:00Z", "state": "SUBMITTED",
      "pullRequestReview": {"id": "PRR_old"}}
  ]}},
  {"id": "PRRT_gone", "path": "d.rs", "line": 3, "diffSide": "RIGHT", "subjectType": "LINE",
   "comments": {"nodes": [
     {"id": "PRRC_gone", "author": {"login": "me"}, "body": "discarded",
      "createdAt": "2026-10-09T10:04:00Z", "state": "PENDING",
      "pullRequestReview": {"id": "PRR_discarded"}}
  ]}}
]"#;

const PENDING_REVIEW: &str = r#"[{"id": "PRR_mine", "author": {"login": "me"}, "body": "",
  "state": "PENDING"}]"#;

#[test]
fn pr_view_shows_the_viewer_s_pending_review_and_drops_a_discarded_one() {
    let pr = viewed(
        "https://github.com/me/app/pull/7",
        with_review_threads(PENDING_REVIEW, PENDING_THREADS),
        Some(0),
    )
    .unwrap();
    assert_eq!(pr.pending_review_id.as_deref(), Some("PRR_mine"));
    let ids: Vec<_> = pr.review_threads.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(
        ids,
        ["PRRT_mine", "PRRT_file", "PRRT_one"],
        "not the discarded one"
    );
    let mine = &pr.review_threads[0];
    assert!(mine.comments[0].pending);
    assert_eq!(
        (mine.line, mine.start_line, mine.side),
        (Some(9), Some(7), Some(PrDiffSide::Left))
    );
    assert_eq!(pr.review_threads[1].line, None, "on the whole file");
    let sent = &pr.review_threads[2];
    assert!(!sent.comments[0].pending);
    assert_eq!(sent.start_line, None, "a one-line thread has no range");
}

#[test]
fn agents_hear_nothing_of_a_pending_comment() {
    let detail = with_review_threads(PENDING_REVIEW, PENDING_THREADS);
    let unresolved: Vec<_> = detail
        .unresolved
        .iter()
        .filter_map(|thread| thread.id.as_deref())
        .collect();
    assert_eq!(unresolved, ["PRRT_one"]);
    assert_eq!(
        detail.remarks.len(),
        2,
        "the sent comment and FULL's other one"
    );
}

#[test]
fn pr_view_says_which_files_the_reviewer_viewed() {
    let pr = full();
    let viewed: Vec<_> = pr.files.iter().map(|file| file.viewed).collect();
    assert_eq!(
        viewed,
        [
            Some(PrFileViewed::Dismissed),
            Some(PrFileViewed::Viewed),
            Some(PrFileViewed::Unviewed),
            None,
        ]
    );
    assert_eq!(pr.node_id.as_deref(), Some("PR_9"));
}

#[test]
fn pr_view_s_comments_and_review_threads_carry_their_ids() {
    let pr = full();
    let comments: Vec<_> = pr
        .comments
        .iter()
        .map(|comment| (comment.id.as_deref(), comment.kind, comment.url.is_some()))
        .collect();
    assert_eq!(
        comments,
        [
            (Some("PRR_1"), Some(PrCommentKind::Review), true),
            (Some("IC_1"), Some(PrCommentKind::Comment), true),
        ],
        "oldest first, without the pending review"
    );
    assert_eq!(
        pr.comments[0].avatar_url.as_deref(),
        Some("https://avatars/rev")
    );
    assert_eq!(pr.reviews.len(), 1);
    assert_eq!(pr.reviews[0].state, PrReviewState::ChangesRequested);

    let open = &pr.review_threads[0];
    assert_eq!(
        (
            open.id.as_str(),
            open.line,
            open.is_resolved,
            open.is_outdated
        ),
        ("PRRT_1", Some(12), false, false)
    );
    assert_eq!(open.side, Some(PrDiffSide::Left));
    assert_eq!(
        open.diff_hunk.as_deref(),
        Some("@@ -8,3 +8,5 @@ fn main() {")
    );
    let replies: Vec<_> = open
        .comments
        .iter()
        .map(|comment| (comment.id.as_str(), comment.author.as_str()))
        .collect();
    assert_eq!(replies, [("PRRC_1", "rev"), ("PRRC_2", "ghost")]);
    let resolved = &pr.review_threads[1];
    assert_eq!(
        (resolved.line, resolved.is_resolved, resolved.is_outdated),
        (Some(4), true, true),
        "an outdated thread keeps the line it was written on"
    );
    assert!(pr.review_threads_truncated, "older threads are on GitHub");
    assert_eq!(
        (open.truncated, resolved.truncated),
        (true, false),
        "only the thread GitHub has more comments on says so"
    );
}

#[test]
fn a_failed_compare_isn_t_ready_and_is_kept_for_the_read() {
    let url = "https://github.com/me/app/pull/7";
    let pr = viewed(url, parse(FULL).unwrap(), None).unwrap();
    assert_eq!(pr.behind_by, None);
    assert_eq!(pr.ready, Some(false));
    assert!(
        pr.reasons
            .iter()
            .any(|reason| reason.starts_with("couldn't tell how far it is behind")),
        "{:?}",
        pr.reasons
    );

    let watches = Watches::default();
    let at = Instant::now();
    watches.share(url, at, &parse(FULL).unwrap());
    watches.compared(url, "abc1234def", Err("ref: null".to_owned()));
    assert_eq!(
        watches.shared(url, at).unwrap().compared,
        Some(Err("ref: null".to_owned())),
        "the next caller within the read's 30 s doesn't compare again"
    );
}

#[test]
fn only_a_failure_the_comparison_may_have_caused_is_read_again() {
    let failed = |why: &str| PrError::Gh(format!("`gh api graphql` failed: {why}"));
    for why in [
        "gh: Could not resolve head ref 'refs/pull/7/head'.",
        "gh: Something went wrong while executing your query. This may be the result of a timeout.",
        "gh: HTTP 502",
    ] {
        assert!(compare_may_be_why(&failed(why)), "{why}");
    }
    for error in [
        PrError::GhUnavailable("GitHub CLI isn't signed in on the host".to_owned()),
        PrError::Gh("`gh api graphql` timed out after 300s".to_owned()),
        PrError::Gh("could not run gh: Too many open files".to_owned()),
        failed("gh: Bad credentials (HTTP 401)"),
        failed("gh: Resource protected by organization SAML enforcement."),
        failed("gh: API rate limit already exceeded for user ID 1."),
        failed("gh: You have exceeded a secondary rate limit."),
        failed("Post \"https://api.github.com/graphql\": dial tcp 1.2.3.4:443: i/o timeout"),
        failed("gh: Could not resolve to a PullRequest with the number of 7."),
    ] {
        assert!(!compare_may_be_why(&error), "{error}");
    }
}

#[test]
fn an_answer_without_what_pr_view_needs_still_serves_the_watches() {
    let detail = parse(ANSWER).unwrap();
    assert!(detail.view.is_none());
    let error = viewed("https://github.com/me/app/pull/1", detail, None).unwrap_err();
    assert!(error.to_string().contains("left out"), "{error}");
}

/// 0093: news from a pull request an archived orchestrator watches brings its thread back,
/// naming the pull request.
#[tokio::test]
async fn a_watch_wakes_an_archived_orchestrator_thread() {
    use crate::agents::orchestrator::tests::{archive, orchestrator, reason, thread};

    let dir = tempfile::tempdir().unwrap();
    let daemon =
        crate::server::Daemon::for_tests(dir.path(), 10, std::time::Duration::from_secs(90));
    let (_, run) = orchestrator(&daemon, Some("/src/app")).await;
    archive(&daemon, run, true).await;
    let url = "https://github.com/o/r/pull/1";
    let watch = Watch::new(start());
    let payload = serde_json::to_string(&watch).unwrap();
    crate::threads::store(&daemon, move |db| {
        db.put_pr_watch(run.into(), url, &payload)
            .map_err(|e| crate::store::store_error(&e))?;
        let next = Some(Watch::new(start()));
        let text = Some("A check failed.".to_owned());
        super::record_job(db, run.into(), url, (start(), None), next, text)
    })
    .await
    .unwrap();
    let woken = thread(&daemon, run).await;
    assert!(!woken.archived);
    assert_eq!(
        reason(&woken),
        Some(parallax_protocol::WakeReason::PullRequest {
            url: url.to_owned()
        })
    );
}

/// PLX-1247: a watch's update is hidden from the thread it wakes.
#[tokio::test]
async fn a_watchs_wake_is_hidden() {
    use crate::agents::orchestrator::tests::orchestrator;

    let dir = tempfile::tempdir().unwrap();
    let daemon =
        crate::server::Daemon::for_tests(dir.path(), 10, std::time::Duration::from_secs(90));
    let (_, run) = orchestrator(&daemon, Some("/src/app")).await;
    let url = "https://github.com/o/r/pull/1";
    let payload = serde_json::to_string(&Watch::new(start())).unwrap();
    crate::threads::store(&daemon, move |db| {
        db.put_pr_watch(run.into(), url, &payload)
            .map_err(|e| crate::store::store_error(&e))?;
        let next = Some(Watch::new(start()));
        let text = Some("A check failed.".to_owned());
        super::record_job(db, run.into(), url, (start(), None), next, text)
    })
    .await
    .unwrap();
    let effect: String = rusqlite::Connection::open(dir.path().join("plxd.sqlite3"))
        .unwrap()
        .query_row(
            "SELECT payload FROM effects ORDER BY rowid DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(effect.contains(r#""hidden":true"#), "{effect}");
}

/// 0093: a watch held by a run that Start over replaced still brings the orchestrator's thread
/// back, since the watch stays with the run that made it.
#[tokio::test]
async fn a_replaced_runs_watch_wakes_the_orchestrators_thread() {
    use crate::agents::orchestrator::tests::{archive, orchestrator, replace, thread};

    let dir = tempfile::tempdir().unwrap();
    let daemon =
        crate::server::Daemon::for_tests(dir.path(), 10, std::time::Duration::from_secs(90));
    let (id, old) = orchestrator(&daemon, Some("/src/app")).await;
    let new = replace(&daemon, id).await;
    archive(&daemon, new, true).await;
    let url = "https://github.com/o/r/pull/1";
    let payload = serde_json::to_string(&Watch::new(start())).unwrap();
    crate::threads::store(&daemon, move |db| {
        db.put_pr_watch(old.into(), url, &payload)
            .map_err(|e| crate::store::store_error(&e))?;
        let next = Some(Watch::new(start()));
        let text = Some("A check failed.".to_owned());
        super::record_job(db, old.into(), url, (start(), None), next, text)
    })
    .await
    .unwrap();
    assert!(!thread(&daemon, new).await.archived);
}

/// 0093: archiving an orchestrator's thread keeps its watches, current run's or replaced run's,
/// and archiving any other thread ends them.
#[tokio::test]
async fn only_an_orchestrators_watch_outlives_its_archived_thread() {
    use crate::agents::orchestrator::tests::{archive, orchestrator, plain_thread, replace};

    let dir = tempfile::tempdir().unwrap();
    let daemon =
        crate::server::Daemon::for_tests(dir.path(), 10, std::time::Duration::from_secs(90));
    let (id, old) = orchestrator(&daemon, Some("/src/app")).await;
    archive(&daemon, old, true).await;
    let new = replace(&daemon, id).await;
    archive(&daemon, new, true).await;
    let plain = plain_thread(&daemon).await;
    archive(&daemon, plain, true).await;
    let ended = crate::threads::store(&daemon, move |db| {
        Ok([
            super::watch_ended(db, old.into())?,
            super::watch_ended(db, new.into())?,
            super::watch_ended(db, plain.into())?,
        ])
    })
    .await
    .unwrap();
    assert_eq!(ended, [false, false, true]);
}
