import { t } from "i18next";
import { Search, SlidersHorizontal, X } from "lucide-react";
import {
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { flushSync } from "react-dom";

import { msg } from "../i18n";
import type { Orchestrator, Repo } from "../protocol/generated/protocol";
import { close, Footer, navigate } from "./AddDialog";
import type { Host } from "./hosts";
import { NewOrchestratorForm, type NewOrchestratorHandle } from "./NewOrchestratorForm";
import type { JustGiven } from "./OrchestratorWelcome";
import { pickerPrefs, setPickerPrefs, type PickerPrefs } from "./prefs";
import { RepoIcon } from "./Sidebar";
import { noRepo, type OtherRepo, type ThreadGroup, type ThreadsView } from "./threads";
import {
  IconButton,
  Menu,
  menuHeading,
  MenuOption,
  RowBadge,
  rowShortcut,
  searchField,
  Segmented,
  ToolbarMenuRow,
  useModHeld,
} from "./ui";
import { Dialog } from "./ui/Dialog";
import type { Workspace, WorkspaceSource } from "./WorkspaceMenu";

/** An orchestrator thread New thread's picker offers to continue. */
export interface PickerOrchestrator {
  /** `<host>/<id>`. */
  key: string;
  name: string;
  icon: ReactNode;
  /** Its computer, its branch, or what it last did. */
  hint?: string;
  open: () => void;
}

/** What the dialog starts: a thread, or an orchestrator thread. */
export type PickerKind = "thread" | "orchestrator";

export type NewThreadPickerHandle = {
  /** Opens the dialog, on Thread unless told otherwise, or switches the open one. */
  open: (kind?: PickerKind) => void;
  /** Whether it's the one dialog open, with none over it. */
  isOnTop: () => boolean;
};

const kinds: { value: PickerKind; name: string }[] = [
  { value: "thread", name: msg("Thread") },
  { value: "orchestrator", name: msg("Orchestrator") },
];

const orders: { value: PickerPrefs["order"]; label: string }[] = [
  { value: "recent", label: msg("Recently used") },
  { value: "name", label: msg("Name") },
  { value: "added", label: msg("Date added") },
];

/** How many rows Page Up and Page Down move. */
const page = 5;

/**
 * New thread's dialog, which Mod+N opens on Thread and Mod+Shift+O on Orchestrator (0111). One size
 * for both, so switching moves nothing.
 *
 * Thread lists which repository, or Chat, a new thread goes in, then the orchestrator threads to
 * continue (0093). Up and Down move and wrap, Home, End, Page Up, and Page Down jump, Enter picks,
 * Mod+1 to Mod+9 pick that row, Escape closes, and Tab in the search goes to Orchestrator. The
 * footer's menu sets the order, row size, and whether it lists orchestrators (`pickerPrefs`). Each
 * repository shows its path but not its computer, since the computer is chosen after it
 * (PLX-1498). Picking closes it and calls `onPick` with the group's id, for one of the other
 * computers' repositories `onPickElsewhere` with its computer and entry, or an orchestrator's
 * `open`.
 *
 * Orchestrator is the form that makes one (NewOrchestratorForm), already filled in for the
 * repository last used, so Enter alone creates it. What's typed there stays through a switch to
 * Thread and back, and when the dialog closes, until it's created or cancelled.
 */
export function NewThreadPicker({
  ref,
  hosts,
  groups,
  repos,
  hostId,
  elsewhere,
  lastUsed,
  onPick,
  onPickElsewhere,
  orchestrators = [],
  openHost,
  createOrchestrator,
  onOrchestrator,
  onAddWorkspace,
}: {
  ref: Ref<NewThreadPickerHandle>;
  /** Every computer, any of which an orchestrator can be made on. */
  hosts: Host[];
  /** Repositories and Chat, as the sidebar groups them. */
  groups: ThreadGroup[];
  /** The host's repo entries, for each group's icon and path. */
  repos: Repo[];
  /** The computer new threads start on. */
  hostId: string;
  /** The other computers' repositories, listed among the host's own. */
  elsewhere: OtherRepo[];
  /** When a repository last had a thread, in ms, by `<host>/<entry>`. */
  lastUsed: ReadonlyMap<string, number>;
  onPick: (groupId: string) => void;
  onPickElsewhere: (hostId: string, groupId: string) => void;
  /** The orchestrator threads to continue, most recently active first. */
  orchestrators?: PickerOrchestrator[];
  /** The open computer, which `createOrchestrator` makes one on. */
  openHost: string;
  createOrchestrator: ThreadsView["createOrchestrator"];
  /** Opens an orchestrator thread the form made with `given`. */
  onOrchestrator: (hostId: string, orchestrator: Orchestrator, given: JustGiven) => void;
  /** Adds a repository for an orchestrator thread, over this dialog, and gives `onAdded` it. */
  onAddWorkspace: (source: WorkspaceSource, onAdded: (workspace: Workspace) => void) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [kind, setKind] = useState<PickerKind>("thread");
  const prefs = pickerPrefs.use();
  const modHeld = useModHeld();
  const listId = useId();
  const menuId = useId();
  // As of opening, so another thread's prompt never moves a row under the active one.
  const [usedAtOpen, setUsedAtOpen] = useState(lastUsed);
  // The form, there from the first look at it until it's created, cancelled, or closed untouched.
  const form = useRef<NewOrchestratorHandle>(null);
  const [drafting, setDrafting] = useState(false);
  const [workspace, setWorkspace] = useState<Workspace>();
  const shownKind = useRef(kind);
  shownKind.current = kind;

  // Bumped for a new form, once the last one's draft is done with. That waits until the dialog is
  // next asked for, so it fades out as it was.
  const [draft, setDraft] = useState(0);
  const spent = useRef(false);
  const change = (next: PickerKind) => {
    setKind(next);
    if (spent.current) {
      spent.current = false;
      setDraft((n) => n + 1);
      setWorkspace(undefined);
      setDrafting(next === "orchestrator");
    } else if (next === "orchestrator") setDrafting(true);
  };
  const show = (next: PickerKind) => {
    // Rendered before showModal, so it never shows the other kind first, and before its focus.
    flushSync(() => {
      change(next);
      if (dialog.current?.open) return;
      setUsedAtOpen(lastUsed);
      setQuery("");
      setActive(0);
    });
    if (!dialog.current?.open) dialog.current?.showModal();
    if (next === "orchestrator") form.current?.focus();
    else search.current?.focus();
  };
  const forget = () => {
    spent.current = true;
  };
  useImperativeHandle(ref, () => ({
    open: (start = "thread") => show(start),
    isOnTop: () => {
      const open = document.querySelectorAll("dialog[open]");
      return open.length === 1 && open[0] === dialog.current;
    },
  }));

  // The arrow keys move between the two as radios do, and keep the focus there; a click goes on to
  // what it showed.
  const arrowed = useRef(false);
  const switchKind = (next: PickerKind) => {
    if (!arrowed.current) return show(next);
    change(next);
  };

  // Each row's value is its group id, or for another computer's repository, `host/entry`, since
  // entry ids are only unique per computer.
  type Row = {
    value: string;
    name: string;
    icon: ReactNode;
    /** Its second line. */
    hint?: string;
    /** That the hint is a path, whose end says the most, so it's cut from the start. */
    path?: boolean;
    pick: () => void;
  };

  // Every repository, wherever it is, and what starting in one needs.
  const places = [
    ...groups
      .filter((g) => g.id !== noRepo)
      .flatMap((g) => {
        const repo = repos.find((r) => r.id === g.id);
        return repo ? [{ hostId, repo, pick: () => onPick(g.id), name: g.name }] : [];
      }),
    ...elsewhere.map((o) => ({
      hostId: o.host.id,
      repo: o.repo,
      pick: () => onPickElsewhere(o.host.id, o.repo.id),
      name: o.repo.name,
    })),
  ];
  const used = (p: (typeof places)[number]) => usedAtOpen.get(`${p.hostId}/${p.repo.id}`) ?? 0;
  // Where an orchestrator thread starts unless another is chosen: the repository used last.
  const latest = places.reduce<(typeof places)[number] | undefined>(
    (last, p) => (!last || used(p) > used(last) ? p : last),
    undefined,
  );
  if (prefs.order === "name") places.sort((a, b) => a.name.localeCompare(b.name));
  if (prefs.order === "recent") places.sort((a, b) => used(b) - used(a));
  if (prefs.order === "added")
    places.sort((a, b) => Date.parse(a.repo.createdAt) - Date.parse(b.repo.createdAt));
  const noRepoGroup = groups.find((g) => g.id === noRepo);

  const repoRows: Row[] = [
    ...places.map((p) => ({
      value: p.hostId === hostId ? p.repo.id : `${p.hostId}/${p.repo.id}`,
      name: p.name,
      icon: <RepoIcon repo={p.repo} />,
      hint: p.repo.path,
      path: true,
      pick: p.pick,
    })),
    ...(noRepoGroup
      ? [
          {
            value: noRepo,
            name: t("No repo"),
            icon: <RepoIcon repo={undefined} />,
            pick: () => onPick(noRepo),
          },
        ]
      : []),
  ];
  const orchestratorRows: Row[] = prefs.orchestrators
    ? orchestrators.map((o) => ({
        value: `orchestrator:${o.key}`,
        name: o.name,
        icon: o.icon,
        hint: o.hint,
        pick: o.open,
      }))
    : [];
  const rows = [...repoRows, ...orchestratorRows];

  // Every word has to match its name or second line, and matches in the name come first.
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const inName = (row: Row) => words.every((w) => row.name.toLowerCase().includes(w));
  const matching = (all: Row[]) => {
    const found = all.filter((row) => {
      const text = `${row.name} ${row.hint ?? ""}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    return [...found.filter(inName), ...found.filter((row) => !inName(row))];
  };
  const shownRepos = matching(repoRows);
  const shownOrchestrators = matching(orchestratorRows);
  const shown = [...shownRepos, ...shownOrchestrators];
  const current = shown[Math.min(active, shown.length - 1)];

  // The active row stays in view as the keys move it. A section's label sticks over the list, and
  // the list's scroll padding keeps the row clear of it. The first row shows its label too.
  useEffect(() => {
    if (shown[0] === current) list.current?.scrollTo?.({ top: 0 });
    else
      list.current
        ?.querySelector<HTMLElement>("[data-active]")
        ?.scrollIntoView?.({ block: "nearest" });
  }, [current?.value, query, prefs.compact]);

  const option = (row: Row) => {
    const i = shown.indexOf(row);
    return (
      <button
        key={row.value}
        id={`${listId}-${row.value}`}
        type="submit"
        role="option"
        aria-selected={row === current}
        name="group"
        value={row.value}
        data-active={row === current || undefined}
        // Chromium sends a mouse move with no movement when a row scrolls under a resting pointer,
        // which would take the active row back from the keyboard.
        onMouseMove={(e) => {
          if (e.movementX !== 0 || e.movementY !== 0) setActive(i);
        }}
        className={`flex w-full items-center gap-3 rounded-lg px-2.5 text-left data-active:bg-hover ${prefs.compact ? "py-1.5" : "min-h-12 py-1.5"}`}
      >
        {row.icon}
        <span className={`min-w-0 flex-1 ${prefs.compact ? "flex items-baseline gap-2.5" : ""}`}>
          <span
            className={`truncate text-body font-medium ${prefs.compact ? "max-w-[60%] shrink-0" : "block leading-[18px]"}`}
          >
            {row.name}
          </span>
          <RowHint row={row} />
        </span>
        {modHeld && i < 9 && <RowBadge index={i} />}
      </button>
    );
  };

  return (
    <Dialog
      ref={dialog}
      width="lg"
      aria-label={kind === "thread" ? t("New thread in") : t("New orchestrator thread")}
      onClose={(e) => {
        // A popover's or a file chooser's own close comes up here too.
        if (e.target !== e.currentTarget) return;
        // A workspace chosen is kept too, even with nothing else changed.
        if (!workspace && !form.current?.dirty()) forget();
      }}
      // A click on the backdrop, outside the panel, closes it.
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
      className="h-[min(37rem,calc(100vh-2rem))] flex-col overflow-hidden open:flex"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-border px-5 py-3">
        <div
          onKeyDown={(e) => {
            arrowed.current = e.key.startsWith("Arrow");
          }}
          onPointerDown={() => {
            arrowed.current = false;
          }}
        >
          <Segmented
            label={t("Start")}
            options={kinds.map((k) => ({ ...k, name: t(k.name) }))}
            value={kind}
            onChange={switchKind}
          />
        </div>
        <IconButton label={t("Close")} onClick={() => dialog.current?.close()}>
          <X />
        </IconButton>
      </div>
      {drafting && (
        <div hidden={kind !== "orchestrator"} className="flex min-h-0 flex-1 flex-col">
          <NewOrchestratorForm
            key={draft}
            ref={form}
            hosts={hosts}
            hostId={openHost}
            create={createOrchestrator}
            workspace={workspace}
            suggested={latest && { hostId: latest.hostId, repo: latest.repo }}
            onWorkspace={setWorkspace}
            onAdd={(source) => onAddWorkspace(source, setWorkspace)}
            isShown={() => !!dialog.current?.open && shownKind.current === "orchestrator"}
            onReview={() => show("orchestrator")}
            onCancel={() => {
              forget();
              dialog.current?.close();
            }}
            onCreated={(hostId, orchestrator, given, open) => {
              forget();
              if (!open) return;
              dialog.current?.close();
              onOrchestrator(hostId, orchestrator, given);
            }}
            onOpen={(hostId, orchestrator, given) => {
              dialog.current?.close();
              onOrchestrator(hostId, orchestrator, given);
            }}
          />
        </div>
      )}
      <form
        method="dialog"
        hidden={kind !== "thread"}
        className="flex min-h-0 flex-1 flex-col"
        // The dialog closes itself on submit; the button that submitted says what was picked.
        onSubmit={(e) => {
          const value = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
          rows.find((row) => row.value === value)?.pick();
        }}
        onKeyDown={(e) => {
          const n = rowShortcut(e);
          const last = shown.length - 1;
          const at = current ? shown.indexOf(current) : 0;
          // Where the key moves the active row. With text typed, Home and End stay the box's.
          const moves: Record<string, number> = {
            ArrowDown: at === last ? 0 : at + 1,
            ArrowUp: at === 0 ? last : at - 1,
            PageDown: Math.min(at + page, last),
            PageUp: Math.max(at - page, 0),
            ...(!query && { Home: 0, End: last }),
          };
          const to = moves[e.key];
          if (n !== undefined) {
            // Not the sidebar's row too.
            e.preventDefault();
            e.stopPropagation();
            const row = shown[n];
            if (row) e.currentTarget.requestSubmit(submitterFor(e.currentTarget, row.value));
          } else if (to !== undefined && shown.length > 0) {
            e.preventDefault();
            setActive(to);
            // Shift+Tab stays the browser's, which is how the keyboard reaches the options button.
          } else if (e.key === "Tab" && !e.shiftKey && e.target === search.current) {
            e.preventDefault();
            show("orchestrator");
          } else if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
            e.preventDefault();
            if (current)
              e.currentTarget.requestSubmit(submitterFor(e.currentTarget, current.value));
          }
        }}
      >
        <label className={`mx-5 mt-4 mb-1 shrink-0 ${searchField}`}>
          <Search aria-hidden className="size-4 shrink-0 text-faint-foreground" />
          <input
            // The native attribute, so showModal focuses the search box.
            ref={(el) => {
              search.current = el;
              el?.setAttribute("autofocus", "");
            }}
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={current && `${listId}-${current.value}`}
            aria-label={t("Search repositories and orchestrator threads")}
            placeholder={
              prefs.orchestrators ? t("Search repositories and orchestrator threads") : t("Search…")
            }
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            className="min-w-0 flex-1 bg-transparent text-body placeholder:text-faint-foreground focus-visible:outline-none"
          />
        </label>
        <div
          ref={list}
          // Clears the sticky label above a row and the padding below it.
          className="min-h-0 flex-1 scroll-pt-8 scroll-pb-2 overflow-y-auto px-2.5 pb-2"
        >
          <div id={listId} role="listbox" aria-label={t("Where it starts")}>
            {shownRepos.length > 0 && (
              <Section label={t("Repositories")}>{shownRepos.map((row) => option(row))}</Section>
            )}
            {shownOrchestrators.length > 0 && (
              <Section label={t("Orchestrator threads")}>
                {shownOrchestrators.map((row) => option(row))}
              </Section>
            )}
          </div>
          {shown.length === 0 && (
            <p className="px-2.5 pt-3 pb-1 text-body text-faint-foreground">
              {t("Nothing matches")}
            </p>
          )}
        </div>
        <Footer
          keys={[[navigate[0], t("Move")], ["Enter", t("Pick")], ["Tab", t("Orchestrator")], close]}
        >
          <IconButton label={t("Picker options")} popoverTarget={menuId} className="ml-auto">
            <SlidersHorizontal />
          </IconButton>
        </Footer>
      </form>
      {/* Outside the form, so its keys never move the list or pick a row. */}
      <Menu
        id={menuId}
        label={t("Picker options")}
        align="end"
        focus='[aria-checked="true"]'
        className="w-56"
        onClose={() => search.current?.focus()}
      >
        <div className={menuHeading}>{t("Sort repositories by")}</div>
        {orders.map((o) => (
          <MenuOption
            key={o.value}
            option={{ value: o.value, label: t(o.label) }}
            checked={prefs.order === o.value}
            onClick={() => setPickerPrefs({ order: o.value })}
          />
        ))}
        <hr className="-mx-1 my-1 border-border" />
        <ToolbarMenuRow
          icon={null}
          className="px-2!"
          label={t("Compact rows")}
          checked={prefs.compact}
          onClick={() => setPickerPrefs({ compact: !prefs.compact })}
        />
        <ToolbarMenuRow
          icon={null}
          className="px-2!"
          label={t("Orchestrators under Thread")}
          checked={prefs.orchestrators}
          onClick={() => setPickerPrefs({ orchestrators: !prefs.orchestrators })}
        />
      </Menu>
    </Dialog>
  );
}

/** A row's second line, or the rest of its one line when compact. */
function RowHint({ row }: { row: { hint?: string; path?: boolean } }) {
  if (!row.hint) return null;
  return (
    <span className="flex min-w-0 flex-1 text-meta text-faint-foreground">
      {/* Right to left, so a path too long for the row loses its start and keeps its folder. */}
      <span className={`min-w-0 truncate ${row.path ? "[direction:rtl]" : ""}`}>
        <bdi>{row.hint}</bdi>
      </span>
    </span>
  );
}

/** The group's own button, so a keyboard pick submits the same value a click would. */
function submitterFor(form: HTMLFormElement, id: string): HTMLButtonElement | undefined {
  return form.querySelector<HTMLButtonElement>(`button[name="group"][value="${id}"]`) ?? undefined;
}

/** A section of the picker's list, under its label, which screen readers name it by. */
function Section({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id}>
      <p
        id={id}
        className="sticky top-0 z-10 bg-surface px-2.5 pt-2.5 pb-1.5 text-meta font-medium text-faint-foreground"
      >
        {label}
      </p>
      {children}
    </div>
  );
}
