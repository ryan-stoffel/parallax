import { t } from "i18next";
import { Paperclip } from "lucide-react";
import { useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";

import type { ConnectionState } from "../preload/bridge";
import type {
  ChosenIcon,
  Orchestrator,
  OrchestratorAutonomy,
  OrchestratorCreateParams,
  OrchestratorPermission,
} from "../protocol/generated/protocol";
import { AddContext, StagedFiles, useFileDrop, type RowProgress } from "./AddContext";
import { useShownConnection } from "./ConnectionStatus";
import {
  addable,
  addContextFile,
  contextCaps,
  sorted,
  stagedRows,
  withFiles,
  type StagedFile,
  type StagedRow,
} from "./stagedFiles";
import { describeError } from "./errors";
import { type Host } from "./hosts";
import { IconPicker } from "./IconPicker";
import { iconImageBytes } from "./images";
import { notify } from "./notifications";
import { autonomyLevels } from "./OrchestratorPermission";
import type { JustGiven } from "./OrchestratorWelcome";
import { orchestratorPrefs } from "./prefs";
import { ProjectIcon } from "./Sidebar";
import type { ThreadsView } from "./threads";
import { IconButton, Picker } from "./ui";
import { Button, Switch } from "./ui/controls";
import { uuidv7 } from "./uuidv7";
import { WorkspaceMenu, type Workspace, type WorkspaceSource } from "./WorkspaceMenu";

/** What New thread's dialog asks of the form it holds. */
export type NewOrchestratorHandle = {
  /** Whether closing now would lose something: what the user typed or added, or a try under way. */
  dirty: () => boolean;
  /** Focuses the name, selected so typing replaces the one suggested. */
  focus: () => void;
};

/**
 * New orchestrator thread, New thread's dialog's other side (0111). It asks what Claude's New
 * project does: a name with its icon, what to work on, and files to start with, all but the name
 * optional, then where it runs and what its agents may do. The name starts as its repository's, so
 * Enter alone creates one.
 *
 * What to work on becomes its brief (`brief.md`), which it and its threads read (0043), and the
 * files go in its context folder, so both wait until plxd has made it. If one of those fails, the
 * orchestrator stays: the form says what's missing and offers to try again or open it, and a file
 * that failed can be removed or added again. Closing the dialog while it works leaves it working,
 * and a notice says how it went.
 *
 * It shows only what the Workspace's host can keep: an icon (`orchestratorEdit`, 0032), the brief
 * (`memory`), files (`orchestratorFiles`), autonomy (0043), and full access (Bypass, 0042).
 */
export function NewOrchestratorForm({
  ref,
  hosts,
  hostId,
  create,
  workspace: chosen,
  suggested,
  onWorkspace,
  onAdd,
  isShown,
  onReview,
  onCancel,
  onCreated,
  onOpen,
}: {
  ref: Ref<NewOrchestratorHandle>;
  hosts: Host[];
  /** The open host, which `create` makes it on. */
  hostId: string;
  /** Creates it on the open host, whose list then has it at once. */
  create: ThreadsView["createOrchestrator"];
  /** The one the user chose. */
  workspace?: Workspace;
  /** Where it starts until they do. With something in the form, it keeps the one it had. */
  suggested?: Workspace;
  onWorkspace: (workspace: Workspace) => void;
  /** Opens the add palette, for the Workspace menu's ways to add a repository. */
  onAdd: (source: WorkspaceSource) => void;
  /** Whether the user is looking at the form now, rather than having closed it. */
  isShown: () => boolean;
  /** Shows the form again, from a notice that it failed. */
  onReview: () => void;
  /** Closes it and forgets what's in it. */
  onCancel: () => void;
  /** It's made, with `given`. `open` says to go to it, as when the user watched it finish. */
  onCreated: (hostId: string, orchestrator: Orchestrator, given: JustGiven, open: boolean) => void;
  /** Opens one made earlier, from its notice, leaving what the form has now. */
  onOpen: (hostId: string, orchestrator: Orchestrator, given: JustGiven) => void;
}) {
  // The repository's folder name until one is typed.
  const [typed, setTyped] = useState<string>();
  const nameField = useRef<HTMLInputElement>(null);
  const [goal, setGoal] = useState("");
  const [files, setFiles] = useState<StagedFile[]>([]);
  // Files that would replace a different one staged at their path, until the user says.
  const [clashing, setClashing] = useState<StagedFile[]>([]);
  const [problem, setProblem] = useState<string>();
  const [chosenIcon, setChosenIcon] = useState<ChosenIcon>();
  // Settings > Orchestrators' defaults, as they were when the form opened.
  const [defaults] = useState(() => orchestratorPrefs.get());
  const [fullAccess, setFullAccess] = useState(defaults.fullAccess);
  const [chosenAutonomy, setAutonomy] = useState<OrchestratorAutonomy>(defaults.autonomy);
  // Whether a blank name says to enter one: once the user has left it blank.
  const [leftBlank, setLeftBlank] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<"creating" | "adding">();
  // Once plxd has made it, what's left is its brief and files, which a retry goes on with.
  const [made, setMade] = useState<{ hostId: string; orchestrator: Orchestrator }>();
  const briefSaved = useRef(false);
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState<{ path: string; share: number }>();
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());
  const frozen = !!busy || !!made;
  const dirty =
    typed !== undefined ||
    goal !== "" ||
    files.length > 0 ||
    chosenIcon !== undefined ||
    fullAccess !== defaults.fullAccess ||
    chosenAutonomy !== defaults.autonomy ||
    frozen;

  // What's suggested moves as other threads start, but a draft stays where it was written for.
  const held = useRef(suggested);
  if (!dirty || !held.current) held.current = suggested;
  const given = chosen ?? held.current;
  // A computer removed since then isn't one to create on.
  const workspace = given && hosts.some((h) => h.id === given.hostId) ? given : undefined;
  const name = (typed ?? workspace?.repo.name ?? "").trim();

  const addButton = useRef<HTMLButtonElement>(null);
  const pickerId = useId();
  const addId = useId();
  const nameId = useId();
  const goalId = useId();

  // The Workspace's host decides, since the orchestrator is made there. Without `orchestratorEdit`
  // its plxd would drop an icon, so none is shown or sent.
  const madeOn = made?.hostId ?? workspace?.hostId ?? hostId;
  const now = useShownConnection(madeOn);
  // While it's disconnected, the form keeps the fields it had and waits, rather than make one
  // without what's in them.
  const last = useRef<{ hostId: string; connection: ConnectionState }>(undefined);
  if (now?.status === "connected") last.current = { hostId: madeOn, connection: now };
  const connection = last.current?.hostId === madeOn ? last.current.connection : now;
  const offline = now !== undefined && now.status !== "connected";
  const hostName = hosts.find((h) => h.id === madeOn)?.name ?? "";
  const capabilities = connection?.status === "connected" ? connection.capabilities : {};
  const iconable = "orchestratorEdit" in capabilities;
  const maxImageBytes = iconImageBytes(connection);
  let icon = iconable ? chosenIcon : undefined;
  // Nor an image where it would drop that (0038), after a Workspace on another host.
  if (icon?.image && maxImageBytes === undefined) icon = { ...icon, image: undefined };
  const permission: OrchestratorPermission | undefined =
    "orchestratorPermission" in capabilities ? (fullAccess ? "bypass" : "auto") : undefined;
  const autonomy = "orchestratorAutonomy" in capabilities ? chosenAutonomy : undefined;
  const briefs = "memory" in capabilities;
  const caps = contextCaps(connection);

  useImperativeHandle(ref, () => ({
    dirty: () => dirty,
    focus: () => {
      nameField.current?.focus();
      if (typed === undefined) nameField.current?.select();
    },
  }));

  /** Stages `more`, each to be sent even where one at its path went, or failed to, before. */
  const put = (more: StagedFile[]) => {
    const paths = new Set(more.map((f) => f.path));
    setFiles((all) => withFiles(all, more));
    setSent((all) => new Set([...all].filter((path) => !paths.has(path))));
    setFailures((all) => new Map([...all].filter(([path]) => !paths.has(path))));
  };
  const stage = (more: StagedFile[], unread?: string) => {
    if (!caps || (more.length === 0 && !unread)) return;
    const { files: ok, problem } = addable(more, caps);
    // One that failed is there to be replaced, so that asks nothing.
    const { fresh, clashing: asks } = sorted(
      files.filter((f) => !failures.has(f.path)),
      ok,
    );
    put(fresh);
    setClashing((all) => withFiles(all, asks));
    setProblem(problem ?? unread);
  };
  const resolve = (clashes: StagedFile[], replace: boolean) => {
    if (replace) put(clashes);
    setClashing((all) => all.filter((f) => !clashes.includes(f)));
    addButton.current?.focus();
  };
  const { over, reading, drop } = useFileDrop(stage, !!caps && !busy);

  // The last try's params, whose id a retry with the same host, name, path, icon, mode, and
  // autonomy sends again (0007).
  const attempt = useRef<OrchestratorCreateParams & { hostId: string; repoPath: string }>(
    undefined,
  );
  const make = async (workspace: Workspace) => {
    const last = attempt.current;
    const params =
      last?.hostId === workspace.hostId &&
      last.name === name &&
      last.repoPath === workspace.repo.path &&
      last.icon?.name === icon?.name &&
      last.icon?.color === icon?.color &&
      last.icon?.image === icon?.image &&
      last.permission === permission &&
      last.autonomy === autonomy
        ? last
        : {
            hostId: workspace.hostId,
            id: uuidv7(),
            name,
            repoPath: workspace.repo.path,
            ...(icon && { icon }),
            ...(permission && { permission }),
            ...(autonomy && { autonomy }),
          };
    attempt.current = params;
    const orchestrator =
      params.hostId === hostId
        ? await create(
            params.id,
            params.name,
            params.repoPath,
            params.icon,
            params.permission,
            params.autonomy,
          )
        : await createOn(params.hostId, params);
    return typeof orchestrator === "string"
      ? orchestrator
      : { hostId: params.hostId, orchestrator };
  };

  /** Saves the brief, then sends each file not yet in. Resolves to what's missing, or undefined. */
  const fill = async (hostId: string, { id }: Orchestrator) => {
    if (briefs && goal.trim() && !briefSaved.current) {
      const answer = await window.parallax.request(hostId, "memory/write", {
        scope: { kind: "orchestrator", id },
        path: "brief.md",
        content: `${goal.trim()}\n`,
      });
      if ("error" in answer)
        return t("{{name}} is made, but what to work on wasn’t saved: {{error}}", {
          name,
          error: describeError(answer.error),
        });
      briefSaved.current = true;
    }
    if (!caps) return undefined;
    const failed = new Map<string, string>();
    for (const f of files) {
      if (sent.has(f.path)) continue;
      setSending({ path: f.path, share: 0 });
      const why = await addContextFile(hostId, id, f, caps, (share) =>
        setSending({ path: f.path, share }),
      );
      if (why) failed.set(f.path, why);
      else setSent((all) => new Set(all).add(f.path));
    }
    setSending(undefined);
    setFailures(failed);
    return failed.size > 0
      ? t("{{name}} is made, but {{count}} files weren’t added.", {
          name,
          count: failed.size,
          defaultValue_one: "{{name}} is made, but {{count}} file wasn’t added.",
        })
      : undefined;
  };

  // Files still to be asked about, or read. A host that takes none asks nothing.
  const unsettled = (!!caps && clashing.length > 0) || reading;
  const missing =
    files.some((f) => !sent.has(f.path)) ||
    (briefs && !!goal.trim() && !briefSaved.current) ||
    unsettled;
  const complete = !!made && !missing;
  // One that's made and has it all only has to open, even with its computer gone.
  const ready = !busy && (complete || (!!workspace && !!name && !offline && !unsettled));
  const submit = async () => {
    if (!ready) return;
    setError(undefined);
    setProblem(undefined);
    setFailures(new Map());
    setBusy(made ? "adding" : "creating");
    const fail = (title: string, why: string) => {
      setBusy(undefined);
      setError(why);
      if (!isShown())
        notify({
          tone: "error",
          title,
          body: why,
          action: { label: t("Review", { context: "verb" }), run: onReview },
        });
    };
    const at = made ?? (await make(workspace!));
    if (typeof at === "string") return fail(t("Couldn’t create {{name}}", { name }), at);
    setMade(at);
    setBusy("adding");
    const why = await fill(at.hostId, at.orchestrator);
    if (why) return fail(t("{{name}} isn’t complete", { name }), why);
    done(at);
  };

  const done = (at: { hostId: string; orchestrator: Orchestrator }) => {
    const watching = isShown();
    const given = { goal: briefSaved.current, files: caps ? files.length : 0 };
    onCreated(at.hostId, at.orchestrator, given, watching);
    // Closed while it was working: say so rather than take the user away from what they're doing.
    if (!watching)
      notify({
        tone: "success",
        title: t("{{name}} is ready", { name }),
        action: {
          label: t("Open thread"),
          run: () => onOpen(at.hostId, at.orchestrator, given),
        },
      });
  };

  const rows = stagedRows(files);
  const progress = (row: StagedRow): RowProgress => ({
    sent: row.files.filter((f) => sent.has(f.path)).length,
    share: row.files.some((f) => f.path === sending?.path) ? sending?.share : undefined,
    failed: row.files.map((f) => failures.get(f.path)).find((why) => why !== undefined),
  });

  return (
    <>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        {...drop}
      >
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <Question
            id={nameId}
            label={t("Name")}
            error={
              leftBlank && !name ? { id: `${nameId}-error`, text: t("Enter a name") } : undefined
            }
          >
            <div
              className={`flex h-10 items-center gap-1.5 pr-2.5 pl-1.5 ${control} ${frozen ? "opacity-60" : ""}`}
            >
              {iconable ? (
                <IconButton
                  label={t("Choose icon")}
                  popoverTarget={pickerId}
                  aria-haspopup="dialog"
                  disabled={frozen}
                >
                  <ProjectIcon icon={icon} className="size-5" />
                </IconButton>
              ) : (
                <span className="grid size-7 shrink-0 place-items-center">
                  <ProjectIcon className="size-5" />
                </span>
              )}
              <input
                ref={nameField}
                id={nameId}
                placeholder={t("Orchestrator name")}
                value={typed ?? workspace?.repo.name ?? ""}
                onChange={(e) => setTyped(e.target.value)}
                onBlur={() => setLeftBlank(!name)}
                aria-invalid={(leftBlank && !name) || undefined}
                aria-describedby={leftBlank && !name ? `${nameId}-error` : undefined}
                disabled={frozen}
                spellCheck={false}
                autoComplete="off"
                className="h-full min-w-0 flex-1 bg-transparent text-body placeholder:text-faint-foreground focus-visible:outline-none"
              />
            </div>
          </Question>
          {briefs && (
            <Question id={goalId} label={t("What do you want to work on?")} optional>
              <textarea
                id={goalId}
                placeholder={t("Plan the next release and keep track of what blocks it")}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing)
                    return;
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }}
                disabled={frozen}
                className={`block h-18 w-full resize-none px-3 py-2 text-body placeholder:text-faint-foreground disabled:opacity-60 short:h-13 ${control}`}
              />
            </Question>
          )}
          {caps && (
            <Question
              label={t("Context")}
              optional
              // Its list shows two rows, so this says how many files there are.
              count={files.length}
              action={<AddContext ref={addButton} id={addId} disabled={!!busy} onAdd={stage} />}
            >
              {rows.length > 0 ? (
                <div className={`rounded-lg ${over ? "outline-2 outline-ring" : ""}`}>
                  <StagedFiles
                    rows={rows}
                    progress={frozen ? progress : undefined}
                    onRemove={
                      busy
                        ? undefined
                        : (row) =>
                            setFiles((all) =>
                              all.filter((f) => sent.has(f.path) || !row.files.includes(f)),
                            )
                    }
                    onEmptied={() => addButton.current?.focus()}
                    clashing={clashing}
                    onResolve={resolve}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  popoverTarget={addId}
                  // The + says the same, and is the one the keyboard stops at.
                  tabIndex={-1}
                  disabled={!!busy}
                  className={`flex h-18 w-full items-center justify-center gap-2 rounded-lg border border-dashed short:h-12 text-body transition-colors ${over ? "border-ring bg-accent/5 text-foreground" : "border-faint-foreground/50 text-muted-foreground enabled:hover:bg-hover"}`}
                >
                  <Paperclip aria-hidden className="size-4" />
                  {over
                    ? t("Drop to add")
                    : reading
                      ? t("Adding files…")
                      : t("Drop files or folders here")}
                </button>
              )}
              {problem && (
                <p role="alert" className="mt-1.5 text-meta text-danger">
                  {problem}
                </p>
              )}
            </Question>
          )}
        </div>
        {/* Out of what scrolls, so what its agents may do is in sight as it's created. */}
        <div className="shrink-0 border-t border-border px-5 py-2.5">
          <Setting label={t("Workspace")}>
            <WorkspaceMenu
              hosts={hosts}
              value={workspace}
              disabled={frozen}
              onChange={(next) => {
                setError(undefined);
                onWorkspace(next);
              }}
              onAdd={onAdd}
            />
          </Setting>
          {autonomy && (
            <Setting label={t("Autonomy")}>
              <Picker
                label={t("Autonomy")}
                align="end"
                panelClassName="w-72"
                disabled={frozen}
                options={autonomyLevels.map((l) => ({
                  value: l.value,
                  label: t(l.name),
                  description: t(l.detail),
                }))}
                value={autonomy}
                onChange={(next) => setAutonomy(next as OrchestratorAutonomy)}
              />
            </Setting>
          )}
          {permission && (
            <Setting
              label={t("Full access")}
              detail={fullAccess ? t("Run commands and edit files without asking") : undefined}
            >
              <span className="pr-1.5">
                <Switch
                  label={t("Full access")}
                  checked={fullAccess}
                  onChange={setFullAccess}
                  disabled={frozen}
                />
              </span>
            </Setting>
          )}
        </div>
        <div className="flex min-h-14 shrink-0 items-center gap-2 border-t border-border px-5 py-3">
          {((error && !complete) || (offline && !busy)) && (
            <div className="mr-2 max-h-24 min-w-0 flex-1 overflow-y-auto text-meta">
              {error && !complete && (
                <p role="alert" className="text-danger">
                  {error}
                </p>
              )}
              {offline && !busy && (
                <p role="status" className="text-muted-foreground">
                  {now.status === "connecting"
                    ? t("Reconnecting to {{name}}…", { name: hostName })
                    : t("{{name}} isn't connected.", { name: hostName })}
                </p>
              )}
            </div>
          )}
          {complete ? undefined : made && !busy ? (
            <Button
              className="ml-auto"
              onClick={() =>
                onCreated(
                  made.hostId,
                  made.orchestrator,
                  { goal: briefSaved.current, files: sent.size },
                  true,
                )
              }
            >
              {t("Open thread")}
            </Button>
          ) : (
            // Once plxd is making it there's nothing to cancel, so the X closes it.
            !busy && (
              <Button className="ml-auto" onClick={onCancel}>
                {t("Cancel")}
              </Button>
            )
          )}
          <Button
            type="submit"
            variant="primary"
            className={busy || complete ? "ml-auto" : ""}
            disabled={!ready}
          >
            {busy === "creating"
              ? t("Creating…")
              : busy
                ? t("Adding files…")
                : complete
                  ? t("Open thread")
                  : made
                    ? t("Retry")
                    : t("Create orchestrator")}
          </Button>
        </div>
      </form>
      {/* Outside the form, so Enter in the picker never creates the orchestrator. */}
      {iconable && (
        <IconPicker
          id={pickerId}
          value={icon}
          onPick={setChosenIcon}
          maxImageBytes={maxImageBytes}
        />
      )}
    </>
  );
}

