//! `initialize`, `host/health`, `host/version`, `host/folders`, `host/upload`, and
//! `host/settings/*`.
//! `host/update` is in `crate::self_update`.

use std::collections::BTreeMap;
use std::fs;
use std::io::{Read as _, Seek as _, SeekFrom, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use parallax_protocol::framing::MAX_FRAME_BYTES;
use parallax_protocol::jsonrpc::{ErrorObject, Request};
use parallax_protocol::legacy;
use parallax_protocol::{
    Capabilities, ClientInfo, DEVICE_ICONS, HostFolder, HostFoldersParams, HostFoldersResult,
    HostHealthParams, HostHealthResult, HostQueues, HostReadUploadParams, HostReadUploadResult,
    HostSettings, HostSettingsGetParams, HostSettingsSetParams, HostUploadParams, HostUploadResult,
    HostVersionParams, HostVersionResult, IncompatibleProtocolDetail, InitializeParams,
    InitializeProtocol, InitializeResult, MAX_DEVICE_NAME_CHARS, ProtocolRange, StoreState,
    UploadId, WorktreeKeep,
};
use tokio_util::sync::CancellationToken;
use tracing::{info, warn};
use uuid::Uuid;

use super::Context;
use crate::agents::attached;
use crate::agents::store_error;
use crate::images;
use crate::logging::untrusted;
use crate::server::Daemon;
use crate::server::remote::{access, browsers, close_hosted, hosted_clients};
use crate::worktree::{DEFAULT_BRANCH_PREFIX, valid_branch_prefix};

const SYSTEM_VERSION: &str = "/System/Library/CoreServices/SystemVersion.plist";

/// What `initialize` settled for a connection.
#[derive(Debug)]
pub(crate) struct Session {
    pub protocol: u32,
    pub client: ClientInfo,
    /// The client declared `resyncNotice`: a subscription that falls behind ends with
    /// `events/resync` instead of closing the connection (PLX-455).
    pub resync_notice: bool,
    /// The client didn't declare [`legacy::CLIENT_CAPABILITY`]: an app or phone from before 0093,
    /// which gets the old names.
    pub legacy: bool,
}

/// `initialize`: agrees on a protocol version, or fails with `incompatibleProtocol`.
///
/// The client's range is read first, from the part of the params that never changes shape, so a
/// client from any version gets `incompatibleProtocol` rather than a params error.
pub(crate) fn initialize(
    daemon: &Daemon,
    request: &Request,
) -> Result<(Session, InitializeResult), ErrorObject> {
    let InitializeProtocol { protocol } = request.params()?;
    let Some(version) = ProtocolRange::SUPPORTED.highest_common(protocol) else {
        return Err(ErrorObject::incompatible_protocol(
            &IncompatibleProtocolDetail {
                requested: protocol,
                supported: ProtocolRange::SUPPORTED,
                plxd: crate::version().to_owned(),
            },
        ));
    };
    let InitializeParams {
        client,
        capabilities,
        ..
    } = request.params()?;
    let capability_names = capabilities.0.keys().cloned().collect::<Vec<_>>().join(",");
    info!(
        client = ?untrusted(&client.name),
        client_version = ?untrusted(&client.version),
        protocol = version,
        capabilities = ?untrusted(&capability_names),
        "initialized"
    );
    let result = InitializeResult {
        protocol: version,
        plxd: crate::version().to_owned(),
        start_id: Some(daemon.start_id.clone()),
        log_id: daemon.log.id(),
        capabilities: capabilities_advertised(daemon.orchestrator_computer),
        max_frame_bytes: u64::try_from(MAX_FRAME_BYTES).unwrap_or(u64::MAX),
    };
    let session = Session {
        protocol: version,
        client,
        resync_notice: capabilities.0.contains_key("resyncNotice"),
        legacy: !capabilities.0.contains_key(legacy::CLIENT_CAPABILITY),
    };
    Ok((session, result))
}

/// The capabilities this plxd advertises. M2 adds `accounts` (#117) and `agentClis` (#114),
/// distinct capabilities since the two features (stored API keys and detected CLIs) can ship
/// independently; M3 adds `agents` (#156): the `agent/*` methods and `agent.*` events,
/// `agentReview` (#157): `agent/diff`, `agent/file`, `agent/accept`, `agent/requestChanges`, and
/// `agent.accepted`, so an editor can tell a host that reviews runs from one that only runs them,
/// `threads` (#110): normal threads, with the `thread/*` and `repo/*` methods and the `repo.*` and
/// `thread.*` events, `runOptions` (PLX-97): `agent/start` and `thread/start` take `model`,
/// `effort`, and `permission`, which an older plxd would silently ignore (0007), and `sendOptions`
/// (PLX-161): `agent/send` takes `effort` and `permission`, likewise, and its successor `sendModel`
/// (PLX-163): `agent/send` also takes `model`, which a `sendOptions`-only plxd would silently
/// ignore, and `sendAccount`: `agent/send` also takes `account`, which can move a run to another
/// backend, a message changing the model, effort, permission, or account waits for a running CLI to
/// exit instead of failing, and `agent.updated` reports the run's `backend`. M4 adds `orchestrator`
/// (PLX-41, 0024): `orchestrator/start` and `Orchestrator.orchestrator`, and `openPr` (PLX-168):
/// `agent/openPr`. `promptImages` (PLX-191, 0026): `agent/start`, `agent/send`, `thread/start`, and
/// `orchestrator/start` take `images`, which an older plxd would silently drop, `turnStarted` lists
/// them, and `agent/image` serves them. Its options are the caps: `maxImages`, and `maxImageBytes`
/// and `maxTotalBytes` of base64 `data`. `approvals` (PLX-222, 0031): `agent/start`,
/// `thread/start`, and `orchestrator/start` take `approvals`, which an older plxd would silently
/// ignore. A run started with it, in Manual, Auto, or Plan, and a thread in Accept Edits too
/// (0034), asks through `approvalRequested` items, which `agent/approve` answers, instead of
/// denying what would prompt. `orchestratorEdit` (PLX-227, 0032): `orchestrator/update`,
/// `orchestrator.updated`, and `icon` on `Orchestrator` and `orchestrator/create`, which an older
/// plxd would silently drop. `iconImages` (PLX-339, 0038): `image` on a project's or repo entry's
/// `icon`, which an older plxd would silently drop. Its option `maxBytes` is the cap on the image's
/// base64 `data`. `orchestratorDelete` (PLX-338): `orchestrator/delete` and `orchestrator.deleted`.
/// `orchestratorPermission` (PLX-394, 0042): a project's `permission`, Auto or Bypass, on
/// `Orchestrator`, `orchestrator/create`, and `orchestrator/update`, which an older plxd would
/// silently drop. Every run in the project, its orchestrator included, runs in it.
/// `orchestratorAutonomy` (PLX-403, 0043): a project's `autonomy`, Ask me, Routine, or Full, on
/// `Orchestrator`, `orchestrator/create`, and `orchestrator/update`, which an older plxd would
/// silently drop. In Ask me plxd refuses the orchestrator's `answer` and sends every question to
/// Needs you. `integrationBranch` (PLX-409, 0045): `baseBranch` and `integrationBranch` on
/// `Orchestrator`, `baseBranch` on `orchestrator/create` and `orchestrator/update`, and `explore`
/// on `agent/start` and `AgentRun`, which an older plxd would silently drop. A run in an
/// orchestrator is cut from its integration branch's tip. `orchestratorPlacement` (PLX-413, 0046):
/// `maxChildren` and `allowApiKeys` on `Orchestrator` and `orchestrator/update`, and `reserve` on a
/// provider instance, which an older plxd would silently drop. An orchestrator's child is placed on
/// an instance with room, or waits as `waiting` until one frees up. `orchestratorTasks` (PLX-398,
/// 0042): `thread/start` takes `project`, to start an orchestrator's child under its orchestrator,
/// which an older plxd would silently ignore, starting a scratch thread. `orchestratorFromThreads`
/// (PLX-419, 0042): `orchestrator/fromThreads`, which makes an orchestrator from threads on one
/// repo entry, each with its own worktree. `pins` (PLX-789): `pinned` on `Thread` and
/// `thread/update`, and `snippets` on `thread/search`, which an older plxd would silently drop.
/// `board` (PLX-940, 0081): `board/list`, `board/add`, `board/update`, and `board/remove`, and
/// `notes.md` and `archived.md` rendered from the items, which `context/write` refuses. `projects`
/// (PLX-732, 0069): `project/create`, `project/delete`, `repo.removed`, `name` on `repo/update`, and
/// `project` on `Repo`. `threadAttention` (PLX-270, 0033): `thread/update`, `repo/update`,
/// `repo.updated`, and `seenAt`, `snoozedUntil`, and `lastPromptAt` on `Thread` and `icon` on
/// `Repo`. `threadLineage` (PLX-369, 0041): `parent`, `forkedFrom`, `title`, and `settled` on
/// `Thread`, `thread/start`'s `parent` and `title`, and `thread/update`'s `title` and `settled`,
/// which an older plxd would silently drop. `threadFork` (PLX-375, 0050): `thread/fork`.
/// `threadMove` (PLX-1538): `thread/export` and `thread/receive`, to move a thread to another
/// computer. `threadMoveWork` (PLX-1992): `thread/inspectWork`, `thread/packWork`,
/// `thread/finishMove`, `thread/undoMove`, `repo/hasCommits`, `bundle/begin` with no `run`, and
/// `thread/receive`'s `work`, to move it with its unpushed commits and uncommitted changes. An older
/// plxd would leave those behind.
/// `claudeRemoteControl` (PLX-1140): `thread/remoteControl`, and a Claude Remote Control thread's
/// follow-ups go to its session on `claude.ai`, which an older plxd would run here instead.
/// `claudeRemoteControlMove` (PLX-1143): `thread/remoteControlOrigin`, where a Claude Remote
/// Control thread's session runs, to move it to that computer. `chatImport` (PLX-883):
/// `thread/importChat` and `thread/importedChats`, chats from `ChatGPT` and `claude.ai` data
/// exports. `threadImport` (PLX-881): `thread/importable` and `thread/import`, past sessions from
/// the Claude, Codex, and Cursor desktop apps. `threadImportRemote` (PLX-1136):
/// `thread/importable`'s and `thread/import`'s `remote`, the Claude Code sessions `claude.ai`
/// keeps, which an older plxd would ignore and answer with the apps' sessions here. `threadNaming`
/// (PLX-610, 0058): `thread/start` takes `naming`, which an older plxd would silently ignore, to
/// name the thread and its branch with the user's own model, and `agent.updated` carries `branch`
/// when plxd renamed it. `checkout`: `thread/start` takes `checkout`, to work in the repo's own
/// checkout instead of a new worktree, and `AgentRun` reports it; an older plxd would silently make
/// a worktree. `repoRefs`: `repo/refs`, and `thread/start` takes `base` and `checkoutRef`, which an
/// older plxd would silently ignore, starting from `HEAD` or the branch the checkout has out.
/// `repoClone` (PLX-905): `repo/clone`, `repo/cloneProgress`, and `repo/remote`, to clone a
/// repository onto this host.
/// `threadTitleInstructions` (PLX-1523): `thread/start`'s `naming` takes `titleInstructions`, the
/// user's own instructions for a thread's title, which an older plxd would silently ignore.
/// `peerGit` (0057): `bundle/*` and `git/startMerge`, for another plxd to move a run's commits
/// to and from this one.
/// `contextAndFast`: `agent/start`, `agent/send`, and `thread/start` take `contextWindow` and
/// `fast`, and `AgentRun` and `agent.updated` report them; an older plxd would silently ignore
/// them.
/// `git` (PLX-298): `agent/gitStatus`, `agent/commit`, and `agent/push`, and `agent/openPr` on a
/// Current checkout thread.
/// `files` (PLX-296): `agent/files`, and `agent/file`'s `working` side, which an older plxd
/// would refuse, to browse a run's folder.
/// `fileEdit` (PLX-590): `agent/fileCreate`, `agent/fileRename`, and `agent/fileDelete`, to change
/// a run's folder from the Files view.
/// `fileWrite` (PLX-1427): `agent/fileWrite`, and `agent/file`'s `hash`, to edit a file's content
/// from the Files view.
/// `pullRequests` (PLX-318): `pr/view` and `pr/act`, and `pullRequests` on `AgentRun` and
/// `agent.updated`, which an older plxd never fills.
/// `prDiff` (PLX-328): `pr/diff`, and `createdAt`, `closedAt`, `mergedAt`, `mergedBy`, `commits`,
/// and `reviews` on `PullRequest`, which an older plxd never fills.
/// `prActions` (PLX-1151): `pr/view` serves the shared GraphQL read (0086) with readiness, review
/// threads, and check ids, and `pr/act` takes `rebase`, `updateBranch`, `rerunFailed`,
/// `rerunJob`, `cancelRun`, and `deleteBranch`, and `method`, `deleteBranch`, and `headSha`, which
/// an older plxd refuses or ignores.
/// `composerMenus` (PLX-359): `agent/commands` and `repo/files`, for the composer's `/` and `@`
/// menus.
/// `githubStatus` (PLX-336): `github/status`.
/// `repoGrep` (PLX-993): `repo/grep`, for the command menu's Search project contents.
/// `repoLogo` (PLX-1272): `repo/logo`, for a repo's icon when it has none.
/// `threadContext` (PLX-372, 0047): `thread/search`, and `agent/start`, `thread/start`, and
/// `agent/send` take `threads`, which an older plxd would silently drop, and `turnStarted` lists
/// them. Its options are the caps: `maxThreads` per message, and `maxSummaryBytes` of each
/// thread's summary.
/// `autoResume` (PLX-371, 0049): `agent/resumeNow`, `agent/autoResume`, `host/settings/get` and
/// `host/settings/set`, the `waiting` status, and `resumeAt` and `autoResume` on `AgentRun` and
/// `agent.updated`.
/// `providers` (0040): `providers/list`, `providers/save`, and `providers/remove`, and a
/// subscription `AccountChoice` naming any enabled instance. `cursor/signIn`,
/// `cursor/signInCancel`, and `cursor/signOut` (0053) sign a Cursor instance in through the
/// SDK.
/// `githubSetup` (PLX-423, 0050): `github/install`, `github/signIn`, and `github/signInCancel`,
/// and `managed`, `installing`, `signingIn`, and `setupNote` on `github/status`, which an older
/// plxd never fills.
/// `threadTools` (PLX-373, 0041): `agent/send`'s and `agent/cancel`'s `from`, `turnStarted`'s
/// `from` and the `interrupted` item, and `pr/link` and `pr/unlink`, which a thread's Parallax
/// tools use. `inbox` (PLX-401, 0043): `inbox/list`, `inbox/seen`, `inbox.added`, and `inbox.seen`.
/// `landList` (PLX-1956): `land/list`, and `land/approve` and `land/sendBack` marking the inbox item
/// that asked seen, so a client offers them only with it. `landing`
/// (PLX-410, 0045): `land/queue`, `land/approve`, `land/sendBack`, and `autoLand` on `Orchestrator`
/// and `orchestrator/update`, which an older plxd would silently ignore. `checks` (PLX-411, 0045):
/// `checks` and `proposedChecks` on `Orchestrator` and `orchestrator/update`, which an older plxd
/// would silently ignore, and the checks running after each landing. `orchestratorEpochs` (PLX-937,
/// 0079): `orchestrator/fresh` and the `epoch` output item. `orchestratorThreads` (PLX-1176,
/// 0093): an orchestrator's run is a thread, with `orchestrator` and `wakeReason` on `Thread`, and
/// `orchestrator/create`'s `repoPath` may be left out for an orchestrator with no repo. `queue` (PLX-370, 0048): `queue/list`,
/// `queue/edit`, `queue/reorder`, `queue/cancel`, `queue/steer`, and `queue.updated`, and
/// `agent/send` takes `delivery`, which an older plxd would silently ignore, queueing a steer.
/// `questions` (PLX-402, 0043): `question/ask`, `question/answer`, `question/escalate`, and
/// `question/list`. `memory` (PLX-405, 0044): `memory/list`, `memory/read`, `memory/write`,
/// `memory/delete`, and `memory/propose`, and shared context paths in 0044's folders. `agentWait`
/// (PLX-451): `agent/wait`. `eventFilters` (PLX-453): `events/subscribe` takes `run` and `shell`,
/// which an older plxd would silently ignore. `eventsBefore` (PLX-490): `agent/events` takes
/// `before`, to page a run's events newest first, and answers it with the run and the log's `seq`;
/// an older plxd would page from the start. `commandIds` (PLX-482, 0052): every request may carry
/// `commandId` in its params. Listed methods keep a receipt so a retry returns the first result.
/// `worktreeCleanup` (PLX-555): `cleanWorktrees` in `host/settings`, which an older plxd would
/// silently ignore, and the sweep that removes a settled thread's merged worktree. `branchPrefix`
/// (PLX-1249): `branchPrefix` in `host/settings`, which an older plxd would silently ignore.
/// `worktreeRules` (PLX-1524): `deletedThreadWorktrees`, `inactiveWorktreeDays`,
/// `archivedWorktreeDays`, `unchangedWorktrees`, and `worktreeKeep` in `host/settings`, which an
/// older plxd would silently ignore, and the rules they set: whether a deleted thread's worktree
/// goes with it, and the sweep that removes an inactive, archived, or unchanged thread's worktree.
/// `connect`
/// (PLX-574, 0056): `connect`, `deviceName`, and `deviceIcon` in `host/settings`, which an older
/// plxd would silently ignore, `connect/devices`, and the tailnet listener. `terminals` (PLX-637):
/// `terminal/*`, the terminals plxd runs for its clients. `orchestration` (PLX-644, 0059):
/// `orchestration/dispatch`, `orchestration/subscribeShell`, `orchestration/subscribeThread`, and
/// `orchestration/threadHistory`, and `held` on `queue.updated` and `queue/*`'s results. `remote`
/// (PLX-641, 0065): `remote` in `host/settings`, `remote/pair`, `remote/sessions`, `remote/revoke`,
/// and the HTTPS listener. `remoteWeb` (PLX-651): `remoteWeb` in `host/settings`, and the web
/// client and browser pairing the HTTPS listener serves while it's on. `relay` (PLX-652, 0068):
/// `relay` in `host/settings`, `relay/register`, `relay/hosts`, `relay/remove`, and `relay` in
/// `remote/sessions`. `relay/sign` (PLX-1146) and `relay/check` (PLX-1356) came later, so an older
/// plxd with `relay` answers them as an unknown method. `schedules` (0063): `schedule/*`, and the webhooks the HTTPS listener
/// serves. `prWatch` (0063): `pr/watch`, `pr/unwatch`, `pr/watches`, `pr/status` (PLX-837),
/// `pr/failureLog` (PLX-1019), `pr/uploadMedia` (PLX-1020), `pr/sharedDiff` (PLX-1021), and
/// `pr/write` and `pr/mergeWhenReady` (PLX-1022).
/// `prGuide` (PLX-1188, 0095): `pr/guide`, a pull request's agent-written guide.
/// `setupScripts` (PLX-650): `repo/scripts`,
/// `repo/saveScripts`, and the `thread.script` event. `fileUploads` (PLX-779, 0071): `host/upload`,
/// which saves a file attached to a message on the host for the agent to read, and
/// `host/readUpload`, which reads it back for the transcript. Its option `maxBytes` is the cap on
/// the file's base64 `data`. `fileChunks` (PLX-833, 0074): `host/upload` takes a file in pieces,
/// with `uploadId`, `offset`, and `last`, and `host/readUpload` and `agent/file`'s `working` side
/// read a slice, with `offset` and `length`, which an older plxd would ignore, sending the whole
/// file or refusing it. Its options are `chunkBytes`, the most file bytes a piece or slice carries,
/// and `maxBytes`, the largest file pieces make. `orchestratorArtifacts` (PLX-941):
/// `context/readBytes` and `context/saveArtifact`, and files of any type in an orchestrator's
/// `artifacts/<thread>/`, which `context/list` lists. `hostUpdate` (PLX-700, 0066): `host/update`,
/// which installs a newer plxd and restarts into it. `hubs` (0089): `hubs/list`, `hubs/save`, and
/// `hubs/remove`, the two provider instances each enabled hub adds, and `hub` on `ProviderInfo`,
/// which an older plxd never fills. `hubAccounts` (PLX-1070): `hubs/accounts/*`, which signs a
/// hub's accounts in through the browser and turns them on, off, or removes them. `providerUpdates`
/// (PLX-746): `providers/updates` and `providers/upgrade`, and `host/update`'s `now`. `checkpoints`
/// (0062): `orchestration/threadRuns`, `orchestration/getTurnDiff`,
/// `orchestration/getFullThreadDiff`, `checkpoint.rollback`, and the `thread.checkpoint` and
/// `thread.reverted` events. `reviewScopes` (PLX-694): `git/reviewCommits` and `git/reviewDiff`.
/// `delegation` (PLX-648, 0063): `task/delegate`, `task/status`, and
/// `thread/mergeBack`. `secrets` (PLX-648, 0063): `secret/request`, `secret/answer`, the
/// `secretRequested` and `secretResolved` transcript items, and `secretRef` in `schedule/save`.
/// `devices` (PLX-886): every `device/*` method and notification. `computerUse` (PLX-897, 0077), on
/// macOS only: `computer/ask`, `computer/status`, and `computer/forget`. `youSync` (0082):
/// `memory/syncList` and `memory/syncRead`, which another of the user's plxds pulls You memory
/// with, and `machine` on a You `MemoryFile`. `orchestratorComputer` (0057), only with
/// [`Config::orchestrator_computer`](crate::server::Config): the `computer` an orchestrator's
/// children run on, on `Orchestrator` and `orchestrator/update`, which a plxd without it refuses.
fn capabilities_advertised(orchestrator_computer: bool) -> Capabilities {
    fn options<const N: usize>(
        pairs: [(&str, serde_json::Value); N],
    ) -> serde_json::Map<String, serde_json::Value> {
        pairs
            .into_iter()
            .map(|(name, value)| (name.to_owned(), value))
            .collect()
    }
    let mut capabilities: BTreeMap<String, serde_json::Map<String, serde_json::Value>> =
        PLAIN_CAPABILITIES
            .iter()
            .map(|name| ((*name).to_owned(), serde_json::Map::new()))
            .collect();
    capabilities.extend([
        (
            "fileChunks".to_owned(),
            options([
                ("chunkBytes", CHUNK_BYTES.into()),
                ("maxBytes", MAX_FILE_BYTES.into()),
            ]),
        ),
        (
            "fileUploads".to_owned(),
            options([("maxBytes", MAX_UPLOAD_BYTES.into())]),
        ),
        (
            "iconImages".to_owned(),
            options([("maxBytes", images::MAX_ICON_BYTES.into())]),
        ),
        (
            "promptImages".to_owned(),
            options([
                ("maxImages", images::MAX_IMAGES.into()),
                ("maxImageBytes", images::MAX_IMAGE_BYTES.into()),
                ("maxTotalBytes", images::MAX_TOTAL_BYTES.into()),
            ]),
        ),
        (
            "threadContext".to_owned(),
            options([
                ("maxThreads", attached::MAX_THREADS.into()),
                ("maxSummaryBytes", attached::SUMMARY_BYTES.into()),
            ]),
        ),
    ]);
    if cfg!(target_os = "macos") {
        capabilities.insert("computerUse".to_owned(), serde_json::Map::new());
    }
    if orchestrator_computer {
        capabilities.insert("orchestratorComputer".to_owned(), serde_json::Map::new());
    }
    // Each capability 0093 renamed, under its old name too, for an app from before it.
    for (old, new) in legacy::CAPABILITIES {
        if let Some(options) = capabilities.get(*new) {
            capabilities.insert((*old).to_owned(), options.clone());
        }
    }
    Capabilities(capabilities)
}

/// The capabilities [`capabilities_advertised`] always advertises with no options.
/// `accountHomes`: plxd expands `~/` in an account's home, makes the folder, and probes each
/// account in its own home, so several accounts of one kind run apart (0088). `accountAccess`:
/// `relay/id`, `access/*`, and account sign-in on the remote listener (0091). `accountJoin` (0116):
/// a device or computer on the account joins by itself with an `AccountProof`, unless
/// `requireApproval` in `host/settings` is on, `access/prove`, and `access/signOut`. `readOnlyDevices`
/// (PLX-1364): `access/setReadOnly`, and a read-only device is refused what isn't a read.
/// `hostRemovals` (0115): `hostRemovals` in `access/get` and `access/merge`, so a removed computer
/// stays removed.
/// `relayPublishing` (PLX-1799): `relayPush` and `relayWebhooks` in `host/settings`.
/// `relayPushKey` (0100): `relay/pushKey`. `agentWork` (0101): `agentWork` in `host/settings`, `load` in
/// `host/health`, `POST /api/auth/peer` on the remote listener, `computers` and `remoteThreads` on
/// `thread/start` and `agent/send`, and `peer/*`. `modelMentions` (0110): `models` on
/// `thread/start`, `agent/send`, and `turnStarted`.
const PLAIN_CAPABILITIES: &[&str] = &[
    "accountAccess",
    "accountHomes",
    "accountJoin",
    "accounts",
    "agentClis",
    "agentReview",
    "agentWait",
    "agentWork",
    "agents",
    "approvals",
    "autoResume",
    "board",
    "branchPrefix",
    "chatImport",
    "checkout",
    "checkpoints",
    "checks",
    "claudeRemoteControl",
    "claudeRemoteControlMove",
    "commandIds",
    "composerMenus",
    "connect",
    "contextAndFast",
    "delegation",
    "devices",
    "eventFilters",
    "eventsBefore",
    "fileEdit",
    "fileWrite",
    "files",
    "git",
    "githubSetup",
    "githubStatus",
    "guestLinks",
    "guestMessages",
    "hostFolders",
    "hostRemovals",
    "hostUpdate",
    "hostedClient",
    "hubAccounts",
    "hubs",
    "inbox",
    "integrationBranch",
    "issues",
    "landList",
    "landing",
    "localhostSites",
    "memory",
    "modelMentions",
    "openPr",
    "orchestration",
    "orchestrator",
    "orchestratorArtifacts",
    "orchestratorAutonomy",
    "orchestratorDelete",
    "orchestratorEdit",
    "orchestratorEpochs",
    "orchestratorFromThreads",
    "orchestratorPermission",
    "orchestratorPlacement",
    "orchestratorTasks",
    "orchestratorThreads",
    "peerGit",
    "pins",
    "prActions",
    "prDiff",
    "prGuide",
    "prWatch",
    "projectContext",
    "projectThreads",
    "projects",
    "providerUpdates",
    "reviewScopes",
    "providers",
    "pullRequests",
    "questions",
    "queue",
    "readOnlyDevices",
    "relay",
    "relayPublishing",
    "relayPushKey",
    "remote",
    "remoteWeb",
    "repoClone",
    "repoGitStatus",
    "repoGrep",
    "repoLogo",
    "repoRefs",
    "runOptions",
    "savedSecrets",
    "schedules",
    "secrets",
    "sendAccount",
    "sendModel",
    "sendOptions",
    "setupScripts",
    "terminals",
    "threadAttention",
    "threadFork",
    "threadGroups",
    "threadImport",
    "threadImportRemote",
    "threadLineage",
    "threadMove",
    "threadMoveWork",
    "threadNaming",
    "threadTitleInstructions",
    "threadTools",
    "threads",
    "worktreeCleanup",
    "worktreeRules",
    "youSync",
];

/// `host/folders`: the folders in a folder on this host, read on the blocking pool.
pub(crate) async fn folders(
    _: &Context,
    params: HostFoldersParams,
) -> Result<HostFoldersResult, ErrorObject> {
    let home = std::env::home_dir().filter(|home| home.is_absolute());
    super::context::run_blocking(move || list_folders(&params.path, home.as_deref())).await
}

/// The folders in `input`, which may start with `~` for `home`, sorted by name ignoring case. A
/// symbolic link counts when it points at a folder.
fn list_folders(input: &str, home: Option<&Path>) -> Result<HostFoldersResult, ErrorObject> {
    let dir = expand_home(input, home)?;
    let cant =
        |error: std::io::Error| ErrorObject::invalid_params(format!("Can't open {input}: {error}"));
    let mut folders: Vec<HostFolder> = fs::read_dir(&dir)
        .map_err(cant)?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let path = entry.path();
            let is_dir = match entry.file_type() {
                Ok(kind) if !kind.is_symlink() => kind.is_dir(),
                // Follow links and fall back when the directory entry can't tell us its type.
                _ => fs::metadata(&path).ok()?.is_dir(),
            };
            is_dir.then(|| HostFolder {
                name: entry.file_name().to_string_lossy().into_owned(),
                path: path.to_string_lossy().into_owned(),
            })
        })
        .collect();
    folders.sort_by_cached_key(|f| f.name.to_lowercase());
    Ok(HostFoldersResult {
        path: dir.to_string_lossy().into_owned(),
        folders,
    })
}

