// "Edit from here?" (0062): the pencil under a message of the user's, and a turn's in Changes, takes
// the chat back to before that message, which returns to the composer.
import { t } from "i18next";
import { useId, type Ref } from "react";

import { Button } from "./ui/controls";
import { Dialog } from "./ui/Dialog";

/** What else can go back with the chat: the files its agent changed, or an orchestrator's threads. */
export type AlsoRevert = { files: true } | { threads: number };

export function EditFromHere({
  ref,
  also,
  busy,
  error,
  onRevert,
}: {
  ref: Ref<HTMLDialogElement>;
  also?: AlsoRevert;
  busy: boolean;
  error?: string;
  /** Goes back, with what `also` names when `too`. */
  onRevert: (too: boolean) => void;
}) {
  const titleId = useId();
  const threads = also && "threads" in also ? also.threads : 0;
  return (
    <Dialog
      ref={ref}
      aria-labelledby={titleId}
      className="overflow-hidden backdrop:bg-black/20 backdrop:backdrop-blur-sm dark:backdrop:bg-black/55"
    >
      <form method="dialog">
        <div className="px-5 pt-5 pb-5.5">
          <h2 id={titleId} className="text-reading font-semibold">
            {t("Edit from here?")}
          </h2>
          <p className="mt-1.5 text-body leading-relaxed text-pretty text-muted-foreground">
            {t(
              "Rewind chat to before this message. Your prompt and attachments return to the composer.",
            )}{" "}
            {threads > 0
              ? t(
                  "“Stop threads too” also stops and archives the {{count}} threads it started since.",
                  { count: threads },
                )
              : also && t("“Revert files too” also undoes your own edits.")}
          </p>
          {error && (
            <p role="alert" className="mt-2 text-body text-danger">
              {error}
            </p>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-border bg-foreground/[0.025] px-5 py-3.5">
          <Button type="submit" value="cancel" variant="outline">
            {t("Cancel")}
          </Button>
          {also && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => onRevert(true)}
              className="text-danger!"
            >
              {threads > 0 ? t("Stop threads too") : t("Revert files too")}
            </Button>
          )}
          <Button
            autoFocus
            disabled={busy}
            onClick={() => onRevert(false)}
            className="bg-send font-medium text-send-foreground! enabled:hover:bg-send enabled:hover:opacity-90"
          >
            {busy
              ? t("Reverting…")
              : threads > 0
                ? t("Revert and keep threads")
                : also
                  ? t("Revert and keep changes")
                  : t("Revert chat")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
