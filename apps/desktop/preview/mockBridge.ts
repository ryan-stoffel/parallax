// A `window.parallax` for the browser preview: every ParallaxBridge member, answering plxd methods
// from fixtures.ts held in memory. Writes that are cheap to fake change that state and emit the
// events plxd would, so a sent message or an answered question shows up as it does in the app.

import { issueHandlers } from "./issues";
import { pullRequestHandlers } from "./pullRequests";
import {
  iconFor,
  type AccessPrompt,
  type AccountMove,
  type ConnectionState,
  type ConnectState,
  type DeviceHost,
  type DeviceIcon,
  type HostResponse,
  type JoinedDevice,
  type LanHost,
  type ParallaxBridge,
  type Profile,
  type RendererMethod,
  type RpcError,
  type SubscribeParams,
  type SubscriptionMessage,
  type TerminalMessage,
  type UpdateState,
  type WatchMessage,
  type WatchParams,
  type LocalNetwork,
} from "../src/preload/bridge";
import {
  type AgentEntry,
  PROTOCOL_VERSION,
  type AgentBackgroundTask,
  type AgentOutputItem,
  type AgentRun,
  type Capabilities,
  type DeviceStateResult,
  type EventsEventParams,
  type GuestLink,
  type HostSettings,
  type ImportableSession,
  type JsonValue,
  type RelayHost,
  type RemoteSession,
  type RepoScript,
  type SavedSecret,
  type ScheduledTask,
  type LandingStatus,
  type LoggedEvent,
  type MemoryScope,
  type ModelRef,
  type ParallaxEvent,
  type ParallaxRequests,
  type ProviderInfo,
  type ShellSnapshot,
  type Repo,
  type TailnetDevice,
  type Thread,
  type ThreadRun,
  type ThreadGroup,
  type ThreadSnapshot,
} from "../src/protocol/generated/protocol";
import { stopText } from "../src/main/stopText";
import type { ConnectReason, ConnectStage } from "../src/protocol/attempt";
import { createFixtures, HOME, ids, PARALLAX_PATH, uploadSeeds, type RunEvent } from "./fixtures";

const LOCAL = "local";
const LOG_ID = "0199a6f0-0000-7000-8000-preview00log";

/** Worktree settings, as `host/settings` holds them. */
const worktrees = { clean: true, prefix: "parallax/" };
/** The worktree rules, as `host/settings` holds them, at what plxd starts with. */
const worktreeRules: Pick<
  HostSettings,
  | "deletedThreadWorktrees"
  | "inactiveWorktreeDays"
  | "archivedWorktreeDays"
  | "unchangedWorktrees"
  | "worktreeKeep"
> = {
  deletedThreadWorktrees: true,
  inactiveWorktreeDays: null,
  archivedWorktreeDays: null,
  unchangedWorktrees: false,
  worktreeKeep: "uncommittedChanges",
};

/** This Mac's simulators and emulators, as `device/state` says them. */
const devices: DeviceStateResult = {
  platforms: [
    { platform: "ios", canCreate: true },
    {
      platform: "android",
      unavailable: "The Android SDK isn't installed.",
    },
  ],
  hub: { installed: false, installing: false },
  devices: [
    { id: "ios-17", platform: "ios", name: "iPhone 17 Pro", version: "iOS 26.5", booted: true },
    { id: "ios-air", platform: "ios", name: "iPad Air", version: "iOS 26.5", booted: false },
  ],
  open: [],
};

/** What plxd's `capabilities_advertised` lists (daemon/src/methods/host.rs), with the same caps. */
/** The thread's folder in the preview, which saves change for as long as the page stays open. */
const mockFiles = new Map<string, string>([
  [
    "AGENTS.md",
    "# Parallax\n\n`plxd` and an Electron app.\n\n## Branches\n\n- **develop:** the default branch.\n- `feature/<ID>-<slug>`: new functionality.\n\n> Read `docs/PLAN.md` before planning any work.\n",
  ],
  [
    "Cargo.toml",
    '[workspace]\nmembers = ["crates/*", "daemon"]\nresolver = "2"\n\n[workspace.package]\nversion = "0.1.0"\nedition = "2024"\n',
  ],
  ["README.md", "# Parallax\n\nA host daemon and a desktop app for running agents.\n"],
  [
    "apps/desktop/electron-builder.yml",
    "appId: codes.parallax.app\npublish:\n  provider: github\n  releaseType: ${env.RELEASE_TYPE}\n  channel: ${env.CHANNEL}\n",
  ],
  [
    "apps/desktop/src/main/updater.ts",
    `import { app } from "electron";
import { autoUpdater } from "electron-updater";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Where electron-builder wrote the build's update metadata. */
export function feedPath(): string {
  return join(app.getPath("userData"), "app-update.yml");
}

/** The channel a build follows, from its own metadata. */
export const channelOf = (feed: string) =>
  /channel:\\s*(\\w+)/.exec(readFileSync(feed, "utf8"))?.[1] ?? "latest";

// A nightly build follows nightlies, and a stable build follows Latest (0028).
export function startUpdater() {
  const channel = channelOf(feedPath());
  autoUpdater.channel = channel;
  autoUpdater.allowPrerelease = channel === "nightly";
  autoUpdater.autoDownload = true;
  void autoUpdater.checkForUpdates();
}
`,
  ],
  [
    "apps/desktop/src/main/updater.test.ts",
    `import { expect, test } from "vitest";

import { channelOf } from "./updater";

test("a nightly build follows nightlies", () => {
  expect(channelOf("fixtures/nightly.yml")).toBe("nightly");
});
`,
  ],
  [
    "daemon/src/main.rs",
    `use std::process::ExitCode;

/// Runs \`plxd\`, the host daemon.
#[tokio::main]
async fn main() -> ExitCode {
    match plxd::run(std::env::args().skip(1).collect()).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("plxd: {error}");
            ExitCode::FAILURE
        }
    }
}
`,
  ],
  [
    "docs/decisions/0028-release-channels.md",
    "# Release channels\n\nA build's channel is in its own metadata, not a setting.\n",
  ],
]);
// So a preview session can change a file "on disk", as an agent would.
Object.assign(window, { previewFiles: mockFiles });
/** Not SHA-256, which is only for telling content apart here. */
const mockHash = (text: string) => {
  let hash = 7;
  for (let at = 0; at < text.length; at++) hash = (Math.imul(hash, 31) + text.charCodeAt(at)) | 0;
  return hash.toString(16);
};
const encodeUtf8 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

const capabilities: Capabilities = Object.fromEntries(
  [
    "accountHomes",
    "accounts",
    "agentClis",
    "agentReview",
    "agentWait",
    "worktreeCleanup",
    "worktreeRules",
    "devices",
    "branchPrefix",
    "agents",
    "approvals",
    "autoResume",
    "checkpoints",
    "checks",
    "checkout",
    "claudeRemoteControl",
    "claudeRemoteControlMove",
    "commandIds",
    "composerMenus",
    "computerUse",
    "contextAndFast",
    "orchestrator",
    "orchestratorEpochs",
    "eventFilters",
    "fileEdit",
    "fileWrite",
    "files",
    "git",
    "repoGitStatus",
    "repoGrep",
    "githubSetup",
    "githubStatus",
    "guestLinks",
    "guestMessages",
    "hostedClient",
    "localhostSites",
    "hostFolders",
    "inbox",
    "integrationBranch",
    "landing",
    "landList",
    "memory",
    "modelMentions",
    "openPr",
    "orchestration",
    "pins",
    "prActions",
    "prDiff",
    "issues",
    "prGuide",
    "prWatch",
    "orchestratorAutonomy",
    "orchestratorDelete",
    "orchestratorEdit",
    "orchestratorFromThreads",
    "orchestratorPermission",
    "orchestratorPlacement",
    "orchestratorTasks",
    "providerUpdates",
    "reviewScopes",
    "providers",
    "pullRequests",
    "queue",
    "questions",
    "repoClone",
    "repoRefs",
    "runOptions",
    "savedSecrets",
    "schedules",
    "sendAccount",
    "sendModel",
    "sendOptions",
    "setupScripts",
    "projectContext",
    "projectThreads",
    "projects",
    "threadAttention",
    "threadFork",
    "threadGroups",
    "threadImport",
    "threadImportRemote",
    "threadLineage",
    "threadNaming",
    "threadTitleInstructions",
    "threadTools",
    "threads",
  ].map((name) => [name, {}]),
);
capabilities["fileUploads"] = { maxBytes: 6 * 1024 * 1024 };
capabilities["iconImages"] = { maxBytes: 64 * 1024 };
capabilities["promptImages"] = {
  maxImages: 10,
  maxImageBytes: 5 * 1024 * 1024,
  maxTotalBytes: 6 * 1024 * 1024,
};
capabilities["threadContext"] = { maxThreads: 8, maxSummaryBytes: 32 * 1024 };

const connected: ConnectionState = {
  status: "connected",
  plxd: "0.0.0-preview",
  protocol: PROTOCOL_VERSION,
  capabilities,
};

// ---- State -------------------------------------------------------------------------------------

const db = createFixtures();
let seq = 0;
/** This computer's thread groups (0109): two to start, of threads by title. */
let threadGroups: ThreadGroup[] = [
  {
    id: "01a0f800-1a2b-7c3d-8e4f-5a6b7c8d9e01",
    name: "Release 2.0",
    titles: ["Tahoe icon variants", "Rate limit the attach endpoint", "Onboarding copy pass"],
  },
  {
    id: "01a0f800-1a2b-7c3d-8e4f-5a6b7c8d9e02",
    name: "Reading list",
    titles: ["Compare SSE vs WebSocket for plxd attach", "Benchmark the tokenizer"],
  },
].map(({ titles, ...group }) => ({
  ...group,
  threads: titles.flatMap((title) => db.threads.find((t) => t.title === title)?.id ?? []),
  createdAt: new Date().toISOString(),
}));
/** Keeps `groups` as the thread groups and reports them, as every group method does. */
function setThreadGroups(groups: ThreadGroup[]) {
  threadGroups = groups;
  emit({ kind: "threadGroups.changed", groups });
  return { groups };
}
/** The groups with `threads` taken out of every one. */
const ungrouped = (threads: string[]) =>
  threadGroups.map((g) => ({ ...g, threads: g.threads.filter((t) => !threads.includes(t)) }));
const logs = new Map<string, LoggedEvent[]>();
const runOf = (id: string) => db.runs.find((r) => r.id === id);
/** A run's scope, as its events carry it: its orchestrator, or its thread's repo entry. */
const scopeOf = (runId: string) => runOf(runId)?.project;

