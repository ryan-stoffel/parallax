// The rows of an orchestrator's chat (chat.ts), in the look every chat has.
import { t } from "i18next";
import { ArrowUp, ChevronRight, Reply, X } from "lucide-react";
import { createContext, Fragment, useContext, useState, type ReactNode } from "react";

import { partText, plainSaid, type ChatRow, type SaidPart, type Suggested } from "./chat";
import { MarkdownText, MetaButton, PromptMeta } from "./AgentChat";
import { threadOf } from "./ConversationRows";
import type { NamedThread } from "./conversation";
import { plainTitle } from "./childThreads";
import { FileCards } from "./FileCards";
import { ForkButton } from "./Fork";
import { dayLabel, locale } from "./locale";
import { clockOptions } from "./prefs";
import { RunStateIcon } from "./RunState";
import { lookOf, ThreadLinksContext, ThreadNameChip } from "./threadContext";

/** A message's bubble, the same for the user's and the orchestrator's, but for its color. */
export const bubble =
  "max-w-[85%] min-w-0 rounded-xl bg-selected px-3.5 py-2 text-reading leading-relaxed wrap-break-word";

/** What the user can do with a message in an orchestrator's chat, besides what every chat has. */
export interface ChatActions {
  /** Starts a reply to what it said in `key`. */
  reply: (to: { key: string; text: string }) => void;
}
export const ChatActionsContext = createContext<ChatActions | undefined>(undefined);

/** Scrolls the chat to a message, by its key, and points it out. */
export const JumpContext = createContext<((key: string) => void) | undefined>(undefined);

/** "Today at 8:13 AM", or "Dec 3 at 8:13 AM". */
export const whenSaid = (at: string) =>
  t("{{day}} at {{time}}", {
    day: dayLabel(Date.parse(at), Date.now(), { month: "short", day: "numeric" }),
    time: new Date(at).toLocaleTimeString(locale(), clockOptions()),
  });

// Whether a message just came, and so comes in with a small move. One scrolled back to doesn't.
const useFresh = (at?: string) =>
  useState(() => !!at && Math.abs(Date.now() - Date.parse(at)) < 1500)[0];

/** Turns a message into plain text, with each thread under the name its chip shows. */
function usePlain() {
  const state = useContext(ThreadLinksContext)?.state;
  return (text: string) =>
    plainSaid(text, (run) => {
      const look = lookOf(state, run);
      return look.known ? plainTitle(look.title) : undefined;
    });
}

/** A thread in a line of the chat's own words, as the chip every thread has, which opens it. */
function ThreadName({ thread }: { thread: NamedThread }) {
  const { title, open } = threadOf(useContext(ThreadLinksContext), thread);
  return <ThreadNameChip run={thread.run} saved={title} onOpen={open} />;
}

/** Over the user's answer to one of its threads: which one it went to. */
export function ToThread({ run }: { run: string }) {
  return (
    <span className="mr-1 max-w-[85%] truncate text-body text-muted-foreground">
      {t("To")} <ThreadName thread={{ run }} />
    </span>
  );
}

// How many threads it names before they fold behind a count.
const named = 2;

