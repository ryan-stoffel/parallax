// The sidebar's Threads tab, laid out as T3 Code's: the Parallax mark (a new thread where the last
// one started), New thread, and Search, then chips that narrow the list to one computer or
// repository and choose its groups. Below are every computer's threads, as the desktop's sidebar
// lists a host's: orchestrators, pinned, then the rest grouped by day or by repository, each with its
// status (Working, Monitoring, Waiting, Needs you, Done, Failed), and at the bottom, over the tab bar
// (SidebarTabs.tsx), drawers for those working, snoozed, and archived. A swipe left on a thread shows
// Archive, and a full one archives it; on an archived thread a swipe right does the same for
// Unarchive. A long press pins, snoozes, renames, changes the Project of, or archives it.
import * as Haptics from "expo-haptics";
import { t } from "i18next";
import type { LucideIcon } from "lucide-react-native";
import {
  AlarmClock,
  AlarmClockOff,
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderGit2,
  Pencil,
  Pin,
  PinOff,
  Search,
  SquarePen,
} from "lucide-react-native";
import { useContext, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Pressable,
  RefreshControl,
  ScrollView,
  SectionList,
  StyleSheet,
  useColorScheme,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Lucide from "lucide-react-native";

import { msg } from "../../desktop/src/i18n";
import type { AgentRun, Orchestrator, ChosenIcon, Repo, Thread } from "../../desktop/src/protocol/generated/protocol";
import {
  attentionOf,
  orchestratorAttention,
  snoozeChoices,
  snoozed,
  type Attention,
} from "../../desktop/src/renderer/attention";
import {
  asksOf,
  groupOf,
  noRepo,
  orchestratorRuns,
  threadOrchestrators,
  waitingOf,
} from "../../desktop/src/renderer/threads";
import { uuidv7 } from "../../desktop/src/renderer/uuidv7";
import { Choices, type Choice } from "./Choices";
import { showAlert, showMenu, showPrompt } from "./dialogStore";
import { useFleet, type Computer } from "./fleet";
import { GlassButton } from "./Glass";
import { ProviderLogo } from "./logos";
import { setStarted } from "./started";
import { OrchestratorGlyph, RepoIcon, useSharedIcons } from "./RepoIcon";
import { ago, SidebarControl, useMainState, useNav, useShow } from "./nav";
import {
  agentsLine,
  canOrchestrate,
  orchestratorChildren,
  startOrchestrator,
  type OrchestratorChild,
} from "./orchestratorLogic";
import { getPrefs } from "./prefs";
import { threadProject } from "./Projects";
import { GlassChip } from "./PullRequestParts";
import { AttentionBadge, Button, DeviceIcon, Empty, Icon, mix, T, useColors, Wordmark } from "./ui";

/** `path` with the home folder as `~`. */
export const homeless = (path: string) =>
  path
    .replace(/^\\\\\?\\/, "")
    .replace(/^(\/Users|\/home)\/[^/]+/, "~")
    .replace(/^[A-Z]:\\Users\\[^\\]+/i, "~");

/** One thread as the list shows it. */
export interface Entry {
  computer: Computer;
  thread: Thread;
  run?: AgentRun;
  attention: Attention;
  title: string;
  repo?: string;
  /** Its repository, for the icon. */
  source?: Repo;
  repoId: string;
}

export const when = (thread: Thread) => thread.lastPromptAt ?? thread.createdAt;

/** A Parallax orchestrator (0042) as the list shows it: its orchestrator, computer, and attention. */
export interface ProjectEntry {
  computer: Computer;
  orchestrator: Orchestrator;
  attention: Attention;
  /** Its child threads, most urgent first. */
  children: OrchestratorChild[];
  at: string;
}

/** Every computer's orchestrators, as the list and Search show them. */
export function orchestratorsOf(computers: Computer[]): ProjectEntry[] {
  return computers.flatMap((computer) => {
    const { state } = computer.view;
    const inOrchestrator = threadOrchestrators(state);
    return state.orchestrators.map((orchestrator) => {
      const runs = orchestratorRuns(state, orchestrator.id, inOrchestrator);
      return {
        computer,
        orchestrator,
        attention: orchestratorAttention(runs, (id) => asksOf(state, id)),
        children: orchestratorChildren(state, orchestrator, inOrchestrator),
        at: runs.reduce((latest, r) => (r.updatedAt > latest ? r.updatedAt : latest), ""),
      };
    });
  });
}

/**
 * Starting an orchestrator with no run: `ask` asks for its first message, which plxd needs, starts
 * it, and makes its chat the main view. `starting` is the orchestrator on its way.
 */
export function useStartOrchestrator() {
  const show = useShow();
  const [starting, setStarting] = useState<string>();
  const ask = ({ computer, orchestrator }: ProjectEntry) =>
    showPrompt(t("Start {{name}}", { name: orchestrator.name }), t("What should it work on?"), (text) => {
      const prompt = text.trim();
      if (!prompt) return;
      const runId = uuidv7();
      setStarting(orchestrator.id);
      void startOrchestrator(computer.view, orchestrator.id, runId, prompt).then((failed) => {
        setStarting(undefined);
        if (failed) return showAlert(t("Couldn't start {{name}}", { name: orchestrator.name }), failed);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        Keyboard.dismiss();
        setStarted(runId, { text: prompt });
        show({ name: "Thread", params: { hostId: computer.machine.id, runId } });
      });
    });
  return { ask, starting };
}

/** How far each card behind an orchestrator's shows under it, by how many show. */
const PILE = [[], [8], [7, 14], [6, 12, 17], [6, 11, 16, 20]] as const;

/** One of an orchestrator's cards: a soft fill, cut out from the card behind it by the sidebar's own color. */
function Card({ fill, style, children }: { fill: string; style?: StyleProp<ViewStyle>; children?: ReactNode }) {
  const c = useColors();
  return (
    <View style={[styles.cut, { backgroundColor: c.background }, style]}>
      <View style={[styles.card, { backgroundColor: fill, borderColor: c.border }]}>{children}</View>
    </View>
  );
}

/**
 * An orchestrator's row, as the desktop's stack of cards (PLX-1769): its icon, repository, and
 * status, its name, then its computer, its agents' count, and their providers' marks, over the edge
 * of a card per agent, up to four. It opens its chat, or with no run starts it where its computer
 * can. Its count, or the pile, deals the agents out as cards of their own, each opening its chat.
 */
function OrchestratorRow({ entry }: { entry: ProjectEntry }) {
  const c = useColors();
  const dark = useColorScheme() === "dark";
  const show = useShow();
  const { wide, runId } = useContext(SidebarControl);
  const { ask, starting } = useStartOrchestrator();
  const [open, setOpen] = useState(false);
  const [pressed, setPressed] = useState(false);
  const { orchestrator, computer, attention, children } = entry;
  const { state } = computer.view;
  const hostId = computer.machine.id;
  const orchestratorRun = orchestrator.run;
  const startable = !orchestratorRun && canOrchestrate(computer) && !starting;
  const selected = wide && !!orchestratorRun && runId === orchestratorRun;
  const repo = state.repos.find((r) => r.path === orchestrator.repoPath);
  const own = orchestratorRun ? state.runs[orchestratorRun] : undefined;
  const providers = [...new Set([own, ...children.map((child) => child.run)].flatMap((run) => run?.backend ?? []))].slice(0, 3);
  const pile = open ? [] : PILE[Math.min(children.length, 4)]!;
  // On white a fill shows sooner than on black.
  const [plain, lit] = dark ? [0.14, 0.2] : [0.05, 0.1];
  const face = (on: boolean) => mix(c.background, c.foreground, on ? lit : plain);
  const toggle = () => setOpen(!open);
  const taps = {
    disabled: !orchestratorRun && !startable,
    onPressIn: () => setPressed(true),
    onPressOut: () => setPressed(false),
    onPress: () =>
      orchestratorRun ? show({ name: "Thread", params: { hostId, runId: orchestratorRun } }) : ask(entry),
  };
  // The parts of the card's button beside the count, whose own button can't sit inside it. A screen
  // reader has the card's label already.
  const rest = {
    ...taps,
    accessible: false,
    accessibilityElementsHidden: true,
    importantForAccessibility: "no-hide-descendants",
  } as const;
  return (
    <View style={styles.stack}>
      <View style={{ paddingBottom: pile.at(-1) ?? 0 }}>
        {pile
          .map((y, i) => (
            <Card
              key={i}
              fill={mix(c.background, face(selected), 0.9 - i * 0.12)}
              style={[styles.behind, { bottom: pile.at(-1)! - y, left: (i + 1) * 7, right: (i + 1) * 7 }]}
            />
          ))
          // The furthest back is drawn first.
          .reverse()}
        <Card fill={face(selected || pressed)}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              startable
                ? t("Start {{name}}, on {{computer}}", { name: orchestrator.name, computer: computer.machine.name })
                : t("{{name}}, on {{computer}}", { name: orchestrator.name, computer: computer.machine.name })
            }
            accessibilityState={{ selected }}
            {...taps}
            style={styles.face}
          >
            <View style={styles.line}>
              <OrchestratorGlyph icon={orchestrator.icon} size={16} />
              <T muted numberOfLines={1} style={{ ...styles.small, flex: 1 }}>
                {repo && !repo.scratch ? repo.name : t("No repo")}
              </T>
              {attention === "settled" ? (
                <T faint style={styles.small}>
                  {orchestratorRun ? entry.at && ago(entry.at) : starting ? t("Starting…") : t("Not started")}
                </T>
              ) : (
                <AttentionBadge attention={attention} />
              )}
            </View>
            <T medium numberOfLines={1}>
              {orchestrator.name}
            </T>
          </Pressable>
          <View style={[styles.line, styles.foot]}>
            <Pressable {...rest} hitSlop={{ top: 5, bottom: 11, left: 13 }} style={[styles.line, { flex: 1, minWidth: 15 }]}>
              <DeviceIcon name={computer.machine.name} size={15} color={c.mutedForeground} />
              <T muted numberOfLines={1} style={{ ...styles.small, flex: 1 }}>
                {computer.machine.name}
              </T>
            </Pressable>
            {children.length > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("{{name}}'s threads, {{count}}", { name: orchestrator.name, count: children.length })}
                accessibilityState={{ expanded: open }}
                hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
                onPress={toggle}
                style={({ pressed: down }) => [styles.line, { gap: 3, flexShrink: 1 }, down && { opacity: 0.6 }]}
              >
                <T muted numberOfLines={1} style={{ ...styles.small, flexShrink: 1 }}>
                  {agentsLine(children)}
                </T>
                <Icon icon={open ? ChevronDown : ChevronRight} size={14} color={c.faintForeground} />
              </Pressable>
            )}
            {providers.length > 0 && (
              <Pressable {...rest} hitSlop={{ top: 5, bottom: 11, right: 13 }} style={styles.line}>
                {providers.map((kind) => (
                  <ProviderLogo key={kind} kind={kind} size={15} color={c.mutedForeground} />
                ))}
              </Pressable>
            )}
          </View>
        </Card>
        {/* The count above says the same to a screen reader. */}
        {pile.length > 0 && (
          <Pressable
            accessible={false}
            importantForAccessibility="no"
            hitSlop={{ bottom: 10 }}
            onPress={toggle}
            style={[styles.pile, { height: pile.at(-1) }]}
          />
        )}
      </View>
      {open &&
        children.map(({ run, title, attention: status }) => {
          const shown = wide && runId === run.id;
          return (
            <Pressable
              key={run.id}
              accessibilityRole="button"
              accessibilityState={{ selected: shown }}
              onPress={() => show({ name: "Thread", params: { hostId, runId: run.id } })}
              style={styles.agent}
            >
              {({ pressed: down }) => (
                <Card fill={shown || down ? face(true) : mix(c.background, face(false), 0.74)}>
                  <View style={[styles.line, styles.agentLine]}>
                    <T muted numberOfLines={1} style={{ flex: 1, fontSize: 14 }}>
                      {title}
                    </T>
                    {status === "settled" ? (
                      <T faint style={styles.small}>
                        {ago(run.updatedAt)}
                      </T>
                    ) : (
                      <AttentionBadge attention={status} />
                    )}
                  </View>
                </Card>
              )}
            </Pressable>
          );
        })}
    </View>
  );
}