function number(runId: string, list: RunEvent[]) {
  const orchestrator = scopeOf(runId);
  logs.set(
    runId,
    list.map((e) => ({
      seq: ++seq,
      time: e.time,
      ...(orchestrator && { orchestrator }),
      event: e.event,
    })),
  );
}
// Oldest run first, so seqs rise with time across runs, roughly as plxd's log does.
for (const run of [...db.runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
  number(run.id, db.events[run.id] ?? []);

type Listener = {
  id: string;
  /** The host it subscribed on: a run's events go to its own host's listeners. */
  host: string;
  /** What it gets of an event, if anything, as plxd's cursor filters and cuts it. */
  view: (logged: LoggedEvent) => LoggedEvent | undefined;
  after: number;
  listener: (m: { type: "event"; event: EventsEventParams }) => void;
};
let subscriptions = 0;
const listeners = new Set<Listener>();

// What "Rework the updater" waits on (PLX-777): a Monitor on its CI, a subagent in the background
// (PLX-929), and plxd's watch of its pull request. Stop ends any, with the event plxd would send.
const background = new Map<string, AgentBackgroundTask[]>([
  [
    ids.updater,
    [
      { taskId: "monitor-1", kind: "monitor", description: "Watching CI on pull request #588" },
      {
        taskId: "agent-1",
        kind: "agent",
        description: "Review the updater channel change",
        callId: "toolu_updater_review",
      },
    ],
  ],
]);
const watching = new Map([[ids.updater, ["https://github.com/ryan-stoffel/parallax/pull/588"]]]);
// "Tahoe icon variants" has a message queued behind its turn, which its composer's tab lists.
const queued = new Map<string, ThreadRun[]>([
  [
    ids.tahoe,
    [
      {
        id: "queued-1",
        status: "queued",
        position: 0,
        text: "Then export a 16 px favicon from the same glyph.",
        images: 0,
        threads: [],
      },
    ],
  ],
]);

/** Logs and delivers an event, as plxd does: a run's to its scope, a host-level one to the host. */
function emit(event: ParallaxEvent, orchestrator?: string) {
  const logged: LoggedEvent = {
    seq: ++seq,
    time: new Date().toISOString(),
    ...(orchestrator && { project: orchestrator }),
    event,
  };
  if ("runId" in event && event.kind.startsWith("agent.")) {
    const list = logs.get(event.runId) ?? [];
    list.push(logged);
    logs.set(event.runId, list);
  }
  const host =
    "runId" in event ? hostOf(event.runId) : "thread" in event ? hostOf(event.thread.id) : LOCAL;
  for (const l of listeners) {
    const seen = l.host === host && logged.seq > l.after ? l.view(logged) : undefined;
    if (seen)
      setTimeout(() => l.listener({ type: "event", event: { subscription: l.id, ...seen } }));
  }
  return logged;
}

const isRequest = (i: AgentOutputItem) =>
  i.kind === "approvalRequested" ||
  i.kind === "approvalResolved" ||
  i.kind === "secretRequested" ||
  i.kind === "secretResolved";

/** A shell's view of an event, as plxd's `shell` filter has it: output only for its requests. */
function shellView(logged: LoggedEvent): LoggedEvent | undefined {
  const { event } = logged;
  if (event.kind !== "agent.output") return logged;
  const items = event.items.filter(isRequest);
  return items.length ? { ...logged, event: { ...event, items } } : undefined;
}

/** The permission requests `runIds` wait on, each an `agent.output` of its own, oldest first. */
function waiting(runIds: string[]): LoggedEvent[] {
  return runIds.flatMap((id) => {
    const open = new Map<string, LoggedEvent>();
    for (const logged of logs.get(id) ?? []) {
      const { event } = logged;
      if (event.kind === "agent.finished") open.clear();
      if (event.kind !== "agent.output") continue;
      for (const item of event.items) {
        if (item.kind === "approvalRequested")
          open.set(item.approvalId, { ...logged, event: { ...event, items: [item] } });
        if (item.kind === "approvalResolved") open.delete(item.approvalId);
        if (item.kind === "secretRequested")
          open.set(item.requestId, { ...logged, event: { ...event, items: [item] } });
        if (item.kind === "secretResolved") open.delete(item.requestId);
      }
    }
    return [...open.values()];
  });
}

const now = () => new Date().toISOString();

const computer = {
  accessibility: true,
  screenRecording: false,
  program: "plxd",
  apps: ["Notes", "Xcode"],
};

// ---- Checkpoints (0062) ------------------------------------------------------------------------

/** What the updater thread's first turn changed, as `git diff` between its checkpoints. */
const UPDATER_PATCH = `diff --git a/.github/workflows/release.yml b/.github/workflows/release.yml
--- a/.github/workflows/release.yml
+++ b/.github/workflows/release.yml
@@ -88,6 +88,9 @@ jobs:
       - name: Build the installer
         run: corepack pnpm --dir apps/desktop build
+      - name: Stamp the channel
+        # A nightly follows nightlies, a promoted build Latest (0028).
+        run: echo "channel: \${{ inputs.channel }}" >> apps/desktop/dist/app-update.yml
       - name: Sign
         run: scripts/release/sign
diff --git a/apps/desktop/src/main/updater.ts b/apps/desktop/src/main/updater.ts
--- a/apps/desktop/src/main/updater.ts
+++ b/apps/desktop/src/main/updater.ts
@@ -12,11 +12,14 @@ import { autoUpdater } from "electron-updater";
 
 export function startUpdater(window: BrowserWindow) {
-  // Both builds read Latest.
-  autoUpdater.channel = "latest";
+  // The build's own channel, which the release workflow stamps into app-update.yml.
+  const channel = readChannel() ?? "latest";
+  autoUpdater.channel = channel;
+  autoUpdater.allowPrerelease = channel === "nightly";
   autoUpdater.autoDownload = true;
   autoUpdater.on("update-downloaded", () => window.webContents.send("update:ready"));
   void autoUpdater.checkForUpdates();
 }
diff --git a/apps/desktop/src/renderer/Update.tsx b/apps/desktop/src/renderer/Update.tsx
--- a/apps/desktop/src/renderer/Update.tsx
+++ b/apps/desktop/src/renderer/Update.tsx
@@ -30,9 +30,4 @@ export function Update({ version }: { version: string }) {
-  // A nightly's version ends in -nightly; anything else is stable.
-  const nightly = /-nightly(\\.\\d+)?$/.test(version);
-  if (nightly && !ready) return null;
   return (
     <button type="button" onClick={install}>
`;

/** Each thread's turns with their checkpoints: the updater thread's, from its log. */
const checkpointRuns = new Map<string, ThreadRun[]>();
const sessionOf = (threadId: string) => runOf(threadId)?.sessionId;
function turnsOf(threadId: string): ThreadRun[] {
  if (db.threads.find((t) => t.id === threadId)?.title !== "Rework the updater") return [];
  if (!checkpointRuns.has(threadId)) {
    const started = (logs.get(threadId) ?? []).flatMap(({ event }) =>
      event.kind === "agent.output" ? event.items.filter((i) => i.kind === "turnStarted") : [],
    );
    checkpointRuns.set(
      threadId,
      started.map((turn, i) => ({
        id: turn.turnId ?? `${threadId}-1`,
        status: "completed",
        ordinal: i + 1,
        ...(turn.text && { text: turn.text }),
        images: 0,
        threads: [],
        // Where Claude's session stood after the turn, which Edit from here goes back to.
        cursor: `entry-${i + 1}`,
        ...(sessionOf(threadId) && { sessionId: sessionOf(threadId) }),
        checkpoint: {
          status: "ready",
          files:
            i === 0
              ? [
                  { path: ".github/workflows/release.yml", additions: 3, deletions: 0 },
                  { path: "apps/desktop/src/main/updater.ts", additions: 4, deletions: 2 },
                  { path: "apps/desktop/src/renderer/Update.tsx", additions: 0, deletions: 3 },
                ]
              : [],
        },
      })),
    );
  }
  return checkpointRuns.get(threadId)!;
}
const later = (ms: number, f: () => void) => setTimeout(f, ms);

function patchRun(id: string, change: Partial<AgentRun>) {
  const run = runOf(id);
  if (!run) return undefined;
  Object.assign(run, change, { updatedAt: now() });
  const {
    status,
    accountId,
    backend,
    sessionId,
    error,
    diff,
    model,
    effort,
    contextWindow,
    fast,
    permission,
    pullRequests,
    updatedAt,
  } = run;
  emit(
    {
      kind: "agent.updated",
      runId: id,
      state: {
        status,
        accountId,
        backend,
        sessionId,
        error,
        diff,
        model,
        effort,
        contextWindow,
        fast,
        permission,
        pullRequests,
        updatedAt,
      },
    },
    run.project,
  );
  return run;
}

function output(runId: string, ...items: AgentOutputItem[]) {
  emit({ kind: "agent.output", runId, items }, scopeOf(runId));
}

/**
 * What every faked turn answers: plxd isn't here, so nothing reached an agent. Paragraphs, a list,
 * and a code block, so Response streaming (Settings > Threads, PLX-1523) has blocks to show.
 */
const previewReply = [
  "This is the Parallax preview: there's no plxd behind it, so nothing was sent to an agent. Everything you see is fixture data.",
  "A faked turn goes like this:",
  "- A thought, a few tool calls, and a message between them.\n- This reply, which arrives in pieces over about four seconds.\n- The turn's end.",
  "The preview itself starts with:",
  "```sh\npnpm exec vp dev -c preview/vite.config.ts\n```",
  "Reload the page to get the fixtures back as they were.",
].join("\n\n");

let fakeCall = 0;

/**
 * Runs a faked turn on `runId`: its message, then a few seconds of work as an agent's would come
 * in (a thought, calls and their results, a message between them), a reply that arrives in
 * pieces, and its end.
 */
function fakeTurn(
  runId: string,
  turnId: string | undefined,
  text: string | undefined,
  models?: ModelRef[],
) {
  patchRun(runId, { status: "running" });
  output(runId, {
    kind: "turnStarted",
    ...(turnId && { turnId }),
    ...(text && { text }),
    ...(models && { models }),
  });
  const call = (at: number, ms: number, name: string, input: JsonValue) => {
    const callId = `toolu_preview_${++fakeCall}`;
    later(at, () => output(runId, { kind: "toolCall", callId, name, input }));
    later(at + ms, () => output(runId, { kind: "toolResult", callId, status: "ok", output: "…" }));
  };
  // Each model request reports its context and cache use as Claude's would, with the last turn's
  // speed sample until this turn's result brings a new one.
  const run = runOf(runId);
  const last = [...(logs.get(runId) ?? [])]
    .reverse()
    .flatMap((e) => (e.event.kind === "agent.output" ? [...e.event.items].reverse() : []))
    .find((item) => item.kind === "requestUsage");
  const base = last?.kind === "requestUsage" ? last.usage : undefined;
  const request = (at: number, grow: number, speed?: [number, number]) =>
    run &&
    later(at, () => {
      const contextTokens = (base?.contextTokens ?? 40_000) + grow;
      output(runId, {
        kind: "requestUsage",
        backend: run.backend,
        accountId: run.accountId,
        usage: {
          ...base,
          model: run.model,
          contextTokens,
          inputTokens: contextTokens,
          cachedInputTokens: contextTokens - 2_400,
          contextWindow: run.contextWindow,
          ...(speed && { outputTokens: speed[0], outputMs: speed[1] }),
        },
      });
    });
  request(1000, 2_100);
  request(2050, 5_600);
  request(3400, 9_800);
  request(5200, 14_300);
  request(7500, 16_900, [2_460, 26_800]);
  later(600, () =>
    output(runId, {
      kind: "reasoning",
      text: "Start with what changed on the branch, then read the file the message names.",
    }),
  );
  call(1100, 900, "Bash", { command: "git status --short" });
  call(2100, 600, "Read", { file_path: "apps/desktop/src/renderer/AgentChat.tsx" });
  call(2800, 500, "Grep", { pattern: "groupWork", path: "apps/desktop/src" });
  later(3500, () =>
    output(runId, { kind: "text", text: "Found where the work rows are built. Editing it now." }),
  );
  call(4200, 900, "Edit", { file_path: "apps/desktop/src/renderer/transcript.ts" });
  call(5300, 1800, "Bash", { command: "pnpm exec vp test run src/renderer" });
  // The reply streams as plxd sends one (PLX-1523): `textDelta`s over four seconds, each a few
  // characters, then the whole message as `text` under the same id.
  const messageId = `msg_preview_${++fakeCall}`;
  const pieces = previewReply.match(/[^]{1,6}/g) ?? [];
  pieces.forEach((piece, i) =>
    later(7600 + (i * 4000) / pieces.length, () =>
      output(runId, { kind: "textDelta", messageId, text: piece }),
    ),
  );
  later(11_700, () => {
    output(runId, { kind: "text", messageId, text: previewReply }, { kind: "turnFinished" });
    const run = patchRun(runId, { status: "completed" });
    if (run) emit({ kind: "agent.finished", runId, outcome: { status: "completed" } }, run.project);
  });
}

function startRun(run: AgentRun, thread?: Thread, models?: ModelRef[]) {
  db.runs.push(run);
  logs.set(run.id, []);
  emit({ kind: "agent.started", runId: run.id, run }, run.project);
  if (thread) {
    db.threads.push(thread);
    emit({ kind: "thread.started", thread });
  }
  later(300, () => fakeTurn(run.id, undefined, undefined, models));
}

const scopeKey = (scope: MemoryScope) =>
  scope.kind === "you" ? "you" : `${scope.kind}:${scope.id}`;

// ---- Requests ----------------------------------------------------------------------------------

type Method = RendererMethod;
type Params<M extends Method> = ParallaxRequests[M]["params"];
type Result<M extends Method> = ParallaxRequests[M]["result"];
type Handler<M extends Method> = (params: Params<M>) => Result<M> | RpcError;

const fail = (message: string, kind?: string): RpcError => ({
  code: -32000,
  message,
  ...(kind && { data: { kind } as RpcError["data"] }),
});
const isError = (v: unknown): v is RpcError =>
  !!v && typeof v === "object" && "code" in v && "message" in v && !("result" in v);

/** Answers a landing that waits, and marks the item that asked seen. */
const landed = (runId: string, status: LandingStatus) => {
  const landing = db.landings.find((l) => l.runId === runId && l.status === "waiting");
  if (!landing) return fail(`run ${runId} isn't waiting for approval`, "landRefused");
  landing.status = status;
  const items = (db.inbox[landing.orchestrator] ?? []).filter(
    (i) => i.run === runId && i.kind === "needsYou" && !i.seenAt,
  );
  for (const i of items) i.seenAt = now();
  emit({ kind: "inbox.seen", items }, landing.orchestrator);
  return { landing };
};

const runResult = (runId: string) => {
  const run = runOf(runId);
  return run ? { run } : fail(`no run has id ${runId}`, "runNotFound");
};
const threadResult = (runId: string, change: Partial<Thread> = {}) => {
  const thread = db.threads.find((t) => t.id === runId);
  if (!thread) return fail(`no thread has run id ${runId}`, "threadNotFound");
  Object.assign(thread, change);
  emit({ kind: "thread.updated", thread });
  return { thread };
};

// Remote pairing (PLX-641): this computer's switch and the sessions of computers paired with it,
// and the computers this app paired with.
// The hosted browser client (0108): this computer's switch and its guest links. `#guest` starts
// with the switch and Parallax Connect on, a web browser signed in and another asking, and a link
// to Rework the updater whose guest suggested two messages, one with files.
const guestShown = location.hash.includes("guest");
/** The files with the guest's second message, as base64: a picture and a log. */
const guestFiles = (() => {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width: 640, height: 480 });
  const draw = canvas.getContext("2d");
  if (draw) {
    draw.fillStyle = "#e8ecf4";
    draw.fillRect(0, 0, 640, 480);
    draw.fillStyle = "#1c2333";
    draw.font = "600 44px sans-serif";
    draw.fillText("Parallax 2612.110", 60, 200);
    draw.font = "32px sans-serif";
    draw.fillText("You're up to date", 60, 260);
  }
  const log = Array.from(
    { length: 60 },
    (_, i) => `12:04:${String(i).padStart(2, "0")} updater: checked nightly, newest is 2612.110`,
  ).join("\n");
  return [
    { name: "about-window.png", data: canvas.toDataURL("image/png").split(",")[1] ?? "" },
    { name: "updater.log", data: btoa(log) },
  ];
})();
const lan = {
  on: location.hash.includes("family") && !/here=(off|full|notify)/.test(location.hash),
  relay: guestShown || (location.hash.includes("family") && !/here=(off|full)/.test(location.hash)),
  approval: false,
  sessions: (guestShown
    ? [
        { id: "s-phone", name: "Ryan's iPhone", createdAt: "2026-11-02T18:04:00Z" },
        {
          id: "s-web",
          name: "Safari on iPad",
          createdAt: "2026-11-21T09:30:00Z",
          readOnly: true,
          hosted: true,
        },
      ]
    : []) as RemoteSession[],
  hosts: [] as LanHost[],
};
const hosted = {
  on: guestShown,
  localhost: true,
  links: (guestShown
    ? [
        {
          id: "preview-link",
          threadId: ids.updater,
          createdAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
          expiresAt: new Date(Date.now() + 21 * 3_600_000).toISOString(),
          canSuggest: true,
          boundAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
          suggestions: [
            {
              id: "019ab000-0000-7000-8000-000000000001",
              text: "Can it also show which channel a build follows in About?",
              at: new Date(Date.now() - 600_000).toISOString(),
            },
            {
              id: "019ab000-0000-7000-8000-000000000002",
              text: "Please add a test for a nightly that sees a newer stable.",
              at: new Date(Date.now() - 120_000).toISOString(),
              files: guestFiles.map(({ name, data }) => ({ name, size: atob(data).length })),
            },
          ],
        },
      ]
    : []) as GuestLink[],
};
/** Drops suggestion `p.suggestion` from link `p.link`, as sending or dismissing it does. */
const answerGuest = (p: { link: string; suggestion: string }) => {
  hosted.links = hosted.links.map((link) =>
    link.id === p.link
      ? { ...link, suggestions: link.suggestions?.filter((s) => s.id !== p.suggestion) ?? [] }
      : link,
  );
  return { links: hosted.links };
};
let relayHosts: RelayHost[] = [
  {
    hostId: "tX7O-_vCPIBZoydFYwEZwysPFXJgEwKcg_pLNX-XhFE",
    name: "macbook",
    online: true,
    thisComputer: true,
  },
  {
    hostId: "alfEbFC1hWlmHpbBo55sMKZ0PQ_RqGqTzdoMYJy-m6o",
    name: "macbook",
    online: false,
    thisComputer: false,
  },
];
const relayStatus = () => ({
  connected: !location.hash.includes("here=unlinked"),
  ...(location.hash.includes("here=unlinked") && { problem: "connection timed out" }),
  hookUrl: "https://relay.parallax.codes/v1/hooks/tX7O-_vCPIBZoydFYwEZwysPFXJgEwKcg_pLNX-XhFE",
});
const hostsListeners = new Set<(hosts: LanHost[]) => void>();
const isLanHost = (hostId: string) => lan.hosts.some((h) => h.id === hostId);
/** What a LAN computer answers as this one does, so All computers has something to show. */
const lanSettings = new Set<string>([
  "device/state",
  "host/settings/get",
  "host/settings/set",
  "github/status",
  "schedule/list",
]);

// Saved secrets (0106), without their values, as plxd lists them.
let savedSecrets: SavedSecret[] = [
  {
    id: "0199c7a1-1a2b-7c3d-8e4f-5a6b7c8d9e01",
    name: "OPENAI_API_KEY",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  },
  {
    id: "0199c7a1-1a2b-7c3d-8e4f-5a6b7c8d9e02",
    name: "sudo password",
    createdAt: new Date().toISOString(),
  },
];

