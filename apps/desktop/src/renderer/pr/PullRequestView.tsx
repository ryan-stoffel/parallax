import { t } from "i18next";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type ToggleEvent,
} from "react";
import { Trans } from "react-i18next";

import type { RpcError } from "../../preload/bridge";
import type {
  PrComment,
  PrCommit,
  PrDiffResult,
  PrGuideResult,
  PrStatusResult,
  PrWrite,
  PullRequest,
} from "../../protocol/generated/protocol";
import { ChangesDiff, type DiffComments, type DiffFocus } from "../ChangesDiff";
import type { CommentTarget } from "../diffRows";
import { describeError, githubProblem } from "../errors";
import { shotName } from "../github";
import { icons } from "../icons";
import { Lightbox } from "../Lightbox";
import { GitHubLogo } from "../logos";
import { dismiss, notify } from "../notifications";
import { behaviorPrefs } from "../prefs";
import type { PullRequests } from "../PullRequests";
import {
  Badge,
  Button,
  ConfirmDialog,
  menuPanel,
  EmptyState,
  GroupHeading,
  IconButton,
  Menu,
  menuItem,
  SetUpGithub,
  Segmented,
  Spinner,
} from "../ui";
import type { CheckActions } from "./CheckGroup";
import { GithubMarkdown } from "./GithubMarkdown";
import { Guide } from "./Guide";
import { Reveal } from "./CheckGroup";
import { MergeBox } from "./MergeBox";
import {
  baseIssue,
  checksOf,
  guideView,
  lineBreakdown,
  threadsOf,
  more,
  type Check,
  type PrActExtra,
  type PrActionMore,
  type ThreadView,
} from "./model";
import { ago, Avatar, BranchChips, DiffStat, StateBadge } from "./parts";
import { CommentBox } from "./CommentBox";
import { CommitSuggestions } from "./CommitSuggestions";
import { ReviewButton, ReviewForm } from "./ReviewForm";
import { ReviewThread } from "./ReviewThread";
import type { SuggestionActions } from "./Suggestion";
import { useViewedFiles } from "./viewedFiles";

/** How long a read stays fresh enough that opening the view doesn't read it again. */
const FRESH_MS = 15_000;

/** How often `pr/guide` is read again while a guide is written. */
const GUIDE_POLL_MS = 4_000;

type Tab = "summary" | "guide" | "timeline" | "code";

/** The view's narrowest width as the full view, wider than any side panel opens by default. */
const FULL_VIEW_WIDTH = 900;

/**
 * One linked pull request in the side panel (PLX-1153, PLX-1182). A header that stays put: its
 * title and `#n`; its author, age, and `base ← head`; its state, size, Open in GitHub, Refresh, and
 * a … menu. Under it a segmented tab bar that stays put too: Summary (the status box with its
 * checks, reviews, and merge button, then the description, editable in place), Guide (an
 * agent-written walkthrough, PLX-1188, which plxd starts writing when the view opens), Timeline
 * (unresolved threads, the timeline, and a box to comment or review), and Code (the diff, with
 * Viewed, a file tree when wide, and review threads at their lines; and its commits). Only the
 * tab's body scrolls. It reads `pr/status` beside `pr/view` for what's required, why it
 * can't merge, and its threads, and writes through `pr/write`, where plxd has them. A screenshot
 * opens in the Lightbox with the others beside it. `onCompose` hands a message to this thread's
 * chat: sent, or put in the composer to finish.
 */
