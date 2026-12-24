import { t } from "i18next";
import { BookOpen, ChevronDown, CircleAlert, FileText, Inbox, Target } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import type { ContextFile } from "../protocol/generated/protocol";
import { AddContext, StagedFiles, useFileDrop, type RowProgress } from "./AddContext";
import { useShownConnection } from "./ConnectionStatus";
import {
  AllFiles,
  board,
  ContextBody,
  ContextReader,
  shownPath,
  type OrchestratorContext,
} from "./ContextPanel";
import { sizeOf } from "./documents";
import { describeError } from "./errors";
import { dayLabel } from "./locale";
import { sectionsOf, useMemory, type Memory } from "./MemoryPanel";
import {
  addable,
  addContextFile,
  contextCaps,
  stagedRows,
  withFiles,
  type StagedFile,
  type StagedRow,
} from "./stagedFiles";
import { stored } from "./stored";
import { Button } from "./ui/controls";
import { ConfirmDialog } from "./ui/Dialog";
import { Spinner } from "./ui/marks";

type SectionId = "plan" | "files" | "memory";

/** The Context tab's sections the user folded, for every orchestrator. */
const folded = stored<SectionId[]>("parallax.contextFolded", [], (value, fallback) =>
  Array.isArray(value)
    ? value.filter((id): id is SectionId => ["plan", "files", "memory"].includes(id))
    : fallback,
);

/** Files with a section of their own: the plan, and what Memory holds. */
const elsewhere = /^(?:notes|brief|instructions)\.md$|^(?:memory|knowledge|proposals)\//;

/**
 * An orchestrator's Context tab: what it and its threads work from. Plan is the status board it
 * keeps, Files are what the user added and what its agents wrote, and Memory sums up what they
 * know, which the settings show in full (`onManage`). A file opens over the tab, with the way back.
 * `onAskPlan` puts a request for a plan in the composer.
 */
export function ContextView({
  hostId,
  orchestrator,
  repo,
  context,
  onAskPlan,
  onManage,
}: {
  hostId: string;
  orchestrator: string;
  /** The repo entry whose memory its agents read too. */
  repo?: string;
  context: OrchestratorContext;
  onAskPlan: () => void;
  onManage: () => void;
}) {
  const { files, loaded, error, retry } = context;
  const connection = useShownConnection(hostId);
  const capabilities = connection?.status === "connected" ? connection.capabilities : {};
  // The files opened one from another, the last in front, and what opened the first.
  const [trail, setTrail] = useState<string[]>([]);
  const opener = useRef<Element | null>(null);
  const tab = useRef<HTMLDivElement>(null);
  const open = (path: string) => {
    if (trail.length === 0) opener.current = document.activeElement;
    setTrail((paths) => [...paths, path]);
  };
  const back = () => setTrail((paths) => paths.slice(0, -1));
  const path = trail.at(-1);
  const reading = files.find((f) => f.path === path);
  useEffect(() => {
    const from = opener.current;
    if (path !== undefined || !from) return;
    opener.current = null;
    // Its row may have gone meanwhile, and a press on the plan itself focuses nothing.
    const back = tab.current?.contains(from) ? from : tab.current?.querySelector("h3 button");
    if (back instanceof HTMLElement) back.focus();
  }, [path]);

  const plan = files.find((f) => f.path === board);
  const others = files.filter((f) => !elsewhere.test(f.path));
  return (
    <>
      {path !== undefined &&
        (reading ? (
          <ContextReader
            key={reading.path}
            hostId={hostId}
            orchestrator={orchestrator}
            files={files}
            file={reading}
            onOpen={open}
            onBack={back}
          />
        ) : (
          <div className="flex flex-col items-start gap-3 px-4 pt-4">
            <p className="text-body text-muted-foreground">
              {t("{{file}} is no longer here.", { file: shownPath(path) })}
            </p>
            <Button size="sm" variant="outline" onClick={back} autoFocus>
              {t("Back")}
            </Button>
          </div>
        ))}
      <div
        ref={tab}
        hidden={path !== undefined}
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-6"
        aria-label={t("Context")}
        role="region"
      >
        <div className="mx-auto w-full max-w-3xl divide-y divide-border">
          {/* Plan and Files come in one list, so it fails, and is tried again, once for both. */}
          {error && (
            <div role="alert" className="flex items-start gap-2 px-2 py-3 text-body">
              <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{t("Couldn’t load shared context")}</p>
                <p className="mt-0.5 text-meta wrap-anywhere text-muted-foreground">{error}</p>
              </div>
              {retry && (
                <Button size="sm" variant="outline" onClick={retry}>
                  {t("Retry")}
                </Button>
              )}
            </div>
          )}
          {(!error || loaded) && (
            <Disclosure
              id="plan"
              title={t("Plan")}
              end={
                plan && (
                  <span className="text-meta text-faint-foreground">
                    {t("Updated {{day}}", { day: dayOf(plan.modifiedAt) })}
                  </span>
                )
              }
            >
              {plan ? (
                <Clipped more={t("Open full plan")} onMore={() => open(board)}>
                  <ContextBody
                    hostId={hostId}
                    orchestrator={orchestrator}
                    files={files}
                    file={plan}
                    onOpen={open}
                  />
                </Clipped>
              ) : loaded ? (
                <Nothing
                  text={t("No plan yet.")}
                  action={
                    <Button size="sm" variant="outline" onClick={onAskPlan}>
                      {t("Ask for a plan")}
                    </Button>
                  }
                />
              ) : (
                <Loading />
              )}
            </Disclosure>
          )}
          {(!error || loaded) && (
            <Files
              key={`${hostId}/${orchestrator}`}
              hostId={hostId}
              orchestrator={orchestrator}
              context={context}
              files={others}
              onOpen={open}
            />
          )}
          <Disclosure
            id="memory"
            title={t("Memory")}
            end={
              "memory" in capabilities && (
                <Button size="sm" onClick={onManage}>
                  {t("Manage")}
                </Button>
              )
            }
          >
            {"memory" in capabilities ? (
              <MemorySummary
                hostId={hostId}
                orchestrator={orchestrator}
                repo={repo}
                onManage={onManage}
              />
            ) : (
              <Nothing text={t("This host doesn't keep memory.")} />
            )}
          </Disclosure>
        </div>
      </div>
    </>
  );
}

