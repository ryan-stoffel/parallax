//! Guest links (0108): one thread shown to one browser, through the relay, for 24 hours.
//!
//! The owner makes a link with `guest/create`. Its secret derives two keys with HKDF-SHA256
//! ([`derive`]): a relay pass, whose SHA-256 plxd sends the relay so it can count the guest
//! ([`Guests::relay_frame`]), and a host key, which never leaves plxd and the guest's browser.
//! plxd keeps only their hashes, and the secret goes out once, in `guest/create`'s answer.
//!
//! On a stream the relay marked `guest: <linkId>`, the remote listener serves only:
//!
//! - `POST /api/auth/guest` ([`sign_in`]): the host key and a `DPoP` proof. The first key binds the
//!   link, that key gets in again, and any other is refused.
//! - `GET /ws` ([`admit`]): a WebSocket for the bound key's proof, with no ticket and no session,
//!   at the guest level: the link's one thread, read-only unless it allows suggestions
//!   ([`crate::methods::guest`]). plxd starts the connection itself, so a guest sends no
//!   `initialize`. Everything it gets about the thread is [`GuestItem`]s that [`items`] builds from
//!   scratch, and no other notification.
//!
//! A guest's message, and the [`files`] with it, wait on the link until the owner sends or
//! dismisses it. Nothing of it reaches the thread, an agent, or the disk before that.
//!
//! Links live in this plxd's memory, so a restart ends them all, and their messages and files with
//! them. The owner's apps hear of each change as a `guest.changed` ([`tell`]). Expiry, `guest/revoke`, a new
//! link for the thread, archiving or deleting the thread, and `hostedClient` turning off each end
//! one ([`end`]): it's forgotten, its connections and relay streams close, and the relay's list
//! drops it.

mod files;
mod pixels;
mod text;

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use jiff::Timestamp;
use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    AgentOutputItem, ErrorKind, GuestCreateResult, GuestEntry, GuestFile, GuestItem, GuestLink,
    GuestReadFileResult, GuestSuggestion, GuestSuggestionState, GuestSuggestionsResult,
    ParallaxEvent, RunId, TurnId,
};
use ring::hkdf;
use serde::Deserialize;
use serde_json::json;
use tokio::sync::watch;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use tracing::{info, warn};

use super::{Request, host_key, hosted_on, lock, refused};
use crate::agents::{convert, orchestrator, store_error};
use crate::event_log::{Entry, run_of};
use crate::server::Daemon;
use crate::{images, linked, remote};

/// How long a link works, as T3's does.
pub(crate) const LIFETIME: Duration = Duration::from_hours(24);

/// The most links live at once, as the relay keeps for a host.
const MAX_LINKS: usize = 20;

/// The most requests one link's guest makes a minute, across its connections.
pub(crate) const MAX_READS: usize = 10;

/// The most bytes in one piece of a file, from the guest or to its owner: as the app reads any file
/// (`pieceBytes`), it arrives within a heartbeat's 10 s on a slow connection.
const PIECE_BYTES: u64 = 256 * 1024;

/// The most pieces of files it sends a minute, with its waits for what became of its messages: one
/// message with the most bytes plxd takes, and half of another.
const MAX_PIECES: usize = 60;

/// The window [`MAX_READS`] and [`MAX_PIECES`] count in.
const READ_WINDOW: Duration = Duration::from_mins(1);

/// The most suggestions that wait on one link.
const MAX_SUGGESTIONS: usize = 5;

/// The longest text one carries, in bytes as JSON has it, so `guest/list` fits in one frame with
/// every link's messages full ([`MAX_LINKS`]). A longer one can be a file.
const MAX_TEXT: usize = 64 * 1024;

/// How many of the messages the owner sent a link remembers, for a guest whose page reloads before
/// their turns start.
const MAX_SENT: usize = 5;

/// How long an unfinished draft waits for its next piece, or its message, before it's dropped.
const DRAFT_IDLE: Duration = Duration::from_mins(5);

/// How long `guest/suggestions` waits for a change before it answers with none.
const SUGGESTIONS_WAIT: Duration = Duration::from_secs(50);

/// HKDF's `info` for the relay pass and the host key. A browser derives the same.
const PASS_INFO: &[u8] = b"parallax guest relay pass v1";
const HOST_KEY_INFO: &[u8] = b"parallax guest host key v1";

/// What a request for a link that doesn't exist, ended, or has another host key hears. One answer
/// for all three tells a guesser nothing.
const UNKNOWN: &str = "an unknown or ended guest link";

/// The relay pass and the host key the 32-byte `secret` derives: HKDF-SHA256 with no salt, each
/// 32 bytes under its own `info`, so one tells nothing about the other.
pub(crate) fn derive(secret: &[u8]) -> ([u8; 32], [u8; 32]) {
    let key = hkdf::Salt::new(hkdf::HKDF_SHA256, &[]).extract(secret);
    let expand = |info: &[u8]| {
        let mut out = [0; 32];
        let info = [info];
        key.expand(&info, hkdf::HKDF_SHA256)
            .and_then(|okm| okm.fill(&mut out))
            .expect("HKDF-SHA256 gives 32 bytes");
        out
    };
    (expand(PASS_INFO), expand(HOST_KEY_INFO))
}

/// What `event` shows a guest of thread `thread`: [`GuestItem`]s built from scratch, copying only
/// what a transcript needs. Nothing comes from another thread's event, and nothing from a kind or
/// item not named here, permission and secret requests, run records, and queues among them.
pub(crate) fn items(event: &ParallaxEvent, thread: RunId) -> Vec<GuestItem> {
    if run_of(event) != Some(thread) {
        return Vec::new();
    }
    match event {
        // The thread's first message, which only its run record holds (PLX-1628), and nothing else
        // of the record. Hidden and wake turns only follow a first message, so it's never one.
        ParallaxEvent::AgentStarted { run: Some(run), .. } => opening(&run.prompt)
            .map(|text| GuestItem::TurnStarted {
                turn_id: None,
                text: Some(text),
            })
            .into_iter()
            .collect(),
        ParallaxEvent::AgentOutput { items, .. } => items.iter().filter_map(item).collect(),
        ParallaxEvent::AgentUpdated { state, .. } => vec![GuestItem::Status {
            status: state.status,
        }],
        ParallaxEvent::ThreadReverted { turns, .. } => vec![GuestItem::Reverted {
            turns: turns.clone(),
        }],
        _ => Vec::new(),
    }
}

/// One transcript item as a guest sees it, if it sees it: the user's messages, the agent's
/// replies, its tool calls and their output, and where turns end. A hidden or wake turn, and every
/// other item, shows nothing.
fn item(item: &AgentOutputItem) -> Option<GuestItem> {
    match item {
        AgentOutputItem::TurnStarted {
            turn_id,
            text,
            wake: false,
            hidden: false,
            ..
        } => Some(GuestItem::TurnStarted {
            turn_id: *turn_id,
            text: (text.as_deref()).map(|text| said(linked::without_sender(text))),
        }),
        AgentOutputItem::TextDelta { message_id, text } => Some(GuestItem::TextDelta {
            message_id: message_id.clone(),
            text: text.clone(),
        }),
        AgentOutputItem::Text { message_id, text } => Some(GuestItem::Text {
            message_id: message_id.clone(),
            text: text.clone(),
        }),
        AgentOutputItem::ToolCall {
            call_id,
            name,
            input,
        } => Some(GuestItem::ToolCall {
            call_id: call_id.clone(),
            name: name.clone(),
            input: input.clone(),
        }),
        AgentOutputItem::ToolResult {
            call_id,
            status,
            output,
            ..
        } => Some(GuestItem::ToolResult {
            call_id: call_id.clone(),
            status: *status,
            output: output.clone(),
        }),
        AgentOutputItem::TurnFinished {
            turn_id, result, ..
        } => Some(GuestItem::TurnFinished {
            turn_id: *turn_id,
            result: result.clone(),
        }),
        _ => None,
    }
}

