import { useCallback, useLayoutEffect, useRef, useState } from "react";

import type { RpcError } from "../preload/bridge";
import type {
  AgentBackgroundTask,
  AgentDelivery,
  AgentSendParams,
  LoggedEvent,
  PromptImage,
  QueuedMessage,
  ThreadPrompt,
  ThreadRun,
} from "../protocol/generated/protocol";
import type { Mentions } from "./threads";
import { watchThread } from "./threadWatches";
import { applyEvents, emptyTranscript, rebuild, type Gap, type Transcript } from "./transcript";
import { useWatchKey } from "./useWatchKey";
import { uuidv7 } from "./uuidv7";

interface AgentRunView {
  transcript: Transcript;
  /** Why the transcript couldn't load, for people. */
  error?: string;
  /** Messages this window sent, by turn id, since older logs hold only the id (PLX-92). */
  sent: ReadonlyMap<string, SentMessage>;
  queue: QueuedMessage[];
  /** Whether a Stop or a restart holds the queue until it is resumed (0060). */
  held: boolean;
  /** The agent's background tasks running now, such as a Monitor (PLX-777). */
  background: AgentBackgroundTask[];
  /** The URLs of the thread's pull requests plxd watches (PLX-777). */
  watching: string[];
  /** The runs with changed files for each turn's checkpoint card (0062), plus the queue. */
  runs: ThreadRun[];
  /**
   * Sends a message, its images, and the threads attached to it as the run's next turn, with a new
   * model, effort, or access for the run if given. Resolves to plxd's error, or why the run
   * couldn't take it, or undefined.
   */
  send: (
    text: string,
    options?: SendOptions,
    images?: PromptImage[],
    threads?: string[],
    delivery?: AgentDelivery,
    mentions?: Mentions,
  ) => Promise<RpcError | undefined>;
  /**
   * Stops the run's turn, keeping what waits, held until Resume (`run.interrupt`), or with
   * `drop`, dropping it (`agent/cancel`). Resolves to an error message, or undefined.
   */
  cancel: (drop?: boolean) => Promise<string | undefined>;
  /** What's left to load, oldest first: older events, and what a jump on the rail skipped. */
  gaps: readonly Gap[];
  /**
   * Loads the page of events before the oldest loaded, one page at a time. `ahead` of the reader,
   * a failure shows nothing, since they ask again once they get there.
   */
  loadOlder: (ahead?: boolean) => void;
  /** Loads into one of `gaps` in the same way: `up` from its end, or down as far as the next prompt. */
  loadGap: (gap: Gap, up: boolean, ahead?: boolean) => void;
  /**
   * Every message the user sent, loaded or not, as of the snapshot, for the prompt rail. Absent
   * until plxd answers, and empty when everything is loaded or an older plxd doesn't know.
   */
  prompts?: readonly ThreadPrompt[];
  /** Loads a prompt that isn't in, and its turn, ahead of anything else. */
  loadPrompt: (prompt: Pick<ThreadPrompt, "seq" | "end">) => Promise<void>;
  /** The calls whose output or subagent's work the pages in leave out (`useCallDetails`). */
  cut: ReadonlySet<string>;
  /** The oldest `seq` of the snapshot it opened with, or of the last fresh one. */
  openedAt?: number;
}

const noneCut: ReadonlySet<string> = new Set();
const noneGaps: readonly Gap[] = [];
const nonePrompts: readonly ThreadPrompt[] = [];

/** A transcript's events loaded so far, and the gaps in them, both oldest first. */
interface Pages {
  events: LoggedEvent[];
  gaps: Gap[];
  /** Those the transcript shows, while a page that isn't in it yet fills one. */
  shown: readonly Gap[];
  /** The calls their pages left something out of. */
  cut: Set<string>;
  /** What is loading, which stops after its page once another takes its place. */
  load?: object;
  /** The last page asked for, which resolves to why it failed. */
  page?: Promise<string | undefined>;
  /** Whether a page is in `events` that the transcript hasn't shown. */
  unshown?: boolean;
  /** Whether what is loading is `ahead` of the reader, who isn't told if it fails. */
  ahead?: boolean;
  /** Whether the last page failed. No more load ahead until the reader asks for one. */
  failed?: boolean;
}

