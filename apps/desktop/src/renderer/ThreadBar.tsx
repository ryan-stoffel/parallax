import { t } from "i18next";
import { GitBranch, GitPullRequestArrow, LoaderCircle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { AgentRun } from "../protocol/generated/protocol";
import { BranchName } from "./BranchName";
import { describeError, githubProblem } from "./errors";
import type { Host } from "./hosts";
import { numberOf } from "./github";
import { lookOf, repoOf } from "./pr/parts";
import { notify } from "./notifications";
import { majorityLook, type PullRequests } from "./PullRequests";
import { hostIcon } from "./RunTargetMenu";
import { subjectOf } from "./threads";
import { Menu, menuItem } from "./ui";

/** The computer a thread runs on. In a narrow box only the icon shows, and the name stays its title
 * (index.css). */
export function Computer({ host }: { host: Host }) {
  return (
    <span className="composer-item" title={host.name}>
      {hostIcon(host)}
      <span className="composer-host truncate">{host.name}</span>
    </span>
  );
}

/** The branch it's on, after its icon. */
export function Branch({ name, title }: { name: string; title: string }) {
  return (
    <span className="composer-branch-room">
      <span className="composer-item composer-branch" title={title}>
        <GitBranch aria-hidden />
        <BranchName name={name} />
      </span>
    </span>
  );
}

/** A pull request's or several's place in the line: the state's icon in its color, then `label`. */
const mark = (look: ReturnType<typeof lookOf>, label: string) => (
  <>
    <look.Icon aria-hidden className={look.color} />
    <span className="tabular-nums">{label}</span>
  </>
);

/** How long the pointer rests on `+N` before its list opens, and is off both before it closes. */
const openDelay = 90;
const closeDelay = 180;

/**
 * A thread's several pull requests, as how many: the icon of most of them, and `+N`. Resting on it,
 * clicking it, or Enter lists each one, newest first, as its state's icon, number, and title, which
 * opens as the thread's other PR links do. Clicked, the list stays until it's closed.
 */
export function PullRequestsMenu({
  urls,
  prs,
  onOpen,
}: {
  urls: readonly string[];
  prs?: PullRequests;
  /** Opens one in the app, where a link wouldn't. */
  onOpen?: (url: string) => void;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Open only because the pointer rests on it.
  const peeking = useRef(false);
  const [open, setOpen] = useState(false);
  // Before the page sees it: focus may still be in the composer, whose own Esc keeps the browser from
  // closing the list, and would stop the run.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      menu.current?.hidePopover();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const after = (ms: number, act: () => void) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(act, ms);
  };
  const focusFirst = () => menu.current?.querySelector<HTMLElement>("a")?.focus();
  return (
    <span
      className="flex shrink-0"
      onPointerEnter={(e) => {
        clearTimeout(timer.current);
        // One menu shows at a time, so resting here doesn't close another that's open.
        if (e.pointerType === "touch" || document.querySelector("[popover='auto']:popover-open"))
          return;
        after(openDelay, () => {
          peeking.current = true;
          menu.current?.showPopover({ source: button.current ?? undefined });
        });
      }}
      onPointerLeave={() =>
        after(closeDelay, () => {
          if (peeking.current) menu.current?.hidePopover();
        })
      }
    >
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        aria-haspopup="menu"
        aria-label={t("{{count}} pull requests", {
          count: urls.length,
          defaultValue_one: "{{count}} pull request",
        })}
        // The list says more.
        data-tooltip="off"
        onClick={(e) => {
          clearTimeout(timer.current);
          if (!peeking.current) return;
          // A click on the open list's button keeps it rather than close it.
          e.preventDefault();
          peeking.current = false;
          focusFirst();
        }}
        className="composer-pr"
      >
        {mark(prs ? majorityLook(prs) : lookOf(), `+${urls.length}`)}
      </button>
      <Menu
        ref={menu}
        id={id}
        label={t("Pull requests")}
        className="composer-prs max-h-80 w-80 overflow-y-auto p-1"
        // Resting on it leaves the focus where it is.
        focus=":not(*)"
        onOpen={() => {
          setOpen(true);
          if (!peeking.current) focusFirst();
        }}
        onClose={() => {
          setOpen(false);
          peeking.current = false;
        }}
      >
        {[...urls].reverse().map((url) => {
          const pr = prs?.get(url)?.pr;
          const { Icon, color, label } = lookOf(pr);
          return (
            <a
              key={url}
              role="menuitem"
              href={url}
              title={label}
              data-tooltip="off"
              onClick={(e) => {
                menu.current?.hidePopover();
                if (!onOpen) return;
                e.preventDefault();
                onOpen(url);
              }}
              className={menuItem}
            >
              <Icon aria-hidden className={color} />
              <span className="font-medium tabular-nums">#{numberOf(url)}</span>
              <span className="min-w-0 truncate text-muted-foreground">
                {pr?.title ?? repoOf(url)}
              </span>
            </a>
          );
        })}
      </Menu>
    </span>
  );
}

/**
 * Where a thread runs, under its composer (PLX-1459), as a new thread's pickers say where it will:
 * the computer, its branch, and its pull request, as its state's icon and its number, which opens in
 * the app as the thread's other PR links do, or its several (PullRequestsMenu).
 * With none, Create PR once it has a commit (`canOpenPr`). Create PR runs `agent/openPr` and hands the pull request to `onPrOpened`; one that
 * fails for `gh` offers `onSetUpGithub` (PLX-423). `prs` reads each one's state for its color.
 */
export function ThreadBar({
  hostId,
  host,
  run,
  title,
  prs,
  canOpenPr,
  onPrOpened,
  onSetUpGithub,
}: {
  hostId: string;
  host: Host;
  run: AgentRun;
  /** The thread's title, which Create PR names the pull request after. Else, its run's. */
  title?: string;
  prs?: PullRequests;
  canOpenPr: boolean;
  onPrOpened: (url: string) => void;
  onSetUpGithub?: () => void;
}) {
  const [opening, setOpening] = useState(false);
  const urls = run.pullRequests ?? [];
  const openPr = async () => {
    setOpening(true);
    const prTitle = subjectOf(run, title);
    const answer = await window.parallax.request(hostId, "agent/openPr", {
      runId: run.id,
      title: prTitle,
    });
    setOpening(false);
    if ("result" in answer) return onPrOpened(answer.result.url);
    const short = onSetUpGithub && githubProblem(answer.error);
    notify({
      tone: "error",
      title: t("Couldn't create the pull request"),
      body: short || describeError(answer.error),
      action: short ? { label: t("Set up GitHub"), run: onSetUpGithub } : undefined,
    });
  };
  return (
    <>
      <Computer host={host} />
      {run.branch && (
        <Branch name={run.branch} title={t("Branch: {{branch}}", { branch: run.branch })} />
      )}
      {urls.length === 1 && (
        // The thread's pane opens a linked pull request in the app. Neutral in a pane that isn't
        // focused, which reads no pull requests' state.
        <a href={urls[0]} title={prs?.get(urls[0]!)?.pr?.title ?? urls[0]} className="composer-pr">
          {mark(lookOf(prs?.get(urls[0]!)?.pr), `#${numberOf(urls[0]!)}`)}
        </a>
      )}
      {urls.length > 1 && <PullRequestsMenu urls={urls} prs={prs} />}
      {urls.length === 0 && canOpenPr && (
        <button
          type="button"
          disabled={opening}
          onClick={() => void openPr()}
          className="composer-pr"
        >
          {opening ? (
            <LoaderCircle aria-hidden className="animate-spin" />
          ) : (
            <GitPullRequestArrow aria-hidden />
          )}
          {opening ? t("Creating PR…") : t("Create PR")}
        </button>
      )}
    </>
  );
}