/// The thread's first message `prompt` as a guest reads it, if it does: without the line plxd
/// opened it with, and not at all when plxd wrote it whole.
fn opening(prompt: &str) -> Option<String> {
    if orchestrator::is_from_threads_prompt(prompt) {
        return None;
    }
    let text = linked::without_opening(prompt);
    (!text.trim().is_empty()).then(|| said(text))
}

/// A user's message as a guest reads it: cut as a turn's text is, and with the files listed after
/// it (0071) by name alone, since their paths name the owner's folders. Each stays an absolute path,
/// `/<name>`, so a page shows a card for it.
fn said(text: &str) -> String {
    let list = match text.rfind(FILES_HEADING) {
        Some(at) if at == 0 || text[..at].ends_with("\n\n") => at + FILES_HEADING.len(),
        _ => return convert::truncate(text, convert::MAX_TEXT_ITEM_BYTES),
    };
    let names: Option<Vec<_>> = text[list..]
        .trim_end()
        .split('\n')
        .map(|line| {
            let path = line.strip_prefix("- ")?;
            let drive = path.as_bytes().get(1..3) == Some(b":\\");
            (path.starts_with('/') || drive).then_some(path.rsplit(['/', '\\']).next()?)
        })
        .collect();
    let text = match names {
        Some(names) => format!("{}- /{}", &text[..list], names.join("\n- /")),
        None => text.to_owned(),
    };
    convert::truncate(&text, convert::MAX_TEXT_ITEM_BYTES)
}

/// What the files sent with a message are listed under, after its text, as the apps' `withFiles`
/// lists them (`apps/desktop/src/renderer/attachments.ts`).
const FILES_HEADING: &str = "Attached files:\n";

/// `text` with the files at `paths` listed after it, for the agent to read.
pub(crate) fn with_files(text: &str, paths: &[String]) -> String {
    if paths.is_empty() {
        return text.to_owned();
    }
    let gap = if text.trim().is_empty() { "" } else { "\n\n" };
    let text = if gap.is_empty() { "" } else { text };
    format!("{text}{gap}{FILES_HEADING}- {}", paths.join("\n- "))
}

/// The entry an event at `seq` and `time` shows a guest of `thread`, if it shows anything.
pub(crate) fn guest_entry(
    event: &ParallaxEvent,
    seq: u64,
    time: Timestamp,
    thread: RunId,
) -> Option<GuestEntry> {
    let items = items(event, thread);
    (!items.is_empty()).then_some(GuestEntry { seq, time, items })
}

/// [`guest_entry`] for an entry of the event log. Only the thread's own entries are parsed.
pub(crate) fn log_entry(entry: &Entry, thread: RunId) -> Option<GuestEntry> {
    if entry.run != Some(thread) {
        return None;
    }
    guest_entry(&entry.event(), entry.seq, entry.time, thread)
}

/// A live link.
#[derive(Debug)]
pub(crate) struct Link {
    pub(crate) id: String,
    pub(crate) thread: RunId,
    pub(crate) can_suggest: bool,
    created_at: Timestamp,
    expires_at: Timestamp,
    expires: Instant,
    /// The SHA-256 of the relay pass, in hex, as the relay gets it.
    pass_hash: String,
    host_key_hash: [u8; 32],
    state: Mutex<State>,
    /// Moves when a browser opens the link and with every change to its messages.
    version: watch::Sender<u64>,
    /// Cancelled when the link ends, which closes its guest's connections.
    pub(crate) ended: CancellationToken,
}

#[derive(Debug, Default)]
struct State {
    /// The bound key's JWK thumbprint, and when it bound.
    bound: Option<(String, Timestamp)>,
    /// When each request, and each piece or wait, in the last [`READ_WINDOW`] came.
    reads: VecDeque<Instant>,
    pieces: VecDeque<Instant>,
    /// The files sent for a message that isn't suggested yet.
    draft: Option<Draft>,
    /// The guest's messages, oldest first: the waiting ones, and the last few answered.
    messages: Vec<Message>,
    /// A message came that [`tell`] hasn't told of.
    arrived: bool,
}

/// Files a guest is sending, each a name from [`files::safe_name`] and the bytes that came so far.
#[derive(Debug)]
struct Draft {
    id: TurnId,
    files: Vec<(String, Vec<u8>)>,
    /// When its last piece came.
    at: Instant,
}

/// One of a guest's messages.
#[derive(Debug)]
struct Message {
    shown: GuestSuggestion,
    /// The bytes of each of `shown`'s files, while it waits.
    files: Arc<Vec<Vec<u8>>>,
    /// The owner is sending it, so nothing else may answer it.
    sending: bool,
}

/// A message the owner is sending: [`Link::claim`] took it, and [`Link::settle`] says how it went.
#[derive(Debug)]
pub(crate) struct Claimed {
    pub(crate) id: TurnId,
    pub(crate) text: String,
    /// Each file's name and bytes.
    pub(crate) names: Vec<String>,
    pub(crate) files: Arc<Vec<Vec<u8>>>,
}

impl State {
    /// The bytes of files it holds.
    fn held(&self) -> usize {
        let waiting = self.messages.iter().flat_map(|m| m.files.iter());
        let draft = self.draft.iter().flat_map(|d| d.files.iter().map(|f| &f.1));
        waiting.chain(draft).map(Vec::len).sum()
    }

    /// The message `id`, while it waits for the owner's answer.
    fn waiting(&mut self, id: TurnId) -> Result<&mut Message, ErrorObject> {
        self.messages
            .iter_mut()
            .find(|m| m.shown.id == id && m.shown.state.is_waiting() && !m.sending)
            .ok_or_else(|| refusal("No such message is waiting."))
    }
}

/// Counts one more in `times`. False past `most` in the last [`READ_WINDOW`].
fn take(times: &mut VecDeque<Instant>, most: usize) -> bool {
    let now = Instant::now();
    while times
        .front()
        .is_some_and(|at| now.duration_since(*at) >= READ_WINDOW)
    {
        times.pop_front();
    }
    if times.len() >= most {
        return false;
    }
    times.push_back(now);
    true
}

impl Link {
    /// Whether it still works: not ended, and not past its expiry, which its watcher may not have
    /// seen yet.
    pub(crate) fn live(&self) -> bool {
        !self.ended.is_cancelled() && Instant::now() < self.expires
    }

    /// Counts one of the guest's requests. False past [`MAX_READS`] in the last minute.
    pub(crate) fn take_read(&self) -> bool {
        take(&mut lock(&self.state).reads, MAX_READS)
    }

    /// Counts one piece of a file, or one wait for the owner's answers. False past [`MAX_PIECES`]
    /// in the last minute.
    pub(crate) fn take_piece(&self) -> bool {
        take(&mut lock(&self.state).pieces, MAX_PIECES)
    }

    /// Says its messages changed, to the guest's wait and to [`tell`].
    fn changed(&self) {
        self.version.send_modify(|version| *version += 1);
    }

    /// Binds the link to the key `thumbprint` if nothing has, and says whether it's that key's.
    fn bind(&self, thumbprint: &str) -> bool {
        let mut state = lock(&self.state);
        if let Some((bound, _)) = &state.bound {
            return bound == thumbprint;
        }
        state.bound = Some((thumbprint.to_owned(), Timestamp::now()));
        drop(state);
        self.changed();
        true
    }