/// `input`, an absolute path or `~` or a path under it, with `~` replaced by `home`.
pub(crate) fn expand_home(input: &str, home: Option<&Path>) -> Result<PathBuf, ErrorObject> {
    let tilde = input
        .strip_prefix("~/")
        .or_else(|| input.strip_prefix("~\\"))
        .or((input == "~").then_some(""));
    match (tilde, home) {
        (Some(rest), Some(home)) => Ok(home.join(rest)),
        (Some(_), None) => Err(ErrorObject::invalid_params("the home folder is unknown")),
        (None, _) if Path::new(input).is_absolute() => Ok(PathBuf::from(input)),
        (None, _) => Err(ErrorObject::invalid_params(format!(
            "{input} is not an absolute path"
        ))),
    }
}

/// The longest an uploaded file's `data` may be, in bytes of base64, about 4.5 MiB of file: what
/// fits in one of 0007's 8 MiB frames with the envelope.
pub(crate) const MAX_UPLOAD_BYTES: usize = 6 * 1024 * 1024;

/// The most file bytes one piece of `host/upload`, or one slice of `host/readUpload` or
/// `agent/file`, carries (`fileChunks`, 0074): about 1.4 MiB of base64, which a slow link sends
/// well inside the app's request timeout.
pub(crate) const CHUNK_BYTES: u64 = 1024 * 1024;

