//! Account sign-in (0091): a client signed in to this host's account gets a session without a
//! pairing code, once one of the user's devices approved its key.
//!
//! - `POST /api/auth/account`: a Clerk token, with a `DPoP` proof bound to it, only while `relay`
//!   is on. [`crate::clerk`] checks the token, that it is this host's account's, and that it is
//!   fresh by this computer's clock. An approved key gets a session as pairing gives, a removed
//!   one is refused, and any other joins by itself with an [`AccountProof`] ([`join`]), or starts a
//!   request, or finds its own, which waits for approval.
//! - `POST /api/auth/approval`: the request's next step, with a proof from the same key. The
//!   client sends its random value once, and the host answers with its own, which it committed to
//!   in its first answer, so both show the same [`remote::approval_code`] and neither picked its
//!   value after seeing the other's. Once a device approves the request (`access/approve`), the
//!   client's next call gets its session. With `wait`, a call holds for up to
//!   [`remote::APPROVAL_WAIT`] until that happens. With `allow`, the device named by the setup
//!   command approves its own request ([`Access::setup_started`]), unless it is the hosted client's
//!   (0108). No other client's Allow counts, since nothing it holds tells it from a client with a
//!   caught token. With `deny`, a client drops its own request.
//!
//! One request waits at a time, at most [`MAX_REQUESTS`] start an hour, and each lapses after
//! [`remote::REQUEST_LIFETIME`]. A new one doesn't replace a waiting one unless the user denies
//! it, so nobody can wear the user down with prompts. The hourly counts, setup codes' runs among
//! them, and the waiting request are kept in `host_settings.account_limits` ([`persist`]), so a
//! restart resets none of it.
//!
//! The host keeps the approved and removed client keys and the account's approved host ids, and
//! approved clients copy them between hosts (`access/merge`). A removed key is never approved
//! again, so the lists merge with no clock. A removal also goes straight to the account's other
//! online hosts, signed by this host's key and carried by the relay, which can't forge one
//! ([`remove`], [`receive_statement`]). Read-only keys (`access/setReadOnly`) are a list of their
//! own that merges the same way: nothing takes a key off, so no merge, removal, or compromised
//! host can raise a device.
//!
//! A computer's key can't be replaced as a device's can, so removing one has to be reversible, and
//! `host_removals` (0115) says which came last: a count per computer, odd while it's removed, that
//! goes up as the user removes it or sets it up again and never when lists are copied. The higher
//! count wins a merge, and a side that's behind on a computer has what it says of that computer
//! ignored, so one that was off during a removal can't undo it. A removal goes to the account's
//! other online hosts as a device's does, and each ends the computer's agents' sessions.
//!
//! Devices and computers join by themselves (0116) unless `requireApproval` is on, which removing
//! one or making it read-only does, so the same person can't come back under a new key, or the user
//! signed out on this computer (`access/signOut`). Those are
//! `joined_clients` and `joined_hosts`, which no client copies: each host judges for itself. Before
//! one joins, every other host the relay lists as online must have said what it removed, on this
//! relay connection ([`everyone_answered`]). One that's silent, as a plxd from before 0116 is, leaves
//! it to a code. The hosts tell each other in signed [`Report`]s, at the pace of
//! [`crate::relay::reports`]: a trusted host's removals are kept, and any other's only turn
//! `requireApproval` on.
//!
//! - `POST /api/auth/peer` (0101): another of the user's computers, with a `DPoP` proof from its
//!   host key and no Clerk token, only while `agentWork` is on, when the key's thumbprint is in the
//!   approved or joined hosts and neither removed nor refused here. It gets an ordinary session named
//!   "`<name>` agents", replacing its earlier one, so Settings lists one per computer and revokes
//!   it there. plxd keeps the token in memory, and asks again after a restart.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    AccessMergeParams, AccessRequest, AccessState, AccountProof, JoinedClient,
};
use parallax_store::Store;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::{Notify, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};

use super::{
    HOSTED_OFF, HOUR, Made, Request, StoredSession, clean_name, host_key, host_name, hosted_on,
    lock, new_session, read_sessions, refused, routes, write_sessions,
};
use crate::agents::store_error;
use crate::clerk;
use crate::remote::{self, Ask, Proven, Report};
use crate::server::Daemon;

/// At most this many new devices' requests start an hour (0091).
pub(crate) const MAX_REQUESTS: usize = 5;

/// How many keys or computers each list takes from other computers. An account has at most 10
/// computers, so it's far more than a user removes, and no computer can fill the store.
const MAX_TOLD: usize = 200;

/// How far past this computer's count of a computer's removals (0115) another's word takes it. No
/// user is ever that far ahead, and at the highest count nothing could be set up again.
const MAX_LEAP: u32 = 100;

/// How long past [`crate::server::Config::join_settle`] something that would join waits for the
/// account's other computers to answer.
const ANSWER_WAIT: Duration = Duration::from_secs(3);

/// How old the relay's list of who's online may be while something that would join waits. The first
/// look reads a new one.
const ONLINE_FRESH: Duration = Duration::from_secs(2);

/// How many computers this one decides about at once, and how long it waits before it looks at one
/// again that can't join yet: a minute, then twice as long each time, up to this.
const MAX_MEETINGS: usize = 16;
const MAX_MEETING_WAIT: Duration = Duration::from_mins(30);

/// Who may sign in with the account, as `host_settings.account_access` keeps it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Lists {
    pub approved_clients: BTreeSet<String>,
    pub removed_clients: BTreeSet<String>,
    approved_hosts: BTreeSet<String>,
    /// Those added with Allow alone, which clients take no lists from.
    #[serde(default)]
    allowed_hosts: BTreeSet<String>,
    /// The read-only keys. Any other has full access. Nothing takes a key off, a removal included.
    #[serde(default)]
    pub read_only_clients: BTreeSet<String>,
    /// How often each computer was removed and added back (0115): odd while it's removed, when it's
    /// in neither list above. A computer not here was never removed.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    host_removals: BTreeMap<String, u32>,
    /// The computers whose agents' session the user revoked here (0101). This host's alone, so
    /// merges leave it, and turning `agentWork` off forgets it.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    refused_peers: BTreeSet<String>,
    /// The devices that joined by themselves (0116), by key. Never one that's approved or removed.
    /// This host's alone, as is everything below, so merges leave it.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    joined_clients: BTreeMap<String, Joined>,
    /// The computers trusted on their proof (0116), those added with Allow alone among them, each
    /// with the device its proof named. That device's removal or read-only mark ends it.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    joined_hosts: BTreeMap<String, Option<String>>,
    /// The read-only keys that are browsers', as far as any computer trusted here knows. They start
    /// read-only (0108), so they're no reason to require approval.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    browsers: BTreeSet<String>,
    /// The read-only keys the user made so, here or on a computer trusted here. That counts for more
    /// than what another computer says is a browser's.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    made_read_only: BTreeSet<String>,
    /// The user turned `requireApproval` on here.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    switched_on: bool,
    /// Why it's on otherwise: what was removed or made read-only since the user last turned it off
    /// here. A plxd from before 0116 kept none, and then everything limited here is one
    /// ([`read_lists`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reasons: Option<BTreeSet<Limit>>,
    /// What's limited here on the word of computers that don't require approval, so it's no reason
    /// to. One that does turns it into one.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    harmless: BTreeSet<Limit>,
    /// What computers that aren't trusted here say they limited. It isn't limited here for that, but
    /// each is a reason to require approval once.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    heeded: BTreeSet<Limit>,
    /// The user signed out of the account on this computer, whose app has no switch for
    /// `requireApproval` then, so no proof lets anything in until someone signs in here again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    signed_out: bool,
    /// This computer's own proof, and the account it's for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    own_proof: Option<(AccountProof, Account)>,
}

/// Something the user took from a device or a computer, whose holder may still be signed in.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Limit {
    /// The key was removed.
    Removed(String),
    /// The key was made read-only.
    ReadOnly(String),
    /// The computer was removed, at this count (0115).
    Host(String, u32),
}

/// A device that joined by itself, as the user's other devices show it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Joined {
    name: String,
    at: String,
    /// The computer it says it runs on, by relay id, if its proof named one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    computer: Option<String>,
}

impl Lists {
    /// Whether this computer vouches for the one with relay id `id`: it joined, or it was approved.
    /// Allow alone isn't proof of the computer's identity (0091), and a stale list can carry both
    /// marks, in which case the restriction still wins.
    pub(super) fn trusts_host(&self, id: &str) -> bool {
        self.joined_hosts.contains_key(id)
            || (self.approved_hosts.contains(id) && !self.allowed_hosts.contains(id))
    }

    /// Whether the user let the computer with relay id `id` in here at all, Allow alone included.
    fn knows_host(&self, id: &str) -> bool {
        self.approved_hosts.contains(id) || self.joined_hosts.contains_key(id)
    }

    /// Whether a new device or computer needs the user's Allow here (0116): the user turned that on,
    /// or something was removed or made read-only since they last turned it off, since the person
    /// holding it may still be signed in.
    pub(super) fn requires_approval(&self) -> bool {
        let counts =
            |limit: &Limit| !matches!(limit, Limit::ReadOnly(key) if self.is_browsers(key));
        self.switched_on || self.reasons.iter().flatten().any(counts)
    }

    /// Whether the read-only key `key` started so, as a browser's.
    fn is_browsers(&self, key: &str) -> bool {
        self.browsers.contains(key) && !self.made_read_only.contains(key)
    }

    /// Makes `key` read-only for the user, which requires approval even if another computer said
    /// before that it's a browser's.
    fn make_read_only(&mut self, key: String) {
        self.read_only_clients.insert(key.clone());
        if self.made_read_only.insert(key.clone()) {
            self.require_for(Limit::ReadOnly(key));
        }
    }

    /// Whether a device or a computer may join by its proof here at all (0116).
    fn takes_proofs(&self) -> bool {
        !self.requires_approval() && !self.signed_out
    }

    /// Everything removed or read-only here.
    fn limited(&self) -> BTreeSet<Limit> {
        let removed = self.removed_clients.iter().cloned().map(Limit::Removed);
        let read_only = self.read_only_clients.iter().cloned().map(Limit::ReadOnly);
        let hosts = self.removed_hosts().into_iter();
        let hosts = hosts.map(|(id, removals)| Limit::Host(id, removals));
        removed.chain(read_only).chain(hosts).collect()
    }

    /// Requires approval because of `limit`.
    fn require_for(&mut self, limit: Limit) {
        let reasons = self.reasons.get_or_insert_default();
        if reasons.len() < MAX_TOLD {
            reasons.insert(limit);
        } else {
            // Past that many, which ones they are no longer matters.
            self.switched_on = true;
        }
    }

    /// Requires approval for each of `told`, which a computer that requires it says is limited,
    /// unless this one knew: `known` was limited here before. `trusted` is whether that computer is.
    fn require_for_news(&mut self, told: BTreeSet<Limit>, known: &BTreeSet<Limit>, trusted: bool) {
        let limited = self.limited();
        for limit in told {
            // Removed again or set up again since.
            let past = matches!(&limit, Limit::Host(id, n) if *n < self.removals(id));
            let knew = known.contains(&limit) || self.heeded.contains(&limit);
            let harmless = self.harmless.remove(&limit);
            if past || knew && !harmless {
                continue;
            }
            if !limited.contains(&limit) {
                // Past that many, a stranger counts only on what's about something let in here, or it
                // could say so many that some always look new. A trusted computer counts each time.
                if self.heeded.len() < MAX_TOLD || self.is_about_ours(&limit) {
                    self.heeded.insert(limit.clone());
                } else if !trusted {
                    continue;
                }
            }
            self.require_for(limit);
        }
    }

    /// Whether `limit` is on a device or a computer that's let in here.
    fn is_about_ours(&self, limit: &Limit) -> bool {
        match limit {
            Limit::Removed(key) | Limit::ReadOnly(key) => {
                self.approved_clients.contains(key) || self.joined_clients.contains_key(key)
            }
            Limit::Host(id, _) => self.knows_host(id),
        }
    }

    /// The computer `id` as removed once more than it is here.
    fn removed_once_more(&self, id: &str) -> Limit {
        let removals = self.removals(id);
        let more = if remote::is_removed(removals) { 2 } else { 1 };
        Limit::Host(id.to_owned(), removals.saturating_add(more))
    }

    /// `requireApproval`, as the user switches it. Off, nothing limited so far is a reason for it
    /// anymore.
    fn switch_approval(&mut self, on: bool) {
        self.switched_on = on;
        if !on {
            self.reasons = Some(BTreeSet::new());
            self.harmless.clear();
        }
    }

    /// Whether the device with key `thumbprint` has full access: approved or joined, and neither
    /// removed nor read-only.
    pub(super) fn trusts_client(&self, thumbprint: &str) -> bool {
        self.lets_in(thumbprint) && !self.read_only_clients.contains(thumbprint)
    }

    /// Whether the device with key `thumbprint` may sign in without asking.
    pub(super) fn lets_in(&self, thumbprint: &str) -> bool {
        (self.approved_clients.contains(thumbprint) || self.joined_clients.contains_key(thumbprint))
            && !self.removed_clients.contains(thumbprint)
    }

    /// Whether the device with key `thumbprint` was removed or made read-only.
    fn limits(&self, thumbprint: &str) -> bool {
        self.removed_clients.contains(thumbprint) || self.read_only_clients.contains(thumbprint)
    }

    /// Whether the computer `id`, whose proof names the device `device`, joins by itself (0116).
    /// One added with Allow alone does too, and is then trusted here. A removed one stays removed,
    /// and so does the computer of a device the user removed or limited.
    fn joins(&self, id: &str, device: Option<&str>) -> bool {
        self.takes_proofs() && self.may_join(id, device)
    }

    /// [`Self::joins`], for a computer that `device` itself vouches for in a session with full
    /// access: that device may add any computer here, so no more approval is needed.
    fn may_join(&self, id: &str, device: Option<&str>) -> bool {
        // One that joined before it had an app is tied to the app's key now.
        let untied = device.is_some() && self.joined_hosts.get(id) == Some(&None);
        !self.signed_out
            && !remote::is_removed(self.removals(id))
            && (untied || !self.trusts_host(id))
            && !device.is_some_and(|device| self.limits(device))
    }

