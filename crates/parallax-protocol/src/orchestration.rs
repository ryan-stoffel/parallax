//! The orchestrator's thread graph and subscriptions (0059 phase 2, PLX-644), behind the
//! `orchestration` capability.
//!
//! - `orchestration/dispatch` runs one [`OrchestrationCommand`] on a thread: a message with its
//!   dispatch mode, a change to the queued runs, or an interrupt. It is idempotent on the
//!   request's `commandId`.
//! - `orchestration/subscribeShell` answers with a [`ShellSnapshot`] at its `seq`, then sends
//!   what a sidebar shows: host events and every scope's events with each `agent.output` cut
//!   down to its permission requests, as `events/subscribe`'s `shell` filter does (PLX-454).
//! - `orchestration/subscribeThread` answers with a [`ThreadSnapshot`] at its `seq`, then sends
//!   that thread's events, as `events/subscribe`'s `run` filter does.
//! - With `afterSeq`, either one replays the events after it instead, when there are at most
//!   [`MAX_REPLAY_EVENTS`] of them and [`MAX_REPLAY_BYTES`] of JSON still in plxd's window, and
//!   answers with a fresh snapshot otherwise (T3 Code's `decideThreadResume`).
//! - `orchestration/threadHistory` pages a thread's older events, and
//!   `orchestration/callDetails` reads what an outline page left out of one tool call.
//!
//! Events arrive as `events/event` notifications, a subscription that falls behind ends with
//! `events/resync`, and `events/unsubscribe` ends one, as for `events/subscribe`.

use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    AccountChoice, AgentBackgroundTask, AgentEffort, AgentPermission, AgentRun, LoggedEvent,
    Orchestrator, PromptImage, Repo, RunId, SubscriptionId, Thread, ThreadGroup, TurnId,
};

/// The most events a resume replays before it sends a snapshot instead.
pub const MAX_REPLAY_EVENTS: usize = 128;

/// The most event JSON, in bytes, a resume replays before it sends a snapshot instead.
pub const MAX_REPLAY_BYTES: usize = 1024 * 1024;

/// Where a run is.
///
/// A newer plxd may send a status this version does not know; treat it as unknown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ThreadRunStatus {
    /// Waiting in the thread's queue for the turn before it to end.
    Queued,
    /// Its turn failed on one account and starts again on another.
    Starting,
    /// Its turn is under way.
    Running,
    /// Its turn waits for the answer to a permission request.
    Waiting,
    /// Its turn finished.
    Completed,
    /// plxd stopped while it ran.
    Interrupted,
    /// Its turn failed.
    Failed,
    /// It was stopped, or never sent.
    Cancelled,
    /// A revert to an earlier turn undid it (0062): its turn left the provider's conversation.
    RolledBack,
    /// A status this version does not know yet.
    #[serde(other)]
    #[ts(skip)]
    Unknown,
}

/// One run of a thread (T3 Code's Run): a message the user, plxd, or another thread sent, and the
/// turn it became. A thread's first run is its prompt's.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadRun {
    /// The message's turn id, or one plxd made for a turn that had none.
    pub id: TurnId,
    /// Where it is.
    pub status: ThreadRunStatus,
    /// Its place among the thread's runs that started, from 1. Absent while queued.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ordinal: Option<u32>,
    /// Its place in the queue, from 0, while queued.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub position: Option<u32>,
    /// Its current attempt, from 1. A turn retried on another account after a usage limit or a
    /// sign-out has another. Absent while queued.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub attempt: Option<u32>,
    /// The message. Absent for a first run, whose text is the thread's prompt, and a turn
    /// plxd's log didn't record the text of.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text: Option<String>,
    /// How many images went with it.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub images: u32,
    /// The threads attached to it as context.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub threads: Vec<RunId>,
    /// The thread that sent it with its Parallax tools, not the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub from: Option<RunId>,
    /// True for a turn plxd sent itself: a wake-up or a resume after a usage limit.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub wake: bool,
    /// True for a queued run held after a Stop: it waits for `queue.resume`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub queue_held: bool,
    /// When its turn started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub started_at: Option<Timestamp>,
    /// When it ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub completed_at: Option<Timestamp>,
    /// The worktree as its turn left it (0062), once plxd has captured it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub checkpoint: Option<TurnCheckpoint>,
    /// Where the vendor's session stood when its turn ended: its `turnFinished` item's `cursor`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cursor: Option<String>,
    /// The vendor session `cursor` is in, as its `turnFinished` item has it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub session_id: Option<String>,
}

