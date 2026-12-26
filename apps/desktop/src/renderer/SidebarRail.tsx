// The sidebar as a rail of icons (0111): New thread, the pinned orchestrator threads, then under a
// short rule the lists of every other thread, each a flyout beside it, and the account.
import { t } from "i18next";
import { ArrowDown, ArrowUp, Pin, PinOff, SquarePen } from "lucide-react";
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { msg } from "../i18n";
import type { Attention } from "./attention";
import { statusLabel, StatusDot, useShownConnection } from "./ConnectionStatus";
import type { FavoriteAction } from "./Favorites";
import { placed } from "./pins";
import { close } from "./SidebarParts";
import { IconButton, Menu, menuItem, openOnContextMenu } from "./ui";

/** A pinned orchestrator thread, as its icon on the rail. */
export interface RailPin {
  key: string;
  title: string;
  /** Its repo, and its computer when there are several. */
  place: string;
  icon: ReactNode;
  attention: Attention;
  selected: boolean;
  /** Its Mod+number badge, over its icon while Mod is held. */
  badge?: ReactNode;
  onOpen: () => void;
  /** Its menu, between Unpin and the moves. */
  actions: FavoriteAction[];
  /** A row's keys, such as E and S, pressed on it. */
  onKeys: (e: ReactKeyboardEvent<HTMLElement>) => void;
}

/** A list of threads the rail opens in a flyout. */
export interface RailList {
  id: string;
  label: string;
  icon: ReactNode;
  /** How many threads it lists and how many need the user, as its tooltip's second line. */
  detail: string;
  /** What a thread in it asks of the user, as a dot on its icon. */
  attention?: Attention;
  /** The flyout's head, over its rows. */
  head: ReactNode;
  /** Its rows, drawn while it's open. */
  body: () => ReactNode;
}

// What a dot says: working's is a ring, so work under way never reads as something to answer.
const dots: Partial<Record<Attention, { look: string; words: string }>> = {
  needsYou: { look: "bg-warning", words: msg("Needs you") },
  failed: { look: "bg-danger", words: msg("Failed") },
  done: { look: "bg-added", words: msg("Done") },
  working: { look: "border-[1.5px] border-working bg-sidebar", words: msg("Working") },
  monitoring: { look: "border-[1.5px] border-working bg-sidebar", words: msg("Monitoring") },
  waiting: { look: "border-[1.5px] border-working bg-sidebar", words: msg("Waiting") },
};

function Dot({ attention }: { attention?: Attention }) {
  const dot = attention && dots[attention];
  return (
    dot && (
      <span
        aria-hidden
        className={`rail-dot dot-in absolute top-0.5 right-0.5 size-[7px] rounded-full ${dot.look}`}
      />
    )
  );
}

const railButton = "relative rounded-lg! transition-[color,background-color,opacity,transform]";

/** What a rail drag carries, so only the rail takes it as a move. */
const railDragType = "application/x-parallax-rail";

/**
 * The rail. Its pins scroll between New thread and the lists, which stay put. Resting on an icon
 * names it beside it. Up and Down move between the pins, and with Alt, or a drag, move one.
 */
export function SidebarRail({
  hostId,
  pins,
  lists,
  onNewThread,
  onUnpin,
  onMove,
  onOpenList,
  onCloseList,
  foot,
  account,
}: {
  /** The open host, whose lost connection shows over the account. */
  hostId: string;
  pins: RailPin[];
  lists: RailList[];
  onNewThread: () => void;
  onUnpin: (key: string) => void;
  /** Moves pin `key` just before or after `target`. */
  onMove: (key: string, target: string, after: boolean) => void;
  /** A list opened, and its flyout, whose search box takes focus. */
  onOpenList: (id: string, flyout: HTMLElement) => void;
  onCloseList: () => void;
  /** What an open list's flyout ends with, such as the bar for its picked threads. */
  foot?: ReactNode;
  account: ReactNode;
}) {
  return (
    <div className="rail-in flex min-h-0 flex-1 flex-col items-center pt-1.5 pb-2.5">
      <IconButton
        size="lg"
        label={t("New thread")}
        command="newThread"
        data-tooltip="right"
        onClick={onNewThread}
        className={railButton}
      >
        <SquarePen />
      </IconButton>
      <Pins pins={pins} onUnpin={onUnpin} onMove={onMove} />
      <div aria-hidden className="mt-2 mb-2 h-px w-5 shrink-0 bg-border" />
      <div
        role="group"
        aria-label={t("Threads")}
        className="flex shrink-0 flex-col items-center gap-1"
      >
        {lists.map((list) => (
          <ListButton
            key={list.id}
            list={list}
            onOpen={onOpenList}
            onClose={onCloseList}
            foot={foot}
          />
        ))}
      </div>
      <div className="mt-2 flex shrink-0 flex-col items-center gap-1">
        <Connection hostId={hostId} />
        {account}
      </div>
    </div>
  );
}