const dayOf = (at: string) => {
  const label = dayLabel(Date.parse(at), Date.now(), { month: "short", day: "numeric" });
  return label === t("Today") ? t("today") : label === t("Yesterday") ? t("yesterday") : label;
};

/** One of the tab's sections, folded by its heading, with `end` beside that. */
function Disclosure({
  id,
  title,
  end,
  children,
}: {
  id: SectionId;
  title: string;
  end?: ReactNode;
  children: ReactNode;
}) {
  const closed = folded.use().includes(id);
  const bodyId = useId();
  return (
    <section aria-label={title} className="py-2">
      <div className="flex h-8 items-center gap-2 pr-1">
        <h3 className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={!closed}
            aria-controls={bodyId}
            onClick={() =>
              folded.set(closed ? folded.get().filter((s) => s !== id) : [...folded.get(), id])
            }
            className="flex h-8 w-full items-center gap-1.5 rounded-lg px-2 text-left text-body font-medium hover:bg-hover"
          >
            <ChevronDown
              aria-hidden
              className={`size-3.5 shrink-0 text-faint-foreground transition-transform duration-fast motion-reduce:transition-none ${closed ? "-rotate-90" : ""}`}
            />
            <span className="truncate">{title}</span>
          </button>
        </h3>
        {end}
      </div>
      <div id={bodyId} hidden={closed} className="pt-1 pb-2">
        {children}
      </div>
    </section>
  );
}

const Nothing = ({ text, action }: { text: string; action?: ReactNode }) => (
  <div className="flex flex-col items-start gap-2.5 px-2 pt-0.5 text-body text-muted-foreground">
    {text}
    {action}
  </div>
);

const Problem = ({ text }: { text: string }) => (
  <p role="alert" className="px-2 text-body text-danger">
    {text}
  </p>
);

const Loading = () => <Spinner label={t("Loading…")} className="mx-2 my-1" />;

/** The most of a plan the tab shows before Open full plan, in pixels. */
const planHeight = 260;

/**
 * `children` cut to a height, fading out over a button that opens all of it. While it's cut it's
 * only a picture: a press anywhere opens it, and Tab goes to the button rather than to a link under
 * the fade.
 */
