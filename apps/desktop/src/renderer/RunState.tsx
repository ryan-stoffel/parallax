import { t } from "i18next";
import { CircleAlert, CircleCheck, CircleSlash, MessageCircleQuestion } from "lucide-react";
import type { ReactNode } from "react";

import type { AgentRun } from "../protocol/generated/protocol";
import { runAttention } from "./attention";
import { WorkingMark } from "./AttentionMark";

/** How an orchestrator's thread stands, as every list of them says it (0112). */
export type RunState = "needsYou" | "working" | "failed" | "stopped" | "done";

/** `run`'s state, where `asks` is how many things it waits on the user for. */
export function runState(run: AgentRun, asks: number): RunState {
  const attention = runAttention(run, asks);
  if (attention === "needsYou" || attention === "working" || attention === "failed")
    return attention;
  return run.status === "cancelled" || run.status === "interrupted" ? "stopped" : "done";
}

export const runStateLabel = (state: RunState) =>
  ({
    needsYou: t("Needs you"),
    working: t("Working"),
    failed: t("Failed"),
    stopped: t("Stopped"),
    done: t("Done"),
  })[state];

/** Its icon. `read` fades one whose end the user has seen. */
export function RunStateIcon({ state, read }: { state: RunState; read?: boolean }): ReactNode {
  switch (state) {
    case "needsYou":
      return <MessageCircleQuestion aria-hidden className="text-warning" />;
    case "working":
      return <WorkingMark />;
    case "failed":
      return <CircleAlert aria-hidden className={read ? "text-danger/60" : "text-danger"} />;
    case "stopped":
      return <CircleSlash aria-hidden className="text-faint-foreground" />;
    case "done":
      return <CircleCheck aria-hidden className={read ? "text-faint-foreground" : "text-added"} />;
  }
}