// Scheduled tasks (0063), as agents create them with `schedule_task`.
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
let schedules: ScheduledTask[] = [
  {
    id: "0199c7a0-5f1e-7b3a-8c4d-2e6f8a0b1c2d",
    title: "Babysit the nightly build",
    prompt: "Check last night's nightly release. If a job failed, find why and open a fix.",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "07:30", weekdays: [1, 2, 3, 4, 5] },
    thread: db.threads[0]?.id,
    nextRunAt: minutesFromNow(14 * 60),
    lastRunAt: minutesFromNow(-10 * 60),
    lastRunStatus: "succeeded",
    runCount: 12,
    createdAt: minutesFromNow(-20 * 24 * 60),
  },
  {
    id: "0199c7a0-5f1e-7b3a-8c4d-2e6f8a0b1c2e",
    title: "Release notes",
    prompt: "Write release notes for {{body.release.tag_name}} from its merged pull requests.",
    enabled: true,
    schedule: {
      type: "webhook",
      signature: { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=" },
    },
    lastRunAt: minutesFromNow(-3 * 24 * 60),
    lastRunStatus: "succeeded",
    runCount: 4,
    webhook: {
      path: "/api/hooks/0199c7a0-5f1e-7b3a-8c4d-2e6f8a0b1c2e/k3Jx9Qm2bW7",
      url: "https://192.168.1.20:7341/api/hooks/0199c7a0-5f1e-7b3a-8c4d-2e6f8a0b1c2e/k3Jx9Qm2bW7",
      hasSecret: true,
    },
    createdAt: minutesFromNow(-9 * 24 * 60),
  },
  {
    id: "0199c7a0-5f1e-7b3a-8c4d-2e6f8a0b1c2f",
    title: "Dependency sweep",
    prompt: "Update outdated dependencies and run the tests.",
    enabled: false,
    schedule: { type: "interval", everyMs: 7 * 24 * 60 * 60_000 },
    lastRunAt: minutesFromNow(-8 * 24 * 60),
    lastRunStatus: "failed",
    lastRunError: "no account was named, and the worker role has no default",
    runCount: 1,
    createdAt: minutesFromNow(-30 * 24 * 60),
  },
];

// Each repository's saved scripts, and the parallax.json the docs site checks in (PLX-650).
const repoScripts = new Map<string, RepoScript[]>([
  [
    db.repos[1]!.id,
    [
      {
        id: "install",
        name: "Install",
        command: "pnpm install --frozen-lockfile",
        runOnWorktreeCreate: true,
        async: false,
      },
      { id: "clean", name: "Clean", command: "rm -rf dist .astro", runOnSettle: true },
    ],
  ],
]);
const fileScripts: RepoScript[] = [
  { id: "dev-server", name: "Dev server", command: "pnpm dev --port 4321" },
  { id: "link-check", name: "Link check", command: "pnpm lychee docs", runOnSettle: true },
];

// Files `host/upload` took, by path, for `host/readUpload`.
const uploads = new Map<string, string>(Object.entries(uploadSeeds));

/**
 * The Claude Code sessions `claude remote-control` served on other computers, which claude.ai
 * keeps (`thread/importable` with `remote`, PLX-1136). plxd reads each through Claude Code, so
 * listing them takes a moment.
 */
const remoteImportable: ImportableSession[] = [
  {
    source: "claude",
    id: "session_01r1",
    title: "Hello from Claude RC",
    cwd: "/Users/ryan/Developer/learn-rust",
    updatedAt: ago(5),
    remote: true,
  },
  {
    source: "claude",
    id: "session_01r2",
    title: "Upgrade the homelab Postgres",
    cwd: "C:\\Users\\ryan\\life\\orchestrators\\homelab",
    updatedAt: ago(40),
    remote: true,
  },
  {
    source: "claude",
    id: "session_01r3",
    title: "Port the lexer to Rust",
    cwd: "/Users/ryan/Developer/learn-rust",
    updatedAt: ago(190),
    remote: true,
  },
  {
    source: "claude",
    id: "session_01r4",
    title: "Write the backup cron script",
    cwd: "C:\\Users\\ryan\\life\\orchestrators\\homelab",
    updatedAt: ago(60 * 30),
    remote: true,
  },
];

/** This computer's past Claude, Codex, and Cursor app sessions (`thread/importable`). */
const importable: ImportableSession[] = [
  {
    source: "claude",
    id: "c1",
    title: "Rework the updater",
    cwd: `${HOME}/Developer/parallax`,
    updatedAt: ago(12),
  },
  {
    source: "codex",
    id: "x1",
    title: "Draft the M4 release notes",
    cwd: `${HOME}/Developer/parallax`,
    updatedAt: ago(140),
  },
  {
    source: "claude",
    id: "c2",
    title: "Fix flaky webhook retry test",
    cwd: `${HOME}/Developer/acme-api`,
    updatedAt: ago(860),
  },
  {
    source: "cursor",
    id: "u1",
    title: "Tidy the docs-site sidebar",
    cwd: `${HOME}/Developer/docs-site`,
    updatedAt: ago(2000),
  },
];

