//! One run's actor: the task that owns a run for as long as plxd runs.
//!
//! It takes commands (`agent/send`, `agent/cancel`, `agent/approve`, `agent/accept`,
//! `agent/openPr`, the Git menu's in `git`, `thread/delete`) and the run's backend events in one
//! loop, so nothing about a run needs a lock, and events are logged in the order they happened.
//!
//! A push or Open PR, whose network steps can each take minutes, is the run's effect (PLX-458):
//! it runs in a task of its own, one at a time, and its result comes back into the loop, which
//! keeps taking commands meanwhile. While it runs, the run starts no CLI: a message waits in the
//! queue until it ends, and commit, push, Open PR, Accept, and delete refuse the run as busy. A
//! cancel lets it finish, since a push stopped halfway leaves `origin` in a state nobody knows.
//!
//! A git status is read off the loop too (PLX-1898), one at a time and beside a running turn. What
//! commits, changes, or removes the run's folder waits for it.
//!
//! It also keeps the permission requests its CLI waits on (PLX-222, decision 0031): it logs each
//! one, passes `agent/approve`'s answer to the CLI, and logs how each one ended, including when a
//! cancel, a stop, or the CLI's exit ends it first. A request has no timer (PLX-726).
//!
//! The CLI is the thread's session (0060): [`Run::hold`] keeps it open after its turn, so a
//! follow-up goes to the live process. A turn settles once the last one in flight ends with
//! nothing waiting: its commit, `agent.finished`, and wake-ups run then, while the process stays
//! up. The session is released [`SESSION_IDLE`] after that, later while its tool calls,
//! background commands, or subagents are still open, up to [`SESSION_MAX_PIN`], or sooner once
//! more than the host's [`super::MAX_IDLE_SESSIONS`] with none open are idle and it is the least
//! recently used, or at once on archive, settle, Accept, an orchestrator join, its orchestrator's
//! replacement, or a failed turn, which ends its process so its `Finished` says why.
//!
//! A message sent while its CLI works on a turn waits in the run's queue (PLX-370, decision
//! 0048), stored so a restart keeps it, until the turn ends; then it goes to the same CLI. A
//! message that changes what its CLI runs with (its model, another run option, or account) can't
//! reach a CLI that's running, so it waits, with every message after it, until that CLI is
//! released and exits; then each goes to a new CLI process in turn. A new
//! account on another backend moves the run there: the session can't follow, so a new one starts
//! in the same place, told the conversation so far. Clients list, edit, reorder, and cancel what
//! waits, and a steer goes into the running turn instead, through the backend, or by cancelling
//! the CLI and resuming it with the message where the backend takes no messages while it runs.
//! Hidden messages that wait together go as one turn (PLX-1845).
//!
//! An orchestrator (0024) differs in three places: it starts in a detached worktree at the
//! integration branch's tip, refreshed before each CLI process (0042), with a thread's Parallax
//! tools and no sandbox (PLX-380), it is never committed, and only the project's current one
//! wakes. Any run wakes when children it launched finish (PLX-42, PLX-380, [`super::wake`]).
//!
//! A thread in its repository's own checkout has no worktree: every launch, a resume included,
//! starts in the checkout, and it is never committed either.
//!
//! A run a usage limit stopped waits for the limit to reset and resumes itself (PLX-371,
//! [`waiting`]). An orchestrator's child that waits to be placed starts with its first message once
//! [`super::placement`] finds it an account ([`placed`]).

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, PoisonError};
use std::time::Duration;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{AcceptId, AgentMerge, CliKind};
use parallax_protocol::{
    AccountChoice, AccountId, AgentApprovalAnswer, AgentApprovalBy, AgentApprovalDecision,
    AgentApproveParams, AgentApproveResult, AgentBackgroundTask, AgentFailureKind, AgentOutcome,
    AgentOutputItem, AgentPermission, AgentRun, ApprovalId, DiffSummary, ErrorKind, GitStatus,
    ImageId, InboxKind, OrchestratorSessionEnd, ParallaxEvent, PromptImage, QueueResult,
    QueuedMessage, Role, RunId, ScopeId, TurnId, WakeReason,
};
use parallax_store::{
    QueuedRow, Run as RunRow, RunAccept, SessionModelUsage, StoredImage, Worktree,
};
use serde::{Deserialize, Serialize};
use tokio::sync::{OwnedSemaphorePermit, mpsc, oneshot};
use tokio::task::{JoinError, JoinHandle};
use tokio::time::{Instant, sleep_until};
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};
use uuid::Uuid;

use super::approvals::{self, Approvals, Lookup, ended};
use super::attached::{self, Attachments};
use super::convert::{
    self, WORKSPACE_WRITE, agent_run, item_bytes, option_name, option_value, output_item,
};
use super::handoff::{self, Budget, HandoffEvent};
use super::resume::Resumes;
use super::wake::{self, Wakes};
use super::worker::{sandbox_path, worker_unavailable};
use super::{Place, Prepared, RunOptions, prepare, store, store_error};
use crate::backend::{
    AccountRef, Answer, AnswerError, ApprovalRequest, Backend, Credential, Decision, Event,
    EventStream, Failure, FailureKind, FollowUp, ModelUsage, Outcome, Resume, Run, RunRequest,
    SendError, ThreadTools, Usage, WorkerSandbox, is_compact,
    run_temp::{self, RunTemp},
};
use crate::routing;
use crate::server::Daemon;
use crate::store::Tx;
use crate::worktree::{DiffStat, RunFolder, github_pr_urls};

mod epoch;
mod git;
mod placed;
mod revert;
mod waiting;
pub(crate) use git::{GitAction, WorkAction};

/// How long transcript items wait to be sent together as one `agent.output` (0007).
const COALESCE: Duration = Duration::from_millis(50);

/// How long an actor with nothing only it holds waits for a command before it stops (PLX-459).
/// The next command starts a fresh one from the store.
pub(super) const IDLE: Duration = Duration::from_mins(10);

/// How long a session with no turn stays open, as T3 Code's `DEFAULT_IDLE_TIMEOUT_MS` (0060).
pub(super) const SESSION_IDLE: Duration = Duration::from_mins(30);

/// The longest open tool calls, background commands, or subagents defer an idle session's
/// release, one [`SESSION_IDLE`] at a time, as T3 Code's `DEFAULT_MAX_IDLE_PIN_MS`.
const SESSION_MAX_PIN: Duration = Duration::from_hours(4);

/// An `agent.output` is sent early once its items reach about this many bytes.
const MAX_BATCH_BYTES: usize = 256 * 1024;

/// The inbox item an orchestrator adds when its wake-ups pause (PLX-401, 0043).
const WAKEUPS_PAUSED: &str =
    "Wake-ups paused. Your next message to the orchestrator lets them through.";

/// Between the texts of hidden messages that go as one turn, so the agent reads each as an update
/// of its own (PLX-1845).
const BETWEEN_UPDATES: &str = "\n\n---\n\n";

/// The inbox item for a child's CLI ending (PLX-401, 0043): `done` with its diff stats, or
/// `failed`. A cancelled or interrupted child adds none, since the user or plxd stopped it.
fn ended_item(run: &AgentRun, outcome: &AgentOutcome) -> Option<(InboxKind, String)> {
    match outcome {
        AgentOutcome::Completed { .. } => {
            let changes = run.diff.as_ref().map_or_else(
                || "no changes".to_owned(),
                |diff| {
                    format!(
                        "{} files (+{} -{})",
                        diff.files, diff.insertions, diff.deletions
                    )
                },
            );
            Some((
                InboxKind::Done,
                format!("{}: done, {changes}", wake::task(&run.prompt)),
            ))
        }
        AgentOutcome::Failed { message, .. } => {
            Some((InboxKind::Failed, failed_text(&run.prompt, message)))
        }
        _ => None,
    }
}

/// A `failed` inbox item's text: the child's task and what went wrong.
fn failed_text(prompt: &str, message: &str) -> String {
    format!(
        "{}: failed: {}",
        wake::task(prompt),
        wake::one_line(message, wake::EXCERPT_BYTES)
    )
}

/// A computer use permission request (PLX-897): the app, and where its resolution goes.
struct ComputerAsk {
    app: String,
    waiting: Vec<oneshot::Sender<AgentApproveResult>>,
}

/// What an actor is asked to do.
pub(super) enum Command {
    /// `agent/send` or `message.dispatch`, after the running turn, into it (PLX-370), or in
    /// place of it.
    Send {
        message: Queued,
        delivery: Delivery,
        reply: oneshot::Sender<Result<AgentRun, ErrorObject>>,
    },
    /// `queue/*` (PLX-370).
    Queue {
        op: QueueOp,
        command_id: Option<Uuid>,
        reply: oneshot::Sender<Result<QueueResult, ErrorObject>>,
    },
    /// `agent/cancel`.
    Cancel {
        /// The thread that stopped the run through its Parallax tools (0041).
        from: Option<RunId>,
        reply: oneshot::Sender<Result<AgentRun, ErrorObject>>,
    },
    /// `run.interrupt` (0059): stops the running turn and keeps the queue, held until
    /// `queue.resume` when `hold_queue`.
    Interrupt {
        hold_queue: bool,
        reply: oneshot::Sender<Result<AgentRun, ErrorObject>>,
    },
    /// `pr/link` or `pr/unlink` (0041), with a checked URL.
    LinkPr {
        url: String,
        linked: bool,
        reply: oneshot::Sender<Result<AgentRun, ErrorObject>>,
    },
    /// `agent/approve` (PLX-222), with its params checked.
    Approve {
        params: AgentApproveParams,
        reply: oneshot::Sender<Result<AgentApproveResult, ErrorObject>>,
    },
    /// `computer/ask` (PLX-897): logs a permission request for `app` that plxd answers itself, or
    /// joins the one waiting for it, and replies at once with where its resolution will come.
    ComputerAsk {
        app: String,
        reply: oneshot::Sender<Result<oneshot::Receiver<AgentApproveResult>, ErrorObject>>,
    },
    /// `agent/accept`.
    Accept {
        id: AcceptId,
        reviewed: Option<String>,
        reply: oneshot::Sender<Result<(AgentRun, AgentMerge), ErrorObject>>,
    },
    /// `agent/openPr` (PLX-168).
    OpenPr {
        title: String,
        body: String,
        reply: oneshot::Sender<Result<String, ErrorObject>>,
    },
    /// `checkpoint.rollback` (0062).
    Revert {
        command_id: Uuid,
        ordinal: u32,
        restore_files: bool,
        reply: oneshot::Sender<Result<AgentRun, ErrorObject>>,
    },
    /// `agent/gitStatus`, `agent/commit`, or `agent/push` (PLX-298).
    Git {
        action: GitAction,
        reply: oneshot::Sender<Result<GitStatus, ErrorObject>>,
    },
    /// `thread/inspectWork` or `thread/packWork` (PLX-1992).
    Work(WorkAction),
    /// `thread/delete` (#110) and `orchestrator/delete` (PLX-338): stops the run's CLI, waits for
    /// it to exit, and deletes the run. A push or Open PR in flight refuses it, unless `wait`.
    Delete {
        wait: bool,
        command_id: Option<Uuid>,
        reply: oneshot::Sender<Result<(), ErrorObject>>,
    },
    /// A child of this run finished, or a run started in this orchestrator, as
    /// [`wake::summary`] and [`wake::started`] tell it (PLX-42, PLX-380), with the ids of the
    /// questions it names (PLX-469), the task it delegated that ended, if any (0063), and the
    /// newest stored end of a child it names (PLX-936).
    Wake(String, Vec<Uuid>, Option<Uuid>, Option<jiff::Timestamp>),
    /// `agent/resumeNow` (PLX-371).
    ResumeNow {
        reply: oneshot::Sender<Result<AgentRun, ErrorObject>>,
    },
    /// `agent/stopTask` (PLX-777).
    StopTask {
        task_id: String,
        reply: oneshot::Sender<Result<(), ErrorObject>>,
    },
    /// `agent/setPermission`.
    SetPermission(AgentPermission, Reply<AgentRun>),
    /// `agent/autoResume` (PLX-371).
    AutoResume {
        auto_resume: Option<bool>,
        reply: oneshot::Sender<Result<AgentRun, ErrorObject>>,
    },
    /// Starts an orchestrator's child that waited to be placed on `account` (PLX-413, 0046).
    Place {
        account: AccountChoice,
        pending: super::placement::Pending,
        reply: oneshot::Sender<Result<AgentRun, ErrorObject>>,
    },
    /// `orchestrator/fromThreads` (0042): the run joins Orchestrator `project` as `parent`'s child.
    Join {
        project: ScopeId,
        parent: RunId,
        reply: oneshot::Sender<Result<AgentRun, ErrorObject>>,
    },
    /// Names the run's worktree branch for `slug`, once its thread is named (0058).
    RenameBranch {
        slug: String,
        reply: oneshot::Sender<Result<(), ErrorObject>>,
    },
    /// `provider-session.detach` (0060): releases the run's session, after its turn if one runs.
    Detach,
    /// `orchestrator/fresh` (PLX-937): ends an orchestrator's session, so its next message starts
    /// the next epoch.
    Fresh {
        reply: oneshot::Sender<Result<AgentRun, ErrorObject>>,
    },
}

impl Command {
    /// Whether the command runs while a checkpoint revert is pending (0062): the revert itself,
    /// a detach, or a read of the git status or the queue.
    fn runs_while_reverting(&self) -> bool {
        matches!(
            self,
            Self::Revert { .. }
                | Self::Detach
                | Self::Git {
                    action: GitAction::Status,
                    ..
                }
                | Self::Queue {
                    op: QueueOp::List,
                    ..
                }
        )
    }

    /// Answers the command with `error` without running it.
    fn refuse(self, error: ErrorObject) {
        fn fail<T>(reply: Reply<T>, error: ErrorObject) {
            let _ = reply.send(Err(error));
        }
        match self {
            Self::Send { reply, .. }
            | Self::Cancel { reply, .. }
            | Self::Interrupt { reply, .. }
            | Self::LinkPr { reply, .. }
            | Self::ResumeNow { reply }
            | Self::AutoResume { reply, .. }
            | Self::SetPermission(_, reply)
            | Self::Place { reply, .. }
            | Self::Revert { reply, .. }
            | Self::Fresh { reply }
            | Self::Join { reply, .. } => fail(reply, error),
            Self::Accept { reply, .. } => fail(reply, error),
            Self::Approve { reply, .. } => fail(reply, error),
            Self::ComputerAsk { reply, .. } => fail(reply, error),
            Self::Queue { reply, .. } => fail(reply, error),
            Self::OpenPr { reply, .. } => fail(reply, error),
            Self::Git { reply, .. } => fail(reply, error),
            Self::Work(action) => action.refuse(error),
            Self::Delete { reply, .. }
            | Self::RenameBranch { reply, .. }
            | Self::StopTask { reply, .. } => fail(reply, error),
            Self::Wake(..) | Self::Detach => {}
        }
    }
}

/// What `queue/*` and the queued-run commands ask of the run's queue (PLX-370, 0059). `Resume`
/// is `queue.resume`, which lets a queue held after a Stop go on.
pub(crate) enum QueueOp {
    List,
    Edit { id: TurnId, text: String },
    Reorder { ids: Vec<TurnId> },
    Cancel { id: TurnId },
    Steer { id: TurnId },
    Resume,
}

/// How a message reaches the run (0059's dispatch modes).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Delivery {
    /// After the running turn, or now when none runs.
    Queue,
    /// Into the running turn, or by stopping and resuming it where the backend can't take it.
    Steer,
    /// By stopping the running turn and resuming the run with it, whatever the backend.
    Restart,
}

/// A message waiting for the run's CLI: one sent during a turn, one that changes what the CLI
/// runs with, or one sent after either. Stored, so a restart keeps it (PLX-370).
#[derive(Clone)]
pub(super) struct Queued {
    pub turn_id: TurnId,
    pub text: String,
    /// Its images, already checked (PLX-191).
    pub images: Vec<PromptImage>,
    /// What is attached to it, already checked (PLX-372).
    pub attachments: Attachments,
    /// New options for the run (PLX-161, PLX-163).
    pub options: RunOptions,
    /// A new account for the run, perhaps on another backend.
    pub account: Option<AccountChoice>,
    /// The thread that sent it through its Parallax tools (0041).
    pub from: Option<RunId>,
    /// plxd's own message, not the user's, such as a scheduled task's or a pull request watch's,
    /// which an orchestrator's packet leaves out of the user's messages (PLX-937).
    pub parallax: bool,
    /// plxd's own message that clients draw nothing for, such as a pull request watch's
    /// (PLX-1247). No queue list has it, and it never shows as held.
    pub hidden: bool,
}

/// What a stored [`Queued`] keeps beside its text, as its row's JSON. `held` is the queue's:
/// every row of a held queue has it (0059).
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct QueuedExtra {
    images: Vec<PromptImage>,
    #[serde(flatten)]
    attachments: Attachments,
    options: RunOptions,
    account: Option<AccountChoice>,
    from: Option<RunId>,
    parallax: bool,
    hidden: bool,
    held: bool,
}

impl Queued {
    fn row(&self, held: bool) -> QueuedRow {
        let extra = QueuedExtra {
            images: self.images.clone(),
            attachments: self.attachments.clone(),
            options: self.options.clone(),
            account: self.account.clone(),
            from: self.from,
            parallax: self.parallax,
            hidden: self.hidden,
            held,
        };
        QueuedRow {
            turn_id: self.turn_id.into(),
            text: self.text.clone(),
            // Plain data, which serializes.
            extra: serde_json::to_string(&extra).unwrap_or_default(),
        }
    }

    /// `row` as it was stored, and whether its queue was held, or `None` if it's corrupt.
    fn from_row(row: QueuedRow) -> Option<(Self, bool)> {
        let turn_id = TurnId::try_from(row.turn_id).ok()?;
        let extra: QueuedExtra = serde_json::from_str(&row.extra).ok()?;
        Some((
            Self {
                turn_id,
                text: row.text,
                images: extra.images,
                attachments: extra.attachments,
                options: extra.options,
                account: extra.account,
                from: extra.from,
                parallax: extra.parallax,
                hidden: extra.hidden,
            },
            extra.held,
        ))
    }

    /// It, for the live CLI as its next turn, after the summaries of the threads attached to it
    /// (PLX-372).
    async fn follow_up(
        &self,
        daemon: &Daemon,
        target: RunId,
        scope: ScopeId,
    ) -> Result<(FollowUp, Vec<(Uuid, u64)>), ErrorObject> {
        let prompt = attached::prompt(daemon, target, scope, &self.attachments, &self.text).await?;
        Ok((
            FollowUp {
                turn_id: self.turn_id,
                text: prompt.text,
                images: self.images.clone(),
                steer: false,
                model: None,
                permission: None,
            },
            prompt.seen,
        ))
    }

    fn message(&self) -> QueuedMessage {
        QueuedMessage {
            id: self.turn_id,
            text: self.text.clone(),
            images: u32::try_from(self.images.len()).unwrap_or(u32::MAX),
            threads: self.attachments.threads.clone(),
        }
    }
}

/// The messages of `queued` that clients list: all but the hidden ones.
fn listed<'a>(queued: impl IntoIterator<Item = &'a Queued>) -> Vec<QueuedMessage> {
    queued
        .into_iter()
        .filter(|queued| !queued.hidden)
        .map(Queued::message)
        .collect()
}

/// A stored queue's `rows`, held (0060), and the messages its `queue.updated` lists. A corrupt
/// row is left out, as [`Actor::load_queue`] leaves it out.
pub(super) fn held(rows: Vec<QueuedRow>) -> (Vec<QueuedRow>, Vec<QueuedMessage>) {
    let queued: Vec<Queued> = rows
        .into_iter()
        .filter_map(Queued::from_row)
        .map(|(queued, _)| queued)
        .collect();
    let rows = queued.iter().map(|queued| queued.row(true)).collect();
    (rows, listed(&queued))
}

/// Where a request's answer goes.
type Reply<T> = oneshot::Sender<Result<T, ErrorObject>>;

/// What a run's effect returns to its actor (PLX-458): its result, with the reply of the request
/// that started it.
enum Finished {
    Push(Result<GitStatus, ErrorObject>, Reply<GitStatus>),
    OpenPr(Result<String, ErrorObject>, Reply<String>),
}

struct Live {
    run: Arc<dyn Run>,
    events: EventStream,
    /// A worker's temp folder (PLX-130), removed once the CLI has exited: `events` ends only
    /// then.
    temp: Option<RunTemp>,
    /// When its last turn settled, while no turn has started since (0060).
    settled: Option<Instant>,
    /// When an idle session is next checked for release.
    release_at: Option<Instant>,
    /// `hold(false)` was sent: the CLI exits once it has nothing outstanding, and takes no new
    /// turn.
    released: bool,
}

impl Live {
    fn new(run: Arc<dyn Run>, events: EventStream, temp: Option<RunTemp>) -> Self {
        Self {
            run,
            events,
            temp,
            settled: None,
            release_at: None,
            released: false,
        }
    }
}

/// plxd's own executable, which serves `plxd mcp` to a run's CLI, even after a self-update
/// renamed a new one over it ([`crate::paths::own_exe`]).
fn plxd_program() -> Result<PathBuf, String> {
    crate::paths::own_exe()
        .map_err(|error| format!("could not find plxd's own executable: {error}"))
}

/// What a run's CLI starts with besides its account and prompt, from [`Actor::launch`].
struct Setup {
    cwd: PathBuf,
    sandbox: Option<WorkerSandbox>,
    temp: Option<RunTemp>,
    tools: Option<ThreadTools>,
    thread_tools: Option<ThreadTools>,
    thread: bool,
    instructions: Option<String>,
}

#[derive(Default)]
struct Batch {
    items: Vec<AgentOutputItem>,
    bytes: usize,
    since: Option<Instant>,
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "independent facts about a run's actor, not states of one thing"
)]
pub(super) struct Actor {
    daemon: Arc<Daemon>,
    id: RunId,
    project: ScopeId,
    row: RunRow,
    /// The run's worktree, until `agent/accept` removes it.
    worktree: Option<Worktree>,
    live: Option<Live>,
    /// Whether the run is a thread in another's worktree, whose turns take the host's shared
    /// slots (0063), once read.
    shared: Option<bool>,
    /// A shared thread's slot, held from a turn's start to its end.
    shared_slot: Option<OwnedSemaphorePermit>,
    /// The run's place in line for a slot, for a turn that waits for one.
    slot_wait: Option<SlotWait>,
    /// The push or Open PR running for the run, off this loop (PLX-458).
    effect: Option<JoinHandle<Finished>>,
    /// The newest git status being read, off this loop, which ends after those before it
    /// (PLX-1898).
    status_read: Option<JoinHandle<()>>,
    batch: Batch,
    /// Messages sent to the run, by turn id, reloaded from the store after a restart. They make
    /// `agent/send` idempotent across CLI processes and fill in the logged `TurnStarted.text`.
    turns: HashMap<TurnId, String>,
    /// The stored images of messages a CLI took, by turn id (`None` for the prompt's), until
    /// their `TurnStarted` lists them (PLX-191, decision 0026).
    images: HashMap<Option<TurnId>, Vec<ImageId>>,
    /// The threads attached to messages a CLI took, by turn id as `images`, until their
    /// `TurnStarted` lists them (PLX-372).
    attached: HashMap<Option<TurnId>, Attachments>,
    /// The latest prompt or message, for the commit message.
    last_message: String,
    /// Messages waiting for the run's CLI, first to be sent first (PLX-370).
    queued: VecDeque<Queued>,
    /// Whether a Stop holds `queued` until `queue.resume` (0059). Stored with each queued row.
    queue_held: bool,
    pending_revert: Option<revert::Pending>,
    /// Turns the live CLI has been given and hasn't finished: while there are any, a queued
    /// message waits.
    in_flight: usize,
    /// The live CLI's tool calls with no result and background tasks not ended, which defer its
    /// session's release (0060, PLX-725).
    open_work: HashSet<String>,
    /// Messages the live CLI took and hasn't started a turn for: one it drops instead, as a CLI
    /// that exits first does, waits again for the next CLI.
    handed: Vec<Queued>,
    stopping: bool,
    /// Set once `thread/delete` or `orchestrator/delete` removed the run: the actor stops, refusing
    /// what is still queued.
    deleted: bool,
    /// The run's wake-ups, as a parent (PLX-42, PLX-380).
    wakes: Wakes,
    /// What a usage limit's resume needs (PLX-371).
    resumes: Resumes,
    /// The permission requests its CLIs asked (PLX-222).
    approvals: Approvals,
    /// The permission requests plxd asked for computer use (PLX-897), which `agent/approve`
    /// answers here rather than in the CLI: each one's app and the `computer/ask`s waiting on it.
    computer_asks: HashMap<ApprovalId, ComputerAsk>,
    /// How a computer use request ended while no `computer/ask` waited on it, as between two of
    /// its 50 s rounds, by app in lowercase, until the next ask for the app takes it. Not Always
    /// allow, which is saved.
    computer_answers: HashMap<String, AgentApproveResult>,
    /// The tool calls running `gh pr create`, by call id, until their results link the pull
    /// requests they print (PLX-318).
    pr_calls: HashSet<String>,
    /// The threads that sent messages through their Parallax tools, by turn id, until the
    /// messages' `TurnStarted` names them or they're dropped (0041). A waiting message's sender is
    /// stored with it (PLX-370), and [`Self::load_queue`] puts it back here.
    senders: HashMap<TurnId, RunId>,
    /// The cursor of the turn the live CLI is finishing ([`Event::TurnCursor`]), until its
    /// `TurnFinished` item carries it.
    cursor: Option<String>,
    /// The messages plxd sent as its own ([`Queued::parallax`]), by turn id, until they're
    /// recorded as sent.
    parallax_turns: HashSet<TurnId>,
    /// The messages clients draw nothing for ([`Queued::hidden`]), by turn id. Kept as
    /// [`Self::turns`] keeps its text, since an account fallback starts the same turn again.
    hidden_turns: HashSet<TurnId>,
    /// The waiting messages last joined as one turn, and that turn's id ([`Self::join_hidden`]).
    /// Kept in case its CLI drops it.
    joined: Option<(TurnId, Vec<Queued>)>,
    /// Whether an orchestrator's provider compacted its session since its last turn began, so the
    /// next one carries the orchestrator's state again (PLX-937). Lost on a restart.
    compacted: bool,
}

