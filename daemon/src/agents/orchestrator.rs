//! An orchestrator chat (PLX-41, decision 0024): a no-write run whose orchestrator thread is
//! its own id, with a thread's Parallax tools bound to that run (0041, PLX-380). Any backend whose
//! kind has the orchestrator's permission mode runs it, as its full CLI in that mode (0042).
//!
//! `orchestrator/start` records it like any run, without a worktree row, and hands it to the same
//! actor as a worker's, so `agent/send`, `agent/cancel`, `agent/events`, the `agent.*` events, and
//! resuming after a restart work unchanged. The actor runs it in a detached worktree at the
//! integration branch's tip, refreshed before each CLI process, so its edits reach neither the
//! user's checkout nor the branch (0042). An orchestrator has one live orchestrator: a new run
//! replaces the last one unless that one is still starting or running, and takes over the same
//! worktree.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Arc;

use jiff::Timestamp;
use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    AccountChoice, AgentRun, ErrorKind, OrchestratorAutonomy, OrchestratorPermission,
    OrchestratorStartParams, ParallaxEvent, Role, RunId, ScopeId,
};
use parallax_store::{RunFields, RunState};
use tracing::info;
use uuid::Uuid;

use super::actor::Actor;
use super::convert::{NO_WRITE, RUNNING, STARTING, option_name, option_value};
use super::{RunOptions, existing, prepare, requested_account, stage_started, store, store_error};
use crate::context::memory;
use crate::methods::question::level;
use crate::server::Daemon;

/// The most of the user's instructions and the brief that the system prompt carries together, since
/// every request sends it again. The rest is a `memory_read` away.
const USER_BYTES: usize = 8 * 1024;

/// The orchestrator's instructions, pinned to its system prompt ([`instructions`]).
const INSTRUCTIONS: &str = include_str!("orchestrator.md");

