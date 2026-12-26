// The sidebar's row card (0094): one shell for thread, orchestrator, draft, and Project rows, and
// for the Projects page's cards.
import { Plus } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";

// One observer for every row: it keeps each row's `--row-tools` at its tools' width, so the line
// they cover on hover leaves exactly their room.
let toolsObserver: ResizeObserver | undefined;
export function watchTools(el: HTMLElement | null) {
  if (!el || typeof ResizeObserver === "undefined") return;
  toolsObserver ??= new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const width = (target as HTMLElement).offsetWidth;
      target.parentElement?.style.setProperty("--row-tools", `${width + 4}px`);
    }
  });
  toolsObserver.observe(el);
  return () => toolsObserver?.unobserve(el);
}

/**
 * A sidebar row. A card's top line is `place` (where it is) with `status` at its end, then its
 * `title`, then `details`; a `compact` row is one line of `place` (an icon), the title, and the
 * status, as is a card's first line with no place (under its repo's heading). In the top-right, `actions` show while it's hovered or focused, in place of the status,
 * and `trailing` (a pin) always shows. The line under them keeps clear of their measured width, and
 * nothing changes size on hover, so the row never reflows. `rowKey` is its `data-flip`, so it
 * slides and fades as the list changes (flip.ts), and its `data-row`, which the arrow keys and
 * focus after a change move through. `main` goes on the button that opens it, a plain box while
 * `editing` (an input can't sit in a button); `li` on the row itself. `children` follow the button,
 * as its menus. A `dense` row, as every row in the Traditional sidebar is, is a card with less padding.
 * `aside` (marks such as a provider's logo) sits at the title's end, for a row with no details line.
 * A `framed` card, as the Projects page's are, has a border and more room.
 */
export function RowCard({
  rowKey,
  kind,
  compact = false,
  dense = false,
  framed = false,
  place,
  status,
  title,
  aside,
  dim = false,
  details,
  actions,
  trailing,
  selected = false,
  picked = false,
  outlined = false,
  flash = false,
  faded = false,
  editing = false,
  before,
  li,
  main,
  children,
  corner,
  pair,
}: {
  /**
   * A thread rests on it (0114): dropped, `over` makes an orchestrator of the two, and `no` can't.
   */
  pair?: "over" | "no" | undefined;
  /** What sits at the end of a card's last line and takes clicks of its own, as its pull requests. */
  corner?: ReactNode;
  rowKey: string;
  kind: "thread" | "orchestrator" | "draft" | "project";
  compact?: boolean;
  /** Less padding, for a card in the Traditional sidebar (0094). */
  dense?: boolean;
  /** A border and more padding, for a card on a page rather than in the sidebar. */
  framed?: boolean;
  place?: ReactNode;
  status?: ReactNode;
  title: ReactNode;
  /** Marks at the title's end, as a provider's logo when the row has no details line for it. */
  aside?: ReactNode;
  /** Whether the title is quieter, as a finished thread's is until hovered or open. */
  dim?: boolean;
  details?: ReactNode;
  actions?: ReactNode;
  trailing?: ReactNode;
  selected?: boolean;
  /** One of the rows picked for a bulk action. */
  picked?: boolean;
  /** Outlined in the warning color, for an unsent prompt (PLX-887). */
  outlined?: boolean;
  /** Just finished, so it flashes once. */
  flash?: boolean;
  /** Being dragged. */
  faded?: boolean;
  editing?: boolean;
  /** Drawn first, as the line where a dragged row would land. */
  before?: ReactNode;
  li?: HTMLAttributes<HTMLLIElement>;
  main?: HTMLAttributes<HTMLElement> & { draggable?: boolean };
  children?: ReactNode;
}) {
  const Main = editing ? "div" : "button";
  const look = picked
    ? "bg-accent/14 ring-1 ring-accent/38 ring-inset"
    : selected
      ? "bg-selected text-foreground"
      : `hover:bg-hover ${outlined ? "ring-1 ring-warning ring-inset" : ""}`;
  const hover =
    "group-hover/row:pr-(--row-tools,8.5rem) group-has-[:focus-visible]/row:pr-(--row-tools,8.5rem)";
  // The line the tools sit over: clear of the trailing pin always, and of the actions on hover.
  const clear = editing ? "" : `${trailing ? "pr-6" : ""} ${actions ? hover : ""}`;
  const statusLook = `shrink-0 ${actions ? "group-has-[:focus-visible]/row:hidden group-hover/row:hidden" : ""}`;
  const titleColor = selected || !dim ? "text-foreground" : "text-muted-foreground";
  // A compact row, or a card with no place (under its repo's heading), leads with its title.
  const oneLine = compact || !place;
  const titleText = (
    <span
      data-title
      className={`row-title min-w-0 flex-1 truncate text-body transition-colors font-medium ${titleColor}`}
    >
      {title}
    </span>
  );
  const statusText = (
    <span data-status className={`text-meta text-faint-foreground ${statusLook}`}>
      {status}
    </span>
  );
  return (
    <li
      data-kind={kind}
      data-flip={rowKey}
      data-pair={pair}
      {...li}
      className={`group/row relative rounded-lg transition-[background-color,opacity] duration-100 ${look} ${framed ? "ring-1 ring-border ring-inset" : ""} ${flash ? "row-flash" : ""} ${faded ? "opacity-40" : ""}`}
    >
      {before}
      <Main
        {...(!editing && { type: "button" as const })}
        aria-current={selected ? "page" : undefined}
        data-row={rowKey}
        data-kind={kind}
        {...main}
        className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2 text-left -outline-offset-2 transition-transform duration-100 active:scale-[0.985] ${compact ? "py-[5px]" : framed ? "px-3 py-2.5" : dense ? "py-1.5" : "px-2.5 py-[9px]"}`}
      >
        {oneLine ? (
          <span className={`flex w-full items-center gap-2 ${clear}`}>
            {place}
            {titleText}
            {aside && (
              <span className="flex shrink-0 items-center gap-2 text-faint-foreground">
                {aside}
              </span>
            )}
            {statusText}
          </span>
        ) : (
          <>
            <span
              className={`flex h-4.5 w-full items-center gap-2 text-meta text-muted-foreground ${clear}`}
            >
              <span className="flex min-w-0 flex-1 items-center">{place}</span>
              {statusText}
            </span>
            {aside ? (
              <span className="flex w-full items-center gap-2">
                {titleText}
                <span className="flex shrink-0 items-center gap-2 text-faint-foreground">
                  {aside}
                </span>
              </span>
            ) : (
              titleText
            )}
          </>
        )}
        {details}
      </Main>
      {pair === "over" && (
        <span aria-hidden className="pair-plus stack-plus">
          <Plus strokeWidth={2.5} />
        </span>
      )}
      {corner && !compact && (
        <span
          className={`row-corner pointer-events-none absolute right-2.5 flex h-4.5 items-center gap-1.5 text-meta ${dense ? "top-[48px]" : "top-[51px]"}`}
        >
          {corner}
        </span>
      )}
      {(actions || trailing) && (
        <div
          ref={watchTools}
          className={`absolute ${framed ? "top-2 right-2" : "top-1 right-1"} flex items-center gap-0.5 [&_button]:cursor-pointer ${editing ? "hidden" : ""}`}
        >
          {actions && (
            <div className="flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-has-[:focus-visible]/row:opacity-100 group-hover/row:opacity-100">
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

/** A small icon button for a row's tools, as Snooze, the actions menu, a pin, or a draft's X; its icon sets its own size. */
export const rowTool =
  "grid size-5.5 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground";