/** Every computer's threads, but those in an orchestrator or forked from another. */
export function entriesOf(computers: Computer[]): Entry[] {
  return computers.flatMap((computer) => {
    const { state } = computer.view;
    const inOrchestrator = threadOrchestrators(state);
    return state.threads
      .filter((t) => !inOrchestrator.has(t.id) && !t.parent)
      .map((thread) => {
        const run = state.runs[thread.id];
        const group = groupOf(state, thread);
        const source = group === noRepo ? undefined : state.repos.find((r) => r.id === group);
        return {
          computer,
          thread,
          run,
          attention: attentionOf(thread, run, asksOf(state, thread.id), waitingOf(state, thread.id)),
          title: state.titles[thread.id] ?? t("New thread"),
          repo: source?.name,
          source,
          repoId: `${computer.machine.id}/${group}`,
        };
      });
  });
}

/** Whether a thread's agent still works for it, as the desktop's Working drawer holds them. */
const busy = (a: Attention) => a === "working" || a === "monitoring" || a === "waiting";

/** "Today", "Yesterday", "Earlier this week", or "Older", as the sidebar groups by day. Shown with `t`. */
function dayOf(at: string, now = Date.now()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  const days = Math.round((start.getTime() - day.getTime()) / 864e5);
  return days <= 0 ? msg("Today") : days === 1 ? msg("Yesterday") : days < 7 ? msg("Earlier this week") : msg("Older");
}

