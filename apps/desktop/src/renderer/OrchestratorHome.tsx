import { t } from "i18next";
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  GitBranch,
  GitMerge,
  LoaderCircle,
  MessageCircleQuestion,
  ShieldQuestion,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import type { AgentRun, InboxItem, Orchestrator, Question } from "../protocol/generated/protocol";
import { runAttention, type Attention } from "./attention";
import { WorkingMark } from "./AttentionMark";
import {
  AllFiles,
  board,
  ContextBody,
  ContextReader,
  type OrchestratorContext,
} from "./ContextPanel";
import { questionOf, waitsToLand, type InboxView } from "./Inbox";
import { dayLabel, locale } from "./locale";
import { notify } from "./notifications";
import { OpenHint } from "./OpenHint";
import { clockOptions } from "./prefs";
import type { OrchestratorAgentsView } from "./OrchestratorAgents";
import { age, ProjectIcon, useMinute } from "./Sidebar";
import { titleOf } from "./threads";
import type { Approval } from "./transcript";

type Group = "waiting" | "working" | "ready" | "resolved";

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
  /** Whether it waits for the user's approval to land (0045). */
  landing: boolean;
}

/**
 * An orchestrator's home in the side panel: its name and what is open, then three cards that each
 * fold away. Threads lists its children from their runs, so it is never behind: Needs you (a
 * question answered in place, work landed or sent back in place, a permission request, or an unread
 * failure), Working, To review (the
 * finishes not opened yet), and Earlier, folded, the finishes already opened. Plan is the status
 * board the orchestrator writes, with when it last changed. Context is its context folder as a
 * tree. Opening a finish marks what it reported read (0043). `onSeeChanges` shows a child's changes,
 * for work that waits to land.
 */
export function OrchestratorHome({
  hostId,
  context,
  orchestrator,
  agents,
  titles = {},
  inbox,
  answerable,
  onOpen,
  onSeeChanges,
}: {
  hostId: string;
  /** The orchestrator's context files: its status board, and all of them under Context. */
  context: OrchestratorContext;
  orchestrator: Orchestrator;
  agents: OrchestratorAgentsView;
  titles?: Readonly<Record<string, string>>;
  inbox: InboxView;
  answerable: boolean;
  onOpen: (runId: string) => void;
  onSeeChanges: (runId: string) => void;
}) {
  const [openPath, setOpenPath] = useState<string>();
  const now = useMinute();
  const rows = rowsOf(orchestrator, agents, inbox, answerable, titles);
  const waiting = rows.filter((r) => r.group === "waiting");
  const working = rows.filter((r) => r.group === "working");
  const ready = rows.filter((r) => r.group === "ready");
  const earlier = rows.filter((r) => r.group === "resolved");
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

  const { files, error } = context;
  const opened = files.find((f) => f.path === openPath);
  const notes = files.find((f) => f.path === board);

  if (opened)
    return (
      <ContextReader
        hostId={hostId}
        orchestrator={orchestrator.id}
        files={files}
        file={opened}
        onOpen={setOpenPath}
        onBack={() => setOpenPath(undefined)}
      />
    );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
      <header className="px-2 pt-5 pb-1">
        <div className="flex items-center gap-2.5">
          <ProjectIcon icon={orchestrator.icon} className="size-5 shrink-0" />
          <h2 className="truncate text-heading leading-tight font-semibold tracking-tight">
            {orchestrator.name}
          </h2>
        </div>
        <p className="mt-1.5 text-body text-muted-foreground">{headline(rows)}</p>
      </header>
      <Card label={t("Threads")}>
        {rows.length === 0 && (
          <p className={empty}>{t("Threads the orchestrator starts show up here.")}</p>
        )}
        {waiting.length > 0 && (
          <ThreadGroup label={t("Needs you")}>
            {waiting.map((row) => (
              <WaitingRow
                key={row.run.id}
                row={row}
                now={now}
                onOpen={() => open(row)}
                onAnswer={answer(row)}
                onLand={(text) => inbox.land(row.run.id, text)}
                onSeeChanges={() => onSeeChanges(row.run.id)}
              />
            ))}
          </ThreadGroup>
        )}
        {working.length > 0 && (
          <ThreadGroup label={t("Working")}>
            {working.map((row) => (
              <li key={row.run.id} className={tile}>
                <ChildButton
                  icon={<WorkingMark />}
                  title={plainTitle(row.title)}
                  state={t("Working")}
                  detail={facts(row.run)}
                  end={age(row.run.updatedAt, now)}
                  onOpen={() => open(row)}
                />
              </li>
            ))}
          </ThreadGroup>
        )}
        {ready.length > 0 && (
          <ThreadGroup label={t("To review")}>
            {ready.map((row) => (
              <FinishedRow key={row.run.id} row={row} now={now} onOpen={() => open(row)} />
            ))}
          </ThreadGroup>
        )}
        {earlier.length > 0 && (
          <section aria-label={t("Earlier")} className="mt-4 first:mt-0">
            <details className="group/earlier">
              <summary
                className={`${tile} flex cursor-default list-none items-center gap-2 px-3 py-2 text-body hover:bg-selected [&::-webkit-details-marker]:hidden`}
              >
                <ChevronRight
                  aria-hidden
                  className="size-3.5 shrink-0 text-faint-foreground group-open/earlier:rotate-90"
                />
                <span className="flex-1">{t("Earlier")}</span>
                <span className="text-meta text-faint-foreground tabular-nums">
                  {earlier.length}
                </span>
              </summary>
              <ul className="mt-1 flex flex-col gap-1">
                {earlier.map((row) => (
                  <FinishedRow key={row.run.id} row={row} now={now} onOpen={() => open(row)} />
                ))}
              </ul>
            </details>
          </section>
        )}
      </Card>
      <Card
        label={t("Plan")}
        meta={notes && t("Updated {{time}}", { time: updated(notes.modifiedAt, now) })}
      >
        {notes ? (
          <ContextBody
            hostId={hostId}
            orchestrator={orchestrator.id}
            files={files}
            file={notes}
            onOpen={setOpenPath}
          />
        ) : (
          !error && (
            <p className={empty}>
              {t("The orchestrator writes its plan here once it starts on the work.")}
            </p>
          )
        )}
        {error && (
          <p role="alert" className="text-body text-danger">
            {t("Couldn't load the plan. {{error}}", { error })}
          </p>
        )}
      </Card>
      <Card label={t("Context")}>
        {files.length > 0 ? (
          <AllFiles files={files} onOpen={setOpenPath} />
        ) : (
          <p className={empty}>{t("Files the orchestrator saves show up here.")}</p>
        )}
      </Card>
    </div>
  );
}

