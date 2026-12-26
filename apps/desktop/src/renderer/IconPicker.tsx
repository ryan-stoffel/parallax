import { t } from "i18next";
import { Check, ImageUp, Search } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type ToggleEvent,
} from "react";

import type { ChosenIcon } from "../protocol/generated/protocol";
import { imageUrl, readIcon } from "./images";
import { notify } from "./notifications";
import { defaultIcon, iconColors, iconLook, projectIcons } from "./projectIcons";
import { menuPanel, searchField } from "./ui";

// The popover grid's columns, which Up and Down step across.
const columns = 9;

/**
 * An orchestrator's icon picker, a native popover like the menus: a search box, the colors (the
 * accent, then the palette), and a grid of icons drawn in the chosen color. Open it with
 * `popoverTarget={id}`, or with `showPopover({ source })` to sit under another element. It starts
 * at `value` each time it opens and keeps its own pick from then on. Every pick, a color or an
 * icon, calls `onPick` with both, since an icon replaces the whole icon (0032), and the picker
 * stays open so both can be set. Arrow keys move in the grid, Enter picks, and Escape closes. With
 * `maxImageBytes`, where the host keeps icon images (0038), Upload image beside the search box
 * picks an image file instead, shown selected on that button. A glyph or color picked after it
 * replaces it, and a file that can't be used says why in the picker. With `onClose`, it's a panel
 * in the page instead of a popover, always open, with its grid as wide as there's room for, and
 * Escape calls `onClose`.
 */
