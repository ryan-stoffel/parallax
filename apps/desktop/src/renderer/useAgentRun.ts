import { useCallback, useLayoutEffect, useRef, useState } from "react";

import type { RpcError } from "../preload/bridge";
import type {
  AgentBackgroundTask,
  AgentDelivery,
  AgentSendParams,
  LoggedEvent,
  PromptImage,
  QueuedMessage,
  ThreadRun,
} from "../protocol/generated/protocol";
import type { Mentions } from "./threads";
import { watchThread } from "./threadWatches";
import { applyEvents, emptyTranscript, rebuild, type Transcript } from "./transcript";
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
  /** Whether older events are left to load, for a transcript that opened at its end (PLX-490). */
  older: boolean;
  /**
   * Loads the page of events before the oldest loaded, one page at a time. `ahead` of the reader,
   * a failure shows nothing, since they ask again once they get there.
   */
  loadOlder: (ahead?: boolean) => void;
  /** The calls whose output or subagent's work the pages in leave out (`useCallDetails`). */
  cut: ReadonlySet<string>;
  /** The oldest `seq` of the snapshot it opened with, or of the last fresh one. */
  openedAt?: number;
}

const noneCut: ReadonlySet<string> = new Set();

/**
 * A transcript's events loaded so far, oldest first, and the `seq` to load older ones before,
 * absent once the first is in.
 */
interface Pages {
  events: LoggedEvent[];
  before?: number;
  loading?: boolean;
  /** Whether that page is `ahead` of the reader, who isn't told if it fails. */
  ahead?: boolean;
  /** Whether the last page failed. No more load ahead until the reader asks for one. */
  failed?: boolean;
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
  const [older, setOlder] = useState(false);
  const [cut, setCut] = useState(noneCut);
  const [openedAt, setOpenedAt] = useState<number>();
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  const [held, setHeld] = useState(false);
  const [background, setBackground] = useState<AgentBackgroundTask[]>([]);
  const [watching, setWatching] = useState<string[]>([]);
  const [runs, setRuns] = useState<ThreadRun[]>([]);
  const [watchKey, failed] = useWatchKey(`${hostId}\n${runId}`, opening, hostId);

  // Loads the page before `p`'s oldest event into it, one at a time: `false` while another is
  // on its way, or once a fresh snapshot replaced `p` or the page failed.
  const loadPage = useCallback(
    async (p: Pages, ahead = false) => {
      // Someone who reaches the top while a page is on its way is told if it fails.
      if (!ahead) p.ahead = false;
      if (p.before === undefined || p.loading || (ahead && p.failed)) return false;
      p.loading = true;
      p.ahead = ahead;
      const before = p.before;
      // A rewritten turn may span pages of queue edits. A raw output at the same seq still
      // needs the rewrite, so acknowledge only a compacted row that covers this cursor (0052).
      const output =
        history === "small" ? p.events.find((e) => e.event.kind === "agent.output") : undefined;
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
      p.loading = false;
      p.failed = "error" in page;
      if (pages.current !== p) return false;
      if ("error" in page) {
        if (!p.ahead) setError(page.error.message);
        return false;
      }
      const { events, more, before: next, cut } = page.result;
      p.events = [...events, ...p.events];
      p.before = more ? (next ?? events[0]?.seq) : undefined;
      setOlder(p.before !== undefined);
      if (cut?.length) setCut((prev) => new Set([...prev, ...cut]));
      setTranscript((prev) => rebuild(prev, p.events, runId));
      return true;
    },
    [hostId, runId, history],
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
      while (!stopped && t.items.length === 0 && (await loadPage(p)))
        t = rebuild(t, p.events, runId);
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
          const p: Pages = {
            events: [...s.events],
            before: s.more ? s.events[0]?.seq : undefined,
          };
          pages.current = p;
          t = rebuild({ ...emptyTranscript, run: s.thread, seq: s.seq }, s.events, runId);
          events = [];
          reverted = false;
          setOlder(p.before !== undefined);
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
        const shown = events.length > 0 ? applyEvents(t, events, runId) : t;
        setTranscript(shown);
        if (p) void fill(p, shown);
        return;
      }
      if (events.length > 0) setTranscript((prev) => applyEvents(prev, events, runId));
      if (reverted && p) void fill(p, rebuild(emptyTranscript, p.events, runId));
    });
    return () => {
      stopped = true;
      stop();
    };
  }, [hostId, runId, watchKey, failed, loadPage]);

  const loadOlder = useCallback(
    (ahead?: boolean) => {
      if (pages.current) void loadPage(pages.current, ahead);
    },
    [loadPage],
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
    older,
    loadOlder,
    cut,
    openedAt,
  };
}