const handlers: { [M in Method]?: Handler<M> } = {
  "repo/scripts": (p) => ({
    scripts: repoScripts.get(p.repo) ?? [],
    fileScripts: p.repo === db.repos[1]!.id ? fileScripts : [],
  }),
  "repo/saveScripts": (p) => {
    const ids = new Set<string>();
    const scripts = p.scripts.map((script) => {
      const base = script.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "script";
      let id = base;
      for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
      ids.add(id);
      return { ...script, id };
    });
    repoScripts.set(p.repo, scripts);
    return { scripts, fileScripts: p.repo === db.repos[1]!.id ? fileScripts : [] };
  },
  "secret/list": () => ({ secrets: savedSecrets }),
  "secret/save": (p) => {
    savedSecrets = [
      ...savedSecrets.filter((s) => s.name !== p.name),
      {
        id: crypto.randomUUID(),
        name: p.name,
        createdAt: new Date().toISOString(),
        expiresAt: p.expiresAt,
      },
    ].sort((a, b) => a.name.localeCompare(b.name));
    return {};
  },
  "secret/delete": (p) => {
    savedSecrets = savedSecrets.filter((s) => s.id !== p.id);
    return {};
  },
  "schedule/list": () => ({ tasks: schedules }),
  "schedule/save": (p) => {
    const task = { ...schedules.find((t) => t.id === p.id)!, ...p, id: p.id! };
    schedules = schedules.map((t) => (t.id === task.id ? task : t));
    return task;
  },
  "schedule/run": (p) => {
    const task = schedules.find((t) => t.id === p.id)!;
    Object.assign(task, { lastRunAt: new Date().toISOString(), runCount: task.runCount + 1 });
    return task;
  },
  "schedule/delete": (p) => {
    schedules = schedules.filter((t) => t.id !== p.id);
    return { deleted: true };
  },
  "device/state": () => devices,
  "device/setup": () => {
    devices.hub = { installed: true, installing: false };
    return {};
  },
  "device/boot": (p) => {
    const device = devices.devices.find((d) => d.id === p.deviceId)!;
    device.booted = true;
    return { device };
  },
  "device/shutdown": (p) => {
    devices.devices.find((d) => d.id === p.deviceId)!.booted = false;
    return {};
  },
  "host/settings/get": () => ({
    autoResume: true,
    cleanWorktrees: worktrees.clean,
    ...worktreeRules,
    branchPrefix: worktrees.prefix,
    connect: !!connect.on,
    remote: lan.on,
    relay: lan.relay,
    hostedClient: hosted.on,
    localhostSites: hosted.localhost,
    requireApproval: lan.approval,
    deviceIcon: connect.icon,
  }),
  "guest/list": () => ({ links: hosted.links }),
  "guest/revoke": (p) => {
    hosted.links = hosted.links.filter((link) => link.id !== p.link);
    return { links: hosted.links };
  },
  "guest/readFile": (p) => {
    const data = p.offset ? "" : guestFiles[p.file]!.data;
    return { data, size: atob(guestFiles[p.file]!.data).length };
  },
  "guest/send": answerGuest,
  "guest/dismiss": answerGuest,
  "host/settings/set": (p) => {
    lan.on = p.remote ?? lan.on;
    lan.relay = p.relay ?? lan.relay;
    lan.approval = p.requireApproval ?? lan.approval;
    hosted.on = p.hostedClient ?? hosted.on;
    hosted.localhost = p.localhostSites ?? hosted.localhost;
    if (!hosted.on) hosted.links = [];
    worktrees.clean = p.cleanWorktrees ?? worktrees.clean;
    worktrees.prefix = p.branchPrefix ?? worktrees.prefix;
    for (const name of Object.keys(worktreeRules) as (keyof typeof worktreeRules)[])
      if (p[name] !== undefined) Object.assign(worktreeRules, { [name]: p[name] });
    return {
      autoResume: p.autoResume ?? true,
      cleanWorktrees: worktrees.clean,
      ...worktreeRules,
      branchPrefix: worktrees.prefix,
      connect: p.connect ?? !!connect.on,
      remote: lan.on,
      relay: lan.relay,
      hostedClient: hosted.on,
      localhostSites: hosted.localhost,
      requireApproval: lan.approval,
      deviceIcon: connect.icon,
    };
  },
  "remote/pair": () => {
    // The other computer pairs a few seconds later, as someone pasting the link would.
    setTimeout(() => {
      if (lan.sessions.length) return;
      const createdAt = new Date().toISOString();
      lan.sessions.push({ id: "s1", name: "Ryan's MacBook Air", createdAt });
    }, 6000);
    return {
      code: "7KQ-4M2",
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      name: "macbook",
      addresses: ["192.168.1.20", "100.87.92.42"],
    };
  },
  "remote/sessions": () => ({
    sessions: lan.sessions,
    listening: lan.on,
    pairing: lan.on && !lan.sessions.length,
    ...(lan.relay && { relay: relayStatus() }),
  }),
  "connect/devices": () => ({
    tailscale: "running",
    port: 7340,
    listening: !!connect.on,
    self: {
      id: "nBook3Vd8",
      hostName: "macbook",
      dnsName: "macbook.tail1a2b3.ts.net",
      os: "macOS",
      ip: "100.87.92.42",
      online: true,
      parallax: !!connect.on,
    },
    devices: tailnet.map(
      ({ name: _n, icon: _i, threads: _t, repos: _p, off: _o, removed: _r, ...device }) => device,
    ),
  }),

  "orchestrator/list": () => ({ orchestrators: db.orchestrators, seq }),
  "orchestrator/create": (p) => {
    const orchestrator = {
      id: p.id,
      name: p.name,
      repoPath: p.repoPath ?? "",
      branch: "main",
      ...(p.icon && { icon: p.icon }),
      permission: p.permission ?? "auto",
      autonomy: p.autonomy ?? "ask",
      createdAt: now(),
      updatedAt: now(),
    };
    db.orchestrators.push(orchestrator);
    db.inbox[p.id] = [];
    db.questions[p.id] = [];
    db.context[p.id] = [];
    emit({ kind: "orchestrator.created", orchestrator });
    return { orchestrator };
  },
  "orchestrator/update": (p) => {
    const orchestrator = db.orchestrators.find((x) => x.id === p.orchestrator);
    if (!orchestrator) return fail("no such orchestrator", "orchestratorNotFound");
    const { orchestrator: _, ...change } = p;
    Object.assign(orchestrator, change);
    emit({ kind: "orchestrator.updated", orchestrator });
    return { orchestrator };
  },
  "orchestrator/delete": (p) => {
    db.orchestrators = db.orchestrators.filter((x) => x.id !== p.orchestrator);
    emit({ kind: "orchestrator.deleted", orchestrator: p.orchestrator });
    return {};
  },
  // Ends the orchestrator's session: its next message starts the next epoch (0079).
  "orchestrator/fresh": (p) => {
    const orchestrator = db.orchestrators.find((x) => x.id === p.orchestrator);
    if (!orchestrator) return fail("no such orchestrator", "orchestratorNotFound");
    const run = orchestrator.run ? runOf(orchestrator.run) : undefined;
    if (!run) return fail("no orchestrator run", "runNotFound");
    const epochs = (logs.get(run.id) ?? []).filter(
      (l) => l.event.kind === "agent.output" && l.event.items.some((i) => i.kind === "epoch"),
    ).length;
    patchRun(run.id, { sessionId: undefined });
    emit(
      {
        kind: "agent.output",
        runId: run.id,
        items: [{ kind: "epoch", epoch: epochs + 2, reason: "userFresh" }],
      },
      run.project,
    );
    return { run: { ...run } };
  },
  "orchestrator/start": (p) => {
    const orchestrator = db.orchestrators.find((x) => x.id === p.orchestrator);
    if (!orchestrator) return fail("no such orchestrator", "orchestratorNotFound");
    const run: AgentRun = {
      id: p.runId,
      project: p.orchestrator,
      prompt: p.prompt,
      policy: "noWrite",
      status: "starting",
      backend: "claude",
      accountId: "claude",
      model: p.model ?? "claude-opus-5-5",
      effort: p.effort ?? "high",
      contextWindow: 1_000_000,
      permission: orchestrator.permission ?? "auto",
      approvals: !!p.approvals,
      worktreePath: orchestrator.repoPath,
      createdAt: now(),
      updatedAt: now(),
    };
    orchestrator.run = run.id;
    startRun(run);
    return { run };
  },

  "thread/list": () => ({ repos: db.repos, threads: db.threads, groups: threadGroups, seq }),
  "threadGroup/create": (p) =>
    threadGroups.some((g) => g.id === p.id)
      ? { groups: threadGroups }
      : setThreadGroups([
          ...ungrouped(p.threads ?? []),
          { id: p.id, name: p.name, threads: p.threads ?? [], createdAt: now() },
        ]),
  "threadGroup/update": (p) => {
    const group = threadGroups.find((g) => g.id === p.group);
    if (!group) return fail("no such thread group");
    const rest = threadGroups.filter((g) => g !== group);
    const at = p.index ?? threadGroups.indexOf(group);
    return setThreadGroups(rest.toSpliced(at, 0, { ...group, ...(p.name && { name: p.name }) }));
  },
  "threadGroup/delete": (p) => setThreadGroups(threadGroups.filter((g) => g.id !== p.group)),
  "thread/setGroup": (p) =>
    setThreadGroups(
      ungrouped(p.threads).map((g) =>
        g.id === p.group
          ? { ...g, threads: g.threads.toSpliced(p.index ?? g.threads.length, 0, ...p.threads) }
          : g,
      ),
    ),
  "thread/start": (p) => {
    const orchestrator = p.orchestrator
      ? db.orchestrators.find((x) => x.id === p.orchestrator)
      : undefined;
    const repo = p.orchestrator ?? p.repo ?? db.repos.find((r) => r.scratch)!.id;
    const slug = p.branchSlug ?? p.runId.slice(-8);
    const run: AgentRun = {
      id: p.runId,
      project: repo,
      prompt: p.prompt,
      policy: "workspaceWrite",
      status: "starting",
      backend: p.account?.kind === "subscription" ? p.account.backend : "claude",
      accountId: p.account?.kind === "subscription" ? p.account.backend : "claude",
      ...(!p.checkout && {
        branch: `parallax/${slug}`,
        worktreePath: `${HOME}/.parallax/worktrees/${slug}`,
      }),
      ...(p.checkout && { checkout: true }),
      model: p.model ?? "claude-opus-5-5",
      effort: p.effort ?? "high",
      contextWindow: p.contextWindow ?? 1_000_000,
      ...(p.fast !== undefined && { fast: p.fast }),
      permission: orchestrator ? (orchestrator.permission ?? "auto") : (p.permission ?? "edit"),
      approvals: !!p.approvals || !!orchestrator,
      createdAt: now(),
      updatedAt: now(),
    };
    const thread: Thread = {
      id: p.runId,
      repo,
      createdAt: now(),
      lastPromptAt: now(),
      ...(p.title && { title: p.title }),
      ...(orchestrator?.run && { parent: orchestrator.run }),
      ...(p.parent && { parent: p.parent }),
    };
    startRun(run, thread, p.models);
    // As plxd does (0058): a title and a branch from the naming model, a moment later.
    if (p.naming && !p.checkout && p.prompt.trim())
      later(1500, () => {
        const words = p.prompt.trim().split(/\s+/).slice(0, 5);
        threadResult(run.id, { title: words.join(" ").replace(/[.,:;!?]$/, "") });
        const branch = `parallax/${words
          .join("-")
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, "")}`;
        run.branch = branch;
        const { status, accountId } = run;
        emit(
          {
            kind: "agent.updated",
            runId: run.id,
            state: { status, accountId, branch, updatedAt: now() },
          },
          run.project,
        );
      });
    return { thread, run };
  },
  // This computer's past app sessions to import, kept until the page reloads. An import only
  // marks its session imported: the preview makes no archived thread for it.
  "thread/importable": (p) => ({ sessions: p.remote ? remoteImportable : importable }),
  // A Claude Remote Control thread's session, as plxd last listed it (PLX-1140).
  "thread/remoteControl": (p) => ({ session: db.remoteControl[p.runId] }),
  // Where it runs (PLX-1143): Claude Code's own session on the Gaming PC, which that computer's
  // plxd lists once it's set up.
  "thread/remoteControlOrigin": (p) =>
    db.remoteControl[p.runId]
      ? {
          origin: {
            sessionId: `local-${p.runId}`,
            cwd: "C:\\Users\\ryan\\Developer\\learn-rust",
            platform: "win32",
          },
        }
      : {},
  "thread/import": (p) => {
    const session = (p.remote ? remoteImportable : importable).find(
      (s) => s.source === p.source && s.id === p.id,
    );
    if (!session) return fail("no such session");
    session.thread = `imported-${p.id}`;
    return {} as never;
  },
  "thread/fork": (p) => {
    const parent = runOf(p.runId);
    const from = db.threads.find((t) => t.id === p.runId);
    if (!parent || !from) return fail("no such thread", "threadNotFound");
    const run: AgentRun = {
      ...parent,
      id: p.newRunId,
      status: "completed",
      createdAt: now(),
      updatedAt: now(),
    };
    const thread: Thread = {
      id: p.newRunId,
      repo: from.repo,
      createdAt: now(),
      forkedFrom: { run: p.runId, turn: p.turnId ?? "latest" },
      ...(from.title && { title: `${from.title} (fork)` }),
    };
    db.runs.push(run);
    db.threads.push(thread);
    logs.set(
      run.id,
      [...(logs.get(p.runId) ?? [])].map((e) => ({ ...e, event: retarget(e.event, run) })),
    );
    emit({ kind: "thread.started", thread });
    return { thread, run };
  },
  "thread/archive": (p) => threadResult(p.runId, { archived: p.archived }),
  "thread/update": (p) => {
    const { runId, seen, ...rest } = p;
    return threadResult(runId, { ...rest, ...(seen && { seenAt: now() }) });
  },
  "thread/setProject": (p) => {
    const threads = p.threads.map((runId) => {
      const thread = db.threads.find((t) => t.id === runId);
      if (!thread) return undefined;
      if (p.project) thread.project = p.project;
      else delete thread.project;
      emit({ kind: "thread.updated", thread });
      return thread;
    });
    return { threads: threads.filter((t) => t !== undefined) };
  },
  "thread/delete": (p) => {
    const thread = db.threads.find((t) => t.id === p.runId);
    db.threads = db.threads.filter((t) => t.id !== p.runId);
    if (thread) emit({ kind: "thread.deleted", runId: p.runId, repo: thread.repo });
    if (threadGroups.some((g) => g.threads.includes(p.runId)))
      setThreadGroups(ungrouped([p.runId]));
    return {};
  },
  "thread/search": (p) => {
    const q = p.query.toLowerCase();
    const snippets: Record<string, string> = {};
    const threads = db.threads.filter((t) => {
      const prompt = runOf(t.id)?.prompt ?? "";
      const at = prompt.toLowerCase().indexOf(q);
      if (at >= 0)
        snippets[t.id] = (at > 20 ? "…" : "") + prompt.slice(Math.max(0, at - 20), at + 100);
      return t.title?.toLowerCase().includes(q) || at >= 0;
    });
    return { threads, snippets };
  },

  // Every computer has the same folders in the preview.
  "host/folders": (p) => listing(p.path),

  // Kept in memory, at the path plxd would save it at.
  "host/upload": (p) => {
    const path = `${HOME}/.parallax/uploads/${crypto.randomUUID()}/${p.name}`;
    uploads.set(path, p.data);
    return { path };
  },
  "host/readUpload": (p) => {
    const data = uploads.get(p.path);
    if (data === undefined) throw new Error(`${p.path} is not an uploaded file`);
    return { data };
  },

  "repo/add": (p) => {
    const found = db.repos.find((r) => r.path === p.path);
    if (found) return { repo: found };
    const repo = {
      id: p.id,
      name: p.path.split("/").filter(Boolean).at(-1) ?? p.path,
      path: p.path,
      createdAt: now(),
    };
    db.repos.push(repo);
    emit({ kind: "repo.added", repo });
    return { repo };
  },
  "repo/update": (p) => {
    const repo = db.repos.find((r) => r.id === p.repo);
    if (!repo) return fail("no such repo");
    if (p.icon) {
      repo.icon = p.icon;
      // A pick records when (PLX-1498).
      if (!p.iconIfUnset) repo.iconAt = now();
    }
    if (p.name) repo.name = p.name;
    if (p.instructions !== undefined) {
      const text = p.instructions.trim();
      if (text) repo.instructions = text;
      else delete repo.instructions;
    }
    if (p.files) {
      if (p.files.length) repo.files = [...new Set(p.files)];
      else delete repo.files;
    }
    emit({ kind: "repo.updated", repo });
    return { repo };
  },
  "project/create": (p) => {
    const found = db.repos.find((r) => r.id === p.id);
    if (found) return { repo: found };
    const repo = {
      id: p.id,
      name: p.name.trim(),
      path: `${HOME}/.parallax/spaces/${p.id}`,
      project: true,
      ...(p.icon && { icon: p.icon }),
      createdAt: now(),
    };
    db.repos.push(repo);
    emit({ kind: "repo.added", repo });
    return { repo };
  },
  "project/delete": (p) => {
    db.threads = db.threads.filter((t) => t.repo !== p.project);
    db.repos = db.repos.filter((r) => r.id !== p.project);
    emit({ kind: "repo.removed", repo: p.project });
    return {};
  },
  "repo/refs": () => ({
    refs: [
      { name: "develop", default: true, current: true },
      { name: "main" },
      { name: "parallax/parallax", worktree: true },
      { name: "origin/develop", remote: true, default: true },
      { name: "origin/main", remote: true },
    ],
  }),
  "repo/files": () => ({ files: [...mockFiles.keys()], truncated: false }),
  "repo/grep": (p) => ({
    matches: [...mockFiles].flatMap(([path, text]) =>
      text
        .split("\n")
        .flatMap((line, i) =>
          line.toLowerCase().includes(p.query.toLowerCase())
            ? [{ path, line: i + 1, text: line }]
            : [],
        ),
    ),
    truncated: false,
  }),

  "agent/list": (p) => ({
    runs: p.project ? db.runs.filter((r) => r.project === p.project) : db.runs,
    seq,
  }),
  "agent/events": (p) => {
    const all = (logs.get(p.runId) ?? []).filter((e) => e.seq > p.after);
    const limit = Math.min(p.limit ?? 500, 1000);
    return { events: all.slice(0, limit), more: all.length > limit };
  },
  "agent/start": (p) => {
    const run: AgentRun = {
      id: p.runId,
      project: p.project,
      prompt: p.prompt,
      policy: p.policy,
      status: "starting",
      backend: "claude",
      accountId: "claude",
      branch: `parallax/${p.runId.slice(-8)}`,
      model: p.model ?? "claude-opus-5-5",
      effort: p.effort ?? "high",
      contextWindow: 1_000_000,
      approvals: !!p.approvals,
      createdAt: now(),
      updatedAt: now(),
    };
    startRun(run);
    return { run };
  },
  "agent/send": (p) => {
    const run = runOf(p.runId);
    if (!run) return fail("no such run", "runNotFound");
    const {
      runId: _,
      turnId,
      text,
      images: __,
      threads: ___,
      from: ____,
      delivery: _____,
      computers: ______,
      remoteThreads: _______,
      models,
      ...options
    } = p;
    const change: Partial<AgentRun> = { status: "running" };
    for (const [k, v] of Object.entries(options))
      if (v !== undefined && k !== "account") Object.assign(change, { [k]: v });
    patchRun(p.runId, change);
    later(150, () => fakeTurn(p.runId, turnId, text, models));
    return { run: { ...run } };
  },
  // Only a message runs here, as agent/send does, and a revert (0062), which undoes the turns
  // after its target and says so, as plxd does. The queue and its other commands aren't faked.
  "orchestration/dispatch": (p) => {
    if (p.type === "checkpoint.rollback") {
      const runs = turnsOf(p.threadId);
      const undone = runs.filter((r) => r.ordinal! > p.ordinal && r.status !== "rolledBack");
      for (const r of undone)
        Object.assign(r, { status: "rolledBack", checkpoint: { status: "stale" } });
      const turns = undone.map((r) => r.id);
      emit(
        {
          kind: "thread.reverted",
          runId: p.threadId,
          ordinal: p.ordinal,
          turns,
          restoreFiles: !!p.restoreFiles,
        },
        scopeOf(p.threadId),
      );
      return { seq };
    }
    if (p.type !== "message.dispatch") return fail(`The preview doesn't fake ${p.type}.`);
    const run = runOf(p.threadId);
    if (!run) return fail("no such run", "runNotFound");
    patchRun(run.id, { status: "running" });
    later(150, () => fakeTurn(run.id, p.messageId, p.text));
    return { seq: 0 };
  },
  "agent/cancel": (p) => {
    const run = patchRun(p.runId, { status: "cancelled" });
    if (!run) return fail("no such run", "runNotFound");
    emit({ kind: "agent.finished", runId: p.runId, outcome: { status: "cancelled" } }, run.project);
    return { run };
  },
  "agent/resumeNow": (p) => runResult(p.runId),
  "agent/stopTask": (p) => {
    const tasks = (background.get(p.runId) ?? []).filter((t) => t.taskId !== p.taskId);
    background.set(p.runId, tasks);
    later(300, () => emit({ kind: "agent.background", runId: p.runId, tasks }));
    return {};
  },
  "pr/unwatch": (p) => {
    const before = watching.get(p.runId) ?? [];
    const urls = before.filter((url) => url !== p.url);
    watching.set(p.runId, urls);
    emit({ kind: "pr.watches", runId: p.runId, urls });
    return { url: p.url, watching: false, wasWatching: urls.length < before.length };
  },
  "agent/autoResume": (p) => {
    const run = patchRun(p.runId, {
      ...(p.autoResume !== undefined && { autoResume: p.autoResume }),
    });
    return run ? { run } : fail("no such run", "runNotFound");
  },
  // Made-up pull requests, as plxd reports them (pullRequests.ts).
  ...pullRequestHandlers,
  ...issueHandlers,
  "agent/approve": (p) => {
    const decision = p.decision === "allow" ? "allowed" : "denied";
    output(p.runId, {
      kind: "approvalResolved",
      approvalId: p.approvalId,
      decision,
      by: "user",
      ...(p.always && { always: true }),
      ...(p.message && { message: p.message }),
    });
    return { decision, by: "user", ...(p.always && { always: true }) };
  },
  // The value goes nowhere: only how the request ended is logged, as plxd logs it (0063).
  "secret/answer": (p) => {
    const status =
      p.answer.type === "decline" ? "declined" : p.answer.type === "cancel" ? "cancelled" : "saved";
    output(p.runId, { kind: "secretResolved", requestId: p.requestId, status });
    return {};
  },
  "agent/image": () => fail("The preview keeps no images.", "imageNotFound"),
  "agent/commands": () => ({ commands: db.commands }),
  "repo/gitStatus": () => ({
    branch: "develop",
    changes: 2,
    insertions: 715,
    deletions: 4,
    upstream: "origin/develop",
    ahead: 0,
    origin: true,
  }),
  "agent/gitStatus": (p) => {
    const run = runOf(p.runId);
    return {
      branch: run?.branch ?? "develop",
      changes: run?.status === "running" ? 3 : 0,
      insertions: run?.status === "running" ? 715 : 0,
      deletions: 0,
      upstream: run?.diff ? null : "origin/develop",
      ahead: run?.diff ? 1 + (run.diff.files % 3) : 0,
      origin: true,
    };
  },
  "agent/commit": (p) => ({
    branch: runOf(p.runId)?.branch ?? null,
    changes: 0,
    insertions: 0,
    deletions: 0,
    upstream: null,
    ahead: 1,
    origin: true,
  }),
  "agent/push": (p) => ({
    branch: runOf(p.runId)?.branch ?? null,
    changes: 0,
    insertions: 0,
    deletions: 0,
    upstream: `origin/${runOf(p.runId)?.branch ?? "develop"}`,
    ahead: 0,
    origin: true,
  }),
  "agent/files": (p) => {
    const under = p.path ? `${p.path}/` : "";
    const seen = new Map<string, AgentEntry>();
    for (const [path, text] of mockFiles) {
      if (!path.startsWith(under)) continue;
      const [name, ...rest] = path.slice(under.length).split("/");
      if (rest.length) seen.set(name!, { name: name!, kind: "dir" });
      else seen.set(name!, { name: name!, kind: "file", size: text.length });
    }
    return { entries: [...seen.values()], truncated: false, folder: "/Users/ryan/parallax" };
  },
  "agent/file": (p) => {
    const text = mockFiles.get(p.path);
    if (text === undefined && p.path.includes("/")) {
      if (![...mockFiles.keys()].some((k) => k.startsWith(`${p.path}/`)))
        return { path: p.path, side: p.side, exists: false, tooLarge: false };
    }
    const content =
      text ?? `# ${p.path}\n\nPreview content: plxd isn't running, so this isn't read from disk.\n`;
    return {
      path: p.path,
      side: p.side,
      exists: true,
      size: content.length,
      // Base64, as plxd sends it.
      ...(!p.sizeOnly && { content: encodeUtf8(content) }),
      ...(p.hash && { sha256: mockHash(content) }),
      tooLarge: false,
    };
  },
  "agent/fileCreate": (p) => {
    mockFiles.set(p.folder ? `${p.path}/.keep` : p.path, "");
    return {};
  },
  "agent/fileRename": (p) => {
    for (const [path, text] of Array.from(mockFiles))
      if (path === p.from || path.startsWith(`${p.from}/`)) {
        mockFiles.delete(path);
        mockFiles.set(p.to + path.slice(p.from.length), text);
      }
    return {};
  },
  "agent/fileDelete": (p) => {
    for (const path of mockFiles.keys())
      if (path === p.path || path.startsWith(`${p.path}/`)) mockFiles.delete(path);
    return {};
  },
  "agent/fileWrite": (p) => {
    const before = mockFiles.get(p.path);
    const now = before === undefined ? undefined : mockHash(before);
    if (now !== p.expectedSha256) return { conflict: true, ...(now && { sha256: now }) };
    const text = new TextDecoder().decode(Uint8Array.from(atob(p.content), (c) => c.charCodeAt(0)));
    mockFiles.set(p.path, text);
    return { conflict: false, sha256: mockHash(text) };
  },

  "accounts/list": () => ({ clis: db.clis, checkedAt: now() }),
  "accounts/refresh": () => ({ clis: db.clis, checkedAt: now() }),
  "accounts/keys/list": () => ({ accounts: db.keys }),
  "accounts/defaults/get": () => ({
    orchestrator: { kind: "subscription", backend: "claude" },
    worker: { kind: "subscription", backend: "claude" },
  }),
  "accounts/defaults/set": () => ({
    orchestrator: { kind: "subscription", backend: "claude" },
    worker: { kind: "subscription", backend: "claude" },
  }),
  "providers/list": () => ({ providers: db.providers, checkedAt: now() }),
  "providers/updates": () => ({
    updates: [{ cli: "codex", version: "0.162.0", latest: "0.163.0" }],
  }),
  "providers/upgrade": () => ({ version: "0.163.0" }),
  "providers/save": (p) => {
    const i = db.providers.findIndex((x) => x.instance.id === p.instance.id);
    if (i >= 0) db.providers[i] = { ...db.providers[i]!, instance: p.instance };
    else {
      // Another account of an agent on this Mac, such as a second Codex with its own home: the
      // same CLI, signed out until its sign-in.
      const same = db.providers.find((x) => x.instance.kind === p.instance.kind && x.installed);
      // A new one: OpenCode is on this Mac, the rest aren't.
      db.providers.push(
        same
          ? { ...same, instance: p.instance, signedIn: false, account: undefined, models: [] }
          : {
              instance: p.instance,
              installed: p.instance.kind === "opencode",
              ...(p.instance.kind === "opencode" && { version: "1.4.2" }),
              models: [],
              permissions: [],
              efforts: false,
              orchestrator: false,
            },
      );
    }
    return { providers: db.providers, checkedAt: now() };
  },
  "providers/remove": (p) => {
    db.providers = db.providers.filter((x) => x.instance.id !== p.id);
    return { providers: db.providers, checkedAt: now() };
  },
  // Cursor's browser sign-in (0053): the account is signed in a few seconds after the URL.
  "cursor/signIn": (p) => {
    setTimeout(() => setCursor(p.instance ?? "cursor", true), 3000);
    return { url: "https://cursor.com/loginDeepControl?preview=1" };
  },
  "cursor/signInCancel": () => ({}),
  // plxd's npm install of the SDK in the background (0053): installing for a few seconds, then
  // every Cursor instance is installed and signed out.
  "cursor/install": () => {
    const set = (change: Partial<ProviderInfo>) =>
      (db.providers = db.providers.map((x) =>
        x.instance.kind === "cursor" ? { ...x, ...change } : x,
      ));
    set({ installing: true, note: "Installing the Cursor SDK…" });
    setTimeout(
      () =>
        set({
          installing: false,
          note: undefined,
          installed: true,
          path: "/usr/local/bin/node",
          version: "1.0.35",
          signedIn: false,
        }),
      3000,
    );
    return {};
  },
  "cursor/signOut": (p) => {
    setCursor(p.instance ?? "cursor", false);
    return {};
  },
  "usage/get": () => ({ accounts: db.usage }),
  "usage/limits": () => ({ accounts: db.limits }),
  "usage/history": (p) => {
    const hours = db.usageHours.filter((h) => h.hour >= p.since);
    return {
      hours,
      runs: [
        { accountId: "claude", runs: 23 },
        { accountId: "codex", runs: 4 },
      ],
    };
  },
  "usage/daily": (p) => ({
    days: db.usageDays.filter((d) => d.date >= p.since),
    problems: [],
    sessions: db.usageSessions.filter((d) => d.date >= p.since),
  }),

  "context/list": (p) => ({ files: (db.context[p.project] ?? []).map((d) => d.file) }),
  "context/read": (p) => {
    const doc = db.context[p.project]?.find((d) => d.file.path === p.path);
    return doc
      ? { file: doc.file, content: doc.content }
      : fail(`no context file ${p.path}`, "contextNotFound");
  },

  "inbox/list": (p) => ({ items: db.inbox[p.orchestrator] ?? [], seq }),
  "inbox/seen": (p) => {
    const items = (db.inbox[p.orchestrator] ?? []).filter((i) => p.items.includes(i.id));
    for (const i of items) i.seenAt ??= now();
    return { items };
  },
  "land/list": (p) => ({ landings: db.landings.filter((l) => l.orchestrator === p.orchestrator) }),
  "land/approve": (p) => landed(p.runId, "landed"),
  "land/sendBack": (p) => landed(p.runId, "sentBack"),
  "question/list": (p) => ({ questions: db.questions[p.orchestrator] ?? [] }),
  "question/answer": (p) => {
    const question = Object.values(db.questions)
      .flat()
      .find((q) => q.id === p.question);
    if (!question) return fail("no such question", "invalidParams");
    question.answer = p.text;
    question.status = p.from ? "decided" : "answered";
    return { question };
  },

  "memory/list": (p) => ({
    files: (db.memory[scopeKey(p.scope)] ?? [])
      .map((d) => d.file)
      .sort((a, b) => a.path.localeCompare(b.path)),
  }),
  "memory/read": (p) => {
    const doc = db.memory[scopeKey(p.scope)]?.find((d) => d.file.path === p.path);
    return doc
      ? { file: doc.file, content: doc.content }
      : fail(`no memory file ${p.path}`, "contextNotFound");
  },
  "memory/write": (p) => {
    const list = (db.memory[scopeKey(p.scope)] ??= []);
    const kind = /^memory\/(preference|convention|decision|gotcha)\//.exec(p.path)?.[1] as
      | "preference"
      | "convention"
      | "decision"
      | "gotcha"
      | undefined;
    const file = {
      path: p.path,
      size: p.content.length,
      modifiedAt: now(),
      ...(kind && { kind, date: now().slice(0, 10), writer: "user", source: p.source ?? "user" }),
      ...(p.title && { title: p.title }),
    };
    const i = list.findIndex((d) => d.file.path === p.path);
    if (i >= 0) list[i] = { file, content: p.content };
    else list.push({ file, content: p.content });
    if (p.scope.kind !== "you") emit({ kind: "context.changed", file }, p.scope.id);
    return { file };
  },
  "memory/delete": (p) => {
    const key = scopeKey(p.scope);
    const list = db.memory[key] ?? [];
    const doc = list.find((d) => d.file.path === p.path);
    if (!doc) return fail(`no memory file ${p.path}`, "contextNotFound");
    db.memory[key] = list.filter((d) => d !== doc);
    if (p.scope.kind !== "you") emit({ kind: "context.changed", file: doc.file }, p.scope.id);
    return {};
  },

  "orchestration/threadRuns": (p) => ({ runs: turnsOf(p.threadId) }),
  "orchestration/getTurnDiff": (p) => ({ diff: p.from === 0 ? UPDATER_PATCH : "" }),
  "orchestration/getFullThreadDiff": () => ({ diff: UPDATER_PATCH }),
  "git/reviewCommits": () => ({
    hasBase: true,
    commits: [
      {
        sha: "a41c09d2e3f40000000000000000000000000000",
        subject: "Follow the channel a build was built for",
        author: "Ryan Stoffel",
        committedAt: new Date(Date.now() - 600_000).toISOString(),
      },
      {
        sha: "9f3b2217aa010000000000000000000000000000",
        subject: "Read the channel from the build's metadata",
        author: "Ryan Stoffel",
        committedAt: new Date(Date.now() - 1_800_000).toISOString(),
      },
    ],
  }),
  "git/reviewDiff": (p) => ({
    diff:
      p.scope.kind === "uncommitted"
        ? UPDATER_PATCH.split("diff --git").slice(0, 2).join("diff --git")
        : UPDATER_PATCH,
  }),
  "queue/list": () => ({ messages: [] }),

  // Computer use (PLX-897): plxd has Accessibility but not Screen Recording yet, and Notes is
  // always allowed, as the groceries thread left it.
  "computer/status": (p) => {
    if (p.request) computer.screenRecording = true;
    return { ...computer, apps: [...computer.apps] };
  },
  "computer/forget": (p) => {
    computer.apps = computer.apps.filter((app) => app !== p.app);
    return { ...computer, apps: [...computer.apps] };
  },

  "github/status": () => ({
    installed: true,
    version: "2.100.0",
    signedIn: true,
    account: "ryanstoffel",
    checkedAt: now(),
  }),
};