    /// Whether the key `thumbprint` bound it.
    fn bound_to(&self, thumbprint: &str) -> bool {
        lock(&self.state)
            .bound
            .as_ref()
            .is_some_and(|(bound, _)| bound == thumbprint)
    }

    /// Whether it may take something from its guest now. Checked with the state locked, so nothing
    /// joins a link that [`Self::clear`] emptied.
    fn takes(&self) -> Result<(), ErrorObject> {
        if !self.can_suggest {
            return Err(refusal("This guest link doesn't take suggestions."));
        }
        if !self.live() {
            return Err(refusal("This guest link has ended."));
        }
        Ok(())
    }

    /// Adds `piece` of the file `name` to the draft `draft`, or to a new one, which replaces the
    /// last. At `offset` 0 it starts the draft's next file, and elsewhere it continues the last one.
    /// `elsewhere` is what this computer's other links hold. Answers the draft's id.
    pub(crate) fn attach(
        self: &Arc<Self>,
        draft: Option<TurnId>,
        name: &str,
        offset: u64,
        piece: &[u8],
        elsewhere: usize,
    ) -> Result<TurnId, ErrorObject> {
        if piece.len() as u64 > PIECE_BYTES {
            return Err(refusal("A piece of a file is at most 256 KiB."));
        }
        let Some(name) = files::safe_name(name) else {
            return Err(refusal("Attach images, PDFs, or plain text files."));
        };
        let mut state = lock(&self.state);
        self.takes()?;
        let lost = || refusal("These files are gone. Attach them again.");
        let starts = draft.is_none();
        if starts && offset != 0 {
            return Err(lost());
        }
        if starts {
            state.draft = Some(Draft {
                id: TurnId::generate(),
                files: Vec::new(),
                at: Instant::now(),
            });
        }
        let held = state.held() + piece.len();
        let current = state.draft.as_mut().ok_or_else(lost)?;
        if draft.is_some_and(|id| id != current.id) {
            return Err(lost());
        }
        let size: usize = current.files.iter().map(|(_, bytes)| bytes.len()).sum();
        if size + piece.len() > files::MAX_BYTES {
            return Err(refusal("A message's files are at most 10 MB in all."));
        }
        if held > files::MAX_LINK_BYTES {
            return Err(refusal(
                "Your waiting messages have too many files. Wait for the owner to answer them.",
            ));
        }
        if held + elsewhere > files::MAX_HELD_BYTES {
            return Err(refusal("The owner's computer can't take more files now."));
        }
        if offset == 0 {
            if current.files.len() >= files::MAX_FILES {
                return Err(refusal("A message has at most 4 files."));
            }
            current.files.push((name, piece.to_vec()));
        } else {
            let (_, bytes) = current.files.last_mut().ok_or_else(lost)?;
            if bytes.len() as u64 != offset {
                return Err(lost());
            }
            bytes.extend_from_slice(piece);
        }
        current.at = Instant::now();
        let id = current.id;
        drop(state);
        if starts {
            tokio::spawn(drop_idle(Arc::clone(self), id));
        }
        Ok(id)
    }

    /// Keeps the guest's message `text`, with the files of `draft`, until the owner sends or
    /// dismisses it. The dismissed ones before it are forgotten: the guest has read them.
    pub(crate) fn suggest(
        &self,
        mut text: String,
        draft: Option<TurnId>,
    ) -> Result<GuestSuggestion, ErrorObject> {
        text = text::clean(&text);
        let quotes = 2;
        let size = serde_json::to_string(&text).map_or(usize::MAX, |json| json.len() - quotes);
        if size > MAX_TEXT {
            return Err(refusal(
                "A message is at most 64 KB, with each quote, backslash, tab, and line break \
                 counted twice. Attach a longer text as a file.",
            ));
        }
        if text::heads_a_list(&text) {
            return Err(refusal(
                "Parallax lists a message's files itself. Attach yours, and take out the line that \
                 says only \"Attached files\".",
            ));
        }
        let mut state = lock(&self.state);
        self.takes()?;
        let waiting = state.messages.iter().filter(|m| m.shown.state.is_waiting());
        if waiting.count() >= MAX_SUGGESTIONS {
            return Err(refusal("Too many suggestions are waiting for the owner."));
        }
        let files = match draft {
            None => Vec::new(),
            Some(id) => match state.draft.take_if(|current| current.id == id) {
                Some(draft) => draft.files,
                None => return Err(refusal("These files are gone. Attach them again.")),
            },
        };
        if text.trim().is_empty() && files.is_empty() {
            return Err(ErrorObject::invalid_params("text must not be empty"));
        }
        files::check(&files).map_err(|why| refusal(&why))?;
        let suggestion = GuestSuggestion {
            id: TurnId::generate(),
            text,
            at: Timestamp::now(),
            files: files
                .iter()
                .map(|(name, bytes)| GuestFile {
                    name: name.clone(),
                    size: bytes.len() as u64,
                })
                .collect(),
            state: GuestSuggestionState::Waiting,
        };
        state
            .messages
            .retain(|m| m.shown.state != GuestSuggestionState::Dismissed);
        state.messages.push(Message {
            shown: suggestion.clone(),
            files: Arc::new(files.into_iter().map(|(_, bytes)| bytes).collect()),
            sending: false,
        });
        state.arrived = true;
        drop(state);
        self.changed();
        Ok(suggestion)
    }

    /// At most [`PIECE_BYTES`] from `offset` of file `file` of the waiting message `id`.
    pub(crate) fn read_file(
        &self,
        id: TurnId,
        file: u32,
        offset: u64,
    ) -> Result<GuestReadFileResult, ErrorObject> {
        let files = Arc::clone(&lock(&self.state).waiting(id)?.files);
        let bytes = files
            .get(file as usize)
            .ok_or_else(|| refusal("No such file is waiting."))?;
        let size = bytes.len() as u64;
        // Both fit: neither is past the file's length, and it's in memory.
        let from = usize::try_from(offset.min(size)).unwrap_or(bytes.len());
        let to = usize::try_from(offset.saturating_add(PIECE_BYTES).min(size));
        Ok(GuestReadFileResult {
            data: images::encode(&bytes[from..to.unwrap_or(bytes.len())]),
            size,
        })
    }

    /// Takes the waiting message `id` for the owner to send, who saw `seen` files with it, so a
    /// second Send or a Dismiss meanwhile finds nothing. [`Self::settle`] ends it.
    pub(crate) fn claim(&self, id: TurnId, seen: u32) -> Result<Claimed, ErrorObject> {
        let mut state = lock(&self.state);
        let message = state.waiting(id)?;
        if message.files.len() != seen as usize {
            return Err(refusal(
                "This message has files this app can't show. Update Parallax to send it.",
            ));
        }
        message.sending = true;
        Ok(Claimed {
            id,
            text: message.shown.text.clone(),
            names: message.shown.files.iter().map(|f| f.name.clone()).collect(),
            files: Arc::clone(&message.files),
        })
    }

    /// Ends the send of the message `id`: it's sent, or it waits again.
    pub(crate) fn settle(&self, id: TurnId, sent: bool) {
        let mut state = lock(&self.state);
        if let Some(message) = state.messages.iter_mut().find(|m| m.shown.id == id) {
            message.sending = false;
            if sent {
                message.shown.state = GuestSuggestionState::Sent;
                message.files = Arc::default();
            }
        }
        let is_sent = |m: &Message| m.shown.state == GuestSuggestionState::Sent;
        let mut extra =
            (state.messages.iter().filter(|m| is_sent(m)).count()).saturating_sub(MAX_SENT);
        state.messages.retain(|m| {
            let drops = extra > 0 && is_sent(m);
            extra -= usize::from(drops);
            !drops
        });
        drop(state);
        self.changed();
    }

