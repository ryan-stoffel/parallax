// An orchestrator's chat as a conversation between two people (0114), in the look every chat
// has: its messages and the user's, what its threads did as a line between them, and while it's at it,
// that it's working. Its tool calls, thoughts, and steps never show here. It speaks through the `message_user`
// tool; a turn that never called it speaks through its answer, as an older orchestrator's does.
import type { JsonValue } from "../protocol/generated/protocol";
import { newsOf, startedBy, type NamedThread } from "./conversation";
import { isObject, plxdTools, type DocRef, type Item } from "./transcript";

type Row = { kind: string; key: string; at?: string };

/** A piece of what it says: a few lines, the files it presents, or the threads it started. */
export type SaidPart = { key: string; at?: string } & (
  | { text: string; replies: string[]; about?: string }
  | { files: DocRef[] }
  | { threads: NamedThread[] }
);

export type ChatRow =
  /** All the orchestrator says in one go, as one message, with replies the user can pick. */
  | {
      kind: "said";
      key: string;
      parts: SaidPart[];
      at?: string;
      until?: string;
      /** The turn it's in, where Fork forks. */
      turnId?: string;
    }
  /** What its threads did, or that the user handed it some, when it says nothing of it. */
  | { kind: "chatNews"; key: string; threads: NamedThread[]; at?: string }
  /** When the talk picks up again after a while. */
  | { kind: "chatTime"; key: string; at: string }
  /** It's at it, or with `threads`, only that many of its threads are. */
  | { kind: "typing"; key: string; threads?: number };

const is = <K extends Item["kind"]>(row: Row, kind: K): row is Extract<Item, { kind: K }> =>
  row.kind === kind;
const hidden = new Set([
  "reasoning",
  "tool",
  "todo",
  "plan",
  "compaction",
  "session",
  "modelSwitch",
  "epoch",
  "approval",
  "secret",
  "assistant",
  "notice",
]);
const messageTool = `${plxdTools}message_user`;

/** What a `message_user` call says, and the thread it's `about`, whose name then heads it. */
export function messageOf(
  row: Row,
): { text: string; replies: string[]; about?: string } | undefined {
  if (!is(row, "tool") || row.name !== messageTool || !isObject(row.input)) return undefined;
  const { text, replies, about } = row.input as Record<string, JsonValue>;
  if (typeof text !== "string" || !text) return undefined;
  return {
    text,
    replies: Array.isArray(replies) ? replies.filter((r) => typeof r === "string") : [],
    ...(typeof about === "string" && { about }),
  };
}

/** Whether `text` is plxd's own first message to an orchestrator it made of threads. */
const isKickoff = (text: unknown) =>
  typeof text === "string" && text.startsWith("Parallax, not the user:");

/** What the user could answer to the last thing it asked, or to a thread's question. */
export type Suggested = { key: string; replies: string[]; about?: string };

/** How much of the message a reply quotes: enough for its reader, and the chat, to know which. */
const quoteMax = 400;
const quoteOf = (said: string) => {
  const line = plainSaid(said).replace(/\s+/g, " ").trim();
  return line.length > quoteMax ? `${line.slice(0, quoteMax).trimEnd()}…` : line;
};
/** A reply of the user's to `said`, which it opens with as a Markdown quote, as in an email. */
export const asReply = (said: string, text: string) => {
  const quote = quoteOf(said);
  return quote ? `> ${quote}\n\n${text}` : text;
};
/** A message of the user's without the message it replies to, and that one's text, if it's a reply. */
export function unmarked(text: string): { text: string; to?: string } {
  const [all, quote] = /^((?:> ?.*\n)+)\n+(?=\S)/.exec(text) ?? [];
  return all && quote
    ? { text: text.slice(all.length), to: quote.replace(/^> ?/gm, "").trim() }
    : { text };
}