/** Whether `p` can start a load that takes no other's place, `ahead` of the reader or not. */
function startLoad(p: Pages, ahead = false) {
  // Someone who reaches a gap while a page is on its way is told if it fails.
  if (!ahead) p.ahead = false;
  if (p.load || (ahead && p.failed)) return false;
  p.ahead = ahead;
  return true;
}

/** The gap `seq` is in, cut in two at `end` so its older part loads without waiting for the rest. */
function cutGap(p: Pages, seq: number, end = Infinity) {
  const gap = p.gaps.find((g) => g.after <= seq && seq < g.before);
  if (!gap || end >= gap.before || end <= gap.after) return gap;
  const older = { id: end, after: gap.after, before: end };
  p.gaps.splice(p.gaps.indexOf(gap), 1, older, { ...gap, after: end });
  return older;
}

/** Joins gaps with nothing between them, as when the page a gap was cut for didn't load. */
function joinGaps(p: Pages) {
  p.gaps = p.gaps.filter((gap, i) => {
    const next = p.gaps[i + 1];
    if (next?.after !== gap.before) return true;
    next.after = gap.after;
    return false;
  });
}

/**
 * A message this window sent: its text, images, attached threads' run ids, and what else it names,
 * at hand until the run's log has them.
 */
export interface SentMessage extends Mentions {
  text: string;
  images: PromptImage[];
  threads?: string[];
}

/**
 * A new model, effort, or access for a run, sent only to a plxd that advertises `sendModel`, and
 * a new account, perhaps another provider's, only to one that advertises `sendAccount`.
 */
type SendOptions = Pick<
  AgentSendParams,
  "model" | "effort" | "permission" | "contextWindow" | "fast" | "account"
>;

/** The queued runs of `runs`, as the queue lists them, first to be sent first. */
const queuedOf = (runs: ThreadRun[]): QueuedMessage[] =>
  runs
    .filter((r) => r.status === "queued")
    .map((r) => ({
      id: r.id,
      text: r.text ?? "",
      images: r.images ?? 0,
      threads: r.threads ?? [],
    }));

/**
 * One run's transcript, kept live through `orchestration/subscribeThread` (0059): a snapshot of
 * the run, its queue, and its newest events, then its events as they come. Older events load a
 * page at a time with `loadOlder`, and while the newest show nothing, on their own. It opens once
 * `opening`, the host connecting or connected, and stays open across disconnects: a reconnect resumes after the last event,
 * and a fresh snapshot rebuilds the transcript only when the gap is too long to replay
 * (`useWatchKey`). A run shown lately is still watched (`watchThread`), so it shows as it is now
 * before the first paint. Key the caller by host and run, so another run starts from an empty
 * transcript.
 */