/// `orchestrator/start`: see the module documentation. Idempotent on the run id, and refused while
/// the orchestrator is starting or running.
#[expect(clippy::too_many_lines, reason = "the steps of a start, in order")]
pub(crate) async fn start(
    daemon: Arc<Daemon>,
    params: OrchestratorStartParams,
) -> Result<AgentRun, ErrorObject> {
    let OrchestratorStartParams {
        orchestrator,
        run_id,
        prompt,
        mut account,
        mut model,
        mut effort,
        // It runs in the orchestrator's mode instead (0042).
        permission: _,
        images,
        // It asks through the inbox, as every orchestrator child does (0042), and so gets plxd's
        // tools on Codex and ACP, which attach them only with `approvals`.
        approvals: _,
    } = params;
    let _lane = daemon.dispatcher.lane(run_id).await;
    // An unknown orchestrator has no mode, and fails below with `orchestratorNotFound`.
    let mode = super::orchestrator_mode(&daemon, orchestrator).await?;
    let mut asked = requested_account(account.as_ref());
    let named = account.is_some() || model.is_some();
    // What the user chose for its run, when the request names neither (0112). A retry finds that
    // taken, so what the request left out is what its first call's run has.
    let mut taken = None;
    if !named {
        let (stored, before) = store(&daemon, move |db| {
            let row = db
                .get_orchestrator(orchestrator.into())
                .map_err(|e| store_error(&e))?;
            let before = db.get_run(run_id.into()).map_err(|e| store_error(&e))?;
            Ok((row.and_then(|row| row.run_model), before))
        })
        .await?;
        if let Some(before) = before {
            asked = before.fields.requested_account;
            model = before.fields.model;
            effort = effort.or(before.fields.effort.as_deref().and_then(option_value));
        } else if let Some(chosen) = crate::store::role_model(stored.as_deref()) {
            let choice = AccountChoice::Subscription {
                backend: chosen.backend,
            };
            asked = requested_account(Some(&choice));
            account = Some(choice);
            model = chosen.model;
            effort = effort.or(chosen.effort);
            taken = stored;
        }
    }
    let options = RunOptions {
        model,
        effort,
        permission: mode.and_then(OrchestratorPermission::agent),
        ..RunOptions::default()
    };
    let mut fields = RunFields {
        project_id: orchestrator.into(),
        prompt: prompt.clone(),
        requested_account: asked,
        policy: NO_WRITE.to_owned(),
        backend: String::new(),
        orchestrator_thread: Some(Uuid::from(run_id)),
        // Its own thread, never its own parent (0041).
        parent: None,
        notify_parent: false,
        model: options.model.clone(),
        effort: options.effort.and_then(option_name),
        permission: options.permission.and_then(option_name),
        context_window: None,
        fast: None,
        approvals: true,
        checkout: false,
        explore: false,
    };
    if let Some(run) = existing(&daemon, run_id, &fields).await? {
        return Ok(run);
    }
    let (prepared, _) = prepare(
        &daemon,
        orchestrator,
        run_id,
        account,
        Role::Orchestrator,
        false,
    )
    .await?;
    if let Some(mode) = mode {
        super::in_mode(prepared.resolved.backend(), mode)?;
    }
    options.check(prepared.resolved.backend())?;
    fields.backend = prepared.resolved.backend().name().into();
    let state = RunState {
        status: STARTING.to_owned(),
        account_id: prepared.resolved.account_id(),
        ..RunState::default()
    };
    // One store job, so two starts with different run ids can't both find no live orchestrator.
    let (row, replaced, handed) = store(&daemon, move |db| {
        require_orchestrator(db, orchestrator)?;
        let current = newest(db, orchestrator.into())?;
        if let Some(current) = &current
            && (current.state.status == STARTING || current.state.status == RUNNING)
        {
            return Err(ErrorObject::parallax(
                ErrorKind::IdConflict,
                format!(
                    "orchestrator {orchestrator}'s run {} is running; message it with \
                     agent/send, or stop it before starting over",
                    current.id
                ),
            ));
        }
        let row = db
            .create_run(run_id.into(), &fields, &state)
            .map_err(|e| store_error(&e))?;
        stage_started(db, &row, None)?;
        // The run has it now, or one the request named instead (0112).
        if named || taken.is_some() {
            clear_run_model(db, orchestrator.into(), taken.as_deref())?;
        }
        // Its run is the orchestrator's thread from here on (0093), taking over from the one it
        // replaces, in its thread group too (0109).
        let groups = crate::thread_groups::groups(db)?;
        let (thread, before) = db
            .create_orchestrator_thread(row.id, orchestrator.into())
            .map_err(|e| store_error(&e))?;
        crate::threads::stage_started(db, &thread)?;
        if let Some(before) = before {
            crate::threads::stage_updated(db, &before)?;
        }
        crate::thread_groups::changed_since(db, &groups)?;
        // In the job that makes the row, so no child's end is both handed over and sent to it
        // (PLX-936).
        let handed = super::wake::handed(db, orchestrator.into(), row.id);
        Ok((row, current.map(|current| current.id), handed))
    })
    .await?;
    // The orchestrator it replaces may have an idle session in the same worktree: it ends, so two
    // orchestrator CLIs never share it (0060).
    if let Some(old) = replaced.and_then(|id| RunId::try_from(id).ok()) {
        super::detach(&daemon, old).await;
    }
    info!(run = %run_id, orchestrator = %orchestrator, backend = %row.fields.backend, "created an orchestrator");

    let mut actor = Actor::new(Arc::clone(&daemon), row, None, HashMap::new());
    actor
        .launch(prepared, prompt, images, None, None, None)
        .await;
    // The actor owns a live CLI from here on, so it is spawned whatever the snapshot says.
    let run = actor.snapshot();
    daemon.agents.spawn(actor);
    super::wake::hand_over(&daemon, run_id, handed);
    run
}

