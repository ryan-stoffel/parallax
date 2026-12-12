// The sidebar's thread groups (0109): the user's own groups of threads, kept by plxd so agents can
// manage them too. Each lists under the pins beneath a heading that folds, renames in place, and
// drags among its computer's groups. A thread row dropped on a group joins it, and between two of
// its rows lands there.
import { t } from "i18next";
import {
  ChevronRight,
  Ellipsis,
  GalleryVerticalEnd,
  PencilLine,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useId, useRef, useState, type DragEvent, type ReactNode, type RefObject } from "react";

import type { ThreadGroup } from "../protocol/generated/protocol";
import { DropLine, type PinDrag } from "./PinList";
import { rowTool } from "./RowCard";
import type { Item } from "./sidebarItems";
import { Fold, Tick } from "./SidebarParts";
import { threadDragType } from "./threadDrag";
import { Menu, openOnContextMenu, ToolbarMenuRow, toolbarMenuDivider } from "./ui";

/** A thread group's own icon: a stack of cards. */
export const GroupIcon = GalleryVerticalEnd;

/** A group heading's drag, which moves it among its computer's groups. Its data is the group's key. */
const groupDragType = "application/x-parallax-thread-group";

type ThreadItem = Item & { kind: "thread" };

/** One computer's thread group, with the threads of it that list. */
export interface GroupSection {
  /** `host/group`. */
  key: string;
  group: ThreadGroup;
  hostId: string;
  /** Its computer's name, while there are several. */
  hostName?: string;
  /** Its threads that list, in its order: not the pinned, archived, or snoozed ones. */
  rows: ThreadItem[];
}

/** The group `threadId` is in, of one computer's `groups`. */
export const threadGroupOf = (groups: readonly ThreadGroup[], threadId: string) =>
  groups.find((g) => g.threads.includes(threadId));

/**
 * Where `threadId` lands in `group` when dropped before or after its thread `target`: an index
 * among its other threads, as `thread/setGroup` takes it.
 */
export function placeIn(group: ThreadGroup, threadId: string, target: string, after: boolean) {
  return group.threads.filter((id) => id !== threadId).indexOf(target) + (after ? 1 : 0);
}

const heading =
  "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-body font-medium text-foreground/90 transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5 [&_svg]:shrink-0";
const dropLook = "bg-hover outline-1 outline-border outline-dashed";

/**
 * The thread groups, each under its heading. `moving` is the thread row being dragged, which a
 * group of its own computer takes.
 */