    /// How often the computer `id` was removed and added back.
    fn removals(&self, id: &str) -> u32 {
        self.host_removals.get(id).copied().unwrap_or(0)
    }

    /// Removes the computer `id`. Removing one already removed counts again, so it also beats a
    /// return this host hasn't heard of.
    fn remove_host(&mut self, id: &str) {
        let removals = self.removals(id);
        let next = removals.saturating_add(if remote::is_removed(removals) { 2 } else { 1 });
        self.count(id, next);
    }

    /// Takes `removals` as the computer `id`'s count, and forgets what these lists said of it at a
    /// lower one. That includes a refusal of its agents here: the count refuses them while it's
    /// removed, and setting it up again lets them back in.
    fn count(&mut self, id: &str, removals: u32) {
        self.host_removals.insert(id.to_owned(), removals);
        self.approved_hosts.remove(id);
        self.allowed_hosts.remove(id);
        self.joined_hosts.remove(id);
        self.refused_peers.remove(id);
    }

    /// The computers that are removed now, each with its count.
    fn removed_hosts(&self) -> BTreeMap<String, u32> {
        let removed = self.host_removals.iter();
        removed
            .filter(|(_, removals)| remote::is_removed(**removals))
            .map(|(id, removals)| (id.clone(), *removals))
            .collect()
    }

    /// Adds `other`'s entries. A key removed on either side ends up removed and not approved. A
    /// key read-only on either side ends up read-only, and a removal doesn't touch that list. A
    /// computer counts as the side with the higher count of its removals has it, and as either has
    /// it when they're level.
    fn merge(&mut self, mut other: Self) {
        self.approved_clients.extend(other.approved_clients);
        self.removed_clients.extend(other.removed_clients);
        for (id, removals) in &other.host_removals {
            if *removals > self.removals(id) {
                self.count(id, *removals);
            }
        }
        let counts = |id: &String| {
            let ours = self.removals(id);
            !remote::is_removed(ours) && other.host_removals.get(id).copied().unwrap_or(0) == ours
        };
        other.approved_hosts.retain(counts);
        other.allowed_hosts.retain(counts);
        self.approved_hosts.extend(other.approved_hosts);
        self.allowed_hosts.extend(other.allowed_hosts);
        self.read_only_clients.extend(other.read_only_clients);
        let removed = &self.removed_clients;
        self.approved_clients.retain(|key| !removed.contains(key));
        let approved = &self.approved_clients;
        self.joined_clients
            .retain(|key, _| !removed.contains(key) && !approved.contains(key));
    }

    /// Forgets the computers that joined with a device since removed or made read-only. Their
    /// lists would otherwise count, and could approve that device's next key everywhere.
    fn drop_limited(&mut self) {
        let mut joined = std::mem::take(&mut self.joined_hosts);
        joined.retain(|_, device| !device.as_deref().is_some_and(|device| self.limits(device)));
        self.joined_hosts = joined;
    }

    /// Merges `other`, from a computer trusted here or an app. What it limits is a reason to require
    /// approval here if it's news, unless it's `harmless`: that isn't required where it comes from.
    fn take(&mut self, mut other: Self, harmless: bool) {
        for (id, removals) in &mut other.host_removals {
            let most = self.removals(id).saturating_add(MAX_LEAP);
            if *removals > most {
                // Whether it's removed is in the lowest bit.
                *removals = most - (most ^ *removals) % 2;
            }
        }
        let (known, told) = (self.limited(), other.limited());
        self.trim(&mut other);
        self.browsers.append(&mut other.browsers);
        self.made_read_only.append(&mut other.made_read_only);
        self.merge(other);
        if harmless {
            let limited = self.limited();
            let news = told.difference(&known).filter(|l| limited.contains(l));
            self.harmless.extend(news.cloned());
        } else {
            self.require_for_news(told, &known, true);
        }
    }

    /// What a computer that isn't trusted here says it limits, `other`. It may be a fake one, or the
    /// new one of someone whose device was removed, so nothing is limited here for it. But the user
    /// may have removed something there, so approval is required from now on.
    fn heed(&mut self, other: &Self) {
        let mut told = other.limited();
        told.retain(|limit| !matches!(limit, Limit::ReadOnly(key) if other.is_browsers(key)));
        // Whatever count it names, a computer it removed is one thing until that changes here.
        let told = told.into_iter().map(|limit| match limit {
            Limit::Host(id, n) if n > self.removals(&id) => self.removed_once_more(&id),
            limit => limit,
        });
        let told = told.collect();
        let known = self.limited();
        self.require_for_news(told, &known, false);
    }

    /// Leaves out of `other` what would take a list here past [`MAX_TOLD`]. What it says of a device
    /// or computer that's let in here always counts.
    fn trim(&self, other: &mut Self) {
        let known = |key: &String| {
            self.approved_clients.contains(key) || self.joined_clients.contains_key(key)
        };
        let room = |ours: usize| {
            let mut left = MAX_TOLD.saturating_sub(ours);
            move || {
                let fits = left > 0;
                left = left.saturating_sub(1);
                fits
            }
        };
        let mut more = room(self.removed_clients.len());
        let ours = &self.removed_clients;
        other
            .removed_clients
            .retain(|key| ours.contains(key) || known(key) || more());
        let mut more = room(self.read_only_clients.len());
        let ours = &self.read_only_clients;
        other
            .read_only_clients
            .retain(|key| ours.contains(key) || known(key) || more());
        let read_only = &other.read_only_clients;
        other.browsers.retain(|key| read_only.contains(key));
        other.made_read_only.retain(|key| read_only.contains(key));
        let mut more = room(self.host_removals.len());
        other
            .host_removals
            .retain(|id, _| self.host_removals.contains_key(id) || self.knows_host(id) || more());
    }
}

/// The approvals waiting, in memory, and a version that changes with them and the stored lists.
#[derive(Debug)]
pub(crate) struct Access {
    state: Mutex<State>,
    version: watch::Sender<u64>,
    /// The computers that showed a proof, by relay id, while this one decides about them ([`meet`]).
    meetings: Mutex<HashMap<String, Meeting>>,
    /// The computers that were online but hadn't answered when something would have joined here,
    /// each with its name ([`everyone_answered`]).
    unanswered: Mutex<BTreeMap<String, String>>,
}

/// A computer that showed a proof.
#[derive(Debug)]
struct Meeting {
    /// The last one it showed, and how many came before that.
    proof: AccountProof,
    earlier: u64,
    /// Wakes the task that decides, as another comes.
    shown: Arc<Notify>,
}

impl Default for Access {
    fn default() -> Self {
        Self {
            state: Mutex::default(),
            version: watch::Sender::new(0),
            meetings: Mutex::default(),
            unanswered: Mutex::default(),
        }
    }
}

/// What waits and what counts, by this computer's clock, as [`persist`] keeps it.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    /// A new device's request, while it waits.
    #[serde(default)]
    pending: Option<Pending>,
    /// When requests started, within the last hour.
    #[serde(default)]
    started: VecDeque<jiff::Timestamp>,
    /// When setup codes' SPAKE2 runs started, within the last hour.
    #[serde(default)]
    setup_runs: VecDeque<jiff::Timestamp>,
    /// The name of the device the latest setup code approved.
    #[serde(skip)]
    setup_approved: Option<String>,
    /// The device named for the waiting setup code, and when that code lapses. A setup command is
    /// the one way from a device to a new computer that the relay can't touch.
    #[serde(skip)]
    setup_device: Option<(String, jiff::Timestamp)>,
}

/// A new device's request.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pending {
    id: String,
    /// The `DPoP` key thumbprint it is for.
    thumbprint: String,
    name: String,
    host_value: [u8; remote::APPROVAL_VALUE_BYTES],
    /// The client's value, once it sent it. Only then does the request have a code.
    client_value: Option<[u8; remote::APPROVAL_VALUE_BYTES]>,
    expires_at: jiff::Timestamp,
    /// A device approved it, so the client's next call gets its session.
    approved: bool,
    /// A sign-in for it came through the hosted client (0108), so its Allow is read-only unless
    /// the approver says otherwise.
    #[serde(default)]
    hosted: bool,
}

/// The hour [`MAX_REQUESTS`] and [`super::MAX_SETUP_RUNS`] are counted in.
fn hour() -> jiff::SignedDuration {
    jiff::SignedDuration::try_from(HOUR).unwrap_or_default()
}

/// Counts one more start in `starts` at `now`, unless `max` started within the hour.
fn count_start(starts: &mut VecDeque<jiff::Timestamp>, max: usize, now: jiff::Timestamp) -> bool {
    while starts
        .front()
        .is_some_and(|at| now.duration_since(*at) >= hour())
    {
        starts.pop_front();
    }
    if starts.len() >= max {
        return false;
    }
    starts.push_back(now);
    true
}

/// Where a request stands for the client that made it.
#[derive(Debug, PartialEq, Eq)]
enum Step {
    /// Approved: a session, named so, and whether the request came through the hosted client.
    Approved(String, bool),
    /// Still waiting, with the host's value once the client sent its own.
    Waiting(Option<[u8; remote::APPROVAL_VALUE_BYTES]>),
}

impl Access {
    /// Marks a change, for `access/get` callers waiting on one.
    fn changed(&self) {
        self.version.send_modify(|version| *version += 1);
    }

    /// The state, with a lapsed request dropped.
    fn live(&self) -> std::sync::MutexGuard<'_, State> {
        let mut state = lock(&self.state);
        if state
            .pending
            .as_ref()
            .is_some_and(|p| jiff::Timestamp::now() >= p.expires_at)
        {
            state.pending = None;
            self.changed();
        }
        state
    }

    /// Starts a request for `thumbprint`, named `name`, or finds the one it has: its id and the
    /// host's commitment. A `hosted` sign-in marks the request the hosted client's, for good.
    fn start(
        &self,
        thumbprint: &str,
        name: &str,
        hosted: bool,
    ) -> Result<(String, String), &'static str> {
        let mut state = self.live();
        if state
            .setup_device
            .as_ref()
            .is_some_and(|(device, until)| device != thumbprint && jiff::Timestamp::now() < *until)
        {
            return Err("this computer is waiting for another of your devices");
        }
        if let Some(pending) = &mut state.pending {
            if pending.thumbprint != thumbprint {
                return Err("another device's request is waiting");
            }
            let marked = hosted && !pending.hosted;
            pending.hosted |= hosted;
            let found = (
                pending.id.clone(),
                remote::approval_commitment(&pending.host_value),
            );
            drop(state);
            if marked {
                self.changed();
            }
            return Ok(found);
        }
        let now = jiff::Timestamp::now();
        if !count_start(&mut state.started, MAX_REQUESTS, now) {
            return Err("too many new devices asked this hour");
        }
        let mut host_value = [0; remote::APPROVAL_VALUE_BYTES];
        getrandom::fill(&mut host_value).map_err(|_| "no random numbers")?;
        let id = remote::random_token(16);
        let lifetime = jiff::SignedDuration::try_from(remote::REQUEST_LIFETIME).unwrap_or_default();
        state.pending = Some(Pending {
            id: id.clone(),
            thumbprint: thumbprint.to_owned(),
            name: name.to_owned(),
            host_value,
            client_value: None,
            expires_at: now + lifetime,
            approved: false,
            hosted,
        });
        drop(state);
        self.changed();
        Ok((id, remote::approval_commitment(&host_value)))
    }

    /// The next step of request `id` for the key `thumbprint`, taking the client's `value` the
    /// first time it comes. An approved request is used up by the step that hands out its session.
    fn step(&self, id: &str, thumbprint: &str, value: Option<&[u8]>) -> Result<Step, &'static str> {
        let mut state = self.live();
        let Some(pending) = state
            .pending
            .as_mut()
            .filter(|p| p.id == id && p.thumbprint == thumbprint)
        else {
            return Err("no such request: it lapsed, was denied, or is another key's");
        };
        let mut changed = false;
        if let Some(value) = value {
            let value: [u8; remote::APPROVAL_VALUE_BYTES] =
                value.try_into().map_err(|_| "a bad value")?;
            match pending.client_value {
                None => {
                    pending.client_value = Some(value);
                    changed = true;
                }
                Some(kept) if kept == value => {}
                // A second value would let the client pick one after seeing the host's.
                Some(_) => return Err("the request already has another value"),
            }
        }
        let step = if pending.approved {
            let approved = Step::Approved(pending.name.clone(), pending.hosted);
            state.pending = None;
            changed = true;
            approved
        } else {
            Step::Waiting(pending.client_value.map(|_| pending.host_value))
        };
        drop(state);
        if changed {
            self.changed();
        }
        Ok(step)
    }

    /// Whether request `id` waits for the key `thumbprint`, and if so, whether it came through the
    /// hosted client.
    fn owns(&self, id: &str, thumbprint: &str) -> Option<bool> {
        self.live()
            .pending
            .as_ref()
            .filter(|p| p.id == id && p.thumbprint == thumbprint)
            .map(|p| p.hosted)
    }

    /// The key request `id` asks for, and whether it came through the hosted client, if it waits
    /// and has a code to compare.
    fn approvable(&self, id: &str) -> Result<(String, bool), &'static str> {
        let state = self.live();
        match state.pending.as_ref().filter(|p| p.id == id) {
            Some(pending) if pending.client_value.is_some() => {
                Ok((pending.thumbprint.clone(), pending.hosted))
            }
            Some(_) => Err("the request has no code yet"),
            None => Err("no such request: it lapsed or was denied"),
        }
    }

    /// The name on request `id`, if `thumbprint` is the device named for the waiting setup code,
    /// and the request is that key's and has a code to compare.
    fn named_device(&self, id: &str, thumbprint: &str) -> Option<String> {
        let state = self.live();
        let (device, until) = state.setup_device.as_ref()?;
        if device != thumbprint || jiff::Timestamp::now() >= *until {
            return None;
        }
        state
            .pending
            .as_ref()
            .filter(|p| p.id == id && p.thumbprint == thumbprint && p.client_value.is_some())
            .map(|p| p.name.clone())
    }

    /// Marks the request for `thumbprint` approved, so its client's next step gets a session.
    fn mark_approved(&self, thumbprint: &str) {
        let mut state = self.live();
        if let Some(pending) = state
            .pending
            .as_mut()
            .filter(|p| p.thumbprint == thumbprint)
        {
            pending.approved = true;
        }
        drop(state);
        self.changed();
    }

    /// Drops the request waiting for a key in `removed`, approved or not, so a removed device
    /// can't take a session it was approved for before the removal.
    fn drop_removed(&self, removed: &BTreeSet<String>) {
        let mut state = self.live();
        if state
            .pending
            .as_ref()
            .is_some_and(|p| removed.contains(&p.thumbprint))
        {
            state.pending = None;
        }
    }

    /// Marks the waiting request approved if its key is in `approved`, as when another computer's
    /// Allow reaches here through `access/merge`. That key would get a session by signing in now,
    /// so this grants nothing new, and the request ends without a prompt of its own.
    fn approve_listed(&self, approved: &BTreeSet<String>) {
        if let Some(pending) = self
            .live()
            .pending
            .as_mut()
            .filter(|p| approved.contains(&p.thumbprint))
        {
            pending.approved = true;
        }
    }

    /// Counts a setup code's SPAKE2 run: false when [`super::MAX_SETUP_RUNS`] started within the
    /// hour.
    pub(super) fn setup_run(&self) -> bool {
        let counted = count_start(
            &mut lock(&self.state).setup_runs,
            super::MAX_SETUP_RUNS,
            jiff::Timestamp::now(),
        );
        if counted {
            self.changed();
        }
        counted
    }

    /// Drops the request of `thumbprint`, which is let in now. It would keep other devices from
    /// asking until it lapsed.
    fn drop_settled(&self, thumbprint: &str) {
        let mut state = self.live();
        let dropped = state.pending.take_if(|p| p.thumbprint == thumbprint);
        drop(state);
        if dropped.is_some() {
            self.changed();
        }
    }

    /// Notes which computers didn't answer as something would have joined.
    pub(crate) fn now_unanswered(&self, silent: BTreeMap<String, String>) {
        let mut unanswered = lock(&self.unanswered);
        if *unanswered != silent {
            *unanswered = silent;
            drop(unanswered);
            self.changed();
        }
    }

    /// Drops the waiting request, as unlinking (`relay` off) does.
    pub(crate) fn clear(&self) {
        if lock(&self.state).pending.take().is_some() {
            self.changed();
        }
    }

    /// Drops request `id`, so another can start.
    fn deny(&self, id: &str) -> Result<(), &'static str> {
        let mut state = self.live();
        if state.pending.as_ref().is_none_or(|p| p.id != id) {
            return Err("no such request: it lapsed or was denied");
        }
        state.pending = None;
        drop(state);
        self.changed();
        Ok(())
    }

    /// Forgets which device the last setup code approved, as a new one starts, good `until`. With
    /// `device`, that key's Allow is enough until then, and another key's request is dropped and
    /// refused, so nobody with a caught token can hold the one waiting slot.
    pub(crate) fn setup_started(&self, device: Option<String>, until: jiff::Timestamp) {
        let mut state = lock(&self.state);
        state.setup_approved = None;
        if let Some(device) = &device {
            state.pending.take_if(|p| p.thumbprint != *device);
        }
        state.setup_device = device.map(|device| (device, until));
        drop(state);
        self.changed();
    }

    /// The waiting request as `access/get` shows it, with its code once it has one, and the
    /// device the setup code approved.
    fn view(&self, host_id: &str) -> (Option<AccessRequest>, Option<String>) {
        let state = self.live();
        let pending = state.pending.as_ref().map(|p| AccessRequest {
            id: p.id.clone(),
            name: p.name.clone(),
            thumbprint: p.thumbprint.clone(),
            code: p
                .client_value
                .map(|value| remote::approval_code(&p.host_value, &value, host_id, &p.thumbprint)),
            expires_at: p.expires_at.to_string(),
            hosted: p.hosted,
        });
        (pending, state.setup_approved.clone())
    }
}