impl Actor {
    /// `turns` is what a run already sent, from the store (#190): empty for a run just created by
    /// `agents::start`, and loaded by `actor_for` for a run whose actor is spawned fresh, so a
    /// restarted plxd still recognizes a retried `agent/send`.
    pub fn new(
        daemon: Arc<Daemon>,
        row: RunRow,
        worktree: Option<Worktree>,
        turns: HashMap<TurnId, String>,
    ) -> Self {
        let id = RunId::try_from(row.id).unwrap_or_else(|_| RunId::generate());
        let project = ScopeId::try_from(row.fields.project_id).unwrap_or_else(|_| {
            warn!(run = %row.id, "a stored run's project id is not a UUIDv7");
            ScopeId::generate()
        });
        let last_message = row.fields.prompt.clone();
        Self {
            daemon,
            id,
            project,
            row,
            worktree,
            live: None,
            shared: None,
            shared_slot: None,
            slot_wait: None,
            effect: None,
            status_read: None,
            batch: Batch::default(),
            turns,
            images: HashMap::new(),
            attached: HashMap::new(),
            last_message,
            queued: VecDeque::new(),
            queue_held: false,
            pending_revert: None,
            in_flight: 0,
            open_work: HashSet::new(),
            handed: Vec::new(),
            stopping: false,
            deleted: false,
            wakes: Wakes::default(),
            resumes: Resumes::default(),
            approvals: Approvals::default(),
            computer_asks: HashMap::new(),
            computer_answers: HashMap::new(),
            pr_calls: HashSet::new(),
            senders: HashMap::new(),
            cursor: None,
            parallax_turns: HashSet::new(),
            hidden_turns: HashSet::new(),
            joined: None,
            compacted: false,
        }
    }

    /// Whether the run is a thread in another's worktree (0063). One plxd can't read counts as
    /// not, as its turn then fails on its own.
    async fn is_shared(&mut self) -> bool {
        if let Some(shared) = self.shared {
            return shared;
        }
        let id = self.id;
        let read = store(&self.daemon, move |db| {
            Ok(db
                .lineage(id.into())
                .map_err(|e| store_error(&e))?
                .is_some_and(|lineage| lineage.workspace_of.is_some()))
        })
        .await;
        match read {
            Ok(shared) => *self.shared.insert(shared),
            Err(error) => {
                warn!(run = %self.id, error = %error.message, "could not read whether a run shares a worktree");
                false
            }
        }
    }

    /// Takes a shared thread's slot for a turn that can't wait for one: its reservation or a
    /// free slot, else the refusal (0063).
    async fn admit_shared(&mut self) -> Result<(), ErrorObject> {
        if self.shared_slot.is_none() && self.is_shared().await {
            self.shared_slot = Some(self.daemon.agents.shared_slots.take(self.id)?);
        }
        Ok(())
    }

    /// Whether a turn that can wait, a queued message, a wake-up, or a usage limit's resume, can
    /// start now. With no slot for it, the run joins the line, and [`Self::slotted`] starts it
    /// once one comes.
    pub(super) async fn slot_ready(&mut self) -> bool {
        if self.slot_wait.is_some() {
            return false;
        }
        if self.admit_shared().await.is_ok() {
            return true;
        }
        self.slot_wait = Some(Box::pin(self.daemon.agents.shared_slots.wait()));
        false
    }

    /// Whether the run has a turn to start once it can: a waiting message, a wake-up, or a usage
    /// limit's or a killed CLI's resume.
    fn wants_slot(&self) -> bool {
        (!self.queued.is_empty() && !self.queue_held)
            || self.wakes.due().is_some()
            || (self.row.state.status == convert::WAITING && self.row.state.resume_at.is_some())
            || self.resumes.kill_pending()
    }

    /// A slot came for the run, which waited in line: it starts what waited. The loop's top gives
    /// back one that nothing took.
    async fn slotted(&mut self, slot: OwnedSemaphorePermit) {
        self.slot_wait = None;
        self.shared_slot = Some(slot);
        self.deliver().await;
        if !self.busy() {
            self.check_resume().await;
        }
        let woken = self.wakes.due().is_some_and(|at| at <= Instant::now());
        if woken && !self.busy() && self.effect.is_none() && self.pending_revert.is_none() {
            self.wake().await;
        }
    }

    pub fn id(&self) -> RunId {
        self.id
    }

    pub fn snapshot(&self) -> Result<AgentRun, ErrorObject> {
        agent_run(&self.row, self.worktree.as_ref())
    }

    fn accepted(&self) -> bool {
        self.row.state.status == convert::ACCEPTED
    }

    /// Whether this is an orchestrator (0024) rather than a worker or a thread.
    fn is_orchestrator(&self) -> bool {
        self.row.fields.policy == convert::NO_WRITE
    }

    /// Whether the live CLI has a turn in flight or one not yet settled, as opposed to an idle
    /// session waiting for its next turn (0060).
    fn busy(&self) -> bool {
        self.live
            .as_ref()
            .is_some_and(|live| live.settled.is_none() || self.in_flight > 0)
    }

    /// Whether a live CLI can take a new turn: it hasn't been released.
    fn live_open(&self) -> bool {
        self.live.as_ref().is_some_and(|live| !live.released)
    }

    /// Releases the live session (0060): the CLI exits once it has nothing outstanding, and a
    /// later message starts a new process that resumes the session.
    fn release(&mut self) {
        if let Some(live) = &mut self.live
            && !live.released
        {
            info!(run = %self.id, "releasing an agent run's session");
            live.released = true;
            live.run.hold(false);
            self.daemon.agents.idle.remove(self.id);
        }
    }

    /// Ends the live session now, for a message or an Accept that can't use it: nothing runs in
    /// it, so it is cancelled, which kills a CLI that doesn't exit within its grace period, rather
    /// than released and waited for.
    async fn end_session(&mut self) {
        if let Some(live) = &self.live {
            live.run.cancel();
        }
        self.drain().await;
    }

    /// When an idle session is next checked for release, if it has one.
    fn release_due(&self) -> Option<Instant> {
        let live = self.live.as_ref()?;
        if live.released || self.in_flight > 0 {
            return None;
        }
        live.release_at
    }

    /// An idle session's window passed: releases it, unless its [`Self::open_work`] is still
    /// open, which defers it one more window, up to [`SESSION_MAX_PIN`] after it settled,
    /// as T3 Code does.
    fn release_idle(&mut self) {
        let now = Instant::now();
        let pinned = !self.open_work.is_empty();
        if let Some(live) = &mut self.live
            && let Some(settled) = live.settled
            && pinned
            && now < settled + SESSION_MAX_PIN
        {
            live.release_at = Some((now + SESSION_IDLE).min(settled + SESSION_MAX_PIN));
            debug!(run = %self.id, "deferring an idle session's release for its background work");
            return;
        }
        self.release();
    }

    /// The last turn in flight ended with nothing waiting for it: it settles as `outcome` while
    /// the CLI stays up for the next turn (0060).
    async fn settle(&mut self, result: Option<String>) {
        // A request left from the turn that ended has nothing to answer it.
        self.withdraw_approvals().await;
        let now = Instant::now();
        if let Some(live) = &mut self.live {
            live.settled = Some(now);
            live.release_at = Some(now + SESSION_IDLE);
            self.daemon.agents.running.fetch_sub(1, Ordering::Relaxed);
            if self.open_work.is_empty() {
                self.count_idle();
            }
        }
        self.finish(&Outcome::Completed { result }).await;
    }

    /// Counts the idle session toward the host's cap, which it can take past (0060): then the
    /// least recently used idle session goes. One with open work isn't counted until it ends, so
    /// the cap never releases it, and [`Self::release_idle`] bounds how long it stays.
    fn count_idle(&self) {
        if self.live.as_ref().is_some_and(|live| !live.released)
            && let Some(oldest) = self.daemon.agents.idle.push(self.id)
        {
            let daemon = Arc::clone(&self.daemon);
            info!(run = %oldest, "releasing the least recently used idle session");
            self.daemon
                .agents
                .background(async move { super::detach(&daemon, oldest).await });
        }
    }

    /// A turn started in an idle session: it counts as running again.
    async fn wake_session(&mut self) {
        let Some(live) = &mut self.live else {
            return;
        };
        if live.settled.take().is_none() {
            return;
        }
        live.release_at = None;
        self.daemon.agents.running.fetch_add(1, Ordering::Relaxed);
        self.daemon.agents.idle.remove(self.id);
        self.show_running().await;
    }

    /// Reports the run `running`, as a new process's start does, unless it already is.
    async fn show_running(&mut self) {
        if self.row.state.status == convert::RUNNING {
            return;
        }
        convert::RUNNING.clone_into(&mut self.row.state.status);
        self.row.state.error = None;
        self.row.state.resume_at = None;
        self.save().await;
    }

    /// Whether this is an orchestrator or one of its children.
    async fn in_orchestrator(&self) -> bool {
        self.is_orchestrator() || self.is_child().await
    }

    /// Whether this is one of an orchestrator's children (0042): any run in an orchestrator but its
    /// orchestrator, whether the orchestrator launched it or the user started it with
    /// `thread/start`'s `project` or `agent/start`. A store error counts as not a child.
    async fn is_child(&self) -> bool {
        !self.is_orchestrator()
            && matches!(
                super::orchestrator_mode(&self.daemon, self.project).await,
                Ok(Some(_))
            )
    }

    /// Adds an item about this run to its project's inbox (PLX-401, 0043).
    async fn inbox(&self, kind: InboxKind, text: String) {
        crate::methods::inbox::add(&self.daemon, self.project, self.id, kind, text).await;
    }

    /// Adds a child's permission request for `tool` to its project's inbox as `needsYou` (0031).
    /// An orchestrator asks in its own transcript, so its request only brings its archived thread
    /// back into the list (0093).
    async fn inbox_approval(&self, tool: &str) {
        if self.is_orchestrator() {
            let (id, reason) = (self.id, WakeReason::NeedsYou { run: self.id });
            let woken = store(&self.daemon, move |db| {
                crate::threads::wake_run(db, id.into(), &reason)
            })
            .await;
            if let Err(error) = woken {
                warn!(run = %self.id, %error.message, "could not wake the orchestrator's thread");
            }
        } else if self.is_child().await {
            let task = wake::task(&self.row.fields.prompt);
            let text = format!("{task}: waiting for permission to use {tool}");
            self.inbox(InboxKind::NeedsYou, text).await;
        }
    }

    pub async fn run(mut self, mut commands: mpsc::Receiver<Command>, shutdown: CancellationToken) {
        self.load_wakes().await;
        self.load_queue().await;
        if let Err(error) = self.load_revert().await {
            warn!(run = %self.id, %error.message, "could not load pending rollback");
            return;
        }
        if self
            .pending_revert
            .as_ref()
            .is_some_and(|p| p.provider_done)
            && let Err(error) = self.finish_pending_revert().await
        {
            warn!(run = %self.id, %error.message, "rollback local completion remains pending");
        }
        let mut active = Instant::now();
        loop {
            self.deliver().await;
            self.revive().await;
            // A shared thread holds its slot only while a turn runs, and waits in line for one
            // only while it has a turn to start (0063).
            if !self.busy() {
                self.shared_slot = None;
            }
            if self.stopping || !self.wants_slot() {
                self.slot_wait = None;
            }
            let deadline = self.batch.since.map(|since| since + COALESCE);
            // A turn in progress gets its wake-ups next, once it has settled, and a push or Open
            // PR once it's done.
            let wake_at = self.wakes.due().filter(|_| {
                !self.busy()
                    && self.effect.is_none()
                    && self.pending_revert.is_none()
                    && self.slot_wait.is_none()
            });
            let resume_at = self.resume_due();
            let release_at = self.release_due();
            let idle_at = (!self.stopping && self.idle()).then_some(active + IDLE);
            tokio::select! {
                // Shutdown, then a command, then the due flush, and only then another backend
                // event (#190 N6): while a CLI keeps its stream busy, that event branch is
                // otherwise always ready, and `biased` would starve `agent/cancel` and the
                // coalescing flush for as long as the flood lasts, rather than just until the
                // next iteration. Side effect (#190 review, non-blocking): a command can now run
                // before a backend event still buffered ahead of it, so `agent/accept` can see a
                // transient `mergeRefused` for a run whose CLI has already exited but whose
                // `Finished` hasn't been drained yet. `send` already copes with the equivalent
                // case (`SendError::Finished`); a caller of `accept` just retries.
                biased;
                // What waits stays stored, for the next plxd to send.
                () = shutdown.cancelled(), if !self.stopping => {
                    self.stopping = true;
                    self.stop_approvals(AgentApprovalBy::Stop).await;
                    if let Some(live) = &self.live {
                        live.run.cancel();
                    }
                }
                command = commands.recv(), if !self.stopping => match command {
                    Some(command) => self.on_command(command).await,
                    None => self.stopping = true,
                },
                () = at(deadline) => self.flush().await,
                () = at(wake_at) => self.wake().await,
                () = at(resume_at) => self.check_resume().await,
                () = at(release_at) => self.release_idle(),
                // Stopping frees what the actor holds, its `turns` above all (PLX-459).
                () = at(idle_at) => {
                    if self.daemon.agents.retire(self.id, &commands) {
                        debug!(run = %self.id, "stopped an idle run's actor");
                        return;
                    }
                }
                slot = slot_came(&mut self.slot_wait) => self.slotted(slot).await,
                finished = task_done(&mut self.effect) => self.finish_effect(finished).await,
                _ = task_done(&mut self.status_read) => self.status_read = None,
                event = next_event(&mut self.live) => self.on_event(event).await,
            }
            // A stop waits for a push or Open PR too, so its request gets its answer.
            if self.stopping && self.live.is_none() && self.effect.is_none() {
                self.flush().await;
                break;
            }
            active = Instant::now();
        }
        if self.deleted {
            commands.close();
            while let Ok(command) = commands.try_recv() {
                command.refuse(super::run_not_found(self.id));
            }
        }
    }

    /// Whether the actor holds nothing that only memory keeps (PLX-459): no CLI, push or Open
    /// PR, git status being read, unsent output, waiting message, wake-up, permission request,
    /// resume timer, or killed CLI's resume. A fresh actor reloads `turns`, the wake-up count, and the run from the store, and what the rest
    /// keep for a CLI's messages until their turns start has no CLI left to start them.
    fn idle(&self) -> bool {
        self.live.is_none()
            && self.effect.is_none()
            && self.status_read.is_none()
            && self.batch.items.is_empty()
            && (self.queued.is_empty() || self.queue_held)
            && self.handed.is_empty()
            && self.wakes.is_empty()
            && self.approvals.is_empty()
            && self.resume_due().is_none()
            && !self.resumes.kill_pending()
            && self.slot_wait.is_none()
    }

    #[expect(clippy::too_many_lines, reason = "one arm per command")]
    async fn on_command(&mut self, command: Command) {
        if self.pending_revert.is_some() && !command.runs_while_reverting() {
            command.refuse(ErrorObject::parallax(ErrorKind::RevertRefused, "A checkpoint revert is pending. Retry that revert before starting a turn or changing this thread."));
            return;
        }
        match command {
            Command::Send {
                message,
                delivery,
                reply,
            } => {
                let _ = reply.send(self.on_send(message, delivery).await);
            }
            Command::Cancel { from, reply } => {
                self.cancel(from).await;
                let _ = reply.send(self.snapshot());
            }
            Command::Interrupt { hold_queue, reply } => {
                self.interrupt(hold_queue).await;
                let _ = reply.send(self.snapshot());
            }
            Command::Approve { params, reply } => {
                let _ = reply.send(self.approve(params).await);
            }
            Command::ComputerAsk { app, reply } => {
                let _ = reply.send(Ok(self.ask_computer(app).await));
            }
            Command::Queue {
                op,
                command_id,
                reply,
            } => {
                let _ = reply.send(self.queue_op(op, command_id).await);
            }
            Command::Accept {
                id,
                reviewed,
                reply,
            } => {
                let _ = reply.send(self.accept(id, reviewed).await);
            }
            Command::OpenPr { title, body, reply } => {
                let effect = self.open_pr(title, body).await;
                self.start_effect(effect, reply, Finished::OpenPr);
            }
            Command::LinkPr { url, linked, reply } => {
                let _ = reply.send(self.set_pr_link(url, linked).await);
            }
            Command::Git { action, reply } => self.on_git(action, reply).await,
            Command::Work(action) => self.on_work(action).await,
            Command::Revert {
                command_id,
                ordinal,
                restore_files,
                reply,
            } => {
                let _ = reply.send(self.revert(command_id, ordinal, restore_files).await);
            }
            Command::Delete {
                wait,
                command_id,
                reply,
            } => {
                let _ = reply.send(self.delete(wait, command_id).await);
            }
            Command::Wake(summary, questions, task, ended) => {
                self.on_wake(summary, questions, task, ended).await;
            }
            Command::StopTask { task_id, reply } => {
                let _ = reply.send(self.stop_task(&task_id));
            }
            Command::ResumeNow { reply } => {
                let _ = reply.send(self.resume_now().await);
            }
            Command::SetPermission(mode, reply) => self.on_permission(mode, reply).await,
            Command::AutoResume { auto_resume, reply } => {
                let _ = reply.send(self.set_auto_resume(auto_resume).await);
            }
            Command::Place {
                account,
                pending,
                reply,
            } => {
                let _ = reply.send(self.place(account, pending).await);
            }
            Command::Join {
                project,
                parent,
                reply,
            } => {
                let _ = reply.send(self.join(project, parent).await);
            }
            Command::RenameBranch { slug, reply } => {
                let _ = reply.send(self.rename_branch(&slug).await);
            }
            Command::Detach => self.release(),
            Command::Fresh { reply } => {
                let _ = reply.send(self.fresh().await);
            }
        }
    }

    /// `agent/send` or `message.dispatch`: [`Self::send`], remembering who sent `message`.
    async fn on_send(
        &mut self,
        message: Queued,
        delivery: Delivery,
    ) -> Result<AgentRun, ErrorObject> {
        let (turn_id, from) = (message.turn_id, message.from);
        if let Some(from) = from {
            self.senders.insert(turn_id, from);
        }
        if message.parallax {
            self.parallax_turns.insert(turn_id);
        }
        if message.hidden {
            self.hidden_turns.insert(turn_id);
        }
        let answer = self.send(message, delivery).await;
        if answer.is_err() && from.is_some() {
            self.senders.remove(&turn_id);
        }
        // Only the user's own message resets the count and ends a pause (0025): a child's
        // `thread_send` (with `from`) leaves them, so a loop still reaches the cap.
        if answer.is_ok() && from.is_none() && self.wakes.attended() {
            self.save_wakes().await;
        }
        answer
    }

    /// [`Command::Wake`]: keeps the summary for the run's next wake-up.
    async fn on_wake(
        &mut self,
        summary: String,
        questions: Vec<Uuid>,
        task: Option<Uuid>,
        ended: Option<jiff::Timestamp>,
    ) {
        // ponytail: a late end's mark moves back in a store job of its own, after the end was
        // stored and routed here, so a crash or a `orchestrator/start` between them can miss it
        // (PLX-936); fold the mark into the job that routes the end if that matters.
        if self
            .wakes
            .push(summary, questions, task, ended, Instant::now())
        {
            self.save_wakes().await;
        }
    }

    /// `agent/setPermission`: moves the live CLI to `permission` now, mid-turn included, then
    /// stores it as the run's, so its next message and next process run in it too. A run in a
    /// orchestrator runs in the orchestrator's mode (0042), and a run whose backend can't switch
    /// live takes the mode with its next message instead.
    async fn on_permission(&mut self, permission: AgentPermission, reply: Reply<AgentRun>) {
        let _ = reply.send(self.set_permission(permission).await);
    }

    /// [`Actor::on_permission`]'s work.
    async fn set_permission(
        &mut self,
        permission: AgentPermission,
    ) -> Result<AgentRun, ErrorObject> {
        if super::orchestrator_mode(&self.daemon, self.project)
            .await?
            .is_some()
        {
            return Err(ErrorObject::invalid_params(
                "a run in an orchestrator runs in the orchestrator's mode",
            ));
        }
        let changes = self.changes(RunOptions {
            permission: Some(permission),
            ..RunOptions::default()
        });
        if changes == RunOptions::default() {
            return self.snapshot();
        }
        let Some((_, backend)) = self
            .daemon
            .agents
            .backends
            .by_backend_name(&self.row.fields.backend)
        else {
            return Err(ErrorObject::invalid_params(
                "the run's provider is no longer set up",
            ));
        };
        changes.check(backend.as_ref())?;
        let switched = match &self.live {
            Some(live) => live.run.set_permission(permission),
            None => Err(AnswerError::Finished),
        };
        switched.map_err(|error| {
            ErrorObject::invalid_params(match error {
                AnswerError::Unsupported => "this run can't change its mode while it runs",
                AnswerError::Finished => "the run's CLI has exited",
            })
        })?;
        self.store_options(backend.as_ref(), changes).await?;
        self.save().await;
        self.snapshot()
    }

    /// `agent/stopTask` (PLX-777): stops background task `task_id` through the live CLI.
    fn stop_task(&self, task_id: &str) -> Result<(), ErrorObject> {
        let stopped = match &self.live {
            Some(live) => live.run.stop_task(task_id),
            None => Err(AnswerError::Finished),
        };
        stopped.map_err(|error| {
            ErrorObject::invalid_params(match error {
                AnswerError::Unsupported => "this run's provider can't stop a task",
                AnswerError::Finished => "the run's CLI has exited, and its tasks with it",
            })
        })
    }

    /// Renames the run's worktree branch for `slug` (0058), in git, its row, and here, and reports
    /// it in `agent.updated`. Nothing changes for a run with no worktree, one whose push or Open
    /// PR is running, or a branch with an upstream ([`WorktreeManager::rename_branch`]).
    /// Running in the actor keeps it from racing the run's own commits.
    ///
    /// [`WorktreeManager::rename_branch`]: crate::worktree::WorktreeManager::rename_branch
    async fn rename_branch(&mut self, slug: &str) -> Result<(), ErrorObject> {
        let Some(worktree) = &self.worktree else {
            return Ok(());
        };
        if self.effect.is_some() {
            return Ok(());
        }
        let (repo, old) = (PathBuf::from(&worktree.repo_path), worktree.branch.clone());
        // It doesn't wait for a git status (PLX-1898): it changes no file, and often comes as a new
        // thread's first output is due. A status it races can be wrong until the next one.
        let renamed = self
            .daemon
            .agents
            .worktrees
            .rename_branch(&repo, self.id, &old, slug)
            .await
            .map_err(|error| super::worktree_failed(&error))?;
        let Some(branch) = renamed else {
            return Ok(());
        };
        let (id, run_id, project, row) = (self.row.id, self.id, self.project, self.row.clone());
        let stored = branch.clone();
        let written = self
            .write(move |db, now| {
                db.set_worktree_branch(id, &stored)
                    .map_err(|error| store_error(&error))?;
                let mut state = convert::run_state(&row);
                state.branch = Some(stored);
                db.stage(
                    now,
                    Some(project),
                    ParallaxEvent::AgentUpdated { run_id, state },
                );
                Ok(())
            })
            .await;
        // The row keeps the old name, so git takes it back: Open PR, Accept, and cleanup all
        // name the branch from the row.
        if let Err(error) = written {
            let worktrees = &self.daemon.agents.worktrees;
            if let Err(undo) = worktrees.rename_back(&repo, &branch, &old).await {
                warn!(run = %self.id, %undo, %branch, "could not name a branch back after its rename wasn't stored");
            }
            return Err(error);
        }
        info!(run = %self.id, %branch, "renamed a named thread's branch");
        if let Some(worktree) = &mut self.worktree {
            worktree.branch = branch;
        }
        Ok(())
    }

