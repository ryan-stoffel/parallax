import { t } from "i18next";
import {
  ArrowUp,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  GitBranch,
  ListFilter,
  LoaderCircle,
  MessageCircleQuestion,
  MessagesSquare,
  Search,
  SearchX,
  ShieldQuestion,
  SquarePen,
  X,
} from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { msg } from "../i18n";
import type { AgentRun, InboxItem, Orchestrator, Question } from "../protocol/generated/protocol";
import { runAttention, type Attention } from "./attention";
import { WorkingMark } from "./AttentionMark";
import { questionOf, type InboxView } from "./Inbox";
import { dayLabel, locale } from "./locale";
import { dismiss, notify } from "./notifications";
import { OpenHint } from "./OpenHint";
import type { OrchestratorAgentsView } from "./OrchestratorAgents";
import { behaviorPrefs, clockOptions } from "./prefs";
import { instanceName } from "./providers";
import { age, useMinute } from "./Sidebar";
import { titleOf } from "./threads";
import { accountLabel, type Approval } from "./transcript";
import { IconButton, Menu, MenuOption } from "./ui";
import { Button } from "./ui/controls";
import { EmptyState, Spinner } from "./ui/marks";
import { uuidv7 } from "./uuidv7";

type Group = "waiting" | "working" | "ready" | "resolved";

/** The groups in the order the user acts on them, by the name each is listed and filtered under. */
const groups: { group: Group; label: string }[] = [
  { group: "waiting", label: msg("Needs you") },
  { group: "working", label: msg("Working") },
  { group: "ready", label: msg("To review") },
  { group: "resolved", label: msg("Earlier") },
];

interface Row {
  run: AgentRun;
  title: string;
  group: Group;
  attention: Attention;
  /** Its newest inbox item, unread or not. */
  latest?: InboxItem;
  unread: InboxItem[];
  question?: Question;
  approval?: Approval;
}

/**
 * An orchestrator's Threads tab, first in its side panel (0112): its children, from their runs, so
 * the list is never behind. They're grouped by what the user does about each: Needs you (a question
 * answered in place, a permission request, or an unread failure), Working, To review (the finishes
 * not opened yet), and Earlier, folded, the finishes already opened. Search and the filter over
 * them narrow the list and open every group, and the pencil starts a thread by hand. Opening a
 * finish marks what it reported read (0043).
 */
