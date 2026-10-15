import {
  AlarmClock,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Bot,
  CalendarClock,
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  Columns2,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CirclePause,
  CircleSlash,
  Ellipsis,
  FileDiff,
  Folder,
  FolderPlus,
  GitBranch,
  GitMerge,
  GitPullRequest,
  HardDrive,
  Keyboard,
  Layers,
  ListFilter,
  ListPlus,
  LoaderCircle,
  Palette,
  PanelLeftClose,
  Pencil,
  Pin,
  Plus,
  Search,
  Server,
  Settings,
  SquareDashed,
  SquarePen,
  SlidersHorizontal,
  SquareTerminal,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
  type RefObject,
  type SVGProps,
  type ToggleEvent,
} from "react";

import type {
  AgentRun,
  AgentStatus,
  Project,
  ProjectAutonomy,
  ProjectIcon as ProjectIconValue,
  PullRequest,
  Repo,
  Thread,
} from "../protocol/generated/protocol";
import type { RpcError } from "../preload/bridge";
import type { Selection, SettingsSection, Split } from "./App";
import { clock } from "./Approval";
import { AddDialog, type AddDialogHandle } from "./AddDialog";
import {
  attentionOf,
  initials,
  lastPrompt,
  mostUrgent,
  projectAttention,
  snoozeChoices,
  snoozed,
  type Attention,
} from "./attention";
import { AttentionBadge } from "./AttentionMark";
import { locale } from "./locale";
import { AutonomyChoice } from "./ProjectPermission";
import { resumeTime } from "./ResumeCard";
import { ConnectionStatus } from "./ConnectionStatus";
import { DeviceIcon } from "./DeviceIcon";
import { hostIcon } from "./RunTargetMenu";
import { ProfileButton } from "./ProfileMenu";
import { localId, type Host } from "./hosts";
import { IconPicker } from "./IconPicker";
import { imageUrl } from "./images";
import { ClaudeLogo, CursorLogo, OpenAILogo, ParallaxMark } from "./logos";
import { iconColors, iconLook } from "./projectIcons";
import { ForkMenu } from "./Fork";
import { archivePageSize, sidebarPrefs } from "./sidebarPrefs";
import { dragThread, draggedThread, threadDragType } from "./threadDrag";
import {
  allTags,
  compareRows,
  currentView,
  defaultView,
  inView,
  matchesSearch,
  newId,
  organize,
  organizer,
  prStatus,
  prStatusNames,
  prStatuses,
  updateView,
  type GroupBy,
  type Organizer,
  type Section,
  type SortBy,
  type Sortable,
  type View,
} from "./organize";
import {
  asksOf,
  waitingOf,
  projectRuns,
  threadProjects,
  type ForkChoice,
  type ProjectChange,
  type ThreadsView,
} from "./threads";
import { accountLabel, isRunning, statusLabel as runStatusLabel } from "./transcript";
import {
  ConfirmDialog,
  IconButton,
  Menu,
  menuItem,
  menuPanel,
  moveFocus,
  openOnContextMenu,
  RowBadge,
  rowShortcut,
  TopBar,
  useModHeld,
} from "./ui";
import { PanelResize } from "./PanelResize";
import { lookOf, numberOf } from "./PullRequests";
import { instanceLogo, instanceName } from "./providers";
import { UpdateButton } from "./Update";
import { clockOptions } from "./prefs";
import { useShortcutLabel } from "./keybindings";

const row =
  "flex w-full items-center gap-2 rounded-md px-2 py-[5px] text-left text-[13px] hover:bg-hover";
const current = "bg-selected text-foreground";
const sectionHeading =
  "flex h-7 items-center gap-1 px-2 text-[12px] font-medium text-faint-foreground";
const emptyNote = "px-2 py-1 text-[12.5px] text-faint-foreground";

interface SidebarProps {
  width?: number;
  onResize?: (width: number) => void;
  open: boolean;
  /** Shown over the main pane from the rail (SidebarRail), until the pointer leaves. */
  overlay?: boolean;
  /** Hides it, or for an overlay, keeps it open in its place. */
  onClose: () => void;
  onNewThread: () => void;
  children: ReactNode;
}

/**
 * The left column. Its top row holds the macOS traffic lights, then the toggle at the same
 * spot the main pane shows it while this column is hidden, then the app's mark and name, which
 * open a new thread. As an overlay, the toggle keeps it open instead.
 */
export function Sidebar({
  open,
  overlay = false,
  onClose,
  onNewThread,
  children,
  width = 256,
  onResize,
}: SidebarProps) {
  return (
    <nav
      id="sidebar"
      aria-label="Sidebar"
      hidden={!open}
      style={{ width }}
      className={`flex min-w-0 shrink-0 flex-col border-r border-border bg-sidebar ${overlay ? "absolute inset-y-0 left-full z-40 shadow-composer" : "relative"}`}
    >
      {onResize && <PanelResize side="left" width={width} onResize={onResize} />}
      <TopBar className={overlay ? "" : "traffic-light-inset"}>
        {overlay ? (
          <IconButton label="Keep sidebar open" command="sidebar" onClick={onClose}>
            <Pin />
          </IconButton>
        ) : (
          <IconButton
            label="Hide sidebar"
            command="sidebar"
            aria-expanded
            aria-controls="sidebar"
            onClick={onClose}
          >
            <PanelLeftClose />
          </IconButton>
        )}
        <button
          type="button"
          onClick={onNewThread}
          className="mr-auto flex items-center gap-1.5 rounded-md px-1 py-0.5 font-brand text-[14px] font-semibold tracking-tight text-foreground hover:bg-hover"
        >
          <ParallaxMark className="size-5" />
          Parallax
        </button>
      </TopBar>
      {children}
    </nav>
  );
}

// How long the pointer rests on the rail before the sidebar opens over the main pane.
const peekDelay = 200;
// The most threads the rail shows.
const railSize = 16;

/**
 * The sidebar while it's hidden (PLX-789): a column with New thread, then an icon for each thread
 * or Project that needs the user, then those working, then the most recent, each with its status as
 * a dot, opening it. Resting on the column opens the full sidebar, `children`, over the main pane
 * while `peek`, until the pointer leaves both.
 */