    /// Moves the run into Orchestrator `project` as `parent`'s child (0042). Its mode, inbox,
    /// wake-ups, and Orchestrator tools all follow its scope, so it runs as a child from its next
    /// CLI process, and a live CLI keeps what it started with. Joining the orchestrator it is in
    /// changes nothing.
    async fn join(&mut self, project: ScopeId, parent: RunId) -> Result<AgentRun, ErrorObject> {
        if self.project != project {
            let id = self.row.id;
            // Only its fields: its state may be newer here than in the store.
            // Its new parent is reported as `thread.updated` in the same job.
            self.row.fields = store(&self.daemon, move |db| {
                let row = db
                    .join_orchestrator(id, project.into(), parent.into())
                    .map_err(|error| store_error(&error))?;
                crate::threads::prompted(db, id)?;
                Ok(row)
            })
            .await?
            .fields;
            self.project = project;
            // Its next process runs as a child, with the orchestrator's mode and tools.
            self.release();
            info!(run = %self.id, %project, "a thread joined an orchestrator");
        }
        self.snapshot()
    }

    /// `agent/cancel`, by the user or by thread `from` through its Parallax tools (0041). A push
    /// or Open PR still running finishes.
    async fn cancel(&mut self, from: Option<RunId>) {
        let busy = self.busy();
        if busy {
            info!(run = %self.id, ?from, "cancelling an agent run");
            if let Some(from) = from {
                self.push(AgentOutputItem::Interrupted { from }).await;
            }
            self.stop_approvals(AgentApprovalBy::Cancel).await;
        }
        // Stop means stop: what waited for this turn to end doesn't start another, nor does what
        // the CLI took and drops as it stops, and a run waiting for its usage limit doesn't
        // resume. Hidden messages aren't the user's to take back, so they wait with the queue.
        for queued in self.handed.drain(..).rev() {
            if queued.hidden {
                self.queued.push_front(queued);
            }
        }
        self.drop_queued().await;
        self.cancel_waiting().await;
        // An idle session has no turn to stop, and stays for the next one.
        if busy && let Some(live) = &self.live {
            live.run.cancel();
        }
        // Stop means stop: a child finishing a moment later doesn't start its parent again before
        // the user writes.
        if self.is_orchestrator() || self.has_children().await {
            self.pause_wakes(false).await;
        }
    }

    /// `run.interrupt` (0059): stops the running turn as `cancel` does, but keeps what waits.
    /// With `hold_queue` it waits for `queue.resume`, with what the CLI took and hasn't started
    /// first; without, the next message starts once the CLI has exited, after what the CLI drops
    /// as it stops ([`Self::track_turns`]).
    async fn interrupt(&mut self, hold_queue: bool) {
        let busy = self.busy();
        if busy {
            info!(run = %self.id, hold_queue, "interrupting an agent run");
            self.stop_approvals(AgentApprovalBy::Cancel).await;
        }
        if hold_queue {
            // What the CLI took and hasn't started waits again, first, with the rest.
            for queued in self.handed.drain(..).rev() {
                self.queued.push_front(queued);
            }
            if !self.queued.is_empty() {
                self.queue_held = true;
                self.save_queue().await;
            }
        }
        self.cancel_waiting().await;
        if busy && let Some(live) = &self.live {
            live.run.cancel();
        }
        if self.is_orchestrator() || self.has_children().await {
            self.pause_wakes(false).await;
        }
    }

    /// Whether any run wakes this one when it finishes (PLX-380). A run with none has no
    /// wake-ups to pause.
    async fn has_children(&self) -> bool {
        let id = self.row.id;
        let found = store(&self.daemon, move |db| {
            db.has_notifying_children(id)
                .map_err(|error| store_error(&error))
        })
        .await;
        // A store that can't answer pauses them anyway, as a failed wake-up check does.
        found.unwrap_or(true)
    }

    /// Sends what is waiting as the run's next turn, through the same resume as `agent/send`
    /// (PLX-42, PLX-380). Pauses wake-ups at the cap, or when this fails, keeping what is
    /// waiting. Only a project's current orchestrator wakes: a replaced one drops them, so a
    /// project never has two live (0024). `orchestrator/start` caught the new one up on them, start
    /// lines aside, and `wake::send` sends later ones to it (PLX-936).
    async fn wake(&mut self) {
        // A shared thread's wake-up waits in line for a slot, and [`Self::slotted`] sends it.
        if !self.slot_ready().await {
            return;
        }
        if self.is_orchestrator() {
            let project = self.project.into();
            let current = store(&self.daemon, move |db| {
                super::orchestrator::orchestrator_of(db, project)
            })
            .await;
            match current {
                Ok(Some(current)) if current == self.id => {}
                Ok(_) => {
                    self.wakes.clear();
                    return;
                }
                Err(error) => {
                    warn!(run = %self.id, error = %error.message, "could not check an orchestrator before waking it");
                    self.pause_wakes(true).await;
                    return;
                }
            }
        }
        // An orchestrator's wake-up carries its children's memory proposals (0044).
        let proposals = if self.is_orchestrator() {
            super::wake::proposals(&self.daemon, self.project).await
        } else {
            Vec::new()
        };
        let (paths, mut lines): (Vec<String>, Vec<String>) = proposals.into_iter().unzip();
        // And, while its memory index is over the cap, a request to merge entries (0044).
        if self.is_orchestrator()
            && crate::context::memory::start(&self.daemon, self.project)
                .await
                .is_ok_and(|start| start.over)
        {
            lines.push(crate::context::memory::MERGE.to_owned());
        }
        // A delegated task the parent read or cancelled since it ended wakes nothing (0063).
        let tasks = self.wakes.tasks();
        if !tasks.is_empty() {
            let quiet = store(&self.daemon, move |db| crate::delegation::quiet(db, &tasks)).await;
            self.wakes.drop_tasks(&quiet.unwrap_or_default());
            if self.wakes.is_empty() && lines.is_empty() {
                return;
            }
        }
        let Some((turn_id, text)) = self.wakes.next(&lines) else {
            self.pause_wakes(true).await;
            return;
        };
        info!(run = %self.id, "waking a parent: threads it launched finished");
        match self.resume_text(turn_id, text).await {
            Ok(_) if self.busy() => {
                let questions = self.wakes.delivered();
                self.save_wakes().await;
                super::wake::delivered_proposals(&self.daemon, self.project, paths).await;
                wake::deliver(&self.daemon, self.id, questions).await;
            }
            Ok(_) => self.pause_wakes(true).await,
            Err(error) => {
                warn!(run = %self.id, error = %error.message, "could not wake a parent");
                self.pause_wakes(true).await;
            }
        }
    }

    /// Stops waking the run until the user writes, and says so once (PLX-42). A pause plxd makes
    /// on its own, `notify`, also adds a `needsYou` item to an orchestrator's inbox
    /// (PLX-401); the user's own Stop doesn't.
    async fn pause_wakes(&mut self, notify: bool) {
        if self.wakes.pause() {
            info!(run = %self.id, "pausing a run's wake-ups until the user writes");
            let (id, state) = (self.row.id, self.wakes.state());
            let (run_id, project) = (self.id, self.project);
            let saved = self
                .write(move |db, now| {
                    db.set_wake_state(id, state)
                        .map_err(|error| store_error(&error))?;
                    db.stage(
                        now,
                        Some(project),
                        ParallaxEvent::AgentWakeupsPaused { run_id },
                    );
                    Ok(())
                })
                .await;
            if let Err(error) = saved {
                warn!(run = %self.id, error = %error.message, "could not store a run's wake-ups");
            }
            if notify && self.is_orchestrator() {
                self.inbox(InboxKind::NeedsYou, WAKEUPS_PAUSED.to_owned())
                    .await;
            }
        }
    }

    /// Takes up the run's wake-up count and pause where the last plxd left them (PLX-178). If
    /// they can't be read, pauses wake-ups, as a failed check does.
    async fn load_wakes(&mut self) {
        let id = self.row.id;
        let stored = store(&self.daemon, move |db| {
            db.wake_state(id).map_err(|error| store_error(&error))
        })
        .await;
        match stored {
            Ok(state) => self.wakes.restore(state),
            Err(error) => {
                warn!(run = %self.id, error = %error.message, "could not read a run's wake-ups");
                self.pause_wakes(true).await;
            }
        }
    }

    /// Stores the run's wake-up count and pause, so a restart keeps them (PLX-178).
    async fn save_wakes(&self) {
        let (id, state) = (self.row.id, self.wakes.state());
        let saved = store(&self.daemon, move |db| {
            db.set_wake_state(id, state)
                .map_err(|error| store_error(&error))
        })
        .await;
        if let Err(error) = saved {
            warn!(run = %self.id, error = %error.message, "could not store a run's wake-ups");
        }
    }

    /// `thread/delete` and `orchestrator/delete`: cancels a running CLI and waits for it to exit
    /// and its changes to be committed, then deletes the run's rows, events, worktree, and a
    /// thread's scratch folders ([`crate::threads::purge`]), and drops this actor from the map,
    /// which then stops. Running here, between commands, it never races a resume or an accept. A
    /// push or Open PR, which works in the run's folder, makes it wait for the effect to finish
    /// with `wait`, and otherwise refuses it (`gitRefused`). It always waits for a git status.
    async fn delete(&mut self, wait: bool, command_id: Option<Uuid>) -> Result<(), ErrorObject> {
        if wait && let Some(effect) = &mut self.effect {
            let finished = effect.await;
            self.finish_effect(finished).await;
        }
        self.effect_busy(ErrorKind::GitRefused)?;
        if self.live.is_some() {
            self.stop_approvals(AgentApprovalBy::Cancel).await;
        }
        if let Some(live) = &self.live {
            info!(run = %self.id, "cancelling an agent run to delete it");
            live.run.cancel();
            self.drain().await;
        }
        self.flush().await;
        self.wait_for_status().await;
        // The thread's lane (0059) holds off a concurrent create/actor_for retry for this run id
        // while its rows are deleted and this actor is dropped (#110).
        let lane = self.daemon.dispatcher.lane(self.id).await;
        crate::threads::purge(
            &self.daemon,
            &lane,
            self.id,
            self.worktree.clone(),
            command_id,
        )
        .await?;
        self.worktree = None;
        self.daemon.agents.forget(self.id);
        self.deleted = true;
        self.stopping = true;
        Ok(())
    }

    /// `agent/accept`: merges the run's latest commit into the project's current branch, removes
    /// its worktree and branch unless other threads share them (0063), and records it `accepted`
    /// (#157, #68).
    async fn accept(
        &mut self,
        id: AcceptId,
        reviewed: Option<String>,
    ) -> Result<(AgentRun, AgentMerge), ErrorObject> {
        if let Some(accept) = &self.row.state.accept {
            if accept.id == Uuid::from(id) {
                return Ok((self.snapshot()?, convert::merge(accept)));
            }
            return Err(super::run_accepted(self.id));
        }
        let refused = |why: String| ErrorObject::parallax(ErrorKind::MergeRefused, why);
        if self.busy() {
            return Err(refused(format!(
                "run {} is still running; wait for it to finish, or cancel it, then accept",
                self.id
            )));
        }
        self.effect_busy(ErrorKind::MergeRefused)?;
        // Accept removes the worktree, so never from under a thread working in it (0063).
        crate::delegation::check_accept(&self.daemon, self.id).await?;
        let Some(commit) = self.row.state.commit_sha.clone() else {
            return Err(refused(format!(
                "run {} has no committed changes to accept",
                self.id
            )));
        };
        if let Some(reviewed) = reviewed
            && reviewed != commit
        {
            return Err(refused(format!(
                "run {} has committed new changes since {reviewed}, the commit you reviewed; \
                 review {commit} before accepting",
                self.id
            )));
        }
        let Some(worktree) = self.worktree.clone() else {
            return Err(super::no_worktree(self.id));
        };
        self.wait_for_status().await;
        let shared = self.check_shared_workspace(&commit).await?;
        // Its worktree goes, so its idle session ends first (0060).
        self.end_session().await;
        let worktrees = &self.daemon.agents.worktrees;
        let repo = Path::new(&worktree.repo_path);
        let message = merge_message(&self.row.fields.prompt, self.id, &worktree.branch);
        let accepted = worktrees
            .accept(repo, &commit, &message)
            .await
            .map_err(|error| accept_error(&error))?;
        info!(run = %self.id, into = %accepted.into, commit = %accepted.commit, "accepted an agent run");
        if !shared
            && let Err(error) = worktrees
                .remove(repo, Path::new(&worktree.path), &worktree.branch)
                .await
        {
            warn!(run = %self.id, %error, "could not remove an accepted run's worktree");
        }
        crate::checkpoints::forget(&self.daemon, repo, self.id.into()).await;

        let accept = RunAccept {
            id: id.into(),
            commit: accepted.commit,
            into: accepted.into,
            how: convert::merge_how_text(accepted.how).to_owned(),
        };
        convert::ACCEPTED.clone_into(&mut self.row.state.status);
        self.row.state.error = None;
        self.row.state.resume_at = None;
        self.row.state.accept = Some(accept.clone());
        let (row_id, state) = (self.row.id, self.row.state.clone());
        let (run_id, project) = (self.id, self.project);
        let merge = convert::merge(&accept);
        let accepted_merge = merge.clone();
        let saved = self
            .write(move |db, now| {
                let row = db
                    .accept_run(row_id, &state)
                    .map_err(|error| store_error(&error))?;
                db.stage(
                    now,
                    Some(project),
                    ParallaxEvent::AgentAccepted {
                        run_id,
                        merge: accepted_merge,
                    },
                );
                let state = convert::run_state(&row);
                db.stage(
                    now,
                    Some(project),
                    ParallaxEvent::AgentUpdated { run_id, state },
                );
                Ok(row)
            })
            .await;
        match saved {
            Ok(row) => self.row = row,
            Err(error) => {
                warn!(run = %self.id, error = %error.message, "could not store an accepted run");
            }
        }
        self.worktree = None;
        Ok((self.snapshot()?, merge))
    }

    /// `agent/openPr`: checks the run can open a pull request, and returns the actor's effect
    /// that pushes its branch to its repository's `origin` and returns the URL of its pull
    /// request, opening one if none is open (PLX-168). Checked here, between commands, and run
    /// while no CLI does, it never races a turn or its commit.
    async fn open_pr(
        &self,
        title: String,
        body: String,
    ) -> Result<impl Future<Output = Result<String, ErrorObject>> + Send + 'static, ErrorObject>
    {
        if self.accepted() {
            return Err(super::run_accepted(self.id));
        }
        let refused = |why: String| ErrorObject::parallax(ErrorKind::PrRefused, why);
        if self.busy() {
            return Err(refused(format!(
                "run {} is still running; open a pull request once it has finished",
                self.id
            )));
        }
        self.effect_busy(ErrorKind::PrRefused)?;
        self.folder().await?;
        // A Current checkout thread pushes the branch its checkout has out (PLX-298).
        let (repo, branch) = if self.row.fields.checkout {
            let repo = self.checkout_path().await?;
            let worktrees = &self.daemon.agents.worktrees;
            let branch = worktrees
                .current_branch(&repo)
                .await
                .map_err(|error| ErrorObject::parallax(ErrorKind::PushFailed, error.to_string()))?
                .ok_or_else(|| {
                    refused(format!(
                        "run {}'s checkout has a detached HEAD; check out a branch to open a pull \
                         request",
                        self.id
                    ))
                })?;
            (repo, branch)
        } else {
            if self.row.state.commit_sha.is_none() {
                return Err(refused(format!(
                    "run {} has no committed changes to open a pull request for",
                    self.id
                )));
            }
            let project = self.project;
            if store(&self.daemon, move |db| {
                crate::threads::is_scratch(db, project)
            })
            .await?
            {
                return Err(refused(format!(
                    "run {} is a thread with no repository, so it has no origin to push to",
                    self.id
                )));
            }
            let Some(worktree) = &self.worktree else {
                return Err(super::no_worktree(self.id));
            };
            (PathBuf::from(&worktree.repo_path), worktree.branch.clone())
        };
        let (daemon, run) = (Arc::clone(&self.daemon), self.id);
        Ok(async move {
            let url = daemon
                .agents
                .worktrees
                .open_pr(&repo, &branch, &title, &body)
                .await
                .map_err(|error| super::pr_error(&error))?;
            info!(%run, %url, "opened a pull request for an agent run");
            Ok(url)
        })
    }

