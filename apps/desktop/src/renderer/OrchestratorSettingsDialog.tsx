import { t } from "i18next";
import {
  Archive,
  Bell,
  Brain,
  GitMerge,
  Settings,
  ShieldCheck,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { flushSync } from "react-dom";

import { msg } from "../i18n";
import type { Orchestrator } from "../protocol/generated/protocol";
import { useLastCapabilities } from "./ConnectionStatus";
import { MemoryPanel } from "./MemoryPanel";
import { MiniPrompt } from "./MiniPrompt";
import { keepsDeletedWorktrees } from "./settings/hostSettings";
import {
  AccessSection,
  GeneralSection,
  LandingSection,
  lands,
  LimitsSection,
  ModelsSection,
  NotificationsSection,
  useSaves,
} from "./settings/orchestratorSections";
import { moveTab, Row, Section } from "./settings/parts";
import { orchestratorLoss } from "./Sidebar";
import type { ThreadsView } from "./threads";
import { IconButton } from "./ui";
import { Button } from "./ui/controls";
import { ConfirmDialog, Dialog } from "./ui/Dialog";
import { Spinner } from "./ui/marks";

export type SettingsPage = "general" | "notifications" | "memory" | "landing" | "access" | "remove";

const pages: { id: SettingsPage; name: string; icon: LucideIcon }[] = [
  { id: "general", name: msg("General"), icon: Settings },
  { id: "notifications", name: msg("Notifications"), icon: Bell },
  { id: "memory", name: msg("Memory"), icon: Brain },
  { id: "landing", name: msg("Landing"), icon: GitMerge },
  { id: "access", name: msg("Access and limits"), icon: ShieldCheck },
  { id: "remove", name: msg("Archive and delete"), icon: Archive },
];

export interface OrchestratorSettingsHandle {
  open: (page?: SettingsPage) => void;
}

/**
 * An orchestrator's settings (0112), which its gear opens over its chat, a page at a time: its
 * name, instructions, and models, its notifications, its memory, where its threads land, what they
 * may do, and archiving or deleting it. Everything saves as it changes, and Close waits for what's
 * on its way. Key it by host and orchestrator.
 */
export function OrchestratorSettingsDialog({
  ref,
  ...props
}: {
  ref: Ref<OrchestratorSettingsHandle>;
  hostId: string;
  orchestrator: Orchestrator;
  view: ThreadsView;
  /** The repo entry whose memory its agents read too. */
  repo?: string;
  /** How many runs deleting it removes, its own among them. */
  runs: number;
  /** Opens Settings on the app's own notifications. */
  onOpenNotifications: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Its pages are drawn only from its opening until it has faded out.
  const [page, setPage] = useState<SettingsPage>();
  const gone = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(gone.current), []);
  useImperativeHandle(ref, () => ({
    open: (to = "general") => {
      window.clearTimeout(gone.current);
      setPage(to);
      if (!dialog.current?.open) dialog.current?.showModal();
    },
  }));
  const titleId = useId();
  const close = useRef<() => void>(undefined);
  return (
    <Dialog
      ref={dialog}
      width="xl"
      aria-labelledby={titleId}
      className="h-[37.5rem] max-h-[calc(100vh-2rem)] overflow-hidden"
      // Escape and a click outside go through its own Close, which waits for what's being saved.
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        close.current?.();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close.current?.();
      }}
      onClose={(e) => {
        if (e.target !== e.currentTarget) return;
        gone.current = window.setTimeout(() => setPage(undefined), 250);
      }}
    >
      {page && (
        <Pages
          {...props}
          titleId={titleId}
          page={page}
          onPage={setPage}
          onClose={() => dialog.current?.close()}
          close={close}
        />
      )}
    </Dialog>
  );
}