/** A logged event moved onto `run`, for a fork's copied transcript. */
function retarget(event: ParallaxEvent, run: AgentRun): ParallaxEvent {
  if (event.kind === "agent.started") return { ...event, runId: run.id, run };
  return "runId" in event ? ({ ...event, runId: run.id } as ParallaxEvent) : event;
}

// ---- Parallax Connect (0056) ---------------------------------------------------------------------

// Ryan's computers on the tailnet. Three of the fixtures' plain threads run on them, so the
// sidebar shows threads from every computer. `#connect` in the URL starts with Connect set up;
// otherwise it's off, and Add computer's fake install sets each one up.
const tailnet: (TailnetDevice & {
  name?: string;
  icon?: DeviceIcon;
  threads?: string[];
  /** Its repositories, from this computer's; absent means the same ones. */
  repos?: (here: Repo[]) => Repo[];
  off?: boolean;
  removed?: boolean;
  /** Reach from anywhere turned on from Settings. */
  reach?: boolean;
})[] = [
  {
    id: "nMini7Q2kX",
    hostName: "mac-mini",
    dnsName: "mac-mini.tail1a2b3.ts.net",
    os: "macOS",
    ip: "100.74.190.83",
    online: true,
    parallax: false,
    name: "Mac mini",
    threads: ["Tahoe icon variants"],
    // A repository only the Mac mini has, so New Thread lists it under the Mac mini. It lacks
    // acme-web, which picking it clones at the same path (PLX-905), and every Project, which adding
    // a thread to one makes here (0097).
    repos: (here) => [
      ...here.filter((r) => r.name !== "acme-web" && !r.project),
      {
        id: "0199a6f0-0000-7000-8000-mini0homelab",
        name: "homelab",
        path: "/Users/ryan/src/homelab",
        createdAt: here[0]!.createdAt,
      },
    ],
  },
  {
    id: "nPc4HfR9a",
    hostName: "ryans-gaming-pc",
    dnsName: "ryans-gaming-pc.tail1a2b3.ts.net",
    os: "windows",
    ip: "100.101.12.7",
    online: true,
    parallax: false,
    name: "Gaming PC",
    threads: ["Compare SSE vs WebSocket for plxd attach"],
    // No docs-site, so the Computer menu says so with docs-site picked. It's Windows, with no
    // /Users, so picking it asks where to clone docs-site (PLX-905).
    repos: (here) => here.filter((r) => r.name !== "docs-site"),
  },
  {
    id: "nTpad8Lw3",
    hostName: "thinkpad-server",
    dnsName: "thinkpad-server.tail1a2b3.ts.net",
    os: "linux",
    ip: "100.88.40.21",
    online: true,
    parallax: false,
    name: "ThinkPad",
    threads: ["Onboarding copy pass"],
  },
  {
    id: "nPhone2Zt",
    hostName: "ryans-iphone",
    dnsName: "ryans-iphone.tail1a2b3.ts.net",
    os: "iOS",
    ip: "100.92.3.55",
    online: true,
    parallax: false,
  },
  {
    id: "nOld5Kc1",
    hostName: "old-macbook-air",
    dnsName: "old-macbook-air.tail1a2b3.ts.net",
    os: "macOS",
    ip: "100.70.8.14",
    online: false,
    parallax: false,
  },
];
const connectSetUp = location.hash.includes("connect");
// `#onboarding` opens first-launch onboarding (PLX-806), signed out, with Cursor signed out too.
const onboarding = location.hash.includes("onboarding");
if (onboarding)
  db.providers = db.providers.map((x) =>
    x.instance.kind === "cursor"
      ? { ...x, installed: true, version: "1.0.35", signedIn: false }
      : x,
  );
const profileListeners = new Set<(profile: Profile | null) => void>();
/** Signed in from the page, so a later listener hears the profile too. */
let signedInSince = false;
const profile: Profile = {
  name: "Ryan Stoffel",
  firstName: "Ryan",
  lastName: "Stoffel",
  email: "ryan@example.com",
};
const connect: ConnectState = { on: connectSetUp, icon: "laptop", channel: "nightly" };
// Set up, they carry the names given on them; new, they're known by their host names.
if (connectSetUp) for (const d of tailnet.slice(0, 3)) d.parallax = true;
else for (const d of tailnet) delete d.name;
const deviceId = (d: TailnetDevice) => `tailnet:${d.id}`;
const deviceOf = (hostId: string) => tailnet.find((d) => deviceId(d) === hostId);
const connectListeners = new Set<(state: ConnectState) => void>();
const deviceListeners = new Set<(devices: DeviceHost[]) => void>();

/** Threads started on a device from the console (`previewState.startOnDevice`), by run id. */
const deviceRuns = new Map<string, string>();

/** The host a run is on: a device's, for the fixture threads it runs. */
function hostOf(runId: string): string {
  const started = deviceRuns.get(runId);
  if (started) return started;
  const title = db.threads.find((t) => t.id === runId)?.title;
  const device = tailnet.find((d) => d.parallax && title && d.threads?.includes(title));
  return device ? deviceId(device) : LOCAL;
}