// A row in a card: filled, as the card itself is only an outline.
const tile = "rounded-lg bg-hover";
// What a card says while it has nothing to show.
const empty = "text-body text-muted-foreground italic";

/**
 * One of the tab's cards: its name, a fact about it at the end, and a chevron that folds it away.
 */
function Card({ label, meta, children }: { label: string; meta?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={label} className="mt-3 rounded-prompt border border-border bg-surface">
      <details open className="group/card">
        <summary className="flex cursor-default list-none items-center gap-3 rounded-prompt py-3 pr-3 pl-4 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
          <h3 className="min-w-0 flex-1 text-body font-medium">{label}</h3>
          {meta && <span className="shrink-0 text-meta text-faint-foreground">{meta}</span>}
          <ChevronDown
            aria-hidden
            className="size-4 shrink-0 -rotate-90 group-open/card:rotate-0"
          />
        </summary>
        <div className="px-4 pb-4">{children}</div>
      </details>
    </section>
  );
}

/** The threads in one state, under the state's name. */
function ThreadGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="mt-4 first:mt-0">
      <h4 className="pb-1.5 text-body font-medium text-foreground">{label}</h4>
      <ul className="flex flex-col gap-1">{children}</ul>
    </section>
  );
}

/**
 * What is open, as one sentence under the orchestrator's name: the most pressing state and how many
 * threads are in it, then the other open states. With nothing open it says so.
 */
export function headline(rows: readonly Pick<Row, "group">[]): string {
  const n = (g: Group) => rows.filter((r) => r.group === g).length;
  // Each state's count, how it reads leading the sentence, and how it reads after the first.
  const states = [
    [
      n("waiting"),
      (count: number) =>
        t("{{count}} threads need you", { count, defaultValue_one: "{{count}} thread needs you" }),
      (count: number) => t("{{count}} need you", { count }),
    ],
    [
      n("working"),
      (count: number) =>
        t("{{count}} threads working", { count, defaultValue_one: "{{count}} thread working" }),
      (count: number) => t("{{count}} working", { count }),
    ],
    [
      n("ready"),
      (count: number) =>
        t("{{count}} threads to review", { count, defaultValue_one: "{{count}} thread to review" }),
      (count: number) => t("{{count}} to review", { count }),
    ],
  ] as const;
  const open = states.filter(([n]) => n > 0);
  if (open.length === 0) return rows.length > 0 ? t("Nothing open") : t("No threads yet");
  return open.map(([n, lead, rest], i) => (i === 0 ? lead(n) : rest(n))).join(", ");
}

