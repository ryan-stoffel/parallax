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

/** A dialog or a popover the user has open. A notification is a manual popover, which isn't one. */
const overlayOpen = () =>
  !!document.querySelector('dialog[open], [popover]:not([popover="manual"]):popover-open');

/** What a row's pills share: who waits to open, and how much room the open one takes. */
interface Row {
  /** Each pill that needs an answer and has never opened, by its way to open. */
  waiting: Set<() => void>;
  onRoom?: (height: number) => void;
}
const RowContext = createContext<Row>({ waiting: new Set() });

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
  const [waiting] = useState(() => new Set<() => void>());
  return (
    <RowContext value={{ waiting, onRoom }}>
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
 * `needsAnswer` marks what the agent waits on the user for. Its panel opens as it arrives, unless
 * the user has a dialog or another popover open, which it would close or sit inert above, and once
 * that's another pill's, as that pill goes. A click elsewhere or Esc closes it, and the pill opens
 * it again.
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
  /** Moves focus on, such as to the composer, when the pill goes with focus in it. Read once. */
  returnFocus?: () => void;
}) {
  const id = useId();
  const row = useContext(RowContext);
  const [open, setOpen] = useState(false);
  const section = useRef<HTMLElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [onGone] = useState(() => returnFocus);
  const { waiting, onRoom } = row;
  // Before it leaves the page, so focus doesn't fall to the body.
  useLayoutEffect(() => {
    const el = section.current!;
    return () => {
      if (el.contains(document.activeElement)) onGone?.();
    };
  }, [onGone]);
  useLayoutEffect(() => {
    if (!needsAnswer) return;
    const show = () => {
      if (overlayOpen()) return;
      waiting.delete(show);
      popover.current?.showPopover();
    };
    waiting.add(show);
    show();
    return () => {
      waiting.delete(show);
      // Once this one is off the page, the next that hasn't been seen takes its place.
      queueMicrotask(() => [...waiting][0]?.());
    };
  }, [needsAnswer, waiting]);
  // Esc closes the panel before the page sees it: focus may still be in the composer, where Esc
  // stops the run. Under an expanded side panel, the panel is open but unseen, and Esc is the
  // side panel's. From inside the panel, its own fields come first (`onKeyDown`).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const el = popover.current;
      if (e.key !== "Escape" || e.isComposing || !el?.checkVisibility()) return;
      if (el.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      el.hidePopover();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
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
          popover="auto"
          // Before it shows, so it never shows empty.
          onBeforeToggle={(e: ToggleEvent<HTMLDivElement>) => {
            // Not a menu's own toggle, from inside it.
            if (e.target === e.currentTarget) setOpen(e.newState === "open");
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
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