/// Brings back the counts and waiting request [`persist`] kept, as the server starts.
pub(crate) async fn restore(daemon: &Daemon) {
    let kept = daemon
        .reader
        .run(&CancellationToken::new(), |db| {
            db.account_limits().map_err(|e| store_error(&e))
        })
        .await;
    let Some(state) = kept
        .ok()
        .flatten()
        .and_then(|json| serde_json::from_str::<State>(&json).ok())
    else {
        return;
    };
    *lock(&daemon.remote.access.state) = state;
    daemon.remote.access.changed();
}

/// Keeps the counts and waiting request in the store after each change, until `stop`.
pub(crate) async fn persist(daemon: std::sync::Arc<Daemon>, stop: CancellationToken) {
    let access = &daemon.remote.access;
    let mut versions = access.version.subscribe();
    let mut written = String::new();
    loop {
        versions.borrow_and_update();
        let json = serde_json::to_string(&*access.live()).unwrap_or_default();
        if json != written {
            let kept = json.clone();
            let stored = daemon
                .store
                .run(&CancellationToken::new(), move |db| {
                    db.set_account_limits(&kept).map_err(|e| store_error(&e))
                })
                .await;
            match stored {
                Ok(()) => written = json,
                Err(error) => warn!(error = %error.message, "could not keep the sign-in limits"),
            }
        }
        tokio::select! {
            changed = versions.changed() => if changed.is_err() { return },
            () = stop.cancelled() => return,
        }
    }
}

pub(super) fn read_lists(db: &Store) -> Result<Lists, ErrorObject> {
    let Some(json) = db.account_access().map_err(|e| store_error(&e))? else {
        return Ok(Lists {
            reasons: Some(BTreeSet::new()),
            ..Lists::default()
        });
    };
    let mut lists: Lists = serde_json::from_str(&json).map_err(|e| {
        ErrorObject::internal_error(format!("the account's approvals are unreadable: {e}"))
    })?;
    // A plxd from before 0116 let browsers in without noting them. Another computer, where one was let
    // in, may still say of its key that it's a browser's.
    if lists.reasons.is_none() {
        for session in read_sessions(db)? {
            if session.hosted {
                lists.browsers.insert(session.thumbprint);
            } else if !session.browser && lists.read_only_clients.contains(&session.thumbprint) {
                lists.made_read_only.insert(session.thumbprint);
            }
        }
        lists.reasons = Some(lists.limited());
    }
    Ok(lists)
}

async fn lists(daemon: &Daemon) -> Result<Lists, ErrorObject> {
    daemon
        .reader
        .run(&CancellationToken::new(), |db| read_lists(db))
        .await
}

/// An account: a Clerk instance's issuer, and a user id there.
pub(crate) type Account = (String, String);

/// The accounts this host trusts: the one it registered under (0091) first, then, while it moves
/// from Clerk's development instance to production, the other (PLX-1465). Only accounts on an
/// instance plxd checks tokens of count (PLX-1049). One recorded before plxd kept the instance is
/// on the development instance, the only one then.
pub(crate) async fn accounts(daemon: &Daemon) -> Vec<Account> {
    let checked = checked_issuers(daemon);
    daemon
        .reader
        .run(&CancellationToken::new(), move |db| {
            read_accounts(db, &checked)
        })
        .await
        .unwrap_or_default()
}

/// The issuers of the instances plxd checks tokens of.
pub(super) fn checked_issuers(daemon: &Daemon) -> Vec<String> {
    [Some(daemon.clerk.issuer()), daemon.clerk.legacy_issuer()]
        .into_iter()
        .flatten()
        .map(str::to_owned)
        .collect()
}

/// [`accounts`], on the instances `checked`.
pub(super) fn read_accounts(db: &Store, checked: &[String]) -> Result<Vec<Account>, ErrorObject> {
    let accounts = db.relay_accounts(crate::clerk::DEVELOPMENT_ISSUER);
    let mut accounts = accounts.map_err(|e| store_error(&e))?;
    accounts.retain(|(issuer, _)| checked.contains(issuer));
    Ok(accounts)
}

/// The Clerk user id this host registered under, the first of [`accounts`], if any.
pub(crate) async fn account(daemon: &Daemon) -> Option<String> {
    accounts(daemon)
        .await
        .into_iter()
        .next()
        .map(|(_, user)| user)
}

/// Changes the accounts this host trusts, as [`accounts`] lists them, with `change`. When the one that
/// proofs count for goes, so does everything that joined with it (0116). What the user approved by
/// hand stays. Called where nothing drops it, as [`write`] is.
async fn change_accounts(
    daemon: &Daemon,
    cancel: &CancellationToken,
    change: impl FnOnce(&mut Vec<Account>) -> Result<(), String> + Send + 'static,
) -> Result<(), ErrorObject> {
    let home = daemon.clerk.issuer().to_owned();
    let left = daemon
        .store
        .run(cancel, move |db| {
            let mut accounts = db
                .relay_accounts(crate::clerk::DEVELOPMENT_ISSUER)
                .map_err(|e| store_error(&e))?;
            let before = accounts.clone();
            change(&mut accounts).map_err(ErrorObject::invalid_params)?;
            // First, so a crash in between leaves nothing of the old account under the new one.
            let gone = before
                .iter()
                .any(|account| account.0 == home && !accounts.contains(account));
            let left = gone.then(|| forget_joined(db)).transpose()?;
            db.set_relay_accounts(&accounts)
                .map_err(|e| store_error(&e))?;
            Ok(left)
        })
        .await?;
    if let Some((sessions, hosts)) = left {
        for session in sessions {
            info!(%session, "ended the session of a device or computer on the last account");
            daemon.remote.revoke(&session);
        }
        for host_id in hosts {
            forget_connection(daemon, &host_id);
        }
        daemon.remote.access.clear();
        daemon.relay.reports.start();
    }
    daemon.remote.access.changed();
    Ok(())
}

/// Forgets the devices and computers that joined, and ends their sessions: which those were, by id,
/// and the computers.
fn forget_joined(db: &Store) -> Result<(Vec<String>, Vec<String>), ErrorObject> {
    let mut lists = read_lists(db)?;
    let clients = std::mem::take(&mut lists.joined_clients);
    let hosts = std::mem::take(&mut lists.joined_hosts);
    keep_lists(db, &lists)?;
    let mut sessions = read_sessions(db)?;
    let (ended, kept) = sessions.drain(..).partition::<Vec<_>, _>(|s| {
        clients.contains_key(&s.thumbprint) || (s.peer && !lists.knows_host(&s.thumbprint))
    });
    if !ended.is_empty() {
        write_sessions(db, &kept)?;
    }
    let ended = ended.into_iter().map(|session| session.id);
    Ok((ended.collect(), hosts.into_keys().collect()))
}

/// Drops this host's connection to the computer `host_id` and the session saved for it here.
fn forget_connection(daemon: &Daemon, host_id: &str) {
    daemon.relay_peers.forget(host_id);
    if let Err(error) = remote::forget_host(daemon.data_dir.root(), host_id) {
        warn!(%error, %host_id, "could not delete a computer's session");
    }
}

fn keep_lists(db: &Store, lists: &Lists) -> Result<(), ErrorObject> {
    let json =
        serde_json::to_string(lists).map_err(|e| ErrorObject::internal_error(e.to_string()))?;
    db.set_account_access(&json).map_err(|e| store_error(&e))
}

/// Records `user`, a Clerk user id on the instance `issuer`, as the account this host registered
/// under (0091). Only a trusted caller names it, never the relay. The account a move trusts beside
/// the first becomes the first, and the first stays trusted (PLX-1465). Any other replaces both.
pub(crate) async fn record_account(
    daemon: &Daemon,
    cancel: &CancellationToken,
    user: &str,
    issuer: &str,
) -> Result<(), ErrorObject> {
    refuse_going_back(daemon, issuer)
        .await
        .map_err(ErrorObject::invalid_params)?;
    let account = (issuer.to_owned(), user.to_owned());
    change_accounts(daemon, cancel, move |accounts| {
        if accounts.get(1) == Some(&account) {
            accounts.swap(0, 1);
        } else if accounts.first() != Some(&account) {
            *accounts = vec![account];
        }
        Ok(())
    })
    .await?;
    info!(%user, %issuer, "recorded this computer's account");
    Ok(())
}

/// What an app signed in to Clerk's development instance hears once this host moved to
/// production (PLX-1465).
pub(crate) const MOVED_TO_PRODUCTION: &str =
    "This computer moved to your new Parallax account. Update Parallax and sign in again.";

/// Refuses an account on the legacy instance `issuer` once this host registered under the home
/// one (PLX-1465): an older app still signed in to development would take it back, on the relay
/// too, and the apps signed in to production would lose it.
pub(crate) async fn refuse_going_back(daemon: &Daemon, issuer: &str) -> Result<(), String> {
    if daemon.clerk.legacy_issuer() != Some(issuer) {
        return Ok(());
    }
    let home = daemon.clerk.issuer();
    match accounts(daemon).await.first() {
        Some((first, _)) if first == home => Err(MOVED_TO_PRODUCTION.to_owned()),
        _ => Ok(()),
    }
}

/// Trusts `account` beside the one this host registered under, which stays first, for the move
/// to production (PLX-1465): its devices' sign-ins count here from now on.
pub(crate) async fn trust_account(daemon: &Daemon, account: Account) -> Result<(), ErrorObject> {
    change_accounts(daemon, &CancellationToken::new(), move |accounts| {
        let Some(first) = accounts.first().cloned() else {
            return Err("This computer isn't on an account yet.".to_owned());
        };
        if first != account {
            *accounts = vec![first, account];
        }
        Ok(())
    })
    .await
}

/// The issuer to record an account under for a token a trusted caller handed plxd: the one it
/// names, when plxd checks that instance's tokens, else `fallback`.
pub(crate) fn issuer_for(daemon: &Daemon, named: Option<&str>, fallback: &str) -> String {
    let checked = [Some(daemon.clerk.issuer()), daemon.clerk.legacy_issuer()];
    named
        .filter(|named| checked.contains(&Some(*named)))
        .unwrap_or(fallback)
        .to_owned()
}

/// Whether the computer with relay id `host_id` was approved here (0091) or joined (0116).
pub(crate) async fn approved_host(daemon: &Daemon, host_id: &str) -> Result<bool, ErrorObject> {
    Ok(lists(daemon).await?.knows_host(host_id))
}

