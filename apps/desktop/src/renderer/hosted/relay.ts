// The hosted client's way to a computer (0108): a one-time ticket from Parallax Relay with `fetch`,
// a stream opened with it, plxd's TLS pinned to the host id inside that stream (RelayTls), and
// plxd's HTTP and `/ws` written inside the TLS. The relay sees ciphertext and the host id only.

import { RelayTls, type RelayEnd } from "../../../../../packages/relay-tls/src/relay-tls";
import type { HostedBuild } from "./builds";
import { accept, proof, randomBytes } from "./crypto";
import {
  concat,
  encodeFrame,
  FrameReader,
  hostName,
  hostUrl,
  httpRequest,
  jsonBody,
  wholeAnswer,
  Opcode,
  parseResponse,
  Refused,
  type Answer,
  type Listed,
} from "./wire";

/** The account's hosts, as the relay lists them. */
export async function listHosts(build: HostedBuild, token: string): Promise<Listed[]> {
  const answer = await fetch(`${build.relay}/v1/hosts`, {
    headers: { Authorization: `Bearer ${token}` },
    credentials: "omit",
  });
  if (!answer.ok) throw new Refused(answer.status, "relay");
  const body = (await answer.json()) as { hosts?: Listed[]; removed?: string[] };
  const removed = body.removed ?? [];
  return (body.hosts ?? []).filter((host) => !removed.includes(host.hostId));
}

/**
 * A new stream to `hostId`, through a ticket the account's `token` gets, with `first` sent once the
 * host proved its key, or as 0-RTT early data when a ticket from earlier allows it.
 */
async function connect(build: HostedBuild, token: string, hostId: string, first: Uint8Array) {
  const answer = await fetch(`${build.relay}/v1/hosts/${hostId}/tickets`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    credentials: "omit",
  });
  const { ticket } = (await answer.json().catch(() => ({}))) as { ticket?: string };
  if (!answer.ok || !ticket) throw new Refused(answer.status, "relay");
  return openStream(build, hostId, ticket, first);
}

/** The stream relay `ticket` opens to `hostId`, as `connect` opens it. A guest's ticket opens one too. */
export function openStream(build: HostedBuild, hostId: string, ticket: string, first: Uint8Array) {
  const relay = build.relay.replace(/^http/, "ws");
  const socket = new WebSocket(
    `${relay}/v1/hosts/${hostId}/connect?ticket=${encodeURIComponent(ticket)}`,
  );
  return RelayTls.connect(socket, { hostId }, { first });
}

/**
 * One `POST` to plxd's `path` on its own stream, with `headers` and a JSON `body`. plxd ends the
 * connection after the answer, and one cut short is an error.
 */
export async function post(
  build: HostedBuild,
  token: string,
  hostId: string,
  path: string,
  headers: Record<string, string>,
  body: object,
): Promise<Answer> {
  const tls = await connect(
    build,
    token,
    hostId,
    httpRequest("POST", path, hostName(hostId), headers, body),
  );
  return answerOf(tls);
}

/** plxd's answer to the one request on `tls`, read to the connection's end. */
export async function answerOf(tls: RelayTls): Promise<Answer> {
  let bytes: Uint8Array = new Uint8Array();
  for (let chunk = await tls.read(); chunk; chunk = await tls.read()) bytes = concat(bytes, chunk);
  const response = wholeAnswer(bytes, await tls.ended);
  return { status: response.status, json: jsonBody(response) };
}

/**
 * Opens plxd's `/ws` on a new stream with session `session` and a proof from `key` on the upgrade
 * itself (0091), as a socket `WebHost` drives. Rejects with `Refused` 401 when plxd doesn't take
 * the session, and with the relay's status when it refuses the ticket.
 */
export async function openSocket(
  build: HostedBuild,
  token: string,
  hostId: string,
  session: string,
  key: CryptoKeyPair,
): Promise<WebSocket> {
  const { nonce, upgrade } = await wsUpgrade(hostId, key, session);
  return socketOver(await connect(build, token, hostId, upgrade), nonce);
}

