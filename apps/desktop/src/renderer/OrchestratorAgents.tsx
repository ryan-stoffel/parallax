import { t } from "i18next";
import { useCallback, useMemo } from "react";

import type { AgentRun } from "../protocol/generated/protocol";
import { describeError } from "./errors";
import { orchestratorRuns, type ThreadsState } from "./threads";
import type { Approval } from "./transcript";

/** An orchestrator's runs, oldest first, kept live, and a way to start one by hand. */
export interface OrchestratorAgentsView {
  runs: AgentRun[];
  /** By run id: the permission requests each run waits on, oldest first (PLX-196). */
  waiting: Readonly<Record<string, readonly Approval[]>>;
  /**
   * Starts a subagent on `prompt` with the worker's default account. Reuse `runId`, with the same
   * prompt, to retry. Resolves to an error message, or undefined.
   */
  start: (runId: string, prompt: string) => Promise<string | undefined>;
}

/**
 * An orchestrator's runs, orchestrator included, with the threads in it, oldest first, and the
 * permission requests each waits on, from the host's shell (`useThreads`, 0059), and a way to
 * start one by hand. Empty with no orchestrator. With `approvals`, the host's plxd advertises them,
 * and a subagent started here forwards its requests (PLX-196, 0031).
 */
export function useOrchestratorAgents(
  hostId: string,
  orchestrator: string | undefined,
  state: ThreadsState,
  inOrchestrator: ReadonlyMap<string, string>,
  approvals = false,
): OrchestratorAgentsView {
  const start = useCallback(
    async (runId: string, prompt: string) => {
      if (!orchestrator) return t("No orchestrator is open.");
      const answer = await window.parallax.request(hostId, "agent/start", {
        runId,
        project: orchestrator,
        prompt,
        policy: "workspaceWrite",
        ...(approvals && { approvals }),
      });
      // Its `agent.started` reaches the shell, which lists it.
      return "error" in answer ? describeError(answer.error) : undefined;
    },
    [hostId, orchestrator, approvals],
  );
  return useMemo(() => {
    if (!orchestrator) return { runs: [], waiting: {}, start };
    const runs = orchestratorRuns(state, orchestrator, inOrchestrator).toSorted((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
    const waiting: Record<string, Approval[]> = {};
    for (const r of runs) {
      const items = state.approvals[r.id]?.items;
      if (items?.length)
        waiting[r.id] = items.filter((item): item is Approval => item.kind === "approval");
    }
    return { runs, waiting, start };
  }, [orchestrator, state, inOrchestrator, start]);
}