/// The largest file `host/upload` assembles from pieces (`fileChunks`, 0074).
pub(crate) const MAX_FILE_BYTES: u64 = 1024 * 1024 * 1024;

/// How long an unfinished upload waits for its next piece before [`sweep_uploads`] removes it.
const ABANDONED_AFTER: Duration = Duration::from_hours(1);

/// What an unfinished upload's folder adds to its id, until its last piece renames it.
const PARTIAL: &str = ".partial";

/// Held while a piece is checked and written, and while the sweep runs, so each piece sees the
/// length the one before it left.
// ponytail: one lock for every upload; one per upload if many large uploads run at once.
static PIECES: Mutex<()> = Mutex::new(());

/// The `(offset, length)` a slice's `offset` and `length` ask for, or `None` without either.
pub(crate) fn slice(
    offset: Option<u64>,
    length: Option<u64>,
) -> Result<Option<(u64, u64)>, ErrorObject> {
    if offset.is_none() && length.is_none() {
        return Ok(None);
    }
    let length = length.unwrap_or(CHUNK_BYTES);
    if length > CHUNK_BYTES {
        return Err(ErrorObject::invalid_params(format!(
            "length is {length}; a slice is at most {CHUNK_BYTES} bytes"
        )));
    }
    Ok(Some((offset.unwrap_or(0), length)))
}