function Clipped({
  more,
  onMore,
  children,
}: {
  more: string;
  onMore: () => void;
  children: ReactNode;
}) {
  const inner = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  useEffect(() => {
    const el = inner.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // A little over isn't worth a button.
    const observer = new ResizeObserver(() => {
      // Hidden, as while a file is open over it, it has no height to go by.
      if (el.offsetHeight > 0) setCut(el.offsetHeight > planHeight + 40);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="px-2">
      <div
        className={cut ? "overflow-hidden mask-b-from-[calc(100%-1.5rem)]" : undefined}
        style={cut ? { maxHeight: planHeight } : undefined}
        onClick={cut ? onMore : undefined}
      >
        <div
          ref={inner}
          inert={cut}
          className={cut ? "[&_a]:text-inherit! [&_button]:text-inherit!" : ""}
        >
          {children}
        </div>
      </div>
      {cut && (
        <Button size="sm" onClick={onMore} className="mt-1 -ml-2">
          {more}
        </Button>
      )}
    </div>
  );
}

/** Files, where the user adds their own by the + or a drop, and removes them. */
function Files({
  hostId,
  orchestrator,
  context,
  files,
  onOpen,
}: {
  hostId: string;
  orchestrator: string;
  context: OrchestratorContext;
  files: ContextFile[];
  onOpen: (path: string) => void;
}) {
  const caps = contextCaps(useShownConnection(hostId));
  const [queue, setQueue] = useState<StagedFile[]>([]);
  const [sending, setSending] = useState<{ path: string; share: number }>();
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());
  const [problem, setProblem] = useState<string>();
  // What the user picked that would take a file's place, until they say.
  const [asking, setAsking] = useState<{ files: StagedFile[]; clashes: number }>();
  const replaceDialog = useRef<HTMLDialogElement>(null);
  const [removing, setRemoving] = useState<ContextFile>();
  const [removal, setRemoval] = useState<{ busy?: boolean; error?: string }>({});
  const removeDialog = useRef<HTMLDialogElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const busy = !!sending;

  const send = async (more: StagedFile[]) => {
    if (!caps || more.length === 0) return;
    setQueue(more);
    setSent(new Set());
    setFailures(new Map());
    const failed = new Map<string, string>();
    for (const f of more) {
      setSending({ path: f.path, share: 0 });
      const why = await addContextFile(hostId, orchestrator, f, caps, (share) =>
        setSending({ path: f.path, share }),
      );
      if (why) failed.set(f.path, why);
      else setSent((all) => new Set(all).add(f.path));
    }
    setSending(undefined);
    setFailures(failed);
    // Those that are in show in the list; what's left failed, to try again.
    setQueue(more.filter((f) => failed.has(f.path)));
  };
  const add = (picked: StagedFile[], unread?: string) => {
    if (!caps || (picked.length === 0 && !unread)) return;
    const { files: ok, problem } = addable(picked, caps);
    setProblem(problem ?? unread);
    // What failed before goes again with them.
    const next = withFiles(queue, ok);
    if (ok.length === 0) return;
    const had = new Set(context.files.map((f) => f.path));
    const clashes = next.filter((f) => had.has(`files/${f.path}`)).length;
    if (clashes === 0) return void send(next);
    setAsking({ files: next, clashes });
    replaceDialog.current?.showModal();
  };
  const { over, reading, drop } = useFileDrop(add, !!caps && !busy);

  const remove = async (file: ContextFile) => {
    setRemoval({ busy: true });
    const answer = await window.parallax.request(hostId, "context/removeFile", {
      project: orchestrator,
      path: file.path,
    });
    if ("error" in answer) return setRemoval({ error: describeError(answer.error) });
    context.onRemoved?.(answer.result.files);
    setRemoval({});
    removeDialog.current?.close();
    addButton.current?.focus();
  };

  const rows = stagedRows(queue);
  const progress = (row: StagedRow): RowProgress => ({
    sent: row.files.filter((f) => sent.has(f.path)).length,
    share: row.files.some((f) => f.path === sending?.path) ? sending?.share : undefined,
    failed: row.files.map((f) => failures.get(f.path)).find((why) => why !== undefined),
  });
  const one = asking?.clashes === 1 ? asking.files.find((f) => has(context, f)) : undefined;
  return (
    <div
      {...drop}
      className={over ? "rounded-xl bg-accent/8 outline-2 -outline-offset-2 outline-accent" : ""}
    >
      <Disclosure
        id="files"
        title={t("Files")}
        end={
          <>
            {files.length > 0 && (
              <span className="text-meta text-faint-foreground tabular-nums">{files.length}</span>
            )}
            {caps && <AddContext ref={addButton} disabled={busy || reading} onAdd={add} />}
          </>
        }
      >
        {(rows.length > 0 || problem) && (
          <div className="flex flex-col gap-2 px-2 pb-2">
            {rows.length > 0 && (
              <StagedFiles
                rows={rows}
                progress={progress}
                onRemove={
                  busy
                    ? undefined
                    : (row) => setQueue((all) => all.filter((f) => !row.files.includes(f)))
                }
                onEmptied={() => addButton.current?.focus()}
              />
            )}
            {!busy && failures.size > 0 && queue.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void send(queue)}
                className="self-start"
              >
                {t("Try again")}
              </Button>
            )}
            {problem && <Problem text={problem} />}
          </div>
        )}
        {files.length > 0 ? (
          <AllFiles
            files={files}
            onOpen={onOpen}
            onRemove={
              caps &&
              ((file) => {
                setRemoving(file);
                setRemoval({});
                removeDialog.current?.showModal();
              })
            }
          />
        ) : !context.loaded ? (
          <Loading />
        ) : (
          rows.length === 0 && (
            <Nothing
              text={
                caps ? t("Drop files or folders here for its threads to read.") : t("No files yet.")
              }
            />
          )
        )}
      </Disclosure>
      <ConfirmDialog
        ref={replaceDialog}
        title={
          one
            ? t("Replace {{name}}?", { name: one.path })
            : t("Replace {{count}} files?", {
                count: asking?.clashes ?? 0,
                defaultValue_one: "Replace {{count}} file?",
              })
        }
        action={t("Replace")}
        onConfirm={() => {
          replaceDialog.current?.close();
          if (asking) void send(asking.files);
        }}
      >
        {one
          ? t("The one here is {{old}}, and yours is {{new}}.", {
              old: sizeOf(context.files.find((f) => f.path === `files/${one.path}`)?.size ?? 0),
              new: sizeOf(one.file.size),
            })
          : t("Files with the same names are already here.")}
      </ConfirmDialog>
      <ConfirmDialog
        ref={removeDialog}
        title={t("Remove {{name}}?", { name: removing ? shownPath(removing.path) : "" })}
        action={t("Remove")}
        busy={removal.busy ? t("Removing…") : undefined}
        error={removal.error}
        onConfirm={() => removing && void remove(removing)}
      >
        {t("Its threads won't be able to read it any more. Your own copy stays where it is.")}
      </ConfirmDialog>
    </div>
  );
}

