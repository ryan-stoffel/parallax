// The agent's permission requests (PLX-196, decision 0031): the card pinned over the composer while
// one waits, and the line it leaves in the transcript once it's answered. The pinned card queues
// the run's own requests and, in an orchestrator, those of its other runs. Tool input is untrusted:
// it renders only as text, and a plan only through the transcript's safe Markdown. Pure helpers
// first, then the components.
import { t } from "i18next";
import { TraceDescription, TraceIcon, TraceLine, TraceTitle } from "./Trace";
import {
  ChevronDown,
  ChevronUp,
  ListRestart,
  MessageCircleQuestion,
  MousePointerClick,
  ShieldCheck,
  ShieldQuestion,
  ShieldX,
  TimerOff,
  Undo2,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import {
  Fragment,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
  type SVGProps,
} from "react";
import { Trans } from "react-i18next";

import type { JsonValue } from "../protocol/generated/protocol";
import { describeError } from "./errors";
import { dismiss as dismissNotice, notify } from "./notifications";
import { ProposedPlan } from "./Plan";
import { questionsOf, type Filled } from "./questions";
import {
  field,
  isObject,
  type Approval,
  type ApprovalRequest,
  type ApprovalResolution,
  type Item,
} from "./transcript";
import { clockOptions } from "./prefs";
import { diffLines } from "./diffLines";
import { locale } from "./locale";
import { msg } from "../i18n";

/** How the transcript names a tool (AgentChat's `describeTool`): its kind's icon, label, and target. */
export interface ToolLook {
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
  label: string;
  detail?: string;
}

/** A request waiting in the queue: the run that asks, and for another run's, whose it is. */
export interface Asked {
  runId: string;
  approval: Approval;
  /** Another run's request: its name, such as "Subagent: Write the changelog", and its chat. */
  from?: { label: string; open?: () => void };
}

/** The user's answer: allow, allow with the request's rules for the rest of the session, or deny. */
export type Choice = "allow" | "always" | "deny";

/** Where this window's answer to a request is. */
export type AnswerState =
  | { state: "answering"; choice: Choice }
  | { state: "failed"; choice: Choice; error: string }
  /** `agent/approve` found no such request: it ended meanwhile. */
  | { state: "gone" }
  | { state: "answered"; resolved: ApprovalResolution };

/** Whether a request is Claude Code's plan, which `ExitPlanMode` hands over for approval. */
const isPlan = (request: ApprovalRequest) => request.toolName === "ExitPlanMode";

/** A computer use request (PLX-897): may the thread use an app on the user's Mac? */
const isComputer = (request: Pick<ApprovalRequest, "toolName">) =>
  request.toolName === "computer_use";

/**
 * The transcript's items with this window's answers in: a request answered here reads as resolved
 * before its `approvalResolved` arrives, which then takes over.
 */
export function withAnswers(items: Item[], answers: ReadonlyMap<string, AnswerState>): Item[] {
  if (answers.size === 0) return items;
  return items.map((item) => {
    if (item.kind !== "approval" || item.resolved) return item;
    const answer = answers.get(item.request.approvalId);
    return answer?.state === "answered" ? { ...item, resolved: answer.resolved } : item;
  });
}

/** The requests to show, oldest first, less any this window has answered. */
export function queueOf(
  asked: readonly Asked[],
  answers: ReadonlyMap<string, AnswerState>,
): Asked[] {
  return asked
    .filter((a) => answers.get(a.approval.request.approvalId)?.state !== "answered")
    .toSorted((a, b) => (a.approval.at ?? "").localeCompare(b.approval.at ?? ""));
}

/** Sets one request's answer state, for `setState`. */
const put = (approvalId: string, state: AnswerState) => (prev: ReadonlyMap<string, AnswerState>) =>
  new Map(prev).set(approvalId, state);

/**
 * This window's answers to permission requests, by approval id, and `answer`, which sends one with
 * `agent/approve`. A denial carries the user's note, if any. Only answers to an agent's questions
 * edit a request's input, so an `ExitPlanMode` answer never changes its `planFilePath` (0031). One
 * that fails says why in a notification. `dismiss` puts away a request that's gone.
 */
export function useAnswers(hostId: string) {
  const [answers, setAnswers] = useState<ReadonlyMap<string, AnswerState>>(new Map());
  async function answer(asked: Asked, choice: Choice, message?: string, filled?: Filled) {
    const { approvalId } = asked.approval.request;
    setAnswers(put(approvalId, { state: "answering", choice }));
    const decision =
      choice === "deny"
        ? { decision: "deny" as const, ...(message && { message }) }
        : { decision: "allow" as const, ...(choice === "always" && { always: true }), ...filled };
    const reply = await window.parallax.request(hostId, "agent/approve", {
      runId: asked.runId,
      approvalId,
      ...decision,
    });
    let next: AnswerState;
    // An answer that takes closes the last one's failure.
    if ("result" in reply) {
      next = { state: "answered", resolved: { ...reply.result, at: new Date().toISOString() } };
      dismissNotice(`approval/${approvalId}`);
    } else if (reply.error.data?.kind === "approvalNotFound") next = { state: "gone" };
    else {
      next = { state: "failed", choice, error: describeError(reply.error) };
      notify({
        key: `approval/${approvalId}`,
        tone: "error",
        title: t("Your answer didn't reach the agent"),
        body: next.error,
      });
    }
    setAnswers(put(approvalId, next));
  }
  function dismiss(asked: Asked) {
    const resolved = {
      decision: "withdrawn",
      by: "agent",
      gone: true,
      at: new Date().toISOString(),
    } as const;
    setAnswers(put(asked.approval.request.approvalId, { state: "answered", resolved }));
  }
  return { answers, answer, dismiss };
}

/** A time on the clock, with the date unless it's today: "2:31 PM", "Sep 30, 2:31 PM". */
export function clock(iso: string, now = Date.now()): string {
  const when = new Date(iso);
  const time = when.toLocaleString(locale(), clockOptions());
  if (when.toDateString() === new Date(now).toDateString()) return time;
  return `${when.toLocaleString(locale(), { month: "short", day: "numeric" })}, ${time}`;
}

/** How a request came out, for its line in the transcript: words, an icon, and its color. */
interface Outcome {
  verb: string;
  /** Who decided and when, in a sentence, for the line's details. */
  who: string;
  Icon: LucideIcon;
  color: string;
}

/** Who denied a request and when, in a sentence; anyone else reads as "Denied". */
function deniedWho(by: string, time?: string): string {
  if (by === "user") return time ? t("Denied by you at {{time}}.", { time }) : t("Denied by you.");
  if (by === "cancel")
    return time
      ? t("Denied when the run was stopped at {{time}}.", { time })
      : t("Denied when the run was stopped.");
  if (by === "stop")
    return time
      ? t("Denied when plxd stopped at {{time}}.", { time })
      : t("Denied when plxd stopped.");
  return time ? t("Denied at {{time}}.", { time }) : t("Denied.");
}

/** A request's outcome, by its resolution. A decision newer than this app reads as ended. */
export function outcomeOf({ request, resolved }: Approval, now = Date.now()): Outcome {
  const plan = isPlan(request);
  const time = resolved?.at ? clock(resolved.at, now) : undefined;
  if (questionsOf(request).length > 0) return questionOutcome(resolved, time);
  if (!resolved)
    return {
      verb: plan ? t("Plan waiting for approval") : t("Waiting for approval"),
      who: t("Nobody has answered yet."),
      Icon: ShieldQuestion,
      color: "text-foreground",
    };
  const quiet = { Icon: Undo2, color: "text-faint-foreground" };
  if (resolved.gone)
    return {
      ...quiet,
      verb: plan ? t("Plan no longer waiting") : t("No longer waiting"),
      who: t("It ended before your answer reached it."),
    };
  const { decision, by, always } = resolved;
  const computer = isComputer(request);
  if (decision === "allowed")
    return {
      verb: plan
        ? t("Approved the plan")
        : always
          ? t("Always allowed")
          : computer
            ? t("Allowed")
            : t("Approved"),
      who: computer
        ? always
          ? time
            ? t("Allowed by you at {{time}}, for every thread until you remove it in Settings.", {
                time,
              })
            : t("Allowed by you, for every thread until you remove it in Settings.")
          : time
            ? t("Allowed by you at {{time}}, for this thread.", { time })
            : t("Allowed by you, for this thread.")
        : always
          ? time
            ? t("Approved by you at {{time}}, with its rules for the rest of the session.", {
                time,
              })
            : t("Approved by you, with its rules for the rest of the session.")
          : time
            ? t("Approved by you at {{time}}.", { time })
            : t("Approved by you."),
      Icon: ShieldCheck,
      color: "text-muted-foreground",
    };
  if (decision === "denied") {
    const stopped = by === "cancel" || by === "stop";
    const who = deniedWho(by, time);
    if (plan && by === "user")
      return { verb: t("Kept planning"), who, Icon: ListRestart, color: "text-muted-foreground" };
    return {
      verb: plan ? t("Plan not approved") : t("Denied"),
      who,
      Icon: ShieldX,
      color: stopped ? "text-muted-foreground" : "text-danger",
    };
  }
  if (decision === "expired")
    return {
      verb: plan ? t("Plan timed out") : t("Timed out"),
      who: time
        ? t("Nobody answered in time, so plxd denied it at {{time}}.", { time })
        : t("Nobody answered in time, so plxd denied it."),
      Icon: TimerOff,
      color: "text-faint-foreground",
    };
  if (decision === "withdrawn")
    return {
      ...quiet,
      verb: plan ? t("Plan withdrawn") : t("Withdrawn"),
      who:
        by === "stop"
          ? time
            ? t("The run ended before anyone answered at {{time}}.", { time })
            : t("The run ended before anyone answered.")
          : time
            ? t("The agent stopped waiting for an answer at {{time}}.", { time })
            : t("The agent stopped waiting for an answer."),
    };
  return {
    ...quiet,
    verb: plan ? t("Plan ended") : t("Ended"),
    who: time ? t("It ended at {{time}}.", { time }) : t("It ended."),
  };
}

/** How an agent's question came out (PLX-245). `time` says when, on the clock. */
function questionOutcome(resolved: ApprovalResolution | undefined, time?: string): Outcome {
  const Icon = MessageCircleQuestion;
  const quiet = { Icon, color: "text-faint-foreground" };
  if (!resolved)
    return {
      verb: t("Waiting for your answer"),
      who: t("Nobody has answered yet."),
      Icon,
      color: "text-foreground",
    };
  const { decision, by, gone } = resolved;
  if (gone)
    return {
      ...quiet,
      verb: t("Question no longer waiting"),
      who: t("It ended before your answer reached it."),
    };
  if (decision === "allowed")
    return {
      verb: t("Answered"),
      who: time ? t("Answered by you at {{time}}.", { time }) : t("Answered by you."),
      Icon,
      color: "text-muted-foreground",
    };
  if (decision === "denied" && by === "user")
    return {
      ...quiet,
      verb: t("Skipped"),
      who: time ? t("Skipped by you at {{time}}.", { time }) : t("Skipped by you."),
    };
  return {
    ...quiet,
    verb: t("Question ended"),
    who: time
      ? t("It ended before anyone answered at {{time}}.", { time })
      : t("It ended before anyone answered."),
  };
}

// The input field a card's header shows beside the tool's name, by the names common tools use:
// what it acts on, or what it's for. The command, URL, or query itself is in the preview. A path
// is cut from its start, so the file's name stays.
const pathTools = ["Edit", "MultiEdit", "Write", "Read", "NotebookEdit", "NotebookRead", "LS"];
function headerDetail(request: ApprovalRequest, tool: ToolLook) {
  const { toolName, input } = request;
  if (toolName === "Bash" || toolName === "Task" || toolName === "Agent")
    return { text: field(input, "description"), path: false };
  if (pathTools.includes(toolName))
    return {
      text: field(input, "file_path") ?? field(input, "notebook_path") ?? field(input, "path"),
      path: true,
    };
  if (toolName === "Grep" || toolName === "Glob") return { text: field(input, "path"), path: true };
  // An MCP server's tool or a skill, which the transcript names by what it is.
  if (tool.label !== toolName) return { text: tool.detail, path: false };
  return undefined;
}

// What a preview shows before Show all: lines, and characters in all.
const previewLines = 8;
const previewChars = 900;

/** `text` cut to the preview's lines and characters, and how many lines it had. */
function cut(text: string, all: boolean) {
  const lines = text.split("\n");
  if (all) return { shown: text, lines: lines.length, cut: false };
  let shown = lines.slice(0, previewLines).join("\n");
  if (shown.length > previewChars) shown = `${shown.slice(0, previewChars)}…`;
  return { shown, lines: lines.length, cut: shown !== text };
}

// A box of monospace text, as code, and a diff's, whose rows reach its edges.
const codeBox =
  "overflow-x-auto rounded-xl border border-border bg-code px-3 py-2 font-mono text-meta leading-relaxed";
const diffBox =
  "code-scroll overflow-x-auto rounded-xl border border-border bg-code py-1.5 font-mono text-meta leading-relaxed";

/** Show all, or Show less, for a preview cut short. */
function ShowAll({ all, onToggle, lines }: { all: boolean; onToggle: () => void; lines?: number }) {
  return (
    <button
      type="button"
      aria-expanded={all}
      onClick={onToggle}
      className="mt-1 flex items-center gap-1 text-meta text-muted-foreground hover:text-foreground"
    >
      {all ? (
        <ChevronUp aria-hidden className="size-3.5" />
      ) : (
        <ChevronDown aria-hidden className="size-3.5" />
      )}
      {all
        ? t("Show less")
        : lines && lines > previewLines
          ? t("Show all {{count}} lines", { count: lines })
          : t("Show all")}
    </button>
  );
}

/** Text cut short with Show all: monospace, as a command or a URL, or `prose`, as a subagent's task. */
function Cut({ text, prose = false }: { text: string; prose?: boolean }) {
  const [all, setAll] = useState(false);
  const shown = cut(text, all);
  const Tag = prose ? "p" : "pre";
  return (
    <div>
      <Tag
        className={
          prose
            ? "text-body leading-relaxed whitespace-pre-wrap text-muted-foreground"
            : `${codeBox} whitespace-pre-wrap break-words`
        }
      >
        {shown.shown}
      </Tag>
      {(shown.cut || all) && (
        <ShowAll all={all} lines={shown.lines} onToggle={() => setAll(!all)} />
      )}
    </div>
  );
}

/**
 * How a diff line looks, by its op: a changed line tinted, with a bar on its left edge, and its
 * sign in its color. The PR Code tab and Markdown's diff blocks share it.
 */
export const diffLook = {
  "+": { row: "diff-row-added", sign: "font-semibold text-diff-added" },
  "-": { row: "diff-row-removed", sign: "font-semibold text-diff-removed" },
  " ": { row: "", sign: "text-faint-foreground" },
};

/** A band across a diff: a run of unchanged lines left out, or a hunk's `@@` header. */
export const diffBand = "bg-hover px-3 py-0.5 text-meta text-faint-foreground";

/** One line of a diff, its sign before it. */
export function DiffRow({ op, text }: { op: " " | "+" | "-"; text: string }) {
  return (
    <div className={`flex px-3 ${diffLook[op].row}`}>
      <span aria-hidden className={`w-5 shrink-0 select-none ${diffLook[op].sign}`}>
        {op === "-" ? "−" : op}
      </span>
      {op !== " " && <span className="sr-only">{op === "+" ? t("Added:") : t("Removed:")} </span>}
      <span className="code-lines min-w-0 break-words whitespace-pre-wrap">{text || " "}</span>
    </div>
  );
}

/** A diff from `before` to `after`, a line each, cut short with Show all. */
function Diff({ before, after }: { before: string; after: string }) {
  const [all, setAll] = useState(false);
  const lines = diffLines(before, after);
  const shown = all ? lines : lines.slice(0, previewLines + 2);
  const added = lines.filter((l) => l.op === "+").length;
  const removed = lines.filter((l) => l.op === "-").length;
  return (
    <div>
      <div
        role="group"
        aria-label={t("Diff: {{count}} lines added, {{removed}} removed", {
          count: added,
          removed,
          defaultValue_one: "Diff: {{count}} line added, {{removed}} removed",
        })}
        className={diffBox}
      >
        {shown.map((line, i) =>
          line.op === "gap" ? (
            <div key={i} className={diffBand}>
              ⋯{" "}
              {t("{{count}} unchanged lines", {
                count: line.count,
                defaultValue_one: "{{count}} unchanged line",
              })}
            </div>
          ) : (
            <DiffRow key={i} op={line.op} text={line.text} />
          ),
        )}
      </div>
      {(lines.length > shown.length || all) && (
        <ShowAll all={all} lines={lines.length} onToggle={() => setAll(!all)} />
      )}
    </div>
  );
}

// Arguments shown before Show all, and each one's lines.
const previewFields = 6;

/**
 * An MCP call's or any other tool's arguments, a name and value each: text as it reads, anything
 * else as JSON. Cut to a few lines each, with Show all, unless `whole`.
 */
function Fields({ input, whole = false }: { input: Record<string, JsonValue>; whole?: boolean }) {
  const [all, setAll] = useState(whole);
  const list = useRef<HTMLDListElement>(null);
  const entries = Object.entries(input);
  const shown = all ? entries : entries.slice(0, previewFields);
  // Whether a value is cut to its three lines, measured; by its length where nothing lays out.
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const el = list.current!;
    const measure = () =>
      setClamped(
        [...el.querySelectorAll("dd")].some((dd) => dd.scrollHeight > dd.clientHeight + 1),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [all]);
  const long = entries.some(([, v]) => {
    const text = valueText(v, false);
    return text.length > 300 || text.split("\n").length > 3;
  });
  return (
    <div>
      <dl
        ref={list}
        className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-body leading-relaxed"
      >
        {shown.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-faint-foreground">{name}</dt>
            <dd
              className={`break-words whitespace-pre-wrap ${typeof value === "string" ? "" : "font-mono text-meta"} ${all ? "" : "line-clamp-3"}`}
            >
              {valueText(value, all)}
            </dd>
          </div>
        ))}
      </dl>
      {(entries.length > shown.length || long || clamped || all) && (
        <ShowAll all={all} onToggle={() => setAll(!all)} />
      )}
    </div>
  );
}

