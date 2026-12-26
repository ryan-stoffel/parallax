// An orchestrator's card in the sidebar (0113): the edges of its open threads stack under it, so how
// much it has going shows at a glance, and one line under its name says what they ask of the user.
import { t } from "i18next";
import { CircleAlert, Eye, MessageCircleQuestion, Plus } from "lucide-react";
import { useEffect, useState, type HTMLAttributes, type ReactNode } from "react";

import type { Attention } from "./attention";
import { DoneMark, WorkingFor, WorkingMark } from "./AttentionMark";
import { openGroups, type OpenThread } from "./childThreads";
import { watchTools } from "./RowCard";

/** Where a card stands while a thread is dragged. */
export type HandDrop = "ready" | "over" | "took" | "no";

/** The most cards that show under one, past which the edges are too many to tell apart. */
const mostCards = 4;

/** What a card's line says: a mark, then up to two clauses. */
export interface StackState {
  mark?: ReactNode;
  /** The most urgent thing. */
  first: ReactNode;
  /** The next, left out whole where it doesn't fit. */
  rest?: string | undefined;
  /** How many threads `first` counts, which a compact row shows for the line. */
  count?: number;
  /** What a compact row shows where there's no count: a time. */
  brief?: string | undefined;
  /** `first` in a word or two, for the end of the card's top line. */
  short?: ReactNode;
  /** `act` when it waits on the user, in the warning color; `quiet` when nothing is going on. */
  tone?: "act" | "quiet";
}

/** The mark of a group of open threads. */
export function GroupMark({ group }: { group: OpenThread["group"] }) {
  switch (group) {
    case "waiting":
      return <MessageCircleQuestion aria-hidden className="text-warning" />;
    case "failed":
      return <CircleAlert aria-hidden className="text-danger" />;
    case "working":
      return <WorkingMark />;
    case "ready":
      return <DoneMark animate={false} />;
  }
}

/** "2 threads working", for `count` threads of `group`. */
const threadsClause = (group: OpenThread["group"], count: number) =>
  ({
    waiting: () =>
      t("{{count}} threads need you", { count, defaultValue_one: "{{count}} thread needs you" }),
    failed: () =>
      t("{{count}} threads failed", { count, defaultValue_one: "{{count}} thread failed" }),
    working: () =>
      t("{{count}} threads working", { count, defaultValue_one: "{{count}} thread working" }),
    ready: () =>
      t("{{count}} threads to review", { count, defaultValue_one: "{{count}} thread to review" }),
  })[group]();

/** "2 need you", for the end of a card's top line. */
const briefClause = (group: OpenThread["group"], count: number) =>
  ({
    waiting: () => t("{{count}} need you", { count, defaultValue_one: "{{count}} needs you" }),
    failed: () => t("{{count}} failed", { count }),
    working: () => t("{{count}} working", { count }),
    ready: () => t("{{count}} to review", { count }),
  })[group]();

/** "2 working", where the clause before it already said threads. */
const shortClause = (group: OpenThread["group"], count: number) =>
  ({
    waiting: () => threadsClause("waiting", count),
    failed: () => t("{{count}} failed", { count }),
    working: () => t("{{count}} working", { count }),
    ready: () => t("{{count}} to review", { count }),
  })[group]();

/**
 * What an orchestrator's card says, most urgent first: that it waits on the user, or its threads do;
 * what failed; what's working; what's there to review; or with none of those, `idle`, such as its
 * repo. It never says how many threads aren't doing something.
 */
