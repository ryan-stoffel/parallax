import { useCallback, useEffect, useState } from "react";

import type { SubscribeParams } from "../preload/bridge";
import type { InboxItem, Landing, Question } from "../protocol/generated/protocol";
import { useConnectedNow } from "./ConnectionStatus";
import { describeError } from "./errors";

/**
 * The question a Needs you or Decided item is about. Items carry no question id, so it's the
 * question of the item's run that its text quotes, as plxd quotes it (JSON). The latest, if the
 * run asked the same one twice.
 */
export function questionOf(item: InboxItem, questions: readonly Question[]): Question | undefined {
  if (item.kind !== "needsYou" && item.kind !== "decided") return undefined;
  return questions.findLast(
    (q) => q.run === item.run && item.text.includes(JSON.stringify(q.question)),
  );
}

/** The question `run` waits on the user to answer, with the unread item that asks it. */
export function askedBy(
  run: string,
  { items, questions }: Pick<InboxView, "items" | "questions">,
): { item: InboxItem; question: Question } | undefined {
  for (const item of items) {
    if (item.run !== run || item.seenAt || item.kind !== "needsYou") continue;
    const question = questionOf(item, questions);
    if (question && question.status !== "answered") return { item, question };
  }
  return undefined;
}

/**
 * Whether unread `item` still waits on the user, so opening its thread doesn't read it: a question
 * nobody has answered, or while the run has `asks` permission requests waiting. Anything else that
 * needed the user, such as a landing, is theirs to look at, and is read once they do.
 */
export const waitsOnAnswer = (item: InboxItem, questions: readonly Question[], asks: number) =>
  item.kind === "needsYou" &&
  (asks > 0 ||
    // In the words of plxd's `question.rs`, since its question may not have loaded yet.
    (/: asks "/.test(item.text) && questionOf(item, questions)?.status !== "answered"));

/** `items` with those plxd marked seen as they now stand. */
function marked(items: InboxItem[], seen: readonly InboxItem[]): InboxItem[] {
  const now = new Map(seen.map((i) => [i.id, i]));
  return items.map((i) => now.get(i.id) ?? i);
}

export interface InboxView {
  /** Every item, oldest first, read and unread. */
  items: InboxItem[];
  /** The orchestrator's questions, which Needs you and Decided items are about. */
  questions: Question[];
  /** Its threads that wait to land, or landed (0114). */
  landings: Landing[];
  /** Marks items seen with `inbox/seen`. */
  seen: (ids: string[]) => Promise<void>;
  /** The user's answer to `question`, which then marks `item` seen. Resolves to an error message. */
  answer: (item: InboxItem, question: Question, text: string) => Promise<string | undefined>;
  /**
   * Lands `run`, which waits for the user's go-ahead, or with `text` sends it back to change that,
   * and marks its items seen. Resolves to an error message.
   */
  land: (run: string, text?: string) => Promise<string | undefined>;
}

/**
 * An orchestrator's inbox (0043), kept live: `inbox/list`, then the orchestrator's events after its
 * `seq` for `inbox.added` and `inbox.seen`, starting over on `resync`. With `answerable` (the `questions`
 * capability), also `question/list`, read again when a Needs you or Decided item arrives, and with
 * `landable` (`landList`), `land/list`, read again at every item, as each step of a landing adds one. Loads
 * only while `enabled`: connected to a plxd with `inbox`. Key its caller by host and orchestrator.
 */
export function useInbox(
  hostId: string,
  orchestrator: string,
  enabled: boolean,
  answerable: boolean,
  landable = false,
): InboxView {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [landings, setLandings] = useState<Landing[]>([]);
  const connectedNow = useConnectedNow(hostId);

  useEffect(() => {
    if (!enabled || !connectedNow) return;
    let stopped = false;
    let unsubscribe = () => {};
    const loadQuestions = async () => {
      if (!answerable) return;
      const answer = await window.parallax.request(hostId, "question/list", { orchestrator });
      if (!stopped && "result" in answer) setQuestions(answer.result.questions);
    };
    const loadLandings = async () => {
      if (!landable) return;
      const answer = await window.parallax.request(hostId, "land/list", { orchestrator });
      if (!stopped && "result" in answer) setLandings(answer.result.landings);
    };
    async function load() {
      unsubscribe();
      const list = await window.parallax.request(hostId, "inbox/list", { orchestrator });
      // ponytail: a failed list shows no inbox; the chat under it still works.
      if (stopped || "error" in list) return;
      setItems(list.result.items);
      void loadQuestions();
      void loadLandings();
      // `shell` leaves out the runs' output, which only the transcript reads (PLX-453).
      const since: SubscribeParams = {
        after: list.result.seq,
        project: orchestrator,
        shell: true,
        logId: list.logId,
      };
      unsubscribe = window.parallax.subscribe(hostId, since, (message) => {
        if (stopped) return;
        if (message.type === "resync") return void load();
        if (message.type !== "event") return;
        const { event } = message.event;
        if (event.kind === "inbox.seen") return setItems((prev) => marked(prev, event.items));
        if (event.kind !== "inbox.added") return;
        const { item } = event;
        setItems((prev) => (prev.some((i) => i.id === item.id) ? prev : [...prev, item]));
        if (item.kind === "needsYou" || item.kind === "decided") void loadQuestions();
        void loadLandings();
      });
    }
    void load();
    return () => {
      stopped = true;
      unsubscribe();
    };
  }, [hostId, orchestrator, enabled, answerable, landable, connectedNow]);

  const seen = useCallback(
    async (ids: string[]) => {
      const answer = await window.parallax.request(hostId, "inbox/seen", {
        orchestrator,
        items: ids,
      });
      if ("error" in answer) return;
      setItems((prev) => marked(prev, answer.result.items));
    },
    [hostId, orchestrator],
  );

  const answer = useCallback(
    async (item: InboxItem, question: Question, text: string) => {
      const answer = await window.parallax.request(hostId, "question/answer", {
        question: question.id,
        text,
      });
      if ("error" in answer) return describeError(answer.error);
      const next = answer.result.question;
      setQuestions((prev) => prev.map((q) => (q.id === next.id ? next : q)));
      await seen([item.id]);
      return undefined;
    },
    [hostId, seen],
  );

  const land = useCallback(
    async (run: string, text?: string) => {
      const answer = await (text === undefined
        ? window.parallax.request(hostId, "land/approve", { runId: run })
        : window.parallax.request(hostId, "land/sendBack", { runId: run, text }));
      if ("error" in answer) return describeError(answer.error);
      const { landing } = answer.result;
      setLandings((prev) => prev.map((l) => (l.runId === run ? landing : l)));
      const about = items.filter((i) => i.run === run && i.kind === "needsYou" && !i.seenAt);
      if (about.length) await seen(about.map((i) => i.id));
      return undefined;
    },
    [hostId, items, seen],
  );

  return { items, questions, landings, seen, answer, land };
}