/** A value as text: a string as it is, anything else as JSON, laid out once shown whole. */
const valueText = (value: JsonValue, whole = true) =>
  typeof value === "string" ? value : JSON.stringify(value, null, whole ? 2 : undefined);

/**
 * What a request will do, by the names common tools use: the command, the edit as a diff, the
 * URL, a subagent's task, or the arguments. Nothing for a tool whose header says it all.
 */
export function RequestPreview({
  request,
}: {
  request: Pick<ApprovalRequest, "toolName" | "input" | "interactive">;
}) {
  const { toolName, input } = request;
  if (isObject(input) && input["truncated"] === true) {
    const bytes = typeof input["bytes"] === "number" ? input["bytes"] : 0;
    return (
      <p className="text-body text-muted-foreground">
        {t("Its input is too large to show ({{size}} KB). Approving runs it as asked.", {
          size: Math.ceil(bytes / 1024),
        })}
      </p>
    );
  }
  const text = (name: string) => field(input, name);
  switch (toolName) {
    case "Bash":
      return text("command") !== undefined ? <Cut text={text("command")!} /> : null;
    case "Edit":
      return (
        <div className="space-y-1.5">
          <Diff before={text("old_string") ?? ""} after={text("new_string") ?? ""} />
          {isObject(input) && input["replace_all"] === true && (
            <p className="text-meta text-muted-foreground">
              {t("Replaces every match in the file.")}
            </p>
          )}
        </div>
      );
    case "MultiEdit": {
      const edits = isObject(input) && Array.isArray(input["edits"]) ? input["edits"] : [];
      return (
        <div className="space-y-1.5">
          {edits.map((edit, i) => (
            <Diff
              key={i}
              before={field(edit, "old_string") ?? ""}
              after={field(edit, "new_string") ?? ""}
            />
          ))}
        </div>
      );
    }
    case "Write":
      // Its content as added lines, though it may replace a file that's there.
      return (
        <div className="space-y-1.5">
          <Diff before="" after={text("content") ?? ""} />
          <p className="text-meta text-muted-foreground">{t("Writes the whole file.")}</p>
        </div>
      );
    case "NotebookEdit":
      return text("edit_mode") === "delete" ? (
        <p className="text-body text-muted-foreground">{t("Deletes a cell.")}</p>
      ) : (
        <Diff before="" after={text("new_source") ?? ""} />
      );
    case "WebFetch":
      return (
        <div className="space-y-1.5">
          {text("url") !== undefined && <Cut text={text("url")!} />}
          {text("prompt") && <Cut prose text={text("prompt")!} />}
        </div>
      );
    case "WebSearch":
      return text("query") !== undefined ? <Cut text={text("query")!} /> : null;
    case "Grep":
    case "Glob":
      return text("pattern") !== undefined ? <Cut text={text("pattern")!} /> : null;
    case "Read":
    case "NotebookRead":
    case "LS":
      return null;
    case "Task":
    case "Agent":
      return text("prompt") ? <Cut prose text={text("prompt")!} /> : null;
  }
  // A question for the user, rather than one action, shows whole (0031).
  if (isObject(input))
    return Object.keys(input).length > 0 ? (
      <Fields input={input} whole={!!request.interactive} />
    ) : null;
  return <Cut text={valueText(input)} />;
}

