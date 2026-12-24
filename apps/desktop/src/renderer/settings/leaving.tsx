import { t } from "i18next";
import {
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";

import { ConfirmDialog } from "../ui/Dialog";

// Settings save as they change, and text as its field is left (0112). What leaves a page of them
// saves the text first, and asks before losing any that didn't save.

/** Goes on with `next`, unless text of the user's would be lost: then it asks first. */
export type Leave = (next: () => void) => void;

/** Settings' own ways out of a page, for the pages in it. */
export const Leaving = createContext<{
  leave: Leave;
  /** Sets what `leave` waits on: whether all the page's text is saved, once it's in. */
  watch: (saved: (() => Promise<boolean>) | undefined) => void;
}>({ leave: (next) => next(), watch: () => {} });

/**
 * `leave`, and the dialog it asks in, to draw. `waitsOn` gives what says whether all the text is
 * saved, once what's on its way is in, or undefined for a page with nothing to wait on, which is
 * left at once and as it is. `onKeep` goes back to the text.
 */
export function useLeaving(
  waitsOn: () => (() => Promise<boolean>) | undefined,
  onKeep: () => void,
): { leave: Leave; asking: ReactNode } {
  const dialog = useRef<HTMLDialogElement>(null);
  const next = useRef<() => void>(undefined);
  const leave: Leave = (then) => {
    const saved = waitsOn();
    if (!saved) return then();
    // A field saves as it's left. A button keeps the focus, as a tab the arrow keys just reached,
    // and so does a search box, whose results the next key goes on through.
    const at = document.activeElement;
    if (at instanceof HTMLElement && at.matches('input:not([type="search"]), textarea')) at.blur();
    void saved().then((all) => {
      if (all) return then();
      next.current = then;
      if (!dialog.current?.open) dialog.current?.showModal();
    });
  };
  return {
    leave,
    asking: (
      <ConfirmDialog
        ref={dialog}
        title={t("Discard unsaved changes?")}
        action={t("Discard changes")}
        cancel={t("Keep editing")}
        onConfirm={() => {
          const then = next.current;
          next.current = undefined;
          dialog.current?.close();
          then?.();
        }}
        onClose={() => {
          // The event comes a moment after it closes, when it may already be asking again.
          if (!next.current || dialog.current?.open) return;
          next.current = undefined;
          onKeep();
        }}
      >
        {t("What you typed isn’t saved, and will be lost.")}
      </ConfirmDialog>
    ),
  };
}

/**
 * Has Escape call `close` for a modal that may stay open. Its own `cancel` event can't hold it:
 * Chromium closes a dialog on the next Escape whatever the page says, unless there was a click or a
 * key between. So give the dialog `closedby="none"`, and this takes the key.
 */
export function useEscape(dialog: RefObject<HTMLDialogElement | null>, close: () => void) {
  const latest = useRef(close);
  useLayoutEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    // The dialogs already open as it opens are under it. Settings opens over any (App.tsx).
    let under = new Set<Element>();
    const others = () =>
      [...document.querySelectorAll("dialog[open]")].filter((d) => !d.contains(el));
    const look = () => {
      if (el.open) under = new Set(others());
    };
    look();
    const opened = new MutationObserver(look);
    opened.observe(el, { attributeFilter: ["open"] });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || !el.open) return;
      // A dialog over it, or a menu in it, closes first, by itself.
      if (others().some((d) => !under.has(d))) return;
      if (el.querySelector('[popover]:not([popover="manual"]):popover-open')) return;
      // It clears a search first, as it does without this.
      if (e.target instanceof HTMLInputElement && e.target.type === "search" && e.target.value)
        return;
      e.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      opened.disconnect();
      window.removeEventListener("keydown", onKey);
    };
  }, [dialog]);
}

/**
 * `commit` for a field with `text` typed in it, if any, to run as it's left. It runs by itself if the field goes
 * while `dirty`, as when a shortcut closes Settings around it, since React sends a field it removes
 * no blur. Text it already tried is left: the user has been told, and may have discarded it.
 */
export function useCommit(text: string | undefined, dirty: boolean, commit: () => void) {
  const tried = useRef<string>(undefined);
  const run = () => {
    tried.current = text;
    commit();
  };
  const latest = useRef({ text, dirty, run });
  useLayoutEffect(() => {
    latest.current = { text, dirty, run };
    // Saved or put back, so the same text typed again is new.
    if (text === undefined) tried.current = undefined;
  });
  useEffect(
    () => () => {
      const last = latest.current;
      if (last.dirty && last.text !== tried.current) last.run();
    },
    [],
  );
  return run;
}
