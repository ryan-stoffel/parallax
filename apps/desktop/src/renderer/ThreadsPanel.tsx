import { t } from "i18next";
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  GitBranch,
  GitPullRequest,
  ListFilter,
  LoaderCircle,
  MessagesSquare,
  Search,
  SearchX,
  ShieldQuestion,
  X,
} from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { msg } from "../i18n";
import type { AgentRun, InboxItem, Orchestrator, Question } from "../protocol/generated/protocol";
import { answerDrafts } from "./drafts";
import { askedBy, waitsOnAnswer, type InboxView } from "./Inbox";
import { dayLabel, locale } from "./locale";
import { notify } from "./notifications";
import type { OrchestratorAgentsView } from "./OrchestratorAgents";
import { clockOptions } from "./prefs";
import { instanceName } from "./providers";
import { plainText } from "./PromptRail";
import { RunStateIcon, runState, runStateLabel, type RunState } from "./RunState";
import { age, useMinute } from "./Sidebar";
import { titleOf } from "./threads";
import { accountLabel, type Approval } from "./transcript";
import { IconButton, Menu, MenuOption } from "./ui";
import { Button } from "./ui/controls";
import { EmptyState, Spinner } from "./ui/marks";

type Group = "waiting" | "working" | "failed" | "ready" | "resolved";

/** The groups in the order the user acts on them, by the name each is listed and filtered under. */
const groups: { group: Group; label: string }[] = [
  { group: "waiting", label: msg("Needs you") },
  { group: "working", label: msg("Working") },
  { group: "failed", label: msg("Failed") },
  { group: "ready", label: msg("To review") },
  { group: "resolved", label: msg("Earlier") },
];

interface Row {
  run: AgentRun;
  title: string;
  group: Group;
  state: RunState;
  /** Its newest inbox item, unread or not. */
  latest?: InboxItem;
  unread: InboxItem[];
  /** What it waits on the user to answer. */
  asks?: { item: InboxItem; question: Question };
  approval?: Approval;
}

/**
 * An orchestrator's Threads tab, first in its side panel (0112): its children, from their runs, so
 * the list is never behind. They're grouped by what the user does about each: Needs you (a question
 * answered in place, or a permission request), Working, Failed and To review (the ends not opened
 * yet), and Earlier, folded, the ends already opened. Search and the filter over them narrow the
 * list, with every group open until one is folded there. A thread opens in place of the list, which stays as it was left behind
 * it, and opening an end marks what it reported read (0043).
 */