    /// Dismisses the waiting message `id` and drops its files.
    pub(crate) fn dismiss(&self, id: TurnId) -> Result<(), ErrorObject> {
        let mut state = lock(&self.state);
        let message = state.waiting(id)?;
        message.shown.state = GuestSuggestionState::Dismissed;
        message.files = Arc::default();
        drop(state);
        self.changed();
        Ok(())
    }

    /// The guest's own messages, once their version isn't `after`, or `stop` or
    /// [`SUGGESTIONS_WAIT`] ends the wait.
    pub(crate) async fn suggestions(
        &self,
        after: Option<u64>,
        stop: &CancellationToken,
    ) -> GuestSuggestionsResult {
        if let Some(after) = after {
            let mut versions = self.version.subscribe();
            tokio::select! {
                _ = versions.wait_for(|version| *version != after) => {}
                () = stop.cancelled() => {}
                () = tokio::time::sleep(SUGGESTIONS_WAIT) => {}
            }
        }
        let version = *self.version.borrow();
        let state = lock(&self.state);
        GuestSuggestionsResult {
            version,
            suggestions: state.messages.iter().map(|m| m.shown.clone()).collect(),
        }
    }

    /// Drops everything its guest sent, once it ended.
    fn clear(&self) {
        let mut state = lock(&self.state);
        state.draft = None;
        state.messages.clear();
    }

    fn view(&self) -> GuestLink {
        let state = lock(&self.state);
        GuestLink {
            id: self.id.clone(),
            thread_id: self.thread,
            created_at: self.created_at,
            expires_at: self.expires_at,
            can_suggest: self.can_suggest,
            bound_at: state.bound.as_ref().map(|(_, at)| *at),
            suggestions: (state.messages.iter())
                .filter(|m| m.shown.state.is_waiting())
                .map(|m| m.shown.clone())
                .collect(),
        }
    }
}

/// Drops `link`'s draft `id` once no piece came for [`DRAFT_IDLE`], unless its message did.
async fn drop_idle(link: Arc<Link>, id: TurnId) {
    loop {
        let due = {
            let mut state = lock(&link.state);
            let Some(draft) = state.draft.as_ref().filter(|draft| draft.id == id) else {
                return;
            };
            let due = draft.at + DRAFT_IDLE;
            if due <= Instant::now() {
                state.draft = None;
                return;
            }
            due
        };
        tokio::select! {
            () = tokio::time::sleep_until(due) => {}
            () = link.ended.cancelled() => return,
        }
    }
}

/// The live links, by id.
#[derive(Debug)]
pub(crate) struct Guests {
    links: Mutex<HashMap<String, Arc<Link>>>,
    lifetime: Duration,
}

impl Guests {
    /// No links, each made to last `lifetime`: [`LIFETIME`], or less in tests.
    pub(crate) fn new(lifetime: Duration) -> Self {
        Self {
            links: Mutex::default(),
            lifetime,
        }
    }

    /// Link `id`, while it's live.
    pub(crate) fn get(&self, id: &str) -> Option<Arc<Link>> {
        lock(&self.links)
            .get(id)
            .filter(|link| link.live())
            .cloned()
    }

    /// The live links, oldest first.
    pub(crate) fn list(&self) -> Vec<GuestLink> {
        let mut links: Vec<_> = lock(&self.links)
            .values()
            .filter(|link| link.live())
            .map(|link| link.view())
            .collect();
        links.sort_by_key(|link| link.created_at);
        links
    }

    /// The bytes of files every link but `id` holds.
    pub(crate) fn held_elsewhere(&self, id: &str) -> usize {
        lock(&self.links)
            .values()
            .filter(|link| link.id != id)
            .map(|link| lock(&link.state).held())
            .sum()
    }

    /// Whether any link is live.
    pub(crate) fn any_live(&self) -> bool {
        lock(&self.links).values().any(|link| link.live())
    }

    /// The relay's copy of the live links (0108): each one's id, the SHA-256 of its pass in hex,
    /// and its expiry in seconds since the epoch. A link missing from it is withdrawn.
    pub(crate) fn relay_frame(&self) -> String {
        let links: Vec<_> = lock(&self.links)
            .values()
            .filter(|link| link.live())
            .map(|link| {
                json!({
                    "link": link.id,
                    "pass": link.pass_hash,
                    "expires": link.expires_at.as_second(),
                })
            })
            .collect();
        json!({ "t": "guests", "links": links }).to_string()
    }

    fn remove(&self, id: &str) -> Option<Arc<Link>> {
        lock(&self.links).remove(id)
    }

    fn ids(&self) -> Vec<String> {
        lock(&self.links).keys().cloned().collect()
    }
}

/// A guest refusal with `message`, for the owner or the guest.
pub(crate) fn refusal(message: &str) -> ErrorObject {
    ErrorObject::parallax(ErrorKind::GuestRefused, message)
}

/// Makes a link to `thread` that lasts the configured lifetime, ending the thread's live one.
/// Refused while `hostedClient` is off, for a thread that doesn't exist or is archived, and past
/// [`MAX_LINKS`].
pub(crate) async fn create(
    daemon: &Arc<Daemon>,
    thread: RunId,
    can_suggest: bool,
) -> Result<GuestCreateResult, ErrorObject> {
    if !hosted_on(daemon).await {
        return Err(refusal(super::HOSTED_OFF));
    }
    // Read before the thread, so an archive the read misses comes after it in the log.
    let after = daemon.log.head();
    let row = daemon
        .reader
        .run(&CancellationToken::new(), move |db| {
            db.get_thread(thread.into()).map_err(|e| store_error(&e))
        })
        .await?;
    match row {
        None => return Err(crate::threads::thread_not_found(thread)),
        Some(row) if row.archived => return Err(refusal("The thread is archived.")),
        Some(_) => {}
    }
    let host_id = host_key(daemon)
        .await
        .map_err(|e| ErrorObject::internal_error(e.to_string()))?
        .host_id();
    let (link, secret) = new_link(thread, can_suggest, daemon.guests.lifetime);
    keep(daemon, &link).await?;
    tokio::spawn(tell(Arc::clone(daemon), Arc::clone(&link)));
    tokio::spawn(watch(Arc::clone(daemon), Arc::clone(&link), after));
    info!(link = %link.id, %thread, can_suggest, "made a guest link");
    let fragment = format!("{host_id}.{}.{}", link.id, remote::base64url(&secret));
    Ok(GuestCreateResult {
        link: link.view(),
        fragment,
    })
}

/// A new link to `thread` lasting `lifetime`, and the secret its keys come from.
fn new_link(thread: RunId, can_suggest: bool, lifetime: Duration) -> (Arc<Link>, [u8; 32]) {
    let mut secret = [0; 32];
    getrandom::fill(&mut secret).expect("the OS's random numbers");
    let (pass, host_key) = derive(&secret);
    let created_at = Timestamp::now();
    let expires_at = created_at
        .checked_add(jiff::SignedDuration::try_from(lifetime).unwrap_or_default())
        .unwrap_or(created_at);
    let link = Arc::new(Link {
        id: remote::random_token(16),
        thread,
        can_suggest,
        created_at,
        expires_at,
        expires: Instant::now() + lifetime,
        pass_hash: remote::hex(&remote::sha256(&pass)),
        host_key_hash: remote::sha256(&host_key),
        state: Mutex::default(),
        version: watch::Sender::new(0),
        ended: CancellationToken::new(),
    });
    (link, secret)
}

