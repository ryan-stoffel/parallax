//! An orchestrator's epochs (PLX-937, decision 0079): each provider session of its run is one,
//! recorded in `orchestrator_sessions`, and a new one starts from a rehydration packet
//! ([`crate::agents::packet`]) when the last can't be resumed, moves to another backend, or the
//! user asks for a fresh one. Each end adds an `epoch` item, the transcript's divider.

use std::collections::HashSet;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    AgentOutputItem, AgentRun, ErrorKind, OrchestratorSessionEnd, ParallaxEvent, ThreadRun,
    ThreadRunStatus,
};
use tracing::warn;
use uuid::Uuid;

use super::Actor;
use crate::agents::handoff::{self, Budget, HandoffEvent};
use crate::agents::{logged_events, packet, store, store_error};

/// How `orchestrator_sessions` stores `reason`.
fn stored(reason: OrchestratorSessionEnd) -> &'static str {
    match reason {
        OrchestratorSessionEnd::CompactedOut => "compacted-out",
        OrchestratorSessionEnd::NotResumable => parallax_store::NOT_RESUMABLE,
        OrchestratorSessionEnd::UserFresh => "user-fresh",
        OrchestratorSessionEnd::BackendChange => "backend-change",
        OrchestratorSessionEnd::Unknown => "unknown",
    }
}

/// The turns of `runs` a rewind undid, while no turn has ended since: `None` of them once one has.
fn undone(runs: &[ThreadRun]) -> HashSet<Uuid> {
    let newest = |undone: bool| {
        runs.iter()
            .filter(|run| (run.status == ThreadRunStatus::RolledBack) == undone)
            .filter(|run| {
                !matches!(
                    run.status,
                    ThreadRunStatus::Queued | ThreadRunStatus::Starting | ThreadRunStatus::Running
                )
            })
            .filter_map(|run| run.ordinal)
            .max()
    };
    if newest(true) <= newest(false) {
        return HashSet::new();
    }
    runs.iter()
        .filter(|run| run.status == ThreadRunStatus::RolledBack)
        .map(|run| run.id.into())
        .collect()
}

/// `events` without the turns in `undone`: each goes from where it started to where the next one
/// that stays did.
fn without(events: Vec<HandoffEvent>, undone: &HashSet<Uuid>) -> Vec<HandoffEvent> {
    let mut skipping = false;
    let mut kept = Vec::new();
    for mut logged in events {
        match &mut logged.event {
            // The first turn has the run's id (0050).
            ParallaxEvent::AgentStarted {
                run_id,
                run: Some(_),
            } => skipping = undone.contains(&Uuid::from(*run_id)),
            ParallaxEvent::AgentOutput { items, .. } => {
                items.retain(|item| {
                    if let AgentOutputItem::TurnStarted {
                        turn_id: Some(turn),
                        ..
                    } = item
                    {
                        skipping = undone.contains(&Uuid::from(*turn));
                    }
                    !skipping
                });
                if items.is_empty() {
                    continue;
                }
                kept.push(logged);
                continue;
            }
            _ => {}
        }
        if !skipping {
            kept.push(logged);
        }
    }
    kept
}

impl Actor {
    /// `orchestrator/fresh`: ends the orchestrator's idle session and its epoch, so its next
    /// message starts the next epoch from the packet. Refused while a turn runs.
    pub(super) async fn fresh(&mut self) -> Result<AgentRun, ErrorObject> {
        if !self.is_orchestrator() {
            return Err(ErrorObject::invalid_params(format!(
                "run {} isn't an orchestrator",
                self.id
            )));
        }
        self.effect_busy(ErrorKind::IdConflict)?;
        if self.busy() {
            return Err(ErrorObject::parallax(
                ErrorKind::IdConflict,
                format!(
                    "the orchestrator, run {}, is running; stop it before starting a fresh session",
                    self.id
                ),
            ));
        }
        if self.live.is_some() {
            self.end_session().await;
        }
        self.end_epoch(OrchestratorSessionEnd::UserFresh).await;
        self.row.state.session_id = None;
        self.save().await;
        self.flush().await;
        self.snapshot()
    }

