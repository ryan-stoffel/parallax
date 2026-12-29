import { t } from "i18next";

import type { RendererMethod } from "../preload/bridge";
import type {
  ParallaxRequests,
  ReceivedWork,
  Repo,
  ThreadFinishMoveParams,
} from "../protocol/generated/protocol";
import { describeError } from "./errors";

/** The most `bundle/read` and `bundle/write` take at once, before base64. */
const CHUNK_BYTES = 1024 * 1024;

/** A plxd call's result, or its error described, thrown. */
export async function call<M extends RendererMethod>(
  hostId: string,
  method: M,
  params: ParallaxRequests[M]["params"],
): Promise<ParallaxRequests[M]["result"]> {
  const answer = await window.parallax.request(hostId, method, params);
  if ("error" in answer) throw new Error(describeError(answer.error));
  return answer.result;
}

/** Removes a bundle. One left behind goes by itself in 10 minutes, so a failure doesn't matter. */
const drop = (hostId: string, id: string) =>
  window.parallax.request(hostId, "bundle/drop", { id }).catch(() => undefined);

/**
 * Copies thread `runId`'s work from its computer to another as a Git bundle, for `thread/receive`
 * there (PLX-1992, 0104): its unpushed commits, what's staged, and its files, ignored ones aside.
 * Both computers' plxd have `threadMoveWork`. It pushes nothing and changes nothing on `from`.
 *
 * A thread in a repository, `repo`, goes into the other computer's copy of it, found by `origin`.
 * When there's none, `clone` makes it. Without `clone`, resolves to undefined for the dialog to
 * offer that, once it's sure the work isn't too much to carry. Throws why it can't move, for
 * people. `doing` hears each step. `packed` is for `finishMove`.
 */
export async function carryWork({
  from,
  runId,
  repo,
  to,
  where,
  clone,
  doing,
}: {
  from: string;
  runId: string;
  /** Absent for a thread with no repo, whose files go to one of its own there. */
  repo?: Repo;
  to: string;
  /** The other computer's name. */
  where: string;
  clone?: () => Promise<Repo>;
  doing: (what: string) => void;
}): Promise<{ repo?: string; work: ReceivedWork; packed: ThreadFinishMoveParams } | undefined> {
  doing(t("Packing its changes"));
  const { branch, pushed, commits } = await call(from, "thread/inspectWork", { runId });
  let into: string | undefined;
  let have: { commits: string[]; branchTip?: string } = { commits: [] };
  if (repo) {
    const { url } = await call(from, "repo/remote", { repo: repo.id });
    if (!url) throw new Error(t("{{repo}} has no origin to move through.", { repo: repo.name }));
    doing(t("Finding the repository on {{computer}}", { computer: where }));
    let found = (await call(to, "repo/match", { origin: url })).repo;
    if (!found && !clone) {
      // A new clone has what `origin` has, so this is what the move will carry.
      const { bundle } = await call(from, "thread/packWork", { runId, have: pushed });
      await drop(from, bundle.id);
      return undefined;
    }
    found ??= await clone!();
    into = found.id;
    have = await call(to, "repo/hasCommits", { repo: into, pushed, commits, branch });
  }
  doing(t("Packing its changes"));
  const packed = await call(from, "thread/packWork", {
    runId,
    have: have.commits,
    branchTip: have.branchTip,
  });
  const { tip } = packed;
  const { id, size, sha256 } = packed.bundle;
  try {
    const copy = await call(to, "bundle/begin", { size, sha256 });
    try {
      for (let offset = 0; offset < size; offset += CHUNK_BYTES) {
        const percent = Math.round((offset / size) * 100);
        doing(t("Copying its changes, {{percent}}%", { percent }));
        const length = Math.min(CHUNK_BYTES, size - offset);
        const { data } = await call(from, "bundle/read", { id, offset, length });
        await call(to, "bundle/write", { id: copy.id, offset, data });
      }
    } catch (error) {
      void drop(to, copy.id);
      throw error;
    }
    return {
      repo: into,
      work: { bundle: copy.id, tip, branch: packed.branch },
      packed: { runId, tip, branch: packed.branch, turn: packed.turn },
    };
  } finally {
    void drop(from, id);
  }
}

/**
 * Archives a thread on `from`, now that `to` has it as thread `received`. If it isn't what was
 * `packed` anymore, `from` refuses and keeps it, and the copy on `to` goes, unless someone changed
 * it there. Throws why, for people, and where a copy that stays is.
 */
export async function finishMove(
  from: string,
  packed: ThreadFinishMoveParams,
  to: string,
  received: string,
): Promise<void> {
  const answer = await window.parallax.request(from, "thread/finishMove", packed);
  if (!("error" in answer)) return;
  // Only plxd's own answer has a kind. Without one, as when the connection drops, the thread may be
  // archived already, and then the copy is all there is to go on with.
  const undone = answer.error.data?.kind
    ? await window.parallax.request(to, "thread/undoMove", { runId: received, tip: packed.tip })
    : undefined;
  const why = [answer.error];
  if (undone && "error" in undone && undone.error.data?.kind) why.push(undone.error);
  throw new Error(why.map(describeError).join(" "));
}