/// Keeps `link` as its thread's one live link: in one step under the lock, it ends the thread's
/// other links and checks [`MAX_LINKS`], so two calls at once leave one. Then it reads
/// `hostedClient` again, so a link kept as the switch turns off, after `close_hosted` ended the
/// others, ends at once.
async fn keep(daemon: &Daemon, link: &Arc<Link>) -> Result<(), ErrorObject> {
    let replaced = {
        let mut links = lock(&daemon.guests.links);
        let others = links.values().filter(|l| l.thread != link.thread).count();
        if others >= MAX_LINKS {
            return Err(refusal("This computer has 20 live guest links already."));
        }
        let replaced: Vec<_> = links
            .iter()
            .filter(|(_, l)| l.thread == link.thread)
            .map(|(id, _)| id.clone())
            .collect();
        let replaced: Vec<_> = replaced.iter().filter_map(|id| links.remove(id)).collect();
        links.insert(link.id.clone(), Arc::clone(link));
        replaced
    };
    for old in &replaced {
        close(daemon, old, "a new link for its thread");
    }
    daemon.relay.guests_changed.notify_one();
    if !hosted_on(daemon).await {
        end(daemon, &link.id, "the hosted client turned off");
        return Err(refusal(super::HOSTED_OFF));
    }
    Ok(())
}

/// Ends link `id`, for `why`: forgets it, closes its guest's connections and relay streams, and
/// tells the relay. False when no such link was live.
pub(crate) fn end(daemon: &Daemon, id: &str, why: &str) -> bool {
    let Some(link) = daemon.guests.remove(id) else {
        return false;
    };
    close(daemon, &link, why);
    daemon.relay.guests_changed.notify_one();
    true
}

/// Closes a forgotten `link`'s connections and relay streams, and drops its guest's messages and
/// files.
fn close(daemon: &Daemon, link: &Link, why: &str) {
    link.ended.cancel();
    link.clear();
    daemon.relay.cut_guest(&link.id);
    info!(link = %link.id, why, "ended a guest link");
}

/// Ends every link, as `hostedClient` turning off does.
pub(crate) fn end_all(daemon: &Daemon, why: &str) {
    for id in daemon.guests.ids() {
        end(daemon, &id, why);
    }
}

/// Appends a `guest.changed` when `link` was made, on each change to it, and once it ended, so the
/// owner's apps read `guest/list` again. It names the thread and carries nothing the guest wrote.
async fn tell(daemon: Arc<Daemon>, link: Arc<Link>) {
    let mut versions = link.version.subscribe();
    loop {
        versions.mark_unchanged();
        let ended = link.ended.is_cancelled();
        let event = ParallaxEvent::GuestChanged {
            run_id: link.thread,
            suggested: std::mem::take(&mut lock(&link.state).arrived) && !ended,
        };
        let staged = daemon
            .store
            .run(&CancellationToken::new(), move |db| {
                db.stage(Timestamp::now(), None, event);
                Ok(())
            })
            .await;
        if let Err(error) = staged {
            warn!(link = %link.id, error = %error.message, "could not tell of a guest link's change");
        }
        if ended {
            return;
        }
        tokio::select! {
            () = link.ended.cancelled() => {}
            _ = versions.changed() => {}
        }
    }
}

/// Ends `link` when it expires, or when an event after `after` says its thread was archived or
/// deleted, whichever path did it. A log that dropped events before this read them ends it too,
/// since it can't tell.
async fn watch(daemon: Arc<Daemon>, link: Arc<Link>, mut after: u64) {
    let mut head = daemon.log.watch();
    loop {
        match daemon
            .log
            .next_matching(after, |entry| ends_thread(entry, link.thread))
        {
            Ok((Some(_), _)) => {
                end(&daemon, &link.id, "its thread was archived or deleted");
                return;
            }
            Ok((None, seq)) => after = seq,
            Err(_) => {
                warn!(link = %link.id, "a guest link's watch fell behind the event log");
                end(&daemon, &link.id, "its watch fell behind the event log");
                return;
            }
        }
        tokio::select! {
            () = link.ended.cancelled() => return,
            () = tokio::time::sleep_until(link.expires) => {
                end(&daemon, &link.id, "it expired");
                return;
            }
            changed = head.changed() => if changed.is_err() {
                return;
            },
        }
    }
}

/// Whether `entry` archives or deletes thread `thread`.
fn ends_thread(entry: &Entry, thread: RunId) -> bool {
    match entry.kind() {
        "thread.updated" | "thread.deleted" => match entry.event().as_ref() {
            ParallaxEvent::ThreadUpdated { thread: updated } => {
                updated.id == thread && updated.archived
            }
            ParallaxEvent::ThreadDeleted { run_id, .. } => *run_id == thread,
            _ => false,
        },
        _ => false,
    }
}

/// `POST /api/auth/guest` on a stream the relay marked with link `link_id`: `{"hostKey"}` in
/// base64url and a `DPoP` proof. The first proof's key binds the link, and that key gets in again.
/// It answers with the thread, the link's expiry, whether it takes suggestions, and with them what
/// may be attached to one ([`files::limits`]).
pub(super) fn sign_in(
    daemon: &Daemon,
    link_id: &str,
    request: &Request,
) -> (u16, serde_json::Value) {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Body {
        host_key: String,
    }
    let host_key = serde_json::from_slice::<Body>(&request.body)
        .ok()
        .and_then(|body| remote::base64url_decode(&body.host_key));
    let Some(host_key) = host_key else {
        return (400, json!({ "error": "invalid_request" }));
    };
    let proven = match request.proof(None) {
        Ok(proven) => proven,
        Err(why) => return refused(why),
    };
    if !daemon.remote.first_use(&proven) {
        return refused("a replayed DPoP proof");
    }
    let link = daemon.guests.get(link_id);
    let Some(link) = link.filter(|link| remote::sha256(&host_key) == link.host_key_hash) else {
        return refused(UNKNOWN);
    };
    if !link.bind(&proven.thumbprint) {
        warn!(link = %link.id, "refused a second browser's key for a guest link");
        let why = "This link is open in another browser";
        return (
            403,
            json!({ "error": "access_denied", "error_description": why }),
        );
    }
    let mut answer = json!({
        "threadId": link.thread,
        "expiresAt": link.expires_at,
        "canSuggest": link.can_suggest,
    });
    if link.can_suggest {
        answer["canAttach"] = files::limits();
    }
    (200, answer)
}

/// Whether `GET /ws` on a stream the relay marked with link `link_id` opens: no ticket, and a
/// `DPoP` proof from the key that bound the link. The link, and a token that closes the
/// connection when `closing` closes or the link ends.
pub(super) fn admit(
    daemon: &Daemon,
    link_id: &str,
    request: &Request,
    closing: &CancellationToken,
) -> Result<(Arc<Link>, CancellationToken), (u16, serde_json::Value)> {
    if request.query("wsTicket").is_some() {
        return Err(refused("a guest opens its socket with its proof"));
    }
    let proven = request.proof_for("GET", None).map_err(refused)?;
    if !daemon.remote.first_use(&proven) {
        return Err(refused("a replayed DPoP proof"));
    }
    let Some(link) = daemon.guests.get(link_id) else {
        return Err(refused(UNKNOWN));
    };
    if !link.bound_to(&proven.thumbprint) {
        return Err(refused("a key this guest link isn't bound to"));
    }
    let connection = closes_with(&link.ended, closing);
    Ok((link, connection))
}

/// A token for one connection that `closing` or `ended` cancels, whichever comes first.
fn closes_with(ended: &CancellationToken, closing: &CancellationToken) -> CancellationToken {
    let connection = closing.child_token();
    let (ended, closes) = (ended.clone(), connection.clone());
    tokio::spawn(async move {
        tokio::select! {
            () = ended.cancelled() => closes.cancel(),
            () = closes.cancelled() => {}
        }
    });
    connection
}