/// `host/upload`: saves the file in a new folder of the data folder's `uploads/` and answers its
/// path, which the app puts in the message for the agent to read (0071). A piece of a larger file
/// goes to [`save_piece`] instead (0074).
// ponytail: finished uploads are never removed; prune them with their thread if the folder grows.
pub(crate) async fn upload(
    context: &Context,
    params: HostUploadParams,
) -> Result<HostUploadResult, ErrorObject> {
    let uploads = context.daemon.data_dir.uploads_dir();
    if params.upload_id.is_some() || params.offset.is_some() || params.last.is_some() {
        return super::context::run_blocking(move || save_piece(&uploads, &params)).await;
    }
    let dir = uploads.join(Uuid::now_v7().to_string());
    super::context::run_blocking(move || save_upload(&dir, &params)).await
}

/// `params`' bytes, after checking its name and the length of its base64.
fn upload_bytes(params: &HostUploadParams) -> Result<Vec<u8>, ErrorObject> {
    let name = params.name.as_str();
    // `:` too: on Windows `C:x` is a path on drive C, which `join` would put outside `dir`.
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\', ':', '\0']) {
        return Err(ErrorObject::invalid_params(format!(
            "{:?} is not a plain file name",
            untrusted(name)
        )));
    }
    if params.data.len() > MAX_UPLOAD_BYTES {
        return Err(ErrorObject::invalid_params(format!(
            "the file is {} bytes of base64; it must be at most {MAX_UPLOAD_BYTES}",
            params.data.len()
        )));
    }
    images::decode(&params.data)
        .ok_or_else(|| ErrorObject::invalid_params("data is not standard base64 with padding"))
}