    /// Runs `effect` in a task on the runs' tracker, off this loop, which gets its result back,
    /// wrapped by `finished` with `reply`, in [`Self::finish_effect`] (PLX-458). A request its
    /// checks refused is answered now.
    fn start_effect<T: Send + 'static>(
        &mut self,
        effect: Result<impl Future<Output = Result<T, ErrorObject>> + Send + 'static, ErrorObject>,
        reply: Reply<T>,
        finished: fn(Result<T, ErrorObject>, Reply<T>) -> Finished,
    ) {
        match effect {
            Ok(effect) => {
                let task = async move { finished(effect.await, reply) };
                self.effect = Some(self.daemon.agents.tracker.spawn(task));
            }
            Err(error) => {
                let _ = reply.send(Err(error));
            }
        }
    }

    /// The run's push or Open PR ended: links the pull request it opened, and answers its
    /// request.
    async fn finish_effect(&mut self, finished: Result<Finished, JoinError>) {
        self.effect = None;
        match finished {
            Ok(Finished::Push(answer, reply)) => {
                let _ = reply.send(answer);
            }
            Ok(Finished::OpenPr(answer, reply)) => {
                if let Ok(url) = &answer {
                    self.link_pr(url.clone()).await;
                }
                let _ = reply.send(answer);
            }
            // Its reply went with it, so its request fails as for an actor that's gone.
            Err(error) => warn!(run = %self.id, %error, "a push or Open PR failed"),
        }
    }

    /// Refuses, as `kind`, what can't run beside the run's push or Open PR (PLX-458).
    fn effect_busy(&self, kind: ErrorKind) -> Result<(), ErrorObject> {
        if self.effect.is_none() {
            return Ok(());
        }
        if kind == ErrorKind::RevertRefused {
            return Err(ErrorObject::parallax(
                kind,
                "Wait for the current Push or Open PR to finish before reverting.",
            ));
        }
        Err(ErrorObject::parallax(
            kind,
            format!(
                "run {} is pushing its branch or opening a pull request; try again once that's \
                 done",
                self.id
            ),
        ))
    }

    /// `pr/link` with `linked`, or `pr/unlink` (0041), answered with the run as it is after.
    async fn set_pr_link(&mut self, url: String, linked: bool) -> Result<AgentRun, ErrorObject> {
        if linked {
            self.link_pr(url).await;
        } else {
            self.unlink_pr(&url).await;
        }
        self.snapshot()
    }

    /// Links pull request `url` to the run, unless it already is, and reports it as
    /// `agent.updated` (PLX-318).
    async fn link_pr(&mut self, url: String) {
        if self.row.state.pull_requests.contains(&url) {
            return;
        }
        info!(run = %self.id, %url, "linked a pull request to an agent run");
        self.row.state.pull_requests.push(url);
        self.save().await;
    }

    /// Removes pull request `url` from the run's links, if it is there, and reports it as
    /// `agent.updated` (0041).
    async fn unlink_pr(&mut self, url: &str) {
        let before = self.row.state.pull_requests.len();
        self.row.state.pull_requests.retain(|linked| linked != url);
        if self.row.state.pull_requests.len() != before {
            info!(run = %self.id, %url, "unlinked a pull request from an agent run");
            self.save().await;
        }
    }

    /// The pull requests a finished `gh pr create` tool call printed, whatever the backend: its
    /// call is told by its input's JSON text, not by the tool's name, and remembered until its
    /// result.
    fn created_prs(&mut self, event: &Event) -> Vec<String> {
        // A subagent's `gh pr create` opens the thread's pull request too (PLX-382).
        let event = match event {
            Event::Subagent { event, .. } => event,
            event => event,
        };
        match event {
            Event::ToolCall { call_id, input, .. }
                if input.to_string().contains("gh pr create") =>
            {
                self.pr_calls.insert(call_id.clone());
                Vec::new()
            }
            Event::ToolResult {
                call_id, output, ..
            } if self.pr_calls.remove(call_id) => {
                output.as_deref().map(github_pr_urls).unwrap_or_default()
            }
            _ => Vec::new(),
        }
    }

    /// `agent/approve` (PLX-222): passes the user's answer to the CLI and logs it as the
    /// request's resolution. A request that already ended answers with how it ended.
    async fn approve(
        &mut self,
        params: AgentApproveParams,
    ) -> Result<AgentApproveResult, ErrorObject> {
        let AgentApproveParams {
            approval_id,
            decision,
            input,
            always,
            message,
            answers,
            ..
        } = params;
        match self.approvals.lookup(approval_id) {
            Lookup::Resolved(resolution) => return Ok(resolution),
            Lookup::Unknown => return Err(super::approval_not_found(self.id, approval_id)),
            Lookup::Pending { offers_always, .. } if always && !offers_always => {
                return Err(ErrorObject::invalid_params(format!(
                    "permission request {approval_id} offers no rules to always allow"
                )));
            }
            // Claude Code may not hold an edited input to its worker's confinement (0031).
            Lookup::Pending { paths, .. }
                if self.row.fields.policy == WORKSPACE_WRITE
                    && input
                        .as_ref()
                        .is_some_and(|edited| approvals::moves_paths(&paths, edited)) =>
            {
                return Err(ErrorObject::invalid_params(format!(
                    "an edit to permission request {approval_id} must keep its {}, and may \
                     leave out its {} but not change it",
                    approvals::PATH_FIELDS.join(", "),
                    approvals::PLAN_PATH_FIELD,
                )));
            }
            Lookup::Pending { .. } => {}
        }
        let allow = decision == AgentApprovalAnswer::Allow;
        if self.computer_asks.contains_key(&approval_id) {
            return self
                .approve_computer(approval_id, allow, always, message)
                .await;
        }
        let answer = Answer {
            approval_id,
            decision: if allow {
                Decision::Allow { input, always }
            } else {
                Decision::Deny {
                    message: message
                        .clone()
                        .unwrap_or_else(|| approvals::DENIED.to_owned()),
                    interrupt: false,
                }
            },
        };
        let sent = match &self.live {
            Some(live) => live.run.answer(answer),
            None => Err(AnswerError::Finished),
        };
        if sent.is_ok() {
            let resolution = user_resolution(allow, always, message, answers);
            self.resolve_approval(approval_id, resolution.clone()).await;
            self.flush().await;
            return Ok(resolution);
        }
        // The CLI that asked no longer waits: it exited, perhaps with a fallback attempt running
        // in its place (#119), so the request ends as the CLI's exit ends it. Waiting for the
        // run's end here would hold up this actor for the fallback attempt's whole run.
        let withdrawn = ended(AgentApprovalDecision::Withdrawn, AgentApprovalBy::Agent);
        self.resolve_approval(approval_id, withdrawn).await;
        self.flush().await;
        match self.approvals.lookup(approval_id) {
            Lookup::Resolved(resolution) => Ok(resolution),
            Lookup::Pending { .. } | Lookup::Unknown => Err(ErrorObject::internal_error(format!(
                "permission request {approval_id} was left unresolved"
            ))),
        }
    }

    /// `agent/approve` for a computer use request (PLX-897), which plxd answers rather than the
    /// CLI. Always allow is saved here, where the answer lands, whether or not its asker waits.
    async fn approve_computer(
        &mut self,
        approval_id: ApprovalId,
        allow: bool,
        always: bool,
        message: Option<String>,
    ) -> Result<AgentApproveResult, ErrorObject> {
        if let Some(asked) = self.computer_asks.get(&approval_id)
            && allow
            && always
        {
            let root = self.daemon.data_dir.root().to_owned();
            let app = asked.app.clone();
            tokio::task::spawn_blocking(move || crate::computer::remember(&root, &app))
                .await
                .map_err(|error| ErrorObject::internal_error(error.to_string()))??;
        }
        let resolution = user_resolution(allow, always, message, None);
        self.resolve_approval(approval_id, resolution.clone()).await;
        self.flush().await;
        Ok(resolution)
    }

    /// `computer/ask` (PLX-897): logs a request to use `app` as the CLI's would be, so the app's
    /// approval card shows it, or joins the one already waiting for it, and returns where its
    /// resolution will come. Stopping or cancelling the run resolves it as it does the CLI's.
    async fn ask_computer(&mut self, app: String) -> oneshot::Receiver<AgentApproveResult> {
        let (resolved, resolution) = oneshot::channel();
        if let Some(answer) = self.computer_answers.remove(&app.to_lowercase()) {
            let _ = resolved.send(answer);
            return resolution;
        }
        if let Some(asked) = self
            .computer_asks
            .values_mut()
            .find(|asked| asked.app.eq_ignore_ascii_case(&app))
        {
            asked.waiting.retain(|waiter| !waiter.is_closed());
            asked.waiting.push(resolved);
            return resolution;
        }
        let request = ApprovalRequest {
            approval_id: ApprovalId::generate(),
            tool_name: crate::computer::APPROVAL_TOOL.to_owned(),
            input: serde_json::json!({ "app": app }),
            call_id: None,
            reason: None,
            blocked_path: None,
            subagent: None,
            always_allow: vec![app.clone()],
            interactive: false,
        };
        let asked = ComputerAsk {
            app,
            waiting: vec![resolved],
        };
        self.computer_asks.insert(request.approval_id, asked);
        self.approvals
            .add(request.approval_id, true, &request.input);
        self.push(convert::approval_requested(&request)).await;
        self.inbox_approval("computer use").await;
        self.flush().await;
        resolution
    }

    /// Denies every waiting permission request, ending the CLI's turn as well, because `by` is
    /// stopping the run.
    async fn stop_approvals(&mut self, by: AgentApprovalBy) {
        for approval_id in self.approvals.pending() {
            // A computer use request is plxd's, which the CLI never saw.
            if let Some(live) = self
                .live
                .as_ref()
                .filter(|_| !self.computer_asks.contains_key(&approval_id))
            {
                let decision = Decision::Deny {
                    message: approvals::STOPPED.to_owned(),
                    interrupt: true,
                };
                let _ = live.run.answer(Answer {
                    approval_id,
                    decision,
                });
            }
            let stopped = ended(AgentApprovalDecision::Denied, by);
            self.resolve_approval(approval_id, stopped).await;
        }
    }

    /// Ends every waiting permission request as withdrawn by the agent.
    async fn withdraw_approvals(&mut self) {
        for approval_id in self.approvals.pending() {
            let gone = ended(AgentApprovalDecision::Withdrawn, AgentApprovalBy::Agent);
            self.resolve_approval(approval_id, gone).await;
        }
    }

    /// Records how a waiting permission request ended, and logs it as `approvalResolved`. Does
    /// nothing to one that already ended.
    async fn resolve_approval(&mut self, approval_id: ApprovalId, resolution: AgentApproveResult) {
        if let Some(asked) = self.computer_asks.remove(&approval_id) {
            let mut taken = false;
            for waiter in asked.waiting {
                taken |= waiter.send(resolution.clone()).is_ok();
            }
            // Always allow is saved in the file, which every later ask reads first.
            if !taken && !resolution.always {
                self.computer_answers
                    .insert(asked.app.to_lowercase(), resolution.clone());
            }
        }
        let item = convert::approval_resolved(approval_id, &resolution);
        if self.approvals.resolve(approval_id, resolution) {
            self.push(item).await;
        }
    }

    /// `agent/send`: `queued` goes into the running turn with `steer`, and otherwise as the
    /// run's next turn, waiting for it if it must.
    async fn send(
        &mut self,
        mut queued: Queued,
        delivery: Delivery,
    ) -> Result<AgentRun, ErrorObject> {
        if queued.text.trim().is_empty() && queued.images.is_empty() {
            return Err(ErrorObject::invalid_params("text must not be empty"));
        }
        self.check_compact(&queued)?;
        // A run in an orchestrator runs in its mode, so a message can't change it (0042).
        if queued.options.permission.is_some()
            && super::orchestrator_mode(&self.daemon, self.project)
                .await?
                .is_some()
        {
            queued.options.permission = None;
        }
        // Options it may wait with are checked now, as a new process's start would check them,
        // whether or not an idle session is still up when it arrives.
        if !self.moves(queued.account.as_ref())
            && let Some((_, backend)) = self
                .daemon
                .agents
                .backends
                .by_backend_name(&self.row.fields.backend)
        {
            self.changes(queued.options.clone())
                .check(backend.as_ref())?;
        }
        let (turn_id, text) = (queued.turn_id, &queued.text);
        if self.accepted() {
            return Err(super::run_accepted(self.id));
        }
        let waiting = self.queued.iter().find(|queued| queued.turn_id == turn_id);
        if let Some(sent) = self
            .turns
            .get(&turn_id)
            .or(waiting.map(|queued| &queued.text))
        {
            return if sent == text {
                self.snapshot()
            } else {
                Err(id_conflict(turn_id))
            };
        }
        // Only hidden messages under a hold: nothing shows it or can resume it, so the next message
        // anyone can see ends it, as the user's ends a Stop's pause of wake-ups (0025).
        if self.queue_held && !queued.hidden && self.queued.iter().all(|waiting| waiting.hidden) {
            self.queue_held = false;
        }
        // No CLI starts while a push or Open PR runs (PLX-458). A steer waits too: no turn runs
        // for it to go into.
        if self.effect.is_some() {
            return self.queue(queued).await;
        }
        // A paused queue keeps its order: what's sent now waits behind it for `queue.resume`, live
        // session or not, as T3 Code holds a new run behind held ones (0060).
        if delivery == Delivery::Queue && self.queue_held && !self.queued.is_empty() {
            return self.queue(queued).await;
        }
        if delivery != Delivery::Queue {
            return self.steer(queued, delivery == Delivery::Restart).await;
        }
        let restarting = self.live.is_some() && self.restarting(&queued).await;
        // An idle session that can't take it ends now, and it starts the next process at once,
        // as it would if the session had already gone.
        if self.live.is_some()
            && !self.busy()
            && self.queued.is_empty()
            && (!self.live_open() || restarting)
        {
            self.end_session().await;
        }
        // A running CLI can't change what it runs with ([`Actor::restarting`]), a turn in
        // progress finishes before the next starts, what's sent after a message that waits waits
        // too, so the messages keep their order, and a released CLI takes no more.
        if self.live.is_some()
            && (!self.live_open() || restarting || self.in_flight > 0 || !self.queued.is_empty())
        {
            return self.queue(queued).await;
        }
        if self.live.is_some() {
            match self.hand_over(&queued).await? {
                Ok(seen) => {
                    self.handed_over(queued, seen).await;
                    return self.snapshot();
                }
                Err(SendError::IdConflict) => return Err(id_conflict(turn_id)),
                // A backend that takes no messages while it runs gets this one once it's done.
                Err(SendError::Unsupported) => return self.queue(queued).await,
                // The CLI is exiting: let the run finish, then resume it with the message.
                Err(SendError::Finished) => self.drain().await,
            }
        }
        let Queued {
            turn_id,
            text,
            images,
            attachments,
            options,
            account,
            from: _,
            parallax: _,
            hidden: _,
        } = queued;
        let changes = self.changes(options);
        self.resume(turn_id, text, images, attachments, changes, account)
            .await
    }

    /// `agent/send` with `delivery: steer`, and `queue/steer`: `queued` goes into the turn running
    /// now (PLX-370). A backend that takes no messages while it runs is cancelled and resumed
    /// with it, as every backend is with `restart` (0059's `restart_active`), and a run with no
    /// CLI running resumes with it at once.
    async fn steer(&mut self, queued: Queued, restart: bool) -> Result<AgentRun, ErrorObject> {
        if is_compact(&queued.text, &queued.images) {
            return Err(ErrorObject::parallax(
                ErrorKind::UnsupportedOption,
                "/compact runs as a turn of its own, so it can't go into the running turn; queue \
                 it instead",
            ));
        }
        if self.changing(&queued) {
            return Err(ErrorObject::parallax(
                ErrorKind::UnsupportedOption,
                "a steer goes into the running turn, which can't change the run's model, \
                 options, or account; queue the message instead",
            ));
        }
        let (mut steer, seen) = queued
            .follow_up(&self.daemon, self.id, self.project)
            .await?;
        steer.steer = true;
        let busy = self.busy();
        // Into an idle session, it starts a turn, which takes a slot.
        if !busy && self.live_open() {
            self.admit_shared().await?;
        }
        let sent = self.live.as_ref().map(|live| {
            if live.released {
                Err(SendError::Finished)
            } else if restart && busy {
                Err(SendError::Unsupported)
            } else {
                live.run.send(steer)
            }
        });
        match sent {
            Some(Ok(())) => {
                info!(run = %self.id, turn = %queued.turn_id, "steering a running turn");
                self.handed_over(queued, seen).await;
                return self.snapshot();
            }
            Some(Err(SendError::IdConflict)) => return Err(id_conflict(queued.turn_id)),
            Some(Err(SendError::Unsupported)) => {
                info!(run = %self.id, turn = %queued.turn_id, "interrupting a run to steer it");
                self.stop_approvals(AgentApprovalBy::Cancel).await;
                if let Some(live) = &self.live {
                    live.run.cancel();
                }
                self.drain().await;
            }
            Some(Err(SendError::Finished)) => {
                self.end_session().await;
            }
            None => self.effect_busy(ErrorKind::RunNotResumable)?,
        }
        let Queued {
            turn_id,
            text,
            images,
            attachments,
            ..
        } = queued;
        self.resume(
            turn_id,
            text,
            images,
            attachments,
            RunOptions::default(),
            None,
        )
        .await
    }

    /// Refuses a `/compact` (PLX-638) on a backend that can't compact its context: only Claude
    /// Code and Codex can, as T3 Code's adapters. A backend this host no longer has passes, since
    /// the message can't start anywhere.
    fn check_compact(&self, queued: &Queued) -> Result<(), ErrorObject> {
        if !is_compact(&queued.text, &queued.images) {
            return Ok(());
        }
        let name = &self.row.fields.backend;
        let compacts = self
            .daemon
            .agents
            .backends
            .by_backend_name(name)
            .is_none_or(|(_, backend)| {
                matches!(backend.cli(), Some(CliKind::Claude | CliKind::Codex))
            });
        if compacts {
            return Ok(());
        }
        Err(ErrorObject::parallax(
            ErrorKind::UnsupportedOption,
            format!("{} can't compact its context", backend_name(name)),
        ))
    }

    /// Hands `queued` to the live CLI as its next turn. An idle orchestrator's worktree moves to
    /// the integration branch's tip first, as a new process's does (0042).
    async fn hand_over(
        &mut self,
        queued: &Queued,
    ) -> Result<Result<Vec<(Uuid, u64)>, SendError>, ErrorObject> {
        // A turn a shared thread can't start takes no checkpoint (0063).
        self.admit_shared().await?;
        self.checkpoint_before_turn().await;
        if self.is_orchestrator() && !self.busy() {
            let project = super::integration(&self.daemon, self.project).await?;
            if let Some(project) = project {
                self.orchestrator_setup(project.repo_path.as_deref().map(Path::new))
                    .await
                    .map_err(|why| ErrorObject::parallax(ErrorKind::WorktreeFailed, why))?;
            }
        }
        let (mut follow_up, seen) = queued
            .follow_up(&self.daemon, self.id, self.project)
            .await?;
        let compacted = self.compacted;
        follow_up.text = self.after_compaction(follow_up.text).await;
        // A new model or mode the session takes on this turn ([`Actor::restarting`]), which the
        // run keeps once the CLI has the message.
        let mut changes = self.changes(queued.options.clone());
        if changes != RunOptions::default() {
            changes = self.in_orchestrator_mode(changes).await.unwrap_or_default();
        }
        follow_up.model.clone_from(&changes.model);
        follow_up.permission = changes.permission;
        let sent = match &self.live {
            Some(live) => live.run.send(follow_up),
            None => Err(SendError::Finished),
        };
        // The next turn carries the note instead.
        self.compacted |= compacted && sent.is_err();
        if sent.is_ok()
            && changes != RunOptions::default()
            && let Some((_, backend)) = self
                .daemon
                .agents
                .backends
                .by_backend_name(&self.row.fields.backend)
            && let Err(error) = self.store_options(backend.as_ref(), changes).await
        {
            // The CLI has the message, so it isn't dropped; the next process may run without them.
            warn!(
                run = %self.id,
                error = %error.message,
                "could not store the model or mode a message changed"
            );
        }
        Ok(sent.map(|()| seen))
    }

    /// Records `queued`, which the live CLI has taken.
    async fn handed_over(&mut self, queued: Queued, seen: Vec<(Uuid, u64)>) {
        self.in_flight += 1;
        // An idle session's run shows `running` as soon as it has the message.
        self.show_running().await;
        self.handed.push(queued.clone());
        self.record_turn(queued.turn_id, queued.text.clone(), seen)
            .await;
        self.keep_images(Some(queued.turn_id), queued.images).await;
        self.attach(Some(queued.turn_id), queued.attachments);
        self.last_message = queued.text;
    }

    /// Lets the live CLI, which is exiting or was cancelled, finish.
    async fn drain(&mut self) {
        while self.live.is_some() {
            let event = next_event(&mut self.live).await;
            self.on_event(event).await;
        }
    }

    /// Whether `queued` changes what the run's CLI runs with.
    fn changing(&self, queued: &Queued) -> bool {
        self.changes(queued.options.clone()) != RunOptions::default()
            || self.moves(queued.account.as_ref())
    }

    /// Whether `queued` changes what the run's CLI runs with in a way only a new process takes, so
    /// it waits for the CLI to exit. A backend with [`Capabilities::switch_in_session`] takes a new
    /// model or mode on its next turn instead (PLX-727), but not on a `/compact`, which is no turn
    /// of its own there, and not a new mode on a thread without approvals, whose Parallax tools
    /// depend on the mode its CLI started in. In an orchestrator, the new mode is the
    /// orchestrator's as it is now ([`Actor::in_orchestrator_mode`]).
    ///
    /// [`Capabilities::switch_in_session`]: crate::backend::Capabilities::switch_in_session
    async fn restarting(&self, queued: &Queued) -> bool {
        if self.moves(queued.account.as_ref()) {
            return true;
        }
        let changes = self.changes(queued.options.clone());
        if changes == RunOptions::default() {
            return false;
        }
        let Some(changes) = self.in_orchestrator_mode(changes).await else {
            return true;
        };
        let others = RunOptions {
            model: None,
            permission: None,
            ..changes.clone()
        };
        others != RunOptions::default()
            || is_compact(&queued.text, &queued.images)
            || (changes.permission.is_some() && !self.row.fields.approvals)
            || !self
                .daemon
                .agents
                .backends
                .by_backend_name(&self.row.fields.backend)
                .is_some_and(|(_, backend)| backend.capabilities().switch_in_session)
    }

    /// `changes`, with a run in an orchestrator taking the orchestrator's mode as it is now, which
    /// `orchestrator/update` may have changed since the run's CLI started, as
    /// [`Actor::store_options`] stores it. `None` when that mode can't be read or mapped, so a new
    /// process reports why.
    async fn in_orchestrator_mode(&self, mut changes: RunOptions) -> Option<RunOptions> {
        if let Some(mode) = super::orchestrator_mode(&self.daemon, self.project)
            .await
            .ok()?
        {
            let (_, backend) = self
                .daemon
                .agents
                .backends
                .by_backend_name(&self.row.fields.backend)?;
            let permission = super::in_mode(backend.as_ref(), mode).ok()?;
            changes.permission =
                Some(permission).filter(|&p| option_name(p) != self.row.fields.permission);
        }
        Some(changes)
    }

    /// Of `options`, those that differ from the run's.
    fn changes(&self, options: RunOptions) -> RunOptions {
        let fields = &self.row.fields;
        RunOptions {
            model: options.model.filter(|m| Some(m) != fields.model.as_ref()),
            effort: options.effort.filter(|&e| option_name(e) != fields.effort),
            permission: options
                .permission
                .filter(|&p| option_name(p) != fields.permission),
            context_window: options
                .context_window
                .filter(|&w| Some(w) != fields.context_window),
            fast: options.fast.filter(|&f| Some(f) != fields.fast),
        }
    }

    /// Whether `account` is another account than the one the run's session is on.
    fn moves(&self, account: Option<&AccountChoice>) -> bool {
        account.is_some_and(|account| *account != session_account(&self.row.state.account_id))
    }

    /// Keeps a message until the run's CLI can take it.
    async fn queue(&mut self, queued: Queued) -> Result<AgentRun, ErrorObject> {
        info!(
            run = %self.id,
            turn = %queued.turn_id,
            hidden = queued.hidden,
            "a message waits for the run's CLI"
        );
        self.queued.push_back(queued);
        // A message plxd couldn't store must not look queued.
        if let Err(error) = self.store_queue(&self.queued.clone(), None).await {
            self.queued.pop_back();
            return Err(error);
        }
        self.snapshot()
    }

    /// `next`, the first waiting message, as its turn, and how many waiting messages that holds.
    /// Hidden messages that wait together with nothing but a text go as one hidden message, oldest
    /// first, with a turn id of its own (PLX-1845), up to the size the log keeps whole. They stay
    /// in the queue until a CLI has it.
    fn join_hidden(&mut self, mut next: Queued) -> (Queued, usize) {
        // One its CLI dropped comes apart again, so a CLI that can't start costs one message, not
        // all of them.
        if let Some((_, parts)) = self.joined.take_if(|(turn_id, _)| *turn_id == next.turn_id) {
            self.queued.pop_front();
            self.queued = parts.into_iter().chain(self.queued.drain(..)).collect();
        }
        let mut size = 0;
        let parts = self.queued.iter().take_while(|queued| {
            size += queued.text.len() + BETWEEN_UPDATES.len();
            size <= convert::MAX_TEXT_ITEM_BYTES
                && queued.hidden
                && queued.images.is_empty()
                && queued.attachments == Attachments::default()
                && queued.options == RunOptions::default()
                && queued.account.is_none()
        });
        let parts: Vec<Queued> = parts.cloned().collect();
        let count = parts.len();
        if count < 2 {
            return (next, 1);
        }
        let texts: Vec<&str> = parts.iter().map(|part| part.text.as_str()).collect();
        next.text = texts.join(BETWEEN_UPDATES);
        next.turn_id = TurnId::generate();
        self.joined = Some((next.turn_id, parts));
        (next, count)
    }

    /// Sends what waits as far as the run can take it now: while no CLI runs, the next message
    /// to a new CLI process, once no push or Open PR runs either; while the live CLI has no turn
    /// in progress, the next message that doesn't change what it runs with, as its next turn.
    /// One that does releases an idle session, so the next process can take it.
    async fn deliver(&mut self) {
        if self.stopping || self.queue_held || self.pending_revert.is_some() {
            return;
        }
        if self.live.is_none() && self.effect.is_none() {
            self.send_queued().await;
        }
        while self.in_flight == 0 && self.live_open() {
            let Some(next) = self.queued.front().cloned() else {
                break;
            };
            if self.restarting(&next).await {
                // It needs a new process: the idle session goes, then it starts one.
                if !self.busy() {
                    self.release();
                }
                break;
            }
            if !self.slot_ready().await {
                break;
            }
            let (next, count) = self.join_hidden(next);
            // At least once (0048): the CLI gets the message before its stored row is deleted,
            // so a crash between the two resends it once after a restart, as `record_turn` does,
            // rather than losing it.
            let why = match self.hand_over(&next).await {
                Ok(Ok(seen)) => {
                    self.queued.drain(..count);
                    self.handed_over(next, seen).await;
                    self.save_queue().await;
                    continue;
                }
                // It goes once the CLI has exited.
                Ok(Err(SendError::Unsupported | SendError::Finished)) => break,
                Ok(Err(SendError::IdConflict)) => "its turn id was already used".to_owned(),
                Err(error) => error.message,
            };
            self.dropped(&why).await;
            self.save_queue().await;
        }
    }

    /// Sends the next waiting message, now that no CLI runs, to a new CLI process with its
    /// changes; those after it wait for that process in turn. A message that can't be sent is
    /// dropped, and the transcript says why, and the next is tried.
    async fn send_queued(&mut self) {
        while self.live.is_none() && !self.queued.is_empty() {
            if !self.slot_ready().await {
                return;
            }
            let Some(next) = self.queued.front().cloned() else {
                return;
            };
            let (next, count) = self.join_hidden(next);
            let Queued {
                turn_id,
                text,
                images,
                attachments,
                options,
                account,
                from: _,
                parallax: _,
                hidden: _,
            } = next;
            let changes = self.changes(options);
            let why = match self
                .resume(turn_id, text, images, attachments, changes, account)
                .await
            {
                Ok(_) if self.live.is_some() => None,
                Ok(_) => Some(
                    self.row
                        .state
                        .error
                        .clone()
                        .unwrap_or_else(|| "its CLI didn't start".to_owned()),
                ),
                Err(error) => Some(error.message),
            };
            if let Some(why) = why {
                self.dropped(&why).await;
            } else {
                self.queued.drain(..count);
            }
            self.save_queue().await;
        }
    }

    /// Drops the first waiting message and logs why it couldn't be sent. Any joined with it stay,
    /// to be tried again.
    async fn dropped(&mut self, why: &str) {
        let Some(Queued { turn_id, .. }) = self.queued.pop_front() else {
            return;
        };
        warn!(run = %self.id, turn = %turn_id, %why, "a waiting message couldn't be sent");
        self.push(AgentOutputItem::Warning {
            detail: format!("A message couldn't be sent: {why}"),
        })
        .await;
        self.senders.remove(&turn_id);
        // Clients show this as a message of theirs that wasn't sent, and a hidden one isn't theirs.
        if !self.hidden_turns.contains(&turn_id) {
            self.push(AgentOutputItem::FollowUpDropped {
                turn_id,
                cancelled: false,
            })
            .await;
        }
        self.flush().await;
    }

    /// Drops every waiting message, which never reached a CLI, as a stopped run's follow-ups are.
    /// Hidden messages stay, held until the next visible message, since their news was told only
    /// once.
    async fn drop_queued(&mut self) {
        if self.queued.is_empty() {
            return;
        }
        let (kept, dropped): (VecDeque<_>, VecDeque<_>) = std::mem::take(&mut self.queued)
            .into_iter()
            .partition(|queued| queued.hidden);
        for queued in dropped {
            info!(run = %self.id, turn = %queued.turn_id, "dropping a waiting message");
            let turn_id = queued.turn_id;
            self.senders.remove(&turn_id);
            self.push(AgentOutputItem::FollowUpDropped {
                turn_id,
                cancelled: false,
            })
            .await;
        }
        self.queue_held = !kept.is_empty();
        self.queued = kept;
        self.save_queue().await;
    }

    /// `queue/*` (PLX-370): reads or changes the waiting messages, and answers with them as they
    /// are after.
    async fn queue_op(
        &mut self,
        op: QueueOp,
        command_id: Option<Uuid>,
    ) -> Result<QueueResult, ErrorObject> {
        match op {
            QueueOp::List => {}
            QueueOp::Edit { id, text } => {
                let at = self.position(id)?;
                if text.trim().is_empty() && self.queued[at].images.is_empty() {
                    return Err(ErrorObject::invalid_params("text must not be empty"));
                }
                let mut edited = self.queued.clone();
                edited[at].attachments.keep_named(&text);
                edited[at].text = text;
                self.store_queue(&edited, None).await?;
                self.queued = edited;
            }
            QueueOp::Reorder { ids } => {
                // `ids` can't name the hidden messages, which keep their order, first.
                let (mut reordered, mut rest): (VecDeque<_>, VecDeque<_>) = self
                    .queued
                    .iter()
                    .cloned()
                    .partition(|queued| queued.hidden);
                for id in ids {
                    let at = rest.iter().position(|queued| queued.turn_id == id);
                    let Some(queued) = at.and_then(|at| rest.remove(at)) else {
                        return Err(ErrorObject::invalid_params(format!(
                            "ids must list each waiting message once, and {id} isn't one or is \
                             listed twice"
                        )));
                    };
                    reordered.push_back(queued);
                }
                if !rest.is_empty() {
                    return Err(ErrorObject::invalid_params(format!(
                        "ids must list each waiting message once, and leave out {}",
                        rest.len()
                    )));
                }
                self.store_queue(&reordered, None).await?;
                self.queued = reordered;
            }
            QueueOp::Cancel { id } => {
                let at = self.position(id)?;
                let mut remaining = self.queued.clone();
                remaining.remove(at);
                info!(run = %self.id, turn = %id, "cancelling a waiting message");
                // Staged in the same job as the queue, so the two commit together.
                self.push(AgentOutputItem::FollowUpDropped {
                    turn_id: id,
                    cancelled: true,
                })
                .await;
                self.store_queue(&remaining, command_id).await?;
                self.queued = remaining;
                self.senders.remove(&id);
            }
            QueueOp::Resume => {
                if self.queue_held {
                    info!(run = %self.id, "resuming a held queue");
                    self.queue_held = false;
                    if let Err(error) = self.store_queue(&self.queued.clone(), command_id).await {
                        self.queue_held = true;
                        return Err(error);
                    }
                }
            }
            QueueOp::Steer { id } => {
                let at = self.position(id)?;
                let queued = self.queued[at].clone();
                if self.changing(&queued) {
                    // `steer` refuses it; the message keeps its place.
                    self.steer(queued, false).await?;
                } else {
                    self.queued.remove(at);
                    let steered = self.steer(queued.clone(), false).await;
                    if let Err(error) = steered {
                        let at = at.min(self.queued.len());
                        self.queued.insert(at, queued);
                        return Err(error);
                    }
                    if let Err(error) = self.store_queue(&self.queued.clone(), command_id).await {
                        // Delivery already happened. Remove its durable queue entry without the
                        // failing receipt update, and retain the error even if persistence fails.
                        let reconciled = self.store_queue(&self.queued.clone(), None).await;
                        let error = match reconciled {
                            Ok(()) => error,
                            Err(reconcile) => ErrorObject::internal_error(format!(
                                "{}; could not reconcile the steered queue: {}",
                                error.message, reconcile.message
                            )),
                        };
                        if let Some(id) = command_id {
                            self.daemon.commands.applied_error(id, error.clone());
                        }
                        return Err(error);
                    }
                }
            }
        }
        let messages = listed(&self.queued);
        Ok(QueueResult {
            held: self.queue_held && !messages.is_empty(),
            messages,
        })
    }

    /// Where waiting message `id` is in the queue.
    fn position(&self, id: TurnId) -> Result<usize, ErrorObject> {
        self.queued
            .iter()
            .position(|queued| queued.turn_id == id)
            .ok_or_else(|| {
                ErrorObject::parallax(
                    ErrorKind::QueuedMessageNotFound,
                    format!("run {} has no waiting message {id}", self.id),
                )
            })
    }

    /// Takes up the waiting messages the store has for the run, which a plxd before this one
    /// left (PLX-370). One that can't be read is left out, with a warning.
    async fn load_queue(&mut self) {
        let id = self.row.id;
        let stored = store(&self.daemon, move |db| {
            db.queue(id).map_err(|error| store_error(&error))
        })
        .await;
        match stored {
            Ok(rows) => {
                for row in rows {
                    match Queued::from_row(row) {
                        Some((queued, held)) => {
                            if let Some(from) = queued.from {
                                self.senders.insert(queued.turn_id, from);
                            }
                            if queued.parallax {
                                self.parallax_turns.insert(queued.turn_id);
                            }
                            if queued.hidden {
                                self.hidden_turns.insert(queued.turn_id);
                            }
                            self.queue_held |= held;
                            self.queued.push_back(queued);
                        }
                        None => {
                            warn!(run = %self.id, "a stored waiting message is corrupt; leaving it out");
                        }
                    }
                }
            }
            Err(error) => {
                warn!(run = %self.id, error = %error.message, "could not read a run's waiting messages");
            }
        }
    }

    /// Stores the waiting messages as they are now, and reports them as `queue.updated`.
    async fn save_queue(&mut self) {
        if let Err(error) = self.store_queue(&self.queued.clone(), None).await {
            warn!(run = %self.id, error = %error.message, "could not store a run's waiting messages");
        }
    }

    /// Stores `queued`, often a proposed queue before the actor applies it, completes
    /// `command_id`'s receipt, and reports it as `queue.updated`, in one job after any transcript
    /// items waiting to be sent. An empty queue is no longer held.
    async fn store_queue(
        &mut self,
        queued: &VecDeque<Queued>,
        command_id: Option<Uuid>,
    ) -> Result<(), ErrorObject> {
        let id = self.row.id;
        let (run_id, project) = (self.id, self.project);
        let held = self.queue_held && !queued.is_empty();
        let rows: Vec<QueuedRow> = queued.iter().map(|queued| queued.row(held)).collect();
        let messages = listed(queued);
        // Hidden messages alone stay held, but clients have nothing to show as paused.
        let shown_held = held && !messages.is_empty();
        self.write(move |db, now| {
            db.set_queue(id, &rows)
                .map_err(|error| store_error(&error))?;
            crate::commands::complete(
                db,
                command_id,
                &QueueResult {
                    messages: messages.clone(),
                    held: shown_held,
                },
            )?;
            db.stage(
                now,
                Some(project),
                ParallaxEvent::QueueUpdated {
                    run_id,
                    messages,
                    held: shown_held,
                },
            );
            Ok(())
        })
        .await?;
        self.queue_held = held;
        Ok(())
    }

    /// Starts a new CLI process for the run with `text`, after what `attachments` says, and
    /// `images`, after storing `changes` to its options, which the new process runs with. It
    /// resumes the run's vendor session, on `account` if that's another of the same backend's. On
    /// another backend's account, or with no session to resume, a new session starts, told the
    /// conversation so far. A fork's first message forks its parent's session instead, when
    /// [`Actor::fork_source`] finds one (0050).
    async fn resume(
        &mut self,
        turn_id: TurnId,
        text: String,
        images: Vec<PromptImage>,
        attachments: Attachments,
        changes: RunOptions,
        account: Option<AccountChoice>,
    ) -> Result<AgentRun, ErrorObject> {
        let moving = self.moves(account.as_ref());
        let changing = moving || changes != RunOptions::default();
        let message = self.in_session(turn_id, text, images, attachments, changing);
        let (text, images, attachments) = match message.await? {
            Ok(run) => return Ok(run),
            Err(message) => message,
        };
        // A new process starts a turn, which takes a slot (0063).
        self.admit_shared().await?;
        let session_id = self.row.state.session_id.clone();
        // The session belongs to the account the run was on when it ended, after any fallback,
        // not to whatever the worker role's default is now.
        let account = match account {
            Some(account) if moving => account,
            _ => session_account(&self.row.state.account_id),
        };
        let (prepared, repo_path, epoch_end) = self
            .prepare_resume(account, moving, changes.permission)
            .await?;
        let backend = prepared.resolved.backend().name();
        let from = self.row.fields.backend.clone();
        let session_id = session_id.filter(|_| backend == from && epoch_end.is_none());
        let paths = self.checkout_paths(repo_path.as_deref()).await?;
        let attached =
            attached::prompt(&self.daemon, self.id, self.project, &attachments, &text).await?;
        let (mut sent, seen) = (attached.text, attached.seen);
        // The run's fields before it moves, to move it back if its new CLI doesn't start.
        let moved_from = self
            .store_options(prepared.resolved.backend(), changes)
            .await?;
        if let Some(reason) = epoch_end {
            self.end_epoch(reason).await;
        }
        if session_id.is_some() {
            sent = self.after_compaction(sent).await;
        } else {
            // A new session starts from the packet, which has it all.
            self.compacted = false;
        }
        let message = text;
        let opening = self.opening(session_id, from, sent, &prepared).await;
        let (prompt, resume, handoff) = match opening {
            Ok(opening) => opening,
            Err(error) => {
                self.move_back(moved_from).await;
                return Err(error);
            }
        };
        let fresh = resume.is_none();
        let to = backend.to_owned();
        // The old session, if any, is another CLI's, so the new CLI's start never stores it.
        let old_session = if fresh {
            self.row.state.session_id.take()
        } else {
            None
        };
        if self
            .launch(prepared, prompt, images, Some(turn_id), resume, paths)
            .await
        {
            if let Some(from) = handoff {
                self.push(AgentOutputItem::Notice {
                    detail: handoff_notice(&from, &to),
                })
                .await;
            }
            // Only a turn that reached a CLI counts as sent: a retry after a failed start
            // tries again.
            self.record_turn(turn_id, message.clone(), seen).await;
            self.attach(Some(turn_id), attachments);
            self.last_message = message;
        } else {
            self.row.state.session_id = old_session;
            self.move_back(moved_from).await;
        }
        self.snapshot()
    }

    /// What [`Self::resume`]'s new CLI starts with on `account`, which `moving` moves the run to,
    /// and the repository path, with `permission` the one the message changes to. The third
    /// value is why an orchestrator's session ends here, so its next one starts from the packet
    /// instead of failing (0079). A replaced orchestrator stays stopped: a project has one live
    /// orchestrator (0024).
    async fn prepare_resume(
        &self,
        account: AccountChoice,
        moving: bool,
        permission: Option<AgentPermission>,
    ) -> Result<(Prepared, Option<String>, Option<OrchestratorSessionEnd>), ErrorObject> {
        let role = if self.is_orchestrator() {
            let project = self.project;
            let current = store(&self.daemon, move |db| {
                super::orchestrator::orchestrator_of(db, project.into())
            })
            .await?;
            if let Some(current) = current.filter(|current| *current != self.id) {
                return Err(not_resumable(
                    self.id,
                    &format!("orchestrator {project}'s run is now {current}"),
                ));
            }
            Role::Orchestrator
        } else {
            Role::Worker
        };
        let full = super::full_claude_code(&self.row.fields, permission);
        let mut epoch_end = None;
        let (prepared, repo_path) = match prepare(
            &self.daemon,
            self.project,
            self.id,
            Some(account),
            role,
            full,
        )
        .await
        {
            Ok(prepared) => prepared,
            Err(error)
                if !moving
                    && error
                        .parallax_data()
                        .is_some_and(|data| data.kind == ErrorKind::AccountNotFound) =>
            {
                if role != Role::Orchestrator {
                    return Err(not_resumable(
                        self.id,
                        &format!(
                            "its session's account {} no longer exists",
                            self.row.state.account_id
                        ),
                    ));
                }
                // Its session went with its account: the role's default takes over.
                epoch_end = Some(OrchestratorSessionEnd::NotResumable);
                prepare(&self.daemon, self.project, self.id, None, role, full).await?
            }
            Err(error) => return Err(error),
        };
        let backend = prepared.resolved.backend().name();
        let from = &self.row.fields.backend;
        if backend != from && role == Role::Orchestrator {
            epoch_end = Some(OrchestratorSessionEnd::BackendChange);
        } else if backend != from && !moving {
            return Err(not_resumable(
                self.id,
                &format!("its session ran on {from}, but its account now runs on {backend}"),
            ));
        }
        Ok((prepared, repo_path, epoch_end))
    }

    /// [`Self::resume`] with plxd's own `text` alone, as a wake-up's or a resume's turn: no images,
    /// threads, or changes, on the account the run's session is on.
    pub(super) async fn resume_text(
        &mut self,
        turn_id: TurnId,
        text: String,
    ) -> Result<AgentRun, ErrorObject> {
        let changes = RunOptions::default();
        self.resume(
            turn_id,
            text,
            Vec::new(),
            Attachments::default(),
            changes,
            None,
        )
        .await
    }

    /// Hands a message to the idle live session as its next turn (0060), or gives it back once
    /// no session runs: one that can't take it, or must restart for a `changing` message, ends.
    async fn in_session(
        &mut self,
        turn_id: TurnId,
        text: String,
        images: Vec<PromptImage>,
        attachments: Attachments,
        changing: bool,
    ) -> Result<Result<AgentRun, (String, Vec<PromptImage>, Attachments)>, ErrorObject> {
        let queued = Queued {
            turn_id,
            text,
            images,
            attachments,
            options: RunOptions::default(),
            account: None,
            from: None,
            parallax: false,
            hidden: false,
        };
        if self.live_open() && !changing {
            match self.hand_over(&queued).await? {
                Ok(seen) => {
                    self.handed_over(queued, seen).await;
                    return self.snapshot().map(Ok);
                }
                Err(SendError::IdConflict) => return Err(id_conflict(turn_id)),
                Err(SendError::Unsupported | SendError::Finished) => {}
            }
        }
        if self.live.is_some() {
            self.end_session().await;
        }
        Ok(Err((queued.text, queued.images, queued.attachments)))
    }

    /// Stores `changes` to the run's options, checked against `backend`. When `backend` isn't the
    /// run's, moves the run to it, where another vendor's model can't carry over but the other
    /// options can if `backend` maps them, and returns the run's fields from before the move. A run
    /// in an orchestrator takes the orchestrator's mode as it is now, which `orchestrator/update`
    /// may have changed since the run's last process (0042).
    async fn store_options(
        &mut self,
        backend: &dyn Backend,
        mut changes: RunOptions,
    ) -> Result<Option<(parallax_store::RunFields, Vec<String>)>, ErrorObject> {
        if let Some(mode) = super::orchestrator_mode(&self.daemon, self.project).await? {
            let permission = super::in_mode(backend, mode)?;
            changes.permission =
                Some(permission).filter(|&p| option_name(p) != self.row.fields.permission);
        }
        let fields = &self.row.fields;
        let moving = backend.name() != fields.backend;
        let updated = if moving {
            let effort = fields.effort.as_deref().and_then(option_value);
            let permission = fields.permission.as_deref().and_then(option_value);
            let options = RunOptions {
                model: changes.model,
                effort: changes
                    .effort
                    .or(effort.filter(|effort| backend.efforts().contains(effort))),
                permission: changes
                    .permission
                    .or(permission.filter(|permission| backend.permissions().contains(permission))),
                context_window: changes.context_window.or(fields
                    .context_window
                    .filter(|tokens| backend.context_windows().contains(tokens))),
                fast: changes.fast.or(fields.fast.filter(|_| backend.fast_mode())),
            };
            options.check(backend)?;
            parallax_store::RunFields {
                backend: backend.name().to_owned(),
                model: options.model,
                effort: options.effort.and_then(option_name),
                permission: options.permission.and_then(option_name),
                context_window: options.context_window,
                fast: options.fast,
                ..fields.clone()
            }
        } else {
            if changes == RunOptions::default() {
                return Ok(None);
            }
            changes.check(backend)?;
            parallax_store::RunFields {
                model: changes.model.or(fields.model.clone()),
                effort: changes
                    .effort
                    .and_then(option_name)
                    .or(fields.effort.clone()),
                permission: changes
                    .permission
                    .and_then(option_name)
                    .or(fields.permission.clone()),
                context_window: changes.context_window.or(fields.context_window),
                fast: changes.fast.or(fields.fast),
                ..fields.clone()
            }
        };
        let id = self.row.id;
        let row = store(&self.daemon, move |db| {
            db.set_run_options(id, &updated)
                .map_err(|error| store_error(&error))
        })
        .await?;
        let backends = std::mem::replace(&mut self.row.backends, row.backends);
        let before = std::mem::replace(&mut self.row.fields, row.fields);
        Ok(moving.then_some((before, backends)))
    }

    /// What a CLI needs to resume `session_id`: it, and the usage it has reported so far.
    async fn resume_of(&self, session_id: String) -> Result<Resume, ErrorObject> {
        let session = session_id.clone();
        let totals = store(&self.daemon, move |db| {
            db.session_usage_totals(&session)
                .map_err(|error| store_error(&error))
        })
        .await?;
        Ok(Resume {
            session_id,
            usage_totals: totals.into_iter().map(model_usage).collect(),
            fork: false,
            at: None,
            fallback: None,
        })
    }

    /// The first message and the session of the run's next CLI, on `prepared`'s backend, and the
    /// backend a handoff's conversation ran on: `text` with the run's session `session_id` to
    /// resume, where a revert went back to ([`revert::rewound`]), with a handoff for a new session
    /// should the resume fail on a backend that takes one, or with a fork's parent session to
    /// fork ([`Actor::fork_source`]), or else a new session: told the conversation so far, which
    /// ran on `from`, or for a fork's first message on its parent's backend, or told nothing
    /// after a revert to the thread's start.
    async fn opening(
        &mut self,
        session_id: Option<String>,
        mut from: String,
        text: String,
        prepared: &Prepared,
    ) -> Result<(String, Option<Resume>, Option<String>), ErrorObject> {
        let rewound = match &session_id {
            Some(session) if prepared.resolved.backend().capabilities().resume_at => {
                self.rewound(session).await?
            }
            _ => None,
        };
        if rewound == Some(revert::Rewound::Restart) {
            info!(run = %self.id, "starting a new session for a thread reverted to its start");
            let prompt = Self::first_message(&text, &prepared.place)?;
            return Ok((prompt, None, None));
        }
        let orchestrator = self.is_orchestrator();
        if let Some(session_id) = session_id {
            info!(run = %self.id, "resuming an agent run's session");
            // ponytail: every Codex resume reads the run's whole log for a fallback it rarely
            // uses; build it only after `thread/resume` fails if long threads make this slow.
            // The fallback never fails a resume that would succeed without it. An orchestrator's
            // is its packet, on every backend (0079).
            let fallback = if orchestrator {
                Some(self.packet(&text).await)
            } else if prepared.resolved.backend().resume_fallback() {
                match self.handoff_prompt(&from, &text, &prepared.place).await {
                    Ok(prompt) => Some(prompt),
                    Err(error) => {
                        warn!(run = %self.id, error = %error.message, "could not build a resume's fallback handoff");
                        None
                    }
                }
            } else {
                None
            };
            let resume = Resume {
                at: match rewound {
                    Some(revert::Rewound::At(at)) => Some(at),
                    _ => None,
                },
                fallback,
                ..self.resume_of(session_id).await?
            };
            return Ok((text, Some(resume), None));
        }
        if let Some(source) = self.fork_source(&prepared.resolved).await? {
            from = source.backend;
            if let Some(session_id) = source.session_id {
                info!(run = %self.id, "forking the parent thread's session");
                let resume = Resume {
                    fork: true,
                    ..self.resume_of(session_id).await?
                };
                return Ok((text, Some(resume), None));
            }
        }
        let to = prepared.resolved.backend().name();
        info!(run = %self.id, from, to, "starting a new session for an agent run");
        if orchestrator {
            return Ok((self.packet(&text).await, None, None));
        }
        let prompt = self.handoff_prompt(&from, &text, &prepared.place).await?;
        Ok((prompt, None, Some(from)))
    }

    /// The parent of a fork that has sent nothing yet (0050), for its first CLI on `resolved`'s
    /// backend and account: the backend its conversation ran on, which for a parent that is a
    /// fork with no session yet is that of its nearest forked-from thread with one, and its
    /// session to continue a copy of when the backend can fork and the parent still runs on that
    /// backend and account, isn't running, and has had no turn since the one the fork was made
    /// at. With no session the fork takes a handoff (0014) from its own log, which starts with
    /// the parent's transcript up to that turn.
    async fn fork_source(
        &self,
        resolved: &routing::Resolved,
    ) -> Result<Option<ForkSource>, ErrorObject> {
        if !self.turns.is_empty() {
            return Ok(None);
        }
        let backend = resolved.backend();
        let (id, can_fork, backend, account_id) = (
            self.row.id,
            backend.capabilities().fork,
            backend.name().to_owned(),
            resolved.account_id(),
        );
        store(&self.daemon, move |db| {
            let error = |error| store_error(&error);
            let Some(from) = db
                .get_thread(id)
                .map_err(error)?
                .and_then(|thread| thread.fields.forked_from)
            else {
                return Ok(None);
            };
            let Some(parent) = db.get_run(from.run).map_err(error)? else {
                return Ok(None);
            };
            let latest = db.latest_turn(from.run).map_err(error)?;
            let idle =
                ![convert::RUNNING, convert::STARTING].contains(&parent.state.status.as_str());
            let same = parent.fields.backend == backend && parent.state.account_id == account_id;
            let unmoved = latest.unwrap_or(from.run) == from.turn;
            // Fork origins only point at older runs, so this ends.
            let mut ran = parent.clone();
            while ran.state.session_id.is_none()
                && let Some(from) = db
                    .get_thread(ran.id)
                    .map_err(error)?
                    .and_then(|t| t.fields.forked_from)
                && let Some(run) = db.get_run(from.run).map_err(error)?
            {
                ran = run;
            }
            // A Claude Remote Control session runs on its own computer, so a fork of its thread
            // takes a handoff here (PLX-1140).
            let remote = |id: &String| crate::backend::claude::remote::is_session(id);
            Ok(Some(ForkSource {
                session_id: parent
                    .state
                    .session_id
                    .filter(|id| can_fork && idle && same && unmoved && !remote(id)),
                backend: ran.fields.backend,
            }))
        })
        .await
    }

    /// Moves the run back to the backend and options it had, `fields`, after its move to another
    /// backend failed before a CLI started there.
    async fn move_back(&mut self, fields: Option<(parallax_store::RunFields, Vec<String>)>) {
        let Some((fields, backends)) = fields else {
            return;
        };
        let id = self.row.id;
        let moved = store(&self.daemon, move |db| {
            db.restore_run_options(id, &fields, &backends)
                .map_err(|error| store_error(&error))
        })
        .await;
        match moved {
            Ok(row) => {
                self.row.fields = row.fields;
                self.row.backends = row.backends;
                self.save().await;
            }
            Err(error) => {
                warn!(run = %self.id, error = %error.message, "could not move a run back to its backend");
            }
        }
    }

    /// The first message of a new session that takes over the run from one on `from`: what the
    /// run's first message says about where the agent is and what it may do, if anything, then
    /// the conversation so far, then `text`.
    async fn handoff_prompt(
        &mut self,
        from: &str,
        text: &str,
        place: &Place,
    ) -> Result<String, ErrorObject> {
        // What the agent said last is logged before the conversation is read.
        self.flush().await;
        let events = logged_events(&self.daemon, self.id).await?;
        let conversation = handoff::handoff(
            &events,
            Budget::Summary {
                cap: handoff::HANDOFF_BYTES,
            },
        );
        Self::first_message(&handoff_message(from, &conversation, text), place)
    }

    /// `message` as a new session's first message: after what a worker's first message says
    /// about where it is and what it may do. An orchestrator's instructions go in its system
    /// prompt instead (0078).
    fn first_message(message: &str, place: &Place) -> Result<String, ErrorObject> {
        match place {
            Place::Orchestrator { .. } => Ok(message.to_owned()),
            Place::Worker { .. } => super::first_prompt(message, place),
        }
    }

    /// A first attachment counts as seen only after its prompt reaches a CLI.
    pub(super) async fn record_initial_seen(&mut self, seen: Vec<(Uuid, u64)>) {
        if seen.is_empty() {
            return;
        }
        let run_id = self.row.id;
        let stored = self
            .write(move |db, _| {
                db.record_attached_seen(run_id, &seen)
                    .map_err(|error| store_error(&error))
            })
            .await;
        if let Err(error) = stored {
            warn!(run = %self.id, error = %error.message, "could not store initial attachment cursors");
        }
    }

    /// Records that `turn_id` was sent with `text`, in memory and in the store, so a retry of
    /// `agent/send` stays idempotent across a plxd restart, not only across a resumed CLI
    /// process within the same plxd (#190).
    /// Runs after the CLI has already accepted the turn (`live.run.send`'s `Ok`, or a successful
    /// `launch` in `resume`), so a crash between the two makes a retried `agent/send` after a
    /// restart send the message again: at-least-once, not exactly-once (#190 review non-blocking
    /// note). That's the same failure mode #190 was fixing in the other direction (a restart
    /// forgetting a turn was ever sent), and strictly better: a duplicate is visible in the
    /// transcript, a lost retry silently drops the user's message.
    async fn record_turn(&mut self, turn_id: TurnId, text: String, seen: Vec<(Uuid, u64)>) {
        // Joined messages count as sent too, each with its own id and text, so a replay of one does
        // nothing. They go first, so the run's latest turn is the one that ran.
        let mut sent = Vec::new();
        if let Some((joined, parts)) = &self.joined
            && *joined == turn_id
        {
            info!(run = %self.id, turn = %turn_id, joined = parts.len(), "hidden messages joined");
            sent.extend(parts.iter().map(|part| (part.turn_id, part.text.clone())));
            self.hidden_turns.insert(turn_id);
            self.parallax_turns.insert(turn_id);
        }
        sent.push((turn_id, text));
        self.turns.extend(sent.iter().cloned());
        let (run_id, id) = (self.row.id, self.id);
        // Not plxd's own, a wake-up, a usage limit's resume, or another thread's (PLX-937).
        let from_user = !self.parallax_turns.remove(&turn_id)
            && !self.senders.contains_key(&turn_id)
            && !self.wakes.sends(turn_id)
            && !self.resumes.sends(turn_id);
        let stored = store(&self.daemon, move |db| {
            for (turn_id, text) in sent {
                db.record_turn_from(run_id, turn_id.into(), &text, from_user)
                    .map_err(|error| store_error(&error))?;
            }
            db.record_attached_seen(run_id, &seen)
                .map_err(|error| store_error(&error))?;
            // A message to an archived thread brings it back; it stays out only until re-archived.
            let archived = db
                .get_thread(run_id)
                .map_err(|error| store_error(&error))?
                .is_some_and(|thread| thread.archived);
            if archived {
                db.set_thread_archived(run_id, false)
                    .map_err(|error| store_error(&error))?;
            }
            crate::threads::prompted(db, run_id)
        })
        .await;
        if let Err(error) = stored {
            warn!(run = %id, error = %error.message, "could not store a sent turn");
        }
    }

    /// Logs the pending batch and, in the same job, indexes what the run said since the last turn
    /// for `thread/search` (PLX-487). Runs when a turn ends and when the CLI exits. An index that
    /// fails is logged, and the batch commits anyway.
    async fn index_text(&mut self) {
        let (id, run_id) = (self.id, self.row.id);
        let logged = self
            .with_output(false, move |db, _| {
                if let Err(error) = db.index_run_text(run_id) {
                    warn!(run = %id, %error, "could not index a turn's text");
                }
                Ok(())
            })
            .await;
        if let Err(error) = logged {
            warn!(run = %id, error = %error.message, "could not store a run's output; it was dropped");
        }
    }

    /// Stores the images of `turn_id`'s message, which its CLI has now taken, for its
    /// `TurnStarted` to list (PLX-191, decision 0026). If they can't be stored, the CLI still has
    /// them, and the transcript shows the message without them.
    async fn keep_images(&mut self, turn_id: Option<TurnId>, images: Vec<PromptImage>) {
        let ids = self.store_images(images).await;
        if !ids.is_empty() {
            self.images.insert(turn_id, ids);
        }
    }

    /// Stores `images` for `agent/image` and returns their ids, or none when there are none or
    /// they can't be stored.
    async fn store_images(&self, images: Vec<PromptImage>) -> Vec<ImageId> {
        if images.is_empty() {
            return Vec::new();
        }
        let ids: Vec<ImageId> = images.iter().map(|_| ImageId::generate()).collect();
        let rows: Vec<_> = ids
            .iter()
            .zip(images)
            .map(|(&id, image)| {
                let stored = StoredImage {
                    media_type: option_name(image.media_type).unwrap_or_default(),
                    data: image.data,
                };
                (Uuid::from(id), stored)
            })
            .collect();
        let run = self.row.id;
        let stored = store(&self.daemon, move |db| {
            db.add_images(run, &rows)
                .map_err(|error| store_error(&error))
        })
        .await;
        match stored {
            Ok(()) => ids,
            Err(error) => {
                warn!(run = %self.id, error = %error.message, "could not store images");
                Vec::new()
            }
        }
    }

    /// Stores the images a tool returned (PLX-640) and lists them on its `ToolResult`, when
    /// they pass a message's checks; the transcript shows the result without any that don't.
    async fn keep_tool_images(&self, event: &Event, item: &mut AgentOutputItem) {
        let (Event::ToolResult { images, .. }, AgentOutputItem::ToolResult { images: ids, .. }) =
            (event, item)
        else {
            return;
        };
        if let Err(error) = crate::images::check(images) {
            warn!(run = %self.id, error = %error.message, "dropped a tool's images");
            return;
        }
        *ids = self.store_images(images.clone()).await;
    }

    /// Keeps what is attached to `turn_id`'s message, which its CLI has now taken, for its
    /// `TurnStarted` to list (PLX-372).
    pub(super) fn attach(&mut self, turn_id: Option<TurnId>, attachments: Attachments) {
        if attachments != Attachments::default() {
            self.attached.insert(turn_id, attachments);
        }
    }

    /// Starts the run's CLI with `prompt` and `images` and records the result: `running`, or
    /// `failed` with why. `paths` are a worker's worktree's and repository git folder's canonical
    /// paths, when the caller already has them. Returns whether the CLI started.
    pub async fn launch(
        &mut self,
        prepared: Prepared,
        prompt: String,
        images: Vec<PromptImage>,
        turn_id: Option<TurnId>,
        resume: Option<Resume>,
        paths: Option<(PathBuf, PathBuf)>,
    ) -> bool {
        // A new thread's first turn takes the slot it reserved when it was made (0063).
        if let Err(error) = self.admit_shared().await {
            self.failed_to_start(error.message).await;
            return false;
        }
        if paths.is_none()
            && matches!(prepared.place, Place::Worker { .. })
            && let Err(message) = self.restore_worktree().await
        {
            self.failed_to_start(message).await;
            return false;
        }
        self.checkpoint_before_turn().await;
        let Prepared {
            resolved,
            accounts,
            place,
        } = prepared;
        let setup = match place {
            Place::Worker {
                home,
                data_dir,
                context,
                ..
            } => self.worker_setup(&home, &data_dir, &context, paths).await,
            Place::Orchestrator { repo } => self.orchestrator_setup(repo.as_deref()).await,
        };
        let Setup {
            cwd,
            sandbox,
            temp,
            tools,
            thread_tools,
            thread,
            instructions,
        } = match setup {
            Ok(setup) => setup,
            Err(message) => {
                self.failed_to_start(message).await;
                return false;
            }
        };
        let account_id = resolved.account_id();
        let request = RunRequest {
            run_id: self.id,
            turn_id,
            cwd,
            prompt,
            images: images.clone(),
            policy: resolved.policy(),
            sandbox,
            account: AccountRef {
                id: account_id.clone(),
                credential: Credential::Subscription { config_home: None },
            },
            resume,
            model: self.row.fields.model.clone(),
            effort: self.row.fields.effort.as_deref().and_then(option_value),
            permission: self.row.fields.permission.as_deref().and_then(option_value),
            context_window: self.row.fields.context_window,
            fast: self.row.fields.fast,
            orchestrator_tools: tools,
            thread_tools,
            approvals: self.row.fields.approvals,
            thread,
            instructions,
        };
        match routing::start(Arc::clone(&self.daemon.keys), &accounts, resolved, request) {
            Ok(started) => {
                // The session outlives its turns until it is released (0060).
                started.run.hold(true);
                self.live = Some(Live::new(started.run, started.events, temp));
                self.daemon.agents.running.fetch_add(1, Ordering::Relaxed);
                // The prompt's turn.
                self.in_flight = 1;
                convert::RUNNING.clone_into(&mut self.row.state.status);
                self.row.state.account_id = account_id;
                self.row.state.error = None;
                self.row.state.resume_at = None;
                self.save().await;
                self.keep_images(turn_id, images).await;
                true
            }
            Err(error) => {
                self.failed_to_start(error.to_string()).await;
                false
            }
        }
    }

    /// A thread's worktree, its own host-wide tools, bound to its run (0041), and a new temp
    /// folder for its CLI, with the worker sandbox Claude Code keeps for a thread without
    /// `approvals` (0013).
    async fn worker_setup(
        &self,
        home: &Path,
        data_dir: &Path,
        context: &Path,
        paths: Option<(PathBuf, PathBuf)>,
    ) -> Result<Setup, String> {
        let (cwd, git_common_dir) = match paths {
            Some(paths) => paths,
            None => self.worker_paths().await.map_err(|error| error.message)?,
        };
        let (temp, temp_path) = self.run_temp().map_err(|error| error.message)?;
        let mut sandbox =
            WorkerSandbox::for_worktree(home, data_dir, &cwd, &git_common_dir, context, &temp_path);
        // A thread, an orchestrator's child or a plain one, reaches memory only through the tools,
        // so the shared context folder isn't an allowed directory for it, and stays as unreadable
        // as the rest of plxd's data folder in the sandbox (0044, PLX-468).
        sandbox.writable.clear();
        // What the user gave this thread's commands through `request_secret` (0098).
        sandbox
            .read_only
            .push(crate::paths::secret_files_dir(data_dir, self.id));
        let instructions = self.standing_instructions().await?;
        Ok(Setup {
            cwd,
            sandbox: Some(sandbox),
            temp: Some(temp),
            tools: None,
            thread_tools: Some(self.thread_tools()?),
            thread: true,
            instructions,
        })
    }

    /// An orchestrator runs in its detached worktree, moved to the integration branch's tip first,
    /// and cut with the branch if either is missing (0042, 0045), with a thread's Parallax tools
    /// bound to its own run (0041, PLX-380), and its instructions with the orchestrator's autonomy
    /// as it is now, pinned to this CLI's system prompt (0078).
    /// What every thread is told in the channel its CLI always shows the model. Secrets come first
    /// (0098), since Codex reads a tool's description and MCP's `instructions` only after searching
    /// for the tool, and a failed `ssh` gives it no reason to search. Then a thread in a Project,
    /// started there or added to it, gets its instructions and files, read as they are now (0090),
    /// and so does an orchestrator thread added to one (0093).
    async fn standing_instructions(&self) -> Result<Option<String>, String> {
        let (scope, run) = (Uuid::from(self.project), Uuid::from(self.id));
        let (project, saved) = store(&self.daemon, move |db| {
            let error = |error| store_error(&error);
            let added = db
                .get_thread(run)
                .map_err(error)?
                .and_then(|t| t.project_id);
            let project = db
                .get_repo(added.unwrap_or(scope))
                .map_err(error)?
                .and_then(|repo| crate::projects::thread_instructions(&repo));
            Ok((project, crate::secrets::saved_names(db)?))
        })
        .await
        .map_err(|error| error.message)?;
        // Windows refuses `request_secret` and `use_secret` until PLX-23.
        if cfg!(windows) {
            return Ok(project);
        }
        let mut secrets = crate::mcp::delegation::INSTRUCTIONS.to_owned();
        // The secrets the user saved in Settings (0106), as they are when the CLI starts.
        if let Some(saved) = crate::mcp::delegation::saved_secrets_instructions(&saved) {
            secrets = format!("{secrets}\n\n{saved}");
        }
        Ok(Some(match project {
            Some(project) => format!("{secrets}\n\n{project}"),
            None => secrets,
        }))
    }

    async fn orchestrator_setup(&mut self, repo: Option<&Path>) -> Result<Setup, String> {
        let project = self.project.into();
        let autonomy = store(&self.daemon, move |db| {
            crate::methods::question::autonomy_of(db, project)
        })
        .await
        .map_err(|error| error.message)?;
        let worktrees = &self.daemon.agents.worktrees;
        let cwd = if let Some(repo) = repo {
            let branch = super::integration(&self.daemon, self.project)
                .await
                .map_err(|error| error.message)?
                .and_then(|row| row.integration_branch)
                .ok_or_else(|| "the orchestrator has no integration branch".to_owned())?;
            worktrees
                .refresh_orchestrator(repo, self.project, &branch)
                .await
                .map_err(|error| {
                    format!("could not prepare the orchestrator's worktree: {error}")
                })?
        } else {
            // One with no repo works in a folder of its own (0093).
            let path = worktrees.orchestrator_path(self.project);
            std::fs::create_dir_all(&path)
                .map_err(|error| format!("could not make the orchestrator's folder: {error}"))?;
            path
        };
        Ok(Setup {
            cwd,
            sandbox: None,
            temp: None,
            tools: Some(self.thread_tools()?),
            thread_tools: None,
            thread: false,
            instructions: Some(super::orchestrator::instructions(
                repo.map(|repo| repo.to_string_lossy()).as_deref(),
                autonomy,
                self.standing_instructions().await?.as_deref(),
            )),
        })
    }

    /// A thread's Parallax tools, bound to this run (0041): `plxd mcp` from plxd's own executable.
    fn thread_tools(&self) -> Result<ThreadTools, String> {
        Ok(ThreadTools {
            program: plxd_program()?,
            data_dir: self.daemon.data_dir.root().to_owned(),
            run: self.id,
        })
    }

    /// A new temp folder for the run's CLI (PLX-130), a resumed run's too, and its canonical
    /// path for the sandbox.
    fn run_temp(&self) -> Result<(RunTemp, PathBuf), ErrorObject> {
        let temp = run_temp::create(&self.daemon.data_dir).map_err(|error| {
            worker_unavailable(format!("could not make the run's temp folder: {error}"))
        })?;
        let path = sandbox_path(temp.path(), "the run's temp folder")?;
        Ok((temp, path))
    }

    /// For a thread in its repository's own checkout, the paths it starts in: `repo_path`'s.
    /// `None` for any other run, whose worktree [`Self::worker_paths`] finds.
    async fn checkout_paths(
        &self,
        repo_path: Option<&str>,
    ) -> Result<Option<(PathBuf, PathBuf)>, ErrorObject> {
        if !self.row.fields.checkout {
            return Ok(None);
        }
        let repo_path = repo_path.ok_or_else(|| super::no_worktree(self.id))?;
        super::checkout_paths(&self.daemon.agents, Path::new(repo_path))
            .await
            .map(Some)
    }

    /// Makes the run's worktree again, in git, its row, and here, when a cleanup sweep removed it
    /// (PLX-781, PLX-1524), so a message to a merged or inactive thread resumes it.
    async fn restore_worktree(&mut self) -> Result<(), String> {
        let Some(worktree) = &self.worktree else {
            return Ok(());
        };
        if Path::new(&worktree.path).is_dir() {
            return Ok(());
        }
        let (git_dir, base) = self
            .daemon
            .agents
            .worktrees
            .restore(
                Path::new(&worktree.repo_path),
                Path::new(&worktree.path),
                &worktree.branch,
            )
            .await
            .map_err(|error| format!("could not make the thread's worktree again: {error}"))?;
        let git_dir = git_dir.to_string_lossy().into_owned();
        let (id, stored_dir, stored_base) = (self.row.id, git_dir.clone(), base.clone());
        store(&self.daemon, move |db| {
            db.set_worktree_restored(id, &stored_dir, stored_base.as_deref())
                .map_err(|error| store_error(&error))
        })
        .await
        .map_err(|error| error.message)?;
        info!(run = %self.id, path = %worktree.path, "made a thread's removed worktree again");
        if let Some(worktree) = &mut self.worktree {
            worktree.git_dir = git_dir;
            if let Some(base) = base {
                worktree.base = base;
                worktree.base_dirty = false;
            }
        }
        Ok(())
    }

    async fn worker_paths(&self) -> Result<(PathBuf, PathBuf), ErrorObject> {
        let Some(worktree) = &self.worktree else {
            return Err(super::run_accepted(self.id));
        };
        let cwd = sandbox_path(Path::new(&worktree.path), "the run's worktree")?;
        let repo = Path::new(&worktree.repo_path);
        Ok((cwd, super::git_common_dir(&self.daemon.agents, repo).await?))
    }

    async fn failed_to_start(&mut self, message: String) {
        self.ended_before_start(AgentOutcome::Failed {
            failure: AgentFailureKind::SpawnFailed,
            message,
        })
        .await;
    }

    /// Ends a run whose CLI never started with `outcome`: failed, or cancelled, as when its
    /// blocking setup script failed or the user stopped it (PLX-650).
    pub(super) async fn ended_before_start(&mut self, outcome: AgentOutcome) {
        self.shared_slot = None;
        let message = if let AgentOutcome::Failed { message, .. } = &outcome {
            Some(message.clone())
        } else {
            None
        };
        if let Some(message) = &message {
            warn!(run = %self.id, %message, "an agent run's CLI could not start");
        } else {
            info!(run = %self.id, "an agent run was stopped before its CLI started");
        }
        let status = if message.is_some() {
            convert::FAILED
        } else {
            convert::CANCELLED
        };
        let finished = ParallaxEvent::AgentFinished {
            run_id: self.id,
            outcome,
        };
        status.clone_into(&mut self.row.state.status);
        self.row.state.error.clone_from(&message);
        self.row.state.resume_at = None;
        self.save_with(vec![finished]).await;
        if let Some(message) = message
            && self.is_child().await
        {
            let text = failed_text(&self.row.fields.prompt, &message);
            self.inbox(InboxKind::Failed, text).await;
        }
    }

    /// Fills in a `TurnStarted` what only the actor knows: a follow-up's text, which `send`
    /// recorded before its CLI could report the turn, so a transcript rebuilt from the log shows
    /// it (PLX-92), capped like every other text item, the ids of any message's images (PLX-191),
    /// the threads attached to it (PLX-372), and who sent it. Leaves any other item alone.
    /// Puts the turn's [`Event::TurnCursor`], and the session it is in, on its `TurnFinished`.
    fn fill_turn_finished(&mut self, item: &mut AgentOutputItem) {
        if let AgentOutputItem::TurnFinished {
            cursor, session_id, ..
        } = item
            && let Some(taken) = self.cursor.take()
        {
            *cursor = Some(taken);
            session_id.clone_from(&self.row.state.session_id);
        }
    }

    fn fill_turn_started(&mut self, item: &mut AgentOutputItem) {
        let AgentOutputItem::TurnStarted {
            turn_id,
            text,
            wake,
            hidden,
            from,
            images,
            threads,
            computers,
            remote_threads,
            models,
        } = item
        else {
            return;
        };
        *images = self.images.remove(turn_id).unwrap_or_default();
        let attachments = self.attached.remove(turn_id).unwrap_or_default();
        *threads = attachments.threads;
        *computers = attachments.computers;
        *remote_threads = attachments.remote_threads;
        *models = attachments.models;
        if let Some(turn_id) = turn_id {
            *hidden = self.hidden_turns.contains(turn_id);
            // An orchestrator's wake-up, a usage limit's resume, or a hidden message: plxd's own
            // turn.
            *wake = *hidden || self.wakes.was_sent(*turn_id) || self.resumes.was_sent(*turn_id);
            *from = self.senders.remove(turn_id);
            *text = self
                .turns
                .get(turn_id)
                .map(|sent| convert::truncate(sent, convert::MAX_TEXT_ITEM_BYTES));
        }
    }

    #[expect(clippy::too_many_lines, reason = "one arm per kind of event")]
    async fn on_event(&mut self, event: Option<Event>) {
        let Some(event) = event else {
            // An `EventStream` always ends with `Finished`, which clears `live` first.
            self.clear_live();
            return;
        };
        match &event {
            Event::SessionStarted { session_id, .. } => {
                if let Some(item) = output_item(&event) {
                    self.push(item).await;
                }
                self.row.state.session_id = Some(session_id.clone());
                self.save().await;
                self.began_session(session_id.clone()).await;
            }
            Event::AccountFallback {
                from_account,
                to_account,
                reason,
            } => {
                self.flush().await;
                self.append(ParallaxEvent::AgentAccountFallback {
                    run_id: self.id,
                    from_account: from_account.clone(),
                    to_account: to_account.clone(),
                    reason: convert::failure_kind(*reason),
                })
                .await;
                self.row.state.account_id.clone_from(to_account);
                // The first account's limits don't bind the account the run moved to.
                self.resumes.take_reset();
                self.save().await;
            }
            Event::RequestUsage(usage) => {
                self.push(AgentOutputItem::RequestUsage {
                    backend: self.row.fields.backend.clone(),
                    account_id: self.row.state.account_id.clone(),
                    usage: usage.clone(),
                })
                .await;
            }
            Event::Usage(_) | Event::RateLimit(_) => {
                if let Event::RateLimit(window) = &event {
                    self.resumes.saw(window);
                }
                self.record_usage(event.clone()).await;
                if let Some(item) = output_item(&event) {
                    self.push(item).await;
                }
            }
            Event::ApprovalRequested(request) => {
                let offers_always = !request.always_allow.is_empty();
                self.approvals
                    .add(request.approval_id, offers_always, &request.input);
                self.push(convert::approval_requested(request)).await;
                self.inbox_approval(&request.tool_name).await;
            }
            Event::ApprovalWithdrawn { approval_id } => {
                let withdrawn = ended(AgentApprovalDecision::Withdrawn, AgentApprovalBy::Agent);
                self.resolve_approval(*approval_id, withdrawn).await;
            }
            Event::Finished { outcome, .. } => {
                let outcome = outcome.clone();
                self.exited(event, &outcome).await;
            }
            Event::RemoteControl { state } => self.saw_remote(*state),
            Event::BackgroundTasks { tasks } => {
                let (run_id, tasks) = (self.id, tasks.clone());
                self.track_work(&event);
                self.append(ParallaxEvent::AgentBackground { run_id, tasks })
                    .await;
            }
            _ => {
                if matches!(event, Event::TurnStarted { .. }) {
                    self.wake_session().await;
                }
                if matches!(event, Event::ContextCompaction { done: true }) {
                    self.compacted = self.is_orchestrator();
                }
                self.track_work(&event);
                if self.track_turns(&event).await {
                    return;
                }
                let created = self.created_prs(&event);
                if let Event::TurnCursor { cursor, .. } = &event {
                    self.cursor = Some(cursor.clone());
                }
                if let Some(mut item) = output_item(&event) {
                    self.fill_turn_started(&mut item);
                    self.fill_turn_finished(&mut item);
                    self.keep_tool_images(&event, &mut item).await;
                    self.push(item).await;
                }
                for url in created {
                    self.link_pr(url).await;
                }
                if let Event::TurnFinished { result, failed, .. } = event {
                    self.index_text().await;
                    self.turn_ended(result, failed).await;
                }
            }
        }
    }

    /// Keeps what the run's Claude Remote Control session is doing, for `thread/remoteControl`
    /// (PLX-1140).
    fn saw_remote(&self, state: parallax_protocol::RemoteControlState) {
        if let Some(session_id) = &self.row.state.session_id {
            self.daemon.remote_control.saw(session_id, state);
        }
    }

    /// The CLI exited with `finished`: ends its turn as `outcome`, or, for an idle session whose
    /// last turn already settled, only notes it.
    async fn exited(&mut self, finished: Event, outcome: &Outcome) {
        // A message the idle session took since and dropped waits again.
        let settled = self
            .live
            .as_ref()
            .is_some_and(|live| live.settled.is_some());
        // A CLI killed from outside mid-turn, or idle while its background work ran, carries on
        // (PLX-805). One plxd released, cancelled, or stopped never does.
        let revive = killed_from_outside(outcome)
            && self.live.as_ref().is_some_and(|live| !live.released)
            && !self.stopping
            && !self.deleted
            && self.queued.is_empty()
            && (!settled || !self.open_work.is_empty());
        self.record_usage(finished).await;
        self.clear_live();
        // The CLI took its background tasks with it.
        if self.publish_background(Vec::new()) {
            let (run_id, tasks) = (self.id, Vec::new());
            self.append(ParallaxEvent::AgentBackground { run_id, tasks })
                .await;
        }
        // The CLI exited while they waited, so nothing can answer them now.
        self.withdraw_approvals().await;
        if settled {
            info!(run = %self.id, "an agent run's session ended");
            // A message it took as it ended, and lost, had shown it running. A held queue won't
            // start another turn either.
            if (self.queued.is_empty() || self.queue_held)
                && self.row.state.status == convert::RUNNING
            {
                convert::COMPLETED.clone_into(&mut self.row.state.status);
                self.save().await;
            }
        } else {
            self.index_text().await;
            self.finish(outcome).await;
        }
        // The loop's top resumes it ([`Self::revive`]), as `drain` would never end with a new
        // CLI live.
        if revive {
            self.resumes.saw_kill();
        }
    }

    /// A turn ended. Once none is in flight, a failed one releases the session, so its process
    /// ends and its `Finished` says why, as before 0060; otherwise the next waiting message goes
    /// to the session, or with none it settles.
    async fn turn_ended(&mut self, result: Option<String>, failed: bool) {
        if !failed {
            self.resumes.turn_completed();
        }
        if self.in_flight > 0 || self.live.as_ref().is_none_or(|live| live.settled.is_some()) {
            return;
        }
        if failed {
            self.release();
            return;
        }
        // The next turn waits its turn behind any already in line for a slot (0063).
        if self.daemon.agents.shared_slots.contended() {
            self.shared_slot = None;
        }
        // Boxed: delivering can start a process, whose start can drain this one's events.
        Box::pin(self.deliver()).await;
        if self.in_flight == 0 {
            self.settle(result).await;
        }
    }

    /// Keeps [`Self::open_work`]: a tool call until its result, and a background command or
    /// subagent while it runs (PLX-725), long after its call's result. An idle session whose last
    /// open work ends counts toward the host's cap from then.
    fn track_work(&mut self, event: &Event) {
        let was_open = !self.open_work.is_empty();
        match event {
            Event::ToolCall { call_id, .. } => {
                self.open_work.insert(call_id.clone());
            }
            Event::ToolResult { call_id, .. } => {
                self.open_work.remove(call_id);
            }
            Event::BackgroundTasks { tasks } => {
                self.open_work.retain(|work| !work.starts_with("task:"));
                self.open_work
                    .extend(tasks.iter().map(|task| format!("task:{}", task.task_id)));
                self.publish_background(tasks.clone());
            }
            _ => return,
        }
        let settled = self
            .live
            .as_ref()
            .is_some_and(|live| live.settled.is_some());
        if was_open && settled && self.open_work.is_empty() {
            self.count_idle();
        }
    }

    /// Counts the live CLI's turns in flight, and puts a message it took but drops as it exits
    /// back first in the queue, for the next CLI (PLX-370). Returns whether that happened, so the
    /// message isn't logged dropped.
    async fn track_turns(&mut self, event: &Event) -> bool {
        if matches!(
            event,
            Event::TurnFinished { .. } | Event::FollowUpDropped { .. }
        ) {
            self.in_flight = self.in_flight.saturating_sub(1);
        }
        match event {
            Event::TurnStarted {
                turn_id: Some(turn_id),
            } => {
                self.handed.retain(|queued| queued.turn_id != *turn_id);
                // A held interrupt put it back in the queue, but the CLI started it first.
                if let Some(at) = self.queued.iter().position(|q| q.turn_id == *turn_id) {
                    self.queued.remove(at);
                    self.save_queue().await;
                }
            }
            Event::FollowUpDropped { turn_id } => {
                if let Some(at) = self.handed.iter().position(|q| q.turn_id == *turn_id) {
                    let queued = self.handed.remove(at);
                    self.queued.push_front(queued);
                    self.save_queue().await;
                    return true;
                }
                // A held interrupt put it back in the queue already.
                return self.queued.iter().any(|q| q.turn_id == *turn_id);
            }
            _ => {}
        }
        false
    }

    /// Makes `tasks` the run's background tasks for its thread's snapshot (PLX-777). Returns
    /// whether it had any before.
    fn publish_background(&self, tasks: Vec<AgentBackgroundTask>) -> bool {
        let mut background = self
            .daemon
            .agents
            .background
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if tasks.is_empty() {
            background.remove(&self.id).is_some()
        } else {
            background.insert(self.id, tasks).is_some()
        }
    }

    fn clear_live(&mut self) {
        self.in_flight = 0;
        self.open_work.clear();
        self.handed.clear();
        if let Some(live) = self.live.take() {
            self.daemon.agents.idle.remove(self.id);
            // An idle session's turn was counted out when it settled.
            if live.settled.is_none() {
                self.daemon.agents.running.fetch_sub(1, Ordering::Relaxed);
            }
            // A worker's temp can hold a whole package store, so it goes off this task's thread.
            tokio::task::spawn_blocking(move || drop(live.temp));
        }
    }

    async fn record_usage(&self, event: Event) {
        let session = self.row.state.session_id.clone();
        if matches!(event, Event::Finished { .. }) && session.is_none() {
            return;
        }
        let (id, account) = (self.id, self.row.state.account_id.clone());
        let recorded = store(&self.daemon, move |db| {
            crate::usage::record_event(db, id, &account, session.as_deref().unwrap_or(""), &event)
                .map_err(|error| store_error(&error))
        })
        .await;
        if let Err(error) = recorded {
            warn!(run = %self.id, error = %error.message, "could not record an agent run's usage");
        }
    }

    /// Records how a CLI process ended. Unless plxd stopped it, commits a worker's changes first,
    /// through #166's hardened commit, and reports the commit. An orchestrator's child then writes
    /// its history (0044). Last it wakes the run's parent unless it was launched with `notify:
    /// false` (PLX-380).
    async fn finish(&mut self, outcome: &Outcome) {
        self.shared_slot = None;
        self.flush().await;
        // The next start records it interrupted, as after a crash, and continues it where 0060
        // says.
        if self.stopping && matches!(outcome, Outcome::Cancelled) {
            info!(run = %self.id, "plxd is stopping during an agent run's turn");
            return;
        }
        let (mut outcome, mut status, mut error) = convert::outcome(outcome);
        // An orchestrator's worktree and a thread's checkout are never committed.
        let committed = if self.is_orchestrator() || self.row.fields.checkout {
            Ok(None)
        } else {
            self.wait_for_status().await;
            self.commit(&commit_message(&self.last_message, self.id))
                .await
        };
        let diff = match committed {
            Ok(diff) => diff,
            Err(message) => {
                warn!(run = %self.id, %message, "could not commit an agent run's changes");
                if matches!(outcome, AgentOutcome::Completed { .. }) {
                    outcome = AgentOutcome::Failed {
                        failure: AgentFailureKind::CommitFailed,
                        message: message.clone(),
                    };
                }
                status = convert::FAILED;
                error = Some(message);
                None
            }
        };
        let events = vec![ParallaxEvent::AgentFinished {
            run_id: self.id,
            outcome: outcome.clone(),
        }];
        if let Some(diff) = diff {
            self.record_diff(diff);
        }
        status.clone_into(&mut self.row.state.status);
        self.row.state.error = error;
        self.after_limit(&outcome).await;
        info!(run = %self.id, status = %self.row.state.status, "an agent run's CLI finished");
        self.save_with(events).await;
        let Ok(run) = self.snapshot() else {
            return;
        };
        if self.is_child().await {
            if let Some((kind, text)) = ended_item(&run, &outcome) {
                self.inbox(kind, text).await;
            }
            crate::context::history::write(&self.daemon, self.project, &run, &outcome).await;
        }
        if let Some(parent) = self.row.fields.parent
            && self.row.fields.notify_parent
        {
            wake::child_ended(&self.daemon, parent, &run, &outcome, self.row.updated_at);
        }
        // A child sent back from landing goes back in its orchestrator's queue once a turn
        // completes (PLX-410).
        if self.worktree.is_some() && matches!(outcome, AgentOutcome::Completed { .. }) {
            crate::methods::land::turn_ended(&self.daemon, self.id);
        }
        // A child that ended may free a slot or an account for one waiting (0046).
        self.daemon.agents.placement.notify_one();
    }

    /// Before a new turn: the checkpoint it starts from is captured, once the last turn's is
    /// (0062). An orchestrator has none.
    async fn checkpoint_before_turn(&mut self) {
        if self.is_orchestrator() {
            return;
        }
        self.flush().await;
        crate::checkpoints::before_turn(&self.daemon, self.id).await;
    }

    /// Records the run's new commit and its diff in its state. The caller's save reports it in
    /// `agent.updated`.
    fn record_diff(&mut self, diff: DiffSummary) {
        self.row.state.commit_sha = Some(diff.commit);
        self.row.state.files_changed = Some(diff.files);
        self.row.state.insertions = Some(diff.insertions);
        self.row.state.deletions = Some(diff.deletions);
    }

    /// Commits whatever the run changed in its worktree, on its branch, with `message`, and
    /// measures the branch against the worktree's base. `None` when there was nothing new to
    /// commit and `HEAD` is still the base or the run's recorded commit.
    async fn commit(&self, message: &str) -> Result<Option<DiffSummary>, String> {
        let Some(worktree) = &self.worktree else {
            return Err("the run was accepted, and its worktree is gone".to_owned());
        };
        if worktree.git_dir.is_empty() {
            return Err(
                "the run's worktree has no recorded git folder, so plxd can't commit it safely"
                    .to_owned(),
            );
        }
        let worktrees = &self.daemon.agents.worktrees;
        let path = Path::new(&worktree.path);
        let git_dir = Path::new(&worktree.git_dir);
        let commit = worktrees
            .commit_all(path, git_dir, Path::new(&worktree.repo_path), message)
            .await
            .map_err(|error| error.to_string())?;
        // With nothing to commit, a `HEAD` an agent's own `git commit` moved is the run's new
        // commit, to review and accept.
        let sha = if let Some(commit) = commit {
            commit.sha
        } else {
            let head = worktrees
                .head(RunFolder::Worktree { path, git_dir })
                .await
                .map_err(|error| error.to_string())?;
            if head == worktree.base || self.row.state.commit_sha.as_ref() == Some(&head) {
                return Ok(None);
            }
            head
        };
        let stat = worktrees
            .diff_stat(path, git_dir, &worktree.base)
            .await
            .map_err(|error| error.to_string())?;
        Ok(Some(diff_summary(sha, stat)))
    }

    /// Adds `item` to the pending batch. A `TextDelta` right after one for the same message joins
    /// it, up to the text cap, so a streamed reply is one item per message per batch (PLX-449).
    /// The byte count still adds the whole item, which only flushes a merged batch a little early.
    async fn push(&mut self, item: AgentOutputItem) {
        self.batch.bytes += item_bytes(&item);
        match (&item, self.batch.items.last_mut()) {
            (
                AgentOutputItem::TextDelta { message_id, text },
                Some(AgentOutputItem::TextDelta {
                    message_id: last_id,
                    text: last,
                }),
            ) if last_id == message_id
                && last.len() + text.len() <= convert::MAX_TEXT_ITEM_BYTES =>
            {
                last.push_str(text);
            }
            _ => self.batch.items.push(item),
        }
        self.batch.since.get_or_insert_with(Instant::now);
        if self.batch.bytes >= MAX_BATCH_BYTES {
            self.flush().await;
        }
    }

    /// Sends the transcript items waiting to be sent, as one `agent.output` in a store job.
    async fn flush(&mut self) {
        if self.batch.items.is_empty() {
            self.batch = Batch::default();
            return;
        }
        // A batch that fails on its own is dropped (0052), so a store that keeps failing can't
        // grow it without bound.
        if let Err(error) = self.with_output(false, |_, _| Ok(())).await {
            warn!(run = %self.id, error = %error.message, "could not store a run's output; it was dropped");
        }
    }

    /// Runs `job` as one store job, after staging the transcript items waiting to be sent, so
    /// they, the rows `job` writes, and the events it stages commit together or not at all
    /// (0052). `job` gets the time to stage its events at. If the job fails, the items wait for
    /// the next write, so a failed row write doesn't lose the turn's output.
    async fn write<T: Send + 'static>(
        &mut self,
        job: impl FnOnce(&mut Tx, jiff::Timestamp) -> Result<T, ErrorObject> + Send + 'static,
    ) -> Result<T, ErrorObject> {
        self.with_output(true, job).await
    }

    /// [`Actor::write`], keeping the items for the next write on failure only when `keep`.
    async fn with_output<T: Send + 'static>(
        &mut self,
        keep: bool,
        job: impl FnOnce(&mut Tx, jiff::Timestamp) -> Result<T, ErrorObject> + Send + 'static,
    ) -> Result<T, ErrorObject> {
        let batch = std::mem::take(&mut self.batch);
        let kept = (keep && !batch.items.is_empty()).then(|| batch.items.clone());
        let items = batch.items;
        let (run_id, project, now) = (self.id, self.project, jiff::Timestamp::now());
        let written = store(&self.daemon, move |db| {
            if !items.is_empty() {
                db.stage(
                    now,
                    Some(project),
                    ParallaxEvent::AgentOutput {
                        run_id,
                        items,
                        compacted: None,
                    },
                );
            }
            job(db, now)
        })
        .await;
        if written.is_err()
            && let Some(items) = kept
        {
            self.batch = Batch {
                items,
                bytes: batch.bytes,
                since: batch.since,
            };
        }
        written
    }

    /// Stores `event` on the run's project, after any transcript items waiting to be sent.
    async fn append(&mut self, event: ParallaxEvent) {
        let project = self.project;
        let appended = self
            .write(move |db, now| {
                db.stage(now, Some(project), event);
                Ok(())
            })
            .await;
        if let Err(error) = appended {
            warn!(run = %self.id, error = %error.message, "could not store a run's event; it was dropped");
        }
    }

    /// Stores the run's state and reports it as `agent.updated`, in one job after any transcript
    /// items waiting to be sent.
    async fn save(&mut self) {
        self.save_with(Vec::new()).await;
    }

    /// [`Actor::save`], staging `events` before `agent.updated` in the same job, so an
    /// `agent.finished` commits with the state it reports: a crash can't
    /// leave the event without the row, and a restart then report the run interrupted after it.
    async fn save_with(&mut self, events: Vec<ParallaxEvent>) {
        let (id, state) = (self.row.id, self.row.state.clone());
        let (run_id, project) = (self.id, self.project);
        let saved = self
            .write(move |db, now| {
                let row = db
                    .update_run(id, &state)
                    .map_err(|error| store_error(&error))?;
                for event in events {
                    db.stage(now, Some(project), event);
                }
                let state = convert::run_state(&row);
                db.stage(
                    now,
                    Some(project),
                    ParallaxEvent::AgentUpdated { run_id, state },
                );
                Ok(row)
            })
            .await;
        match saved {
            Ok(row) => self.row = row,
            Err(error) => {
                warn!(run = %self.id, error = %error.message, "could not store an agent run's state");
            }
        }
    }
}

