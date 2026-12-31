import { Duplex } from "node:stream";

import type { LocalhostState } from "../preload/bridge";
import {
  ErrorCodes,
  PORT_WINDOW,
  type PortAckParams,
  type PortCloseParams,
  type PortDataParams,
} from "../protocol/generated/protocol";
import type { Connection } from "./connection";

// Connections to another computer's localhost ports (PLX-1993, 0117): TCP bytes as `port/*`
// messages on a connection of their own, so a page's traffic never waits in the queue that chat and
// approvals use, or holds it up. The window each way matches plxd's (daemon/src/ports.rs).

/** The most bytes in one `port/data`, so that streams take turns. */
const CHUNK = 32 * 1024;
/** How much is passed on before saying so: every message counts against the relay's budget. */
const ACK_EVERY = PORT_WINDOW / 4;
/** plxd opens no port below this one (daemon/src/ports.rs), so it isn't asked to. */
const LOWEST = 1024;
/** How long the connection stays up with nothing on it, for the next click in the page. */
const IDLE_MS = 60_000;
/** A port that doesn't open within this of another that didn't is told so this much later. */
const SLOW_MS = 1000;

/** Why a port didn't open. */
export class PortError extends Error {
  constructor(
    readonly state: Exclude<LocalhostState, "open">,
    message: string = state,
  ) {
    super(message);
  }
}

type Link = Pick<Connection, "request" | "notifyPort">;

/** One connection to a port on the other computer, as Node's streams and http see it. */
class PortStream extends Duplex {
  /** Whether plxd has the stream, so it hears when this side is done with it. */
  opened = false;
  /** Sent, and not yet acknowledged. */
  private unacked = 0;
  /** What waits for room in the window, and who to tell once it's sent. */
  private waiting?: { bytes: Buffer; sent: () => void };
  /** Received and not yet read by this side's reader. */
  private held = 0;
  /** Passed on, and not yet acknowledged. */
  private taken = 0;

  constructor(
    private readonly link: Link,
    private readonly stream: number,
    private readonly gone: () => void,
  ) {
    // Once the site is done, so is this side: http must not reuse a stream the site has ended.
    super({ readableHighWaterMark: ACK_EVERY, allowHalfOpen: false });
  }

  /** Only a TCP socket holds the process open, so there's nothing to do. */
  ref(): this {
    return this;
  }

  override _write(bytes: Buffer, _encoding: BufferEncoding, sent: () => void): void {
    this.waiting = { bytes, sent };
    this.send();
  }

  private send(): void {
    const { waiting, stream } = this;
    if (!waiting) return;
    while (waiting.bytes.length && this.unacked < PORT_WINDOW) {
      const next = waiting.bytes.subarray(0, Math.min(CHUNK, PORT_WINDOW - this.unacked));
      waiting.bytes = waiting.bytes.subarray(next.length);
      this.unacked += next.length;
      this.link.notifyPort("port/data", { stream, data: next.toString("base64") });
    }
    if (waiting.bytes.length) return;
    this.waiting = undefined;
    waiting.sent();
  }

  acked(bytes: number): void {
    this.unacked = Math.max(0, this.unacked - bytes);
    this.send();
  }

  received(bytes: Buffer): void {
    if (this.held + this.taken + bytes.length > PORT_WINDOW)
      return void this.destroy(new Error("plxd sent more than its window"));
    this.held += bytes.length;
    // `push` says whether the reader keeps up. If not, `_read` comes once it has caught up.
    if (this.push(bytes)) this._read();
  }

  override _read(): void {
    this.taken += this.held;
    this.held = 0;
    if (this.taken < ACK_EVERY) return;
    this.link.notifyPort("port/ack", { stream: this.stream, bytes: this.taken });
    this.taken = 0;
  }

  override _final(done: () => void): void {
    this.link.notifyPort("port/end", { stream: this.stream });
    done();
  }

  /** The site sent its last byte. */
  ended(): void {
    this.push(null);
    // A stream nothing reads from now, as between two requests, notices only when asked.
    this.read(0);
  }

  /** plxd closed it: both sides had ended, or `error` says what broke. */
  shut(error?: string): void {
    this.opened = false;
    if (error !== undefined) this.destroy(new Error(error));
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    if (this.opened) this.link.notifyPort("port/close", { stream: this.stream });
    this.opened = false;
    this.gone();
    done(error);
  }
}

/** Passes a `port/*` notification on to `stream`, and ends it for one that isn't as plxd sends it. */
function hear(stream: PortStream, method: string, params: object): void {
  const { data, bytes, error } = params as Partial<
    PortDataParams & PortAckParams & PortCloseParams
  >;
  if (method === "port/data" && typeof data === "string")
    stream.received(Buffer.from(data, "base64"));
  else if (method === "port/ack" && Number.isSafeInteger(bytes) && bytes! >= 0)
    stream.acked(bytes!);
  else if (method === "port/end") stream.ended();
  else if (method === "port/close") stream.shut(error);
  else stream.destroy(new Error(`plxd sent a ${method} that can't be read`));
}

