//! Threads attached to a message as context (PLX-372, decision 0047).
//!
//! `agent/start`, `thread/start`, and `agent/send` take `threads`, which [`check`] checks when
//! the request arrives. Once the message reaches a CLI, [`prompt`] puts a summary of each thread
//! ahead of the user's text: its id, its title, and what was said in it, rendered as 0014's handoff
//! renders a conversation, without tool calls, and kept to [`SUMMARY_BYTES`] by [`super::handoff`].
//! A thread the target has seen before sends only what was logged after that cursor. The transcript
//! keeps the user's own text, and the message's `turnStarted` lists the threads. A thread that
//! merged its context back (`thread_merge_back`, 0063) goes with the next message the same way,
//! and recording what that message read consumes its transfer.
//!
//! `thread/start` and `agent/send` also take `computers` and `remoteThreads` (0101), which
//! [`check_mentions`] checks. [`prompt`] says which computers the user named and how to run work on
//! them, and lists each thread on another computer as a reference for the agent to read with
//! `thread_read`, so attaching a long one costs nothing until then.
//!
//! Both take `models` too (0110), which [`check_models`] checks. [`prompt`] tells the agent to hand
//! each model its part of the work through its Parallax tools: `delegate_task`, or `thread_launch`
//! for a run that can't delegate, such as an orchestrator's.

use std::fmt::Write as _;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{ErrorKind, ModelRef, RemoteThreadRef, RunId, ScopeId};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::handoff::{self, Budget};
use super::{store, store_error};
use crate::peer::HOSTS_FRESH;
use crate::server::Daemon;

/// The most threads one message takes.
pub(crate) const MAX_THREADS: usize = 8;

/// About the most of one thread's conversation its summary holds, in bytes.
pub(crate) const SUMMARY_BYTES: usize = 32 * 1024;

/// What a message has attached as context beside its text and images.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Attachments {
    /// Threads on this host.
    pub threads: Vec<RunId>,
    /// Computers the user named, by relay id (0101).
    pub computers: Vec<String>,
    /// Threads on the user's other computers (0101).
    pub remote_threads: Vec<RemoteThreadRef>,
    /// Models the user named, already checked (0110).
    pub models: Vec<ModelRef>,
}

impl Attachments {
    /// Keeps the models `text` still names as `@"name"`, after an edit of the message: the agent is
    /// asked nothing of one the edit took out (0110).
    pub fn keep_named(&mut self, text: &str) {
        self.models
            .retain(|model| text.contains(&format!("@\"{}\"", model.name)));
    }
}

impl From<Vec<RunId>> for Attachments {
    fn from(threads: Vec<RunId>) -> Self {
        Self {
            threads,
            ..Self::default()
        }
    }
}

/// The longest title a thread on another computer may bring into a prompt, in bytes.
const MAX_REMOTE_TITLE_BYTES: usize = 256;

/// Checks `computers` and `remote_threads` as a message brings them: at most [`MAX_THREADS`] of
/// each, naming relay ids, with titles of a sane length.
pub(crate) fn check_mentions(
    computers: &[String],
    remote_threads: &[RemoteThreadRef],
) -> Result<(), ErrorObject> {
    if computers.len() > MAX_THREADS || remote_threads.len() > MAX_THREADS {
        return Err(ErrorObject::invalid_params(format!(
            "a message names at most {MAX_THREADS} computers and {MAX_THREADS} threads on them"
        )));
    }
    let ids = computers
        .iter()
        .chain(remote_threads.iter().map(|thread| &thread.computer));
    for id in ids {
        if !crate::remote::is_host_id(id) {
            return Err(ErrorObject::invalid_params(format!(
                "{id:?} isn't a computer's relay id"
            )));
        }
    }
    if remote_threads
        .iter()
        .any(|thread| thread.title.len() > MAX_REMOTE_TITLE_BYTES)
    {
        return Err(ErrorObject::invalid_params(format!(
            "a thread's title is at most {MAX_REMOTE_TITLE_BYTES} bytes"
        )));
    }
    Ok(())
}

/// The longest provider instance id, model id, or name a named model may have, in bytes.
const MAX_MODEL_BYTES: usize = 256;