export function SidebarRail({
  hosts,
  host,
  selection,
  onSelect,
  onNewThread,
  peek,
  onPeek,
  children,
}: Pick<ThreadListProps, "hosts" | "host" | "selection" | "onSelect" | "onNewThread"> & {
  peek: boolean;
  onPeek: (peek: boolean) => void;
  children: ReactNode;
}) {
  const timer = useRef<number>(undefined);
  const o = organizer.use();
  const now = useMinute();
  const items = listItems(hosts, o.tags, () => undefined)
    .filter(
      (i) => i.kind === "project" || (!i.thread.archived && !snoozed(i.thread, i.attention, now)),
    )
    .sort(compareRows("status"))
    .slice(0, railSize);
  const dots: Partial<Record<Attention, string>> = {
    needsYou: "bg-warning",
    working: "bg-working",
    monitoring: "bg-working",
    waiting: "bg-working",
    done: "bg-added",
    failed: "bg-danger",
  };
  const leave = () => {
    window.clearTimeout(timer.current);
    onPeek(false);
  };
  return (
    <div className="relative z-30 flex shrink-0" onMouseLeave={leave}>
      <div
        aria-label="Sidebar rail"
        role="navigation"
        onMouseEnter={() => {
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => onPeek(true), peekDelay);
        }}
        className="flex w-12 flex-col items-center gap-1 border-r border-border bg-sidebar pb-2"
      >
        <div className="titlebar h-13 w-full shrink-0" />
        <IconButton label="New thread" command="newThread" onClick={onNewThread}>
          <SquarePen />
        </IconButton>
        <div aria-hidden className="my-1 h-px w-6 shrink-0 bg-border" />
        <ul className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto">
          {items.map((i) => {
            const selected =
              i.host.id === host.id &&
              (i.kind === "thread"
                ? selection.kind === "thread" && selection.threadId === i.thread.id
                : selection.kind === "project" && selection.projectId === i.project.id);
            return (
              <li key={i.key}>
                <button
                  type="button"
                  aria-label={i.title}
                  aria-current={selected ? "page" : undefined}
                  onClick={() =>
                    onSelect(
                      i.host.id,
                      i.kind === "thread"
                        ? { kind: "thread", threadId: i.thread.id }
                        : { kind: "project", projectId: i.project.id },
                    )
                  }
                  className="relative grid size-8 place-items-center rounded-md hover:bg-hover aria-[current=page]:bg-selected [&_svg]:size-5 [&>span:first-child]:size-5 [&>span:first-child]:text-[10px]"
                >
                  {i.kind === "project" ? (
                    <ProjectIcon icon={i.project.icon} />
                  ) : (
                    <RepoIcon repo={i.repo} />
                  )}
                  {dots[i.attention] && (
                    <span
                      aria-hidden
                      className={`absolute top-1 right-1 size-2 rounded-full ring-2 ring-sidebar ${dots[i.attention]}`}
                    />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      {peek && children}
    </div>
  );
}

/** A host and its threads and Projects, as the sidebar merges them. */
export interface HostThreads {
  host: Host;
  view: ThreadsView;
}

interface ThreadListProps {
  /** Every host's list, this computer first. */
  hosts: HostThreads[];
  /** The open host: where a new Project goes by default, and whose connection the footer shows. */
  host: Host;
  selection: Selection;
  /** Opens something on `hostId`, which becomes the open host. */
  onSelect: (hostId: string, selection: Selection) => void;
  /** Opens a Project, on another host by opening that host first. */
  onOpenProject: (hostId: string, projectId: string) => void;
  onOpenSettings: (section: SettingsSection) => void;
  /** Opens the Pull requests page, in place of the main pane. */
  onOpenPullRequests: () => void;
  /** Deletes a thread. Resolves to an error message, or undefined. */
  onDelete: (hostId: string, thread: Thread) => Promise<string | undefined>;
  /** New thread, which opens Mod+N's picker of the repository it goes in. */
  onNewThread: () => void;
  /** The two threads open side by side (PLX-587), shown together above the list. */
  split?: Split;
  /** Opens a thread of the open host beside the open thread. */
  onOpenBeside: (threadId: string) => void;
  /** Closes a thread's side of the split. */
  onClosePane: (threadId: string) => void;
}

/**
 * A Project's icon, in the sidebar, the breadcrumb, its chat, and Create Project: its uploaded
 * image as a rounded square (0038), else its glyph in its color, or `Layers` in the accent
 * for none, or for a name or color this app doesn't know.
 */
export function ProjectIcon({
  icon,
  className = "",
}: {
  icon?: ProjectIconValue;
  className?: string;
}) {
  // An <svg> like the glyph's, so every place's glyph size (`[&_svg]:size-*`) fits the image too.
  if (icon?.image)
    return (
      <svg
        aria-hidden
        data-icon-image
        viewBox="0 0 24 24"
        width={24}
        height={24}
        className={`[clip-path:inset(0_round_22%)] ${className}`}
      >
        <image
          href={imageUrl(icon.image)}
          width={24}
          height={24}
          preserveAspectRatio="xMidYMid slice"
        />
      </svg>
    );
  const { Icon, color } = iconLook(icon);
  return <Icon aria-hidden className={`${color} ${className}`} />;
}

/**
 * A repo's icon: the one the user chose, in a Project's shape (0033), or else its initials on a
 * tile in a color picked from its name. No Repo is a dashed square.
 */
export function RepoIcon({ repo }: { repo?: Repo }) {
  if (!repo || repo.scratch)
    return <SquareDashed aria-hidden className="size-4 shrink-0 text-faint-foreground" />;
  if (repo.icon) return <ProjectIcon icon={repo.icon} className="size-4 shrink-0" />;
  const palette = iconColors.slice(1);
  let hash = 0;
  for (let i = 0; i < repo.name.length; i++) hash = (hash * 31 + repo.name.charCodeAt(i)) | 0;
  const color = palette[Math.abs(hash) % palette.length]!.text;
  return (
    <span
      aria-hidden
      className={`grid size-4 shrink-0 place-items-center rounded-[4px] bg-current/15 text-[8.5px] leading-none font-bold ${color}`}
    >
      {/* Drawn from the attribute, so the tile adds nothing to the text around it. */}
      <span data-initials={initials(repo.name)} className="before:content-[attr(data-initials)]" />
    </span>
  );
}

// How long a pointer rests on a thread before its card shows. Moving to another thread while
// one shows switches at once.
const cardDelay = 450;

/**
 * Why Local folder can't browse a computer, by id. This computer's folders are read by main, so it
 * always can; another needs a connected plxd with `hostFolders`.
 */
const unbrowsable = (hosts: HostThreads[]) =>
  new Map(
    hosts.flatMap(({ host, view }): [string, string][] =>
      host.id === localId || "hostFolders" in view.capabilities
        ? []
        : [[host.id, Object.keys(view.capabilities).length ? "Update plxd to browse" : "Offline"]],
    ),
  );

/** One row of the list: a thread, or a Project, with its host, what it asks of the user, and how it's organized. */
type Item = (
  | { kind: "thread"; thread: Thread }
  | { kind: "project"; project: Project; runs: AgentRun[] }
) &
  Sortable & {
    key: string;
    host: Host;
    view: ThreadsView;
    repo?: Repo;
    /** Its repo as a View names it (`${hostId}/${repoId}`), or undefined for none. */
    repoKey?: string;
    tags: string[];
    /** Its linked pull requests' URLs, oldest first, and each as read. */
    prUrls: readonly string[];
    prs: (PullRequest | undefined)[];
  };

/** Reads a thread's linked pull request, by host, run, and URL, once read. */
type PrReader = (hostId: string, runId: string, url: string) => PullRequest | undefined;

/**
 * Every host's threads and Projects as rows, with `tags` and the pull requests `prOf` has read.
 * A Project's children show only inside it, and count toward its row's status (0042).
 */
function listItems(hosts: HostThreads[], tags: Record<string, string[]>, prOf: PrReader): Item[] {
  return hosts.flatMap(({ host: h, view }) => {
    const { state } = view;
    const repoOf = (r?: Repo) => (r && !r.scratch ? `${h.id}/${r.id}` : undefined);
    const inProject = threadProjects(state);
    const threads = state.threads
      .filter((t) => !inProject.get(t.id))
      .map((t): Item => {
        const run = state.runs[t.id];
        const repo = state.repos.find((r) => r.id === t.repo);
        const key = `${h.id}/${t.id}`;
        const prUrls = run?.pullRequests ?? [];
        return {
          kind: "thread",
          thread: t,
          key,
          host: h,
          view,
          repo,
          repoKey: repoOf(repo),
          title: state.titles[t.id] ?? "Thread",
          attention: attentionOf(t, run, asksOf(state, t.id), waitingOf(state, t.id)),
          at: lastPrompt(t),
          created: t.createdAt,
          tags: tags[key] ?? [],
          prUrls,
          prs: prUrls.map((url) => prOf(h.id, t.id, url)),
          pr: "none",
        };
      });
    const projects = state.projects.map((p): Item => {
      const runs = projectRuns(state, p.id, inProject);
      const repo = state.repos.find((r) => r.path === p.repoPath);
      const key = `${h.id}/${p.id}`;
      return {
        kind: "project",
        project: p,
        runs,
        key,
        host: h,
        view,
        repo,
        repoKey: repoOf(repo),
        title: p.name,
        attention: projectAttention(runs, (id) => asksOf(state, id)),
        at: p.updatedAt,
        created: p.updatedAt,
        tags: tags[key] ?? [],
        prUrls: [],
        prs: [],
        pr: "none",
      };
    });
    return [...threads, ...projects].map((i) => ({ ...i, pr: prStatus(i.prs) }));
  });
}

/**
 * Reads each of `wanted`'s linked pull requests once while the list is mounted, for its row's look
 * and the PR status order and groups, re-rendering as each lands. Not polled: a row's state is as
 * of when the sidebar loaded it.
 */
function usePrReads(
  wanted: { hostId: string; runId: string; urls: readonly string[] }[],
): PrReader {
  const [reads, setReads] = useState<Readonly<Record<string, PullRequest>>>({});
  const asked = useRef(new Set<string>());
  const all = wanted
    .flatMap((w) => w.urls.map((url) => JSON.stringify([w.hostId, w.runId, url])))
    .join("\n");
  useEffect(() => {
    for (const key of all ? all.split("\n") : []) {
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      const [hostId, runId, url] = JSON.parse(key) as [string, string, string];
      void window.parallax.request(hostId, "pr/view", { runId, url }).then((answer) => {
        if ("result" in answer) setReads((r) => ({ ...r, [key]: answer.result }));
      });
    }
  }, [all]);
  return (hostId, runId, url) => reads[JSON.stringify([hostId, runId, url])];
}

/** A heading and its rows: Needs you, a section, a repo, a pull request status, or a tag. */
interface Group {
  /** Its collapsed state's key. */
  id: string;
  name: string;
  items: Item[];
  /** The user's section it shows, which can be renamed, moved, and deleted. */
  section?: Section;
  /** Dropping a thread on it files it here: a section's id, or null for none. */
  drop?: string | null;
  /** What it says while empty, or nothing to show no note. */
  empty?: string;
}

/**
 * Unless a row of the open View is already there, the rows of `items` in `view`'s groups, in its
 * sort, under Needs you: Sections lists the user's sections, then Projects and Threads for the
 * rest; Repo, PR status, and Tag group by each (a row with two tags shows under both); None is
 * one Threads group.
 */
function groupItems(view: View, o: Organizer, items: Item[], hasProjects: boolean): Group[] {
  const needs = items.filter((i) => i.attention === "needsYou");
  const rest = items.filter((i) => i.attention !== "needsYou");
  const groups: Group[] = needs.length ? [{ id: "needs", name: "Needs you", items: needs }] : [];
  const by = (name: (i: Item) => string[]) => {
    const names = new Map<string, Item[]>();
    for (const i of rest) for (const n of name(i)) names.set(n, [...(names.get(n) ?? []), i]);
    return names;
  };
  if (view.group === "sections") {
    const sectioned = new Set(o.sections.map((s) => s.id));
    const placed = (i: Item) =>
      sectioned.has(o.placed[i.key] ?? "") ? o.placed[i.key] : undefined;
    for (const s of o.sections)
      groups.push({
        id: `section:${s.id}`,
        name: s.name,
        section: s,
        drop: s.id,
        items: rest.filter((i) => placed(i) === s.id),
        empty: "Drag threads here",
      });
    const loose = rest.filter((i) => !placed(i));
    if (hasProjects)
      groups.push({
        id: "projects",
        name: "Projects",
        drop: null,
        items: loose.filter((i) => i.kind === "project"),
        empty: "Nothing matches",
      });
    groups.push({
      id: "threads",
      name: "Threads",
      drop: null,
      items: loose.filter((i) => i.kind === "thread"),
    });
  } else if (view.group === "repo") {
    const repos = by((i) => [i.repo && !i.repo.scratch ? i.repo.name : ""]);
    const names = [...repos.keys()].sort((a, b) => (!a ? 1 : !b ? -1 : a.localeCompare(b)));
    for (const n of names)
      groups.push({ id: `repo:${n}`, name: n || "No repo", items: repos.get(n)! });
  } else if (view.group === "pr") {
    const statuses = by((i) => [i.pr]);
    for (const s of prStatuses)
      if (statuses.has(s))
        groups.push({ id: `pr:${s}`, name: prStatusNames[s], items: statuses.get(s)! });
  } else if (view.group === "tag") {
    const tagged = by((i) => (i.tags.length ? i.tags : [""]));
    const names = [...tagged.keys()].sort((a, b) => (!a ? 1 : !b ? -1 : a.localeCompare(b)));
    for (const n of names)
      groups.push({ id: `tag:${n}`, name: n ? `#${n}` : "No tag", items: tagged.get(n)! });
  } else groups.push({ id: "threads", name: "Threads", items: rest });
  return groups;
}

/**
 * The open View's header: the View menu, New section, and View options. Then search, the Repos
 * filter, a menu to create a Project or add a repository, and New thread, and the View's tag
 * filter. Then every host's Projects and threads in the View's groups (groupItems), in its sort
 * (0033, PLX-789). A thread row shows its repo, how long ago it was prompted or what it asks of the
 * user, its title, branch, pull requests, and tags, or with Compact, one line. A thread's children
 * (0041) nest under it, collapsed behind their count and most urgent status, unless the View lists
 * them flat, but a Project's children show only inside it, its row showing their combined status
 * (0042). Snoozed and Archived threads sit in drawers, archived ones a page at a time (a setting,
 * sidebarPrefs). Resting on a thread shows a card. Dragging a thread onto a section files it there.
 */
export function ThreadList({
  hosts,
  host,
  selection,
  onSelect,
  onOpenProject,
  onOpenSettings,
  onOpenPullRequests,
  onDelete,
  onNewThread,
  split,
  onOpenBeside,
  onClosePane,
}: ThreadListProps) {
  const addDialog = useRef<AddDialogHandle>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const listId = useId();
  // The thread or Project the delete dialog asks about.
  const [toDelete, setToDelete] = useState<Item>();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [query, setQuery] = useState("");
  const o = organizer.use();
  const view = currentView(o);
  // A repo or Space that's gone, deleted or not loaded yet, is left out of the View's filter, keeping
  // it for its return.
  const known = new Set(
    hosts.flatMap(({ host: h, view: v }) =>
      v.state.repos.filter((r) => !r.scratch).map((r) => `${h.id}/${r.id}`),
    ),
  );
  const repos = view.repos.filter((r) => r === "none" || known.has(r));
  const filtered = { ...view, repos };
  const { pageArchived } = sidebarPrefs.use();
  // The section whose name is being edited, as New section opens it.
  const [renaming, setRenaming] = useState<string>();
  // The group a dragged thread is over.
  const [dropOver, setDropOver] = useState<string>();
  // The threads whose children show, by key, and the open thread whose groups were last opened.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [revealed, setRevealed] = useState<string>();
  const card = useRef<CardHandle>(null);
  // Snoozes end on time even with nothing else changing.
  const now = useMinute();

  const open = hosts.find((h) => h.host.id === host.id)?.view;
  const many = hosts.length > 1;
  const q = query.trim();

  const prOf = usePrReads(
    hosts.flatMap(({ host: h, view: v }) =>
      v.state.threads
        .filter((t) => !t.archived && v.state.runs[t.id]?.pullRequests?.length)
        .map((t) => ({ hostId: h.id, runId: t.id, urls: v.state.runs[t.id]!.pullRequests! })),
    ),
  );
  const items = listItems(hosts, o.tags, prOf);
  const shown = items
    .filter((i) => inView(filtered, i.repoKey, i.tags) && (!q || matchesSearch(q, i.title, i.tags)))
    .sort(compareRows(view.sort));
  const isSnoozed = (i: Item) => i.kind === "thread" && snoozed(i.thread, i.attention, now);
  const isArchived = (i: Item) => i.kind === "thread" && !!i.thread.archived;
  const pool = shown.filter((i) => !isArchived(i) && !isSnoozed(i));
  const snoozedItems = shown.filter((i) => !isArchived(i) && isSnoozed(i));
  const archived = shown.filter(isArchived);
  // The Projects group shows once any host has a Project, even while search or the View hides
  // them all.
  const hasProjects = items.some((i) => i.kind === "project");

  // With the View nesting them, a thread whose parent is in the list nests under it (0041), oldest
  // first, collapsed until opened or until one of them is the open thread.
  const parentKey = (i: Item) =>
    view.nested && i.kind === "thread" && "threadLineage" in i.view.capabilities && i.thread.parent
      ? `${i.host.id}/${i.thread.parent}`
      : undefined;
  const inList = new Set(pool.map((i) => i.key));
  const children = new Map<string, Item[]>();
  for (const i of [...pool].sort((a, b) => a.created.localeCompare(b.created))) {
    const key = parentKey(i);
    if (key && inList.has(key)) children.set(key, [...(children.get(key) ?? []), i]);
  }
  const tops = pool.filter((i) => !inList.has(parentKey(i) ?? ""));
  const groups = groupItems(view, o, tops, hasProjects);
  const selectedKey = selection.kind === "thread" ? `${host.id}/${selection.threadId}` : undefined;
  if (selectedKey !== revealed) {
    setRevealed(selectedKey);
    // Opens the groups the open thread is in, so its row shows. A loop of parents stops.
    const byKey = new Map(pool.map((i) => [i.key, i]));
    const opened = new Set(expanded);
    const chosen = selectedKey === undefined ? undefined : byKey.get(selectedKey);
    let up = chosen && parentKey(chosen);
    while (up && byKey.has(up) && !opened.has(up)) {
      opened.add(up);
      up = parentKey(byKey.get(up)!);
    }
    if (opened.size !== expanded.size) setExpanded(opened);
  }
  // The rows shown, in order, a group's children after their parent while it's open.
  const flat = (i: Item): Item[] => [
    i,
    ...(expanded.has(i.key) ? (children.get(i.key) ?? []).flatMap(flat) : []),
  ];
  const isCollapsed = (g: Group) => o.collapsed.includes(g.id);

  // Mod+1 to Mod+9 open the first nine rows shown, which show their badges while Mod is held, in
  // the groups' order. A collapsed group's rows get no numbers.
  const listed = groups.flatMap((g) => (isCollapsed(g) ? [] : g.items.flatMap(flat)));
  const modHeld = useModHeld();
  const openItem = (item: Item) =>
    onSelect(
      item.host.id,
      item.kind === "thread"
        ? { kind: "thread", threadId: item.thread.id }
        : { kind: "project", projectId: item.project.id },
    );
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const n = rowShortcut(e);
      const item = n === undefined ? undefined : listed[n];
      if (!item || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      openItem(item);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const hideCard = () => card.current?.hide();

  const askDelete = (item: Item) => {
    setToDelete(item);
    setDeleteError(undefined);
    deleteDialog.current?.showModal();
  };

  // Makes a section and opens its name for editing, filing `rowKey` there when given. The View
  // groups by section, so it shows.
  const newSection = (rowKey?: string) => {
    const id = newId();
    organize((cur) => ({
      sections: [...cur.sections, { id, name: "New section" }],
      placed: rowKey ? { ...cur.placed, [rowKey]: id } : cur.placed,
    }));
    if (view.group !== "sections") updateView({ group: "sections" });
    setRenaming(id);
  };

  const row = (item: Item) => itemRow(item, false);
  const itemRow = (item: Item, nested: boolean) => {
    const n = modHeld ? listed.indexOf(item) : -1;
    const badge = n >= 0 && n < 9 ? <RowBadge index={n} /> : undefined;
    const selected =
      item.host.id === host.id &&
      (item.kind === "thread"
        ? selection.kind === "thread" && selection.threadId === item.thread.id
        : selection.kind === "project" && selection.projectId === item.project.id);
    if (item.kind === "project")
      return (
        <ProjectRow
          key={item.key}
          rowKey={item.key}
          project={item.project}
          runs={item.runs}
          attention={item.attention}
          host={many ? item.host : undefined}
          selected={selected}
          badge={badge}
          editable={"projectEdit" in item.view.capabilities}
          moded={"projectPermission" in item.view.capabilities}
          autonomous={"projectAutonomy" in item.view.capabilities}
          iconImageBytes={item.view.iconImageBytes}
          onOpen={() => openItem(item)}
          onUpdate={async (change) =>
            setActionError(await item.view.updateProject(item.project.id, change))
          }
          onDelete={"projectDelete" in item.view.capabilities ? () => askDelete(item) : undefined}
          onNewSection={newSection}
        />
      );
    const { thread: t, view: v } = item;
    return (
      <ThreadRow
        key={item.key}
        rowKey={item.key}
        thread={t}
        hostId={item.host.id}
        device={many && item.host.icon ? item.host : undefined}
        title={item.title}
        run={v.state.runs[t.id]}
        repo={item.repo}
        attention={item.attention}
        selected={selected}
        badge={badge}
        nested={nested}
        compact={view.compact}
        tags={item.tags}
        prUrls={item.prUrls}
        prs={item.prs}
        snoozable={"threadAttention" in v.capabilities}
        autoResumable={"autoResume" in v.capabilities}
        onOpen={() => openItem(item)}
        onArchive={async () => setActionError(await v.archive(t.id, !t.archived))}
        onSnooze={async (until) =>
          setActionError(await v.update(t.id, { snoozedUntil: until.toISOString() }))
        }
        onDelete={() => askDelete(item)}
        onOpenBeside={
          item.host.id === host.id && selection.kind === "thread" && !selected
            ? () => onOpenBeside(t.id)
            : undefined
        }
        onFork={
          "threadFork" in v.capabilities
            ? async (choice) => {
                const forked = await v.fork(t.id, undefined, choice);
                if (typeof forked !== "string") return forked;
                onSelect(item.host.id, { kind: "thread", threadId: forked });
                return undefined;
              }
            : undefined
        }
        onAutoResume={async (autoResume) => {
          const answer = await window.parallax.request(item.host.id, "agent/autoResume", {
            runId: t.id,
            ...(autoResume !== undefined && { autoResume }),
          });
          setActionError("error" in answer ? answer.error.message : undefined);
        }}
        onNewSection={newSection}
        onRest={(el) =>
          card.current?.show(el, {
            title: item.title,
            run: v.state.runs[t.id],
            repo: {
              name: item.repo && !item.repo.scratch ? item.repo.name : "No Repo",
              icon: <RepoIcon repo={item.repo} />,
            },
            host: item.host,
            snoozedUntil: t.snoozedUntil,
          })
        }
        onLeave={hideCard}
      />
    );
  };

  // Every thread under `key`, at any depth, for its group's most urgent status.
  const descendants = (key: string): Item[] =>
    (children.get(key) ?? []).flatMap((c) => [c, ...descendants(c.key)]);
  // A thread's row, then with children, a toggle with their count and most urgent status, and
  // while it's open, their rows indented on a guide line.
  const tree = (item: Item, nested: boolean): ReactNode => {
    const kids = children.get(item.key);
    if (!kids) return itemRow(item, nested);
    const isOpen = expanded.has(item.key);
    const toggle = () => {
      const next = new Set(expanded);
      if (!next.delete(item.key)) next.add(item.key);
      setExpanded(next);
    };
    const urgent = mostUrgent(descendants(item.key).map((c) => c.attention));
    return (
      <Fragment key={item.key}>
        {itemRow(item, nested)}
        <li>
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={toggle}
            className="flex w-full items-center gap-1 rounded-md py-0.5 pr-2 pl-2 text-left text-[11.5px] text-faint-foreground hover:bg-hover hover:text-foreground"
          >
            <ChevronRight
              aria-hidden
              className={`size-3 shrink-0 transition-transform ${isOpen ? "rotate-90" : ""}`}
            />
            {kids.length} {kids.length === 1 ? "thread" : "threads"}
            {urgent !== "settled" && (
              <span className="ml-auto">
                <AttentionBadge attention={urgent} />
              </span>
            )}
          </button>
          {isOpen && (
            <ul
              aria-label={`Threads ${item.title} started`}
              className="mt-0.5 ml-3 flex flex-col gap-0.5 border-l border-border pl-1.5"
            >
              {kids.map((k) => tree(k, true))}
            </ul>
          )}
        </li>
      </Fragment>
    );
  };

  // A group takes a dragged thread when it files rows: dropping files it there, or in no section.
  const dropZone = (g: Group) =>
    g.drop === undefined
      ? {}
      : {
          onDragOver: (e: DragEvent<HTMLElement>) => {
            if (!e.dataTransfer.types.includes(threadDragType)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            if (dropOver !== g.id) setDropOver(g.id);
          },
          onDragLeave: (e: DragEvent<HTMLElement>) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOver(undefined);
          },
          onDrop: (e: DragEvent<HTMLElement>) => {
            setDropOver(undefined);
            const dragged = draggedThread(e.dataTransfer);
            if (!dragged) return;
            e.preventDefault();
            placeRow(`${dragged.hostId}/${dragged.runId}`, g.drop ?? undefined);
          },
        };

  const everythingEmpty = groups.every((g) => g.items.length === 0);
  const groupBlock = (g: Group, index: number) => {
    const bodyId = `${listId}-${g.id}`;
    const collapsed = isCollapsed(g);
    const empty =
      g.id === "threads" && everythingEmpty
        ? q || repos.length || view.tags.length
          ? "Nothing matches"
          : "No threads yet"
        : g.empty;
    return (
      <div
        key={g.id}
        {...dropZone(g)}
        className={`rounded-lg ${index > 0 ? "mt-2" : ""} ${dropOver === g.id ? "bg-hover/60 outline-1 outline-ring" : ""}`}
      >
        <GroupHeading
          group={g}
          collapsed={collapsed}
          controls={bodyId}
          renaming={g.section !== undefined && renaming === g.section.id}
          onToggle={() =>
            organize((now) => ({
              collapsed: collapsed
                ? now.collapsed.filter((id) => id !== g.id)
                : [...now.collapsed, g.id],
            }))
          }
          onRenameStart={() => g.section && setRenaming(g.section.id)}
          onRenameEnd={() => setRenaming(undefined)}
        />
        <div id={bodyId} hidden={collapsed}>
          <ul aria-label={g.name} className="flex flex-col gap-0.5">
            {g.items.map((i) => tree(i, false))}
          </ul>
          {g.items.length === 0 && empty && <p className={emptyNote}>{empty}</p>}
        </div>
      </div>
    );
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    // Running agents are stopped first, so this can take a moment. Deleting the open Project
    // leaves it once it's gone from the list (App.tsx).
    const error =
      toDelete.kind === "thread"
        ? await onDelete(toDelete.host.id, toDelete.thread)
        : await toDelete.view.removeProject(toDelete.project.id);
    setDeleting(false);
    if (error) setDeleteError(error);
    else deleteDialog.current?.close();
  };

  const errors = [...new Set([actionError, ...hosts.map((h) => h.view.error)].filter(Boolean))];

  return (
    <>
      <div className="flex items-center gap-1 px-2 pb-1.5">
        <ViewMenu />
        <IconButton label="New section" onClick={() => newSection()}>
          <ListPlus />
        </IconButton>
        <ViewOptions />
      </div>
      <div className="flex items-center gap-1 px-2">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border/60 bg-hover/50 px-2.5 transition-colors hover:bg-hover focus-within:border-transparent focus-within:bg-hover focus-within:outline-2 focus-within:outline-ring">
          <Search aria-hidden className="size-4 shrink-0 text-faint-foreground" />
          <input
            type="search"
            aria-label="Search threads and Projects"
            placeholder="Search or #tag"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            className="min-w-0 flex-1 bg-transparent text-[13px] placeholder:text-faint-foreground focus-visible:outline-none"
          />
        </label>
        <RepoFilterMenu
          hosts={hosts}
          selected={repos}
          onChange={(next) => updateView({ repos: next })}
          many={many}
        />
        <IconButton label="New project or repository" onClick={() => addDialog.current?.open()}>
          <FolderPlus />
        </IconButton>
        <IconButton label="New thread" command="newThread" onClick={onNewThread}>
          <SquarePen />
        </IconButton>
      </div>
      {view.tags.length > 0 && (
        <div aria-label="Tag filter" className="flex flex-wrap items-center gap-1 px-2 pt-1.5">
          {view.tags.map((t) => (
            <button
              key={t}
              type="button"
              aria-label={`Stop filtering by #${t}`}
              onClick={() => updateView({ tags: view.tags.filter((x) => x !== t) })}
              className="flex items-center gap-0.5 rounded-full bg-selected px-2 py-0.5 text-[11.5px] text-foreground hover:bg-hover [&_svg]:size-3"
            >
              #{t}
              <X aria-hidden />
            </button>
          ))}
          {view.tags.length > 1 && (
            <button
              type="button"
              title="Show threads with any of these tags, or all of them"
              onClick={() => updateView({ tagMode: view.tagMode === "any" ? "all" : "any" })}
              className="ml-auto rounded-md px-1.5 py-0.5 text-[11.5px] text-muted-foreground hover:bg-hover hover:text-foreground"
            >
              Match {view.tagMode}
            </button>
          )}
        </div>
      )}
      <div onScroll={hideCard} className="mt-2 min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {errors.map((e) => (
          <p key={e} role="alert" className="px-2 pb-1 text-[12px] text-danger">
            {e}
          </p>
        ))}
        {split && (
          <SplitGroup
            split={split}
            hosts={hosts}
            selection={selection}
            hostId={host.id}
            onOpen={(threadId) => onSelect(split.hostId, { kind: "thread", threadId })}
            onClose={onClosePane}
          />
        )}
        {groups.map(groupBlock)}
      </div>
      <Drawer label="Snoozed" items={snoozedItems} row={row} />
      <Drawer
        label="Archived"
        items={archived}
        row={row}
        pageSize={pageArchived ? archivePageSize : undefined}
      />
      <RowCard ref={card} />
      <AddDialog
        ref={addDialog}
        hosts={hosts.map((h) => h.host)}
        unbrowsable={unbrowsable(hosts)}
        hostId={host.id}
        repos={open?.state.repos ?? []}
        create={open?.createProject ?? (async () => "Not connected")}
        createSpace={open && "spaces" in open.capabilities ? open.createSpace : undefined}
        iconImageBytes={open?.iconImageBytes}
        onCreated={(hostId, project) => onOpenProject(hostId, project.id)}
      />
      <ConfirmDialog
        ref={deleteDialog}
        title={toDelete?.kind === "project" ? "Delete this Project?" : "Delete this thread?"}
        action="Delete"
        busy={deleting ? "Deleting…" : undefined}
        error={deleteError}
        onConfirm={() => void confirmDelete()}
      >
        “{toDelete?.title}” goes for good
        {toDelete?.kind === "project"
          ? projectLoss(toDelete.runs.length)
          : ", with its transcript, worktree, and branch."}
      </ConfirmDialog>
      <div className="border-t border-border p-2">
        <ConnectionStatus hostId={host.id} />
        <Footer
          listed={hosts}
          onOpenSettings={onOpenSettings}
          onOpenPullRequests={onOpenPullRequests}
        />
      </div>
    </>
  );
}

/** Files row `key` in section `sectionId`, or in none. */
function placeRow(key: string, sectionId?: string) {
  organize((o) => {
    const { [key]: _, ...placed } = o.placed;
    return { placed: sectionId ? { ...placed, [key]: sectionId } : placed };
  });
}

/**
 * A group's heading: its name and a chevron, which collapse it, and its count. A section's heading
 * also has its actions: Rename, which edits the name in place, Move up, Move down, and Delete, which
 * files its rows in no section.
 */
function GroupHeading({
  group,
  collapsed,
  controls,
  renaming,
  onToggle,
  onRenameStart,
  onRenameEnd,
}: {
  group: Group;
  collapsed: boolean;
  controls: string;
  renaming: boolean;
  onToggle: () => void;
  onRenameStart: () => void;
  onRenameEnd: () => void;
}) {
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const { section } = group;
  const choose = (action: () => void) => () => {
    menu.current?.hidePopover();
    action();
  };
  const move = (step: -1 | 1) =>
    organize((o) => {
      const at = o.sections.findIndex((s) => s.id === section!.id);
      const to = at + step;
      if (to < 0 || to >= o.sections.length) return {};
      const sections = [...o.sections];
      [sections[at], sections[to]] = [sections[to]!, sections[at]!];
      return { sections };
    });
  const rename = (name: string) => {
    onRenameEnd();
    const next = name.trim();
    if (next && section)
      organize((o) => ({
        sections: o.sections.map((s) => (s.id === section.id ? { ...s, name: next } : s)),
      }));
  };
  const remove = () =>
    organize((o) => ({
      sections: o.sections.filter((s) => s.id !== section!.id),
      placed: Object.fromEntries(Object.entries(o.placed).filter(([, id]) => id !== section!.id)),
      collapsed: o.collapsed.filter((id) => id !== group.id),
    }));
  return (
    <div className={`${sectionHeading} group/heading`}>
      {renaming ? (
        <input
          aria-label="Section name"
          defaultValue={group.name}
          autoFocus
          spellCheck={false}
          autoComplete="off"
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") rename(e.currentTarget.value);
            else if (e.key === "Escape") onRenameEnd();
          }}
          onBlur={(e) => rename(e.currentTarget.value)}
          className="min-w-0 flex-1 rounded bg-transparent text-[12px] font-medium text-foreground outline-1 outline-ring"
        />
      ) : (
        <SectionToggle
          label={group.name}
          collapsed={collapsed}
          controls={controls}
          onToggle={onToggle}
        />
      )}
      <span className="text-[11px] text-faint-foreground tabular-nums">{group.items.length}</span>
      {section && !renaming && (
        <>
          <button
            type="button"
            aria-label={`${group.name} actions`}
            title="Section actions"
            popoverTarget={menuId}
            className="grid size-5 place-items-center rounded-md text-muted-foreground opacity-0 group-hover/heading:opacity-100 hover:bg-hover hover:text-foreground focus-visible:opacity-100 [&_svg]:size-3.5"
          >
            <Ellipsis />
          </button>
          <Menu ref={menu} id={menuId} label="Section actions" align="end" className="min-w-36 p-1">
            <button
              type="button"
              role="menuitem"
              className={menuItem}
              onClick={choose(onRenameStart)}
            >
              Rename
            </button>
            <button
              type="button"
              role="menuitem"
              className={menuItem}
              onClick={choose(() => move(-1))}
            >
              Move up
            </button>
            <button
              type="button"
              role="menuitem"
              className={menuItem}
              onClick={choose(() => move(1))}
            >
              Move down
            </button>
            <button
              type="button"
              role="menuitem"
              className={`${menuItem} text-danger`}
              onClick={choose(remove)}
            >
              Delete section
            </button>
          </Menu>
        </>
      )}
    </div>
  );
}

/**
 * The View menu: the open View's name, opening a menu of every View to switch to, then New view,
 * Rename view…, and Delete view while there's another.
 */
function ViewMenu() {
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const o = organizer.use();
  const view = currentView(o);
  // The name in Rename view, mounted only while it's open.
  const [name, setName] = useState<string>();
  const choose = (action: () => void) => () => {
    menu.current?.hidePopover();
    action();
  };
  const askName = (current: string) => {
    setName(current);
    // After this render, which mounts the dialog.
    queueMicrotask(() => dialog.current?.showModal());
  };
  return (
    <>
      <button
        type="button"
        aria-label={`View: ${view.name}`}
        popoverTarget={menuId}
        className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-[13px] font-medium text-foreground hover:bg-hover [&_svg]:size-3.5 [&_svg]:shrink-0"
      >
        <Layers aria-hidden className="text-muted-foreground" />
        <span className="min-w-0 truncate">{view.name}</span>
        <ChevronDown aria-hidden className="text-faint-foreground" />
      </button>
      <Menu ref={menu} id={menuId} label="Views" focus='[role^="menuitem"]' className="w-60 p-1">
        {o.views.map((v) => (
          <button
            key={v.id}
            type="button"
            role="menuitemradio"
            aria-checked={v.id === view.id}
            className={menuItem}
            onClick={choose(() => organize(() => ({ viewId: v.id })))}
          >
            <span className="min-w-0 truncate">{v.name}</span>
            <Check
              aria-hidden
              className={`ml-auto text-accent ${v.id === view.id ? "" : "invisible"}`}
            />
          </button>
        ))}
        <div className="my-1 h-px bg-border" />
        <button
          type="button"
          role="menuitem"
          className={menuItem}
          onClick={choose(() => {
            const id = newId();
            organize((now) => ({
              views: [...now.views, { ...defaultView, id, name: `View ${now.views.length + 1}` }],
              viewId: id,
            }));
            askName(`View ${o.views.length + 1}`);
          })}
        >
          <Plus aria-hidden />
          New view
        </button>
        <button
          type="button"
          role="menuitem"
          className={menuItem}
          onClick={choose(() => askName(view.name))}
        >
          <Pencil aria-hidden />
          Rename view…
        </button>
        {o.views.length > 1 && (
          <button
            type="button"
            role="menuitem"
            className={`${menuItem} text-danger`}
            onClick={choose(() =>
              organize((now) => {
                const views = now.views.filter((v) => v.id !== view.id);
                return { views, viewId: views[0]!.id };
              }),
            )}
          >
            <Trash2 aria-hidden />
            Delete view
          </button>
        )}
      </Menu>
      {name !== undefined && (
        <SettingDialog
          ref={dialog}
          label="Rename view"
          action="Rename"
          onSave={() => {
            if (name.trim()) updateView({ name: name.trim() });
            setName(undefined);
          }}
          onCancel={() => setName(undefined)}
        >
          <label className="block text-[13px]">
            Name
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-md border border-border bg-transparent px-2 py-1.5 focus-visible:outline-none"
            />
          </label>
        </SettingDialog>
      )}
    </>
  );
}

const sortNames: Record<SortBy, string> = {
  activity: "Last activity",
  created: "Created",
  name: "Name",
  status: "Status",
  pr: "Pull request status",
};
const groupNames: Record<GroupBy, string> = {
  sections: "Sections",
  repo: "Repo",
  pr: "Pull request status",
  tag: "Tag",
  none: "None",
};

/**
 * View options: the open View's sort, grouping, child threads, density, and the tags it filters
 * by. Each choice saves at once, and the menu stays open for the next.
 */
function ViewOptions() {
  const menuId = useId();
  const o = organizer.use();
  const view = currentView(o);
  const tags = [...new Set([...allTags(o), ...view.tags])].sort();
  const heading = (text: string) => (
    <p
      role="presentation"
      className="px-2 pt-2.5 pb-1 text-[11px] font-medium text-faint-foreground"
    >
      {text}
    </p>
  );
  const radio = (label: string, checked: boolean, change: Partial<View>) => (
    <button
      key={label}
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      className={menuItem}
      onClick={() => updateView(change)}
    >
      {label}
      <Check aria-hidden className={`ml-auto text-accent ${checked ? "" : "invisible"}`} />
    </button>
  );
  return (
    <>
      <IconButton
        label="View options"
        popoverTarget={menuId}
        aria-pressed={
          view.sort !== "activity" || view.group !== "sections" || view.compact || !view.nested
        }
      >
        <SlidersHorizontal />
      </IconButton>
      <Menu
        id={menuId}
        label="View options"
        align="end"
        focus='[role^="menuitem"]'
        className="max-h-[70vh] w-60 overflow-y-auto p-1"
      >
        {heading("Sort")}
        {(Object.keys(sortNames) as SortBy[]).map((s) =>
          radio(sortNames[s], view.sort === s, { sort: s }),
        )}
        {heading("Group")}
        {(Object.keys(groupNames) as GroupBy[]).map((g) =>
          radio(groupNames[g], view.group === g, { group: g }),
        )}
        {heading("Child threads")}
        {radio("Under their parent", view.nested, { nested: true })}
        {radio("As their own rows", !view.nested, { nested: false })}
        {heading("Density")}
        {radio("Comfortable", !view.compact, { compact: false })}
        {radio("Compact", view.compact, { compact: true })}
        {tags.length > 0 && heading("Filter by tag")}
        {tags.map((t) => {
          const on = view.tags.includes(t);
          return (
            <button
              key={t}
              type="button"
              role="menuitemcheckbox"
              aria-checked={on}
              className={menuItem}
              onClick={() =>
                updateView({ tags: on ? view.tags.filter((x) => x !== t) : [...view.tags, t] })
              }
            >
              #{t}
              <Check aria-hidden className={`ml-auto text-accent ${on ? "" : "invisible"}`} />
            </button>
          );
        })}
      </Menu>
    </>
  );
}

type OrganizeHandle = { open: (menu: "section" | "tags", source: HTMLElement | null) => void };

/**
 * A row's Move to section and Tags menus, which its actions menu opens under its actions button
 * through `ref`. Each change saves at once. The Tags menu adds a typed tag on Enter.
 */
function OrganizeMenus({
  ref,
  rowKey,
  onNewSection,
}: {
  ref: RefObject<OrganizeHandle | null>;
  rowKey: string;
  onNewSection: (rowKey: string) => void;
}) {
  const sectionId = useId();
  const tagsId = useId();
  const sectionMenu = useRef<HTMLDivElement>(null);
  const tagMenu = useRef<HTMLDivElement>(null);
  // Each menu's items render only while it's open.
  const [shown, setShown] = useState<"section" | "tags">();
  const [typed, setTyped] = useState("");
  const o = organizer.use();
  useImperativeHandle(ref, () => ({
    open(menu, source) {
      (menu === "section" ? sectionMenu : tagMenu).current?.showPopover({
        source: source ?? undefined,
      });
    },
  }));
  const placed = o.placed[rowKey];
  const mine = o.tags[rowKey] ?? [];
  const setTags = (next: string[]) =>
    organize((now) => {
      const { [rowKey]: _, ...rest } = now.tags;
      return { tags: next.length ? { ...rest, [rowKey]: next } : rest };
    });
  const choose = (sectionIdToPlace?: string) => () => {
    sectionMenu.current?.hidePopover();
    placeRow(rowKey, sectionIdToPlace);
  };
  return (
    <>
      <Menu
        ref={sectionMenu}
        id={sectionId}
        label="Move to section"
        align="end"
        focus='[role^="menuitem"]'
        className="min-w-44 p-1"
        onBeforeToggle={(e) => e.newState === "open" && setShown("section")}
        onClose={() => setShown(undefined)}
      >
        {shown === "section" && (
          <>
            {[{ id: undefined, name: "No section" }, ...o.sections].map((s) => {
              const on =
                s.id === undefined ? !o.sections.some((x) => x.id === placed) : placed === s.id;
              return (
                <button
                  key={s.id ?? ""}
                  type="button"
                  role="menuitemradio"
                  aria-checked={on}
                  className={menuItem}
                  onClick={choose(s.id)}
                >
                  <span className="min-w-0 truncate">{s.name}</span>
                  <Check aria-hidden className={`ml-auto text-accent ${on ? "" : "invisible"}`} />
                </button>
              );
            })}
            <div className="my-1 h-px bg-border" />
            <button
              type="button"
              role="menuitem"
              className={menuItem}
              onClick={() => {
                sectionMenu.current?.hidePopover();
                onNewSection(rowKey);
              }}
            >
              <Plus aria-hidden />
              New section
            </button>
          </>
        )}
      </Menu>
      <Menu
        ref={tagMenu}
        id={tagsId}
        label="Tags"
        align="end"
        focus="input"
        className="w-52 p-1"
        onBeforeToggle={(e) => e.newState === "open" && setShown("tags")}
        onClose={() => {
          setShown(undefined);
          setTyped("");
        }}
      >
        {shown === "tags" && (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const tag = typed.trim().replace(/^#+/, "").replace(/\s+/g, "-");
                if (tag && !mine.includes(tag)) setTags([...mine, tag]);
                setTyped("");
              }}
            >
              <input
                aria-label="New tag"
                placeholder="Add a tag"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                className="mb-1 w-full rounded-md bg-hover px-2 py-1 text-[12.5px] placeholder:text-faint-foreground focus-visible:outline-none"
              />
            </form>
            {[...new Set([...allTags(o), ...mine])].sort().map((t) => {
              const on = mine.includes(t);
              return (
                <button
                  key={t}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={on}
                  className={menuItem}
                  onClick={() => setTags(on ? mine.filter((x) => x !== t) : [...mine, t])}
                >
                  #{t}
                  <Check aria-hidden className={`ml-auto text-accent ${on ? "" : "invisible"}`} />
                </button>
              );
            })}
          </>
        )}
      </Menu>
    </>
  );
}