/// A turn's checkpoint (0062): a git ref, `refs/parallax/checkpoints/<thread>/<ordinal>`, holding
/// the thread's folder as the turn left it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TurnCheckpoint {
    /// Whether its ref holds the folder.
    pub status: CheckpointStatus,
    /// The files the turn changed, with their line counts, by path. Empty unless `ready`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<CheckpointFile>,
}

/// Where a checkpoint is (T3 Code's).
///
/// A newer plxd may send a status this version does not know; treat it as unknown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum CheckpointStatus {
    /// Its ref holds the folder: its diff can be read and the thread reverted to it.
    Ready,
    /// The folder isn't a git repository, so there is nothing to capture.
    Missing,
    /// Capturing it failed.
    Error,
    /// A revert to an earlier turn deleted its ref.
    Stale,
    /// A status this version does not know yet.
    #[serde(other)]
    #[ts(skip)]
    Unknown,
}

/// One file a turn changed, as `git diff --numstat` counts it. A binary file has no lines.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointFile {
    /// Its path, from the folder's root.
    pub path: String,
    /// Lines added.
    pub additions: u32,
    /// Lines removed.
    pub deletions: u32,
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde passes a reference"
)]
fn is_zero(n: &u32) -> bool {
    *n == 0
}

/// A run's dispatch mode (T3 Code's).
///
/// A newer peer may send a mode this version does not know; plxd refuses it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum DispatchMode {
    /// Starts now, or waits in the queue behind the turn under way. `thread/start` prepares a
    /// thread's workspace before its first message, so this is `start_immediately`.
    DeferStart,
    /// Goes into run `targetRunId`'s turn under way, or with none, the thread's newest. A
    /// backend that takes no messages while it runs is stopped and resumed with it. Once that
    /// turn has ended, it starts as its own.
    SteerActive {
        /// The run under way. Absent means the thread's newest.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        target_run_id: Option<TurnId>,
    },
    /// Stops run `targetRunId`'s turn, or with none the thread's newest, and resumes the thread
    /// with it, whatever the backend.
    RestartActive {
        /// The run under way. Absent means the thread's newest.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        target_run_id: Option<TurnId>,
    },
    /// Waits in the queue behind the turn under way, or starts now if there is none.
    QueueAfterActive,
    /// Starts now, or waits in the queue behind the turn under way.
    StartImmediately,
    /// A mode this version does not know yet.
    #[serde(other)]
    #[ts(skip)]
    Unknown,
}

