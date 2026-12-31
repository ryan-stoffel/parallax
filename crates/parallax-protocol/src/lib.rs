//! The protocol between the client and `plxd`, from decision record 0007.
//!
//! This crate is the single source of truth for it. The desktop app's TypeScript types are generated
//! from the types here (see [`typescript`]).
//!
//! - [`framing`]: newline-delimited JSON, one compact message per line, at most
//!   [`framing::MAX_FRAME_BYTES`] per line.
//! - [`jsonrpc`]: the JSON-RPC 2.0 envelope, and the error codes that malformed traffic gets.
//! - [`methods`]: the method table, which names every method with its params and result types.
//! - The crate root: the M1 messages, events, and Parallax errors.
//!
//! # Changing the protocol
//!
//! Changes must be additive: new methods, notifications, event kinds, optional fields, and enum
//! values keep [`PROTOCOL_VERSION`]. Receivers ignore anything unknown, and every enum that Rust
//! receives has a fallback variant for values it does not know. The one exception is 0093's
//! rename of a Project and its coordinator to an orchestrator, which keeps the old names for one
//! release ([`legacy`]); the old messages moved to `samples/v1/legacy/`, which only decode.
//!
//! The committed samples in `samples/v<N>/`, one directory per protocol version, enforce this in
//! `cargo test`. Each file is one scenario: a JSON array of the messages on the wire, in order.
//!
//! - Samples are append-only. Never edit or delete one; add a new file instead.
//! - Every message must decode into its typed form and encode back to exactly the same JSON. So
//!   renaming, removing, or retyping a field fails a test, and a field added later has to be
//!   optional and left out when absent, which is what an older peer sends anyway.
//! - Files in `lenient/` hold messages from a newer peer, with fields, methods, and values this
//!   version does not know. They only have to decode.
//! - Together, the exact samples must use every method, error code, error kind, event kind, and
//!   store state, so a new one needs a sample.

#![warn(missing_docs)]

mod account;
mod agent;
mod approval;
mod board;
mod bundle;
mod cli_account;
mod composer;
mod computer;
mod connect;
mod context;
mod defaults;
mod delegation;
mod device;
mod error;
mod events;
pub mod framing;
mod git;
mod guest;
mod handshake;
mod host;
mod hub;
mod id;
mod import;
mod inbox;
mod issues;
pub mod jsonrpc;
mod land;
pub mod legacy;
mod memory;
pub mod methods;
mod orchestration;
mod orchestrator;
mod peer;
mod port;
mod pr_media;
mod preview;
mod provider;
mod pull_request;
mod question;
mod queue;
mod remote;
mod remote_control;
mod review;
mod saved_secrets;
mod schedule;
mod scripts;
mod terminal;
mod thread;
mod thread_group;
pub mod typescript;
mod usage;

#[cfg(test)]
mod samples;
mod voice;

