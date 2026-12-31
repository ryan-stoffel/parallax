use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Params of `remote/pair`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RemotePairParams {}

/// Result of `remote/pair`: a one-time pairing code another computer on this network enters
/// (PLX-641, 0065).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RemotePairResult {
    /// Such as `7KQ-4M2`. It works once, until `expiresAt`, and locks after 5 wrong tries. A
    /// newer code replaces it.
    pub code: String,
    /// When the code stops working, in RFC 3339.
    pub expires_at: String,
    /// The name this host advertises over mDNS while the code waits.
    pub name: String,
    /// Where another computer can reach this one, best first, for when mDNS can't find it: its
    /// LAN address, then its Tailscale address. Each is an IP, with `:port` when plxd listens on
    /// another port than 7341.
    pub addresses: Vec<String>,
}

/// Params of `remote/sessions`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSessionsParams {}

/// Result of `remote/sessions` and `remote/revoke`: the paired clients' sessions, oldest first.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSessionsResult {
    /// The sessions.
    pub sessions: Vec<RemoteSession>,
    /// Whether plxd is listening for paired clients now.
    pub listening: bool,
    /// Whether a pairing code is waiting, so plxd advertises itself over mDNS. False once the
    /// code is used, locked, or expired.
    pub pairing: bool,
    /// The SHA-256 fingerprint of the listener's certificate, in hex, while it listens: what a
    /// browser shows for it, to check before trusting it (PLX-651).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fingerprint: Option<String>,
    /// Why it isn't while `remote` is on, such as the port being in use by another program.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub problem: Option<String>,
    /// The relay connection while `relay` is on (PLX-652, 0068). An older plxd leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub relay: Option<RelayStatus>,
}

/// plxd's connection to Parallax Relay (PLX-652, 0068).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayStatus {
    /// Whether plxd is connected and the relay accepted its host key.
    pub connected: bool,
    /// Where webhooks reach this host through the relay, to be followed by `/<hookId>/<token>`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hook_url: Option<String>,
    /// Why it isn't connected, such as this host not being registered yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub problem: Option<String>,
}

/// Params of `relay/hosts`: the hosts the signed-in user has on Parallax Relay.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayHostsParams {
    /// The user's Clerk session token. plxd sends it to the relay and keeps nothing of it.
    pub token: String,
}

/// Params of `relay/check` (PLX-1356).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayCheckParams {
    /// The user's Clerk session token, which also checks the sign-in. plxd sends it to the relay
    /// and keeps nothing of it. Without one, as plxd keeps none, the sign-in check is whether the
    /// relay accepts this host's key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub token: Option<String>,
}

/// A part of the path a client's connection takes through Parallax Relay.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum RelayCheckPart {
    /// The account: the Clerk token, or this host's registration.
    SignIn,
    /// plxd's connection to the relay, and the relay being new enough to check.
    Relay,
    /// plxd's remote listener.
    Listener,
    /// A stream through the relay, back to the listener.
    Stream,
}

/// Result of `relay/check` (PLX-1356): whether a real stream through the relay reached this host's
/// listener, with TLS pinned to its own host id, and if not, the first part that failed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayCheckResult {
    /// The first part that failed. The parts after it weren't checked. None when all passed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub failed: Option<RelayCheckPart>,
    /// What went wrong, for people.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub problem: Option<String>,
    /// What to do about it, for people.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fix: Option<String>,
    /// How long the stream took, from asking the relay to reading the listener's answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub round_trip_ms: Option<u64>,
    /// This result as text to paste into a bug report. It holds no token, ticket, session, or user
    /// id, and only the start of the host id.
    pub diagnostics: String,
}

/// Params of `relay/remove`: removes one of the signed-in user's hosts from Parallax Relay,
/// which frees its place: an account holds 10.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayRemoveParams {
    /// The user's Clerk session token.
    pub token: String,
    /// The host's relay id.
    pub host_id: String,
}

/// Result of `relay/hosts` and `relay/remove`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayHostsResult {
    /// The user's hosts on the relay.
    pub hosts: Vec<RelayHost>,
    /// The relay ids of hosts that left the account, by Remove or by moving to another user, until
    /// they register under this user again (PLX-1351). The only proof a host left: not being in
    /// `hosts` proves nothing, since a relay that lost its data lists nothing. An older relay
    /// leaves it out, which says nothing either way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub removed: Option<Vec<String>>,
    /// For `relay/hostsChanged`, when the relay tells this host as the list changes (PLX-2016).
    /// Absent when nothing does, so the caller has to ask again to know: while this host isn't
    /// connected to the relay or isn't on the account, and from an older relay or plxd.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u64>,
}

