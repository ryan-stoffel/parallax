// What the hosted client writes inside its pinned TLS to plxd (0108): HTTP/1.1 requests, the `/ws`
// upgrade, and WebSocket frames (RFC 6455), since the browser's own fetch and WebSocket can't run
// inside a TLS session the page runs itself. Pure, so it's tested without a socket.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A host the relay lists for the account. Its name is for show: the pin comes from a link. */
export interface Listed {
  hostId: string;
  name: string;
  online: boolean;
}

/** A refusal, with its HTTP status, `by` the relay or the computer's plxd. */
export class Refused extends Error {
  constructor(
    readonly status: number,
    readonly by: "relay" | "computer",
  ) {
    super(`${by === "relay" ? "the relay" : "that computer"} answered ${status}`);
  }
}

/** What plxd answered to one request: its status and JSON body. */
export interface Answer {
  status: number;
  json: Record<string, unknown>;
}

/** The name plxd's `Host` header and proofs carry for a host reached through the relay. */
export const hostName = (hostId: string) => `${hostId}.relay`;
export const hostUrl = (hostId: string, path: string) => `https://${hostName(hostId)}${path}`;

/** An HTTP/1.1 request to `host`, which ends its connection after the answer. */
export function httpRequest(
  method: string,
  path: string,
  host: string,
  headers: Record<string, string>,
  body?: object,
): Uint8Array {
  const content = body === undefined ? "" : JSON.stringify(body);
  const lines = [`${method} ${path} HTTP/1.1`, `Host: ${host}`, "Connection: close"];
  if (body !== undefined)
    lines.push(
      "Content-Type: application/json",
      `Content-Length: ${encoder.encode(content).length}`,
    );
  for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
  return encoder.encode(`${lines.join("\r\n")}\r\n\r\n${content}`);
}

export interface HttpResponse {
  status: number;
  /** By lowercase name. */
  headers: Record<string, string>;
  /** What came after the head: the body, or a socket's first frames after a 101. */
  rest: Uint8Array;
}

/** The answer's head and what came after it, once `bytes` hold the whole head. */
export function parseResponse(bytes: Uint8Array): HttpResponse | undefined {
  const end = indexOf(bytes, [13, 10, 13, 10]);
  if (end < 0) return undefined;
  const [statusLine = "", ...lines] = decoder.decode(bytes.subarray(0, end)).split("\r\n");
  const status = /^HTTP\/1\.1 (\d{3})/.exec(statusLine)?.[1];
  if (!status) throw new Error("plxd's answer isn't HTTP");
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon > 0)
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return { status: Number(status), headers, rest: bytes.slice(end + 4) };
}

/**
 * The answer in `bytes`, all plxd sent before the connection `end`ed, as RelayTls's `ended` says.
 * It must be whole: as long as its `Content-Length`, or, with none, ended by plxd's `close_notify`,
 * since an abrupt end could have cut it anywhere. Throws otherwise.
 */
export function wholeAnswer(
  bytes: Uint8Array,
  end: { clean: true } | { clean: false; error: Error },
): HttpResponse {
  const response = parseResponse(bytes);
  const length = response?.headers["content-length"];
  const whole =
    response && (length === undefined ? end.clean : response.rest.length >= Number(length));
  if (!whole) throw end.clean ? new Error("plxd sent half an answer") : end.error;
  return response;
}