pub use account::{
    AccountId, AccountsKeysAddParams, AccountsKeysAddResult, AccountsKeysListParams,
    AccountsKeysListResult, AccountsKeysRemoveParams, AccountsKeysRemoveResult, KeyAccount,
    Provider, RawKey,
};
pub use agent::{
    AgentAttachParams, AgentAttachResult, AgentAutoResumeParams, AgentBackgroundKind,
    AgentBackgroundTask, AgentCancelParams, AgentEffort, AgentEventsParams, AgentEventsResult,
    AgentFailureKind, AgentImageParams, AgentListParams, AgentListResult, AgentOutcome,
    AgentOutputItem, AgentPermission, AgentPolicy, AgentRequestUsage, AgentResumeNowParams,
    AgentRun, AgentRunResult, AgentRunState, AgentSendParams, AgentSetPermissionParams,
    AgentStartParams, AgentStatus, AgentStopTaskParams, AgentStopTaskResult, AgentSubagentStatus,
    AgentTodoItem, AgentTodoStatus, AgentToolStatus, AgentWaitParams, AgentWaitResult,
    AgentWaitUntil, DiffSummary, ImageId, ImageMediaType, LoggedEvent, ModelRef,
    OrchestratorSessionEnd, OrchestratorThreadId, PromptImage, RunId, SecretDelivery, SecretInput,
    SecretStatus, TurnId,
};
pub use approval::{
    AgentApprovalAnswer, AgentApprovalBy, AgentApprovalDecision, AgentApproveParams,
    AgentApproveResult, ApprovalId,
};
pub use board::{
    BoardAddParams, BoardItem, BoardItemResult, BoardLinks, BoardListParams, BoardListResult,
    BoardRemoveParams, BoardRemoveResult, BoardSection, BoardStatus, BoardUpdateParams,
};
pub use bundle::{
    BundleApplyParams, BundleBeginParams, BundleBeginResult, BundleDropParams, BundleFile,
    BundleId, BundleOkResult, BundlePrepareParams, BundlePrepareResult, BundleReadParams,
    BundleReadResult, BundleWriteParams, GitStartMergeParams,
};
pub use cli_account::{
    AccountsListParams, AccountsListResult, AccountsRefreshParams, AccountsRefreshResult, AuthKind,
    CliKind, DetectedCli, GithubInstallParams, GithubSignIn, GithubSignInCancelParams,
    GithubSignInCancelResult, GithubSignInParams, GithubStatus, GithubStatusParams,
};
pub use composer::{
    AgentCommand, AgentCommandsParams, AgentCommandsResult, GrepMatch, RepoFilesParams,
    RepoFilesResult, RepoGrepParams, RepoGrepResult,
};
pub use computer::{
    ComputerAnswer, ComputerAskParams, ComputerAskResult, ComputerForgetParams, ComputerStatus,
    ComputerStatusParams,
};
pub use connect::{
    CONNECT_PORT, ConnectDevicesParams, ConnectDevicesResult, DEVICE_ICONS, MAX_DEVICE_NAME_CHARS,
    TailnetDevice, TailscaleState,
};
pub use context::{
    ContextFile, ContextListParams, ContextListResult, ContextReadBytesParams,
    ContextReadBytesResult, ContextReadParams, ContextReadResult, ContextSaveArtifactParams,
    ContextWriteId, ContextWriteParams, ContextWriteResult,
};
pub use defaults::{
    AccountChoice, AccountsDefaultsGetParams, AccountsDefaultsGetResult, AccountsDefaultsSetParams,
    Role,
};
pub use delegation::{
    CompletionWake, DelegatedTask, SecretAnswerParams, SecretAnswerResult, SecretChoice,
    SecretRequestParams, SecretRequestResult, TaskDelegateParams, TaskDelivery, TaskStatusParams,
    ThreadMergeBackParams, ThreadMergeBackResult,
};
pub use device::{
    DeviceChrome, DeviceChromeLayer, DeviceChromeResult, DeviceCloseParams, DeviceCreateParams,
    DeviceDataParams, DeviceEndParams, DeviceHubState, DeviceInfo, DeviceOkResult, DevicePlatform,
    DevicePlatformState, DeviceRect, DeviceResult, DeviceScreenshotResult, DeviceSetupParams,
    DeviceStateParams, DeviceStateResult, DeviceStreamKind, DeviceStreamParams, DeviceStreamResult,
    DeviceTarget,
};
pub use error::{ErrorData, ErrorKind, IncompatibleProtocolDetail};
pub use events::{
    Compacted, EventsEventParams, EventsResyncParams, EventsSubscribeParams, EventsSubscribeResult,
    EventsUnsubscribeParams, EventsUnsubscribeResult, LogId, ParallaxEvent, SubscriptionId,
};
pub use git::{
    AgentCommitParams, AgentGitStatusParams, AgentPushParams, GitStatus, RepoGitStatusParams,
};
pub use guest::{
    GuestAttachParams, GuestAttachResult, GuestCreateParams, GuestCreateResult, GuestEntry,
    GuestEventParams, GuestFile, GuestHistoryParams, GuestHistoryResult, GuestItem, GuestLink,
    GuestListParams, GuestListResult, GuestReadFileParams, GuestReadFileResult, GuestRevokeParams,
    GuestSnapshot, GuestSubscribeParams, GuestSubscribeResult, GuestSuggestParams,
    GuestSuggestResult, GuestSuggestion, GuestSuggestionParams, GuestSuggestionState,
    GuestSuggestionsParams, GuestSuggestionsResult, GuestThread,
};
pub use handshake::{
    Capabilities, ClientInfo, InitializeParams, InitializeProtocol, InitializeResult, ProtocolRange,
};
pub use host::{
    HostAnnounceUpdateParams, HostAnnounceUpdateResult, HostFolder, HostFoldersParams,
    HostFoldersResult, HostHealthParams, HostHealthResult, HostLoad, HostQueues,
    HostReadUploadParams, HostReadUploadResult, HostSettings, HostSettingsGetParams,
    HostSettingsSetParams, HostUpdateParams, HostUpdateRestart, HostUpdateResult,
    HostUpdatingParams, HostUploadParams, HostUploadResult, HostVersionParams, HostVersionResult,
    QueueStats, StoreState, UploadId, WorktreeKeep,
};
pub use hub::{
    Hub, HubAccount, HubAccountRemoveParams, HubAccountSetEnabledParams, HubService, HubSignIn,
    HubSignInCallbackParams, HubSignInParams, HubSignInState, HubSignInStateParams,
    HubSignInStatus, HubsListParams, HubsListResult, HubsRemoveParams, HubsSaveParams,
};
pub use id::InvalidId;
pub use import::{
    ChatMessage, ChatRef, ChatRole, ImportSource, ImportableSession, MAX_CHAT_MESSAGES,
    ThreadImportChatParams, ThreadImportParams, ThreadImportableParams, ThreadImportableResult,
    ThreadImportedChatsParams, ThreadImportedChatsResult,
};
pub use inbox::{
    InboxItem, InboxItemId, InboxKind, InboxListParams, InboxListResult, InboxSeenParams,
    InboxSeenResult,
};
pub use issues::{
    Issue, IssueComment, IssueCommentParams, IssueConnectParams, IssueConnectResult,
    IssueConnection, IssueConnectionError, IssueConnectionsParams, IssueConnectionsResult,
    IssueContainer, IssueContainersParams, IssueContainersResult, IssueCreateParams, IssueDetail,
    IssueDisconnectParams, IssueDisconnectResult, IssueGetParams, IssueListParams, IssueListResult,
    IssueProvider, IssueSetStateParams, IssueState, IssueStateCategory,
};
pub use land::{
    LandApproveParams, LandListParams, LandListResult, LandQueueParams, LandResult,
    LandSendBackParams, Landing, LandingStatus,
};
pub use memory::{
    MemoryDeleteParams, MemoryDeleteResult, MemoryFile, MemoryKind, MemoryListParams,
    MemoryListResult, MemoryMachine, MemoryProposalTo, MemoryProposeParams, MemoryProposeResult,
    MemoryReadParams, MemoryReadResult, MemoryScope, MemoryScopeKind, MemorySyncEntry,
    MemorySyncListParams, MemorySyncListResult, MemorySyncReadParams, MemorySyncReadResult,
    MemoryWriteParams, MemoryWriteResult,
};
pub use orchestration::{
    CallDetailsParams, CallDetailsResult, CheckpointFile, CheckpointStatus, DispatchMode,
    DispatchResult, FullThreadDiffParams, MAX_REPLAY_BYTES, MAX_REPLAY_EVENTS,
    OrchestrationCommand, ReviewCommit, ReviewCommitsParams, ReviewCommitsResult, ReviewDiffParams,
    ReviewScope, RunWaiting, ShellSnapshot, SubscribeShellParams, SubscribeShellResult,
    SubscribeThreadParams, SubscribeThreadResult, ThreadHistoryParams, ThreadHistoryResult,
    ThreadPrompt, ThreadPromptsParams, ThreadPromptsResult, ThreadRun, ThreadRunStatus,
    ThreadRunsParams, ThreadRunsResult, ThreadSnapshot, TurnCheckpoint, TurnDiffParams,
    TurnDiffResult,
};
pub use orchestrator::{
    ChosenIcon, Orchestrator, OrchestratorAutonomy, OrchestratorCreateParams,
    OrchestratorCreateResult, OrchestratorDeleteParams, OrchestratorDeleteResult,
    OrchestratorFreshParams, OrchestratorFromThreadsParams, OrchestratorFromThreadsResult,
    OrchestratorListParams, OrchestratorListResult, OrchestratorPermission,
    OrchestratorStartParams, OrchestratorUpdateParams, OrchestratorUpdateResult, ScopeId,
};
pub use peer::{
    LinkedComputer, PeerCallParams, PeerCallResult, PeerComputersParams, PeerComputersResult,
    PeerStartParams, PeerStartResult, PeerTaskParams, PeerTaskResult, PeerWorkspace, RemoteTask,
    RemoteThreadRef,
};
pub use port::{
    ListeningPort, PORT_WINDOW, PortAckParams, PortCloseParams, PortDataParams, PortEndParams,
    PortListParams, PortListResult, PortOpenParams, PortOpenResult,
};
pub use pr_media::{PrMediaFile, PrMediaUploaded, PrUploadMediaParams, PrUploadMediaResult};
pub use preview::{
    PreviewCallParams, PreviewCallResult, PreviewFrameParams, PreviewFrameResult, PreviewInput,
    PreviewInputParams, PreviewInputResult, PreviewListParams, PreviewListResult, PreviewMouse,
    PreviewTab,
};
pub use provider::{
    CursorInstallParams, CursorInstallResult, CursorSignInCancelParams, CursorSignInCancelResult,
    CursorSignInParams, CursorSignInResult, CursorSignOutParams, CursorSignOutResult,
    ProviderEnvVar, ProviderInfo, ProviderInstance, ProviderKind, ProviderModel, ProviderUpdate,
    ProvidersListParams, ProvidersListResult, ProvidersRemoveParams, ProvidersSaveParams,
    ProvidersUpdatesParams, ProvidersUpdatesResult, ProvidersUpgradeParams, ProvidersUpgradeResult,
};
pub use pull_request::{
    PrActParams, PrAction, PrCheck, PrCheckState, PrComment, PrCommentKind, PrCommit, PrDiffParams,
    PrDiffResult, PrDiffSide, PrFile, PrFileViewed, PrGuide, PrGuideHunk, PrGuideParams,
    PrGuideResult, PrGuideStep, PrLabel, PrMergeMethod, PrMergeState, PrMergeWhenReadyParams,
    PrReview, PrReviewDecision, PrReviewEvent, PrReviewState, PrReviewThread, PrState,
    PrThreadComment, PrViewParams, PrWrite, PrWriteParams, PrWriteResult, PullRequest,
};
pub use question::{
    Question, QuestionAnswerParams, QuestionAskParams, QuestionEscalateParams, QuestionId,
    QuestionListParams, QuestionListResult, QuestionResult, QuestionStatus,
};
pub use queue::{
    AgentDelivery, QueueCancelParams, QueueEditParams, QueueListParams, QueueReorderParams,
    QueueResult, QueueSteerParams, QueuedMessage,
};
pub use remote::{
    AccessApproveParams, AccessForgetHostParams, AccessGetParams, AccessMergeParams,
    AccessRemoveParams, AccessRequest, AccessRequestParams, AccessSetReadOnlyParams,
    AccessSetupCodeParams, AccessSetupCodeResult, AccessSignOutParams, AccessState, AccountProof,
    JoinedClient, RelayCheckParams, RelayCheckPart, RelayCheckResult, RelayHost,
    RelayHostsChangedParams, RelayHostsChangedResult, RelayHostsParams, RelayHostsResult,
    RelayIdParams, RelayIdResult, RelayMoveParams, RelayMoveResult, RelayPushKeyParams,
    RelayPushKeyResult, RelayRegisterParams, RelayRemoveParams, RelaySignParams, RelaySignResult,
    RelayStatus, RelayUsage, RemotePairParams, RemotePairResult, RemoteRevokeParams, RemoteSession,
    RemoteSessionsParams, RemoteSessionsResult, SignedChallenge,
};
pub use remote_control::{
    RemoteControlOrigin, RemoteControlSession, RemoteControlState, ThreadRemoteControlOriginParams,
    ThreadRemoteControlOriginResult, ThreadRemoteControlParams, ThreadRemoteControlResult,
};
pub use review::{
    AcceptId, AgentAcceptParams, AgentAcceptResult, AgentDiffFile, AgentDiffParams,
    AgentDiffResult, AgentDiffStats, AgentEntry, AgentEntryKind, AgentFileCreateParams,
    AgentFileDeleteParams, AgentFileEditResult, AgentFileParams, AgentFileRenameParams,
    AgentFileResult, AgentFileSide, AgentFileStatus, AgentFileWriteParams, AgentFileWriteResult,
    AgentFilesParams, AgentFilesResult, AgentMerge, AgentMergeKind, AgentOpenPrParams,
    AgentOpenPrResult, AgentRequestChangesParams,
};
pub use saved_secrets::{
    SavedSecret, SecretDeleteParams, SecretListParams, SecretListResult, SecretSaveParams,
    SecretSavedResult, SecretUseParams, SecretUseResult,
};
pub use schedule::{
    PrFailureLog, PrFailureLogParams, PrFailureLogResult, PrStatusCheck, PrStatusFile,
    PrStatusResult, PrStatusThread, PrWatchResult, PrWatchesParams, PrWatchesResult, Schedule,
    ScheduleDeleteResult, ScheduleIdParams, ScheduleListParams, ScheduleListResult,
    ScheduleRunStatus, ScheduleSaveParams, ScheduleWebhook, ScheduledTask, SignatureEncoding,
    WebhookSignature,
};
pub use scripts::{
    RepoSaveScriptsParams, RepoScript, RepoScriptsParams, RepoScriptsResult, ScriptStatus,
    ScriptTrigger,
};
pub use terminal::{
    TerminalCommand, TerminalExitParams, TerminalKey, TerminalListParams, TerminalListResult,
    TerminalOpenParams, TerminalOutputParams, TerminalResizeParams, TerminalResult,
    TerminalWriteParams,
};
pub use thread::{
    ExportedThread, ForkedFrom, MAX_PROJECT_FILES, MAX_PROJECT_INSTRUCTIONS_BYTES,
    MAX_PROJECT_NAME_BYTES, MAX_THREAD_TITLE_BYTES, MAX_TITLE_INSTRUCTIONS_BYTES,
    ProjectCreateParams, ProjectCreateResult, ProjectDeleteParams, ProjectDeleteResult,
    ReceivedWork, Repo, RepoAddParams, RepoAddResult, RepoCloneParams, RepoCloneProgressParams,
    RepoCloneProgressResult, RepoFetchBaseParams, RepoFetchBaseResult, RepoHasCommitsParams,
    RepoHasCommitsResult, RepoId, RepoLogo, RepoLogoParams, RepoLogoResult, RepoMatchParams,
    RepoMatchResult, RepoRef, RepoRefsParams, RepoRefsResult, RepoRemoteParams, RepoRemoteResult,
    RepoUpdateParams, RepoUpdateResult, Thread, ThreadArchiveParams, ThreadArchiveResult,
    ThreadDeleteParams, ThreadDeleteResult, ThreadExportParams, ThreadFinishMoveParams,
    ThreadForkParams, ThreadInspectWorkParams, ThreadInspectWorkResult, ThreadListParams,
    ThreadListResult, ThreadNaming, ThreadPackWorkParams, ThreadPackWorkResult,
    ThreadReceiveParams, ThreadSearchParams, ThreadSearchResult, ThreadSetProjectParams,
    ThreadSetProjectResult, ThreadStartParams, ThreadStartResult, ThreadUndoMoveParams,
    ThreadUpdateParams, ThreadUpdateResult, WakeReason,
};
pub use thread_group::{
    MAX_THREAD_GROUP_NAME_BYTES, ThreadGroup, ThreadGroupCreateParams, ThreadGroupDeleteParams,
    ThreadGroupId, ThreadGroupUpdateParams, ThreadGroupsResult, ThreadSetGroupParams,
};
pub use usage::{
    AccountLimits, AccountRuns, AccountUsage, UsageDailyParams, UsageDailyResult, UsageDay,
    UsageGetParams, UsageGetResult, UsageHistoryParams, UsageHistoryResult, UsageHour,
    UsageLimitWindow, UsageLimitsParams, UsageLimitsResult, UsagePeriod, UsageProblem,
    UsageReportClaimParams, UsageReportClaimResult, UsageReportReleaseParams,
    UsageReportReleaseResult, UsageSessions, UsageSource,
};
pub use voice::{VoiceCleanParams, VoiceCleanResult};

/// The newest protocol version this crate speaks. Versions start at 1.
///
/// Additive changes keep it. Removals, renames, and type changes bump it, and the previous
/// version stays supported for at least one release.
pub const PROTOCOL_VERSION: u32 = 1;