/// Params of `relay/hostsChanged` (PLX-2016).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayHostsChangedParams {
    /// The `version` that came with the list the caller has. The answer waits until the list may
    /// have changed since, the request is cancelled, or the connection closes.
    pub after: u64,
}

/// Result of `relay/hostsChanged`. It says nothing of what changed: `relay/hosts` does.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayHostsChangedResult {}

/// A host the signed-in user has on Parallax Relay.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayHost {
    /// Its relay id.
    pub host_id: String,
    /// Its name, as it registered.
    pub name: String,
    /// Whether it is connected to the relay now.
    pub online: bool,
    /// Whether it is the plxd that answered: this computer.
    pub this_computer: bool,
    /// Its traffic against the relay's daily cap. An older relay leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub usage: Option<RelayUsage>,
}

/// A host's traffic through Parallax Relay today, as the relay counts it (PLX-1357).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayUsage {
    /// The bytes its streams carried this UTC day, both ways together.
    pub bytes: u64,
    /// The bytes a day past which the relay refuses its streams.
    pub limit: u64,
    /// When the count starts again, in milliseconds since the epoch: the next 00:00 UTC.
    pub resets_at: u64,
}

/// Params of `relay/register`: registers a host with Parallax Relay under the signed-in user.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayRegisterParams {
    /// The user's Clerk session token. plxd sends it to the relay once and keeps nothing of it.
    pub token: String,
    /// Another computer's registration, from its `relay/sign` over this token's hash, to post in
    /// its place (PLX-1146). Absent registers this host.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub signed: Option<RelaySignResult>,
}

/// Params of `relay/sign` (PLX-1146): signs this host's relay registration for a token that stays
/// on another computer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelaySignParams {
    /// The token's SHA-256, in base64url without padding.
    pub token_hash: String,
    /// The token's Clerk user id (`sub`), which this host records as its account (0091). Only a
    /// trusted connection's caller sets it, never the relay.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub user_id: Option<String>,
    /// The Clerk instance that user is on, by its issuer (PLX-1465). Absent, as from a caller
    /// before then, is the development instance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub issuer: Option<String>,
}

/// Params of `relay/move` (PLX-1465): moves this host from the account it's on to the same user's
/// production account, on the relay and here.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayMoveParams {
    /// A token of the production account, which plxd checks against production's keys and then
    /// trusts beside the account it's on. Sent to the relay once and not kept.
    pub token: String,
    /// A token of the account the host is on now, which the relay checks. Not kept.
    pub from: String,
}

/// Result of `relay/move`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayMoveResult {}

/// Result of `relay/sign`: what `relay/register`'s `signed` takes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelaySignResult {
    /// Its relay id: its host key's JWK thumbprint.
    pub host_id: String,
    /// Its host key's P-256 public x coordinate, in base64url.
    pub x: String,
    /// Its y coordinate.
    pub y: String,
    /// Its name.
    pub name: String,
    /// Its ES256 signature over the registration message, in base64url.
    pub signature: String,
}

/// A paired client's session.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSession {
    /// Its id, which `remote/revoke` takes.
    pub id: String,
    /// The name the client gave while pairing.
    pub name: String,
    /// When it paired, in RFC 3339.
    pub created_at: String,
    /// Whether this session has a live authenticated socket. Older hosts omit it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub connected: Option<bool>,
    /// Whether its device is read-only, which refuses it everything but reads. Absent means full
    /// access.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(as = "Option<bool>", optional)]
    pub read_only: bool,
}

/// Params of `access/setReadOnly`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessSetReadOnlyParams {
    /// A session of the device, by the id `remote/sessions` lists.
    pub id: String,
}

/// Params of `remote/revoke`: ends a session and closes its connections.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RemoteRevokeParams {
    /// The session's id, from `remote/sessions`.
    pub id: String,
}

/// Params of `relay/id`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayIdParams {
    /// A random value of the client's, 16 to 128 characters, for the host to sign with the key its
    /// relay id names. An older plxd leaves the signature out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub challenge: Option<String>,
}

