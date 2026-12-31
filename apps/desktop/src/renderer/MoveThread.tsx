import { t } from "i18next";
import { CircleCheck, CircleX, MonitorUp, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { ConnectionState } from "../preload/bridge";
import type {
  ExportedThread,
  Repo,
  ThreadInspectWorkResult,
  ThreadReceiveParams,
} from "../protocol/generated/protocol";
import { cloneOnto } from "./clone";
import { CloneProgress } from "./CloneProgress";
import { statusLabel, useShownConnections } from "./ConnectionStatus";
import { DeviceIcon } from "./DeviceIcon";
import { type Host, useHosts } from "./hosts";
import { Footer, Working } from "./MoveRemoteControl";
import { call, carryWork, finishMove } from "./moveWork";
import { primaryButton, quietButton } from "./settings/parts";
import { IconButton } from "./ui";

type Step =
  | { kind: "pick" }
  /** The other computer lacks the repository. */
  | { kind: "offerClone"; target: Host; repo: string }
  /** `clone` is git's latest progress line while it clones, "" before the first. */
  | { kind: "moving"; where: string; what: string; clone?: string }
  | { kind: "done"; hostId: string; threadId: string; where: string }
  | { kind: "failed"; why: string };

/** Whether `state` is a computer connected with `capability`. */
const has = (state: ConnectionState | undefined, capability: string) =>
  state?.status === "connected" && capability in state.capabilities;

/**
 * Moves a thread to another of the user's computers (PLX-1538), a modal dialog open while it's
 * mounted. It lists the other connected computers whose plxd takes a moved thread (`threadMove`).
 * Moving one exports the thread here and takes its commits and uncommitted changes there
 * (`carryWork`), cloning the repository first if that computer lacks it and the user agrees. The
 * other computer receives the thread in a new worktree, and only then is this one archived, unless
 * it changed meanwhile (`finishMove`). Its first message there tells a new session the conversation
 * (0014).
 *
 * With a plxd on either end that lacks `threadMoveWork`, the branch goes through `origin` instead
 * (`pushBranch`), so the thread has to have no uncommitted changes, and one with no repo leaves its
 * files here.
 */
export function MoveThread({
  hostId,
  runId,
  title,
  repo,
  onClose,
  onOpen,
}: {
  /** The thread's host and run. */
  hostId: string;
  runId: string;
  title: string;
  /** Its repo entry, absent or scratch for a thread with no repo. */
  repo?: Repo;
  onClose: () => void;
  /** Opens the moved thread. */
  onOpen: (hostId: string, threadId: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [step, setStep] = useState<Step>({ kind: "pick" });
  const live = useRef(true);
  const hosts = useHosts().filter((h) => h.id !== hostId);
  const [source, ...states] = useShownConnections([hostId, ...hosts.map((h) => h.id)]);
  const inRepo = repo && !repo.scratch ? repo : undefined;
  const carries = has(source, "threadMoveWork");
  const carriesTo = (state?: ConnectionState) => carries && has(state, "threadMoveWork");
  // What of its work goes and what stays, null when it can't move, absent until that's known.
  const [work, setWork] = useState<ThreadInspectWorkResult | null>();

  useEffect(() => {
    live.current = true;
    dialog.current?.showModal();
    return () => {
      live.current = false;
    };
  }, []);

  // Each time it asks for a computer, so what it says goes along is there. Why a thread can't move
  // shows once Move here is chosen.
  const picking = step.kind === "pick";
  useEffect(() => {
    if (!carries || !picking) return;
    let current = true;
    setWork(undefined);
    call(hostId, "thread/inspectWork", { runId }).then(
      (found) => current && setWork(found),
      () => current && setWork(null),
    );
    return () => {
      current = false;
    };
  }, [carries, hostId, picking, runId]);

  const close = () => dialog.current?.close();
  const show = (next: Step) => {
    if (live.current) setStep(next);
  };

  /** Moves it to `target`. `clone` is whether the user agreed to clone its repository there. */
  const move = async (target: Host, clone = false) => {
    const where = target.name;
    const doing = (what: string) => show({ kind: "moving", where, what });
    const state = states[hosts.findIndex((h) => h.id === target.id)];
    const read = () => {
      doing(t("Reading the thread"));
      return call(hostId, "thread/export", { runId });
    };
    try {
      let thread: ExportedThread;
      let place: Omit<ThreadReceiveParams, "thread"> | undefined;
      let finish = (_received: string): Promise<unknown> =>
        call(hostId, "thread/archive", { runId, archived: true });
      if (carriesTo(state)) {
        const cloneThere = async (missing: Repo) => {
          const what = t("Cloning {{repo}} onto {{computer}}", {
            repo: missing.name,
            computer: where,
          });
          const cloned = await cloneOnto(hostId, missing, target.id, (line) =>
            show({ kind: "moving", where, what, clone: line }),
          );
          if (typeof cloned === "string") throw new Error(cloned);
          if ("url" in cloned)
            throw new Error(
              t(
                "{{path}} on {{computer}} is another folder. Clone {{repo}} somewhere else there, then move the thread.",
                { path: cloned.path, computer: where, repo: missing.name },
              ),
            );
          return cloned;
        };
        const carried = await carryWork({
          from: hostId,
          runId,
          repo: inRepo,
          to: target.id,
          where,
          clone: inRepo && clone ? () => cloneThere(inRepo) : undefined,
          doing,
        });
        if (!carried) return show({ kind: "offerClone", target, repo: inRepo!.name });
        const { packed, ...there } = carried;
        place = there;
        finish = (received) => finishMove(hostId, packed, target.id, received);
        thread = await read();
      } else {
        // First, as a running thread is refused before its branch is pushed.
        thread = await read();
        if (inRepo) place = await pushBranch(hostId, runId, inRepo, target, doing);
      }
      doing(t("Moving the conversation"));
      const moved = await call(target.id, "thread/receive", { thread, ...place });
      doing(t("Archiving it here"));
      await finish(moved.thread.id);
      show({ kind: "done", hostId: target.id, threadId: moved.thread.id, where });
    } catch (error) {
      show({ kind: "failed", why: error instanceof Error ? error.message : String(error) });
    }
  };

  const heading: Record<Step["kind"], [string, string]> = {
    pick: [
      t("Move to another computer"),
      t("{{title}} continues on the computer you pick.", { title }),
    ],
    offerClone: [
      step.kind === "offerClone"
        ? t("Clone {{name}} on {{host}}", { name: step.repo, host: step.target.name })
        : "",
      t("It isn't there yet. The thread moves once it's cloned."),
    ],
    moving: [
      step.kind === "moving" ? t("Moving to {{computer}}", { computer: step.where }) : "",
      t("Then it continues there."),
    ],
    done: [
      step.kind === "done" ? t("Moved to {{computer}}", { computer: step.where }) : "",
      t("It's archived here."),
    ],
    failed: [t("Couldn't move it"), t("The thread is still here.")],
  };
  const [heading1, line] = heading[step.kind];

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto max-h-[90vh] w-[34rem] max-w-[94vw] rounded-xl border border-border bg-background text-foreground shadow-composer backdrop:bg-black/50 backdrop:backdrop-blur-sm"
    >
      <div className="flex max-h-[90vh] flex-col">
        <header className="flex items-start gap-3 px-6 pt-5 pb-4">
          <span
            className={`grid size-9 shrink-0 place-items-center rounded-xl border border-border bg-surface [&_svg]:size-4.5 ${step.kind === "done" ? "text-added" : "text-muted-foreground"}`}
          >
            {step.kind === "done" ? <CircleCheck aria-hidden /> : <MonitorUp aria-hidden />}
          </span>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate text-heading font-semibold tracking-tight">
              {heading1}
            </h2>
            <p className="mt-0.5 truncate text-body text-muted-foreground">{line}</p>
          </div>
          <IconButton label={t("Close")} onClick={close}>
            <X aria-hidden />
          </IconButton>
        </header>

        {step.kind === "pick" &&
          (hosts.length ? (
            <ul
              aria-label={t("Your computers")}
              className="mx-6 mb-5 min-h-0 overflow-y-auto rounded-xl border border-border bg-surface p-1"
            >
              {hosts.map((host, i) => {
                const state = states[i];
                const takes = has(state, "threadMove");
                const whole = carriesTo(state);
                const partly = inRepo
                  ? t(
                      "Pushes its branch, so commit everything first. Update Parallax on both computers to move it as it is.",
                    )
                  : t(
                      "Moves only the conversation. Update Parallax on both computers to move its files too.",
                    );
                const status =
                  state?.status === "connected"
                    ? takes
                      ? whole
                        ? t("Connected")
                        : partly
                      : t("Update Parallax there to move threads to it")
                    : state
                      ? statusLabel(state)
                      : t("Connecting…");
                return (
                  <li key={host.id} className="flex items-center gap-3 rounded-lg px-2.5 py-2">
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background">
                      <DeviceIcon
                        icon={host.icon ?? "laptop"}
                        className="size-4 text-muted-foreground"
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium">{host.name}</span>
                      <span
                        className={`block text-meta text-faint-foreground ${takes ? "" : "truncate"}`}
                      >
                        {status}
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={
                        !takes ||
                        source?.status !== "connected" ||
                        // What goes along shows first.
                        (whole && work === undefined)
                      }
                      className={primaryButton}
                      onClick={() => void move(host)}
                    >
                      {t("Move here")}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mx-6 mb-5 rounded-xl border border-border bg-surface px-4 py-3 text-body text-muted-foreground">
              {t("No other computers yet. Add one in Settings > Computers.")}
            </p>
          ))}

        {step.kind === "pick" && hosts.length > 0 && (inRepo || states.some(carriesTo)) && (
          <div className="mx-6 -mt-2 mb-5 text-meta text-faint-foreground">
            <p>
              {work?.pointers
                ? t("Files Git ignores, such as .env, and the contents of Git LFS files stay here.")
                : t("Files Git ignores, such as .env, stay here.")}
            </p>
            {work?.filtered && (
              <p>
                {t(
                  "Of files a Git filter changes, such as {{path}}, only what's committed goes along.",
                  { path: work.filtered },
                )}
              </p>
            )}
            {work?.images && <p>{t("Pictures in its conversation stay here.")}</p>}
            {work?.cut && (
              <p>{t("Its conversation is too long to move whole. The oldest part stays here.")}</p>
            )}
          </div>
        )}

        {step.kind === "pick" && work && work.untrackedCount > 0 && states.some(carriesTo) && (
          <NewFiles names={work.untracked} count={work.untrackedCount} />
        )}

        {step.kind === "offerClone" && (
          <Footer>
            <button type="button" className={quietButton} onClick={() => show({ kind: "pick" })}>
              {t("Back")}
            </button>
            <button
              type="button"
              className={primaryButton}
              onClick={() => void move(step.target, true)}
            >
              {t("Clone and move")}
            </button>
          </Footer>
        )}

        {step.kind === "moving" &&
          (step.clone === undefined ? (
            <Working>{step.what}</Working>
          ) : (
            <div className="mx-6 mb-6">
              <CloneProgress title={step.what} line={step.clone} />
            </div>
          ))}

        {step.kind === "done" && work?.pointers && (
          <p className="mx-6 mb-5 text-body text-muted-foreground">
            {t("Run git lfs pull in its folder there to get its Git LFS files.")}
          </p>
        )}

        {step.kind === "done" && (
          <Footer>
            <button
              type="button"
              className={primaryButton}
              onClick={() => {
                onOpen(step.hostId, step.threadId);
                close();
              }}
            >
              {t("Open thread")}
            </button>
          </Footer>
        )}

        {step.kind === "failed" && (
          <>
            <p
              role="alert"
              className="mx-6 mb-5 flex items-start gap-2 rounded-xl border border-border bg-surface px-4 py-3 text-body [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0"
            >
              <CircleX aria-hidden className="text-danger" />
              {step.why}
            </p>
            <Footer>
              <button type="button" className={quietButton} onClick={close}>
                {t("Close")}
              </button>
              <button
                type="button"
                className={primaryButton}
                onClick={() => show({ kind: "pick" })}
              >
                {t("Try again")}
              </button>
            </Footer>
          </>
        )}
      </div>
    </dialog>
  );
}

/** The files that move although Git doesn't track them: `count`, of which `names` are the first. */
function NewFiles({ names, count }: { names: string[]; count: number }) {
  const more = count - names.length;
  return (
    <div className="mx-6 -mt-3 mb-5 min-h-0 text-meta text-faint-foreground">
      <p>
        {t("{{count}} new files that Git doesn't track yet go along:", {
          count,
          defaultValue_one: "{{count}} new file that Git doesn't track yet goes along:",
        })}
      </p>
      <ul className="mt-1 max-h-24 overflow-y-auto font-mono text-muted-foreground">
        {names.map((name) => (
          <li key={name} className="break-all">
            {name}
          </li>
        ))}
        {more > 0 && <li>+{more}</li>}
      </ul>
    </div>
  );
}

/**
 * Moves thread `runId`'s branch through `origin`, for a plxd on either end without
 * `threadMoveWork`: this computer pushes it and `target` fetches it. Resolves to where
 * `thread/receive` puts the thread. Throws why it can't, for people.
 */
async function pushBranch(
  hostId: string,
  runId: string,
  repo: Repo,
  target: Host,
  doing: (what: string) => void,
): Promise<{ repo: string; base: string }> {
  const where = target.name;
  const status = await call(hostId, "agent/gitStatus", { runId });
  if (status.changes)
    throw new Error(t("It has uncommitted changes. Commit or discard them, then move it."));
  if (!status.branch) throw new Error(t("Its folder has no branch checked out to move."));
  const { url } = await call(hostId, "repo/remote", { repo: repo.id });
  if (!url) throw new Error(t("{{repo}} has no origin to move through.", { repo: repo.name }));
  // Found before anything is pushed, so a refusal leaves nothing behind.
  doing(t("Finding the repository on {{computer}}", { computer: where }));
  const found = (await call(target.id, "repo/match", { origin: url })).repo;
  if (!found)
    throw new Error(
      t("{{computer}} doesn't have this repository. Clone it there, then move it.", {
        computer: where,
      }),
    );
  doing(t("Pushing its branch"));
  await call(hostId, "agent/push", { runId });
  // The commit it pushed, to check the other computer fetched it and not an older one.
  const { commit } = await call(hostId, "repo/fetchBase", {
    repo: repo.id,
    base: `refs/heads/${status.branch}`,
  });
  const base = `origin/${status.branch}`;
  const fetched = await call(target.id, "repo/fetchBase", { repo: found.id, base });
  if (fetched.commit !== commit)
    throw new Error(
      t("{{computer}} couldn't fetch {{branch}}. Check it's online, then try again.", {
        computer: where,
        branch: status.branch,
      }),
    );
  return { repo: found.id, base };
}