/** "just now", "6m ago", or "2d ago": how long since `at`. */
const updated = (at: string, now: number) =>
  now - Date.parse(at) < 60_000 ? t("just now") : t("{{age}} ago", { age: age(at, now) });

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
 * an approval, work to land, or an unread failure), working, or finished: ready while its news is unread and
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
      const landing = waitsToLand(run.id, inbox.landings);
      const attention = runAttention(run, (asking || landing ? 1 : 0) + (approval ? 1 : 0));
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
        landing,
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
 * A child that waits on the user: what it asks, wants to run, or failed on, and how long ago. A
 * question takes its answer in place, and work that waits to land is landed or sent back in place.
 */
function WaitingRow({
  row,
  now,
  onOpen,
  onAnswer,
  onLand,
  onSeeChanges,
}: {
  row: Row;
  now: number;
  onOpen: () => void;
  onAnswer: (text: string) => Promise<string | undefined>;
  onLand: (text?: string) => Promise<string | undefined>;
  onSeeChanges: () => void;
}) {
  const failed = row.attention === "failed";
  const asking = row.question && row.question.status !== "answered";
  return (
    <li className={tile}>
      <ChildButton
        icon={
          failed ? (
            <CircleAlert className="text-danger" />
          ) : row.approval && !asking ? (
            <ShieldQuestion className="text-warning" />
          ) : row.landing && !asking ? (
            <GitMerge className="text-warning" />
          ) : (
            <MessageCircleQuestion className="text-warning" />
          )
        }
        title={plainTitle(row.title)}
        state={failed ? t("Failed") : t("Needs you")}
        detail={asking ? undefined : subjectOf(row)}
        end={age(row.latest?.createdAt ?? row.run.updatedAt, now)}
        onOpen={onOpen}
      />
      {asking && row.question && (
        <QuestionBox
          question={row.question.question}
          assumption={row.question.assumption || undefined}
          onAnswer={onAnswer}
        />
      )}
      {row.landing && !asking && (
        <LandingBox
          title={plainTitle(row.title)}
          diff={row.run.diff}
          onLand={onLand}
          onSeeChanges={onSeeChanges}
        />
      )}
    </li>
  );
}

/**
 * A finished child: its check or alert, its title, its branch and diff, and when it finished.
 * Bright while what it reported is unread; dim once read.
 */
function FinishedRow({ row, now, onOpen }: { row: Row; now: number; onOpen: () => void }) {
  const unread = row.group === "ready";
  const failed = row.attention === "failed";
  return (
    <li className={tile}>
      <ChildButton
        icon={
          failed ? (
            <CircleAlert className={unread ? "text-danger" : "text-danger/50"} />
          ) : (
            <CircleCheck className={unread ? "text-added" : "text-faint-foreground/60"} />
          )
        }
        title={plainTitle(row.title)}
        dim={!unread}
        state={failed ? t("Failed") : t("Done")}
        detail={facts(row.run)}
        end={finished(row.run.updatedAt, now)}
        onOpen={onOpen}
      />
    </li>
  );
}

/**
 * A child's row: its state's icon, its title, a line under it, and a time at its end, which gives
 * way on hover to the arrow that says the row opens its chat. Screen readers hear `state` after
 * the title in place of the icon.
 */
function ChildButton({
  icon,
  title,
  dim = false,
  state,
  detail,
  end,
  onOpen,
}: {
  icon: ReactNode;
  title: string;
  dim?: boolean;
  state: string;
  detail?: ReactNode;
  end: string;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex w-full min-w-0 items-start gap-2.5 rounded-lg px-3 py-2 text-left hover:bg-hover"
    >
      <span aria-hidden className="mt-0.5 shrink-0 [&_svg]:size-4">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span
          data-title
          className={`block truncate text-body leading-5 ${dim ? "text-muted-foreground" : "text-foreground"}`}
        >
          {title}
        </span>
        <span className="sr-only">{state}</span>
        {detail && (
          <span className="block truncate text-meta leading-5 text-muted-foreground">{detail}</span>
        )}
      </span>
      <span className="relative shrink-0 pt-0.5 text-meta text-faint-foreground tabular-nums">
        <span
          aria-hidden
          className="transition-opacity group-hover:opacity-0 group-focus-visible:opacity-0 motion-reduce:transition-none"
        >
          {end}
        </span>
        <span className="absolute inset-0 flex items-center justify-end">
          <OpenHint />
        </span>
      </span>
    </button>
  );
}