/// A command for `orchestration/dispatch` (0059), by `type`.
///
/// A newer peer may send a type this version does not know; plxd refuses it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all_fields = "camelCase")]
pub enum OrchestrationCommand {
    /// Sends a message to a thread as a new run, as `dispatchMode` says. The message's options
    /// change the thread's model, effort, access, or account from then on, as `agent/send`'s do.
    #[serde(rename = "message.dispatch")]
    MessageDispatch {
        /// The thread.
        thread_id: RunId,
        /// The new run's id, which is the message's turn id. Reuse it to retry.
        message_id: TurnId,
        /// The message.
        text: String,
        /// Images sent with it, as `agent/send`'s.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        images: Vec<PromptImage>,
        /// Threads attached to it as context, as `agent/send`'s.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        threads: Vec<RunId>,
        /// A new model, as `agent/send`'s.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        model: Option<String>,
        /// A new effort, as `agent/send`'s.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        effort: Option<AgentEffort>,
        /// A new access, as `agent/send`'s.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        permission: Option<AgentPermission>,
        /// A new context window, as `agent/send`'s.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        context_window: Option<u32>,
        /// Fast mode on or off, as `agent/send`'s.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        fast: Option<bool>,
        /// A new account, as `agent/send`'s.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        account: Option<AccountChoice>,
        /// How it starts.
        dispatch_mode: DispatchMode,
    },
    /// Puts the thread's queued runs in a new order, listing each once.
    #[serde(rename = "queued-run.reorder")]
    QueuedRunReorder {
        /// The thread.
        thread_id: RunId,
        /// Its queued runs, first to be sent first.
        run_ids: Vec<TurnId>,
    },
    /// Replaces a queued run's text.
    #[serde(rename = "queued-run.edit")]
    QueuedRunEdit {
        /// The thread.
        thread_id: RunId,
        /// The queued run.
        run_id: TurnId,
        /// Its new text.
        text: String,
    },
    /// Drops a queued run, which is never sent.
    #[serde(rename = "queued-run.cancel")]
    QueuedRunCancel {
        /// The thread.
        thread_id: RunId,
        /// The queued run.
        run_id: TurnId,
    },
    /// Sends a queued run into the turn under way, as `steer_active` does.
    #[serde(rename = "queued-message.promote-to-steer")]
    QueuedMessagePromoteToSteer {
        /// The thread.
        thread_id: RunId,
        /// The queued run.
        run_id: TurnId,
    },
    /// Lets a queue held after a Stop go on: its next run starts once no turn is under way.
    #[serde(rename = "queue.resume")]
    QueueResume {
        /// The thread.
        thread_id: RunId,
    },
    /// Stops the thread's turn under way (Stop). With `holdQueue`, its queued runs wait for
    /// `queue.resume`, and the threads it started stop too. An orchestrator stops only
    /// its own turn, with its queue going on, so its children keep working.
    #[serde(rename = "run.interrupt")]
    RunInterrupt {
        /// The thread.
        thread_id: RunId,
        /// Whether its queue waits for `queue.resume`.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        hold_queue: bool,
    },
    /// Reverts the thread to the checkpoint after run `ordinal`, or to its start with 0 (T3
    /// Code's `checkpoint.rollback`, 0062): the provider drops the turns after it from its
    /// conversation, so the next message continues from there, and with `restoreFiles` the
    /// thread's worktree goes back to the checkpoint. Refused, with nothing changed, while a turn
    /// runs, for a checkpoint that isn't `ready`, for a provider that can't rewind, and with
    /// `restoreFiles`, for a folder that isn't the thread's own worktree.
    #[serde(rename = "checkpoint.rollback")]
    CheckpointRollback {
        /// The thread.
        thread_id: RunId,
        /// The run whose checkpoint it reverts to, or 0 for the thread's start.
        ordinal: u32,
        /// Whether the files go back too, or only the conversation.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        restore_files: bool,
    },
    /// A type this version does not know yet.
    #[serde(other)]
    #[ts(skip)]
    Unknown,
}

/// Result of `orchestration/dispatch`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DispatchResult {
    /// The event log's `seq` once the command was applied: its events are at or before it.
    pub seq: u64,
}

/// Params of `orchestration/subscribeShell`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SubscribeShellParams {
    /// Resume after this `seq`: the last one received.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub after_seq: Option<u64>,
}

/// Result of `orchestration/subscribeShell`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SubscribeShellResult {
    /// The new subscription, which its `events/event` notifications name.
    pub subscription: SubscriptionId,
    /// The shell to start from, with the events after its `seq` to follow. Absent when the
    /// events after `afterSeq` follow instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub snapshot: Option<ShellSnapshot>,
}

/// What a sidebar shows of a host.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ShellSnapshot {
    /// The event log's `seq` it stands at. Events after it follow.
    pub seq: u64,
    /// Every project.
    #[serde(alias = "projects")]
    pub orchestrators: Vec<Orchestrator>,
    /// Every repo entry.
    pub repos: Vec<Repo>,
    /// Every normal thread.
    pub threads: Vec<Thread>,
    /// Every agent run: each thread's, and each orchestrators' and children's.
    pub runs: Vec<AgentRun>,
    /// The permission requests runs wait on, oldest first, each as an `agent.output` with its one
    /// `approvalRequested` item, at the `seq` it was logged at.
    pub requests: Vec<LoggedEvent>,
    /// The runs whose agents wait on something now (PLX-777). Later `agent.background` and
    /// `pr.watches` events replace each part. Absent means none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub waiting: Vec<RunWaiting>,
    /// The user's thread groups, in order, where plxd has `threadGroups`. Later
    /// `threadGroups.changed` events replace them. Absent means none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<ThreadGroup>>", optional)]
    pub groups: Vec<ThreadGroup>,
}

