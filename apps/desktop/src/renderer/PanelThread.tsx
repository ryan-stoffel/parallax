import { t } from "i18next";
import { ChevronRight, GitBranch, PanelLeftOpen } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import type { AgentRun } from "../protocol/generated/protocol";
import { shortBranch } from "./attention";
import { useShortcutLabel } from "./keybindings";
import { RunStateIcon, runState, runStateLabel } from "./RunState";
import { IconButton } from "./ui";

/**
 * How long a thread is in front before its news is read. A permission request's inbox item can get
 * here before the request does, which says it's still waiting.
 */
const READ_AFTER_MS = 1000;

/**
 * One of an orchestrator's threads, open in its Threads tab beside the orchestrator's own chat
 * (0112): Threads, which goes back to the list, then the thread's title and what can be done with
 * it, over its chat. `shown` says whether its tab is in front, which `onShown` passes on, and
 * `news` is read while it is.
 */
export function PanelThread({
  title,
  status,
  shown,
  onShown,
  news,
  onRead,
  onBack,
  onOpenMain,
  buttons,
  bodyRef,
  children,
}: {
  title: string;
  /** How it stands and what it works on, on a line under its title. */
  status?: ReactNode;
  shown: boolean;
  /** Told whether its tab is in front, before it draws, and that it isn't once it closes. */
  onShown: (shown: boolean) => void;
  /** Its unread inbox items, read once it's been in front a moment with no dialog over it. */
  news: readonly string[];
  onRead: (ids: string[]) => void;
  onBack: () => void;
  /** Opens it in the main pane, as an ordinary thread. */
  onOpenMain: () => void;
  /** More of the thread's buttons, such as Thread details. */
  buttons?: ReactNode;
  bodyRef?: (element: HTMLElement | null) => void;
  children: ReactNode;
}) {
  const keys = useShortcutLabel("parentThread");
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
      <header className="shrink-0 border-b border-border py-2.5 pr-2.5 pl-2.5">
        <div className="flex h-7 items-center gap-0.5">
          <nav aria-label={t("Breadcrumb")} className="flex min-w-0 flex-1 items-center">
            <button
              ref={back}
              type="button"
              onClick={onBack}
              title={t("Back to threads")}
              data-keys={keys}
              className="h-7 shrink-0 rounded-md px-1.5 text-reading text-muted-foreground hover:bg-hover hover:text-foreground"
            >
              {t("Threads")}
            </button>
            <ChevronRight aria-hidden className="mx-0.5 size-4 shrink-0 text-faint-foreground" />
            <span
              aria-current="page"
              title={title}
              className="truncate px-1 text-reading font-semibold"
            >
              {title}
            </span>
          </nav>
          {buttons}
          <IconButton label={t("Open in the main pane")} onClick={onOpenMain}>
            <PanelLeftOpen />
          </IconButton>
        </div>
        {status && (
          <div className="mt-0.5 flex min-w-0 items-center gap-3 px-1.5 text-meta text-muted-foreground">
            {status}
          </div>
        )}
      </header>
      <div ref={bodyRef} className="relative flex min-h-0 flex-1">
        {children}
      </div>
    </section>
  );
}

/** The line under an open thread's title: its state, where `asks` is what it waits on, and branch. */
export function ThreadStatus({ run, asks }: { run: AgentRun; asks: number }) {
  const state = runState(run, asks);
  return (
    <>
      <span
        className={`flex shrink-0 items-center gap-1.5 [&_svg]:size-3.5 ${state === "needsYou" ? "text-warning" : ""}`}
      >
        <RunStateIcon state={state} />
        {runStateLabel(state)}
      </span>
      {run.branch && (
        <span title={run.branch} className="flex min-w-0 items-center gap-1 text-faint-foreground">
          <GitBranch aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{shortBranch(run.branch, 40)}</span>
        </span>
      )}
    </>
  );
}