/** When a run waiting out a usage limit resumes: a time today, or a day and time after. */
function resumeTime(iso: string) {
  const at = new Date(iso);
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === new Date().toDateString()) return time;
  return `${at.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

const SWIPE = 88;
/** How much of the row a full swipe uncovers before letting go acts. */
const FULL = 0.55;
/** Mirrors a view, so a swipe right reads as a swipe left. */
const mirrored = { transform: [{ scaleX: -1 }] };

/**
 * A row a swipe slides open on an action, as iOS Mail's are: a short swipe shows the action to
 * tap, and a full one, past a haptic tick, does it when let go. The action is at the row's end,
 * for a swipe left, or with `start`, at its start, for a swipe right. The sidebar open, its own
 * swipe is off (App.tsx), so the two never compete.
 *
 * Both rest at offset 0: a swipe right's scroll view is mirrored, and its contents mirrored back,
 * as a horizontal FlatList's `inverted` is. A resting offset past 0, set with `contentOffset`,
 * only holds until iOS lays the scroll view out again, which showed the action on reopening.
 */
function Swipe({
  label,
  icon,
  color,
  start,
  onPress,
  children,
}: {
  label: string;
  icon: LucideIcon;
  color: string;
  start?: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const { width } = useContext(SidebarControl);
  const view = useRef<ScrollView>(null);
  const dragging = useRef(false);
  const armed = useRef(false);
  const flip = start ? mirrored : undefined;
  const act = () => {
    view.current?.scrollTo({ x: 0, animated: false });
    onPress();
  };
  return (
    <ScrollView
      ref={view}
      horizontal
      style={flip}
      bounces={false}
      directionalLockEnabled
      showsHorizontalScrollIndicator={false}
      snapToOffsets={[0, SWIPE + 8]}
      snapToStart={false}
      snapToEnd={false}
      decelerationRate="fast"
      scrollEventThrottle={16}
      onScrollBeginDrag={() => {
        dragging.current = true;
      }}
      onScroll={(e) => {
        if (!dragging.current) return;
        const past = e.nativeEvent.contentOffset.x > width * FULL;
        if (past === armed.current) return;
        armed.current = past;
        void Haptics.impactAsync(past ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light);
      }}
      onScrollEndDrag={() => {
        dragging.current = false;
        if (!armed.current) return;
        armed.current = false;
        act();
      }}
    >
      <View style={[{ width }, flip]}>{children}</View>
      <View
        style={[styles.swipe, { width, backgroundColor: color, alignItems: start ? "flex-end" : "flex-start" }, flip]}
      >
        <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={act} style={styles.swipeButton}>
          <Icon icon={icon} size={20} color="#ffffff" />
          <T medium style={{ color: "#ffffff", fontSize: 13 }}>
            {label}
          </T>
        </Pressable>
      </View>
    </ScrollView>
  );
}

/**
 * A thread's row, as the desktop's: its title and status, then quietly its repository and branch,
 * its lines changed, its computer's icon, and its provider's mark. A `compact` one, for a thread put
 * away, is a line: its repository's icon, title, and status. Beside the main view, the thread shown
 * there is marked.
 */
function ThreadRow({ entry, shared, compact }: { entry: Entry; shared: ReadonlyMap<string, ChosenIcon>; compact?: boolean }) {
  const c = useColors();
  const show = useShow();
  const { wide, runId } = useContext(SidebarControl);
  const { computers } = useFleet();
  const { thread, run, computer, title, attention } = entry;
  const view = computer.view;
  const diff = run?.diff;
  const unseen = attention === "done" || attention === "failed";
  const asleep = !thread.archived && snoozed(thread, attention);

  function actions() {
    const project = threadProject(thread, view, computers);
    showMenu(
      [
        { label: thread.pinned ? t("Unpin") : t("Pin"), icon: thread.pinned ? PinOff : Pin, onPress: () => void view.update(thread.id, { pinned: !thread.pinned }) },
        ...snoozeChoices().map(({ snooze, until }) => ({
          label: snooze,
          icon: AlarmClock,
          onPress: () => void view.update(thread.id, { snoozedUntil: until.toISOString() }),
        })),
        // Waking now ends the snooze, as the desktop's undo does.
        ...(asleep
          ? [{ label: t("Unsnooze"), icon: AlarmClockOff, onPress: () => void view.update(thread.id, { snoozedUntil: new Date().toISOString() }) }]
          : []),
        ...(unseen ? [{ label: t("Mark as read"), icon: Check, onPress: () => void view.update(thread.id, { seen: true }) }] : []),
        {
          label: t("Rename"),
          icon: Pencil,
          onPress: () =>
            showPrompt(t("Rename thread"), undefined, (next) => void view.update(thread.id, { title: next.trim() }), "plain-text", title),
        },
        ...(project ? [{ label: project.label, icon: Folder, onPress: project.choose ?? (() => {}) }] : []),
        { label: thread.archived ? t("Unarchive") : t("Archive"), icon: thread.archived ? ArchiveRestore : Archive, onPress: () => void view.archive(thread.id, !thread.archived) },
      ],
      title,
    );
  }

  // A snoozed thread says when it wakes, and a run waiting out a usage limit (0049) when it resumes,
  // as the desktop's row does.
  const status = asleep ? (
    <View style={[styles.line, { gap: 4 }]}>
      <Icon icon={AlarmClock} size={13} color={c.warning} />
      <T medium style={{ ...styles.small, color: c.warning }}>
        {compact ? resumeTime(thread.snoozedUntil!) : t("Wakes {{time}}", { time: resumeTime(thread.snoozedUntil!) })}
      </T>
    </View>
  ) : run?.status === "waiting" && attention === "settled" && !thread.archived ? (
    <View style={[styles.line, { gap: 4 }]}>
      <Icon icon={AlarmClock} size={13} color={c.warning} />
      <T medium style={{ ...styles.small, color: c.warning }}>
        {run.resumeAt ? t("Resumes {{time}}", { time: resumeTime(run.resumeAt) }) : t("Waiting")}
      </T>
    </View>
  ) : attention === "settled" ? (
    <T faint style={styles.small}>
      {ago(when(thread))}
    </T>
  ) : (
    <AttentionBadge attention={attention} since={attention === "working" ? (thread.lastUserPromptAt ?? thread.lastPromptAt) : undefined} />
  );

  return (
    <Swipe
      label={thread.archived ? t("Unarchive") : t("Archive")}
      icon={thread.archived ? Lucide.ArchiveRestore : Archive}
      color={c.projectViolet}
      start={thread.archived}
      onPress={() => void view.archive(thread.id, !thread.archived)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("{{title}}, on {{computer}}", { title, computer: computer.machine.name })}
        accessibilityActions={[{ name: "archive", label: thread.archived ? t("Unarchive") : t("Archive") }]}
        onAccessibilityAction={() => void view.archive(thread.id, !thread.archived)}
        onPress={() => show({ name: "Thread", params: { hostId: computer.machine.id, runId: thread.id } })}
        onLongPress={actions}
        accessibilityState={{ selected: wide && runId === thread.id }}
        style={({ pressed }) => [
          styles.row,
          compact && styles.compact,
          wide && runId === thread.id && { backgroundColor: c.selected },
          pressed && { backgroundColor: c.hover },
        ]}
      >
        <View style={[styles.line, compact && { gap: 10 }]}>
          {compact && <RepoIcon repo={entry.source} shared={shared} size={18} />}
          {thread.pinned && <Icon icon={Pin} size={12} color={c.faintForeground} />}
          <T numberOfLines={1} style={{ flex: 1, fontWeight: unseen || attention === "needsYou" ? "600" : "400", ...(compact && { color: c.mutedForeground }) }}>
            {title}
          </T>
          {status}
        </View>
        {!compact && (
          <View style={styles.line}>
            <RepoIcon repo={entry.source} shared={shared} size={14} />
            <T faint numberOfLines={1} style={{ ...styles.small, flex: 1 }}>
              {[entry.repo ?? t("No repo"), run?.branch].filter(Boolean).join(" · ")}
            </T>
            {!!diff?.files && (
              <T style={styles.small}>
                <T style={{ ...styles.small, color: c.added }}>+{diff.insertions}</T>{" "}
                <T style={{ ...styles.small, color: c.danger }}>−{diff.deletions}</T>
              </T>
            )}
            <DeviceIcon name={computer.machine.name} size={13} color={c.faintForeground} />
            {/* ponytail: the run's instance id picks the mark, which is its kind for the built-in
                instances; an added instance shows the bot until `providers/list` is read here. */}
            {run && <ProviderLogo kind={run.backend} size={13} color={c.faintForeground} />}
          </View>
        )}
      </Pressable>
    </Swipe>
  );
}

/** A drawer's heading, as T3's: its name, then its count and a chevron on the right. */
function DrawerHeader({ title, count, open, onPress }: { title: string; count: number; open: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${count}`}
      accessibilityState={{ expanded: open }}
      onPress={onPress}
      style={({ pressed }) => [styles.drawer, pressed && { opacity: 0.6 }]}
    >
      <T muted medium style={{ flex: 1, fontSize: 13 }}>
        {title}
      </T>
      <T muted style={{ fontSize: 13, fontVariant: ["tabular-nums"] }}>
        {count}
      </T>
      <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
        <Icon icon={ChevronDown} size={14} color={c.faintForeground} />
      </View>
    </Pressable>
  );
}