/// A fork's parent, as its first message continues it: see [`Actor::fork_source`].
struct ForkSource {
    backend: String,
    session_id: Option<String>,
}

/// How the user's answer ended a permission request: allowed, `always` included, or denied with
/// `message`.
fn user_resolution(
    allow: bool,
    always: bool,
    message: Option<String>,
    answers: Option<Vec<String>>,
) -> AgentApproveResult {
    AgentApproveResult {
        decision: if allow {
            AgentApprovalDecision::Allowed
        } else {
            AgentApprovalDecision::Denied
        },
        by: AgentApprovalBy::User,
        always: allow && always,
        message: if allow { None } else { message },
        answers: if allow { answers } else { None },
    }
}

/// A run's `commit` and how its branch differs from its worktree's base, as `stat` measured it.
fn diff_summary(commit: String, stat: DiffStat) -> DiffSummary {
    DiffSummary {
        commit,
        files: stat.files,
        insertions: stat.insertions,
        deletions: stat.deletions,
    }
}

fn not_resumable(run: RunId, why: &str) -> ErrorObject {
    ErrorObject::parallax(
        ErrorKind::RunNotResumable,
        format!("run {run} can't be resumed: {why}"),
    )
}

fn id_conflict(turn_id: TurnId) -> ErrorObject {
    ErrorObject::parallax(
        ErrorKind::IdConflict,
        format!("turn {turn_id} was already sent with a different text"),
    )
}