fn save_failed(error: &std::io::Error) -> ErrorObject {
    ErrorObject::internal_error(format!("could not save the file: {error}"))
}

/// Writes `params`' file as `<dir>/<name>`, after checking its name and size.
fn save_upload(dir: &Path, params: &HostUploadParams) -> Result<HostUploadResult, ErrorObject> {
    let bytes = upload_bytes(params)?;
    let path = dir.join(&params.name);
    fs::create_dir_all(dir)
        .and_then(|()| fs::write(&path, bytes))
        .map_err(|error| save_failed(&error))?;
    Ok(HostUploadResult {
        path: path.to_string_lossy().into_owned(),
        upload_id: None,
    })
}

/// Appends a piece of a file to its upload in `uploads`, `<id>.partial/<name>`, which a first
/// piece starts, and on the last piece renames the folder to `<id>`, so the final path only ever
/// holds a whole file. The piece that landed last, sent again as a retry sends it, answers as it
/// did without being written twice, even once its `last` finished the file.
fn save_piece(uploads: &Path, params: &HostUploadParams) -> Result<HostUploadResult, ErrorObject> {
    let bytes = upload_bytes(params)?;
    let offset = params.offset.unwrap_or(0);
    let size = bytes.len() as u64;
    if size > CHUNK_BYTES {
        return Err(ErrorObject::invalid_params(format!(
            "the piece is {size} bytes; it must be at most {CHUNK_BYTES}"
        )));
    }
    if offset.saturating_add(size) > MAX_FILE_BYTES {
        return Err(ErrorObject::invalid_params(format!(
            "the file would be over {MAX_FILE_BYTES} bytes"
        )));
    }
    if params.upload_id.is_none() && offset != 0 {
        return Err(ErrorObject::invalid_params(
            "a piece after the first must name its uploadId",
        ));
    }
    let id = params.upload_id.unwrap_or_else(UploadId::generate);
    let last = params.last == Some(true);
    let partial = uploads.join(format!("{id}{PARTIAL}"));
    let path = partial.join(&params.name);
    let done = uploads.join(id.to_string());
    let answer = HostUploadResult {
        path: done.join(&params.name).to_string_lossy().into_owned(),
        upload_id: Some(id),
    };
    let _held = PIECES.lock().unwrap_or_else(PoisonError::into_inner);
    let mut file = if params.upload_id.is_none() {
        fs::create_dir_all(&partial)
            .and_then(|()| fs::File::create_new(&path))
            .map_err(|error| save_failed(&error))?
    } else {
        // Only a file a first piece made, and never through a symlink.
        let plain = |path: &Path, options: &mut fs::OpenOptions| {
            open_plain(path, options)
                .ok()
                .filter(|file| file.metadata().is_ok_and(|meta| meta.is_file()))
        };
        match plain(&path, fs::OpenOptions::new().read(true).append(true)) {
            Some(file) => file,
            None if last
                && plain(&done.join(&params.name), fs::OpenOptions::new().read(true))
                    .is_some_and(|file| ends_with(&file, offset, &bytes)) =>
            {
                return Ok(answer);
            }
            None => {
                return Err(ErrorObject::invalid_params(format!(
                    "upload {id} has no unfinished file named {:?}",
                    untrusted(&params.name)
                )));
            }
        }
    };
    let received = file.metadata().map_err(|error| save_failed(&error))?.len();
    if received == offset {
        if let Err(error) = file.write_all(&bytes) {
            // So the piece can be sent again.
            let _ = file.set_len(offset);
            return Err(save_failed(&error));
        }
    } else if !ends_with(&file, offset, &bytes) {
        return Err(ErrorObject::invalid_params(format!(
            "upload {id} has {received} bytes, so its next piece starts there, not at {offset}"
        )));
    }
    drop(file);
    if last {
        fs::rename(&partial, &done).map_err(|error| save_failed(&error))?;
    }
    Ok(answer)
}

/// Whether `file` is `offset` bytes followed by exactly `bytes`: the piece that landed last.
fn ends_with(mut file: &fs::File, offset: u64, bytes: &[u8]) -> bool {
    let mut tail = Vec::with_capacity(bytes.len());
    file.metadata()
        .is_ok_and(|meta| meta.len() == offset + bytes.len() as u64)
        && file.seek(SeekFrom::Start(offset)).is_ok()
        && file.read_to_end(&mut tail).is_ok()
        && tail == bytes
}

/// Opens `path` with `options` without following a symlink at its end, or waiting on a FIFO.
fn open_plain(path: &Path, options: &mut fs::OpenOptions) -> std::io::Result<fs::File> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.custom_flags(
            (rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK)
                .bits()
                .cast_signed(),
        );
    }
    options.open(path)
}