/** The rest of Delete Project's warning, after "“name” goes for good", for a Project of `agents` runs. */
function projectLoss(agents: number): string {
  if (agents === 0) return ".";
  if (agents === 1)
    return ", with its agent's transcript, worktree, and branch. A running agent is stopped first.";
  return `, with its ${agents} agents' transcripts, worktrees, and branches. Running agents are stopped first.`;
}

/** `Date.now()`, again each minute. */
function useMinute() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** A section's heading: its name and a chevron, which collapse the section `controls` names. */
function SectionToggle({
  label,
  collapsed,
  controls,
  onToggle,
}: {
  label: string;
  collapsed: boolean;
  controls: string;
  onToggle: () => void;
}) {
  return (
    <h2 className="flex flex-1 self-stretch">
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-controls={controls}
        onClick={onToggle}
        className="flex flex-1 items-center gap-1 text-left hover:text-foreground"
      >
        {label}
        <ChevronRight
          aria-hidden
          className={`size-3.5 transition-transform ${collapsed ? "" : "rotate-90"}`}
        />
      </button>
    </h2>
  );
}

/**
 * A drawer pinned under the list, such as Working, Snoozed, or Archived, shown while it holds any
 * rows, which render only while it's open. It scrolls under a cap, and its summary sticks to the
 * top, so collapsing stays reachable. With `pageSize`, the first page shows and each click reveals
 * that many more.
 */
