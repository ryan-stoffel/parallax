// plxd's pinned TLS 1.3 inside a relay stream's WebSocket, for the hosted browser client (0108).
// The TLS is rustls in WebAssembly (crates/parallax-browser-tls), checking the host's certificate
// with plxd's own pin code, so the relay carries ciphertext only and can't stand in for the host.

import init, { TlsClient } from "#wasm";

/** The host a connection must reach: its relay id (its key's JWK thumbprint), or for a LAN pin
 * its certificate's SHA-256 in lowercase hex. */
export type RelayPin = { hostId: string } | { fingerprint: string };

export interface ConnectOptions {
  /** Plaintext to send first, such as the `/ws` upgrade. With a ticket from an earlier connect to
   * this pin in the page's life, its first 6 KiB go as 0-RTT early data, and again after the
   * handshake when the host refuses them. Without one it all goes once the host proved its key. */
  first?: Uint8Array;
}

/** What `loadRelayTls` takes: the module's bytes, or where to fetch them. */
export type ModuleSource = BufferSource | URL | string | Response | WebAssembly.Module;

let loading: Promise<unknown> | undefined;

/** Loads the WebAssembly once per page: from `source`, or else the `.wasm` beside the module's
 * JavaScript. `RelayTls.connect` calls it with no source when nothing loaded it first. A load that
 * failed, such as on a dropped network, is tried again on the next call. */
export function loadRelayTls(source?: ModuleSource): Promise<unknown> {
  loading ??= init(source === undefined ? undefined : { module_or_path: source }).catch(
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  );
  return loading;
}

/** The relay ended the stream, with its WebSocket close code and reason, such as 4400 when the
 * frames sent before plxd joined were lost and a new stream should be opened (0091). */
export class RelayClosedError extends Error {
  readonly code: number;
  readonly reason: string;

  constructor(code: number, reason: string) {
    super(`the relay closed the stream: ${code}${reason ? ` ${reason}` : ""}`);
    this.name = "RelayClosedError";
    this.code = code;
    this.reason = reason;
  }
}

/**
 * How a connection ended: with plxd's `close_notify` or this end's `close`, or abruptly, when the
 * relay closed the stream or the TLS broke after the handshake, which can cut plxd's answer short.
 */
export type RelayEnd = { clean: true } | { clean: false; error: Error };