const has = (context: OrchestratorContext, f: StagedFile) =>
  context.files.some((c) => c.path === `files/${f.path}`);

/** What the agents know, in a few rows, each opening it in full. */
function MemorySummary({
  hostId,
  orchestrator,
  repo,
  onManage,
}: {
  hostId: string;
  orchestrator: string;
  repo?: string;
  onManage: () => void;
}) {
  const { files, error } = useMemory(hostId, orchestrator, repo);
  const sections = files && sectionsOf(files);
  const brief = useText(hostId, sections?.brief);
  if (!sections) return error ? <Problem text={error} /> : <Loading />;
  const entries =
    sections.entries.reduce((sum, g) => sum + g.files.length, 0) + sections.review.length;
  const row = (icon: ReactNode, label: ReactNode, tone = "") => (
    <button
      type="button"
      onClick={onManage}
      className={`flex min-h-8 w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-body hover:bg-hover [&>svg]:mt-[3px] [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-faint-foreground ${tone}`}
    >
      {icon}
      <span className="line-clamp-3 min-w-0 flex-1">{label}</span>
    </button>
  );
  if (!sections.brief && !entries && !sections.knowledge.length && !sections.proposals.length)
    return <Nothing text={t("Nothing yet. Agents propose lasting facts as they work.")} />;
  return (
    <>
      {sections.proposals.length > 0 &&
        row(
          <Inbox aria-hidden />,
          t("{{count}} proposals to review", {
            count: sections.proposals.length,
            defaultValue_one: "{{count}} proposal to review",
          }),
          "[&>svg]:text-warning! font-medium",
        )}
      {sections.brief && row(<Target aria-hidden />, brief ?? t("Brief"))}
      {entries > 0 &&
        row(
          <BookOpen aria-hidden />,
          t("{{count}} memory entries", {
            count: entries,
            defaultValue_one: "{{count}} memory entry",
          }),
        )}
      {sections.knowledge.length > 0 &&
        row(
          <FileText aria-hidden />,
          t("{{count}} documents", {
            count: sections.knowledge.length,
            defaultValue_one: "{{count}} document",
          }),
        )}
      {error && <Problem text={error} />}
    </>
  );
}

/** A memory file's words, without its Markdown's marks, or undefined until they're read. */
function useText(hostId: string, file: Memory | undefined) {
  const [text, setText] = useState<string>();
  useEffect(() => {
    if (!file) return setText(undefined);
    let stopped = false;
    void window.parallax
      .request(hostId, "memory/read", { scope: file.scope, path: file.path })
      .then((answer) => {
        if (stopped || "error" in answer) return;
        setText(
          answer.result.content
            // Its headings say less than what's under them.
            .replace(/^#+ .*\n(?=\s*\S)/gm, "")
            .replace(/^\s*(?:#+|[-*]|>)\s+/gm, "")
            .replace(/[*_`]/g, "")
            .replace(/\s+/g, " ")
            .trim() || undefined,
        );
      });
    return () => {
      stopped = true;
    };
  }, [hostId, file]);
  return text;
}