/** What a message of the user's in an orchestrator's chat has besides an ordinary one's. */
export interface MineExtras {
  /** What the message it replies to says, and that one's key while the chat has it. */
  quote?: { key?: string; text: string };
  /** It answered one of its threads, which going back wouldn't take back. */
  answer?: boolean;
}

/** `rows` with each reply's text alone, and what it's to beside it. */
const withReplies = <R extends Row>(rows: readonly (Item | R)[]): (Item | R)[] =>
  rows.map((row) => {
    if (sideOf(row) !== "me" || !("text" in row) || typeof row.text !== "string") return row;
    const { text, to } = unmarked(row.text);
    return to ? Object.assign({ ...row, text }, { quote: { text: to } }) : row;
  });

/** A thread the orchestrator names in a message, as `[its title](thread:its id)`. */
const threadLink = /\[([^\]]*)\]\(thread:([\w-]+)\)/g;
/** A message as plain text: a thread by its name alone, as `titleOf` has it now. */
export const plainSaid = (text: string, titleOf?: (run: string) => string | undefined) =>
  text.replace(threadLink, (_, said: string, run: string) => titleOf?.(run) ?? said);

/**
 * The room above a row, as a thread's chat has it: a message keeps a line under it for its time and
 * buttons, and the user's messages in a row sit together.
 */
export function roomAbove(row: Row, before?: Row): string {
  if (!before) return "pt-6";
  if (row.kind === "chatTime") return "pt-5";
  if (before.kind === "chatTime") return "pt-5";
  const [now, then] = [sideOf(row), sideOf(before)];
  if (now === "me") return then === "me" ? "pt-0.75" : "pt-3";
  if (row.kind === "typing") return then === "me" ? "pt-4" : "pt-2.5";
  if (row.kind === "chatNews") return before.kind === "chatNews" ? "" : "pt-4";
  return then === "them" ? "pt-1" : "pt-3";
}

/** Who said a row, for how it sits with the ones around it. */
export type Side = "me" | "them" | "none";
export const sideOf = (row: Row): Side =>
  row.kind === "user" || row.kind === "pending"
    ? "me"
    : ["said", "typing"].includes(row.kind)
      ? "them"
      : "none";

export function chatRows<R extends Row>(
  rows: readonly (Item | R)[],
  going: boolean,
  {
    held,
    working = 0,
  }: {
    /** The threads whose question is in the card over the composer, so not in the chat too. */
    held?: ReadonlySet<string>;
    /** How many of its threads work on their own. */
    working?: number;
  } = {},
): (Item | R | ChatRow)[] {
  const turns: (Item | R | ChatRow)[][] = [];
  for (const row of withReplies(rows)) {
    if (["user", "pending"].includes(row.kind) || !turns.length) turns.push([row]);
    else turns.at(-1)!.push(row);
  }
  const out: (Item | R | ChatRow)[] = [];
  const put = (row: Item | R | ChatRow) => out.push(row);
  for (const turn of turns) {
    const speaks = turn.some((row) => messageOf(row));
    const answer = speaks ? undefined : turn.findLast((row) => row.kind === "assistant");
    // What it says in this turn, as one message.
    let said: Extract<ChatRow, { kind: "said" }> | undefined;
    const say = (part: SaidPart, at?: string) => {
      if (!said)
        put((said = { kind: "said", key: part.key, parts: [], at, turnId: turnOf(turn[0]!) }));
      said.parts.push({ ...part, at });
      said.until = at;
    };
    for (const row of turn) {
      if (is(row, "user") && row.wake) {
        // What it tells the user about a thread says the news better than a line of its own.
        const told = new Set(
          turn.flatMap((other) => {
            const message = messageOf(other);
            if (!message) return [];
            return [message.about, ...[...message.text.matchAll(threadLink)].map((m) => m[2])];
          }),
        );
        const news = newsOf(row.text).filter((thread) => !told.has(thread.run));
        if (news.length) put({ kind: "chatNews", key: row.key, threads: news, at: row.at });
        continue;
      }
      // What sets an orchestrator going isn't something the user said.
      if (row.kind !== "assistant" && "text" in row && isKickoff(row.text)) continue;
      const message = messageOf(row);
      if (message?.about && message.replies.length > 0 && held?.has(message.about)) continue;
      // An answer to a thread's question says which thread it's to, unless it's right under it.
      if (is(row, "user") && row.threads?.length === 1 && !row.text?.includes("@")) {
        const { threads, ...sent } = row;
        const above = out.at(-1) as ChatRow | undefined;
        const asked = above?.kind === "said" ? above.parts.at(-1) : undefined;
        const under = !!asked && "about" in asked && asked.about === threads[0];
        put({ ...sent, answer: true, ...(!under && { about: threads[0] }) } as Item);
        continue;
      }
      if (message) {
        say({ key: row.key, ...message }, (row as Row).at);
        continue;
      }
      if (row === answer && is(answer, "assistant")) {
        // Its answer comes as it finishes, as a message does.
        if (!answer.partial) say({ key: row.key, text: answer.text, replies: [] }, answer.at);
        continue;
      }
      if (is(row, "files")) {
        say({ key: row.key, files: row.files }, row.at);
        continue;
      }
      if (hidden.has(row.kind)) continue;
      if (is(row, "end") && row.outcome.status === "completed") continue;
      said = undefined;
      put(row);
    }
    // The threads it started, once, under what it said.
    const threads = (turn as (Item | R)[]).flatMap(startedBy);
    if (threads.length) say({ key: `${turn[0]!.key}:threads`, threads }, (turn.at(-1) as Row).at);
  }
  if (going) out.push({ kind: "typing", key: "typing" });
  else if (working > 0) out.push({ kind: "typing", key: "typing", threads: working });
  return withTimes(withQuotes(out));
}