/// Records run `run_id` as `orchestrator`'s, at rest, with `conversation` as its own so far (0114):
/// `source`'s, whose account, model, and effort it runs on. Its first message starts its first
/// session, which is told the conversation. Idempotent on the run id.
pub(crate) async fn continued(
    daemon: &Arc<Daemon>,
    orchestrator: ScopeId,
    run_id: RunId,
    source: parallax_store::Run,
    conversation: crate::threads::Conversation,
) -> Result<AgentRun, ErrorObject> {
    let _lane = daemon.dispatcher.lane(run_id).await;
    let mode = super::orchestrator_mode(daemon, orchestrator).await?;
    let account = super::session_account(&source.state.account_id);
    let fields = RunFields {
        project_id: orchestrator.into(),
        prompt: source.fields.prompt,
        requested_account: requested_account(Some(&account)),
        policy: NO_WRITE.to_owned(),
        backend: source.fields.backend,
        orchestrator_thread: Some(Uuid::from(run_id)),
        parent: None,
        notify_parent: false,
        model: source.fields.model,
        effort: source.fields.effort,
        permission: mode
            .and_then(OrchestratorPermission::agent)
            .and_then(option_name),
        context_window: None,
        fast: None,
        approvals: true,
        checkout: false,
        explore: false,
    };
    if let Some(run) = existing(daemon, run_id, &fields).await? {
        return Ok(run);
    }
    let state = RunState {
        status: super::convert::COMPLETED.to_owned(),
        account_id: source.state.account_id,
        ..RunState::default()
    };
    let from = conversation.from;
    let row = store(daemon, move |db| {
        require_orchestrator(db, orchestrator)?;
        let row = db
            .create_run(run_id.into(), &fields, &state)
            .map_err(|e| store_error(&e))?;
        stage_started(db, &row, None)?;
        db.create_orchestrator_thread(row.id, orchestrator.into())
            .map_err(|e| store_error(&e))?;
        db.set_forked_from(row.id, from)
            .map_err(|e| store_error(&e))?;
        let thread = db
            .get_thread(row.id)
            .map_err(|e| store_error(&e))?
            .ok_or_else(|| ErrorObject::internal_error("a new orchestrator has no thread row"))?;
        crate::threads::stage_started(db, &thread)?;
        Ok(row)
    })
    .await?;
    info!(run = %run_id, %orchestrator, source = %from.run, "created an orchestrator that continues a thread");
    super::copy_transcript(daemon, orchestrator, run_id, &row, conversation.transcript).await;
    super::agent_run(&row, None)
}

/// Clears `orchestrator`'s `runModel` once its run has a model (0112), with `orchestrator.updated`:
/// the stored one a turn has `taken`, unless the user chose another meanwhile, or with `None`,
/// whichever is there, since the user named another in a message.
pub(super) fn clear_run_model(
    db: &mut crate::store::Tx,
    orchestrator: Uuid,
    taken: Option<&str>,
) -> Result<(), ErrorObject> {
    let Some(row) = db
        .get_orchestrator(orchestrator)
        .map_err(|e| store_error(&e))?
    else {
        return Ok(());
    };
    let Some(stored) = &row.run_model else {
        return Ok(());
    };
    if !db
        .take_run_model(orchestrator, taken.unwrap_or(stored))
        .map_err(|e| store_error(&e))?
    {
        return Ok(());
    }
    let run = orchestrator_of(db, orchestrator)?;
    let row = parallax_store::Orchestrator {
        run_model: None,
        ..row
    };
    let orchestrator = crate::store::orchestrator(row, run)?;
    db.stage(
        Timestamp::now(),
        None,
        ParallaxEvent::OrchestratorUpdated { orchestrator },
    );
    Ok(())
}

/// `orchestrator/fresh`: ends `orchestrator`'s orchestrator's session, so its next message starts
/// its next epoch from the packet (PLX-937, decision 0079).
pub(crate) async fn fresh(
    daemon: &Arc<Daemon>,
    orchestrator: ScopeId,
) -> Result<AgentRun, ErrorObject> {
    let current = store(daemon, move |db| {
        require_orchestrator(db, orchestrator)?;
        orchestrator_of(db, orchestrator.into())
    })
    .await?;
    let Some(run) = current else {
        return Err(ErrorObject::parallax(
            ErrorKind::RunNotFound,
            format!("orchestrator {orchestrator} has no run"),
        ));
    };
    super::ask(daemon, run, |reply| super::actor::Command::Fresh { reply }).await
}

