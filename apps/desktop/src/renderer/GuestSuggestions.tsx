import { t } from "i18next";
import { ArrowUp, UserRound, X } from "lucide-react";
import { useState } from "react";

import type { GuestLink } from "../protocol/generated/protocol";
import { setGuestLinks } from "./guestLinks";
import { notify } from "./notifications";
import { Pill, pillCard, PillCount } from "./Pill";

const action =
  "grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground enabled:hover:bg-hover enabled:hover:text-foreground disabled:opacity-40 [&_svg]:size-3.5";

/**
 * The messages a thread's guest suggested (0108), over the composer like the queue: how
 * many wait, opening the list. Each waits in plxd until the owner sends it, as their own turn with
 * the thread's permissions, or dismisses it. So each is shown whole, to be read before it's sent.
 */
export function GuestSuggestions({ hostId, link }: { hostId: string; link: GuestLink }) {
  const [busy, setBusy] = useState(false);
  const suggestions = link.suggestions ?? [];

  async function answer(method: "guest/send" | "guest/dismiss", suggestion: string) {
    setBusy(true);
    const done = await window.parallax.request(hostId, method, { link: link.id, suggestion });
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
  return (
    <Pill
      name={t("Messages your guest suggested")}
      icon={<UserRound />}
      label={t("From your guest")}
      title={t("Messages your guest suggested")}
      detail={<PillCount>{suggestions.length}</PillCount>}
      panel={
        <ol className={`${pillCard} divide-y divide-border`}>
          {suggestions.map((s) => (
            <li key={s.id} className="flex items-start gap-1 px-2.5 py-1.5">
              <span className="min-w-0 flex-1 py-0.5 pl-1.5 break-words whitespace-pre-wrap">
                {s.text}
              </span>
              <button
                type="button"
                className={action}
                disabled={busy}
                aria-label={t("Send")}
                title={t("Send")}
                onClick={() => void answer("guest/send", s.id)}
              >
                <ArrowUp aria-hidden />
              </button>
              <button
                type="button"
                className={action}
                disabled={busy}
                aria-label={t("Dismiss")}
                title={t("Dismiss")}
                onClick={() => void answer("guest/dismiss", s.id)}
              >
                <X aria-hidden />
              </button>
            </li>
          ))}
        </ol>
      }
    />
  );
}