/// Events and a snapshot with every field a guest must never get set to [`fixtures::SECRET`],
/// beside the transcript a guest does get, for the projection's tests here and in
/// [`crate::server::connection`] and [`crate::methods`].
#[cfg(test)]
pub(crate) mod fixtures {
    use parallax_protocol::{LoggedEvent, ParallaxEvent, RunId, ThreadSnapshot, TurnId};
    use serde_json::{Value, json};

    /// What every field a guest must never get holds.
    pub(crate) const SECRET: &str = "s3cr3t";

    /// Text a guest's transcript does show.
    pub(crate) const SHOWN: [&str; 6] = [
        "Hello from the owner",
        "The visible reply",
        "visible-tool-input",
        "visible tool output",
        "The visible result",
        "The opening message",
    ];

    const TIME: &str = "2026-11-22T16:00:00Z";

    /// Thread `thread`'s run record, every private field set.
    fn run(thread: RunId, other: RunId) -> Value {
        json!({
            "id": thread,
            "project": "01a0d349-6e00-7c9e-80e2-0426486a8cae",
            "prompt": SHOWN[5],
            "policy": "workspaceWrite",
            "status": "running",
            "backend": "s3cr3t-backend",
            "accountId": "acct-s3cr3t",
            "branch": "parallax/s3cr3t",
            "worktreePath": "/Users/s3cr3t-user/Library/Application Support/parallax/worktrees/app",
            "sessionId": "sess-s3cr3t",
            "error": "s3cr3t error",
            "orchestratorThread": other,
            "model": "s3cr3t-model",
            "pullRequests": ["https://github.com/o/s3cr3t/pull/1"],
            "createdAt": TIME,
            "updatedAt": TIME,
        })
    }

    /// The private things one turn on `thread` carries, and an event of `other`'s.
    pub(crate) fn events(thread: RunId, other: RunId) -> Vec<ParallaxEvent> {
        let turn = TurnId::generate();
        let items = json!([
            { "kind": "sessionStarted", "sessionId": "sess-s3cr3t", "model": "s3cr3t-model" },
            {
                "kind": "turnStarted", "turnId": turn, "text": SHOWN[0], "from": other,
                "threads": [other], "computers": ["s3cr3t-pc"]
            },
            { "kind": "turnStarted", "text": "s3cr3t hidden turn", "hidden": true },
            { "kind": "turnStarted", "text": "s3cr3t wake turn", "wake": true },
            { "kind": "reasoning", "text": "s3cr3t thinking" },
            { "kind": "text", "text": SHOWN[1] },
            { "kind": "toolCall", "callId": "toolu_1", "name": "Read", "input": { "path": SHOWN[2] } },
            { "kind": "toolResult", "callId": "toolu_1", "status": "ok", "output": SHOWN[3] },
            {
                "kind": "approvalRequested", "approvalId": "01a0f1c2-3d4e-7f50-8a61-7b8c9d0e1f21",
                "toolName": "Bash", "input": { "command": "cat ~/.ssh/s3cr3t" },
                "callId": "toolu_2", "alwaysAllow": ["Bash(s3cr3t:*)"], "expiresAt": TIME
            },
            {
                "kind": "secretRequested", "requestId": "01a0f701-4d5e-7f60-9b72-8c9d0e1f2a04",
                "label": "s3cr3t label", "reason": "s3cr3t reason", "placeholder": "s3cr3t"
            },
            {
                "kind": "subagent", "callId": "toolu_3", "agentType": "s3cr3t",
                "item": { "kind": "toolCall", "callId": "toolu_4", "name": "Bash",
                          "input": { "command": "s3cr3t" } }
            },
            { "kind": "notice", "detail": "s3cr3t notice" },
            { "kind": "warning", "detail": "s3cr3t warning" },
            {
                "kind": "turnFinished", "turnId": turn, "result": SHOWN[4],
                "sessionId": "sess-s3cr3t", "cursor": "s3cr3t-cursor"
            },
        ]);
        [
            json!({ "kind": "agent.started", "runId": thread, "run": run(thread, other) }),
            json!({ "kind": "agent.updated", "runId": thread, "state": {
                "status": "running", "accountId": "acct-s3cr3t", "backend": "s3cr3t-backend",
                "sessionId": "sess-s3cr3t", "error": "s3cr3t error", "model": "s3cr3t-model",
                "updatedAt": TIME
            } }),
            json!({ "kind": "agent.output", "runId": thread, "items": items }),
            json!({ "kind": "queue.updated", "runId": thread, "messages": [
                { "id": TurnId::generate(), "text": "queued s3cr3t", "images": 0, "threads": [other] }
            ] }),
            json!({ "kind": "agent.output", "runId": other, "items": [
                { "kind": "text", "text": "s3cr3t from another thread" }
            ] }),
        ]
        .into_iter()
        .map(|event| serde_json::from_value(event).expect("a known event"))
        .collect()
    }

    /// Thread `thread`'s snapshot with [`events`], its run record, its queued and attached runs,
    /// a waiting permission request, and a watched pull request.
    pub(crate) fn snapshot(thread: RunId, other: RunId) -> ThreadSnapshot {
        let logged: Vec<_> = events(thread, other)
            .into_iter()
            .enumerate()
            .map(|(seq, event)| LoggedEvent {
                seq: seq as u64 + 1,
                time: TIME.parse().unwrap(),
                project: None,
                event,
            })
            .collect();
        let request = logged[2].clone();
        let snapshot = json!({
            "seq": 9,
            "thread": run(thread, other),
            "runs": [{
                "id": TurnId::generate(), "status": "queued", "text": "queued s3cr3t run",
                "images": 0, "threads": [other], "from": other
            }],
            "events": logged,
            "more": false,
            "requests": [request],
            "watching": ["https://github.com/o/s3cr3t/pull/2"],
        });
        serde_json::from_value(snapshot).expect("a snapshot")
    }