/** Why the CLI asks, the path that made it, and whether one of the agent's own subagents asks. */
function Context({ request }: { request: ApprovalRequest }) {
  const { reason, blockedPath, subagent } = request;
  if (!reason && !blockedPath && !subagent) return null;
  return (
    <div className="space-y-0.5 text-meta text-muted-foreground">
      {reason && <p className="break-words">{reason}</p>}
      {blockedPath && (
        <p className="break-words">
          <Trans values={{ blockedPath }}>
            Path: <span className="font-mono">{"{{blockedPath}}"}</span>
          </Trans>
        </p>
      )}
      {subagent && <p>{t("Asked by one of the agent's own subagents.")}</p>}
    </div>
  );
}

// The most of the window a pinned card's preview, or a pinned plan opened in full, takes before it
// scrolls, so the card's buttons and the composer stay in view. Where a grown composer leaves less
// room, it gives way further: the chat's bottom block is a column bounded by the window, and each
// frame down to the preview may shrink (`min-h-0`) while the header, buttons, and composer don't.
// In a window too short even for those, the card's own box scrolls, so nothing spills onto the
// composer or out of the card's border.
const pinnedMaxHeight = "45vh";

export const quietButton =
  "h-7 shrink-0 rounded-md px-2.5 text-body text-muted-foreground enabled:hover:bg-hover enabled:hover:text-foreground disabled:opacity-50";
