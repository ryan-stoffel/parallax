import { t } from "i18next";
import {
  CircleAlert,
  CircleCheck,
  FileText,
  Folder,
  FolderPlus,
  Paperclip,
  Plus,
  X,
} from "lucide-react";
import { useId, useRef, useState, type DragEvent, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";

import { droppedFiles, pickedFiles, type StagedFile, type StagedRow } from "./stagedFiles";
import { sizeOf } from "./documents";
import { IconButton, Menu, menuItem } from "./ui";
import { Button } from "./ui/controls";
import { ProgressBar } from "./ui/marks";

/**
 * A + that adds files or a whole folder to an orchestrator, from the computer this app is on.
 * `onAdd` gets what was picked. Something else can open its menu too, with `popoverTarget={id}`.
 */
export function AddContext({
  ref,
  id,
  disabled,
  onAdd,
}: {
  /** Its button. */
  ref?: Ref<HTMLButtonElement>;
  id?: string;
  disabled?: boolean;
  onAdd: (files: StagedFile[]) => void;
}) {
  const ownId = useId();
  const menuId = id ?? ownId;
  const menu = useRef<HTMLDivElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const choose = (icon: ReactNode, label: string, input: typeof files) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        menu.current?.hidePopover();
        input.current?.click();
      }}
      className={menuItem}
    >
      {icon}
      <span className="leading-5">{label}</span>
    </button>
  );
  const input = (ref: typeof files, whole: boolean) => (
    <input
      ref={ref}
      type="file"
      multiple
      hidden
      {...(whole && { webkitdirectory: "" })}
      onChange={(e) => {
        onAdd(pickedFiles(e.target.files ?? []));
        // So picking the same file again is still a change.
        e.target.value = "";
      }}
    />
  );
  return (
    <>
      <IconButton ref={ref} label={t("Add context")} popoverTarget={menuId} disabled={disabled}>
        <Plus />
      </IconButton>
      <Menu ref={menu} id={menuId} label={t("Add context")} align="end" className="w-44">
        {choose(<Paperclip aria-hidden />, t("Add files…"), files)}
        {choose(<FolderPlus aria-hidden />, t("Add folder…"), folder)}
      </Menu>
      {input(files, false)}
      {input(folder, true)}
    </>
  );
}

/**
 * Makes an element take files dropped on it: spread `drop` on it, and draw `over` while files are
 * held over it. `reading` is while a drop's files and folders are read, before `onAdd` gets them.
 * A drop of anything else, such as text, is left alone.
 */
