import { expect, test } from "vite-plus/test";

import { conversation, newsOf, startedBy } from "./conversation";
import type { Item } from "./transcript";

const a = "0190a000-0000-7000-8000-00000000000a";
const b = "0190a000-0000-7000-8000-00000000000b";
const c = "0190a000-0000-7000-8000-00000000000c";

const user = (key: string, more: Partial<Extract<Item, { kind: "user" }>> = {}): Item => ({
  kind: "user",
  key,
  text: "Ship it",
  ...more,
});
const said = (key: string, text = key, partial?: boolean): Item => ({
  kind: "assistant",
  key,
  text,
  ...(partial && { partial }),
});
const thought = (key: string): Item => ({ kind: "reasoning", key, text: key });
const call = (
  key: string,
  name: string,
  more: Partial<Extract<Item, { kind: "tool" }>> = {},
): Item => ({
  kind: "tool",
  key,
  callId: key,
  name,
  status: "ok",
  ...more,
});
const launch = (key: string, run: string, title: string) =>
  call(key, "mcp__plxd__thread_launch", { output: JSON.stringify({ runId: run, title }) });
const shape = (rows: { kind: string; key: string }[]) => rows.map((r) => `${r.kind} ${r.key}`);

test("a finished turn is its prompt, the threads it started, and its last message", () => {
  const { rows, steps } = conversation(
    [
      user("ask"),
      thought("t1"),
      said("I'll look first"),
      call("read", "Read"),
      launch("l1", a, "Fix login"),
      launch("l2", b, "Fix logout"),
      said("answer"),
      { kind: "end", key: "end", outcome: { status: "completed" } } as Item,
    ],
    false,
  );
  expect(shape(rows)).toEqual(["user ask", "threads l1:threads", "assistant answer"]);
  expect(rows[1]).toMatchObject({
    threads: [
      { run: a, title: "Fix login" },
      { run: b, title: "Fix logout" },
    ],
  });
  // The answer offers the rest: a thought, a message on the way, and three calls.
  expect(steps.get("answer")).toEqual({ turn: "turn:ask", count: 5, open: false });
});

test("an opened turn shows its steps in order, and the others stay folded", () => {
  const turns = [
    user("one"),
    call("read", "Read"),
    said("first"),
    user("two"),
    call("grep", "Grep"),
    said("second"),
  ];
  const { rows, steps } = conversation(turns, false, [new Set(["two", "grep", "second"])]);
  expect(shape(rows)).toEqual([
    "user one",
    "assistant first",
    "user two",
    "work work:grep",
    "assistant second",
  ]);
  expect(steps.get("first")?.open).toBe(false);
  expect(steps.get("second")?.open).toBe(true);
});

test("an opened turn is found by any of the rows it had, as an older page changes its first", () => {
  const loaded = [call("result", "Grep"), said("answer")];
  const { turns } = conversation(loaded, false);
  expect(turns).toEqual(
    new Map([["turn:result", { rows: new Set(["result", "answer"]), steps: new Set(["result"]) }]]),
  );
  const opened = [turns.get("turn:result")!.rows];
  expect(conversation(loaded, false, opened).steps.get("answer")?.open).toBe(true);
  // With its call loaded, the result is part of the call's row.
  const { rows, steps } = conversation(
    [user("before"), said("done"), user("ask"), call("grep", "Grep"), said("answer")],
    false,
    opened,
  );
  expect(steps.get("answer")).toEqual({ turn: "turn:ask", count: 1, open: true });
  expect(shape(rows)).toEqual([
    "user before",
    "assistant done",
    "user ask",
    "work work:grep",
    "assistant answer",
  ]);
});

test("a going turn shows its newest message and ends with what it's doing", () => {
  const doing = (rows: Item[]) => conversation(rows, true).rows.at(-1);
  const at = "2026-12-23T10:00:00Z";
  const ask = user("ask", { at });
  const reading = call("read", "Read", { status: undefined, input: { file_path: "docs/PLAN.md" } });
  const { rows, steps } = conversation([ask, said("old"), said("new"), reading], true);
  expect(shape(rows)).toEqual(["user ask", "assistant new", "doing doing"]);
  expect(rows.at(-1)).toMatchObject({
    doing: { label: "Reading", detail: "docs/PLAN.md" },
    since: at,
    steps: { count: 2 },
  });
  // Its answer isn't final yet, so the line offers the steps.
  expect(steps.size).toBe(0);
  expect(doing([ask, call("read", "Read")])).toMatchObject({ doing: { label: "Thinking" } });
  expect(doing([ask, said("so far", "so far", true)])).toMatchObject({
    doing: { label: "Writing" },
  });
  // Waiting on the user, it isn't doing anything, and the request is over the composer.
  const request = { kind: "approval", key: "ask-first", request: {} } as Item;
  expect(shape(conversation([ask, request], true).rows)).toEqual(["user ask", "doing doing"]);
  expect(doing([ask, request])).not.toHaveProperty("doing");
  // So it does with a call beside the request still going, and while it waits for a secret.
  expect(doing([ask, request, call("ls", "Bash", { status: undefined })])).not.toHaveProperty(
    "doing",
  );
  const secret = { kind: "secret", key: "token", request: {} } as Item;
  expect(doing([ask, secret])).not.toHaveProperty("doing");
  const compacting = { kind: "compaction", key: "compact", done: false } as Item;
  expect(doing([ask, compacting])).toMatchObject({ doing: { label: "Compacting context" } });
});

