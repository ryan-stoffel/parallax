// A guest's thread (0108): plxd's guest entries, made into the log events the app's transcript
// reads (transcript.ts), and JSON-RPC over the guest's socket. plxd builds each entry for the guest
// from scratch, so nothing here filters: it only reshapes.

import type {
  AgentOutputItem,
  AgentStatus,
  GuestEntry,
  LoggedEvent,
  ParallaxNotifications,
  ParallaxRequests,
} from "../../protocol/generated/protocol";
import { dataUrlOf } from "../images";

/**
 * `entries` as thread `threadId`'s log events, one per entry. A status entry is the thread
 * header's (`latestStatus`), so it makes none, and kinds this version doesn't know are skipped.
 */
export function loggedEvents(entries: readonly GuestEntry[], threadId: string): LoggedEvent[] {
  return entries.flatMap(({ seq, time, items }): LoggedEvent[] => {
    const reverted = items.find((item) => item.kind === "reverted");
    if (reverted)
      // The guest's copy has no ordinal, so the transcript finds the first undone turn by its id.
      return [
        {
          seq,
          time,
          event: { kind: "thread.reverted", runId: threadId, ordinal: -1, turns: reverted.turns },
        },
      ];
    const output = items.flatMap((item): AgentOutputItem[] => {
      switch (item.kind) {
        case "turnStarted":
          // The thread's first turn has no id, and the transcript shows only a turn with one.
          if (item.text === undefined) return [];
          return [{ kind: "turnStarted", turnId: item.turnId ?? `first:${seq}`, text: item.text }];
        case "textDelta":
        case "text":
        case "toolCall":
        case "toolResult":
        case "turnFinished":
          return [item];
        default:
          return [];
      }
    });
    return output.length
      ? [{ seq, time, event: { kind: "agent.output", runId: threadId, items: output } }]
      : [];
  });
}

/** The last status among `entries`, if any says one. */
export function latestStatus(entries: readonly GuestEntry[]): AgentStatus | undefined {
  for (const { items } of entries.toReversed())
    for (const item of items.toReversed()) if (item.kind === "status") return item.status;
  return undefined;
}

/** The methods a guest's connection may call (plxd's `allows_guest`). */
type GuestMethod =
  | "guest/subscribe"
  | "guest/history"
  | "guest/attach"
  | "guest/suggest"
  | "guest/suggestions"
  | "events/unsubscribe";

/** plxd's refusal of a call: its message, and its `kind` when it's a Parallax error. */
export class GuestRpcError extends Error {
  constructor(
    message: string,
    readonly kind?: string,
  ) {
    super(message);
  }
}

/** JSON-RPC 2.0 over a guest's socket, which plxd started itself, so no `initialize` goes first. */
export class GuestRpc {
  #next = 1;
  readonly #pending = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (error: Error) => void }
  >();
  readonly #socket: WebSocket;

  /** Takes over `socket`: `entry` hears each `guest/event`, and `closed` the socket's end. */
  constructor(
    socket: WebSocket,
    entry: (params: ParallaxNotifications["guest/event"]) => void,
    closed: () => void,
  ) {
    this.#socket = socket;
    socket.onmessage = (event: MessageEvent) => {
      let message: {
        id?: number;
        method?: string;
        params?: unknown;
        result?: unknown;
        error?: { message?: string; data?: { kind?: string } };
      };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.method === "guest/event")
        return entry(message.params as ParallaxNotifications["guest/event"]);
      const waiting = message.id === undefined ? undefined : this.#pending.get(message.id);
      if (!waiting) return;
      this.#pending.delete(message.id!);
      if (message.error)
        waiting.reject(
          new GuestRpcError(message.error.message ?? "refused", message.error.data?.kind),
        );
      else waiting.resolve(message.result);
    };
    socket.onclose = () => {
      for (const waiting of this.#pending.values()) waiting.reject(new GuestRpcError("closed"));
      this.#pending.clear();
      closed();
    };
  }

  call<M extends GuestMethod>(
    method: M,
    params: ParallaxRequests[M]["params"],
  ): Promise<ParallaxRequests[M]["result"]> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.#socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  close(): void {
    this.#socket.close();
  }
}

/** The most bytes of a file in one message, as plxd's `PIECE_BYTES` (server/remote/guest.rs). */
const PIECE_BYTES = 256 * 1024;

/**
 * Sends `files` to plxd as one draft, a piece at a time, and resolves to it for `guest/suggest`.
 * `onSent` hears the share of file `index` sent after each piece.
 */
export async function sendDraft(
  rpc: Pick<GuestRpc, "call">,
  threadId: string,
  files: readonly File[],
  onSent: (index: number, share: number) => void,
): Promise<string | undefined> {
  let draft: string | undefined;
  for (const [index, file] of files.entries()) {
    let offset = 0;
    do {
      const piece = file.slice(offset, offset + PIECE_BYTES);
      const url = await dataUrlOf(piece);
      const answer = await rpc.call("guest/attach", {
        threadId,
        ...(draft && { draft }),
        name: file.name,
        offset,
        data: url.slice(url.indexOf(",") + 1),
      });
      draft = answer.draft;
      offset += piece.size;
      onSent(index, file.size ? offset / file.size : 1);
    } while (offset < file.size);
  }
  return draft;
}
