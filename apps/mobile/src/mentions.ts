// What a message on the phone names: threads, other computers and their threads (0101), models
// (0110), files, and skills. The message box edits Markdown, so each is a link in the draft whose
// URL holds what it names, drawn as a chip. Sent, a file or a skill is its text, and the others are
// `@"Name"` in the text with its id beside it, as the desktop sends them. Pure, for the test.
import type { ModelRef, RemoteThreadRef } from "../../desktop/src/protocol/generated/protocol";
import { maxMentions, sentTokens } from "../../desktop/src/renderer/mentionMenu";
import {
  refKey,
  refsOf,
  sentModels,
  type Catalog,
  type NamedModel,
} from "../../desktop/src/renderer/modelMentions";
import { deviceKind } from "./setup";

export type Mention =
  | { at: "thread"; runId: string; name: string }
  | { at: "computer"; computer: string; name: string }
  | { at: "remote"; computer: string; runId: string; name: string }
  | ({ at: "model" } & NamedModel)
  /** A file, `@path`, or a skill, `/name` or Codex's `$name`: `token` is what's sent. */
  | { at: "token"; token: string; name: string };

/** What a message names beside its text, as plxd takes it. */
export interface Named {
  threads?: string[];
  computers?: string[];
  remoteThreads?: RemoteThreadRef[];
  models?: ModelRef[];
}

const scheme = "plx-mention:";

/** The kinds of provider with a mark of their own, as logos.tsx has them. */
const marks = ["claude", "codex", "cursor", "opencode", "pi", "grokBuild"] as const;

/** Each icon a chip can have, by its name in assets/chips. */
export type ChipIcon =
  | (typeof marks)[number]
  | "agent" | "thread" | "file" | "skill"
  | ReturnType<typeof deviceKind>;

/** Matches the link of a mention with `icon`, for its chip's look (ui.tsx). */
export const chipUrl = (icon: ChipIcon) => `^${scheme}${icon}:`;

function iconOf(mention: Mention): ChipIcon {
  switch (mention.at) {
    case "thread":
    case "remote":
      return "thread";
    case "computer":
      return deviceKind(mention.name);
    case "model":
      return marks.find((kind) => kind === mention.kind) ?? "agent";
    case "token":
      return mention.token[0] === "@" ? "file" : "skill";
  }
}

/** A file's or a skill's text as a mention: a file by its name, and a skill without its `/`. */
export const tokenMention = (token: string): Mention => ({
  at: "token",
  token,
  name: token.slice(token[0] === "@" ? token.lastIndexOf("/") + 1 || 1 : 1),
});

// The message box writes the space a chip's label starts and ends with outside the link.
const links = new RegExp(`\\u00a0*\\[[^\\]]*\\]\\((${scheme}[^)\\s]+)\\)\\u00a0*`, "g");