// `#accounts` (0091): two computers on the account, one connected and one new that asks for its
// code (482913 works), and a phone asking to sign in.
const accountsShown = location.hash.includes("accounts");
// `#family` (PLX-1995): the same-account rule, where signed-in computers arrive connected with no
// code. With `#onboarding` they arrive after the sign-in. Its switches, joined with `&`:
// `here=off|notify|signedout|expired|full|outage|paused|dropped|unlinked` for this computer's trouble,
// where `notify` keeps the link on for notifications and webhooks alone,
// `lan=service|denied` for macOS's Local Network block, `old` for a computer that needs an update,
// `approval` for Require approval on, with a computer that asks for its code, and `joins` for a
// device that joins a few seconds in, `finish` for a computer that waits on Finish signing in, and
// `silent` for a device that takes a code because a computer didn't answer.
const familyShown = location.hash.includes("family");
/** The devices that joined and whose notice is still open, and who hears of them. */
const joined: JoinedDevice[] = [];
const joinedListeners = new Set<(devices: JoinedDevice[]) => void>();
if (familyShown && location.hash.includes("joins"))
  setTimeout(() => {
    joined.push({ id: "air", name: "ryans-air", host: "macbook" });
    if (location.hash.includes("joins2"))
      joined.push({ id: "pixel", name: "Pixel 9", host: "macbook" });
    if (location.hash.includes("joins50"))
      for (let i = 1; i <= 48; i++)
        joined.push({ id: `d${i}`, name: `Someone's very long device name ${i}`, host: "macbook" });
    for (const each of joinedListeners) each([...joined]);
  }, 4000);
const familyParam = (key: string) =>
  new URLSearchParams(location.hash.slice(1).replaceAll("&amp;", "&")).get(key) ?? undefined;
const familyHere = familyShown ? familyParam("here") : undefined;
const familyDevice = (name: string, icon: DeviceHost["icon"], more: Partial<DeviceHost> = {}) => ({
  id: `account:${name}`,
  name,
  icon,
  detected: icon,
  hostName: name,
  enabled: true,
  ...more,
});
// `stop=<stage>:<reason>`: mac-mini's last try failed there (PLX-1996). `stopretry` keeps trying.
const stopShown = (() => {
  const [stage, reason] = (/stop=(\w+):(\w+)/.exec(location.hash)?.slice(1) ?? []) as [
    ConnectStage?,
    ConnectReason?,
  ];
  return stage && reason ? { stage, reason } : undefined;
})();
const family: DeviceHost[] = [
  familyDevice("studio", "desktop", {
    routes: ["192.168.1.20:7821", "relay:studio"],
    // A blocked local network leaves only the way through Parallax Connect.
    route: location.hash.includes("lan=") ? "relay:studio" : "192.168.1.20:7821",
  }),
  familyDevice("mac-mini", "desktop", {
    routes: ["192.168.1.31:7821", "relay:mini"],
    route: "relay:mini",
    // `stoplong`: a long name beside where its try stopped.
    ...(location.hash.includes("stoplong") && {
      name: "Maximilian's MacBook Pro in the upstairs studio",
    }),
    // `carried=udp` or `carried=direct`: its messages left the relay for a faster way (0118).
    ...(/carried=(udp|direct)/.test(location.hash) && {
      carried: /carried=udp/.test(location.hash) ? "udp" : "direct",
    }),
  }),
  familyDevice("build-box", "server", {
    routes: ["relay:build"],
    access: location.hash.includes("approval")
      ? { step: "needsCode" }
      : location.hash.includes("finish")
        ? { step: "finishSignIn" }
        : { step: "offline" },
  }),
  ...(location.hash.includes("old")
    ? [familyDevice("old-thinkpad", "laptop", { routes: ["relay:old"] })]
    : []),
];
const accounts: DeviceHost[] = familyShown
  ? location.hash.includes("onboarding") || familyHere === "signedout" || familyHere === "expired"
    ? []
    : family
  : accountsShown
    ? [
        {
          id: "account:alfEbFC1hWlmHpbBo55sMKZ0PQ_RqGqTzdoMYJy-m6o",
          name: "studio",
          icon: "desktop",
          detected: "laptop",
          hostName: "studio",
          enabled: true,
        },
        {
          id: "account:Q2s9vX1k7d0b8Lr4mT6pWc3eYh5uNz2aFgJ_iK-oPqR",
          name: "build-box",
          icon: "server",
          detected: "server",
          hostName: "build-box",
          enabled: true,
          access: { step: "needsCode" },
        },
      ]
    : [];
let accessRequests: AccessPrompt[] = accountsShown
  ? [{ id: "req-1", name: "Ryan's iPhone", code: "731905", host: "studio" }]
  : location.hash.includes("guestallow")
    ? [{ id: "req-web", name: "Chrome on Windows", code: "204817", host: "macbook", hosted: true }]
    : familyShown && location.hash.includes("silent")
      ? // A device that would have joined by itself, had mac-mini answered.
        [{ id: "req-2", name: "iPad", code: "664371", host: "macbook", silent: ["mac-mini"] }]
      : familyShown && location.hash.includes("allowask")
        ? // With `approval`, this computer asks because Require approval is on.
          [{ id: "req-3", name: "iPad", code: "664371", host: "macbook" }]
        : [];
const accessListeners = new Set<(requests: AccessPrompt[]) => void>();
const setupApprovedListeners = new Set<(name: string) => void>();
const localNetworkListeners = new Set<(state: LocalNetwork) => void>();

/** `#family`: the account's computers arrive one at a time, as they would after a sign-in. */
function familyArrives() {
  family.forEach((device, i) =>
    setTimeout(
      () => {
        if (!accounts.includes(device)) accounts.push(device);
        connectChanged();
      },
      900 * (i + 1),
    ),
  );
}
if (familyShown && location.hash.includes("joins"))
  setTimeout(() => {
    accounts.push(
      familyDevice("ryans-air", "laptop", { routes: ["relay:air"], route: "relay:air" }),
    );
    connectChanged();
  }, 4000);