export const outlineButton =
  "h-7 shrink-0 rounded-md border border-border px-2.5 text-body text-foreground enabled:hover:bg-hover disabled:opacity-50";
export const approveButton =
  "h-7 shrink-0 rounded-md bg-send px-3 text-body font-medium text-send-foreground enabled:hover:opacity-90 disabled:opacity-50";

/** What a button says while its answer is on the way. */
const pendingLabels = { allow: msg("Approving…"), always: msg("Allowing…"), deny: msg("Denying…") };
const pendingLabel = (choice: Choice, plan: boolean) =>
  plan && choice === "deny" ? t("Sending…") : t(pendingLabels[choice]);

interface CardProps {
  asked: Asked;
  tool: ToolLook;
  /** How many requests wait, this one first. */
  count: number;
  state?: AnswerState;
  onAnswer: (choice: Choice, message?: string) => void;
  onDismiss: () => void;
  /** Why answering is off right now, such as a lost connection. */
  disabledReason?: string;
  /** Renders a plan's Markdown, as the transcript does. */
  markdown: (text: string) => ReactNode;
  /** The card's outermost element, which the queue moves focus to. */
  focusRef: RefObject<HTMLDivElement | null>;
}

/** The buttons, or the note for a denial, or what to do with a request that's gone. */
function Answers({
  plan,
  state,
  rules,
  rulesId,
  onAnswer,
  onDismiss,
  disabledReason,
  allow = plan ? t("Approve plan") : t("Approve"),
}: {
  plan: boolean;
  /** What the button that allows says. */
  allow?: string;
  state?: AnswerState;
  rules?: string[];
  rulesId: string;
  onAnswer: (choice: Choice, message?: string) => void;
  onDismiss: () => void;
  disabledReason?: string;
}) {
  const [denying, setDenying] = useState(false);
  const [note, setNote] = useState("");
  const noteRef = useRef<HTMLInputElement>(null);
  const denyRef = useRef<HTMLButtonElement>(null);
  // The note's field takes focus as it opens, and Cancel gives it back to Deny.
  useLayoutEffect(() => {
    if (denying) noteRef.current?.focus();
  }, [denying]);
  const cancel = () => {
    setDenying(false);
    requestAnimationFrame(() => denyRef.current?.focus());
  };
  if (state?.state === "gone")
    return (
      <button type="button" onClick={onDismiss} className={outlineButton}>
        {t("Dismiss")}
      </button>
    );
  const busy = state?.state === "answering";
  const off = busy || disabledReason !== undefined;
  const label = (choice: Choice, idle: string) =>
    busy && state.choice === choice ? pendingLabel(choice, plan) : idle;
  const deny = plan ? t("Keep planning") : t("Deny");
  if (denying)
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onAnswer("deny", note.trim() || undefined);
        }}
        className="flex min-w-0 flex-1 items-center gap-2"
      >
        <input
          ref={noteRef}
          aria-label={plan ? t("What should change") : t("Note to the agent")}
          placeholder={
            plan
              ? t("What should change? (optional)")
              : t("Tell the agent why, or what to do instead")
          }
          value={note}
          disabled={busy}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || busy) return;
            e.preventDefault();
            cancel();
          }}
          className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 text-body placeholder:text-faint-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
        />
        <button type="button" disabled={busy} onClick={cancel} className={quietButton}>
          {t("Cancel")}
        </button>
        <button type="submit" disabled={off} title={disabledReason} className={outlineButton}>
          {label("deny", deny)}
        </button>
      </form>
    );
  return (
    <>
      <button
        ref={denyRef}
        type="button"
        disabled={off}
        title={disabledReason}
        onClick={() => setDenying(true)}
        className={quietButton}
      >
        {label("deny", deny)}
      </button>
      {rules && (
        <button
          type="button"
          disabled={off}
          title={disabledReason}
          aria-describedby={rulesId}
          onClick={() => onAnswer("always")}
          className={outlineButton}
        >
          {label("always", t("Always allow"))}
        </button>
      )}
      <button
        type="button"
        disabled={off}
        title={disabledReason}
        onClick={() => onAnswer("allow")}
        className={approveButton}
      >
        {label("allow", allow)}
      </button>
    </>
  );
}

