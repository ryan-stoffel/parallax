import { t } from "i18next";
import { ArrowLeft, ClipboardList, Ellipsis, GitBranch, PanelLeftOpen } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";

import { shortBranch } from "./attention";
import { useShortcutLabel } from "./keybindings";
import { RunStateIcon, runStateLabel, type RunState } from "./RunState";
import { toast } from "./undo";
import { Menu, menuItem } from "./ui";

/**
 * How long a thread is in front before its news is read. A permission request's inbox item can get
 * here before the request does, which says it's still waiting.
 */
const READ_AFTER_MS = 1000;

/**
 * One of an orchestrator's threads, open in its Threads tab beside the orchestrator's own chat
 * (0112): on one row, a way back to the list, how it stands, its title, and a menu of the rest
 * (0114), over its chat. `shown` says whether its tab is in front, which `onShown` passes on, and
 * `news` is read while it is.
 */
export function PanelThread({
  title,
  state,
  branch,
  shown,
  onShown,
  news,
  onRead,
  onBack,
  onOpenMain,
  onDetails,
  bodyRef,
  children,
}: {
  title: string;
  /** How it stands, as an icon before its title. */
  state?: RunState;
  branch?: string;
  shown: boolean;
  /** Told whether its tab is in front, before it draws, and that it isn't once it closes. */
  onShown: (shown: boolean) => void;
  /** Its unread inbox items, read once it's been in front a moment with no dialog over it. */
  news: readonly string[];
  onRead: (ids: string[]) => void;
  onBack: () => void;
  /** Opens it in the main pane, as an ordinary thread. */
  onOpenMain: () => void;
  /** Shows or hides Thread details. */
  onDetails: () => void;
  bodyRef?: (element: HTMLElement | null) => void;
  children: ReactNode;
}) {
  const keys = useShortcutLabel("parentThread");
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const item = (icon: ReactNode, label: string, run: () => void) => (
    <button
      type="button"
      role="menuitem"
      className={menuItem}
      onClick={() => {
        menu.current?.hidePopover();
        run();
      }}
    >
      {icon}
      {label}
    </button>
  );
  useLayoutEffect(() => {
    onShown(shown);
    return () => onShown(false);
  }, [shown, onShown]);
  // Opened from its row, which the list took the focus away with.
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (document.activeElement?.closest("[data-thread]")) back.current?.focus();
  }, []);
  const unread = shown ? news.join(" ") : "";
  useEffect(() => {
    if (!unread) return;
    const timer = setInterval(() => {
      if (document.querySelector("dialog[open]")) return;
      clearInterval(timer);
      onRead(unread.split(" "));
    }, READ_AFTER_MS);
    return () => clearInterval(timer);
    // `onRead` is new each render; the items say when there's something to read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unread]);
  return (
    <section aria-label={title} className="flex min-h-0 flex-1 flex-col">
      <header className="panel-thread-head relative z-10 flex h-12 shrink-0 items-center gap-1 pr-2.5 pl-2">
        <button
          ref={back}
          type="button"
          onClick={onBack}
          aria-label={t("Back to threads")}
          title={t("Back to threads")}
          data-keys={keys}
          className="group/back grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-selected"
        >
          <ArrowLeft
            aria-hidden
            className="size-4.5 transition-transform duration-150 group-hover/back:-translate-x-0.5 motion-reduce:transition-none"
          />
        </button>
        {state && (
          <span
            title={runStateLabel(state)}
            className="ml-1 grid size-4 shrink-0 place-items-center [&_svg]:size-4"
          >
            <RunStateIcon state={state} />
            <span className="sr-only">{runStateLabel(state)}</span>
          </span>
        )}
        <h2 title={title} className="ml-1 min-w-0 flex-1 truncate text-reading font-semibold">
          {title}
        </h2>
        <button
          type="button"
          aria-label={t("Thread menu")}
          title={t("Thread menu")}
          aria-haspopup="menu"
          popoverTarget={menuId}
          className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-hover hover:text-foreground aria-expanded:bg-hover [&_svg]:size-4"
        >
          <Ellipsis aria-hidden />
        </button>
        <Menu ref={menu} id={menuId} label={t("Thread menu")} align="end" className="w-56 p-1">
          {item(<PanelLeftOpen aria-hidden />, t("Open in the main pane"), onOpenMain)}
          {item(<ClipboardList aria-hidden />, t("Thread details"), onDetails)}
          {branch &&
            item(<GitBranch aria-hidden />, t("Copy branch name"), () => {
              void navigator.clipboard.writeText(branch);
              toast(t("Copied {{name}}", { name: shortBranch(branch, 40) }));
            })}
        </Menu>
      </header>
      <div ref={bodyRef} className="relative flex min-h-0 flex-1">
        {children}
      </div>
    </section>
  );
}