export function stackState({
  own,
  open,
  since,
  later,
  idle,
}: {
  /** Its own chat's attention, apart from its threads'. */
  own: Attention;
  open: readonly OpenThread[];
  /** When the user last sent it a message, for how long it has worked. */
  since?: string | undefined;
  /** When its snooze ends or its usage limit resets, which comes before anything but a request. */
  later?: Pick<StackState, "mark" | "first" | "brief"> | undefined;
  idle: Pick<StackState, "mark" | "first" | "tone">;
}): StackState {
  const counts = openGroups.flatMap((group) => {
    const count = open.filter((o) => o.group === group).length;
    return count ? [{ group, count }] : [];
  });
  const [most, next] = counts;
  const all = most && threadsClause(most.group, most.count);
  if (own === "needsYou")
    return {
      mark: <GroupMark group="waiting" />,
      first: t("Needs you"),
      rest:
        most?.group === "waiting"
          ? t("{{count}} threads too", {
              count: most.count,
              defaultValue_one: "{{count}} thread too",
            })
          : all,
      tone: "act",
    };
  if (later && most?.group !== "waiting") return { ...later, rest: all };
  if (own === "failed" && most?.group !== "waiting")
    return { mark: <GroupMark group="failed" />, first: t("Failed"), rest: all };
  if (most && (most.group !== "ready" || own === "settled" || own === "done"))
    return {
      mark: <GroupMark group={most.group} />,
      first: all,
      short: briefClause(most.group, most.count),
      rest: next && shortClause(next.group, next.count),
      count: most.count,
      ...(most.group === "waiting" && { tone: "act" as const }),
    };
  switch (own) {
    case "working":
      return {
        mark: <WorkingMark />,
        first: since ? <WorkingFor since={since} /> : t("Working"),
        rest: all,
      };
    case "waiting":
    case "monitoring":
      return {
        mark: <Eye aria-hidden className="text-working" />,
        first: own === "monitoring" ? t("Monitoring") : t("Waiting"),
        rest: all,
      };
    case "done":
      return {
        mark: <GroupMark group="ready" />,
        first: t("Done", { context: "thread status" }),
      };
    default:
      return idle;
  }
}

/**
 * The cards under one, `count` of them: when the count changes, those at the back slide out from
 * under it or back in, and the rest stay put. Nothing moves when the row first shows.
 */
function useCards(count: number) {
  const [shown, setShown] = useState(count);
  // The count before the last change, while the cards between the two slide.
  const [from, setFrom] = useState(count);
  if (shown !== count) {
    setShown(count);
    setFrom(shown);
  }
  useEffect(() => {
    if (from === count) return;
    const timer = window.setTimeout(() => setFrom(count), 300);
    return () => window.clearTimeout(timer);
  }, [from, count]);
  return Array.from({ length: Math.max(count, from) }, (_, i) => ({
    n: i + 1,
    move: i >= count ? "out" : i >= from ? "in" : undefined,
  }));
}

/**
 * An orchestrator's row: a card with its chosen icon and its name, then `state`, over one card per
 * open thread, up to four. Its pile keeps one height while anything is open, so the list moves only
 * when the first thread opens and the last is read. A compact row is one line, with at most two cards
 * under it. The rest is as `RowCard`'s: `age` shows at the end of the first line until its `actions`
 * take the place, and the list's keys, slides, and drags find it by the same attributes.
 */