/// Result of `relay/id` (0091): this host's relay id, the JWK thumbprint of its host key, which an
/// `account:` connection pins, and its current routes, so a client can refresh them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayIdResult {
    /// Its relay id.
    pub host_id: String,
    /// Where the host can be reached now, best first, as its `/.well-known/parallax` descriptor
    /// lists them: its LAN address, its Tailscale address, then `relay:<hostId>` while plxd is
    /// connected to the relay. Each address is an IP, with `:port` when plxd listens on another
    /// port than 7341. An older plxd leaves it out.
    #[serde(default)]
    #[ts(as = "Option<Vec<String>>", optional)]
    pub routes: Vec<String>,
    /// What shows the host holds the key `host_id` names, when the client sent a challenge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub signed: Option<SignedChallenge>,
}

/// A host key's signature of a client's challenge.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SignedChallenge {
    /// The key's P-256 coordinates, whose JWK thumbprint is the relay id, as base64url.
    pub x: String,
    /// See `x`.
    pub y: String,
    /// The ECDSA signature with SHA-256 of `parallax-relay-id`, a line break, and the challenge, as
    /// the 64 bytes of r and s in base64url.
    pub signature: String,
}

/// Params of `relay/pushKey`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayPushKeyParams {}

/// Result of `relay/pushKey` (0100): the key this host seals a push's title and text with, for a
/// phone's notification service extension to open.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelayPushKeyResult {
    /// The relay id its pushes carry, which the phone keeps the key under.
    pub host_id: String,
    /// 32 random bytes, for AES-256-GCM, in base64url.
    pub key: String,
}

/// Params of `access/signOut`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessSignOutParams {}

/// Params of `access/get`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessGetParams {
    /// A `version` the caller already has: the answer waits until the state changes from it, the
    /// request is cancelled, or the connection closes. Absent answers at once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub after: Option<u64>,
}

/// Who may sign in to this host with its account (0091), and what waits for the user.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessState {
    /// Changes whenever anything below does, for `access/get`'s `after`.
    pub version: u64,
    /// The Clerk user id this host registered with the relay under, if it has.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub account: Option<String>,
    /// The `DPoP` key thumbprints of the approved clients.
    pub approved_clients: Vec<String>,
    /// The thumbprints of removed clients, which are never approved again.
    pub removed_clients: Vec<String>,
    /// The relay ids of the account's approved hosts.
    pub approved_hosts: Vec<String>,
    /// Hosts added with Allow alone (0091), apart from `approved_hosts`, which is all an older
    /// client reads: clients use them and copy lists to them, but take no keys or host ids from
    /// them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<String>>", optional)]
    pub allowed_hosts: Vec<String>,
    /// The thumbprints of read-only clients. A merge can't take one off (0091).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<String>>", optional)]
    pub read_only_clients: Vec<String>,
    /// How often each host was removed from the account and added back since, by its relay id: odd
    /// while it's removed, even once it's back (0115). A host not here was never removed. Lists
    /// that carry a lower number for a host are from before its last change, so what they say of
    /// it doesn't count. An older plxd leaves it out.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[ts(as = "Option<BTreeMap<String, u32>>", optional)]
    pub host_removals: BTreeMap<String, u32>,
    /// The devices that let themselves in (0116), which nobody approved by hand, so they're apart
    /// from `approved_clients` and no client copies them to another host. This and the rest down to
    /// `require_approval` are behind the `accountJoin` capability.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<JoinedClient>>", optional)]
    pub joined_clients: Vec<JoinedClient>,
    /// The computers trusted here on their [`AccountProof`] alone (0116), kept apart the same way.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<String>>", optional)]
    pub joined_hosts: Vec<String>,
    /// Whether this computer can show the account's other ones that it's on the account. False
    /// until `access/prove` gives it an [`AccountProof`] for the account it's on now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub proven: Option<bool>,
    /// `requireApproval` in `host/settings`: nothing joins here by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub require_approval: Option<bool>,
    /// Those of `read_only_clients` that are browsers' keys (0108), which start read-only and so are
    /// no reason to require approval. A client copies them to the other hosts.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<String>>", optional)]
    pub browser_clients: Vec<String>,
    /// The names of the account's computers that were online but didn't say what they removed, the
    /// last time something would have joined here by itself (0116). It needed a code instead. One
    /// from before `accountJoin` never says.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<String>>", optional)]
    pub unanswered: Vec<String>,
    /// A new device's request, while it waits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pending: Option<AccessRequest>,
    /// The name of the device the latest `access/setupCode` code approved, once one has.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub setup_approved: Option<String>,
}

