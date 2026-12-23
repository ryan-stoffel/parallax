//! `thread/search` and threads attached to a message as context (PLX-372, decision 0047).

use parallax_protocol::{AgentOutputItem, ModelRef};

use super::*;

/// The prompts [`Other`] got, and whether each resumed a session.
type Prompts = Arc<Mutex<Vec<(String, bool)>>>;

/// A host whose one backend is [`Other`] running [`editing`], recording each prompt it gets.
fn recording() -> (Host, Prompts) {
    let prompts = Arc::new(Mutex::new(Vec::new()));
    let mut backends = BackendRegistry::new();
    backends.register(
        Provider::Anthropic,
        Arc::new(Other::new(fake_backend(editing()), &prompts)),
    );
    (Host::start(backends), prompts)
}

/// `thread/start` params for a thread with no repo on [`Other`]'s account.
fn on_other(prompt: &str) -> ThreadStartParams {
    ThreadStartParams {
        account: Some(AccountChoice::Subscription {
            backend: "other".to_owned(),
        }),
        ..start_params(None, prompt)
    }
}

fn completed(run: RunId) -> impl FnMut(&EventsEventParams) -> bool {
    move |event| {
        matches!(
            &event.event,
            ParallaxEvent::AgentUpdated { run_id, state }
                if *run_id == run && state.status == AgentStatus::Completed
        )
    }
}

impl Conn {
    /// Starts a thread with no repo and waits for its agent to finish.
    async fn finished_thread(&mut self, params: ThreadStartParams) -> RunId {
        let run = params.run_id;
        let started = self.call::<ThreadStart>(params).await.unwrap();
        self.subscribe(0, Some(scope(started.thread.repo))).await;
        self.until(completed(run)).await;
        run
    }

    /// Every `turnStarted` item `run` logged, oldest first.
    async fn turns_started(&mut self, run: RunId) -> Vec<AgentOutputItem> {
        let events = self
            .call::<AgentEvents>(AgentEventsParams {
                before: None,
                run_id: run,
                after: 0,
                limit: None,
            })
            .await
            .unwrap()
            .events;
        events
            .into_iter()
            .filter_map(|logged| match logged.event {
                ParallaxEvent::AgentOutput { items, .. } => Some(items),
                _ => None,
            })
            .flatten()
            .filter(|item| matches!(item, AgentOutputItem::TurnStarted { .. }))
            .collect()
    }
}

fn started_with(text: Option<&str>, threads: Vec<RunId>) -> impl Fn(&AgentOutputItem) -> bool {
    move |item| {
        matches!(item, AgentOutputItem::TurnStarted { text: t, threads: th, .. }
            if t.as_deref() == text && *th == threads)
    }
}

