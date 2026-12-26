// An orchestrator's threads by what the user does about each: the groups its Threads tab lists them
// under (0112), and the ones its card in the sidebar stacks and counts (0113).
import type { AgentRun, InboxItem, Orchestrator } from "../protocol/generated/protocol";
import { runAttention } from "./attention";
import { asksOf, type ThreadsState } from "./threads";

/** Waits on the user, failed or finished with news they haven't read, still working, or read. */
export type ChildGroup = "waiting" | "failed" | "working" | "ready" | "resolved";

/** A thread the user isn't done with, as its card in the stack stands for. */
export interface OpenThread {
  run: AgentRun;
  group: Exclude<ChildGroup, "resolved">;
}

/** Whether `run` is one of `orchestrator`'s threads: not its own run, nor a read-only helper's. */
export const isChild = (orchestrator: Orchestrator, run: AgentRun) =>
  run.id !== orchestrator.run && run.policy !== "noWrite";

/** `run`'s group, from its unread inbox items and how many `requests` it waits on (`asksOf`). */
export function childGroup(
  run: AgentRun,
  unread: readonly InboxItem[],
  requests: number,
): ChildGroup {
  const asks = unread.some((i) => i.kind === "needsYou") ? 1 : 0;
  const attention = runAttention(run, asks + requests);
  if (attention === "needsYou") return "waiting";
  if (attention === "working") return "working";
  if (attention === "failed" && unread.some((i) => i.kind === "failed")) return "failed";
  return unread.length > 0 ? "ready" : "resolved";
}

/** Most urgent first, as the card's line and its hover card order them. */
export const openGroups = ["waiting", "failed", "working", "ready"] as const;

/**
 * The threads among `runs` that `orchestrator`'s user isn't done with, most urgent first, then
 * newest. A plxd that sends no unread items (`ThreadsState.unread`) leaves out those that ended,
 * since whether they were read isn't known.
 */
export function openThreads(
  state: ThreadsState,
  orchestrator: Orchestrator,
  runs: readonly AgentRun[],
): OpenThread[] {
  const archived = new Set(state.threads.flatMap((t) => (t.archived ? [t.id] : [])));
  return runs
    .flatMap((run): OpenThread[] => {
      if (!isChild(orchestrator, run) || archived.has(run.id)) return [];
      const group = childGroup(run, state.unread?.[run.id] ?? [], asksOf(state, run.id));
      return group === "resolved" ? [] : [{ run, group }];
    })
    .toSorted(
      (a, b) =>
        openGroups.indexOf(a.group) - openGroups.indexOf(b.group) ||
        b.run.updatedAt.localeCompare(a.run.updatedAt),
    );
}

/**
 * A title without a Conventional Commit prefix, which plxd's thread titles often lead with:
 * "fix(GH-27): x" reads "x". Any other title is left as it is.
 */
export const plainTitle = (title: string) =>
  /^(?:feat|fix|chore|docs|test|refactor|perf|build|ci|style|revert)(?:\([^)]+\))?!?: +(\S.*)$/.exec(
    title,
  )?.[1] ?? title;