/// A device that let itself in with the account (0116).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct JoinedClient {
    /// The device's `DPoP` key thumbprint.
    pub thumbprint: String,
    /// The name it gave.
    pub name: String,
    /// When it first got in, in RFC 3339.
    pub joined_at: String,
    /// The relay id of the computer it runs on, once that computer's proof names it back, so removing
    /// the device can remove that computer too.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub computer: Option<String>,
}

/// What shows a device's or a computer's key belongs to the account (0116): the ID token of a
/// browser sign-in whose `nonce` is the hash of the keys here. It opens nothing by itself, since
/// whoever shows it must also hold the key.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccountProof {
    /// Clerk's ID token, from the OAuth application that does only this.
    pub id_token: String,
    /// The device's `DPoP` key thumbprint, if the sign-in named one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub device: Option<String>,
    /// The computer's relay id, if the sign-in named one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub computer: Option<String>,
}

/// A new device's request to sign in, which one of the user's approved devices approves once
/// both show the same code.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessRequest {
    /// Its id, which `access/approve` and `access/deny` take.
    pub id: String,
    /// The name the device gave.
    pub name: String,
    /// The device's `DPoP` key thumbprint.
    pub thumbprint: String,
    /// Its 6 digits, once the device sent its random value. Until then it can't be approved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub code: Option<String>,
    /// When it lapses, in RFC 3339.
    pub expires_at: String,
    /// It came through the hosted browser client (0108): its token's OAuth application, or the
    /// relay stream it came on, says so. Its Allow is read-only unless the approver unticks it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(as = "Option<bool>", optional)]
    pub hosted: bool,
}

/// Params of `access/merge`: lists another host keeps, merged into this one's. A removed key
/// stays removed and leaves the approved list.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessMergeParams {
    /// Approved client thumbprints.
    #[serde(default)]
    pub approved_clients: Vec<String>,
    /// Removed client thumbprints.
    #[serde(default)]
    pub removed_clients: Vec<String>,
    /// Approved host ids.
    #[serde(default)]
    pub approved_hosts: Vec<String>,
    /// Host ids added with Allow alone.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<String>>", optional)]
    pub allowed_hosts: Vec<String>,
    /// Read-only client thumbprints. A merge only adds to them, so it can't raise a device.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<String>>", optional)]
    pub read_only_clients: Vec<String>,
    /// How often each host was removed and added back, as [`AccessState::host_removals`]. The
    /// higher number for a host wins, and the approved and allowed hosts here count only where
    /// this side's number is as high as the host's own.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[ts(as = "Option<BTreeMap<String, u32>>", optional)]
    pub host_removals: BTreeMap<String, u32>,
    /// Those of `read_only_clients` that are browsers' keys, as [`AccessState::browser_clients`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<String>>", optional)]
    pub browser_clients: Vec<String>,
    /// False when every computer these lists come from has `requireApproval` off, so nothing in them
    /// turns it on here (0116). It turns nothing off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub require_approval: Option<bool>,
    /// The calling device's own proof (0116), when its key is approved here and its computer isn't
    /// trusted: the device vouches for the computer, which is then trusted even with
    /// `requireApproval` on or after being added with Allow alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub proof: Option<AccountProof>,
}

/// Params of `access/approve` and `access/deny`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessRequestParams {
    /// The request's id.
    pub request: String,
}

/// Params of `access/approve`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessApproveParams {
    /// The request's id.
    pub request: String,
    /// Approves the key read-only, the one-way mark of `access/setReadOnly` (0091). Absent is
    /// read-only for a hosted client's request and full access for any other (0108).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub read_only: Option<bool>,
}

/// Params of `access/remove`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessRemoveParams {
    /// The client's `DPoP` key thumbprint.
    pub thumbprint: String,
}

/// Params of `access/forgetHost`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessForgetHostParams {
    /// The relay id of the computer the user removed from their account.
    pub host_id: String,
}

/// Params of `access/setupCode`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessSetupCodeParams {
    /// The `DPoP` key thumbprint of the device whose Add computer gave the setup command. While
    /// the code lasts, that key's Allow is enough, and no other key's request is taken (0091).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub device: Option<String>,
}

/// Result of `access/setupCode`: the code a new computer shows for a signed-in client to type
/// (0091).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccessSetupCodeResult {
    /// 6 digits. A client that types it runs SPAKE2 pairing with it once.
    pub code: String,
    /// When it stops working, in RFC 3339.
    pub expires_at: String,
}