export function GroupList({
  sections,
  folded,
  searching,
  moving,
  renaming,
  rowsClass,
  row,
  news,
  onFold,
  onRenaming,
  onRename,
  onMove,
  onDelete,
  onPlace,
  onNew,
}: {
  sections: GroupSection[];
  /** The groups folded shut, by key. A search opens them all. */
  folded: readonly string[];
  searching: boolean;
  moving?: ThreadItem;
  /** The group whose name is being edited, by key. */
  renaming?: string;
  /** The list of a group's rows, as the sidebar's mode lays rows out. */
  rowsClass: string;
  row: (item: ThreadItem, drag?: PinDrag) => ReactNode;
  /** A folded group's dot, when a thread in it finished, failed, or needs the user. */
  news: (rows: ThreadItem[]) => ReactNode;
  onFold: (key: string, fold: boolean) => void;
  onRenaming: (key?: string) => void;
  onRename: (section: GroupSection, name: string) => void;
  /** Moves a group to `index` among its computer's groups. */
  onMove: (section: GroupSection, index: number) => void;
  onDelete: (section: GroupSection) => void;
  /** Puts a thread in a group, at `index` among its threads or else at its end. */
  onPlace: (item: ThreadItem, section: GroupSection, index?: number) => void;
  /** Makes a group of the thread being dragged, where its computer keeps groups. */
  onNew?: () => void;
}) {
  // What a drag is over: a group, to join it, or a group's or a row's edge, to land there.
  const [over, setOver] = useState<string>();
  const [dropAt, setDropAt] = useState<{ key: string; edge: "before" | "after" }>();
  const [dragGroup, setDragGroup] = useState<string>();
  const [newOver, setNewOver] = useState(false);
  const clear = () => {
    setOver(undefined);
    setDropAt(undefined);
    setDragGroup(undefined);
    setNewOver(false);
  };
  const takes = (s: GroupSection, e: DragEvent) =>
    !!moving && moving.host.id === s.hostId && e.dataTransfer.types.includes(threadDragType);
  // The group dragged, when `s` is another of its computer's.
  const movingGroup = (s: GroupSection, e: DragEvent) => {
    if (!e.dataTransfer.types.includes(groupDragType)) return undefined;
    const from = sections.find((x) => x.key === dragGroup);
    return from && from.key !== s.key && from.hostId === s.hostId ? from : undefined;
  };
  const edgeOf = (e: DragEvent) => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return e.clientY - box.top < box.height / 2 ? "before" : "after";
  };
  const aim = (key: string, e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    const edge = edgeOf(e);
    setDropAt((d) => (d?.key === key && d.edge === edge ? d : { key, edge }));
  };
  const left = (key: string, e: DragEvent) => {
    if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) return;
    setDropAt((d) => (d?.key === key ? undefined : d));
    setOver((k) => (k === key ? undefined : k));
  };
  // A row of a group: a thread dropped on its top or bottom half lands before or after it.
  const drag = (s: GroupSection, item: ThreadItem): PinDrag => ({
    dragging: moving === item,
    drop: dropAt?.key === item.key ? dropAt.edge : undefined,
    onDragStart: () => {},
    onDragEnd: clear,
    onDragOver: (e) => {
      if (takes(s, e) && moving !== item) aim(item.key, e);
    },
    onDragLeave: (e) => left(item.key, e),
    onDrop: (e) => {
      if (!moving || !takes(s, e)) return;
      e.preventDefault();
      e.stopPropagation();
      // Dropped back on its own row, it stays where it was.
      if (moving !== item)
        onPlace(
          moving,
          s,
          placeIn(s.group, moving.thread.id, item.thread.id, edgeOf(e) === "after"),
        );
      clear();
    },
  });
  const shown = searching ? sections.filter((s) => s.rows.length > 0) : sections;
  if (!shown.length && !onNew) return null;
  return (
    <div className="flex flex-col">
      <ul aria-label={t("Groups")} className="flex flex-col gap-0.5">
        {shown.map((s) => {
          const open = searching || !folded.includes(s.key);
          return (
            <li
              key={s.key}
              className={`relative rounded-lg transition-colors ${over === s.key ? dropLook : ""} ${dragGroup === s.key ? "opacity-50" : ""}`}
              onDragOver={(e) => {
                if (movingGroup(s, e)) return aim(s.key, e);
                if (!takes(s, e)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setOver(s.key);
              }}
              onDragLeave={(e) => left(s.key, e)}
              onDrop={(e) => {
                const from = movingGroup(s, e);
                if (from) {
                  e.preventDefault();
                  const rest = sections.filter((x) => x.hostId === s.hostId && x !== from);
                  onMove(from, rest.indexOf(s) + (edgeOf(e) === "after" ? 1 : 0));
                } else if (moving && takes(s, e)) {
                  e.preventDefault();
                  // Dropped on its own group's heading, it stays where it was.
                  if (!s.rows.includes(moving)) onPlace(moving, s);
                }
                clear();
              }}
            >
              {dropAt?.key === s.key && <DropLine edge={dropAt.edge} />}
              <GroupHeading
                section={s}
                open={open}
                news={!open && news(s.rows)}
                renaming={renaming === s.key}
                // A search shows every group open, and where its matches are, not its own order.
                fixed={searching}
                onFold={() => onFold(s.key, open)}
                onStartRename={() => onRenaming(s.key)}
                onRename={(name) => {
                  onRenaming(undefined);
                  if (name && name !== s.group.name) onRename(s, name);
                }}
                onDelete={() => onDelete(s)}
                onDragStart={(e) => {
                  e.dataTransfer.setData(groupDragType, s.key);
                  e.dataTransfer.effectAllowed = "move";
                  setDragGroup(s.key);
                }}
                onDragEnd={clear}
              />
              <Fold open={open}>
                {s.rows.length > 0 ? (
                  <ul className={rowsClass}>{s.rows.map((i) => row(i, drag(s, i)))}</ul>
                ) : (
                  <p className="px-2 pb-1.5 pl-7.5 text-meta text-faint-foreground">
                    {t("Drag threads here")}
                  </p>
                )}
              </Fold>
            </li>
          );
        })}
      </ul>
      {onNew && (
        <div
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(threadDragType)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setNewOver(true);
          }}
          onDragLeave={() => setNewOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            onNew();
            clear();
          }}
          className={`grow-in mt-0.5 flex h-8 items-center justify-center gap-1.5 rounded-md border border-dashed text-meta font-medium transition-colors [&_svg]:size-3.5 ${newOver ? "border-accent/50 bg-accent/5 text-accent" : "border-border text-faint-foreground"}`}
        >
          <Plus aria-hidden />
          {t("New group")}
        </div>
      )}
    </div>
  );
}

/**
 * A group's heading: its icon, name, and count, folding it on a click. A double-click on it or its
 * menu renames it in place; its menu deletes it.
 */
