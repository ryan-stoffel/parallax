import { t } from "i18next";
import { ChevronRight, MessageCircleQuestion } from "lucide-react";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { duration, useSeconds, WorkingMark } from "./AttentionMark";
import type { ConversationRow, NamedThread, TurnSteps } from "./conversation";
import { RunStateIcon, runState, runStateLabel, type RunState } from "./RunState";
import { ThreadLinksContext, type ThreadLinks } from "./threadContext";
import { plainTitle } from "./childThreads";
import { asksOf, titleOf } from "./threads";
import { TraceIcon, TraceLine, TraceTitle } from "./Trace";

/** What the chat's rows know of one of its threads, here or on another computer. */
export function threadOf(links: ThreadLinks | undefined, { run: id, title }: NamedThread) {
  const here = links?.state.runs[id];
  const other = here ? undefined : links?.others?.find((o) => o.state.runs[id]);
  const state = other?.state ?? links?.state;
  const run = state?.runs[id];
  const asks = state ? asksOf(state, id) + (links?.own?.asking.has(id) ? 1 : 0) : 0;
  return {
    title: plainTitle(state?.titles[id] ?? (run ? titleOf(run) : (title ?? t("Thread")))),
    state: run && runState(run, asks),
    // One archived away or on a computer that isn't connected has nothing to open.
    open: !run
      ? undefined
      : other
        ? () => links?.openOther?.(other.host.id, id)
        : () => links?.open(id),
  };
}

/** One thread as a line that opens it: its state, its title, and at its end a word on it. */
function ThreadLine({
  thread,
  word,
}: {
  thread: NamedThread;
  word?: (state?: RunState) => ReactNode;
}) {
  const links = useContext(ThreadLinksContext);
  const { title, state, open } = threadOf(links, thread);
  const current = links?.own?.open === thread.run;
  return (
    <button
      type="button"
      disabled={!open}
      aria-current={current || undefined}
      onClick={open}
      className={`flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-body enabled:hover:bg-hover ${current ? "bg-selected enabled:hover:bg-selected" : ""}`}
    >
      <span className="grid size-4 shrink-0 place-items-center [&_svg]:size-4">
        <RunStateIcon state={state ?? "done"} read={!state} />
      </span>
      <span className="min-w-0 flex-1 truncate font-medium text-foreground">{title}</span>
      <span
        className={`shrink-0 text-meta ${state === "needsYou" ? "text-warning" : "text-muted-foreground"}`}
      >
        {word ? word(state) : state && runStateLabel(state)}
      </span>
    </button>
  );
}

// How many threads show before the rest fold behind a count.
const shownThreads = 4;

/**
 * The threads one turn started (0112), each a line with its state as it is now, which opens it in
 * the side panel. Those past `shownThreads` fold unless only one would, the ones that need the user
 * or failed last, and what shows keeps the order they started in.
 */
export function ThreadsRow({ threads }: { threads: readonly NamedThread[] }) {
  const links = useContext(ThreadLinksContext);
  const [all, setAll] = useState(false);
  const urgency = (thread: NamedThread) =>
    ["working", "failed", "needsYou"].indexOf(threadOf(links, thread).state ?? "");
  const folds = threads.length > shownThreads + 1;
  const first = new Set(threads.toSorted((a, b) => urgency(b) - urgency(a)).slice(0, shownThreads));
  const shown = all || !folds ? threads : threads.filter((thread) => first.has(thread));
  const rest = threads.length - shown.length;
  return (
    <section
      aria-label={t("Threads started")}
      className="flex flex-col border-l-2 border-border py-0.5 pl-2"
    >
      {shown.map((thread) => (
        <ThreadLine key={thread.run} thread={thread} />
      ))}
      {folds && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          className="h-8 w-fit rounded-lg px-2.5 text-body text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          {all ? t("Show less") : t("Show {{count}} more", { count: rest })}
        </button>
      )}
    </section>
  );
}

/** What one of its threads told the orchestrator, in place of the message plxd sent it. */
export function NewsRow({ threads }: { threads: readonly NamedThread[] }) {
  const words = {
    finished: t("Finished"),
    failed: t("Failed"),
    stopped: t("Stopped"),
    started: t("Started"),
    asked: t("Asked a question"),
    handed: t("Handed over"),
  };
  return (
    <section aria-label={t("Thread updates")} className="flex flex-col">
      {threads.map((thread) => (
        <NewsLine key={thread.run} thread={thread} word={words[thread.what ?? "finished"]} />
      ))}
    </section>
  );
}

/** One piece of news on a line of its own, quieter than the conversation around it. */
function NewsLine({ thread, word }: { thread: NamedThread; word: string }) {
  const links = useContext(ThreadLinksContext);
  const { title, open } = threadOf(links, thread);
  // What it said then, rather than how it stands now.
  const state =
    thread.what === "asked" ? "needsYou" : thread.what === "started" ? "working" : thread.what;
  return (
    <span className="flex min-h-7 min-w-0 items-center gap-2 text-body text-muted-foreground">
      <span className="grid size-4 shrink-0 place-items-center [&_svg]:size-3.5">
        {state === "working" ? (
          <span className="size-1.5 rounded-full bg-working" />
        ) : (
          <RunStateIcon
            state={!state || state === "finished" || state === "handed" ? "done" : state}
          />
        )}
      </span>
      <button
        type="button"
        disabled={!open}
        onClick={open}
        className="min-w-0 truncate rounded-sm text-left enabled:hover:text-foreground enabled:hover:underline"
      >
        {title}
      </button>
      <span className="shrink-0 text-faint-foreground">{word}</span>
    </span>
  );
}