export function PullRequestView({
  url,
  prs,
  onCompose,
  onSetUpGithub,
  onBrowse,
}: {
  url: string;
  prs: PullRequests;
  onCompose: (text: string, send: boolean) => void;
  /** Opens a page in the side panel's Browser, for Open on GitHub when Settings sends it there. */
  onBrowse?: (url: string) => void;
  /** Offered when a read or action fails because `gh` is missing or signed out (PLX-423). */
  onSetUpGithub?: () => void;
}) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const closeDialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>("summary");
  // Wide enough to be the full view rather than the side panel.
  const viewRoot = useRef<HTMLDivElement>(null);
  const [fullView, setFullView] = useState(false);
  // A new tab starts at its top. Only the diff reports scrolling.
  const [diffScrolled, setDiffScrolled] = useState(false);
  useEffect(() => setDiffScrolled(false), [tab]);
  const [shots, setShots] = useState<{ images: { src: string; name: string }[]; index: number }>();
  // `for` is what it was read at, and empty once Refresh asks for GitHub's.
  const [diff, setDiff] = useState<{
    url: string;
    for: string;
    result?: PrDiffResult;
    error?: string;
  }>();
  const [codeFocus, setCodeFocus] = useState<DiffFocus>();
  const [commentTarget, setCommentTarget] = useState<{ url: string; target: CommentTarget }>();
  const [commentHasText, setCommentHasText] = useState(false);
  const closeComment = () => {
    setCommentTarget(undefined);
    setCommentHasText(false);
  };
  const [suggestionBatch, setSuggestionBatch] = useState<ReadonlySet<string>>(new Set());
  const [committing, setCommitting] = useState<readonly string[]>([]);
  const closeCommit = useCallback(() => setCommitting([]), []);
  const [guide, setGuide] = useState<{ url: string; result?: PrGuideResult; error?: string }>();
  // The guide's page, kept here so a trip to Code comes back to it. A new pull request or a new
  // guide starts at the overview.
  const [guidePage, setGuidePage] = useState(0);
  const guideHead = guide?.url === url ? guide.result?.guide?.headSha : undefined;
  useEffect(() => setGuidePage(0), [url, guideHead]);
  // Bumped by Regenerate, which the next read asks for.
  const [guideTick, setGuideTick] = useState(0);
  const regenerate = useRef(false);
  const [status, setStatus] = useState<PrStatusResult>();
  // The pull requests whose branch was deleted from here, by URL: this view outlives the Summary
  // tab, which unmounts when another opens, and shows each of a thread's pull requests in turn.
  const [branchDeleted, setBranchDeleted] = useState<ReadonlySet<string>>(new Set());
  // Bumped after a write or an action, so `pr/status` is read again.
  const [statusTick, setStatusTick] = useState(0);
  const linked = prs.get(url);
  const pr = linked?.pr;
  useLayoutEffect(() => {
    const el = viewRoot.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setFullView(el.clientWidth >= FULL_VIEW_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // The root isn't there until the pull request has been read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!pr]);
  const inBrowser = behaviorPrefs.use().openPrsIn === "browser" && !!onBrowse;
  const openOnGithub = useCallback(
    (to: string) => (inBrowser ? onBrowse?.(to) : window.open(to, "_blank", "noreferrer")),
    [inBrowser, onBrowse],
  );

  // Opening it reads it again, or sooner than its turn, unless its last read is fresh or on its way.
  const { refresh: reread, waits } = prs;
  const last = useRef(linked);
  last.current = linked;
  useEffect(() => {
    const at = last.current?.at;
    if (at ? Date.now() - Date.parse(at) > FRESH_MS : waits(url)) void reread(url);
  }, [reread, waits, url]);

  // `pr/status` when it opens, after a write, and when GitHub's copy changes.
  const readStatus = prs.status;
  const updatedAt = pr?.updatedAt;
  const checksState = pr?.checksState;
  useEffect(() => {
    if (!readStatus || !updatedAt) return;
    let live = true;
    void readStatus(url).then((read) => live && read.result && setStatus(read.result));
    return () => {
      live = false;
    };
  }, [readStatus, url, updatedAt, checksState, statusTick]);

  // `pr/diff` when Code opens and when the head or base changes, or `updatedAt` on a plxd that
  // sends no head. Naming both lets plxd answer with a diff it keeps (PLX-1855), so a read after
  // Refresh names neither.
  const readDiff = prs.diff;
  const headSha = pr?.headSha;
  const baseBranch = pr?.baseBranch;
  const diffFor = headSha ? `${headSha} ${baseBranch}` : updatedAt;
  useEffect(() => {
    if (tab !== "code" || !readDiff || !diffFor || diff?.for === diffFor) return;
    let live = true;
    const answer = diff?.for === "" ? readDiff(url) : readDiff(url, headSha, baseBranch);
    void answer.then((read) => {
      if (!live) return;
      // A failed read keeps the diff it had, and opening Code again or Refresh tries again.
      if (read.error && diff?.url === url && diff.result)
        return notify({
          key: `pr/${url}/diff`,
          tone: "error",
          title: t("Couldn't read the diff"),
          body: read.error,
        });
      dismiss(`pr/${url}/diff`);
      setDiff({ url, for: diffFor, ...read });
    });
    return () => {
      live = false;
    };
  }, [tab, readDiff, url, headSha, baseBranch, diffFor, diff]);

  // `pr/guide` when it opens and when its head moves, which starts a guide when plxd has none for
  // the head, then again every GUIDE_POLL_MS while one is written.
  const readGuide = prs.guide;
  useEffect(() => {
    if (!readGuide || !headSha) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const again = regenerate.current;
      regenerate.current = false;
      const read = await readGuide(url, headSha, again);
      if (!live) return;
      setGuide((prev) => ({
        url,
        // A failed read keeps the guide it had.
        result: read.result ?? (prev?.url === url ? prev.result : undefined),
        error: read.error && describeError(read.error),
      }));
      if (read.result?.generating) timer = setTimeout(() => void poll(), GUIDE_POLL_MS);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [readGuide, url, headSha, guideTick]);

  // Runs `fn`, closing the menu first; its error shows in a notification, with Set up GitHub when
  // `gh` is missing or signed out, until one works. Resolves to whether it worked.
  const run = async (fn: () => Promise<RpcError | undefined | void>, title: string) => {
    menu.current?.hidePopover();
    setBusy(true);
    const failed = await fn();
    setBusy(false);
    if (!failed) {
      dismiss(`pr/${url}`);
      setStatusTick((n) => n + 1);
      return true;
    }
    const short = onSetUpGithub && githubProblem(failed);
    notify({
      key: `pr/${url}`,
      tone: "error",
      title,
      body: short || describeError(failed),
      action: short ? { label: t("Set up GitHub"), run: onSetUpGithub } : undefined,
    });
    return false;
  };
  const act = (action: PrActionMore, extra?: PrActExtra) =>
    run(() => prs.act(url, action, extra), t("Couldn't update the pull request"));
  const write = prs.write
    ? (w: PrWrite) =>
        run(async () => {
          const failed = await prs.write!(url, w);
          // Waited for, so what was just written shows as its box closes.
          if (!failed) await prs.refresh(url);
          return failed;
        }, t("Couldn't write to the pull request"))
    : undefined;
  // A new head moves what a batch was read from.
  useEffect(() => setSuggestionBatch(new Set()), [url, pr && more(pr).headSha]);
  const viewedFiles = useViewedFiles({
    url,
    files: pr?.files,
    nodeId: pr && more(pr).nodeId,
    send: useMemo(() => prs.write && ((w: PrWrite) => prs.write!(url, w)), [prs.write, url]),
    onFailed: useCallback(
      (path: string, on: boolean, error: RpcError) =>
        notify({
          key: `pr/${url}/viewed`,
          tone: "error",
          title: on
            ? t("Couldn't mark {{file}} as viewed", { file: path.split("/").pop() })
            : t("Couldn't mark {{file}} as not viewed", { file: path.split("/").pop() }),
          body: describeError(error),
        }),
      [url],
    ),
  });
  const refresh = () => {
    viewedFiles.reread();
    void run(async () => {
      await prs.refresh(url);
      // After it, so plxd knows the head and base to keep the new diff under.
      setDiff((prev) => ({ url, ...prev, for: "" }));
    }, t("Couldn't read the pull request"));
  };
  const compose = (text: string, send: boolean) => {
    menu.current?.hidePopover();
    onCompose(text, send);
  };
  const copy = (text: string) => {
    menu.current?.hidePopover();
    void navigator.clipboard.writeText(text);
  };
  // A screenshot opens with the others in its description or comment.
  const showShot = (target: EventTarget) => {
    const shot = (target as Element).closest?.(".gh-markdown img[src^='https://']");
    if (!(shot instanceof HTMLImageElement)) return;
    const all = [
      ...(shot.closest(".gh-markdown") ?? shot.parentElement!).querySelectorAll<HTMLImageElement>(
        "img[src^='https://']",
      ),
    ];
    setShots({
      images: all.map((img) => ({
        src: img.currentSrc || img.src,
        name: shotName(img.src, img.alt),
      })),
      index: all.indexOf(shot),
    });
  };

  // Why it couldn't be read: `gh` missing or signed out, a short line by Set up GitHub.
  const failed = linked?.error;
  const github = onSetUpGithub && githubProblem(failed);
  const failure = failed && (github || describeError(failed));
  const setUp = github && <SetUpGithub onClick={onSetUpGithub!} />;

  if (!pr)
    return failure ? (
      <div className="grid flex-1 place-items-center pb-16">
        <EmptyState
          icon={<icons.error aria-hidden />}
          title={t("Couldn't read this pull request")}
          body={<span role="alert">{failure}</span>}
          action={
            <span className="flex items-center gap-2">
              {setUp}
              <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>
                {t("Try again")}
              </Button>
            </span>
          }
        />
      </div>
    ) : (
      <Skeleton />
    );

  const checks = checksOf(pr, status);
  const threads = threadsOf(pr, status);
  // A pending thread is only the viewer's, until sent.
  const unresolved = threads.filter((t) => !t.resolved && !t.pending);
  const open = pr.state === "open";
  const breakdown = lineBreakdown(pr)
    .map((r) => `${t(r.kind)}: +${r.additions} −${r.deletions}`)
    .join("\n");
  const fixCheck = (c: Check) =>
    compose(
      `The "${c.name}" check failed on this pull request: ${url}. Read its log with ci_failure_log, fix the cause, and push.`,
      true,
    );
  const pendingCount = threads.reduce((n, t) => n + t.comments.filter((c) => c.pending).length, 0);
  const pendingReviewId = more(pr).pendingReviewId;
  const nodeId = more(pr).nodeId;
  const commentDraftKey = `prComment/${url}`;
  const reviewDraftKey = `prReview/${url}`;
  const comments: DiffComments | undefined =
    write && nodeId && open
      ? {
          target: commentTarget?.url === url ? commentTarget.target : undefined,
          canRetarget: !commentHasText || commentTarget?.url !== url,
          onTarget: (target) => setCommentTarget({ url, target }),
          renderBox: (lines) => {
            const target = commentTarget?.target;
            return (
              target && (
                <CommentBox
                  target={target}
                  draftKey={commentDraftKey}
                  pending={!!pendingReviewId}
                  lines={lines}
                  onText={setCommentHasText}
                  onCancel={closeComment}
                  onSend={async (body, single) => {
                    const r = target.range;
                    const ok = await write({
                      kind: "addReviewComment",
                      pullRequestId: nodeId,
                      path: target.path,
                      body,
                      line: r?.end,
                      startLine: r && r.start !== r.end ? r.start : undefined,
                      side: r?.side,
                      headSha: single ? more(pr).headSha : undefined,
                    });
                    if (ok) closeComment();
                    return ok;
                  }}
                />
              )
            );
          },
        }
      : undefined;
  const commitBatch = t("Commit {{count}} suggestions", {
    count: suggestionBatch.size,
    defaultValue_one: "Commit {{count}} suggestion",
  });
  // In the side panel the form stays over the panel, under its button, not over the chat beside it.
  const fitReviewToPanel = (e: ToggleEvent<HTMLDivElement>) => {
    const form = e.currentTarget;
    if (e.newState !== "open") return;
    form.removeAttribute("style");
    const view = viewRoot.current;
    const button = form.previousElementSibling;
    if (fullView || !view || !button) return;
    const panel = view.getBoundingClientRect();
    form.style.cssText = `position: fixed; position-area: none; margin: 0; width: ${panel.width - 16}px; left: ${panel.left + 8}px; top: ${button.getBoundingClientRect().bottom + 8}px;`;
  };
  const suggestionActions: SuggestionActions = {
    blocked: !open
      ? t("This pull request is closed")
      : !more(pr).canApplySuggestions
        ? t("You can't commit to this branch")
        : undefined,
    batch: suggestionBatch,
    onCommit: (id) => setCommitting([id]),
    onToggleBatch: (id) => {
      const next = new Set(suggestionBatch);
      if (!next.delete(id)) next.add(id);
      setSuggestionBatch(next);
    },
  };
  const threadProps = (t: ThreadView) => ({
    thread: t,
    repo: pr.repo,
    onOpen: openOnGithub,
    onReply:
      write && t.id
        ? (body: string) => write({ kind: "replyToThread", reviewThreadId: t.id!, body })
        : undefined,
    onResolve:
      write && t.id
        ? () => write({ kind: "replyToThread", reviewThreadId: t.id!, resolve: true })
        : undefined,
    onEdit: write
      ? (commentId: string, body: string) => write({ kind: "editReviewComment", commentId, body })
      : undefined,
    onDelete: write
      ? (commentId: string) => write({ kind: "deleteReviewComment", commentId })
      : undefined,
    suggestions: write ? suggestionActions : undefined,
  });
  const checkActions: CheckActions = {
    onOpen: openOnGithub,
    onFix: fixCheck,
    log: prs.failureLog
      ? async (c) => {
          const read = await prs.failureLog!(url, c.name);
          if (read.error) return { error: describeError(read.error) };
          const mine = read.result?.failures.find((f) => f.name === c.name);
          return mine
            ? { result: mine }
            : { error: t("GitHub has no failed log for this check now. It may be re-running.") };
        }
      : undefined,
    onRerun: prs.actions
      ? (c) => act(c.jobId ? "rerunJob" : "rerunFailed", { jobId: c.jobId, workflowRunId: c.runId })
      : undefined,
    onRerunFailed: prs.actions
      ? (runId) => act("rerunFailed", { workflowRunId: runId })
      : undefined,
  };
  const mine = guide?.url === url ? guide : undefined;
  const guiding = guideView(mine?.result, pr.headSha, mine?.error);
  const tabs: { id: Tab; label: string; count?: ReactNode }[] = [
    { id: "summary", label: t("Summary") },
    ...(prs.guide
      ? [
          {
            id: "guide" as const,
            label: t("Guide"),
            count: mine?.result?.generating ? <Spinner size="sm" /> : undefined,
          },
        ]
      : []),
    {
      id: "timeline",
      label: t("Timeline"),
      count: <Count n={pr.comments.length + unresolved.length} />,
    },
    { id: "code", label: t("Code"), count: <Count n={pr.changedFiles} /> },
  ];

  const headerActions = (
    <>
      <IconButton
        label={linked?.at ? t("Refresh (synced {{ago}})", { ago: ago(linked.at) }) : t("Refresh")}
        disabled={busy}
        onClick={refresh}
      >
        <icons.refresh aria-hidden className={busy ? "animate-spin" : ""} />
      </IconButton>
      <IconButton
        label={t("Pull request actions")}
        aria-haspopup="menu"
        popoverTarget={`${id}-menu`}
      >
        <icons.more aria-hidden />
      </IconButton>
    </>
  );
  const openInGithub = (
    <Button
      size="sm"
      variant="outline"
      aria-label={t("Open {{pr}} on GitHub", { pr: `${pr.repo}#${pr.number}` })}
      title={t("Open {{pr}} on GitHub", { pr: `${pr.repo}#${pr.number}` })}
      onClick={() => openOnGithub(pr.url)}
      className="rounded-full pr-2.5 pl-3"
    >
      <Trans>
        Open in <GitHubLogo className="size-4" />
      </Trans>
    </Button>
  );
  const branches = (
    <BranchChips head={pr.headBranch} base={pr.baseBranch} issue={baseIssue(pr, status)} />
  );
  // In the side panel, reading code wants the room: the header folds to a line once the diff has
  // scrolled. The full view has room, so its header stays the same on every tab.
  const folded = tab === "code" && diffScrolled;
  const header = fullView ? (
    <header className="shrink-0 border-b border-border px-3 pt-4 pb-3">
      <div className="flex items-center gap-3">
        <h2 className="min-w-0 flex-1 truncate text-heading font-semibold" title={pr.title}>
          {pr.title}{" "}
          <span className="font-normal text-faint-foreground tabular-nums">#{pr.number}</span>
        </h2>
        <div className="flex shrink-0 items-center gap-2">
          {openInGithub}
          {headerActions}
        </div>
      </div>
      <div className="mt-3 flex min-w-0 items-center gap-4">
        <Tabs tab={tab} onTab={setTab} tabs={tabs} className="w-fit shrink-0 [&_[role=tab]]:px-4" />
        <div className="ml-auto flex min-w-0 items-center gap-2 text-meta text-muted-foreground">
          <StateBadge pr={pr} />
          <Avatar login={pr.author} />
          <span className="shrink-0 font-medium text-foreground">{pr.author}</span>
          {pr.createdAt && <span className="shrink-0">{ago(pr.createdAt)}</span>}
          <DiffStat added={pr.additions} removed={pr.deletions} title={breakdown || undefined} />
          <span className="flex min-w-0 pl-1">{branches}</span>
        </div>
      </div>
    </header>
  ) : (
    <header className="shrink-0 border-b border-border px-4 pt-4 pb-3">
      <div className="mx-auto max-w-3xl">
        <Reveal open={folded}>
          <div className="flex items-center gap-2">
            <StateBadge pr={pr} />
            <h2 className="min-w-0 flex-1 truncate text-body font-medium" title={pr.title}>
              {pr.title}
            </h2>
            {headerActions}
          </div>
        </Reveal>
        <Reveal open={!folded}>
          <h2
            className="line-clamp-3 text-heading leading-snug font-semibold wrap-break-word"
            title={pr.title}
          >
            {pr.title}{" "}
            <span className="font-normal text-faint-foreground tabular-nums">#{pr.number}</span>
          </h2>
          <div className="mt-2 flex min-w-0 items-center gap-2 text-body">
            <Avatar login={pr.author} />
            <span className="shrink-0 font-medium">{pr.author}</span>
            {pr.createdAt && (
              <span className="shrink-0 text-meta text-muted-foreground">{ago(pr.createdAt)}</span>
            )}
            <span className="ml-auto flex min-w-0 justify-end">{branches}</span>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <StateBadge pr={pr} />
            <DiffStat added={pr.additions} removed={pr.deletions} title={breakdown || undefined} />
            <span className="flex-1" />
            {openInGithub}
            {headerActions}
          </div>
        </Reveal>
        <Tabs tab={tab} onTab={setTab} tabs={tabs} className={folded ? "mt-2" : "mt-3"} />
      </div>
    </header>
  );
  return (
    <div
      ref={viewRoot}
      className="@container flex min-h-0 flex-1 flex-col"
      onClick={(e) => showShot(e.target)}
    >
      {header}

      {tab === "summary" && (
        <div className="min-h-0 flex-1 overflow-y-auto px-4">
          <div className="mx-auto flex max-w-3xl flex-col gap-6 py-4">
            <MergeBox
              pr={pr}
              status={status}
              checks={checks}
              checkActions={checkActions}
              actions={!!prs.actions}
              branchDeleted={branchDeleted.has(pr.url)}
              busy={busy}
              onAct={act}
              onBranchDeleted={() => setBranchDeleted((done) => new Set(done).add(pr.url))}
              onReviews={() => setTab("timeline")}
              onCommits={() => setTab("code")}
            />
            <Description pr={pr} write={write} onOpen={openOnGithub} />
            {pr.labels.length > 0 && (
              <section aria-label={t("Labels")} className="flex flex-wrap gap-1">
                {pr.labels.map((l) => (
                  <Badge key={l} shape="pill">
                    {l}
                  </Badge>
                ))}
              </section>
            )}
          </div>
        </div>
      )}

      {tab === "guide" && (
        <Guide
          view={guiding}
          page={guidePage}
          onPage={setGuidePage}
          onOpen={(h) => {
            setCodeFocus({ path: h.path, line: h.start, end: h.end });
            setTab("code");
          }}
          onRegenerate={() => {
            regenerate.current = true;
            setGuideTick((n) => n + 1);
          }}
        />
      )}

      {tab === "code" && (
        <CodeTab commits={pr.commits ?? []} files={pr.changedFiles}>
          {(leading) =>
            !prs.diff ? (
              <>
                <CodeBar>{leading}</CodeBar>
                <EmptyState
                  icon={<icons.diff aria-hidden />}
                  title={t("Files aren't available")}
                  body={t("This host's plxd can't read a pull request's diff.")}
                />
              </>
            ) : !diff?.result && !diff?.error ? (
              <>
                <CodeBar>{leading}</CodeBar>
                <DiffSkeleton />
              </>
            ) : diff.error ? (
              <>
                <CodeBar>{leading}</CodeBar>
                <EmptyState
                  icon={<icons.error aria-hidden />}
                  title={t("Couldn't read the diff")}
                  body={<span role="alert">{diff.error}</span>}
                />
              </>
            ) : (
              <ChangesDiff
                diff={diff.result!.diff}
                truncated={diff.result!.truncated}
                leading={leading}
                roomForActions={suggestionBatch.size > 0}
                onScrolled={setDiffScrolled}
                viewed={viewedFiles.viewed}
                changedSinceViewed={viewedFiles.changed}
                onViewed={(path, on) => void viewedFiles.set(path, on)}
                focus={codeFocus}
                threads={threads}
                renderThread={(t) => <ReviewThread bare {...threadProps(t)} />}
                comments={comments}
                actions={
                  write &&
                  open && (
                    <>
                      {suggestionBatch.size > 0 && (
                        <Button
                          size="sm"
                          variant="outline"
                          title={commitBatch}
                          onClick={() => setCommitting([...suggestionBatch])}
                        >
                          <icons.commit aria-hidden />
                          {fullView ? (
                            commitBatch
                          ) : (
                            <span aria-label={commitBatch}>{suggestionBatch.size}</span>
                          )}
                        </Button>
                      )}
                      <ReviewButton pending={pendingCount} popover={`${id}-review`} />
                      <div
                        id={`${id}-review`}
                        popover="auto"
                        aria-label={t("Your review")}
                        onBeforeToggle={fitReviewToPanel}
                        onToggle={(e) => {
                          if (e.newState === "open")
                            e.currentTarget.querySelector("textarea")?.focus();
                        }}
                        className={`${menuPanel("end")} w-[min(32rem,calc(100vw-2rem))] overflow-hidden`}
                      >
                        <ReviewForm
                          bare
                          write={write}
                          open={open}
                          draftKey={reviewDraftKey}
                          reviewId={pendingReviewId}
                          pending={pendingCount}
                          onDone={() => document.getElementById(`${id}-review`)?.hidePopover()}
                        />
                      </div>
                    </>
                  )
                }
                tree
              />
            )
          }
        </CodeTab>
      )}

      {tab === "timeline" && (
        <Activity
          pr={pr}
          unresolved={unresolved}
          renderThread={(t) => <ReviewThread {...threadProps(t)} />}
          write={write}
          draftKey={reviewDraftKey}
          reviewId={pendingReviewId}
          pending={pendingCount}
          onOpen={openOnGithub}
        />
      )}

      {write && more(pr).headSha && (
        <CommitSuggestions
          commentIds={committing}
          onClose={closeCommit}
          onCommit={(message) =>
            write({
              kind: "applySuggestions",
              commentIds: [...committing],
              message,
              headSha: more(pr).headSha!,
            })
          }
        />
      )}

      {failure && (
        <p
          role="alert"
          className="flex items-center gap-2 border-t border-border px-4 py-2 text-meta text-danger"
        >
          <span className="min-w-0 flex-1">{failure}</span>
          {setUp}
        </p>
      )}

      <Menu ref={menu} id={`${id}-menu`} label={t("Pull request")} align="end" className="w-80 p-1">
        <Item
          Icon={icons.question}
          label={t("Ask a question")}
          hint={t("Adds the pull request to this thread's composer.")}
          onClick={() => compose(`${url} `, false)}
        />
        <Item
          Icon={icons.info}
          label={t("Explain this PR")}
          hint={t("A walk through the diff and what to read closely.")}
          onClick={() =>
            compose(
              `Explain this pull request: ${url}. Walk me through the diff and point out what to read closely.`,
              true,
            )
          }
        />
        <Item
          Icon={icons.agent}
          label={t("Fix findings in this thread")}
          hint={t("Review threads and failed checks, fixed and answered.")}
          onClick={() =>
            compose(
              `Fix the review findings on this pull request: ${url}. Read its review threads and checks with pull_request_status and failed checks' logs with ci_failure_log, fix what they found, push, and answer each thread you fixed with reply_to_review_thread.`,
              true,
            )
          }
        />
        {separator}
        <Item
          Icon={pr.draft ? icons.pullRequest : icons.draftPullRequest}
          label={pr.draft ? t("Ready for review") : t("Convert to draft")}
          disabled={busy || !open}
          onClick={() => act(pr.draft ? "ready" : "draft")}
        />
        {separator}
        <Item
          Icon={icons.external}
          label={t("Open on GitHub")}
          onClick={() => {
            menu.current?.hidePopover();
            openOnGithub(pr.url);
          }}
        />
        <Item Icon={icons.copy} label={t("Copy link")} onClick={() => copy(pr.url)} />
        <Item
          Icon={icons.copy}
          label={t("Copy PR number")}
          onClick={() => copy(String(pr.number))}
        />
        {separator}
        <Item
          Icon={icons.closedPullRequest}
          label={t("Close pull request")}
          danger
          disabled={busy || !open}
          onClick={() => {
            menu.current?.hidePopover();
            closeDialog.current?.showModal();
          }}
        />
      </Menu>

      <ConfirmDialog
        ref={closeDialog}
        title={t("Close pull request #{{number}}?", { number: pr.number })}
        action={t("Close pull request")}
        onConfirm={() => {
          closeDialog.current?.close();
          void act("close");
        }}
      >
        {t("“{{title}}” closes without merging. It can be reopened on GitHub.", {
          title: pr.title,
        })}
      </ConfirmDialog>

      {shots && (
        <Lightbox
          images={shots.images}
          index={shots.index}
          onIndex={(index) => setShots({ ...shots, index })}
          onClose={() => setShots(undefined)}
        />
      )}
    </div>
  );
}

/** A tab's count, muted, or nothing for none. */
function Count({ n }: { n: number }) {
  return n ? <span className="text-meta text-faint-foreground tabular-nums">{n}</span> : null;
}

/**
 * The view's tabs as a segmented control: a rounded track, the chosen tab raised on a thumb that
 * slides to the next. Left and Right move between them, as a tablist does.
 */
function Tabs({
  tab,
  onTab,
  tabs,
  className = "mt-3",
}: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  tabs: { id: Tab; label: string; count?: ReactNode }[];
  className?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ left: number; width: number }>();
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const measure = () => {
      const chosen = el.querySelector<HTMLElement>('[aria-selected="true"]');
      if (chosen) setThumb({ left: chosen.offsetLeft, width: chosen.offsetWidth });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [tab]);
  return (
    <div
      ref={list}
      role="tablist"
      aria-label={t("Pull request")}
      onKeyDown={(e) => {
        const at = tabs.findIndex((t) => t.id === tab);
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        const next = tabs[(at + step + tabs.length) % tabs.length]!;
        onTab(next.id);
        list.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
      }}
      className={`relative grid auto-cols-fr grid-flow-col rounded-lg bg-hover p-0.5 ${className}`}
    >
      {thumb && (
        <span
          aria-hidden
          className="absolute top-0.5 bottom-0.5 left-0 rounded-md border border-border bg-surface shadow-xs transition-[translate,width] duration-base ease-in-out"
          style={{ translate: `${thumb.left}px 0`, width: thumb.width }}
        />
      )}
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          data-tab={t.id}
          aria-selected={tab === t.id}
          tabIndex={tab === t.id ? 0 : -1}
          onClick={() => onTab(t.id)}
          className="relative flex h-8 items-center justify-center gap-1.5 rounded-md text-body text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-selected:font-medium aria-selected:text-foreground"
        >
          {t.label}
          {t.count}
        </button>
      ))}
    </div>
  );
}

