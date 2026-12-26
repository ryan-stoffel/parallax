// Which thread a tapped notification opens, and when. No platform code, for the test; push.ts
// hears the taps, and App.tsx opens the threads.

/** How long a tapped notification's thread may wait for its computer before it's dropped, so a
 *  computer that comes back later doesn't pull the user away from what they've opened since. */
export const OPEN_WAIT = 30_000;

/** What a tapped notification is about. */
export interface Tapped {
  /** The tap's own id: expo-notifications gives one tap more than once. */
  id: string;
  runId: string;
  /** The computer's id on this phone, in the app's own notifications. */
  hostId?: string;
  /** The computer's relay id, in a push. Use it only to match a computer the phone has. */
  pushHost?: string;
}

/** A computer as the fleet has it (`Computer` in fleet.tsx), as far as opening a thread goes. */
interface Known {
  machine: { id: string; account?: { hostId: string } };
  view: { state: { threads: { id: string }[] } };
  gate?: unknown;
}

/** The thread in a notification's `data`: the app's own has `runId`, and a push `run`. */
export function tappedIn(id: string, data: unknown): Tapped | undefined {
  const { hostId, runId, run } = (data ?? {}) as Record<string, unknown>;
  const host = typeof hostId === "string" ? hostId : undefined;
  if (typeof runId === "string" && runId) return { id, runId, hostId: host };
  return typeof run === "string" && run ? { id, runId: run, pushHost: host } : undefined;
}

/**
 * The computer to open `tapped` on now, or none while it has to wait: the one that lists the
 * thread, or else the account's computer the push names, before it connects. One that needs setting
 * up or approval (`gate`) isn't connecting, so it waits.
 */
function computerFor({ hostId, runId, pushHost }: Tapped, computers: Known[]): string | undefined {
  if (hostId) return hostId;
  const owner =
    computers.find((m) => m.view.state.threads.some((t) => t.id === runId)) ??
    computers.find((m) => pushHost && m.machine.account?.hostId === pushHost && !m.gate);
  return owner?.machine.id;
}

/**
 * Holds the last tap until its thread can open, and opens it once. Call `check` whenever the
 * computers change or `ready`, whether navigation can open a screen, turns true.
 */
export function holdTap(ready: () => boolean, open: (hostId: string, runId: string) => void) {
  let last: string | undefined;
  let waiting: { tapped: Tapped; until: number } | undefined;
  const check = (computers: Known[]) => {
    if (!waiting) return;
    if (Date.now() > waiting.until) return void (waiting = undefined);
    const { tapped } = waiting;
    const hostId = computerFor(tapped, computers);
    if (!hostId || !ready()) return;
    waiting = undefined;
    open(hostId, tapped.runId);
  };
  return {
    check,
    tap(tapped: Tapped, computers: Known[]) {
      if (tapped.id === last) return;
      last = tapped.id;
      waiting = { tapped, until: Date.now() + OPEN_WAIT };
      check(computers);
    },
  };
}