/// Removes the uploads no piece has reached for [`ABANDONED_AFTER`]. `agents::cleanup` runs it
/// at start and on every recheck sweep, about every 15 minutes.
pub(crate) async fn sweep_uploads(daemon: &Daemon) {
    let uploads = daemon.data_dir.uploads_dir();
    let cutoff = SystemTime::now() - ABANDONED_AFTER;
    let _ = tokio::task::spawn_blocking(move || sweep_uploads_at(&uploads, cutoff)).await;
}

/// Removes every unfinished upload in `uploads` written last before `cutoff`.
fn sweep_uploads_at(uploads: &Path, cutoff: SystemTime) {
    let Ok(entries) = fs::read_dir(uploads) else {
        return;
    };
    let _held = PIECES.lock().unwrap_or_else(PoisonError::into_inner);
    for entry in entries.flatten() {
        if !entry.file_name().to_string_lossy().ends_with(PARTIAL) {
            continue;
        }
        let path = entry.path();
        // A piece changes its file's time, and the first one made the folder.
        let newest = fs::read_dir(&path)
            .into_iter()
            .flatten()
            .flatten()
            .chain([entry])
            .filter_map(|entry| entry.metadata().ok()?.modified().ok())
            .max();
        if newest.is_some_and(|newest| newest >= cutoff) {
            continue;
        }
        match fs::remove_dir_all(&path) {
            Ok(()) => info!(path = %path.display(), "removed an unfinished upload"),
            Err(error) => {
                warn!(%error, path = %path.display(), "could not remove an unfinished upload");
            }
        }
    }
}

/// `host/readUpload`: a file [`upload`] saved, or a slice of it, as base64.
pub(crate) async fn read_upload(
    context: &Context,
    params: HostReadUploadParams,
) -> Result<HostReadUploadResult, ErrorObject> {
    let root = context.daemon.data_dir.uploads_dir();
    let slice = slice(params.offset, params.length)?;
    let path = context.daemon.data_dir.current_path(&params.path);
    super::context::run_blocking(move || read_upload_at(&root, &path.to_string_lossy(), slice))
        .await
}

/// The file at `path`, as base64, if it's inside `root` once links are followed. A slice, `(offset,
/// length)`, is also refused through a link inside `root`.
fn read_upload_at(
    root: &Path,
    path: &str,
    slice: Option<(u64, u64)>,
) -> Result<HostReadUploadResult, ErrorObject> {
    let refuse =
        || ErrorObject::invalid_params(format!("{:?} is not an uploaded file", untrusted(path)));
    let given = root;
    let root = fs::canonicalize(given).map_err(|_| refuse())?;
    let file = fs::canonicalize(path).map_err(|_| refuse())?;
    let Some((offset, length)) = slice else {
        // Only what `host/upload` could have saved in one piece, which fits in a frame.
        let fits = fs::metadata(&file)
            .is_ok_and(|meta| meta.is_file() && meta.len() <= (MAX_UPLOAD_BYTES / 4 * 3) as u64);
        if !file.starts_with(&root) || !fits {
            return Err(refuse());
        }
        let bytes = fs::read(&file).map_err(|_| refuse())?;
        return Ok(HostReadUploadResult {
            data: images::encode(&bytes),
            size: None,
        });
    };
    // Below `root`, the path must already be the file's real one, so no link is followed. The
    // file is opened once, without following one, and checked on that handle, so a file swapped
    // in since is refused.
    let asked = Path::new(path);
    let below = asked
        .strip_prefix(given)
        .or_else(|_| asked.strip_prefix(&root))
        .map_err(|_| refuse())?;
    if !file.starts_with(&root) || root.join(below) != file {
        return Err(refuse());
    }
    let mut opened = open_plain(&file, fs::OpenOptions::new().read(true)).map_err(|_| refuse())?;
    let size = opened
        .metadata()
        .ok()
        .filter(fs::Metadata::is_file)
        .ok_or_else(refuse)?
        .len();
    let mut bytes = Vec::new();
    // Past the end is empty, however far: a seek to 2^63 or more fails.
    if offset < size {
        opened
            .seek(SeekFrom::Start(offset))
            .and_then(|_| (&opened).take(length).read_to_end(&mut bytes))
            .map_err(|_| refuse())?;
    }
    Ok(HostReadUploadResult {
        data: images::encode(&bytes),
        size: Some(size),
    })
}

pub(crate) fn health(context: &Context, _: HostHealthParams) -> HostHealthResult {
    let daemon = &context.daemon;
    HostHealthResult {
        uptime_seconds: daemon.started.elapsed().as_secs(),
        // Lists and search read through `reader`, so the store is only usable with both.
        store: match (daemon.store.state(), daemon.reader.state()) {
            (StoreState::Ok, StoreState::Ok) => StoreState::Ok,
            _ => StoreState::Unavailable,
        },
        running_agents: daemon.agents.running(),
        queues: Some(HostQueues {
            store: daemon.store.queue_stats(),
        }),
        load: daemon.load.read(),
    }
}

pub(crate) fn version(context: &Context, _: HostVersionParams) -> HostVersionResult {
    HostVersionResult {
        plxd: crate::version().to_owned(),
        protocol: ProtocolRange::SUPPORTED,
        os: context.daemon.os.clone(),
        arch: std::env::consts::ARCH.to_owned(),
    }
}

/// `host/settings/get`.
pub(crate) async fn settings(
    context: &Context,
    _: HostSettingsGetParams,
) -> Result<HostSettings, ErrorObject> {
    context
        .daemon
        .reader
        .run(&context.cancel, |db| read_settings(db))
        .await
}

/// `host/settings/set`: stores the settings it names, then answers with them all. Detached from the
/// request, as `access/*` is, so a setting that's saved always takes effect.
pub(crate) async fn set_settings(
    context: &Context,
    params: HostSettingsSetParams,
) -> Result<HostSettings, ErrorObject> {
    let cancel = context.cancel.clone();
    context
        .detached(|daemon| save_settings(daemon, cancel, params))
        .await
}

