import { t } from "i18next";
import { ArrowUp, ChevronDown, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import type { GuestLink, GuestSuggestion } from "../protocol/generated/protocol";
import { guestFiles } from "./guestFiles";
import { GuestFileCards } from "./GuestFileCards";
import { setGuestLinks } from "./guestLinks";
import { notify } from "./notifications";
import { popoverBeside } from "./ui";

const action =
  "grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground enabled:hover:bg-hover enabled:hover:text-foreground disabled:opacity-40 [&_svg]:size-3.5";

/**
 * The messages a thread's guest suggested (0108), as a tab over the composer like the queue's.
 * Each waits in plxd until the owner sends it, as their own turn with the thread's permissions, or
 * dismisses it. So each is shown whole, its files too, with Send at its end, to be read before it's
 * sent. `compact` shows only how many wait, opening the list above itself, for a place beside other
 * tabs.
 */
export function GuestSuggestions({
  hostId,
  link,
  compact,
}: {
  hostId: string;
  link: GuestLink;
  compact?: boolean;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const suggestions = link.suggestions ?? [];

  async function answer(method: "guest/send" | "guest/dismiss", suggestion: GuestSuggestion) {
    setBusy(true);
    const done = await window.parallax.request(hostId, method, {
      link: link.id,
      suggestion: suggestion.id,
      // plxd sends one with files only from an app that showed them.
      ...(suggestion.files && { files: suggestion.files.length }),
    });
    setBusy(false);
    if ("error" in done)
      return notify({
        tone: "error",
        title: t("Couldn't answer the guest's message"),
        body: done.error.message,
      });
    setGuestLinks(hostId, done.result);
  }

  if (!suggestions.length) return null;
  const list = (
    <section aria-label={t("Messages your guest suggested")} className="text-body">
      <div className="py-2 pr-3.5 pl-4 text-faint-foreground">
        {t("From your guest")}{" "}
        <span className="ml-1 rounded-sm bg-hover px-1.5 text-foreground">
          {suggestions.length}
        </span>
      </div>
      <Scroller
        ids={suggestions.map((s) => s.id)}
        className={suggestions.some((s) => s.files) ? "max-h-72" : "max-h-48"}
      >
        {suggestions.map((s) => (
          <Suggestion
            key={s.id}
            hostId={hostId}
            link={link.id}
            suggestion={s}
            busy={busy}
            onSend={() => void answer("guest/send", s)}
            onDismiss={() => void answer("guest/dismiss", s)}
          />
        ))}
      </Scroller>
    </section>
  );
  if (!compact) return list;
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        title={t("Messages your guest suggested")}
        className="flex h-7 items-center gap-1.5 rounded-lg px-1.5 text-body text-muted-foreground hover:bg-hover hover:text-foreground"
      >
        {t("From your guest")}
        <span className="rounded-sm bg-hover px-1.5 text-foreground tabular-nums">
          {suggestions.length}
        </span>
      </button>
      <div
        id={id}
        popover="auto"
        className={`inset-auto m-0 mb-2 overflow-hidden rounded-xl border border-border bg-surface text-foreground shadow-composer [position-try-fallbacks:flip-block] ${popoverBeside}`}
      >
        {list}
      </div>
    </>
  );
}

/**
 * The messages `ids`, as tall as `className` lets them be. While there's more below, a row under
 * them says so, and a click on it scrolls on. Once one is answered they show from the top again, so
 * the next is read from its start. With the keyboard, the box comes first, for the arrow and Page
 * keys to scroll, then Show more, then each message's Send and Dismiss.
 */
function Scroller({
  ids,
  className,
  children,
}: {
  ids: string[];
  className: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const shown = useRef(ids);
  useEffect(() => {
    if (shown.current.some((id) => !ids.includes(id))) box.current!.scrollTop = 0;
    shown.current = ids;
  }, [ids]);
  useEffect(() => {
    const seen = new IntersectionObserver((entries) => setMore(!entries.at(-1)!.isIntersecting), {
      root: box.current,
    });
    seen.observe(end.current!);
    return () => seen.disconnect();
  }, []);
  const scrollOn = () => {
    const { current } = box;
    current?.scrollBy({ top: current.clientHeight * 0.9, behavior: "smooth" });
  };
  return (
    <div className={`relative ${more ? "pb-8" : ""}`}>
      <div
        ref={box}
        role="group"
        aria-label={t("From your guest")}
        tabIndex={0}
        className={`${className} overflow-y-auto -outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring`}
      >
        {/* Placed under the box, whose text scrolls without it. */}
        {more && (
          <button
            type="button"
            onClick={scrollOn}
            className="absolute inset-x-0 bottom-0 flex h-8 items-center justify-center gap-1 border-t border-border text-meta text-muted-foreground hover:bg-hover hover:text-foreground"
          >
            {t("Show more")}
            <ChevronDown aria-hidden className="size-3" />
          </button>
        )}
        <ol>{children}</ol>
        <div ref={end} className="h-px" />
      </div>
    </div>
  );
}

/** One message: its text and its files, then Send, once its files show, and Dismiss. */
function Suggestion({
  hostId,
  link,
  suggestion,
  busy,
  onSend,
  onDismiss,
}: {
  hostId: string;
  link: string;
  suggestion: GuestSuggestion;
  busy: boolean;
  onSend: () => void;
  onDismiss: () => void;
}) {
  const { files, error, retry } = useGuestFiles(hostId, link, suggestion);
  const unseen = !!suggestion.files && !files;
  const send = unseen ? t("Send, once its files load") : t("Send");
  return (
    // Clipped, so nothing in a message is drawn over what's beside it.
    <li className="flex items-end gap-1 overflow-clip border-t border-border px-2.5 py-1.5">
      <div className="min-w-0 flex-1 py-0.5 pl-1.5">
        {suggestion.text && (
          // Each line reads in its own direction, so right-to-left text keeps its order.
          <p className="break-words whitespace-pre-wrap [unicode-bidi:plaintext]">
            {suggestion.text}
          </p>
        )}
        {suggestion.files && (
          <GuestFileCards names={suggestion.files.map((f) => f.name)} files={files} />
        )}
        {error && (
          <p role="alert" className="text-danger">
            {t("Couldn't load its files.")}{" "}
            <button type="button" className="underline underline-offset-4" onClick={retry}>
              {t("Try again")}
            </button>
          </p>
        )}
      </div>
      <button
        type="button"
        className={action}
        disabled={busy || unseen}
        aria-label={send}
        title={send}
        onClick={onSend}
      >
        <ArrowUp aria-hidden />
      </button>
      <button
        type="button"
        className={action}
        disabled={busy}
        aria-label={t("Dismiss")}
        title={t("Dismiss")}
        onClick={onDismiss}
      >
        <X aria-hidden />
      </button>
    </li>
  );
}

/** `suggestion`'s files, once read, or that they couldn't be, with a way to try again. */
function useGuestFiles(hostId: string, link: string, suggestion: GuestSuggestion) {
  const [files, setFiles] = useState<File[]>();
  const [error, setError] = useState(false);
  const [tries, setTries] = useState(0);
  const { id } = suggestion;
  useEffect(() => {
    if (!suggestion.files) return;
    let live = true;
    guestFiles(hostId, link, suggestion).then(
      (read) => live && setFiles(read),
      () => live && setError(true),
    );
    return () => {
      live = false;
    };
    // Its files never change once it waits, though each read of the links makes it anew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, link, id, tries]);
  const retry = () => {
    setError(false);
    setTries((n) => n + 1);
  };
  return { files, error, retry };
}