/// Whether a computer other than this one, whose relay id is `own`, was approved here or joined:
/// the app puts its own in the list too.
pub(crate) async fn approved_another_host(daemon: &Daemon, own: &str) -> Result<bool, ErrorObject> {
    let lists = lists(daemon).await?;
    let mut known = lists.approved_hosts.iter().chain(lists.joined_hosts.keys());
    Ok(known.any(|id| id != own))
}

/// Watch before checking local approval, so forgetting a host as it connects still ends
/// the dial. A device with no local list continues to use the encrypted relay.
pub(crate) async fn direct_host(daemon: &Daemon, id: &str) -> Option<watch::Receiver<u64>> {
    let changes = daemon.remote.access.version.subscribe();
    lists(daemon).await.ok()?.trusts_host(id).then_some(changes)
}

/// Ends a negotiated dial when this computer no longer vouches for its peer.
pub(crate) async fn lost_approval(daemon: &Daemon, host: &str, mut changes: watch::Receiver<u64>) {
    while changes.changed().await.is_ok() {
        if !lists(daemon)
            .await
            .is_ok_and(|lists| lists.trusts_host(host))
        {
            return;
        }
    }
}

/// [`write`], for what the user does here ([`by_user`]).
async fn update(
    daemon: &Daemon,
    cancel: &CancellationToken,
    change: impl FnOnce(&mut Lists) -> Result<(), ErrorObject> + Send + 'static,
) -> Result<Lists, ErrorObject> {
    write(daemon, cancel, by_user(change)).await
}

/// `change`, as the user's own: removing something or making it read-only turns `requireApproval`
/// on (0116), since the person holding that device may still be signed in, and could come back
/// under a new key.
fn by_user(
    change: impl FnOnce(&mut Lists) -> Result<(), ErrorObject>,
) -> impl FnOnce(&mut Lists) -> Result<(), ErrorObject> {
    move |lists| {
        let before = lists.limited();
        change(lists)?;
        for limit in lists.limited().difference(&before) {
            lists.require_for(limit.clone());
        }
        Ok(())
    }
}

/// Changes the stored lists with `change`, ends the sessions of every removed key and of each
/// computer no longer approved, and closes the connections of every key that just became read-only,
/// which reconnect read-only. A computer this removes also loses the session saved for it here and
/// this host's connection to it, so setting it up again takes its code (0115). Once proofs count here
/// again, the account's other computers show theirs, so those that were kept out join.
///
/// All that follows once the change is saved, so this is called where nothing drops it: a method's
/// work is detached ([`crate::methods::Context::detached`]), and a sign-in's connection and the
/// statements of other computers have tasks of their own.
async fn write(
    daemon: &Daemon,
    cancel: &CancellationToken,
    change: impl FnOnce(&mut Lists) -> Result<(), ErrorObject> + Send + 'static,
) -> Result<Lists, ErrorObject> {
    write_on(daemon, cancel, None, |lists, _| change(lists)).await
}

/// [`write`], telling `change` whether this host is on `account` as it writes. Someone may sign it in
/// to another while something that joins by a proof for `account` waits.
async fn write_on(
    daemon: &Daemon,
    cancel: &CancellationToken,
    account: Option<Account>,
    change: impl FnOnce(&mut Lists, bool) -> Result<(), ErrorObject> + Send + 'static,
) -> Result<Lists, ErrorObject> {
    let changed = daemon
        .store
        .run(cancel, move |db| {
            let accounts = db
                .relay_accounts(crate::clerk::DEVELOPMENT_ISSUER)
                .map_err(|e| store_error(&e))?;
            let on_account = account.is_some_and(|a| accounts.contains(&a));
            change_lists(db, |lists| change(lists, on_account))
        })
        .await?;
    changed.carry_out(daemon);
    Ok(changed.lists)
}

/// [`write`]'s part in the store, for a job that saves more with it. Once that job is saved, its
/// caller has the rest to do ([`Changed::carry_out`]).
fn change_lists(
    db: &Store,
    change: impl FnOnce(&mut Lists) -> Result<(), ErrorObject>,
) -> Result<Changed, ErrorObject> {
    let mut lists = read_lists(db)?;
    let closed = !lists.takes_proofs();
    let read_only_before = lists.read_only_clients.clone();
    let removed_before = lists.removed_hosts();
    change(&mut lists)?;
    lists.drop_limited();
    let mut gone = lists.removed_hosts();
    gone.retain(|id, removals| removed_before.get(id) != Some(removals));
    keep_lists(db, &lists)?;
    // A removed device's session works only until its host learns of the removal.
    let mut sessions = read_sessions(db)?;
    let (ended, kept) = sessions.drain(..).partition::<Vec<_>, _>(|s| {
        lists.removed_clients.contains(&s.thumbprint)
            || (s.peer && !lists.knows_host(&s.thumbprint))
    });
    if !ended.is_empty() {
        write_sessions(db, &kept)?;
    }
    let limited = kept
        .into_iter()
        .filter(|s| {
            lists.read_only_clients.contains(&s.thumbprint)
                && !read_only_before.contains(&s.thumbprint)
        })
        .map(|s| s.id)
        .collect();
    Ok(Changed {
        opened: closed && lists.takes_proofs(),
        lists,
        ended: ended.into_iter().map(|s| s.id).collect(),
        limited,
        gone: gone.into_keys().collect(),
    })
}

/// What [`change_lists`] did.
#[must_use = "its sessions end once it's carried out"]
pub(crate) struct Changed {
    lists: Lists,
    /// The sessions of removed keys and of computers no longer approved.
    ended: Vec<String>,
    /// The sessions of keys that just became read-only.
    limited: Vec<String>,
    /// The computers it removed.
    gone: Vec<String>,
    /// Proofs count here again.
    opened: bool,
}

impl Changed {
    /// Does what follows from the change, now that it's saved.
    pub(crate) fn carry_out(&self, daemon: &Daemon) {
        for session in &self.ended {
            info!(%session, "ended a removed device's session");
            daemon.remote.revoke(session);
        }
        for session in &self.limited {
            info!(%session, "closed a session whose device became read-only");
            daemon.remote.revoke(session);
        }
        for host_id in &self.gone {
            info!(%host_id, "a computer was removed");
            forget_connection(daemon, host_id);
        }
        if self.opened {
            daemon.relay.reports.ask_everyone();
        }
        let access = &daemon.remote.access;
        access.drop_removed(&self.lists.removed_clients);
        access.approve_listed(&self.lists.approved_clients);
        access.changed();
    }
}

/// Adds `thumbprint` to the approved clients, unless it was removed.
fn approve_key(lists: &mut Lists, thumbprint: String) -> Result<(), ErrorObject> {
    if lists.removed_clients.contains(&thumbprint) {
        return Err(ErrorObject::invalid_params(
            "That device was removed. It can start over with a new key in its Settings.",
        ));
    }
    lists.joined_clients.remove(&thumbprint);
    lists.approved_clients.insert(thumbprint);
    Ok(())
}

/// `access/get`: who may sign in, and what waits. With `after`, answers once the version moves
/// from it, or `stop` ends the wait.
pub(crate) async fn state(
    daemon: &Daemon,
    after: Option<u64>,
    stop: &CancellationToken,
) -> Result<AccessState, ErrorObject> {
    let access = &daemon.remote.access;
    if let Some(after) = after {
        let mut versions = access.version.subscribe();
        while *versions.borrow_and_update() == after {
            tokio::select! {
                changed = versions.changed() => if changed.is_err() { break },
                () = stop.cancelled() => break,
            }
        }
    }
    let version = *access.version.borrow();
    let lists = lists(daemon).await?;
    let accounts = accounts(daemon).await;
    let host_id = host_key(daemon)
        .await
        .map_err(|e| ErrorObject::internal_error(e.to_string()))?
        .host_id();
    let (pending, setup_approved) = access.view(&host_id);
    let unanswered = lock(&access.unanswered).values().cloned().collect();
    let browsers = lists.browsers.iter().filter(|key| lists.is_browsers(key));
    let browsers = browsers.cloned().collect();
    Ok(AccessState {
        version,
        require_approval: Some(lists.requires_approval()),
        proven: Some(proof_for(&lists, &accounts).is_some()),
        joined_clients: joined(lists.joined_clients, &lists.joined_hosts),
        joined_hosts: lists.joined_hosts.into_keys().collect(),
        account: accounts.into_iter().next().map(|(_, user)| user),
        approved_clients: lists.approved_clients.into_iter().collect(),
        removed_clients: lists.removed_clients.into_iter().collect(),
        approved_hosts: lists.approved_hosts.into_iter().collect(),
        allowed_hosts: lists.allowed_hosts.into_iter().collect(),
        read_only_clients: lists.read_only_clients.into_iter().collect(),
        browser_clients: browsers,
        host_removals: lists.host_removals,
        unanswered,
        pending,
        setup_approved,
    })
}

/// `clients` as the user's apps read them. A device's proof may name any computer, such as one of the
/// user's to pass for its app, so the computer counts as its own only once that one's proof, which
/// its key signed for, names the device too.
fn joined(
    clients: BTreeMap<String, Joined>,
    hosts: &BTreeMap<String, Option<String>>,
) -> Vec<JoinedClient> {
    let joined = clients.into_iter();
    joined
        .map(|(thumbprint, joined)| {
            let names_it = |id: &String| hosts.get(id) == Some(&Some(thumbprint.clone()));
            let computer = joined.computer.filter(names_it);
            JoinedClient {
                thumbprint,
                name: joined.name,
                joined_at: joined.at,
                computer,
            }
        })
        .collect()
}

/// `access/merge`: merges another host's lists into this one's ([`Lists::take`]).
pub(crate) async fn merge(
    daemon: &Daemon,
    cancel: &CancellationToken,
    params: AccessMergeParams,
) -> Result<(), ErrorObject> {
    let all = [
        &params.approved_clients,
        &params.removed_clients,
        &params.approved_hosts,
        &params.allowed_hosts,
        &params.read_only_clients,
        &params.browser_clients,
    ];
    // A bad one mustn't keep the lists out: it may be signed by a key Clerk has retired.
    let mut account = None;
    let vouched = match params.proof {
        Some(proof) => match check_proof(daemon, &proof).await {
            Ok(on) => {
                account = Some(on);
                proof.device.zip(proof.computer)
            }
            Err(why) => {
                debug!(why, "ignored a device's word for its computer");
                None
            }
        },
        None => None,
    };
    let ids = all.into_iter().flatten().chain(params.host_removals.keys());
    if let Some(bad) = { ids }.find(|id| !remote::is_host_id(id)) {
        return Err(ErrorObject::invalid_params(format!(
            "{bad} isn't a key thumbprint or host id"
        )));
    }
    let other = Lists {
        approved_clients: params.approved_clients.into_iter().collect(),
        removed_clients: params.removed_clients.into_iter().collect(),
        approved_hosts: params.approved_hosts.into_iter().collect(),
        allowed_hosts: params.allowed_hosts.into_iter().collect(),
        read_only_clients: params.read_only_clients.into_iter().collect(),
        browsers: params.browser_clients.into_iter().collect(),
        host_removals: params.host_removals,
        ..Lists::default()
    };
    let harmless = params.require_approval == Some(false);
    write_on(daemon, cancel, account, move |lists, on_account| {
        lists.take(other, harmless);
        if let Some((device, computer)) = vouched
            && on_account
            && lists.approved_clients.contains(&device)
            && lists.may_join(&computer, Some(&device))
        {
            lists.joined_hosts.insert(computer, Some(device));
        }
        Ok(())
    })
    .await?;
    Ok(())
}

/// `requireApproval` in `host/settings` (0116), in the caller's store job, as [`change_lists`] is.
pub(crate) fn switch_approval(db: &Store, on: bool) -> Result<Changed, ErrorObject> {
    change_lists(db, |lists| {
        lists.switch_approval(on);
        Ok(())
    })
}

/// `requireApproval` as `host/settings` shows it: absent while the user is signed out here, when
/// nothing joins whatever it is.
pub(crate) fn approval_setting(db: &Store) -> Result<Option<bool>, ErrorObject> {
    let lists = read_lists(db)?;
    Ok((!lists.signed_out).then(|| lists.requires_approval()))
}

/// `access/approve`: approves request `id`'s key, so its client's next step gets a session. With
/// `read_only`, or by default for a hosted client's request (0108), the key gets the read-only mark
/// in the same write, so its first session is read-only.
pub(crate) async fn approve(
    daemon: &Daemon,
    cancel: &CancellationToken,
    id: &str,
    read_only: Option<bool>,
) -> Result<(), ErrorObject> {
    let access = &daemon.remote.access;
    let (thumbprint, hosted) = access.approvable(id).map_err(ErrorObject::invalid_params)?;
    let read_only = read_only.unwrap_or(hosted);
    let key = thumbprint.clone();
    let change = move |lists: &mut Lists| {
        if read_only && hosted {
            lists.read_only_clients.insert(key.clone());
            lists.browsers.insert(key.clone());
        } else if read_only {
            lists.make_read_only(key.clone());
        }
        approve_key(lists, key)
    };
    update(daemon, cancel, change).await?;
    access.mark_approved(&thumbprint);
    if read_only {
        daemon.relay.reports.tell();
    }
    info!(%thumbprint, read_only, "approved a new device");
    Ok(())
}

/// `access/deny`: drops request `id`.
pub(crate) fn deny(daemon: &Daemon, id: &str) -> Result<(), ErrorObject> {
    daemon
        .remote
        .access
        .deny(id)
        .map_err(ErrorObject::invalid_params)
}

/// `access/remove`: removes a client's key for good, ends its sessions here, and tells the
/// account's other online hosts, unless this host already knew.
pub(crate) async fn remove(
    daemon: &Daemon,
    cancel: &CancellationToken,
    thumbprint: String,
) -> Result<(), ErrorObject> {
    if !remote::is_host_id(&thumbprint) {
        return Err(ErrorObject::invalid_params("not a key thumbprint"));
    }
    info!(%thumbprint, "removed a device");
    let known = lists(daemon).await?.removed_clients.contains(&thumbprint);
    let key = thumbprint.clone();
    let removed = daemon.store.run(cancel, move |db| remove_key(db, key));
    removed.await?.carry_out(daemon);
    if !known {
        daemon.relay.reports.tell_removed(thumbprint);
    }
    Ok(())
}