function deviceHosts(): DeviceHost[] {
  if (!connect.on) return [...accounts];
  return tailnet
    .filter((d) => d.parallax && !d.removed)
    .map((d) => ({
      id: deviceId(d),
      name: d.name ?? d.hostName,
      icon: d.icon ?? iconFor(d.hostName),
      detected: iconFor(d.hostName),
      hostName: d.hostName,
      ip: d.ip,
      os: d.os,
      enabled: !d.off,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function connectChanged() {
  for (const l of connectListeners) l({ ...connect });
  const devices = deviceHosts();
  for (const l of deviceListeners) l(devices);
  for (const d of devices)
    if (d.enabled && !d.access) for (const l of connectionListeners) l(d.id, connected);
}

/** What a device's plxd answers itself; the rest of a device's calls share the fixtures. */
const deviceProjects = new Map<string, Repo>();

function deviceRequest(hostId: string, method: string, params: Record<string, unknown>) {
  const device = deviceOf(hostId)!;
  const own = (id: string) => hostOf(id) === hostId;
  switch (method) {
    case "thread/list":
      return {
        repos: [
          ...(device.repos?.(db.repos) ?? db.repos),
          ...db.repos.filter((r) => cloned.has(`${hostId}:${r.path}`)),
        ],
        threads: db.threads.filter((t) => own(t.id)),
        seq,
      };
    case "agent/list":
      return { runs: db.runs.filter((r) => own(r.id)), seq };
    case "orchestrator/list":
      return { orchestrators: [], seq };
    // A Project made on a computer stays there, off this computer's list (0097).
    case "project/create": {
      const repo: Repo = {
        id: String(params["id"]),
        name: String(params["name"]),
        path: `/Users/ryan/.parallax/spaces/${String(params["id"])}`,
        project: true,
        createdAt: now(),
      };
      deviceProjects.set(repo.id, repo);
      return { repo };
    }
    case "repo/update": {
      const repo = deviceProjects.get(String(params["repo"]));
      if (repo && typeof params["instructions"] === "string")
        repo.instructions = params["instructions"];
      return repo && { repo };
    }
    // The Gaming PC runs the Remote Control threads' sessions (PLX-1143).
    case "thread/importable":
      return {
        sessions:
          device.os === "windows"
            ? Object.keys(db.remoteControl).map((runId) => ({
                source: "claude" as const,
                id: `local-${runId}`,
                title: db.threads.find((t) => t.id === runId)?.title ?? "A session",
                cwd: "C:\\Users\\ryan\\Developer\\learn-rust",
                updatedAt: now(),
                ...(db.threads.some((t) => t.id === `moved-${runId}`) && {
                  thread: `moved-${runId}`,
                }),
              }))
            : [],
      };
    case "thread/import": {
      // A copy of the Remote Control thread, now running Claude Code on the device.
      const from = String(params["id"]).replace(/^local-/, "");
      const id = `moved-${from}`;
      const run: AgentRun = { ...runOf(from)!, id, sessionId: String(params["id"]) };
      const thread: Thread = { ...db.threads.find((t) => t.id === from)!, id, archived: true };
      if (!db.threads.some((t) => t.id === id)) {
        deviceRuns.set(id, hostId);
        logs.set(id, structuredClone(logs.get(from) ?? []));
        db.runs.push(run);
        db.threads.push(thread);
        emit({ kind: "agent.started", runId: id, run });
        emit({ kind: "thread.started", thread });
      }
      return { thread, run };
    }
    // The Windows PC was kept on Tailscale only, so Settings offers Reach from anywhere (0091).
    case "host/settings/get":
      return {
        autoResume: true,
        connect: true,
        relay: device.os !== "windows" || !!device.reach,
        remote: true,
        deviceName: device.name,
        deviceIcon: device.icon,
        localhostSites: true,
      };
    case "port/list":
      return {
        on: true,
        ports: [
          { port: 5173, process: "node" },
          { port: 8000, process: "python3" },
        ],
      };
    case "host/version":
      return {
        plxd: "0.0.0-preview",
        protocol: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
        os: (
          {
            macOS: "macOS 26.0",
            windows: "Windows 11 Pro 24H2",
            linux: "Ubuntu 24.04.3 LTS",
          } as Record<string, string>
        )[device.os]!,
        arch: device.os === "windows" ? "x86_64" : device.os === "macOS" ? "aarch64" : "x86_64",
      };
    case "host/health":
      return {
        uptimeSeconds: (
          { macOS: 93_780, windows: 12_420, linux: 1_204_300 } as Record<string, number>
        )[device.os]!,
        store: "ok",
        runningAgents: db.runs.filter((r) => own(r.id) && r.status === "running").length,
      };
    case "host/settings/set": {
      if (typeof params["deviceName"] === "string") device.name = params["deviceName"] || undefined;
      if (typeof params["deviceIcon"] === "string")
        device.icon = (params["deviceIcon"] || undefined) as DeviceIcon | undefined;
      setTimeout(connectChanged, 0);
      return { autoResume: true, connect: true, deviceName: device.name, deviceIcon: device.icon };
    }
  }
  return undefined;
}

/** What a failed setup script leaves in its shell (PLX-650). */
const fakeSetup = [
  "\x1b[1m~/.parallax/worktrees/docs-links\x1b[0m % ( pnpm install --frozen-lockfile\r\n",
  "Lockfile is up to date, resolution step is skipped\r\n",
  "Progress: resolved 412, reused 398, downloaded 0, added 0\r\n",
  "\x1b[31m ERR_PNPM_FETCH_404\x1b[0m GET https://registry.npmjs.org/@docs%2Ftheme: Not Found - 404\r\n",
  "\r\n",
  "\x1b[1m~/.parallax/worktrees/docs-links\x1b[0m % ",
];

/** What `plx add` prints, a line at a time with a pause after each. */
function fakeAdd(device: TailnetDevice, user: string | undefined): [string, number][] {
  const who = `${user ?? "ryan"}@${device.ip}`;
  const name = device.hostName;
  const version = "2610.10522.11930-nightly";
  const app = "Parallax (Nightly)";
  const os = (
    {
      macOS: [
        "Mac mini: macOS 26.0 (arm64)",
        "mac-arm64.dmg",
        `  Installed ${app}.app ${version} in /Applications`,
      ],
      windows: [
        "DESKTOP-RYAN: Windows 11 Pro 24H2 (x64)",
        "win-x64.exe",
        `  Installed ${app} in C:\\Users\\ryan\\AppData\\Local\\Programs\\parallax-desktop`,
      ],
      linux: [
        "thinkpad-server: Ubuntu 24.04.3 LTS (x86_64)",
        "linux-x86_64.AppImage",
        "  Installed ~/Applications/Parallax-Nightly.AppImage and ~/.local/bin/plxd",
      ],
    } as Record<string, string[]>
  )[device.os]!;
  const lines: [string, number][] = [
    [`→ Connecting to ${name} (${who}) over SSH`, 500],
    [`${who}'s password: `, 1500],
    [`✓ Connected to ${name}`, 300],
    [`→ Finding ${name}'s OS`, 600],
    [`✓ ${os[0]}`, 300],
    [`→ Finding the newest nightly release`, 700],
    [`✓ ${app} ${version}: parallax-${version}-${os[1]}`, 300],
    [`→ Installing ${app} on ${name}`, 300],
    [
      `  Downloading https://github.com/ryan-stoffel/parallax/releases/download/v${version}/parallax-${version}-${os[1]}`,
      1600,
    ],
    [os[2]!, 300],
    [`  Turning on Parallax Connect`, 300],
    [`  Parallax Connect is on.`, 300],
    ...((device.os === "windows"
      ? [
          [`  Allowed plxd through Windows Firewall on TCP 7340`, 400],
          [`  Starting plxd`, 400],
          [
            `  warning: Windows has no plxd login service yet, so plxd runs until you sign out. Opening Parallax starts it again.`,
            300,
          ],
        ]
      : [[`  Installing plxd's login service`, 500]]) as [string, number][]),
    [`  Installed plx-cli in ~/.local`, 600],
    [`✓ Installed ${app} ${version} and turned on Parallax Connect`, 300],
    [`→ Waiting for ${name} to answer on port 7340`, 900],
    [`✓ ${name} is connected to Parallax.`, 300],
  ];
  // The password prompt waits on its line, and the typed password isn't echoed.
  return lines.map(([line, ms], i) => [
    line.endsWith(": ") ? line : `${lines[i - 1]?.[0].endsWith(": ") ? "\r\n" : ""}${line}\r\n`,
    ms,
  ]);
}

const terminalListeners = new Map<string, (message: TerminalMessage) => void>();

// ---- Cloning onto a computer (PLX-905) ------------------------------------------------------------

/** How long a clone takes in the preview. */
const CLONE_MS = 6000;
/** Each clone under way's start, by id. */
const clones = new Map<string, number>();
/** The repositories cloned onto a device, as `<host id>:<path>`. */
const cloned = new Set<string>();

/**
 * `repo/clone`, `repo/cloneProgress`, `repo/remote`, and a device's `repo/add` and `host/folders`
 * where its repository or folder isn't there: a device lacks the repositories its `repos` leaves
 * out until they're cloned there, and Windows has no /Users.
 */
function cloneRequest(hostId: string, method: string, params: Record<string, unknown>) {
  const device = hostId === LOCAL ? undefined : deviceOf(hostId);
  const path = typeof params["path"] === "string" ? expand(params["path"]) : "";
  switch (method) {
    case "repo/remote": {
      const repo = db.repos.find((r) => r.id === params["repo"]);
      return { result: { url: `git@github.com:ryan-stoffel/${repo?.name}.git` } };
    }
    case "repo/cloneProgress": {
      const started = clones.get(String(params["id"]));
      if (started === undefined) return { result: {} };
      const done = Math.min(1, (Date.now() - started) / CLONE_MS);
      const objects = Math.round(done * 4812);
      return {
        result: {
          progress: `Receiving objects:  ${Math.round(done * 100)}% (${objects}/4812), ${(done * 38.6).toFixed(2)} MiB | 6.20 MiB/s`,
        },
      };
    }
    case "repo/clone": {
      const id = String(params["id"]);
      clones.set(id, Date.now());
      cloned.add(`${hostId}:${path}`);
      setTimeout(() => clones.delete(id), CLONE_MS);
      const repo = db.repos.find((r) => r.path === path) ?? {
        id,
        name: path.split("/").at(-1)!,
        path,
        createdAt: now(),
      };
      return { result: { repo }, ms: CLONE_MS };
    }
    case "repo/add":
      return device?.repos &&
        !device.repos(db.repos).some((r) => r.path === path) &&
        !cloned.has(`${hostId}:${path}`)
        ? { error: fail(`${path} doesn't exist on this host.`, "notARepository") }
        : undefined;
    case "host/folders":
      return device?.os === "windows" && String(params["path"]).startsWith("/")
        ? { error: fail(`Can't open ${path}: The system cannot find the path specified.`) }
        : undefined;
  }
  return undefined;
}

const delay = <T>(value: T, ms = 40) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
const noop = () => {};

let localName = "macbook";
const localNameListeners = new Set<(name: string) => void>();
const connectionListeners = new Set<(hostId: string, state: ConnectionState) => void>();

// `#accountmove=<step>` shows the move to production accounts (PLX-1465) at that step: `signin`
// asks for the sign-in, `moving` has one computer moved and two moving, `waiting` has one waiting
// for the next try, and `done` is the end.
const moveDemo = new URLSearchParams(location.hash.slice(1)).get("accountmove");
const moveSteps: Record<string, AccountMove> = {
  signin: { signedIn: false, moved: [], moving: [], waiting: [], done: false },
  moving: {
    signedIn: true,
    moved: ["MacBook Pro"],
    moving: ["Mac mini", "Windows laptop"],
    waiting: [],
    done: false,
  },
  waiting: {
    signedIn: true,
    moved: ["MacBook Pro", "Mac mini"],
    moving: [],
    waiting: ["Windows laptop"],
    done: false,
  },
  done: {
    signedIn: true,
    moved: ["MacBook Pro", "Mac mini", "Windows laptop"],
    moving: [],
    waiting: [],
    done: true,
  },
};

// `#update` makes the app one that updates, for Settings > About's updates card (PLX-1522): a
// check takes a second and finds nothing. `#update=available` finds a release, which the next
// press downloads; `#update=failed` fails the check; `#update=unsupported` is a build that can't
// update; `#update=dev` is a `pnpm dev` checkout behind main, which Update refuses to move.
const updateDemo = new URLSearchParams(location.hash.slice(1)).get("update");
let updateState: UpdateState =
  updateDemo === "unsupported"
    ? { note: "Updates work only in the AppImage.", unsupported: true }
    : updateDemo === "dev"
      ? { ready: "3 commits to apply" }
      : {};
const updateListeners = new Set<(state: UpdateState) => void>();
function setUpdateState(state: UpdateState) {
  updateState = state;
  for (const listener of updateListeners) listener(state);
}

/** `update` as main's updater answers it: installs, else downloads, else checks. */
async function demoUpdate(): Promise<string> {
  const { available, ready, progress } = updateState;
  if (updateDemo === "dev")
    return delay("Update follows main, but this checkout is on feature/PLX-1522.", 1000);
  if (ready) return `Restarting to install Parallax ${available?.version}…`;
  if (available) {
    if (progress === undefined)
      void (async () => {
        for (let percent = 0; percent < 100; percent += 20) {
          setUpdateState({ available, progress: percent });
          await delay(undefined, 400);
        }
        setUpdateState({ available, ready: `Parallax ${available.version} to install` });
      })();
    return `Downloading Parallax ${available.version}…`;
  }
  await delay(undefined, 1000);
  if (updateDemo === "failed") {
    const note = "Can't reach GitHub to check for updates.";
    setUpdateState({ note });
    return note;
  }
  if (updateDemo !== "available") return "Up to date";
  const version = "2611.20000.10000-nightly";
  setUpdateState({
    available: {
      version,
      notes: "• Check for updates from Settings > About",
      url: `https://github.com/ryan-stoffel/parallax/releases/tag/v${version}`,
    },
  });
  return `Parallax ${version} is available`;
}

function setCursor(id: string, signedIn: boolean) {
  db.providers = db.providers.map((x) =>
    x.instance.id === id
      ? { ...x, signedIn, account: signedIn ? "ryan@example.com" : undefined }
      : x,
  );
}

// The folders the add palette browses: a home folder and what's under Developer.
const folderTree: Record<string, string[]> = {
  [HOME]: [
    "Applications",
    "Desktop",
    "Developer",
    "Documents",
    "Downloads",
    "Library",
    "Movies",
    "Music",
    "Pictures",
  ],
  [`${HOME}/Developer`]: ["personal", "work"],
  [`${HOME}/Developer/personal`]: ["parallax", "photon", "dotfiles"],
};
/** The folders in `input`, which may start with `~`, from `folderTree`. */
const listing = (input: string) => {
  const dir = expand(input);
  return {
    path: dir,
    folders: (folderTree[dir] ?? []).map((name) => ({ name, path: `${dir}/${name}` })),
  };
};
const expand = (p: string) => p.replace(/^~(?=\/|$)/, HOME).replace(/\/+$/, "") || "/";

// The terminal app Settings > General chose, once Choose… is clicked.
let mockTerminal: string | null = "Ghostty";

function ago(minutes: number) {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

export const mockBridge: ParallaxBridge = {
  platform: "darwin",
  version: () => delay("0.0.0-preview"),
  setThemeSource: noop,
  setZoom: (factor) => {
    document.documentElement.style.zoom = String(factor);
  },
  zoomed: noop,
  onFullScreen: () => () => {},
  pickFolder: () => delay(`${HOME}/Developer/personal/new-repo`),
  listFolders: (input) => delay(listing(input)),
  createRepo: (name) => delay({ path: `${HOME}/.parallax/projects/${name}` }, 400),
  copyPicture: () => delay(undefined),
  onBrowser: () => () => {},
  extensions: () => delay([]),
  installExtension: () => delay("Extensions need the desktop app."),
  loadUnpackedExtension: () => delay(undefined),
  removeExtension: () => delay(undefined),
  onExtensionsChanged: () => () => {},
  selectBrowserTab: () => {},
  localhostPartition: () => delay("persist:localhost-preview"),
  localhostState: () => delay("open"),
  claimSupportAsk: async () => true,
  clearBrowsingData: () => delay(undefined),
  downloads: () => delay([]),
  onDownloads: () => () => {},
  googleAccount: () => delay(undefined),
  siteIcon: () => delay(undefined),
  onGoogleAccount: () => () => {},
  downloadAction: () => {},
  setDownloadPrefs: () => {},
  updatable: updateDemo !== null,
  firstRun: onboarding,
  locale: undefined,
  setLanguage: () => {},
  update: demoUpdate,
  onUpdateState: (listener) => {
    listener(updateState);
    updateListeners.add(listener);
    return () => updateListeners.delete(listener);
  },

  request<M extends RendererMethod>(
    hostId: string,
    method: M,
    params: ParallaxRequests[M]["params"],
  ): Promise<HostResponse<ParallaxRequests[M]["result"]>> {
    // A LAN computer runs nothing in the preview, but shows this one's settings and devices.
    if (isLanHost(hostId) && !lanSettings.has(method))
      return delay({
        result: { repos: [], threads: [], runs: [], orchestrators: [], seq },
        logId: LOG_ID,
      } as unknown as HostResponse<Result<M>>);
    if (hostId !== LOCAL && !isLanHost(hostId) && !deviceOf(hostId)?.parallax)
      return delay({ error: fail(`no host has id ${hostId}`) } as HostResponse<Result<M>>);
    const clone = cloneRequest(hostId, method, params as Record<string, unknown>);
    if (clone)
      return delay(
        ("error" in clone
          ? { error: clone.error }
          : { result: structuredClone(clone.result), logId: LOG_ID }) as HostResponse<Result<M>>,
        "ms" in clone ? clone.ms : 40,
      );
    if (hostId !== LOCAL && !isLanHost(hostId)) {
      const own = deviceRequest(hostId, method, params as Record<string, unknown>);
      if (own)
        return delay({ result: structuredClone(own), logId: LOG_ID } as HostResponse<Result<M>>);
      // A thread started on a device runs there, as plxd would have it.
      if (method === "thread/start") deviceRuns.set((params as { runId: string }).runId, hostId);
    } else if (method === "thread/list" || method === "agent/list") {
      // This computer's own threads: the fixtures', less the ones the devices run.
      const all = handlers[method]!(params as never) as { threads?: Thread[]; runs?: AgentRun[] };
      const mine = <T extends { id: string }>(list?: T[]) =>
        list?.filter((x) => hostOf(x.id) === LOCAL);
      return delay({
        result: structuredClone({
          ...all,
          ...(all.threads && { threads: mine(all.threads) }),
          ...(all.runs && { runs: mine(all.runs) }),
        }),
        logId: LOG_ID,
      } as HostResponse<Result<M>>);
    }
    const handler = handlers[method] as Handler<M> | undefined;
    if (!handler) {
      console.warn("preview: unhandled", method, params);
      return delay({
        error: { code: -32601, message: `The preview doesn't fake ${method}.` },
      } as HostResponse<Result<M>>);
    }
    let answer: Result<M> | RpcError;
    try {
      answer = handler(params);
    } catch (e) {
      console.error("preview: handler threw", method, e);
      answer = fail(String(e));
    }
    // A copy, so the renderer never holds the mock's own objects.
    const response = isError(answer)
      ? { error: answer }
      : { result: structuredClone(answer), logId: LOG_ID };
    // plxd runs ccusage and pages Cursor's API for usage/daily, which takes a second or two.
    // plxd reads claude.ai's sessions through Claude Code for thread/importable's remote.
    const slow =
      method === "usage/daily" ||
      (method === "thread/importable" && (params as { remote?: boolean }).remote);
    return delay(response as HostResponse<Result<M>>, slow ? 1800 : 40);
  },

  subscribe(hostId: string, params: SubscribeParams, listener: (m: SubscriptionMessage) => void) {
    if (hostId !== LOCAL && !deviceOf(hostId)) return noop;
    // As plxd refuses it (PLX-455).
    if (!params.project && (params.run || params.shell)) {
      setTimeout(() => listener({ type: "error", error: fail("run and shell need a project") }));
      return noop;
    }
    const entry: Listener = {
      id: `sub-${++subscriptions}`,
      host: hostId,
      view: (logged) => (logged.project === params.project ? logged : undefined),
      after: params.after,
      listener,
    };
    listeners.add(entry);
    return () => listeners.delete(entry);
  },
  // A snapshot from the fixtures, then the events emitted after it.
  watch(hostId: string, params: WatchParams, listen: (m: never) => void) {
    // Each overload's listener takes its own snapshot's type.
    const listener = listen as (m: WatchMessage) => void;
    const own = (id: string) => hostOf(id) === hostId;
    const thread = "threadId" in params ? params.threadId : undefined;
    let snapshot: ShellSnapshot | ThreadSnapshot;
    if (thread === undefined) {
      const known = hostId === LOCAL || !!deviceOf(hostId);
      const runs = known ? db.runs.filter((r) => own(r.id)) : [];
      snapshot = {
        seq,
        orchestrators: hostId === LOCAL ? db.orchestrators : [],
        repos: known ? (deviceOf(hostId)?.repos?.(db.repos) ?? db.repos) : [],
        threads: known ? db.threads.filter((t) => own(t.id)) : [],
        runs,
        groups: hostId === LOCAL ? threadGroups : [],
        requests: waiting(runs.map((r) => r.id)),
        waiting: runs.flatMap((r) =>
          background.get(r.id)?.length || watching.get(r.id)?.length
            ? [{ runId: r.id, background: background.get(r.id), watching: watching.get(r.id) }]
            : [],
        ),
      };
    } else {
      const run = runOf(thread);
      if (!run) {
        setTimeout(() =>
          listener({ type: "error", error: fail(`no run ${thread}`, "runNotFound") }),
        );
        return noop;
      }
      snapshot = {
        seq,
        thread: run,
        runs: queued.get(thread) ?? [],
        events: logs.get(thread) ?? [],
        more: false,
        requests: [],
        background: background.get(thread) ?? [],
        watching: watching.get(thread) ?? [],
      };
    }
    const entry: Listener = {
      id: `sub-${++subscriptions}`,
      host: hostId,
      view: (logged) =>
        thread === undefined
          ? shellView(logged)
          : "runId" in logged.event && logged.event.runId === thread
            ? logged
            : undefined,
      after: seq,
      listener,
    };
    listeners.add(entry);
    setTimeout(() => listener({ type: "snapshot", snapshot: structuredClone(snapshot) }), 40);
    return () => listeners.delete(entry);
  },
  connectionState: (hostId) =>
    stopShown && hostId === "account:mac-mini"
      ? delay(
          {
            status: "failed",
            retrying: location.hash.includes("stopretry"),
            error: {
              reason: "exited",
              message: stopText(stopShown, "mac-mini") ?? "plxd dial exited with code 1.",
              attempt: { id: "f4092b4cdb1cc945", ...stopShown },
            },
          } as ConnectionState,
          10,
        )
      : hostId === "account:old-thinkpad"
        ? delay(
            {
              status: "failed",
              retrying: false,
              error: { reason: "incompatibleProtocol", message: "plxd 2611.1 is too old." },
            } as ConnectionState,
            10,
          )
        : accounts.some((a) => a.id === hostId && a.access)
          ? delay({ status: "connecting" }, 10)
          : hostId === LOCAL ||
              deviceOf(hostId) ||
              isLanHost(hostId) ||
              accounts.some((a) => a.id === hostId)
            ? delay(connected, 10)
            : Promise.reject(new Error(`no host ${hostId}`)),
  onConnectionState: (listener) => {
    connectionListeners.add(listener);
    return () => connectionListeners.delete(listener);
  },
  retry: () => delay(undefined),
  onHostUpdate: () => () => {},
  retryHostUpdate: () => delay(undefined),
  updateHostNow: () => delay(undefined),

  hosts: () => delay([...lan.hosts]),
  sshSuggestions: () => delay(["mac-mini", "devbox", "100.87.92.42", "github.com"]),
  onHosts: (listener) => {
    hostsListeners.add(listener);
    return () => hostsListeners.delete(listener);
  },
  onLocalName: (listener) => {
    listener(localName);
    localNameListeners.add(listener);
    return () => localNameListeners.delete(listener);
  },
  renameLocal: (name) => {
    localName = name.trim() || "macbook";
    for (const l of localNameListeners) l(localName);
    return delay(undefined);
  },
  saveHost: () => delay("Hosts can't be added in the preview."),
  removeHost: (id) => {
    lan.hosts = lan.hosts.filter((h) => h.id !== id);
    for (const l of hostsListeners) l([...lan.hosts]);
    return delay(undefined);
  },
  installPlxd: () => delay("plxd can't be installed in the preview."),
  discoverLan: () => delay([{ id: "0", name: "studio" }], 900),
  pairLan: async (target, code) => {
    await delay(undefined, 600);
    if (code.replace(/[\s-]/g, "").length !== 6)
      return "That code is wrong, used, or expired. Check it, or make a new one on the other computer.";
    const first = "address" in target ? target.address : "192.168.1.31";
    lan.hosts.push({ id: "lan:studio", name: "studio", routes: [first, "100.74.190.83"] });
    for (const l of hostsListeners) l([...lan.hosts]);
    return undefined;
  },
  localWebUrls: async () => ["https://192.168.1.31:7341"],
  registerRelay: () => delay(undefined, 400),
  relayHosts: () =>
    delay(
      location.hash.includes("here=full")
        ? Array.from({ length: 10 }, (_, i) => ({
            hostId: `full-${i}`,
            name: `computer-${i + 1}`,
            online: i < 3,
            thisComputer: false,
          }))
        : familyShown
          ? // The family's computers are the account's, under the ids their devices carry.
            [
              ...relayHosts.filter((h) => h.thisComputer),
              ...accounts.map((d) => ({
                hostId: d.id.slice("account:".length),
                name: d.name,
                online: d.access?.step !== "offline",
                thisComputer: false,
              })),
            ]
          : [...relayHosts],
      300,
    ),
  removeRelayHost: (hostId) => {
    relayHosts = relayHosts.filter((h) => h.hostId !== hostId);
    return delay([...relayHosts], 300);
  },
  checkRelay: () =>
    delay({ roundTripMs: 84, diagnostics: "Parallax connection check\nResult: passed\n" }, 400),

  onConnect: (listener) => {
    listener({ ...connect });
    connectListeners.add(listener);
    return () => connectListeners.delete(listener);
  },
  setConnect: async (on) => {
    await delay(undefined, 300);
    connect.on = on;
    connectChanged();
    return undefined;
  },
  onDevices: (listener) => {
    listener(deviceHosts());
    deviceListeners.add(listener);
    return () => deviceListeners.delete(listener);
  },
  saveDevice: (hostId, look) => {
    if (hostId === LOCAL) {
      if (look.icon) connect.icon = look.icon;
    } else
      void mockBridge.request(hostId, "host/settings/set", {
        deviceName: look.name,
        deviceIcon: look.icon,
      });
    connectChanged();
    return delay(undefined);
  },
  setDeviceEnabled: (hostId, enabled) => {
    const device = deviceOf(hostId);
    if (device) Object.assign(device, { off: !enabled, removed: false });
    connectChanged();
    return delay(undefined);
  },
  editRoutes: async () => undefined,
  removeDevice: (hostId) => {
    const device = deviceOf(hostId);
    if (device) device.removed = true;
    connectChanged();
    return delay<string | undefined>(undefined);
  },
  discoverAccount: () => delay(undefined),
  enterSetupCode: async (hostId, code) => {
    await delay(undefined, 600);
    const computer = accounts.find((a) => a.id === hostId);
    if (code !== "482913" || !computer)
      return "That code is wrong, used, or expired. Check it, then type it again.";
    delete computer.access;
    connectChanged();
    return undefined;
  },
  showSetupCode: () => {
    lan.on = true;
    lan.relay = true;
    return delay(
      { code: "482913", expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() },
      700,
    );
  },
  onSetupApproved: (listener) => {
    setupApprovedListeners.add(listener);
    return () => setupApprovedListeners.delete(listener);
  },
  askAgain: () => delay(undefined),
  onKeyStanding: () => () => {},
  onLocalNetwork: (listener) => {
    const lanParam = familyShown ? familyParam("lan") : undefined;
    listener(lanParam === "service" || lanParam === "denied" ? lanParam : "unknown");
    localNetworkListeners.add(listener);
    return () => localNetworkListeners.delete(listener);
  },
  startServiceNow: async () => {
    await delay(undefined, 900);
    for (const l of localNetworkListeners) l("allowed");
    return undefined;
  },
  openLocalNetworkSettings: () => delay(undefined),
  finishSignIn: async () => {
    await delay(undefined, 1500);
    for (const device of accounts) if (device.access?.step === "finishSignIn") delete device.access;
    connectChanged();
    for (const listener of profileListeners) listener(profile);
    return undefined;
  },
  // `joins` for one device a few seconds in, `joins2` for a phone with it, `joins50` for 50, and
  // with `still`, one that a computer still lets in after Remove.
  onDeviceJoined: (listener) => {
    joinedListeners.add(listener);
    listener([...joined]);
    return () => joinedListeners.delete(listener);
  },
  closeJoined: async (ids) => {
    for (const id of ids) {
      const at = joined.findIndex((j) => j.id === id);
      if (at >= 0) joined.splice(at, 1);
    }
    for (const each of joinedListeners) each([...joined]);
  },
  removeJoined: async (id) => {
    await delay(undefined, 500);
    const at = accounts.findIndex((a) => a.id === `account:ryans-${id}`);
    if (at >= 0) accounts.splice(at, 1);
    connectChanged();
    const open = joined.findIndex((j) => j.id === id);
    // `still`: a computer that's offline hasn't heard, and `stilllong` for three with a long name.
    const still = location.hash.includes("stilllong")
      ? ["mac-mini", "Ryan's MacBook Pro 16-inch (work)", "studio"]
      : location.hash.includes("still")
        ? ["mac-mini"]
        : undefined;
    if (open >= 0 && still) joined[open] = { ...joined[open]!, still };
    else if (open >= 0) joined.splice(open, 1);
    for (const each of joinedListeners) each([...joined]);
    // `unheard`: a computer that's offline couldn't say.
    return { unheard: location.hash.includes("unheard") ? ["studio"] : [] };
  },
  startOver: () => delay(undefined),
  answerCompare: () => delay(undefined),
  deviceKey: () => delay(undefined),
  turnOnReach: (hostId) => {
    const device = deviceOf(hostId);
    if (device) device.reach = true;
    return delay(undefined, 400);
  },
  revokeDevice: (id) => {
    lan.sessions = lan.sessions.filter((s) => s.id !== id);
    return delay({ sessions: lan.sessions, listening: lan.on, pairing: false });
  },
  makeDeviceReadOnly: (id) => {
    lan.sessions = lan.sessions.map((s) => (s.id === id ? { ...s, readOnly: true } : s));
    return delay({ sessions: lan.sessions, listening: lan.on, pairing: false });
  },
  onAccessRequests: (listener) => {
    listener([...accessRequests]);
    accessListeners.add(listener);
    return () => accessListeners.delete(listener);
  },
  answerAccess: async (id) => {
    await delay(undefined, 400);
    accessRequests = accessRequests.filter((r) => r.id !== id);
    for (const l of accessListeners) l([...accessRequests]);
    return undefined;
  },
  browserLink: () =>
    delay({
      link: "https://app.parallax.codes/#connect=tX7O-_vCPIBZoydFYwEZwysPFXJgEwKcg_pLNX-XhFE",
    }),
  // The preview makes no secret: Copy link puts a made-up one on the clipboard.
  shareWithGuest: (_hostId, threadId, canSuggest) => {
    if (!hosted.on) return delay("Parallax on the web is off on this computer.");
    const now = Date.now();
    const link: GuestLink = {
      id: `link-${now}`,
      threadId,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 24 * 3_600_000).toISOString(),
      ...(canSuggest && { canSuggest }),
    };
    hosted.links = [...hosted.links.filter((each) => each.threadId !== threadId), link];
    return delay(link);
  },
  copyGuestLink: async (link) => {
    await navigator.clipboard?.writeText(`https://app.parallax.codes/g#preview.${link}.secret`);
    return true;
  },
  forgetGuestLink: async () => {},

  acpRegistry: () => delay([]),

  openTerminal: (id, target) => {
    // A thread's setup script (PLX-650) shows what a failed install leaves in its shell.
    if ("terminalId" in target && target.terminalId) {
      for (const [i, data] of fakeSetup.entries())
        later(80 * (i + 1), () => terminalListeners.get(id)?.({ type: "data", data }));
      return delay(undefined);
    }
    if (!("connect" in target)) return delay("Terminals don't run in the preview.");
    const device = tailnet.find((d) => d.ip === target.connect.device)!;
    let wait = 0;
    for (const [data, ms] of fakeAdd(device, target.connect.user)) {
      wait += ms;
      later(wait, () => terminalListeners.get(id)?.({ type: "data", data }));
    }
    later(wait + 300, () => {
      device.parallax = true;
      connectChanged();
      terminalListeners.get(id)?.({ type: "exit", exitCode: 0 });
    });
    return delay(undefined);
  },
  install: () => delay("Installs don't run in the preview."),
  terminalInput: noop,
  resizeTerminal: noop,
  closeTerminal: noop,
  onTerminal: (id, listener) => {
    terminalListeners.set(id, listener);
    return () => terminalListeners.delete(id);
  },
  openDeviceStream: () => delay("Devices don't stream in the preview."),
  sendDeviceStream: noop,
  closeDeviceStream: noop,

  openTargets: (hostId) =>
    delay(
      hostId !== LOCAL
        ? [
            { target: "cursor" as const, name: "Cursor" },
            { target: "vscode" as const, name: "VS Code" },
            ...(mockTerminal ? [{ target: "terminal" as const, name: mockTerminal }] : []),
          ]
        : [
            { target: "vscode" as const, name: "VS Code" },
            { target: "cursor" as const, name: "Cursor" },
            { target: "zed" as const, name: "Zed" },
            { target: "xcode" as const, name: "Xcode" },
            { target: "files" as const, name: "Finder" },
            ...(mockTerminal ? [{ target: "terminal" as const, name: mockTerminal }] : []),
          ],
    ),
  openFolder: () => delay(undefined),
  sshDestination: () => delay("ryan@100.64.0.2"),
  setSshDestination: () => delay(undefined),
  showFile: () => delay(undefined),
  terminalApp: () => delay(mockTerminal),
  terminalApps: () =>
    delay([
      { path: "/Applications/Ghostty.app", name: "Ghostty" },
      { path: "/System/Applications/Utilities/Terminal.app", name: "Terminal" },
    ]),
  selectTerminalApp: (path) =>
    delay((mockTerminal = path.includes("Ghostty") ? "Ghostty" : "Terminal")),
  command: () =>
    delay({ state: "missing" as const, path: "/usr/local/bin/parallax", onPath: true }),
  installCommand: () => delay(null),
  removeCommand: () => delay(null),

  onProfile: (listener) => {
    profileListeners.add(listener);
    if (familyHere === "expired") localStorage.setItem("parallax.account", "in");
    if (familyHere === "signedout") localStorage.setItem("parallax.account", "out");
    const unfinished = /unfinished|finish/.test(location.hash) || undefined;
    listener(
      !signedInSince &&
        (onboarding || /signedout|moved/.test(location.hash) || familyHere === "expired")
        ? null
        : { ...profile, unfinished },
    );
    return () => profileListeners.delete(listener);
  },
  accountMoved: () => delay(location.hash.includes("moved")),
  // The browser's sign-in, done a moment later.
  onAccountMove: (listener) => {
    const step = moveDemo && moveSteps[moveDemo];
    if (step) setTimeout(() => listener(step), 500);
    return () => {};
  },
  onConnectNotice: (listener) => {
    listener(
      familyHere === "outage"
        ? "relay"
        : familyHere === "paused"
          ? "paused"
          : familyHere === "dropped"
            ? "notListed"
            : null,
    );
    return () => {};
  },
  onRelayUsage: () => () => {},
  signIn: async () => {
    await delay(undefined, 1500);
    if (familyShown) {
      lan.on = true;
      lan.relay = true;
      familyArrives();
    }
    signedInSince = true;
    for (const listener of profileListeners) listener(profile);
    return undefined;
  },
  editProfile: () => delay(undefined),
  signOut: () => delay(undefined),

  storage: () =>
    delay([
      {
        id: "history",
        name: "Thread history",
        folder: `${HOME}/.parallax`,
        bytes: 48_211_000,
      },
      {
        id: "worktrees",
        name: "Worktrees",
        folder: `${HOME}/.parallax/worktrees`,
        bytes: 1_204_000_000,
      },
      { id: "logs", name: "Logs", folder: `${HOME}/.parallax/logs`, bytes: 9_820_000 },
      {
        id: "app",
        name: "App data",
        folder: `${HOME}/.parallax/desktop`,
        bytes: 31_400_000,
      },
      { id: "cache", name: "Cache", folder: `${HOME}/Library/Caches/Parallax`, bytes: 112_000_000 },
    ]),
  showFolder: () => delay(undefined),
  clearCache: () => delay(undefined),
};

/** For the console: the mock's state, to poke at while looking at the preview. */
export const previewState = {
  /** A computer signs in to the account, as Add a computer would find it. 482913 is its code. */
  addAccountComputer(name: string, offline = false) {
    accounts.push({
      id: `account:${name}`,
      name,
      icon: "server",
      detected: "server",
      hostName: name,
      enabled: true,
      access: offline ? { step: "needsCode", offline: true } : { step: "needsCode" },
    });
    connectChanged();
  },
  /** Another computer types this computer's setup code. */
  approveSetup(name: string) {
    for (const listener of setupApprovedListeners) listener(name);
  },
  db,
  logs,
  repoPath: PARALLAX_PATH,
  /** Starts a thread on a Connect device, as if someone started it there. */
  startOnDevice(hostName: string, title: string, prompt: string, backend = "codex") {
    const device = tailnet.find((d) => d.hostName === hostName)!;
    const runId = crypto.randomUUID();
    deviceRuns.set(runId, deviceId(device));
    handlers["thread/start"]!({
      runId,
      prompt,
      title,
      repo: db.repos.find((r) => !r.scratch)!.id,
      account: { kind: "subscription", backend },
    });
  },
};

// `#family`: Require approval for new devices (PLX-1798), each computer's own. `approval` turns it
// on for this computer alone, as an update does for one with a read-only device, and `mixed` for
// another computer alone.
if (familyShown) {
  const base = mockBridge.request.bind(mockBridge);
  const approval: Record<string, boolean> = {
    [LOCAL]: location.hash.includes("approval"),
    "account:studio": location.hash.includes("mixed"),
    "account:mac-mini": false,
  };
  if (approval[LOCAL])
    lan.sessions.push({
      id: "s-old",
      name: "Old ThinkPad",
      createdAt: "2026-10-02T18:04:00Z",
      readOnly: true,
    });
  mockBridge.request = (async (hostId: string, method: string, params: object) => {
    const settings = hostId in approval && method.startsWith("host/settings/");
    // An account computer answers its settings as this one does, but for the switch below.
    const answer = await (base as (...args: unknown[]) => Promise<object>)(
      settings ? LOCAL : hostId,
      method,
      settings && hostId !== LOCAL ? {} : params,
    );
    if (!settings || !("result" in answer)) return answer;
    const { requireApproval } = params as { requireApproval?: boolean };
    if (method === "host/settings/set" && requireApproval !== undefined)
      approval[hostId] = requireApproval;
    return { result: { ...(answer.result as object), requireApproval: approval[hostId] } };
  }) as typeof base;
}