/** A text field's look here. The name's ring goes around its icon too, but isn't the icon's. */
const control =
  "rounded-lg border border-border bg-background transition-colors hover:border-faint-foreground/60 focus-visible:border-transparent focus-visible:outline-2 focus-visible:outline-ring has-[input:focus-visible]:border-transparent has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-ring";

/** One thing the form asks: its label, over the field with `id`, or over a group with none. */
function Question({
  id,
  label,
  optional,
  count = 0,
  error,
  action,
  children,
}: {
  id?: string;
  label: string;
  optional?: boolean;
  /** How many files it has, said in place of its being optional. */
  count?: number;
  /** What's wrong with it, beside its label, so nothing under it moves. */
  error?: { id: string; text: string };
  action?: ReactNode;
  children: ReactNode;
}) {
  const text = (
    <>
      {label}
      {optional && (
        <span className="ml-1.5 text-meta font-normal text-faint-foreground">
          {count > 0
            ? t("{{count}} files", { count, defaultValue_one: "{{count}} file" })
            : t("(optional)")}
        </span>
      )}
    </>
  );
  return (
    <div
      role={id ? undefined : "group"}
      aria-label={id ? undefined : label}
      className="mt-4 first:mt-0 short:mt-2.5"
    >
      <div className={`flex items-center justify-between ${action ? "mb-1 h-7" : "mb-1.5"}`}>
        {id ? (
          <label htmlFor={id} className="text-body font-medium">
            {text}
          </label>
        ) : (
          <span className="text-body font-medium">{text}</span>
        )}
        {error && (
          <span id={error.id} role="alert" className="mr-auto ml-2 text-meta text-danger">
            {error.text}
          </span>
        )}
        {action}
      </div>
      {children}
    </div>
  );
}

/** One of the settings under the questions, its control at the row's end. */
function Setting({
  label,
  detail,
  children,
}: {
  label: string;
  detail?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-4 short:min-h-8">
      <span aria-hidden className="flex min-w-0 items-baseline gap-2 text-body">
        <span className="shrink-0">{label}</span>
        {detail && <span className="text-meta text-muted-foreground">{detail}</span>}
      </span>
      {children}
    </div>
  );
}

/** `orchestrator/create` on a host that isn't open. Its list has the orchestrator once it's opened. */
async function createOn(
  hostId: string,
  { id, name, repoPath, icon, permission, autonomy }: OrchestratorCreateParams,
): Promise<Orchestrator | string> {
  const answer = await window.parallax.request(hostId, "orchestrator/create", {
    id,
    name,
    repoPath,
    ...(icon && { icon }),
    ...(permission && { permission }),
    ...(autonomy && { autonomy }),
  });
  return "error" in answer ? describeError(answer.error) : answer.result.orchestrator;
}