/// What one run's agent waits on (PLX-777): background tasks, pull request watches, or both.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RunWaiting {
    /// The run.
    pub run_id: RunId,
    /// Its agent's background tasks running now, as `ThreadSnapshot.background`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub background: Vec<AgentBackgroundTask>,
    /// The URLs of its pull requests plxd watches, as `ThreadSnapshot.watching`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub watching: Vec<String>,
}

/// Params of `orchestration/subscribeThread`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SubscribeThreadParams {
    /// The thread: its run id.
    pub thread_id: RunId,
    /// Resume after this `seq`: the last one received.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub after_seq: Option<u64>,
    /// Return just queued runs and the fields needed for changed-file cards in chat.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub chat: bool,
}

/// Result of `orchestration/subscribeThread`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SubscribeThreadResult {
    /// The new subscription, which its `events/event` notifications name.
    pub subscription: SubscriptionId,
    /// The thread to start from, with the events after its `seq` to follow. Absent when the
    /// events after `afterSeq` follow instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub snapshot: Option<ThreadSnapshot>,
}

/// One thread as it stands.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSnapshot {
    /// The event log's `seq` it stands at. Events after it follow.
    pub seq: u64,
    /// The thread's run, as `agent/list` has it.
    pub thread: AgentRun,
    /// Its runs: those that started, oldest first, then the queued ones, first to be sent first.
    /// In chat mode, only the queue and turns with changed files are included.
    pub runs: Vec<ThreadRun>,
    /// Its newest events, oldest first, up to `seq`. A finished turn that left plxd's window is
    /// one compacted `agent.output` (0052).
    pub events: Vec<LoggedEvent>,
    /// Whether older events remain, for `orchestration/threadHistory` before the first one.
    pub more: bool,
    /// The permission requests it waits on, as [`ShellSnapshot::requests`], for those older
    /// than `events`.
    pub requests: Vec<LoggedEvent>,
    /// Its agent's background tasks running now (PLX-777), as the last `agent.background` event
    /// says, which may be older than `events`. Later ones replace it. Absent means none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub background: Vec<AgentBackgroundTask>,
    /// The URLs of its pull requests plxd watches (PLX-777), as `pr/watches` has them. Later
    /// `pr.watches` events replace it. Absent means none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub watching: Vec<String>,
}

/// Params of `orchestration/threadHistory`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadHistoryParams {
    /// The thread: its run id.
    pub thread_id: RunId,
    /// The page is the events before this `seq`: the first one the client has.
    pub before: u64,
    /// Keep the page as small as the opening snapshot so chat actions need not wait on it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub chat: bool,
    /// The compacted output covering `before` that chat already has, by its rewritten row's
    /// `seq`. Omit only that duplicate (0052). An unmodified output at the same `seq` does not count.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub known_compacted: Option<u64>,
    /// Leave out what chat shows only once a row is opened: long tool output, and what subagents
    /// did apart from their messages (PLX-1979). `orchestration/callDetails` has it. The page
    /// then reaches further back in the same number of bytes.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub outline: bool,
}

/// Result of `orchestration/threadHistory`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadHistoryResult {
    /// The events, oldest first.
    pub events: Vec<LoggedEvent>,
    /// Whether older ones remain.
    pub more: bool,
    /// The `before` of the next page, for an `outline` page, whose oldest events may be left out.
    /// Absent means the first event's `seq`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub before: Option<u64>,
    /// The tool calls an `outline` page left output or a subagent's work out of, by call id.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cut: Vec<String>,
}

/// Params of `orchestration/callDetails`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CallDetailsParams {
    /// The thread: its run id.
    pub thread_id: RunId,
    /// The tool call.
    pub call_id: String,
    /// Reads the events after this `seq`: the one before the call's event, or a page's `next`.
    pub after: u64,
    /// Everything the subagent the call started did, up to its end, instead of only the call
    /// and its result.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub subagent: bool,
}