/// [`remove`]'s change, in the caller's store job, as [`change_lists`] is.
pub(super) fn remove_key(db: &Store, key: String) -> Result<Changed, ErrorObject> {
    let remove = |lists: &mut Lists| {
        lists.removed_clients.insert(key);
        lists.merge(Lists::default());
        Ok(())
    };
    change_lists(db, by_user(remove))
}

/// Who signed `statement` for the account of `user`, what it says is limited, and the report that
/// says so, if it's one.
fn open_statement(
    statement: &str,
    user: &str,
) -> Result<(String, Lists, Option<Report>), &'static str> {
    if let Ok((signer, removed)) = remote::open_removal(statement, user) {
        let told = Lists {
            removed_clients: removed.into_iter().collect(),
            ..Lists::default()
        };
        return Ok((signer, told, None));
    }
    if let Ok((signer, host_removals)) = remote::open_host_removal(statement, user) {
        let told = Lists {
            host_removals,
            ..Lists::default()
        };
        return Ok((signer, told, None));
    }
    let now = jiff::Timestamp::now().as_millisecond();
    let (signer, mut report) = remote::open_report(statement, user, now)?;
    let browsers: BTreeSet<_> = std::mem::take(&mut report.browsers).into_iter().collect();
    let made: BTreeSet<_> = std::mem::take(&mut report.made_read_only)
        .into_iter()
        .collect();
    let mut read_only: BTreeSet<_> = browsers.union(&made).cloned().collect();
    read_only.extend(std::mem::take(&mut report.read_only));
    let told = Lists {
        removed_clients: std::mem::take(&mut report.removed).into_iter().collect(),
        read_only_clients: read_only,
        browsers,
        made_read_only: made,
        host_removals: std::mem::take(&mut report.hosts),
        ..Lists::default()
    };
    Ok((signer, told, Some(report)))
}

/// A statement the relay passed on from another host: a removal, or a [`Report`] of everything it
/// limits (0116). What it limits is limited here too, and not passed on, when its signature checks
/// out for this host's account and this host trusts its signer. The relay holds no such host's key,
/// so it can't make one, and replaying a real one changes nothing. From any other host, a computer
/// added with Allow alone included, it only makes this one require approval ([`Lists::heed`]).
///
/// A report also answers this host's question, or asks one, and shows the signer's own proof
/// ([`meet`]). While this host moves to production, a statement signed for either of its accounts
/// counts (PLX-1465).
pub(crate) async fn receive_statement(daemon: &Arc<Daemon>, statement: &str) {
    let accounts = accounts(daemon).await;
    let mut opened = Err("this computer isn't on an account");
    for (_, user) in &accounts {
        opened = open_statement(statement, user);
        if opened.is_ok() {
            break;
        }
    }
    let (from, told, report) = match opened {
        Ok(opened) => opened,
        Err(why) => {
            debug!(why, "ignored a statement from the relay");
            // Or they couldn't be read, and it was a removal.
            if accounts.is_empty() {
                daemon.relay.reports.lost();
            }
            return;
        }
    };
    let (Ok(known), Ok(own)) = (lists(daemon).await, host_key(daemon).await) else {
        warn!("could not read what a removal changes");
        daemon.relay.reports.lost();
        return;
    };
    let own = own.host_id();
    if from == own {
        return;
    }
    let harmless = report.as_ref().is_some_and(|report| !report.approval);
    let signer = from.clone();
    let apply = move |lists: &mut Lists| {
        if lists.trusts_host(&signer) {
            lists.take(told.clone(), harmless);
        } else if !harmless {
            lists.heed(&told);
        }
    };
    // Most say nothing new, and those cost no write.
    let mut lists = known.clone();
    apply(&mut lists);
    if lists != known {
        info!(%from, "another computer removed or limited a device or a computer");
        let stop = CancellationToken::new();
        let applied = write(daemon, &stop, move |lists| {
            apply(lists);
            Ok(())
        });
        lists = match applied.await {
            Ok(lists) => lists,
            Err(error) => {
                warn!(error = %error.message, "could not keep a removal");
                // What its sender said before no longer counts for everything it removed.
                daemon.relay.reports.lost();
                return;
            }
        };
    }
    let Some(report) = report else {
        return;
    };
    // Only now, since an answer counts for everything it says.
    let (access, reports) = (&daemon.remote.access, &daemon.relay.reports);
    let trusted = lists.trusts_host(&from);
    reports.heard(&from, trusted, &own, &report);
    if reports.answered(&from) && lock(&access.unanswered).remove(&from).is_some() {
        access.changed();
    }
    if let Some(proof) = report.proof
        && proof.computer.as_deref() == Some(from.as_str())
        && (!trusted || lists.joins(&from, proof.device.as_deref()))
    {
        meet(daemon, from, proof);
    }
}

/// Decides, in a task of its own, whether the computer `id`, which showed `proof`, is trusted from
/// now on (0116). There's one task for each computer, and showing another proof makes it look again.
fn meet(daemon: &Arc<Daemon>, id: String, proof: AccountProof) {
    let mut meetings = lock(&daemon.remote.access.meetings);
    if let Some(meeting) = meetings.get_mut(&id) {
        meeting.proof = proof;
        meeting.earlier += 1;
        meeting.shown.notify_one();
        return;
    }
    if meetings.len() >= MAX_MEETINGS {
        debug!(%id, "too many computers showed a proof at once");
        return;
    }
    let shown = Arc::new(Notify::new());
    let meeting = Meeting {
        proof,
        earlier: 0,
        shown: Arc::clone(&shown),
    };
    meetings.insert(id.clone(), meeting);
    drop(meetings);
    tokio::spawn(decide(Arc::downgrade(daemon), id, shown));
}

/// [`meet`]'s task. It ends with the decision, or with the connection to the relay the proof came on,
/// since the computer shows it again on the next.
async fn decide(daemon: Weak<Daemon>, id: String, shown: Arc<Notify>) {
    let mut wait = Duration::from_mins(1);
    loop {
        let Some(running) = daemon.upgrade() else {
            return;
        };
        let (access, reports) = (&running.remote.access, &running.relay.reports);
        let link = reports.link();
        let looked = lock(&access.meetings)
            .get(&id)
            .map(|meeting| (meeting.proof.clone(), meeting.earlier));
        let Some((proof, earlier)) = looked else {
            return;
        };
        let undecided = !let_in(&running, &id, &proof).await;
        let done = |undecided: bool| {
            let mut meetings = lock(&access.meetings);
            let newer = meetings.get(&id).is_some_and(|m| m.earlier != earlier);
            let done = !newer && (!undecided || reports.link() != link);
            if done {
                meetings.remove(&id);
            }
            done
        };
        if done(undecided) {
            return;
        }
        drop(running);
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            () = shown.notified() => {}
        }
        wait = (wait * 2).min(MAX_MEETING_WAIT);
    }
}

/// Lets the computer `id` in if `proof` is good, nothing speaks against it, and every other computer
/// had its say. False if that can't be told yet, because one is silent or Clerk's keys are out of
/// reach.
async fn let_in(daemon: &Daemon, id: &str, proof: &AccountProof) -> bool {
    let account = match check_proof(daemon, proof).await {
        Ok(account) => Some(account),
        Err(why) => {
            debug!(%id, why, "a computer's proof doesn't count");
            return why != clerk::KEYS_OUT_OF_REACH;
        }
    };
    let reports = &daemon.relay.reports;
    reports.proven(id);
    let device = proof.device.clone();
    let Ok(known) = lists(daemon).await else {
        return false;
    };
    if !known.joins(id, device.as_deref()) {
        return true;
    }
    if everyone_answered(daemon, Some(id)).await.is_err() {
        return false;
    }
    // Checked again in this write, since a removal or another account may have come while it waited.
    let host = id.to_owned();
    let stop = CancellationToken::new();
    let taken = write_on(daemon, &stop, account, move |lists, on_account| {
        if on_account && lists.joins(&host, device.as_deref()) {
            lists.joined_hosts.insert(host, device);
        }
        Ok(())
    })
    .await;
    match taken {
        Ok(lists) => {
            let trusted = lists.trusts_host(id);
            info!(%id, trusted, "a computer showed it's on the account");
            // What it removed counts from now on, so it's asked again.
            if trusted {
                reports.ask_again(id);
            }
            true
        }
        Err(error) => {
            warn!(error = %error.message, "could not keep a computer that joined");
            false
        }
    }
}

/// Waits until every other computer of the account that's online told this one, on this connection to
/// the relay, what it removed (0116). `but` is left out, as the one that would join. Silence never
/// counts as "nothing", so one that doesn't answer, such as one with a plxd from before that, keeps
/// everything new out.
///
/// It also learns here of a computer that left the account without this one hearing it was removed,
/// which counts as something removed.
///
/// # Errors
///
/// The names of those that didn't answer in time. None when the relay is out of reach, or this
/// computer only just reached it.
async fn everyone_answered(daemon: &Daemon, but: Option<&str>) -> Result<(), Vec<String>> {
    let settle = daemon.remote.join_settle;
    let until = Instant::now() + settle + ANSWER_WAIT;
    let access = &daemon.remote.access;
    let mut silent = BTreeMap::new();
    let mut fresh = Duration::ZERO;
    loop {
        let mut pause = Duration::from_millis(100);
        if daemon.relay.is_settled(settle) {
            let listed = daemon.relay_peers.listed(daemon, fresh);
            if let Ok(Ok(listed)) = tokio::time::timeout_at(until, listed).await {
                fresh = ONLINE_FRESH;
                heed_leavers(daemon, listed.removed.unwrap_or_default()).await;
                let reports = &daemon.relay.reports;
                silent = listed
                    .hosts
                    .into_iter()
                    .filter(|host| host.online && !host.this_computer)
                    .filter(|host| Some(host.host_id.as_str()) != but)
                    .filter(|host| !reports.answered(&host.host_id))
                    .map(|host| (host.host_id, clean_name(&host.name)))
                    .collect();
                if silent.is_empty() {
                    access.now_unanswered(silent);
                    return Ok(());
                }
                reports.ask(silent.keys().cloned());
            } else {
                // The relay takes only so many requests a minute.
                pause = Duration::from_secs(1);
            }
        }
        if Instant::now() >= until {
            let names = silent.values().cloned().collect();
            access.now_unanswered(silent);
            return Err(names);
        }
        tokio::time::sleep_until(until.min(Instant::now() + pause)).await;
    }
}

/// Requires approval when the relay says a computer this one knows was removed from the account,
/// `left`, and no other computer told it so.
async fn heed_leavers(daemon: &Daemon, left: Vec<String>) {
    let change = move |lists: &mut Lists| {
        let known = lists.limited();
        let missed = left.iter().filter(|id| lists.knows_host(id));
        let told = missed.map(|id| lists.removed_once_more(id));
        let told = told.collect();
        lists.require_for_news(told, &known, false);
    };
    let Ok(known) = lists(daemon).await else {
        return;
    };
    let mut after = known.clone();
    change.clone()(&mut after);
    if after == known {
        return;
    }
    let heeded = write(daemon, &CancellationToken::new(), move |lists| {
        change(lists);
        Ok(())
    })
    .await;
    if let Err(error) = heeded {
        warn!(error = %error.message, "could not turn on requireApproval");
    }
}

/// This computer's [`Report`] to the account's others, as the statements that carry it, with its
/// question and answers. None without an account.
pub(crate) async fn report(daemon: &Daemon, ask: Option<Ask>, answers: Vec<String>) -> Vec<String> {
    let accounts = accounts(daemon).await;
    let (Some((_, user)), Ok(lists), Ok(key)) = (
        accounts.first(),
        lists(daemon).await,
        crate::relay::signer(daemon).await,
    ) else {
        return Vec::new();
    };
    let keys = lists.read_only_clients.iter().cloned();
    let (made_read_only, others): (Vec<_>, Vec<_>) =
        keys.partition(|key| lists.made_read_only.contains(key));
    let others = others.into_iter();
    let (browsers, read_only) = others.partition(|key| lists.browsers.contains(key));
    let report = Report {
        at: jiff::Timestamp::now().as_millisecond(),
        proof: proof_for(&lists, &accounts).cloned(),
        ask,
        answers,
        approval: lists.requires_approval(),
        hosts: lists.removed_hosts(),
        removed: lists.removed_clients.into_iter().collect(),
        read_only,
        made_read_only,
        browsers,
        ..Report::default()
    };
    let parts = report.into_parts();
    let signed = parts
        .iter()
        .map(|part| remote::signed_report(&key, user, part));
    signed.collect()
}

/// The account `proof` is on, one of this computer's, if Clerk signed it for exactly the keys it
/// names. The caller checks that the key in front of it is one of those.
async fn check_proof(daemon: &Daemon, proof: &AccountProof) -> Result<Account, &'static str> {
    let keys = [&proof.device, &proof.computer];
    let mut named = keys.into_iter().flatten().peekable();
    if named.peek().is_none() || !named.all(|key| remote::is_host_id(key)) {
        return Err("a proof that names no key");
    }
    let nonce = remote::proof_nonce(proof.device.as_deref(), proof.computer.as_deref());
    let clerk = &daemon.clerk;
    let account = clerk
        .verify_proof(&proof.id_token, &nonce, clerk::now())
        .await?;
    if !accounts(daemon).await.contains(&account) {
        return Err("a proof for another account");
    }
    Ok(account)
}

/// This computer's own proof in `lists`, if it's for one of `accounts`.
fn proof_for<'a>(lists: &'a Lists, accounts: &[Account]) -> Option<&'a AccountProof> {
    let (proof, account) = lists.own_proof.as_ref()?;
    accounts.contains(account).then_some(proof)
}

/// `access/prove`: keeps this computer's own proof, and shows it to the account's other online
/// computers.
pub(crate) async fn prove(
    daemon: &Daemon,
    cancel: &CancellationToken,
    proof: AccountProof,
) -> Result<(), ErrorObject> {
    let own = host_key(daemon)
        .await
        .map_err(|e| ErrorObject::internal_error(e.to_string()))?
        .host_id();
    if proof.computer != Some(own) {
        return Err(ErrorObject::invalid_params(
            "that proof isn't this computer's",
        ));
    }
    let account = check_proof(daemon, &proof)
        .await
        .map_err(ErrorObject::invalid_params)?;
    write(daemon, cancel, move |lists| {
        lists.own_proof = Some((proof, account));
        Ok(())
    })
    .await?;
    info!("this computer can show it's on the account");
    daemon.relay.reports.tell();
    Ok(())
}