    /// Whether `sent` holds nothing private: no [`SECRET`] and not `other`'s id.
    pub(crate) fn private_in(sent: &str, other: RunId) -> Vec<String> {
        let mut found = Vec::new();
        if let Some(at) = sent.find(SECRET) {
            let start = at.saturating_sub(40);
            found.push(sent[start..(at + 20).min(sent.len())].to_owned());
        }
        if sent.contains(&other.to_string()) {
            found.push(format!("another thread's id, {other}"));
        }
        found
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use parallax_protocol::framing::MAX_FRAME_BYTES;
    use parallax_protocol::jsonrpc::ErrorObject;
    use parallax_protocol::{ErrorKind, GuestSuggestionState, ParallaxEvent, RunId, TurnId};
    use tokio_util::sync::CancellationToken;

    use super::fixtures::{SHOWN, events, private_in};
    use super::{
        DRAFT_IDLE, Guests, LIFETIME, Link, MAX_LINKS, MAX_PIECES, MAX_READS, MAX_SENT,
        MAX_SUGGESTIONS, MAX_TEXT, READ_WINDOW, closes_with, derive, files, items, keep, linked,
        lock, new_link, orchestrator, said, with_files,
    };
    use crate::agents::store_error;
    use crate::server::Daemon;

    #[tokio::test]
    async fn a_guests_connection_closes_when_its_link_ends_or_its_listener_closes() {
        let (ended, closing) = (CancellationToken::new(), CancellationToken::new());
        let connection = closes_with(&ended, &closing);
        ended.cancel();
        tokio::time::timeout(Duration::from_secs(5), connection.cancelled())
            .await
            .expect("the link's end closes it");
        assert!(!closing.is_cancelled(), "and nothing else");
        let other = closes_with(&CancellationToken::new(), &closing);
        closing.cancel();
        assert!(other.is_cancelled(), "the listener's close does too");
    }

    #[test]
    fn the_secret_derives_two_unrelated_keys_the_same_way_each_time() {
        let secret = [7; 32];
        let (pass, host_key) = derive(&secret);
        assert_ne!(pass, host_key);
        assert_eq!(derive(&secret), (pass, host_key));
        assert_ne!(derive(&[8; 32]).0, pass);
        // RFC 5869 HKDF-SHA256 with no salt, as a browser's WebCrypto derives it.
        assert_eq!(
            crate::remote::hex(&pass),
            "59f3b2e085f02b97ccf4660f389658d0eaf136baaf17a572418345a52707d8d9"
        );
    }

    #[test]
    fn a_guest_gets_only_its_threads_transcript_and_no_private_field() {
        let (thread, other) = (RunId::generate(), RunId::generate());
        let shown: Vec<_> = events(thread, other)
            .iter()
            .flat_map(|event| items(event, thread))
            .collect();
        let sent = serde_json::to_string(&shown).unwrap();
        assert_eq!(private_in(&sent, other), Vec::<String>::new(), "{sent}");
        for text in SHOWN {
            assert!(sent.contains(text), "{text} in {sent}");
        }
        let kinds: Vec<_> = serde_json::to_value(&shown)
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["kind"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(
            kinds,
            [
                "turnStarted",
                "status",
                "turnStarted",
                "text",
                "toolCall",
                "toolResult",
                "turnFinished"
            ],
            "a permission request is dropped, not shown"
        );
        // The run record gives its opening message and nothing else.
        let opening = serde_json::to_value(items(&events(thread, other)[0], thread)).unwrap();
        assert_eq!(
            opening,
            serde_json::json!([{ "kind": "turnStarted", "text": "The opening message" }])
        );
    }

    #[test]
    fn an_opening_message_shows_a_guest_only_what_was_asked() {
        let (thread, other) = (RunId::generate(), RunId::generate());
        let shown = |prompt: String| {
            let mut events = events(thread, other);
            let ParallaxEvent::AgentStarted { run: Some(run), .. } = &mut events[0] else {
                panic!("a run starts first");
            };
            run.prompt = prompt;
            serde_json::to_value(items(&events[0], thread)).unwrap()
        };
        let opening = |text: &str| serde_json::json!([{ "kind": "turnStarted", "text": text }]);
        let asked = "Fix the tests.\n\nThen stop.";
        assert_eq!(shown(asked.to_owned()), opening(asked));
        assert_eq!(
            shown(linked::with_opening("My. Mac", other, asked)),
            opening(asked)
        );
        let nothing = serde_json::json!([]);
        assert_eq!(shown(linked::with_opening("Mac", other, "")), nothing);
        assert_eq!(shown(orchestrator::from_threads_prompt(&[other])), nothing);
        // A user's own message that starts the same way.
        let own = "This thread was started by an agent on my Mac.\n\nWhy?";
        assert_eq!(shown(own.to_owned()), opening(own));
    }

    #[test]
    fn a_message_from_an_agent_shows_a_guest_its_text() {
        let thread = RunId::generate();
        let shown = |text: &str| {
            let event = serde_json::json!({
                "kind": "agent.output", "runId": thread,
                "items": [{ "kind": "turnStarted", "text": text }],
            });
            serde_json::to_value(items(&serde_json::from_value(event).unwrap(), thread)).unwrap()
        };
        let sent = linked::with_sender("Mac", &RunId::generate().to_string(), "Go on:\n\nnow");
        assert_eq!(shown(&sent), shown("Go on:\n\nnow"));
        // A user's own message that starts the same way.
        for own in [
            "From an agent on my laptop I got this error. Can you look?",
            "From an agent on my laptop, in its thread about tests:\n\nit failed",
        ] {
            assert_eq!(shown(own)[0]["text"], own);
        }
    }

    #[test]
    fn a_messages_files_reach_a_guest_by_name_alone() {
        let listed = with_files(
            "Look",
            &[
                "/Users/owner/.parallax/uploads/01a0/notes.txt".to_owned(),
                "C:\\Users\\owner\\uploads\\01a1\\a b.pdf".to_owned(),
            ],
        );
        assert_eq!(
            said(&listed),
            "Look\n\nAttached files:\n- /notes.txt\n- /a b.pdf"
        );
        assert_eq!(
            said(&with_files("", &["/Users/owner/notes.txt".to_owned()])),
            "Attached files:\n- /notes.txt"
        );
        // A list the user wrote stays as it is.
        for text in ["Attached files:\n- one\n- two", "See Attached files:\n- /x"] {
            assert_eq!(said(text), text);
        }
    }

    /// A daemon with `hostedClient` as `on` says.
    async fn daemon(dir: &std::path::Path, on: bool) -> Arc<Daemon> {
        let daemon = Daemon::for_tests(dir, 10, Duration::from_secs(90));
        daemon
            .store
            .run(&CancellationToken::new(), move |db| {
                db.set_hosted_client(on).map_err(|e| store_error(&e))
            })
            .await
            .unwrap();
        daemon
    }

    #[tokio::test]
    async fn two_links_made_at_once_for_one_thread_leave_one_live() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = daemon(dir.path(), true).await;
        let thread = RunId::generate();
        // Both calls passed their checks before either kept its link, as two at once do.
        let (a, _) = new_link(thread, false, LIFETIME);
        let (b, _) = new_link(thread, false, LIFETIME);
        let (kept_a, kept_b) = tokio::join!(keep(&daemon, &a), keep(&daemon, &b));
        kept_a.unwrap();
        kept_b.unwrap();
        assert_eq!(daemon.guests.list().len(), 1);
        assert!(
            a.ended.is_cancelled() != b.ended.is_cancelled(),
            "the one replaced is closed"
        );
    }

    #[tokio::test]
    async fn a_link_kept_as_the_switch_turns_off_ends_at_once() {
        let dir = tempfile::tempdir().unwrap();
        // `create` read the switch on, then it turned off and `close_hosted` ended every link.
        let daemon = daemon(dir.path(), false).await;
        let (link, _) = new_link(RunId::generate(), false, LIFETIME);
        let refused = keep(&daemon, &link).await.unwrap_err();
        assert_eq!(
            refused.data.and_then(|data| data.get("kind").cloned()),
            Some(serde_json::to_value(ErrorKind::GuestRefused).unwrap())
        );
        assert!(daemon.guests.list().is_empty());
        assert!(link.ended.is_cancelled());
    }

    /// A link that takes suggestions.
    fn suggesting() -> Arc<Link> {
        new_link(RunId::generate(), true, LIFETIME).0
    }

    /// The files one link holds, in bytes.
    fn held(link: &Link) -> usize {
        lock(&link.state).held()
    }

    fn why<T: std::fmt::Debug>(refused: Result<T, ErrorObject>) -> String {
        refused.unwrap_err().message
    }

    /// Sends `bytes` as the file `name`, in pieces, and suggests a message with it.
    fn suggest_with(link: &Arc<Link>, name: &str, bytes: &[u8]) -> Result<TurnId, ErrorObject> {
        let mut draft = None;
        let mut offset = 0;
        for piece in bytes.chunks(256 * 1024) {
            draft = Some(link.attach(draft, name, offset, piece, 0)?);
            offset += piece.len() as u64;
        }
        Ok(link.suggest(String::new(), draft)?.id)
    }

    #[tokio::test]
    async fn a_file_in_pieces_waits_with_its_message_until_the_owner_answers() {
        let link = suggesting();
        let text = "é".repeat(1024 * 1024);
        let id = suggest_with(&link, "../notes.txt", text.as_bytes()).unwrap();
        let waiting = &link.view().suggestions[0];
        assert_eq!(waiting.files[0].name, "notes.txt");
        assert_eq!(waiting.files[0].size, text.len() as u64);

        // The owner reads it in slices, and nothing outside it.
        let mut read = Vec::new();
        while read.len() < text.len() {
            let slice = link.read_file(id, 0, read.len() as u64).unwrap();
            read.extend(crate::images::decode(&slice.data).unwrap());
        }
        assert_eq!(read, text.as_bytes());
        assert_eq!(link.read_file(id, 0, u64::MAX).unwrap().data, "");
        assert!(link.read_file(id, 1, 0).is_err());

        // An app that showed no files can't send it, and only one Send takes it.
        assert!(why(link.claim(id, 0)).contains("Update Parallax"));
        link.claim(id, 1).unwrap();
        assert!(link.claim(id, 1).is_err() && link.dismiss(id).is_err());
        link.settle(id, false);
        assert_eq!(held(&link), text.len(), "a send that failed keeps it");

        link.dismiss(id).unwrap();
        assert_eq!(held(&link), 0, "dismissing deletes its files");
        assert!(link.read_file(id, 0, 0).is_err() && link.claim(id, 1).is_err());
    }

    #[tokio::test]
    async fn a_guests_files_are_bounded_in_count_size_and_type() {
        let link = suggesting();
        let piece = vec![b'a'; 256 * 1024];
        assert!(why(link.attach(None, "a.html", 0, b"<p>", 0)).contains("plain text"));
        assert!(
            link.attach(None, "a.txt", 0, &[&piece[..], b"x"].concat(), 0)
                .is_err()
        );
        assert!(why(suggest_with(&link, "a.png", b"<svg>")).contains("a.png isn't"));
        assert_eq!(held(&link), 0, "a file that isn't what it says is dropped");

        let mut draft = None;
        for _ in 0..files::MAX_FILES {
            draft = Some(link.attach(draft, "a.txt", 0, b"x", 0).unwrap());
        }
        assert!(why(link.attach(draft, "a.txt", 0, b"x", 0)).contains("at most 4"));
        // A piece out of order, or for a draft a later one replaced.
        assert!(link.attach(draft, "a.txt", 7, b"x", 0).is_err());
        let next = link.attach(None, "a.txt", 0, b"x", 0).unwrap();
        assert!(link.attach(draft, "a.txt", 1, b"x", 0).is_err());
        assert!(link.suggest("text".to_owned(), draft).is_err());
        link.suggest("text".to_owned(), Some(next)).unwrap();

        let most = vec![b'a'; files::MAX_BYTES];
        assert!(why(suggest_with(&link, "a.txt", &[&most[..], b"x"].concat())).contains("10 MB"));
        for _ in 0..2 {
            suggest_with(&link, "a.txt", &most).unwrap();
        }
        assert!(why(suggest_with(&link, "a.txt", &most)).contains("too many files"));
        let full = files::MAX_HELD_BYTES;
        assert!(
            why(suggesting().attach(None, "a.txt", 0, &piece, full)).contains("can't take more")
        );
    }

    #[test]
    fn a_waiting_message_is_the_text_its_owner_reads() {
        let link = suggesting();
        let kept = link
            .suggest("Look\u{200b}\r\nhere".to_owned(), None)
            .unwrap();
        assert_eq!(kept.text, "Look\nhere");
        assert_eq!(link.claim(kept.id, 0).unwrap().text, kept.text);
        assert!(link.suggest("\u{200b}\u{1}".to_owned(), None).is_err());
        assert!(why(link.suggest("Attached files:\n- /a".to_owned(), None)).contains("lists"));
    }

    #[test]
    fn every_links_messages_fit_in_one_answer() {
        let guests = Guests::new(LIFETIME);
        // Each quote takes two bytes in JSON.
        let most = "\"".repeat(MAX_TEXT / 2);
        for _ in 0..MAX_LINKS {
            let link = suggesting();
            assert!(why(link.suggest(format!("{most}a"), None)).contains("64 KB"));
            for _ in 0..MAX_SUGGESTIONS {
                link.suggest(most.clone(), None).unwrap();
            }
            lock(&guests.links).insert(link.id.clone(), link);
        }
        let list = serde_json::to_vec(&guests.list()).unwrap();
        // Room for the names of their files.
        assert!(list.len() < MAX_FRAME_BYTES - (1 << 20), "{}", list.len());
    }

    #[tokio::test]
    async fn a_link_that_ends_drops_its_messages_and_files_and_takes_no_more() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = daemon(dir.path(), true).await;
        let link = suggesting();
        keep(&daemon, &link).await.unwrap();
        let id = suggest_with(&link, "a.txt", b"waiting").unwrap();
        let draft = link.attach(None, "b.txt", 0, b"draft", 0).unwrap();
        assert_eq!(held(&link), "waiting".len() + "draft".len());
        super::end(&daemon, &link.id, "a test ended it");
        assert_eq!(held(&link), 0);
        assert!(link.claim(id, 1).is_err());
        assert!(link.attach(Some(draft), "b.txt", 5, b"more", 0).is_err());
        assert!(link.suggest("late".to_owned(), None).is_err());
        assert_eq!(held(&link), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_draft_no_message_took_is_dropped() {
        let link = suggesting();
        let draft = link.attach(None, "a.txt", 0, b"one", 0).unwrap();
        tokio::time::sleep(DRAFT_IDLE / 2).await;
        link.attach(Some(draft), "a.txt", 3, b"two", 0).unwrap();
        tokio::time::sleep(DRAFT_IDLE * 3 / 4).await;
        assert_eq!(held(&link), 6, "each piece starts the wait again");
        tokio::time::sleep(DRAFT_IDLE).await;
        assert_eq!(held(&link), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_guest_hears_what_became_of_each_message() {
        use GuestSuggestionState::{Dismissed, Sent, Waiting};
        let link = suggesting();
        let stop = CancellationToken::new();
        let mine = async |after| {
            let result = link.suggestions(after, &stop).await;
            let states: Vec<_> = result.suggestions.iter().map(|s| s.state).collect();
            (result.version, states)
        };
        let first = link.suggest("first".to_owned(), None).unwrap().id;
        let second = link.suggest("second".to_owned(), None).unwrap().id;
        let (version, states) = mine(None).await;
        assert_eq!(states, [Waiting, Waiting]);
        // With nothing new it answers the same after a while, and at once when something is.
        assert_eq!(mine(Some(version)).await, (version, states));
        let (heard, ()) = tokio::join!(mine(Some(version)), async {
            link.dismiss(first).unwrap();
        });
        assert_eq!(heard.1, [Dismissed, Waiting]);
        link.claim(second, 0).unwrap();
        link.settle(second, true);
        assert_eq!(mine(None).await.1, [Dismissed, Sent]);
        assert!(
            link.view().suggestions.is_empty(),
            "the owner has none left"
        );
        // The next message forgets the dismissed ones, and only the last few sent are kept.
        for _ in 0..=MAX_SENT {
            let id = link.suggest("more".to_owned(), None).unwrap().id;
            link.claim(id, 0).unwrap();
            link.settle(id, true);
        }
        assert_eq!(mine(None).await.1, [Sent; MAX_SENT]);
    }

    #[tokio::test(start_paused = true)]
    async fn pieces_of_files_have_a_limit_of_their_own() {
        let link = suggesting();
        assert!((0..MAX_PIECES).all(|_| link.take_piece()) && !link.take_piece());
        assert!((0..MAX_READS).all(|_| link.take_read()) && !link.take_read());
        tokio::time::sleep(READ_WINDOW).await;
        assert!(link.take_piece() && link.take_read());
    }
}
