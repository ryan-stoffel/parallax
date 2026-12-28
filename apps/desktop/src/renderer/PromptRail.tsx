import { t } from "i18next";
import { ChevronDown } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

/** One of the user's prompts in a transcript: its row, what it says, and how the agent replied. */
export interface Prompt {
  /** Its row's index in the transcript's list. Absent while it isn't loaded. */
  index?: number;
  /** The index of the row that stands for what's missing there, unless that's all above the list. */
  gap?: number;
  /** Its turn. The one the thread started with has none in the transcript. */
  turnId?: string;
  /** Where its turn starts in the run's log, and where the next one does. */
  seq: number;
  end?: number;
  text: string;
  /** The agent's replies to it, as Markdown, oldest first. */
  replies?: string[];
}

/** Text for one line of a card: Markdown's marks, links, and list markers left out. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:[-*+]|\d+\.|#+|>)\s+/gm, "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The start of the agent's last reply to `prompt` that has one, as plain text. */
const replyOf = (prompt: Prompt) =>
  prompt.replies
    ?.map((text) => plainText(text.split(/\n\s*\n/).find((p) => p.trim()) ?? ""))
    .findLast(Boolean);

/**
 * A bar for each of the user's prompts, down the transcript's left edge. The bar for the prompt
 * being read is brighter, so the highlight moves as the transcript scrolls. Hovering or focusing a
 * bar makes it longer and brighter and shows its prompt and the start of the reply beside it, and
 * clicking it goes to that prompt, loading it first if it has to. Many bars sit
 * closer together, and past what fits, the rail scrolls to keep the one being read in view.
 */
export function PromptRail({
  prompts,
  current,
  loading,
  onJump,
}: {
  prompts: readonly Prompt[];
  /** The position in `prompts` of the one being read. */
  current: number;
  /** The position of the one being loaded. */
  loading?: number;
  onJump: (at: number) => void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const bars = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = bars.current;
    const bar = nav?.children[current] as HTMLElement | undefined;
    if (!nav || !bar) return;
    // Its few neighbors too, so there's always somewhere to go.
    const room = bar.offsetHeight * 4;
    const top = bar.offsetTop - room;
    const bottom = bar.offsetTop + bar.offsetHeight + room - nav.clientHeight;
    nav.scrollTop = Math.max(bottom, Math.min(top, nav.scrollTop));
  }, [current, prompts.length]);
  // The bar whose card shows, and the card's middle, from the rail's top.
  const [shown, setShown] = useState<{ at: number; middle: number }>();
  const show = (at: number, bar: HTMLElement) => {
    const top = rail.current?.getBoundingClientRect().top ?? 0;
    const box = bar.getBoundingClientRect();
    setShown({ at, middle: box.top - top + box.height / 2 });
  };
  const prompt = shown && prompts[shown.at];
  const reply = prompt && replyOf(prompt);
  return (
    <div
      ref={rail}
      onMouseLeave={() => setShown(undefined)}
      className="absolute top-1/2 left-1 z-10 flex max-h-[70%] -translate-y-1/2"
    >
      <nav
        ref={bars}
        aria-label={t("Prompts")}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setShown(undefined)}
        onScroll={() => setShown(undefined)}
        className="flex flex-col overflow-y-auto"
      >
        {prompts.map((p, at) => (
          <button
            // Its place, which it keeps as its row loads.
            key={at}
            type="button"
            aria-label={t("Go to prompt {{number}}: {{text}}", { number: at + 1, text: p.text })}
            aria-current={at === current ? "true" : undefined}
            // Its card stands in for the app's tooltip.
            data-tooltip="off"
            onMouseEnter={(e) => show(at, e.currentTarget)}
            onFocus={(e) => show(at, e.currentTarget)}
            onClick={() => onJump(at)}
            aria-busy={at === loading || undefined}
            className="group flex h-2.5 min-h-1 w-5 items-center px-0.5 focus-visible:outline-none"
          >
            <span
              className={`h-0.5 w-2.5 rounded-full transition-[width,background-color] group-hover:w-4 group-hover:bg-foreground group-focus-visible:w-4 group-focus-visible:bg-foreground ${
                at === loading
                  ? "w-4 animate-pulse bg-foreground"
                  : at === current
                    ? "bg-foreground"
                    : "bg-faint-foreground/60"
              }`}
            />
          </button>
        ))}
      </nav>
      {prompt && (
        <div
          aria-hidden
          style={{ top: shown.middle }}
          className="pointer-events-none absolute left-full ml-2 w-80 -translate-y-1/2 rounded-xl border border-border bg-surface px-4 py-3 shadow-composer"
        >
          <p className="line-clamp-3 text-reading break-words text-foreground">{prompt.text}</p>
          {reply && (
            <p className="mt-1 line-clamp-3 text-body leading-relaxed break-words text-muted-foreground">
              {reply}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** "Scroll to end", over the bottom of a transcript scrolled up from it, `bottom` pixels above it. */
export function ScrollToEnd({ onClick, bottom = 0 }: { onClick: () => void; bottom?: number }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ bottom: bottom + 12 }}
      className="absolute left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-surface py-1.5 pr-3.5 pl-2.5 text-body text-muted-foreground shadow-composer hover:text-foreground [&_svg]:size-4"
    >
      <ChevronDown aria-hidden />
      {t("Scroll to end")}
    </button>
  );
}