/** The card's status in words: waiting, its place in the queue, answering, or gone. */
function statusText(state: AnswerState | undefined, count: number, plan = false) {
  if (state?.state === "answering") return pendingLabel(state.choice, plan);
  if (state?.state === "gone") return t("No longer waiting");
  return count > 1 ? t("Needs approval · 1 of {{count}}", { count }) : t("Needs approval");
}

/** What became of a request that's gone. */
function Problem({ state }: { state?: AnswerState }) {
  if (state?.state === "gone")
    return (
      <p className="text-body text-muted-foreground">
        {t("This request is no longer waiting. It ended before your answer reached it.")}
      </p>
    );
  return null;
}

/**
 * A request as a card, the same weight as the plan card: the tool's icon and name, what it acts
 * on, a preview of what it will do, then Approve in the accent, a quiet Deny, and Always allow
 * when the request offers rules, which it names.
 */
function ApprovalCard({
  asked,
  tool,
  count,
  state,
  onAnswer,
  onDismiss,
  disabledReason,
  focusRef,
}: CardProps) {
  const { request } = asked.approval;
  const titleId = useId();
  const statusId = useId();
  const rulesId = useId();
  const detail = headerDetail(request, tool);
  const rules = request.alwaysAllow?.length ? request.alwaysAllow : undefined;
  return (
    <div
      ref={focusRef}
      role="group"
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={statusId}
      className="composer-card flex min-h-0 flex-col overflow-y-auto rounded-xl border border-border bg-surface focus-visible:outline-none"
    >
      <div className="flex items-start gap-2 px-4 pt-3 text-body leading-5">
        <tool.Icon aria-hidden className="mt-0.75 size-3.5 shrink-0 text-faint-foreground" />
        <span id={titleId} className="flex min-w-0 items-start gap-2">
          <span className="shrink-0 font-medium">{tool.label}</span>
          {detail?.text &&
            (detail.path ? (
              // Right to left, so the ellipsis takes the path's start; <bdi> keeps it in order.
              <span
                title={detail.text}
                className="truncate text-left font-mono text-meta text-muted-foreground [direction:rtl]"
              >
                <bdi>{detail.text}</bdi>
              </span>
            ) : (
              <span
                title={detail.text}
                data-tooltip="cut"
                className="line-clamp-3 min-w-0 wrap-anywhere text-muted-foreground"
              >
                {detail.text}
              </span>
            ))}
        </span>
        <span
          id={statusId}
          className="ml-auto shrink-0 pl-2 text-meta text-muted-foreground tabular-nums"
        >
          {statusText(state, count)}
        </span>
      </div>
      {/* The preview scrolls past its bound; the header, a problem, and the buttons stay put. */}
      <div className="space-y-2 overflow-y-auto px-4 pt-2.5" style={{ maxHeight: pinnedMaxHeight }}>
        <RequestPreview request={request} />
        <Context request={request} />
      </div>
      <div className="px-4 pt-2 empty:hidden">
        <Problem state={state} />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 px-4 pt-3 pb-3">
        {rules && state?.state !== "gone" && (
          // Every rule whole, wrapping where it must, since Always allow grants all of them.
          <p
            id={rulesId}
            className="mr-auto min-w-0 flex-1 basis-60 text-meta leading-relaxed text-faint-foreground"
          >
            {t("Always allow adds")}{" "}
            {rules.map((rule, i) => (
              <Fragment key={i}>
                {i > 0 && ", "}
                <code className="font-mono text-muted-foreground [overflow-wrap:anywhere]">
                  {rule}
                </code>
              </Fragment>
            ))}
          </p>
        )}
        {/* Together, so the choices wrap under the rule as one. */}
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 has-[input]:flex-1 has-[input]:basis-60">
          <Answers
            plan={false}
            state={state}
            rules={rules}
            rulesId={rulesId}
            onAnswer={onAnswer}
            onDismiss={onDismiss}
            disabledReason={disabledReason}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * A computer use request (PLX-897) as Codex asks it: may Parallax use this app, with what that
 * lets it do, then Deny, Always allow, which saves the app for every thread, and Allow, for this
 * thread.
 */
function ComputerApprovalCard({
  asked,
  count,
  state,
  onAnswer,
  onDismiss,
  disabledReason,
  focusRef,
}: CardProps) {
  const titleId = useId();
  const statusId = useId();
  const rulesId = useId();
  const app = field(asked.approval.request.input, "app") || t("this app");
  return (
    <div
      ref={focusRef}
      role="group"
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={statusId}
      className="composer-card flex flex-col rounded-xl border border-border bg-surface focus-visible:outline-none"
    >
      <div className="flex items-start gap-3 px-4 pt-3.5">
        <span
          aria-hidden
          className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/20 ring-inset"
        >
          <MousePointerClick className="size-4" />
        </span>
        <div className="min-w-0 flex-1 pt-px">
          <p id={titleId} className="text-body font-medium">
            <Trans values={{ app }}>
              Allow Parallax to use <span className="break-words">{"{{app}}"}</span>?
            </Trans>
          </p>
          <p id={rulesId} className="mt-0.5 text-body leading-relaxed text-muted-foreground">
            {t(
              "While this thread works, Parallax can see the app's window and click, type, and scroll in it. Your pointer and keyboard stay yours.",
            )}
          </p>
        </div>
        <span
          id={statusId}
          className="shrink-0 pt-0.5 pl-2 text-meta text-muted-foreground tabular-nums"
        >
          {statusText(state, count)}
        </span>
      </div>
      <div className="px-4 pt-2 empty:hidden">
        <Problem state={state} />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 px-4 pt-3 pb-3">
        <Answers
          plan={false}
          allow={t("Allow")}
          state={state}
          rules={[app]}
          rulesId={rulesId}
          onAnswer={onAnswer}
          onDismiss={onDismiss}
          disabledReason={disabledReason}
        />
      </div>
    </div>
  );
}

// About 8 lines of the plan's Markdown, so the pinned plan leaves room for the transcript.
const pinnedPlanHeight = 184;

/**
 * `ExitPlanMode`'s request as PLX-220's proposed plan, with Keep planning and Approve plan in its
 * actions. A request without a plan says so, and can be answered all the same.
 */
function PlanApprovalCard({
  asked,
  count,
  state,
  onAnswer,
  onDismiss,
  disabledReason,
  markdown,
  focusRef,
}: CardProps) {
  const { request } = asked.approval;
  const [open, setOpen] = useState(false);
  const statusId = useId();
  const plan = field(request.input, "plan");
  return (
    <div
      ref={focusRef}
      role="group"
      tabIndex={-1}
      aria-label={t("Plan approval")}
      aria-describedby={statusId}
      className="composer-card flex min-h-0 flex-col rounded-xl focus-visible:outline-none"
    >
      <ProposedPlan
        id={asked.approval.key}
        open={open}
        onToggle={(_, next) => setOpen(next)}
        foldAt={pinnedPlanHeight}
        openHeight={pinnedMaxHeight}
        actions={
          <>
            {/* At the foot, by the buttons, where the fold can't hide it. */}
            <span id={statusId} className="mr-auto min-w-0 text-meta text-muted-foreground">
              {state?.state === "gone" ? (
                t("No longer waiting: it ended.")
              ) : (
                <span className="tabular-nums">{statusText(state, count, true)}</span>
              )}
            </span>
            <Answers
              plan
              state={state}
              rulesId=""
              onAnswer={onAnswer}
              onDismiss={onDismiss}
              disabledReason={disabledReason}
            />
          </>
        }
      >
        {plan?.trim() ? (
          markdown(plan)
        ) : (
          <p className="text-body text-muted-foreground">
            {t("The plan didn't come with the request. The agent's messages above may have it.")}
          </p>
        )}
        <div className="mt-2 empty:hidden">
          <Context request={request} />
        </div>
      </ProposedPlan>
    </div>
  );
}

// How long a new card ignores a pointer's clicks after it shows, in ms.
const freshMs = 300;

/**
 * The pinned card's frame, keyed by request so each one rises into place. As it leaves the page,
 * it says whether focus was in it, so the next card or the composer can take it (`onLeave`). Focus
 * on the body counts, as when the button pressed turned off while its answer went.
 *
 * A card that takes another's place under a pointer would take a click meant for that one, so it
 * ignores a pointer's clicks until the pointer hovers over it, moving with no button down, or a
 * finger touches it. A card swapped in under a still mouse or a hovering pen gets no pointermove,
 * and a move during the press (a click's drift, a pen's pressure) doesn't count, since the press
 * began on the card before it. It also ignores them for `freshMs` after it shows, about the time
 * it takes to see the change. A key's click (`detail` 0) always goes, since a new card's focus
 * starts on its frame, never on a button, and nothing looks turned off meanwhile.
 */
export function Pinned({ onLeave, children }: { onLeave: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [leave] = useState(() => onLeave);
  const moved = useRef(false);
  const [shownAt] = useState(() => performance.now());
  useLayoutEffect(() => {
    const el = ref.current!;
    return () => {
      const active = document.activeElement;
      if (!active || active === document.body || el.contains(active)) leave();
    };
  }, [leave]);
  return (
    <div
      ref={ref}
      onPointerMove={(e) => {
        if (e.buttons === 0) moved.current = true;
      }}
      // A touch is a fresh contact, which can't have been meant for another card. A pen can hover
      // as a mouse does, so like a mouse it moves first.
      onPointerDown={(e) => {
        if (e.pointerType === "touch") moved.current = true;
      }}
      onClickCapture={(e) => {
        if (e.detail === 0 || (moved.current && e.timeStamp - shownAt >= freshMs)) return;
        e.preventDefault();
        e.stopPropagation();
      }}
      className="approval-in flex min-h-0 flex-col space-y-1.5"
    >
      {children}
    </div>
  );
}

/**
 * The requests waiting on the user, pinned over the composer so they can't scroll away: the oldest
 * as a card, with its place in the queue, and the next in its place once it's answered. The card on
 * screen stays for as long as it waits: requests that arrive after it queue behind it, older or
 * not, as an orchestrator's other runs' can once their logs are read. Another run's names the run.
 * A new card takes focus only from nothing, or from the card just answered, never from someone
 * typing; once the last goes, focus that was in it returns by `returnFocus`. A polite status says
 * what came, how it was answered, and when more wait.
 */
export function ApprovalQueue({
  asked,
  answers,
  onAnswer,
  onDismiss,
  describe,
  markdown,
  disabledReason,
  returnFocus,
}: {
  asked: readonly Asked[];
  answers: ReadonlyMap<string, AnswerState>;
  onAnswer: (asked: Asked, choice: Choice, message?: string, filled?: Filled) => void;
  onDismiss: (asked: Asked) => void;
  describe: (toolName: string, input?: JsonValue) => ToolLook;
  markdown: (text: string) => ReactNode;
  disabledReason?: string;
  returnFocus?: () => void;
}) {
  // The card on screen, which stays first while it's in the queue.
  const [shown, setShown] = useState<string>();
  const held = asked.find((a) => a.approval.request.approvalId === shown);
  const queue = held ? [held, ...asked.filter((a) => a !== held)] : asked;
  const head = queue[0];
  const key = head?.approval.request.approvalId;
  if (key !== shown) setShown(key);
  const card = useRef<HTMLDivElement>(null);
  // Whether focus was in the card that just went (`Pinned`), so the next one or the composer
  // takes it.
  const hadFocus = useRef(false);
  const [leave] = useState(() => () => {
    hadFocus.current = true;
  });
  useLayoutEffect(() => {
    const el = card.current;
    const active = document.activeElement;
    if (el && (hadFocus.current || !active || active === document.body))
      el.focus({ preventScroll: true });
    else if (!el && hadFocus.current) returnFocus?.();
    hadFocus.current = false;
  }, [key, returnFocus]);

  // What the status says: how the last card was answered, then what the next one asks, or how
  // many wait once more do. Every other thing it says ends in a zero-width space, so the region
  // still changes, and is read again, when it says what it said before, as 2 waiting, 1, then 2.
  const [said, setSaid] = useState<{
    key?: string;
    head?: Asked;
    count: number;
    text: string;
    times: number;
  }>({ count: 0, text: "", times: 0 });
  if (said.key !== key) {
    const parts: string[] = [];
    const answered = said.head && answers.get(said.head.approval.request.approvalId);
    if (said.head && answered?.state === "answered")
      parts.push(`${outcomeOf({ ...said.head.approval, resolved: answered.resolved }).verb}.`);
    if (head) {
      const tool = describe(head.approval.request.toolName, head.approval.request.input);
      const what = isPlan(head.approval.request)
        ? t("the plan")
        : isComputer(head.approval.request)
          ? t("use {{app}}", { app: tool.detail || t("an app") })
          : [tool.label, tool.detail].filter(Boolean).join(": ");
      const from = head.from?.label;
      const count = queue.length;
      parts.push(
        from
          ? count > 1
            ? t("Approval needed from {{from}}, 1 of {{count}}: {{what}}.", { from, count, what })
            : t("Approval needed from {{from}}: {{what}}.", { from, what })
          : count > 1
            ? t("Approval needed, 1 of {{count}}: {{what}}.", { count, what })
            : t("Approval needed: {{what}}.", { what }),
      );
    }
    setSaid({ key, head, count: queue.length, text: parts.join(" "), times: said.times + 1 });
  } else if (said.count !== queue.length)
    setSaid({
      ...said,
      count: queue.length,
      ...(queue.length > said.count && {
        text: t("{{count}} requests waiting.", { count: queue.length }),
        times: said.times + 1,
      }),
    });

  const state = head && answers.get(head.approval.request.approvalId);
  const props = head && {
    asked: head,
    tool: describe(head.approval.request.toolName, head.approval.request.input),
    count: queue.length,
    state,
    onAnswer: (choice: Choice, message?: string) => onAnswer(head, choice, message),
    onDismiss: () => onDismiss(head),
    disabledReason,
    markdown,
    focusRef: card,
  };
  return (
    <>
      {/* Always on the page, so a screen reader hears what changes in it. */}
      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {said.text && said.text + (said.times % 2 ? "\u200b" : "")}
      </p>
      {head && props && (
        <section aria-label={t("Approval requests")} className="mb-3 flex min-h-0 flex-col">
          <Pinned key={key} onLeave={leave}>
            {head.from && (
              // Tucked over the card, as the composer's bar is under it, so the chat scrolled behind
              // doesn't show through.
              <p className="mx-4 mb-0 flex min-w-0 shrink-0 items-start gap-1.5 rounded-t-xl border border-b-0 border-border bg-surface px-3 py-1.5 text-meta text-muted-foreground">
                <Workflow aria-hidden className="mt-0.75 size-3 shrink-0" />
                <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{head.from.label}</span>
                {head.from.open && (
                  <button
                    type="button"
                    onClick={head.from.open}
                    className="shrink-0 font-medium text-foreground underline underline-offset-2"
                  >
                    {t("Open its chat")}
                  </button>
                )}
              </p>
            )}
            {isPlan(head.approval.request) ? (
              <PlanApprovalCard {...props} />
            ) : isComputer(head.approval.request) ? (
              <ComputerApprovalCard {...props} />
            ) : (
              <ApprovalCard {...props} />
            )}
          </Pinned>
        </section>
      )}
    </>
  );
}

/**
 * A request's line in the transcript, in place of the card once it's answered: how it came out,
 * what it asked, and when. "Approved Bash: pnpm test".
 */
export function ApprovalSummary({ approval, tool }: { approval: Approval; tool: ToolLook }) {
  const { verb, Icon, color } = outcomeOf(approval);
  const plan = isPlan(approval.request);
  const at = approval.resolved?.at ?? approval.at;
  const detail = tool.detail?.split("\n")[0];
  const questions = questionsOf(approval.request);
  const answer = questions.length === 1 ? approval.resolved?.answers?.[0] : undefined;
  return (
    <TraceLine>
      <TraceIcon className={color}>
        <Icon />
      </TraceIcon>
      <TraceTitle>
        <span className="font-medium">{verb}</span>
        {questions.length > 0 && (
          <>
            {" "}
            {questions.length === 1
              ? questions[0]!.text
              : t("{{count}} questions", {
                  count: questions.length,
                  defaultValue_one: "{{count}} question",
                })}
            {answer && ` · ${answer}`}
          </>
        )}
        {!plan && questions.length === 0 && (
          <>
            {" "}
            {tool.label}
            {detail && (
              <>
                :{" "}
                <span
                  className={tool.label === approval.request.toolName ? "font-mono text-meta" : ""}
                >
                  {detail}
                </span>
              </>
            )}
          </>
        )}
      </TraceTitle>
      {at && (
        <TraceDescription>
          <time dateTime={at}>{clock(at)}</time>
        </TraceDescription>
      )}
    </TraceLine>
  );
}

/** What a line in the transcript opens to: who decided and when, the user's note, and the request. */
export function ApprovalDetails({ approval }: { approval: Approval }) {
  const { request, resolved } = approval;
  const questions = questionsOf(request);
  if (questions.length > 0)
    return (
      <div className="space-y-2 text-body">
        <p className="text-muted-foreground">{outcomeOf(approval).who}</p>
        {questions.map((question, i) => (
          <div key={question.id}>
            <p className="break-words whitespace-pre-wrap text-muted-foreground">{question.text}</p>
            {resolved?.answers?.[i] && (
              <p className="break-words whitespace-pre-wrap">{resolved.answers[i]}</p>
            )}
          </div>
        ))}
      </div>
    );
  return (
    <div className="space-y-2 text-body">
      <p className="text-muted-foreground">{outcomeOf(approval).who}</p>
      {resolved?.message && (
        <p className="break-words whitespace-pre-wrap">
          <span className="text-faint-foreground">{t("Your note:")} </span>
          {resolved.message}
        </p>
      )}
      {!isPlan(request) && <RequestPreview request={request} />}
      <Context request={request} />
    </div>
  );
}