const turnOf = (row: object) => ("turnId" in row ? (row.turnId as string | undefined) : undefined);

/** What a part of its message says, with its threads as links still. */
export const partText = (part: SaidPart) =>
  "text" in part
    ? part.text
    : "files" in part
      ? part.files.map((file) => file.name).join(", ")
      : "";

/** `rows` with the key of the message each reply quotes: the latest before it that says so. */
function withQuotes<R extends Row>(rows: (R | ChatRow)[]): (R | ChatRow)[] {
  const said = new Map<string, string>();
  return rows.map((row) => {
    if (row.kind === "said" && "parts" in row)
      for (const part of row.parts) said.set(quoteOf(partText(part)), part.key);
    if (!("quote" in row)) return row;
    const { text } = row.quote as { text: string };
    const key = said.get(text);
    return key ? { ...row, quote: { key, text } } : row;
  });
}

/** What the user could answer: only to the last thing asked, and only until they say something. */
export function suggestedIn(rows: readonly Row[]): Suggested | undefined {
  const chat = chatRows(rows, false) as ChatRow[];
  const since = chat.findLastIndex((row) => sideOf(row) === "me" && !("about" in row));
  const asked = chat
    .slice(since + 1)
    .flatMap((row) => (row.kind === "said" ? row.parts : []))
    .findLast((part) => "replies" in part && part.replies.length > 0);
  if (!asked || !("replies" in asked)) return undefined;
  return {
    key: asked.key,
    replies: asked.replies,
    ...(asked.about && { about: asked.about }),
  };
}

// How long the talk rests before the next message says when it was.
const restMs = 60 * 60_000;

/** `rows` with the time over each that comes a while after the one before. */
function withTimes<R extends Row>(rows: (R | ChatRow)[]): (R | ChatRow)[] {
  let last: number | undefined;
  return rows.flatMap((row) => {
    const said = "at" in row ? row.at : undefined;
    if (!said) return [row];
    const at = Date.parse(said);
    const rested = last !== undefined && at - last > restMs;
    last = Date.parse(("until" in row && row.until) || said);
    return rested ? [{ kind: "chatTime" as const, key: `${row.key}:time`, at: said }, row] : [row];
  });
}
