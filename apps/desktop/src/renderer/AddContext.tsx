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
import { useId, useRef, useState, type DragEvent, type ReactNode } from "react";

import { droppedFiles, pickedFiles, type StagedFile, type StagedRow } from "./stagedFiles";
import { sizeOf } from "./documents";
import { IconButton, Menu, menuItem } from "./ui";
import { ProgressBar } from "./ui/marks";

/**
 * A + that adds files or a whole folder to an orchestrator, from the computer this app is on.
 * `onAdd` gets what was picked. Something else can open its menu too, with `popoverTarget={id}`.
 */
export function AddContext({
  id,
  disabled,
  onAdd,
}: {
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
      <IconButton label={t("Add context")} popoverTarget={menuId} disabled={disabled}>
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
 * held over it. A drop of anything else, such as text, is left alone.
 */
export function useFileDrop(onAdd: (files: StagedFile[]) => void, enabled = true) {
  const [over, setOver] = useState(false);
  const has = (e: DragEvent) => enabled && e.dataTransfer.types.includes("Files");
  return {
    over: over && enabled,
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
        void droppedFiles(e.dataTransfer).then(onAdd);
      },
    },
  };
}

/** How sending a row's files is going: how many are in, the share of the one going, and why any failed. */
export type RowProgress = { sent: number; share?: number; failed?: string };

/** The files staged for an orchestrator, a row for each file or folder. */
export function StagedFiles({
  rows,
  progress,
  onRemove,
}: {
  rows: StagedRow[];
  progress?: (row: StagedRow) => RowProgress;
  /** Absent once they're being sent. */
  onRemove?: (row: StagedRow) => void;
}) {
  return (
    <ul
      aria-label={t("Files to add")}
      className="max-h-36 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border bg-background"
    >
      {rows.map((row) => {
        const at = progress?.(row);
        const all = row.files.length;
        const Icon = row.folder ? Folder : FileText;
        return (
          <li
            key={`${row.folder}/${row.name}`}
            className="flex h-9 items-center gap-2 pr-1.5 pl-2.5 text-body"
          >
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate" title={row.name}>
              {row.name}
            </span>
            {at?.failed !== undefined ? (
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
            {onRemove && (
              <IconButton
                size="sm"
                label={t("Remove {{name}}", { name: row.name })}
                onClick={() => onRemove(row)}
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