/// `access/signOut`: stops taking proofs, and showing this computer's own, until [`signed_in`].
/// Nothing that was let in is put out, and removals still come and go.
pub(crate) async fn sign_out(
    daemon: &Daemon,
    cancel: &CancellationToken,
) -> Result<(), ErrorObject> {
    write(daemon, cancel, |lists| {
        lists.signed_out = true;
        lists.own_proof = None;
        Ok(())
    })
    .await?;
    info!("the user signed out here, so nothing joins by itself");
    Ok(())
}

/// Someone signed in to the account on this computer, which ends [`sign_out`].
pub(crate) async fn signed_in(daemon: &Daemon) -> Result<(), ErrorObject> {
    if lists(daemon).await?.signed_out {
        write(daemon, &CancellationToken::new(), |lists| {
            lists.signed_out = false;
            Ok(())
        })
        .await?;
    }
    Ok(())
}

/// `access/setReadOnly`: makes session `id`'s device read-only. The mark is the key's, so signing
/// in again keeps it, and nothing takes it off.
pub(crate) async fn set_read_only(
    daemon: &Daemon,
    cancel: &CancellationToken,
    id: String,
) -> Result<(), ErrorObject> {
    let session = id.clone();
    let thumbprint = daemon
        .reader
        .run(cancel, move |db| {
            let sessions = read_sessions(db)?;
            let found = sessions.into_iter().find(|s| s.id == session);
            Ok(found.map(|s| s.thumbprint))
        })
        .await?
        .ok_or_else(|| ErrorObject::invalid_params(format!("no session is {id}")))?;
    info!(%thumbprint, "made a device read-only");
    let key = thumbprint.clone();
    update(daemon, cancel, move |lists| {
        lists.make_read_only(key);
        Ok(())
    })
    .await?;
    daemon.relay.reports.tell();
    Ok(())
}

/// `access/forgetHost`: removes a computer the user took off their account (PLX-1312). It leaves the
/// approved hosts here for good, whatever an older copy of the lists says, until the user sets it up
/// again (0115), its agents' sessions here end, and the account's other online hosts are told.
pub(crate) async fn forget_host(
    daemon: &Daemon,
    cancel: &CancellationToken,
    host_id: String,
) -> Result<(), ErrorObject> {
    if !remote::is_host_id(&host_id) {
        return Err(ErrorObject::invalid_params("not a host id"));
    }
    let id = host_id.clone();
    let lists = update(daemon, cancel, move |lists| {
        lists.remove_host(&id);
        Ok(())
    })
    .await?;
    let removals = lists.removals(&host_id);
    daemon.relay.reports.tell_host_removed(host_id, removals);
    Ok(())
}

/// Approves the key that paired with a setup code, as `label` (0091), unless it was removed.
pub(super) async fn approve_by_setup(
    daemon: &Daemon,
    proven: &Proven,
    label: &str,
) -> Result<(), (u16, serde_json::Value)> {
    let key = proven.thumbprint.clone();
    let approved = update(daemon, &CancellationToken::new(), move |lists| {
        approve_key(lists, key)
    })
    .await;
    if let Err(error) = approved {
        return Err(removed(&error.message));
    }
    let access = &daemon.remote.access;
    access.mark_approved(&proven.thumbprint);
    lock(&access.state).setup_approved = Some(clean_name(label));
    access.changed();
    info!(thumbprint = %proven.thumbprint, "a setup code approved a new device");
    Ok(())
}

pub(super) fn removed(why: &str) -> (u16, serde_json::Value) {
    (
        403,
        json!({ "error": "access_denied", "error_description": why }),
    )
}

fn limited(why: &str) -> (u16, serde_json::Value) {
    (
        429,
        json!({ "error": "slow_down", "error_description": why }),
    )
}

/// A new session for `proven`'s key, named `label`, as pairing answers with it. A `hosted` one
/// works only while `hostedClient` is on (0108). `account` is as [`new_session`] takes it.
async fn session(
    daemon: &Daemon,
    proven: &Proven,
    label: &str,
    hosted: bool,
    account: Option<Account>,
) -> (u16, serde_json::Value) {
    let made = if hosted { Made::Hosted } else { Made::Paired };
    let token = match new_session(daemon, proven, label, made, account).await {
        Ok(token) => token,
        Err(refusal) => return refusal,
    };
    (
        200,
        json!({
            "accessToken": token,
            "tokenType": "DPoP",
            "name": host_name(daemon).await,
            "routes": routes(daemon).await,
        }),
    )
}

/// `POST /api/auth/account`: a Clerk token from a client signed in to this host's account. The
/// sign-in is the hosted client's when the token's OAuth application or `hosted_stream` says so,
/// judged here each time and never from anything another computer recorded (0108), and while
/// `hostedClient` is off it gets nothing, approved key or not.
pub(super) async fn sign_in(
    daemon: &Daemon,
    request: &Request,
    hosted_stream: bool,
) -> (u16, serde_json::Value) {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct SignIn {
        token: String,
        #[serde(default)]
        client_label: String,
        /// What names this device's key (0116). An older client sends none.
        #[serde(default)]
        proof: Option<AccountProof>,
    }
    let Ok(body) = serde_json::from_slice::<SignIn>(&request.body) else {
        return (400, json!({ "error": "invalid_request" }));
    };
    // Unlinking (`relay` off) stops new account sign-ins; sessions already issued stay.
    if !crate::relay::wanted(daemon).await {
        return removed("Reach from anywhere is off on this computer");
    }
    let proven = match request.proof(Some(&body.token)) {
        Ok(proven) => proven,
        Err(why) => return refused(why),
    };
    let accounts = accounts(daemon).await;
    if accounts.is_empty() {
        return removed("this computer isn't signed in to an account");
    }
    let offset = daemon.relay.clock_offset_ms();
    if Duration::from_millis(offset.unsigned_abs()) > clerk::CLOCK_SKEW {
        warn!(
            seconds = offset / 1000,
            "refused an account sign-in: this computer's clock is off from the relay's"
        );
        return refused("this computer's clock is off; set it to the right time");
    }
    let now = clerk::now();
    let verified = match daemon.clerk.verify(&body.token, now).await {
        Ok(verified) => verified,
        Err(why) => return refused(why),
    };
    if let Err(why) = clerk::check_sign_in(&verified, &accounts, now) {
        return refused(why);
    }
    let hosted = verified.hosted || hosted_stream;
    if hosted && !hosted_on(daemon).await {
        return removed(HOSTED_OFF);
    }
    // Only a good token gets its proof remembered, so strangers can't grow the map.
    if !daemon.remote.first_use(&proven) {
        return refused("a replayed DPoP proof");
    }
    let name = clean_name(&body.client_label);
    // Nothing in a hosted client's sign-in names its key, so it always asks (0108).
    let mut unanswered = Vec::new();
    if let Some(proof) = body.proof.filter(|_| !hosted)
        && let Err((why, silent)) = join(daemon, &proven, &proof, &name).await
    {
        info!(%name, why, ?silent, "a new device couldn't join by itself");
        unanswered = silent;
        // It may have waited, and this computer changed accounts meanwhile.
        if let Err(why) = clerk::check_sign_in(&verified, &self::accounts(daemon).await, now) {
            return refused(why);
        }
    }
    let Ok(lists) = lists(daemon).await else {
        return (500, json!({ "error": "server_error" }));
    };
    if lists.removed_clients.contains(&proven.thumbprint) {
        return removed(remote::DEVICE_REMOVED);
    }
    if lists.lets_in(&proven.thumbprint) {
        info!(%name, hosted, "an approved device signed in");
        daemon.remote.access.drop_settled(&proven.thumbprint);
        let account = Some((verified.issuer, verified.user_id));
        return session(daemon, &proven, &body.client_label, hosted, account).await;
    }
    match daemon
        .remote
        .access
        .start(&proven.thumbprint, &name, hosted)
    {
        Ok((id, commitment)) => {
            info!(%name, "a new device asks to be approved");
            let mut answer =
                json!({ "status": "pending", "request": id, "commitment": commitment });
            if !unanswered.is_empty() {
                answer["unanswered"] = unanswered.into();
            }
            (202, answer)
        }
        Err(why) => limited(why),
    }
}

/// Adds the device whose key is `proven`'s, named `name`, to those that joined, by its `proof`
/// (0116), once every other computer had its say ([`everyone_answered`]). One already let in, or
/// removed, is left as it is.
///
/// # Errors
///
/// Why it doesn't join, for the log, and the names of the computers that didn't answer, if that's
/// why. The device then asks as any new one does.
async fn join(
    daemon: &Daemon,
    proven: &Proven,
    proof: &AccountProof,
    name: &str,
) -> Result<(), (&'static str, Vec<String>)> {
    let no = |why| (why, Vec::new());
    let known = lists(daemon)
        .await
        .map_err(|_| no("the lists couldn't be read"))?;
    let key = &proven.thumbprint;
    if known.lets_in(key) || known.removed_clients.contains(key) {
        return Ok(());
    }
    if !known.takes_proofs() {
        return Err(no("new devices need approval here, or its user signed out"));
    }
    if proof.device.as_ref() != Some(key) {
        return Err(no("a proof for another key"));
    }
    let account = Some(check_proof(daemon, proof).await.map_err(no)?);
    everyone_answered(daemon, None)
        .await
        .map_err(|silent| ("not every other computer answered", silent))?;
    let key = key.clone();
    let device = Joined {
        name: name.to_owned(),
        at: jiff::Timestamp::now().to_string(),
        computer: proof.computer.clone(),
    };
    // Checked again in this write, since a removal or another account may have come while it waited.
    let stop = CancellationToken::new();
    let lists = write_on(daemon, &stop, account, move |lists, on_account| {
        if on_account
            && lists.takes_proofs()
            && !lists.removed_clients.contains(&key)
            && !lists.approved_clients.contains(&key)
        {
            lists.joined_clients.entry(key).or_insert(device);
        }
        Ok(())
    })
    .await
    .map_err(|_| no("the lists couldn't be kept"))?;
    if !lists.lets_in(&proven.thumbprint) {
        return Err(no(
            "something was removed, or its user signed out or changed accounts, as it joined",
        ));
    }
    info!(%name, thumbprint = %proven.thumbprint, "a device on the account joined by itself");
    Ok(())
}

/// Why a computer with key `thumbprint` gets no session for its agents here now, if it doesn't:
/// the words its agent reads.
fn peer_refusal(db: &Store, thumbprint: &str) -> Result<Option<&'static str>, ErrorObject> {
    if !db.agent_work().map_err(|e| store_error(&e))? {
        return Ok(Some(
            "it has \"Let agents on my other computers work here\" off",
        ));
    }
    let lists = read_lists(db)?;
    let removed = remote::is_removed(lists.removals(thumbprint));
    Ok(if removed || lists.removed_clients.contains(thumbprint) {
        Some("it removed this computer")
    } else if lists.refused_peers.contains(thumbprint) {
        Some("its user revoked this computer's agents there")
    } else if lists.knows_host(thumbprint) {
        None
    } else {
        Some("it hasn't approved this computer")
    })
}

/// `POST /api/auth/peer`: see the module documentation. Everything is checked again in the write
/// that keeps the session, so a change of `agentWork` or the lists can't land in between.
pub(super) async fn peer(daemon: &Daemon, request: &Request) -> (u16, serde_json::Value) {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Peer {
        #[serde(default)]
        client_label: String,
    }
    let Ok(body) = serde_json::from_slice::<Peer>(&request.body) else {
        return (400, json!({ "error": "invalid_request" }));
    };
    let proven = match request.proof(None) {
        Ok(proven) => proven,
        Err(why) => return refused(why),
    };
    let key = proven.thumbprint.clone();
    let checked = daemon
        .reader
        .run(&CancellationToken::new(), move |db| peer_refusal(db, &key))
        .await;
    match checked {
        Ok(None) => {}
        Ok(Some(why)) => return removed(why),
        Err(_) => return (500, json!({ "error": "server_error" })),
    }
    // Only a computer that passed gets its proof remembered, so strangers can't grow the map.
    if !daemon.remote.first_use(&proven) {
        return refused("a replayed DPoP proof");
    }
    let token = remote::random_token(32);
    let session = StoredSession {
        id: uuid::Uuid::new_v4().to_string(),
        name: clean_name(&format!("{} agents", clean_name(&body.client_label))),
        token_hash: remote::hex(&remote::sha256(token.as_bytes())),
        thumbprint: proven.thumbprint.clone(),
        created_at: jiff::Timestamp::now().to_string(),
        browser: false,
        hosted: false,
        peer: true,
    };
    let name = session.name.clone();
    let stored = daemon
        .store
        .run(&CancellationToken::new(), move |db| {
            if let Some(why) = peer_refusal(db, &session.thumbprint)? {
                return Ok(Err(why));
            }
            let mut sessions = read_sessions(db)?;
            let replaced: Vec<String> = sessions
                .iter()
                .filter(|s| s.peer && s.thumbprint == session.thumbprint)
                .map(|s| s.id.clone())
                .collect();
            sessions.retain(|s| !replaced.contains(&s.id));
            sessions.push(session);
            write_sessions(db, &sessions)?;
            Ok(Ok(replaced))
        })
        .await;
    match stored {
        Ok(Ok(replaced)) => {
            for id in replaced {
                daemon.remote.revoke(&id);
            }
            info!(%name, "another computer's agents got a session");
            (
                200,
                json!({
                    "accessToken": token,
                    "tokenType": "DPoP",
                    "name": host_name(daemon).await,
                }),
            )
        }
        Ok(Err(why)) => removed(why),
        Err(error) => {
            warn!(error = %error.message, "could not keep a computer's session");
            (500, json!({ "error": "server_error" }))
        }
    }
}

/// Refuses the computer with key `thumbprint` here until `agentWork` turns off (0101).
pub(super) fn refuse_peer(db: &Store, thumbprint: &str) -> Result<(), ErrorObject> {
    let mut lists = read_lists(db)?;
    lists.refused_peers.insert(thumbprint.to_owned());
    keep_lists(db, &lists)
}