const DAY_MS = 24 * 60 * 60_000;

/** The connections to one computer's localhost ports. */
export class LocalhostTunnel {
  /** When its sites may use Parallax Connect again, once they've used their share of the day there. */
  private limitedUntil = 0;
  /** When a port last didn't open. */
  private failedAt = 0;
  private current?: { open: (port: number) => Promise<PortStream>; retire: () => void };

  /** `host` is the computer's own connection, if it has one. */
  constructor(private readonly host: () => Connection | undefined) {}

  /**
   * Connects to `port` there, or throws a `PortError`. A page may ask again as soon as it hears of
   * one, and each ask counts against the relay's budget, so it hears of the next a while later.
   */
  async open(port: number): Promise<PortStream> {
    try {
      return await this.ask(port);
    } catch (error) {
      if (Date.now() - this.failedAt < SLOW_MS)
        await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
      this.failedAt = Date.now();
      throw error;
    }
  }

  private async ask(port: number): Promise<PortStream> {
    const host = this.host();
    if (host?.state.status !== "connected") throw new PortError("offline");
    if (!host.state.capabilities["localhostSites"]) throw new PortError("old");
    if (port < LOWEST) throw new PortError("refused");
    // Not asked again until then: a page that keeps trying would spend chat's share as well.
    if (Date.now() < this.limitedUntil) throw new PortError("limit");
    this.current ??= this.connect(host);
    return this.current.open(port);
  }

  /** The computer's own connection took another route: what opens next takes it too (0091). */
  moved(): void {
    this.limitedUntil = 0;
    this.current?.retire();
    this.current = undefined;
  }

  private connect(host: Connection) {
    const streams = new Map<number, PortStream>();
    let last = 0;
    let isUp = false;
    let retired = false;
    let over = false;
    let idle: NodeJS.Timeout | undefined;
    let settle!: (up: boolean) => void;
    const up = new Promise<boolean>((resolve) => (settle = resolve));

    const end = () => {
      if (over) return;
      over = true;
      clearTimeout(idle);
      host.disposed.removeEventListener("abort", end);
      if (this.current === self) this.current = undefined;
      settle(false);
      connection.dispose();
      for (const stream of streams.values()) stream.shut("the connection to the computer ended");
    };
    const rest = () => {
      clearTimeout(idle);
      if (!streams.size && !over) idle = setTimeout(end, retired ? 0 : IDLE_MS);
    };
    const connection = host.second({
      onState: ({ status }) => {
        if (status === "connected") {
          isUp = true;
          settle(true);
          // It never connects again, since its streams don't outlive it: the next page to ask starts
          // another. Later, as this can come from inside the connection.
        } else if (isUp || status === "failed") queueMicrotask(end);
      },
      onPort: (method, params) => {
        const { stream: id } = (params ?? {}) as { stream?: unknown };
        // One that names no stream leaves none of them to trust.
        if (typeof id !== "number") return queueMicrotask(end);
        const stream = streams.get(id);
        if (stream) hear(stream, method, params as object);
      },
    });
    const self = {
      retire: () => {
        retired = true;
        rest();
      },
      open: async (port: number) => {
        clearTimeout(idle);
        const id = ++last;
        const stream = new PortStream(connection, id, () => {
          streams.delete(id);
          rest();
        });
        // Whoever uses it hears of an error too. Before then, the answer below says.
        stream.on("error", () => {});
        // Listed first: plxd may send the site's first bytes before it answers.
        streams.set(id, stream);
        const answer = (await up) && (await connection.request("port/open", { stream: id, port }));
        if (answer && "result" in answer) {
          stream.opened = true;
          if (!stream.destroyed) return stream;
          // It broke before the answer, and plxd still has it.
          connection.notifyPort("port/close", { stream: id });
          throw new PortError("offline");
        }
        stream.destroy();
        const { code, data, message } = (answer || undefined)?.error ?? {};
        if (data?.kind === "localhostSitesOff") throw new PortError("off", message);
        if (data?.kind === "localhostSitesLimit") {
          this.limitedUntil = (Math.floor(Date.now() / DAY_MS) + 1) * DAY_MS;
          throw new PortError("limit", message);
        }
        if (data?.kind === "localhostSitesFull") throw new PortError("full", message);
        if (data?.kind === "readOnly") throw new PortError("readOnly", message);
        if (data?.kind === "portClosed") throw new PortError("closed", message);
        if (code === ErrorCodes.InvalidParams) throw new PortError("refused", message);
        throw new PortError("offline", message);
      },
    };
    // Removing the computer here, or signing out, ends its forwards too.
    host.disposed.addEventListener("abort", end);
    connection.start();
    return self;
  }
}
