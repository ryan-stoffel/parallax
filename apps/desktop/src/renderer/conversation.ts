// What an orchestrator's chat shows (0112): the conversation, without the work behind it. Each
// turn is its prompt, the threads it started, and its answer, and while it goes, one line on what
// the orchestrator is doing. The rest is the turn's steps, which its answer opens in place.
import { t } from "i18next";

import type { JsonValue } from "../protocol/generated/protocol";
import { activity, type Activity } from "./steps";
import { groupWork, isObject, plxdTools, type Item, type Work } from "./transcript";

/** What a thread told its orchestrator. */
export type News = "finished" | "failed" | "stopped" | "started" | "asked" | "handed";

/** A thread as a turn names it: its title from the call that started it, for one no list has. */
export interface NamedThread {
  run: string;
  title?: string;
  what?: News;
}

export type ConversationRow =
  /** The threads a turn started, where it started the first. */
  | { kind: "threads"; key: string; threads: NamedThread[]; at?: string }
  /** What woke the orchestrator: news from its threads, in place of the message plxd sent it. */
  | { kind: "news"; key: string; turnId?: string; threads: NamedThread[]; at?: string }
  /** The steps of a turn that ended with no answer to open them from. */
  | { kind: "steps"; key: string; steps: TurnSteps; at?: string }
  /** What the orchestrator is doing now, and since when. Without `doing`, it waits on the user. */
  | { kind: "doing"; key: string; doing?: Activity; steps: TurnSteps; since?: string };

/** A turn's steps the chat leaves out: the key that opens them, how many, and whether they show. */
export interface TurnSteps {
  turn: string;
  count: number;
  open: boolean;
}

/** The keys of a turn's rows, and of those that are its steps. */
export interface TurnKeys {
  rows: ReadonlySet<string>;
  steps: ReadonlySet<string>;
}

type Row = { kind: string; key: string; at?: string };

// What an agent does on its way to an answer. Its earlier messages in the turn are steps too.
const steps = new Set(["reasoning", "tool", "todo", "plan", "compaction"]);
// Rows that say nothing about what the agent is doing.
const asides = new Set(["notice", "session", "modelSwitch", "epoch"]);
const is = <K extends Item["kind"]>(row: Row, kind: K): row is Extract<Item, { kind: K }> =>
  row.kind === kind;

// A request still open waits over the composer, and once it's answered it's a step.
const waiting = (row: Row) =>
  (is(row, "approval") && !row.resolved) || (is(row, "secret") && !row.status);

const text = (value: JsonValue | undefined) =>
  typeof value === "string" && value ? value : undefined;

/** The threads a call started, from its answer. A call still going, or one that failed, has none. */
export function startedBy(row: Row): NamedThread[] {
  if (!is(row, "tool") || row.status !== "ok" || !row.name?.startsWith(plxdTools)) return [];
  const field = {
    thread_launch: "runId",
    delegate_task: "childThreadId",
    create_threads: "threadId",
  }[row.name.slice(plxdTools.length)];
  if (!field || !row.output) return [];
  const asked = isObject(row.input) ? text(row.input["title"]) : undefined;
  try {
    const answer = JSON.parse(row.output) as JsonValue;
    const list =
      isObject(answer) && Array.isArray(answer["threads"]) ? answer["threads"] : [answer];
    return list.flatMap((one) => {
      const run = isObject(one) ? text(one[field]) : undefined;
      return run ? [{ run, title: (isObject(one) && text(one["title"])) || asked }] : [];
    });
  } catch {
    // Cut short, or not JSON.
    return [];
  }
}