export function ThreadsPanel({
  orchestrator,
  agents,
  titles = {},
  inbox,
  answerable,
  loading,
  openId,
  reveal,
  onRevealed,
  onOpen,
}: {
  orchestrator: Orchestrator;
  agents: OrchestratorAgentsView;
  /** By run id: a child's thread title from plxd (0041), over its prompt's. */
  titles?: Readonly<Record<string, string>>;
  inbox: InboxView;
  answerable: boolean;
  /** Whether the host's threads are still loading, so an empty list isn't known to be one. */
  loading?: boolean;
  /** The child whose chat is open in place of the list. */
  openId?: string;
  /** Set when the chat's count of threads is clicked: shows those it counts, on the first. */
  reveal?: object;
  /** Clears `reveal` once it's done, so the list doesn't take focus the next time it shows. */
  onRevealed?: () => void;
  onOpen: (runId: string) => void;
}) {
  const now = useMinute();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Group>();
  const [folded, setFolded] = useState<ReadonlySet<Group>>(new Set(["resolved"]));
  // What's folded while search or the filter narrows the list, which then starts with none.
  const [foldedHere, setFoldedHere] = useState<ReadonlySet<Group>>(new Set());
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const filterId = useId();
  const filterMenu = useRef<HTMLDivElement>(null);

  const rows = rowsOf(orchestrator, agents, inbox, answerable, titles);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? rows.filter((row) => matches(row, words)) : rows;
  const shown = filter ? found.filter((r) => r.group === filter) : found;
  const narrowed = words.length > 0 || !!filter;
  if (!narrowed && foldedHere.size > 0) setFoldedHere(new Set());
  const [revealed, setRevealed] = useState(reveal);
  if (reveal !== revealed) {
    setRevealed(reveal);
    if (reveal) {
      setQuery("");
      setFilter(undefined);
      setFolded((all) => new Set([...all].filter((g) => g !== "waiting" && g !== "working")));
    }
  }

  const open = (row: Row) => {
    onOpen(row.run.id);
    const asks = row.approval ? 1 : 0;
    const read = row.unread
      .filter((i) => !waitsOnAnswer(i, inbox.questions, asks))
      .map((i) => i.id);
    if (read.length) void inbox.seen(read);
  };
  const pick = (group?: Group) => {
    setFilter(group);
    filterMenu.current?.hidePopover();
  };
  // Focus on a thread's row, or once it's in a folded group, on the group, unless something has it.
  const rowsNow = useRef(rows);
  useLayoutEffect(() => {
    rowsNow.current = rows;
  });
  const focusThread = (id: string) => {
    if ((document.activeElement ?? document.body) !== document.body) return;
    const group = rowsNow.current.find((row) => row.run.id === id)?.group;
    (
      list.current?.querySelector<HTMLElement>(`[data-thread="${id}"]`) ??
      list.current?.querySelector<HTMLElement>(`[data-group="${group}"]`) ??
      search.current
    )?.focus();
  };
  // Back from a thread, focus is on the row it was opened from, wherever that is by now.
  const opened = useRef(openId);
  useLayoutEffect(() => {
    const from = opened.current;
    opened.current = openId;
    if (from && !openId) focusThread(from);
    // Only as the thread closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);
  // On the first of the threads the chat's count is about.
  useLayoutEffect(() => {
    if (!reveal) return;
    list.current?.querySelector<HTMLElement>("[data-thread]")?.focus();
    onRevealed?.();
    // Only for a new click.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal]);
  const filterLabel = groups.find((g) => g.group === filter)?.label;

  return (
    <div hidden={!!openId} className="@container flex min-h-0 flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-184 shrink-0 items-center gap-2 px-4 pt-3 pb-1.5 @max-[21rem]:px-3">
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg bg-hover px-3 text-muted-foreground transition-colors focus-within:text-foreground focus-within:outline-2 focus-within:-outline-offset-1 focus-within:outline-ring hover:text-foreground">
          <Search aria-hidden className="size-4 shrink-0" />
          <input
            ref={search}
            type="text"
            role="searchbox"
            aria-label={t("Search threads")}
            placeholder={t("Search threads")}
            value={query}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape" && query) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                list.current?.querySelector<HTMLElement>("[data-thread]")?.focus();
              }
            }}
            className="min-w-0 flex-1 truncate bg-transparent text-body text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
          />
          {query && (
            <IconButton
              size="sm"
              label={t("Clear search")}
              onClick={() => {
                setQuery("");
                search.current?.focus();
              }}
              className="-mr-1"
            >
              <X />
            </IconButton>
          )}
        </label>
        <button
          type="button"
          aria-label={
            filterLabel
              ? t("Filter threads: {{group}}", { group: t(filterLabel) })
              : t("Filter threads")
          }
          title={t("Filter threads")}
          popoverTarget={filterId}
          aria-haspopup="menu"
          className={`flex h-9 max-w-36 shrink-0 items-center gap-1.5 rounded-lg px-2 text-body font-medium hover:text-foreground [&_svg]:size-4 [&_svg]:shrink-0 ${filter ? "bg-selected text-foreground" : "text-muted-foreground hover:bg-hover"}`}
        >
          {/* Narrow, there's room for the icon or the filter's name, and a filter that's on is named. */}
          <ListFilter aria-hidden className={filter ? "@max-[21rem]:hidden" : ""} />
          <span className={`min-w-0 truncate ${filter ? "" : "@max-[21rem]:sr-only"}`}>
            {filterLabel ? t(filterLabel) : t("All")}
          </span>
          <ChevronDown aria-hidden className="size-3.5!" />
        </button>
        <Menu
          ref={filterMenu}
          id={filterId}
          label={t("Filter threads")}
          align="end"
          className="w-50 p-1"
          focus='[aria-checked="true"]'
        >
          <MenuOption
            option={{ value: "", label: t("All threads"), hint: String(found.length) }}
            checked={!filter}
            onClick={() => pick()}
          />
          {groups.map(({ group, label }) => (
            <MenuOption
              key={group}
              option={{
                value: group,
                label: t(label),
                hint: String(found.filter((r) => r.group === group).length),
              }}
              checked={filter === group}
              onClick={() => pick(group)}
            />
          ))}
        </Menu>
      </div>
      <div
        ref={list}
        className="min-h-0 flex-1 scroll-pt-9 overflow-y-auto px-[max(0.625rem,calc((100%-46rem)/2+0.625rem))] pb-6 @max-[21rem]:px-1.5"
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-thread]")];
          const at = rows.indexOf(e.target as HTMLElement);
          if (at < 0) return;
          e.preventDefault();
          if (at === 0 && e.key === "ArrowUp") search.current?.focus();
          else rows[at + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
        }}
      >
        {rows.length === 0 ? (
          loading ? (
            <p className="flex items-center justify-center gap-2 pt-10 text-meta text-muted-foreground">
              <Spinner size="sm" />
              {t("Loading threads…")}
            </p>
          ) : (
            <EmptyState
              icon={<MessagesSquare aria-hidden />}
              title={t("No threads yet")}
              body={t("Ask for some work and it will show up here.")}
              className="h-full justify-center pb-20"
            />
          )
        ) : shown.length === 0 ? (
          <EmptyState
            icon={<SearchX aria-hidden />}
            title={t("No matching threads")}
            action={
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setQuery("");
                  setFilter(undefined);
                  search.current?.focus();
                }}
              >
                {filter ? t("Clear filters") : t("Clear search")}
              </Button>
            }
          />
        ) : (
          groups.map(({ group, label }) => {
            const inGroup = shown.filter((r) => r.group === group);
            if (inGroup.length === 0) return null;
            return (
              <ThreadGroup
                key={group}
                group={group}
                label={t(label)}
                count={inGroup.length}
                open={!(narrowed ? foldedHere : folded).has(group)}
                onToggle={() =>
                  (narrowed ? setFoldedHere : setFolded)((all) => {
                    const next = new Set(all);
                    if (!next.delete(group)) next.add(group);
                    return next;
                  })
                }
              >
                {inGroup.map((row) => (
                  <ThreadRow
                    key={row.run.id}
                    row={row}
                    now={now}
                    inbox={inbox}
                    onOpen={() => open(row)}
                    onAnswered={() => requestAnimationFrame(() => focusThread(row.run.id))}
                  />
                ))}
              </ThreadGroup>
            );
          })
        )}
      </div>
    </div>
  );
}

