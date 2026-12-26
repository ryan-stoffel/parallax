import { t } from "i18next";
import {
  Ellipsis,
  ChevronLeft,
  Cloud,
  ChevronRight,
  FileSearch,
  FolderGit2,
  FolderPlus,
  GitFork,
  GitPullRequest,
  ChartColumn,
  Palette,
  Settings as SettingsIcon,
  SquareDashed,
  Stethoscope,
  SquarePen,
  SunMoon,
  TextSearch,
  Maximize2,
  MessageCircleQuestion,
  Minimize2,
  PanelBottom,
  PanelRight,
  Settings,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type SetStateAction,
} from "react";
import { Trans } from "react-i18next";
import { flushSync } from "react-dom";

import type { InboxItem, PreviewTab, Repo, RepoId, Thread } from "../protocol/generated/protocol";
import { notify } from "./notifications";
import { type RepoAction } from "./Actions";
import { AddDialog, type AddDialogHandle } from "./AddDialog";
import { CrashScreen } from "./Crash";
import { CommandMenu, type CommandMenuHandle, type MenuItem } from "./CommandMenu";
import { AgentChat } from "./AgentChat";
import { AccountPrompts } from "./AccountPrompts";
import { ChangesPanel, type ChangesRequest } from "./ChangesPanel";
import { ChildPill } from "./ChildPill";
import { ClaudeLogo } from "./logos";
import { useAnswers } from "./Approval";
import { AskCard, type Ask } from "./AskCard";
import {
  offlineReason,
  useRealConnections,
  useForgetRemoved,
  useShownConnection,
} from "./ConnectionStatus";
import { FileTabs } from "./FileEditor";
import { FilesPanel } from "./FilesPanel";
import { openFilesOf } from "./openFiles";
import { askedBy, useInbox, waitsOnAnswer } from "./Inbox";
import { fill, isQuestion, questionsOf } from "./questions";
import { PanelThread } from "./PanelThread";
import { NewThread } from "./NewThread";
import { DevicePanel } from "./DevicePanel";
import { DocumentView } from "./DocumentView";
import type { DocRef } from "./documents";
import { doctorDraft, drafts, freshDraftId } from "./drafts";
import { OpenDocumentContext } from "./FileCards";
import { panelMax, panelSizes, panelWidths, RAIL_WIDTH, SIDEBAR_MIN } from "./PanelResize";
import {
  NewThreadPicker,
  type NewThreadPickerHandle,
  type PickerOrchestrator,
} from "./NewThreadPicker";
import { Notifications } from "./notifications";
import { Onboarding } from "./Onboarding";
import { Splash } from "./Splash";
import { useOnboarding } from "./firstRun";
import { localId, useHosts, type Host } from "./hosts";
import { useProviderLink } from "./linkedProviders";
import { iconImageBytes } from "./images";
import { useRepoLogos } from "./repoLogos";
import type { ComposerUsageData } from "./ComposerUsage";
import { ThreadDetails, ThreadDetailsButton, useThreadDetails } from "./ThreadDetails";
import { useOrchestratorAgents } from "./OrchestratorAgents";
import { useOrchestratorContext } from "./ContextPanel";
import { ContextView } from "./ContextView";
import { OrchestratorChat } from "./OrchestratorChat";
import type { JustGiven } from "./OrchestratorWelcome";
import { makingHere, useMade, useOrchestratorsMade } from "./orchestratorMade";
import { uuidv7 } from "./uuidv7";
import type { Orchestrator } from "../protocol/generated/protocol";
import { linkedPr, PullRequestList, PullRequestView, usePullRequests } from "./PullRequests";
import { icons } from "./icons";
import { switchIssuesView } from "./issuePrefs";
import { draftGroup, issueDraft } from "./issues";
import { IssuesPage } from "./IssuesPage";
import { PullRequestsPage } from "./PullRequestsPage";
import { NewChatProject, ProjectsPage } from "./ProjectsPage";
import { projectEntries, projectsBeta, useProjectsOn, type ProjectEntry } from "./projectList";
import {
  pinnedProjects,
  setSidebarView,
  sidebarView,
  togglePinnedProject,
  toggleSidebar,
} from "./sidebarPrefs";
import { SidebarToggle } from "./SidebarToggle";
import { RunTargetMenu } from "./RunTargetMenu";
import { ThreadBar } from "./ThreadBar";
import { ProjectContext, ProjectHeader, ProjectThreads } from "./ProjectHome";
import { UsagePage } from "./UsagePage";
import type { PrEntry } from "./pullRequestSearch";
import { SettingsDialog } from "./Settings";
import {
  OrchestratorSettingsDialog,
  type OrchestratorSettingsHandle,
} from "./OrchestratorSettingsDialog";
import { ThreadQuestion, ThreadsPanel, waitingCount } from "./ThreadsPanel";
import { ConnectAfterSignIn } from "./settings/ParallaxConnectSettings";
import { SidePanel } from "./SidePanel";
import { browserSettingsAsked } from "./browserSettings";
import { anchorOf } from "./settings/search";
import type { NativeSubagent } from "./Subagents";
import { attentionOf } from "./attention";
import { runState } from "./RunState";
import { WorkingMark } from "./AttentionMark";
import { plainTitle } from "./childThreads";
import {
  useAccountAlarms,
  useAccountMoveNotices,
  useConnectNotices,
  useRelayCapNotices,
  useConnectionAlarms,
  useOutdatedAlarms,
  useHostUpdateAlarms,
  useNeedsYouAlarm,
  useSnoozeAlarms,
  useThreadAlarms,
} from "./alarms";
import {
  ProjectIcon,
  RepoIcon,
  SharedRepoIcons,
  Sidebar,
  ThreadList,
  type ProjectMenuHandle,
} from "./Sidebar";
import { behaviorPrefs, newThreadPrefs } from "./prefs";
import { useThemePreference } from "./theme";
import type { OtherComputer, ThreadLinks } from "./threadContext";
import { currentAppearance, setAppearance, uiSizes, useAppearanceEffects } from "./appearance";
import { folderOf, runInDrawer, TerminalDrawer, TerminalPool, useDeleted } from "./ThreadTerminal";
import {
  asksOf,
  groupOf,
  groupThreads,
  emptyThreads,
  idleThreads,
  lacksRepo,
  isRepository,
  lineageOf,
  noRepo,
  orchestratorRuns,
  otherRepos,
  repoless,
  sharedRepoIcons,
  rootOf,
  threadOrchestrators,
  titleOf,
  useThreads,
  type ForkChoice,
  type ThreadsView,
} from "./threads";
import { cloneOnto, type CloneAsk } from "./clone";
import { isRunning, kindOf } from "./transcript";
import { isRemoteControl, useRemoteControl } from "./remoteControl";
import { keptRemoteControl, MoveRemoteControl } from "./MoveRemoteControl";
import { appShortcut, Breadcrumb, IconButton, TopBar, type Crumb } from "./ui";
import { useUpdateAlarms } from "./Update";
import { tileCommands } from "./keybindings";
import type { Leave } from "./settings/leaving";
import { rectOf } from "./splitLayout";
import { SplitTiles } from "./SplitTiles";
import type { TabItem } from "./ThreadTabs";
import {
  activeTab,
  closeHostTabs,
  closeTab,
  focusedPane,
  moveTab,
  moveToZone,
  navigate,
  oneTabEach,
  openBeside,
  openInTab,
  openInZone,
  placeView,
  removeThread,
  selectTab,
  shownTab,
  startWorkspace,
  stepTab,
  threadOf,
  threadTabs,
  type ThreadTab,
  type Workspace as Panes,
} from "./tabState";
import { draggedThread, tabDragType, threadDragType } from "./threadDrag";

/**
 * The main pane: an orchestrator's chat, with `agentId` the thread of its that its side panel has
 * open (0112), a thread (its id is its run's; `started` when New Thread just started it, until anything else is
 * selected; `subagent` when one of its agent's own subagents is open, by its call's id; `pr` when
 * its sidebar row's PR chip opened it, which shows that pull request in the side panel, or without
 * a `url` the thread's Pull requests list), a new
 * thread in a sidebar group (`threads.ts`; with no group, it's the first repository's; `draft` when
 * it reopens one, by id, PLX-788).
 */
export type Selection =
  | { kind: "orchestrator"; orchestratorId: string; agentId?: string }
  | {
      kind: "thread";
      threadId: string;
      started?: boolean;
      subagent?: string;
      pr?: { url?: string };
    }
  | { kind: "new"; groupId?: string; draft?: string; stay?: boolean };

export type SettingsSection =
  | "general"
  | "threads"
  | "appearance"
  | "browser"
  | "keybinds"
  | "accessibility"
  | "providers"
  | "orchestrators"
  | "devices"
  | "projects"
  | "sourceControl"
  | "issueTrackers"
  | "worktrees"
  | "computerUse"
  | "schedules"
  | "secrets"
  | "storage"
  | "parallaxConnect"
  | "connections"
  | "sharing"
  | "beta"
  | "about";

/** What a pane's tabs show for `tab`: a thread waiting on the user or working says so in its icon. */
function tabItem(tab: ThreadTab, { state }: ThreadsView): TabItem {
  const { id, selection } = tab;
  if (selection.kind === "orchestrator") {
    const orchestrator = state.orchestrators.find((o) => o.id === selection.orchestratorId);
    return {
      id,
      title: orchestrator?.name ?? t("Orchestrator"),
      icon: <ProjectIcon icon={orchestrator?.icon} />,
    };
  }
  if (selection.kind === "new") {
    // With no group, it's the first one, as the page's is.
    const groupId = selection.groupId ?? groupThreads(state)[0]?.id;
    const repo = state.repos.find((r) => r.id === groupId);
    return {
      id,
      title: repo?.project ? repo.name : t("New thread"),
      icon: <RepoIcon repo={repo} />,
    };
  }
  const { threadId } = selection;
  const thread = state.threads.find((t) => t.id === threadId);
  const attention = thread && attentionOf(thread, state.runs[threadId], asksOf(state, threadId));
  return {
    id,
    title: state.titles[threadId] ?? t("Thread"),
    icon:
      attention === "needsYou" ? (
        <MessageCircleQuestion aria-label={t("Needs you")} className="text-warning" />
      ) : attention === "working" ? (
        <span className="text-working">
          <WorkingMark />
        </span>
      ) : (
        <RepoIcon repo={state.repos.find((r) => r.id === thread?.repo)} />
      ),
  };
}

/**
 * The app frame: sidebar, then the chat or a page, then the side panel, with Settings floating
 * over them.
 * Views are plain state, not routes: there is nothing to deep-link yet.
 */