/**
 * A drawer pinned under the list, as the desktop's Working, Snoozed, and Archived are, shown while
 * it holds any threads. Open, its rows scroll under a cap, so the list above keeps its room, and
 * several open share what a short window has.
 */
function Drawer({
  title,
  entries,
  open,
  onToggle,
  shared,
  compact,
}: {
  title: string;
  entries: Entry[];
  open: boolean;
  onToggle: () => void;
  shared: ReadonlyMap<string, ChosenIcon>;
  compact?: boolean;
}) {
  const { height } = useWindowDimensions();
  if (!entries.length) return null;
  return (
    <View style={{ flexShrink: open ? 1 : 0, minHeight: DRAWER }}>
      <DrawerHeader title={title} count={entries.length} open={open} onPress={onToggle} />
      {open && (
        <FlatList
          style={{ flexGrow: 0, flexShrink: 1, maxHeight: Math.round(height * 0.36) }}
          data={entries}
          keyExtractor={(e) => `${e.computer.machine.id}:${e.thread.id}`}
          renderItem={({ item }) => <ThreadRow entry={item} shared={shared} compact={compact} />}
        />
      )}
    </View>
  );
}

type GroupBy = "day" | "repo";

/** A drawer's heading's height. */
const DRAWER = 40;

/** New thread and Search: at the thread list's top right, or in the rail (SidebarTabs.tsx). */
export function SidebarActions() {
  const nav = useNav();
  return (
    <>
      <GlassButton label={t("New thread")} onPress={() => nav.navigate("NewThread")}>
        <Icon icon={SquarePen} size={19} />
      </GlassButton>
      <GlassButton label={t("Search threads")} onPress={() => nav.navigate("Search")}>
        <Icon icon={Search} size={19} />
      </GlassButton>
    </>
  );
}