const id = "([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})";
const line = new RegExp(`^- (?:Run|Delegated task) ${id} (.*)$`, "i");
const told: Partial<Record<string, News>> = {
  completed: "finished",
  failed: "failed",
  started: "started",
  "asked question": "asked",
  "handed over": "handed",
};
// How a thread stands, after its task, which is in brackets and may hold more of them, and words
// such as "failed" too: so the first bracket followed by one of plxd's endings, whole.
const stands =
  /\)(?: (asked question) |(?: on .*?)?(?: reached a terminal state)?: (completed|failed|started|cancelled|interrupted|stopped|handed over)(?=[,.:]| \(| when plxd |$))/;

/** What a wake-up's lines say each thread did last, in the words of plxd's `wake.rs`. */
export function newsOf(message: string | null): NamedThread[] {
  const news = new Map<string, News>();
  for (const said of (message ?? "").split("\n")) {
    const [, run, rest = ""] = line.exec(said) ?? [];
    if (!run) continue;
    const [, asked, ended] = stands.exec(rest) ?? [];
    news.delete(run);
    news.set(run, told[asked ?? ended ?? ""] ?? "stopped");
  }
  return [...news].map(([run, what]) => ({ run, what }));
}

/**
 * An orchestrator's transcript as its conversation. Each turn keeps its prompt, what the agent
 * presented, what went wrong, and its answer, its last message. A turn still `going` shows its
 * latest message, as that's the answer so far. The threads it started show as one `threads` row,
 * and while it goes, a `doing` row ends it. A turn in `opened` shows whole. With the rows come the
 * steps left out, by the key of the answer that offers them, and each turn's keys, by its own.
 *
 * `opened` has the keys of the rows each opened turn had then, and any one of them finds it: an
 * older page may put rows before the first, or change its key where the page before cut it in two.
 */
export function conversation<R extends Row>(
  rows: readonly (Item | R)[],
  going: boolean,
  opened: readonly ReadonlySet<string>[] = [],
): {
  rows: (Item | R | Work | ConversationRow)[];
  steps: ReadonlyMap<string, TurnSteps>;
  turns: ReadonlyMap<string, TurnKeys>;
} {
  const turns: (Item | R)[][] = [];
  for (const row of rows) {
    if (row.kind === "user" || row.kind === "pending" || !turns.length) turns.push([row]);
    else turns.at(-1)!.push(row);
  }
  const left = new Map<string, TurnSteps>();
  const keys = new Map<string, TurnKeys>();
  const out = turns.flatMap((turn, i) =>
    turnRows(turn, going && i === turns.length - 1, opened, left, keys),
  );
  return { rows: out, steps: left, turns: keys };
}

function turnRows<R extends Row>(
  turn: (Item | R)[],
  going: boolean,
  opened: readonly ReadonlySet<string>[],
  left: Map<string, TurnSteps>,
  keys: Map<string, TurnKeys>,
): (Item | R | Work | ConversationRow)[] {
  const first = turn[0]!;
  const prompted = first.kind === "user" || first.kind === "pending";
  const answer = turn.findLast((row) => row.kind === "assistant");
  const threads = turn.flatMap(startedBy);
  const starts = turn.find((row) => startedBy(row).length > 0);
  const news = is(first, "user") && first.wake ? newsOf(first.text) : [];
  // The message its news is drawn from is a step too, with all plxd said in it.
  const hidden = turn.filter(
    (row) =>
      steps.has(row.kind) ||
      (row.kind === "assistant" && row !== answer) ||
      (is(row, "approval") && !!row.resolved) ||
      (row === first && news.length > 0),
  );
  const own: TurnSteps = {
    turn: `turn:${first.key}`,
    count: hidden.length,
    open: opened.some((rows) => turn.some((row) => rows.has(row.key))),
  };
  keys.set(own.turn, {
    rows: new Set(turn.map((row) => row.key)),
    steps: new Set(hidden.map((row) => row.key)),
  });
  const out: (Item | R | Work | ConversationRow)[] = [];
  if (prompted) {
    if (is(first, "user") && news.length && !own.open)
      out.push({ kind: "news", key: first.key, turnId: first.turnId, threads: news, at: first.at });
    else out.push(first);
  }
  const body = (prompted ? turn.slice(1) : turn).filter(
    (row) =>
      // A turn's end says something only when it didn't finish.
      !(is(row, "approval") && waiting(row)) &&
      !(is(row, "end") && row.outcome.status === "completed"),
  );
  if (own.open) out.push(...groupWork(body));
  else
    for (const row of body) {
      if (row === starts)
        out.push({ kind: "threads", key: `${row.key}:threads`, threads, at: row.at });
      if (!hidden.includes(row)) out.push(row);
    }
  if (going) {
    const last = turn.findLast((row) => !asides.has(row.kind));
    const waits = turn.some(waiting);
    out.push({
      kind: "doing",
      key: "doing",
      ...(!waits && { doing: doingOf(last) }),
      steps: own,
      since: is(first, "user") ? first.at : undefined,
    });
  } else if (hidden.length) {
    // An answer cut off by a stop has no line to offer them on.
    if (answer && !(is(answer, "assistant") && answer.partial)) left.set(answer.key, own);
    else {
      // By its last row, as an older page may change its first.
      const last = turn.at(-1)!;
      out.push({ kind: "steps", key: `${last.key}:steps`, steps: own, at: last.at });
    }
  }
  return out;
}

/** What the agent is doing by its latest row. Between its steps it's thinking of the next one. */
function doingOf(last: Row | undefined): Activity {
  if (last && is(last, "tool") && !last.status) return activity(last);
  if (last && is(last, "assistant") && last.partial) return { label: t("Writing") };
  if (last && is(last, "compaction") && !last.done) return { label: t("Compacting context") };
  return { label: t("Thinking") };
}
