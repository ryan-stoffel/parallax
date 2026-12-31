// @vitest-environment happy-dom
import { expect, test } from "vite-plus/test";

import type { GuestEntry } from "../../protocol/generated/protocol";
import { applyEvents, emptyTranscript } from "../transcript";
import { latestStatus, loggedEvents, sendDraft, type GuestRpc } from "./guestThread";

const THREAD = "01a0d349-6e00-7c9e-80e2-0426486a8cae";
const TURN = "01a0f1c2-3d4e-7f50-8a61-7b8c9d0e1f21";
const TIME = "2026-11-30T16:00:00Z";

const entries: GuestEntry[] = [
  { seq: 3, time: TIME, items: [{ kind: "status", status: "running" }] },
  { seq: 4, time: TIME, items: [{ kind: "turnStarted", text: "Explain the code" }] },
  { seq: 5, time: TIME, items: [{ kind: "text", messageId: "m1", text: "It reads a file." }] },
  {
    seq: 6,
    time: TIME,
    items: [
      { kind: "toolCall", callId: "c1", name: "Read", input: { path: "src/main.rs" } },
      { kind: "toolResult", callId: "c1", status: "ok", output: "fn main() {}" },
    ],
  },
  { seq: 7, time: TIME, items: [{ kind: "turnFinished", result: "Done." }] },
  { seq: 8, time: TIME, items: [{ kind: "turnStarted", turnId: TURN, text: "And the tests?" }] },
  { seq: 9, time: TIME, items: [{ kind: "status", status: "completed" }] },
];

test("a guest's entries read as the app's transcript: messages, replies, and tool calls", () => {
  const transcript = applyEvents(emptyTranscript, loggedEvents(entries, THREAD), THREAD);
  const rows = transcript.items.map((item) => ({
    kind: item.kind,
    text: "text" in item ? item.text : undefined,
  }));
  expect(rows).toEqual([
    { kind: "user", text: "Explain the code" },
    { kind: "assistant", text: "It reads a file." },
    { kind: "tool", text: undefined },
    // A turn's final answer shows as the app shows it.
    { kind: "assistant", text: "Done." },
    { kind: "user", text: "And the tests?" },
  ]);
  expect(transcript.items[2]).toMatchObject({ name: "Read", status: "ok", output: "fn main() {}" });
  expect(transcript.items[4]).toMatchObject({ turnId: TURN });
  expect(transcript.seq).toBe(8);
  expect(latestStatus(entries)).toBe("completed");
});

test("a first turn with no message shows nothing, and a revert takes its turns out", () => {
  const silent = loggedEvents([{ seq: 1, time: TIME, items: [{ kind: "turnStarted" }] }], THREAD);
  expect(silent).toEqual([]);
  const reverted: GuestEntry = {
    seq: 10,
    time: TIME,
    items: [{ kind: "reverted", turns: [TURN] }],
  };
  const transcript = applyEvents(
    emptyTranscript,
    loggedEvents([...entries, reverted], THREAD),
    THREAD,
  );
  expect(transcript.items.map((item) => item.kind)).toEqual([
    "user",
    "assistant",
    "tool",
    "assistant",
  ]);
});

test("a kind this version doesn't know is skipped", () => {
  const unknown = { seq: 2, time: TIME, items: [{ kind: "future" }] } as unknown as GuestEntry;
  expect(loggedEvents([unknown], THREAD)).toEqual([]);
  expect(latestStatus([unknown])).toBeUndefined();
});

test("files go to plxd as one draft, a piece at a time, an empty one too", async () => {
  const calls: { draft?: string; name: string; offset: number; bytes: number }[] = [];
  const rpc = {
    call: async (_method: string, params: { draft?: string; data: string } & object) => {
      const { data, threadId: _thread, ...rest } = params as never as Record<string, string>;
      calls.push({ ...(rest as never as (typeof calls)[number]), bytes: atob(data!).length });
      return { draft: "d1" };
    },
  } as unknown as Pick<GuestRpc, "call">;
  const shares: [number, number][] = [];
  const big = new File([new Uint8Array(256 * 1024 + 10)], "big.png");
  const draft = await sendDraft(rpc, THREAD, [big, new File([], "empty.txt")], (index, share) =>
    shares.push([index, share]),
  );
  expect(draft).toBe("d1");
  expect(calls).toEqual([
    { name: "big.png", offset: 0, bytes: 256 * 1024 },
    { draft: "d1", name: "big.png", offset: 256 * 1024, bytes: 10 },
    { draft: "d1", name: "empty.txt", offset: 0, bytes: 0 },
  ]);
  expect(shares.at(0)![1]).toBeLessThan(1);
  expect(shares.slice(1)).toEqual([
    [0, 1],
    [1, 1],
  ]);
  expect(await sendDraft(rpc, THREAD, [], () => {})).toBeUndefined();
});
