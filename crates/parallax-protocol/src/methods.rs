//! The method table: every method, with its params and result types.
//!
//! Each method is a marker type that implements [`RequestMethod`] or [`NotificationMethod`].
//! The same table produces the generated TypeScript's method maps, so a method cannot exist on
//! one side only. Later milestones add methods here, each gated on a capability.
//!
//! ```
//! use parallax_protocol::HostHealthParams;
//! use parallax_protocol::jsonrpc::{ErrorObject, Request};
//! use parallax_protocol::methods::{HostHealth, Initialize, RequestMethod};
//!
//! let request = Request::new::<HostHealth>(1, HostHealthParams {});
//! assert_eq!(request.method, HostHealth::NAME);
//!
//! let answer = match request.method.as_str() {
//!     Initialize::NAME => Ok("handshake"),
//!     HostHealth::NAME => Ok("health"),
//!     other => Err(ErrorObject::method_not_found(other)),
//! };
//! assert_eq!(answer, Ok("health"));
//! ```

use serde::Serialize;
use serde::de::DeserializeOwned;
use ts_rs::TS;

use crate::jsonrpc::CancelRequestParams;
use crate::schedule::{PrFailureLogParams, PrFailureLogResult};
use crate::{
    AccessApproveParams, AccessForgetHostParams, AccessGetParams, AccessMergeParams,
    AccessRemoveParams, AccessRequestParams, AccessSetReadOnlyParams, AccessSetupCodeParams,
    AccessSetupCodeResult, AccessSignOutParams, AccessState, AccountProof, Issue, IssueComment,
    IssueCommentParams, IssueConnectParams, IssueConnectResult, IssueConnectionsParams,
    IssueConnectionsResult, IssueContainersParams, IssueContainersResult, IssueCreateParams,
    IssueDetail, IssueDisconnectParams, IssueDisconnectResult, IssueGetParams, IssueListParams,
    IssueListResult, IssueSetStateParams,
};
use crate::{
    AccountsDefaultsGetParams, AccountsDefaultsGetResult, AccountsDefaultsSetParams,
    AccountsKeysAddParams, AccountsKeysAddResult, AccountsKeysListParams, AccountsKeysListResult,
    AccountsKeysRemoveParams, AccountsKeysRemoveResult, AccountsListParams, AccountsListResult,
    AccountsRefreshParams, AccountsRefreshResult, AgentAcceptParams, AgentAcceptResult,
    AgentApproveParams, AgentApproveResult, AgentAttachParams, AgentAttachResult,
    AgentAutoResumeParams, AgentCancelParams, AgentCommandsParams, AgentCommandsResult,
    AgentCommitParams, AgentDiffParams, AgentDiffResult, AgentEventsParams, AgentEventsResult,
    AgentFileCreateParams, AgentFileDeleteParams, AgentFileEditResult, AgentFileParams,
    AgentFileRenameParams, AgentFileResult, AgentFileWriteParams, AgentFileWriteResult,
    AgentFilesParams, AgentFilesResult, AgentGitStatusParams, AgentImageParams, AgentListParams,
    AgentListResult, AgentOpenPrParams, AgentOpenPrResult, AgentPushParams,
    AgentRequestChangesParams, AgentResumeNowParams, AgentRunResult, AgentSendParams,
    AgentSetPermissionParams, AgentStartParams, AgentStopTaskParams, AgentStopTaskResult,
    AgentWaitParams, AgentWaitResult, BoardAddParams, BoardItemResult, BoardListParams,
    BoardListResult, BoardRemoveParams, BoardRemoveResult, BoardUpdateParams, CallDetailsParams,
    CallDetailsResult, ComputerAskParams, ComputerAskResult, ComputerForgetParams, ComputerStatus,
    ComputerStatusParams, ConnectDevicesParams, ConnectDevicesResult, ContextListParams,
    ContextListResult, ContextReadBytesParams, ContextReadBytesResult, ContextReadParams,
    ContextReadResult, ContextSaveArtifactParams, ContextWriteParams, ContextWriteResult,
    CursorInstallParams, CursorInstallResult, CursorSignInCancelParams, CursorSignInCancelResult,
    CursorSignInParams, CursorSignInResult, CursorSignOutParams, CursorSignOutResult,
    DelegatedTask, DeviceChromeResult, DeviceCloseParams, DeviceCreateParams, DeviceDataParams,
    DeviceEndParams, DeviceOkResult, DeviceResult, DeviceScreenshotResult, DeviceSetupParams,
    DeviceStateParams, DeviceStateResult, DeviceStreamParams, DeviceStreamResult, DeviceTarget,
    DispatchResult, EventsEventParams, EventsResyncParams, EventsSubscribeParams,
    EventsSubscribeResult, EventsUnsubscribeParams, EventsUnsubscribeResult, ExportedThread,
    FullThreadDiffParams, GitStatus, GithubInstallParams, GithubSignIn, GithubSignInCancelParams,
    GithubSignInCancelResult, GithubSignInParams, GithubStatus, GithubStatusParams,
    HostAnnounceUpdateParams, HostAnnounceUpdateResult, HostFoldersParams, HostFoldersResult,
    HostHealthParams, HostHealthResult, HostReadUploadParams, HostReadUploadResult, HostSettings,
    HostSettingsGetParams, HostSettingsSetParams, HostUpdateParams, HostUpdateResult,
    HostUpdatingParams, HostUploadParams, HostUploadResult, HostVersionParams, HostVersionResult,
    HubAccountRemoveParams, HubAccountSetEnabledParams, HubSignIn, HubSignInCallbackParams,
    HubSignInParams, HubSignInStateParams, HubSignInStatus, HubsListParams, HubsListResult,
    HubsRemoveParams, HubsSaveParams, InboxListParams, InboxListResult, InboxSeenParams,
    InboxSeenResult, InitializeParams, InitializeResult, LandApproveParams, LandListParams,
    LandListResult, LandQueueParams, LandResult, LandSendBackParams, MemoryDeleteParams,
    MemoryDeleteResult, MemoryListParams, MemoryListResult, MemoryProposeParams,
    MemoryProposeResult, MemoryReadParams, MemoryReadResult, MemorySyncListParams,
    MemorySyncListResult, MemorySyncReadParams, MemorySyncReadResult, MemoryWriteParams,
    MemoryWriteResult, OrchestrationCommand, OrchestratorCreateParams, OrchestratorCreateResult,
    OrchestratorDeleteParams, OrchestratorDeleteResult, OrchestratorFreshParams,
    OrchestratorFromThreadsParams, OrchestratorFromThreadsResult, OrchestratorListParams,
    OrchestratorListResult, OrchestratorStartParams, OrchestratorUpdateParams,
    OrchestratorUpdateResult, PeerCallParams, PeerCallResult, PeerComputersParams,
    PeerComputersResult, PeerStartParams, PeerStartResult, PeerTaskParams, PeerTaskResult,
    PortAckParams, PortCloseParams, PortDataParams, PortEndParams, PortListParams, PortListResult,
    PortOpenParams, PortOpenResult, PrActParams, PrDiffParams, PrDiffResult, PrGuideParams,
    PrGuideResult, PrMergeWhenReadyParams, PrStatusResult, PrViewParams, PrWatchResult,
    PrWatchesParams, PrWatchesResult, PrWriteParams, PrWriteResult, PreviewCallParams,
    PreviewCallResult, PreviewFrameParams, PreviewFrameResult, PreviewInputParams,
    PreviewInputResult, PreviewListParams, PreviewListResult, ProjectCreateParams,
    ProjectCreateResult, ProjectDeleteParams, ProjectDeleteResult, PromptImage,
    ProvidersListParams, ProvidersListResult, ProvidersRemoveParams, ProvidersSaveParams,
    ProvidersUpdatesParams, ProvidersUpdatesResult, ProvidersUpgradeParams, ProvidersUpgradeResult,
    PullRequest, QuestionAnswerParams, QuestionAskParams, QuestionEscalateParams,
    QuestionListParams, QuestionListResult, QuestionResult, QueueCancelParams, QueueEditParams,
    QueueListParams, QueueReorderParams, QueueResult, QueueSteerParams, RelayCheckParams,
    RelayCheckResult, RelayHostsChangedParams, RelayHostsChangedResult, RelayHostsParams,
    RelayHostsResult, RelayIdParams, RelayIdResult, RelayMoveParams, RelayMoveResult,
    RelayPushKeyParams, RelayPushKeyResult, RelayRegisterParams, RelayRemoveParams,
    RelaySignParams, RelaySignResult, RemotePairParams, RemotePairResult, RemoteRevokeParams,
    RemoteSessionsParams, RemoteSessionsResult, RepoAddParams, RepoAddResult, RepoCloneParams,
    RepoCloneProgressParams, RepoCloneProgressResult, RepoFetchBaseParams, RepoFetchBaseResult,
    RepoFilesParams, RepoFilesResult, RepoGitStatusParams, RepoGrepParams, RepoGrepResult,
    RepoHasCommitsParams, RepoHasCommitsResult, RepoLogoParams, RepoLogoResult, RepoMatchParams,
    RepoMatchResult, RepoRefsParams, RepoRefsResult, RepoRemoteParams, RepoRemoteResult,
    RepoSaveScriptsParams, RepoScriptsParams, RepoScriptsResult, RepoUpdateParams,
    RepoUpdateResult, ReviewCommitsParams, ReviewCommitsResult, ReviewDiffParams,
    ScheduleDeleteResult, ScheduleIdParams, ScheduleListParams, ScheduleListResult,
    ScheduleSaveParams, ScheduledTask, SecretAnswerParams, SecretAnswerResult, SecretDeleteParams,
    SecretListParams, SecretListResult, SecretRequestParams, SecretRequestResult, SecretSaveParams,
    SecretSavedResult, SecretUseParams, SecretUseResult, SubscribeShellParams,
    SubscribeShellResult, SubscribeThreadParams, SubscribeThreadResult, TaskDelegateParams,
    TaskStatusParams, TerminalExitParams, TerminalKey, TerminalListParams, TerminalListResult,
    TerminalOpenParams, TerminalOutputParams, TerminalResizeParams, TerminalResult,
    TerminalWriteParams, ThreadArchiveParams, ThreadArchiveResult, ThreadDeleteParams,
    ThreadDeleteResult, ThreadExportParams, ThreadFinishMoveParams, ThreadForkParams,
    ThreadHistoryParams, ThreadHistoryResult, ThreadImportChatParams, ThreadImportParams,
    ThreadImportableParams, ThreadImportableResult, ThreadImportedChatsParams,
    ThreadImportedChatsResult, ThreadInspectWorkParams, ThreadInspectWorkResult, ThreadListParams,
    ThreadListResult, ThreadMergeBackParams, ThreadMergeBackResult, ThreadPackWorkParams,
    ThreadPackWorkResult, ThreadPromptsParams, ThreadPromptsResult, ThreadReceiveParams,
    ThreadRunsParams, ThreadRunsResult, ThreadSearchParams, ThreadSearchResult,
    ThreadSetProjectParams, ThreadSetProjectResult, ThreadStartParams, ThreadStartResult,
    ThreadUndoMoveParams, ThreadUpdateParams, ThreadUpdateResult, TurnDiffParams, TurnDiffResult,
    UsageDailyParams, UsageDailyResult, UsageGetParams, UsageGetResult, UsageHistoryParams,
    UsageHistoryResult, UsageLimitsParams, UsageLimitsResult, UsageReportClaimParams,
    UsageReportClaimResult, UsageReportReleaseParams, UsageReportReleaseResult, VoiceCleanParams,
    VoiceCleanResult,
};
use crate::{
    BundleApplyParams, BundleBeginParams, BundleBeginResult, BundleDropParams, BundleOkResult,
    BundlePrepareParams, BundlePrepareResult, BundleReadParams, BundleReadResult,
    BundleWriteParams, GitStartMergeParams,
};
use crate::{
    GuestAttachParams, GuestAttachResult, GuestCreateParams, GuestCreateResult, GuestEventParams,
    GuestHistoryParams, GuestHistoryResult, GuestListParams, GuestListResult, GuestReadFileParams,
    GuestReadFileResult, GuestRevokeParams, GuestSubscribeParams, GuestSubscribeResult,
    GuestSuggestParams, GuestSuggestResult, GuestSuggestionParams, GuestSuggestionsParams,
    GuestSuggestionsResult,
};
use crate::{
    ThreadGroupCreateParams, ThreadGroupDeleteParams, ThreadGroupUpdateParams, ThreadGroupsResult,
    ThreadSetGroupParams,
};
use crate::{
    ThreadRemoteControlOriginParams, ThreadRemoteControlOriginResult, ThreadRemoteControlParams,
    ThreadRemoteControlResult,
};