/** The threads a message started, on one line: by name when they're few, else a count that opens. */
function Started({ threads }: { threads: readonly NamedThread[] }) {
  const [open, setOpen] = useState(false);
  const links = useContext(ThreadLinksContext);
  if (threads.length <= named)
    return (
      <p className="px-1 pt-0.5 text-body leading-relaxed text-muted-foreground">
        {t("Started")}{" "}
        {threads.map((thread, i) => (
          <Fragment key={thread.run}>
            {i > 0 && ` ${t("and")} `}
            <ThreadName thread={thread} />
          </Fragment>
        ))}
      </p>
    );
  return (
    <div className="flex max-w-full flex-col items-start px-1 pt-0.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group/started flex h-6 items-center gap-1 rounded-sm text-body text-muted-foreground transition-colors hover:text-foreground"
      >
        {t("Started {{count}} threads", { count: threads.length })}
        <ChevronRight
          aria-hidden
          className="size-3.5 transition-transform duration-150 group-aria-expanded/started:rotate-90"
        />
      </button>
      {open && (
        <ul className="mt-1 flex max-w-full flex-col">
          {threads.map((thread) => {
            const { title, state, open } = threadOf(links, thread);
            return (
              <li key={thread.run}>
                <button
                  type="button"
                  disabled={!open}
                  onClick={open}
                  className="flex h-7 max-w-full min-w-0 items-center gap-2.5 rounded-sm text-body text-muted-foreground transition-colors enabled:hover:text-foreground"
                >
                  <span className="grid size-4 shrink-0 place-items-center [&_svg]:size-3.5">
                    <RunStateIcon state={state ?? "done"} />
                  </span>
                  <span className="min-w-0 truncate">{title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * What the orchestrator says in one go, each message in a bubble as the user's are, with the files it
 * presents as the cards every chat has. Each has its own time and buttons on hover: under the last,
 * and beside the others, which sit close together.
 */
export function SaidRow({
  row,
  forkable,
}: {
  row: Extract<ChatRow, { kind: "said" }>;
  forkable?: boolean;
}) {
  const { parts } = row;
  return (
    <div className="chat-said flex flex-col items-start">
      {parts.map((part, i) =>
        "threads" in part ? (
          <Started key={part.key} threads={part.threads} />
        ) : (
          <Said
            key={part.key}
            part={part}
            up={"text" in (parts[i - 1] ?? {})}
            down={"text" in (parts[i + 1] ?? {})}
            last={i === parts.length - 1}
            fork={forkable && <ForkButton turnId={row.turnId} />}
          />
        ),
      )}
      {/* The room a message's buttons take under it. */}
      {"threads" in (parts.at(-1) ?? {}) && <div className="h-4" />}
    </div>
  );
}

function Said({
  part,
  up,
  down,
  last,
  fork,
}: {
  part: Exclude<SaidPart, { threads: NamedThread[] }>;
  /** Whether another of its messages is right over it, and right under. */
  up: boolean;
  down: boolean;
  last: boolean;
  fork: ReactNode;
}) {
  const hostId = useContext(ThreadLinksContext)?.hostId;
  const chat = useContext(ChatActionsContext);
  const fresh = useFresh(part.at);
  const plain = usePlain();
  const files = "files" in part;
  return (
    <div
      data-fresh={fresh || undefined}
      className={`group/prompt flex w-full flex-col items-start ${last ? "gap-1" : files ? "" : "chat-beside"}`}
    >
      {files ? (
        hostId && (
          <div data-message={part.key} className="chat-files w-full max-w-[85%]">
            <FileCards hostId={hostId} item={part.key} files={part.files} />
          </div>
        )
      ) : (
        <div
          data-message={part.key}
          data-long={isLong(part.text) || undefined}
          data-up={up || undefined}
          data-down={down || undefined}
          className={`chat-them ${bubble}`}
        >
          <MarkdownText text={asTyped(part.text)} />
        </div>
      )}
      {(last || !files) && (
        <PromptMeta
          when={part.at && whenSaid(part.at)}
          at={part.at}
          text={files ? undefined : plain(partText(part))}
          fork={fork}
        >
          {chat && (
            <MetaButton
              label={t("Reply")}
              onClick={() => chat.reply({ key: part.key, text: partText(part) })}
            >
              <Reply />
            </MetaButton>
          )}
        </PromptMeta>
      )}
    </div>
  );
}

/** Over a reply of the user's: the message it's to, as a smaller gray bubble that goes there. */
export function Quote({ quote: { key, text } }: { quote: { key?: string; text: string } }) {
  const jump = useContext(JumpContext);
  const plain = usePlain();
  return (
    <button
      type="button"
      // One from before a fresh session, or not loaded, has nowhere to go.
      disabled={!key}
      title={key && t("Go to this message")}
      onClick={() => key && jump?.(key)}
      className="chat-quote mr-1.5 max-w-[min(85%,30rem)]"
    >
      <span className="line-clamp-2">{oneLine(plain(text)) || t("Earlier message")}</span>
    </button>
  );
}

/** A message's text on one line, without Markdown's marks. */
const oneLine = (text: string) =>
  text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** A message with its line breaks kept, as a person's would be, where Markdown would run two lines together. */
const asTyped = (text: string) =>
  text
    .split(/(^```[\s\S]*?^```)/m)
    .map((part, i) =>
      i % 2 ? part : part.replace(/(\S)\n(?!\s*(?:$|\n|[-*+] |\d+[.)] |[|>#]|```))/g, "$1  \n"),
    )
    .join("");

/** Whether a message has parts, such as lists or tables, and so gets more room around it. */
const isLong = (text: string) => text.trim().includes("\n");

/**
 * On top of the composer, as part of it: what the user could answer, which clicking sends. Off the
 * chat itself, where it read as something already said.
 */
export function SuggestionsTray({
  suggested: { about, replies },
  onSend,
}: {
  suggested: Suggested;
  onSend: (text: string) => void;
}) {
  const own = useContext(ThreadLinksContext)?.own;
  return (
    <div role="group" aria-label={t("Suggested replies")} className="chat-tray">
      <span className="shrink-0 text-meta text-muted-foreground">{t("Suggested")}</span>
      <div className="flex min-w-0 flex-wrap gap-1.5">
        {replies.map((text) => (
          <button
            key={text}
            type="button"
            title={t("Send “{{text}}”", { text })}
            // To the question its thread waits on, or to the orchestrator itself.
            onClick={() => {
              if (!about || !own?.answer?.(about, text)) onSend(text);
            }}
            className="chat-suggestion"
          >
            <span className="min-w-0 truncate">{text}</span>
            <ArrowUp aria-hidden />
          </button>
        ))}
      </div>
    </div>
  );
}

/** Over the composer: the message the user is replying to, as it will show over the reply. */
export function ReplyTray({ text, onClose }: { text: string; onClose: () => void }) {
  const plain = usePlain();
  return (
    <div role="group" aria-label={t("Replying to")} className="chat-replying">
      <div className="chat-quote max-w-full">
        <span className="min-w-0 truncate">{oneLine(plain(text))}</span>
        <button type="button" aria-label={t("Don't reply to this")} onClick={onClose}>
          <X aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** "Today at 8:13 AM" or "Monday, Nov 16 at 8:13 AM", where the talk picks up again. */
export function TimeRow({ at }: { at: string }) {
  const time = Date.parse(at);
  return (
    <div className="chat-time">
      <time dateTime={at}>
        <b>{dayLabel(time, Date.now(), { weekday: "long", month: "short", day: "numeric" })}</b>{" "}
        {new Date(at).toLocaleTimeString(locale(), clockOptions())}
      </time>
    </div>
  );
}

/** It's reading, thinking, or writing, or only its `threads` work, which opens their list. */
export function TypingRow({ threads }: { threads?: number }) {
  const links = useContext(ThreadLinksContext);
  const dots = (
    <span aria-hidden className="chat-dots">
      <i />
      <i />
      <i />
    </span>
  );
  if (threads)
    return (
      <button
        type="button"
        onClick={links?.own?.showAll}
        className="flex h-6 items-center rounded-sm px-1 text-body text-muted-foreground hover:text-foreground"
      >
        {t("{{count}} threads working", {
          count: threads,
          defaultValue_one: "{{count}} thread working",
        })}
      </button>
    );
  return (
    <div
      role="status"
      className={`${bubble} flex w-fit items-center gap-2.5 text-muted-foreground`}
    >
      {dots}
      {t("Working")}
    </div>
  );
}