export function ThreadsPanel({
  orchestrator,
  agents,
  titles = {},
  inbox,
  answerable,
  loading,
  openId,
  disabledReason,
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
  /** The child whose chat is open. */
  openId?: string;
  /** Why starting a thread is off right now. */
  disabledReason?: string;
  onOpen: (runId: string) => void;
}) {
  const now = useMinute();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Group>();
  const [starting, setStarting] = useState(false);
  // Answers being typed, by question, so a search or a fold that hides one keeps its text.
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [folded, setFolded] = useState<ReadonlySet<Group>>(new Set(["resolved"]));
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const filterId = useId();
  const filterMenu = useRef<HTMLDivElement>(null);

  const rows = rowsOf(orchestrator, agents, inbox, answerable, titles);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? rows.filter((row) => matches(row, words)) : rows;
  const shown = filter ? found.filter((r) => r.group === filter) : found;
  const narrowed = words.length > 0 || !!filter;

  const open = (row: Row) => {
    onOpen(row.run.id);
    const read = row.unread.filter((i) => i.kind !== "needsYou").map((i) => i.id);
    if (read.length) void inbox.seen(read);
  };
  const answer = (row: Row) => (text: string) =>
    row.question
      ? inbox.answer(
          row.unread.find((i) => i.kind === "needsYou")!,
          row.question,
          text,
        )
      : Promise.resolve(undefined);
  const pick = (group?: Group) => {
    setFilter(group);
    filterMenu.current?.hidePopover();
  };
  const filterLabel = groups.find((g) => g.group === filter)?.label;

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border pr-2.5 pl-2">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-muted-foreground focus-within:text-foreground focus-within:outline-2 focus-within:outline-ring">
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
        <IconButton
          label={
            filterLabel
              ? t("Filter threads: {{group}}", { group: t(filterLabel) })
              : t("Filter threads")
          }
          popoverTarget={filterId}
          aria-haspopup="menu"
          className={filter ? "bg-selected [&_svg]:text-accent" : ""}
        >
          <ListFilter />
        </IconButton>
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
        <IconButton
          ref={start}
          label={t("Start a thread")}
          aria-pressed={starting}
          onClick={() => setStarting(!starting)}
        >
          <SquarePen />
        </IconButton>
      </div>
      {starting && (
        <StartThread
          start={agents.start}
          disabledReason={disabledReason}
          onClose={() => {
            setStarting(false);
            start.current?.focus();
          }}
        />
      )}
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-6">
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
                label={t(label)}
                count={inGroup.length}
                open={narrowed || !folded.has(group)}
                onToggle={() =>
                  setFolded((all) => {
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
                    current={row.run.id === openId}
                    onOpen={() => open(row)}
                    onAnswer={answer(row)}
                    drafts={drafts}
                    onDraft={(id, text) => setDrafts((all) => ({ ...all, [id]: text }))}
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
    ...(run.pullRequests ?? []).map((url) => `#${url.split("/").at(-1)}`),
  ]
    .join("\n")
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

/** The threads in one state, under the state's name, which folds them away. */
function ThreadGroup({
  label,
  count,
  open,
  onToggle,
  children,
}: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className="mt-2 first:mt-0">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex h-7 w-full items-center gap-1.5 rounded-lg px-2 text-meta font-medium text-muted-foreground hover:text-foreground"
        >
          <ChevronRight
            aria-hidden
            className={`size-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          />
          {label}
          <span className="font-normal text-faint-foreground tabular-nums">{count}</span>
        </button>
      </h3>
      {open && <ul className="flex flex-col">{children}</ul>}
    </section>
  );
}

/**
 * A box that starts a thread by hand, on the worker's default account, without telling the
 * orchestrator. Enter starts it, or the send shortcut Settings chose, and Escape folds it away.
 */
function StartThread({
  start,
  disabledReason,
  onClose,
}: {
  start: OrchestratorAgentsView["start"];
  disabledReason?: string;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  // Reused until a start succeeds, so a retry never starts two (0007).
  const [runId] = useState(uuidv7);
  const [busy, setBusy] = useState(false);
  const canStart = !disabledReason && !busy && text.trim() !== "";
  const submit = async () => {
    if (!canStart) return;
    setBusy(true);
    const failed = await start(runId, text);
    setBusy(false);
    if (failed)
      return notify({
        key: "start-subagent",
        tone: "error",
        title: t("Couldn't start the thread"),
        body: failed,
      });
    dismiss("start-subagent");
    onClose();
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="shrink-0 border-b border-border px-3 py-3"
    >
      <textarea
        autoFocus
        aria-label={t("New thread's task")}
        rows={3}
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            return onClose();
          }
          if (e.key !== "Enter" || e.shiftKey) return;
          if (behaviorPrefs.get().sendKey === "modEnter" && !(e.metaKey || e.ctrlKey)) return;
          e.preventDefault();
          void submit();
        }}
        placeholder={disabledReason ?? t("Describe the task")}
        className="block w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-body placeholder:text-faint-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
      />
      <div className="mt-2 flex justify-end gap-1.5">
        <Button size="sm" onClick={onClose}>
          {t("Cancel")}
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!canStart}>
          {busy && <Spinner size="sm" />}
          {t("Start")}
        </Button>
      </div>
    </form>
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
      const asking = unread.find((i) => i.kind === "needsYou");
      const question = asking && answerable ? questionOf(asking, inbox.questions) : undefined;
      const approval = agents.waiting[run.id]?.[0];
      const attention = runAttention(run, (asking ? 1 : 0) + (approval ? 1 : 0));
      const failedUnread = unread.some((i) => i.kind === "failed");
      const group: Group =
        attention === "needsYou" || (attention === "failed" && failedUnread)
          ? "waiting"
          : attention === "working"
            ? "working"
            : unread.length > 0
              ? "ready"
              : "resolved";
      return {
        run,
        title: titles[run.id] ?? titleOf(run),
        group,
        attention,
        latest: items.at(-1),
        unread,
        question,
        approval,
      };
    })
    .toSorted((a, b) => b.run.updatedAt.localeCompare(a.run.updatedAt));
}

/** How many children wait on the user, as the orchestrator tab's header and its badge count them. */
export const waitingCount = (
  orchestrator: Orchestrator,
  agents: OrchestratorAgentsView,
  inbox: InboxView,
) => rowsOf(orchestrator, agents, inbox, false, {}).filter((r) => r.group === "waiting").length;

/** What a child last reported, without its title, which plxd's text leads with. */
function subjectOf(row: Row): string | undefined {
  if (row.question && row.question.status !== "answered") return row.question.question;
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
  const text = row.latest?.text;
  if (!text) return undefined;
  return text.startsWith(`${row.title}: `) ? text.slice(row.title.length + 2) : text;
}

/**
 * A run's branch, its diff, and its pull requests' numbers, as its row's second line. Nothing for
 * a run with none of them.
 */
function facts(run: AgentRun): ReactNode {
  const { branch, diff, pullRequests = [] } = run;
  if (!branch && !diff && pullRequests.length === 0) return null;
  return (
    <span className="flex min-w-0 items-center gap-2">
      {branch && (
        <span className="flex min-w-0 items-center gap-1">
          <GitBranch aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{branch}</span>
        </span>
      )}
      {diff && (
        <span className="shrink-0 tabular-nums">
          <span className="text-diff-added">+{short(diff.insertions)}</span>{" "}
          <span className="text-diff-removed">−{short(diff.deletions)}</span>
        </span>
      )}
      {pullRequests.map((url) => (
        <span key={url} className="shrink-0 tabular-nums">
          #{url.split("/").at(-1)}
        </span>
      ))}
    </span>
  );
}

/**
 * A child's row: its state's icon, its title, and a line under it: what it asks, wants to run, or
 * failed on while it waits on the user, else its branch, diff, and pull requests. At its end, how
 * long ago, or for a finish when, gives way on hover to the arrow that says the row opens its chat.
 * A question takes its answer under it. A finish is bright until it's opened, and screen readers
 * hear the state after the title in place of the icon.
 */
function ThreadRow({
  row,
  now,
  current,
  onOpen,
  onAnswer,
  drafts,
  onDraft,
}: {
  row: Row;
  now: number;
  current: boolean;
  onOpen: () => void;
  onAnswer: (text: string) => Promise<string | undefined>;
  /** Answers being typed, by question. */
  drafts: Readonly<Record<string, string>>;
  onDraft: (questionId: string, text: string) => void;
}) {
  const { run, group } = row;
  const failed = row.attention === "failed";
  const asking = row.question && row.question.status !== "answered" ? row.question : undefined;
  const read = group === "resolved";
  const title = plainTitle(row.title);
  const [icon, state] =
    group === "working"
      ? [<WorkingMark />, t("Working")]
      : failed
        ? [<CircleAlert className={read ? "text-danger/50" : "text-danger"} />, t("Failed")]
        : group !== "waiting"
          ? [
              <CircleCheck className={read ? "text-faint-foreground/60" : "text-added"} />,
              t("Done"),
            ]
          : row.approval && !asking
            ? [<ShieldQuestion className="text-warning" />, t("Needs you")]
            : [<MessageCircleQuestion className="text-warning" />, t("Needs you")];
  const detail = group === "waiting" ? !asking && subjectOf(row) : facts(run);
  const by = run.orchestratorThread ? t("by orchestrator") : t("by you");
  const account = instanceName(run.accountId) ?? accountLabel(run.accountId);
  return (
    <li>
      <button
        type="button"
        data-thread
        aria-current={current ? "page" : undefined}
        title={`${title}\n${[state, by, account].join(" · ")}`}
        onClick={onOpen}
        className={`group flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-1.75 text-left hover:bg-hover ${current ? "bg-selected" : ""}`}
      >
        <span aria-hidden className="grid h-5 shrink-0 place-items-center [&_svg]:size-3.5">
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span
            data-title
            className={`block truncate text-body leading-5 font-medium ${read ? "text-muted-foreground" : "text-foreground"}`}
          >
            {title}
          </span>
          <span className="sr-only">{state}</span>
          {detail && (
            <span className="mt-px block truncate text-meta text-muted-foreground">{detail}</span>
          )}
        </span>
        <span className="relative shrink-0 text-meta leading-5 text-faint-foreground tabular-nums">
          <span className="transition-opacity group-hover:opacity-0 group-focus-visible:opacity-0 motion-reduce:transition-none">
            {group === "waiting"
              ? age(row.latest?.createdAt ?? run.updatedAt, now)
              : group === "working"
                ? age(run.updatedAt, now)
                : finished(run.updatedAt, now)}
          </span>
          <span className="absolute inset-0 flex items-center justify-end">
            <OpenHint />
          </span>
        </span>
      </button>
      {asking && (
        <QuestionBox
          key={asking.id}
          question={asking.question}
          assumption={asking.assumption || undefined}
          text={drafts[asking.id] ?? ""}
          onText={(text) => onDraft(asking.id, text)}
          onAnswer={onAnswer}
        />
      )}
    </li>
  );
}

/**
 * A child's question, answered in place: the question, a button that keeps what the child went
 * with, and a box for any other answer.
 */
function QuestionBox({
  question,
  assumption,
  text,
  onText,
  onAnswer,
}: {
  question: string;
  assumption?: string;
  text: string;
  onText: (text: string) => void;
  onAnswer: (text: string) => Promise<string | undefined>;
}) {
  const [busy, setBusy] = useState(false);
  const send = async (answer: string) => {
    if (!answer.trim() || busy) return;
    setBusy(true);
    const failed = await onAnswer(answer.trim());
    setBusy(false);
    if (failed) notify({ tone: "error", title: t("Couldn't send your answer"), body: failed });
    else onText("");
  };
  return (
    <div className="pr-2 pb-2 pl-7.5 @max-[17.5rem]:pl-2">
      <p className="pb-2 text-body leading-snug wrap-anywhere text-muted-foreground select-text">
        {question}
      </p>
      <div className="flex flex-col overflow-hidden rounded-md border border-border bg-surface">
        {assumption && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void send(assumption)}
            className="flex w-full items-baseline gap-3 border-b border-border px-3 py-2 text-left text-body hover:bg-hover disabled:opacity-50"
          >
            <span className="min-w-0 flex-1">{assumption}</span>
            <span className="shrink-0 text-meta text-muted-foreground">{t("Keep its pick")}</span>
          </button>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(text);
          }}
          className="flex items-center gap-2 rounded-md py-1 pr-1.5 pl-3 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:-outline-offset-2 has-[input:focus-visible]:outline-ring"
        >
          <input
            aria-label={t("Answer: {{question}}", { question })}
            placeholder={assumption ? t("Or answer something else") : t("Your answer")}
            value={text}
            disabled={busy}
            onChange={(e) => onText(e.target.value)}
            className="h-7 min-w-0 flex-1 bg-transparent text-body placeholder:text-faint-foreground focus-visible:outline-none disabled:opacity-50"
          />
          <button
            type="submit"
            aria-label={t("Send answer")}
            disabled={busy || !text.trim()}
            className="send-sky grid size-6 shrink-0 place-items-center rounded-full bg-send text-send-foreground disabled:bg-selected disabled:text-faint-foreground"
          >
            {busy ? (
              <LoaderCircle className="size-3 animate-spin" />
            ) : (
              <ArrowUp className="size-3.5" />
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