export function App() {
  const [theme, setTheme] = useThemePreference();
  const onboarding = useOnboarding();
  useAppearanceEffects(onboarding);
  const hosts = useHosts();
  useProviderLink(hosts);
  // The window's panes and tabs (PLX-1289). The focused pane's shown tab holds the open host and
  // selection. With Settings › Beta's Tabs off, each pane holds one tab, so a view opened in it
  // replaces what it showed.
  const tabsOn = threadTabs.use();
  const [workspace, setTabbedWorkspace] = useState(() => startWorkspace(localId));
  const setWorkspace = useCallback(
    (next: SetStateAction<Panes>) =>
      setTabbedWorkspace((state) => {
        const updated = typeof next === "function" ? next(state) : next;
        return threadTabs.get() ? updated : oneTabEach(updated);
      }),
    [],
  );
  // Turning Tabs off keeps each pane's shown tab. The root's class scopes the classic CSS.
  useEffect(() => {
    if (!tabsOn) setWorkspace((state) => state);
    document.documentElement.classList.toggle("tabs-beta", tabsOn);
  }, [tabsOn, setWorkspace]);
  const { hostId, selection } = activeTab(workspace);
  // The open host, or this computer until a removed one's tabs close, below.
  const host = hosts.find((h) => h.id === hostId) ?? hosts[0]!;
  const setSelection = useCallback(
    (next: Selection) => setWorkspace((state) => navigate(state, activeTab(state).hostId, next)),
    [],
  );
  // The threads opened in this window, oldest first, and where Back and Forward stand (PLX-789).
  const [history, setHistory] = useState<{
    list: { hostId: string; threadId: string }[];
    at: number;
  }>({ list: [], at: -1 });
  // An orchestrator just created on another host, opened once that host is open and lists it: the
  // check below drops an orchestrator selection the open host's list doesn't have.
  const [opening, setOpening] = useState<{ hostId: string; orchestratorId: string }>();
  // The orchestrator the user just made, until they leave it: its greeting names what the form put
  // in before its files are listed, and its composer takes focus.
  const [justMade, setJustMade] = useState<
    JustGiven & { hostId: string; orchestratorId: string }
  >();
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  // The host Set up GitHub opened Source control on (PLX-423).
  const [settingsHost, setSettingsHost] = useState<string>();
  // The setting Settings' search picked last, to scroll to; a new object each pick.
  const [settingsFocus, setSettingsFocus] = useState<{ anchor: string }>();
  // How many times Settings has closed. New thread and an orchestrator's chat read the default
  // account again each time, since it may have changed there.
  const [settingsClosed, setSettingsClosed] = useState({ open: false, count: 0 });
  if (settingsClosed.open !== (settings !== null))
    setSettingsClosed(({ count }) => ({
      open: settings !== null,
      count: settings ? count : count + 1,
    }));
  // The page shown in place of the chat, if any: Projects, Pull requests, Issues, or Usage. Opening a
  // thread closes it.
  const [mainPage, setMainPage] = useState<"projects" | "pullRequests" | "issues" | "usage">();
  // A page takes the whole workspace: the thread's side panel, browser, and terminal drawer stay
  // shut on it, and come back as they were with the thread (PLX-1242, PLX-1271).
  const panelsAllowed = !mainPage;
  // The sidebar's orchestrator menus, which the orchestrators page's cards open (0090).
  const orchestratorMenu = useRef<ProjectMenuHandle>(null);
  const newChatOrchestrator = useRef<HTMLDialogElement>(null);
  const pins = pinnedProjects.use();

  useEffect(() => setMainPage(undefined), [selection]);
  // What Settings has to save or ask about first, while it's open (0112).
  const settingsLeave = useRef<Leave>(null);
  const leaveSettings: Leave = (next) => (settingsLeave.current ?? ((go) => go()))(next);
  const showSettings = (section: SettingsSection, hostId?: string, anchor?: string) => {
    setSettings(section);
    setSettingsHost(hostId);
    setSettingsFocus(anchor ? { anchor } : undefined);
  };
  const openSettings: typeof showSettings = (...to) => leaveSettings(() => showSettings(...to));
  // Settings › Browser, from the browser's menus (Browser.tsx).
  const askedSettings = browserSettingsAsked.use();
  useEffect(() => {
    if (!askedSettings) return;
    openSettings("browser", undefined, askedSettings.title && anchorOf(askedSettings.title));
  }, [askedSettings]);
  // All of the sidebar, a rail of icons, or none of it (0111).
  const sidebarShown = sidebarView.use();
  const sidebarOpen = sidebarShown === "full";
  const rail = sidebarShown === "rail";
  // A hidden sidebar peeks over the workspace while the pointer is at the window's left edge or on
  // it. Undefined until the first peek, so hiding a docked sidebar still slides the workspace with
  // it, then false between peeks, so a peek slides away floating. Docking ends it.
  const [peek, setPeek] = useState<boolean>();
  if (sidebarShown !== "hidden" && peek !== undefined) setPeek(undefined);
  // An orchestrator's menu items, from the sidebar, which holds their dialogs and icon picker. Each
  // shows the sidebar first, since a modal in a hidden sidebar would leave the window inert.
  const orchestratorActions = (entry: ProjectEntry) =>
    (orchestratorMenu.current?.actionsFor(entry) ?? []).map((action) => ({
      ...action,
      run: (square: HTMLElement) => {
        if (sidebarShown === "hidden") flushSync(() => setSidebarView("full"));
        action.run(square);
      },
    }));
  // Whether each chat's side panel is open. Each host's chats stay independent when switching.
  const [openPanels, setOpenPanels] = useState<Record<string, boolean>>({});
  const panelKey = JSON.stringify([
    host.id,
    selection.kind,
    selection.kind === "thread"
      ? selection.threadId
      : selection.kind === "orchestrator"
        ? selection.orchestratorId
        : selection.groupId,
  ]);
  const panelOpen = openPanels[panelKey] ?? false;
  const sidePanelOpen = panelsAllowed && panelOpen;
  const setPanelOpen = (open: boolean) =>
    setOpenPanels((panels) => ({ ...panels, [panelKey]: open }));
  // Full screen is per panel too.
  const [expandedPanels, setExpandedPanels] = useState<Record<string, boolean>>({});
  const panelExpanded = expandedPanels[panelKey] ?? false;
  const setPanelExpanded = (next: boolean) =>
    setExpandedPanels((panels) => ({ ...panels, [panelKey]: next }));
  // The folders whose terminal drawer is open, by key (ThreadTerminal.tsx).
  const [drawers, setDrawers] = useState<ReadonlySet<string>>(new Set());
  // A request to open the Changes view, perhaps on a thread's turn, scrolled to a file.
  const [showChanges, setShowChanges] = useState<ChangesRequest>();
  // A request to open a browser tab in the side panel: an agent's, a page in a new one, or with
  // neither, the last one shown (SidePanel.tsx).
  const [browse, setBrowse] = useState<{ url?: string; agentTab?: string }>();
  // The open thread's agent browser tabs (PLX-639), which plxd lists after each browser tool call.
  const [agentTabs, setAgentTabs] = useState<{ runId: string; tabs: PreviewTab[] }>();
  const showPreviews = async (runId: string, reveal: boolean) => {
    const answer = await window.parallax.request(host.id, "preview/list", { runId });
    if ("error" in answer) return;
    const { tabs } = answer.result;
    setAgentTabs({ runId, tabs });
    const last = tabs.at(-1);
    // Only the focused thread's own preview opens its panel, not the other side of a split's.
    if (reveal && last && selection.kind === "thread" && selection.threadId === runId) {
      setPanelOpen(true);
      setBrowse({ agentTab: last.tabId });
    }
  };
  // The user's close button on an agent's tab. plxd refuses to close a tab the user is driving, so
  // it hands the tab back first. A failed close comes back with the list.
  const closeAgentTab = async (runId: string, tabId: string) => {
    setAgentTabs(
      (open) => open && { ...open, tabs: open.tabs.filter((tab) => tab.tabId !== tabId) },
    );
    const input = { kind: "control", take: false } as const;
    await window.parallax.request(host.id, "preview/input", { runId, tabId, input });
    await window.parallax.request(host.id, "preview/call", {
      runId,
      tool: "preview_close",
      arguments: { tabId },
    });
    await showPreviews(runId, false);
  };
  // The device the side panel's Device view last showed for an agent (PLX-886).
  const [showDevice, setShowDevice] = useState<{ deviceId?: string }>();
  const showAgentDevice = async (runId: string, named?: string) => {
    // Only the focused thread's own device opens its panel, not the other side of a split's.
    if (selection.kind !== "thread" || selection.threadId !== runId) return;
    let deviceId = named;
    if (!deviceId) {
      const answer = await window.parallax.request(host.id, "device/state", { runId });
      deviceId = "error" in answer ? undefined : answer.result.open.at(-1);
    }
    if (!deviceId) return;
    setPanelOpen(true);
    setShowDevice({ deviceId });
  };
  // Each new one shows the open orchestrator's Orchestrator tab, when the sidebar opens an
  // orchestrator.
  const [showHome, setShowHome] = useState<object>();
  // The pull request the side panel last opened, or with no URL its Pull requests view.
  const [showPr, setShowPr] = useState<{ url?: string }>();
  // A message the PR view handed the open thread's chat, until the chat takes it.
  const [compose, setCompose] = useState<{ text: string; send: boolean }>();
  const composed = useCallback(() => setCompose(undefined), []);
  // The presented file the side panel last opened (PLX-755), a new object each time.
  const [showDoc, setShowDoc] = useState<DocRef>();
  const openDoc = (doc: DocRef) => {
    setPanelOpen(true);
    setShowDoc({ ...doc });
  };
  // The file the command menu last picked (PLX-993), which a run's Files view opens, a new object
  // each time, and each new request to show that view.
  const [revealFile, setRevealFile] = useState<{ runId: string; path: string }>();
  const [showFiles, setShowFiles] = useState<object>();
  // Once the Files view has taken a pick, it's dropped, so the view doesn't open it again later.
  useEffect(() => {
    if (revealFile) setRevealFile(undefined);
  }, [revealFile]);

  const connection = useShownConnection(host.id);
  const connected = connection?.status === "connected";
  // Every host's threads and orchestrators, loaded side by side for the sidebar's one list (0033).
  const [views, setViews] = useState<Readonly<Record<string, ThreadsView>>>({});
  const report = useCallback(
    (id: string, view: ThreadsView) =>
      setViews((prev) => (prev[id] === view ? prev : { ...prev, [id]: view })),
    [],
  );
  const threads = views[host.id] ?? idleThreads;
  // The account's computers, which a message can name by relay id (0101).
  const accountHosts = useMemo(() => hosts.filter((h) => h.id.startsWith("account:")), [hosts]);
  const accountStates = useRealConnections(accountHosts.map((h) => h.id));
  const others = useMemo(
    () =>
      accountHosts.flatMap((h, i): OtherComputer[] => {
        if (h.id === host.id) return [];
        const state = accountStates[i];
        return [
          {
            host: h,
            relayId: h.id.slice("account:".length),
            connected: state?.status === "connected",
            capable: state?.status === "connected" && "agentWork" in state.capabilities,
            state: (views[h.id] ?? idleThreads).state,
          },
        ];
      }),
    [accountHosts, accountStates, views, host.id],
  );
  // The open host's threads, which a message attaches and its chips open (PLX-378).
  const threadLinks = useMemo<ThreadLinks>(
    () => ({
      hostId: host.id,
      state: threads.state,
      open: (threadId) => setSelection({ kind: "thread", threadId }),
      others,
      openOther: (hostId, threadId) => {
        setSettings(null);
        setWorkspace((state) => navigate(state, hostId, { kind: "thread", threadId }));
        setOpening(undefined);
      },
    }),
    [host.id, threads.state, others],
  );
  const listed = useMemo(
    () => hosts.map((h) => ({ host: h, view: views[h.id] ?? idleThreads })),
    [hosts, views],
  );
  // A host whose list failed takes the whole window until it loads, or until Continue anyway
  // sets that error aside (PLX-1482).
  const [setAside, setSetAside] = useState<ReadonlySet<string>>(new Set());
  const failedList = listed.find(({ view }) => view.error && !setAside.has(view.error));
  // Projects are a beta (PLX-1582). Someone who already has one keeps them on: the first time a
  // listed computer has a Project, an unset switch turns on. A switch the user set stays.
  const projectsOn = useProjectsOn();
  const hasProject = listed.some(({ view }) => view.state.repos.some((r) => r.project));
  useEffect(() => {
    if (hasProject && projectsBeta.get() === undefined) projectsBeta.set(true);
  }, [hasProject]);
  // Off, the Projects page doesn't stay open: Settings opens over it, and a Project's header still
  // links back to it.
  useEffect(() => {
    if (!projectsOn && mainPage === "projects") setMainPage(undefined);
  }, [projectsOn, mainPage]);
  const groups = groupThreads(threads.state);
  // The other computers' repositories, which New Thread and Mod+N's picker list too.
  const elsewhere = useMemo(() => otherRepos(hosts, views, host.id), [hosts, views, host.id]);
  // The computer New thread opens on: Settings > Threads' while it's listed and connected, else
  // the open one. Mod+N's picker lists its repositories first.
  const startPref = newThreadPrefs.use().host;
  const startConnected = useShownConnection(startPref)?.status === "connected";
  const start = (startConnected && hosts.find((h) => h.id === startPref)) || host;
  const startState = (views[start.id] ?? idleThreads).state;
  const startGroups = start.id === host.id ? groups : groupThreads(startState);
  const startElsewhere = useMemo(
    () => otherRepos(hosts, views, start.id),
    [hosts, views, start.id],
  );
  // When each repository last had a thread, for the picker's Recently used order.
  const repoLastUsed = useMemo(() => {
    const last = new Map<string, number>();
    for (const [hostId, view] of Object.entries(views))
      for (const t of view.state.threads) {
        const key = `${hostId}/${t.repo}`;
        const at = Date.parse(t.lastPromptAt ?? t.createdAt);
        if (at > (last.get(key) ?? 0)) last.set(key, at);
      }
    return last;
  }, [views]);
  // Each repository's icon by name, for its copies on other computers that have none.
  const repoIcons = useMemo(() => sharedRepoIcons(hosts, views), [hosts, views]);
  useRepoLogos(hosts, views, repoIcons);
  // Every thread and orchestrator the open host has listed, so a selection is dropped only once
  // what it opened leaves the list: a just-started one reaches the list a render after it opens.
  const known = useRef(new Set<string>());
  for (const t of threads.state.threads) known.current.add(t.id);
  for (const p of threads.state.orchestrators) known.current.add(p.id);
  const everyTab = workspace.panes.flatMap((pane) => pane.tabs);
  // A removed computer's tabs go with it.
  const removedHost = everyTab.find((t) => !hosts.some((h) => h.id === t.hostId))?.hostId;
  if (removedHost) setWorkspace(closeHostTabs(workspace, removedHost, hosts[0]!.id));
  // A thread in a tab that's deleted, maybe by another client, leaves it rather than show a stale
  // transcript.
  const gone = everyTab
    .filter((t) => t.hostId === host.id)
    .map(threadOf)
    .find((id) => id && known.current.has(id) && !threads.state.threads.some((t) => t.id === id));
  if (gone) setWorkspace(removeThread(workspace, host.id, gone));
  // Whether panes show side by side.
  const tiled = workspace.panes.length > 1;
  // The threads the main pane shows on the open host, one for each pane showing one.
  const panes = workspace.panes.flatMap((pane) => {
    const tab = shownTab(pane);
    const threadId = threadOf(tab);
    return threadId && tab.hostId === host.id ? [threadId] : [];
  });
  // The open thread's group (Chat's until plxd lists it), or the new thread's.
  let group = groups[0]!;
  if (selection.kind === "thread") {
    const open = threads.state.threads.find((t) => t.id === selection.threadId);
    const id = open ? groupOf(threads.state, open) : noRepo;
    group = groups.find((g) => g.id === id)!;
  } else if (selection.kind === "new")
    group = groups.find((g) => g.id === selection.groupId) ?? group;
  // A Project's entry, while New thread is open in it (0090).
  const projectRepo =
    selection.kind === "new" && group.project
      ? threads.state.repos.find((r) => r.id === group.id)
      : undefined;
  // The computers a Project's thread can run on: its own, and any other with a Project of its name.
  const projectHosts = projectRepo
    ? hosts.filter(
        (h) =>
          h.id === host.id ||
          views[h.id]?.state.repos.some((r) => r.project && r.name === projectRepo.name),
      )
    : [];
  const projectEntry = projectRepo
    ? projectEntries(listed).find((e) => e.key === `${host.id}/${projectRepo.id}`)
    : undefined;

  if (
    opening?.hostId === host.id &&
    threads.state.orchestrators.some((p) => p.id === opening.orchestratorId)
  ) {
    setOpening(undefined);
    setSelection({ kind: "orchestrator", orchestratorId: opening.orchestratorId });
  } else if (
    justMade &&
    !opening &&
    !(
      host.id === justMade.hostId &&
      selection.kind === "orchestrator" &&
      selection.orchestratorId === justMade.orchestratorId
    )
  )
    setJustMade(undefined);
  // The open orchestrator. Once its host is removed, the next host's list doesn't have it.
  const orchestrator =
    selection.kind === "orchestrator"
      ? threads.state.orchestrators.find((p) => p.id === selection.orchestratorId)
      : undefined;
  if (
    selection.kind === "orchestrator" &&
    !orchestrator &&
    known.current.has(selection.orchestratorId)
  )
    setWorkspace(closeTab(workspace, activeTab(workspace).id));
  // With the threads in the orchestrator, as its sidebar row counts them.
  const inOrchestrator = useMemo(() => threadOrchestrators(threads.state), [threads.state]);
  const agents = useOrchestratorAgents(orchestrator?.id, threads.state, inOrchestrator);
  // Without the threads it's done with: archived ones are in neither its list nor its counts.
  const current = useMemo(() => {
    const gone = new Set(threads.state.threads.flatMap((th) => (th.archived ? [th.id] : [])));
    return { ...agents, runs: agents.runs.filter((r) => !gone.has(r.id)) };
  }, [agents, threads.state.threads]);
  // The thread its side panel has open, beside its own chat (0112), until it's deleted.
  const agentId =
    selection.kind === "orchestrator" &&
    selection.agentId &&
    (threads.loading || threads.state.runs[selection.agentId])
      ? selection.agentId
      : undefined;
  // Entering an orchestrator shows its inbox in the side panel.
  const orchestratorPanelKey = orchestrator ? panelKey : undefined;
  const [panelOrchestrator, setPanelOrchestrator] = useState(orchestratorPanelKey);
  if (orchestratorPanelKey !== panelOrchestrator) {
    setPanelOrchestrator(orchestratorPanelKey);
    if (orchestrator) setPanelOpen(true);
  }
  // The orchestrator's inbox (0043), on a plxd with `inbox`, and the children whose questions wait
  // in it.
  const answerable = connected && "questions" in connection.capabilities;
  const inbox = useInbox(
    host.id,
    orchestrator?.id ?? "",
    connected && !!orchestrator && "inbox" in connection.capabilities,
    answerable,
    connected && "landList" in connection.capabilities,
  );
  // The orchestrator's threads that land once the user says so.
  const toLand = (run: string) =>
    inbox.landings.some((l) => l.runId === run && l.status === "waiting");
  // The orchestrator's context files, which its Context tab lists and its greeting counts.
  const context = useOrchestratorContext(
    host.id,
    orchestrator?.id ?? "",
    connected && !!orchestrator,
  );
  const agent = agents.runs.find((r) => r.id === agentId);
  // Its thread's title from plxd (0041), else its prompt's.
  const agentTitle = agentId
    ? (threads.state.titles[agentId] ?? (agent ? titleOf(agent) : t("Subagent")))
    : undefined;
  // The repository whose memory the open orchestrator's agents read too (0044). ponytail: a repo
  // entry's path is canonical and an orchestrator's is as created, so an orchestrator made through
  // a symlink finds no Repo scope; match canonical paths if that shows up.
  const memoryRepo =
    orchestrator &&
    threads.state.repos.find((r) => isRepository(r) && r.path === orchestrator.repoPath)?.id;
  const threadRun =
    selection.kind === "thread" ? threads.state.runs[selection.threadId] : undefined;
  // The run whose files, changes, and pull requests the side panel shows: the open thread's, or in
  // an orchestrator, its open subagent's or its own.
  const filesRunId =
    selection.kind === "thread" ? selection.threadId : (agentId ?? orchestrator?.run);
  const panelRun =
    threadRun ??
    (agentId ? agent : orchestrator?.run ? threads.state.runs[orchestrator.run] : undefined);
  // The orchestrator's settings, which the gear opens over its chat (0112).
  const orchestratorSettings = useRef<OrchestratorSettingsHandle>(null);
  // A message put in the orchestrator's composer for the user to send, by its greeting or its
  // Context tab. The composer takes it once.
  const [suggest, setSuggest] = useState<{ text: string }>();
  useEffect(() => {
    if (suggest) setSuggest(undefined);
  }, [suggest]);
  // The open run's linked pull requests, on a plxd that links them (PLX-318).
  const linksPrs = connected && "pullRequests" in connection.capabilities;
  // A Claude Remote Control thread's session, for Thread details (PLX-1140).
  const remoteThread = isRemoteControl(threadRun);
  const remoteSession = useRemoteControl(
    host.id,
    remoteThread ? threadRun?.id : undefined,
    connected && "claudeRemoteControl" in connection.capabilities,
    threadRun?.status,
  );
  // Its choice between keeping it and moving it to its computer (PLX-1143): asked on its first
  // open, until kept, and from Thread details. Once open, the dialog stays until it's closed, as
  // setting up a computer changes the hosts under it.
  const canMove = remoteThread && connected && "claudeRemoteControlMove" in connection.capabilities;
  const kept = keptRemoteControl.use();
  const [moveDialog, setMoveDialog] = useState<{ hostId: string; runId: string; title: string }>();
  const [moveDismissed, setMoveDismissed] = useState<ReadonlySet<string>>(new Set());
  const moveKey = threadRun ? `${host.id}:${threadRun.id}` : "";
  const askMove = () =>
    threadRun &&
    setMoveDialog({
      hostId: host.id,
      runId: threadRun.id,
      title: threads.state.titles[threadRun.id] ?? titleOf(threadRun),
    });
  const firstOpen =
    canMove &&
    !threads.state.threads.find((t) => t.id === threadRun?.id)?.archived &&
    !kept.includes(moveKey) &&
    !moveDismissed.has(moveKey);
  useEffect(() => {
    if (firstOpen) askMove();
    // Asked once per thread opened; askMove reads the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstOpen, moveKey]);
  const prs = usePullRequests(
    host.id,
    panelRun?.id,
    (linksPrs && panelRun?.pullRequests) || [],
    connected && "prDiff" in connection.capabilities,
  );
  // A PR action that fails for a missing or signed-out gh offers this, on a plxd that sets it up.
  const setUpGithub =
    connected && "githubSetup" in connection.capabilities
      ? () => openSettings("sourceControl", host.id)
      : undefined;
  // Every pull request linked to a thread on any host, for the Pull requests page.
  const prEntries: PrEntry[] = listed.flatMap(({ host: h, view }) =>
    view.state.threads.flatMap((thread) =>
      (view.state.runs[thread.id]?.pullRequests ?? []).map((url) => ({
        hostId: h.id,
        runId: thread.id,
        threadTitle: view.state.titles[thread.id] ?? t("Thread"),
        url,
      })),
    ),
  );
  const openPr = (url?: string) => {
    setPanelOpen(true);
    setShowPr({ url });
  };
  // Runs once the selection's own panel state is current, which `openPr` sets.
  const selectedPr = selection.kind === "thread" ? selection.pr : undefined;
  useEffect(() => {
    if (selectedPr) openPr(selectedPr.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);
  // Opens one of the orchestrator's threads in its side panel, or with none, their list there.
  const openAgent = (id?: string) => {
    if (!orchestrator) return;
    setSelection({ kind: "orchestrator", orchestratorId: orchestrator.id, agentId: id });
    setPanelOpen(true);
    setShowHome({});
  };
  // A message from the side panel for the open chat: a thread's in the panel comes to the front of
  // it, and any other is under an expanded panel.
  const composeFor = (message: { text: string; send: boolean }) => {
    if (agentId) openAgent(agentId);
    else setPanelExpanded(false);
    setCompose(message);
  };
  // An agent made an orchestrator (0114): out of the open thread, whose chat goes on there, or for a
  // group of threads, which it says and offers to open.
  useOrchestratorsMade(host.id, threads, threads.state !== emptyThreads);
  useMade(({ orchestrator: orchestratorId, name, from }) => {
    const open = () => setSelection({ kind: "orchestrator", orchestratorId });
    if (from && selection.kind === "thread" && selection.threadId === from) {
      open();
      setPanelOpen(true);
    } else
      notify({
        tone: "success",
        title: t("{{name}} is ready", { name }),
        body: t("It manages those threads for you now."),
        action: { label: t("Open"), run: open },
      });
  });
  // Its threads in its own chat, such as a card or a mention, open in the panel too.
  const openLinked = useRef<(threadId: string) => void>(() => {});
  useEffect(() => {
    openLinked.current = (threadId) =>
      agents.runs.some((r) => r.id === threadId && r.id !== orchestrator?.run)
        ? openAgent(threadId)
        : threadLinks.open(threadId);
  });
  // The count of its threads under its chat shows those it counts.
  const [revealThreads, setRevealThreads] = useState<object>();
  const showThreads = useRef<() => void>(() => {});
  useEffect(() => {
    showThreads.current = () => {
      openAgent();
      setRevealThreads({});
    };
  });
  // Named in one string, so the links change only when the threads they're about do.
  const asking = current.runs
    .filter(
      (r) =>
        agents.asks[r.id]?.length ||
        inbox.items.some((i) => i.run === r.id && i.kind === "needsYou" && !i.seenAt),
    )
    .map((r) => r.id)
    .join(" ");
  const asked = useMemo(() => new Set(asking ? asking.split(" ") : []), [asking]);
  const working = current.runs.filter(
    (r) => r.id !== orchestrator?.run && isRunning(r.status) && !asked.has(r.id),
  ).length;
  const openInPanel = sidePanelOpen ? agentId : undefined;
  // Whether the thread open in the side panel is on screen: its tab in front, and no Settings.
  const [threadInFront, setThreadInFront] = useState(false);
  // Whether its Threads tab is in front, so its list, or the one open over it, is on screen.
  const [tabInFront, setTabInFront] = useState(false);
  const agentShown = !!agentId && sidePanelOpen && threadInFront && !settings;
  // What its threads wait on the user for, in the card over its chat's composer (0114). The one on
  // screen in the side panel has its own there, and one put off is left to the chat and the list.
  const { answer: answerRequest } = useAnswers(host.id);
  const [putOff, setPutOff] = useState<ReadonlySet<string>>(new Set());
  const allAsks: Ask[] = !orchestrator
    ? []
    : current.runs.flatMap((run): Ask[] => {
        if (run.id === orchestrator.run) return [];
        const from = {
          run: run.id,
          title: plainTitle(threads.state.titles[run.id] ?? titleOf(run)),
          open: () => openAgent(run.id),
        };
        const openIt = { label: t("Open the thread"), run: from.open };
        const found: Ask[] = [];
        const asked = answerable ? askedBy(run.id, inbox) : undefined;
        if (asked) {
          const { item, question } = asked;
          const send = (text: string) =>
            void inbox
              .answer(item, question, text)
              .then(
                (failed) =>
                  failed &&
                  notify({ tone: "error", title: t("Couldn't send your answer"), body: failed }),
              );
          // The choices plxd's `ask` would take beside the one it went on with (0114).
          const { choices = [question.assumption] } = question as { choices?: string[] };
          found.push({
            ...from,
            key: question.id,
            text: question.question,
            options: choices.map((label) => ({ label, run: () => send(label) })),
            other: { placeholder: t("Or type another answer"), run: send },
          });
        }
        for (const approval of agents.waiting[run.id] ?? []) {
          const { request } = approval;
          const waiting = { runId: run.id, approval };
          const questions = isQuestion(request) ? questionsOf(request) : [];
          const [only] = questions;
          if (only && (questions.length > 1 || only.multiple || only.secret)) {
            found.push({
              ...from,
              key: request.approvalId,
              text: only.text,
              options: [openIt],
            });
          } else if (only) {
            const reply = (picked: string[], typed: string) =>
              void answerRequest(
                waiting,
                "allow",
                undefined,
                fill(request, questions, [{ picked, typed }]),
              );
            found.push({
              ...from,
              key: request.approvalId,
              text: only.text,
              options: only.options.map((o) => ({
                label: o.label,
                run: () => reply([o.value], ""),
              })),
              other: {
                placeholder: t("Or type another answer"),
                run: (text) => reply([], text),
              },
            });
          } else {
            const { input, toolName } = request;
            const command =
              input && typeof input === "object" && !Array.isArray(input) && input["command"];
            found.push({
              ...from,
              key: request.approvalId,
              text: command
                ? t("Can it run this command?")
                : t("Can it use {{tool}}?", { tool: toolName }),
              ...(typeof command === "string" && { code: command }),
              options: [
                { label: t("Allow once"), run: () => void answerRequest(waiting, "allow") },
                {
                  label: t("Always allow in this thread"),
                  run: () => void answerRequest(waiting, "always"),
                },
                { label: t("Don't allow"), run: () => void answerRequest(waiting, "deny") },
              ],
              other: {
                placeholder: t("Or tell it what to do instead"),
                run: (text) => void answerRequest(waiting, "deny", text),
              },
            });
          }
        }
        if (toLand(run.id)) {
          const land = (text?: string) =>
            void inbox
              .land(run.id, text)
              .then(
                (failed) =>
                  failed &&
                  notify({ tone: "error", title: t("Couldn't land the thread"), body: failed }),
              );
          const files = run.diff?.files;
          found.push({
            ...from,
            key: `land/${run.id}/${inbox.landings.find((l) => l.runId === run.id)?.queuedAt}`,
            text: files
              ? t("It's ready to land, with {{count}} files changed. Land it?", { count: files })
              : t("It's ready to land. Land it?"),
            options: [
              { label: t("Land it"), run: () => land() },
              { label: t("Look at it first"), run: from.open },
            ],
            other: { placeholder: t("Or say what to change first"), run: land },
          });
        }
        for (const item of agents.asks[run.id] ?? [])
          if (item.kind === "secret")
            found.push({
              ...from,
              key: item.key,
              text: t("It needs a secret from you: {{label}}", { label: item.request.label }),
              options: [{ ...openIt, label: t("Open the thread to add it") }],
            });
        return found;
      });
  // The thread open in the panel asks there, so it isn't asked here as well.
  const inPanel = (ask: Ask) => ask.run === agentId && agentShown;
  const asks = allAsks.filter((ask) => !putOff.has(ask.key) && !inPanel(ask));
  const answerAsk = useRef<(run: string, text: string) => boolean>(() => false);
  useEffect(() => {
    answerAsk.current = (run, text) => {
      const other = allAsks.find((ask) => ask.run === run)?.other;
      other?.run(text);
      return !!other;
    };
  });
  const heldRuns = allAsks
    .filter((ask) => !putOff.has(ask.key) || inPanel(ask))
    .map((ask) => ask.run)
    .join(" ");
  const held = useMemo(() => new Set(heldRuns ? heldRuns.split(" ") : []), [heldRuns]);
  const agentLinks = useMemo<ThreadLinks>(
    () => ({
      ...threadLinks,
      open: (threadId) => openLinked.current(threadId),
      own: {
        // The list beside the chat already shows them at it.
        working: sidePanelOpen && tabInFront ? 0 : working,
        asking: asked,
        open: openInPanel,
        held,
        answer: (run, text) => answerAsk.current(run, text),
        showAll: () => showThreads.current(),
      },
    }),
    [threadLinks, working, sidePanelOpen, tabInFront, asked, openInPanel, held],
  );
  const openThread =
    selection.kind === "thread"
      ? threads.state.threads.find((t) => t.id === selection.threadId)
      : undefined;
  // Each thread on screen that has news is seen now, including one that finishes while it's open.
  const news =
    "threadAttention" in threads.capabilities
      ? panes
          .filter((id) => {
            const t = threads.state.threads.find((t) => t.id === id);
            const attention =
              t && attentionOf(t, threads.state.runs[id], asksOf(threads.state, id));
            return attention === "done" || attention === "failed";
          })
          .join(" ")
      : "";
  useEffect(() => {
    for (const id of news.split(" ").filter(Boolean)) void threads.update(id, { seen: true });
  }, [news, threads]);

  const openOnHost = (hostId: string, next: Selection) => {
    setSettings(null);
    setWorkspace((state) => navigate(state, hostId, next));
    setOpening(undefined);
  };
  const openHostThread = (hostId: string, threadId: string) =>
    openOnHost(hostId, { kind: "thread", threadId });

  // Each thread opened is a step in this window's history. Back and Forward move `at` to the
  // thread they open first, so it isn't a new step.
  const openedThread = selection.kind === "thread" ? selection.threadId : undefined;
  useEffect(() => {
    if (!openedThread) return;
    setHistory(({ list, at }) => {
      const here = list[at];
      if (here?.hostId === host.id && here.threadId === openedThread) return { list, at };
      const next = [...list.slice(0, at + 1), { hostId: host.id, threadId: openedThread }];
      return { list: next, at: next.length - 1 };
    });
  }, [host.id, openedThread]);
  // Where Back (-1) or Forward (1) goes, skipping deleted threads. Away from the thread at `at`,
  // as on New Thread or an orchestrator, Back goes to that thread itself.
  const here = history.list[history.at];
  const onStep = here?.hostId === host.id && here.threadId === openedThread;
  const stepTo = (step: -1 | 1) => {
    const from = onStep ? history.at + step : step === -1 ? history.at : history.at + 1;
    for (let at = from; at >= 0 && at < history.list.length; at += step) {
      const { hostId, threadId } = history.list[at]!;
      const view = views[hostId];
      if (
        view?.state.threads.some((t) => t.id === threadId) ||
        (!view && hosts.some((h) => h.id === hostId))
      )
        return at;
    }
    return undefined;
  };
  const step = (direction: -1 | 1) => {
    const at = stepTo(direction);
    if (at === undefined) return;
    const { hostId, threadId } = history.list[at]!;
    setHistory({ list: history.list, at });
    openHostThread(hostId, threadId);
  };

  useSnoozeAlarms(listed, openHostThread);
  // What's read as it comes needs no notice: the threads on screen, and an orchestrator's chat.
  const chats = workspace.panes.flatMap((pane) => {
    const { selection: open, hostId } = shownTab(pane);
    const run =
      open.kind === "orchestrator" && hostId === host.id
        ? threads.state.orchestrators.find((o) => o.id === open.orchestratorId)?.run
        : undefined;
    return run ? [run] : [];
  });
  const onScreen = settings ? [] : [...panes, ...chats].map((id) => `${host.id}/${id}`);
  useThreadAlarms(listed, openHostThread, onScreen);
  useConnectionAlarms(hosts);
  useForgetRemoved(hosts);
  useOutdatedAlarms(listed);
  useHostUpdateAlarms(hosts);
  useAccountAlarms();
  useAccountMoveNotices();
  useConnectNotices();
  useRelayCapNotices();
  useUpdateAlarms();
  const needsYou = useNeedsYouAlarm(
    listed,
    (hostId, orchestratorId) => openOnHost(hostId, { kind: "orchestrator", orchestratorId }),
    onScreen,
  );

  // The open thread's parent and children or siblings, on a plxd that keeps them (0041).
  const lineage =
    "threadLineage" in threads.capabilities && openThread
      ? lineageOf(threads.state, openThread)
      : undefined;
  // Thread details, docked at the thread's right, or floating over it when the row is too narrow.
  // Shown or hidden per thread, which its children and parent share, so opening one from
  // Lineage keeps it open. It docks in the focused tile, so `share` is that tile's part of the row.
  const details = useThreadDetails(
    openThread
      ? JSON.stringify([host.id, "thread", rootOf(threads.state, openThread).id])
      : panelKey,
    workspace.maximized ? 1 : rectOf(focusedPane(workspace).cells, workspace.cuts).width,
  );
  // The same for the thread open in an orchestrator's side panel, which shows its details there.
  const agentDetails = useThreadDetails(JSON.stringify([host.id, "thread", agentId]));
  // Of an orchestrator's chat and the thread's beside it, whether the thread's was used last, so
  // Find, dictation, and focus that comes back after a request go to that one.
  const [panelChat, setPanelChat] = useState(false);
  if (panelChat && !agentShown) setPanelChat(false);
  // Each open thread's agent's own subagents, as its chat reports them (PLX-382).
  const [native, setNative] = useState<Readonly<Record<string, NativeSubagent[]>>>({});
  const reportNative = useCallback(
    (threadId: string, list: NativeSubagent[]) =>
      setNative((prev) => ({ ...prev, [threadId]: list })),
    [],
  );
  const subagents = (openThread && native[openThread.id]) || [];
  // Each open thread's context and usage, as its composer reports them, for Thread details.
  const [usages, setUsages] = useState<Readonly<Record<string, ComposerUsageData | undefined>>>({});
  const reportUsage = useCallback(
    (threadId: string, usage: ComposerUsageData | undefined) =>
      setUsages((prev) => ({ ...prev, [threadId]: usage })),
    [],
  );
  const openSubagent = useCallback(
    (threadId: string, callId?: string) =>
      setSelection({ kind: "thread", threadId, subagent: callId }),
    [],
  );
  const subagentOpen = selection.kind === "thread" ? selection.subagent : undefined;
  const openThreadId = (threadId: string) => openOnHost(host.id, { kind: "thread", threadId });
  // Where Go to parent, Next, and Previous sibling go. From a parent, Next and Previous open its
  // first and last child.
  const lineageStep = (command: "parentThread" | "nextThread" | "previousThread") => {
    if (!lineage || settings) return undefined;
    if (command === "parentThread") return lineage.parent?.id;
    const step = command === "nextThread" ? 1 : -1;
    const i = lineage.chips.findIndex((t) => t.id === lineage.active);
    const n = lineage.chips.length;
    const next = i === -1 ? (step === 1 ? 0 : n - 1) : (i + step + n) % n;
    return lineage.chips[next]?.id;
  };

  // With tabs, the top right names only what leads elsewhere or isn't plain: the tab and sidebar say
  // which thread and repository this is. The classic top bar leads with the repository or
  // orchestrator, whose crumb wears its sidebar icon; in a thread, the repository's opens New thread
  // on it.
  let crumbs: Crumb[];
  if (orchestrator) {
    crumbs = [
      {
        label: orchestrator.name,
        icon: <ProjectIcon icon={orchestrator.icon} />,
      },
    ];
  } else {
    const page =
      selection.kind === "thread"
        ? (threads.state.titles[selection.threadId] ?? t("Thread"))
        : t("New thread");
    // A Claude Remote Control thread runs on another computer, not this host (PLX-1140).
    const remote: Crumb[] =
      selection.kind === "thread" && remoteThread
        ? [{ label: "Remote Control", icon: <Cloud aria-hidden /> }]
        : [];
    // A thread added to a Project names the Project, and opens its page (0090).
    const addedTo =
      selection.kind === "thread" && openThread?.project
        ? threads.state.repos.find((r) => r.id === openThread.project)
        : undefined;
    const where: Crumb[] = tabsOn
      ? remote
      : [
          ...remote,
          {
            label: addedTo?.name ?? group.name,
            icon: <RepoIcon repo={addedTo ?? threads.state.repos.find((r) => r.id === group.id)} />,
            onClick:
              selection.kind === "thread"
                ? () => setSelection({ kind: "new", groupId: addedTo?.id ?? group.id })
                : undefined,
          },
        ];
    // A Project's page is the Project itself (0090), which its tab or crumb names.
    crumbs = selection.kind === "new" && group.project ? where : [...where, { label: page }];

    // A child's parent crumb takes its title's place, the chips naming it; a thread with both a
    // parent and children has the parent's crumb before its own.
    const parent = lineage?.parent;
    if (parent) {
      const back = {
        label: threads.state.titles[parent.id] ?? t("Thread"),
        onClick: () => openThreadId(parent.id),
      };
      crumbs = lineage.active ? [...where, back] : [...where, back, { label: page }];
    }
    // A fork's original, while it's listed, goes before the fork's own crumb (0050).
    const original = threads.state.threads.find((t) => t.id === openThread?.forkedFrom?.run);
    if (original)
      crumbs.splice(-1, 0, {
        label: t("Forked from {{title}}", {
          title: threads.state.titles[original.id] ?? t("Thread"),
        }),
        icon: <GitFork />,
        onClick: () => openThreadId(original.id),
      });
    // An open subagent's crumb comes last, and its thread's, when shown, goes back to the thread.
    if (selection.kind === "thread" && subagentOpen) {
      const threadId = selection.threadId;
      if (!lineage?.active)
        crumbs[crumbs.length - 1] = { label: page, onClick: () => openSubagent(threadId) };
      crumbs.push({
        label: subagents.find((s) => s.callId === subagentOpen)?.title ?? t("Subagent"),
        icon: <ClaudeLogo />,
      });
    }
  }
  // Forks a thread (0050) and opens the fork. Resolves to plxd's error, if it refused.
  const forkThread = async (runId: string, turnId: string | undefined, choice: ForkChoice) => {
    const forked = await threads.fork(runId, turnId, choice);
    if (typeof forked !== "string") return forked;
    openThreadId(forked);
    return undefined;
  };

  // Copies an orchestrator's chat up to a turn into one of its own, with none of its threads (0114),
  // and opens it.
  const forkOrchestrator = async (source: Orchestrator, turnId: string | undefined) => {
    const id = uuidv7();
    makingHere(id);
    const answer = await window.parallax.request(host.id, "orchestrator/fork", {
      id,
      runId: uuidv7(),
      name: t("{{name}} (fork)", { name: source.name }),
      source: source.run!,
      ...(turnId && { turnId }),
    });
    if ("error" in answer) return answer.error;
    openOrchestrator(host.id, id);
    return undefined;
  };

  // An orchestrator created on the open host is in its list already. Another host's list loads once
  // that host is open.
  const openOrchestrator = (hostId: string, orchestratorId: string, given?: JustGiven) => {
    setJustMade(given && { ...given, hostId, orchestratorId });
    if (hostId === host.id) return setSelection({ kind: "orchestrator", orchestratorId });
    setWorkspace((state) => navigate(state, hostId, { kind: "new", stay: true }));
    setOpening({ hostId, orchestratorId });
  };

  // New Thread's draft, which picking where it runs keeps (PLX-788). A fresh New thread gets its
  // own, so opening another leaves this one as a draft (PLX-1150).
  const draft = selection.kind === "new" ? (selection.draft ?? freshDraftId(selection)) : undefined;
  // Runs New Thread on another computer: opens that host, keeping the repository if it lists one
  // of the same name (each host's entries have their own ids). A host whose list is in but lacks
  // it adds the repository at the same path first, or `at`, where New Thread's clone dialog put
  // it. A host without it at that path clones its origin there (PLX-905), sending git's progress
  // to `onProgress`, or, when no place there will do, resolves to where to ask to clone it. Once
  // it added or cloned the repository there, it resolves to its entry there. When that fails,
  // New Thread stays on this host and it resolves to plxd's error, for people. A host
  // whose list hasn't loaded yet gets New Thread's first repository. An add that finishes after
  // another pick, or once anything else is open, changes nothing.
  const picks = useRef(0);
  const shown = useRef({ hostId: host.id, selection });
  useEffect(() => {
    shown.current = { hostId: host.id, selection };
  });
  const pickHost = async (
    id: string,
    { at, onProgress }: { at?: string; onProgress?: (line: string) => void } = {},
  ): Promise<string | CloneAsk | Repo | undefined> => {
    // Picking this computer again is a pick too, so it drops an add still under way.
    const pick = ++picks.current;
    if (id === host.id) return undefined;
    const before = shown.current;
    const stale = () =>
      pick !== picks.current ||
      shown.current.hostId !== before.hostId ||
      shown.current.selection !== before.selection;
    const view = views[id] ?? idleThreads;
    let groupId = groupThreads(view.state).find((g) => g.name === group.name)?.id;
    const source = threads.state.repos.find((r) => r.id === group.id);
    let moved: Repo | undefined;
    if (!repoless(group) && source && (at || lacksRepo(view, group.name))) {
      let added = await view.addRepo(at ?? source.path);
      if (stale()) return undefined;
      if (
        typeof added === "string" &&
        !at &&
        "repoClone" in threads.capabilities &&
        "repoClone" in view.capabilities
      ) {
        const cloned = await cloneOnto(host.id, source, id, (line) => onProgress?.(line));
        if (stale()) return undefined;
        if (typeof cloned === "object" && "url" in cloned) return cloned;
        // Its own add, so the entry is in the host's list before New Thread opens there.
        added = typeof cloned === "string" ? cloned : await view.addRepo(cloned.path);
        if (stale()) return undefined;
      }
      if (typeof added === "string") return added;
      groupId = added.id;
      moved = added;
    }
    setWorkspace((state) => navigate(state, id, { kind: "new", groupId, draft }));
    setOpening(undefined);
    return moved;
  };

  // Mod+N's pick of another computer's repository, on purpose, so the Load Balancer leaves it there.
  const pickRepoOn = (hostId: string, groupId: string) => {
    openOnHost(hostId, { kind: "new", groupId, stay: true });
  };

  // A New thread. It opens on the computer new threads start on, in the repository of the same
  // name there, or Chat when it has none.
  const newThread = (groupId = selection.kind === "orchestrator" ? undefined : group.id) => {
    if (start.id !== host.id) {
      const name = groups.find((g) => g.id === groupId)?.name;
      return openOnHost(start.id, {
        kind: "new",
        groupId: groupId && (startGroups.find((g) => g.name === name)?.id ?? noRepo),
      });
    }
    setSettings(null);
    setSelection({ kind: "new", groupId });
  };
  // A pick of a repository on the computer new threads start on, by its entry there: a plain New
  // thread, which the Load Balancer places.
  const pickStartRepo = (groupId: string) =>
    start.id === host.id ? newThread(groupId) : openOnHost(start.id, { kind: "new", groupId });
  // Mod+N's picker of the repository a new thread goes in.
  const picker = useRef<NewThreadPickerHandle>(null);
  // Mod+K's command menu (PLX-993), and the add palette, which its Add repository opens too.
  const commandMenu = useRef<CommandMenuHandle>(null);
  const addDialog = useRef<AddDialogHandle>(null);
  // Create Project (0090), from the orchestrators page or the add palette, where the open host makes
  // them.
  const newProject =
    projectsOn && connected && "projects" in connection.capabilities
      ? () => newChatOrchestrator.current?.showModal()
      : undefined;
  const openMainPage = (next: NonNullable<typeof mainPage>) =>
    leaveSettings(() => {
      setSettings(null);
      setMainPage(next);
    });
  // The orchestrator threads New thread's picker offers to continue, on every computer listed, most
  // recently active first (0093): orchestrators start and continue from New thread.
  const pickerOrchestrators: PickerOrchestrator[] = listed
    .flatMap(({ host, view }) => view.state.orchestrators.map((o) => ({ host, o })))
    .sort((a, b) => Date.parse(b.o.updatedAt) - Date.parse(a.o.updatedAt))
    .map(({ host, o }) => ({
      key: `${host.id}/${o.id}`,
      name: o.name,
      icon: <ProjectIcon icon={o.icon} className="size-4 shrink-0" />,
      hint: [listed.length > 1 ? host.name : undefined, o.integrationBranch ?? o.branch]
        .filter(Boolean)
        .join(" · "),
      open: () => openOrchestrator(host.id, o.id),
    }));
  // The repositories a new thread can start in, the computer new threads start on's first.
  const menuRepos: MenuItem[] = [
    ...startGroups
      .filter((g) => !g.project && g.id !== noRepo)
      .map((g): MenuItem => {
        const repo = startState.repos.find((r) => r.id === g.id);
        return {
          id: `repo:${start.id}/${g.id}`,
          label: g.name,
          text: g.name,
          keywords: repo?.path,
          hint: repo && `${start.name} · ${repo.path}`,
          icon: <RepoIcon repo={repo} />,
          run: () => pickStartRepo(g.id),
        };
      }),
    ...startElsewhere.map((o): MenuItem => ({
      id: `repo:${o.host.id}/${o.repo.id}`,
      label: o.repo.name,
      text: o.repo.name,
      keywords: o.repo.path,
      hint: `${o.host.name} · ${o.repo.path}`,
      icon: <RepoIcon repo={o.repo} />,
      run: () => pickRepoOn(o.host.id, o.repo.id),
    })),
  ];
  // The open thread's or New thread's repository, which the first action starts a thread in.
  const hereRepo =
    selection.kind !== "orchestrator" && !repoless(group) && !settings ? group : undefined;
  const menuActions: MenuItem[] = [
    ...(hereRepo
      ? [
          {
            id: "newThreadHere",
            label: (
              <Trans values={{ name: hereRepo.name }}>
                New thread in <strong className="font-semibold">{"{{name}}"}</strong>
              </Trans>
            ),
            text: t("New thread in {{name}}", { name: hereRepo.name }),
            icon: <SquarePen />,
            run: () => newThread(hereRepo.id),
          },
        ]
      : []),
    {
      id: "newThreadIn",
      label: t("New thread in…"),
      text: t("New thread in"),
      icon: <SquarePen />,
      command: "newThread",
      page: "repos",
    },
    {
      id: "noRepoThread",
      label: t("New thread without a project"),
      text: t("New thread without a project"),
      icon: <SquareDashed />,
      command: "noRepoThread",
      run: () => newThread(noRepo),
    },
    {
      id: "goToFile",
      label: t("Go to file"),
      text: t("Go to file"),
      keywords: "open find",
      icon: <FileSearch />,
      command: "goToFile",
      page: "files",
    },
    {
      id: "searchContents",
      label: t("Search project contents"),
      text: t("Search project contents"),
      keywords: "grep find text code",
      icon: <TextSearch />,
      command: "searchContents",
      page: "contents",
    },
    {
      id: "newOrchestrator",
      label: t("New orchestrator thread"),
      text: t("New orchestrator thread"),
      keywords: "create orchestrator",
      icon: <FolderPlus />,
      command: "newOrchestrator",
      run: () => picker.current?.open("orchestrator"),
    },
    {
      id: "diagnose",
      label: t("Diagnose a problem"),
      text: t("Diagnose a problem"),
      keywords: "doctor triage bug report issue logs",
      hint:
        listed.length > 1
          ? t("An agent looks into it with full access on {{host}}", { host: host.name })
          : t("An agent looks into it with full access"),
      icon: <Stethoscope />,
      run: () => {
        const draft = doctorDraft(host.id, noRepo);
        drafts.put(draft);
        openOnHost(host.id, { kind: "new", groupId: noRepo, draft: draft.id });
      },
    },
    {
      id: "addRepo",
      label: t("Add project"),
      text: t("Add project"),
      keywords: "folder clone github new",
      icon: <FolderGit2 />,
      run: () => addDialog.current?.open(),
    },
    {
      id: "theme",
      label: t("Change theme"),
      text: t("Change theme"),
      keywords: "color",
      icon: <Palette />,
      page: "theme",
    },
    {
      id: "appearance",
      label: t("Change appearance"),
      text: t("Change appearance"),
      keywords: "light dark system mode",
      icon: <SunMoon />,
      page: "appearance",
    },
    {
      id: "pullRequests",
      label: t("Pull requests"),
      text: t("Pull requests"),
      keywords: "pr github",
      icon: <GitPullRequest />,
      run: () => openMainPage("pullRequests"),
    },
    {
      id: "issues",
      label: t("Issues"),
      text: t("Issues"),
      keywords: "tickets github linear jira",
      icon: <icons.issue />,
      run: () => openMainPage("issues"),
    },
    {
      id: "usage",
      label: t("Usage"),
      text: t("Usage"),
      keywords: "limits tokens cost",
      icon: <ChartColumn />,
      command: "usage",
      run: () => openMainPage("usage"),
    },
    {
      id: "settings",
      label: t("Settings"),
      text: t("Settings"),
      keywords: "preferences",
      icon: <SettingsIcon />,
      command: "settings",
      run: () => openSettings("general"),
    },
  ];
  const deleteThread = async (hostId: string, thread: Thread) => {
    const view = views[hostId] ?? idleThreads;
    const error = await view.remove(thread);
    if (error) return error;
    // The last tab leaves New thread in the thread's group.
    setWorkspace((state) =>
      removeThread(state, hostId, thread.id, {
        kind: "new",
        groupId: groupOf(view.state, thread),
      }),
    );
    return undefined;
  };
  // Focuses a pane by its place, showing its tab even if another view is open, and its composer.
  const focusPane = (side: number) => {
    const pane = workspace.panes[side];
    if (!pane) return;
    setSettings(null);
    setOpening(undefined);
    setWorkspace((state) => selectTab(state, pane.active));
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-pane="${side}"] .composer-input`)?.focus(),
    );
  };

  // The window's only tab, on New thread, closes to itself.
  const closableTab = everyTab.length > 1 || selection.kind !== "new";
  const shownTitle = tabItem(activeTab(workspace), threads).title;
  // The crumbs but the last, when the shown tab says the same, as it does for the page.
  const lastCrumb = crumbs.at(-1);
  const trail =
    lastCrumb && !lastCrumb.onClick && lastCrumb.label === shownTitle
      ? crumbs.slice(0, -1)
      : crumbs;

  const offline = offlineReason(connection);

  // Where the open thread's or New thread's terminals open (folderOf).
  const folder =
    selection.kind === "orchestrator"
      ? undefined
      : folderOf(
          host.id,
          threads.state,
          selection.kind === "thread" ? { threadId: selection.threadId } : { repoId: group.id },
        );
  // An orchestrator has no drawer, so its terminal is the side panel's.
  const panelFolder =
    folder ??
    ((filesRunId && folderOf(host.id, threads.state, { threadId: filesRunId })) ||
      (memoryRepo && folderOf(host.id, threads.state, { repoId: memoryRepo })) ||
      undefined);
  const deleted = useDeleted(views);
  const drawerOpen = panelsAllowed && !!folder && drawers.has(folder.key);
  const toggleDrawer = () => {
    if (!folder) return;
    const next = new Set(drawers);
    if (!next.delete(folder.key)) next.add(folder.key);
    setDrawers(next);
  };
  // Runs a repository action in the folder's drawer, opened for it, and opens its preview.
  const runAction = (action: RepoAction) => {
    if (!folder) return;
    if (!drawers.has(folder.key)) setDrawers(new Set(drawers).add(folder.key));
    runInDrawer(folder, action.command);
    if (action.openPreview && action.previewUrl) {
      setPanelOpen(true);
      setBrowse({ url: action.previewUrl });
    }
  };

  // The app's shortcuts (ui.tsx), but Open, which Thread details takes, and Mod+1 to Mod+9, which
  // ThreadList takes.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const command = appShortcut(e);
      // A new thread waits for an open dialog to close, but its own, which switches to what was asked.
      const dialog = !!document.querySelector("dialog[open]");
      const picking = !dialog || !!picker.current?.isOnTop();
      // The command menu's shortcuts work in it too: its own toggles it, the others go to a page.
      const menuOpen = [...document.querySelectorAll("dialog[open]")].some(
        (d) => d.getAttribute("aria-label") === t("Command menu"),
      );
      if (command === "commandMenu") {
        if (menuOpen || !dialog) commandMenu.current?.toggle();
      } else if (command === "goToFile" || command === "searchContents") {
        if (menuOpen || !dialog)
          commandMenu.current?.open(command === "goToFile" ? "files" : "contents");
      } else if (command === "panel") {
        if (panelsAllowed) setPanelOpen(!panelOpen);
      } else if (command === "browser") {
        if (panelsAllowed && !settings) {
          setPanelOpen(true);
          setBrowse({});
        }
      } else if (command === "sidebar") toggleSidebar();
      else if (command === "terminal") {
        if (panelsAllowed && folder) toggleDrawer();
      } else if (command === "newThread") {
        if (picking) picker.current?.open();
      } else if (command === "newOrchestrator") {
        if (picking) picker.current?.open("orchestrator");
      } else if (command === "newTab") {
        if (!tabsOn || dialog || settings) return;
        setMainPage(undefined);
        newThread();
      } else if (command === "closeTab") {
        // With no tab in view to close, Close Window keeps its keys.
        if (!tabsOn || dialog || settings || mainPage || !closableTab) return;
        setWorkspace(closeTab(workspace, activeTab(workspace).id));
      } else if (command === "nextTab" || command === "previousTab") {
        if (!tabsOn || dialog || settings) return;
        setWorkspace(stepTab(workspace, command === "nextTab" ? 1 : -1));
      } else if (command === "noRepoThread") {
        if (!dialog) newThread(noRepo);
      } else if (command && (tileCommands as readonly string[]).includes(command)) {
        if (dialog || !tiled) return;
        focusPane((tileCommands as readonly string[]).indexOf(command));
      } else if (command === "back" || command === "forward") {
        if (dialog || settings) return;
        step(command === "back" ? -1 : 1);
      } else if (command === "settings") openSettings("general");
      else if (command === "settingsKeybinds") openSettings("keybinds");
      else if (command === "settingsProviders") openSettings("providers");
      else if (command === "settingsProjects") openSettings("projects");
      else if (command === "cycleAppearance")
        setTheme(theme === "system" ? "light" : theme === "light" ? "dark" : "system");
      else if (command === "toggleWordWrap")
        setAppearance({ wordWrap: !currentAppearance().wordWrap });
      else if (command === "textLarger" || command === "textSmaller") {
        const at = uiSizes.indexOf(currentAppearance().uiSize);
        const size = uiSizes[at + (command === "textLarger" ? 1 : -1)];
        if (size) setAppearance({ uiSize: size });
      } else if (command === "usage") openMainPage("usage");
      else if (command === "issuesView") {
        if (mainPage === "issues" && !dialog) switchIssuesView();
      } else if (command === "openPr") {
        // The open thread's latest linked pull request.
        const latest = prs.urls.at(-1);
        if (!latest) return;
        window.open(latest, "_blank");
      } else if (
        !dialog &&
        (command === "parentThread" || command === "nextThread" || command === "previousThread")
      ) {
        // In an orchestrator, Go to parent goes from the thread its side panel has open back to
        // their list, and from an agent's own subagent, back to its thread.
        if (command === "parentThread" && agentId && !settings) openAgent();
        else if (
          command === "parentThread" &&
          selection.kind === "thread" &&
          selection.subagent &&
          !settings
        )
          openSubagent(selection.threadId);
        else {
          const next = lineageStep(command);
          if (!next) return;
          openThreadId(next);
        }
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });
  // The mouse's back and forward buttons, as Back and Forward.
  useEffect(() => {
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      if (document.querySelector("dialog[open]") || settings) return;
      step(e.button === 3 ? -1 : 1);
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  });

  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  const requestedWidths = panelSizes.use();
  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const expanded = sidePanelOpen && panelExpanded;
  const [leftWidth, rightWidth] = panelWidths(
    viewportWidth - (rail ? RAIL_WIDTH : 0),
    sidebarOpen ? requestedWidths[0] : 0,
    sidePanelOpen && !expanded ? requestedWidths[1] : 0,
  );
  // A peek floats, so it takes the sidebar's width without the workspace giving it room.
  const peekWidth = panelWidths(viewportWidth, requestedWidths[0], 0)[0];
  const resizePanel = (side: 0 | 1, value: number) => {
    const other =
      side === 0 ? (sidePanelOpen && !expanded ? rightWidth : 0) : sidebarOpen ? leftWidth : 0;
    const room = viewportWidth - (rail && side === 1 ? RAIL_WIDTH : 0);
    const maximum = Math.max(0, room - Math.min(400, viewportWidth / 2) - other);
    const next: [number, number] = [...panelSizes.get()];
    next[side] = Math.max(
      Math.min(side === 0 ? SIDEBAR_MIN : 200, maximum),
      Math.min(panelMax(viewportWidth)[side], maximum, value),
    );
    if (other) next[side === 0 ? 1 : 0] = other;
    panelSizes.set(next);
  };
  // A page's top row meets the traffic lights without the sidebar, and Windows' window buttons
  // without the side panel.
  const leadingInset = sidebarOpen ? "" : `traffic-light-inset ${rail ? "over-rail" : ""}`;
  const topBarInset = [leadingInset, sidePanelOpen ? "" : "window-controls-inset"].join(" ");

  // The PR view takes over from Thread details when it opens a pull request.
  const openPrFromDetails = (url?: string) => {
    openPr(url);
    (agentId ? agentDetails : details).close();
  };
  // A Project's page, which New thread in a Project opens, has no Thread details, and neither does
  // an orchestrator, whose settings take its place (0112).
  const projectPage = selection.kind === "new" && !!group.project;
  const ownSettings = !!orchestrator;
  // Thread details for the open thread, inside its tile's card in every mode, so it's part of the
  // thread and changing mode keeps its dialogs and work under way. A thread with no repository of
  // the user's, in No repo or a Project, has no Git: its scratch branch means nothing to the user.
  const threadDetails = (mode: ComponentProps<typeof ThreadDetails>["mode"]) => (
    <ThreadDetails
      key={agentId ? `${panelKey}/${agentId}` : panelKey}
      mode={mode}
      host={host}
      folder={folder?.path === "~" ? undefined : folder?.path}
      worktree={
        !repoless(group) &&
        !!threadRun?.worktreePath &&
        threadRun.worktreePath !== threads.state.repos.find((repo) => repo.id === group.id)?.path
      }
      actions={
        selection.kind !== "orchestrator" && !repoless(group)
          ? {
              hostId: host.id,
              repoId: group.id,
              canRun: !!folder,
              onRun: runAction,
            }
          : undefined
      }
      git={
        agent || ((selection.kind === "thread" || selection.kind === "new") && !repoless(group))
          ? {
              hostId: host.id,
              // An orchestrator's thread, open in the side panel, has one too.
              run: threadRun ?? agent,
              repo: selection.kind === "new" ? (group.id as RepoId) : undefined,
              title:
                selection.kind === "thread" ? threads.state.titles[selection.threadId] : agentTitle,
              // The PR view shows them, in place of this card.
              onPrOpened: linksPrs && (threadRun ?? agent) ? openPrFromDetails : undefined,
              onSetUpGithub: setUpGithub,
              onChanges: () => {
                setPanelOpen(true);
                setShowChanges({});
              },
            }
          : undefined
      }
      prs={selection.kind === "thread" ? { prs, onOpen: openPrFromDetails } : undefined}
      usage={openThread && usages[openThread.id]}
      remoteControl={
        remoteThread
          ? {
              session: remoteSession,
              ...(canMove && { onMove: askMove }),
            }
          : undefined
      }
      project={
        projectsOn && selection.kind === "thread" && openThread && !openThread.parent
          ? { thread: openThread, view: threads, computers: listed }
          : undefined
      }
      lineage={
        openThread
          ? {
              state: threads.state,
              includeThreads: "threadLineage" in threads.capabilities,
              root: lineage ? rootOf(threads.state, openThread) : openThread,
              openId: openThread.id,
              onOpen: openThreadId,
              subagents: subagents.filter((sub) => !sub.parent),
              activeSubagent: subagentOpen,
              onOpenSubagent: (callId) => openSubagent(openThread.id, callId),
            }
          : undefined
      }
    />
  );

  // What a sidebar row dragged as `runId` opens: an orchestrator's row drags as its root run.
  const droppedView = (hostId: string, runId: string): Selection => {
    const { state } = views[hostId] ?? idleThreads;
    const dropped = state.orchestrators.find((o) => o.run === runId);
    if (!dropped) return { kind: "thread", threadId: runId };
    setShowHome({});
    return { kind: "orchestrator", orchestratorId: dropped.id };
  };
  const historyButtons = (
    <div className="flex shrink-0 items-center">
      <IconButton
        label={t("Back")}
        command="back"
        disabled={stepTo(-1) === undefined}
        onClick={() => step(-1)}
        className={stepButton}
      >
        <ChevronLeft />
      </IconButton>
      <IconButton
        label={t("Forward")}
        command="forward"
        disabled={stepTo(1) === undefined}
        onClick={() => step(1)}
        className={stepButton}
      >
        <ChevronRight />
      </IconButton>
    </div>
  );
  // In the page's top row only while the sidebar, collapsed, has none of its own. Over a rail it
  // brings Back and Forward, which the full sidebar's row holds, and leads the whole window.
  const showSidebar = !sidebarOpen && (
    <>
      <SidebarToggle at="main" />
      {rail && historyButtons}
    </>
  );
  // The top bar's buttons: in the top right card's row of tabs, or the classic top bar's right end.
  const panelButtons = (
    <>
      {tiled && (
        <IconButton
          label={workspace.maximized ? t("Restore tiles") : t("Maximize thread")}
          onClick={() => setWorkspace((state) => ({ ...state, maximized: !state.maximized }))}
        >
          {workspace.maximized ? <Minimize2 /> : <Maximize2 />}
        </IconButton>
      )}
      {/* An orchestrator has its settings where a thread has its details. */}
      {ownSettings && (
        <IconButton
          label={t("Orchestrator settings")}
          aria-haspopup="dialog"
          onClick={() => orchestratorSettings.current?.open()}
        >
          <Settings />
        </IconButton>
      )}
      {!projectPage && !ownSettings && (
        <ThreadDetailsButton open={details.mode !== "hidden"} onToggle={() => details.toggle()} />
      )}
      {folder && (
        <IconButton
          label={drawerOpen ? t("Hide terminal") : t("Show terminal")}
          command="terminal"
          aria-pressed={drawerOpen}
          aria-controls="terminal-drawer"
          onClick={toggleDrawer}
        >
          <PanelBottom />
        </IconButton>
      )}
      {/* Shown only while the panel is hidden; its top bar has it otherwise. */}
      {!panelOpen && (
        <IconButton
          label={t("Show side panel")}
          command="panel"
          aria-expanded={false}
          aria-controls="side-panel"
          onClick={() => setPanelOpen(true)}
        >
          <PanelRight />
        </IconButton>
      )}
    </>
  );
  const topControls = (
    <>
      {trail.length > 0 && <Breadcrumb items={trail} tight />}
      {panelButtons}
    </>
  );
  // The view of the focused pane's tab, when it isn't a thread.
  const mainView =
    selection.kind === "new" ? (
      <NewThread
        // Each draft is its own screen, so opening another leaves this one as a draft.
        key={draft}
        draftId={draft}
        hostId={host.id}
        hosts={hosts}
        onHostChange={pickHost}
        groups={groups}
        groupId={group.id}
        onGroupChange={(groupId) => setSelection({ kind: "new", groupId, draft })}
        elsewhere={elsewhere}
        onPickElsewhere={(hostId, groupId) => openOnHost(hostId, { kind: "new", groupId, draft })}
        missing={new Set(hosts.filter((h) => lacksRepo(views[h.id], group.name)).map((h) => h.id))}
        listing={
          new Set(
            hosts
              .filter((h) =>
                views[h.id]?.state.repos.some((r) => isRepository(r) && r.name === group.name),
              )
              .map((h) => h.id),
          )
        }
        balanced={!selection.draft && !selection.stay}
        listed={!threads.loading}
        onOpenLoadBalancer={() => openSettings("connections")}
        shared={hosts.some(
          (h) =>
            h.id !== host.id &&
            views[h.id]?.state.repos.some((r) => isRepository(r) && r.name === group.name),
        )}
        local={host.id === localId}
        addRepo={threads.addRepo}
        start={threads.start}
        runOptions={connected && "runOptions" in connection.capabilities}
        onStarted={(threadId, background) => {
          if (!background) setSelection({ kind: "thread", threadId, started: true });
        }}
        disabledReason={offline}
        threadLinks={threadLinks}
        settingsClosed={settingsClosed.count}
        header={
          projectEntry && (
            <ProjectHeader
              entry={projectEntry}
              onBack={() => openMainPage("projects")}
              pinned={pins.includes(projectEntry.key)}
              onTogglePin={() => togglePinnedProject(projectEntry.key)}
              actionsFor={() => orchestratorActions(projectEntry)}
            />
          )
        }
        tray={
          projectRepo && (
            <RunTargetMenu
              hosts={projectHosts}
              hostId={host.id}
              onHostChange={(id) => {
                const there = views[id]?.state.repos.find(
                  (r) => r.project && r.name === projectRepo.name,
                );
                if (id !== host.id && there)
                  openOnHost(id, { kind: "new", groupId: there.id, draft });
              }}
            />
          )
        }
        aside={
          projectRepo &&
          "projectContext" in threads.capabilities && (
            <ProjectContext hostId={host.id} project={projectRepo} view={threads} />
          )
        }
        below={
          projectRepo && (
            <ProjectThreads
              host={host}
              project={projectRepo}
              computers={listed}
              onOpenThread={openHostThread}
            />
          )
        }
      />
    ) : (
      orchestrator && (
        <OrchestratorChat
          key={`${host.id}/${orchestrator.id}`}
          focused={!panelChat}
          compose={agentId ? undefined : compose}
          onComposed={composed}
          hostId={host.id}
          orchestrator={orchestrator}
          prompt={orchestrator.run && threads.state.runs[orchestrator.run]?.prompt}
          startOrchestrator={threads.startOrchestrator}
          updateOrchestrator={threads.updateOrchestrator}
          host={host}
          repo={threads.state.repos.find((r) => r.path === orchestrator.repoPath)?.id}
          asks={
            asks.length > 0 && (
              <AskCard
                asks={asks}
                onDismiss={(ask) => setPutOff((all) => new Set(all).add(ask.key))}
              />
            )
          }
          onFork={
            orchestrator.run && "orchestratorFork" in threads.capabilities
              ? (turnId) => forkOrchestrator(orchestrator, turnId)
              : undefined
          }
          threadLinks={agentLinks}
          settingsClosed={settingsClosed.count}
          given={
            context.loaded
              ? context.files
              : (justMade ?? (context.error || offline ? context.files : undefined))
          }
          justMade={!!justMade}
          suggest={suggest}
          onSuggest={(text) => setSuggest({ text })}
        />
      )
    );

  // A full page, as one card on the window's background, or with tabs off, the main pane itself.
  // Beside a rail its top row spans the rail too, so the card starts under that row.
  const pageCard = `relative pane-edge pane-card m-1.5 flex min-h-0 flex-1 flex-col overflow-clip rounded-prompt bg-pane ${rail ? "under-top-row" : ""}`;
  const pagePlain = "flex min-h-0 flex-1 flex-col";

  const page = (
    <div className="flex h-full">
      {hosts.map((h) => (
        <HostLoader key={h.id} hostId={h.id} onView={report} onNeedsYou={needsYou} />
      ))}
      <Notifications />
      {!onboarding && <AccountPrompts />}
      {orchestrator && (
        <OrchestratorSettingsDialog
          key={`${host.id}/${orchestrator.id}`}
          ref={orchestratorSettings}
          hostId={host.id}
          orchestrator={orchestrator}
          view={threads}
          repo={memoryRepo}
          runs={orchestratorRuns(threads.state, orchestrator.id, inOrchestrator).length}
          onOpenNotifications={() => openSettings("general")}
        />
      )}
      {!window.parallax.web && !window.parallax.computers && (
        <ConnectAfterSignIn onboarding={onboarding} />
      )}
      {onboarding && <Onboarding onStart={() => picker.current?.open()} />}
      {moveDialog && (
        <MoveRemoteControl
          key={`${moveDialog.hostId}:${moveDialog.runId}`}
          {...moveDialog}
          onKeep={() =>
            keptRemoteControl.set([...kept, `${moveDialog.hostId}:${moveDialog.runId}`])
          }
          onClose={() => {
            setMoveDismissed((now) => new Set(now).add(`${moveDialog.hostId}:${moveDialog.runId}`));
            setMoveDialog(undefined);
          }}
          onOpen={openHostThread}
        />
      )}
      <Splash
        ready={
          onboarding ||
          threads.state !== emptyThreads ||
          !!threads.error ||
          !!threads.outdated ||
          connection?.status === "failed"
        }
      />
      {failedList && (
        <CrashScreen
          title={
            listed.length > 1
              ? t("Couldn't load your threads on {{host}}", { host: failedList.host.name })
              : t("Couldn't load your threads")
          }
          message={t("Parallax couldn't read this computer's thread list.")}
          details={failedList.view.error!}
          action={{ label: t("Try again"), onClick: failedList.view.retry }}
          onDismiss={() => setSetAside((now) => new Set(now).add(failedList.view.error!))}
        />
      )}
      <CommandMenu
        ref={commandMenu}
        hosts={listed}
        actions={menuActions}
        repos={menuRepos}
        files={
          filesRunId && !settings && connected && "composerMenus" in connection.capabilities
            ? { hostId: host.id, runId: filesRunId }
            : undefined
        }
        grep={connected && "repoGrep" in connection.capabilities}
        theme={theme}
        onThemeChange={setTheme}
        onOpenThread={(hostId, threadId) => {
          setMainPage(undefined);
          openHostThread(hostId, threadId);
        }}
        onOpenOrchestrator={(hostId, orchestratorId) => {
          setSettings(null);
          openOrchestrator(hostId, orchestratorId);
          setShowHome({});
        }}
        // A document or media file opens as presented files do; any other, such as code, in the
        // Files view, which shows text.
        onOpenFile={(runId, path) => {
          // It opens in the side panel, which a page doesn't have.
          setMainPage(undefined);
          const name = path.slice(path.lastIndexOf("/") + 1);
          const kind = kindOf(name);
          if (kind !== "file") return openDoc({ runId, path, name, kind });
          setPanelOpen(true);
          setShowFiles({});
          setRevealFile({ runId, path });
        }}
      />
      <NewChatProject
        ref={newChatOrchestrator}
        create={threads.createProject}
        maxImageBytes={threads.iconImageBytes}
        onCreated={(project) => {
          setMainPage(undefined);
          setSelection({ kind: "new", groupId: project.id });
        }}
      />
      <NewThreadPicker
        ref={picker}
        hosts={hosts}
        groups={startGroups.filter((g) => !g.project)}
        repos={startState.repos}
        hostId={start.id}
        elsewhere={startElsewhere}
        lastUsed={repoLastUsed}
        onPick={pickStartRepo}
        onPickElsewhere={pickRepoOn}
        orchestrators={pickerOrchestrators}
        openHost={host.id}
        createOrchestrator={threads.createOrchestrator}
        onOrchestrator={(hostId, orchestrator, given) =>
          openOrchestrator(hostId, orchestrator.id, given)
        }
        onAddWorkspace={(source, onAdded) => addDialog.current?.open(source, onAdded)}
      />
      <AddDialog
        ref={addDialog}
        hosts={hosts}
        unbrowsable={unbrowsable(listed)}
        onNewProject={newProject}
      />
      {settings && (
        <SettingsDialog
          section={settings}
          listed={listed}
          theme={theme}
          onThemeChange={setTheme}
          sourceControlHost={settingsHost}
          onSourceControl={(hostId) => openSettings("sourceControl", hostId)}
          openHost={host.id}
          focus={settingsFocus}
          leaveRef={settingsLeave}
          onSection={(section, anchor) => showSettings(section, undefined, anchor)}
          onClose={() => {
            setSettings(null);
            setSettingsFocus(undefined);
          }}
        />
      )}
      {sidebarShown === "hidden" && (
        <div aria-hidden className="sidebar-peek-edge" onMouseEnter={() => setPeek(true)} />
      )}
      <Sidebar
        history={sidebarOpen && historyButtons}
        width={sidebarOpen ? leftWidth : peekWidth}
        onResize={sidebarShown === "hidden" ? undefined : (width) => resizePanel(0, width)}
        onRail={(on) => setSidebarView(on ? "rail" : "full")}
        open={sidebarShown !== "hidden" || peek === true}
        rail={rail}
        peek={sidebarShown === "hidden" && peek !== undefined}
        onPeekLeave={() => setPeek(false)}
        onNewThread={() => newThread()}
      >
        <ThreadList
          rail={rail}
          hosts={listed}
          host={host}
          selection={selection}
          onSelect={(hostId, next) => {
            // The open row, picked again, leaves Pull requests too.
            setMainPage(undefined);
            openOnHost(hostId, next);
            // An orchestrator opens on its orchestrator's chat and the orchestrator tab (0083).
            if (next.kind === "orchestrator") setShowHome({});
          }}
          onOpenSettings={openSettings}
          page={mainPage}
          onOpenPage={openMainPage}
          openProject={
            selection.kind === "new" && group.project && !mainPage
              ? `${host.id}/${group.id}`
              : undefined
          }
          orchestratorMenu={orchestratorMenu}
          onDelete={deleteThread}
          onAdd={() => addDialog.current?.open()}
          onNewThread={() => picker.current?.open()}
          onOpenBeside={(threadId) => setWorkspace((state) => openBeside(state, host.id, threadId))}
          onOpenInTab={
            tabsOn
              ? (hostId, threadId) => {
                  setMainPage(undefined);
                  setSettings(null);
                  setWorkspace((state) => openInTab(state, hostId, threadId));
                }
              : undefined
          }
        />
      </Sidebar>

      <div
        className={`relative flex min-w-0 flex-1 overflow-clip ${tabsOn ? "bg-pane-sidebar bg-clip-content" : "workspace-shell"}`}
        data-sidebar-open={sidebarOpen}
        data-rail={rail || undefined}
      >
        {/* An expanded side panel takes the main pane's place. */}
        <OpenDocumentContext value={openDoc}>
          <main
            hidden={expanded}
            className={`flex min-w-0 flex-1 flex-col ${tabsOn ? "" : "bg-pane"}`}
          >
            {mainPage === "projects" ? (
              <div className={tabsOn ? pageCard : pagePlain}>
                {/* The page's own heading names it, so the bar doesn't. */}
                <TopBar className={topBarInset}>{showSidebar}</TopBar>
                <ProjectsPage
                  entries={projectEntries(listed)}
                  pins={pins}
                  onOpen={(entry) => {
                    setMainPage(undefined);
                    openOnHost(entry.host.id, { kind: "new", groupId: entry.id });
                  }}
                  onTogglePin={togglePinnedProject}
                  actionsFor={orchestratorActions}
                  onNewProject={newProject}
                />
              </div>
            ) : mainPage === "usage" ? (
              <div className={tabsOn ? pageCard : pagePlain}>
                {/* The page's own heading names it, so the bar doesn't. */}
                <TopBar className={topBarInset}>{showSidebar}</TopBar>
                <UsagePage hosts={hosts} />
              </div>
            ) : mainPage === "pullRequests" ? (
              <div className={tabsOn ? pageCard : pagePlain}>
                {/* The page's own heading names it, so the bar doesn't. */}
                <TopBar className={topBarInset}>{showSidebar}</TopBar>
                <PullRequestsPage
                  entries={prEntries}
                  onOpenThread={(e) => {
                    setMainPage(undefined);
                    openOnHost(e.hostId, { kind: "thread", threadId: e.runId });
                  }}
                  onCompose={(e, text, send) => {
                    // Its chat mounts first, since StrictMode's extra mount would repeat a compose
                    // it mounts with.
                    flushSync(() => {
                      setMainPage(undefined);
                      openOnHost(e.hostId, { kind: "thread", threadId: e.runId });
                    });
                    // The chat is under its thread's expanded panel.
                    setExpandedPanels((panels) => ({
                      ...panels,
                      [JSON.stringify([e.hostId, "thread", e.runId])]: false,
                    }));
                    setCompose({ text, send });
                  }}
                  onSetUpGithub={(e) => openSettings("sourceControl", e.hostId)}
                />
              </div>
            ) : mainPage === "issues" ? (
              <div className={tabsOn ? pageCard : pagePlain}>
                {/* The page's own heading names it, so the bar doesn't. */}
                <TopBar className={topBarInset}>{showSidebar}</TopBar>
                <IssuesPage
                  hosts={hosts}
                  settingsClosed={settingsClosed.count}
                  onOpenTrackers={(hostId) => openSettings("issueTrackers", hostId)}
                  onOpenSourceControl={(hostId) => openSettings("sourceControl", hostId)}
                  onStartThread={({ hostId, issue }, body) => {
                    // A GitHub issue in the repository of its name on its computer, else No repo.
                    // Another tracker's in the repository open there, else No repo.
                    const state = (views[hostId] ?? idleThreads).state;
                    const fallback = hostId === host.id && !group.project ? group.id : noRepo;
                    const draft = issueDraft(
                      hostId,
                      draftGroup(issue, groupThreads(state), fallback, noRepo),
                      issue,
                      body,
                    );
                    drafts.put(draft);
                    openOnHost(hostId, { kind: "new", groupId: draft.groupId, draft: draft.id });
                  }}
                />
              </div>
            ) : (
              <>
                {!tabsOn && (
                  <TopBar className={`@container ${topBarInset}`}>
                    {showSidebar}
                    <div className="group/title flex min-w-0 items-center gap-0.5">
                      <Breadcrumb items={crumbs} />
                      {selection.kind === "thread" && <TitleMenu />}
                    </div>
                    <div className="ml-auto flex shrink-0 items-center gap-2">{panelButtons}</div>
                  </TopBar>
                )}
                <div ref={details.ref} className="relative flex min-h-0 flex-1">
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <div className={`relative flex min-h-0 flex-1 ${tabsOn ? "p-[3px]" : ""}`}>
                      <SplitTiles
                        tabs={tabsOn}
                        focused={workspace.panes.indexOf(focusedPane(workspace))}
                        cuts={workspace.cuts}
                        onResize={(cuts) => setWorkspace((state) => ({ ...state, cuts }))}
                        maximized={!!workspace.maximized}
                        leading={showSidebar}
                        leadingClass={leadingInset}
                        controls={topControls}
                        controlsClass={sidePanelOpen ? "" : "window-controls-inset"}
                        closable={closableTab}
                        hideTabs={!closableTab && !group.project}
                        underRow={rail}
                        onSelectTab={(tabId) => setWorkspace((state) => selectTab(state, tabId))}
                        onCloseTab={(tabId) => setWorkspace((state) => closeTab(state, tabId))}
                        onNewTab={(paneId) => {
                          if (paneId === workspace.focused) return newThread();
                          // In another pane, New thread takes that pane's computer and repository.
                          const tab = shownTab(workspace.panes.find((p) => p.id === paneId)!);
                          const { state } = views[tab.hostId] ?? idleThreads;
                          const thread = state.threads.find((t) => t.id === threadOf(tab));
                          setWorkspace((w) => ({ ...w, focused: paneId }));
                          openOnHost(tab.hostId, {
                            kind: "new",
                            stay: true,
                            groupId: thread
                              ? groupOf(state, thread)
                              : tab.selection.kind === "new"
                                ? tab.selection.groupId
                                : undefined,
                          });
                        }}
                        onDropOnTabs={(drop, paneId, before) => {
                          if (drop.kind === "tab")
                            return setWorkspace((state) => moveTab(state, drop.id, paneId, before));
                          const view = droppedView(drop.hostId, drop.runId);
                          setWorkspace((state) =>
                            placeView(state, drop.hostId, view, paneId, before),
                          );
                        }}
                        // A thread open in an orchestrator's side panel has its details there.
                        details={
                          !agentId &&
                          threadDetails(projectPage || ownSettings ? "hidden" : details.mode)
                        }
                        // A tab anywhere, or a sidebar thread not over a composer, which takes it to
                        // attach (PLX-378).
                        drop={{
                          accepts: (e) => {
                            const { types } = e.dataTransfer;
                            if (types.includes(tabDragType)) return true;
                            return !e.defaultPrevented && types.includes(threadDragType);
                          },
                          onDrop: (target, e) => {
                            const tabId = e.dataTransfer.getData(tabDragType);
                            const thread = draggedThread(e.dataTransfer);
                            const view = thread && droppedView(thread.hostId, thread.runId);
                            setWorkspace((state) => {
                              if (tabId)
                                return "zone" in target
                                  ? moveToZone(state, tabId, target.zone)
                                  : moveTab(state, tabId, target.paneId);
                              if (!thread || !view) return state;
                              return "zone" in target
                                ? openInZone(state, thread.hostId, view, target.zone)
                                : placeView(state, thread.hostId, view, target.paneId);
                            });
                          },
                        }}
                        items={workspace.panes.map((pane, side) => {
                          const tab = shownTab(pane);
                          const focused = pane.id === workspace.focused;
                          const view = views[tab.hostId] ?? idleThreads;
                          const threadId = threadOf(tab);
                          const paneThread = view.state.threads.find((t) => t.id === threadId);
                          const paneParent =
                            "threadLineage" in view.capabilities && paneThread
                              ? lineageOf(view.state, paneThread)?.parent?.id
                              : undefined;
                          const title = threadId ? view.state.titles[threadId] : undefined;
                          // Under a repository thread's composer: where it runs, its branch,
                          // and its pull requests (PLX-1459). Chat, a Project, and Remote Control have none.
                          const paneRun = threadId ? view.state.runs[threadId] : undefined;
                          const paneRepo = view.state.repos.find((r) => r.id === paneThread?.repo);
                          const paneHost = hosts.find((h) => h.id === tab.hostId);
                          const threadBar = paneRun &&
                            paneHost &&
                            paneRepo &&
                            isRepository(paneRepo) &&
                            !isRemoteControl(paneRun) && (
                              <ThreadBar
                                hostId={tab.hostId}
                                host={paneHost}
                                run={paneRun}
                                title={title}
                                prs={threadRun?.id === threadId ? prs : undefined}
                                canOpenPr={
                                  "openPr" in view.capabilities &&
                                  !!paneRun.diff &&
                                  !isRunning(paneRun.status) &&
                                  paneRun.status !== "accepted"
                                }
                                onPrOpened={(url) =>
                                  linksPrs ? openPr(url) : void window.open(url, "_blank")
                                }
                                onSetUpGithub={setUpGithub}
                              />
                            );
                          return {
                            // Keyed, so another run starts from an empty transcript.
                            key: threadId ? `${tab.hostId}/${threadId}` : `${pane.id}/${tab.id}`,
                            paneId: pane.id,
                            cells: pane.cells,
                            active: tab.id,
                            tabs: pane.tabs.map((t) => tabItem(t, views[t.hostId] ?? idleThreads)),
                            node: threadId ? (
                              <section
                                data-pane={tiled ? side : undefined}
                                data-focused={tiled && focused ? "" : undefined}
                                aria-label={tiled ? (title ?? t("Thread")) : undefined}
                                // Clicking or tabbing into a tile focuses it.
                                onPointerDownCapture={() =>
                                  !focused && setWorkspace((w) => selectTab(w, tab.id))
                                }
                                // A link to a pull request the thread links opens its view, not GitHub,
                                // unless a modifier key asks for the browser; the setting swaps the two.
                                onClickCapture={(e) => {
                                  const href = (e.target as Element)
                                    .closest?.("a[href]")
                                    ?.getAttribute("href");
                                  const pr =
                                    linksPrs &&
                                    href &&
                                    linkedPr(href, view.state.runs[threadId]?.pullRequests ?? []);
                                  const modified = e.metaKey || e.ctrlKey || e.shiftKey;
                                  const inApp = behaviorPrefs.get().prLinkClick === "parallax";
                                  if (!pr || modified === inApp) return;
                                  // Never reaching the link's own handler, which opens the browser.
                                  e.preventDefault();
                                  e.stopPropagation();
                                  // The menu it was in, such as the composer's list of them.
                                  (e.target as Element)
                                    .closest<HTMLElement>('[popover="auto"]')
                                    ?.hidePopover();
                                  openPr(pr);
                                }}
                                // Not focus the window or the app gives with nothing focused before, such as a
                                // notification's click or an approval card's.
                                onFocusCapture={(e) =>
                                  !focused &&
                                  e.relatedTarget &&
                                  setWorkspace((w) => selectTab(w, tab.id))
                                }
                                className="flex min-h-0 min-w-0 flex-1 flex-col"
                              >
                                <AgentChat
                                  hostId={tab.hostId}
                                  runId={threadId}
                                  prompt={view.state.runs[threadId]?.prompt}
                                  // The list's status goes stale once the run moves on, so only a start says so.
                                  going={
                                    focused &&
                                    tab.selection.kind === "thread" &&
                                    tab.selection.started
                                  }
                                  voiceFocused={focused}
                                  listed={view.state.runs[threadId]}
                                  compose={focused ? compose : undefined}
                                  onComposed={composed}
                                  threadLinks={threadLinks}
                                  subagent={
                                    focused && tab.selection.kind === "thread"
                                      ? tab.selection.subagent
                                      : undefined
                                  }
                                  onOpenSubagent={openSubagent}
                                  onSubagents={reportNative}
                                  onUsage={reportUsage}
                                  onPreview={(runId, reveal) => void showPreviews(runId, reveal)}
                                  onDevice={(runId, deviceId) =>
                                    void showAgentDevice(runId, deviceId)
                                  }
                                  parent={
                                    paneParent && (
                                      <ChildPill
                                        name={view.state.titles[paneParent] ?? t("Thread")}
                                        onOpen={() => openThreadId(paneParent)}
                                      />
                                    )
                                  }
                                  forked={!!paneThread?.forkedFrom}
                                  tab={threadBar || undefined}
                                  // The open thread's, the one App reads; another pane's chips stay neutral.
                                  pullRequests={threadRun?.id === threadId ? prs : undefined}
                                  onOpenChanges={(turn, path) => {
                                    setPanelOpen(true);
                                    setShowChanges({ runId: threadId, turn, path });
                                  }}
                                  onFork={
                                    "threadFork" in view.capabilities
                                      ? (turnId, choice) => forkThread(threadId, turnId, choice)
                                      : undefined
                                  }
                                />
                              </section>
                            ) : focused ? (
                              <div
                                data-focused={orchestrator && !panelChat ? "" : undefined}
                                onFocusCapture={() => setPanelChat(false)}
                                onPointerDownCapture={() => setPanelChat(false)}
                                className="flex min-h-0 min-w-0 flex-1 flex-col"
                              >
                                {mainView}
                              </div>
                            ) : (
                              // New thread and an orchestrator's chat read the open selection, so
                              // only the focused pane shows one.
                              <button
                                type="button"
                                onClick={() => setWorkspace((w) => selectTab(w, tab.id))}
                                className="flex flex-1 flex-col items-center justify-center gap-2 text-body text-muted-foreground hover:text-foreground [&_svg]:size-5"
                              >
                                {tabItem(tab, view).icon}
                                {tabItem(tab, view).title}
                              </button>
                            ),
                          };
                        })}
                      />
                    </div>
                  </div>
                </div>
              </>
            )}
            {/* Outside the views, so the terminals live on behind the other pages. */}
            <TerminalDrawer
              open={drawerOpen}
              folder={folder}
              deleted={deleted}
              onClose={toggleDrawer}
            />
          </main>
        </OpenDocumentContext>

        <SidePanel
          scope={panelKey}
          width={rightWidth}
          onResize={(width) => resizePanel(1, width)}
          open={sidePanelOpen}
          onClose={() => setPanelOpen(false)}
          expanded={expanded}
          onExpandedChange={setPanelExpanded}
          leading={expanded && showSidebar}
          topBarClassName={expanded ? leadingInset : ""}
          underTopRow={expanded && rail}
          remoteHost={host.id === localId ? undefined : host.name}
          browse={browse}
          changes={showChanges}
          agentTabs={
            threadRun && agentTabs?.runId === threadRun.id
              ? {
                  hostId: host.id,
                  backend: threadRun.backend,
                  ...agentTabs,
                  close: (tabId) => void closeAgentTab(agentTabs.runId, tabId),
                }
              : undefined
          }
          pullRequest={showPr}
          showDevice={showDevice}
          showThreads={showHome}
          showFiles={showFiles}
          filesTabs={
            filesRunId
              ? (tab) => <FileTabs store={openFilesOf(host.id, filesRunId)} {...tab} />
              : undefined
          }
          device={(shown) => (
            <DevicePanel hostId={host.id} runId={panelRun?.id} shown={shown} request={showDevice} />
          )}
          documents={{
            runId: filesRunId,
            open: showDoc,
            view: (doc) => (
              <DocumentView
                key={`${host.id}/${doc.runId}/${doc.path}`}
                hostId={host.id}
                doc={doc}
              />
            ),
          }}
          orchestrator={
            orchestrator && {
              waiting: waitingCount(orchestrator, current, inbox),
              back: agentId ? () => openAgent() : undefined,
              threads: (shown) => (
                <>
                  <ThreadsPanel
                    key={`${host.id}/${orchestrator.id}`}
                    orchestrator={orchestrator}
                    agents={current}
                    titles={threads.state.titles}
                    inbox={inbox}
                    answerable={answerable}
                    held={held}
                    inFront={shown}
                    onInFront={setTabInFront}
                    loading={!offline && threads.loading}
                    openId={agentId}
                    reveal={revealThreads}
                    onRevealed={() => setRevealThreads(undefined)}
                    onOpen={openAgent}
                  />
                  {agentId && (
                    <PanelThread
                      key={`${host.id}/${agentId}`}
                      title={plainTitle(agentTitle ?? "")}
                      state={agent && runState(agent, asked.has(agentId) ? 1 : 0)}
                      branch={agent?.branch ?? undefined}
                      shown={shown}
                      onShown={setThreadInFront}
                      news={inbox.items.flatMap((i) =>
                        i.run === agentId &&
                        !i.seenAt &&
                        !waitsOnAnswer(
                          i,
                          inbox.questions,
                          asksOf(threads.state, agentId) + (toLand(agentId) ? 1 : 0),
                        )
                          ? [i.id]
                          : [],
                      )}
                      onRead={(ids) => void inbox.seen(ids)}
                      onBack={() => openAgent()}
                      onOpenMain={() => openThreadId(agentId)}
                      onDetails={() => agentDetails.toggle()}
                      bodyRef={agentDetails.ref}
                    >
                      <div
                        data-focused={panelChat ? "" : undefined}
                        onFocusCapture={() => setPanelChat(true)}
                        onPointerDownCapture={() => setPanelChat(true)}
                        className="flex min-h-0 min-w-0 flex-1 flex-col"
                      >
                        <AgentChat
                          hostId={host.id}
                          runId={agentId}
                          prompt={agent?.prompt}
                          // An orchestrator's threads are kept current.
                          going={isRunning(agent?.status)}
                          listed={agent}
                          orchestratorMode={orchestrator.permission}
                          threadLinks={agentLinks}
                          compose={compose}
                          onComposed={composed}
                          voiceFocused={panelChat}
                          placeholder={t("Reply to this thread…")}
                          label={t("Reply to this thread")}
                          asks={(focusComposer) =>
                            answerable && (
                              <ThreadQuestion
                                runId={agentId}
                                inbox={inbox}
                                onAnswered={focusComposer}
                              />
                            )
                          }
                        />
                      </div>
                      {threadDetails(agentDetails.mode)}
                    </PanelThread>
                  )}
                </>
              ),
              context: (
                <ContextView
                  key={`${host.id}/${orchestrator.id}`}
                  hostId={host.id}
                  orchestrator={orchestrator.id}
                  repo={memoryRepo}
                  context={context}
                  onAskPlan={() => {
                    // The chat is under an expanded panel.
                    setPanelExpanded(false);
                    setSuggest({
                      text: t(
                        "Break this work into steps, say what depends on what, and wait for my go-ahead before you start any threads.",
                      ),
                    });
                  }}
                  onManage={() => orchestratorSettings.current?.open("memory")}
                />
              ),
            }
          }
          pullRequests={
            linksPrs && panelRun
              ? {
                  urls: prs.urls,
                  get: prs.get,
                  list: <PullRequestList prs={prs} onOpen={openPr} />,
                  view: (url) => (
                    <PullRequestView
                      key={`${host.id}/${panelRun.id}`}
                      url={url}
                      prs={prs}
                      onSetUpGithub={setUpGithub}
                      onBrowse={(page) => {
                        setPanelOpen(true);
                        setBrowse({ url: page });
                      }}
                      onCompose={(text, send) => composeFor({ text, send })}
                    />
                  ),
                }
              : undefined
          }
          changesView={
            panelRun && (
              <ChangesPanel
                key={`${host.id}/${panelRun.id}`}
                hostId={host.id}
                runId={panelRun.id}
                prompt={panelRun.prompt}
                backend={panelRun.backend}
                sessionId={panelRun.sessionId}
                running={isRunning(panelRun.status)}
                version={threads.state.checkpoints[panelRun.id]}
                request={showChanges}
                onRequestShown={() => setShowChanges(undefined)}
                unavailable={
                  offline ??
                  (connected && "checkpoints" in connection.capabilities
                    ? undefined
                    : t("Update Parallax on this host to see a thread's changes."))
                }
                reviewScopes={connected && "reviewScopes" in connection.capabilities}
                onCompose={(text) => composeFor({ text, send: false })}
              />
            )
          }
          files={
            filesRunId && (
              <FilesPanel
                key={`${host.id}/${filesRunId}`}
                hostId={host.id}
                runId={filesRunId}
                folder={
                  selection.kind === "thread" && folder?.path !== "~" ? folder?.path : undefined
                }
                unavailable={
                  offline ??
                  (connected && "files" in connection.capabilities
                    ? undefined
                    : t("Update Parallax on this host to browse a thread's files."))
                }
                editable={connected && "fileEdit" in connection.capabilities}
                writable={connected && "fileWrite" in connection.capabilities}
                grep={connected && "repoGrep" in connection.capabilities}
                reveal={revealFile?.runId === filesRunId ? revealFile : undefined}
              />
            )
          }
          terminal={(shown, empty) => (
            <TerminalPool
              prefix="panel"
              label={t("Side panel terminal")}
              active={shown ? panelFolder : undefined}
              deleted={deleted}
              empty={empty}
            />
          )}
        />
      </div>
    </div>
  );
  return <SharedRepoIcons value={repoIcons}>{page}</SharedRepoIcons>;
}

/**
 * Why Local folder can't browse a computer, by id. This computer's folders are read by main, so it
 * always can; another needs a connected plxd with `hostFolders`.
 */
const unbrowsable = (listed: { host: Host; view: ThreadsView }[]) =>
  new Map(
    listed.flatMap(({ host, view }): [string, string][] =>
      host.id === localId || "hostFolders" in view.capabilities
        ? []
        : [
            [
              host.id,
              Object.keys(view.capabilities).length ? t("Update plxd to browse") : t("Offline"),
            ],
          ],
    ),
  );

const stepButton =
  "grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground enabled:hover:bg-hover enabled:hover:text-foreground disabled:opacity-35 [&_svg]:size-4";

/** Loads one host's threads and orchestrators and hands them up, whenever they change. */
function HostLoader({
  hostId,
  onView,
  onNeedsYou,
}: {
  hostId: string;
  onView: (hostId: string, view: ThreadsView) => void;
  onNeedsYou: (hostId: string, orchestratorId: string, item: InboxItem) => void;
}) {
  const connection = useShownConnection(hostId);
  const capabilities = connection?.status === "connected" ? connection.capabilities : undefined;
  const opening = connection?.status === "connecting" || !!capabilities;
  const view = useThreads(
    hostId,
    capabilities,
    opening,
    iconImageBytes(connection),
    (orchestratorId, item) => onNeedsYou(hostId, orchestratorId, item),
  );
  useEffect(() => onView(hostId, view), [hostId, view, onView]);
  return null;
}

/** The open thread's menu, as its card in the sidebar has: it shows beside the title on hover. */
function TitleMenu() {
  return (
    <button
      type="button"
      aria-label={t("Thread actions")}
      title={t("More")}
      aria-haspopup="menu"
      onClick={(e) => {
        const at = e.currentTarget.getBoundingClientRect();
        const open = () => {
          const row = document.querySelector('#sidebar [data-row][aria-current="page"]');
          const button = row?.parentElement?.querySelector<HTMLElement>("[data-row-actions]");
          const menu = document.getElementById(button?.getAttribute("popovertarget") ?? "");
          if (!button || !menu) return false;
          button.click();
          // Under the title rather than the card.
          Object.assign(menu.style, {
            positionAnchor: "none",
            positionArea: "none",
            inset: `${at.bottom + 6}px auto auto ${at.left}px`,
            margin: "0",
          });
          menu.addEventListener("toggle", (t) => {
            if ((t as ToggleEvent).newState === "closed") menu.removeAttribute("style");
          });
          return true;
        };
        if (open()) return;
        // A working thread's card is in its section, which may be closed.
        document
          .querySelectorAll<HTMLElement>("#sidebar details:not([open]) > summary")
          .forEach((summary) => summary.click());
        window.setTimeout(open, 80);
      }}
      className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-100 group-hover/title:opacity-100 hover:bg-hover hover:text-foreground focus-visible:opacity-100"
    >
      <Ellipsis aria-hidden className="size-4" />
    </button>
  );
}
