import { t } from "i18next";
import { useState } from "react";

import type { AgentBackgroundTask } from "../protocol/generated/protocol";
import { PullRequestChip } from "./Mention";
import { notify } from "./notifications";
import { Pill, pillAction, pillCard } from "./Pill";
import type { PullRequests } from "./PullRequests";
import { presentWaiting } from "./waiting";

/**
 * What a thread's settled agent still waits on (PLX-777), over its composer: its background tasks,
 * such as a Monitor, and the pull requests plxd watches for it, in a few words, and Stop, which
 * ends them all. Hidden while it waits on nothing. It opens the list, where each watched pull
 * request is a link the thread's pane opens as it opens any of the thread's, its state from
 * `pullRequests`.
 */
export function WaitingPill({
  hostId,
  runId,
  background,
  watching,
  pullRequests,
}: {
  hostId: string;
  runId: string;
  background: AgentBackgroundTask[];
  watching: string[];
  /** The thread's pull requests as the app reads them, for each watched one's state. */
  pullRequests?: PullRequests;
}) {
  const [stopping, setStopping] = useState(false);
  const shown = presentWaiting(background, watching);
  if (!shown) return null;

  async function stop() {
    setStopping(true);
    const answers = await Promise.all([
      ...background.map((task) =>
        window.parallax.request(hostId, "agent/stopTask", { runId, taskId: task.taskId }),
      ),
      ...watching.map((url) => window.parallax.request(hostId, "pr/unwatch", { runId, url })),
    ]);
    // Taking the request doesn't end the work: what ends leaves with plxd's events, and what
    // didn't can be stopped again.
    setStopping(false);
    const failed = answers.find((answer) => "error" in answer);
    if (failed && "error" in failed)
      notify({ tone: "error", title: t("Couldn't stop waiting"), body: failed.error.message });
  }

  return (
    <Pill
      name={t("Waiting on")}
      icon={<span className="size-1.5 animate-pulse rounded-full bg-foreground" />}
      label={shown.title}
      title={t("What it waits on")}
      action={
        <button
          type="button"
          disabled={stopping}
          onClick={() => void stop()}
          className={pillAction}
        >
          {stopping ? t("Stopping…") : t("Stop")}
        </button>
      }
      panel={
        <div className={`${pillCard} px-4 py-3`}>
          <p className="mb-2 text-muted-foreground">
            {t("The agent picks up when one of these ends or changes.")}
          </p>
          <ul className="space-y-1.5">
            {shown.items
              .filter((item) => item.kind !== "pull request")
              .map((item, i) => (
                <li key={i} className="flex min-w-0 gap-2">
                  <span className="w-20 shrink-0 text-muted-foreground capitalize">
                    {kindName(item.kind)}
                  </span>
                  <span className="min-w-0 break-words">{item.label}</span>
                </li>
              ))}
            {watching.map((url) => {
              const pr = pullRequests?.get(url)?.pr;
              return (
                <li key={url} className="flex min-w-0 items-center gap-2">
                  <span className="w-20 shrink-0 text-muted-foreground capitalize">
                    {t("Pull request")}
                  </span>
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex h-6 shrink-0 items-center rounded-md hover:brightness-125"
                  >
                    <PullRequestChip url={url} pr={pr} />
                  </a>
                  <span className="min-w-0 truncate text-muted-foreground">{pr?.title}</span>
                </li>
              );
            })}
          </ul>
        </div>
      }
    />
  );
}

/** An item's kind as `presentWaiting` names it in English ("command"), in the current language. */
function kindName(kind: string) {
  const context = "kind of background task";
  switch (kind) {
    case "subagent":
      return t("subagent", { context });
    case "command":
      return t("command", { context });
    case "monitor":
      return t("monitor", { context });
    case "pull request":
      return t("pull request", { context });
    default:
      return kind;
  }
}