function Drawer<T>({
  label,
  items,
  row,
  pageSize,
  defaultOpen = false,
  onOpenChange,
}: {
  label: string;
  items: T[];
  row: (item: T) => ReactNode;
  pageSize?: number;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [pages, setPages] = useState(1);
  const [open, setOpen] = useState(defaultOpen);
  if (items.length === 0) return null;
  const visible = pageSize ? items.slice(0, pageSize * pages) : items;
  const remaining = items.length - visible.length;
  const more = pageSize && remaining > 0 ? Math.min(pageSize, remaining) : 0;
  return (
    // `open` is set only as it mounts, since it never changes, so the summary's toggle holds. A
    // drawer that mounts open fires `toggle` too.
    <details
      open={defaultOpen}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        onOpenChange?.(e.currentTarget.open);
      }}
      className="group/drawer max-h-[40%] min-h-0 shrink-0 overflow-y-auto px-2 pb-1"
    >
      <summary
        // Before the summary opens it, so its rows are there in the frame that opens it. Closing
        // waits for the toggle: a closed drawer hides its rows anyway.
        onClick={() => setOpen(true)}
        className="sticky top-0 z-10 flex cursor-default list-none items-center gap-3 rounded-md bg-sidebar px-2 py-1.5 text-[12.5px] text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden"
      >
        <span>
          {label} <span className="text-faint-foreground">({items.length})</span>
        </span>
        <span aria-hidden className="h-px flex-1 bg-border" />
        <ChevronDown
          aria-hidden
          className="size-4 shrink-0 transition-transform group-open/drawer:rotate-180"
        />
      </summary>
      {open && <ul className="flex flex-col gap-0.5">{visible.map(row)}</ul>}
      {open && more > 0 && (
        <button
          type="button"
          onClick={() => setPages((n) => n + 1)}
          className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[12.5px] text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <Plus aria-hidden className="size-3.5 shrink-0" />
          Show {more} more
        </button>
      )}
    </details>
  );
}