export function useAgentRun(
  hostId: string,
  runId: string,
  opening: boolean,
  // Mobile keeps the original page size. Its FlatList may not ask again when a page adds no rows.
  history: "standard" | "small" = "standard",
): AgentRunView {
  const [transcript, setTranscript] = useState(emptyTranscript);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState<ReadonlyMap<string, SentMessage>>(new Map());
  const pages = useRef<Pages>(undefined);
  const [gaps, setGaps] = useState(noneGaps);
  const [cut, setCut] = useState(noneCut);
  const [openedAt, setOpenedAt] = useState<number>();
  const [prompts, setPrompts] = useState<readonly ThreadPrompt[]>();
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  const [held, setHeld] = useState(false);
  const [background, setBackground] = useState<AgentBackgroundTask[]>([]);
  const [watching, setWatching] = useState<string[]>([]);
  const [runs, setRuns] = useState<ThreadRun[]>([]);
  const [watchKey, failed] = useWatchKey(`${hostId}\n${runId}`, opening, hostId);

  // Reads the page at the end of `gap`. Resolves to why it failed, if it did.
  const readPage = useCallback(
    async (p: Pages, gap: Gap) => {
      const { after, before } = gap;
      // A rewritten turn may span pages of queue edits. A raw output at the same seq still
      // needs the rewrite, so acknowledge only a compacted row that covers this cursor (0052).
      const output =
        history === "small"
          ? p.events.find((e) => e.seq >= before && e.event.kind === "agent.output")
          : undefined;
      const known =
        output?.event.kind === "agent.output" &&
        output.event.compacted &&
        output.event.compacted.from < before;
      const page = await window.parallax.request(hostId, "orchestration/threadHistory", {
        threadId: runId,
        before,
        // Without what closed rows don't show. An older plxd sends it anyway.
        ...(history === "small" && { chat: true, outline: true }),
        ...(known && { knownCompacted: output.seq }),
      });
      p.failed = "error" in page;
      if ("error" in page) return page.error.message;
      const { events, more, before: next, cut } = page.result;
      // A page can reach back past the gap. A turn that ran on into it can be in twice, which
      // `rebuild` takes care of.
      const fresh = events.filter((e) => e.seq >= after);
      p.events = [...fresh, ...p.events].sort((a, b) => a.seq - b.seq);
      gap.before = (more && (next ?? events[0]?.seq)) || after;
      if (gap.before <= after) p.gaps = p.gaps.filter((g) => g !== gap);
      for (const call of cut ?? []) p.cut.add(call);
      p.unshown = true;
      return undefined;
    },
    [hostId, runId, history],
  );
  // Loads the page at the end of the gap `pick` finds, or every one back to `seq`, then shows them
  // at once. It takes the place of what was loading. Resolves to whether they're in: not once
  // something took its place, a page failed, or a fresh snapshot replaced `p`.
  const load = useCallback(
    async (p: Pages, pick: () => Gap | undefined, seq = Infinity) => {
      const mine = (p.load = {});
      const current = () => p.load === mine && pages.current === p;
      await p.page;
      const gap = current() ? pick() : undefined;
      let read = false;
      let failed: string | undefined;
      while (gap && (!read || gap.before > seq) && failed === undefined && current()) {
        p.page = readPage(p, gap);
        failed = await p.page;
        read ||= failed === undefined;
      }
      if (!read) joinGaps(p);
      if (!current()) return false;
      p.load = undefined;
      if (failed !== undefined && !p.ahead) setError(failed);
      if (p.unshown) {
        p.unshown = false;
        const gaps = (p.shown = p.gaps.map((g) => ({ ...g })));
        setGaps(gaps);
        setCut((prev) => (prev.size === p.cut.size ? prev : new Set(p.cut)));
        const { events } = p;
        setTranscript((prev) => rebuild(prev, events, runId, gaps));
      }
      return read && failed === undefined;
    },
    [readPage, runId],
  );
  // Loads the page at the end of `gap`, unless something else is loading.
  const loadPage = useCallback(
    async (p: Pages, gap: Gap | undefined, ahead?: boolean) =>
      startLoad(p, ahead) && !!gap && load(p, () => gap),
    [load],
  );

  // A layout effect, so a run still watched shows before the first paint, not after "Loading…".
  useLayoutEffect(() => {
    if (!watchKey) return;
    let stopped = false;

    // The queue as plxd has it. Messages sent from here keep plxd's text, edits included, so a
    // dropped one's Send again sends what the user last saw.
    function showQueue(messages: QueuedMessage[]) {
      setQueue(messages);
      setSent((prev) => {
        if (!messages.some((m) => prev.has(m.id) && prev.get(m.id)!.text !== m.text)) return prev;
        const next = new Map(prev);
        for (const m of messages) {
          const mine = next.get(m.id);
          if (mine) next.set(m.id, { ...mine, text: m.text });
        }
        return next;
      });
    }

    // Older pages, while the ones in show nothing, as when the newest holds only the run's last
    // updates.
    async function fill(p: Pages, t: Transcript) {
      while (!stopped && t.items.length === 0 && (await loadPage(p, p.gaps.at(-1))))
        t = rebuild(t, p.events, runId, p.gaps);
    }

    // The prompts whose pages aren't in, for the rail (PLX-1980). Asked for on its own, so the
    // newest page doesn't wait for it. An older plxd has only those loaded.
    async function readPrompts(p: Pages) {
      if (history !== "small") return;
      if (p.gaps.length === 0) return setPrompts(nonePrompts);
      const answer = await window.parallax.request(hostId, "orchestration/threadPrompts", {
        threadId: runId,
      });
      if (pages.current === p) setPrompts("error" in answer ? nonePrompts : answer.result.prompts);
    }

    // A snapshot and the events since, at once for a run still watched, else one at a time.
    const stop = watchThread(hostId, runId, (messages) => {
      if (stopped) return;
      let t: Transcript | undefined;
      let events: LoggedEvent[] = [];
      let reverted = false;
      let readRuns = false;
      for (const message of messages) {
        if (message.type === "error") {
          failed();
          return setError(message.error.message);
        }
        if (message.type === "snapshot") {
          const s = message.snapshot;
          // Its own copy, which live events go on the end of.
          const oldest = s.more && s.events[0]?.seq;
          const shown = oldest ? [{ id: 0, after: 0, before: oldest }] : noneGaps;
          const p: Pages = {
            events: [...s.events],
            gaps: shown.map((g) => ({ ...g })),
            shown,
            cut: new Set(),
          };
          pages.current = p;
          void readPrompts(p);
          t = rebuild({ ...emptyTranscript, run: s.thread, seq: s.seq }, s.events, runId);
          events = [];
          reverted = false;
          setGaps(shown);
          setCut(noneCut);
          setOpenedAt(s.events[0]?.seq ?? s.seq);
          showQueue(queuedOf(s.runs));
          setHeld(s.runs.some((r) => r.status === "queued" && r.queueHeld));
          setBackground(s.background ?? []);
          setWatching(s.watching ?? []);
          setRuns(s.runs);
          setError(undefined);
          continue;
        }
        const event = message.event.event;
        if (event.kind === "queue.updated" && event.runId === runId) {
          showQueue(event.messages);
          setHeld(!!event.held);
        }
        if (event.kind === "pr.watches" && event.runId === runId) setWatching(event.urls);
        if (event.kind === "agent.background" && event.runId === runId) setBackground(event.tasks);
        // A checkpoint captured or a revert changes the runs, and a run that started after the
        // snapshot isn't in them yet, so it reads them again.
        if (
          (event.kind === "thread.checkpoint" || event.kind === "thread.reverted") &&
          event.runId === runId
        )
          readRuns = true;
        pages.current?.events.push(message.event);
        events.push(message.event);
        if (event.kind === "thread.reverted" && event.runId === runId) {
          reverted = true;
          // The prompt it started with has no turn, and only a revert to the start undoes it.
          setPrompts((prev) =>
            prev?.filter(({ turnId }) =>
              turnId ? !event.turns.includes(turnId) : event.ordinal > 0,
            ),
          );
          // A message sent from here whose turn the revert undid would otherwise show as on its
          // way, under a working row that never ends (PLX-712).
          setSent((prev) => {
            if (!event.turns.some((id) => prev.has(id))) return prev;
            const next = new Map(prev);
            for (const id of event.turns) next.delete(id);
            return next;
          });
        }
      }
      if (readRuns)
        void window.parallax
          .request(hostId, "orchestration/threadRuns", { threadId: runId, chat: true })
          .then((answer) => {
            if (!stopped && !("error" in answer)) setRuns(answer.result.runs);
          });
      const p = pages.current;
      if (t) {
        const shown = events.length > 0 ? applyEvents(t, events, runId, p?.shown) : t;
        setTranscript(shown);
        if (p) void fill(p, shown);
        return;
      }
      const shown = p?.shown;
      if (events.length > 0) setTranscript((prev) => applyEvents(prev, events, runId, shown));
      if (reverted && p) void fill(p, rebuild(emptyTranscript, p.events, runId, p.gaps));
    });
    return () => {
      stopped = true;
      stop();
    };
  }, [hostId, runId, history, watchKey, failed, loadPage]);

  const loadOlder = useCallback(
    (ahead?: boolean) => {
      const p = pages.current;
      const oldest = p?.gaps.find((g) => g.after === 0);
      if (p) void loadPage(p, oldest, ahead);
    },
    [loadPage],
  );
  const loadGap = useCallback(
    ({ id, after }: Gap, up: boolean, ahead?: boolean) => {
      const p = pages.current;
      const gap = p?.gaps.find((g) => g.id === id);
      if (!p || !gap) return;
      if (up) return void loadPage(p, gap, ahead);
      const next = prompts?.find((prompt) => (prompt.end ?? Infinity) > after);
      if (startLoad(p, ahead)) void load(p, () => cutGap(p, after, next?.end), after);
    },
    [load, loadPage, prompts],
  );
  const loadPrompt = useCallback(
    async ({ seq, end }: Pick<ThreadPrompt, "seq" | "end">) => {
      const p = pages.current;
      if (!p) return;
      p.ahead = false;
      await load(p, () => cutGap(p, seq, end), seq);
    },
    [load],
  );

  const send = useCallback(
    async (
      text: string,
      options?: SendOptions,
      images: PromptImage[] = [],
      threads: string[] = [],
      delivery?: AgentDelivery,
      { computers = [], remoteThreads = [], models = [] }: Mentions = {},
    ) => {
      const turnId = uuidv7();
      setSent((prev) =>
        new Map(prev).set(turnId, { text, images, threads, computers, remoteThreads, models }),
      );
      const attached = {
        ...(images.length > 0 && { images }),
        ...(threads.length > 0 && { threads }),
      };
      // `message.dispatch` has no field for what `mentions` names, and `agent/send` does (0101,
      // 0110).
      const answer =
        computers.length > 0 || remoteThreads.length > 0 || models.length > 0
          ? await window.parallax.request(hostId, "agent/send", {
              runId,
              turnId,
              text,
              ...options,
              ...attached,
              ...(computers.length > 0 && { computers }),
              ...(remoteThreads.length > 0 && { remoteThreads }),
              ...(models.length > 0 && { models }),
              ...(delivery && { delivery }),
            })
          : await window.parallax.request(hostId, "orchestration/dispatch", {
              type: "message.dispatch",
              threadId: runId,
              messageId: turnId,
              text,
              ...options,
              ...attached,
              dispatchMode: { type: delivery === "steer" ? "steer_active" : "queue_after_active" },
            });
      if (!("error" in answer)) return undefined;
      setSent((prev) => {
        const next = new Map(prev);
        next.delete(turnId);
        return next;
      });
      return answer.error;
    },
    [hostId, runId],
  );

  const cancel = useCallback(
    async (drop = false) => {
      const answer = drop
        ? await window.parallax.request(hostId, "agent/cancel", { runId })
        : await window.parallax.request(hostId, "orchestration/dispatch", {
            type: "run.interrupt",
            threadId: runId,
            holdQueue: true,
          });
      return "error" in answer ? answer.error.message : undefined;
    },
    [hostId, runId],
  );

  return {
    transcript,
    error,
    sent,
    send,
    cancel,
    queue,
    held,
    background,
    watching,
    runs,
    gaps,
    loadOlder,
    loadGap,
    prompts,
    loadPrompt,
    cut,
    openedAt,
  };
}