/// Fails with `orchestratorNotFound` unless `orchestrator` is an orchestrator in the store.
fn require_orchestrator(
    db: &parallax_store::Store,
    orchestrator: ScopeId,
) -> Result<(), ErrorObject> {
    match db
        .get_orchestrator(orchestrator.into())
        .map_err(|e| store_error(&e))?
    {
        Some(_) => Ok(()),
        None => Err(ErrorObject::parallax(
            ErrorKind::OrchestratorNotFound,
            format!("no orchestrator has id {orchestrator}"),
        )),
    }
}

/// `orchestrator`'s orchestrator: its newest no-write run. `orchestrator/start` with a new run id
/// replaces it unless it is starting or running, so one whose session can't be resumed never locks
/// the orchestrator.
pub(crate) fn orchestrator_of(
    db: &parallax_store::Store,
    orchestrator: Uuid,
) -> Result<Option<RunId>, ErrorObject> {
    newest(db, orchestrator)?
        .map(|run| {
            RunId::try_from(run.id).map_err(|_| {
                ErrorObject::internal_error(format!("the stored run {} has an invalid id", run.id))
            })
        })
        .transpose()
}

/// `orchestrator`'s newest no-write run.
// ponytail: scans the orchestrator's runs; an orchestrator column on orchestrators if that gets
// slow.
fn newest(
    db: &parallax_store::Store,
    orchestrator: Uuid,
) -> Result<Option<parallax_store::Run>, ErrorObject> {
    let runs = db
        .list_runs(Some(orchestrator))
        .map_err(|e| store_error(&e))?;
    Ok(runs
        .into_iter()
        .rev()
        .find(|run| run.fields.policy == NO_WRITE))
}

/// The first message to an orchestrator made from `threads` (`orchestrator/fromThreads`, 0042),
/// which is Parallax's, so the chat starts with the orchestrator's own hello (0114): read them, say
/// so, and propose a brief for the user to save.
pub(crate) fn from_threads_prompt(threads: &[RunId]) -> String {
    let mut list = String::new();
    for id in threads {
        let _ = writeln!(list, "- {id}");
    }
    format!(
        "Parallax, not the user: the user just made this orchestrator from these threads, which are \
         now your children:\n{list}\nRead each with thread_read. Then tell the user with \
         message_user, in two or three short sentences, that you have them, where each stands, and \
         ask what they want to get done with them. Name each thread as a link. Also draft the \
         orchestrator's brief, its goal, scope, and constraints, in a few lines from what the \
         threads were doing, and propose it with memory_propose (kind brief, orchestrator scope) \
         for the user to save or discard; don't mention it. Start no new work until they answer."
    )
}

/// The wake-up line that tells an orchestrator it goes on from thread `source`'s chat, which the
/// user asked to look after `threads`, one line each (0114).
pub(crate) fn took_over_line(source: RunId, threads: &[String]) -> String {
    let mut line = format!(
        "- You are the orchestrator now. The user asked thread {source} to take over, and this chat \
         goes on from its own, so you remember what was said there. "
    );
    if threads.is_empty() {
        line.push_str("You have no threads yet.");
    } else {
        let _ = write!(
            line,
            "These threads are your children now:\n{}",
            threads.join("\n")
        );
    }
    line.push_str(
        "\nTell the user with message_user, in two or three short sentences, that you've got it and \
         where things stand, naming each thread as a link. Start nothing new unless they asked for it.",
    );
    line
}

/// The wake-up line for threads the user handed to an orchestrator, one line each (0114).
pub(crate) fn adopted_line(threads: &[String]) -> String {
    format!(
        "- The user handed you these threads, which are your children now:\n{}\nRead each with \
         thread_read, then tell the user with message_user, in a sentence or two, that you have it \
         and where it stands, naming it as a link. Leave the thread's work as it is unless something \
         in it needs you.",
        threads.join("\n")
    )
}