/// A named computer and a thread on another computer reach the CLI ahead of the user's text, as
/// references it can act on (0101), and the transcript keeps them beside the user's own words.
#[tokio::test]
async fn a_named_computer_and_a_remote_thread_go_ahead_of_the_message() {
    let (host, prompts) = recording();
    let mut client = host.client().await;
    let computer = "a".repeat(43);
    let remote_thread = RunId::generate();
    let params = ThreadStartParams {
        computers: vec![computer.clone()],
        remote_threads: vec![parallax_protocol::RemoteThreadRef {
            computer: computer.clone(),
            run_id: remote_thread,
            title: "The \"flaky\" one".to_owned(),
        }],
        ..on_other("Hand it over")
    };
    let run = client.finished_thread(params).await;
    client
        .call::<AgentSend>(AgentSendParams {
            computers: vec![computer.clone()],
            ..send_params(run, TurnId::generate(), "And again")
        })
        .await
        .unwrap();
    client.until(completed(run)).await;

    let sent = prompts.lock().unwrap().clone();
    let (first, second) = (&sent[0].0, &sent[1].0);
    assert!(
        first.contains(&format!("<computer id=\"{computer}\"")),
        "{first}"
    );
    assert!(first.contains("target.computer"), "{first}");
    assert!(
        first.contains(&format!("runId=\"{remote_thread}\"")),
        "{first}"
    );
    assert!(first.contains(r#"title="The \"flaky\" one""#), "{first}");
    assert!(
        first.ends_with("The user's message:\nHand it over"),
        "{first}"
    );
    assert!(
        second.contains(&format!("<computer id=\"{computer}\"")),
        "{second}"
    );
    assert!(!second.contains("runId="), "{second}");

    let turns = client.turns_started(run).await;
    assert!(
        matches!(&turns[0], AgentOutputItem::TurnStarted { computers, remote_threads, .. }
            if *computers == [computer.clone()] && remote_threads[0].run_id == remote_thread),
        "{turns:?}"
    );

    assert!(
        matches!(&turns[1], AgentOutputItem::TurnStarted { text, computers, .. }
            if text.as_deref() == Some("And again") && *computers == [computer.clone()]),
        "{turns:?}"
    );

    let refused = client
        .call::<ThreadStart>(ThreadStartParams {
            computers: vec!["not an id".to_owned()],
            ..on_other("Hand it over")
        })
        .await
        .unwrap_err();
    assert!(refused.message.contains("relay id"), "{refused:?}");
}

fn model(backend: &str, id: &str, name: &str) -> ModelRef {
    ModelRef {
        backend: backend.to_owned(),
        model: id.to_owned(),
        name: name.to_owned(),
    }
}

/// A named model reaches the CLI ahead of the user's text, with the exact target to delegate to
/// (0110), on the first message and on a follow-up. The transcript keeps it, once, beside the
/// user's own words.
#[tokio::test]
async fn a_named_model_goes_ahead_of_the_message_as_a_task_to_delegate() {
    let (host, prompts) = recording();
    let mut client = host.client().await;
    let astra = model("codex", "gpt-6.3-astra", "GPT 6.3 \"Astra\"");
    let params = ThreadStartParams {
        models: vec![astra.clone(), astra.clone()],
        ..on_other("Ask it to review")
    };
    let run = client.finished_thread(params).await;
    client
        .call::<AgentSend>(AgentSendParams {
            models: vec![model("claude", "claude-opus-5-6", "Opus 5.6")],
            ..send_params(run, TurnId::generate(), "Now this one")
        })
        .await
        .unwrap();
    client.until(completed(run)).await;

    let sent = prompts.lock().unwrap().clone();
    let (first, second) = (&sent[0].0, &sent[1].0);
    let line =
        r#"<model name="GPT 6.3 \"Astra\"" providerInstanceId="codex" model="gpt-6.3-astra" />"#;
    assert_eq!(first.matches(line).count(), 1, "{first}");
    assert!(
        first.contains("call delegate_task with target.providerInstanceId and target.model"),
        "{first}"
    );
    assert!(!first.contains("thread_launch"), "{first}");
    assert!(
        first.ends_with("The user's message:\nAsk it to review"),
        "{first}"
    );
    assert!(second.contains(r#"model="claude-opus-5-6""#), "{second}");
    assert!(!second.contains("gpt-6.3-astra"), "{second}");

    let turns = client.turns_started(run).await;
    assert!(
        matches!(&turns[0], AgentOutputItem::TurnStarted { models, .. } if *models == [astra]),
        "{turns:?}"
    );
    assert!(
        matches!(&turns[1], AgentOutputItem::TurnStarted { text, models, .. }
            if text.as_deref() == Some("Now this one") && models[0].name == "Opus 5.6"),
        "{turns:?}"
    );
}

/// A message naming too many models, or one without its instance or id, is refused (0110).
#[tokio::test]
async fn a_named_model_must_say_what_runs_it() {
    let (host, prompts) = recording();
    let mut client = host.client().await;
    let many = (0..9)
        .map(|n| model("codex", &format!("m{n}"), "M"))
        .collect();
    let long = "x".repeat(257);
    for (models, why) in [
        (many, "at most 8 models"),
        (
            vec![model("", "gpt-6.3-astra", "Astra")],
            "needs its backend",
        ),
        (vec![model("codex", " ", "Astra")], "needs its backend"),
        (vec![model("codex", "gpt-6.3-astra", &long)], "256 bytes"),
    ] {
        let refused = client
            .call::<ThreadStart>(ThreadStartParams {
                models,
                ..on_other("Hand it over")
            })
            .await
            .unwrap_err();
        assert!(refused.message.contains(why), "{refused:?}");
    }
    assert!(prompts.lock().unwrap().is_empty());
}

/// An attached thread's summary reaches the CLI ahead of the user's text, on the first message
/// and on a follow-up that resumes the session, while the run's prompt, the follow-up's
/// `turnStarted` text, and the transcript keep only the user's words.
#[tokio::test]
async fn an_attached_threads_summary_goes_ahead_of_the_message_and_its_turn_lists_it() {
    let (host, prompts) = recording();
    let mut client = host.client().await;
    let earlier = client
        .finished_thread(ThreadStartParams {
            title: Some("Flaky attach".to_owned()),
            ..on_other("Fix the flaky attach test")
        })
        .await;

    let params = ThreadStartParams {
        threads: vec![earlier, earlier],
        ..on_other("Use what we learned")
    };
    let run = params.run_id;
    let started = client.call::<ThreadStart>(params).await.unwrap();
    assert_eq!(started.run.prompt, "Use what we learned");
    client.until(completed(run)).await;
    client
        .call::<AgentSend>(AgentSendParams {
            threads: vec![earlier],
            ..message(run, "And again")
        })
        .await
        .unwrap();
    client.until(completed(run)).await;

    let summary = format!(
        "<thread id=\"{earlier}\">\nTitle: Flaky attach\nUser:\nFix the flaky attach test\n\n\
         Agent:\nDone.\n</thread>"
    );
    let prompts = prompts.lock().unwrap().clone();
    let [_, (first, false), (follow_up, true)] = prompts.as_slice() else {
        panic!("three CLIs: the earlier thread's, this one's, and its resume: {prompts:?}");
    };
    assert!(first.starts_with("The user attached these Parallax threads"));
    assert_eq!(first.matches(&summary).count(), 1, "{first}");
    assert!(
        first.ends_with("The user's message:\nUse what we learned"),
        "{first}"
    );
    // A later attach sends only what the source logged since the last summary (0052).
    assert!(follow_up.starts_with("The user attached these Parallax threads"));
    assert!(
        follow_up.contains(&format!("<thread id=\"{earlier}\">\nTitle: Flaky attach\n")),
        "{follow_up}"
    );
    assert!(
        !follow_up.contains("Fix the flaky attach test"),
        "the last summary already covered it: {follow_up}"
    );
    assert!(
        follow_up.ends_with("The user's message:\nAnd again"),
        "{follow_up}"
    );
    let turns = client.turns_started(run).await;
    assert!(
        turns.iter().any(started_with(None, vec![earlier])),
        "{turns:?}"
    );
    assert!(
        turns
            .iter()
            .any(started_with(Some("And again"), vec![earlier])),
        "{turns:?}"
    );
    host.server.stop().await;
}