const landingButton =
  "flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1 text-body text-foreground enabled:hover:bg-hover disabled:opacity-50";

/**
 * Work that waits to land, answered in place: Land, See changes with the diff's size, and Send
 * back, which asks what to change.
 */
function LandingBox({
  title,
  diff,
  onLand,
  onSeeChanges,
}: {
  title: string;
  diff: AgentRun["diff"];
  onLand: (text?: string) => Promise<string | undefined>;
  onSeeChanges: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>();
  const land = async (text?: string) => {
    if (busy) return;
    setBusy(true);
    const failed = await onLand(text);
    setBusy(false);
    if (failed)
      notify({
        tone: "error",
        title:
          text === undefined
            ? t("Couldn't land {{title}}", { title })
            : t("Couldn't send {{title}} back", { title }),
        body: failed,
      });
    else setNote(undefined);
  };
  return (
    <div className="flex flex-col gap-2 pr-2 pb-2.5 pl-[38px]">
      <div role="group" aria-label={title} className="flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void land()}
          className="rounded-md bg-primary px-3 py-1 text-body font-medium text-primary-foreground enabled:hover:opacity-90 disabled:opacity-50"
        >
          {t("Land")}
        </button>
        <button type="button" onClick={onSeeChanges} className={landingButton}>
          {t("See changes")}
          {diff && (
            <span className="text-meta tabular-nums">
              <span className="text-diff-added">+{short(diff.insertions)}</span>{" "}
              <span className="text-diff-removed">−{short(diff.deletions)}</span>
            </span>
          )}
        </button>
        <button
          type="button"
          disabled={busy}
          aria-expanded={note !== undefined}
          onClick={() => setNote(note === undefined ? "" : undefined)}
          className={landingButton}
        >
          {t("Send back")}
        </button>
      </div>
      {note !== undefined && (
        <div className="rounded-md border border-border bg-surface">
          <LineForm
            label={t("What should change")}
            placeholder={t("What should it change?")}
            send={t("Send")}
            text={note}
            busy={busy}
            autoFocus
            onChange={setNote}
            onSend={() => void land(note.trim())}
            onCancel={() => setNote(undefined)}
          />
        </div>
      )}
    </div>
  );
}

/** One line to type and send. */
function LineForm({
  label,
  placeholder,
  send,
  text,
  busy,
  autoFocus,
  onChange,
  onSend,
  onCancel,
}: {
  label: string;
  placeholder: string;
  /** What its button is called. */
  send: string;
  text: string;
  busy: boolean;
  autoFocus?: boolean;
  onChange: (text: string) => void;
  onSend: () => void;
  /** Escape in it. */
  onCancel?: () => void;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSend();
      }}
      className="flex items-center gap-2 py-1 pr-1.5 pl-3"
    >
      <input
        aria-label={label}
        placeholder={placeholder}
        value={text}
        disabled={busy}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // Escape also cancels an input method's composition, which must not close it.
          if (e.key !== "Escape" || e.nativeEvent.isComposing || !onCancel) return;
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }}
        className="h-7 min-w-0 flex-1 bg-transparent text-body placeholder:text-faint-foreground focus-visible:outline-none disabled:opacity-50"
      />
      <button
        type="submit"
        aria-label={send}
        disabled={busy || !text.trim()}
        className="send-sky grid size-6 shrink-0 place-items-center rounded-full bg-send text-send-foreground disabled:bg-selected disabled:text-faint-foreground"
      >
        {busy ? <LoaderCircle className="size-3 animate-spin" /> : <ArrowUp className="size-3.5" />}
      </button>
    </form>
  );
}

/**
 * A child's question, answered in place: the question, a button that keeps what the child went
 * with, and a box for any other answer.
 */
function QuestionBox({
  question,
  assumption,
  onAnswer,
}: {
  question: string;
  assumption?: string;
  onAnswer: (text: string) => Promise<string | undefined>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (answer: string) => {
    if (!answer.trim() || busy) return;
    setBusy(true);
    const failed = await onAnswer(answer.trim());
    setBusy(false);
    if (failed) notify({ tone: "error", title: t("Couldn't send your answer"), body: failed });
    else setText("");
  };
  return (
    <div className="px-2 pb-2">
      <p className="pr-1 pb-2.5 pl-[30px] text-body leading-snug text-muted-foreground">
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
        <LineForm
          label={t("Answer: {{question}}", { question })}
          placeholder={assumption ? t("Or answer something else") : t("Your answer")}
          send={t("Send answer")}
          text={text}
          busy={busy}
          onChange={setText}
          onSend={() => void send(text)}
        />
      </div>
    </div>
  );
}