/**
 * The Repos filter (0033): a searchable menu of All repos, No repo, then each host's Spaces and
 * repositories under their own headings, each with its icon. Each one toggles, so the open View
 * shows any set of them (PLX-789), and All repos clears the set. Where the repo's plxd keeps icons, its
 * gear opens the icon picker, and a Space's row renames or deletes it. Spaces are made only from
 * the add palette (AddDialog.tsx).
 */
function RepoFilterMenu({
  hosts,
  selected,
  onChange,
  many,
}: {
  hosts: HostThreads[];
  /** The View's repos, as `${hostId}/${repoId}` or "none". Empty is every one. */
  selected: string[];
  onChange: (selected: string[]) => void;
  many: boolean;
}) {
  const menuId = useId();
  const pickerId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<{ view: ThreadsView; repo: Repo }>();
  // The Space dialog's subject: a Space to rename or delete (0069).
  const [spaceDialog, setSpaceDialog] = useState<
    { kind: "rename" | "delete"; view: ThreadsView; repo: Repo } | undefined
  >();
  const [spaceName, setSpaceName] = useState("");
  const [spaceError, setSpaceError] = useState<string>();
  const spaceRef = useRef<HTMLDialogElement>(null);
  const openSpaceDialog = (next: NonNullable<typeof spaceDialog>) => {
    setSpaceName(next.repo.name);
    setSpaceError(undefined);
    setSpaceDialog(next);
    menu.current?.hidePopover();
    // After this render, which mounts the dialog.
    queueMicrotask(() => spaceRef.current?.showModal());
  };
  const saveSpace = async () => {
    if (!spaceDialog) return;
    const { kind, view, repo } = spaceDialog;
    const name = spaceName.trim();
    const error =
      kind === "rename" ? await view.renameSpace(repo.id, name) : await view.deleteSpace(repo.id);
    setSpaceError(error);
    if (error) spaceRef.current?.showModal();
    else setSpaceDialog(undefined);
  };
  const q = query.trim().toLowerCase();
  const all = hosts.flatMap(({ host, view }) =>
    view.state.repos.filter((r) => !r.scratch).map((repo) => ({ host, view, repo })),
  );
  const chosen = all.filter((r) => selected.includes(`${r.host.id}/${r.repo.id}`));
  const names = [
    ...(selected.includes("none") ? ["No repo"] : []),
    ...chosen.map((r) => r.repo.name),
  ];
  const repos = all.filter((r) => !q || r.repo.name.toLowerCase().includes(q));
  const spaces = repos.filter((r) => r.repo.space);
  const plain = repos.filter((r) => !r.repo.space);
  const toggle = (key: string) =>
    onChange(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);
  const check = (on: boolean) => (
    <Check aria-hidden className={`ml-auto text-accent ${on ? "" : "invisible"}`} />
  );
  const heading = (text: string) => (
    <p
      role="presentation"
      className="px-2 pt-2.5 pb-1 text-[11px] font-medium text-faint-foreground"
    >
      {text}
    </p>
  );

  const row = ({ host, view, repo }: (typeof repos)[number]) => {
    const key = `${host.id}/${repo.id}`;
    const canEdit = repo.space && "spaces" in view.capabilities;
    const canIcon = "threadAttention" in view.capabilities;
    // Room for the hover actions, which the row makes by pushing its content left.
    const actions = (canEdit ? 2 : 0) + (canIcon ? 1 : 0);
    return (
      <div
        key={key}
        style={{ "--actions": `${actions * 1.5 + 0.5}rem` } as CSSProperties}
        className="group/repo relative"
      >
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={selected.includes(key)}
          className={`${menuItem} group-focus-within/repo:pr-(--actions) group-hover/repo:pr-(--actions)`}
          onClick={() => toggle(key)}
        >
          <RepoIcon repo={repo} />
          <span className="min-w-0 truncate">{repo.name}</span>
          {many && <span className="shrink-0 text-faint-foreground">{host.name}</span>}
          {check(selected.includes(key))}
        </button>
        <div className="absolute top-1/2 right-1 flex -translate-y-1/2 gap-0.5 opacity-0 group-hover/repo:opacity-100 focus-within:opacity-100">
          {canEdit && (
            <>
              <button
                type="button"
                aria-label={`Rename ${repo.name}`}
                title="Rename"
                onClick={() => openSpaceDialog({ kind: "rename", view, repo })}
                className="grid size-6 place-items-center rounded-md text-faint-foreground hover:bg-hover hover:text-foreground [&_svg]:size-3.5"
              >
                <Pencil />
              </button>
              <button
                type="button"
                aria-label={`Delete ${repo.name}`}
                title="Delete"
                onClick={() => openSpaceDialog({ kind: "delete", view, repo })}
                className="grid size-6 place-items-center rounded-md text-faint-foreground hover:bg-hover hover:text-foreground [&_svg]:size-3.5"
              >
                <Trash2 />
              </button>
            </>
          )}
          {canIcon && (
            <button
              type="button"
              aria-label={`Change ${repo.name}'s icon`}
              title="Change icon"
              onClick={(e) => {
                setEditing({ view, repo });
                picker.current?.showPopover({ source: e.currentTarget });
              }}
              className="grid size-6 place-items-center rounded-md text-faint-foreground hover:bg-hover hover:text-foreground [&_svg]:size-3.5"
            >
              <Settings />
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      <button
        type="button"
        aria-label={`Repos: ${names.join(", ") || "All repos"}`}
        title="Filter by repo"
        aria-pressed={selected.length > 0}
        popoverTarget={menuId}
        className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground aria-pressed:bg-selected aria-pressed:text-foreground [&_svg]:size-4"
      >
        {chosen.length === 1 && names.length === 1 ? (
          <RepoIcon repo={chosen[0]!.repo} />
        ) : names.length === 1 ? (
          <SquareDashed />
        ) : (
          <ListFilter />
        )}
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="menu"
        aria-label="Repos"
        onToggle={(e: ToggleEvent<HTMLDivElement>) => {
          if (e.newState === "open") e.currentTarget.querySelector("input")?.focus();
          else setQuery("");
        }}
        onKeyDown={moveFocus}
        className={`${menuPanel("end")} w-72 p-1.5`}
      >
        <label className="-mx-1.5 -mt-1.5 mb-1.5 flex items-center gap-2 border-b border-border px-3.5 py-2.5">
          <Search aria-hidden className="size-3.5 shrink-0 text-faint-foreground" />
          <input
            aria-label="Search repos"
            placeholder="Search repos…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[13px] placeholder:text-faint-foreground focus-visible:outline-none"
          />
        </label>
        {!q && (
          <>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={selected.length === 0}
              className={menuItem}
              onClick={() => onChange([])}
            >
              <Folder aria-hidden />
              All repos
              {check(selected.length === 0)}
            </button>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={selected.includes("none")}
              className={menuItem}
              onClick={() => toggle("none")}
            >
              <SquareDashed aria-hidden />
              No repo
              {check(selected.includes("none"))}
            </button>
          </>
        )}
        {spaces.length > 0 && heading("Spaces")}
        {spaces.map(row)}
        {plain.length > 0 && heading("Repos")}
        {plain.map(row)}
        {q && repos.length === 0 && (
          <p className="px-2 py-1.5 text-[12.5px] text-faint-foreground">No repos match</p>
        )}
      </div>
      {spaceDialog && (
        <SettingDialog
          ref={spaceRef}
          label={`${spaceDialog.kind === "rename" ? "Rename" : "Delete"} ${spaceDialog.repo.name}`}
          action={spaceDialog.kind === "rename" ? "Rename" : "Delete"}
          onSave={() => void saveSpace()}
        >
          {spaceDialog.kind === "delete" ? (
            <p className="text-[13px] text-muted-foreground">
              Delete {spaceDialog.repo.name} and every chat in it? This can't be undone.
            </p>
          ) : (
            <label className="block text-[13px]">
              Name
              <input
                autoFocus
                value={spaceName}
                onChange={(e) => setSpaceName(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-transparent px-2 py-1.5 focus-visible:outline-none"
              />
            </label>
          )}
          {spaceError && <p className="mt-2 text-[12.5px] text-danger">{spaceError}</p>}
        </SettingDialog>
      )}
      {/* Each pick saves at once; the picker stays open for the next. */}
      <IconPicker
        ref={picker}
        id={pickerId}
        value={editing?.repo.icon}
        onPick={(icon) => editing && void editing.view.updateRepo(editing.repo.id, icon)}
        maxImageBytes={editing?.view.iconImageBytes}
      />
    </>
  );
}

/**
 * The footer's buttons: Profile, which shows the account's picture or initials and opens its menu
 * (ProfileMenu.tsx), Settings, Pull requests, Usage, and Update when `updatable` (Update.tsx).
 */
function Footer({
  listed,
  onOpenSettings,
  onOpenPullRequests,
}: Pick<ThreadListProps, "onOpenSettings" | "onOpenPullRequests"> & { listed: HostThreads[] }) {
  return (
    <div className="flex items-center gap-1">
      <ProfileButton listed={listed} />
      <IconButton label="Settings" command="settings" onClick={() => onOpenSettings("general")}>
        <Settings />
      </IconButton>
      <IconButton label="Pull requests" onClick={onOpenPullRequests}>
        <GitPullRequest />
      </IconButton>
      <IconButton label="Usage" onClick={() => onOpenSettings("usage")}>
        <ChartNoAxesColumn />
      </IconButton>
      {window.parallax.updatable && <UpdateButton />}
    </div>
  );
}

/**
 * A Project's row, one line for its whole coordinator and subagents: its icon and name, then what
 * its runs ask of the user or its age. Its tooltip counts its agents, and names its host when there
 * are several. Where its host's plxd can edit or delete Projects, hovering or focusing it swaps the
 * status for its actions, which also open by right-clicking the row: Rename, which edits the name
 * in place, Change icon, which opens the icon picker under the row's icon, Full access…, which
 * moves a Project not yet in Bypass there for good (0042), as Create Project now starts every
 * one, Autonomy…, which sets who answers its children's questions (0043), Move to section…, Tags…
 * (PLX-789), and Delete….
 */
function ProjectRow({
  rowKey,
  project,
  runs,
  attention,
  host,
  selected,
  badge,
  editable,
  moded,
  autonomous,
  iconImageBytes,
  onOpen,
  onUpdate,
  onDelete,
  onNewSection,
}: {
  /** Its key in the organizer: `${hostId}/${projectId}`. */
  rowKey: string;
  project: Project;
  runs: AgentRun[];
  attention: Attention;
  /** Its host, named when there is more than one. */
  host?: Host;
  selected: boolean;
  /** Its Mod+number badge, shown in place of its status while Mod is held. */
  badge?: ReactNode;
  editable: boolean;
  /** Whether its host's plxd keeps its permission mode (`projectPermission`). */
  moded: boolean;
  /** Whether its host's plxd keeps its autonomy (`projectAutonomy`, 0043). */
  autonomous: boolean;
  /** Its host's cap on an icon image, where its plxd keeps them. */
  iconImageBytes?: number;
  onOpen: () => void;
  /** Sends `project/update`, and settles once plxd has answered. */
  onUpdate: (change: ProjectChange) => Promise<void>;
  /** Asks to delete it, where its host's plxd can (`projectDelete`). */
  onDelete?: () => void;
  /** Makes a section and files it there. */
  onNewSection: (rowKey: string) => void;
}) {
  const organizeMenus = useRef<OrganizeHandle>(null);
  const menuId = useId();
  const pickerId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLButtonElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const iconSpot = useRef<HTMLSpanElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const autonomyDialog = useRef<HTMLDialogElement>(null);
  const accessDialog = useRef<HTMLDialogElement>(null);
  // A Project made before full access was the only mode, such as one on Auto, can move to it.
  const upgradable = moded && project.permission !== "bypass";
  // The level picked in Autonomy…, which opens on the Project's own.
  const [autonomy, setAutonomy] = useState<ProjectAutonomy>("routine");
  // The name the field opened with, while Rename is open.
  const [renaming, setRenaming] = useState<string>();
  // The new name, shown until plxd answers.
  const [saving, setSaving] = useState<string>();
  // Set while the name box is open, so Enter and the blur that follows save once.
  const editing = useRef(false);
  // After Enter or Escape, the row takes focus back from the name box.
  const refocus = useRef(false);
  useEffect(() => {
    if (renaming !== undefined || !refocus.current) return;
    refocus.current = false;
    button.current?.focus();
  }, [renaming]);

  const choose = (action: () => void) => () => {
    menu.current?.hidePopover();
    action();
  };
  const startRename = () => {
    editing.current = true;
    setRenaming(project.name);
  };
  // An empty name, or the one the field opened with, saves nothing, even if another client has
  // renamed the Project since.
  const endRename = async (name: string | undefined, focusRow: boolean) => {
    if (!editing.current) return;
    editing.current = false;
    refocus.current = focusRow;
    setRenaming(undefined);
    const next = name?.trim();
    if (!next || next === renaming) return;
    setSaving(next);
    await onUpdate({ name: next });
    setSaving(undefined);
  };

  const icon = <ProjectIcon icon={project.icon} className="size-4" />;
  const tooltip =
    [runs.length > 0 && `${runs.length} ${runs.length === 1 ? "agent" : "agents"}`, host?.name]
      .filter(Boolean)
      .join(" · ") || undefined;
  return (
    <li data-kind="project" className="group/row relative">
      {renaming !== undefined ? (
        <div
          className={`${row} ${selected ? current : ""} outline-2 -outline-offset-2 outline-ring`}
        >
          <span className="grid shrink-0 place-items-center">{icon}</span>
          <input
            aria-label="Project name"
            defaultValue={renaming}
            autoFocus
            spellCheck={false}
            autoComplete="off"
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              // Enter and Escape belong to an input method while it composes.
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") void endRename(e.currentTarget.value, true);
              else if (e.key === "Escape") void endRename(undefined, true);
            }}
            onBlur={(e) => void endRename(e.currentTarget.value, false)}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground focus-visible:outline-none"
          />
        </div>
      ) : (
        <button
          ref={button}
          type="button"
          aria-current={selected ? "page" : undefined}
          title={tooltip}
          onClick={onOpen}
          onContextMenu={(e) => openOnContextMenu(e, actions.current)}
          className={`${row} ${selected ? current : ""} group-has-[:focus-visible]/row:pr-8 group-hover/row:pr-8`}
        >
          <span ref={iconSpot} data-project-icon className="grid shrink-0 place-items-center">
            {icon}
          </span>
          <span
            data-title
            className={`min-w-0 flex-1 truncate ${selected ? "text-foreground" : "text-foreground/80"}`}
          >
            {saving ?? project.name}
          </span>
          <span
            data-status
            className="shrink-0 text-[11.5px] text-faint-foreground group-has-[:focus-visible]/row:hidden group-hover/row:hidden"
          >
            {badge ??
              (attention === "settled" ? (
                age(project.updatedAt)
              ) : (
                <AttentionBadge
                  attention={attention}
                  count={runs.filter((r) => isRunning(r.status)).length}
                />
              ))}
          </span>
        </button>
      )}
      {renaming === undefined && (
        <>
          <div className="absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-has-[:focus-visible]/row:opacity-100 group-hover/row:opacity-100">
            <button
              ref={actions}
              type="button"
              aria-label="Project actions"
              title="Project actions"
              popoverTarget={menuId}
              className="grid size-5.5 place-items-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-4"
            >
              <Ellipsis />
            </button>
          </div>
          <Menu ref={menu} id={menuId} label="Project actions" align="end" className="min-w-36 p-1">
            {editable && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className={menuItem}
                  onClick={choose(startRename)}
                >
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={menuItem}
                  onClick={choose(() =>
                    picker.current?.showPopover({ source: iconSpot.current ?? undefined }),
                  )}
                >
                  Change icon
                </button>
              </>
            )}
            {upgradable && (
              <button
                type="button"
                role="menuitem"
                className={menuItem}
                onClick={choose(() => accessDialog.current?.showModal())}
              >
                Full access…
              </button>
            )}
            {autonomous && (
              <button
                type="button"
                role="menuitem"
                className={menuItem}
                onClick={choose(() => {
                  setAutonomy(project.autonomy ?? "routine");
                  autonomyDialog.current?.showModal();
                })}
              >
                Autonomy…
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className={menuItem}
              onClick={choose(() => organizeMenus.current?.open("section", actions.current))}
            >
              Move to section…
            </button>
            <button
              type="button"
              role="menuitem"
              className={menuItem}
              onClick={choose(() => organizeMenus.current?.open("tags", actions.current))}
            >
              Tags…
            </button>
            {onDelete && (
              <button
                type="button"
                role="menuitem"
                className={`${menuItem} text-danger`}
                onClick={choose(onDelete)}
              >
                Delete…
              </button>
            )}
          </Menu>
          <OrganizeMenus ref={organizeMenus} rowKey={rowKey} onNewSection={onNewSection} />
        </>
      )}
      {/* Each pick saves at once; the picker stays open for the next. */}
      {editable && (
        <IconPicker
          ref={picker}
          id={pickerId}
          value={project.icon}
          onPick={(next) => void onUpdate({ icon: next })}
          maxImageBytes={iconImageBytes}
        />
      )}
      {upgradable && (
        <SettingDialog
          ref={accessDialog}
          label={`${project.name} full access`}
          action="Give full access"
          onSave={() => void onUpdate({ permission: "bypass" })}
        >
          <p className="text-[13px] font-medium">Full access</p>
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            New agents in this Project run commands and edit files without asking, as in new
            Projects. Agents running now keep asking until they next start. Agents on Cursor, Grok
            Build, Hermes Agent, Ollama Cloud, OpenRouter, and local models need it. You can't
            switch back.
          </p>
        </SettingDialog>
      )}
      {autonomous && (
        <SettingDialog
          ref={autonomyDialog}
          label={`${project.name} autonomy`}
          onSave={() => void onUpdate({ autonomy })}
        >
          <AutonomyChoice value={autonomy} onChange={setAutonomy} />
        </SettingDialog>
      )}
    </li>
  );
}

/** A setting's dialog: its choice, then Cancel and `action`, which closes it and saves. */
function SettingDialog({
  ref,
  label,
  action = "Save",
  onSave,
  onCancel,
  children,
}: {
  ref: RefObject<HTMLDialogElement | null>;
  label: string;
  action?: string;
  onSave: () => void;
  /** Runs when it closes without saving: Cancel or Escape. */
  onCancel?: () => void;
  children: ReactNode;
}) {
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={onCancel}
      className="m-auto w-[26rem] rounded-xl border border-border bg-surface text-foreground shadow-composer backdrop:bg-black/50"
    >
      {/* Save is the submit button, so Enter on a radio saves. */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          ref.current?.close();
          onSave();
        }}
        className="px-5 pt-4 pb-4"
      >
        {children}
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              ref.current?.close();
              onCancel?.();
            }}
            className="rounded-md px-3 py-1.5 text-[13px] hover:bg-hover"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="rounded-md bg-primary px-3 py-1.5 text-[13px] font-medium text-primary-foreground hover:opacity-90"
          >
            {action}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** Each backend's logo, by its name in `AgentRun.backend`. */
export const backendLogos: Partial<Record<string, ComponentType<SVGProps<SVGSVGElement>>>> = {
  claude: ClaudeLogo,
  codex: OpenAILogo,
  cursor: CursorLogo,
};

/**
 * A thread row's first line: its repo's icon and name, then `status`: what it asks of the user, or
 * how long ago it was prompted. Hovering or focusing the row hides the status and keeps the repo
 * name clear of the row's actions.
 */
function RowHead({ repo, status }: { repo?: Repo; status: ReactNode }) {
  return (
    <span className="flex w-full items-center gap-1.5 text-[12px] text-faint-foreground group-has-[:focus-visible]/row:pr-34 group-hover/row:pr-34">
      <RepoIcon repo={repo} />
      <span className="min-w-0 truncate">{repo && !repo.scratch ? repo.name : "No repo"}</span>
      <span
        data-status
        className="ml-auto shrink-0 text-[11.5px] group-has-[:focus-visible]/row:hidden group-hover/row:hidden"
      >
        {status}
      </span>
    </span>
  );
}

/**
 * The look of a thread's linked pull requests: that of the most common state among those read,
 * and the newest linked one on a tie.
 */
function majorityLook(prs: readonly (PullRequest | undefined)[]) {
  const read = prs.flatMap((pr) => pr ?? []);
  let best: (typeof read)[number] | undefined;
  let top = 0;
  for (const pr of read) {
    const n = read.filter((p) => p.state === pr.state).length;
    if (n >= top) [best, top] = [pr, n];
  }
  return lookOf(best);
}

/**
 * A thread's row (0033): its repo and status (what it asks of the user, or how long ago it was
 * prompted), its title, then its branch, tags, linked pull requests (the number of one, or +N for
 * more), and provider. Compact, it's one line: its title, pull requests, and status. Resting on it
 * shows its card; hovering or focusing it swaps the status for Snooze, Archive, and more actions,
 * which also open by right-clicking the row: native popovers, so Escape and clicking away close
 * them.
 */
function ThreadRow({
  rowKey,
  thread,
  hostId,
  device,
  title,
  run,
  repo,
  attention,
  selected,
  badge,
  nested,
  compact,
  tags,
  prUrls,
  prs,
  snoozable,
  autoResumable,
  onOpen,
  onArchive,
  onSnooze,
  onDelete,
  onOpenBeside,
  onFork,
  onAutoResume,
  onNewSection,
  onRest,
  onLeave,
}: {
  /** Its key in the organizer: `${hostId}/${threadId}`. */
  rowKey: string;
  thread: Thread;
  /** Its host, which a drag onto the composer names (PLX-378). */
  hostId: string;
  /** Its computer, whose icon shows beside the provider's while there are several (0056). */
  device?: Host;
  title: string;
  run?: AgentRun;
  repo?: Repo;
  attention: Attention;
  selected: boolean;
  /** Its Mod+number badge, shown in place of its status while Mod is held. */
  badge?: ReactNode;
  /** Under its parent's row, which names the repo: its status goes beside its title instead. */
  nested?: boolean;
  /** One line: its title, pull requests, and status. */
  compact: boolean;
  tags: string[];
  /** Its linked pull requests' URLs, oldest first, and each as read. */
  prUrls: readonly string[];
  prs: readonly (PullRequest | undefined)[];
  /** Whether its plxd keeps seen and snooze state (`threadAttention`). */
  snoozable: boolean;
  /** Whether its plxd resumes runs after usage limits (`autoResume`, 0049). */
  autoResumable: boolean;
  onOpen: () => void;
  onArchive: () => void;
  onSnooze: (until: Date) => void;
  onDelete: () => void;
  /** Opens it beside the open thread (PLX-587), while another thread of its host is open. */
  onOpenBeside?: () => void;
  /** Forks it at its latest turn and opens the fork (0050), where its plxd forks threads. */
  onFork?: (choice: ForkChoice) => Promise<RpcError | undefined>;
  /** Sets its run's auto-resume override, or clears it with undefined. */
  onAutoResume: (autoResume?: boolean) => void;
  /** Makes a section and files it there. */
  onNewSection: (rowKey: string) => void;
  onRest: (row: HTMLElement) => void;
  onLeave: () => void;
}) {
  const menuId = useId();
  const snoozeId = useId();
  const forkId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const forkMenu = useRef<HTMLDivElement>(null);
  const snoozeMenu = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLButtonElement>(null);
  const organizeMenus = useRef<OrganizeHandle>(null);
  const [custom, setCustom] = useState("");
  // Each menu's items render only while it's open: set before it shows, so its first item takes
  // focus, and cleared once it has hidden, so focus goes back to its button.
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // The host's auto-resume setting, read as the menu opens, for the run's own toggle.
  const [hostResumes, setHostResumes] = useState<boolean>();
  const resumes = run?.autoResume ?? hostResumes ?? false;
  const choose = (action: () => void) => () => {
    menu.current?.hidePopover();
    snoozeMenu.current?.hidePopover();
    onLeave();
    action();
  };
  const Logo = run?.backend ? (backendLogos[run.backend] ?? instanceLogo(run.backend)) : undefined;
  const prLook = majorityLook(prs);
  const hasDetails = !!(run?.branch || prUrls.length || tags.length || Logo || device);
  const prMark = prUrls.length > 0 && (
    <span
      title={`${prUrls.length} linked pull ${prUrls.length === 1 ? "request" : "requests"}`}
      className={`flex shrink-0 items-center gap-0.5 text-[11.5px] tabular-nums ${prLook.color}`}
    >
      <prLook.Icon aria-hidden className="size-3.5" />
      <span>{prUrls.length > 1 ? `+${prUrls.length - 1}` : `#${numberOf(prUrls[0]!)}`}</span>
    </span>
  );
  const snoozedNow = !!thread.snoozedUntil && Date.parse(thread.snoozedUntil) > Date.now();
  const mainLabel = (
    <>
      {thread.archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
      {thread.archived ? "Unarchive" : "Archive"}
    </>
  );
  const status =
    badge ??
    (run?.status === "waiting" && attention === "settled" && !thread.archived ? (
      <span className="flex items-center gap-1 text-[11.5px] font-medium text-warning [&_svg]:size-3.5">
        <AlarmClock aria-hidden />
        {run.resumeAt ? `Resumes ${resumeTime(run.resumeAt)}` : "Waiting"}
      </span>
    ) : attention === "settled" ? (
      age(lastPrompt(thread))
    ) : (
      <AttentionBadge attention={attention} since={lastPrompt(thread)} />
    ));
  const titleColor = selected || attention !== "settled" ? "text-foreground" : "text-foreground/70";
  return (
    <li
      data-kind="thread"
      className="group/row relative"
      onMouseEnter={(e) => onRest(e.currentTarget)}
      onMouseLeave={onLeave}
    >
      <button
        type="button"
        aria-current={selected ? "page" : undefined}
        onClick={onOpen}
        onContextMenu={(e) => {
          onLeave();
          openOnContextMenu(e, actions.current);
        }}
        // Dropped on the composer, it attaches the thread to the message (PLX-378).
        draggable
        onDragStart={(e) => {
          onLeave();
          dragThread(e.dataTransfer, hostId, thread.id);
        }}
        className={`flex w-full flex-col gap-0.5 rounded-lg px-2 text-left hover:bg-hover ${compact ? "py-1" : "py-1.5"} ${selected ? current : ""}`}
      >
        {nested || compact ? (
          <span className="flex w-full items-center gap-2 group-has-[:focus-visible]/row:pr-34 group-hover/row:pr-34">
            {compact && !nested && <RepoIcon repo={repo} />}
            <span data-title className={`min-w-0 flex-1 truncate text-[13px] ${titleColor}`}>
              {title}
            </span>
            {compact && prMark}
            {/* Compact, a status shows only its mark, so the title keeps the room. */}
            <span
              data-status
              className={`shrink-0 text-[11.5px] text-faint-foreground group-has-[:focus-visible]/row:hidden group-hover/row:hidden ${compact && !badge ? "[&>span]:text-[0px]" : ""}`}
            >
              {status}
            </span>
          </span>
        ) : (
          <>
            <RowHead repo={repo} status={status} />
            <span data-title className={`w-full truncate text-[13px] ${titleColor}`}>
              {title}
            </span>
          </>
        )}
        {hasDetails && !compact && (
          <span className="flex w-full items-center gap-2 text-[11.5px] text-faint-foreground">
            <span className="min-w-0 flex-1 truncate">{run?.branch}</span>
            {tags.map((t) => (
              <span key={t} className="shrink-0 rounded bg-hover px-1">
                #{t}
              </span>
            ))}
            {prMark}
            {device?.icon && (
              <span
                title={device.name}
                role="img"
                aria-label={device.name}
                className="flex shrink-0"
              >
                <DeviceIcon icon={device.icon} className="size-3.5" />
              </span>
            )}
            {Logo && <Logo className="size-3.5 shrink-0" />}
          </span>
        )}
      </button>
      <div className="absolute top-1 right-1 flex items-center gap-0.5 opacity-0 group-has-[:focus-visible]/row:opacity-100 group-hover/row:opacity-100">
        {snoozable && (
          <button
            type="button"
            aria-label={snoozedNow ? "Snoozed" : "Snooze"}
            title={snoozedNow ? `Snoozed until ${clock(thread.snoozedUntil!)}` : "Snooze"}
            popoverTarget={snoozeId}
            onClick={onLeave}
            className="grid size-5.5 place-items-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-3.5"
          >
            <AlarmClock />
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            onLeave();
            onArchive();
          }}
          className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-3.5"
        >
          {mainLabel}
        </button>
        <button
          ref={actions}
          type="button"
          aria-label="Thread actions"
          title="Thread actions"
          popoverTarget={menuId}
          className="grid size-5.5 place-items-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-4"
        >
          <Ellipsis />
        </button>
      </div>
      {snoozable && (
        <Menu
          ref={snoozeMenu}
          id={snoozeId}
          label="Snooze"
          align="end"
          className="min-w-56 p-1"
          onBeforeToggle={(e) => e.newState === "open" && setSnoozeOpen(true)}
          onClose={() => setSnoozeOpen(false)}
        >
          {snoozeOpen && (
            <>
              {snoozeChoices().map((c) => (
                <button
                  key={c.label}
                  type="button"
                  role="menuitem"
                  className={menuItem}
                  onClick={choose(() => onSnooze(c.until))}
                >
                  {c.label}
                  <span className="ml-auto text-[12px] text-faint-foreground tabular-nums">
                    {c.label.startsWith("In") ? clock(c.until.toISOString()) : when(c.until)}
                  </span>
                </button>
              ))}
              <div className="my-1 h-px bg-border" />
              <form
                className="flex items-center gap-1 px-1 py-0.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  const until = new Date(custom);
                  if (!Number.isNaN(until.getTime())) choose(() => onSnooze(until))();
                }}
              >
                <input
                  type="datetime-local"
                  aria-label="Snooze until"
                  value={custom}
                  onChange={(e) => setCustom(e.target.value)}
                  className="min-w-0 flex-1 rounded-md bg-hover px-1.5 py-1 text-[12px] [color-scheme:inherit]"
                />
                <button
                  type="submit"
                  disabled={!custom}
                  className="rounded-md px-2 py-1 text-[12px] hover:bg-hover disabled:opacity-50"
                >
                  Custom
                </button>
              </form>
              {snoozedNow && (
                <button
                  type="button"
                  role="menuitem"
                  className={menuItem}
                  onClick={choose(() => onSnooze(new Date()))}
                >
                  Unsnooze
                </button>
              )}
            </>
          )}
        </Menu>
      )}
      <Menu
        ref={menu}
        id={menuId}
        label="Thread actions"
        align="end"
        className="min-w-36 p-1"
        onBeforeToggle={(e) => e.newState === "open" && setMenuOpen(true)}
        onClose={() => setMenuOpen(false)}
        onOpen={() => {
          if (autoResumable && run)
            void window.parallax.request(hostId, "host/settings/get", {}).then((answer) => {
              if ("result" in answer) setHostResumes(answer.result.autoResume);
            });
        }}
      >
        {menuOpen && (
          <>
            {onOpenBeside && (
              <button
                type="button"
                role="menuitem"
                className={menuItem}
                onClick={choose(onOpenBeside)}
              >
                Open side by side
              </button>
            )}
            <button type="button" role="menuitem" className={menuItem} onClick={choose(onArchive)}>
              {thread.archived ? "Unarchive" : "Archive"}
            </button>
            <button
              type="button"
              role="menuitem"
              className={menuItem}
              onClick={choose(() => organizeMenus.current?.open("section", actions.current))}
            >
              Move to section…
            </button>
            <button
              type="button"
              role="menuitem"
              className={menuItem}
              onClick={choose(() => organizeMenus.current?.open("tags", actions.current))}
            >
              Tags…
            </button>
            {onFork && run && (
              // Its latest turn forks once it ends; Fork's own menu opens under the actions button.
              <button
                type="button"
                role="menuitem"
                disabled={isRunning(run.status)}
                title={isRunning(run.status) ? "Fork once this turn finishes" : undefined}
                className={`${menuItem} disabled:opacity-50`}
                onClick={choose(() =>
                  forkMenu.current?.showPopover({ source: actions.current ?? undefined }),
                )}
              >
                Fork…
              </button>
            )}
            {autoResumable && run && (
              // Choosing the host's setting clears the override, so the thread follows the host again.
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={resumes}
                className={menuItem}
                onClick={choose(() =>
                  onAutoResume(!resumes === hostResumes ? undefined : !resumes),
                )}
              >
                Resume after usage limits
                {resumes && <Check aria-hidden className="ml-auto size-3.5" />}
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className={`${menuItem} text-danger`}
              onClick={choose(onDelete)}
            >
              Delete…
            </button>
          </>
        )}
      </Menu>
      <OrganizeMenus ref={organizeMenus} rowKey={rowKey} onNewSection={onNewSection} />
      {onFork && run && (
        <ForkMenu
          ref={forkMenu}
          id={forkId}
          hostId={hostId}
          run={run}
          onFork={onFork}
          align="end"
        />
      )}
    </li>
  );
}

/**
 * The two threads open side by side (PLX-587), joined in one box above the list: each with its
 * Focus left or right thread key and a button that closes its side. Choosing one focuses it.
 */
function SplitGroup({
  split,
  hosts,
  selection,
  hostId,
  onOpen,
  onClose,
}: {
  split: Split;
  hosts: HostThreads[];
  selection: Selection;
  hostId: string;
  onOpen: (threadId: string) => void;
  onClose: (threadId: string) => void;
}) {
  const left = useShortcutLabel("leftThread");
  const right = useShortcutLabel("rightThread");
  const titles = hosts.find((h) => h.host.id === split.hostId)?.view.state.titles ?? {};
  return (
    <div className="mb-2">
      <div className={sectionHeading}>
        <Columns2 aria-hidden className="size-3.5" />
        Side by side
      </div>
      <ul
        aria-label="Side by side"
        className="flex flex-col gap-0.5 rounded-lg border border-border p-0.5"
      >
        {split.threadIds.map((id, side) => {
          const title = titles[id] ?? "Thread";
          const focused =
            hostId === split.hostId && selection.kind === "thread" && selection.threadId === id;
          return (
            <li key={id} className="group/pane relative">
              <button
                type="button"
                aria-current={focused ? "page" : undefined}
                onClick={() => onOpen(id)}
                className={`${row} pr-8 ${focused ? current : ""}`}
              >
                <kbd className="shrink-0 rounded border border-border bg-surface px-1 font-sans text-[11px] leading-4 text-muted-foreground">
                  {side === 0 ? left : right}
                </kbd>
                <span className="min-w-0 flex-1 truncate">{title}</span>
              </button>
              <button
                type="button"
                aria-label={`Close ${title}`}
                title="Close this side"
                onClick={() => onClose(id)}
                className="absolute top-1/2 right-1 grid size-5.5 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-3.5"
              >
                <X />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** A day and time a snooze ends, as its menu writes it: "Mon 9:00 AM". */
function when(date: Date): string {
  return date.toLocaleString(locale(), { weekday: "short", ...clockOptions() });
}

/** A run's status as its icon and color, in a thread's card and the Agents list. */
export const statusLooks: Partial<Record<AgentStatus, { Icon: LucideIcon; color: string }>> = {
  starting: { Icon: LoaderCircle, color: "text-emerald-500 [&_svg]:animate-spin" },
  running: { Icon: LoaderCircle, color: "text-emerald-500 [&_svg]:animate-spin" },
  completed: { Icon: CircleCheck, color: "text-muted-foreground" },
  failed: { Icon: CircleAlert, color: "text-danger" },
  cancelled: { Icon: CircleSlash, color: "text-muted-foreground" },
  interrupted: { Icon: CirclePause, color: "text-amber-500" },
  waiting: { Icon: AlarmClock, color: "text-warning" },
  accepted: { Icon: GitMerge, color: "text-violet-500" },
};

type CardContent = Omit<ComponentProps<typeof ThreadCard>, "top" | "left">;
type CardHandle = { show: (row: HTMLElement, content: CardContent) => void; hide: () => void };

/**
 * The card of the thread row the pointer rests on, which the rows show and hide through `ref`, so
 * resting on one re-renders only the card, not the list.
 */
function RowCard({ ref }: { ref: RefObject<CardHandle | null> }) {
  const [card, setCard] = useState<ComponentProps<typeof ThreadCard>>();
  const timer = useRef<number>(undefined);
  useImperativeHandle(ref, () => ({
    show(row, content) {
      window.clearTimeout(timer.current);
      const place = () => {
        const rect = row.getBoundingClientRect();
        // A little clear of the sidebar, and kept on screen: it is at most about 15rem tall.
        const edge = (row.closest("#sidebar") ?? row).getBoundingClientRect().right;
        setCard({ ...content, top: Math.min(rect.top, window.innerHeight - 248), left: edge + 12 });
      };
      if (card) place();
      else timer.current = window.setTimeout(place, cardDelay);
    },
    hide() {
      window.clearTimeout(timer.current);
      setCard(undefined);
    },
  }));
  return card && <ThreadCard {...card} />;
}

/**
 * What a thread is, shown beside its row: its title, repository, computer, branch, account,
 * changes, and status, from its run as last listed (resting on the row lists it again).
 */
function ThreadCard({
  title,
  run,
  repo,
  host,
  snoozedUntil,
  top,
  left,
}: {
  title: string;
  run?: AgentRun;
  repo: { name: string; icon: ReactNode };
  host: Host;
  snoozedUntil?: string;
  top: number;
  left: number;
}) {
  const Logo = run?.backend ? (backendLogos[run.backend] ?? instanceLogo(run.backend)) : undefined;
  const look = run && (statusLooks[run.status] ?? statusLooks.completed!);
  return (
    <div
      role="tooltip"
      style={{ top, left }}
      className="pointer-events-none fixed z-50 w-64 rounded-lg border border-border bg-surface p-3 text-foreground shadow-composer"
    >
      <p className="line-clamp-2 text-[13px] font-medium">{title}</p>
      <ul className="mt-2 flex flex-col gap-1.5 text-[12.5px] text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0 [&>li]:flex [&>li]:min-w-0 [&>li]:items-center [&>li]:gap-2">
        <li>
          {repo.icon}
          <span className="truncate">{repo.name}</span>
        </li>
        <li>
          {hostIcon(host)}
          <span className="truncate">{host.name}</span>
        </li>
        {run?.branch && (
          <li>
            <GitBranch />
            <span className="truncate">{run.branch}</span>
          </li>
        )}
        {run?.accountId && (
          <li>
            {Logo ? <Logo /> : <Bot />}
            <span className="truncate">
              {instanceName(run.accountId) ?? accountLabel(run.accountId)}
            </span>
          </li>
        )}
        {run?.diff && (
          <li>
            <FileDiff />
            <span className="tabular-nums">
              {run.diff.files} {run.diff.files === 1 ? "file" : "files"}{" "}
              <span className="text-added">+{run.diff.insertions}</span>{" "}
              <span className="text-danger">−{run.diff.deletions}</span>
            </span>
          </li>
        )}
        {snoozedUntil && Date.parse(snoozedUntil) > Date.now() && (
          <li>
            <AlarmClock />
            <span className="truncate">Snoozed until {clock(snoozedUntil)}</span>
          </li>
        )}
        {run && look && (
          <li className={look.color}>
            <look.Icon />
            <span className="line-clamp-2">
              {runStatusLabel(run.status)}
              {run.status === "failed" && run.error && `: ${run.error}`}
              {run.status === "waiting" &&
                run.resumeAt &&
                `: resumes at ${resumeTime(run.resumeAt)}`}
            </span>
          </li>
        )}
      </ul>
    </div>
  );
}

/** How long ago, as the sidebar writes it: "now", "12m", "3h", "2d", "1w". */
export function age(time: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(time)) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return days < 7 ? `${days}d` : `${Math.floor(days / 7)}w`;
}

/** Each Settings section's name and icon, in the nav's order. */
const sections: { id: SettingsSection; name: string; Icon: LucideIcon }[] = [
  { id: "usage", name: "Usage", Icon: ChartNoAxesColumn },
  { id: "general", name: "General", Icon: Settings },
  { id: "appearance", name: "Appearance", Icon: Palette },
  { id: "keybinds", name: "Keybinds", Icon: Keyboard },
  { id: "providers", name: "Providers", Icon: Bot },
  { id: "sourceControl", name: "Source control", Icon: GitBranch },
  { id: "schedules", name: "Schedules", Icon: CalendarClock },
  { id: "scripts", name: "Scripts", Icon: SquareTerminal },
  { id: "storage", name: "Storage", Icon: HardDrive },
  { id: "connections", name: "Connections", Icon: Server },
];
export const settingsNames = Object.fromEntries(sections.map((s) => [s.id, s.name])) as Record<
  SettingsSection,
  string
>;

/** The sidebar while Settings is open. */
export function SettingsNav({
  section,
  onSection,
  onBack,
}: {
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  onBack: () => void;
}) {
  return (
    <div className="flex flex-col gap-px px-2">
      <button type="button" onClick={onBack} className={`${row} mb-3 text-muted-foreground`}>
        <ArrowLeft className="size-4" />
        Back to app
      </button>
      {sections.map((s) => (
        <button
          key={s.id}
          type="button"
          aria-current={s.id === section ? "page" : undefined}
          onClick={() => onSection(s.id)}
          className={`${row} ${s.id === section ? current : "text-foreground/80"}`}
        >
          <s.Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          {s.name}
        </button>
      ))}
    </div>
  );
}
