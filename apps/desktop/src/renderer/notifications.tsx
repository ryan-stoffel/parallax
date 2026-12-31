import { t } from "i18next";
import {
  ArrowUpRight,
  CircleAlert,
  CircleCheck,
  Info,
  LoaderCircle,
  MessageCircleQuestion,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { animate, duration, easing, reducedMotion } from "./motion";
import { behaviorPrefs } from "./prefs";

// Every notification the app shows (PLX-507): one stack of toasts in the window's top right, in
// the update toast's look. Anything can call `notify`; App draws the stack once. A message about
// what an action did goes here, not in a line under the control that ran it (PLX-930).

/** A notice's color and icon: done, waiting on the user, gone wrong, or just news. */
export type Tone = "success" | "attention" | "error" | "info";

/** A link to a page. An `icon` says where it goes, in place of the arrow that says it leaves. */
type NoticeLink = { label: string; href: string; icon?: ReactNode };

export type Notice = {
  /**
   * A notice with the same key replaces this one, as a reconnect replaces a lost connection, in
   * the same toast, so a notice can update as work goes on.
   */
  key?: string;
  tone: Tone;
  title: string;
  body?: string;
  /** The underlined link after the body: a page to open, or something to do in the app. */
  action?: NoticeLink | { label: string; run: () => void };
  /** A second page to open, as a link beside `action`. */
  secondLink?: NoticeLink;
  /**
   * Work under way: a spinner, and a bar at `percent`, or pulsing without one. `update` it by its
   * key as it goes, and replace it with another or `dismiss` it once it's done.
   */
  progress?: { percent?: number };
  /**
   * Stays until closed. Defaults to true for attention, error, and work under way, which ask
   * something of the user or aren't done.
   */
  sticky?: boolean;
  /** Also an OS notification while the window isn't focused. Clicking it runs `action`. */
  system?: boolean;
  /**
   * Runs once the user closes it. Such a notice waits for that: a newer one never pushes it out, and
   * it shows here even with these notices turned off in Settings.
   */
  onClose?: () => void;
  /**
   * When it was first shown, as `performance.now()`. It takes no click for `UNREAD_MS` from then: a
   * second click on the one before it would close it unread.
   */
  since?: number | undefined;
  /**
   * One line each under the body, for a notice about several things: its text, more about it in
   * `detail`, and its own action, if it has one. Past a few, the list scrolls.
   */
  rows?: { text: string; detail?: string; action?: { label: string; run: () => void } }[];
};

type Shown = Notice & { id: number };

/** How long a notice that isn't sticky stays. */
export const NOTICE_MS = 8000;
/** How long a notice with a `since` takes no click. */
const UNREAD_MS = 500;
/** The most notices on screen; a newer one pushes out the oldest, but none with an `onClose`. */
const MAX_SHOWN = 4;

let shown: readonly Shown[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The notices whose toast has slid in, so one that moves into or out of a dialog doesn't again. */
const entered = new Set<number>();

function set(next: readonly Shown[]) {
  shown = next;
  for (const id of entered) if (!next.some((n) => n.id === id)) entered.delete(id);
  for (const listener of listeners) listener();
}

/** `notice`'s OS notification alone, while the window isn't focused. */
export function notifySystem(notice: Notice) {
  // Settings > General turns off the OS alerts and the toasts of notices that have an OS alert.
  if (document.hasFocus() || !behaviorPrefs.get().systemNotifications) return;
  const note = new Notification(notice.title, { body: notice.body });
  note.onclick = () => {
    window.focus();
    // What removes something is for the user to choose with the notice in front of them.
    if (notice.action && "run" in notice.action && !notice.onClose) notice.action.run();
  };
}

/** Shows `notice` on top of the stack, in place of any with its key. */
export function notify(notice: Notice) {
  if (notice.system) notifySystem(notice);
  if (notice.system && !behaviorPrefs.get().inAppNotifications && !notice.onClose) return;
  // The notice it replaces keeps its toast, which only moves to the top.
  const replaced = notice.key === undefined ? undefined : shown.find((n) => n.key === notice.key);
  const kept = shown.filter((n) => n !== replaced);
  const next = [{ ...notice, id: replaced?.id ?? nextId++ }, ...kept];
  const oldest = next.length > MAX_SHOWN ? next.findLast((n) => !n.onClose) : undefined;
  set(next.filter((n) => n !== oldest));
}

/**
 * Replaces the notice with `notice`'s key in place, while it's shown: work that goes on updates its
 * notice without bringing back one the user closed.
 */
export function update(notice: Notice & { key: string }) {
  const replaced = shown.find((n) => n.key === notice.key);
  if (replaced) set(shown.map((n) => (n === replaced ? { ...notice, id: replaced.id } : n)));
}

/** Closes the notice with `key`, if one is shown, as when the work it followed is done. */
export function dismiss(key: string) {
  set(shown.filter((n) => n.key !== key));
}

const close = (id: number) => set(shown.filter((n) => n.id !== id));

/** Each tone's icon, as a toast shows it. */
const icons: Record<Tone, ReactNode> = {
  success: <CircleCheck className="size-4 shrink-0 text-added" />,
  attention: <MessageCircleQuestion className="size-4 shrink-0 text-warning" />,
  error: <CircleAlert className="size-4 shrink-0 text-danger" />,
  info: <Info className="size-4 shrink-0 text-accent" />,
};

const link =
  "inline-flex items-center gap-0.5 underline decoration-dotted underline-offset-4 hover:text-foreground";

/** A toast's link to a page, which main opens in the system browser. */
function PageLink({ label, href, icon }: NoticeLink) {
  return (
    <a href={href} className={link}>
      {icon}
      {label}
      {!icon && <ArrowUpRight className="size-3" />}
    </a>
  );
}

// A manual popover sits in the top layer, above dialogs opened before it. The stack mounts only
// while it has notices, or moves to another parent, so it shows once per mount. One that mounts in
// a dialog removed in the same commit shows once it moves out.
const show = (stack: HTMLDivElement | null) => {
  if (stack?.isConnected) stack.showPopover();
};

const isModal = (node: Node): node is HTMLDialogElement =>
  node instanceof HTMLDialogElement && node.matches(":modal");

/**
 * The modal dialog on top, such as Settings, or null. A modal makes everything outside it inert,
 * the top layer included, so the stack renders inside it to stay clickable.
 */
function useTopModal() {
  const [top, setTop] = useState<HTMLDialogElement | null>(null);
  useEffect(() => {
    // In the order they opened, which is the top layer's: the last is on top.
    let open = [...document.querySelectorAll("dialog")].filter(isModal);
    const sync = (records: MutationRecord[] = []) => {
      for (const { type, target } of records)
        if (type === "attributes" && isModal(target) && !open.includes(target)) open.push(target);
      // A dialog React removes while it's open keeps its open attribute.
      open = open.filter((d) => d.isConnected && isModal(d));
      setTop(open.at(-1) ?? null);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributeFilter: ["open"],
    });
    return () => observer.disconnect();
  }, []);
  return top;
}

/**
 * A toast's exit. The store drops a notice at once, so `notify`, `dismiss`, and the tests stay
 * synchronous; a copy of the toast stays where it was, in a top-layer popover of its own, and
 * slides out to the right. Nothing plays for a toast with no box (a test's DOM), under reduced
 * motion, or for one still on the page after the commit, as StrictMode's re-attached refs are.
 */
function leave(toast: HTMLElement) {
  // Measured now, while it's still in place; React removes it within this commit.
  const box = toast.getBoundingClientRect();
  if (!box.width || reducedMotion()) return;
  queueMicrotask(() => {
    // A toast that moved into or out of a dialog is still shown.
    const moved = document.querySelector(`[data-notice="${toast.dataset["notice"]}"]`);
    if (!toast.isConnected && !moved) slideOut(toast, box);
  });
}

function slideOut(toast: HTMLElement, box: DOMRect) {
  const ghost = toast.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("role");
  ghost.classList.remove("toast-in");
  Object.assign(ghost.style, {
    position: "fixed",
    top: `${box.top}px`,
    left: `${box.left}px`,
    width: `${box.width}px`,
  });
  const layer = document.createElement("div");
  layer.popover = "manual";
  layer.inert = true;
  layer.ariaHidden = "true";
  layer.className = "pointer-events-none inset-0 m-0 size-full border-0 bg-transparent p-0";
  layer.append(ghost);
  document.body.append(layer);
  layer.showPopover();
  const done = () => layer.remove();
  const exit = animate(ghost, [{ opacity: 1 }, { opacity: 0, translate: "16px 0" }], {
    duration: duration.fast,
    easing: easing.in,
    fill: "forwards",
  });
  if (exit) exit.finished.then(done, done);
  else done();
}

// A toast's ref: its cleanup runs as the toast goes, while it's still on screen. Stable, so a
// re-render doesn't count as leaving.
const leaveOnRemoval = (toast: HTMLDivElement) => () => leave(toast);

/** The stack of notices, newest on top. App renders it once. */
export function Notifications() {
  const list = useSyncExternalStore(subscribe, () => shown);
  const modal = useTopModal();
  if (list.length === 0) return null;
  // In Settings, the stack sits at the bottom, so a toast that stays open can't cover a page's
  // header, where its Close button and its main action are (PLX-1995). In any other dialog it
  // starts below the header: first launch has Continue at the bottom right.
  const place = !modal ? "top-16" : modal.dataset["toasts"] === "bottom" ? "bottom-4" : "top-28";
  const stack = (
    <div
      ref={show}
      popover="manual"
      role="region"
      aria-label={t("Notifications")}
      className={`inset-auto ${place} right-4 m-0 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 overflow-visible border-0 bg-transparent p-0`}
    >
      {list.map((n) => (
        <Toast key={n.id} notice={n} onClose={() => close(n.id)} />
      ))}
    </div>
  );
  return modal ? createPortal(stack, modal) : stack;
}

/**
 * One notice. One that isn't sticky closes `NOTICE_MS` after it shows, or after the pointer or
 * focus last left it.
 */
function Toast({ notice, onClose }: { notice: Shown; onClose: () => void }) {
  const { tone, title, body, action, secondLink, progress, rows } = notice;
  const sticky = notice.sticky ?? (tone === "attention" || tone === "error" || !!progress);
  const [held, setHeld] = useState(false);
  const [enter] = useState(() => !entered.has(notice.id));
  useEffect(() => {
    entered.add(notice.id);
  }, [notice.id]);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (sticky || held) return;
    const timer = window.setTimeout(() => close.current(), NOTICE_MS);
    return () => window.clearTimeout(timer);
    // A notice that replaces this one gets its own time.
  }, [sticky, held, notice]);
  const unread = () => notice.since !== undefined && performance.now() - notice.since < UNREAD_MS;
  return (
    <div
      ref={leaveOnRemoval}
      data-notice={notice.id}
      role={tone === "error" ? "alert" : "status"}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setHeld(false);
      }}
      className={`${enter ? "toast-in " : ""}relative rounded-xl border border-border bg-surface py-3 pr-9 pl-3.5 text-foreground shadow-composer`}
    >
      <div className="flex items-center gap-2 text-body font-medium">
        {progress ? (
          <LoaderCircle
            aria-hidden
            className="size-4 shrink-0 animate-spin text-muted-foreground"
          />
        ) : (
          icons[tone]
        )}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {progress?.percent !== undefined && (
          <span className="text-body font-normal text-muted-foreground tabular-nums">
            {progress.percent}%
          </span>
        )}
      </div>
      {body && (
        <p
          className={`mt-1 text-body break-words text-muted-foreground ${notice.onClose ? "" : "line-clamp-3"}`}
        >
          {body}
        </p>
      )}
      {rows && (
        <ul className="mt-1.5 flex max-h-56 flex-col gap-1 overflow-y-auto pr-1 text-body">
          {rows.map((row, i) => (
            // By place: two can share a name.
            <li key={i} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0">
                {/* Whole, on as many lines as it takes: two long names cut short can read the same. */}
                <span className="block break-words">{row.text}</span>
                {row.detail && (
                  <span className="block break-words text-muted-foreground">{row.detail}</span>
                )}
              </span>
              {row.action && (
                <button
                  type="button"
                  className={`${link} shrink-0 text-muted-foreground`}
                  onClick={() => {
                    if (unread()) return;
                    onClose();
                    row.action!.run();
                  }}
                >
                  {row.action.label}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {progress && (
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-hover">
          <div
            className={`h-full rounded-full bg-accent transition-[width] duration-500 ${progress.percent === undefined ? "w-1/4 animate-pulse" : ""}`}
            style={progress.percent === undefined ? undefined : { width: `${progress.percent}%` }}
          />
        </div>
      )}
      {(action || secondLink) && (
        <div className="mt-1 flex flex-wrap gap-x-3 text-body text-muted-foreground">
          {action &&
            ("href" in action ? (
              <PageLink {...action} />
            ) : (
              <button
                type="button"
                className={link}
                onClick={() => {
                  if (unread()) return;
                  onClose();
                  action.run();
                }}
              >
                {action.label}
              </button>
            ))}
          {secondLink && <PageLink {...secondLink} />}
        </div>
      )}
      <button
        type="button"
        aria-label={t("Close")}
        onClick={() => {
          if (unread()) return;
          onClose();
          notice.onClose?.();
        }}
        className="absolute top-2 right-2 grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}