/// Whether a CLI ended `Crashed` by a signal: plxd stops its CLIs by cancelling them, which ends
/// them `Cancelled`, so a signal came from outside, as from a stray `pkill` (PLX-805).
fn killed_from_outside(outcome: &Outcome) -> bool {
    matches!(
        outcome,
        Outcome::Failed(Failure {
            failure: FailureKind::Crashed,
            exit: Some(exit),
            ..
        }) if exit.signal.is_some()
    )
}

/// The account a run's session belongs to, as routing takes it: a key account's id, or else a
/// backend's name for its subscription (0012).
pub(crate) fn session_account(account_id: &str) -> AccountChoice {
    match account_id.parse::<AccountId>() {
        Ok(id) => AccountChoice::Key { id },
        Err(_) => AccountChoice::Subscription {
            backend: account_id.to_owned(),
        },
    }
}

/// Every event run `run` logged, oldest first: what a handoff (0014) and a fork (0050) read.
/// Pages run inside one read transaction so a compact sweep cannot land between them (0052).
pub(crate) async fn logged_events(
    daemon: &Daemon,
    run: RunId,
) -> Result<Vec<HandoffEvent>, ErrorObject> {
    let log = Arc::clone(&daemon.log);
    tokio::task::spawn_blocking(move || {
        if let Some(events) = log.with_stored_read(|db| collect_run_events(db, run))? {
            return Ok(events);
        }
        let (page, _) = log.run_events(run, 0, usize::MAX, usize::MAX)?;
        Ok(page
            .iter()
            .map(|entry| HandoffEvent::from_entry(entry))
            .collect())
    })
    .await
    .map_err(ErrorObject::internal_error)?
    .map_err(|error| store_error(&error))
}

