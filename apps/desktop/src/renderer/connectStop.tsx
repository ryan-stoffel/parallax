import { t } from "i18next";
import { Check, Copy } from "lucide-react";
import { useRef, useState } from "react";

import type { ConnectionError, ConnectionState } from "../preload/bridge";
import { IconButton } from "./ui";

// A failed try's id in a computer's card (PLX-1996): quiet, for support, with the app's copy button.
// The sentence above it is the error's own (`main/stopText.ts`).

export type Stop = NonNullable<ConnectionError["attempt"]>;

/** What Copy puts on the clipboard, as `plxd dial` writes it: `<id> stopped at <stage>: <reason>`. */
export const stopCopy = (stop: Stop) => `${stop.id} stopped at ${stop.stage}: ${stop.reason}`;

/**
 * The last failed try of a computer that isn't connected, kept while the app tries again, so its
 * line stays where it is between tries. Nothing once it connects, or fails with no try to name.
 */
export function useLastStop(state: ConnectionState | undefined): Stop | undefined {
  const last = useRef<Stop | undefined>(undefined);
  if (state?.status === "failed") last.current = state.error.attempt;
  else if (state?.status !== "connecting") last.current = undefined;
  return last.current;
}

/** A failed try's id, small and muted, with a button that copies it and where it stopped. */
export function StopId({ stop }: { stop: Stop }) {
  const [copied, setCopied] = useState(false);
  return (
    // One line of one height, whatever the id: it changes with every try.
    <p className="flex h-6 shrink-0 items-center gap-0.5 text-meta whitespace-nowrap text-muted-foreground">
      <span>
        {t("ID")} <code className="font-mono">{stop.id}</code>
      </span>
      <IconButton
        size="sm"
        label={copied ? t("Copied") : t("Copy connection ID")}
        onClick={() => {
          void navigator.clipboard.writeText(stopCopy(stop));
          setCopied(true);
          setTimeout(() => setCopied(false), 1_500);
        }}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      </IconButton>
    </p>
  );
}
