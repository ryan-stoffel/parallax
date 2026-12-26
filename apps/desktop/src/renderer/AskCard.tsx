// What an orchestrator's threads wait on the user for, in one card over its composer (0114): one at
// a time, with its answers a click or a number key away. Its text is an agent's, so untrusted, and
// renders only as text.
import { t } from "i18next";
import {
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  MessageCircleQuestion,
  ShieldQuestion,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { answerDrafts } from "./drafts";
import { IconButton } from "./ui";

export interface Ask {
  key: string;
  /** The thread that asks. */
  run: string;
  title: string;
  open: () => void;
  text: string;
  /** The command it wants to run. */
  code?: string;
  options: { label: string; run: () => void }[];
  /** Takes an answer that isn't one of the options. */
  other?: { placeholder: string; run: (text: string) => void };
}

/** Whether the user is typing somewhere, so a number is text rather than a pick. */
const typing = () => {
  const el = document.activeElement;
  return (
    el instanceof HTMLElement &&
    (el.isContentEditable ||
      (el.matches("input, textarea, select") && !el.matches('[type="radio"]')))
  );
};

export function AskCard({
  asks,
  onDismiss,
}: {
  asks: readonly Ask[];
  /** Takes one off the card, which leaves it in the chat and the Threads tab. */
  onDismiss: (ask: Ask) => void;
}) {
  const [at, setAt] = useState(0);
  const [folded, setFolded] = useState(false);
  // The option just picked, shown on for a moment before it goes.
  const [picked, setPicked] = useState<string>();
  const index = Math.min(at, asks.length - 1);
  const ask = asks[index];
  const pick = (i: number) => {
    const option = ask?.options[i];
    if (!option || picked) return;
    setPicked(`${ask.key}/${i}`);
    setTimeout(() => {
      setPicked(undefined);
      option.run();
    }, 220);
  };
  const latest = useRef(pick);
  useEffect(() => {
    latest.current = pick;
  });
  const off = !ask || folded;
  useEffect(() => {
    if (off) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || !/^[1-9]$/.test(e.key)) return;
      if (typing() || document.querySelector("dialog[open]")) return;
      latest.current(Number(e.key) - 1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [off]);
  if (!ask) return null;
  const { other } = ask;
  return (
    <section
      aria-label={t("Question from {{thread}}", { thread: ask.title })}
      className="ask-card composer-card pointer-events-auto mb-2.5 rounded-xl bg-surface"
    >
      <header className="flex h-10 items-center gap-1 pr-1.5 pl-3.5">
        <span className="mr-1 grid size-4 shrink-0 place-items-center text-warning [&_svg]:size-4">
          {ask.code ? <ShieldQuestion aria-hidden /> : <MessageCircleQuestion aria-hidden />}
        </span>
        <button
          type="button"
          title={t("Open the thread")}
          onClick={ask.open}
          className="min-w-0 truncate rounded-sm text-body font-semibold underline-offset-4 hover:underline"
        >
          {ask.title}
        </button>
        <span className="flex-1" />
        {asks.length > 1 && (
          <span className="mr-1 flex shrink-0 items-center text-meta text-muted-foreground tabular-nums">
            <IconButton
              size="sm"
              label={t("Previous question")}
              disabled={index === 0}
              onClick={() => setAt(index - 1)}
            >
              <ChevronLeft />
            </IconButton>
            {t("{{at}} of {{count}}", { at: index + 1, count: asks.length })}
            <IconButton
              size="sm"
              label={t("Next question")}
              disabled={index === asks.length - 1}
              onClick={() => setAt(index + 1)}
            >
              <ChevronRight />
            </IconButton>
          </span>
        )}
        <IconButton
          size="sm"
          label={folded ? t("Show the question") : t("Hide the question")}
          aria-expanded={!folded}
          onClick={() => setFolded(!folded)}
        >
          <ChevronDown
            className={`transition-transform duration-150 motion-reduce:transition-none ${folded ? "rotate-180" : ""}`}
          />
        </IconButton>
        <IconButton size="sm" label={t("Not now")} onClick={() => onDismiss(ask)}>
          <X />
        </IconButton>
      </header>
      {!folded && (
        <div key={ask.key} className="ask-in px-3.5 pb-3.5">
          <p className="text-reading leading-relaxed wrap-anywhere">{ask.text}</p>
          {ask.code && (
            <pre className="mt-2 overflow-x-auto rounded-lg bg-hover px-3 py-2 font-mono text-body">
              {ask.code}
            </pre>
          )}
          <div className="-mx-2 mt-2 flex flex-col">
            {ask.options.map((option, i) => (
              <button
                key={option.label}
                type="button"
                data-picked={picked === `${ask.key}/${i}` || undefined}
                onClick={() => pick(i)}
                className="ask-option flex min-h-9 items-center gap-3 rounded-lg px-2 py-1.5 text-left text-reading hover:bg-hover"
              >
                <span aria-hidden className="ask-radio" />
                <span className="min-w-0 flex-1 wrap-anywhere">{option.label}</span>
                {i < 9 && (
                  <kbd aria-hidden className="ask-key">
                    {i + 1}
                  </kbd>
                )}
              </button>
            ))}
          </div>
          {other && <OtherAnswer id={ask.key} {...other} />}
        </div>
      )}
    </section>
  );
}

/** The box for an answer in the user's own words, kept until it's sent. */
function OtherAnswer({
  id,
  placeholder,
  run,
}: {
  id: string;
  placeholder: string;
  run: (text: string) => void;
}) {
  const text = answerDrafts.use(id);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) return;
        answerDrafts.set(id, "");
        run(text.trim());
      }}
      className="mt-2 flex h-9 items-center gap-2 rounded-lg border border-border pr-1 pl-3 focus-within:border-ring"
    >
      <input
        aria-label={placeholder}
        placeholder={placeholder}
        value={text}
        onChange={(e) => answerDrafts.set(id, e.target.value)}
        className="h-7 min-w-0 flex-1 bg-transparent text-body placeholder:text-faint-foreground focus-visible:outline-none"
      />
      {text.trim() && (
        <button
          type="submit"
          aria-label={t("Send answer")}
          className="grid size-7 shrink-0 place-items-center rounded-md bg-foreground text-background [&_svg]:size-4"
        >
          <ArrowUp aria-hidden />
        </button>
      )}
    </form>
  );
}