/**
 * The Summary's description: a heading with a pencil that edits the body in place, saved through
 * `pr/write`'s edit where plxd has it, then GitHub's Markdown, or a line when there's none.
 */
function Description({
  pr,
  write,
  onOpen,
}: {
  pr: PullRequest;
  write?: (w: PrWrite) => Promise<boolean>;
  onOpen: (url: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    if (await write!({ kind: "edit", body: draft })) setDraft(undefined);
    setSaving(false);
  };
  return (
    <section aria-label={t("Description")} className="min-w-0">
      <div className="mb-2 flex h-7 items-center gap-2">
        <h3 className="min-w-0 flex-1 text-reading font-semibold">{t("Description")}</h3>
        {write && draft === undefined && (
          <IconButton label={t("Edit description")} onClick={() => setDraft(pr.body)}>
            <icons.edit aria-hidden />
          </IconButton>
        )}
      </div>
      {draft !== undefined ? (
        <form
          aria-label={t("Edit description")}
          className="overflow-hidden rounded-xl border border-border bg-surface focus-within:border-faint-foreground/60"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <textarea
            aria-label={t("Description")}
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey))
                e.currentTarget.form?.requestSubmit();
              if (e.key === "Escape") setDraft(undefined);
            }}
            className="field-sizing-content block max-h-[60vh] min-h-32 w-full resize-none bg-transparent px-3 py-2.5 font-mono text-body placeholder:text-faint-foreground focus-visible:outline-none"
          />
          <div className="flex justify-end gap-1.5 border-t border-border px-2 py-2">
            <Button size="sm" disabled={saving} onClick={() => setDraft(undefined)}>
              {t("Cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              type="submit"
              disabled={saving || draft === pr.body}
            >
              {saving ? t("Saving…") : t("Save")}
            </Button>
          </div>
        </form>
      ) : pr.body.trim() ? (
        <GithubMarkdown text={pr.body} repo={pr.repo} onOpen={onOpen} />
      ) : (
        <p className="text-body text-faint-foreground">{t("No description provided.")}</p>
      )}
    </section>
  );
}

