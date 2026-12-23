// Pieces of the sidebar (0075): its View options, and the small parts the sidebar shares.
import { t } from "i18next";
import type { ReactNode } from "react";

import { msg } from "../i18n";
import type { TodayGroup } from "./pins";

/** Today's auto-archive choices, in hours, and never. */
const quietChoices = [
  [null, msg("Off")],
  [12, msg("12h")],
  [24, msg("1d")],
  [72, msg("3d")],
  [168, msg("1w")],
] as const;

/** An auto-archive choice in words, for a toast: "a day", "3 days". */
export const quietFor = (hours: number) =>
  hours === 24
    ? t("a day")
    : hours === 168
      ? t("a week")
      : hours < 24
        ? t("{{count}} hours", { count: hours, defaultValue_one: "{{count}} hour" })
        : t("{{count}} days", { count: hours / 24, defaultValue_one: "{{count}} day" });

/**
 * A row of choices whose thumb slides to the chosen one, as a radio group: Left and Right move the
 * choice, and only the chosen option takes Tab. Each option's text is English marked with `msg`,
 * shown through `t`.
 */
function Segmented<T extends string | number | boolean | null>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  const at = Math.max(
    0,
    options.findIndex(([v]) => v === value),
  );
  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={(e) => {
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const next = (at + step + options.length) % options.length;
        onChange(options[next]![0]);
        e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
      }}
      className="relative grid rounded-md bg-foreground/[0.06] p-0.5"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden
        className="seg-thumb absolute inset-y-0.5 left-0.5 rounded-sm"
        style={{
          width: `calc((100% - 4px) / ${options.length})`,
          transform: `translateX(${at * 100}%)`,
        }}
      />
      {options.map(([v, text], n) => (
        <button
          key={text}
          type="button"
          role="radio"
          aria-checked={n === at}
          tabIndex={n === at ? 0 : -1}
          onClick={() => onChange(v)}
          className="relative h-6 rounded-sm px-1.5 text-meta font-medium whitespace-nowrap text-faint-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-checked:text-foreground"
        >
          {t(text)}
        </button>
      ))}
    </div>
  );
}

/**
 * The sidebar's View options, at the foot of the filter menu (PLX-1043): how today's threads
 * group (not in Folders, 0094), how tall their rows are, and when finished threads archive
 * themselves.
 */
export function ViewOptions({
  autoHours,
  onAutoHours,
  compact,
  onCompact,
  group,
  onGroup,
}: {
  autoHours: number | null;
  onAutoHours: (hours: number | null) => void;
  compact: boolean;
  onCompact: (compact: boolean) => void;
  /** How today's threads are grouped, or undefined in Folders, which groups them by repo. */
  group?: TodayGroup;
  onGroup: (group: TodayGroup) => void;
}) {
  return (
    <div role="group" aria-label={t("View")} className="flex flex-col gap-2.5">
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2.5">
        {group !== undefined && (
          <>
            <span className="text-body text-muted-foreground">{t("Group")}</span>
            <Segmented
              label={t("Group")}
              value={group}
              options={[
                ["none", msg("None")],
                ["repo", msg("Repo")],
                ["day", msg("Day")],
              ]}
              onChange={onGroup}
            />
          </>
        )}
        <span className="text-body text-muted-foreground">{t("Rows")}</span>
        <Segmented
          label={t("Rows")}
          value={compact}
          options={[
            [false, msg("Full")],
            [true, msg("One line")],
          ]}
          onChange={onCompact}
        />
      </div>
      <p className="text-body text-muted-foreground">{t("Archive finished threads after")}</p>
      <Segmented
        label={t("Archive finished threads after")}
        value={autoHours}
        options={quietChoices}
        onChange={onAutoHours}
      />
      <p className="text-meta leading-snug text-faint-foreground">
        {t("Only threads you've seen. Pinned threads stay.")}
      </p>
    </div>
  );
}

/** A count that rolls up into place when it changes (index.css). */
export function Tick({ value }: { value: number }) {
  return (
    <span key={value} className="tick tabular-nums">
      {value}
    </span>
  );
}

/** Slides its children's height open or shut; they stay mounted, and inert while shut. */
export function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div
      inert={!open}
      className={`grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none ${open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
    >
      {/* Clip, not hidden, so scroll-driven row fades (index.css) follow the sidebar's scroller. A
          clip doesn't let a grid item shrink, so min-w-0 keeps long rows to the sidebar's width. */}
      <div className="min-h-0 min-w-0 overflow-clip">{children}</div>
    </div>
  );
}

/**
 * The sidebar's rows, in order, matching `also` (a selector to append to `[data-row]`), less any
 * in a shut `Fold` or closed folder: what Up, Down, and focus after a change move through. While
 * the rail has a list open in a flyout, only that list's (0110).
 */
export const shownRows = (also = "") => {
  const root = document.querySelector("#sidebar [data-flyout]")
    ? "#sidebar [data-flyout]"
    : "#sidebar";
  return [...document.querySelectorAll<HTMLElement>(`${root} [data-row]${also}`)].filter(
    (r) => !r.closest("[inert]"),
  );
};

/** Runs `then` after closing the menu it's in, for a favorite's or pin's menu items. */
export const close = (then: () => void) => (e: { currentTarget: HTMLElement }) => {
  e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
  then();
};
