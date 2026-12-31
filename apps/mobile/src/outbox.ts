// Messages waiting to reach plxd, as T3 Code's mobile outbox keeps them: every message goes
// through here, is kept until plxd takes it, and waits while the phone is offline, sent in order
// once it connects. Each carries the id plxd's dispatch is idempotent on (0052, 0059), so a send
// whose answer was lost goes again safely.

import type { RpcError } from "../../desktop/src/preload/bridge";
import type {
  AccountChoice,
  AgentEffort,
  AgentPermission,
  PromptImage,
} from "../../desktop/src/protocol/generated/protocol";
import type { Named } from "./mentions";

export interface Outgoing extends Named {
  /** The message's id, which is its `turnId` and its dispatch's `commandId`. */
  id: string;
  threadId: string;
  text: string;
  steer: boolean;
  /** Images the agent sees, sent with the message. */
  images?: PromptImage[];
  /** A new model, effort, or access for the thread, from this message on. */
  model?: string;
  effort?: AgentEffort;
  permission?: AgentPermission;
  /** Another provider for the thread, with `model` one of its own. */
  account?: AccountChoice;
}

/**
 * What sends `m` to plxd. `message.dispatch` has no field for the other computers, their threads,
 * and the models a message names, and `agent/send`, idempotent on `turnId`, does (0101, 0110).
 */
export function requestOf(m: Outgoing): [method: string, params: object] {
  const { computers, remoteThreads, models } = m;
  const said = {
    text: m.text,
    ...(m.images?.length && { images: m.images }),
    ...(m.threads?.length && { threads: m.threads }),
    ...(m.model !== undefined && { model: m.model }),
    ...(m.effort && { effort: m.effort }),
    ...(m.permission && { permission: m.permission }),
    ...(m.account && { account: m.account }),
  };
  if (computers?.length || remoteThreads?.length || models?.length)
    return [
      "agent/send",
      {
        runId: m.threadId,
        turnId: m.id,
        ...said,
        ...(computers?.length && { computers }),
        ...(remoteThreads?.length && { remoteThreads }),
        ...(models?.length && { models }),
        ...(m.steer && { delivery: "steer" }),
      },
    ];
  return [
    "orchestration/dispatch",
    {
      type: "message.dispatch",
      threadId: m.threadId,
      messageId: m.id,
      commandId: m.id,
      ...said,
      dispatchMode: { type: m.steer ? "steer_active" : "queue_after_active" },
    },
  ];
}

/** What one try did: plxd took it, the phone isn't connected, or plxd refused it. */
export type Sent = "sent" | "offline" | { error: RpcError };

export class Outbox {
  private draining = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    public messages: Outgoing[],
    private readonly send: (message: Outgoing) => Promise<Sent>,
    private readonly save: (messages: Outgoing[]) => void,
    /** Hears a message plxd refused, which leaves the outbox. */
    private readonly refused: (message: Outgoing, error: RpcError) => void,
  ) {}

  add(message: Outgoing): void {
    this.set([...this.messages, message]);
    void this.drain();
  }

  /** Sends what waits, oldest first, until the outbox is empty or the phone is offline. */
  async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (let next = this.messages[0]; next; next = this.messages[0]) {
        const sent = await this.send(next);
        if (sent === "offline") return;
        this.set(this.messages.filter((m) => m !== next));
        if (sent !== "sent") this.refused(next, sent.error);
      }
    } finally {
      this.draining = false;
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(messages: Outgoing[]): void {
    this.messages = messages;
    this.save(messages);
    for (const listener of this.listeners) listener();
  }
}