/// Drops every session other computers' agents have here, and forgets which were refused, in the
/// write that turns `agentWork` off (0101). Which those were, for the caller to close once it's
/// saved.
pub(crate) fn end_peers(db: &Store) -> Result<Vec<String>, ErrorObject> {
    let mut sessions = read_sessions(db)?;
    let (ended, kept) = sessions.drain(..).partition::<Vec<_>, _>(|s| s.peer);
    write_sessions(db, &kept)?;
    let mut lists = read_lists(db)?;
    lists.refused_peers.clear();
    keep_lists(db, &lists)?;
    Ok(ended.into_iter().map(|s| s.id).collect())
}

/// `POST /api/auth/approval`: the next step of a new device's request, from the key it is for. A
/// hosted client's request, or any on a hosted stream, gets nothing while `hostedClient` is off.
pub(super) async fn approval(
    daemon: &Daemon,
    request: &Request,
    hosted_stream: bool,
) -> (u16, serde_json::Value) {
    #[derive(Deserialize)]
    struct Approval {
        request: String,
        value: Option<String>,
        #[serde(default)]
        wait: bool,
        /// The user clicked Allow on this client.
        #[serde(default)]
        allow: bool,
        /// The user clicked Deny on this client.
        #[serde(default)]
        deny: bool,
    }
    let Ok(body) = serde_json::from_slice::<Approval>(&request.body) else {
        return (400, json!({ "error": "invalid_request" }));
    };
    let value = match body.value.as_deref().map(remote::base64url_decode) {
        Some(None) => return (400, json!({ "error": "invalid_request" })),
        Some(Some(value)) => Some(value),
        None => None,
    };
    // Unlinking stops account sign-ins, a request already waiting included.
    if !crate::relay::wanted(daemon).await {
        daemon.remote.access.clear();
        return removed("Reach from anywhere is off on this computer");
    }
    let proven = match request.proof(None) {
        Ok(proven) => proven,
        Err(why) => return refused(why),
    };
    let access = &daemon.remote.access;
    // Only the request's own key gets its proof remembered, so strangers can't grow the map, and
    // a replayed proof changes nothing.
    let Some(hosted) = access.owns(&body.request, &proven.thumbprint) else {
        return refused("no such request: it lapsed, was denied, or is another key's");
    };
    if (hosted || hosted_stream) && !hosted_on(daemon).await {
        return removed(HOSTED_OFF);
    }
    if !daemon.remote.first_use(&proven) {
        return refused("a replayed DPoP proof");
    }
    if body.deny {
        return match access.deny(&body.request) {
            Ok(()) => (200, json!({ "status": "denied" })),
            Err(why) => refused(why),
        };
    }
    let deadline = tokio::time::Instant::now() + remote::APPROVAL_WAIT;
    let mut versions = access.version.subscribe();
    let mut value = value.as_deref();
    let mut allow = body.allow;
    let mut needs_host = false;
    loop {
        versions.borrow_and_update();
        let step = match access.step(&body.request, &proven.thumbprint, value.take()) {
            Ok(step) => step,
            Err(why) => return refused(why),
        };
        let host_value = match step {
            Step::Approved(name, hosted) => {
                return session(daemon, &proven, &name, hosted || hosted_stream, None).await;
            }
            Step::Waiting(host_value) => host_value,
        };
        if std::mem::take(&mut allow) {
            // A hosted client's request gets no self-Allow, whatever command named its key: only
            // the owner's Allow, read-only by default, approves it (0108).
            let marked = access.owns(&body.request, &proven.thumbprint) != Some(false);
            if !(hosted_stream || marked)
                && let Some(name) = access.named_device(&body.request, &proven.thumbprint)
            {
                if let Err(refusal) = approve_by_setup(daemon, &proven, &name).await {
                    return refusal;
                }
                continue;
            }
            // Allow alone proves nothing from any other key: this computer must confirm too.
            needs_host = true;
        }
        let waited = body.wait
            && tokio::time::timeout_at(deadline, versions.changed())
                .await
                .is_ok_and(|changed| changed.is_ok());
        if !waited {
            return (
                202,
                json!({
                    "status": "pending",
                    "value": host_value.map(|v| remote::base64url(&v)),
                    "needsHost": needs_host,
                }),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const OTHER: &str = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

    #[test]
    fn direct_host_needs_local_approval_and_no_allow_only_mark() {
        let mut lists = Lists::default();
        assert!(!lists.trusts_host(KEY));
        lists.approved_hosts.insert(KEY.to_owned());
        assert!(lists.trusts_host(KEY));
        let mut other = Lists::default();
        other.allowed_hosts.insert(KEY.to_owned());
        lists.merge(other);
        assert!(!lists.trusts_host(KEY));
    }

    /// What a plxd from before 0116 kept: a browser the user let in read-only, or a device they made
    /// read-only.
    #[test]
    fn an_older_store_requires_approval_for_a_limited_device_but_not_for_a_browser() {
        for hosted in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let db = Store::open(dir.path().join("plxd.sqlite3")).unwrap();
            let lists = json!({
                "approvedClients": [KEY], "removedClients": [], "approvedHosts": [],
                "readOnlyClients": [KEY],
            });
            db.set_account_access(&lists.to_string()).unwrap();
            let session = json!([{
                "id": "s", "name": "", "tokenHash": "", "thumbprint": KEY, "createdAt": "",
                "hosted": hosted,
            }]);
            db.set_remote_sessions(Some(&session.to_string())).unwrap();
            let mut lists = read_lists(&db).unwrap();
            assert_eq!(lists.requires_approval(), !hosted);
            // It knows which it is, whatever another computer says.
            lists.take(read_only(true), false);
            assert_eq!(lists.requires_approval(), !hosted);
        }
    }

    /// Lists in which the key [`KEY`] is read-only, as a browser's or without saying.
    fn read_only(browser: bool) -> Lists {
        let mut lists = Lists::default();
        lists.read_only_clients.insert(KEY.to_owned());
        if browser {
            lists.browsers.insert(KEY.to_owned());
        }
        lists
    }

    /// Lists in which the key `key` was removed.
    fn removed(key: &str) -> Lists {
        let mut lists = Lists::default();
        lists.removed_clients.insert(key.to_owned());
        lists
    }

    #[test]
    fn what_other_computers_limited_requires_approval_unless_it_is_off_there() {
        let mut lists = Lists::default();
        lists.take(removed(KEY), true);
        assert!(!lists.requires_approval());
        // When they differ, the one that has it on wins.
        lists.take(removed(KEY), false);
        assert!(lists.requires_approval());
        lists.take(removed(KEY), true);
        assert!(lists.requires_approval(), "nobody else turns it off");

        // Off by the user, only news turns it on again.
        lists.switch_approval(false);
        lists.take(removed(KEY), false);
        assert!(!lists.requires_approval());
        lists.take(removed(OTHER), false);
        assert!(lists.requires_approval());
    }

    #[test]
    fn a_stranger_gets_approval_required_once_for_each_limit_and_nothing_limited() {
        let mut lists = Lists::default();
        lists.heed(&removed(KEY));
        assert!(lists.requires_approval());
        assert!(lists.limited().is_empty());
        lists.switch_approval(false);
        lists.heed(&removed(KEY));
        assert!(!lists.requires_approval(), "it said so before");
        lists.heed(&hosts(&[], &[(KEY, 1)]));
        assert!(lists.requires_approval());

        // A computer is one thing, whatever the count, until it's set up again.
        lists.switch_approval(false);
        lists.heed(&hosts(&[], &[(KEY, 7)]));
        assert!(!lists.requires_approval());
        lists.take(hosts(&[KEY], &[(KEY, 2)]), true);
        lists.heed(&hosts(&[], &[(KEY, 3)]));
        assert!(lists.requires_approval());
    }

    #[test]
    fn past_the_most_a_stranger_is_heeded_only_on_what_was_let_in_here() {
        let mut many = Lists::default();
        for n in 0..=MAX_TOLD {
            many.removed_clients.insert(format!("{n:043}"));
        }
        let mut lists = Lists::default();
        lists.approved_clients.insert(KEY.to_owned());
        lists.heed(&many);
        for _ in 0..2 {
            assert!(lists.requires_approval());
            lists.switch_approval(false);
            lists.heed(&many);
            assert!(!lists.requires_approval(), "it said so before");
            lists.heed(&removed(KEY));
        }
        assert_eq!(lists.heeded.len(), MAX_TOLD + 1);
    }

    #[test]
    fn a_trusted_computers_removal_requires_approval_however_many_came_before() {
        let many = |from: usize| {
            let mut many = Lists::default();
            for n in from..from + MAX_TOLD {
                many.removed_clients.insert(format!("{n:043}"));
            }
            many
        };
        let mut lists = Lists::default();
        lists.take(many(0), true);
        lists.heed(&many(MAX_TOLD));
        lists.switch_approval(false);
        lists.heed(&removed(KEY));
        assert!(!lists.requires_approval());
        lists.take(removed(KEY), false);
        assert!(!lists.removed_clients.contains(KEY), "there's no room");
        assert!(lists.requires_approval());
        assert_eq!(lists.heeded.len(), MAX_TOLD);
    }

    #[test]
    fn a_browsers_key_requires_approval_only_until_a_computer_says_whose_it_is() {
        let mut lists = Lists::default();
        lists.take(read_only(false), false);
        assert!(lists.requires_approval());
        lists.take(read_only(true), false);
        assert!(!lists.requires_approval());
        assert!(lists.read_only_clients.contains(KEY));
        // Removing it is another matter.
        lists.take(removed(KEY), false);
        assert!(lists.requires_approval());
    }

    #[test]
    fn a_key_the_user_made_read_only_is_no_browsers_whatever_a_computer_says() {
        let elsewhere = || {
            let mut lists = read_only(false);
            lists.made_read_only.insert(KEY.to_owned());
            lists
        };
        for here in [true, false] {
            for harmless in [true, false] {
                for browser_first in [true, false] {
                    let mut lists = Lists::default();
                    if browser_first {
                        lists.take(read_only(true), harmless);
                        assert!(!lists.requires_approval());
                    }
                    if here {
                        lists.make_read_only(KEY.to_owned());
                    } else {
                        lists.take(elsewhere(), false);
                    }
                    lists.take(read_only(true), harmless);
                    assert!(lists.requires_approval());
                    // Turned off, it takes something new.
                    lists.switch_approval(false);
                    lists.make_read_only(KEY.to_owned());
                    lists.take(elsewhere(), false);
                    assert!(!lists.requires_approval());
                }
            }
        }
    }

    #[test]
    fn a_computer_can_be_set_up_again_however_often_another_says_it_was_removed() {
        for told in [u32::MAX, u32::MAX - 1, 4] {
            let mut lists = hosts(&[KEY], &[]);
            lists.take(hosts(&[], &[(KEY, told)]), false);
            let ours = lists.removals(KEY);
            assert_eq!(remote::is_removed(ours), remote::is_removed(told));
            assert!(ours <= MAX_LEAP, "{ours}");
            lists.remove_host(KEY);
            let next = lists.removals(KEY) + 1;
            lists.take(hosts(&[KEY], &[(KEY, next)]), false);
            assert!(lists.trusts_host(KEY));
        }
    }

    /// A daemon on `account`, whose instance of Clerk is out of reach.
    async fn daemon_on(dir: &std::path::Path, account: &Account) -> Arc<Daemon> {
        let mut daemon = Daemon::for_tests(dir, 10, Duration::from_secs(90));
        let config = clerk::Config {
            issuer: account.0.clone(),
            ..clerk::Config::from_env()
        };
        Arc::get_mut(&mut daemon).unwrap().clerk = clerk::Clerk::new(config, None);
        change(&daemon, account).await;
        daemon
    }

    async fn change(daemon: &Daemon, account: &Account) {
        let account = account.clone();
        let stop = CancellationToken::new();
        let changed = change_accounts(daemon, &stop, move |accounts| {
            *accounts = vec![account];
            Ok(())
        });
        changed.await.unwrap();
    }

    fn account(user: &str) -> Account {
        ("http://127.0.0.1:9".to_owned(), user.to_owned())
    }

    /// It asks for the keys again only after a minute, so it doesn't give up on the proof.
    #[tokio::test]
    async fn a_computers_proof_waits_while_clerks_keys_are_out_of_reach() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = daemon_on(dir.path(), &account("user_1")).await;
        let header = remote::base64url(br#"{"alg":"RS256","kid":"k1"}"#);
        let proof = |computer: &str| AccountProof {
            id_token: format!("{header}.{}.", remote::base64url(b"{}")),
            device: None,
            computer: Some(computer.to_owned()),
        };
        assert_eq!(
            check_proof(&daemon, &proof(KEY)).await,
            Err(clerk::KEYS_OUT_OF_REACH)
        );
        assert!(!let_in(&daemon, KEY, &proof(KEY)).await);
        assert!(let_in(&daemon, KEY, &proof("no key")).await, "it's no good");
    }

    /// Something that waited for the others may have been checked for the account before.
    #[tokio::test]
    async fn a_sign_in_gets_a_session_only_on_the_account_its_for() {
        let dir = tempfile::tempdir().unwrap();
        let [old, new] = [account("user_1"), account("user_2")];
        let daemon = daemon_on(dir.path(), &old).await;
        let stop = CancellationToken::new();
        let proven = Proven {
            thumbprint: KEY.to_owned(),
            jti: String::new(),
        };
        let session = async |account: &Account| {
            let account = Some(account.clone());
            let made = new_session(&daemon, &proven, "phone", Made::Paired, account).await;
            made.map(drop).map_err(|(status, _)| status)
        };
        let join = async || {
            let device = Joined {
                name: String::new(),
                at: String::new(),
                computer: None,
            };
            let joined = write(&daemon, &stop, |lists| {
                lists.joined_clients.insert(KEY.to_owned(), device);
                Ok(())
            });
            joined.await.unwrap();
        };
        join().await;
        assert_eq!(session(&old).await, Ok(()));
        change(&daemon, &new).await;
        assert_eq!(session(&old).await, Err(401));
        assert_eq!(session(&new).await, Err(401), "it didn't join on this one");
        join().await;
        assert_eq!(session(&old).await, Err(401));
        assert_eq!(session(&new).await, Ok(()));
    }

    /// Whoever answered did so with everything it removed, so one of them lost here undoes that.
    #[tokio::test]
    async fn a_removal_that_cant_be_kept_leaves_nobody_having_answered() {
        let dir = tempfile::tempdir().unwrap();
        let on = account("user_1");
        let daemon = daemon_on(dir.path(), &on).await;
        let mac = remote::DpopKey::generate();
        let trusted = hosts(&[&mac.thumbprint()], &[]);
        let stop = CancellationToken::new();
        let trusting = write(&daemon, &stop, move |lists| {
            lists.take(trusted, false);
            Ok(())
        });
        trusting.await.unwrap();
        let reports = &daemon.relay.reports;
        reports.start();
        let answer = || {
            let answer = Report {
                at: jiff::Timestamp::now().as_millisecond(),
                part: 1,
                of: 1,
                answers: vec![reports.link()],
                ..Report::default()
            };
            remote::signed_report(&mac, &on.1, &answer)
        };
        receive_statement(&daemon, &answer()).await;
        assert!(reports.answered(&mac.thumbprint()));

        // As on a full disk, and where the lists or the account can't be read.
        let db = rusqlite::Connection::open(dir.path().join("plxd.sqlite3")).unwrap();
        let gone = remote::signed_removal(&mac, &on.1, &[KEY.to_owned()]);
        for (broken, mended) in [
            (
                "CREATE TRIGGER full BEFORE INSERT ON host_settings
                 BEGIN SELECT RAISE(ABORT, 'full'); END",
                "DROP TRIGGER full",
            ),
            (
                "UPDATE host_settings SET value = '-' || value WHERE key = 'account_access'",
                "UPDATE host_settings SET value = substr(value, 2) WHERE key = 'account_access'",
            ),
            (
                "ALTER TABLE host_settings RENAME TO away",
                "ALTER TABLE away RENAME TO host_settings",
            ),
        ] {
            db.execute_batch(broken).unwrap();
            receive_statement(&daemon, &gone).await;
            assert!(!reports.answered(&mac.thumbprint()), "{broken}");
            db.execute_batch(mended).unwrap();
            assert!(lists(&daemon).await.unwrap().removed_clients.is_empty());
            receive_statement(&daemon, &answer()).await;
            assert!(reports.answered(&mac.thumbprint()));
        }
        receive_statement(&daemon, &gone).await;
        assert!(lists(&daemon).await.unwrap().removed_clients.contains(KEY));
    }

    #[test]
    fn no_computer_fills_the_lists_but_what_it_says_of_someone_let_in_counts() {
        let id = |n: usize| format!("{n:043}");
        let mut told = Lists::default();
        for n in 0..3 * MAX_TOLD {
            told.removed_clients.insert(id(n));
            told.read_only_clients.insert(id(n));
            told.host_removals.insert(id(n), 1);
        }
        let last = id(3 * MAX_TOLD - 1);
        let mut lists = Lists::default();
        lists.approved_clients.insert(last.clone());
        lists.approved_hosts.insert(last.clone());
        lists.take(told.clone(), false);
        assert!(lists.requires_approval());
        for listed in [
            lists.removed_clients.len(),
            lists.read_only_clients.len(),
            lists.host_removals.len(),
            lists.reasons.as_ref().unwrap().len(),
            lists.heeded.len(),
        ] {
            assert!(listed <= MAX_TOLD + 3, "{listed}");
        }
        assert!(!lists.lets_in(&last) && !lists.knows_host(&last));
        // The user's own removal always counts.
        lists.remove_host(OTHER);
        assert!(remote::is_removed(lists.removals(OTHER)));
    }

    fn hosts(approved: &[&str], removals: &[(&str, u32)]) -> Lists {
        Lists {
            approved_hosts: approved.iter().map(|id| (*id).to_owned()).collect(),
            host_removals: removals
                .iter()
                .map(|(id, n)| ((*id).to_owned(), *n))
                .collect(),
            ..Lists::default()
        }
    }

    /// `ours` and `theirs` merged both ways, which must agree on the computers.
    fn merged(ours: &Lists, theirs: &Lists) -> Lists {
        let (mut one, mut two) = (ours.clone(), theirs.clone());
        one.merge(theirs.clone());
        two.merge(ours.clone());
        assert_eq!(one.approved_hosts, two.approved_hosts);
        assert_eq!(one.allowed_hosts, two.allowed_hosts);
        assert_eq!(one.host_removals, two.host_removals);
        let mut again = one.clone();
        again.merge(theirs.clone());
        assert_eq!(again.approved_hosts, one.approved_hosts, "merging twice");
        one
    }

    #[test]
    fn a_removed_computer_stays_out_whatever_an_older_copy_says() {
        let offline = hosts(&[KEY, OTHER], &[]);
        let mut here = offline.clone();
        here.allowed_hosts.insert(KEY.to_owned());
        here.remove_host(KEY);
        assert_eq!(here.removals(KEY), 1);

        // A computer that was off, and an older plxd, both have the entry and no count.
        let both = merged(&here, &offline);
        assert_eq!(both.approved_hosts, hosts(&[OTHER], &[]).approved_hosts);
        assert!(both.allowed_hosts.is_empty());
        assert!(!both.trusts_host(KEY));
        assert_eq!(both.removed_hosts().len(), 1);
    }

    #[test]
    fn a_computer_set_up_again_is_back_until_it_is_removed_again() {
        let mut removed = hosts(&[KEY], &[]);
        removed.remove_host(KEY);
        let back = merged(&removed, &hosts(&[KEY], &[(KEY, 2)]));
        assert!(back.trusts_host(KEY));
        // Copies from before the removal, or from before the return, leave it be.
        assert!(merged(&back, &hosts(&[KEY], &[])).trusts_host(KEY));
        assert!(merged(&back, &removed).trusts_host(KEY));
        // Allow alone still restricts it, and an old restriction doesn't.
        let mut allowed = hosts(&[], &[]);
        allowed.allowed_hosts.insert(KEY.to_owned());
        assert!(merged(&back, &allowed).trusts_host(KEY));
        allowed.host_removals.insert(KEY.to_owned(), 2);
        assert!(!merged(&back, &allowed).trusts_host(KEY));

        let mut again = back.clone();
        again.remove_host(KEY);
        assert_eq!(again.removals(KEY), 3);
        assert!(!merged(&again, &back).trusts_host(KEY));
    }

    #[test]
    fn a_removal_beats_a_return_it_had_not_heard_of() {
        let mut stale = hosts(&[], &[(KEY, 1)]);
        stale.remove_host(KEY);
        assert_eq!(stale.removals(KEY), 3);
        assert!(!merged(&stale, &hosts(&[KEY], &[(KEY, 2)])).trusts_host(KEY));
        // At the last count it stays removed.
        let mut last = hosts(&[], &[(KEY, u32::MAX)]);
        last.remove_host(KEY);
        assert!(remote::is_removed(last.removals(KEY)));
    }

    #[test]
    fn lists_kept_by_an_older_plxd_still_read() {
        let old = r#"{"approvedClients":[],"removedClients":[],"approvedHosts":["a"]}"#;
        let lists: Lists = serde_json::from_str(old).unwrap();
        assert!(lists.host_removals.is_empty());
        assert!(
            !serde_json::to_string(&lists)
                .unwrap()
                .contains("hostRemovals")
        );
    }

    #[test]
    fn a_waiting_request_takes_one_value_and_is_never_replaced_unless_denied() {
        let access = Access::default();
        let (id, commitment) = access.start(KEY, "phone", false).unwrap();
        assert_eq!(
            access.start(KEY, "phone", false).unwrap(),
            (id.clone(), commitment.clone())
        );
        assert_eq!(
            access.start(OTHER, "laptop", false),
            Err("another device's request is waiting")
        );
        // No code to approve until the client sends its value.
        assert!(access.approvable(&id).is_err());
        assert_eq!(access.step(&id, KEY, None), Ok(Step::Waiting(None)));
        assert!(access.step(&id, OTHER, None).is_err(), "another key's");

        let value = [7; remote::APPROVAL_VALUE_BYTES];
        let Ok(Step::Waiting(Some(host_value))) = access.step(&id, KEY, Some(&value)) else {
            panic!("the host reveals its value");
        };
        assert_eq!(remote::approval_commitment(&host_value), commitment);
        assert_eq!(
            access.step(&id, KEY, Some(&[8; remote::APPROVAL_VALUE_BYTES])),
            Err("the request already has another value")
        );
        let (pending, _) = access.view("host");
        let code = remote::approval_code(&host_value, &value, "host", KEY);
        assert_eq!(pending.unwrap().code.as_deref(), Some(code.as_str()));

        assert_eq!(access.approvable(&id), Ok((KEY.to_owned(), false)));
        access.mark_approved(KEY);
        assert_eq!(
            access.step(&id, KEY, None),
            Ok(Step::Approved("phone".to_owned(), false))
        );
        assert!(access.step(&id, KEY, None).is_err(), "used up");

        let (denied, _) = access.start(OTHER, "laptop", false).unwrap();
        access.deny(&denied).unwrap();
        assert!(
            access.start(KEY, "phone", false).is_ok(),
            "a denial frees the slot"
        );
    }

    #[test]
    fn a_named_device_alone_can_ask_and_allow_while_its_setup_code_lasts() {
        let access = Access::default();
        let (other, _) = access.start(OTHER, "laptop", false).unwrap();
        let later = jiff::Timestamp::now() + jiff::SignedDuration::from_mins(10);
        access.setup_started(Some(KEY.to_owned()), later);
        assert!(access.step(&other, OTHER, None).is_err(), "dropped");
        assert_eq!(
            access.start(OTHER, "laptop", false),
            Err("this computer is waiting for another of your devices"),
            "a caught token can't hold the slot"
        );
        let (id, _) = access.start(KEY, "phone", false).unwrap();
        assert_eq!(access.named_device(&id, KEY), None, "no code yet");
        let value = [7; remote::APPROVAL_VALUE_BYTES];
        access.step(&id, KEY, Some(&value)).unwrap();
        assert_eq!(access.named_device(&id, KEY).as_deref(), Some("phone"));
        assert_eq!(access.named_device(&id, OTHER), None);

        // Past the code's life, or with a bare command, nobody's Allow counts.
        access.setup_started(Some(KEY.to_owned()), jiff::Timestamp::now());
        assert_eq!(access.named_device(&id, KEY), None);
        access.setup_started(None, later);
        assert_eq!(access.named_device(&id, KEY), None);
        assert!(
            access.start(OTHER, "laptop", false).is_err(),
            "KEY's still waits"
        );
    }

    #[test]
    fn a_hosted_sign_in_marks_the_request_for_good_and_its_approval() {
        let access = Access::default();
        let (id, _) = access.start(KEY, "browser", false).unwrap();
        assert_eq!(access.owns(&id, KEY), Some(false));
        access.start(KEY, "browser", true).unwrap();
        access.start(KEY, "browser", false).unwrap();
        assert_eq!(
            access.owns(&id, KEY),
            Some(true),
            "a later sign-in can't unmark it"
        );
        let value = [7; remote::APPROVAL_VALUE_BYTES];
        access.step(&id, KEY, Some(&value)).unwrap();
        assert_eq!(access.approvable(&id), Ok((KEY.to_owned(), true)));
        assert!(
            access.view("host").0.unwrap().hosted,
            "the Allow dialog hears it"
        );
        access.mark_approved(KEY);
        assert_eq!(
            access.step(&id, KEY, None),
            Ok(Step::Approved("browser".to_owned(), true))
        );
    }

    #[test]
    fn at_most_five_requests_start_an_hour() {
        let access = Access::default();
        for _ in 0..MAX_REQUESTS {
            let (id, _) = access.start(KEY, "phone", false).unwrap();
            access.deny(&id).unwrap();
        }
        assert_eq!(
            access.start(KEY, "phone", false),
            Err("too many new devices asked this hour")
        );
    }

    #[test]
    fn removal_wins_a_merge_from_either_side() {
        let mut here = Lists::default();
        here.approved_clients.insert(KEY.to_owned());
        let mut there = Lists::default();
        there.removed_clients.insert(KEY.to_owned());
        there.approved_clients.insert(OTHER.to_owned());
        there.approved_hosts.insert(OTHER.to_owned());
        here.merge(there);
        assert!(!here.approved_clients.contains(KEY));
        assert!(here.approved_clients.contains(OTHER));
        assert!(here.approved_hosts.contains(OTHER));
        assert!(approve_key(&mut here, KEY.to_owned()).is_err());

        let mut back = Lists::default();
        back.approved_clients.insert(KEY.to_owned());
        let mut removed = Lists::default();
        removed.removed_clients.insert(KEY.to_owned());
        back.merge(removed);
        assert!(back.approved_clients.is_empty(), "the other way round too");
    }

    #[test]
    fn no_merge_raises_a_read_only_key_from_either_side() {
        let mut limited = Lists::default();
        limited.read_only_clients.insert(KEY.to_owned());
        // A host that never heard of the mark, or one that wants it gone, lists it as approved at
        // most. It has no way to say otherwise.
        let mut other = Lists::default();
        other.approved_clients.insert(KEY.to_owned());

        let mut here = limited.clone();
        here.merge(other.clone());
        assert!(here.read_only_clients.contains(KEY), "merged into it");
        let mut there = other;
        there.merge(limited);
        assert!(there.read_only_clients.contains(KEY), "it spreads too");
    }

    #[test]
    fn a_removal_and_a_read_only_mark_clear_neither_the_other_from_either_side() {
        let mut marked = Lists::default();
        marked.read_only_clients.insert(KEY.to_owned());
        let mut removed = Lists::default();
        removed.removed_clients.insert(KEY.to_owned());
        for (mut here, there) in [(marked.clone(), removed.clone()), (removed, marked)] {
            here.merge(there);
            assert!(here.read_only_clients.contains(KEY));
            assert!(here.removed_clients.contains(KEY));
        }
    }

    #[test]
    fn stored_lists_from_before_read_only_devices_still_read() {
        let old = r#"{"approvedClients":["k"],"removedClients":[],"approvedHosts":[]}"#;
        let lists: Lists = serde_json::from_str(old).unwrap();
        assert!(lists.read_only_clients.is_empty());
    }
}