function Pages({
  hostId,
  orchestrator,
  view,
  repo,
  runs,
  onOpenNotifications,
  titleId,
  page,
  onPage,
  onClose,
  close,
}: Omit<Parameters<typeof OrchestratorSettingsDialog>[0], "ref"> & {
  titleId: string;
  page: SettingsPage;
  onPage: (page: SettingsPage) => void;
  onClose: () => void;
  /** Set to what closes it, for the dialog's own ways to. */
  close: { current?: () => void };
}) {
  const capabilities = useLastCapabilities(hostId);
  const saves = useSaves(orchestrator, view);
  const section = { hostId, orchestrator, saves };
  const root = useRef<HTMLDivElement>(null);
  const losing = useRef<HTMLDialogElement>(null);
  const discarding = useRef(false);
  /** Closes it, then does `next`, unless text of the user's would be lost: then it asks first. */
  const requestClose = async (next?: () => void) => {
    // A field saves as it's left.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const saved = await saves.settled();
    // A memory edit has a Save of its own.
    if (saved && !root.current?.querySelector('[data-unsaved="draft"]')) {
      onClose();
      next?.();
    } else if (!losing.current?.open) losing.current?.showModal();
  };
  /** Goes back to the text it asked about, on whichever page that is. */
  const keepEditing = () => {
    if (discarding.current) return void (discarding.current = false);
    const field = root.current?.querySelector<HTMLElement>("[data-unsaved]");
    const at = field?.closest<HTMLElement>("[data-page]")?.dataset["page"];
    if (!field || !at) return;
    flushSync(() => onPage(at as SettingsPage));
    field.focus();
  };
  useLayoutEffect(() => {
    close.current = () => void requestClose();
  });
  const shown = pages.filter(
    ({ id }) =>
      (id !== "memory" || "memory" in capabilities) &&
      (id !== "landing" || lands(capabilities, orchestrator)) &&
      (id !== "access" ||
        "orchestratorPermission" in capabilities ||
        "orchestratorAutonomy" in capabilities ||
        "orchestratorPlacement" in capabilities),
  );
  const current = shown.find((p) => p.id === page) ?? shown[0]!;
  // A page stays, hidden, once it's been looked at, so another one never costs what's typed in it.
  const seen = useRef(new Set<SettingsPage>()).current;
  seen.add(current.id);
  const baseId = useId();
  const tabId = (id: SettingsPage) => `${baseId}-${id}`;
  const panelId = (id: SettingsPage) => `${baseId}-${id}-page`;
  const run = orchestrator.run ? view.state.runs[orchestrator.run] : undefined;
  return (
    <div ref={root} className="flex h-full flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border pr-2.5 pl-5">
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-reading font-semibold">
          {t("Orchestrator settings")}
        </h2>
        <span
          role="status"
          className="flex items-center gap-1.5 pr-1 text-meta text-faint-foreground"
        >
          {saves.status === "saving" ? (
            <>
              <Spinner size="sm" />
              {t("Saving…")}
            </>
          ) : (
            saves.status === "saved" && t("Saved")
          )}
        </span>
        <IconButton label={t("Close")} onClick={() => void requestClose()}>
          <X />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-1">
        <div
          role="tablist"
          aria-label={t("Orchestrator settings")}
          aria-orientation="vertical"
          onKeyDown={moveTab}
          className="flex w-47 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border bg-sidebar p-2 max-sm:w-12"
        >
          {shown.map(({ id, name, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={tabId(id)}
              aria-controls={seen.has(id) ? panelId(id) : undefined}
              aria-selected={id === current.id}
              tabIndex={id === current.id ? 0 : -1}
              title={t(name)}
              onClick={() => onPage(id)}
              className="flex min-h-8 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-body text-muted-foreground hover:bg-hover hover:text-foreground aria-selected:bg-selected aria-selected:text-foreground max-sm:justify-center max-sm:px-0 [&_svg]:size-4 [&_svg]:shrink-0"
            >
              <Icon aria-hidden />
              <span className="max-sm:sr-only">{t(name)}</span>
            </button>
          ))}
        </div>
        {pages
          .filter(({ id }) => seen.has(id))
          .map(({ id }) => (
            <div
              key={id}
              id={panelId(id)}
              role="tabpanel"
              aria-labelledby={tabId(id)}
              data-page={id}
              hidden={id !== current.id}
              // The memory list has a scroll of its own, over the box that asks for a change.
              className={
                id === "memory"
                  ? "flex min-w-0 flex-1 flex-col"
                  : "min-w-0 flex-1 overflow-y-auto px-5 pt-5 pb-1 [&>section]:mb-7"
              }
            >
              {id === "general" ? (
                <>
                  <GeneralSection {...section} />
                  <ModelsSection {...section} state={view.state} />
                </>
              ) : id === "notifications" ? (
                <NotificationsSection
                  {...section}
                  onOpenSettings={() => void requestClose(onOpenNotifications)}
                />
              ) : id === "memory" ? (
                <MemoryPanel
                  hostId={hostId}
                  orchestrator={orchestrator.id}
                  repo={repo}
                  titles={view.state.titles}
                  footer={<MiniPrompt hostId={hostId} orchestratorRun={run} />}
                />
              ) : id === "landing" ? (
                <LandingSection
                  {...section}
                  repoId={view.state.repos.find((r) => r.path === orchestrator.repoPath)?.id}
                />
              ) : id === "access" ? (
                <>
                  <AccessSection {...section} />
                  <LimitsSection {...section} />
                </>
              ) : (
                <Remove
                  hostId={hostId}
                  orchestrator={orchestrator}
                  view={view}
                  runs={runs}
                  onArchived={() => void requestClose()}
                  onDeleted={onClose}
                />
              )}
            </div>
          ))}
      </div>
      <ConfirmDialog
        ref={losing}
        title={t("Discard unsaved changes?")}
        action={t("Discard changes")}
        cancel={t("Keep editing")}
        onConfirm={() => {
          discarding.current = true;
          losing.current?.close();
          onClose();
        }}
        onClose={keepEditing}
      >
        {t("Closing loses what you typed and haven’t saved.")}
      </ConfirmDialog>
    </div>
  );
}

/** Putting it away, or deleting it with everything it holds. */
function Remove({
  hostId,
  orchestrator,
  view,
  runs,
  onArchived,
  onDeleted,
}: {
  hostId: string;
  orchestrator: Orchestrator;
  view: ThreadsView;
  runs: number;
  onArchived: () => void;
  onDeleted: () => void;
}) {
  const capabilities = view.capabilities;
  const [kept, setKept] = useState(false);
  const [busy, setBusy] = useState<"archive" | "delete">();
  const [error, setError] = useState<string>();
  const confirm = useRef<HTMLDialogElement>(null);
  const archived = view.state.threads.find((th) => th.id === orchestrator.run)?.archived;
  const archive = async () => {
    setBusy("archive");
    setError(undefined);
    const failed = await view.archive(orchestrator.run!, !archived);
    setBusy(undefined);
    if (failed) setError(failed);
    else onArchived();
  };
  const remove = async () => {
    setBusy("delete");
    setError(undefined);
    // Running agents are stopped first, so this can take a moment. The app leaves it once it's
    // gone from the list.
    const failed = await view.removeOrchestrator(orchestrator.id);
    setBusy(undefined);
    if (failed) return setError(failed);
    confirm.current?.close();
    onDeleted();
  };
  return (
    <>
      <Section title={t("Archive and delete")}>
        <Row
          title={archived ? t("Unarchive orchestrator") : t("Archive orchestrator")}
          description={
            !orchestrator.run
              ? t("Send it a message first. Until then there's nothing to archive.")
              : archived
                ? t("Puts it back in the sidebar.")
                : t("Moves it to Archived in the sidebar. New activity brings it back.")
          }
        >
          <Button
            size="sm"
            variant="outline"
            disabled={!orchestrator.run || !!busy}
            onClick={() => void archive()}
          >
            <Archive aria-hidden />
            {archived ? t("Unarchive") : t("Archive")}
          </Button>
        </Row>
        {"orchestratorDelete" in capabilities && (
          <Row
            title={t("Delete orchestrator")}
            description={t(
              "Stops its threads and removes their transcripts. This can't be undone.",
            )}
          >
            <Button
              size="sm"
              variant="outline"
              className="text-danger!"
              disabled={!!busy}
              onClick={() => {
                setError(undefined);
                void keepsDeletedWorktrees(hostId).then(setKept);
                confirm.current?.showModal();
              }}
            >
              <Trash2 aria-hidden />
              {t("Delete…")}
            </Button>
          </Row>
        )}
      </Section>
      {error && !confirm.current?.open && (
        <p role="alert" className="px-1 text-body text-danger">
          {error}
        </p>
      )}
      <ConfirmDialog
        ref={confirm}
        title={t("Delete this orchestrator?")}
        action={t("Delete")}
        busy={busy === "delete" ? t("Deleting…") : undefined}
        error={error}
        onConfirm={() => void remove()}
      >
        {t("“{{title}}” goes for good", { title: orchestrator.name })}
        {orchestratorLoss(runs, kept)}
      </ConfirmDialog>
    </>
  );
}
