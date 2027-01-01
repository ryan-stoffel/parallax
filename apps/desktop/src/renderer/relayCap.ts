import { t } from "i18next";

import { msg } from "../i18n";
import type { RelayUsage } from "../protocol/generated/protocol";
import { NEAR_CAP } from "../protocol/relayCap";

/** What the phone and a browser say of their computers while Parallax Connect is paused, shown with `t`. */
export const PAUSED = msg(
  "Parallax Connect is paused. It comes back by itself. Your computers keep working, and the Parallax app still reaches them on the same network.",
);

export type RelayCapNotice = { reached: boolean; title: string; body: string };

/**
 * What to tell the user about computer `name`'s traffic through Parallax Relay today, for the
 * desktop app and the phone. Undefined below 80% of the cap, and from a relay too old to send
 * `usage`. `reached` matches the relay's own check: only past `limit` does it refuse. `clock` writes
 * a time in the user's format.
 */
export function relayCapNotice(
  name: string,
  usage: RelayUsage | undefined,
  clock: (at: number) => string,
): RelayCapNotice | undefined {
  if (!usage || usage.bytes < usage.limit * NEAR_CAP) return undefined;
  const resets = clock(usage.resetsAt);
  if (usage.bytes > usage.limit)
    return {
      reached: true,
      title: t("{{name}} reached its daily Parallax Connect limit", { name }),
      body: t(
        "Parallax Connect won't reach it until the limit resets at {{time}}. It still works over the LAN.",
        { time: resets },
      ),
    };
  const percent = Math.floor((usage.bytes / usage.limit) * 100);
  const gib = usage.limit / 1024 ** 3;
  return {
    reached: false,
    title: t("{{name}} is near its daily Parallax Connect limit", { name }),
    body: t(
      "It has used {{percent}}% of today's {{gib}} GiB. The limit resets at {{time}}. It still works over the LAN, which doesn't count.",
      { percent, gib, time: resets },
    ),
  };
}