/** The pinned orchestrator threads, or, with none, a quiet hint of what goes here. */
function Pins({
  pins,
  onUnpin,
  onMove,
}: {
  pins: RailPin[];
  onUnpin: (key: string) => void;
  onMove: (key: string, target: string, after: boolean) => void;
}) {
  const menuId = useId();
  const [menuFor, setMenuFor] = useState<string>();
  const [dragging, setDragging] = useState<string>();
  // Where a drag would land, and how far down the box that is.
  const [dropAt, setDropAt] = useState<{ key: string; after: boolean; y: number }>();
  // A drag's pointer, which stays put as the pins scroll under it.
  const pointer = useRef<number>(undefined);
  const box = useRef<HTMLDivElement>(null);
  // No tooltip after a move until the pointer or the focus does, since it would name a pin the
  // user didn't rest on, or show where one was as it slides.
  const [quiet, setQuiet] = useState(false);
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  const tiles = useRef(new Map<string, HTMLButtonElement>());
  const move = (key: string, target: string, after: boolean) => {
    const before = pins.map((p) => p.key);
    if (placed(before, key, target, after).join() === before.join()) return;
    moved.current = key;
    setQuiet(true);
    onMove(key, target, after);
  };
  // The pin just moved, or just opened, stays in view.
  const moved = useRef<string>(undefined);
  const reveal = (key?: string) =>
    key && tiles.current.get(key)?.closest("li")?.scrollIntoView?.({ block: "nearest" });
  const order = pins.map((p) => p.key).join();
  useLayoutEffect(() => {
    reveal(moved.current);
    moved.current = undefined;
  }, [order]);
  const openKey = pins.find((p) => p.selected)?.key;
  useEffect(() => void reveal(openKey), [openKey]);
  /** Aims a drag at the edge between pins nearest the pointer. */
  const aim = () => {
    const y = pointer.current;
    const frame = box.current?.getBoundingClientRect();
    if (y === undefined || !frame) return;
    let nearest: { key: string; after: boolean; y: number } | undefined;
    for (const { key } of pins) {
      const tile = tiles.current.get(key)?.getBoundingClientRect();
      if (!tile) continue;
      for (const after of [false, true]) {
        // The middle of the gap beside it, kept in the box where the pins scroll past its edge.
        const edge = after ? tile.bottom + 2 : tile.top - 2;
        if (nearest && Math.abs(edge - y) >= Math.abs(nearest.y - y)) continue;
        nearest = { key, after, y: edge };
      }
    }
    setDropAt(
      nearest && {
        ...nearest,
        y: Math.min(Math.max(nearest.y - frame.top, 2), frame.height - 2),
      },
    );
  };
  const step = (key: string, by: -1 | 1) => {
    const next = pins[pins.findIndex((p) => p.key === key) + by];
    if (next) move(key, next.key, by === 1);
  };
  const reordering = (e: DragEvent) => !!dragging && e.dataTransfer.types.includes(railDragType);
  const alt = window.parallax.platform === "darwin" ? "⌥" : "Alt+";
  const editing = pins.find((p) => p.key === menuFor);
  const at = editing ? pins.indexOf(editing) : -1;
  // One stop for Tab: the open thread's icon, or the first.
  const stop = pins.find((p) => p.selected)?.key ?? pins[0]?.key;
  const keysOn = (e: ReactKeyboardEvent<HTMLButtonElement>, pin: RailPin) => {
    const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (by && e.altKey) {
      e.preventDefault();
      // Not ⌥↓'s jump to what needs the user too.
      e.stopPropagation();
      return step(pin.key, by);
    }
    const i = pins.indexOf(pin);
    const to = by ? i + by : e.key === "Home" ? 0 : e.key === "End" ? pins.length - 1 : undefined;
    if (to !== undefined && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      return tiles.current.get(pins[to]?.key ?? "")?.focus();
    }
    if (e.key === "a" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      return triggers.current.get(pin.key)?.click();
    }
    pin.onKeys(e);
  };
  return (
    <>
      <div
        ref={box}
        className="relative mt-1 flex min-h-0 w-full flex-1 flex-col"
        onDragOver={(e) => {
          if (!reordering(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          pointer.current = e.clientY;
          aim();
        }}
        onDrop={(e) => {
          if (!reordering(e)) return;
          e.preventDefault();
          if (dragging && dropAt) move(dragging, dropAt.key, dropAt.after);
        }}
        onPointerMove={() => quiet && setQuiet(false)}
        onBlur={() => quiet && setQuiet(false)}
      >
        {/* Shows no scrollbar beside icons this narrow: they fade at the edges. */}
        <ul
          aria-label={t("Pinned orchestrator threads")}
          className="rail-pins flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto py-1.5"
          onScroll={() => dragging && aim()}
        >
          {pins.length === 0 && (
            <li className="shrink-0">
              <span
                tabIndex={-1}
                role="img"
                title={t("Pin an orchestrator thread to keep it here")}
                data-tooltip="right"
                className="grid size-8 place-items-center rounded-lg border border-dashed border-border text-faint-foreground [&_svg]:size-3.5"
              >
                <Pin aria-hidden />
              </span>
            </li>
          )}
          {pins.map((pin) => {
            const dot = dots[pin.attention];
            const words = [pin.place, dot && t(dot.words)].filter(Boolean).join(" · ");
            return (
              <li
                key={pin.key}
                data-flip={pin.key}
                // Clear of the fade at the edge it's scrolled to.
                className="relative shrink-0 scroll-my-4.5"
              >
                <button
                  ref={(el) => {
                    if (el) tiles.current.set(pin.key, el);
                    else tiles.current.delete(pin.key);
                  }}
                  type="button"
                  data-row={pin.key}
                  data-tooltip={quiet ? "off" : "right"}
                  data-detail={words || undefined}
                  aria-label={pin.title}
                  aria-description={words || undefined}
                  aria-current={pin.selected ? "page" : undefined}
                  tabIndex={pin.key === stop ? 0 : -1}
                  draggable
                  onDragStart={(e) => {
                    setDragging(pin.key);
                    e.dataTransfer.setData(railDragType, pin.key);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => {
                    pointer.current = undefined;
                    setDragging(undefined);
                    setDropAt(undefined);
                  }}
                  onClick={pin.onOpen}
                  onKeyDown={(e) => keysOn(e, pin)}
                  onContextMenu={(e) => {
                    setMenuFor(pin.key);
                    openOnContextMenu(e, triggers.current.get(pin.key) ?? null);
                  }}
                  className={`relative grid size-8 place-items-center rounded-lg outline-none transition-[background-color,transform,opacity] duration-fast focus-visible:ring-2 focus-visible:ring-ring active:scale-95 [&_svg]:size-5 ${dragging === pin.key ? "opacity-40" : ""} ${pin.selected ? "bg-selected" : "hover:bg-hover"}`}
                >
                  {pin.icon}
                  {pin.badge ? (
                    <span className="absolute -right-1 -bottom-1 grid">{pin.badge}</span>
                  ) : (
                    <Dot attention={pin.attention} />
                  )}
                </button>
                {/* The context menu's anchor, so it opens beside this icon. */}
                <button
                  ref={(el) => {
                    if (el) triggers.current.set(pin.key, el);
                    else triggers.current.delete(pin.key);
                  }}
                  type="button"
                  tabIndex={-1}
                  aria-hidden
                  popoverTarget={menuId}
                  onClick={() => setMenuFor(pin.key)}
                  className="pointer-events-none absolute inset-0 opacity-0"
                />
              </li>
            );
          })}
        </ul>
        {/* Over the pins rather than among them, so neither their fade nor a scroll hides it. */}
        {dragging && dropAt && dropAt.key !== dragging && (
          <span
            aria-hidden
            style={{ top: dropAt.y - 1 }}
            className="drop-line pointer-events-none absolute left-1/2 z-raised h-0.5 w-8 -translate-x-1/2 rounded-full bg-accent"
          />
        )}
      </div>
      <Menu
        id={menuId}
        label={t("Orchestrator actions")}
        className="mt-0! ml-4.5 min-w-52 p-1 [position-area:right_span-bottom] [position-try-fallbacks:flip-block]"
      >
        {editing && (
          <>
            <Item
              icon={<PinOff aria-hidden />}
              label={t("Unpin")}
              onClick={() => onUnpin(editing.key)}
            />
            {pins.length > 1 && (
              <>
                <Item
                  icon={<ArrowUp aria-hidden />}
                  label={t("Move up")}
                  keys={`${alt}↑`}
                  disabled={at === 0}
                  onClick={() => step(editing.key, -1)}
                />
                <Item
                  icon={<ArrowDown aria-hidden />}
                  label={t("Move down")}
                  keys={`${alt}↓`}
                  disabled={at === pins.length - 1}
                  onClick={() => step(editing.key, 1)}
                />
              </>
            )}
            {editing.actions.length > 0 && <hr className="my-1 border-border" />}
            {editing.actions.map((a, n) => (
              <Fragment key={a.label}>
                {a.danger && n > 0 && <hr className="my-1 border-border" />}
                <Item
                  icon={a.icon}
                  label={a.label}
                  keys={a.shortcut}
                  danger={a.danger}
                  onClick={() => {
                    const tile = tiles.current.get(editing.key);
                    if (tile) a.run(tile);
                  }}
                />
              </Fragment>
            ))}
          </>
        )}
      </Menu>
    </>
  );
}

/** One item of a pin's menu. */
function Item({
  icon,
  label,
  keys,
  danger,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  keys?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      className={`${menuItem} disabled:pointer-events-none disabled:opacity-40 ${danger ? "text-danger" : ""}`}
      onClick={close(onClick)}
    >
      {icon}
      {label}
      {keys && <span className="ml-auto pl-4 text-meta text-faint-foreground">{keys}</span>}
    </button>
  );
}

/** A list's icon and its flyout, which floats over the workspace so the chat never moves. */
function ListButton({
  list,
  onOpen,
  onClose,
  foot,
}: {
  list: RailList;
  onOpen: (id: string, flyout: HTMLElement) => void;
  onClose: () => void;
  foot?: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // What had the focus as it opened: its button, or with /, wherever the user was.
  const before = useRef<Element>(null);
  // Whether it closed with the focus in it, which goes back there unless something else took it, as
  // a thread's composer does.
  const refocus = useRef(false);
  return (
    <>
      <IconButton
        ref={button}
        size="lg"
        label={list.label}
        data-tooltip="right"
        data-detail={list.detail}
        popoverTarget={id}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`${railButton} aria-expanded:bg-selected aria-expanded:text-foreground`}
      >
        {list.icon}
        <Dot attention={list.attention} />
      </IconButton>
      <div
        id={id}
        popover="auto"
        role="dialog"
        aria-label={list.label}
        data-list={list.id}
        data-flyout={open || undefined}
        onBeforeToggle={(e) => {
          if (e.target !== e.currentTarget) return;
          const opening = e.newState === "open";
          if (opening) {
            e.currentTarget.style.minHeight = "";
            before.current = document.activeElement;
          } else refocus.current = e.currentTarget.contains(document.activeElement);
          setOpen(opening);
        }}
        // A search leaves it the size it was, so its box stays under the user's eyes as rows go.
        onInputCapture={(e) => {
          const { style, offsetHeight } = e.currentTarget;
          style.minHeight ||= `min(${offsetHeight}px, calc(100vh - 5rem))`;
        }}
        onToggle={(e) => {
          // A row's menu opening inside it sends its own.
          if (e.target !== e.currentTarget) return;
          if (e.newState === "open") return onOpen(list.id, e.currentTarget);
          onClose();
          if (refocus.current && document.activeElement === document.body) {
            const { current: was } = before;
            const back = was instanceof HTMLElement && was !== document.body && was.isConnected;
            (back ? was : button.current)?.focus({ preventScroll: true });
          }
          refocus.current = false;
        }}
        onClick={(e) => {
          // A row that opened its thread leaves nothing more to do here. Its menu and tools do.
          const row = (e.target as Element).closest("[data-row]");
          if (row && !e.metaKey && !e.ctrlKey && !e.shiftKey) e.currentTarget.hidePopover();
        }}
        className="rail-flyout menu-motion inset-auto bottom-3 left-15 m-0 max-h-[min(36rem,calc(100vh-5rem))] w-80 origin-bottom-left flex-col overflow-hidden rounded-xl border border-border bg-surface p-0 text-foreground shadow-composer [&:popover-open]:flex"
      >
        {open && (
          <>
            {list.head}
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-2 *:shrink-0">
              {list.body()}
            </div>
            {foot}
          </>
        )}
      </div>
    </>
  );
}

/** The open host's connection, while it's down: a dot that says why, and tries again. */
function Connection({ hostId }: { hostId: string }) {
  const state = useShownConnection(hostId);
  if (!state || state.status === "connected") return null;
  return (
    <button
      type="button"
      aria-label={statusLabel(state)}
      title={statusLabel(state)}
      data-tooltip="right"
      data-detail={state.status === "failed" ? state.error.message : undefined}
      onClick={() => state.status === "failed" && void window.parallax.retry(hostId)}
      className="grid size-8 place-items-center rounded-lg hover:bg-hover"
    >
      <StatusDot state={state} />
    </button>
  );
}