/// `models` without repeats of one model on one provider instance, in order, after checking there
/// are at most [`MAX_THREADS`], each with an instance, a model id, and sane lengths. Whether the
/// instance and the model still exist is `delegate_task`'s to say, since a message can wait in the
/// queue while they change.
pub(crate) fn check_models(models: Vec<ModelRef>) -> Result<Vec<ModelRef>, ErrorObject> {
    let mut unique: Vec<ModelRef> = Vec::with_capacity(models.len().min(MAX_THREADS));
    for model in models {
        let ModelRef {
            backend,
            model: id,
            name,
        } = &model;
        if backend.trim().is_empty() || id.trim().is_empty() {
            return Err(ErrorObject::invalid_params(
                "a named model needs its backend and its model id",
            ));
        }
        if [backend, id, name]
            .iter()
            .any(|value| value.len() > MAX_MODEL_BYTES)
        {
            return Err(ErrorObject::invalid_params(format!(
                "a named model's backend, model id, and name are at most {MAX_MODEL_BYTES} bytes each"
            )));
        }
        if unique
            .iter()
            .any(|seen| seen.backend == *backend && seen.model == *id)
        {
            continue;
        }
        if unique.len() == MAX_THREADS {
            return Err(ErrorObject::invalid_params(format!(
                "a message names at most {MAX_THREADS} models"
            )));
        }
        unique.push(model);
    }
    Ok(unique)
}

/// `text` as its CLI gets it, and the source `seq` each attached thread's summary read.
pub(super) struct Prompt {
    pub text: String,
    pub seen: Vec<(Uuid, u64)>,
}

/// `threads` without repeats, in order, after checking there are at most [`MAX_THREADS`] and
/// each is a thread on this host (`threadNotFound` otherwise).
pub(crate) async fn check(daemon: &Daemon, threads: Vec<RunId>) -> Result<Vec<RunId>, ErrorObject> {
    let mut unique = Vec::with_capacity(threads.len());
    for id in threads {
        if !unique.contains(&id) {
            unique.push(id);
        }
    }
    if unique.len() > MAX_THREADS {
        return Err(ErrorObject::invalid_params(format!(
            "threads must list at most {MAX_THREADS} threads"
        )));
    }
    if unique.is_empty() {
        return Ok(unique);
    }
    store(daemon, move |db| {
        for &id in &unique {
            if db
                .get_thread(id.into())
                .map_err(|e| store_error(&e))?
                .is_none()
            {
                return Err(ErrorObject::parallax(
                    ErrorKind::ThreadNotFound,
                    format!("no thread has run id {id}"),
                ));
            }
        }
        Ok(unique)
    })
    .await
}

/// `text` as its CLI gets it: a summary of each of `attachments`' threads first, from what their
/// logs hold now, then of each thread that merged its context back into `target`
/// (`thread_merge_back`, 0063) and isn't among them, then the computers and the threads on them it
/// names (0101), then the models it names (0110). `text` alone when there are none. `scope` is
/// `target`'s, which may not be recorded yet.
pub(super) async fn prompt(
    daemon: &Daemon,
    target: RunId,
    scope: ScopeId,
    attachments: &Attachments,
    text: &str,
) -> Result<Prompt, ErrorObject> {
    let threads = attachments.threads.as_slice();
    let merged: Vec<RunId> = store(daemon, move |db| {
        db.pending_transfer_sources(target.into())
            .map_err(|e| store_error(&e))
    })
    .await?
    .into_iter()
    .filter_map(|id| RunId::try_from(id).ok())
    .filter(|id| !threads.contains(id))
    .collect();
    let mut mentions = mentioned(daemon, attachments).await;
    if !attachments.models.is_empty() {
        let delegates = store(daemon, move |db| {
            crate::delegation::can_delegate(db, target, scope).map_err(|e| store_error(&e))
        })
        .await?;
        mentions.push_str(&named_models(&attachments.models, delegates));
    }
    if threads.is_empty() && merged.is_empty() && mentions.is_empty() {
        return Ok(Prompt {
            text: text.to_owned(),
            seen: Vec::new(),
        });
    }
    let mut prompt = String::new();
    let mut seen = Vec::with_capacity(threads.len() + merged.len());
    for (header, threads) in [(ATTACHED, threads), (MERGED, merged.as_slice())] {
        if threads.is_empty() {
            continue;
        }
        prompt.push_str(header);
        for &id in threads {
            let _ = writeln!(prompt, "<thread id=\"{id}\">");
            if let Some(title) = title(daemon, id).await? {
                let _ = writeln!(prompt, "Title: {title}");
            }
            let (summary, cursor) = summary(daemon, target, id).await?;
            seen.push((id.into(), cursor));
            let _ = write!(prompt, "{summary}\n</thread>\n\n");
        }
    }
    prompt.push_str(&mentions);
    let _ = write!(prompt, "The user's message:\n{text}");
    Ok(Prompt { text: prompt, seen })
}

