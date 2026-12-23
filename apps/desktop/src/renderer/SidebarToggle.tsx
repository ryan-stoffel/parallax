// The sidebar's button, in its own top row or the page's while it's collapsed, and the menu of its
// three views (0111) that resting on it drops, as macOS's green button drops the window's.
import { t } from "i18next";
import { useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { flushSync } from "react-dom";

import { msg } from "../i18n";
import { useShortcutLabel } from "./keybindings";
import {
  setSidebarView,
  sidebarCollapsed,
  sidebarView,
  toggleSidebar,
  type SidebarView,
} from "./sidebarPrefs";
import { IconButton, Menu, MenuOption, openOnContextMenu } from "./ui";

/** How long the pointer rests on the button before its menu drops, and how long after it leaves. */
const restDelay = 350;
const leaveDelay = 220;

const views: { value: SidebarView; label: string }[] = [
  { value: "full", label: msg("Full sidebar") },
  { value: "rail", label: msg("Icon rail") },
  { value: "hidden", label: msg("Hidden") },
];

/** The window with its sidebar as `view` draws it, on lucide's grid and stroke. */
function ViewGlyph({ view }: { view: SidebarView }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      {view === "full" && (
        <>
          <path d="M11 4v16" />
          <path d="M6 8h2M6 11.5h2" />
        </>
      )}
      {view === "rail" && (
        <>
          <path d="M8.5 4v16" />
          <path d="M5.75 8h.01M5.75 11.5h.01M5.75 15h.01" />
        </>
      )}
    </svg>
  );
}

/**
 * Shows the sidebar in full, or collapses it to the view last chosen, as Mod+S does. Resting on it,
 * right-clicking it, or Down on it drops a menu of the three views. `at` says where it is: in the
 * full sidebar, which it hides; on a hidden one's peek, which it keeps shown; or in the main pane.
 */
export function SidebarToggle({ at }: { at: "sidebar" | "peek" | "main" }) {
  const view = sidebarView.use();
  const collapsed = sidebarCollapsed.use();
  const keys = useShortcutLabel("sidebar");
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const timer = useRef<number>(undefined);
  // Opened by resting on it, the menu leaves focus where it was, and goes when the pointer does.
  // Opened by a press, it takes focus and stays.
  const [rested, setRested] = useState(false);
  // By its place rather than the view, since the full sidebar slides out as it was.
  const full = at === "sidebar";
  const isOpen = () => !!menu.current?.matches(":popover-open");
  const cancel = () => window.clearTimeout(timer.current);
  const open = (byRest: boolean) => {
    cancel();
    if (isOpen()) return;
    // Rendered before it opens, which is when it takes focus.
    flushSync(() => setRested(byRest));
    anchor.current?.click();
  };
  const over = (e: PointerEvent) => {
    cancel();
    if (e.pointerType !== "mouse" || e.buttons !== 0) return;
    timer.current = window.setTimeout(() => open(true), restDelay);
  };
  const leave = () => {
    cancel();
    if (rested) timer.current = window.setTimeout(() => menu.current?.hidePopover(), leaveDelay);
  };
  // What Mod+S would show now.
  const next: SidebarView = view === "full" ? collapsed : "full";
  return (
    <span
      className="relative grid shrink-0"
      onPointerEnter={over}
      onPointerLeave={leave}
      onPointerDown={cancel}
    >
      <IconButton
        label={full ? t("Hide sidebar") : t("Show sidebar")}
        // The menu says what it does, and the keys.
        data-tooltip="off"
        aria-expanded={full}
        aria-controls="sidebar"
        aria-keyshortcuts={keys}
        onClick={() => {
          cancel();
          menu.current?.hidePopover();
          if (at === "peek") setSidebarView("full");
          else toggleSidebar();
        }}
        onContextMenu={(e) => {
          cancel();
          setRested(false);
          openOnContextMenu(e, anchor.current);
        }}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key !== "ArrowDown") return;
          e.preventDefault();
          open(false);
        }}
      >
        <ViewGlyph view={at === "main" ? view : "full"} />
      </IconButton>
      <button
        ref={anchor}
        type="button"
        tabIndex={-1}
        aria-hidden
        popoverTarget={id}
        className="pointer-events-none absolute inset-0 opacity-0"
      />
      <Menu
        ref={menu}
        id={id}
        label={t("Sidebar")}
        focus={rested ? "[data-none]" : '[aria-checked="true"]'}
        className="w-52 p-1"
        onClose={() => setRested(false)}
      >
        {views.map((v) => (
          <MenuOption
            key={v.value}
            option={{
              value: v.value,
              label: t(v.label),
              icon: <ViewGlyph view={v.value} />,
              ...(v.value === next && keys && { hint: keys }),
            }}
            checked={v.value === view}
            onClick={() => {
              menu.current?.hidePopover();
              setSidebarView(v.value);
            }}
          />
        ))}
      </Menu>
    </span>
  );
}
