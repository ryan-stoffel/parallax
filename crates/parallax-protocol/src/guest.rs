//! Guest links (0108): one thread shown to one browser for 24 hours, behind the `guestLinks`
//! capability. The owner makes, lists, and ends them with `guest/create`, `guest/list`, and
//! `guest/revoke`, from a full-access session. A guest suggests a message with `guest/suggest`
//! while its link allows it, with files it sent before with `guest/attach`, and hears what became
//! of it from `guest/suggestions`. The owner reads its files with `guest/readFile`, and sends or
//! dismisses it with `guest/send` and `guest/dismiss`.

use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{AgentStatus, AgentToolStatus, RunId, SubscriptionId, TurnId};

/// Params of `guest/create`: a new link to `threadId`, which ends the thread's live one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestCreateParams {
    /// The thread: its run id.
    pub thread_id: RunId,
    /// The guest may suggest messages, which wait for the owner. Off when absent.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(as = "Option<bool>", optional)]
    pub can_suggest: bool,
}

/// Result of `guest/create`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestCreateResult {
    /// The new link.
    pub link: GuestLink,
    /// The link's URL fragment, `<hostId>.<linkId>.<secret>` in base64url, which goes after
    /// `#` in the hosted client's `/g` page. Only this answer carries the secret.
    pub fragment: String,
}

/// A live guest link, without its secret.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestLink {
    /// The link's id, 16 bytes in base64url.
    pub id: String,
    /// The thread it shows.
    pub thread_id: RunId,
    /// When it was made.
    pub created_at: Timestamp,
    /// When it ends.
    pub expires_at: Timestamp,
    /// The guest may suggest messages.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(as = "Option<bool>", optional)]
    pub can_suggest: bool,
    /// When a browser's key bound it, if one has. Absent means nobody opened it yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bound_at: Option<Timestamp>,
    /// The guest's messages waiting for the owner, oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<GuestSuggestion>>", optional)]
    pub suggestions: Vec<GuestSuggestion>,
}

/// A guest's message waiting for the owner to send or dismiss it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestSuggestion {
    /// Its id, which the message's turn keeps once the owner sends it.
    pub id: TurnId,
    /// The message.
    pub text: String,
    /// When the guest sent it.
    pub at: Timestamp,
    /// The files with it, in order, which `guest/readFile` reads while it waits.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<GuestFile>>", optional)]
    pub files: Vec<GuestFile>,
    /// What became of it. Absent means it's waiting. The owner's lists hold only waiting ones.
    #[serde(default, skip_serializing_if = "GuestSuggestionState::is_waiting")]
    #[ts(as = "Option<GuestSuggestionState>", optional)]
    pub state: GuestSuggestionState,
}

/// A file a guest sent with its message, which plxd holds in memory until the owner sends it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestFile {
    /// Its name, as plxd rewrote it: a plain file name with an extension plxd takes.
    pub name: String,
    /// Its size in bytes.
    pub size: u64,
}

/// What became of a guest's message.
///
/// A newer plxd may send values that are not listed here. Treat those as unknown.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum GuestSuggestionState {
    /// It waits for the owner.
    #[default]
    Waiting,
    /// The owner sent it to the thread.
    Sent,
    /// The owner dismissed it.
    Dismissed,
    /// A value this version does not know yet.
    #[serde(other)]
    #[ts(skip)]
    Unknown,
}

impl GuestSuggestionState {
    /// Whether it waits for the owner.
    #[must_use]
    pub fn is_waiting(&self) -> bool {
        *self == Self::Waiting
    }
}

/// Params of `guest/list`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestListParams {}

/// Result of `guest/list`, `guest/revoke`, `guest/send`, and `guest/dismiss`: the live links.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestListResult {
    /// The live links, oldest first.
    pub links: Vec<GuestLink>,
}

/// Params of `guest/revoke`: Stop sharing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestRevokeParams {
    /// The link's id.
    pub link: String,
}

/// Params of `guest/suggest`, from a guest whose link allows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestSuggestParams {
    /// The link's thread.
    pub thread_id: RunId,
    /// The message. It may be empty when it has files.
    pub text: String,
    /// The draft `guest/attach` answered, whose files go with the message. Absent sends none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub draft: Option<TurnId>,
}

/// Params of `guest/attach`: one piece of a file for the guest's next message.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestAttachParams {
    /// The link's thread.
    pub thread_id: RunId,
    /// The draft the file joins. Absent starts a new draft, which drops the link's last one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub draft: Option<TurnId>,
    /// The file's name.
    pub name: String,
    /// Where the piece starts, in bytes: 0 starts the draft's next file, and anything else
    /// continues its last one, from exactly where that ends.
    pub offset: u64,
    /// The piece, in standard base64 with padding: at most 256 KiB of file.
    pub data: String,
}

/// Result of `guest/attach`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestAttachResult {
    /// The draft, for its other pieces and for `guest/suggest`.
    pub draft: TurnId,
}

/// Params of `guest/suggestions`: what became of the guest's own messages.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestSuggestionsParams {
    /// The link's thread.
    pub thread_id: RunId,
    /// The `version` the guest has. With it, plxd answers once that changes, or after about a
    /// minute with the same one. Without it, at once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub after: Option<u64>,
}