/** A whole answer's JSON body, by its `Content-Length`: `{}` when it has none or isn't JSON. */
export function jsonBody(response: HttpResponse): Record<string, unknown> {
  const length = Number(response.headers["content-length"] ?? response.rest.length);
  try {
    const parsed: unknown = JSON.parse(decoder.decode(response.rest.subarray(0, length)) || "{}");
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function indexOf(bytes: Uint8Array, needle: number[]): number {
  outer: for (let at = 0; at + needle.length <= bytes.length; at++) {
    for (let i = 0; i < needle.length; i++) if (bytes[at + i] !== needle[i]) continue outer;
    return at;
  }
  return -1;
}

export const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const joined = new Uint8Array(a.length + b.length);
  joined.set(a);
  joined.set(b, a.length);
  return joined;
};

/** WebSocket opcodes this client handles. */
export const Opcode = {
  Continuation: 0x0,
  Text: 0x1,
  Binary: 0x2,
  Close: 0x8,
  Ping: 0x9,
  Pong: 0xa,
} as const;
export type Opcode = (typeof Opcode)[keyof typeof Opcode];

/** One whole frame from the client, masked with `mask` as RFC 6455 requires. */
export function encodeFrame(opcode: Opcode, payload: Uint8Array, mask: Uint8Array): Uint8Array {
  const length = payload.length;
  const extended = length < 126 ? 0 : length < 0x10000 ? 2 : 8;
  const frame = new Uint8Array(2 + extended + 4 + length);
  frame[0] = 0x80 | opcode;
  const view = new DataView(frame.buffer);
  if (extended === 0) frame[1] = 0x80 | length;
  else if (extended === 2) {
    frame[1] = 0x80 | 126;
    view.setUint16(2, length);
  } else {
    frame[1] = 0x80 | 127;
    view.setBigUint64(2, BigInt(length));
  }
  const at = 2 + extended;
  frame.set(mask.subarray(0, 4), at);
  for (let i = 0; i < length; i++) frame[at + 4 + i] = payload[i]! ^ mask[i % 4]!;
  return frame;
}

/** A message plxd sent: text, a ping to answer, or its close with the code it gave. */
export type Incoming =
  | { kind: "text"; text: string }
  | { kind: "ping"; payload: Uint8Array }
  | { kind: "close"; code: number; reason: string };

/** The largest message taken, as plxd's own limit (`remote::websocket_config`). */
export const MAX_MESSAGE = 64 << 20;

/**
 * Reads plxd's frames, which come unmasked, from bytes in any pieces, joining a fragmented message.
 * Binary messages and pongs are dropped: plxd's JSON-RPC sends text alone.
 */
export class FrameReader {
  #buffer: Uint8Array = new Uint8Array();
  #fragments: Uint8Array[] = [];
  #fragmented = 0;
  #opcode?: Opcode;

  /** Takes `bytes` and returns every message they complete. Throws on a broken stream. */
  push(bytes: Uint8Array): Incoming[] {
    this.#buffer = this.#buffer.length ? concat(this.#buffer, bytes) : bytes;
    const out: Incoming[] = [];
    for (;;) {
      const frame = this.#next();
      if (!frame) return out;
      const { fin, opcode, payload } = frame;
      if (opcode === Opcode.Ping) out.push({ kind: "ping", payload });
      else if (opcode === Opcode.Close) {
        const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        const code = payload.length >= 2 ? view.getUint16(0) : 1005;
        out.push({ kind: "close", code, reason: decoder.decode(payload.subarray(2)) });
      } else if (
        opcode === Opcode.Text ||
        opcode === Opcode.Binary ||
        opcode === Opcode.Continuation
      ) {
        if (opcode !== Opcode.Continuation) this.#opcode = opcode;
        else if (this.#opcode === undefined) throw new Error("a continuation with no message");
        this.#fragmented += payload.length;
        if (this.#fragmented > MAX_MESSAGE) throw new Error("a message past the limit");
        this.#fragments.push(payload);
        if (!fin) continue;
        const whole = this.#fragments.reduce(concat);
        if (this.#opcode === Opcode.Text) out.push({ kind: "text", text: decoder.decode(whole) });
        this.#fragments = [];
        this.#fragmented = 0;
        this.#opcode = undefined;
      }
    }
  }

  #next(): { fin: boolean; opcode: Opcode; payload: Uint8Array } | undefined {
    const bytes = this.#buffer;
    if (bytes.length < 2) return undefined;
    if (bytes[1]! & 0x80) throw new Error("plxd masked a frame");
    let length = bytes[1]! & 0x7f;
    let at = 2;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (length === 126) {
      if (bytes.length < 4) return undefined;
      length = view.getUint16(2);
      at = 4;
    } else if (length === 127) {
      if (bytes.length < 10) return undefined;
      const long = view.getBigUint64(2);
      if (long > BigInt(MAX_MESSAGE)) throw new Error("a message past the limit");
      length = Number(long);
      at = 10;
    }
    if (bytes.length < at + length) return undefined;
    const payload = bytes.slice(at, at + length);
    this.#buffer = bytes.slice(at + length);
    return { fin: (bytes[0]! & 0x80) !== 0, opcode: (bytes[0]! & 0x0f) as Opcode, payload };
  }
}
