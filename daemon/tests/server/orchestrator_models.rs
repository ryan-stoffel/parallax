//! An orchestrator's models end to end (PLX-1765, decision 0112), on two fake providers, `fake`
//! and `other`: `childModel`, which its children start on when nothing names an
//! account or a model, and `runModel`, which its own run takes on its next message, once.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use parallax_protocol::methods::{
    AgentSend, AgentStart, OrchestratorList, OrchestratorStart, OrchestratorUpdate, ThreadStart,
};
use parallax_protocol::{
    AccountChoice, AgentEffort, AgentOutputItem, AgentPermission, AgentRun, AgentSendParams,
    AgentStartParams, AgentStatus, ErrorKind, EventsEventParams, Orchestrator,
    OrchestratorListParams, OrchestratorPermission, OrchestratorStartParams,
    OrchestratorUpdateParams, ParallaxEvent, Provider, RoleModel, ScopeId, ThreadStartParams,
    TurnId,
};
use plxd::backend::fake::{FakeBackend, Step};
use plxd::backend::{Backend, Capabilities, RunRequest, StartError, Started, ToolPolicy};
use plxd::routing::BackendRegistry;

use crate::agents::{
    Conn, Host, end_turn, fake_backend, init, items, send_params, start_params, subscribe, until,
    updated_to,
};
use crate::orchestrator::spawn;
use crate::support::{PATIENCE, kind, orchestrator_update, temp_dir};

/// A start: the provider it was on, with its request.
type Seen = Arc<Mutex<Vec<(&'static str, RunRequest)>>>;

/// A fake provider named `name` that takes `modes` and two efforts, and starts nothing while
/// `broken`.
struct Named {
    fake: FakeBackend,
    name: &'static str,
    modes: &'static [AgentPermission],
    broken: Arc<AtomicBool>,
    seen: Seen,
}

impl Backend for Named {
    fn name(&self) -> &str {
        self.name
    }

    fn capabilities(&self) -> Capabilities {
        self.fake.capabilities()
    }

    fn permissions(&self) -> &[AgentPermission] {
        self.modes
    }

    fn efforts(&self) -> &'static [AgentEffort] {
        &[AgentEffort::Low, AgentEffort::High]
    }

    fn start(&self, request: RunRequest) -> Result<Started, StartError> {
        if self.broken.load(Ordering::SeqCst) {
            return Err(StartError::Unsupported("it won't start".to_owned()));
        }
        self.seen.lock().unwrap().push((self.name, request.clone()));
        self.fake.start(request)
    }
}

/// `fake`, and `other`, which takes only Auto.
struct Providers {
    seen: Seen,
    other_broken: Arc<AtomicBool>,
}

impl Providers {
    fn new() -> Self {
        Self {
            seen: Arc::default(),
            other_broken: Arc::default(),
        }
    }

    fn registry(&self) -> BackendRegistry {
        const BOTH: &[AgentPermission] = &[AgentPermission::Auto, AgentPermission::Bypass];
        let named = |name, modes, broken| {
            Arc::new(Named {
                fake: fake_backend(vec![init("session"), end_turn("Done.")]),
                name,
                modes,
                broken,
                seen: Arc::clone(&self.seen),
            })
        };
        let mut backends = BackendRegistry::new();
        backends.register(Provider::Anthropic, named("fake", BOTH, Arc::default()));
        backends.register(
            Provider::Openai,
            named("other", &BOTH[..1], Arc::clone(&self.other_broken)),
        );
        backends
    }