fn collect_run_events(
    db: &parallax_store::Store,
    run: RunId,
) -> Result<Vec<HandoffEvent>, parallax_store::StoreError> {
    let mut events = Vec::new();
    let mut after = 0;
    loop {
        let (page, more) = db.run_events(run.into(), after, 1000, 4 * 1024 * 1024)?;
        after = page.last().map_or(after, |entry| entry.seq);
        events.extend(page.iter().map(|stored| {
            let event = serde_json::from_str(&stored.payload).unwrap_or(ParallaxEvent::Unknown);
            let compacted_from = match &event {
                ParallaxEvent::AgentOutput {
                    compacted: Some(compacted),
                    ..
                } => Some(compacted.from),
                _ => None,
            };
            HandoffEvent {
                seq: stored.seq,
                event,
                compacted_from,
            }
        }));
        if !more || page.is_empty() {
            return Ok(events);
        }
    }
}

/// The message a new session on another backend gets in place of the user's `message`: that it
/// takes over from an agent on `from`, and what was said so far.
fn handoff_message(from: &str, conversation: &str, message: &str) -> String {
    format!(
        "This conversation began with another agent, on {from}, and the user has handed it to \
         you. Its work so far is in your working folder. Here is the conversation, oldest \
         first:\n\n<conversation>\n{conversation}\n</conversation>\n\nThe user's new message, \
         which is yours to answer:\n{message}",
        from = backend_name(from),
    )
}

/// The transcript's line where a new session took over the run from one on `from`.
fn handoff_notice(from: &str, to: &str) -> String {
    if from == to {
        "A new session picks up this conversation from what was said so far.".to_owned()
    } else {
        format!(
            "Moved from {} to {}: a new session picks up this conversation from what was said \
             so far.",
            backend_name(from),
            backend_name(to),
        )
    }
}

/// A backend's name for people.
pub(super) fn backend_name(backend: &str) -> &str {
    match backend {
        "claude" => "Claude Code",
        "codex" => "Codex",
        "cursor" => "Cursor",
        other => other,
    }
}

/// `when`, once it comes; never when there is none.
async fn at(when: Option<Instant>) {
    match when {
        Some(when) => sleep_until(when).await,
        None => std::future::pending().await,
    }
}

async fn next_event(live: &mut Option<Live>) -> Option<Event> {
    match live {
        Some(live) => live.events.next().await,
        None => std::future::pending().await,
    }
}

/// A run's place in line for a shared slot (0063).
type SlotWait = std::pin::Pin<Box<dyn Future<Output = OwnedSemaphorePermit> + Send + Sync>>;

/// The slot the run waited in line for, once it comes; never while it isn't in line.
async fn slot_came(wait: &mut Option<SlotWait>) -> OwnedSemaphorePermit {
    match wait {
        Some(wait) => wait.await,
        None => std::future::pending().await,
    }
}

/// The run's push or Open PR, or its git status, once it ends; never while there is none.
async fn task_done<T>(task: &mut Option<JoinHandle<T>>) -> Result<T, JoinError> {
    match task {
        Some(task) => task.await,
        None => std::future::pending().await,
    }
}

fn model_usage(total: SessionModelUsage) -> ModelUsage {
    ModelUsage {
        model: total.model,
        usage: Usage {
            input_tokens: total.input_tokens,
            output_tokens: total.output_tokens,
            cache_read_tokens: total.cache_read_tokens,
            cache_write_tokens: total.cache_write_tokens,
            cost_usd_micros: total.cost_usd_micros,
        },
    }
}

/// The merge commit's message, when accepting a run needs one: `Merge Parallax run: <the task's first
/// line>`, cut to 72 characters, then the run and its branch.
fn merge_message(prompt: &str, run: RunId, branch: &str) -> String {
    let subject = subject("Merge Parallax run: ", prompt);
    format!("{subject}\n\nAccepted in parallax: agent run {run}, branch {branch}.\n")
}

/// `prefix` and `message`'s first line that isn't blank, or `agent run` with none, cut to 72
/// characters: a commit's subject.
fn subject(prefix: &str, message: &str) -> String {
    let first = message
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("agent run");
    let subject = format!("{prefix}{}", first.trim());
    if subject.chars().count() > 72 {
        return subject.chars().take(69).collect::<String>() + "...";
    }
    subject
}

fn accept_error(error: &crate::worktree::AcceptError) -> ErrorObject {
    use crate::worktree::AcceptError;
    match error {
        AcceptError::Refused(message) => ErrorObject::parallax(ErrorKind::MergeRefused, message),
        AcceptError::Conflict { .. } => {
            ErrorObject::parallax(ErrorKind::MergeConflict, error.to_string())
        }
        AcceptError::Git(error) => {
            ErrorObject::parallax(ErrorKind::MergeRefused, error.to_string())
        }
    }
}