/** The bar over the Code tab when there's no diff to draw its own, so Commits stays in reach. */
function CodeBar({ children }: { children: ReactNode }) {
  return children ? (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-2">
      {children}
    </div>
  ) : null;
}

/** The Code tab: the diff, and Files and Commits to switch between when it has commits. */
function CodeTab({
  commits,
  files,
  children,
}: {
  commits: PrCommit[];
  files: number;
  children: (leading: ReactNode) => ReactNode;
}) {
  const [show, setShow] = useState<"files" | "commits">("files");
  const leading = commits.length > 0 && (
    <Segmented
      label={t("Show")}
      value={show}
      onChange={setShow}
      options={[
        { value: "files", name: t("Files {{count}}", { count: files }) },
        { value: "commits", name: t("Commits {{count}}", { count: commits.length }) },
      ]}
    />
  );
  if (show === "files" || !commits.length)
    return <div className="flex min-h-0 flex-1 flex-col">{children(leading)}</div>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CodeBar>{leading}</CodeBar>
      <ol aria-label={t("Commits")} className="min-h-0 flex-1 overflow-y-auto p-1">
        {commits.map((c) => (
          <li
            key={c.oid}
            className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-hover"
          >
            <icons.commit aria-hidden className="size-4 shrink-0 text-faint-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body">{c.headline}</span>
              <span className="block truncate text-meta text-faint-foreground">
                {c.author} · {ago(c.committedAt)}
              </span>
            </span>
            <span className="shrink-0 font-mono text-meta text-faint-foreground">
              {c.oid.slice(0, 7)}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ponytail: "long" by length, not rendered height; measure it if this cuts the wrong ones.
const isLong = (c: PrComment) => c.body.length > 600 || c.body.split("\n").length > 12;

/** A comment's card: its author, age, and Markdown, folded when long until Show full comment. */
function CommentCard({
  c,
  repo,
  onOpen,
}: {
  c: PrComment;
  repo: string;
  onOpen: (url: string) => void;
}) {
  const [full, setFull] = useState(false);
  const folded = isLong(c) && !full;
  return (
    <div className="rounded-xl border border-border bg-surface px-3 py-2.5 shadow-xs">
      <div
        className={`${folded ? "max-h-48 overflow-hidden [mask-image:linear-gradient(to_bottom,black_55%,transparent)]" : ""}`}
      >
        <GithubMarkdown text={c.body} repo={repo} onOpen={onOpen} />
      </div>
      {folded && (
        <button
          type="button"
          onClick={() => setFull(true)}
          className="mt-2 text-body text-muted-foreground hover:text-foreground"
        >
          {t("Show full comment")}
        </button>
      )}
    </div>
  );
}

/**
 * A review verdict, its icon, and its line with the reviewer's name. A plain "commented" review
 * shows as its comment.
 */
const verdicts: Record<
  string,
  { Icon: typeof icons.success; color: string; title: (author: string) => ReactNode }
> = {
  commented: {
    Icon: icons.comment,
    color: "text-muted-foreground",
    title: (author) => (
      <Trans values={{ author }}>
        <span className="font-medium">{"{{author}}"}</span> reviewed
      </Trans>
    ),
  },
  approved: {
    Icon: icons.success,
    color: "text-added",
    title: (author) => (
      <Trans values={{ author }}>
        <span className="font-medium">{"{{author}}"}</span> approved these changes
      </Trans>
    ),
  },
  changesRequested: {
    Icon: icons.error,
    color: "text-danger",
    title: (author) => (
      <Trans values={{ author }}>
        <span className="font-medium">{"{{author}}"}</span> requested changes
      </Trans>
    ),
  },
  dismissed: {
    Icon: icons.skipped,
    color: "text-faint-foreground",
    title: (author) => (
      <Trans values={{ author }}>
        <span className="font-medium">{"{{author}}"}</span> had a review dismissed
      </Trans>
    ),
  },
};

/** One row of the timeline: its icon on the rail, a line of what happened, and what's under it. */
function TimelineEvent({
  Icon,
  color = "text-muted-foreground",
  title,
  sub,
  children,
}: {
  Icon: typeof icons.success;
  color?: string;
  title: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="relative flex gap-3 pb-5 before:absolute before:top-7 before:bottom-0 before:left-[11px] before:w-px before:bg-border last:before:hidden">
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-surface">
        <Icon aria-hidden className={`size-4 ${color}`} />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <p className="text-body">{title}</p>
        {sub && <p className="mt-0.5 text-meta text-faint-foreground">{sub}</p>}
        {children && <div className="mt-2">{children}</div>}
      </div>
    </li>
  );
}

/**
 * The Timeline tab: unresolved review threads first, each with reply and resolve; then the
 * timeline of commits, comments, reviews, and the merge, newest first unless flipped; then a box
 * to comment, approve, or request changes, through `pr/write` where plxd has it.
 */
function Activity({
  pr,
  unresolved,
  renderThread,
  write,
  draftKey,
  reviewId,
  pending,
  onOpen,
}: {
  pr: PullRequest;
  unresolved: ThreadView[];
  renderThread: (t: ThreadView) => ReactNode;
  write?: (w: PrWrite) => Promise<boolean>;
  draftKey: string;
  reviewId?: string;
  pending: number;
  onOpen: (url: string) => void;
}) {
  const [oldestFirst, setOldestFirst] = useState(false);
  const events = timeline(pr, onOpen);
  if (!oldestFirst) events.reverse();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex flex-col gap-5 px-4 pt-3 pb-6">
        {unresolved.length > 0 && (
          <section aria-label={t("Unresolved threads")}>
            <GroupHeading className="px-0!">
              {t("Unresolved threads · {{count}}", { count: unresolved.length })}
            </GroupHeading>
            <div className="flex flex-col gap-2">
              {unresolved.map((t, i) => (
                <Fragment key={t.id ?? i}>{renderThread(t)}</Fragment>
              ))}
            </div>
          </section>
        )}
        <section aria-label={t("Timeline")}>
          <GroupHeading
            className="px-0!"
            action={
              <Button size="sm" onClick={() => setOldestFirst(!oldestFirst)}>
                <icons.expand aria-hidden className={oldestFirst ? "rotate-180" : ""} />
                {oldestFirst ? t("Oldest first") : t("Newest first")}
              </Button>
            }
          >
            {t("Timeline")}
          </GroupHeading>
          {events.length ? (
            <ol>
              {events.map((e) => (
                <Fragment key={e.key}>{e.node}</Fragment>
              ))}
            </ol>
          ) : (
            <p className="text-meta text-faint-foreground">{t("Nothing yet.")}</p>
          )}
        </section>
        <ReviewForm
          write={write}
          open={pr.state === "open"}
          draftKey={draftKey}
          reviewId={reviewId}
          pending={pending}
        />
      </div>
    </div>
  );
}

/** Every event on a pull request, oldest first; a plain "commented" review shows as its comment. */
function timeline(pr: PullRequest, onOpen: (url: string) => void) {
  const events: { at: string; key: string; node: ReactNode }[] = [];
  if (pr.createdAt)
    events.push({
      at: pr.createdAt,
      key: "opened",
      node: (
        <TimelineEvent
          Icon={icons.pullRequest}
          color="text-added"
          title={
            <Trans values={{ author: pr.author }}>
              <span className="font-medium">{"{{author}}"}</span> opened this pull request
            </Trans>
          }
          sub={ago(pr.createdAt)}
        />
      ),
    });
  for (const c of pr.commits ?? [])
    events.push({
      at: c.committedAt,
      key: `commit ${c.oid}`,
      node: (
        <TimelineEvent
          Icon={icons.commit}
          title={<span className="font-medium">{c.headline}</span>}
          sub={
            <>
              <span className="font-mono">{c.oid.slice(0, 7)}</span> · {c.author} ·{" "}
              {ago(c.committedAt)}
            </>
          }
        />
      ),
    });
  pr.comments.forEach((c, i) =>
    events.push({
      at: c.createdAt,
      key: `comment ${i}`,
      node: (
        <TimelineEvent
          Icon={icons.comment}
          title={
            <>
              <Trans values={{ author: c.author }}>
                <span className="font-medium">{"{{author}}"}</span> commented
              </Trans>
              <span className="text-meta text-faint-foreground"> · {ago(c.createdAt)}</span>
            </>
          }
        >
          <CommentCard c={c} repo={pr.repo} onOpen={onOpen} />
        </TimelineEvent>
      ),
    }),
  );
  (pr.reviews ?? []).forEach((r, i) => {
    const verdict = verdicts[r.state];
    const said = pr.comments.some((c) => c.author === r.author && c.createdAt === r.submittedAt);
    if (!verdict || (r.state === "commented" && said)) return;
    events.push({
      at: r.submittedAt,
      key: `review ${i}`,
      node: (
        <TimelineEvent
          Icon={verdict.Icon}
          color={verdict.color}
          title={verdict.title(r.author)}
          sub={ago(r.submittedAt)}
        />
      ),
    });
  });
  const end = pr.mergedAt ?? (pr.state === "closed" ? pr.closedAt : undefined);
  if (end)
    events.push({
      at: end,
      key: "end",
      node: pr.mergedAt ? (
        <TimelineEvent
          Icon={icons.merged}
          color="text-project-violet"
          title={
            <Trans
              values={{
                who: pr.mergedBy ?? t("Someone"),
                head: pr.headBranch,
                base: pr.baseBranch,
              }}
            >
              <span className="font-medium">{"{{who}}"}</span> merged{" "}
              <span className="font-mono">{"{{head}}"}</span> into{" "}
              <span className="font-mono">{"{{base}}"}</span>
            </Trans>
          }
          sub={ago(end)}
        />
      ) : (
        <TimelineEvent
          Icon={icons.closedPullRequest}
          color="text-danger"
          title={t("Closed without merging")}
          sub={ago(end)}
        />
      ),
    });
  return events.sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * The box at the end of Timeline: a comment, sent as one, or as a review that approves or asks
 * for changes. Asking for changes needs words; approving doesn't. The text stays until GitHub
 * takes it. Without `write` (a plxd without `prWatch`) it says why it's missing.
 */
/** A menu row: its icon, label, and an optional line under it. */
function Item({
  Icon,
  label,
  hint,
  danger,
  disabled,
  onClick,
}: {
  Icon: typeof icons.success;
  label: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={`${menuItem} ${hint ? "items-start" : ""} ${danger ? "text-danger" : ""} disabled:opacity-50 disabled:hover:bg-transparent`}
    >
      <span className="grid h-5 place-items-center">
        <Icon aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block leading-5">{label}</span>
        {hint && <span className="block text-meta text-faint-foreground">{hint}</span>}
      </span>
    </button>
  );
}

const separator = <div role="separator" className="-mx-1 my-1 h-px bg-border" />;

const bone = "animate-pulse rounded-sm bg-hover";

/** The view's shape while it's first read: header, tabs, and a few lines of body. */
function Skeleton() {
  return (
    <div
      role="status"
      aria-label={t("Loading the pull request")}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="border-b border-border px-4 pt-4 pb-3">
        <div className={`${bone} h-5 w-4/5`} />
        <div className={`${bone} mt-3 h-3.5 w-3/5`} />
        <div className="mt-3 flex h-7 items-center gap-2">
          <span className={`${bone} h-5 w-14`} />
          <span className={`${bone} ml-auto h-7 w-24 rounded-full`} />
        </div>
        <div className={`${bone} mt-3 h-9 w-full rounded-lg`} />
      </div>
      <div className="flex flex-col gap-2.5 px-4 py-5">
        <div className={`${bone} h-24 w-full rounded-xl`} />
        {[100, 92, 96, 60].map((w, i) => (
          <div key={i} className={`${bone} h-3`} style={{ width: `${w}%` }} />
        ))}
      </div>
    </div>
  );
}

/** The Code tab while its diff is read. */
function DiffSkeleton() {
  return (
    <div role="status" aria-label={t("Loading the diff")} className="flex flex-col gap-2 px-3 py-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="overflow-hidden rounded-lg border border-border">
          <div className={`${bone} h-10 rounded-none`} />
          <div className="flex flex-col gap-1.5 p-3">
            {[70, 90, 40].map((w, j) => (
              <div key={j} className={`${bone} h-3`} style={{ width: `${w}%` }} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