/// [`set_settings`]' work. The settings, the sessions they end, and `requireApproval` are one write, so
/// all of it is saved or, with an error, none. A change to `connect` wakes the tailnet listener, one
/// to `remote` the remote listener, and one to `remote` or `relay` the relay connection.
#[expect(
    clippy::too_many_lines,
    reason = "one branch per setting, read in order"
)]
async fn save_settings(
    daemon: Arc<Daemon>,
    cancel: CancellationToken,
    params: HostSettingsSetParams,
) -> Result<HostSettings, ErrorObject> {
    let HostSettingsSetParams {
        auto_resume,
        continue_after_restart,
        clean_worktrees,
        deleted_thread_worktrees,
        inactive_worktree_days,
        archived_worktree_days,
        unchanged_worktrees,
        worktree_keep,
        branch_prefix,
        connect,
        remote,
        remote_web,
        hosted_client,
        localhost_sites,
        relay,
        relay_push,
        relay_webhooks,
        agent_work,
        require_approval,
        device_name,
        device_icon,
    } = params;
    if inactive_worktree_days.is_some_and(|days| !days_in(days, 1)) {
        return Err(ErrorObject::invalid_params(
            "inactiveWorktreeDays: use null for off, or 1 to 3650 days",
        ));
    }
    if archived_worktree_days.is_some_and(|days| !days_in(days, 0)) {
        return Err(ErrorObject::invalid_params(
            "archivedWorktreeDays: use null for off, or 0 to 3650 days",
        ));
    }
    let worktree_keep = worktree_keep.map(keep_name).transpose()?;
    // Other computers arrive at the remote listener, so the two go on and off together, and an
    // explicit `remote: false` wins.
    let remote = remote.or(agent_work.filter(|on| *on));
    let agent_work = if remote == Some(false) {
        Some(false)
    } else {
        agent_work
    };
    let device_name = device_name.as_deref().map(clean_device_name);
    let device_icon = device_icon
        .map(|icon| check_device_icon(&icon))
        .transpose()?;
    if let Some(prefix) = &branch_prefix
        && !valid_branch_prefix(prefix)
    {
        return Err(ErrorObject::invalid_params(
            "branchPrefix: use letters, digits, `.`, `_`, `-`, and `/`, ending in `/` or `-`",
        ));
    }
    let stored_prefix = branch_prefix.clone();
    let live = Arc::clone(&daemon);
    let (settings, ended, approval) = daemon
        .store
        .run(&cancel, move |db| {
            // The sessions a setting that turns off closes.
            let mut ended = Vec::new();
            if let Some(on) = auto_resume {
                db.set_auto_resume(on).map_err(|e| store_error(&e))?;
                info!(auto_resume = on, "changed the host's auto-resume setting");
            }
            if let Some(on) = continue_after_restart {
                db.set_continue_after_restart(on)
                    .map_err(|e| store_error(&e))?;
                info!(
                    continue_after_restart = on,
                    "changed the host's continue-after-restart setting"
                );
            }
            if let Some(on) = clean_worktrees {
                db.set_clean_worktrees(on).map_err(|e| store_error(&e))?;
                info!(
                    clean_worktrees = on,
                    "changed the host's worktree cleanup setting"
                );
            }
            if let Some(on) = deleted_thread_worktrees {
                db.set_deleted_thread_worktrees(on)
                    .map_err(|e| store_error(&e))?;
                info!(
                    deleted_thread_worktrees = on,
                    "changed whether a deleted thread's worktree goes with it"
                );
            }
            if let Some(days) = inactive_worktree_days {
                db.set_inactive_worktree_days(days)
                    .map_err(|e| store_error(&e))?;
                info!(
                    inactive_worktree_days = ?days,
                    "changed when the host deletes inactive worktrees"
                );
            }
            if let Some(days) = archived_worktree_days {
                db.set_archived_worktree_days(days)
                    .map_err(|e| store_error(&e))?;
                info!(
                    archived_worktree_days = ?days,
                    "changed when the host deletes archived worktrees"
                );
            }
            if let Some(on) = unchanged_worktrees {
                db.set_unchanged_worktrees(on)
                    .map_err(|e| store_error(&e))?;
                info!(
                    unchanged_worktrees = on,
                    "changed whether the host deletes unchanged worktrees"
                );
            }
            if let Some(keep) = &worktree_keep {
                db.set_worktree_keep(keep).map_err(|e| store_error(&e))?;
                info!(worktree_keep = %keep, "changed which worktrees the host keeps");
            }
            if let Some(prefix) = &stored_prefix {
                db.set_branch_prefix(prefix).map_err(|e| store_error(&e))?;
                info!(branch_prefix = %prefix, "changed the host's branch prefix");
            }
            if let Some(on) = connect {
                db.set_connect(on).map_err(|e| store_error(&e))?;
                info!(connect = on, "changed the host's Parallax Connect setting");
            }
            if let Some(on) = remote {
                db.set_remote(on).map_err(|e| store_error(&e))?;
                info!(remote = on, "changed the host's remote setting");
            }
            if let Some(on) = remote_web {
                db.set_remote_web(on).map_err(|e| store_error(&e))?;
                if !on {
                    ended.extend(browsers(db)?);
                }
                info!(remote_web = on, "changed the host's web client setting");
            }
            if let Some(on) = hosted_client {
                db.set_hosted_client(on).map_err(|e| store_error(&e))?;
                if !on {
                    ended.extend(hosted_clients(db)?);
                }
                info!(
                    hosted_client = on,
                    "changed the host's hosted client setting"
                );
            }
            if let Some(on) = localhost_sites {
                db.set_localhost_sites(on).map_err(|e| store_error(&e))?;
                info!(
                    localhost_sites = on,
                    "changed whether other devices open this host's localhost sites"
                );
            }
            if let Some(on) = relay_push {
                db.set_relay_push(on).map_err(|e| store_error(&e))?;
            }
            if let Some(on) = relay_webhooks {
                db.set_relay_webhooks(on).map_err(|e| store_error(&e))?;
            }
            if let Some(on) = relay {
                db.set_relay(on).map_err(|e| store_error(&e))?;
                info!(relay = on, "changed the host's relay setting");
            }
            if let Some(on) = agent_work {
                db.set_agent_work(on).map_err(|e| store_error(&e))?;
                if !on {
                    ended.extend(access::end_peers(db)?);
                }
                info!(
                    agent_work = on,
                    "changed whether agents on other computers work here"
                );
            }
            let approval = require_approval
                .map(|on| access::switch_approval(db, on))
                .transpose()?;
            if let Some(name) = device_name {
                db.set_device_name(name.as_deref())
                    .map_err(|e| store_error(&e))?;
            }
            if let Some(icon) = device_icon {
                db.set_device_icon(icon.as_deref())
                    .map_err(|e| store_error(&e))?;
            }
            if relay_push.is_some()
                || relay_webhooks.is_some()
                || remote.is_some()
                || relay.is_some()
                || localhost_sites.is_some()
            {
                db.after_commit(move || {
                    if let Some(on) = localhost_sites {
                        live.localhost_sites.set(on);
                    }
                    if let Some(on) = relay_push {
                        live.relay.set_push(on, &live.log);
                    }
                    if let Some(on) = relay_webhooks {
                        live.relay.set_webhooks(on);
                    }
                    if remote.is_some() || relay.is_some() {
                        live.relay.changed.notify_one();
                    }
                });
            }
            Ok((read_settings(db)?, ended, approval))
        })
        .await?;
    if connect.is_some() {
        daemon.connect.changed.notify_one();
    }
    if remote.is_some() {
        daemon.remote.changed.notify_one();
    }
    for session in ended {
        info!(%session, "closed a session whose setting turned off");
        daemon.remote.revoke(&session);
    }
    if hosted_client == Some(false) {
        close_hosted(&daemon);
    }
    if let Some(approval) = approval {
        approval.carry_out(&daemon);
        info!(
            require_approval,
            "changed whether a new device needs approval"
        );
    }
    if let Some(prefix) = &branch_prefix {
        daemon.agents.set_branch_prefix(prefix);
    }
    Ok(settings)
}

/// The most days `inactiveWorktreeDays` and `archivedWorktreeDays` take: ten years, as T3 Code's.
const MAX_WORKTREE_DAYS: u32 = 3650;

/// Whether a days setting is off or from `least` to [`MAX_WORKTREE_DAYS`].
fn days_in(days: Option<u32>, least: u32) -> bool {
    days.is_none_or(|days| (least..=MAX_WORKTREE_DAYS).contains(&days))
}

/// `worktreeKeep` as stored: its name in the protocol. One plxd doesn't know is invalid params.
fn keep_name(keep: WorktreeKeep) -> Result<String, ErrorObject> {
    match serde_json::to_value(keep) {
        Ok(serde_json::Value::String(name)) if keep != WorktreeKeep::Unknown => Ok(name),
        _ => Err(ErrorObject::invalid_params(
            "worktreeKeep must be anyLocalFiles, uncommittedChanges, or trackedChanges",
        )),
    }
}

/// The host's `worktreeKeep`: `uncommittedChanges` until set, and unknown for a stored value this
/// plxd can't read, which keeps the most.
pub(crate) fn worktree_keep(db: &parallax_store::Store) -> Result<WorktreeKeep, ErrorObject> {
    Ok(db
        .worktree_keep()
        .map_err(|e| store_error(&e))?
        .map_or(WorktreeKeep::default(), |name| {
            serde_json::from_value(name.into()).unwrap_or(WorktreeKeep::Unknown)
        }))
}