/**
 * plxd's `/ws` upgrade for `hostId` with a proof from `key`, bound to `session` when given, or the
 * proof alone, as a guest's (0108), and the nonce its 101 must answer.
 */
export async function wsUpgrade(hostId: string, key: CryptoKeyPair, session?: string) {
  const nonce = btoa(String.fromCharCode(...randomBytes(16)));
  const upgrade = httpRequest("GET", "/ws", hostName(hostId), {
    Upgrade: "websocket",
    Connection: "Upgrade",
    "Sec-WebSocket-Key": nonce,
    "Sec-WebSocket-Version": "13",
    ...(session !== undefined && { Authorization: `DPoP ${session}` }),
    DPoP: await proof(key, "GET", hostUrl(hostId, "/ws"), session),
  });
  return { nonce, upgrade };
}

/** The socket on `tls` once plxd answers its upgrade for `nonce` with a 101, else `Refused`. */
export async function socketOver(tls: RelayTls, nonce: string): Promise<WebSocket> {
  let bytes: Uint8Array = new Uint8Array();
  for (;;) {
    const chunk = await tls.read();
    if (!chunk) throw new Error("that computer closed the connection");
    bytes = concat(bytes, chunk);
    const response = parseResponse(bytes);
    if (!response) continue;
    if (
      response.status === 101 &&
      response.headers["sec-websocket-accept"] === (await accept(nonce))
    )
      return new TlsSocket(tls, response.rest) as unknown as WebSocket;
    tls.close();
    throw new Refused(response.status, "computer");
  }
}

/** How a socket ended, as `WebHost` hears it: clean only after plxd's `close_notify` (RelayTls). */
export interface SocketClose {
  code: number;
  reason: string;
  wasClean: boolean;
}

/**
 * The part of a browser WebSocket `WebHost` uses, over plxd's WebSocket inside the pinned TLS.
 * It's open when made: `onopen` runs once the caller set its handlers.
 */
class TlsSocket {
  readyState: number = WebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: SocketClose) => void) | null = null;
  readonly #tls: RelayTls;
  readonly #reader = new FrameReader();

  constructor(tls: RelayTls, first: Uint8Array) {
    this.#tls = tls;
    setTimeout(() => {
      this.onopen?.();
      void this.#read(first);
    });
  }

  send(text: string): void {
    this.#write(Opcode.Text, new TextEncoder().encode(text));
  }

  close(): void {
    if (this.readyState !== WebSocket.OPEN) return;
    this.readyState = WebSocket.CLOSING;
    // A 1000 close, then the TLS's `close_notify` once it went.
    const frame = encodeFrame(Opcode.Close, new Uint8Array([0x03, 0xe8]), randomBytes(4));
    void this.#tls
      .write(frame)
      .catch(() => {})
      .finally(() => this.#tls.close());
  }

  #write(opcode: Opcode, payload: Uint8Array): void {
    if (this.readyState !== WebSocket.OPEN) return;
    void this.#tls.write(encodeFrame(opcode, payload, randomBytes(4))).catch(() => {});
  }

  async #read(first: Uint8Array): Promise<void> {
    try {
      for (let chunk: Uint8Array | null = first; chunk; chunk = await this.#tls.read()) {
        for (const message of this.#reader.push(chunk)) {
          if (message.kind === "text") this.onmessage?.({ data: message.text });
          else if (message.kind === "ping") this.#write(Opcode.Pong, message.payload);
          else {
            this.close();
            return this.#closed({ code: message.code, reason: message.reason, wasClean: true });
          }
        }
      }
    } catch (error) {
      this.#tls.close();
      return this.#closed({ code: 1002, reason: (error as Error).message, wasClean: false });
    }
    this.#closed(closeOf(await this.#tls.ended));
  }

  #closed(event: SocketClose): void {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.onclose?.(event);
  }
}

/** A close event for how the TLS ended: plxd's `close_notify`, or abruptly with its reason. */
export const closeOf = (end: RelayEnd): SocketClose =>
  end.clean
    ? { code: 1000, reason: "", wasClean: true }
    : { code: 1006, reason: end.error.message, wasClean: false };