/** Whether every one of `words`, in lowercase, is in something `row` shows or was asked. */
function matches(row: Row, words: readonly string[]): boolean {
  const { run } = row;
  const text = [
    row.title,
    run.prompt,
    run.branch,
    subjectOf(row),
    instanceName(run.accountId) ?? accountLabel(run.accountId),
    ...(run.pullRequests ?? []).map((url) => `#${url.split("/").at(-1)}`),
  ]
    .join("\n")
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

/** The threads in one state, under the state's name, which folds them away. */
function ThreadGroup({
  group,
  label,
  count,
  open,
  onToggle,
  children,
}: {
  group: Group;
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className="mt-3 first:mt-0">
      <h3 className="sticky top-0 z-10 bg-pane">
        <button
          type="button"
          data-group={group}
          aria-expanded={open}
          onClick={onToggle}
          className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-body font-semibold text-foreground hover:bg-hover active:bg-selected"
        >
          <span className="grid w-4 shrink-0 place-items-center">
            <ChevronRight
              aria-hidden
              className={`size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
            />
          </span>
          {label}
          <span className="-ml-1 font-normal text-faint-foreground tabular-nums">{count}</span>
        </button>
      </h3>
      {open && <ul className="flex flex-col">{children}</ul>}
    </section>
  );
}

/** A finish's clock time today, else its day: "10:16 AM", "Yesterday", or "Oct 20". */
const finished = (at: string, now: number) => {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return Date.parse(at) >= today.getTime()
    ? new Date(at).toLocaleTimeString(locale(), clockOptions())
    : dayLabel(Date.parse(at), now, { month: "short", day: "numeric" });
};

/** 1234 as "1.2k", for a diff's counts in a row. */
const short = (n: number) => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`);

/**
 * A title without a Conventional Commit prefix, which plxd's thread titles often lead with:
 * "fix(GH-27): x" reads "x". Any other title is left as it is.
 */
export const plainTitle = (title: string) =>
  /^(?:feat|fix|chore|docs|test|refactor|perf|build|ci|style|revert)(?:\([^)]+\))?!?: +(\S.*)$/.exec(
    title,
  )?.[1] ?? title;

/**
 * Each child of `orchestrator` once, newest first, with its group: waiting on the user (a question,
 * an approval, or an unread failure), working, or finished: ready while its news is unread and
 * resolved once read.
 */
function rowsOf(
  orchestrator: Orchestrator,
  agents: OrchestratorAgentsView,
  inbox: InboxView,
  answerable: boolean,
  titles: Readonly<Record<string, string>>,
): Row[] {
  return agents.runs
    .filter((r) => r.id !== orchestrator.run && r.policy !== "noWrite")
    .map((run) => {
      const items = inbox.items.filter((i) => i.run === run.id);
      const unread = items.filter((i) => !i.seenAt);
      const asking = unread.some((i) => i.kind === "needsYou");
      const asks = answerable ? askedBy(run.id, inbox) : undefined;
      const approval = agents.waiting[run.id]?.[0];
      const failedUnread = unread.some((i) => i.kind === "failed");
      const state = runState(run, (asking ? 1 : 0) + (approval ? 1 : 0));
      const group: Group =
        state === "needsYou"
          ? "waiting"
          : state === "working"
            ? "working"
            : state === "failed" && failedUnread
              ? "failed"
              : unread.length > 0
                ? "ready"
                : "resolved";
      return {
        run,
        title: titles[run.id] ?? titleOf(run),
        group,
        state,
        latest: items.at(-1),
        unread,
        asks,
        approval,
      };
    })
    .toSorted((a, b) => b.run.updatedAt.localeCompare(a.run.updatedAt));
}

/** How many children wait on the user: the tab's badge, and what Needs you holds. */
export const waitingCount = (
  orchestrator: Orchestrator,
  agents: OrchestratorAgentsView,
  inbox: InboxView,
) => rowsOf(orchestrator, agents, inbox, false, {}).filter((r) => r.group === "waiting").length;

/** What a child last reported, without its title, which plxd's text leads with. */
function subjectOf(row: Row): string | undefined {
  if (row.asks) return row.asks.question.question;
  if (row.approval) {
    const input = row.approval.request.input;
    const command =
      input &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      typeof input["command"] === "string"
        ? input["command"]
        : undefined;
    const tool = row.approval.request.toolName;
    return command
      ? t("Wants to run {{tool}}: {{command}}", { tool, command })
      : t("Wants to run {{tool}}", { tool });
  }
  // Its state is named already, over its diff, so only why it failed adds to them.
  if (row.latest?.kind === "done") return undefined;
  if (row.latest?.kind === "failed" && row.run.error) return row.run.error;
  const text = row.latest?.text;
  if (!text) return undefined;
  return text.startsWith(`${row.title}: `) ? text.slice(row.title.length + 2) : text;
}

/**
 * What a run has to show, as its row's last line: its pull requests' numbers, or without one its
 * branch, then its diff and who ran it.
 */
function Facts({ run }: { run: AgentRun }) {
  const { branch, diff, pullRequests = [] } = run;
  const account = instanceName(run.accountId) ?? accountLabel(run.accountId);
  return (
    <span className="mt-1.25 flex min-w-0 items-center gap-2.5 text-meta text-faint-foreground">
      {pullRequests.length > 0 ? (
        <span className="flex shrink-0 items-center gap-1 tabular-nums">
          <GitPullRequest aria-hidden className="size-3.5" />
          {pullRequests.map((url) => `#${url.split("/").at(-1)}`).join(" ")}
        </span>
      ) : (
        branch && (
          <span className="flex min-w-0 items-center gap-1">
            <GitBranch aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{branch}</span>
          </span>
        )
      )}
      {diff && (
        <span className="shrink-0 tabular-nums">
          <span className="text-diff-added">+{short(diff.insertions)}</span>{" "}
          <span className="text-diff-removed">−{short(diff.deletions)}</span>
        </span>
      )}
      <span className="shrink-0 @max-[21rem]:hidden">{account}</span>
    </span>
  );
}

/**
 * A child's row: its state's icon, its title with how long ago at the end of its line, then what it
 * last said (what it asks or wants to run, or why it failed), and what it has to show for it. A
 * question takes its answer under it. One the user has opened since it ended is quieter, without
 * what it said, and screen readers hear the state after the title.
 */
function ThreadRow({
  row,
  now,
  inbox,
  onOpen,
  onAnswered,
}: {
  row: Row;
  now: number;
  inbox: InboxView;
  onOpen: () => void;
  /** Its question's box is gone, with the focus it had. */
  onAnswered: () => void;
}) {
  const { run, group, asks } = row;
  const read = group === "resolved";
  const title = plainTitle(row.title);
  const said = read || group === "working" ? undefined : subjectOf(row);
  return (
    <li>
      <button
        type="button"
        data-thread={run.id}
        title={title}
        data-tooltip="cut"
        onClick={onOpen}
        className="flex w-full min-w-0 items-start gap-2.5 rounded-md px-2.5 py-2.5 text-left hover:bg-hover active:bg-selected @max-[21rem]:px-2"
      >
        <span className="grid h-5.5 w-4 shrink-0 place-items-center [&_svg]:size-4">
          {row.approval && !asks ? (
            <ShieldQuestion aria-hidden className="text-warning" />
          ) : (
            <RunStateIcon state={row.state} read={read} />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-3">
            <span
              data-title
              className={`min-w-0 flex-1 text-reading ${group === "waiting" ? "line-clamp-2 leading-5.5 wrap-anywhere" : "truncate"} ${read ? "text-muted-foreground" : "font-medium text-foreground"}`}
            >
              {title}
            </span>
            <span className="sr-only">{runStateLabel(row.state)}</span>
            <span className="shrink-0 text-meta text-faint-foreground tabular-nums">
              {group === "waiting"
                ? age(row.latest?.createdAt ?? run.updatedAt, now)
                : group === "working"
                  ? age(run.updatedAt, now)
                  : finished(run.updatedAt, now)}
            </span>
          </span>
          {said && (
            <span
              className={`mt-0.75 text-body wrap-anywhere text-muted-foreground ${asks ? "" : "line-clamp-2"}`}
            >
              {plainText(said)}
            </span>
          )}
          <Facts run={run} />
        </span>
      </button>
      {asks && (
        <div className="pt-0.5 pr-2.5 pb-3 pl-9 @max-[21rem]:pl-8.5">
          <QuestionBox
            key={asks.question.id}
            question={asks.question}
            onAnswer={(text) => inbox.answer(asks.item, asks.question, text)}
            onAnswered={onAnswered}
          />
        </div>
      )}
    </li>
  );
}

/**
 * The question an open thread waits on the user to answer, pinned over its composer as its other
 * requests are, since the thread goes on meanwhile and its transcript scrolls away from it.
 */
export function ThreadQuestion({
  runId,
  inbox,
  onAnswered,
}: {
  runId: string;
  inbox: InboxView;
  onAnswered: () => void;
}) {
  const asks = askedBy(runId, inbox);
  if (!asks) return null;
  const { item, question } = asks;
  return (
    <section
      aria-label={t("Question")}
      className="composer-card mb-3 flex max-h-80 min-h-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-surface px-4 py-3"
    >
      <p className="flex items-start gap-2.5 text-body leading-5 wrap-anywhere">
        <span className="grid h-5 shrink-0 place-items-center [&_svg]:size-4">
          <RunStateIcon state="needsYou" />
        </span>
        {plainText(question.question)}
      </p>
      <QuestionBox
        key={question.id}
        question={question}
        onAnswer={(text) => inbox.answer(item, question, text)}
        onAnswered={onAnswered}
      />
    </section>
  );
}

/**
 * What answers a child's question in place: a button that keeps what the child went with, and a
 * box for any other answer, whose text stays until it's sent.
 */
function QuestionBox({
  question: { id, question, assumption },
  onAnswer,
  onAnswered,
}: {
  question: Question;
  onAnswer: (text: string) => Promise<string | undefined>;
  onAnswered: () => void;
}) {
  const text = answerDrafts.use(id);
  const [busy, setBusy] = useState(false);
  const send = async (answer: string) => {
    if (!answer.trim() || busy) return;
    setBusy(true);
    const failed = await onAnswer(answer.trim());
    setBusy(false);
    if (failed)
      return notify({ tone: "error", title: t("Couldn't send your answer"), body: failed });
    answerDrafts.set(id, "");
    onAnswered();
  };
  return (
    <div className="flex flex-col gap-2">
      {assumption && (
        <button
          type="button"
          disabled={busy}
          title={t("Use this answer")}
          onClick={() => void send(assumption)}
          className="flex max-w-full min-w-0 items-center gap-2 self-start rounded-md border border-border bg-surface px-2.5 py-1.5 text-left text-body font-medium hover:bg-hover disabled:opacity-50"
        >
          <Check aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 wrap-anywhere">{assumption}</span>
        </button>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
        className="flex h-9 items-center gap-2 rounded-md border border-border pr-1 pl-2.5 has-[input:focus-visible]:border-transparent has-[input:focus-visible]:outline-2 has-[input:focus-visible]:-outline-offset-1 has-[input:focus-visible]:outline-ring"
      >
        <input
          aria-label={t("Answer: {{question}}", { question })}
          placeholder={assumption ? t("Or answer something else") : t("Your answer")}
          value={text}
          disabled={busy}
          onChange={(e) => answerDrafts.set(id, e.target.value)}
          className="h-7 min-w-0 flex-1 bg-transparent text-body placeholder:text-faint-foreground focus-visible:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          aria-label={t("Send answer")}
          disabled={busy || !text.trim()}
          className="grid size-7 shrink-0 place-items-center rounded-md text-foreground enabled:hover:bg-hover disabled:text-faint-foreground"
        >
          {busy ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
        </button>
      </form>
    </div>
  );
}
