import { useEffect, useRef } from "react";

import type { ThreadsView } from "./threads";

/** An orchestrator an agent made (0114), as the sidebar and the app hear of it. */
export interface Made {
  orchestrator: string;
  name: string;
  /** The thread it goes on from, whose agent took its area over. */
  from?: string;
}

const event = "parallax:orchestrator-made";

/** Calls `heard` for each orchestrator an agent makes on the open host. */
export function useMade(heard: (made: Made) => void) {
  const latest = useRef(heard);
  useEffect(() => {
    latest.current = heard;
  });
  useEffect(() => {
    const listen = (e: Event) => latest.current((e as CustomEvent<Made>).detail);
    window.addEventListener(event, listen);
    return () => window.removeEventListener(event, listen);
  }, []);
}

/** The ones made in this window, which opens them itself. */
const madeHere = new Set<string>();
export const makingHere = (id: string) => madeHere.add(id);

// One from longer ago was made while the app was away, and is only in the list.
const recent = 60_000;

/**
 * Says when an agent makes an orchestrator out of threads on the host `view` lists: once it has any,
 * as one made empty is somebody's new one, on this computer or another.
 */
export function useOrchestratorsMade(hostId: string, { state }: ThreadsView, loaded: boolean) {
  const said = useRef<{ hostId: string; ids: Set<string> }>(undefined);
  useEffect(() => {
    if (!loaded) return;
    const { orchestrators, threads } = state;
    if (said.current?.hostId !== hostId)
      said.current = { hostId, ids: new Set(orchestrators.map((o) => o.id)) };
    const { ids } = said.current;
    for (const { id, name, run, createdAt } of orchestrators) {
      if (ids.has(id)) continue;
      if (madeHere.has(id) || Date.now() - Date.parse(createdAt) > recent) {
        ids.add(id);
        continue;
      }
      if (!run || !threads.some((t) => t.parent === run)) continue;
      ids.add(id);
      const from = threads.find((t) => t.id === run)?.forkedFrom?.run;
      const detail: Made = { orchestrator: id, name, ...(from && { from }) };
      window.dispatchEvent(new CustomEvent(event, { detail }));
    }
  }, [hostId, state, loaded]);
}