/// Result of `orchestration/callDetails`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CallDetailsResult {
    /// The call's events, oldest first, each with only the call's own items, in full.
    pub events: Vec<LoggedEvent>,
    /// The `after` of the next page. Absent once the call's events are all read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub next: Option<u64>,
}

/// Params of `orchestration/threadPrompts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadPromptsParams {
    /// The thread: its run id.
    pub thread_id: RunId,
}

/// Result of `orchestration/threadPrompts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadPromptsResult {
    /// What the user sent the thread, oldest first: not what plxd or another thread sent, what
    /// waits in the queue, or what a revert undid.
    pub prompts: Vec<ThreadPrompt>,
}

/// One message the user sent a thread, for the marks beside its transcript (PLX-1980).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadPrompt {
    /// Its turn. Absent for the prompt the thread started with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub turn_id: Option<TurnId>,
    /// Where the thread's log has it: history read back to this `seq` shows it. 0 for the prompt
    /// the thread started with.
    pub seq: u64,
    /// Where the next turn starts, so history before it ends with this one's. Absent for the
    /// thread's last turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub end: Option<u64>,
    /// The start of its text. Empty when it's only images.
    pub text: String,
}

/// Params of `orchestration/threadRuns`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadRunsParams {
    /// The thread: its run id.
    pub thread_id: RunId,
    /// Return the same reduced runs as a chat subscription.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub chat: bool,
}

/// Result of `orchestration/threadRuns`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadRunsResult {
    /// Its runs, as [`ThreadSnapshot::runs`].
    pub runs: Vec<ThreadRun>,
}

/// Params of `orchestration/getTurnDiff` (T3 Code's `getTurnDiff`, 0062).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TurnDiffParams {
    /// The thread: its run id.
    pub thread_id: RunId,
    /// The run whose checkpoint the diff starts from, or 0 for the thread's start.
    pub from: u32,
    /// The run whose checkpoint it ends at. Its checkpoint must be `ready`.
    pub to: u32,
    /// Whether whitespace changes count. Ignored unless false, as T3 Code does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ignore_whitespace: Option<bool>,
}

/// Params of `orchestration/getFullThreadDiff`: the diff from the thread's start.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FullThreadDiffParams {
    /// The thread: its run id.
    pub thread_id: RunId,
    /// The run whose checkpoint it ends at.
    pub to: u32,
    /// As [`TurnDiffParams::ignore_whitespace`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ignore_whitespace: Option<bool>,
}

/// Params of `git/reviewCommits`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCommitsParams {
    /// The thread: its run id.
    pub thread_id: RunId,
}

/// A commit of a thread's branch, for review.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCommit {
    /// Its full hash.
    pub sha: String,
    /// Its message's first line.
    pub subject: String,
    /// Its author's name.
    pub author: String,
    /// When it was committed, in RFC 3339.
    pub committed_at: String,
}

/// Result of `git/reviewCommits`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCommitsResult {
    /// Whether the thread's folder has a base to compare its branch with. Without one, it has
    /// only uncommitted changes to show.
    pub has_base: bool,
    /// The newest 100 commits since the base, newest first.
    pub commits: Vec<ReviewCommit>,
}

/// What `git/reviewDiff` compares in a thread's folder.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ReviewScope {
    /// The branch's latest commit against its base.
    Branch,
    /// The folder's files as they are now against its latest commit, untracked files included.
    Uncommitted,
    /// One commit against its parent.
    Commit {
        /// Its hash.
        sha: String,
    },
}

/// Params of `git/reviewDiff`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ReviewDiffParams {
    /// The thread: its run id.
    pub thread_id: RunId,
    /// What it compares.
    pub scope: ReviewScope,
}

/// Result of `orchestration/getTurnDiff`, `orchestration/getFullThreadDiff`, and `git/reviewDiff`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TurnDiffResult {
    /// The unified diff, `git diff --patch`'s.
    pub diff: String,
    /// True when the diff was cut at 10 MB.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}
