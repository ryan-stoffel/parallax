import { useMemo } from "react";

import type { AgentRun } from "../protocol/generated/protocol";
import { orchestratorRuns, type ThreadsState } from "./threads";
import type { Approval, Item } from "./transcript";

/** An orchestrator's runs, oldest first, kept live. */
export interface OrchestratorAgentsView {
  runs: AgentRun[];
  /** By run id: the permission requests each run waits on, oldest first (PLX-196). */
  waiting: Readonly<Record<string, readonly Approval[]>>;
  /** By run id: everything each run waits on the user for, its secret requests too. */
  asks: Readonly<Record<string, readonly Item[]>>;
}

/**
 * An orchestrator's runs, orchestrator included, with the threads in it, oldest first, and the
 * requests each waits on, from the host's shell (`useThreads`, 0059). Empty with no
 * orchestrator.
 */
export function useOrchestratorAgents(
  orchestrator: string | undefined,
  state: ThreadsState,
  inOrchestrator: ReadonlyMap<string, string>,
): OrchestratorAgentsView {
  return useMemo(() => {
    if (!orchestrator) return { runs: [], waiting: {}, asks: {} };
    const runs = orchestratorRuns(state, orchestrator, inOrchestrator).toSorted((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
    const waiting: Record<string, Approval[]> = {};
    const asks: Record<string, readonly Item[]> = {};
    for (const r of runs) {
      const items = state.approvals[r.id]?.items;
      if (!items?.length) continue;
      asks[r.id] = items;
      waiting[r.id] = items.filter((item): item is Approval => item.kind === "approval");
    }
    return { runs, waiting, asks };
  }, [orchestrator, state, inOrchestrator]);
}