test("what the user allowed, denied, or answered is a step of its turn", () => {
  const answered = (key: string, more: object) =>
    ({ kind: "approval", key, request: {}, resolved: { by: "user", ...more } }) as Item;
  const rows = [
    user("ask"),
    answered("deny", { decision: "denied" }),
    answered("which", { decision: "allowed", answers: ["v2"] }),
    said("answer"),
  ];
  const folded = conversation(rows, false);
  expect(shape(folded.rows)).toEqual(["user ask", "assistant answer"]);
  expect(folded.steps.get("answer")).toMatchObject({ count: 2 });
  expect(shape(conversation(rows, false, [new Set(["ask"])]).rows)).toEqual([
    "user ask",
    "approval deny",
    "approval which",
    "assistant answer",
  ]);
});

test("a turn that failed or stopped says so, and keeps its steps within reach", () => {
  const { rows } = conversation(
    [
      user("ask"),
      call("read", "Read"),
      { kind: "end", key: "end", outcome: { status: "cancelled" } } as Item,
    ],
    false,
  );
  expect(shape(rows)).toEqual(["user ask", "end end", "steps end:steps"]);
  // An answer the stop cut off has no line of its own to offer them on.
  const cut = conversation(
    [
      user("ask"),
      call("read", "Read"),
      said("half", "half", true),
      { kind: "end", key: "end", outcome: { status: "cancelled" } } as Item,
    ],
    false,
  );
  expect(shape(cut.rows)).toEqual(["user ask", "assistant half", "end end", "steps end:steps"]);
  expect(cut.steps.size).toBe(0);
});

test("a wake-up reads as its threads' news, in the words plxd sends", () => {
  const message = [
    "Parallax, not the user: these threads ended, started, asked, or proposed memory.",
    "",
    `- Run ${a} (Fix login (again) (see #12)): completed, saying: Done (2): failed twice before.`,
    `- Run ${b} (Fix logout) on devbox: failed (the agent's process died).`,
    `- Delegated task ${c} (Review it) reached a terminal state: completed. Use task_status`,
    `- Run ${b} (Fix logout) asked question 1: "Which one?"`,
  ].join("\n");
  expect(newsOf(message)).toEqual([
    { run: a, what: "finished" },
    { run: c, what: "finished" },
    { run: b, what: "asked" },
  ]);
  const wake = user("wake", { text: message, wake: true, turnId: "t2" });
  const woken = conversation([wake, said("Merged.")], false);
  expect(shape(woken.rows)).toEqual(["news wake", "assistant Merged."]);
  // All plxd said, such as why one failed, is a step away.
  expect(woken.steps.get("Merged.")).toMatchObject({ count: 1 });
  expect(shape(conversation([wake, said("Merged.")], false, [new Set(["wake"])]).rows)).toEqual([
    "user wake",
    "assistant Merged.",
  ]);
  // One that only carries memory proposals names no thread, so it stays the message it was.
  const memory = user("wake", { text: "Parallax, not the user: a proposal", wake: true });
  expect(shape(conversation([memory], false).rows)).toEqual(["user wake"]);
});

test.each([
  ["(Fix PLX-12 (daemon) failed login shows blank): completed. It has committed", "finished"],
  ["(Search (palette) stopped working): completed, saying: ok", "finished"],
  ["(Look into (ci): completed runs vanish): failed: no runner", "failed"],
  ["(Fix it) on devbox:2222: completed. Read it with thread_read", "finished"],
  ["(Fix it) on devbox reached a terminal state: failed: boom. Use task_status", "failed"],
  ["(Fix it): failed (rateLimit): try later. It has", "failed"],
  ["(Fix it): interrupted when plxd stopped; thread_send resumes it. It has", "stopped"],
  ["(Fix it): started.", "started"],
])("a wake-up's %s is news that it %s", (said, what) => {
  expect(newsOf(`- Run ${a} ${said}`)).toEqual([{ run: a, what }]);
});

test("threads are read from each tool that starts them, and none from a failed or cut answer", () => {
  expect(
    startedBy(
      call("d", "mcp__plxd__delegate_task", {
        input: { title: "Review" },
        output: JSON.stringify({ taskId: c, childThreadId: a }),
      }),
    ),
  ).toEqual([{ run: a, title: "Review" }]);
  expect(
    startedBy(
      call("m", "mcp__plxd__create_threads", {
        output: JSON.stringify({ threads: [{ threadId: a, title: "One" }, { error: "no" }] }),
      }),
    ),
  ).toEqual([{ run: a, title: "One" }]);
  expect(startedBy(call("x", "mcp__plxd__thread_launch", { output: '{"runId": "0190' }))).toEqual(
    [],
  );
  expect(
    startedBy(call("x", "mcp__plxd__thread_launch", { status: "error", output: "{}" })),
  ).toEqual([]);
  expect(startedBy(call("x", "Bash", { output: JSON.stringify({ runId: a }) }))).toEqual([]);
});
