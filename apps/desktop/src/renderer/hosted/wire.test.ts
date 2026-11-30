import { expect, test } from "vite-plus/test";

import {
  encodeFrame,
  FrameReader,
  httpRequest,
  jsonBody,
  Opcode,
  parseResponse,
  wholeAnswer,
} from "./wire";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (value: string) => new TextEncoder().encode(value);

test("a request names its host, closes after the answer, and sizes its JSON body", () => {
  const request = text(
    httpRequest("POST", "/api/auth/account", "h.relay", { DPoP: "p" }, { a: "é" }),
  );
  expect(request).toBe(
    'POST /api/auth/account HTTP/1.1\r\nHost: h.relay\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: 10\r\nDPoP: p\r\n\r\n{"a":"é"}',
  );
});

test("an answer parses once its head is whole, with what follows kept", () => {
  const answer = bytes('HTTP/1.1 202 Accepted\r\nContent-Length: 13\r\n\r\n{"request":1}');
  expect(parseResponse(answer.subarray(0, 20))).toBeUndefined();
  const parsed = parseResponse(answer)!;
  expect(parsed.status).toBe(202);
  expect(parsed.headers["content-length"]).toBe("13");
  expect(jsonBody(parsed)).toEqual({ request: 1 });
  expect(() => parseResponse(bytes("SSH-2.0\r\n\r\n"))).toThrow();
});

test("an answer counts only when whole: its Content-Length, or with none, a clean end", () => {
  const clean = { clean: true } as const;
  const cut = { clean: false, error: new Error("the relay closed the stream: 1006") } as const;
  const sized = bytes('HTTP/1.1 200 OK\r\nContent-Length: 13\r\n\r\n{"request":1}');
  expect(wholeAnswer(sized, cut).status).toBe(200);
  expect(() => wholeAnswer(sized.subarray(0, sized.length - 2), cut)).toThrow("1006");
  expect(() => wholeAnswer(sized.subarray(0, sized.length - 2), clean)).toThrow("half");
  const unsized = bytes('HTTP/1.1 200 OK\r\n\r\n{"request":1}');
  expect(jsonBody(wholeAnswer(unsized, clean))).toEqual({ request: 1 });
  expect(() => wholeAnswer(unsized, cut)).toThrow("1006");
  expect(() => wholeAnswer(bytes("HTTP/1.1 20"), cut)).toThrow("1006");
});

/** A frame as plxd sends it: unmasked. */
function serverFrame(opcode: number, payload: Uint8Array, fin = true): Uint8Array {
  const length = payload.length;
  const head =
    length < 126
      ? [length]
      : length < 0x10000
        ? [126, length >> 8, length & 0xff]
        : [
            127,
            0,
            0,
            0,
            0,
            (length >>> 24) & 0xff,
            (length >> 16) & 0xff,
            (length >> 8) & 0xff,
            length & 0xff,
          ];
  return new Uint8Array([(fin ? 0x80 : 0) | opcode, ...head, ...payload]);
}

test("the client's frames are masked, and unmask to what was sent", () => {
  const mask = new Uint8Array([1, 2, 3, 4]);
  for (const size of [5, 300, 70_000]) {
    const payload = new Uint8Array(size).map((_, i) => i % 251);
    const frame = encodeFrame(Opcode.Text, payload, mask);
    expect(frame[0]).toBe(0x81);
    expect(frame[1]! & 0x80).toBe(0x80);
    const at = size < 126 ? 2 : size < 0x10000 ? 4 : 10;
    expect(frame.subarray(at, at + 4)).toEqual(mask);
    const unmasked = frame.subarray(at + 4).map((byte, i) => byte ^ mask[i % 4]!);
    expect(unmasked).toEqual(payload);
  }
});

test("plxd's frames read in any pieces, with fragments joined and pings and closes passed on", () => {
  const reader = new FrameReader();
  const big = "x".repeat(70_000);
  const stream = new Uint8Array([
    ...serverFrame(Opcode.Text, bytes('{"id":1}')),
    ...serverFrame(Opcode.Text, bytes("hel"), false),
    ...serverFrame(Opcode.Ping, bytes("p")),
    ...serverFrame(Opcode.Continuation, bytes("lo")),
    ...serverFrame(Opcode.Text, bytes(big)),
    ...serverFrame(Opcode.Close, new Uint8Array([0x03, 0xe8, ...bytes("bye")])),
  ]);
  const messages = [];
  for (let at = 0; at < stream.length; at += 7)
    messages.push(...reader.push(stream.subarray(at, at + 7)));
  expect(messages).toEqual([
    { kind: "text", text: '{"id":1}' },
    { kind: "ping", payload: bytes("p") },
    { kind: "text", text: "hello" },
    { kind: "text", text: big },
    { kind: "close", code: 1000, reason: "bye" },
  ]);
});

test("a masked frame from plxd, or a continuation with no message, breaks the stream", () => {
  expect(() =>
    new FrameReader().push(encodeFrame(Opcode.Text, bytes("x"), new Uint8Array(4))),
  ).toThrow();
  expect(() => new FrameReader().push(serverFrame(Opcode.Continuation, bytes("x")))).toThrow();
});
