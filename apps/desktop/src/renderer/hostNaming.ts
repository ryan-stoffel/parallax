import { useEffect, useRef } from "react";

import type { ThreadNaming } from "../protocol/generated/protocol";
import { newThreadDefaults, newThreadPrefs, type NewThreadPrefs } from "./prefs";

/** How long typing in Settings settles before a host gets the change. */
const SETTLE_MS = 500;

/** The naming model and instructions as plxd takes them (0058). */
export function threadNaming(prefs: NewThreadPrefs): ThreadNaming {
  const titleInstructions = prefs.namingInstructions.trim();
  return {
    backend: prefs.naming.provider,
    model: prefs.naming.id,
    effort: prefs.namingEffort,
    ...(titleInstructions && { titleInstructions }),
  };
}

const untouched = JSON.stringify(threadNaming(newThreadDefaults));

/**
 * Keeps a host's copy of the naming model equal to this app's, for the threads its orchestrators
 * start with no app involved (0058). An app that never changed the setting, such as a new browser,
 * leaves the copy a host already has. A refusal, as a device that only reads gets, is ignored: the
 * thread shows its first line.
 */
export function useHostNaming(hostId: string, enabled: boolean) {
  const naming = JSON.stringify(threadNaming(newThreadPrefs.use()));
  const first = useRef(naming);
  const changed = useRef(false);
  useEffect(() => {
    changed.current ||= naming !== first.current;
    if (!enabled) return;
    let stopped = false;
    const send = async () => {
      if (naming === untouched && !changed.current) {
        const kept = await window.parallax.request(hostId, "host/settings/get", {});
        if (stopped || "error" in kept || kept.result.naming) return;
      }
      await window.parallax.request(hostId, "host/settings/set", {
        naming: JSON.parse(naming) as ThreadNaming,
      });
    };
    const timer = setTimeout(() => void send(), changed.current ? SETTLE_MS : 0);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [hostId, enabled, naming]);
}
