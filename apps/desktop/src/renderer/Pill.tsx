import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ToggleEvent,
} from "react";

/** A pill's panel as a card, for content that doesn't draw its own. */
export const pillCard =
  "composer-card min-h-0 overflow-y-auto rounded-xl border border-border bg-surface text-body";

/** How many of something a pill stands for. */
export function PillCount({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-sm bg-hover px-1.5 text-meta text-foreground tabular-nums">
      {children}
    </span>
  );
}

const overlays = 'dialog[open], [popover]:not([popover="manual"]):popover-open';

/**
 * Whether something the user opened is over `el`, or would be under it: a dialog or a menu on the
 * page, or the `/`, `@`, or `#` menu of the composer `el` is over. Not a notification or another
 * thread's request, which are manual popovers.
 */
const busy = (el: HTMLElement) =>
  [...document.querySelectorAll(overlays)].some((o) => o !== el && !o.contains(el)) ||
  !!el.closest(".composer")?.querySelector(".composer-menu");

/** Whether the page shows `el`: not in a tile stacked under another, nor under a full side panel. */
const seen = (el: HTMLElement) =>
  !el.closest("[inert]") && el.checkVisibility({ visibilityProperty: true });

/** How often a request that couldn't open looks again, in ms. */
const retryMs = 150;
/** How long a request that just opened ignores a pointer's clicks, in ms. */
const freshMs = 500;
/** How far a pointer that's held still drifts, in pixels. */
const drift = 2;

/** Where the pointer last was, anywhere on the page, for a panel that opens under it. */
let pointer: { x: number; y: number } | undefined;
if (typeof window !== "undefined")
  for (const type of ["pointermove", "pointerdown"] as const)
    window.addEventListener(
      type,
      (e) => {
        pointer = { x: e.clientX, y: e.clientY };
      },
      { capture: true, passive: true },
    );

/** One that needs an answer and hasn't opened yet. */
interface Waiting {
  el: HTMLElement;
  show: () => void;
}

/** What a row's pills share, so that one panel is open at a time. */
interface Row {
  waiting: Set<Waiting>;
  /** The panel that's open. */
  open?: HTMLElement;
  /** The user closed a request, so the rest wait until one comes or goes. */
  held: boolean;
}
const RowContext = createContext<{ row: Row; onRoom?: (height: number) => void }>({
  row: { waiting: new Set(), held: false },
});

/** Opens the first request that waits, once nothing is open over the row and it's on screen. */
function openNext(row: Row) {
  const [next] = row.waiting;
  if (!next || row.open || row.held || busy(next.el) || !seen(next.el)) return;
  row.waiting.delete(next);
  next.show();
}

/**
 * The pills floating over the composer (PLX-1771): what needs the user's answer, then what the
 * thread is doing. Only the pills take the pointer, so the transcript still scrolls between them.
 * `onRoom` hears how much of what's over the row a panel that opened by itself covers, so the
 * transcript can keep its end above it.
 */
export function Pills({
  children,
  onRoom,
}: {
  children: ReactNode;
  onRoom?: (height: number) => void;
}) {
  const [row] = useState<Row>(() => ({ waiting: new Set(), held: false }));
  return (
    <RowContext value={{ row, onRoom }}>
      <div className="pills">{children}</div>
    </RowContext>
  );
}

/**
 * One thing over the composer, shown only while it's relevant: an `icon`, a `label` that's cut
 * where it's long, a `detail` such as a count, and an `action` of its own, such as Stop. With a
 * `panel`, pressing it opens the rest in a card above the row, as wide as the box; with `onClick`
 * it does that instead. The panel stays on the page while it's closed, so what's typed in it is
 * kept; one given as a function hears whether it's open.
 *
 * A row has one panel open at a time. Esc or the pill closes it, and one that only says something
 * also closes on a click elsewhere.
 *
 * `needsAnswer` marks what the agent waits on the user for. Its panel stays until it's answered,
 * Esc, or its pill: a manual popover, so each tile can have one open, under any menu or dialog. It
 * opens as it arrives, or once what's in its way is gone: a dialog, a menu, another pill's panel, or
 * whatever hides its thread. It opens under a pointer that may be pressing what was there before,
 * so each time it does, it ignores a pointer's clicks until all three are so:
 * - `freshMs` has passed, about the time it takes to see it.
 * - The pointer came to it: it moved further than `drift` from where it was as the panel opened, with
 *   no button down, and over the panel. Or a finger touched it.
 * - The click's run of clicks began on it. The second of a double-click has a `detail` of 2, however
 *   slow the system lets it be, and its first went to what was there before.
 * A key's click (`detail` 0) goes at once, since a panel's focus starts on its frame, never on a
 * button, so a key that's held down presses nothing in it.
 */