/// What a message says about the computers and the threads on them it names, each computer by id
/// and, when the relay can say soon, by name.
async fn mentioned(daemon: &Daemon, attachments: &Attachments) -> String {
    let Attachments {
        computers,
        remote_threads,
        ..
    } = attachments;
    let mut text = String::new();
    if !computers.is_empty() {
        text.push_str(COMPUTERS);
        for id in computers {
            let name = daemon.relay_peers.name_of(daemon, id, HOSTS_FRESH).await;
            let _ = writeln!(
                text,
                "<computer id=\"{id}\" name={} />",
                super::wake::quoted(&name)
            );
        }
        text.push('\n');
    }
    if !remote_threads.is_empty() {
        text.push_str(REMOTE_THREADS);
        for thread in remote_threads {
            let RemoteThreadRef {
                computer,
                run_id,
                title,
            } = thread;
            let name = daemon
                .relay_peers
                .name_of(daemon, computer, HOSTS_FRESH)
                .await;
            let _ = writeln!(
                text,
                "<thread computer=\"{computer}\" computerName={} runId=\"{run_id}\" title={} />",
                super::wake::quoted(&name),
                super::wake::quoted(title),
            );
        }
        text.push('\n');
    }
    text
}

/// What a message says about the models it names: how to hand each its part of the work, with
/// `delegate_task` when the run `delegates`, and with `thread_launch` when plxd refuses it that.
fn named_models(models: &[ModelRef], delegates: bool) -> String {
    let (call, provider) = if delegates {
        (
            "delegate_task with target.providerInstanceId and target.model",
            "providerInstanceId",
        )
    } else {
        ("thread_launch with backend and model", "backend")
    };
    let mut text = format!("{MODELS_ASK} {call} {MODELS_HOW}\n\n");
    for ModelRef {
        backend,
        model,
        name,
    } in models
    {
        let _ = writeln!(
            text,
            "<model name={} {provider}={} model={} />",
            super::wake::quoted(name),
            super::wake::quoted(backend),
            super::wake::quoted(model),
        );
    }
    text.push('\n');
    text
}

/// What comes before the models a message names: that the user wants them to do the work, up to
/// the tool that starts one.
const MODELS_ASK: &str = "The user named these models in their message as @\"name\", which asks you to have each do \
     its part of the work itself. For each one, call";

/// The rest of it, after the tool. Without the limits, agents do the part themselves or give it to
/// a native subagent on their own model.
const MODELS_HOW: &str = "exactly as given here. It doesn't see this conversation, so put everything it needs in its \
     task: only its part, or the whole request when the message doesn't split it. Don't do its \
     part yourself, and don't use a subagent of your own or another model in its place. When it \
     ends, give the user its result and say which model it's from. If it can't start or fails, \
     say so. Skip the call only when the message just talks about the model and asks nothing of \
     it:";

/// What comes before the computers a message names.
const COMPUTERS: &str = "The user named these of their computers. To run work on one, pass its id as computer to \
     thread_launch or as target.computer to delegate_task; linked_computers shows if it takes \
     work now. It has only what is pushed:\n\n";

/// What comes before the threads on other computers a message names.
const REMOTE_THREADS: &str = "The user attached these threads from their other computers. Read one when you need it \
     with thread_read, passing its runId and computer:\n\n";

/// What comes before the threads attached to a message.
const ATTACHED: &str = "The user attached these Parallax threads for context. Each holds what was said in \
     it, oldest first, without tool calls:\n\n";

/// What comes before the threads that merged their context back (0063).
const MERGED: &str = "These Parallax threads merged their context back into this one: what was said in \
     each since it forked or since you last read it, oldest first, without tool calls:\n\n";

/// Thread `id`'s title, when it has one (0041). A thread deleted since [`check`] has none.
async fn title(daemon: &Daemon, id: RunId) -> Result<Option<String>, ErrorObject> {
    store(daemon, move |db| {
        let thread = db.get_thread(id.into()).map_err(|e| store_error(&e))?;
        Ok(thread.and_then(|thread| thread.fields.title))
    })
    .await
}

/// Thread `source`'s conversation for `target`: a full summary the first time, then only what
/// was logged after the last cursor.
async fn summary(
    daemon: &Daemon,
    target: RunId,
    source: RunId,
) -> Result<(String, u64), ErrorObject> {
    let seen = store(daemon, move |db| {
        db.attached_seen(target.into(), source.into())
            .map_err(|e| store_error(&e))
    })
    .await?;
    let events = super::actor::logged_events(daemon, source).await?;
    let cursor = events.last().map_or(seen.unwrap_or(0), |event| event.seq);
    let budget = match seen {
        Some(seq) => Budget::Since {
            seq,
            cap: SUMMARY_BYTES,
        },
        None => Budget::Summary { cap: SUMMARY_BYTES },
    };
    Ok((handoff::handoff(&events, budget), cursor))
}