/// `deviceName` as stored: without control characters, trimmed, and at most
/// [`MAX_DEVICE_NAME_CHARS`] characters. `None` clears it, as `""` does.
fn clean_device_name(name: &str) -> Option<String> {
    let name: String = name.chars().filter(|c| !c.is_control()).collect();
    let name: String = name.trim().chars().take(MAX_DEVICE_NAME_CHARS).collect();
    let name = name.trim_end();
    (!name.is_empty()).then(|| name.to_owned())
}

/// `deviceIcon` as stored: one of [`DEVICE_ICONS`], or `None` for `""`, which clears it.
fn check_device_icon(icon: &str) -> Result<Option<String>, ErrorObject> {
    if icon.is_empty() {
        Ok(None)
    } else if DEVICE_ICONS.contains(&icon) {
        Ok(Some(icon.to_owned()))
    } else {
        Err(ErrorObject::invalid_params(
            "deviceIcon must be laptop, desktop, mini, or server",
        ))
    }
}

fn read_settings(db: &parallax_store::Store) -> Result<HostSettings, ErrorObject> {
    Ok(HostSettings {
        auto_resume: db.auto_resume().map_err(|e| store_error(&e))?,
        continue_after_restart: Some(db.continue_after_restart().map_err(|e| store_error(&e))?),
        clean_worktrees: Some(db.clean_worktrees().map_err(|e| store_error(&e))?),
        deleted_thread_worktrees: Some(db.deleted_thread_worktrees().map_err(|e| store_error(&e))?),
        inactive_worktree_days: Some(db.inactive_worktree_days().map_err(|e| store_error(&e))?),
        archived_worktree_days: Some(db.archived_worktree_days().map_err(|e| store_error(&e))?),
        unchanged_worktrees: Some(db.unchanged_worktrees().map_err(|e| store_error(&e))?),
        worktree_keep: Some(worktree_keep(db)?),
        branch_prefix: Some(
            db.branch_prefix()
                .map_err(|e| store_error(&e))?
                .unwrap_or_else(|| DEFAULT_BRANCH_PREFIX.to_owned()),
        ),
        connect: Some(db.connect().map_err(|e| store_error(&e))?),
        remote: Some(db.remote().map_err(|e| store_error(&e))?),
        remote_web: Some(db.remote_web().map_err(|e| store_error(&e))?),
        hosted_client: Some(db.hosted_client().map_err(|e| store_error(&e))?),
        localhost_sites: Some(db.localhost_sites().map_err(|e| store_error(&e))?),
        relay: Some(db.relay().map_err(|e| store_error(&e))?),
        relay_push: Some(db.relay_push().map_err(|e| store_error(&e))?),
        relay_webhooks: Some(db.relay_webhooks().map_err(|e| store_error(&e))?),
        agent_work: Some(db.agent_work().map_err(|e| store_error(&e))?),
        require_approval: access::approval_setting(db)?,
        device_name: db.device_name().map_err(|e| store_error(&e))?,
        device_icon: db.device_icon().map_err(|e| store_error(&e))?,
    })
}

/// The operating system and its version, such as `macOS 27.0`, read once at startup.
pub(crate) fn os_version() -> String {
    fs::read_to_string(SYSTEM_VERSION)
        .ok()
        .and_then(|plist| {
            let name = plist_string(&plist, "ProductName")?;
            let version = plist_string(&plist, "ProductVersion")?;
            Some(format!("{name} {version}"))
        })
        .unwrap_or_else(|| std::env::consts::OS.to_owned())
}

// The <string> after <key>key</key> in an XML property list.
fn plist_string<'a>(plist: &'a str, key: &str) -> Option<&'a str> {
    let after_key = &plist[plist.find(&format!("<key>{key}</key>"))?..];
    let start = after_key.find("<string>")? + "<string>".len();
    let end = start + after_key[start..].find("</string>")?;
    Some(after_key[start..end].trim())
}

#[cfg(test)]
mod tests {

    use parallax_protocol::HostUploadParams;

    use super::{CHUNK_BYTES, MAX_UPLOAD_BYTES, list_folders, read_upload_at, save_upload};
    use crate::images;

    #[test]
    fn lists_only_folders_including_links_to_folders() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir(root.join("Folder")).unwrap();
        std::fs::write(root.join("file"), b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;

            symlink("Folder", root.join("alias")).unwrap();
            symlink("file", root.join("linked-file")).unwrap();
            symlink("missing", root.join("broken")).unwrap();
        }

        let listing = list_folders("~", Some(root)).unwrap();
        let names: Vec<_> = listing.folders.iter().map(|f| f.name.as_str()).collect();
        #[cfg(unix)]
        assert_eq!(names, ["alias", "Folder"]);
        #[cfg(not(unix))]
        assert_eq!(names, ["Folder"]);
    }

    #[test]
    fn saves_an_upload_under_its_own_name_and_refuses_paths() {
        let dir = tempfile::tempdir().unwrap();
        let upload = |name: &str, data: &str| {
            save_upload(
                &dir.path().join("id"),
                &HostUploadParams {
                    name: name.to_owned(),
                    data: data.to_owned(),
                    ..HostUploadParams::default()
                },
            )
        };

        let saved = upload("paper v3.pdf", "JVBERi0=").unwrap();
        let path = dir.path().join("id").join("paper v3.pdf");
        assert_eq!(saved.path, path.to_string_lossy());
        assert_eq!(std::fs::read(path).unwrap(), b"%PDF-");

        for name in ["", ".", "..", "../x", "a/b", "a\\b", "C:x"] {
            assert_eq!(upload(name, "").unwrap_err().code, -32602, "{name}");
        }
        assert_eq!(upload("x", "not base64").unwrap_err().code, -32602);

        // Read back by its path, and nothing outside the uploads folder, whole or sliced.
        let read = |path: &std::path::Path, slice| {
            read_upload_at(dir.path(), &path.to_string_lossy(), slice)
        };
        let saved = std::path::Path::new(&saved.path);
        assert_eq!(read(saved, None).unwrap().data, "JVBERi0=");
        let outside = tempfile::NamedTempFile::new().unwrap();
        for slice in [None, Some((0, CHUNK_BYTES))] {
            assert_eq!(read(outside.path(), slice).unwrap_err().code, -32602);
            assert_eq!(
                read(&dir.path().join("id/../id/missing"), slice)
                    .unwrap_err()
                    .code,
                -32602
            );
            assert_eq!(
                read(&dir.path().join("id"), slice).unwrap_err().code,
                -32602
            );
        }

        // A slice, of any size of file, and the file's size.
        let sliced = read(saved, Some((1, 3))).unwrap();
        assert_eq!(
            (sliced.data, sliced.size),
            (images::encode(b"PDF"), Some(5))
        );
        for offset in [9, 1 << 63, u64::MAX] {
            let past = read(saved, Some((offset, 3))).unwrap();
            assert_eq!((past.data, past.size), (String::new(), Some(5)), "{offset}");
        }
        let big = dir.path().join("id/big.bin");
        let size = MAX_UPLOAD_BYTES / 4 * 3 + 1;
        std::fs::write(&big, vec![7; size]).unwrap();
        assert_eq!(read(&big, None).unwrap_err().code, -32602);
        let tail = read(&big, Some((size as u64 - 1, CHUNK_BYTES))).unwrap();
        assert_eq!(
            (tail.data, tail.size),
            (images::encode(&[7]), Some(size as u64))
        );

        // A whole read follows a link inside the uploads folder, as it always has; a slice never
        // does.
        #[cfg(unix)]
        {
            let link = dir.path().join("id/link.pdf");
            std::os::unix::fs::symlink(saved, &link).unwrap();
            assert_eq!(read(&link, None).unwrap().data, "JVBERi0=");
            assert_eq!(read(&link, Some((0, 3))).unwrap_err().code, -32602);
        }
    }
}