    /// Ends the orchestrator's open epoch for `reason`, with its divider. Nothing when none is
    /// open.
    pub(super) async fn end_epoch(&mut self, reason: OrchestratorSessionEnd) {
        let run = self.row.id;
        let ended = store(&self.daemon, move |db| {
            db.end_orchestrator_session(run, stored(reason))
                .map_err(|e| store_error(&e))
        })
        .await;
        match ended {
            Ok(Some(epoch)) => self.push(AgentOutputItem::Epoch { epoch, reason }).await,
            Ok(None) => {}
            Err(error) => {
                warn!(run = %self.id, error = %error.message, "could not end an orchestrator's epoch");
            }
        }
    }

    /// Ends the orchestrator's session for a rewind it can't resume from (0114): its next message
    /// starts a new one, told what the rewind kept ([`Self::carried`]). The chat shows no divider,
    /// since the user went back in it.
    pub(super) async fn rewind_session(&mut self) {
        if self.live.is_some() {
            self.end_session().await;
        }
        let run = self.row.id;
        let ended = store(&self.daemon, move |db| {
            db.end_orchestrator_session(run, stored(OrchestratorSessionEnd::UserFresh))
                .map_err(|e| store_error(&e))
        })
        .await;
        if let Err(error) = ended {
            warn!(run = %self.id, error = %error.message, "could not end an orchestrator's epoch");
        }
        self.row.state.session_id = None;
    }

    /// Records the session an orchestrator's CLI reported: a new one ends the open epoch as not
    /// resumable, as when its resume fell back to the packet, and starts the next.
    pub(super) async fn began_session(&mut self, session_id: String) {
        if !self.is_orchestrator() {
            return;
        }
        let run = self.row.id;
        let began = store(&self.daemon, move |db| {
            db.begin_orchestrator_session(run, &session_id)
                .map_err(|e| store_error(&e))
        })
        .await;
        match began {
            Ok(Some((epoch, true))) => {
                let reason = OrchestratorSessionEnd::NotResumable;
                self.push(AgentOutputItem::Epoch { epoch, reason }).await;
            }
            Ok(_) => {}
            Err(error) => {
                warn!(run = %self.id, error = %error.message, "could not record an orchestrator's session");
            }
        }
    }

    /// `text` as the orchestrator's next turn: after the orchestrator's state again when its
    /// provider compacted the session since the last one began.
    pub(super) async fn after_compaction(&mut self, text: String) -> String {
        if !std::mem::take(&mut self.compacted) {
            return text;
        }
        let note = packet::after_compaction(&self.daemon, self.project, self.id).await;
        format!("{note}\n\n{text}")
    }

    /// The first message of the orchestrator's new session: the packet, then `text`, with the
    /// conversation so far when only the log has it ([`Self::carried`]).
    pub(super) async fn packet(&mut self, text: &str) -> String {
        let carried = match self.carried().await {
            Ok(carried) => carried,
            Err(error) => {
                warn!(run = %self.id, error = %error.message, "could not read an orchestrator's conversation");
                None
            }
        };
        packet::packet(&self.daemon, self.project, self.id, text, carried).await
    }

    /// The conversation a new session has to be told in the packet (0114): one the orchestrator
    /// copied from the chat it continues, before its own first session, and what a rewind kept,
    /// until a turn after it ends. Any other new session is the start of an epoch, whose packet
    /// points at the older conversation instead (0079).
    async fn carried(&mut self) -> Result<Option<String>, ErrorObject> {
        self.flush().await;
        let id = self.row.id;
        let (runs, first) = store(&self.daemon, move |db| {
            let error = |e| store_error(&e);
            let forked = db
                .get_thread(id)
                .map_err(error)?
                .is_some_and(|thread| thread.fields.forked_from.is_some());
            let sessions = db.orchestrator_sessions(id).map_err(error)?;
            Ok((crate::graph::runs(db, id)?, forked && sessions.is_empty()))
        })
        .await?;
        let undone = undone(&runs);
        if !first && undone.is_empty() {
            return Ok(None);
        }
        let events = without(logged_events(&self.daemon, self.id).await?, &undone);
        let conversation = handoff::handoff(
            &events,
            Budget::Summary {
                cap: handoff::HANDOFF_BYTES,
            },
        );
        Ok(Some(conversation).filter(|text| !text.is_empty()))
    }
}