/// `parallax: <the message's first line>`, cut to 72 characters, then the run it belongs to.
fn commit_message(message: &str, run: RunId) -> String {
    let subject = subject("parallax: ", message);
    format!("{subject}\n\nCommitted by Parallax for agent run {run}.\n")
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Arc;
    use std::time::Duration;

    use parallax_protocol::{
        AgentBackgroundKind, AgentBackgroundTask, AgentOutcome, AgentOutputItem, AgentPermission,
        ParallaxEvent, RunId, ScopeId, TurnId,
    };
    use parallax_store::{Run as RunRow, RunFields, RunState, Worktree};
    use tokio::sync::{mpsc, oneshot};
    use tokio_util::sync::CancellationToken;

    use super::{Actor, Command, Live};

    use crate::agents::tests::{orchestrator_fields, run_fields};
    use crate::backend::{AnswerError, Event, EventSink, FollowUp, Run, SendError};
    use crate::server::Daemon;

    struct NoopRun;

    impl Run for NoopRun {
        fn id(&self) -> RunId {
            RunId::generate()
        }

        fn send(&self, _: FollowUp) -> Result<(), SendError> {
            Err(SendError::Unsupported)
        }

        fn cancel(&self) {}
    }

    /// A run row and worktree that never touch the store: enough for a `Command::Cancel`, which
    /// only signals `live.run` and replies with a snapshot.
    fn fake_row_and_worktree() -> (RunRow, Worktree) {
        let now = jiff::Timestamp::now();
        let id = uuid::Uuid::from(RunId::generate());
        let row = RunRow {
            backends: vec!["fake".to_owned()],
            id,
            fields: RunFields {
                prompt: "flood".to_owned(),
                ..run_fields(ScopeId::generate().into())
            },
            state: RunState {
                status: "running".to_owned(),
                account_id: "fake".to_owned(),
                ..RunState::default()
            },
            created_at: now,
            updated_at: now,
        };
        let worktree = Worktree {
            id,
            repo_path: "/tmp".to_owned(),
            path: "/tmp".to_owned(),
            branch: "parallax/run".to_owned(),
            base: "0".repeat(40),
            git_dir: String::new(),
            base_dirty: false,
            created_at: now,
        };
        (row, worktree)
    }

    /// #190 N6 / review item 5: `Actor::run`'s select order lets a queued `agent/cancel` through
    /// promptly even while the backend keeps producing output, instead of only once its stream
    /// goes quiet. Deterministic, on a `current_thread` runtime: the whole flood is buffered in
    /// the channel *before* the actor's loop ever runs, so the event branch of its `select!` is
    /// synchronously ready on every iteration without needing a producer task to keep pace with
    /// the consumer — nothing here depends on real concurrency or timing. `Command::Cancel` is
    /// likewise queued before the loop starts, so on its very first iteration both branches are
    /// ready and only the `select!`'s order decides which one runs. Under the old, event-first
    /// order this drains the whole flood — appending it as `agent.output` — before ever reaching
    /// the command; confirmed by temporarily restoring that order and observing this test fail on
    /// the `head()` assertion below, well past the timeout.
    #[tokio::test]
    async fn a_cancel_is_answered_promptly_while_output_floods_in() {
        const FLOOD: usize = 10_000;
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100_000, Duration::from_secs(90));
        let (row, worktree) = fake_row_and_worktree();
        let mut actor = Actor::new(Arc::clone(&daemon), row, Some(worktree), HashMap::new());

        let (mut sink, events) = EventSink::channel(FLOOD, Vec::new());
        for _ in 0..FLOOD {
            sink.emit(Event::Text {
                message_id: None,
                text: "x".repeat(16),
            })
            .await
            .expect("the channel holds the whole flood");
        }
        actor.live = Some(Live::new(
            Arc::new(NoopRun),
            events,
            Some(crate::backend::run_temp::create(&daemon.data_dir).unwrap()),
        ));

        let (commands, receiver) = mpsc::channel(4);
        let (reply, answer) = oneshot::channel();
        commands
            .send(Command::Cancel { from: None, reply })
            .await
            .expect("the actor's command channel is open");

        let run_task = tokio::spawn(actor.run(receiver, CancellationToken::new()));

        tokio::time::timeout(Duration::from_secs(5), answer)
            .await
            .expect("a cancel command was never answered while output flooded in")
            .expect("the actor answered")
            .expect("cancelling a live run always succeeds");

        // Nothing but the one `Cancel` command has been processed: no event, and so nothing
        // appended to the log. The old order would have drained (and appended) some or all of
        // the 10,000-item flood by now.
        assert_eq!(
            daemon.log.head(),
            0,
            "the cancel was answered only after events were appended, not before"
        );

        drop(sink);
        drop(commands);
        run_task.abort();
    }

    /// A [`Run`] that takes every follow-up and records them and its hold.
    #[derive(Default)]
    struct SessionRun {
        sent: std::sync::Mutex<Vec<TurnId>>,
        /// Each follow-up's new model and mode.
        switched:
            std::sync::Mutex<Vec<(Option<String>, Option<parallax_protocol::AgentPermission>)>>,
        held: std::sync::atomic::AtomicBool,
        /// Each mode `agent/setPermission` moved it to.
        modes: std::sync::Mutex<Vec<AgentPermission>>,
    }

    impl Run for SessionRun {
        fn id(&self) -> RunId {
            RunId::generate()
        }

        fn send(&self, message: FollowUp) -> Result<(), SendError> {
            self.sent.lock().unwrap().push(message.turn_id);
            self.switched
                .lock()
                .unwrap()
                .push((message.model, message.permission));
            Ok(())
        }

        fn cancel(&self) {}

        fn hold(&self, held: bool) {
            self.held.store(held, std::sync::atomic::Ordering::SeqCst);
        }

        fn set_permission(&self, permission: AgentPermission) -> Result<(), AnswerError> {
            self.modes.lock().unwrap().push(permission);
            Ok(())
        }
    }

    /// Gives `actor` a live [`SessionRun`] that holds its session, as a launch does, and returns
    /// it with the sink its events would come from.
    fn hold_session(actor: &mut Actor) -> (Arc<SessionRun>, EventSink) {
        let run = Arc::new(SessionRun::default());
        run.hold(true);
        let (sink, events) = EventSink::channel(4, Vec::new());
        actor.live = Some(Live::new(run.clone(), events, None));
        (run, sink)
    }

    /// A stored run's actor, with `queued` waiting behind a turn in progress.
    async fn waiting_actor(daemon: &Arc<Daemon>, queued: Vec<super::Queued>) -> Actor {
        let (row, worktree) = fake_row_and_worktree();
        let stored = row.clone();
        crate::agents::store(daemon, move |db| {
            db.create_run(stored.id, &stored.fields, &stored.state)
                .unwrap();
            Ok(())
        })
        .await
        .unwrap();
        let mut actor = Actor::new(Arc::clone(daemon), row, Some(worktree), HashMap::new());
        hold_session(&mut actor);
        actor.in_flight = 1;
        actor.queued = queued.into();
        actor
    }

    fn message(text: &str, hidden: bool) -> super::Queued {
        super::Queued {
            turn_id: TurnId::generate(),
            text: text.to_owned(),
            images: Vec::new(),
            attachments: super::Attachments::default(),
            options: super::RunOptions::default(),
            account: None,
            from: None,
            parallax: hidden,
            hidden,
        }
    }

    /// PLX-1247: clients can't see a hidden message, so reordering takes only the others, and it
    /// can't make a queue show as paused.
    #[tokio::test]
    async fn hidden_messages_stay_out_of_the_queue_clients_see() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let queued = vec![
            message("a", false),
            message("update", true),
            message("b", false),
        ];
        let [a, hidden, b] = [0, 1, 2].map(|at: usize| queued[at].turn_id);
        let mut actor = waiting_actor(&daemon, queued).await;

        let ids = |result: &parallax_protocol::QueueResult| -> Vec<TurnId> {
            result.messages.iter().map(|m| m.id).collect()
        };
        let reordered = actor
            .queue_op(super::QueueOp::Reorder { ids: vec![b, a] }, None)
            .await
            .unwrap();
        assert_eq!(ids(&reordered), [b, a]);
        let order: Vec<TurnId> = actor.queued.iter().map(|q| q.turn_id).collect();
        assert_eq!(order, [hidden, b, a]);
        actor
            .queue_op(
                super::QueueOp::Reorder {
                    ids: vec![hidden, b, a],
                },
                None,
            )
            .await
            .unwrap_err();

        actor.queue_held = true;
        actor
            .queue_op(super::QueueOp::Cancel { id: a }, None)
            .await
            .unwrap();
        let left = actor
            .queue_op(super::QueueOp::Cancel { id: b }, None)
            .await
            .unwrap();
        assert!(left.messages.is_empty());
        assert!(!left.held, "nothing is left to show as paused");
        assert!(actor.queue_held, "a Stop still parks the hidden message");
    }

    /// PLX-1247: a hold over only hidden messages ends with the next message a client can show,
    /// from the user, another thread, or plxd, so nothing waits behind a Resume that wasn't there.
    /// Another hidden message leaves it held.
    #[tokio::test]
    async fn a_visible_message_ends_a_hold_over_hidden_messages() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let from_thread = super::Queued {
            from: Some(RunId::generate()),
            ..message("from a thread", false)
        };
        let scheduled = super::Queued {
            parallax: true,
            ..message("a scheduled task", false)
        };
        for visible in [message("mine", false), from_thread, scheduled] {
            let mut actor = waiting_actor(&daemon, vec![message("update", true)]).await;
            actor.queue_held = true;

            let another = message("another update", true);
            actor.send(another, super::Delivery::Queue).await.unwrap();
            assert!(actor.queue_held);

            actor.send(visible, super::Delivery::Queue).await.unwrap();
            assert!(!actor.queue_held);
        }
    }

    /// PLX-1247: a settled session's CLI that took a message and exits leaves a parked queue, which
    /// starts no turn, so the run can't stay running with no CLI.
    #[tokio::test]
    async fn a_held_queue_doesnt_leave_a_settled_run_running() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let mut actor = waiting_actor(&daemon, vec![message("update", true)]).await;
        actor.queue_held = true;
        actor.live.as_mut().unwrap().settled = Some(tokio::time::Instant::now());
        let outcome = crate::backend::Outcome::Completed { result: None };
        let finished = Event::Finished {
            outcome: outcome.clone(),
            usage_totals: Vec::new(),
        };
        actor.exited(finished, &outcome).await;
        assert_eq!(actor.row.state.status, super::convert::COMPLETED);
    }

    /// PLX-1247: a daemon restart holds a queue only when a client can show its Resume.
    #[tokio::test]
    async fn a_restart_holds_no_queue_of_only_hidden_messages() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let actor = waiting_actor(&daemon, Vec::new()).await;
        let (id, run) = (actor.row.id, actor.id);
        for (visible, holds) in [(false, false), (true, true)] {
            let mut rows = vec![message("update", true).row(false)];
            if visible {
                rows.push(message("mine", false).row(false));
            }
            let held = crate::agents::store(&daemon, move |db| {
                db.set_queue(id, &rows).unwrap();
                crate::agents::hold_queue(db, run)
            })
            .await
            .unwrap();
            assert_eq!(held, holds);
        }
    }

    /// PLX-1247: a hidden message's turn says so, and counts as plxd's own.
    #[tokio::test]
    async fn a_hidden_messages_turn_is_a_hidden_wake() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let (row, worktree) = fake_row_and_worktree();
        let mut actor = Actor::new(Arc::clone(&daemon), row, Some(worktree), HashMap::new());
        let turn_id = TurnId::generate();
        actor.hidden_turns.insert(turn_id);
        let item = AgentOutputItem::TurnStarted {
            turn_id: Some(turn_id),
            text: None,
            wake: false,
            hidden: false,
            from: None,
            images: Vec::new(),
            threads: Vec::new(),
            computers: Vec::new(),
            remote_threads: Vec::new(),
            models: Vec::new(),
        };
        // An account fallback starts the same turn again, which stays hidden.
        for _ in 0..2 {
            let mut filled = item.clone();
            actor.fill_turn_started(&mut filled);
            let AgentOutputItem::TurnStarted { wake, hidden, .. } = filled else {
                unreachable!();
            };
            assert!(wake && hidden);
        }
    }

    /// PLX-1247: a cancel drops the user's messages, and keeps a hidden one held, waiting or
    /// handed to the CLI, with no notice of a message the user never saw.
    #[tokio::test]
    async fn a_cancel_keeps_hidden_messages_held() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let queued = vec![message("mine", false), message("update", true)];
        let (mine, waiting) = (queued[0].turn_id, queued[1].turn_id);
        let mut actor = waiting_actor(&daemon, queued).await;
        let handed = message("handed update", true);
        let handed_id = handed.turn_id;
        actor.handed.push(handed);
        actor.handed.push(message("handed, mine", false));
        for queued in actor.queued.iter().chain(&actor.handed) {
            if queued.hidden {
                actor.hidden_turns.insert(queued.turn_id);
            }
        }

        actor.cancel(None).await;

        let order: Vec<TurnId> = actor.queued.iter().map(|q| q.turn_id).collect();
        assert_eq!(order, [handed_id, waiting]);
        assert!(actor.queue_held);
        actor.flush().await;
        assert_eq!(logged_drops(&daemon, actor.id).await, [mine]);
    }

    /// A stored run's actor that was sent `messages` during a turn.
    async fn sent_mid_turn(daemon: &Arc<Daemon>, messages: &[super::Queued]) -> Actor {
        let mut actor = waiting_actor(daemon, Vec::new()).await;
        for message in messages {
            // Boxed: with the actor held beside it, its future could pass clippy's limit.
            Box::pin(actor.on_send(message.clone(), super::Delivery::Queue))
                .await
                .unwrap();
        }
        actor
    }

    /// Hands what waits for `actor` to a new session, each turn ending before the next starts, and
    /// returns the turns.
    async fn run_queue(actor: &mut Actor) -> Vec<TurnId> {
        let (run, _sink) = hold_session(actor);
        for _ in 0..actor.queued.len() {
            actor.in_flight = 0;
            actor.deliver().await;
        }
        assert!(actor.queued.is_empty());
        run.sent.lock().unwrap().clone()
    }

    /// The messages a restarted plxd would take up for `actor`'s run.
    async fn stored_queue(daemon: &Arc<Daemon>, actor: &Actor) -> Vec<super::Queued> {
        let id = actor.row.id;
        let rows = crate::agents::store(daemon, move |db| Ok(db.queue(id).unwrap()))
            .await
            .unwrap();
        rows.into_iter()
            .map(|row| super::Queued::from_row(row).unwrap().0)
            .collect()
    }

    /// PLX-1845: hidden messages sent during a turn run as one turn after it, where the same
    /// messages run as one turn each when clients show them. That turn holds every text, oldest
    /// first, and stays hidden when an account fallback starts it again.
    #[tokio::test]
    async fn hidden_messages_that_wait_together_run_as_one_turn() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let messages = |hidden| ["one", "two", "three"].map(|text| message(text, hidden));

        let mut actor = sent_mid_turn(&daemon, &messages(false)).await;
        assert_eq!(run_queue(&mut actor).await.len(), 3);

        let mut actor = sent_mid_turn(&daemon, &messages(true)).await;
        let turns = run_queue(&mut actor).await;
        assert_eq!(turns.len(), 1);
        assert!(stored_queue(&daemon, &actor).await.is_empty());
        for _ in 0..2 {
            let started = Event::TurnStarted {
                turn_id: Some(turns[0]),
            };
            let mut item = super::output_item(&started).unwrap();
            actor.fill_turn_started(&mut item);
            let AgentOutputItem::TurnStarted {
                text, wake, hidden, ..
            } = item
            else {
                unreachable!();
            };
            assert!(wake && hidden);
            assert_eq!(text.unwrap(), "one\n\n---\n\ntwo\n\n---\n\nthree");
        }
    }

    /// PLX-1845: a visible message keeps the hidden ones on either side of it apart, and a hidden
    /// one with more than a text, or too long for the log beside another, goes alone.
    #[tokio::test]
    async fn only_hidden_messages_with_nothing_else_join() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let messages = [
            message("one", true),
            message("mine", false),
            message("two", true),
        ];
        let mut actor = sent_mid_turn(&daemon, &messages).await;
        let ids = messages.map(|message| message.turn_id);
        assert_eq!(run_queue(&mut actor).await, ids);

        let with_image = super::Queued {
            images: vec![parallax_protocol::PromptImage {
                media_type: parallax_protocol::ImageMediaType::Png,
                data: String::new(),
            }],
            ..message("two", true)
        };
        let with_thread = super::Queued {
            attachments: super::Attachments {
                threads: vec![RunId::generate()],
                ..super::Attachments::default()
            },
            ..message("two", true)
        };
        let with_options = super::Queued {
            options: super::RunOptions {
                fast: Some(true),
                ..super::RunOptions::default()
            },
            ..message("two", true)
        };
        let with_account = super::Queued {
            account: Some(super::session_account("other")),
            ..message("two", true)
        };
        let long = message(&"x".repeat(super::convert::MAX_TEXT_ITEM_BYTES), true);
        for second in [with_image, with_thread, with_options, with_account, long] {
            let first = message("one", true);
            actor.queued = [first.clone(), second].into();
            let (next, count) = actor.join_hidden(first.clone());
            assert_eq!((next.turn_id, count), (first.turn_id, 1));
        }
    }

    /// PLX-1845: each joined message counts as sent, in memory and for a restart, so a replay of
    /// one does nothing and its id with another text is refused. The turn that ran is the run's
    /// latest, which a fork looks for in the log.
    #[tokio::test]
    async fn a_joined_message_is_sent_only_once() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let messages = [message("one", true), message("two", true)];
        let mut actor = sent_mid_turn(&daemon, &messages).await;
        let turns = run_queue(&mut actor).await;

        let id = actor.row.id;
        let (stored, latest) = crate::agents::store(&daemon, move |db| {
            Ok((db.run_turns(id).unwrap(), db.latest_turn(id).unwrap()))
        })
        .await
        .unwrap();
        assert_eq!(latest, Some(uuid::Uuid::from(turns[0])));
        // During a turn, so one not known as sent would wait.
        actor.in_flight = 1;
        for sent in messages {
            assert!(stored.contains(&(sent.turn_id.into(), sent.text.clone())));
            let another = super::Queued {
                text: "three".to_owned(),
                ..sent.clone()
            };
            actor.on_send(sent, super::Delivery::Queue).await.unwrap();
            actor
                .on_send(another, super::Delivery::Queue)
                .await
                .unwrap_err();
            assert!(actor.queued.is_empty());
        }
    }

    /// PLX-1845: hidden messages whose CLI refuses their turn wait as they were. When it takes the
    /// turn and drops it, after a cancel or not, they wait hidden with every text, a restart
    /// included, clients see no dropped message, and they go as one turn again.
    #[tokio::test]
    async fn a_joined_turn_that_never_starts_keeps_its_messages() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        for cancelled in [false, true] {
            let messages = [message("one", true), message("two", true)];
            let mut actor = sent_mid_turn(&daemon, &messages).await;
            let (_sink, events) = EventSink::channel(4, Vec::new());
            actor.live = Some(Live::new(Arc::new(NoopRun), events, None));
            actor.in_flight = 0;
            actor.deliver().await;
            let waiting: Vec<TurnId> = actor.queued.iter().map(|q| q.turn_id).collect();
            assert_eq!(waiting, messages.map(|message| message.turn_id));

            let turn_id = run_queue(&mut actor).await[0];
            if cancelled {
                actor.cancel(None).await;
                assert!(actor.queue_held);
            }
            actor
                .on_event(Some(Event::FollowUpDropped { turn_id }))
                .await;
            let stored: Vec<_> = stored_queue(&daemon, &actor)
                .await
                .into_iter()
                .map(|queued| (queued.text, queued.hidden, queued.parallax))
                .collect();
            assert_eq!(stored, [("one\n\n---\n\ntwo".to_owned(), true, true)]);
            actor.flush().await;
            assert!(logged_drops(&daemon, actor.id).await.is_empty());

            actor.queue_held = false;
            let again = run_queue(&mut actor).await;
            assert_eq!(again.len(), 1);
            assert_eq!(actor.turns[&again[0]], "one\n\n---\n\ntwo");
        }
    }

    /// PLX-1845: a CLI that can't start costs one joined message a try, with its warning, as when
    /// each was a turn of its own, not all of them at once.
    #[tokio::test]
    async fn a_failed_start_drops_one_joined_message_a_try() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let messages = [message("one", true), message("two", true)];
        let mut actor = sent_mid_turn(&daemon, &messages).await;
        // No CLI runs, and this plxd has no backend to start one on.
        actor.live = None;

        actor.deliver().await;

        assert!(actor.queued.is_empty());
        let warnings = logged_kinds(&daemon, actor.id)
            .iter()
            .filter(|kind| *kind == "agent.output")
            .count();
        assert_eq!(warnings, 2);
    }

    /// The turns run `id`'s log says were dropped.
    async fn logged_drops(daemon: &Arc<Daemon>, id: RunId) -> Vec<TurnId> {
        let (page, _) = crate::agents::store(daemon, move |db| {
            db.run_events(id.into(), 0, 1000, 4 * 1024 * 1024)
                .map_err(|error| crate::store::store_error(&error))
        })
        .await
        .unwrap();
        page.iter()
            .filter_map(|stored| match serde_json::from_str(&stored.payload).ok()? {
                ParallaxEvent::AgentOutput { items, .. } => Some(items),
                _ => None,
            })
            .flatten()
            .filter_map(|item| match item {
                AgentOutputItem::FollowUpDropped { turn_id, .. } => Some(turn_id),
                _ => None,
            })
            .collect()
    }

    /// `agent/setPermission`: a live run that can switch takes the mode at once, and the run
    /// stores it and reports it in `agent.updated`. One that can't is refused and keeps its mode,
    /// so the app sends it with the next message instead.
    #[tokio::test]
    async fn a_live_permission_change_reaches_the_cli_and_is_stored() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let (row, worktree) = fake_row_and_worktree();
        // A thread's: in no orchestrator, so no orchestrator's mode wins.
        let stored = row.clone();
        crate::agents::store(&daemon, move |db| {
            db.create_run(stored.id, &stored.fields, &stored.state)
                .unwrap();
            Ok(())
        })
        .await
        .unwrap();
        let launcher = crate::backend::process::Launcher::new(
            crate::paths::DataDir::new(dir.path().join("cli")).unwrap(),
            crate::backend::process::Environment::empty(),
        );
        daemon
            .agents
            .backends
            .set(Arc::new(crate::backend::fake::FakeBackend::new(
                launcher,
                crate::backend::fake::Script::default(),
            )));
        let mut actor = Actor::new(Arc::clone(&daemon), row, Some(worktree), HashMap::new());

        let (_sink, events) = EventSink::channel(4, Vec::new());
        actor.live = Some(Live::new(Arc::new(NoopRun), events, None));
        assert!(actor.set_permission(AgentPermission::Bypass).await.is_err());
        assert_eq!(actor.row.fields.permission, None);

        let (run, _sink) = hold_session(&mut actor);
        let answer = actor.set_permission(AgentPermission::Bypass).await.unwrap();
        assert_eq!(*run.modes.lock().unwrap(), [AgentPermission::Bypass]);
        assert_eq!(answer.permission, Some(AgentPermission::Bypass));
        let id = actor.row.id;
        let permission = crate::agents::store(&daemon, move |db| {
            Ok(db.get_run(id).unwrap().unwrap().fields.permission)
        })
        .await
        .unwrap();
        assert_eq!(permission.as_deref(), Some("bypass"));
        assert_eq!(logged_kinds(&daemon, actor.id), ["agent.updated"]);
    }

    /// PLX-725: a background command keeps its idle session up and out of the host's cap after
    /// its tool call's result, until its `task_notification`; then the session is released.
    #[tokio::test]
    async fn a_background_command_keeps_its_idle_session_until_it_ends() {
        use crate::backend::ToolStatus;
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100_000, Duration::from_secs(90));
        let (mut row, worktree) = fake_row_and_worktree();
        // Nothing to commit.
        row.fields.checkout = true;
        let mut actor = Actor::new(Arc::clone(&daemon), row, Some(worktree), HashMap::new());
        let (run, _sink) = hold_session(&mut actor);
        actor.in_flight = 1;
        let tasks = |running: &[&str]| Event::BackgroundTasks {
            tasks: running
                .iter()
                .map(|&id| AgentBackgroundTask {
                    task_id: id.to_owned(),
                    kind: AgentBackgroundKind::Command,
                    description: "npm run dev".to_owned(),
                    call_id: None,
                })
                .collect(),
        };
        let counted = |actor: &Actor| daemon.agents.idle.0.lock().unwrap().contains(&actor.id);
        let held = || run.held.load(std::sync::atomic::Ordering::SeqCst);

        let started = [
            Event::ToolCall {
                call_id: "call-1".to_owned(),
                name: "Bash".to_owned(),
                input: serde_json::json!({ "command": "npm run dev", "run_in_background": true }),
            },
            tasks(&["task-1"]),
            Event::ToolResult {
                call_id: "call-1".to_owned(),
                status: ToolStatus::Ok,
                output: Some("Command running in background".to_owned()),
                images: Vec::new(),
            },
            Event::TurnFinished {
                turn_id: None,
                result: Some("Started it.".to_owned()),
                failed: false,
            },
        ];
        for event in started {
            actor.on_event(Some(event)).await;
        }
        assert!(!actor.busy(), "settled");
        assert!(!counted(&actor), "the cap can't release it");
        let id = actor.id;
        let snapshot = || crate::agents::background(&daemon, id);
        assert_eq!(
            snapshot().len(),
            1,
            "a thread's snapshot shows it (PLX-777)"
        );
        actor.release_idle();
        assert!(held(), "its window passing defers the release");

        actor.on_event(Some(tasks(&[]))).await;
        assert!(snapshot().is_empty());
        assert!(counted(&actor), "counted toward the cap once it ended");
        actor.release_idle();
        assert!(!held(), "released once its window passes");
    }

    /// PLX-1898: a git status being read keeps its actor, since a fresh one wouldn't know to wait
    /// for it, and a stopping plxd drops it.
    #[tokio::test]
    async fn a_status_being_read_keeps_its_actor_but_not_a_stopping_plxd() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let (row, worktree) = fake_row_and_worktree();
        let mut actor = Actor::new(Arc::clone(&daemon), row, Some(worktree), HashMap::new());
        assert!(actor.idle());
        actor.status_read = Some(daemon.agents.background(std::future::pending()));
        assert!(!actor.idle());

        // Less than the 15 s a stop waits for runs.
        tokio::time::timeout(Duration::from_secs(10), daemon.agents.shutdown())
            .await
            .expect("the stop waited for the status");
        actor.wait_for_status().await;
        assert!(actor.idle());
    }

    /// The kinds of `run`'s logged events, in order.
    fn logged_kinds(daemon: &Daemon, run: RunId) -> Vec<String> {
        let (logged, _) = daemon.log.run_events(run, 0, 100, usize::MAX).unwrap();
        logged.iter().map(|entry| entry.kind().to_owned()).collect()
    }

    /// A row write that fails keeps the turn's pending output for the next write, rather than
    /// dropping it with the rolled-back job (0052).
    #[tokio::test]
    async fn a_failed_save_keeps_the_pending_output_for_the_next_write() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        // Not in the store, so saving it fails.
        let (row, worktree) = fake_row_and_worktree();
        let mut actor = Actor::new(Arc::clone(&daemon), row, Some(worktree), HashMap::new());
        let text = AgentOutputItem::Text {
            message_id: None,
            text: "Reading the code.".to_owned(),
        };
        actor.push(text.clone()).await;

        actor.save().await;
        assert!(logged_kinds(&daemon, actor.id).is_empty());
        actor.flush().await;

        let (logged, _) = daemon.log.run_events(actor.id, 0, 100, usize::MAX).unwrap();
        let events: Vec<_> = logged
            .iter()
            .map(|entry| entry.event().into_owned())
            .collect();
        assert_eq!(
            events,
            [ParallaxEvent::AgentOutput {
                run_id: actor.id,
                items: vec![text],
                compacted: None,
            }]
        );
    }

    /// `agent.finished` commits with the state it reports, in `save`'s job: a save that fails
    /// publishes neither it nor `agent.updated`, and one that commits publishes it before
    /// `agent.updated`, so a restart can't find the run running after its finish.
    #[tokio::test]
    async fn a_finish_commits_with_the_runs_state_or_not_at_all() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let (row, worktree) = fake_row_and_worktree();
        let finished = ParallaxEvent::AgentFinished {
            run_id: RunId::try_from(row.id).unwrap(),
            outcome: AgentOutcome::Interrupted,
        };
        let mut actor = Actor::new(
            Arc::clone(&daemon),
            row.clone(),
            Some(worktree),
            HashMap::new(),
        );
        actor.row.state.status = "interrupted".to_owned();
        actor.save_with(vec![finished.clone()]).await;
        assert!(
            logged_kinds(&daemon, actor.id).is_empty(),
            "no finish without its row"
        );

        crate::agents::store(&daemon, move |db| {
            db.create_orchestrator(row.fields.project_id, &orchestrator_fields())
                .unwrap();
            db.create_run(row.id, &row.fields, &row.state).unwrap();
            Ok(())
        })
        .await
        .unwrap();
        actor.save_with(vec![finished]).await;
        assert_eq!(
            logged_kinds(&daemon, actor.id),
            ["agent.finished", "agent.updated"]
        );
        let id = actor.row.id;
        let status = crate::agents::store(&daemon, move |db| {
            Ok(db.get_run(id).unwrap().unwrap().state.status)
        })
        .await
        .unwrap();
        assert_eq!(status, "interrupted");
    }
}