/// Result of `guest/suggestions`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestSuggestionsResult {
    /// Moves with every change to the list.
    pub version: u64,
    /// The guest's messages, oldest first: the waiting ones, and its last few answered ones.
    pub suggestions: Vec<GuestSuggestion>,
}

/// Result of `guest/suggest`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestSuggestResult {
    /// The waiting message.
    pub suggestion: GuestSuggestion,
}

/// Params of `guest/subscribe`: the guest's thread, from its snapshot, or from after `afterSeq`
/// when that gap is short enough to replay.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestSubscribeParams {
    /// The link's thread.
    pub thread_id: RunId,
    /// The last `seq` the guest has.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub after_seq: Option<u64>,
}

/// Result of `guest/subscribe`. `guest/event` notifications follow for the subscription.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestSubscribeResult {
    /// The subscription, for `events/unsubscribe`.
    pub subscription: SubscriptionId,
    /// The thread as it stands. Absent when the gap after `afterSeq` replays instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub snapshot: Option<GuestSnapshot>,
}

/// A guest's thread at a `seq`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestSnapshot {
    /// The event log's `seq` it stands at. Events after it follow.
    pub seq: u64,
    /// The thread.
    pub thread: GuestThread,
    /// Its newest transcript entries, oldest first, up to `seq`.
    pub entries: Vec<GuestEntry>,
    /// Whether older entries remain, for `guest/history` before the first one.
    pub more: bool,
}

/// The thread a guest link shows: only what its header needs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestThread {
    /// Its run id.
    pub id: RunId,
    /// Its title, if it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    /// Whether it's working, waiting, or done.
    pub status: AgentStatus,
    /// When it was made.
    pub created_at: Timestamp,
}

/// Params of `guest/history`: the page of entries before `before`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestHistoryParams {
    /// The link's thread.
    pub thread_id: RunId,
    /// The page is the entries before this `seq`: the first one the guest has.
    pub before: u64,
}

/// Result of `guest/history`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestHistoryResult {
    /// The entries, oldest first.
    pub entries: Vec<GuestEntry>,
    /// Whether older ones remain.
    pub more: bool,
}

/// What one event of the thread's log shows a guest: built for the guest from the event, with
/// only what a transcript needs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestEntry {
    /// The event's `seq`.
    pub seq: u64,
    /// When it happened.
    pub time: Timestamp,
    /// What it shows, in order. Never empty.
    pub items: Vec<GuestItem>,
}

/// One thing in a guest's transcript, by `kind`.
///
/// A newer plxd may send kinds that are not listed here; skip them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum GuestItem {
    /// A turn started with the user's message.
    TurnStarted {
        /// The turn's id.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        turn_id: Option<TurnId>,
        /// The message.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        text: Option<String>,
    },
    /// Part of the agent's reply as it streams.
    TextDelta {
        /// The reply it belongs to.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        message_id: Option<String>,
        /// The new text.
        text: String,
    },
    /// The agent's reply.
    Text {
        /// The reply's id.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        message_id: Option<String>,
        /// Its text.
        text: String,
    },
    /// The agent called a tool.
    ToolCall {
        /// The call's id, which its result names.
        call_id: String,
        /// The tool.
        name: String,
        /// Its input, as the thread has it.
        input: serde_json::Value,
    },
    /// A tool call's result.
    ToolResult {
        /// The call it answers.
        call_id: String,
        /// How it ended.
        status: AgentToolStatus,
        /// What it printed.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        output: Option<String>,
    },
    /// A turn ended.
    TurnFinished {
        /// The turn's id.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        turn_id: Option<TurnId>,
        /// The agent's final answer, when its CLI gives one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        result: Option<String>,
    },
    /// The thread's status changed.
    Status {
        /// The new status.
        status: AgentStatus,
    },
    /// The owner rewound the thread: these turns are gone from it.
    Reverted {
        /// The turns.
        turns: Vec<TurnId>,
    },
    /// A kind this version does not know yet.
    #[serde(other)]
    #[ts(skip)]
    Unknown,
}

/// Params of `guest/event`: one entry of a guest's subscription.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestEventParams {
    /// The subscription.
    pub subscription: SubscriptionId,
    /// The entry.
    pub entry: GuestEntry,
}

/// Params of `guest/send` and `guest/dismiss`: the owner's answer to a waiting message.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestSuggestionParams {
    /// The link's id.
    pub link: String,
    /// The message's id.
    pub suggestion: TurnId,
    /// How many files the client showed the owner with it. `guest/send` refuses a message that
    /// has another number, so a client that can't show files can't send them unseen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub files: Option<u32>,
}

/// Params of `guest/readFile`: a slice of a file with a waiting message.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestReadFileParams {
    /// The link's id.
    pub link: String,
    /// The message's id.
    pub suggestion: TurnId,
    /// The file's place in the message's `files`, from 0.
    pub file: u32,
    /// Where to start reading, in bytes. Absent means 0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset: Option<u64>,
}

/// Result of `guest/readFile`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuestReadFileResult {
    /// At most 256 KiB of the file from `offset`, in standard base64 with padding. Empty past the
    /// end.
    pub data: String,
    /// The whole file's size in bytes.
    pub size: u64,
}
