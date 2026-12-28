// What the pages of a thread's history leave out of its calls: long tool output and what the
// agent's own subagents did, which plxd sends whole once the user opens the row (PLX-1979).
import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { CallDetailsParams, LoggedEvent } from "../protocol/generated/protocol";
import { applyEvents, emptyTranscript, seqOf, type Subagent, type Transcript } from "./transcript";

/** One call read whole, or why it couldn't be. */
interface CallDetail {
  whole?: Transcript;
  error?: string;
}

export interface CallDetails {
  /** The calls something was left out of. */
  cut: ReadonlySet<string>;
  /** Those read since, by call. */
  read: ReadonlyMap<string, CallDetail>;
  /** Reads one, once. `key` is its row's, and `subagent` asks for all its subagent did. */
  load: (callId: string, key: string, subagent?: boolean) => void;
}

export const CallDetailsContext = createContext<CallDetails | undefined>(undefined);

const noneRead: CallDetails["read"] = new Map();

/** `cut`'s calls, and what `load` has read of them. A thread's fresh snapshot starts over. */
export function useCallDetails(
  hostId: string,
  runId: string,
  cut: ReadonlySet<string>,
): CallDetails {
  const [read, setRead] = useState(noneRead);
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (cut.size > 0) return;
    asked.current.clear();
    setRead(noneRead);
  }, [cut]);
  const readCall = useCallback(
    async (callId: string, key: string, subagent: boolean) => {
      if (asked.current.has(callId)) return;
      asked.current.add(callId);
      const put = (detail: CallDetail) => setRead((prev) => new Map(prev).set(callId, detail));
      const events: LoggedEvent[] = [];
      const params: CallDetailsParams = {
        threadId: runId,
        callId,
        after: seqOf(key) - 1,
        subagent,
      };
      for (let more = true; more;) {
        const page = await window.parallax.request(hostId, "orchestration/callDetails", params);
        if ("error" in page) {
          // Opening it again asks again.
          asked.current.delete(callId);
          return put({ error: page.error.message });
        }
        events.push(...page.result.events);
        more = page.result.next !== undefined;
        params.after = page.result.next ?? params.after;
      }
      put({ whole: applyEvents(emptyTranscript, events, runId) });
    },
    [hostId, runId],
  );
  // The same function whatever has been read, since rows ask in an effect that depends on it: one
  // that failed is asked for again only as its row opens again.
  const load = useCallback(
    (callId: string, key: string, subagent = false) => void readCall(callId, key, subagent),
    [readCall],
  );
  return useMemo(() => ({ cut, read, load }), [cut, read, load]);
}

/** A transcript's subagents, those read whole in place of what its pages hold of them. */
export function withDetails(
  { subagents, events = [] }: Transcript,
  { cut, read }: CallDetails,
  runId: string,
): Transcript["subagents"] {
  const whole: Record<string, Subagent> = {};
  for (const [callId, detail] of read) {
    const held = subagents?.[callId];
    if (!held || !detail.whole || !cut.has(callId)) continue;
    // One read while it was still going has done more since, up to its end.
    const { seq } = detail.whole;
    const now = detail.whole.subagents?.[callId]?.finished
      ? detail.whole
      : applyEvents(
          detail.whole,
          events.filter((e) => e.seq > seq),
          runId,
        );
    const sub = now.subagents?.[callId];
    if (sub) whole[callId] = { ...sub, finished: sub.finished ?? held.finished };
  }
  return Object.keys(whole).length > 0 ? { ...subagents, ...whole } : subagents;
}