    /// Each start of an orchestrator (`orchestrators`) or a child: its provider, model, and effort.
    fn starts(
        &self,
        orchestrators: bool,
    ) -> Vec<(&'static str, Option<String>, Option<AgentEffort>)> {
        self.seen
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, request)| (request.policy == ToolPolicy::NoWrite) == orchestrators)
            .map(|(name, request)| (*name, request.model.clone(), request.effort))
            .collect()
    }

    /// The orchestrator's starts, once there are `n`.
    async fn launches(&self, n: usize) -> Vec<(&'static str, Option<String>, Option<AgentEffort>)> {
        let deadline = Instant::now() + PATIENCE;
        loop {
            let starts = self.starts(true);
            if starts.len() >= n {
                return starts;
            }
            assert!(Instant::now() < deadline, "{starts:?}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

fn role_model(backend: &str, model: Option<&str>, effort: Option<AgentEffort>) -> RoleModel {
    RoleModel {
        backend: backend.to_owned(),
        model: model.map(str::to_owned),
        effort,
    }
}

fn big() -> RoleModel {
    role_model("other", Some("big"), Some(AgentEffort::High))
}

async fn set_run_model(client: &mut Conn, orchestrator: ScopeId, model: RoleModel) -> Orchestrator {
    let params = OrchestratorUpdateParams {
        run_model: Some(model),
        ..orchestrator_update(orchestrator)
    };
    client
        .call::<OrchestratorUpdate>(params)
        .await
        .unwrap()
        .orchestrator
}

async fn listed(client: &mut Conn) -> Orchestrator {
    client
        .call::<OrchestratorList>(OrchestratorListParams {})
        .await
        .unwrap()
        .orchestrators
        .remove(0)
}

/// `orchestrator/start`'s params that name neither an account nor a model.
fn unnamed_start(orchestrator: ScopeId) -> OrchestratorStartParams {
    OrchestratorStartParams {
        account: None,
        ..crate::orchestrator::start_params(orchestrator, "Plan.")
    }
}

/// The orchestrator's run on `fake`, at rest after its first turn.
async fn planned(client: &mut Conn, orchestrator: ScopeId) -> AgentRun {
    let run = crate::orchestrator::plan(client, orchestrator).await;
    until(client, updated_to(AgentStatus::Completed)).await;
    run
}

/// `orchestrator.updated` with no `runModel`.
fn taken(event: &EventsEventParams) -> bool {
    matches!(&event.event, ParallaxEvent::OrchestratorUpdated { orchestrator }
        if orchestrator.run_model.is_none())
}

/// A client that sees every event of the host, `orchestrator.updated` too.
async fn watch(host: &Host) -> Conn {
    let mut client = host.client().await;
    client
        .call::<parallax_protocol::methods::EventsSubscribe>(
            parallax_protocol::EventsSubscribeParams {
                after: 0,
                project: None,
                run: None,
                shell: false,
            },
        )
        .await
        .unwrap();
    client
}

#[tokio::test]
async fn a_child_starts_on_the_orchestrators_choice_unless_the_request_names_one() {
    let providers = Providers::new();
    let host = Host::start(temp_dir(), providers.registry());
    let (mut client, orchestrator) = host.orchestrator_client().await;
    let child_model = |model| OrchestratorUpdateParams {
        child_model: Some(model),
        ..orchestrator_update(orchestrator.id)
    };
    let set = client
        .call::<OrchestratorUpdate>(child_model(big()))
        .await
        .unwrap()
        .orchestrator;
    assert_eq!(set.child_model, Some(big()));
    assert_eq!(set.updated_at, orchestrator.updated_at);

    let unnamed = AgentStartParams {
        account: None,
        ..start_params(orchestrator.id, "Task.")
    };
    let first = client
        .call::<AgentStart>(unnamed.clone())
        .await
        .unwrap()
        .run;
    assert_eq!(
        (first.backend.as_str(), first.model.as_deref()),
        ("other", Some("big"))
    );
    let retried = client
        .call::<AgentStart>(unnamed.clone())
        .await
        .unwrap()
        .run;
    assert_eq!(retried.id, first.id, "a retry matches");
    let again = |effort, account, model: Option<&str>| AgentStartParams {
        run_id: parallax_protocol::RunId::generate(),
        effort,
        account,
        model: model.map(str::to_owned),
        ..unnamed.clone()
    };
    let params = again(Some(AgentEffort::Low), None, None);
    client.call::<AgentStart>(params).await.unwrap();
    let fake = Some(AccountChoice::Subscription {
        backend: "fake".to_owned(),
    });
    let params = again(None, fake, None);
    client.call::<AgentStart>(params).await.unwrap();
    client
        .call::<ThreadStart>(ThreadStartParams {
            orchestrator: Some(orchestrator.id),
            account: None,
            ..crate::threads::start_params(None, "By hand.")
        })
        .await
        .unwrap();
    let big = |effort| ("other", Some("big".to_owned()), Some(effort));
    assert_eq!(
        providers.starts(false),
        [
            big(AgentEffort::High),
            big(AgentEffort::Low),
            ("fake", None, None),
            big(AgentEffort::High),
        ]
    );

    // A model alone, or no choice, leaves the account to the worker default, which this host has
    // none of.
    let refused = client.call::<AgentStart>(again(None, None, Some("big")));
    assert_eq!(
        kind(&refused.await.unwrap_err()),
        ErrorKind::NoDefaultAccount
    );
    let cleared = client
        .call::<OrchestratorUpdate>(child_model(role_model("", None, None)))
        .await
        .unwrap()
        .orchestrator;
    assert_eq!(cleared.child_model, None);
    let refused = client.call::<AgentStart>(again(None, None, None));
    assert_eq!(
        kind(&refused.await.unwrap_err()),
        ErrorKind::NoDefaultAccount
    );
    host.server.stop().await;
}

/// A choice nothing could start on is refused when it's made. One the orchestrator's mode has
/// since ruled out leaves its children to the default.
#[tokio::test]
async fn a_model_that_cannot_run_is_refused_and_one_that_no_longer_fits_is_skipped() {
    let providers = Providers::new();
    let host = Host::start(temp_dir(), providers.registry());
    let (mut client, orchestrator) = host.orchestrator_client().await;
    let bad = [
        (role_model("nope", None, None), ErrorKind::AccountNotFound),
        (
            role_model("other", None, Some(AgentEffort::Max)),
            ErrorKind::UnsupportedOption,
        ),
        (
            role_model("other", Some("--yolo"), None),
            ErrorKind::UnsupportedOption,
        ),
    ];
    for (model, expected) in bad {
        for (run_model, child_model) in [(Some(model.clone()), None), (None, Some(model.clone()))] {
            let refused = client
                .call::<OrchestratorUpdate>(OrchestratorUpdateParams {
                    run_model,
                    child_model,
                    ..orchestrator_update(orchestrator.id)
                })
                .await
                .unwrap_err();
            assert_eq!(kind(&refused), expected, "{model:?}: {}", refused.message);
        }
    }
    // Checked in the mode the same update sets.
    let bypass = OrchestratorUpdateParams {
        permission: Some(OrchestratorPermission::Bypass),
        ..orchestrator_update(orchestrator.id)
    };
    let refused = client
        .call::<OrchestratorUpdate>(OrchestratorUpdateParams {
            child_model: Some(big()),
            ..bypass.clone()
        })
        .await
        .unwrap_err();
    assert_eq!(kind(&refused), ErrorKind::UnsupportedOption);
    assert!(refused.message.contains("Bypass"), "{}", refused.message);
    let row = listed(&mut client).await;
    assert_eq!((row.run_model, row.child_model), (None, None));

    client
        .call::<OrchestratorUpdate>(OrchestratorUpdateParams {
            child_model: Some(big()),
            ..orchestrator_update(orchestrator.id)
        })
        .await
        .unwrap();
    client.call::<OrchestratorUpdate>(bypass).await.unwrap();
    let refused = client
        .call::<AgentStart>(AgentStartParams {
            account: None,
            ..start_params(orchestrator.id, "Task.")
        })
        .await
        .unwrap_err();
    assert_eq!(
        kind(&refused),
        ErrorKind::NoDefaultAccount,
        "the default is asked for, not the choice that can't run"
    );
    host.server.stop().await;
}

#[tokio::test]
async fn the_first_message_takes_the_orchestrators_model_and_a_retry_still_matches() {
    let providers = Providers::new();
    let host = Host::start(temp_dir(), providers.registry());
    let (mut client, orchestrator) = host.orchestrator_client().await;
    let set = set_run_model(&mut client, orchestrator.id, big()).await;
    assert_eq!(set.run_model, Some(big()));

    let params = unnamed_start(orchestrator.id);
    let run = client
        .call::<OrchestratorStart>(params.clone())
        .await
        .unwrap()
        .run;
    assert_eq!(
        (run.backend.as_str(), run.model.as_deref(), run.effort),
        ("other", Some("big"), Some(AgentEffort::High))
    );
    let mut watcher = watch(&host).await;
    until(&mut watcher, |event| {
        taken(event)
            && matches!(&event.event, ParallaxEvent::OrchestratorUpdated { orchestrator }
                if orchestrator.run == Some(run.id))
    })
    .await;
    assert_eq!(listed(&mut client).await.run_model, None);

    let retried = client.call::<OrchestratorStart>(params).await.unwrap().run;
    assert_eq!(retried.id, run.id);
    assert_eq!(providers.starts(true).len(), 1);
    host.server.stop().await;
}

/// The choice outlasts a restart, the next message moves the run to it, and the one after stays.
#[tokio::test]
async fn the_next_message_moves_the_run_to_the_orchestrators_model_once() {
    let providers = Providers::new();
    let host = Host::start(temp_dir(), providers.registry());
    let (mut client, orchestrator) = host.orchestrator_client().await;
    let run = planned(&mut client, orchestrator.id).await;
    assert_eq!(run.backend, "fake");
    set_run_model(&mut client, orchestrator.id, big()).await;
    let host = host.restart(providers.registry()).await;
    let mut client = host.client().await;
    subscribe(&mut client, orchestrator.id, 0).await;
    assert_eq!(listed(&mut client).await.run_model, Some(big()));

    let sent = client
        .call::<AgentSend>(send_params(run.id, TurnId::generate(), "Go on."))
        .await
        .unwrap()
        .run;
    assert_eq!(sent.id, run.id, "the same thread");
    assert_eq!(
        (sent.backend.as_str(), sent.model.as_deref(), sent.effort),
        ("other", Some("big"), Some(AgentEffort::High))
    );
    assert_eq!(listed(&mut client).await.run_model, None);
    until(&mut watch(&host).await, taken).await;

    providers.launches(2).await;
    client
        .call::<AgentSend>(send_params(run.id, TurnId::generate(), "And on."))
        .await
        .unwrap();
    let launches = providers.launches(3).await;
    assert_eq!(launches[1], launches[2], "it stays there");
    host.server.stop().await;
}

/// A choice made while a turn runs waits with the message that takes it.
#[tokio::test]
async fn a_waiting_message_takes_what_is_chosen_when_its_turn_starts() {
    let providers = Providers::new();
    let host = Host::start(temp_dir(), {
        let mut backends = providers.registry();
        backends.register(
            Provider::Anthropic,
            Arc::new(Named {
                fake: fake_backend(vec![
                    init("session"),
                    Step::SleepMs(1500),
                    end_turn("Done."),
                ]),
                name: "fake",
                modes: &[AgentPermission::Auto],
                broken: Arc::default(),
                seen: Arc::clone(&providers.seen),
            }),
        );
        backends
    });
    let (mut client, orchestrator) = host.orchestrator_client().await;
    let run = crate::orchestrator::plan(&mut client, orchestrator.id).await;
    client
        .call::<AgentSend>(send_params(run.id, TurnId::generate(), "Then this."))
        .await
        .unwrap();
    set_run_model(&mut client, orchestrator.id, big()).await;
    assert_eq!(
        listed(&mut client).await.run_model,
        Some(big()),
        "not taken while the message waits"
    );
    assert_eq!(
        providers.launches(2).await[1],
        ("other", Some("big".to_owned()), Some(AgentEffort::High))
    );
    until(&mut watch(&host).await, taken).await;
    host.server.stop().await;
}

#[tokio::test]
async fn a_message_that_names_its_own_model_wins_and_clears_the_choice() {
    let providers = Providers::new();
    let host = Host::start(temp_dir(), providers.registry());
    let (mut client, orchestrator) = host.orchestrator_client().await;
    let run = planned(&mut client, orchestrator.id).await;
    set_run_model(&mut client, orchestrator.id, big()).await;
    let sent = client
        .call::<AgentSend>(AgentSendParams {
            model: Some("mine".to_owned()),
            ..send_params(run.id, TurnId::generate(), "Go on.")
        })
        .await
        .unwrap()
        .run;
    assert_eq!(
        (sent.backend.as_str(), sent.model.as_deref()),
        ("fake", Some("mine"))
    );
    assert_eq!(listed(&mut client).await.run_model, None);
    host.server.stop().await;
}

/// An effort with no model goes with the choice, which it doesn't replace.
#[tokio::test]
async fn a_message_with_only_an_effort_takes_the_choice_with_that_effort() {
    let providers = Providers::new();
    let host = Host::start(temp_dir(), providers.registry());
    let (mut client, orchestrator) = host.orchestrator_client().await;
    let run = planned(&mut client, orchestrator.id).await;
    set_run_model(&mut client, orchestrator.id, big()).await;
    let sent = client
        .call::<AgentSend>(AgentSendParams {
            effort: Some(AgentEffort::Low),
            ..send_params(run.id, TurnId::generate(), "Go on.")
        })
        .await
        .unwrap()
        .run;
    assert_eq!(
        (sent.backend.as_str(), sent.model.as_deref(), sent.effort),
        ("other", Some("big"), Some(AgentEffort::Low))
    );
    assert_eq!(listed(&mut client).await.run_model, None);
    host.server.stop().await;
}

/// A wake-up takes the choice as the user's message does, and one that can't start on it goes on
/// the model the run had, saying so.
#[tokio::test]
async fn a_wake_up_takes_the_choice_and_is_sent_even_when_it_cannot_start() {
    for broken in [false, true] {
        let providers = Providers::new();
        let host = Host::start(temp_dir(), providers.registry());
        let (mut client, orchestrator) = host.orchestrator_client().await;
        let run = planned(&mut client, orchestrator.id).await;
        providers.other_broken.store(broken, Ordering::SeqCst);
        set_run_model(&mut client, orchestrator.id, big()).await;
        spawn(&mut client, &run, "Add a README.").await;

        let wake = providers.launches(2).await.remove(1);
        let mut woken = false;
        let events = until(&mut client, |event| {
            woken |= matches!(&event.event, ParallaxEvent::AgentOutput { items, .. }
                if items.iter().any(
                    |item| matches!(item, AgentOutputItem::TurnStarted { wake: true, .. })));
            woken
                && matches!(&event.event, ParallaxEvent::AgentUpdated { run_id, state }
                    if *run_id == run.id && state.status == AgentStatus::Completed)
        })
        .await;
        let warned = items(&events).iter().any(|item| {
            matches!(item, AgentOutputItem::Warning { detail }
                if detail.contains("couldn't move to the model") && detail.contains("it won't start"))
        });
        assert_eq!(warned, broken, "{events:?}");
        if broken {
            assert_eq!(wake, ("fake", None, None));
        } else {
            assert_eq!(
                wake,
                ("other", Some("big".to_owned()), Some(AgentEffort::High))
            );
        }
        until(&mut watch(&host).await, taken).await;
        assert_eq!(listed(&mut client).await.run_model, None);
        host.server.stop().await;
    }
}