export function StackCard({
  rowKey,
  place,
  device,
  logos,
  drop,
  look,
  icon,
  title,
  state,
  open,
  age,
  badge,
  dim = false,
  selected = false,
  picked = false,
  outlined = false,
  flash = false,
  faded = false,
  editing = false,
  before,
  li,
  main,
  actions,
  trailing,
  children,
}: {
  rowKey: string;
  /** Where it works, on its top line, its computer, and its threads' providers. */
  place?: ReactNode;
  device?: ReactNode;
  logos?: ReactNode;
  /**
   * While a thread is dragged: `ready` when this one could take it, `over` while it would, and
   * `took` for a moment once it has.
   */
  drop?: HandDrop | undefined;
  /** One line, or less padding, as `RowCard`'s compact and dense. */
  look?: "compact" | "dense" | undefined;
  icon: ReactNode;
  title: ReactNode;
  state: StackState;
  /** How many of its threads are open. */
  open: number;
  /** How long ago it was last active, shown while nothing is going on. */
  age: ReactNode;
  /** Its Mod+number badge, in place of its age. */
  badge?: ReactNode;
  /** Whether its name is quieter, with nothing going on. */
  dim?: boolean;
  selected?: boolean;
  picked?: boolean;
  /** Whether it holds an unsent message. */
  outlined?: boolean;
  flash?: boolean;
  faded?: boolean;
  editing?: boolean;
  before?: ReactNode;
  li?: HTMLAttributes<HTMLLIElement>;
  main?: HTMLAttributes<HTMLElement> & { draggable?: boolean };
  actions?: ReactNode;
  trailing?: ReactNode;
  children?: ReactNode;
}) {
  const compact = look === "compact";
  const count = Math.min(open, compact ? 2 : mostCards);
  const cards = useCards(count);
  const Main = editing ? "div" : "button";
  const idle = open === 0 && state.tone === "quiet";
  // The name's line keeps clear of the pin always, and of the actions on hover.
  const clear = editing
    ? ""
    : `${trailing ? "pr-6" : ""} ${actions ? "group-hover/row:pr-(--row-tools,8.5rem) group-has-[:focus-visible]/row:pr-(--row-tools,8.5rem)" : ""}`;
  const atEnd = `shrink-0 text-meta ${actions ? "group-has-[:focus-visible]/row:hidden group-hover/row:hidden" : ""}`;
  const color = state.tone === "act" ? "text-warning" : "";
  const name = (
    <span
      data-title
      className={`row-title min-w-0 flex-1 truncate text-body font-medium transition-colors ${selected || !dim ? "text-foreground" : "text-foreground/80 group-hover/row:text-foreground"}`}
    >
      {title}
    </span>
  );
  return (
    <li
      data-kind="orchestrator"
      data-flip={rowKey}
      data-live={open > 0 ? "" : undefined}
      data-cards={count}
      data-drop={drop}
      {...li}
      className={`stack group/row ${compact ? "stack-compact" : look === "dense" ? "stack-dense" : ""} ${picked ? "stack-picked" : selected ? "stack-selected" : ""} ${outlined ? "stack-outlined" : ""} ${flash ? "stack-flash" : ""} transition-opacity duration-100 ${faded ? "opacity-40" : ""}`}
    >
      {before}
      <Main
        {...(!editing && { type: "button" as const })}
        aria-current={selected ? "page" : undefined}
        data-row={rowKey}
        data-kind="orchestrator"
        {...main}
        className="stack-face flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 text-left -outline-offset-2"
      >
        {compact ? (
          <span className={`flex h-5 w-full items-center gap-2 ${clear}`}>
            <span className="grid size-4 shrink-0 place-items-center [&_svg]:size-4">{icon}</span>
            {name}
            {badge ? (
              <span className={atEnd}>{badge}</span>
            ) : idle ? (
              <span className={`${atEnd} stack-quiet`}>{age}</span>
            ) : (
              <span
                data-status
                className={`${atEnd} flex items-center gap-1 tabular-nums [&_svg]:size-3.5 ${color || "font-medium text-muted-foreground"}`}
              >
                {state.mark}
                <span aria-hidden>{state.count ?? state.brief}</span>
                <span className="sr-only">
                  {state.first}
                  {state.rest && `, ${state.rest}`}
                </span>
              </span>
            )}
          </span>
        ) : (
          <>
            <span
              className={`flex h-4.5 w-full items-center gap-1.5 text-meta text-muted-foreground ${clear}`}
            >
              <span className="grid size-4 shrink-0 place-items-center [&_svg]:size-4">{icon}</span>
              <span className="min-w-0 flex-1 truncate">{place}</span>
              <span
                data-status
                className={`${atEnd} stack-status flex items-center gap-1 tabular-nums [&_svg]:size-3.5 ${idle ? "stack-quiet" : color}`}
              >
                {badge ??
                  (idle ? (
                    age
                  ) : (
                    <>
                      {state.mark}
                      <span aria-hidden>{state.short ?? state.first}</span>
                      <span className="sr-only">
                        {state.first}
                        {state.rest && `, ${state.rest}`}
                      </span>
                    </>
                  ))}
              </span>
            </span>
            <span className="flex h-5 w-full items-center">{name}</span>
            <span className="flex h-4.5 w-full items-center gap-2 text-meta text-muted-foreground">
              {device}
              <span className="stack-logos ml-auto flex shrink-0 items-center gap-[5px]">
                {logos}
              </span>
            </span>
          </>
        )}
        {drop && drop !== "took" && (
          <span aria-hidden className="stack-plus">
            <Plus strokeWidth={2.5} />
          </span>
        )}
      </Main>
      {cards.map(({ n, move }) => (
        <span key={n} aria-hidden data-card={move ?? "still"} className={`stack-back stack-${n}`} />
      ))}
      {(actions || trailing) && (
        <div
          ref={watchTools}
          className={`stack-tools absolute right-1 z-20 flex items-center gap-0.5 [&_button]:cursor-pointer ${editing ? "hidden" : ""}`}
        >
          {actions && (
            <div className="stack-actions flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-has-[:focus-visible]/row:opacity-100 group-hover/row:opacity-100">
              {actions}
            </div>
          )}
          {trailing}
        </div>
      )}
      {children}
    </li>
  );
}
