import { t } from "i18next";
import { Folder, FolderGit2, GitBranch, GitPullRequestArrow, LoaderCircle } from "lucide-react";
import { useState } from "react";

import type { AgentRun } from "../protocol/generated/protocol";
import { describeError, githubProblem } from "./errors";
import type { Host } from "./hosts";
import { numberOf } from "./github";
import { GitHubLogo } from "./logos";
import { lookOf } from "./pr/parts";
import { notify } from "./notifications";
import { majorityLook, type PullRequests } from "./PullRequests";
import { hostIcon } from "./RunTargetMenu";
import { titleOf } from "./threads";

/**
 * Where a thread works, each an icon and a word: its computer, then `Worktree` or `Local
 * checkout`. In a narrow box only the icon shows, and the word stays its name (index.css).
 */
export function Place({ host, checkout }: { host?: Host; checkout: boolean }) {
  const place = checkout ? t("Local checkout") : t("Worktree");
  return (
    <>
      {host && (
        <span className="composer-item" title={host.name}>
          {hostIcon(host)}
          <span className="composer-host truncate">{host.name}</span>
        </span>
      )}
      <span className="composer-item shrink-0" title={place}>
        {checkout ? <Folder aria-hidden /> : <FolderGit2 aria-hidden />}
        <span className="composer-detail">{place}</span>
      </span>
    </>
  );
}

/** The branch it's on, after its icon. */
export function Branch({ name, title }: { name: string; title: string }) {
  return (
    <span className="composer-branch-room">
      <span className="composer-item composer-branch" title={title}>
        <GitBranch aria-hidden />
        <span className="truncate">{name}</span>
      </span>
    </span>
  );
}

/**
 * Where a thread runs, under its composer (PLX-1459), as a new thread's pickers say where it will:
 * the computer, its worktree or checkout, its branch, and its pull requests, marked as the sidebar
 * marks them after GitHub's: the state icon of most of them in its color, then the one's number,
 * which opens in the app as the thread's other PR links do, or `+N` more, which opens them all
 * (`onOpenPrs`).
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
  onOpenPrs,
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
  onOpenPrs: () => void;
  onSetUpGithub?: () => void;
}) {
  const [opening, setOpening] = useState(false);
  const urls = run.pullRequests ?? [];
  // Neutral in a pane that isn't focused, which reads no pull requests' state.
  const most = prs ? majorityLook(prs) : lookOf();
  const openPr = async () => {
    setOpening(true);
    const prTitle = title ?? titleOf(run);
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
  // As the sidebar marks them: the state icon of most of them, then the one's number or how many
  // more.
  const mark = (
    <>
      <GitHubLogo aria-hidden className="text-foreground" />
      <span className={`flex items-center gap-0.5 tabular-nums ${most.color}`}>
        <most.Icon aria-hidden />
        {urls.length > 1 ? `+${urls.length - 1}` : urls[0] && `#${numberOf(urls[0])}`}
      </span>
    </>
  );
  const link = "composer-item composer-word shrink-0";
  return (
    <>
      <Place host={host} checkout={!!run.checkout} />
      {run.branch && (
        <Branch name={run.branch} title={t("Branch: {{branch}}", { branch: run.branch })} />
      )}
      {urls.length === 1 && (
        // The thread's pane opens a linked pull request in the app.
        <a href={urls[0]} title={prs?.get(urls[0]!)?.pr?.title ?? urls[0]} className={link}>
          {mark}
        </a>
      )}
      {urls.length > 1 && (
        <button
          type="button"
          aria-label={t("{{count}} pull requests", {
            count: urls.length,
            defaultValue_one: "{{count}} pull request",
          })}
          title={urls.map((url) => `#${numberOf(url)}`).join(", ")}
          onClick={onOpenPrs}
          className={link}
        >
          {mark}
        </button>
      )}
      {urls.length === 0 && canOpenPr && (
        <button type="button" disabled={opening} onClick={() => void openPr()} className={link}>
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