function GroupHeading({
  section,
  open,
  news,
  renaming,
  fixed,
  onFold,
  onStartRename,
  onRename,
  onDelete,
  onDragStart,
  onDragEnd,
}: {
  section: GroupSection;
  open: boolean;
  news: ReactNode;
  renaming: boolean;
  /** Whether it neither folds nor moves, as during a search. */
  fixed: boolean;
  onFold: () => void;
  onStartRename: () => void;
  /** Ends a rename: saves `name`, or with undefined, keeps the old one. */
  onRename: (name: string | undefined) => void;
  onDelete: () => void;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
}) {
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLButtonElement>(null);
  // Set while the name box is open, so Enter and the blur that follows save once.
  const editing = useRef(false);
  if (renaming) editing.current = true;
  const end = (value: string | undefined) => {
    if (!editing.current) return;
    editing.current = false;
    onRename(value?.trim() || undefined);
  };
  const { group, hostName, rows } = section;
  const choose = (action: () => void) => () => {
    menu.current?.hidePopover();
    action();
  };
  const tail = (
    <>
      {news}
      <span className="ml-auto shrink-0 text-meta font-normal text-faint-foreground group-focus-within/tg:invisible group-hover/tg:invisible">
        <Tick value={rows.length} />
      </span>
      <ChevronRight
        aria-hidden
        className={`text-faint-foreground transition-transform duration-200 ${open ? "rotate-90" : ""}`}
      />
    </>
  );
  return (
    <div
      className="group/tg relative flex items-center"
      draggable={!renaming && !fixed}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onContextMenu={(e) => openOnContextMenu(e, actions.current)}
    >
      {renaming ? (
        <div className={heading}>
          <GroupIcon aria-hidden className="text-muted-foreground" />
          <input
            aria-label={t("Group name")}
            defaultValue={group.name}
            autoFocus
            maxLength={64}
            spellCheck={false}
            autoComplete="off"
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              e.stopPropagation();
              // Enter and Escape belong to an input method while it composes.
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") end(e.currentTarget.value);
              else if (e.key === "Escape") end(undefined);
            }}
            onBlur={(e) => end(e.currentTarget.value)}
            className="-mx-1 min-w-0 flex-1 rounded-sm bg-background px-1 text-body font-medium text-foreground ring-[1.5px] ring-ring focus-visible:outline-none"
          />
        </div>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          // The second click of a double-click renames it, so it doesn't fold it back.
          onClick={(e) => !fixed && e.detail < 2 && onFold()}
          onDoubleClick={() => {
            if (!fixed) onFold();
            onStartRename();
          }}
          onKeyDown={(e) => {
            if (e.key !== "F2") return;
            e.preventDefault();
            onStartRename();
          }}
          className={heading}
        >
          <GroupIcon aria-hidden className="text-muted-foreground" />
          <span className="min-w-0 truncate">{group.name}</span>
          {hostName && (
            <span className="min-w-0 truncate font-normal text-faint-foreground">{hostName}</span>
          )}
          {tail}
        </button>
      )}
      {!renaming && (
        <button
          ref={actions}
          type="button"
          aria-label={t("Group actions")}
          title={t("More (or right-click)")}
          popoverTarget={menuId}
          className={`${rowTool} absolute right-7 opacity-0 group-focus-within/tg:opacity-100 group-hover/tg:opacity-100`}
        >
          <Ellipsis className="size-4" />
        </button>
      )}
      <Menu
        ref={menu}
        id={menuId}
        label={t("Group actions")}
        align="end"
        className="min-w-48 p-1.5"
      >
        <ToolbarMenuRow
          icon={<PencilLine aria-hidden />}
          label={t("Rename")}
          onClick={choose(onStartRename)}
        />
        <hr className={toolbarMenuDivider} />
        <ToolbarMenuRow
          // Wrapped, so the row doesn't mute it as it does a bare icon.
          icon={
            <span className="flex">
              <Trash2 aria-hidden />
            </span>
          }
          label={t("Delete group")}
          className="text-danger"
          onClick={choose(onDelete)}
        />
      </Menu>
    </div>
  );
}

/**
 * A thread row's menu of its computer's groups, checking its own, with New group and, while it's
 * in one, Remove from group.
 */
export function GroupPicker({
  id,
  ref,
  groups,
  threadId,
  onPick,
  onNew,
}: {
  id: string;
  ref: RefObject<HTMLDivElement | null>;
  groups: readonly ThreadGroup[];
  threadId: string;
  /** Puts the thread in `group`, or with none takes it out of its own. */
  onPick: (group?: string) => void;
  onNew: () => void;
}) {
  const current = threadGroupOf(groups, threadId);
  const choose = (action: () => void) => () => {
    ref.current?.hidePopover();
    action();
  };
  return (
    <Menu
      ref={ref}
      id={id}
      label={t("Groups")}
      align="end"
      // Its groups are checkboxes.
      focus='[role^="menuitem"]'
      className="max-h-80 min-w-52 overflow-y-auto p-1.5"
    >
      {groups.map((g) => (
        <ToolbarMenuRow
          key={g.id}
          icon={<GroupIcon aria-hidden />}
          label={g.name}
          checked={g === current}
          onClick={choose(() => g !== current && onPick(g.id))}
        />
      ))}
      {groups.length > 0 && <hr className={toolbarMenuDivider} />}
      <ToolbarMenuRow icon={<Plus aria-hidden />} label={t("New group")} onClick={choose(onNew)} />
      {current && (
        <ToolbarMenuRow
          icon={<X aria-hidden />}
          label={t("Remove from group")}
          onClick={choose(() => onPick())}
        />
      )}
    </Menu>
  );
}