/// The wake-up line for threads the user took back from an orchestrator, one line each (0114).
pub(crate) fn released_line(threads: &[String]) -> String {
    format!(
        "- The user took these threads back, so they're no longer yours:\n{}\nThere's no need to \
         tell the user.",
        threads.join("\n")
    )
}

/// The orchestrator's instructions, where it is, and the orchestrator's autonomy level (0043),
/// which every CLI process of its run gets in its system prompt, so compaction never drops them and
/// a new level applies from the next process (0078). `repo` is `None` for one with no repo, `start`
/// has the user's instructions (0112) and the brief and files they gave the orchestrator (0111), as
/// [`given`] says them, and `project` the instructions of the Project its thread is in (0093).
pub(super) fn instructions(
    repo: Option<&str>,
    autonomy: OrchestratorAutonomy,
    start: &memory::Start,
    project: Option<&str>,
) -> String {
    let place = match repo {
        Some(repo) => format!(
            "The orchestrator's repository is {repo}, the user's own checkout: leave it alone. \
             When you need a look at the code, use your working directory, a copy of the integration \
             branch's latest commit that Parallax resets each time it starts you, so it doesn't have the \
             user's uncommitted changes, and nothing written there is kept."
        ),
        None => "The orchestrator has no repository, so it has no integration branch and nothing \
                 lands: each child works in a scratch repository of its own."
            .to_owned(),
    };
    let mut text = format!(
        "{INSTRUCTIONS}\n{place}\n\n{} Each question Parallax wakes you with names the level as \
         it is then, since the user can change it.",
        level(autonomy)
    );
    for part in [given(start).as_deref(), project].into_iter().flatten() {
        text.push_str("\n\n");
        text.push_str(part);
    }
    text
}

/// What the user gave the orchestrator to work from: their instructions (0112), and its brief and its
/// files' names (0111), or `None` with none of them.
pub(super) fn given(start: &memory::Start) -> Option<String> {
    // The instructions and the brief each get half, and what the other leaves of its own.
    let half = |other: Option<&String>| {
        USER_BYTES - other.map_or(0, |other| other.len().min(USER_BYTES / 2))
    };
    let mut parts = Vec::new();
    if let Some(instructions) = &start.instructions {
        let mut text =
            "The user's instructions, which you and every thread in the orchestrator follow:\n"
                .to_owned();
        push_cut(
            &mut text,
            instructions,
            half(start.brief.as_ref()),
            memory::INSTRUCTIONS,
        );
        parts.push(text);
    }
    if let Some(brief) = &start.brief {
        let mut text = "The orchestrator's brief, which the user wrote and every subagent also \
                        starts with:\n"
            .to_owned();
        push_cut(
            &mut text,
            brief,
            half(start.instructions.as_ref()),
            "brief.md",
        );
        parts.push(text);
    }
    if !start.files.is_empty() {
        parts.push(start.files.trim_end().to_owned());
    }
    (!parts.is_empty()).then(|| parts.join("\n\n"))
}

/// The note ahead of a message to a CLI that started before the user changed what they gave the
/// orchestrator, which is `now` as [`given`] says it: its system prompt still has the old text.
pub(super) fn given_again(now: Option<&str>) -> String {
    let now =
        now.unwrap_or("The orchestrator has no instructions, brief, or files from the user now.");
    format!(
        "Parallax, not the user: what the user gave this orchestrator changed after your session \
         started, so this replaces the user's instructions, the brief, and the files in your \
         instructions.\n{now}"
    )
}

/// Adds the first `most` bytes of `file`, the text of `name`, to `text`, saying where the rest is
/// when that cut it.
pub(super) fn push_cut(text: &mut String, file: &str, most: usize, name: &str) {
    let shown = &file[..file.floor_char_boundary(most)];
    text.push_str(shown);
    if shown.len() < file.len() {
        let _ = write!(text, "\n(Cut here. memory_read has the rest, at {name}.)");
    }
}

#[cfg(test)]
pub(crate) mod tests;