/** Opens or folds a turn's steps, from its answer's line, or on its own under a turn with none. */
export function StepsButton({
  steps,
  onToggle,
}: {
  steps: TurnSteps;
  onToggle: (key: string, open: boolean) => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={steps.open}
      onClick={() => onToggle(steps.turn, !steps.open)}
      className="flex h-6 items-center gap-1 rounded-md px-1.5 text-meta text-muted-foreground tabular-nums hover:bg-hover hover:text-foreground"
    >
      {steps.open
        ? t("Hide steps")
        : t("{{count}} steps", { count: steps.count, defaultValue_one: "{{count}} step" })}
      <ChevronRight
        aria-hidden
        className={`size-3 transition-transform motion-reduce:transition-none ${steps.open ? "rotate-90" : ""}`}
      />
    </button>
  );
}

/** `value`, held at least `ms` once shown, so a line that says it doesn't flicker. */
function useSteady<T>(value: T, key: string, ms = 900): { value: T; key: string } {
  const [shown, setShown] = useState({ value, key });
  const since = useRef(0);
  useEffect(() => {
    if (since.current === 0) since.current = Date.now();
    if (key === shown.key) return;
    const timer = window.setTimeout(
      () => {
        since.current = Date.now();
        setShown({ value, key });
      },
      Math.max(0, since.current + ms - Date.now()),
    );
    return () => window.clearTimeout(timer);
    // `value` is new each render; its key says when it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, shown.key, ms]);
  return shown;
}

/**
 * The end of a going turn: what the orchestrator is doing, and how long it has worked. It's one
 * line whatever it does, held long enough to read, and it opens the turn's steps.
 */
export function DoingRow({
  row,
  onToggle,
}: {
  row: Extract<ConversationRow, { kind: "doing" }>;
  onToggle: (key: string, open: boolean) => void;
}) {
  const { doing, steps } = row;
  const label = doing?.label ?? t("Waiting for you");
  const { value, key } = useSteady(
    { label, detail: doing?.detail, waits: !doing },
    `${label}\n${doing?.detail ?? ""}`,
  );
  const line = (
    <TraceLine status={value.waits ? undefined : "running"}>
      <TraceIcon>
        {value.waits ? <MessageCircleQuestion className="text-warning" /> : <WorkingMark />}
      </TraceIcon>
      {/* Read out as it changes, apart from the clock beside it, which changes every second. */}
      <span role={steps.count === 0 ? "status" : undefined} className="flex min-w-0">
        <span key={key} className="rise-in flex min-w-0 items-center gap-1.5">
          <TraceTitle className="shrink-0">{value.label}</TraceTitle>
          {value.detail && <span className="truncate text-faint-foreground">{value.detail}</span>}
        </span>
      </span>
      {row.since && <Elapsed since={row.since} />}
      {steps.count > 0 && (
        <ChevronRight
          aria-hidden
          className={`size-3.5 shrink-0 text-faint-foreground transition-transform motion-reduce:transition-none ${steps.open ? "rotate-90" : ""}`}
        />
      )}
    </TraceLine>
  );
  if (steps.count === 0) return <div>{line}</div>;
  return (
    <button
      type="button"
      aria-expanded={steps.open}
      title={steps.open ? t("Hide steps") : t("Show steps")}
      onClick={() => onToggle(steps.turn, !steps.open)}
      className="flex max-w-full min-w-0 rounded-md"
    >
      {line}
    </button>
  );
}

function Elapsed({ since }: { since: string }) {
  return (
    <span className="shrink-0 text-faint-foreground tabular-nums">
      {duration(useSeconds(since))}
    </span>
  );
}

/**
 * Under the conversation between turns, how many of its threads are working and how many wait on
 * the user, so a quiet chat still says what's under way. A click lists them.
 */
export function ThreadsWorking({
  working,
  asking,
  onClick,
}: {
  working: number;
  asking: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group -ml-2 flex h-8 w-fit max-w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-body text-muted-foreground hover:bg-hover"
    >
      <span className="grid size-4 shrink-0 place-items-center [&_svg]:size-4">
        {working > 0 ? <WorkingMark /> : <RunStateIcon state="needsYou" />}
      </span>
      <span className="flex min-w-0 items-baseline gap-1.5 truncate group-hover:text-foreground">
        {working > 0 && (
          <span>
            {t("{{count}} threads working", {
              count: working,
              defaultValue_one: "{{count}} thread working",
            })}
          </span>
        )}
        {working > 0 && asking > 0 && <span aria-hidden>·</span>}
        {asking > 0 && (
          <span className="text-warning">
            {working > 0
              ? t("{{count}} need you", { count: asking, defaultValue_one: "{{count}} needs you" })
              : t("{{count}} threads need you", {
                  count: asking,
                  defaultValue_one: "{{count}} thread needs you",
                })}
          </span>
        )}
      </span>
    </button>
  );
}