/** A write waits while more than this many bytes wait in the WebSocket to go (PLX-1619). */
export const HIGH_WATER = 1024 * 1024;
/** A write goes to TLS in pieces of at most this, and each piece waits for the WebSocket. */
const PIECE = 64 * 1024;
/** How often a waiting write looks at `bufferedAmount`, which has no event of its own. */
const DRAIN_POLL_MS = 10;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One TLS connection to plxd over a WebSocket that carries the relay stream's bytes. */
export class RelayTls {
  readonly #socket: WebSocket;
  readonly #tls: TlsClient;
  readonly #chunks: Uint8Array[] = [];
  readonly #readers: ((chunk: Uint8Array | null) => void)[] = [];
  #end?: RelayEnd;
  #settle!: (end: RelayEnd) => void;
  /** How the connection ended, once it has. */
  readonly ended = new Promise<RelayEnd>((resolve) => (this.#settle = resolve));
  /** The last write, which the next one waits for, so writes go in order. */
  #writing: Promise<unknown> = Promise.resolve();

  private constructor(socket: WebSocket, tls: TlsClient) {
    this.#socket = socket;
    this.#tls = tls;
  }

  /** Runs the handshake over `socket`, open or opening, pinned to `pin`. Resolves once the host
   * proved it holds the pinned key, and rejects, having sent no plaintext, when it doesn't. */
  static async connect(
    socket: WebSocket,
    pin: RelayPin,
    options: ConnectOptions = {},
  ): Promise<RelayTls> {
    await loadRelayTls();
    socket.binaryType = "arraybuffer";
    if (socket.readyState === WebSocket.CONNECTING) {
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener("open", () => resolve(), { once: true });
        socket.addEventListener(
          "close",
          (event) => reject(new RelayClosedError(event.code, event.reason)),
          { once: true },
        );
      });
    }
    if (socket.readyState !== WebSocket.OPEN) throw new Error("the relay stream isn't open");
    const first = options.first ?? new Uint8Array();
    const tls =
      "hostId" in pin ? TlsClient.toHost(pin.hostId, first) : TlsClient.toFingerprint(pin.fingerprint, first);
    const connection = new RelayTls(socket, tls);
    return new Promise((resolve, reject) => {
      // Once the handshake resolved, these rejections do nothing, and `ended` tells the rest.
      const fail = (error: Error) => {
        connection.#finish({ clean: false, error });
        socket.close();
        reject(error);
      };
      socket.addEventListener("message", (event: MessageEvent) => {
        if (connection.#end) return;
        // The relay's own text frames. `ready` says plxd joined the stream, which the handshake
        // shows anyway, so it is dropped on purpose. No other is expected, and none reaches TLS.
        if (typeof event.data === "string") {
          if (event.data === "ready") return;
          fail(new Error(`the relay sent an unexpected text frame: ${event.data.slice(0, 64)}`));
          return;
        }
        try {
          tls.feed(new Uint8Array(event.data as ArrayBuffer));
        } catch (error) {
          // The alert, if any, goes before the close. It carries no plaintext.
          connection.#flush();
          fail(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        connection.#flush();
        const plaintext = tls.read();
        if (plaintext.length > 0) connection.#push(plaintext);
        const handshaking = tls.handshaking;
        if (!handshaking) resolve(connection);
        if (!tls.peerClosed) return;
        if (handshaking) return fail(new Error("plxd closed the connection during the TLS handshake"));
        // plxd's `close_notify`: everything it sent arrived.
        connection.#finish({ clean: true });
        socket.close();
      });
      socket.addEventListener("close", (event) => {
        const error = new RelayClosedError(event.code, event.reason);
        connection.#finish({ clean: false, error });
        reject(error);
      });
      connection.#flush();
    });
  }

  /** The ALPN protocol plxd picked: `plxd-early-ws`, or `http/1.1` from a plxd before PLX-1483. */
  get alpn(): string | undefined {
    return this.#end ? undefined : this.#tls.alpn;
  }

  /** Whether the handshake resumed with a ticket from an earlier connect to this pin. */
  get resumed(): boolean {
    return !this.#end && this.#tls.resumed;
  }

  /** Whether plxd took `first` as early data. */
  get earlyAccepted(): boolean {
    return !this.#end && this.#tls.earlyAccepted;
  }

  /**
   * Sends plaintext to plxd, after any earlier write. Each piece waits while more than
   * `HIGH_WATER` bytes wait in the WebSocket, so a large upload doesn't pile up in memory.
   * Resolves once it all went to the WebSocket, and rejects once the connection has ended.
   */
  write(data: Uint8Array): Promise<void> {
    const next = this.#writing.then(async () => {
      for (let at = 0; at === 0 || at < data.length; at += PIECE) {
        while (!this.#end && this.#socket.bufferedAmount > HIGH_WATER) await sleep(DRAIN_POLL_MS);
        if (this.#end) throw new Error("the connection is closed");
        this.#tls.write(data.subarray(at, at + PIECE));
        this.#flush();
      }
    });
    this.#writing = next.catch(() => {});
    return next;
  }

  /** The next plaintext from plxd, or null once the connection has ended. `ended` says how. */
  read(): Promise<Uint8Array | null> {
    const chunk = this.#chunks.shift();
    if (chunk) return Promise.resolve(chunk);
    if (this.#end) return Promise.resolve(null);
    return new Promise((resolve) => this.#readers.push(resolve));
  }

  /** Ends the connection with a `close_notify`, then closes the WebSocket. */
  close(): void {
    if (this.#end) return;
    this.#tls.close();
    this.#flush();
    this.#finish({ clean: true });
    this.#socket.close();
  }

  #flush(): void {
    if (this.#end) return;
    const out = this.#tls.take();
    if (out.length > 0 && this.#socket.readyState === WebSocket.OPEN) {
      // wasm-bindgen copies it out of the module's memory into its own ArrayBuffer.
      this.#socket.send(out as Uint8Array<ArrayBuffer>);
    }
  }

  #push(chunk: Uint8Array): void {
    const reader = this.#readers.shift();
    if (reader) reader(chunk);
    else this.#chunks.push(chunk);
  }

  /** Ends the connection the first time, as `end` says, and lets go of its TLS. */
  #finish(end: RelayEnd): void {
    if (this.#end) return;
    this.#end = end;
    for (const reader of this.#readers.splice(0)) reader(null);
    this.#tls.free();
    this.#settle(end);
  }
}