/// A method that is called with a request and answered with a response.
pub trait RequestMethod {
    /// The method name on the wire.
    const NAME: &'static str;
    /// The request's params.
    type Params: Serialize + DeserializeOwned + TS + 'static;
    /// The result of a successful response.
    type Result: Serialize + DeserializeOwned + TS + 'static;
}

/// A method that is sent as a notification, with no response.
pub trait NotificationMethod {
    /// The method name on the wire.
    const NAME: &'static str;
    /// The notification's params.
    type Params: Serialize + DeserializeOwned + TS + 'static;
}

pub(crate) trait Visitor {
    fn request<M: RequestMethod>(&mut self, docs: &[&str]);
    fn notification<N: NotificationMethod>(&mut self, docs: &[&str]);
}

macro_rules! method_table {
    (
        requests {
            $(
                $(#[doc = $request_doc:literal])*
                $request:ident = $request_name:literal: $params:ty => $result:ty;
            )*
        }
        notifications {
            $(
                $(#[doc = $notification_doc:literal])*
                $notification:ident = $notification_name:literal: $notification_params:ty;
            )*
        }
    ) => {
        $(
            $(#[doc = $request_doc])*
            #[derive(Debug)]
            pub enum $request {}

            impl RequestMethod for $request {
                const NAME: &'static str = $request_name;
                type Params = $params;
                type Result = $result;
            }
        )*

        $(
            $(#[doc = $notification_doc])*
            #[derive(Debug)]
            pub enum $notification {}

            impl NotificationMethod for $notification {
                const NAME: &'static str = $notification_name;
                type Params = $notification_params;
            }
        )*

        /// Every request method, for a `match` that has to decide about each, so a new one
        /// doesn't compile until it does.
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum RequestName {
            $(
                $(#[doc = $request_doc])*
                $request,
            )*
        }

        impl RequestName {
            /// Every request method, in the table's order.
            pub const ALL: &[Self] = &[$(Self::$request,)*];

            /// The method's name on the wire.
            #[must_use]
            pub const fn name(self) -> &'static str {
                match self {
                    $(Self::$request => $request_name,)*
                }
            }

            /// The method with this name on the wire.
            #[must_use]
            pub fn from_name(name: &str) -> Option<Self> {
                match name {
                    $($request_name => Some(Self::$request),)*
                    _ => None,
                }
            }
        }

        /// Every notification method, as [`RequestName`] has every request.
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum NotificationName {
            $(
                $(#[doc = $notification_doc])*
                $notification,
            )*
        }

        impl NotificationName {
            /// The notification with this name on the wire.
            #[must_use]
            pub fn from_name(name: &str) -> Option<Self> {
                match name {
                    $($notification_name => Some(Self::$notification),)*
                    _ => None,
                }
            }
        }

        pub(crate) fn visit(visitor: &mut impl Visitor) {
            $(visitor.request::<$request>(&[$($request_doc),*]);)*
            $(visitor.notification::<$notification>(&[$($notification_doc),*]);)*
        }
    };
}

method_table! {
    requests {
        /// `initialize`: the handshake. It must be the first request on a connection; plxd
        /// answers anything before it with `notInitialized`.
        Initialize = "initialize": InitializeParams => InitializeResult;
        /// `host/health`: uptime, store state, and running agents. The app sends it every
        /// 30 seconds and on wake, as a heartbeat.
        HostHealth = "host/health": HostHealthParams => HostHealthResult;
        /// `host/version`: plxd's release and protocol versions, operating system, and CPU
        /// architecture.
        HostVersion = "host/version": HostVersionParams => HostVersionResult;
        /// `host/update`: installs plxd `version` from its GitHub release, checked against the
        /// release's SHA-256, and restarts into it once no agent's turn is running, or at once
        /// with `now`. It never downgrades. Gated on the `hostUpdate` capability (PLX-700, decision 0066).
        HostUpdate = "host/update": HostUpdateParams => HostUpdateResult;
        /// `host/announceUpdate`: sends `host/updating` on every connection, for a restart that
        /// doesn't start here. A newer plxd's `service install --replace` sends it to the plxd
        /// it's about to stop (PLX-1418).
        HostAnnounceUpdate = "host/announceUpdate": HostAnnounceUpdateParams => HostAnnounceUpdateResult;
        /// `host/folders`: the folders in a folder on the host, for adding a repository there
        /// (PLX-769). Gated on the `hostFolders` capability.
        HostFolders = "host/folders": HostFoldersParams => HostFoldersResult;
        /// `host/upload`: saves a file attached to a message on the host and answers its path
        /// (PLX-779, decision 0071). Gated on the `fileUploads` capability, and a file sent in
        /// pieces on `fileChunks` (decision 0074).
        HostUpload = "host/upload": HostUploadParams => HostUploadResult;
        /// `host/readUpload`: a file `host/upload` saved, for the transcript (PLX-779). Gated on
        /// the `fileUploads` capability, and a slice of it on `fileChunks` (decision 0074).
        HostReadUpload = "host/readUpload": HostReadUploadParams => HostReadUploadResult;
        /// `orchestrator/list`: every orchestrator, and the event log's `seq` from before the read.
        OrchestratorList = "orchestrator/list": OrchestratorListParams => OrchestratorListResult;
        /// `orchestrator/create`: creates an orchestrator, idempotent on its client-generated id.
        OrchestratorCreate = "orchestrator/create": OrchestratorCreateParams => OrchestratorCreateResult;
        /// `events/subscribe`: replays the events after a `seq`, then streams new ones as
        /// `events/event` notifications.
        EventsSubscribe = "events/subscribe": EventsSubscribeParams => EventsSubscribeResult;
        /// `events/unsubscribe`: ends a subscription.
        EventsUnsubscribe = "events/unsubscribe": EventsUnsubscribeParams => EventsUnsubscribeResult;
        /// `accounts/keys/add`: stores an API key in the Keychain, idempotent on its
        /// client-generated id. The response returns only the key's masked form.
        AccountsKeysAdd = "accounts/keys/add": AccountsKeysAddParams => AccountsKeysAddResult;
        /// `accounts/keys/list`: every key account, with its key masked.
        AccountsKeysList = "accounts/keys/list": AccountsKeysListParams => AccountsKeysListResult;
        /// `accounts/keys/remove`: removes a key account's key from the Keychain, and its
        /// record. Fails with `accountNotFound` if the id does not exist.
        AccountsKeysRemove = "accounts/keys/remove": AccountsKeysRemoveParams => AccountsKeysRemoveResult;
        /// `accounts/list`: the vendor CLIs plxd detects (#114), installed, signed in, and their
        /// plan where exposed. May answer from a short-lived cache. Gated on the `agentClis`
        /// capability.
        AccountsList = "accounts/list": AccountsListParams => AccountsListResult;
        /// `accounts/refresh`: like `accounts/list`, but always probes again instead of using the
        /// cache. Gated on the `agentClis` capability.
        AccountsRefresh = "accounts/refresh": AccountsRefreshParams => AccountsRefreshResult;
        /// `providers/list`: this host's provider instances (0040), each with its detected state
        /// and models. May answer from a short-lived cache unless `refresh` is set. Gated on the
        /// `providers` capability.
        ProvidersList = "providers/list": ProvidersListParams => ProvidersListResult;
        /// `providers/save`: adds an instance, or replaces the one with its id, and returns every
        /// instance. A secret variable sent without a value keeps its stored one.
        ProvidersSave = "providers/save": ProvidersSaveParams => ProvidersListResult;
        /// `providers/remove`: removes an instance the user added, and its secrets, and returns
        /// every instance. Fails with `invalidParams` for a built-in one.
        ProvidersRemove = "providers/remove": ProvidersRemoveParams => ProvidersListResult;
        /// `hubs/list`: this host's `CLIProxyAPI` hubs (0089), each with whether it answers, its
        /// models, and with a management key its accounts and their limits. May answer from a
        /// short-lived cache unless `refresh` is set. Gated on the `hubs` capability.
        HubsList = "hubs/list": HubsListParams => HubsListResult;
        /// `hubs/save`: adds a hub, or replaces the one with its id, and its two provider
        /// instances, and returns every hub. A key left out keeps the stored one.
        HubsSave = "hubs/save": HubsSaveParams => HubsListResult;
        /// `hubs/remove`: removes a hub, its keys, and its instances, and returns every hub.
        HubsRemove = "hubs/remove": HubsRemoveParams => HubsListResult;
        /// `hubs/accounts/signIn`: asks a hub with a management key for a Claude or Codex sign-in
        /// page to open in a browser, and has it start its callback forwarder, which catches the
        /// browser's redirect on the hub's own computer (PLX-1070). Gated on the `hubAccounts`
        /// capability, like every `hubs/accounts/*` method.
        HubsAccountsSignIn = "hubs/accounts/signIn": HubSignInParams => HubSignIn;
        /// `hubs/accounts/callback`: hands the hub the address the browser was sent to after
        /// signing in, for a browser on another computer. Refused with `invalidParams` when the
        /// address isn't the sign-in's.
        HubsAccountsCallback = "hubs/accounts/callback": HubSignInCallbackParams => HubSignInStatus;
        /// `hubs/accounts/status`: where a sign-in is, asked of the hub once.
        HubsAccountsStatus = "hubs/accounts/status": HubSignInStateParams => HubSignInStatus;
        /// `hubs/accounts/cancel`: ends a sign-in, so the hub keeps no account from it.
        HubsAccountsCancel = "hubs/accounts/cancel": HubSignInStateParams => HubSignInStatus;
        /// `hubs/accounts/setEnabled`: turns a hub's account on or off, and returns every hub.
        HubsAccountsSetEnabled = "hubs/accounts/setEnabled": HubAccountSetEnabledParams => HubsListResult;
        /// `hubs/accounts/remove`: deletes a hub's account, and returns every hub.
        HubsAccountsRemove = "hubs/accounts/remove": HubAccountRemoveParams => HubsListResult;
        /// `providers/updates`: each installed Claude Code and Codex with a newer release where it
        /// came from: its Homebrew cask or formula, else its npm package. Gated on the
        /// `providerUpdates` capability (PLX-746, PLX-783).
        ProvidersUpdates = "providers/updates": ProvidersUpdatesParams => ProvidersUpdatesResult;
        /// `providers/upgrade`: runs the CLI's own `update` command, which knows how it was
        /// installed, or `brew upgrade`, one upgrade at a time, and answers with the version
        /// installed after it. Gated on the `providerUpdates` capability (PLX-746).
        ProvidersUpgrade = "providers/upgrade": ProvidersUpgradeParams => ProvidersUpgradeResult;
        /// `usage/get`: per-account tokens and cost for today and this week (local time on this
        /// host), and the latest limit windows.
        UsageGet = "usage/get": UsageGetParams => UsageGetResult;
        /// `usage/history`: tokens and cost since a time, summed per UTC hour, account, and
        /// model, and each account's run count over the same range.
        UsageHistory = "usage/history": UsageHistoryParams => UsageHistoryResult;
        /// `usage/report/claim`: the whole hours of usage no app has reported to usage data yet,
        /// marked reported, so two apps connected to this host report each hour once (PLX-1301).
        UsageReportClaim = "usage/report/claim": UsageReportClaimParams => UsageReportClaimResult;
        /// `usage/report/release`: gives back a claim whose hours couldn't be reported, so they
        /// go in the next one.
        UsageReportRelease = "usage/report/release":
            UsageReportReleaseParams => UsageReportReleaseResult;
        /// `usage/daily`: every Claude Code, Codex, and Cursor session's tokens and cost on this
        /// host since a local day, per local day, agent, and model (0039), and each source that
        /// failed.
        UsageDaily = "usage/daily": UsageDailyParams => UsageDailyResult;
        /// `usage/limits`: every subscription account's limit windows, read live from its CLI,
        /// and why a CLI didn't answer.
        UsageLimits = "usage/limits": UsageLimitsParams => UsageLimitsResult;
        /// `accounts/defaults/get`: this host's default account for the orchestrator role and for
        /// a worker role, absent where none is set (#119).
        AccountsDefaultsGet = "accounts/defaults/get": AccountsDefaultsGetParams => AccountsDefaultsGetResult;
        /// `accounts/defaults/set`: sets or clears one role's default account, and returns both
        /// roles' defaults as they stand after the change.
        AccountsDefaultsSet = "accounts/defaults/set": AccountsDefaultsSetParams => AccountsDefaultsGetResult;
        /// `context/list`: a project's shared context files (0005), each with its size, when it
        /// was last modified, and who last wrote it, if known.
        ContextList = "context/list": ContextListParams => ContextListResult;
        /// `context/read`: one shared context file's content. Fails with `contextNotFound` if it
        /// does not exist.
        ContextRead = "context/read": ContextReadParams => ContextReadResult;
        /// `context/write`: writes a shared context file in full, idempotent on its
        /// client-generated id. The last write to a path wins when two race.
        ContextWrite = "context/write": ContextWriteParams => ContextWriteResult;
        /// `context/readBytes`: one slice of a shared context file of any type, such as an
        /// artifact, base64-encoded. Behind `orchestratorArtifacts`.
        ContextReadBytes = "context/readBytes": ContextReadBytesParams => ContextReadBytesResult;
        /// `context/saveArtifact`: copies a file from an orchestrator child's working folder into
        /// the orchestrator's `artifacts/<run id>/`. Behind `orchestratorArtifacts`.
        ContextSaveArtifact = "context/saveArtifact": ContextSaveArtifactParams => ContextWriteResult;
        /// `agent/start`: starts a worker in its own worktree of the project's repository, with
        /// the worker sandbox (0013) and the shared context folder, idempotent on its
        /// client-generated run id. Gated on the `agents` capability, like every `agent/*`
        /// method.
        AgentStart = "agent/start": AgentStartParams => AgentRunResult;
        /// `agent/send`: a message to a run (0011): its next turn while it runs, or a resumed
        /// session once it has ended. Idempotent on the message's client-generated turn id.
        AgentSend = "agent/send": AgentSendParams => AgentRunResult;
        /// `agent/cancel`: stops a running agent. Does nothing to a run that isn't running.
        AgentCancel = "agent/cancel": AgentCancelParams => AgentRunResult;
        /// `agent/list`: every run, or one project's, and the event log's `seq` from before the
        /// read.
        AgentList = "agent/list": AgentListParams => AgentListResult;
        /// `agent/events`: one run's events from plxd's log, a page at a time.
        AgentEvents = "agent/events": AgentEventsParams => AgentEventsResult;
        /// `agent/image`: an image sent with one of a run's messages, by an id from its
        /// `turnStarted`. Gated on the `promptImages` capability.
        AgentImage = "agent/image": AgentImageParams => PromptImage;
        /// `agent/attach`: keeps a page or recording a run's browser tools made with its images,
        /// for `agent/image` (PLX-639). `plxd mcp` calls it for `html_render`.
        AgentAttach = "agent/attach": AgentAttachParams => AgentAttachResult;
        /// `preview/call`: one of a thread's `preview_*` browser tools (PLX-639), which its
        /// `plxd mcp` sends here.
        PreviewCall = "preview/call": PreviewCallParams => PreviewCallResult;
        /// `preview/list`: a thread's browser tabs.
        PreviewList = "preview/list": PreviewListParams => PreviewListResult;
        /// `preview/frame`: a tab's newest frame, waiting up to 10 s for a new one.
        PreviewFrame = "preview/frame": PreviewFrameParams => PreviewFrameResult;
        /// `preview/input`: the user's control, mouse, wheel, keys, viewport, or address bar on a
        /// tab.
        PreviewInputSend = "preview/input": PreviewInputParams => PreviewInputResult;
        /// `device/state`: what the host can run, its simulators and emulators, the device hub,
        /// and the devices a thread's agent opened (PLX-886). Gated on the `devices` capability,
        /// like every `device/*` method.
        DeviceState = "device/state": DeviceStateParams => DeviceStateResult;
        /// `device/setup`: starts installing the device hub plxd pins, and answers at once.
        /// `device/state` reports it installing, then installed or why it failed.
        DeviceSetup = "device/setup": DeviceSetupParams => DeviceOkResult;
        /// `device/boot`: starts a simulator or emulator and answers once it has booted.
        DeviceBoot = "device/boot": DeviceTarget => DeviceResult;
        /// `device/shutdown`: powers a simulator or emulator off.
        DeviceShutdown = "device/shutdown": DeviceTarget => DeviceOkResult;
        /// `device/create`: makes an iPhone Simulator on the newest iOS runtime.
        DeviceCreate = "device/create": DeviceCreateParams => DeviceResult;
        /// `device/screenshot`: a PNG of a booted device's screen.
        DeviceScreenshot = "device/screenshot": DeviceTarget => DeviceScreenshotResult;
        /// `device/chrome`: a simulator's bezel and buttons as Xcode's Simulator draws them, from
        /// the host's Xcode, or none for a device it has no artwork for.
        DeviceChrome = "device/chrome": DeviceTarget => DeviceChromeResult;
        /// `device/stream`: opens a stream to a booted device through the device hub, starting it,
        /// and sends its messages to this connection as `device/data`, then `device/end`. Fails
        /// with `invalidParams` while the hub isn't installed.
        DeviceStream = "device/stream": DeviceStreamParams => DeviceStreamResult;
        /// `computer/ask`: whether a thread may use a desktop app with its `computer_*` tools
        /// (PLX-897, decision 0077), asking the user in its transcript when they haven't always
        /// allowed it. `plxd mcp` sends it. Gated on the `computerUse` capability, like every
        /// `computer/*` method.
        ComputerAsk = "computer/ask": ComputerAskParams => ComputerAskResult;
        /// `computer/status`: plxd's macOS permissions for computer use and the apps always
        /// allowed, after asking macOS for the missing permissions with `request`.
        ComputerStatusGet = "computer/status": ComputerStatusParams => ComputerStatus;
        /// `computer/forget`: stops always allowing an app.
        ComputerForget = "computer/forget": ComputerForgetParams => ComputerStatus;
        /// `agent/diff`: the files that differ between a run's base and its latest commit, each
        /// with its stats and a size-capped unified diff (#157). Gated on the `agentReview`
        /// capability, like every review method.
        AgentDiff = "agent/diff": AgentDiffParams => AgentDiffResult;
        /// `agent/file`: one file of a run's diff, on its base or head side, base64-encoded and
        /// size-capped, for a diff editor. Its `working` side, behind the `files` capability,
        /// reads the file on disk now, and behind `fileChunks` (decision 0074), one slice of it.
        AgentFile = "agent/file": AgentFileParams => AgentFileResult;
        /// `agent/files`: one folder of a run's worktree, or a Current checkout thread's
        /// checkout, without `.git` or what git ignores, for browsing (PLX-296). Gated on the
        /// `files` capability.
        AgentFiles = "agent/files": AgentFilesParams => AgentFilesResult;
        /// `agent/fileCreate`: a new empty file or folder in a run's folder (PLX-590). Gated on
        /// the `fileEdit` capability, like `agent/fileRename` and `agent/fileDelete`.
        AgentFileCreate = "agent/fileCreate": AgentFileCreateParams => AgentFileEditResult;
        /// `agent/fileRename`: moves an entry of a run's folder, never over another.
        AgentFileRename = "agent/fileRename": AgentFileRenameParams => AgentFileEditResult;
        /// `agent/fileDelete`: removes an entry of a run's folder, a folder with its contents.
        AgentFileDelete = "agent/fileDelete": AgentFileDeleteParams => AgentFileEditResult;
        /// `agent/fileWrite`: replaces a file's content unless it changed since it was read
        /// (PLX-1427). Gated on the `fileWrite` capability, like `agent/file`'s `hash`.
        AgentFileWrite = "agent/fileWrite": AgentFileWriteParams => AgentFileWriteResult;
        /// `agent/accept`: merges a run's commit into the project repository's current branch on
        /// the host, fast-forward when possible, then removes its worktree and branch. Never
        /// pushes. Idempotent on its client-generated id.
        AgentAccept = "agent/accept": AgentAcceptParams => AgentAcceptResult;
        /// `agent/requestChanges`: the reviewer's follow-up to a run, sent as `agent/send` sends
        /// a message. Idempotent on its client-generated turn id.
        AgentRequestChanges = "agent/requestChanges": AgentRequestChangesParams => AgentRunResult;
        /// `agent/openPr`: pushes a finished run's branch to the repository's `origin` and opens
        /// a pull request for it with `gh`, or finds the one already open (PLX-168). Gated on the
        /// `openPr` capability.
        AgentOpenPr = "agent/openPr": AgentOpenPrParams => AgentOpenPrResult;
        /// `agent/gitStatus`: the git state of a run's folder (PLX-298). Gated on the `git`
        /// capability, like `agent/commit` and `agent/push`.
        AgentGitStatus = "agent/gitStatus": AgentGitStatusParams => GitStatus;
        /// `repo/gitStatus`: read-only checkout status, gated on `repoGitStatus`.
        RepoGitStatus = "repo/gitStatus": RepoGitStatusParams => GitStatus;
        /// `agent/commit`: stages everything in a finished run's folder and commits it.
        AgentCommit = "agent/commit": AgentCommitParams => GitStatus;
        /// `agent/push`: pushes a finished run's branch to `origin`, setting its upstream.
        AgentPush = "agent/push": AgentPushParams => GitStatus;
        /// `agent/approve`: answers a run's permission request, from its `approvalRequested`
        /// item, by allowing or denying the tool call (PLX-222, decision 0031). Idempotent on the
        /// request. Gated on the `approvals` capability.
        AgentApprove = "agent/approve": AgentApproveParams => AgentApproveResult;
        /// `thread/list`: every repo entry and normal thread, and the event log's `seq` from before
        /// the read (#110). Gated on the `threads` capability, like every `thread/*` and `repo/*` method.
        ThreadList = "thread/list": ThreadListParams => ThreadListResult;
        /// `repo/add`: registers a repository on the host for normal threads, idempotent on its
        /// client-generated id and on its path.
        RepoAdd = "repo/add": RepoAddParams => RepoAddResult;
        /// `repo/clone`: clones a repository onto the host and registers it (PLX-905). Gated on
        /// the `repoClone` capability, like `repo/cloneProgress` and `repo/remote`.
        RepoClone = "repo/clone": RepoCloneParams => RepoAddResult;
        /// `repo/cloneProgress`: git's latest progress line for a `repo/clone` under way.
        RepoCloneProgress = "repo/cloneProgress": RepoCloneProgressParams => RepoCloneProgressResult;
        /// `repo/remote`: the URL of a repo entry's `origin` remote, for cloning it elsewhere.
        RepoRemote = "repo/remote": RepoRemoteParams => RepoRemoteResult;
        /// `repo/logo`: the repository's own favicon or logo, for its icon when it has none
        /// (PLX-1272). Gated on the `repoLogo` capability.
        RepoLogo = "repo/logo": RepoLogoParams => RepoLogoResult;
        /// `repo/match`: the repo entry whose `origin` names the same repository as another
        /// plxd's (0057). Not behind a capability of its own: a plxd without it answers
        /// `methodNotFound`.
        RepoMatch = "repo/match": RepoMatchParams => RepoMatchResult;
        /// `repo/fetchBase`: brings a ref a new worktree will start from up to date (0101). Gated
        /// on the `agentWork` capability.
        RepoFetchBase = "repo/fetchBase": RepoFetchBaseParams => RepoFetchBaseResult;
        /// `repo/hasCommits`: which commits of a thread on another computer a repo entry has, and
        /// where its own copy of the thread's branch is (PLX-1992). Gated on `threadMoveWork`.
        RepoHasCommits = "repo/hasCommits": RepoHasCommitsParams => RepoHasCommitsResult;
        /// `thread/start`: starts a normal thread's agent in a worktree of a repo entry, or in a
        /// scratch repository of its own when no repo is given. Idempotent on its
        /// client-generated run id.
        ThreadStart = "thread/start": ThreadStartParams => ThreadStartResult;
        /// `thread/fork`: a new thread that continues a thread's conversation from one of its
        /// turns, in a workspace of the same kind (0050). Idempotent on its client-generated
        /// run id. Gated on the `threadFork` capability.
        ThreadFork = "thread/fork": ThreadForkParams => ThreadStartResult;
        /// `thread/export`: a thread as another computer's `thread/receive` takes it, to move it
        /// there (PLX-1538). Gated on the `threadMove` capability.
        ThreadExport = "thread/export": ThreadExportParams => ExportedThread;
        /// `thread/receive`: makes a thread another computer exported a thread here, at rest with
        /// its conversation. Idempotent on the exported thread. Gated on `threadMove`.
        ThreadReceive = "thread/receive": ThreadReceiveParams => ThreadStartResult;
        /// `thread/inspectWork`: whether a thread's unpushed commits and uncommitted changes can
        /// move to another computer (PLX-1992). Gated on `threadMoveWork`.
        ThreadInspectWork = "thread/inspectWork": ThreadInspectWorkParams => ThreadInspectWorkResult;
        /// `thread/packWork`: bundles them for `thread/receive`'s `work`. Gated on
        /// `threadMoveWork`.
        ThreadPackWork = "thread/packWork": ThreadPackWorkParams => ThreadPackWorkResult;
        /// `thread/finishMove`: archives a moved thread, unless it changed since it was bundled.
        /// Gated on `threadMoveWork`.
        ThreadFinishMove = "thread/finishMove": ThreadFinishMoveParams => ThreadArchiveResult;
        /// `thread/undoMove`: deletes a received thread that `thread/finishMove` refused to
        /// archive where it came from. Gated on `threadMoveWork`.
        ThreadUndoMove = "thread/undoMove": ThreadUndoMoveParams => ThreadDeleteResult;
        /// `thread/importable`: the past sessions the Claude, Codex, and Cursor desktop apps
        /// keep on the host, and Claude Code's and Codex's Remote Control sessions that ran on
        /// it (PLX-881). Gated on the `threadImport` capability.
        ThreadImportable = "thread/importable": ThreadImportableParams => ThreadImportableResult;
        /// `thread/import`: makes one of those sessions a thread, at rest with its
        /// conversation. Idempotent on the session. Gated on the `threadImport` capability.
        ThreadImport = "thread/import": ThreadImportParams => ThreadStartResult;
        /// `thread/importChat`: makes a chat from a `ChatGPT` or `claude.ai` data export an archived
        /// thread (PLX-883). Idempotent on the chat. Gated on the `chatImport` capability.
        ThreadImportChat = "thread/importChat": ThreadImportChatParams => ThreadStartResult;
        /// `thread/importedChats`: which exported chats are imported. Gated on `chatImport`.
        ThreadImportedChats = "thread/importedChats": ThreadImportedChatsParams => ThreadImportedChatsResult;
        /// `thread/remoteControl`: a Claude Remote Control thread's session, where it works, and
        /// what it's doing (PLX-1140). Gated on the `claudeRemoteControl` capability.
        ThreadRemoteControl = "thread/remoteControl": ThreadRemoteControlParams => ThreadRemoteControlResult;
        /// `thread/remoteControlOrigin`: where a Claude Remote Control thread's session runs, read
        /// from `claude.ai`, to move it there (PLX-1143). Gated on `claudeRemoteControlMove`.
        ThreadRemoteControlOrigin = "thread/remoteControlOrigin": ThreadRemoteControlOriginParams => ThreadRemoteControlOriginResult;
        /// `thread/archive`: archives a normal thread or brings it back.
        ThreadArchive = "thread/archive": ThreadArchiveParams => ThreadArchiveResult;
        /// `thread/update`: marks a normal thread seen or snoozes it (0033), gated on the
        /// `threadAttention` capability, or sets its title or settled flag (0041), gated on
        /// `threadLineage`.
        ThreadUpdate = "thread/update": ThreadUpdateParams => ThreadUpdateResult;
        /// `repo/update`: sets a repo entry's icon (0033). Gated on the `threadAttention`
        /// capability.
        RepoUpdate = "repo/update": RepoUpdateParams => RepoUpdateResult;
        /// `project/create`: makes a Project, a named group for chats with no repository, backed by a
        /// repository plxd makes (0069). Idempotent on its client-generated id. Gated on the
        /// `projects` capability.
        ProjectCreate = "project/create": ProjectCreateParams => ProjectCreateResult;
        /// `project/delete`: deletes a Project and the chats in it (0069). Gated on the `projects`
        /// capability.
        ProjectDelete = "project/delete": ProjectDeleteParams => ProjectDeleteResult;
        /// `thread/setProject`: adds threads to a Project, or takes them out of one, leaving where
        /// each works as it is (0090). Gated on the `projectThreads` capability.
        ThreadSetProject = "thread/setProject": ThreadSetProjectParams => ThreadSetProjectResult;
        /// `threadGroup/create`: makes a thread group, idempotent on its client-generated id
        /// (0109). Gated on the `threadGroups` capability, like every method below through
        /// `thread/setGroup`, each of which answers with every group as it stands.
        ThreadGroupCreate = "threadGroup/create": ThreadGroupCreateParams => ThreadGroupsResult;
        /// `threadGroup/update`: renames a thread group, or moves it among the groups.
        ThreadGroupUpdate = "threadGroup/update": ThreadGroupUpdateParams => ThreadGroupsResult;
        /// `threadGroup/delete`: deletes a thread group, leaving its threads in no group.
        ThreadGroupDelete = "threadGroup/delete": ThreadGroupDeleteParams => ThreadGroupsResult;
        /// `thread/setGroup`: puts threads in a group at a place, or takes them out of theirs.
        ThreadSetGroup = "thread/setGroup": ThreadSetGroupParams => ThreadGroupsResult;
        /// `thread/delete`: deletes a normal thread with its run, worktree, and stored events,
        /// stopping its CLI first if it runs.
        ThreadDelete = "thread/delete": ThreadDeleteParams => ThreadDeleteResult;
        /// `orchestrator/start`: starts an orchestrator's chat, a no-write run in its repository
        /// with plxd's orchestrator tools (0024), idempotent on its client-generated run id. It
        /// replaces the orchestrator's last run unless that one is running. Gated on the
        /// `orchestrator` capability.
        OrchestratorStart = "orchestrator/start": OrchestratorStartParams => AgentRunResult;
        /// `orchestrator/fresh`: ends an orchestrator's session, so its next message starts a new
        /// one from the orchestrator's state (PLX-937, 0079). Gated on the `orchestratorEpochs`
        /// capability.
        OrchestratorFresh = "orchestrator/fresh": OrchestratorFreshParams => AgentRunResult;
        /// `orchestrator/update`: renames an orchestrator or sets its icon, and leaves its
        /// `updatedAt` as it is (0032). Fails with `orchestratorNotFound` for an unknown
        /// orchestrator. Gated on the `orchestratorEdit` capability, like `Orchestrator.icon`.
        OrchestratorUpdate = "orchestrator/update": OrchestratorUpdateParams => OrchestratorUpdateResult;
        /// `repo/refs`: a repo entry's local and remote-tracking branches, for picking the ref a
        /// thread starts from. Gated on the `repoRefs` capability.
        RepoRefs = "repo/refs": RepoRefsParams => RepoRefsResult;
        /// `pr/view`: one of a run's linked pull requests from the host's shared GraphQL read,
        /// refreshed at most every 30 s (PLX-318, PLX-1151). Gated on the `pullRequests`
        /// capability, like `pr/act`. A plxd without `prActions` leaves the newer fields out.
        PrView = "pr/view": PrViewParams => PullRequest;
        /// `pr/act`: merges, squashes, rebases, sets auto-merge on or off, drafts, readies,
        /// closes, updates the branch, reruns or cancels CI, or deletes the merged branch of one
        /// of a run's linked pull requests through the host's paced write queue, and returns it
        /// as a fresh read after. A plxd without `prActions` refuses `rebase` and the actions after
        /// `close`.
        PrAct = "pr/act": PrActParams => PullRequest;
        /// `pr/diff`: one of a run's linked pull requests' unified diff, read with `gh pr diff`
        /// and cut at a size cap (PLX-328). Gated on the `prDiff` capability.
        PrDiff = "pr/diff": PrDiffParams => PrDiffResult;
        /// `pr/link`: links a GitHub pull request URL to a run, unless it already is, and reports
        /// the run as `agent.updated` (0041). Fails with `invalidParams` for another URL. Gated
        /// on the `threadTools` capability, like `pr/unlink`.
        PrLink = "pr/link": PrViewParams => AgentRunResult;
        /// `pr/unlink`: removes a pull request URL from a run's links. Unlinking one that isn't
        /// linked changes nothing.
        PrUnlink = "pr/unlink": PrViewParams => AgentRunResult;
        /// `orchestrator/delete`: deletes an orchestrator with every run in it, stopping their CLIs
        /// first (PLX-338). Fails with `orchestratorNotFound` for an unknown orchestrator or a repo
        /// entry's id. Gated on the `orchestratorDelete` capability.
        OrchestratorDelete = "orchestrator/delete": OrchestratorDeleteParams => OrchestratorDeleteResult;
        /// `agent/commands`: a CLI's own slash commands and skills, for the composer's `/` menu
        /// (PLX-359). Gated on the `composerMenus` capability, like `repo/files`.
        AgentCommands = "agent/commands": AgentCommandsParams => AgentCommandsResult;
        /// `repo/files`: a thread's files that git tracks or doesn't ignore, capped, for the
        /// composer's `@` menu.
        RepoFiles = "repo/files": RepoFilesParams => RepoFilesResult;
        /// `repo/grep`: the lines of a thread's files that contain a query, for the command
        /// menu's Search project contents (PLX-993). Gated on the `repoGrep` capability.
        RepoGrep = "repo/grep": RepoGrepParams => RepoGrepResult;
        /// `github/status`: the GitHub CLI (`gh`) on the host, whether it is signed in to
        /// github.com, and as whom (PLX-336). Read-only and never prompts. Gated on the
        /// `githubStatus` capability.
        GithubStatusGet = "github/status": GithubStatusParams => GithubStatus;
        /// `thread/search`: the host's threads whose title or messages match a query, title
        /// matches first, then the one with the newest message (PLX-372, PLX-487). Gated on the
        /// `threadContext` capability.
        ThreadSearch = "thread/search": ThreadSearchParams => ThreadSearchResult;
        /// `agent/resumeNow`: resumes a run waiting for its usage limit to reset now (PLX-371,
        /// decision 0049). Gated on the `autoResume` capability, like `agent/autoResume` and
        /// `host/settings/*`.
        AgentResumeNow = "agent/resumeNow": AgentResumeNowParams => AgentRunResult;
        /// `agent/stopTask` (PLX-777): stops one of a live run's background tasks, such as a
        /// Monitor, through the CLI. Fails with `invalidParams` when the run has no live CLI or
        /// its backend can't stop one.
        AgentStopTask = "agent/stopTask": AgentStopTaskParams => AgentStopTaskResult;
        /// `agent/setPermission`: moves a run's live CLI to another permission mode now, and stores
        /// it as the run's. Fails with `invalidParams` when the run has no live CLI, is in an
        /// orchestrator, or its backend can't switch mid-turn; send the mode with the next message
        /// instead.
        AgentSetPermission = "agent/setPermission": AgentSetPermissionParams => AgentRunResult;
        /// `agent/autoResume`: sets or clears a run's auto-resume override.
        AgentAutoResume = "agent/autoResume": AgentAutoResumeParams => AgentRunResult;
        /// `host/settings/get`: this host's settings.
        HostSettingsGet = "host/settings/get": HostSettingsGetParams => HostSettings;
        /// `host/settings/set`: changes this host's settings and returns them.
        HostSettingsSet = "host/settings/set": HostSettingsSetParams => HostSettings;
        /// `connect/devices`: this node and the tailnet's other nodes of its Tailscale user, and
        /// whether plxd answers on each (decision 0056). Gated on the `connect` capability.
        ConnectDevices = "connect/devices": ConnectDevicesParams => ConnectDevicesResult;
        /// `remote/pair`: a new one-time pairing code, which replaces any earlier one (PLX-641,
        /// 0065). Gated on the `remote` capability, like `remote/sessions` and `remote/revoke`.
        RemotePair = "remote/pair": RemotePairParams => RemotePairResult;
        /// `remote/sessions`: the paired clients' sessions.
        RemoteSessions = "remote/sessions": RemoteSessionsParams => RemoteSessionsResult;
        /// `remote/revoke`: ends a session and closes its connections. An unknown id changes
        /// nothing.
        RemoteRevoke = "remote/revoke": RemoteRevokeParams => RemoteSessionsResult;
        /// `relay/register`: registers this host with Parallax Relay under the user of a Clerk
        /// session token, signed with the host key (PLX-652, 0068). Gated on the `relay`
        /// capability.
        RelayRegister = "relay/register": RelayRegisterParams => RemoteSessionsResult;
        /// `relay/sign`: signs this host's relay registration over a token's hash, for the
        /// computer that holds the token to post with `relay/register` (PLX-1146). Turns `relay`
        /// on unless it was ever set.
        RelaySign = "relay/sign": RelaySignParams => RelaySignResult;
        /// `relay/move`: moves this host to the same user's production account, which it trusts
        /// beside the development one from then on, on the relay too (PLX-1465). An older plxd
        /// answers it as an unknown method.
        RelayMove = "relay/move": RelayMoveParams => RelayMoveResult;
        /// `relay/hosts`: the hosts the signed-in user has on Parallax Relay (PLX-652, 0068).
        RelayHosts = "relay/hosts": RelayHostsParams => RelayHostsResult;
        /// `relay/hostsChanged`: waits until the list `relay/hosts` answered with a `version` may
        /// have changed (PLX-2016). An older plxd, which sends no `version`, answers it as an
        /// unknown method.
        RelayHostsChanged = "relay/hostsChanged": RelayHostsChangedParams => RelayHostsChangedResult;
        /// `relay/check`: opens a real stream through the relay back to this host's listener, and
        /// says which part failed and what to do about it (PLX-1356). An older plxd answers it as
        /// an unknown method.
        RelayCheck = "relay/check": RelayCheckParams => RelayCheckResult;
        /// `relay/remove`: removes one of the user's hosts from the relay, freeing its place, and
        /// answers with the rest.
        RelayRemove = "relay/remove": RelayRemoveParams => RelayHostsResult;
        /// `peer/computers`: the account's computers, and whether agents here can work on each
        /// (0101). Gated on the `agentWork` capability, like every `peer/*` method, which plxd
        /// answers only on its local socket.
        PeerComputers = "peer/computers": PeerComputersParams => PeerComputersResult;
        /// `peer/call`: one thread tool's request, forwarded to another computer (0101).
        PeerCall = "peer/call": PeerCallParams => PeerCallResult;
        /// `peer/start`: starts a thread on another computer for a run here (0101).
        PeerStart = "peer/start": PeerStartParams => PeerStartResult;
        /// `peer/task`: reads a task a run here delegated to another computer (0101).
        PeerTask = "peer/task": PeerTaskParams => PeerTaskResult;
        /// `relay/id`: this host's relay id, so a client on another route, such as a `tailnet:`
        /// connection, can match it to the account's host list (0091), and its current routes,
        /// so a client can refresh a changed LAN or Tailscale address. Gated on the
        /// `accountAccess` capability, like every `access/*` method.
        RelayId = "relay/id": RelayIdParams => RelayIdResult;
        /// `relay/pushKey`: the key this host seals a push's title and text with, for a phone's
        /// notification service extension to open (0100). Gated on the `relayPushKey` capability.
        RelayPushKey = "relay/pushKey": RelayPushKeyParams => RelayPushKeyResult;
        /// `access/get`: who may sign in with this host's account, and a new device's request
        /// while it waits (0091). With `after`, it answers once that changes.
        AccessGet = "access/get": AccessGetParams => AccessState;
        /// `access/merge`: merges another host's approved, removed, and read-only lists into this
        /// one's, with its counts of removed computers behind `hostRemovals` (0115).
        AccessMerge = "access/merge": AccessMergeParams => AccessState;
        /// `access/prove`: gives this host the [`AccountProof`] that names it (0116), which it checks
        /// and keeps, and shows the account's other computers over the relay so they trust it.
        /// Gated on `accountJoin`.
        AccessProve = "access/prove": AccountProof => AccessState;
        /// `access/signOut`: the user signed out of the account on this computer (0116). Until someone
        /// signs in on it again (`relay/register`), no proof lets anything new in, and the host shows
        /// none of its own. What was let in before stays. Gated on `accountJoin`.
        AccessSignOut = "access/signOut": AccessSignOutParams => AccessState;
        /// `access/setReadOnly`: makes a session's device read-only, for every session of its key,
        /// and closes those sessions' connections so they reconnect read-only. No method undoes
        /// it (0091). Answers as `remote/sessions` does. Gated on `readOnlyDevices`.
        AccessSetReadOnly = "access/setReadOnly": AccessSetReadOnlyParams => RemoteSessionsResult;
        /// `access/approve`: approves the waiting request's key, once it shows a code, read-only
        /// if asked, and by default for a hosted client's request (0108).
        AccessApprove = "access/approve": AccessApproveParams => AccessState;
        /// `access/deny`: drops the waiting request, so a new one can start.
        AccessDeny = "access/deny": AccessRequestParams => AccessState;
        /// `access/remove`: removes a client's key for good and ends its sessions.
        AccessRemove = "access/remove": AccessRemoveParams => AccessState;
        /// `access/forgetHost`: removes a computer the user took off their account: counts it in
        /// `hostRemovals`, so no older list brings it back (0115), drops it from the approved
        /// hosts, ends its agents' sessions, and deletes this computer's saved session for it.
        /// To add it back, a client merges its id with the next even count.
        AccessForgetHost = "access/forgetHost": AccessForgetHostParams => AccessState;
        /// `access/setupCode`: a new code for a signed-in client to type, which replaces any
        /// pairing code waiting.
        AccessSetupCode = "access/setupCode": AccessSetupCodeParams => AccessSetupCodeResult;
        /// `guest/create`: a link that shows one thread to one browser for 24 hours (0108), from a
        /// full-access session while `hostedClient` is on. It ends the thread's live link. Gated on
        /// `guestLinks`, like every `guest/*` method.
        GuestCreate = "guest/create": GuestCreateParams => GuestCreateResult;
        /// `guest/list`: the live guest links, whether and when each was bound, and the messages
        /// their guests suggested.
        GuestList = "guest/list": GuestListParams => GuestListResult;
        /// `guest/revoke`: Stop sharing. Ends the link and closes its guest's connections.
        GuestRevoke = "guest/revoke": GuestRevokeParams => GuestListResult;
        /// `guest/suggest`: a guest's message, which waits until the owner sends or dismisses it.
        /// Only a guest whose link allows suggestions may send one.
        GuestSuggest = "guest/suggest": GuestSuggestParams => GuestSuggestResult;
        /// `guest/attach`: a piece of a file for a guest's next message, which plxd holds in memory
        /// and writes nowhere. Only a guest whose link allows suggestions may send one. Gated on
        /// `guestMessages`, like the other methods for files and answers.
        GuestAttach = "guest/attach": GuestAttachParams => GuestAttachResult;
        /// `guest/suggestions`: what became of a guest's own messages. Only a guest calls it.
        GuestSuggestions = "guest/suggestions": GuestSuggestionsParams => GuestSuggestionsResult;
        /// `guest/subscribe`: a guest's thread, built for a guest with only what a transcript
        /// needs, then its entries as `guest/event`. Only a guest calls it, for its link's thread.
        GuestSubscribe = "guest/subscribe": GuestSubscribeParams => GuestSubscribeResult;
        /// `guest/history`: the guest's thread's entries before a `seq`, built as
        /// `guest/subscribe` builds them.
        GuestHistory = "guest/history": GuestHistoryParams => GuestHistoryResult;
        /// `guest/readFile`: a slice of a file with a guest's waiting message, for the owner to see it.
        GuestReadFile = "guest/readFile": GuestReadFileParams => GuestReadFileResult;
        /// `guest/send`: the owner sends a guest's waiting message to the thread, as its own, with
        /// its files saved as `host/upload` saves them.
        GuestSend = "guest/send": GuestSuggestionParams => GuestListResult;
        /// `guest/dismiss`: the owner drops a guest's waiting message.
        GuestDismiss = "guest/dismiss": GuestSuggestionParams => GuestListResult;
        /// `inbox/list`: an orchestrator's inbox, oldest first, and the event log's `seq` from
        /// before the read (PLX-401, 0043). Gated on the `inbox` capability, like `inbox/seen`.
        InboxList = "inbox/list": InboxListParams => InboxListResult;
        /// `inbox/seen`: marks items of an orchestrator's inbox seen, and returns them as they
        /// stand.
        InboxSeen = "inbox/seen": InboxSeenParams => InboxSeenResult;
        /// `github/install`: starts installing `gh` into plxd's data folder, from the latest
        /// GitHub release, and answers at once with `installing` set (PLX-423, 0050). Refused
        /// with `githubSetupFailed` while a `gh` is found. Gated on the `githubSetup` capability,
        /// like `github/signIn` and `github/signInCancel`.
        GithubInstall = "github/install": GithubInstallParams => GithubStatus;
        /// `github/signIn`: starts `gh auth login --web` and answers with its one-time code, or
        /// the pending sign-in's. `github/status` reports it until it ends.
        GithubSignInStart = "github/signIn": GithubSignInParams => GithubSignIn;
        /// `github/signInCancel`: stops a pending sign-in, if there is one.
        GithubSignInCancel = "github/signInCancel": GithubSignInCancelParams => GithubSignInCancelResult;
        /// `queue/list`: a run's waiting messages, first to be sent first (PLX-370). Gated on
        /// the `queue` capability, like every `queue/*` method.
        QueueList = "queue/list": QueueListParams => QueueResult;
        /// `queue/edit`: replaces a waiting message's text.
        QueueEdit = "queue/edit": QueueEditParams => QueueResult;
        /// `queue/reorder`: puts a run's waiting messages in a new order.
        QueueReorder = "queue/reorder": QueueReorderParams => QueueResult;
        /// `queue/cancel`: drops a waiting message, which is never sent.
        QueueCancel = "queue/cancel": QueueCancelParams => QueueResult;
        /// `queue/steer`: sends a waiting message into the turn running now.
        QueueSteer = "queue/steer": QueueSteerParams => QueueResult;
        /// `question/ask`: records an orchestrator child's question and wakes its orchestrator; the
        /// child goes on with its assumption (PLX-402, 0043). Gated on the `questions`
        /// capability, like every `question/*` method.
        QuestionAsk = "question/ask": QuestionAskParams => QuestionResult;
        /// `question/answer`: the orchestrator's or the user's answer to a question.
        QuestionAnswer = "question/answer": QuestionAnswerParams => QuestionResult;
        /// `question/escalate`: the orchestrator passes a question to the user.
        QuestionEscalate = "question/escalate": QuestionEscalateParams => QuestionResult;
        /// `question/list`: an orchestrator's questions, oldest first.
        QuestionList = "question/list": QuestionListParams => QuestionListResult;
        /// `board/list`: an orchestrator's status board items, oldest first (PLX-940). Gated on the
        /// `board` capability.
        BoardList = "board/list": BoardListParams => BoardListResult;
        /// `board/add`: adds an item to an orchestrator's status board and renders `notes.md`
        /// (PLX-940). Gated on the `board` capability.
        BoardAdd = "board/add": BoardAddParams => BoardItemResult;
        /// `board/update`: changes one board item (PLX-940). Gated on the `board` capability.
        BoardUpdate = "board/update": BoardUpdateParams => BoardItemResult;
        /// `board/remove`: removes one board item (PLX-940). Gated on the `board` capability.
        BoardRemove = "board/remove": BoardRemoveParams => BoardRemoveResult;
        /// `memory/list`: a scope's brief, memory entries, knowledge, and proposals, with each
        /// entry's header (PLX-405, 0044). Gated on the `memory` capability, like every
        /// `memory/*` method.
        MemoryList = "memory/list": MemoryListParams => MemoryListResult;
        /// `memory/read`: one memory file's header and body.
        MemoryRead = "memory/read": MemoryReadParams => MemoryReadResult;
        /// `memory/write`: writes the brief, knowledge, or an entry, as the user or an
        /// orchestrator.
        MemoryWrite = "memory/write": MemoryWriteParams => MemoryWriteResult;
        /// `memory/delete`: deletes a memory file.
        MemoryDelete = "memory/delete": MemoryDeleteParams => MemoryDeleteResult;
        /// `memory/propose`: a thread proposes an entry, for its orchestrator or the user.
        MemoryPropose = "memory/propose": MemoryProposeParams => MemoryProposeResult;
        /// `memory/syncList`: every version plxd has recorded in You, for another of the user's
        /// plxds to pull (0082). Gated on the `youSync` capability, like `memory/syncRead`.
        MemorySyncList = "memory/syncList": MemorySyncListParams => MemorySyncListResult;
        /// `memory/syncRead`: the text that syncs of one You entry or knowledge file.
        MemorySyncRead = "memory/syncRead": MemorySyncReadParams => MemorySyncReadResult;
        /// `land/queue`: queues an orchestrator's finished child to land on its integration branch,
        /// as the orchestrator's `land` tool does (PLX-410, 0045). Gated on the `landing`
        /// capability, like every `land/*` method.
        LandQueue = "land/queue": LandQueueParams => LandResult;
        /// `land/approve`: lands a child waiting for the user's approval, in its turn.
        LandApprove = "land/approve": LandApproveParams => LandResult;
        /// `land/sendBack`: sends a child waiting for approval the user's message instead.
        LandSendBack = "land/sendBack": LandSendBackParams => LandResult;
        /// `land/list`: an orchestrator's children in its landing queue, and those that landed
        /// (PLX-1956). Gated on the `landList` capability.
        LandList = "land/list": LandListParams => LandListResult;
        /// `agent/wait`: waits until any or all of up to 50 runs are idle, or for at most 60 s,
        /// without polling (PLX-451). Gated on the `agentWait` capability.
        AgentWait = "agent/wait": AgentWaitParams => AgentWaitResult;
        /// `orchestrator/fromThreads`: makes an orchestrator from threads on one repo entry, each
        /// with its own worktree, starts its orchestrator, and makes each thread its child (0042).
        /// Idempotent on its client-generated ids. Gated on the `orchestratorFromThreads`
        /// capability.
        OrchestratorFromThreads = "orchestrator/fromThreads": OrchestratorFromThreadsParams => OrchestratorFromThreadsResult;
        /// `cursor/signIn`: starts a Cursor account login in the browser and answers with its
        /// URL (0053). The app opens it. `providers/list` reports the instance signed in once
        /// the browser login finishes. Gated on the `providers` capability, like
        /// `cursor/signInCancel` and `cursor/signOut`.
        CursorSignIn = "cursor/signIn": CursorSignInParams => CursorSignInResult;
        /// `cursor/signInCancel`: stops a Cursor login that is still waiting on the browser.
        CursorSignInCancel = "cursor/signInCancel": CursorSignInCancelParams => CursorSignInCancelResult;
        /// `cursor/signOut`: forgets the Cursor SDK login stored for the instance.
        CursorSignOut = "cursor/signOut": CursorSignOutParams => CursorSignOutResult;
        /// `cursor/install`: starts installing the Cursor SDK the sidecar pins into plxd's data
        /// folder with npm, and answers at once (0053). `providers/list` reports Cursor
        /// `installing` until it's done, then installed, or why it failed in its `note`.
        CursorInstall = "cursor/install": CursorInstallParams => CursorInstallResult;
        /// `terminal/open`: starts a terminal, or attaches to the running one with its thread and
        /// id, resized, and streams what it prints to this connection as `terminal/output`,
        /// starting with its kept output, then `terminal/exit`, until `terminal/detach` (PLX-637). Gated on the
        /// `terminals` capability, like every `terminal/*` method.
        TerminalOpen = "terminal/open": TerminalOpenParams => TerminalResult;
        /// `terminal/close`: ends a terminal, killing what runs in it. Closing one that isn't
        /// running changes nothing.
        TerminalClose = "terminal/close": TerminalKey => TerminalResult;
        /// `terminal/list`: the running terminals, or one thread's.
        TerminalList = "terminal/list": TerminalListParams => TerminalListResult;
        /// `port/list`: the servers now listening on this host's loopback from a thread's folder,
        /// found by looking once per call (PLX-1993, 0117). Gated on the `localhostSites`
        /// capability, like every `port/*` method. Fails with `localhostSitesLimit` as `port/open`
        /// does.
        PortList = "port/list": PortListParams => PortListResult;
        /// `port/open`: connects to one of this host's own loopback ports and carries the bytes
        /// over this connection as `port/data`, for as long as it stays open. Fails with
        /// `localhostSitesOff` while the host's setting is off, `localhostSitesLimit` once sites
        /// used their share of the day's relay traffic, `localhostSitesFull` while the client has
        /// 256 streams open, `portClosed` when nothing answers there, and `invalidParams` for a
        /// port below 1024 or one of plxd's own.
        PortOpen = "port/open": PortOpenParams => PortOpenResult;
        /// `schedule/list`: every scheduled task on the host (0063). Gated on the `schedules`
        /// capability, like every `schedule/*` method.
        ScheduleList = "schedule/list": ScheduleListParams => ScheduleListResult;
        /// `schedule/save`: creates a scheduled task, or with `id` replaces one, and returns it.
        /// Fails with `invalidParams` for a bad trigger or an unknown id.
        ScheduleSave = "schedule/save": ScheduleSaveParams => ScheduledTask;
        /// `schedule/delete`: deletes a scheduled task. An unknown id changes nothing.
        ScheduleDelete = "schedule/delete": ScheduleIdParams => ScheduleDeleteResult;
        /// `schedule/run`: fires a scheduled task now, paused or not, and returns it.
        ScheduleRun = "schedule/run": ScheduleIdParams => ScheduledTask;
        /// `pr/watch`: links a GitHub pull request URL to a run if it isn't, and watches it for
        /// the run (0063). Fails with `invalidParams` for a pull request that isn't open. Gated
        /// on the `prWatch` capability, like `pr/unwatch`, `pr/watches`, and `pr/status`.
        PrWatch = "pr/watch": PrViewParams => PrWatchResult;
        /// `pr/unwatch`: stops watching a pull request for a run. It stays linked.
        PrUnwatch = "pr/unwatch": PrViewParams => PrWatchResult;
        /// `pr/watches`: the run's watched pull requests.
        PrWatches = "pr/watches": PrWatchesParams => PrWatchesResult;
        /// `pr/status` (PLX-837): reads a GitHub pull request once and says whether it is ready
        /// to merge, and whether the run watches it. It needn't be linked.
        PrStatus = "pr/status": PrViewParams => PrStatusResult;
        /// `pr/failureLog` (PLX-1019): the error lines of each failed check's log on a GitHub
        /// pull request's head, each log read from GitHub once per head and job. Gated on
        /// `prWatch`.
        PrFailureLog = "pr/failureLog": PrFailureLogParams => PrFailureLogResult;
        /// `pr/uploadMedia` (PLX-1020): commits images and videos to the pull request's
        /// repository's `pr-media` branch, one upload at a time per host, and returns links pinned
        /// to the commit. Bytes uploaded to the repository before reuse their link.
        PrUploadMedia = "pr/uploadMedia": crate::PrUploadMediaParams => crate::PrUploadMediaResult;
        /// `pr/sharedDiff` (PLX-1021): a GitHub pull request's unified diff, as `pr/diff` reads
        /// it, read once per head and shared by every run that asks. It needn't be linked. Gated
        /// on `prWatch`.
        PrSharedDiff = "pr/sharedDiff": PrViewParams => PrDiffResult;
        /// `pr/write` (PLX-1022): comments on, reviews, edits, or replies to a review thread of a
        /// GitHub pull request through plxd's one paced write queue per host. Fails with
        /// `prFailed` when GitHub refuses or rate limits it or the queue stays busy, and with
        /// `ghUnavailable` without a signed-in `gh`. Gated on `prWatch`.
        PrWrite = "pr/write": PrWriteParams => PrWriteResult;
        /// `pr/guide` (PLX-1188, 0095): a GitHub pull request's guide, as plxd last wrote it, and
        /// whether one for the given head is being written. With none for that head, none being
        /// written, and no failed try, it starts writing one in the background; `regenerate`
        /// starts one regardless. Never reads GitHub itself, so the app polls it while one is
        /// written. Gated on `prGuide`.
        PrGuide = "pr/guide": PrGuideParams => PrGuideResult;
        /// `voice/clean` (PLX-1232): dictated text tidied by the user's small model. An older plxd
        /// answers it as an unknown method, and the app inserts the raw transcript on any error.
        VoiceClean = "voice/clean": VoiceCleanParams => VoiceCleanResult;
        /// `pr/mergeWhenReady` (PLX-1022): watches a pull request for a run, as `pr/watch` does,
        /// and has plxd merge it, pinned to the head it judged, once it is ready, then wake the
        /// run with the result. Unwatching cancels the merge. Gated on `prWatch`.
        PrMergeWhenReady = "pr/mergeWhenReady": PrMergeWhenReadyParams => PrWatchResult;
        /// `repo/scripts`: a repo entry's setup and settle scripts, and those its `parallax.json`
        /// declares (PLX-650). Fails with `repoNotFound` for an unknown entry. Gated on the
        /// `setupScripts` capability, like `repo/saveScripts`.
        RepoScripts = "repo/scripts": RepoScriptsParams => RepoScriptsResult;
        /// `repo/saveScripts`: replaces a repo entry's scripts.
        RepoSaveScripts = "repo/saveScripts": RepoSaveScriptsParams => RepoScriptsResult;
        /// `task/delegate`: starts a thread in another thread's worktree, as a task it delegated
        /// or a top-level thread beside it (0063, PLX-648). Idempotent on `runId`. Gated on the
        /// `delegation` capability, like `task/status` and `thread/mergeBack`.
        TaskDelegate = "task/delegate": TaskDelegateParams => ThreadStartResult;
        /// `task/status`: a delegated task, after acknowledging its result or changing its wake.
        TaskStatus = "task/status": TaskStatusParams => DelegatedTask;
        /// `thread/mergeBack`: a fork's or child's new context goes with the next message of the
        /// thread it came from.
        ThreadMergeBack = "thread/mergeBack": ThreadMergeBackParams => ThreadMergeBackResult;
        /// `secret/request`: asks the user for a secret through the app, or keeps waiting on a
        /// request already made, and answers how it stands (`request_secret`, 0063). Refused
        /// with `keychainUnavailable` on a host with no keystore. Gated on the `secrets`
        /// capability, like `secret/answer`.
        SecretRequest = "secret/request": SecretRequestParams => SecretRequestResult;
        /// `secret/answer`: the user's answer to a secret request, or the agent giving up on it.
        SecretAnswer = "secret/answer": SecretAnswerParams => SecretAnswerResult;
        /// `secret/list`: the secrets saved for every thread, without their values (0106). Gated
        /// on the `savedSecrets` capability, like every method below through `secret/use`.
        SecretList = "secret/list": SecretListParams => SecretListResult;
        /// `secret/save`: saves a secret, replacing one with its name. Refused with
        /// `keychainUnavailable` on a host with no keystore.
        SecretSave = "secret/save": SecretSaveParams => SecretSavedResult;
        /// `secret/delete`: deletes a saved secret and its value.
        SecretDelete = "secret/delete": SecretDeleteParams => SecretSavedResult;
        /// `secret/use`: writes a saved secret to a private file for a run's commands
        /// (`use_secret`).
        SecretUse = "secret/use": SecretUseParams => SecretUseResult;
        /// `issue/connections`: the issue trackers plxd reads on this computer (0107, PLX-1594).
        /// Gated on the `issues` capability, like every method below through `issue/comment`.
        IssueConnections = "issue/connections": IssueConnectionsParams => IssueConnectionsResult;
        /// `issue/connect`: saves a Linear or Jira account once the tracker accepts its token.
        /// Refused with `keychainUnavailable` on a host with no keystore.
        IssueConnect = "issue/connect": IssueConnectParams => IssueConnectResult;
        /// `issue/disconnect`: removes a saved account and its token.
        IssueDisconnect = "issue/disconnect": IssueDisconnectParams => IssueDisconnectResult;
        /// `issue/list`: the open issues assigned to you, on one connection or all of them.
        IssueList = "issue/list": IssueListParams => IssueListResult;
        /// `issue/get`: an issue's body, comments, and the states it can move to.
        IssueGet = "issue/get": IssueGetParams => IssueDetail;
        /// `issue/containers`: the repositories, teams, or projects an issue can be filed in.
        IssueContainers = "issue/containers": IssueContainersParams => IssueContainersResult;
        /// `issue/create`: files an issue, assigned to you.
        IssueCreate = "issue/create": IssueCreateParams => Issue;
        /// `issue/setState`: moves an issue to another state.
        IssueSetState = "issue/setState": IssueSetStateParams => Issue;
        /// `issue/comment`: comments on an issue.
        IssueAddComment = "issue/comment": IssueCommentParams => IssueComment;
        /// `orchestration/dispatch`: runs one command on a thread (0059, PLX-644), idempotent on
        /// its `commandId`. Gated on the `orchestration` capability, like every
        /// `orchestration/*` method.
        OrchestrationDispatch = "orchestration/dispatch": OrchestrationCommand => DispatchResult;
        /// `orchestration/subscribeShell`: the host's shell at a `seq`, then its shell events as
        /// `events/event` notifications, or with `afterSeq` the events after it when few enough
        /// are left to replay.
        OrchestrationSubscribeShell = "orchestration/subscribeShell": SubscribeShellParams => SubscribeShellResult;
        /// `orchestration/subscribeThread`: one thread at a `seq`, then its events, or with
        /// `afterSeq` the events after it when few enough are left to replay.
        OrchestrationSubscribeThread = "orchestration/subscribeThread": SubscribeThreadParams => SubscribeThreadResult;
        /// `orchestration/threadHistory`: a page of a thread's events before a `seq`.
        OrchestrationThreadHistory = "orchestration/threadHistory": ThreadHistoryParams => ThreadHistoryResult;
        /// `orchestration/callDetails`: what an `outline` history page left out of a tool call.
        OrchestrationCallDetails = "orchestration/callDetails": CallDetailsParams => CallDetailsResult;
        /// `orchestration/threadPrompts`: every message the user sent a thread, loaded or not.
        OrchestrationThreadPrompts = "orchestration/threadPrompts": ThreadPromptsParams => ThreadPromptsResult;
        /// `orchestration/threadRuns`: a thread's runs, each with its checkpoint (0062). Gated on
        /// the `checkpoints` capability, like `orchestration/getTurnDiff`,
        /// `orchestration/getFullThreadDiff`, and `checkpoint.rollback`.
        OrchestrationThreadRuns = "orchestration/threadRuns": ThreadRunsParams => ThreadRunsResult;
        /// `orchestration/getTurnDiff`: the diff between two of a thread's checkpoints. Fails
        /// with `invalidParams` for a range whose `to` checkpoint isn't `ready`, or `from` after
        /// `to`.
        OrchestrationGetTurnDiff = "orchestration/getTurnDiff": TurnDiffParams => TurnDiffResult;
        /// `orchestration/getFullThreadDiff`: the diff from a thread's start to a checkpoint.
        OrchestrationGetFullThreadDiff = "orchestration/getFullThreadDiff": FullThreadDiffParams => TurnDiffResult;
        /// `git/reviewCommits`: a thread's commits since its base, for the Changes view. Gated on
        /// the `reviewScopes` capability, like `git/reviewDiff`.
        GitReviewCommits = "git/reviewCommits": ReviewCommitsParams => ReviewCommitsResult;
        /// `git/reviewDiff`: a thread's branch against its base, its uncommitted changes, or one
        /// commit, as a diff. Fails with `invalidParams` when the thread has no folder of its own,
        /// no base for the branch, or no such commit.
        GitReviewDiff = "git/reviewDiff": ReviewDiffParams => TurnDiffResult;
        /// `bundle/prepare`: bundles a run's branch, pinned to its tip, for the home plxd to read
        /// (0057). Gated on the `peerGit` capability, like every `bundle/*` method and
        /// `git/startMerge`. Fails with `bundleTooLarge` over 64 MiB.
        BundlePrepare = "bundle/prepare": BundlePrepareParams => BundlePrepareResult;
        /// `bundle/read`: a chunk of a bundle `bundle/prepare` made.
        BundleRead = "bundle/read": BundleReadParams => BundleReadResult;
        /// `bundle/drop`: removes a bundle file.
        BundleDrop = "bundle/drop": BundleDropParams => BundleOkResult;
        /// `bundle/begin`: opens a bundle file for the home plxd to write into a run's repository.
        /// Fails with `bundleTooLarge` over 64 MiB.
        BundleBegin = "bundle/begin": BundleBeginParams => BundleBeginResult;
        /// `bundle/write`: appends a chunk to a bundle `bundle/begin` opened.
        BundleWrite = "bundle/write": BundleWriteParams => BundleOkResult;
        /// `bundle/apply`: checks a written bundle and fetches it into `refs/parallax-sync/<run
        /// id>`. Fails with `bundleMissingCommits` when the repository lacks a commit it needs,
        /// and `bundleFailed` when its hash, its tip, or `git bundle verify` fails.
        BundleApply = "bundle/apply": BundleApplyParams => BundleOkResult;
        /// `git/startMerge`: starts a conflict merge in a run's worktree. Fails with `runBusy`
        /// while the run is starting or running.
        GitStartMerge = "git/startMerge": GitStartMergeParams => BundleOkResult;
    }
    notifications {
        /// `$/cancelRequest`: cancels a request, which still gets exactly one response. Either
        /// side may send it.
        CancelRequest = "$/cancelRequest": CancelRequestParams;
        /// `events/event`: one event for a subscription. plxd sends it.
        EventsEvent = "events/event": EventsEventParams;
        /// `guest/event`: one transcript entry for a guest's `guest/subscribe` (0108). plxd sends it.
        GuestEvent = "guest/event": GuestEventParams;
        /// `events/resync`: plxd ended a subscription that fell behind, and the connection
        /// stays open. plxd sends it only to a client that declared `resyncNotice` (PLX-455).
        EventsResync = "events/resync": EventsResyncParams;
        /// `host/updating`: plxd is about to restart for an update, so a client can say so rather
        /// than report an outage. plxd sends it once on every connection, after `initialize` is
        /// answered. A client that doesn't know it ignores it (PLX-1418).
        HostUpdating = "host/updating": HostUpdatingParams;
        /// `terminal/write`: input for a terminal, in the order sent. The client sends it.
        TerminalWrite = "terminal/write": TerminalWriteParams;
        /// `terminal/resize`: a terminal's new size. The client sends it.
        TerminalResize = "terminal/resize": TerminalResizeParams;
        /// `terminal/detach`: stops a terminal's stream to this connection, and leaves it running
        /// with its kept output (PLX-664). The client sends it once nothing shows the terminal. A
        /// terminal running a `command` ignores it, and still ends with its connection.
        TerminalDetach = "terminal/detach": TerminalKey;
        /// `terminal/output`: what a terminal printed. plxd sends it to each connection that
        /// opened the terminal and hasn't detached it.
        TerminalOutput = "terminal/output": TerminalOutputParams;
        /// `terminal/exit`: a terminal's program exited, and the terminal closed.
        TerminalExit = "terminal/exit": TerminalExitParams;
        /// `device/send`: a message on a device stream, in the order sent. The client sends it.
        DeviceSend = "device/send": DeviceDataParams;
        /// `device/close`: closes a device stream. The client sends it.
        DeviceClose = "device/close": DeviceCloseParams;
        /// `device/data`: a message on a device stream. plxd sends it.
        DeviceData = "device/data": DeviceDataParams;
        /// `device/end`: a device stream ended other than by `device/close`. plxd sends it.
        DeviceEnd = "device/end": DeviceEndParams;
        /// `port/data`: bytes on a `port/open` stream, in order. Either side sends it, up to
        /// [`PORT_WINDOW`](crate::PORT_WINDOW) bytes ahead of the other's `port/ack`. plxd closes
        /// a stream whose client sends more.
        PortData = "port/data": PortDataParams;
        /// `port/ack`: that many more of a stream's bytes were passed on. Either side sends it.
        PortAck = "port/ack": PortAckParams;
        /// `port/end`: the sender has no more bytes for a stream, and still takes the other
        /// side's. Either side sends it.
        PortEnd = "port/end": PortEndParams;
        /// `port/close`: a stream is over, both ways. Either side sends it.
        PortClose = "port/close": PortCloseParams;
    }
}