export function IconPicker({
  ref,
  id,
  value,
  onPick,
  align = "start",
  maxImageBytes,
  onClose,
}: {
  ref?: Ref<HTMLDivElement>;
  id?: string;
  /** Where it starts: the orchestrator's icon, or none for the default. */
  value?: ChosenIcon;
  onPick: (icon: ChosenIcon) => void;
  /** `center`: centered under what opened it. */
  align?: "start" | "center";
  /** The host's `iconImages` cap, or none where its plxd keeps no icon images. */
  maxImageBytes?: number;
  /** A panel in the page, closed by Escape, rather than a popover. */
  onClose?: () => void;
}) {
  const inline = !!onClose;
  const colorGroup = useId();
  const searchBox = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  // Its content is drawn only while it's open, so a sidebar of orchestrators holds no hidden grids.
  const [opened, setOpen] = useState(false);
  const open = inline || opened;
  const [pick, setPick] = useState(value ?? defaultIcon);
  const [query, setQuery] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const q = query.trim().toLowerCase();
  const shown = q
    ? projectIcons.filter((i) => i.label.toLowerCase().includes(q) || i.keywords.includes(q))
    : projectIcons;
  // The one icon Tab stops at in the grid: the current one, or the first shown.
  const tabStop = shown.find((i) => i.name === pick.name) ?? shown[0];

  const choose = (next: ChosenIcon) => {
    setPick(next);
    onPick(next);
  };
  // The accent is no color at all.
  const withColor = (color?: string) => (color ? { name: pick.name, color } : { name: pick.name });
  const withGlyph = (name: string) => (pick.color ? { name, color: pick.color } : { name });
  // An image keeps the glyph and color under it, for an app that doesn't draw images (0038).
  const upload = async (file: File) => {
    const image = await readIcon(file, maxImageBytes!);
    if (typeof image === "string")
      notify({
        key: "orchestrator-icon",
        tone: "error",
        title: t("Couldn't use that image"),
        body: image,
      });
    else choose({ ...withColor(pick.color), image });
  };

  // A panel stays open while Choose file changes the icon beside it.
  useEffect(() => {
    if (inline && value) setPick(value);
  }, [inline, value]);
  // A panel opens by being drawn, so it takes focus then.
  useEffect(() => {
    if (inline) searchBox.current?.focus();
  }, [inline]);

  const moveInGrid = (e: KeyboardEvent<HTMLElement>) => {
    const across = inline
      ? getComputedStyle(e.currentTarget).gridTemplateColumns.split(" ").length
      : columns;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -across, ArrowDown: across }[e.key];
    if (!step) return;
    e.preventDefault();
    const options = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
    const next = options.indexOf(document.activeElement as HTMLElement) + step;
    // Up from the top row goes back to the search box.
    if (next < 0 && e.key === "ArrowUp") searchBox.current?.focus();
    else options[next]?.focus();
  };

  // These three are functions, so a closed picker, which App draws several of on every render,
  // makes no elements for its grid of over a hundred icons (PLX-1883).
  const searchInput = () => (
    <>
      <Search aria-hidden className="size-4 shrink-0 text-faint-foreground" />
      <input
        ref={searchBox}
        type="search"
        aria-label={t("Search icons")}
        placeholder={t("Search icons")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          // Enter belongs to an input method while it composes.
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
          } else if (e.key === "Enter") {
            // Picks the first match, and never submits a form around it. With nothing typed
            // it picks nothing, since the box has focus as the picker opens.
            e.preventDefault();
            if (q && shown[0]) choose(withGlyph(shown[0].name));
          } else if (e.key === "Escape" && inline && query) {
            // Clears the search first; the panel closes on the next.
            e.preventDefault();
            e.stopPropagation();
            setQuery("");
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-body placeholder:text-faint-foreground focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
      />
    </>
  );
  const colors = () => (
    <fieldset
      aria-label={t("Color")}
      className={inline ? "flex shrink-0 gap-2" : "flex justify-between px-3 pt-3 pb-1"}
    >
      {iconColors.map((c) => {
        // An image has no color of its own.
        const checked = !pick.image && pick.color === c.key;
        return (
          <label
            key={c.label}
            title={t(c.label)}
            className={`grid size-5 cursor-pointer place-items-center rounded-full ${c.fill} has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring`}
          >
            <input
              type="radio"
              name={colorGroup}
              aria-label={t(c.label)}
              checked={checked}
              onChange={() => choose(withColor(c.key))}
              className="sr-only"
            />
            {/* The palette is dark on the light theme and light on the dark one, so the
                page's background reads on it; the accent has its own foreground. */}
            {checked && (
              <Check
                aria-hidden
                strokeWidth={3}
                className={`size-3 ${c.key ? "text-background" : "text-accent-foreground"}`}
              />
            )}
          </label>
        );
      })}
    </fieldset>
  );
  const glyphs = () =>
    shown.length > 0 ? (
      <div
        ref={grid}
        role="listbox"
        aria-label={t("Icons")}
        onKeyDown={moveInGrid}
        className={
          inline
            ? "grid max-h-56 grid-cols-[repeat(auto-fill,minmax(2.25rem,1fr))] gap-1 overflow-y-auto"
            : "grid max-h-64 grid-cols-9 gap-0.5 overflow-y-auto p-2"
        }
      >
        {shown.map((i) => {
          const chosen = !pick.image && i.name === pick.name;
          return (
            <button
              key={i.name}
              type="button"
              role="option"
              aria-selected={chosen}
              aria-label={i.label}
              title={i.label}
              tabIndex={i === tabStop ? 0 : -1}
              onClick={() => choose(withGlyph(i.name))}
              // Only the chosen one wears the color, so it stands out from the grid.
              className={`grid h-8 place-items-center rounded-md hover:bg-hover hover:text-foreground [&_svg]:size-4 ${inline ? "w-full" : "w-8"} ${chosen ? `bg-selected ${iconLook(pick).color}` : "text-muted-foreground"}`}
            >
              <i.Icon aria-hidden />
            </button>
          );
        })}
      </div>
    ) : (
      <p
        className={
          inline
            ? "py-2 text-body text-faint-foreground"
            : "px-3 pt-2 pb-3 text-body text-faint-foreground"
        }
      >
        {t("No icons match")}
      </p>
    );

  if (inline)
    return (
      <div
        ref={ref}
        role="group"
        aria-label={t("Choose an icon")}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          // Not Settings' too.
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        className="flex flex-col gap-3 px-4 pt-1 pb-4"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className={`${searchField} min-w-48 flex-1`}>{searchInput()}</label>
          {colors()}
        </div>
        {glyphs()}
      </div>
    );

  return (
    <div
      ref={ref}
      id={id}
      popover="auto"
      role="dialog"
      aria-label={t("Orchestrator icon")}
      onBeforeToggle={(e: ToggleEvent<HTMLDivElement>) => {
        if (e.newState !== "open") return;
        setPick(value ?? defaultIcon);
        setQuery("");
        setOpen(true);
      }}
      onToggle={(e: ToggleEvent<HTMLDivElement>) => {
        if (e.newState === "open") searchBox.current?.focus();
        else setOpen(false);
      }}
      className={`${menuPanel(align)} w-80 overflow-hidden p-0`}
    >
      {open && (
        <>
          <label className="flex items-center gap-2 border-b border-border px-3 py-2.5 focus-within:border-ring">
            {searchInput()}
            {maxImageBytes !== undefined && (
              <>
                <button
                  type="button"
                  aria-label={t("Upload image")}
                  title={t("Upload image")}
                  aria-pressed={!!pick.image}
                  onClick={() => fileInput.current?.click()}
                  className="-my-1 grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground aria-pressed:bg-selected [&_svg]:size-4"
                >
                  {pick.image ? (
                    <img
                      alt=""
                      src={imageUrl(pick.image)}
                      className="size-4 rounded-[22%] object-cover"
                    />
                  ) : (
                    <ImageUp aria-hidden />
                  )}
                </button>
                <input
                  ref={fileInput}
                  type="file"
                  hidden
                  accept="image/png,image/jpeg,image/gif,image/webp"
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    // Cleared, so picking the same file again reads it again.
                    e.currentTarget.value = "";
                    if (file) void upload(file);
                  }}
                />
              </>
            )}
          </label>
          {colors()}
          {glyphs()}
        </>
      )}
    </div>
  );
}