export function ThreadList() {
  const c = useColors();
  const nav = useNav();
  const show = useShow();
  const mainState = useMainState();
  const { close, rail } = useContext(SidebarControl);
  const insets = useSafeAreaInsets();
  const { computers } = useFleet();
  const [hostId, setHostId] = useState<string>();
  const [repoId, setRepoId] = useState<string>();
  const [groupBy, setGroupBy] = useState<GroupBy>("day");
  const [picking, setPicking] = useState<"computer" | "repo" | "group">();
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set(["Snoozed", "Archived"]));
  const [refreshing, setRefreshing] = useState(false);
  const many = computers.length > 1;
  const shared = useSharedIcons();

  const all = entriesOf(computers);
  const now = Date.now();
  const onHost = all.filter((e) => !hostId || e.computer.machine.id === hostId);
  const shown = onHost.filter((e) => !repoId || e.repoId === repoId).sort((a, b) => when(b.thread).localeCompare(when(a.thread)));

  // As the desktop's: pinned threads stay put, and the rest sit in Working while their agent works.
  const archived = shown.filter((e) => e.thread.archived);
  const live = shown.filter((e) => !e.thread.archived);
  const snoozedList = live.filter((e) => snoozed(e.thread, e.attention, now));
  const pool = live.filter((e) => !snoozedList.includes(e));
  const pinned = pool.filter((e) => e.thread.pinned);
  const working = pool.filter((e) => !e.thread.pinned && busy(e.attention));
  const listed = pool.filter((e) => !e.thread.pinned && !busy(e.attention));

  const orchestrators = orchestratorsOf(computers.filter((m) => !hostId || hostId === m.machine.id)).sort(
    (a, b) => b.at.localeCompare(a.at),
  );

  const groups = new Map<string, Entry[]>();
  const groupRepos = new Map<string, Repo | undefined>();
  for (const e of listed) {
    const key =
      groupBy === "repo"
        ? `${e.repo ?? t("No repo")}${many && !hostId ? ` · ${e.computer.machine.name}` : ""}`
        : dayOf(when(e.thread), now);
    groups.set(key, [...(groups.get(key) ?? []), e]);
    if (groupBy === "repo") groupRepos.set(key, e.source);
  }
  type Row = { kind: "thread"; entry: Entry } | { kind: "orchestrator"; entry: ProjectEntry };
  const threadRows = (list: Entry[]): Row[] => list.map((entry) => ({ kind: "thread", entry }));
  // `title` keys a section, and `label` shows it: a day's title is its English name (`dayOf`).
  const sections = [
    ...(orchestrators.length && !repoId
      ? [
          {
            title: "Orchestrators",
            label: t("Orchestrators"),
            data: orchestrators.map((entry): Row => ({ kind: "orchestrator", entry })),
            drawer: true,
          },
        ]
      : []),
    ...(pinned.length ? [{ title: "Pinned", label: t("Pinned"), data: threadRows(pinned), drawer: false }] : []),
    ...[...groups].map(([title, data]) => ({
      title,
      label: groupBy === "repo" ? title : t(title),
      data: threadRows(data),
      drawer: false,
      repo: groupRepos.get(title),
    })),
  ].map((s) => ({ ...s, count: s.data.length, data: folded.has(s.title) ? [] : s.data }));

  // The chips' choices, each with who needs you there. The repositories are the chosen computer's.
  const needs = (list: Entry[]) => {
    const n = list.filter((e) => e.attention === "needsYou" && !e.thread.archived).length;
    return n ? t("{{count}} need you", { count: n, defaultValue_one: "{{count}} needs you" }) : undefined;
  };
  const repos = new Map<string, { label: string; entries: Entry[] }>();
  for (const e of onHost.filter((x) => x.repo))
    repos.set(e.repoId, {
      label: `${e.repo}${many && !hostId ? ` · ${e.computer.machine.name}` : ""}`,
      entries: [...(repos.get(e.repoId)?.entries ?? []), e],
    });
  // "" is any computer, or any repository.
  const pickers: Record<"computer" | "repo" | "group", { title: string; value: string; options: Choice<string>[]; choose: (v: string) => void }> = {
    computer: {
      title: t("Computer"),
      value: hostId ?? "",
      options: [
        { value: "", label: t("All computers"), right: needs(all) },
        ...computers.map((m) => ({
          value: m.machine.id,
          label: m.machine.name,
          right: needs(all.filter((e) => e.computer === m)),
        })),
      ],
      choose: (v) => {
        setHostId(v || undefined);
        if (v && !repoId?.startsWith(`${v}/`)) setRepoId(undefined);
      },
    },
    repo: {
      title: t("Repository"),
      value: repoId ?? "",
      options: [
        { value: "", label: t("All repositories"), right: needs(onHost) },
        ...[...repos].map(([id, r]) => ({ value: id, label: r.label, icon: FolderGit2, right: needs(r.entries) })),
      ],
      choose: (v) => setRepoId(v || undefined),
    },
    group: {
      title: t("Group"),
      value: groupBy,
      options: [
        { value: "day", label: t("By day"), description: t("Today, yesterday, this week, and older.") },
        { value: "repo", label: t("By repository"), description: t("Under each repository, newest first.") },
      ],
      choose: (v) => setGroupBy(v as GroupBy),
    },
  };
  // The one last open stays while its sheet slides down.
  const lastPicker = useRef<"computer" | "repo" | "group">("computer");
  if (picking) lastPicker.current = picking;
  const picker = pickers[lastPicker.current];
  const chip = (key: "computer" | "repo" | "group", active: boolean) => (
    <GlassChip
      label={pickers[key].options.find((o) => o.value === pickers[key].value)?.label ?? ""}
      accessibilityLabel={`${pickers[key].title}, ${pickers[key].options.find((o) => o.value === pickers[key].value)?.label ?? ""}`}
      active={active}
      onPress={() => setPicking(key)}
    />
  );

  const offline = computers.filter((m) => !m.shownConnected);
  const capped = computers.flatMap((m) => m.cap ?? []);
  const loading = computers.some((m) => m.shownConnected && m.view.loading);
  const toggle = (title: string) =>
    setFolded((f) => {
      const next = new Set(f);
      if (!next.delete(title)) next.add(title);
      return next;
    });
  // The mark starts a new thread where the last one started, as Claude's starts a new chat. A new
  // thread's page already open is gone back to as it was, with what's typed in it.
  const fresh = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (mainState()?.routes[0]?.name === "StartThread") close();
    else show({ name: "StartThread", params: getPrefs().lastStart });
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={[styles.top, { marginTop: insets.top }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("New thread where you last started one")}
          hitSlop={8}
          onPress={fresh}
          style={({ pressed }) => pressed && { opacity: 0.6 }}
        >
          <Wordmark size={21} />
        </Pressable>
        {!rail && (
          <View style={[styles.line, { gap: 10 }]}>
            <SidebarActions />
          </View>
        )}
      </View>
      {all.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={styles.chips}>
          {many && chip("computer", !!hostId)}
          {(repos.size > 0 || !!repoId) && chip("repo", !!repoId)}
          {chip("group", false)}
        </ScrollView>
      )}
      <SectionList
        // Open drawers shrink before this does, so a short window still shows a few rows.
        style={{ flex: 1, minHeight: "20%" }}
        contentInsetAdjustmentBehavior="never"
        sections={sections}
        keyExtractor={(r) =>
          `${r.entry.computer.machine.id}:${r.kind === "thread" ? r.entry.thread.id : r.entry.orchestrator.id}`
        }
        stickySectionHeadersEnabled={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              for (const m of computers) void window.parallax.retry(m.machine.id);
              setTimeout(() => setRefreshing(false), 800);
            }}
          />
        }
        ListHeaderComponent={
          offline.length > 0 || capped.length > 0 ? (
            <View style={styles.header}>
              {offline.length > 0 && (
                <View style={styles.line}>
                  <Icon icon={Lucide.WifiOff} size={13} color={c.faintForeground} />
                  <T faint numberOfLines={1} style={{ fontSize: 13, flexShrink: 1 }}>
                    {offline.every((m) => m.state.updating)
                      ? t("{{names}} updating…", { names: offline.map((m) => m.machine.name).join(", ") })
                      : offline.every((m) => m.state.status === "connecting")
                        ? t("{{names}} connecting…", { names: offline.map((m) => m.machine.name).join(", ") })
                        : t("{{names}} offline", { names: offline.map((m) => m.machine.name).join(", ") })}
                  </T>
                </View>
              )}
              {capped.map((cap) => (
                <View key={cap.title} accessibilityRole="alert">
                  <View style={styles.line}>
                    <Icon icon={Lucide.Gauge} size={13} color={cap.reached ? c.danger : c.warning} />
                    <T numberOfLines={1} style={{ fontSize: 13, flexShrink: 1 }}>
                      {cap.title}
                    </T>
                  </View>
                  <T faint style={styles.small}>
                    {cap.body}
                  </T>
                </View>
              ))}
            </View>
          ) : null
        }
        renderSectionHeader={({ section }) =>
          section.drawer ? (
            <View style={{ paddingTop: 10 }}>
              <DrawerHeader
                title={section.label}
                count={section.count}
                open={!folded.has(section.title)}
                onPress={() => toggle(section.title)}
              />
            </View>
          ) : groupBy === "repo" && section.title !== "Pinned" ? (
            <View style={[styles.line, styles.section]}>
              <RepoIcon repo={"repo" in section ? section.repo : undefined} shared={shared} size={16} />
              <T muted medium style={{ fontSize: 13 }}>
                {section.label}
              </T>
            </View>
          ) : (
            <T muted medium style={styles.section}>
              {section.label}
            </T>
          )
        }
        renderItem={({ item }) =>
          item.kind === "orchestrator" ? (
            <OrchestratorRow entry={item.entry} />
          ) : (
            <ThreadRow entry={item.entry} shared={shared} />
          )
        }
        ListEmptyComponent={
          // Every thread in a drawer below leaves the list empty, but not the sidebar.
          shown.length ? null : (
            <View style={styles.empty}>
              {computers.length === 0 ? (
                <>
                  <T muted style={{ textAlign: "center" }}>
                    {t("No computers yet. Add one that runs Parallax to see its threads here.")}
                  </T>
                  <Button
                    label={t("Add computer")}
                    icon={Lucide.Plus}
                    onPress={() => nav.navigate("Settings", { screen: "AddComputer", initial: false })}
                  />
                </>
              ) : loading || offline.length === computers.length ? (
                <ActivityIndicator color={c.accent} />
              ) : (
                <Empty icon={Lucide.MessagesSquare} title={t("No threads yet")} note={t("Start one with New thread.")} />
              )}
            </View>
          )
        }
        contentContainerStyle={{ paddingBottom: 16 }}
      />
      <View style={styles.drawers}>
        {(
          [
            [msg("Working"), working, false],
            [msg("Snoozed"), snoozedList, true],
            [msg("Archived"), archived, true],
          ] as const
        ).map(([title, entries, compact]) => (
          <Drawer
            key={title}
            title={t(title)}
            entries={entries}
            open={!folded.has(title)}
            onToggle={() => toggle(title)}
            shared={shared}
            compact={compact}
          />
        ))}
      </View>
      <Choices
        title={picker.title}
        open={!!picking}
        value={picker.value}
        options={picker.options}
        onChoose={picker.choose}
        onClose={() => setPicking(undefined)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  top: { height: 60, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingLeft: 14, paddingRight: 16 },
  // Room under the chips for their glass's shadow, which the scroll view would clip.
  chips: { gap: 8, paddingHorizontal: 16, paddingTop: 6, paddingBottom: 10 },
  header: { gap: 8, paddingHorizontal: 20, paddingBottom: 2 },
  section: { fontSize: 13, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 4 },
  drawers: { flexShrink: 1, paddingTop: 6 },
  drawer: { flexDirection: "row", alignItems: "center", gap: 8, height: DRAWER, marginHorizontal: 20 },
  stack: { marginHorizontal: 12, marginBottom: 10 },
  cut: { borderRadius: 15.5, borderCurve: "continuous", padding: 1.5 },
  card: { flexGrow: 1, borderRadius: 14, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  // Tall enough that its top corners stay behind the card in front.
  behind: { position: "absolute", height: 48 },
  pile: { position: "absolute", left: 0, right: 0, bottom: 0 },
  face: { paddingHorizontal: 13, paddingTop: 11, gap: 5 },
  foot: { paddingHorizontal: 13, paddingTop: 5, paddingBottom: 11 },
  agent: { marginHorizontal: 8 },
  agentLine: { paddingHorizontal: 13, paddingVertical: 10 },
  swipe: { marginVertical: 2, borderRadius: 12, borderCurve: "continuous", justifyContent: "center" },
  swipeButton: { width: SWIPE + 8, flex: 1, alignItems: "center", justifyContent: "center", gap: 3 },
  row: { marginHorizontal: 8, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 12, gap: 3 },
  compact: { paddingVertical: 11 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  small: { fontSize: 13, lineHeight: 18 },
  empty: { alignItems: "center", gap: 12, paddingTop: 80, paddingHorizontal: 32 },
});
