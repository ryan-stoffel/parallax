import { t } from "i18next";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { locale } from "./locale";
import { clockOptions } from "./prefs";

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const addDays = (d: Date, days: number) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
// Every half hour of a day, as minutes past midnight.
const slots = Array.from({ length: 48 }, (_, i) => i * 30);

/** The locale's first weekday, 0 for Sunday, where the browser knows it. */
function firstWeekday(): number {
  const info = (
    new Intl.Locale(locale() ?? navigator.language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
    }
  ).getWeekInfo?.();
  return info ? info.firstDay % 7 : 0;
}

/** The first future half hour from `now`, an hour out, as a day and minutes past midnight. */
export function firstSlot(now = new Date()): { day: Date; minutes: number } {
  const minutes = Math.ceil((now.getHours() * 60 + now.getMinutes() + 60) / 30) * 30;
  const today = addDays(now, 0);
  return minutes < 24 * 60 ? { day: today, minutes } : { day: addDays(today, 1), minutes: 9 * 60 };
}

/**
 * The snooze menu's own day and time: a month's calendar beside a column of half hours, and a
 * Snooze button that sends the chosen moment to `onPick`. `onBack` returns to the menu's choices.
 * Arrow keys move the chosen day, and Up and Down the chosen time.
 */
export function SnoozePicker({
  onPick,
  onBack,
}: {
  onPick: (until: Date) => void;
  onBack: () => void;
}) {
  const now = new Date();
  const today = addDays(now, 0);
  const [start] = useState(() => firstSlot(now));
  const [day, setDay] = useState(start.day);
  const [minutes, setMinutes] = useState(start.minutes);
  const [month, setMonth] = useState(new Date(start.day.getFullYear(), start.day.getMonth(), 1));
  const grid = useRef<HTMLDivElement>(null);
  const times = useRef<HTMLDivElement>(null);

  const until = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes);
  const past = (d: Date, m: number) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, m) <= now;
  // Today's first half hour still ahead, and whether it has one at all.
  const nextToday = Math.ceil((now.getHours() * 60 + now.getMinutes() + 1) / 30) * 30;
  const closed = (d: Date) => d < today || (sameDay(d, today) && nextToday >= 24 * 60);
  // A slot can pass while the picker is open: a render that rechecks the clock disables it.
  const [, recheck] = useState(0);

  // Opening takes focus to the chosen day, as the button that opened it is gone.
  useEffect(() => grid.current?.querySelector<HTMLElement>("[aria-pressed=true]")?.focus(), []);

  // Keep the chosen time in view as the day or time changes.
  useEffect(() => {
    times.current
      ?.querySelector<HTMLElement>("[aria-pressed=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [minutes, day]);

  const pickDay = (d: Date) => {
    if (closed(d)) return;
    setDay(d);
    setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
    // Today keeps no past time: move up to its first future slot.
    if (sameDay(d, today) && past(d, minutes)) setMinutes(nextToday);
  };

  const onGridKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    // From the focused day, which is the chosen one unless the month changed.
    const to = addDays(new Date(Number((e.target as HTMLElement).dataset["day"] ?? stop)), step);
    if (closed(to)) return;
    pickDay(to);
    requestAnimationFrame(() =>
      grid.current?.querySelector<HTMLElement>("[aria-pressed=true]")?.focus(),
    );
  };

  const onTimeKey = (e: KeyboardEvent) => {
    const step = { ArrowUp: -30, ArrowDown: 30 }[e.key];
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const next = minutes + step;
    if (next < 0 || next >= 24 * 60 || past(day, next)) return;
    setMinutes(next);
    requestAnimationFrame(() =>
      times.current?.querySelector<HTMLElement>("[aria-pressed=true]")?.focus(),
    );
  };

  const first = firstWeekday();
  const lead = (month.getDay() - first + 7) % 7;
  const days = Array.from({ length: 42 }, (_, i) => addDays(month, i - lead));
  // The grid's one tab stop: the chosen day, or else the first open day shown, this month's first.
  const inMonth = (d: Date) => d.getMonth() === month.getMonth();
  const stop =
    days.find((d) => inMonth(d) && sameDay(d, day)) ??
    days.find((d) => inMonth(d) && !closed(d)) ??
    days.find((d) => !closed(d)) ??
    day;
  const weekdays = days
    .slice(0, 7)
    .map((d) => d.toLocaleDateString(locale(), { weekday: "narrow" }));
  const shiftMonth = (by: number) =>
    setMonth(new Date(month.getFullYear(), month.getMonth() + by, 1));
  const atFirstMonth =
    month.getFullYear() === today.getFullYear() && month.getMonth() === today.getMonth();
  const navButton =
    "grid size-6 place-items-center rounded-md text-muted-foreground enabled:hover:bg-hover enabled:hover:text-foreground disabled:opacity-40 [&_svg]:size-4";

  return (
    <div className="flex flex-col gap-2 p-1.5">
      <div className="flex items-center gap-1">
        <button type="button" aria-label={t("Back")} onClick={onBack} className={navButton}>
          <ArrowLeft aria-hidden />
        </button>
        <span className="flex-1 px-1 text-body font-medium">
          {month.toLocaleDateString(locale(), { month: "long", year: "numeric" })}
        </span>
        <button
          type="button"
          aria-label={t("Previous month")}
          disabled={atFirstMonth}
          onClick={() => shiftMonth(-1)}
          className={navButton}
        >
          <ChevronLeft aria-hidden />
        </button>
        <button
          type="button"
          aria-label={t("Next month")}
          onClick={() => shiftMonth(1)}
          className={navButton}
        >
          <ChevronRight aria-hidden />
        </button>
      </div>
      <div className="flex gap-2">
        <div ref={grid} onKeyDown={onGridKey} className="grid grid-cols-7 gap-0.5">
          {weekdays.map((w, i) => (
            <span
              key={i}
              aria-hidden
              className="grid h-6 place-items-center text-micro font-medium text-faint-foreground"
            >
              {w}
            </span>
          ))}
          {days.map((d) => {
            const chosen = sameDay(d, day);
            const isToday = sameDay(d, today);
            return (
              <button
                key={d.toDateString()}
                data-day={d.getTime()}
                type="button"
                aria-pressed={chosen}
                aria-label={d.toLocaleDateString(locale(), { dateStyle: "full" })}
                disabled={closed(d)}
                tabIndex={sameDay(d, stop) ? 0 : -1}
                onClick={() => pickDay(d)}
                className={`grid size-8 place-items-center rounded-md text-meta tabular-nums transition-colors motion-reduce:transition-none disabled:opacity-30 ${
                  chosen
                    ? "bg-primary font-medium text-primary-foreground"
                    : `enabled:hover:bg-hover ${isToday ? "font-semibold text-accent" : inMonth(d) ? "text-foreground" : "text-faint-foreground"}`
                }`}
              >
                {d.getDate()}
              </button>
            );
          })}
        </div>
        <div
          ref={times}
          onKeyDown={onTimeKey}
          aria-label={t("Time")}
          className="flex h-57 w-24 flex-col gap-0.5 overflow-y-auto border-l border-border pl-2 [scrollbar-width:thin]"
        >
          {slots.map((m) => {
            const chosen = m === minutes;
            const at = new Date(2000, 0, 1, 0, m);
            return (
              <button
                key={m}
                type="button"
                aria-pressed={chosen}
                disabled={past(day, m)}
                tabIndex={chosen ? 0 : -1}
                onClick={() => setMinutes(m)}
                className={`shrink-0 rounded-md px-2 py-1 text-left text-meta tabular-nums transition-colors motion-reduce:transition-none disabled:hidden ${
                  chosen
                    ? "bg-primary font-medium text-primary-foreground"
                    : "text-muted-foreground hover:bg-hover hover:text-foreground"
                }`}
              >
                {at.toLocaleTimeString(locale(), clockOptions())}
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex items-center gap-2 border-t border-border pt-2">
        <span className="min-w-0 flex-1 truncate px-1 text-meta text-muted-foreground tabular-nums">
          {until.toLocaleString(locale(), {
            weekday: "short",
            month: "short",
            day: "numeric",
            ...clockOptions(),
          })}
        </span>
        <button
          type="button"
          role="menuitem"
          disabled={until <= now}
          onClick={() => (until.getTime() > Date.now() ? onPick(until) : recheck((n) => n + 1))}
          className="rounded-md bg-primary px-3 py-1 text-body font-medium text-primary-foreground enabled:hover:opacity-90 disabled:opacity-50"
        >
          {t("Snooze")}
        </button>
      </div>
    </div>
  );
}