export function Pill({
  name,
  icon,
  label,
  detail,
  title,
  action,
  panel,
  onClick,
  needsAnswer = false,
  onShown,
  returnFocus,
}: {
  /** What a screen reader calls it. */
  name: string;
  icon?: ReactNode;
  label: ReactNode | ((open: boolean) => ReactNode);
  detail?: ReactNode;
  title?: string | ((open: boolean) => string);
  action?: ReactNode;
  panel?: ReactNode | ((open: boolean) => ReactNode);
  onClick?: () => void;
  needsAnswer?: boolean;
  /** After its panel opens by itself, such as to move focus in from nothing. Read once. */
  onShown?: () => void;
  /** Moves focus on, such as to the composer, when the pill goes with focus in it. Read once. */
  returnFocus?: () => void;
}) {
  const id = useId();
  const { row, onRoom } = useContext(RowContext);
  const [open, setOpen] = useState(false);
  const section = useRef<HTMLElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [onGone] = useState(() => returnFocus);
  const [shown] = useState(() => onShown);
  // When the panel opened and where the pointer was, and since then: whether the pointer left that
  // spot, whether it came over the panel after that, and whether a run of clicks began on the panel.
  const openedAt = useRef(0);
  const openedFrom = useRef<{ x: number; y: number }>(undefined);
  const left = useRef(false);
  const came = useRef(false);
  const began = useRef(false);
  // What had focus as the panel opened, which gets it back: a manual popover doesn't return it.
  const before = useRef<Element>(null);
  // Before it leaves the page, so focus doesn't fall to the body.
  useLayoutEffect(() => {
    const el = section.current!;
    return () => {
      if (el.contains(document.activeElement)) onGone?.();
    };
  }, [onGone]);
  useLayoutEffect(() => {
    if (!needsAnswer) return;
    const entry = {
      el: section.current!,
      show: () => {
        popover.current!.showPopover();
        shown?.();
      },
    };
    row.waiting.add(entry);
    row.held = false;
    openNext(row);
    // Looked at rather than listened for: a dialog that unmounts, a tile that comes to the front,
    // and a menu that closes have no event in common.
    const timer = setInterval(() => {
      if (row.waiting.has(entry)) openNext(row);
      else clearInterval(timer);
    }, retryMs);
    return () => {
      clearInterval(timer);
      row.waiting.delete(entry);
      row.held = false;
      // Once this one is off the page, the next that waits takes its place.
      queueMicrotask(() => openNext(row));
    };
  }, [needsAnswer, row, shown]);
  // A panel that leaves the page while it's open says nothing of closing, so whatever pill it is, it
  // stops holding the row, and what waits behind it opens.
  const hasPanel = !!panel;
  useLayoutEffect(() => {
    const el = popover.current;
    if (!hasPanel || !el) return;
    return () => {
      if (row.open !== el) return;
      row.open = undefined;
      setOpen(false);
      queueMicrotask(() => openNext(row));
    };
  }, [hasPanel, row]);
  const toggled = (opens: boolean) => {
    const el = popover.current!;
    if (opens) {
      if (row.open !== el) row.open?.hidePopover();
      row.open = el;
      for (const entry of row.waiting) if (entry.el === section.current) row.waiting.delete(entry);
      openedAt.current = performance.now();
      openedFrom.current = pointer;
      left.current = came.current = began.current = false;
      before.current = document.activeElement;
    } else {
      if (row.open === el) row.open = undefined;
      if (needsAnswer) row.held = true;
      if (needsAnswer && el.contains(document.activeElement)) {
        const back = before.current;
        (back instanceof HTMLElement && back.isConnected && back !== document.body
          ? back
          : section.current!.querySelector<HTMLElement>(".pill-body")!
        ).focus({ preventScroll: true });
      }
    }
    setOpen(opens);
  };
  // Esc closes the panel before the page sees it: focus may still be in the composer, where Esc
  // stops the run. It's not for the panel while its thread is out of sight or another tile has the
  // focus, while a menu or a dialog is open over it, or in a field outside the composer, such as
  // the terminal. From inside the panel, its own fields come first (`onKeyDown`).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const el = popover.current;
      if (e.key !== "Escape" || e.isComposing || !el || !seen(el) || busy(el)) return;
      const target = e.target as Element;
      if (el.contains(target)) return;
      if (el.closest("[data-pane]")?.matches(":not([data-focused])")) return;
      const field = target.closest?.("input, textarea, select, [contenteditable]");
      if (field && !el.closest(".composer")?.contains(field)) return;
      e.preventDefault();
      e.stopPropagation();
      el.hidePopover();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
  useEffect(() => {
    if (!open || !needsAnswer) return;
    const onMove = (e: PointerEvent) => {
      if (e.buttons !== 0) return;
      const from = openedFrom.current;
      if (!from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > drift) left.current = true;
      if (left.current && popover.current?.contains(e.target as Node)) came.current = true;
    };
    window.addEventListener("pointermove", onMove, { capture: true, passive: true });
    return () => window.removeEventListener("pointermove", onMove, true);
  }, [open, needsAnswer]);
  useLayoutEffect(() => {
    if (!open || !needsAnswer || !onRoom) return;
    const el = popover.current!;
    const measure = () => onRoom(el.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
      onRoom(0);
    };
  }, [open, needsAnswer, onRoom]);
  const inner = (
    <>
      {icon && (
        <span
          aria-hidden
          className={`grid shrink-0 place-items-center [&_svg]:size-4 ${needsAnswer ? "text-warning" : ""}`}
        >
          {icon}
        </span>
      )}
      <span className="min-w-0 truncate">{typeof label === "function" ? label(open) : label}</span>
      {detail && <span className="flex shrink-0 items-center gap-1.5">{detail}</span>}
    </>
  );
  const tip = typeof title === "function" ? title(open) : title;
  return (
    <section ref={section} aria-label={name} className="pill bg-surface shadow-composer">
      {panel || onClick ? (
        <button
          type="button"
          {...(panel ? { popoverTarget: id, "aria-expanded": open } : { onClick })}
          title={tip}
          className="pill-body hover:bg-hover hover:text-foreground"
        >
          {inner}
        </button>
      ) : (
        <span title={tip} className="pill-body">
          {inner}
        </span>
      )}
      {action && <span className="flex shrink-0 items-center pr-1">{action}</span>}
      {panel && (
        <div
          ref={popover}
          id={id}
          popover={needsAnswer ? "manual" : "auto"}
          // Before it shows, so it never shows empty.
          onBeforeToggle={(e: ToggleEvent<HTMLDivElement>) => {
            // Not a menu's own toggle, from inside it.
            if (e.target === e.currentTarget) toggled(e.newState === "open");
          }}
          // A finger has to come to it.
          onPointerDown={(e) => {
            if (e.pointerType === "touch") came.current = true;
          }}
          onMouseDownCapture={(e) => {
            if (e.detail <= 1) began.current = true;
          }}
          onClickCapture={(e) => {
            if (!needsAnswer || e.detail === 0) return;
            const seenFor = e.timeStamp - openedAt.current;
            if (came.current && began.current && seenFor >= freshMs) return;
            e.preventDefault();
            e.stopPropagation();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
            // A menu of the panel's own closes first.
            if (busy(popover.current!)) return;
            e.preventDefault();
            e.stopPropagation();
            popover.current?.hidePopover();
          }}
          className="pill-panel"
        >
          {typeof panel === "function" ? panel(open) : panel}
        </div>
      )}
    </section>
  );
}

/** The style of a pill's own action, such as Stop. */
export const pillAction =
  "flex h-6 items-center gap-1 rounded-full px-2 font-medium text-foreground hover:bg-hover disabled:opacity-40 [&_svg]:size-3.5";