export function useFileDrop(
  onAdd: (files: StagedFile[], problem?: string) => void,
  enabled = true,
) {
  const [over, setOver] = useState(false);
  const [drops, setDrops] = useState(0);
  // As of when a drop is read, so it knows of files added meanwhile.
  const add = useRef(onAdd);
  add.current = onAdd;
  const has = (e: DragEvent) => enabled && e.dataTransfer.types.includes("Files");
  return {
    over: over && enabled,
    reading: drops > 0,
    drop: {
      onDragOver: (e: DragEvent) => {
        if (!has(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setOver(true);
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (e: DragEvent) => {
        if (!has(e)) return;
        e.preventDefault();
        setOver(false);
        setDrops((n) => n + 1);
        void droppedFiles(e.dataTransfer).then(({ files, problem }) => {
          setDrops((n) => n - 1);
          add.current(files, problem);
        });
      },
    },
  };
}

/** How sending a row's files is going: how many are in, the share of the one going, and why any failed. */
export type RowProgress = { sent: number; share?: number; failed?: string };

/** How much of a long file name's end is always shown, so its version and type are. */
const tail = 16;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** A file's name, cut before its end when there's no room for it all. */
function FileName({ name }: { name: string }) {
  const parts = [...graphemes.segment(name)];
  const cut = parts.length > tail * 1.5 ? parts[parts.length - tail]!.index : name.length;
  return (
    <span className="flex min-w-0 flex-1 whitespace-pre" title={name}>
      <span className="truncate">{name.slice(0, cut)}</span>
      {cut < name.length && <span className="shrink-0">{name.slice(cut)}</span>}
    </span>
  );
}

/**
 * The files staged for an orchestrator, a row for each file or folder. A row that `clashing` files
 * would replace asks which to keep, and keeps its own until told.
 */
export function StagedFiles({
  rows,
  progress,
  onRemove,
  onEmptied,
  clashing = [],
  onResolve,
}: {
  rows: StagedRow[];
  progress?: (row: StagedRow) => RowProgress;
  /** Absent while they're being sent. A row that's all in has no such button. */
  onRemove?: (row: StagedRow) => void;
  /** The last row was removed, taking the focus with it. */
  onEmptied?: () => void;
  clashing?: StagedFile[];
  onResolve?: (clashes: StagedFile[], replace: boolean) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  // The focus goes on to the next row's button, or the one before's, rather than nowhere.
  const remove = (row: StagedRow, button: HTMLElement) => {
    const buttons = () => [...list.current!.querySelectorAll<HTMLElement>("[data-remove]")];
    const at = buttons().indexOf(button);
    flushSync(() => onRemove?.(row));
    const left = list.current ? buttons() : [];
    const next = left[Math.min(at, left.length - 1)];
    if (next) next.focus();
    else onEmptied?.();
  };
  return (
    <ul
      ref={list}
      aria-label={t("Files to add")}
      // Two rows, and the rest scroll.
      className="max-h-18 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border bg-background"
    >
      {rows.map((row) => {
        const clashes = clashing.filter((c) => row.files.some((f) => f.path === c.path));
        const at = progress?.(row);
        const all = row.files.length;
        const Icon = row.folder ? Folder : FileText;
        return (
          <li
            key={`${row.folder}/${row.name}`}
            className="flex h-[35px] items-center gap-2 pr-1.5 pl-2.5 text-body"
          >
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <FileName name={row.name} />
            {clashes.length > 0 ? (
              <Clash row={row} clashes={clashes} onResolve={onResolve} />
            ) : at?.failed !== undefined ? (
              <span
                title={at.failed}
                className="flex max-w-[55%] min-w-0 items-center gap-1.5 pr-1 text-meta text-danger"
              >
                <CircleAlert aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{at.failed}</span>
              </span>
            ) : at && at.sent === all ? (
              <span className="flex items-center gap-1.5 pr-1 text-meta text-muted-foreground">
                <CircleCheck aria-hidden className="size-3.5 text-success" />
                {t("Added")}
              </span>
            ) : at && (at.sent > 0 || at.share !== undefined) ? (
              <span className="flex w-28 items-center gap-2 pr-1 text-meta text-muted-foreground tabular-nums">
                <ProgressBar
                  label={t("Adding {{name}}", { name: row.name })}
                  value={(100 * (at.sent + (at.share ?? 0))) / all}
                />
                {all > 1 && `${at.sent}/${all}`}
              </span>
            ) : (
              <span className="text-meta text-faint-foreground tabular-nums">
                {row.folder
                  ? `${t("{{count}} files", { count: all, defaultValue_one: "{{count}} file" })} · ${sizeOf(row.bytes)}`
                  : sizeOf(row.bytes)}
              </span>
            )}
            {onRemove && clashes.length === 0 && at?.sent !== all && (
              <IconButton
                size="sm"
                data-remove=""
                label={t("Remove {{name}}", { name: row.name })}
                onClick={(e) => remove(row, e.currentTarget)}
              >
                <X />
              </IconButton>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** What a row asks before other files take its files' places, with the focus on keeping its own. */
function Clash({
  row,
  clashes,
  onResolve,
}: {
  row: StagedRow;
  clashes: StagedFile[];
  onResolve?: (clashes: StagedFile[], replace: boolean) => void;
}) {
  const [one] = clashes;
  const had = clashes.length === 1 && row.files.find((f) => f.path === one!.path);
  return (
    <span
      role="group"
      aria-label={t("Replace {{name}}", { name: row.name })}
      ref={(el) => {
        // Once, as it first asks.
        if (!el || el.dataset["asked"]) return;
        el.dataset["asked"] = "";
        el.scrollIntoView?.({ block: "nearest" });
        el.querySelector("button")?.focus();
      }}
      className="flex shrink-0 items-center gap-1"
    >
      <span className="mr-1 text-meta text-warning tabular-nums">
        {had
          ? t("Replace {{old}} with {{new}}?", {
              old: sizeOf(had.file.size),
              new: sizeOf(one!.file.size),
            })
          : t("Replace {{count}} files?", {
              count: clashes.length,
              defaultValue_one: "Replace {{count}} file?",
            })}
      </span>
      <Button size="sm" onClick={() => onResolve?.(clashes, false)}>
        {t("Keep")}
      </Button>
      <Button size="sm" onClick={() => onResolve?.(clashes, true)}>
        {t("Replace")}
      </Button>
    </span>
  );
}