/** `text` as Markdown that reads as just that. */
const literal = (text: string) => text.replace(/[\\`*_{}[\]<>~|!&#$]/g, "\\$&");

/** The longest a chip's label gets: an untitled thread's name is its whole prompt. */
const maxLabel = 32;

// The room at a chip's start that the message box draws its icon in, and the room at its end: it
// has no padding of its own for a link. Its spaces don't break, so the chip stays on one line.
const nbsp = "\u00a0";
const iconRoom = nbsp.repeat(6);

/** `mention` as a link in the draft, with room for the chip the message box draws around it. */
export const draftLink = (mention: Mention) => link(mention, (label) => `${iconRoom}${label.replace(/ /g, nbsp)}${nbsp}`);

/** `mention` as a link in a sent message. */
export const sentLink = (mention: Mention) => link(mention, (label) => label);

/**
 * `mention` as a link. The label loses what can't be in one: the message box writes brackets
 * unescaped, an `@` would open the menu again, and a web address would be a link of its own. The
 * URL keeps the whole name.
 */
function link(mention: Mention, shown: (label: string) => string): string {
  const plain = mention.name
    .replace(/\[/g, "(")
    .replace(/\]/g, ")")
    .replace(/@|\w+:\/\/|\bwww\./g, "")
    .replace(/\s+/g, " ")
    .trim();
  const letters = [...plain];
  const label = letters.length > maxLabel ? `${letters.slice(0, maxLabel).join("").trimEnd()}…` : plain;
  const held = encodeURIComponent(JSON.stringify(mention)).replace(
    /[!'()*_~]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `[${shown(literal(label || "…"))}](${scheme}${iconOf(mention)}:${held})`;
}

/** What a mention's link names, or undefined for one that was typed or cut short. */
function mentionOf(url: string): Mention | undefined {
  try {
    const held = JSON.parse(decodeURIComponent(url.slice(url.indexOf(":", scheme.length) + 1))) as Mention;
    return typeof held?.name === "string" ? held : undefined;
  } catch {
    return undefined;
  }
}

/** `text` with each mention's link replaced by what `as` makes of it. */
const replaced = (text: string, as: (mention: Mention) => string) =>
  text.replace(links, (link, url: string) => {
    const mention = mentionOf(url);
    return mention ? as(mention) : link;
  });

/** What `draft` names, in order. */
export function mentionsIn(draft: string): Mention[] {
  const found: Mention[] = [];
  replaced(draft, (m) => {
    found.push(m);
    return "";
  });
  return found;
}

/** `draft` with its links written again, for the message box, which doesn't escape the ones it writes. */
export const relinked = (draft: string) => replaced(draft, draftLink);

/** What the computer a message goes to can take. */
export interface Takes {
  /** The thread's title there now, or undefined for one it doesn't have, or the open thread. */
  title: (runId: string) => string | undefined;
  /** The most threads a message takes. */
  maxThreads: number;
  /** Whether the phone still lists another computer, by its relay id. */
  lists: (computer: string) => boolean;
  /** Its models, without instances while they're unknown, or undefined where a message can't name any. */
  catalog: Catalog | undefined;
}

/** `draft` as it's sent: its text, with each mention as `@"Name"`, and what plxd gets beside it. */
export function outgoing(draft: string, takes: Takes): { text: string } & Named {
  const found = mentionsIn(draft);
  const models = sentModels(
    takes.catalog,
    found.flatMap((m) => (m.at === "model" ? [m] : [])),
  );
  const threads = new Set<string>();
  const computers = new Set<string>();
  const remote = new Map<string, RemoteThreadRef>();
  for (const m of found) {
    if (m.at === "thread" && takes.title(m.runId) !== undefined) threads.add(m.runId);
    else if (m.at === "computer" && takes.lists(m.computer)) computers.add(m.computer);
    else if (m.at === "remote" && takes.lists(m.computer))
      remote.set(`${m.computer}/${m.runId}`, { computer: m.computer, runId: m.runId, title: m.name });
  }
  const text = replaced(draft, (m) => {
    if (m.at === "token") return m.token;
    const name =
      m.at === "thread" ? takes.title(m.runId) : m.at === "model" ? models.get(refKey(m))?.name : undefined;
    return `@"${name ?? m.name}"`;
  }).trim();
  const refs = refsOf(models).slice(0, maxMentions);
  return {
    text,
    ...(threads.size > 0 && { threads: [...threads].slice(0, takes.maxThreads) }),
    ...(computers.size > 0 && { computers: [...computers].slice(0, maxMentions) }),
    ...(remote.size > 0 && { remoteThreads: [...remote.values()].slice(0, maxMentions) }),
    ...(refs.length > 0 && { models: refs }),
  };
}

/** `list`'s first item that `is` picks, taken out of it. */
function take<T>(list: T[], is: (item: T) => boolean): T | undefined {
  const at = list.findIndex(is);
  return at < 0 ? undefined : list.splice(at, 1)[0];
}

/** What a sent message's chips are called and drawn as, on the computer its thread is on. */
export interface Names {
  /** Another computer's name, by its relay id. */
  computer: (id: string) => string | undefined;
  /** A thread's title there. */
  title: (runId: string) => string | undefined;
  /** A provider instance's kind, such as `claude`. */
  kind: (instance: string) => string;
  /** Whether `/name` or `@path` is one of the thread's skills or files. */
  known: (token: string) => boolean;
}

/** `text` with its `known` files and skills as links, other than in code and in a link's own text. */
const tokensLinked = (text: string, known: (token: string) => boolean) =>
  text
    .split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|\[(?:\\.|[^\]\\\n])*\]\([^)\n]*\))/)
    .map((part, i) =>
      i % 2 ? part : part.replace(sentTokens, (token) => (known(token) ? sentLink(tokenMention(token)) : token)),
    )
    .join("");

/**
 * A sent message's text with what it names as links again, to show as chips and to edit, by the
 * rules of the desktop's `SentText`: each `@"Name"` takes the next of that name, one left over the
 * next thread here, renamed since, and what none took leads the text. Its files and skills are
 * chips too.
 */
export function linked(text: string, named: Named, { computer, title, kind, known }: Names): string {
  const { threads = [], computers = [], remoteThreads = [], models = [] } = named;
  if (!threads.length && !computers.length && !remoteThreads.length && !models.length)
    return tokensLinked(text, known);
  const here: Mention[] = threads.map((runId) => ({ at: "thread", runId, name: title(runId) ?? "" }));
  const others: Mention[] = [
    ...computers.flatMap((id): Mention[] => {
      const name = computer(id);
      return name === undefined ? [] : [{ at: "computer", computer: id, name }];
    }),
    ...remoteThreads.map(
      (r): Mention => ({ at: "remote", computer: r.computer, runId: r.runId, name: r.title }),
    ),
  ];
  const asked = models.map((m): Mention => ({ at: "model", ...m, kind: kind(m.backend) }));
  const drawn = new Set<Mention>();
  // Their own names first, longest first, since one may hold a `"`.
  const names = [...others, ...here, ...asked]
    .flatMap((m) => (m.name ? [m.name] : []))
    .sort((a, b) => b.length - a.length)
    .map((name) => `@"${name}"`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pieces = text.split(new RegExp(`(${[...names, '@"[^"]*"'].join("|")})`));
  const chips: (Mention | undefined)[] = [];
  for (let i = 1; i < pieces.length; i += 2) {
    const name = pieces[i]!.slice(2, -1);
    const model = asked.find((m) => m.name === name);
    chips[i] = take(others, (m) => m.name === name) ?? model ?? take(here, (m) => m.name === name);
    if (model && chips[i] === model) drawn.add(model);
  }
  for (let i = 1; i < pieces.length; i += 2) {
    const next = chips[i] ? undefined : here.shift();
    if (next) chips[i] = { ...next, name: next.name || pieces[i]!.slice(2, -1) };
  }
  const left = [...others, ...here, ...asked.filter((m) => !drawn.has(m))].filter((m) => m.name);
  return [
    ...left.map((m) => `${sentLink(m)} `),
    ...pieces.map((piece, i) => (chips[i] ? sentLink(chips[i]) : tokensLinked(piece, known))),
  ].join("");
}
