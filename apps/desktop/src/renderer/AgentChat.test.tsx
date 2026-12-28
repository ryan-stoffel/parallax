// @vitest-environment happy-dom
import type { TiptapEditorHTMLElement } from "@tiptap/react";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, onTestFinished, test, vi } from "vite-plus/test";

import samples from "../../../../crates/parallax-protocol/samples/v1/agents.json";
import type {
  ConnectionState,
  SubscriptionMessage,
  ParallaxBridge,
  RpcError,
  WatchMessage,
  WatchParams,
} from "../preload/bridge";
import type {
  AgentOutputItem,
  AgentRun,
  AgentToolStatus,
  LoggedEvent,
  ThreadHistoryResult,
  ThreadRun,
} from "../protocol/generated/protocol";
import { AgentChat, RowView, TranscriptView } from "./AgentChat";
import { Composer } from "./Composer";
import { threadDrafts } from "./drafts";
import { ForkContext } from "./Fork";
import "./markdownTest";
import { Notifications } from "./notifications";
import { chatDefaults, setBehaviorPrefs, setChatPrefs, type BehaviorPrefs } from "./prefs";
import { ThreadLinksContext } from "./threadContext";
import { emptyThreads, type ThreadsState } from "./threads";
import type { Item } from "./transcript";
import { fakeWatch } from "./fakeWatch";
import { useAgentRun } from "./useAgentRun";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// A web link asks main for its site's icon, which these tests have none of.
window.parallax = { siteIcon: async () => undefined } as Partial<ParallaxBridge> as ParallaxBridge;
// The real split, watched, to see which messages take it.
vi.mock("./markdownBlocks", async (actual) => {
  const real = await actual<typeof import("./markdownBlocks")>();
  return { ...real, markdownBlocks: vi.fn(real.markdownBlocks) };
});
// happy-dom has no popovers. Menus are in the DOM either way.
HTMLElement.prototype.hidePopover = () => {};
HTMLElement.prototype.showPopover = () => {};
// The notifications, outside the body, which a test's unmount clears.
const notices = document.documentElement.appendChild(document.createElement("div"));
createRoot(notices).render(<Notifications />);
// happy-dom lays nothing out. Give the transcript a tall viewport and each row a
// small height, so the virtualized list renders every row.
// The list reads the transcript's height from clientHeight and each row's from offsetHeight.
Object.defineProperties(HTMLElement.prototype, {
  clientHeight: {
    get(this: HTMLElement) {
      return this.getAttribute("role") === "log" ? 10_000 : 0;
    },
  },
  offsetHeight: {
    get(this: HTMLElement) {
      return this.getAttribute("role") === "log" ? 10_000 : 20;
    },
  },
});

const runId = "01a0d360-1a2b-7c3d-8e4f-5a6b7c8d9e01";
const logged = (samples as { method?: string; params?: unknown }[])
  .filter((m) => m.method === "events/event")
  .map((m) => m.params as LoggedEvent);

let unmount = () => {};
afterEach(() => {
  // Notifications outlive a render, so close this test's.
  for (const close of notices.querySelectorAll<HTMLButtonElement>('button[aria-label="Close"]'))
    act(() => close.click());
  act(() => unmount());
  // Each test's sends count from 0, so none reaches the support ask's bridge call.
  localStorage.removeItem("parallax.promptsBeforeSupportAsk");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function render(node: ReactNode) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(node));
  unmount = () => {
    root.unmount();
    document.body.innerHTML = "";
    // What's left in the box would come back as a draft in the next render of the run.
    for (const key of Object.keys(threadDrafts.get())) threadDrafts.remove(key);
    unmount = () => {};
  };
  return root;
}

// The composer's editor, which Tiptap keeps on its element for tests.
const composer = () =>
  document.querySelector<TiptapEditorHTMLElement>('[role="textbox"][aria-label="Message"]')!;
const type = (text: string) => act(() => void composer().editor!.commands.setContent(text));

const row = (item: Item, open = false) =>
  render(<RowView row={item} live={false} open={open} onToggle={() => {}} />);
const said = () =>
  document.querySelector("summary :is(.sr-only, [data-slot=trace-description])")?.textContent;

test("an assistant message renders Markdown, but never raw HTML or images", async () => {
  row({
    kind: "assistant",
    key: "a",
    text: "Run **this**:\n\n```sh\ncargo test\n```\n\nSee [docs](https://example.com). <img src=x onerror=alert(1)> ![a diagram](file:///etc/passwd)",
  });
  expect(document.querySelector("strong")?.textContent).toBe("this");
  expect(document.querySelector("pre code")?.textContent).toBe("cargo test\n");
  expect(document.querySelector('button[aria-label="Copy code"]')).not.toBeNull();
  const link = document.querySelector("a")!;
  expect(link.getAttribute("href")).toBe("https://example.com");
  expect(link.target).toBe("_blank");
  // Raw HTML is its text, and a Markdown image is a link with its alt text, which a click opens
  // only as a file in the thread's folder (here, outside a thread, nothing).
  expect(document.querySelector("img")).toBeNull();
  expect(document.body.textContent).toContain("<img src=x onerror=alert(1)>");
  const links = [...document.querySelectorAll("a")];
  expect(links.map((a) => a.textContent)).toEqual(["docs", "a diagram"]);
});

test("with Render math off, LaTeX shows as its source (PLX-1519)", () => {
  const display = "$$\na &= b \\\\\nc &= d_1 * d_2\n$$";
  row({
    kind: "assistant",
    key: "a",
    text: `As \`$a*b$\` in *code*, so $a*b*c$ in $\\{x\\}$ and \\(y^2\\,z\\), for $5:\n\n${display}\n\n\\[\nz = 1\n\\]`,
  });
  const math = () =>
    [...document.querySelectorAll('[role="math"]')].map((m) =>
      m.getAttribute("aria-label")?.trim(),
    );
  expect(math()).toEqual(["a*b*c", "\\{x\\}", "y^2\\,z", "a &= b \\\\ c &= d_1 * d_2", "z = 1"]);
  // An open thread's messages follow the setting at once: the math exactly as written, with
  // \(...\) and \[...\] in dollars, and the text and code around it read as Markdown still.
  act(() => setChatPrefs({ math: false }));
  expect(math()).toEqual([]);
  // Each paragraph's text, a line for each of its line breaks.
  const lines = [...document.querySelectorAll("p")].map((p) => {
    const copy = p.cloneNode(true) as HTMLElement;
    for (const br of copy.querySelectorAll("br")) br.replaceWith("\n");
    return copy.textContent;
  });
  expect(lines).toEqual([
    "As $a*b$ in code, so $a*b*c$ in $\\{x\\}$ and $y^2\\,z$, for $5:",
    display,
    "$$\nz = 1\n$$",
  ]);
  expect(document.querySelector("code")?.textContent).toBe("$a*b$");
  expect(document.querySelector("em")?.textContent).toBe("code");
  act(() => setChatPrefs(chatDefaults));
});

test("a streaming message renders as the whole text does, at every line", async () => {
  // Past SPLIT_FROM, so each reply renders block by block.
  const lead = "A long reply opens with a paragraph. ".repeat(30) + "\n\n";
  const replies = [
    [
      "Setext\n===\n\nIntro with `code` and **bold**.",
      "- loose\n\n- list\n  continued\n\n  - nested\n\n    ```sh\n    cargo test\n\n    ```",
      "1. one\n\n2) two\n\n10. ten",
      "    indented code\n\n    more\n\n> quote\n> lines",
      "| a | b |\n| - | - |\n| 1 | 2 |\n\n---\n\n- [x] done\n- [ ] not",
      "```ts\nconst a = 1;\n\n~~~\n```\n\n~~~~\n```\n\n~~~~\n\nEnd.",
      "- tight\n- list\n\nText\n\n  ```\n  indented fence\n  ```\n\nEnd.",
    ].join("\n\n"),
    // A list item's fence that a column-0 fence ends, which opens a new one.
    "1. Run:\n   ```sh\n   cargo test\n```\n\nThen check.\n\nDone.",
    // A fence on a list marker's line.
    "- ```\n  a\n  ```\n\nText\n\n```\ncode\n\nmore\n```",
    // A fence inside an HTML block.
    "<details>\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n</details>\n\nAfter",
    "```\r\ncode\r\n\r\nmore\r\n```\r\n\r\n- a\r\n\r\n- b\r\n-\r\n\r\nEnd",
    // Definitions inside containers.
    "See [x].\n\n> [x]: https://example.com",
    "See [x].\n\nok\n\n- [x]: https://example.com",
    "A[^1]\n\nB\n\n> [^1]: Note",
    "a\n\u00a0\nb",
    // A loose list whose next item, while it arrives, reads as a paragraph.
    "1. a\n\n2. b\n\n3. c\n\nText\n\n- d\n\n- e",
    // Math in each delimiter, beside prices.
    "From $5 to $10, so \\(a^2\\) and $b$.\n\n\\[\nx = 1\n\\]\n\n$$\ny = 2\n$$\n\nEnd.",
  ];
  // A row in a root of its own, which keeps it across renders, as the transcript does.
  const view = () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    return async (text: string, partial: boolean) => {
      const row: Item = { kind: "assistant", key: "a", text, partial };
      act(() => root.render(<RowView row={row} live={false} open={false} onToggle={() => {}} />));
      // A streaming message differs by its class, which hides LaTeX still arriving, and by each
      // block's own Enriched Markdown root, whose last margin it zeroes: the elements are the same.
      const shape = container.cloneNode(true) as HTMLElement;
      for (const root of shape.querySelectorAll(".enrm-text")) root.replaceWith(...root.childNodes);
      for (const styled of shape.querySelectorAll("[style]")) styled.removeAttribute("style");
      // An element React updated keeps its attributes' first order, one it made has its own.
      for (const el of shape.querySelectorAll("*")) {
        const attributes = [...el.attributes]
          .map((a) => [a.name, a.value] as const)
          .sort(([a], [b]) => a.localeCompare(b));
        for (const [name] of attributes) el.removeAttribute(name);
        for (const [name, value] of attributes) el.setAttribute(name, value);
      }
      return shape.innerHTML.replaceAll(">\n<", "><").replace('"enriched streaming"', '"enriched"');
    };
  };
  for (const reply of replies.map((r) => lead + r)) {
    const streaming = view();
    // Each length that ends a line or stops in its first characters, which decide its kind.
    for (let n = 1; n <= reply.length; n++) {
      const column = n - 1 - reply.lastIndexOf("\n", n - 1);
      if (column > 4 && n < reply.length && reply[n] !== "\n") continue;
      const text = reply.slice(0, n);
      expect(await streaming(text, true), JSON.stringify(text)).toBe(await view()(text, false));
    }
  }
  // Hundreds of renders, a few seconds when other files run alongside.
}, 30_000);

test("Response streaming decides how much of a reply still arriving shows, and never a finished one (PLX-1523)", () => {
  const text = "First paragraph.\n\n- one\n- two\n\n```sh\ncargo test\n```\n\nLast, still arr";
  type Rows = ComponentProps<typeof TranscriptView>["rows"];
  // What the list reads after the prompt, without the "Working for" line, for a turn whose reply
  // is followed by `after`.
  const shown = (
    mode: BehaviorPrefs["responseStreaming"],
    partial = true,
    live = true,
    after: Rows = [],
  ) => {
    setBehaviorPrefs({ responseStreaming: mode });
    const rows: Rows = [
      { kind: "user", key: "p", text: "Go", turnId: "turn-1" },
      { kind: "assistant", key: "a", text, partial },
      ...after,
    ];
    render(<TranscriptView rows={rows} sent={new Map()} live={live} />);
    const said = [...document.querySelectorAll('[role="log"] [data-index]')]
      .slice(1)
      .map((row) => row.textContent ?? "")
      .filter((row) => !row.startsWith("Working for"));
    act(() => unmount());
    return said;
  };
  try {
    // As it's written: all of it, with no Working line under it.
    expect(shown("live")).toEqual([expect.stringContaining("Last, still arr")]);
    // By paragraphs: the blocks another follows, then the Working line for the one arriving.
    const [blocks, working, ...rest] = shown("paragraphs");
    expect(blocks).toContain("First paragraph.");
    expect(blocks).toContain("two");
    expect(blocks).toContain("cargo test");
    expect(blocks).not.toContain("Last");
    expect([working, ...rest]).toEqual(["Working"]);
    // The full response: only the Working line, with no empty row before it.
    expect(shown("full")).toEqual(["Working"]);
    // A finished reply shows whole, over the Working line for what the agent does next, and so
    // does one whose turn stopped while it arrived.
    const whole = expect.stringContaining("Last, still arr");
    expect(shown("full", false)).toEqual([whole, "Working"]);
    expect(shown("full", true, false)).toEqual([whole]);
    // A follow-up sent while the reply arrives lands after it, and the reply stays held, with
    // the Working line after the follow-up.
    const followUp: Rows = [{ kind: "pending", key: "q", text: "And then" }];
    const sent = expect.stringContaining("And then");
    expect(shown("full", true, true, followUp)).toEqual([sent, "Working"]);
    const [kept, ...under] = shown("paragraphs", true, true, followUp);
    expect(kept).toContain("cargo test");
    expect(kept).not.toContain("Last");
    expect(under).toEqual([sent, "Working"]);
    // A reply its turn's end cut off shows whole while the next turn goes.
    const next: Rows = [
      { kind: "end", key: "e", outcome: { status: "completed" } },
      { kind: "user", key: "n", text: "Next", turnId: "turn-2" },
    ];
    expect(shown("full", true, true, next)[0]).toEqual(whole);
  } finally {
    setBehaviorPrefs({ responseStreaming: "live" });
  }
});

// The sample's run, as it started.
const sampleRun = (logged[0]!.event as { run: AgentRun }).run;

/**
 * The messages the chat sent, as `message.dispatch` commands (0059), each as a call with its
 * thread and message ids under the names `agent/send` gave them, and its dispatch mode as a
 * `delivery`.
 */
function sendCalls(request: { mock: { calls: unknown[][] } }) {
  return request.mock.calls
    .filter(
      ([, method, params]) =>
        method === "orchestration/dispatch" &&
        (params as { type: string }).type === "message.dispatch",
    )
    .map(([host, , params]) => {
      const p = params as { threadId: string; messageId: string; dispatchMode: { type: string } };
      const delivery = p.dispatchMode.type === "steer_active" ? "steer" : "queue";
      return [host, "agent/send", { ...p, runId: p.threadId, turnId: p.messageId, delivery }];
    });
}

/**
 * A bridge serving the sample's events up to `seq`, two per page, that records calls.
 * `agent/list` answers `listSeq`, and a subscribe from before it resyncs, as plxd does
 * when it can't replay that far back. The first `resyncs` subscribes resync anyway.
 * plxd advertises `capabilities`, `message.dispatch` fails when `sent` leaves the run failed,
 * and `agent/image` answers a tiny PNG.
 * `connect` changes the connection's state, and `traffic` moves the scope's log to `listSeq`.
 */
function fakeBridge(
  seq: number,
  {
    listSeq = seq,
    resyncs = 0,
    cancelError = "",
    capabilities = {},
    sent = {} as Partial<AgentRun>,
  } = {},
) {
  let listener: (m: SubscriptionMessage) => void = () => {};
  const connections = new Set<(hostId: string, state: ConnectionState) => void>();
  type Params = { after?: number; before?: number; type?: string };
  const request = vi.fn(async (_host: string, method: string, params: Params) => {
    if (method === "queue/list") return { result: { messages: [] }, logId: "log-1" };
    if (method === "agent/list") return { result: { runs: [], seq: listSeq }, logId: "log-1" };
    if (method === "orchestration/threadRuns") return { result: { runs: [] }, logId: "log-1" };
    const command = (params as { type?: string }).type;
    if ((method === "agent/cancel" || command === "run.interrupt") && cancelError)
      return { error: { code: -32000, message: cancelError } };
    // A run whose CLI didn't start again fails the message, and no turn follows.
    if (command === "message.dispatch" && sent.status === "failed")
      return { error: { code: -32603, message: sent.error ?? "The agent couldn't start." } };
    if (method === "orchestration/dispatch") return { result: { seq: 1 }, logId: "log-1" };
    if (method === "agent/image")
      return { result: { mediaType: "image/png", data: "AAAA" }, logId: "log-1" };
    if (method !== "agent/events") return { result: {}, logId: "log-1" };
    if (params.before !== undefined) {
      const older = logged.filter((e) => e.seq < params.before! && e.seq <= seq);
      return {
        result: { events: older.slice(-2), more: older.length > 2, run: sampleRun, seq: listSeq },
        logId: "log-1",
      };
    }
    const rest = logged.filter((e) => e.seq > params.after! && e.seq <= seq);
    return { result: { events: rest.slice(0, 2), more: rest.length > 2 }, logId: "log-1" };
  });
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((_host: string, params: { after: number }, l: typeof listener) => {
    listener = l;
    if (params.after < listSeq || resyncs-- > 0) queueMicrotask(() => l({ type: "resync" }));
    return unsubscribe;
  });
  window.parallax = {
    platform: "darwin",
    connectionState: async () => ({
      status: "connected",
      plxd: "0.1.0",
      protocol: 1,
      capabilities,
    }),
    onConnectionState: (l: (hostId: string, state: ConnectionState) => void) => {
      connections.add(l);
      return () => connections.delete(l);
    },
    request,
    watch: fakeWatch(() => window.parallax),
    subscribe,
  } as Partial<ParallaxBridge> as ParallaxBridge;
  return {
    request,
    subscribe,
    unsubscribe,
    emit: (m: SubscriptionMessage) => act(() => listener(m)),
    connect: (state: ConnectionState) =>
      act(() => connections.forEach((connection) => connection("local", state))),
    traffic: (seq: number) => {
      listSeq = seq;
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await act(async () => {});
};

async function renderChat() {
  render(<AgentChat hostId="local" runId={runId} />);
  await settle(); // the connection state and the pages
}

const transcriptText = () => document.querySelector('[role="log"]')?.textContent ?? "";

/**
 * A bridge whose `watch` the test drives: `snapshot` and `emit` play plxd's side of the thread's
 * subscription (0059), and `orchestration/threadHistory` serves the sample's events before a
 * `seq`, two per page.
 */
function watchedBridge() {
  let listener: (m: WatchMessage) => void = () => {};
  const stop = vi.fn();
  const watch = vi.fn((_host: string, _params: WatchParams, l: (m: never) => void) => {
    listener = l as (m: WatchMessage) => void;
    return stop;
  });
  const request = vi.fn(
    async (
      _host: string,
      method: string,
      params: { before?: number },
    ): Promise<{
      result: object;
      logId: string;
    }> => {
      if (method === "orchestration/threadRuns") return { result: { runs: [] }, logId: "log-1" };
      if (method !== "orchestration/threadHistory") return { result: {}, logId: "log-1" };
      const older = logged.filter((e) => e.seq < params.before!);
      return { result: { events: older.slice(-2), more: older.length > 2 }, logId: "log-1" };
    },
  );
  const connections = new Set<(hostId: string, state: ConnectionState) => void>();
  window.parallax = {
    platform: "darwin",
    connectionState: async () => ({
      status: "connected",
      plxd: "0.1.0",
      protocol: 1,
      capabilities: {},
    }),
    onConnectionState: (l: (hostId: string, state: ConnectionState) => void) => {
      connections.add(l);
      return () => connections.delete(l);
    },
    request,
    watch,
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const connect = (state: ConnectionState) =>
    act(() => connections.forEach((connection) => connection("local", state)));
  const snapshot = (
    events: LoggedEvent[],
    more = false,
    seq = events.at(-1)?.seq ?? 0,
    runs: ThreadRun[] = [],
  ) =>
    act(async () =>
      listener({
        type: "snapshot",
        snapshot: { seq, thread: sampleRun, runs, events, more, requests: [] },
      }),
    );
  const emit = (event: LoggedEvent) =>
    act(async () => listener({ type: "event", event: { subscription: "s", ...event } }));
  const emitError = (error: RpcError) => act(async () => listener({ type: "error", error }));
  return { watch, stop, request, snapshot, emit, emitError, connect };
}

test("opens from the thread's snapshot, appends its events, and a fresh snapshot rebuilds it", async () => {
  const { watch, stop, snapshot, emit } = watchedBridge();
  await renderChat();
  expect(watch).toHaveBeenCalledWith(
    "local",
    { threadId: runId, chat: true },
    expect.any(Function),
  );
  await snapshot(logged.slice(0, 2));
  expect(transcriptText()).toContain("Add a README");

  await emit(logged[2]!);
  // The agent's messages are never folded into a work dropdown.
  expect(transcriptText()).toContain("I'll add a README and note the build steps");

  // A reconnect whose gap was too long to replay starts over from plxd's new snapshot.
  await snapshot(logged.slice(0, 2), false, 50_000);
  expect(transcriptText()).not.toContain("I'll add a README and note the build steps");
  await emit({ ...logged[2]!, seq: 50_001 });
  expect(transcriptText()).toContain("I'll add a README and note the build steps");

  // Closed, it stays watched, so it opens again as it is now, without waiting on plxd.
  act(() => unmount());
  expect(stop).not.toHaveBeenCalled();
  await renderChat();
  expect(transcriptText()).toContain("I'll add a README and note the build steps");
  expect(watch).toHaveBeenCalledTimes(1);
});

test("the mobile hook keeps standard history pages when queue edits add no rows", async () => {
  const { request, snapshot } = watchedBridge();
  function Mobile() {
    useAgentRun("local", runId, true);
    return null;
  }
  render(<Mobile />);
  await snapshot(
    [{ seq: 10, time: "", event: { kind: "queue.updated", runId, messages: [] } }],
    true,
  );
  expect(request).toHaveBeenCalledWith("local", "orchestration/threadHistory", {
    threadId: runId,
    before: 10,
  });
});

test.each(["raw", "compacted"] as const)(
  "chat acknowledges a covering rewrite only when the held output is compacted (%s)",
  async (kind) => {
    const { request, snapshot } = watchedBridge();
    await renderChat();
    await snapshot(
      [
        { seq: 10, time: "", event: { kind: "queue.updated", runId, messages: [] } },
        {
          seq: 11,
          time: "",
          event: {
            kind: "agent.output",
            runId,
            items: [],
            ...(kind === "compacted" && { compacted: { from: 8 } }),
          },
        },
      ],
      true,
    );
    expect(request).toHaveBeenCalledWith("local", "orchestration/threadHistory", {
      threadId: runId,
      before: 10,
      chat: true,
      outline: true,
      ...(kind === "compacted" && { knownCompacted: 11 }),
    });
  },
);

/** An event of the run's output, as plxd logs it. */
const output = (seq: number, ...items: AgentOutputItem[]): LoggedEvent => ({
  seq,
  time: "2026-12-27T00:00:00Z",
  event: { kind: "agent.output", runId, items },
});

test("a call an older page cut down is read whole once its row opens (PLX-1979)", async () => {
  const { request, snapshot } = watchedBridge();
  const call = { kind: "toolCall", callId: "c1", name: "Bash", input: { command: "ls" } } as const;
  const result = { kind: "toolResult", callId: "c1", status: "ok" } as const;
  const pages: Record<number, ThreadHistoryResult> = {
    // Nothing of what was read shows, so the page has no events to go on from.
    20: { events: [], more: true, before: 10 },
    10: { events: [output(5, call), output(6, result)], more: false, cut: ["c1"] },
  };
  request.mockImplementation(async (_host, method, params) => ({
    result:
      method === "orchestration/threadHistory"
        ? pages[params.before!]!
        : method === "orchestration/callDetails"
          ? { events: [output(5, call), output(6, { ...result, output: "README.md" })] }
          : { runs: [] },
    logId: "log-1",
  }));
  await renderChat();
  await snapshot([output(20, { kind: "text", text: "Listed them." })], true);
  await settle();
  const details = () =>
    request.mock.calls.filter(([, method]) => method === "orchestration/callDetails");
  expect(details()).toEqual([]);

  // The turn's fold, then the call's row in it.
  const closed = () =>
    document.querySelector<HTMLElement>('[role="log"] details:not([open]) > summary');
  while (closed()) await act(async () => closed()!.click());
  await settle();
  expect(details().map(([, , params]) => params)).toEqual([
    { threadId: runId, callId: "c1", after: 4, subagent: false },
  ]);
  expect(transcriptText()).toContain("README.md");
});

test("a subagent an older page cut down opens whole, with what it has done since (PLX-1979)", async () => {
  const { request, snapshot, emit } = watchedBridge();
  const started = output(5, {
    kind: "toolCall",
    callId: "a1",
    name: "Agent",
    input: { description: "Look around", prompt: "Look around the repo" },
  });
  const said = (seq: number, text: string) =>
    output(seq, { kind: "subagent", callId: "a1", item: { kind: "text", text } });
  request.mockImplementation(async (_host, method) => ({
    result:
      method === "orchestration/threadHistory"
        ? { events: [started, said(7, "Second")], more: false, cut: ["a1"] }
        : method === "orchestration/callDetails"
          ? { events: [started, said(6, "First"), said(7, "Second")] }
          : { runs: [] },
    logId: "log-1",
  }));
  render(<AgentChat hostId="local" runId={runId} subagent="a1" onOpenSubagent={() => {}} />);
  await settle();
  await snapshot([output(20)], true);
  await settle();
  expect(request).toHaveBeenCalledWith("local", "orchestration/callDetails", {
    threadId: runId,
    callId: "a1",
    after: 4,
    subagent: true,
  });
  await emit(said(21, "Third"));
  const whole = /Look around the repo.*First.*Second.*Third/;
  expect(transcriptText()).toMatch(whole);
  await emit(output(22, { kind: "subagentFinished", callId: "a1", status: "completed" }));
  expect(transcriptText()).toMatch(whole);
});

test("a call that can't be read says why, and is asked for once each time its row opens (PLX-1979)", async () => {
  const { request, snapshot } = watchedBridge();
  const cut: ThreadHistoryResult = {
    events: [
      output(
        5,
        { kind: "toolCall", callId: "c1", name: "Bash", input: { command: "ls" } },
        { kind: "toolResult", callId: "c1", status: "ok" },
      ),
    ],
    more: false,
    cut: ["c1"],
  };
  const error = { code: -32000, message: "The computer went away." };
  let asked = 0;
  request.mockImplementation(async (_host, method) => {
    if (method === "orchestration/callDetails" && ++asked)
      return { error, logId: "log-1" } as never;
    return {
      result: method === "orchestration/threadHistory" ? cut : { runs: [] },
      logId: "log-1",
    };
  });
  await renderChat();
  await snapshot([output(20)], true);
  await settle();
  const rows = () => [
    ...document.querySelectorAll<HTMLDetailsElement>('[role="log"] details:not(:has(details))'),
  ];
  const toggle = async () => {
    await act(async () => rows()[0]!.querySelector("summary")!.click());
    await settle();
    await settle();
  };
  for (const fold of document.querySelectorAll<HTMLElement>('[role="log"] details > summary'))
    if (!rows()[0]?.contains(fold)) await act(async () => fold.click());
  await toggle();
  expect(transcriptText()).toContain(error.message);
  expect(asked).toBe(1);
  await toggle();
  await toggle();
  expect(asked).toBe(2);
});

test("a page that fails ahead of the reader waits for them to ask, and then says why (PLX-1979)", async () => {
  const { request, snapshot } = watchedBridge();
  const asked: ((answer: never) => void)[] = [];
  request.mockImplementation((_host, method) =>
    method === "orchestration/threadHistory"
      ? new Promise((resolve) => asked.push(resolve))
      : Promise.resolve({ result: { runs: [] }, logId: "log-1" }),
  );
  let view: ReturnType<typeof useAgentRun>;
  function Reader() {
    view = useAgentRun("local", runId, true, "small");
    return view.error;
  }
  render(<Reader />);
  await settle();
  await snapshot([output(20, { kind: "text", text: "Newest" })], true);
  const load = (ahead?: boolean) => act(async () => view.loadOlder(ahead));
  const fail = () =>
    act(async () => asked.at(-1)!({ error: { code: 1, message: "Too long" } } as never));

  await load(true);
  await fail();
  await load(true);
  expect(asked).toHaveLength(1);
  expect(view!.error).toBeUndefined();

  // Asked for at the top, and then while one loads ahead.
  await load();
  await act(async () => asked.at(-1)!({ result: { events: [], more: true, before: 9 } } as never));
  await load(true);
  await load();
  expect(asked).toHaveLength(3);
  await fail();
  expect(view!.error).toBe("Too long");
});

test("a browser tab opened in an older page doesn't open the side panel (PLX-1979)", async () => {
  const { request, snapshot, emit } = watchedBridge();
  const opened = (seq: number, callId: string) =>
    output(
      seq,
      { kind: "toolCall", callId, name: "mcp__plxd__preview_open", input: {} },
      { kind: "toolResult", callId, status: "ok" },
    );
  const calls = [opened(5, "old"), opened(21, "new")];
  request.mockImplementation(async (_host, method, params) => ({
    result:
      method === "orchestration/threadHistory"
        ? { events: calls.filter((e) => e.seq < params.before!), more: false }
        : { runs: [] },
    logId: "log-1",
  }));
  const onPreview = vi.fn();
  render(<AgentChat hostId="local" runId={runId} onPreview={onPreview} />);
  await settle();
  await snapshot([output(20, { kind: "text", text: "Opened it." })], true);
  await settle();
  expect(onPreview.mock.calls).toEqual([[runId, false]]);
  await emit(calls[1]!);
  expect(onPreview).toHaveBeenLastCalledWith(runId, true);

  // A fresh snapshot, after a gap too long to replay, puts that call in an older page too.
  onPreview.mockClear();
  await snapshot([output(900, { kind: "text", text: "Done." })], true);
  await settle();
  expect(onPreview.mock.calls.filter(([, open]) => open)).toEqual([]);
  await emit(opened(901, "newer"));
  expect(onPreview).toHaveBeenLastCalledWith(runId, true);
});

const opening = "Add a README that explains how to build the app.";

/**
 * A thread of seven prompts, ten `seq`s apart, that opens with only its last turn. `requests` lists
 * where each page was asked for from, and `hold` keeps the next ones until `release`.
 */
async function sevenPrompts(prompts = true) {
  const { request, snapshot } = watchedBridge();
  const turns = [1, 2, 3, 4, 5, 6].map((i) => ({ turnId: `turn-${i}`, text: `Message ${i}` }));
  const events: LoggedEvent[] = [
    { ...logged[0]!, seq: 1 },
    output(2, { kind: "text", text: "Answer 0" }),
    ...turns.flatMap(({ turnId, text }, i) => [
      output(10 * i + 10, { kind: "turnStarted", turnId, text }),
      output(10 * i + 11, { kind: "text", text: `Answer ${i + 1}` }),
    ]),
  ];
  const requests: number[] = [];
  const held: (() => void)[] = [];
  const hold = {
    on: false,
    fail: false,
    release: () => act(async () => held.splice(0).forEach((go) => go())),
  };
  request.mockImplementation(async (_host, method, params) => {
    if (method === "orchestration/threadPrompts") {
      if (!prompts) return { error: { code: -32601, message: "Unknown method" } } as never;
      const first = { seq: 0, end: 10, text: opening };
      const rest = turns.map((turn, i) => ({
        ...turn,
        seq: 10 * i + 10,
        ...(i < 5 && { end: 10 * i + 20 }),
      }));
      return { result: { prompts: [first, ...rest] }, logId: "log-1" };
    }
    if (method !== "orchestration/threadHistory") return { result: { runs: [] }, logId: "log-1" };
    requests.push(params.before!);
    if (hold.on) await new Promise<void>((go) => held.push(go));
    if (hold.fail) return { error: { code: -32000, message: "Lost it" } } as never;
    const older = events.filter((e) => e.seq < params.before!);
    return { result: { events: older.slice(-2), more: older.length > 2 }, logId: "log-1" };
  });
  return { requests, hold, open: () => snapshot(events.slice(-2), true) };
}

const marks = () =>
  [...document.querySelectorAll('nav[aria-label="Prompts"] button')].map((b) =>
    b.getAttribute("aria-label")!.replace(/^Go to prompt /, ""),
  );

test("the rail marks prompts that aren't loaded, and goes to one without what's between (PLX-1980)", async () => {
  const { requests, hold, open } = await sevenPrompts();
  // Tall enough that nothing loads ahead of a reader at its end.
  const tall = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(300_000);
  onTestFinished(() => tall.mockRestore());
  await renderChat();
  await open();
  await settle();
  const all = [`1: ${opening}`, ...[1, 2, 3, 4, 5, 6].map((i) => `${i + 1}: Message ${i}`)];
  expect(marks()).toEqual(all);
  expect(requests).toEqual([]);

  const mark = document.querySelectorAll<HTMLButtonElement>('nav[aria-label="Prompts"] button')[3]!;
  hold.on = true;
  await act(async () => mark.click());
  expect(requests).toEqual([40]);
  expect(mark.getAttribute("aria-busy")).toBe("true");
  // Its page only: the next one, for what's between, is still on its way. That one goes on from
  // the prompt, which holds its place, however short its turn is.
  await hold.release();
  expect(requests).toEqual([40, 50]);
  expect(mark.hasAttribute("aria-busy")).toBe(false);
  expect(mark.getAttribute("aria-current")).toBe("true");
  expect(transcriptText()).toMatch(/Message 3.*Answer 3.*Message 6.*Answer 6/s);
  expect(transcriptText()).not.toContain("Message 4");
  expect(document.querySelectorAll('[role="log"] [role="status"]')).toHaveLength(1);
  expect(marks()).toEqual(all);
});

test("older messages still load after a prompt that couldn't (PLX-1980)", async () => {
  const { requests, hold, open } = await sevenPrompts();
  const tall = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(300_000);
  onTestFinished(() => tall.mockRestore());
  await renderChat();
  await open();
  await settle();
  hold.fail = true;
  const mark = document.querySelectorAll<HTMLButtonElement>('nav[aria-label="Prompts"] button')[3]!;
  await act(async () => mark.click());
  await settle();
  expect(requests).toEqual([40]);
  expect(mark.hasAttribute("aria-busy")).toBe(false);

  // By the scrollbar, which has no wheel or key to say the reader moved.
  const log = document.querySelector('[role="log"]')!;
  log.scrollTop = 0;
  await act(async () => void log.dispatchEvent(new Event("scroll")));
  expect(requests).toEqual([40, 60]);
});

test("the rail has only the loaded prompts with an older plxd (PLX-1980)", async () => {
  const { open } = await sevenPrompts(false);
  let view: ReturnType<typeof useAgentRun>;
  function Reader() {
    view = useAgentRun("local", runId, true, "small");
    return null;
  }
  render(<Reader />);
  await settle();
  await open();
  await settle();
  expect(view!.prompts).toEqual([]);
  expect(view!.error).toBeUndefined();
});

test("what a jump skipped loads from either end, and a jump goes ahead of it (PLX-1980)", async () => {
  const { requests, hold, open } = await sevenPrompts();
  let view: ReturnType<typeof useAgentRun>;
  function Reader() {
    view = useAgentRun("local", runId, true, "small");
    return null;
  }
  render(<Reader />);
  await settle();
  await open();
  await settle();
  const texts = () =>
    view.transcript.items.flatMap((i) =>
      i.kind === "user" ? [i.text!.replace("Message ", "")] : [],
    );
  const spans = () => view.gaps.map(({ after, before }) => [after, before]);

  // Asked for while a page is on its way, which still shows once both are in.
  hold.on = true;
  await act(async () => view.loadOlder());
  act(() => void view.loadPrompt({ seq: 10, end: 20 }));
  hold.on = false;
  await hold.release();
  await settle();
  expect(texts()).toEqual(["1", "5", "6"]);
  expect(spans()).toEqual([
    [0, 10],
    [20, 50],
  ]);
  // Tokens don't add up over a gap.
  expect(view!.transcript.threadUsage?.fromStart).not.toBe(true);

  // Down from its start, the next prompt's turn, and up from its end, a page.
  await act(async () => view.loadGap(view.gaps[1]!, false));
  expect(texts()).toEqual(["1", "2", "5", "6"]);
  await act(async () => view.loadGap(view.gaps[1]!, true));
  expect(texts()).toEqual(["1", "2", "4", "5", "6"]);
  expect(spans()).toEqual([
    [0, 10],
    [30, 40],
  ]);
  await act(async () => view.loadGap(view.gaps[1]!, true));
  await act(async () => view.loadOlder());
  expect(texts()).toEqual([opening, "1", "2", "3", "4", "5", "6"]);
  expect(spans()).toEqual([]);
  expect(requests).toEqual([60, 20, 30, 50, 40, 10]);
});

test("a gap in view loads from the side the reader is on (PLX-1980)", async () => {
  const near = vi.fn();
  const gap = { id: 0, after: 20, before: 50 };
  const rows = [
    { kind: "user", key: "10:0", text: "Old" },
    { kind: "gap", key: "gap:0", gap },
    { kind: "assistant", key: "50:0", text: "New" },
  ] as ComponentProps<typeof TranscriptView>["rows"];
  render(
    <TranscriptView
      rows={rows}
      sent={new Map()}
      live={false}
      onNearTop={() => {}}
      onNearGap={near}
    />,
  );
  const log = document.querySelector<HTMLElement>('[role="log"]')!;
  Object.defineProperties(log, {
    clientHeight: { value: 30 },
    scrollHeight: { value: 900 },
  });
  await settle();
  const scroll = (top: number) =>
    act(() => {
      log.scrollTop = top;
      log.dispatchEvent(new Event("scroll"));
    });
  scroll(100);
  expect(near).toHaveBeenLastCalledWith(gap, true, true);
  scroll(0);
  expect(near.mock.calls.filter(([, up]) => !up)).toEqual([]);
});

test("the box keeps its focus as the transcript arrives under it (PLX-1051)", async () => {
  const { snapshot } = watchedBridge();
  await renderChat();
  expect(document.body.textContent).toContain("Loading…");
  const box = composer();
  act(() => box.focus());

  await snapshot(logged.slice(0, 2));
  expect(transcriptText()).toContain("Add a README");
  expect(composer()).toBe(box);
  expect(document.activeElement).toBe(box);
});

test("a thread's subscription that ended in an error opens again on the host's next connection", async () => {
  const { watch, emitError, snapshot, connect } = watchedBridge();
  await renderChat();
  await emitError({ code: -32000, message: "plxd's store failed" });
  expect(watch).toHaveBeenCalledOnce();
  const failed = { reason: "exited", message: "plxd exited" } as const;
  connect({ status: "failed", retrying: true, error: failed });
  connect({ status: "connected", plxd: "0.1.0", protocol: 1, capabilities: {} });
  await settle();
  expect(watch).toHaveBeenCalledTimes(2);
  await snapshot(logged.slice(0, 2));
  expect(transcriptText()).toContain("Add a README");
});

test.each(["live", "snapshot"] as const)(
  "a %s revert pages past the undone tail to the kept turn",
  async (mode) => {
    const turn = (seq: number, turnId: string, text: string): LoggedEvent => ({
      seq,
      time: "",
      event: {
        kind: "agent.output",
        runId,
        items: [{ kind: "turnStarted", turnId, text, wake: false, images: [], threads: [] }],
      },
    });
    const history: LoggedEvent[] = [
      turn(1, "kept", "Keep this message"),
      turn(2, "undone", "Undo this message"),
      ...Array.from({ length: 1100 }, (_, i): LoggedEvent => ({
        seq: i + 3,
        time: "",
        event: {
          kind: "agent.output",
          runId,
          items: [{ kind: "text", text: "Undone output" }],
        },
      })),
    ];
    const reverted: LoggedEvent = {
      seq: 1103,
      time: "",
      event: { kind: "thread.reverted", runId, ordinal: 1, turns: ["undone"], restoreFiles: false },
    };
    const { request, snapshot, emit } = watchedBridge();
    request.mockImplementation(async (_host, method, params) => {
      if (method === "orchestration/threadRuns") return { result: { runs: [] }, logId: "log-1" };
      if (method !== "orchestration/threadHistory") return { result: {}, logId: "log-1" };
      const older = history.filter((e) => e.seq < params.before!);
      return { result: { events: older.slice(-500), more: older.length > 500 }, logId: "log-1" };
    });
    await renderChat();
    if (mode === "snapshot") await snapshot([...history.slice(-499), reverted], true);
    else {
      await snapshot(history.slice(-500), true);
      await emit(reverted);
    }
    await settle();
    if (mode === "live")
      expect(request).toHaveBeenCalledWith("local", "orchestration/threadRuns", {
        threadId: runId,
        chat: true,
      });
    expect(request).toHaveBeenCalledWith("local", "orchestration/threadHistory", {
      threadId: runId,
      before: expect.any(Number),
      chat: true,
      outline: true,
    });
    expect(transcriptText()).toContain("Keep this message");
    expect(transcriptText()).not.toContain("Undone output");
    expect(transcriptText()).not.toContain("Undo this message");
    expect(
      request.mock.calls.filter(([, method]) => method === "orchestration/threadHistory").length,
    ).toBeGreaterThanOrEqual(2);
  },
);

test("Enter sends with a fresh v7 turn id, but not while an IME is composing", async () => {
  const { request } = fakeBridge(4);
  await renderChat();
  const box = composer();
  type("Also mention the tests.");
  expect(document.querySelector('button[aria-label="Stop"]')).toBeNull();

  const dispatch = (event: Event) => act(async () => void box.dispatchEvent(event));
  const enter = (isComposing: boolean) =>
    dispatch(new KeyboardEvent("keydown", { key: "Enter", isComposing, bubbles: true }));
  // An IME taking the Enter that confirms its text.
  await dispatch(new CompositionEvent("compositionstart", { bubbles: true }));
  await enter(true);
  await dispatch(new CompositionEvent("compositionend", { bubbles: true }));
  expect(sendCalls(request).length > 0).toBe(false);

  await enter(false);
  const send = sendCalls(request)[0]!;
  expect(send[2]).toMatchObject({ runId, text: "Also mention the tests." });
  expect((send[2] as { turnId: string }).turnId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
  expect(box.textContent).toBe("");
  // Shown as pending until its turn starts.
  expect(transcriptText()).toContain("Also mention the tests.");
});

test("a sent prompt draws its thread's pull request as a chip, neutral in a pane that doesn't read its state", async () => {
  const url = "https://github.com/o/r/pull/7";
  const { request } = fakeBridge(4);
  render(
    <AgentChat
      hostId="local"
      runId={runId}
      listed={{ id: runId, pullRequests: [url] } as AgentRun}
    />,
  );
  await settle();
  type(`See ${url} and https://github.com/o/r/pull/8 `);
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
  await act(async () => void composer().dispatchEvent(enter));
  expect(sendCalls(request)[0]![2]).toMatchObject({
    text: `See ${url} and https://github.com/o/r/pull/8`,
  });
  await settle();
  const log = document.querySelector('[role="log"]')!;
  expect(
    log.querySelector('[class*="text-muted-foreground"][class*="tabular-nums"]')?.textContent,
  ).toBe("#7");
  // One the thread didn't link stays text.
  expect(log.textContent).toContain("https://github.com/o/r/pull/8");
});

test("a dropped follow-up sent from here can be sent again, once", async () => {
  const { request, emit } = fakeBridge(4);
  await renderChat();
  const box = composer();
  type("Also mention the tests.");
  await act(async () => {
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const sends = () => sendCalls(request);
  const { turnId } = sends()[0]![2] as { turnId: string };
  emit({
    type: "event",
    event: {
      subscription: "s",
      seq: 50,
      time: "",
      event: { kind: "agent.output", runId, items: [{ kind: "followUpDropped", turnId }] },
    },
  });

  const sendAgain = () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Send again");
  await act(async () => sendAgain()!.click());
  expect(sends()).toHaveLength(2);
  expect(sends()[1]![2]).toMatchObject({ text: "Also mention the tests." });
  expect(sendAgain()).toBeUndefined();
});

test("Stop or Esc before the agent answers puts the prompt back in the box, but not after", async () => {
  const prompt = "Add a README that explains how to build the app.";
  const stopButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!;
  fakeBridge(2); // started, with nothing from the agent yet
  await renderChat();
  await act(async () => stopButton().click());
  expect(composer().textContent).toBe(prompt);
  act(() => unmount());

  fakeBridge(2);
  await renderChat();
  await act(
    async () =>
      void composer().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(composer().textContent).toBe(prompt);
  act(() => unmount());

  const { request } = fakeBridge(4); // the agent has replied
  await renderChat();
  await act(async () => stopButton().click());
  expect(request).toHaveBeenCalledWith("local", "orchestration/dispatch", {
    type: "run.interrupt",
    threadId: runId,
    holdQueue: true,
  });
  expect(composer().textContent).toBe("");
});

test("a follow-up naming a model goes through agent/send, which has a field for it (0110)", async () => {
  const { request, emit } = fakeBridge(4, {
    capabilities: { threadContext: { maxThreads: 8 }, modelMentions: {} },
  });
  const links = { hostId: "local", state: emptyThreads, open: vi.fn() };
  render(<AgentChat hostId="local" runId={runId} threadLinks={links} />);
  await settle();
  const model = { backend: "codex", model: "gpt-6-astra", name: "GPT-6 Astra" };
  act(
    () =>
      void composer().editor!.commands.setContent([
        { type: "text", text: "Ask " },
        { type: "modelRef", attrs: { ...model, kind: "codex" } },
      ]),
  );
  await act(
    async () =>
      void composer().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await settle();
  expect(request).toHaveBeenCalledWith(
    "local",
    "agent/send",
    expect.objectContaining({ text: 'Ask @"GPT-6 Astra"', models: [model] }),
  );
  // Its chip is in the transcript while it's on its way.
  const chip = () => document.querySelector('[role="log"] [title="Model: GPT-6 Astra"]');
  expect(chip()).not.toBeNull();
  // Edited in the queue to name no one, it goes with no model, and shows none.
  const sent = request.mock.calls.find(([, method]) => method === "agent/send")!;
  const { turnId } = sent[2] as { turnId: string };
  emit({
    type: "event",
    event: {
      subscription: "s",
      seq: 50,
      time: "",
      event: {
        kind: "agent.output",
        runId,
        items: [{ kind: "turnStarted", turnId, text: "Ask no one" }],
      },
    },
  });
  await settle();
  expect(transcriptText()).toContain("Ask no one");
  expect(chip()).toBeNull();
});

test("the box keeps what it holds across a visit to a subagent (PLX-887)", async () => {
  fakeBridge(4);
  const chat = (subagent?: string) => (
    <AgentChat hostId="local" runId={runId} subagent={subagent} />
  );
  const root = render(chat());
  await settle();
  act(() => void composer().editor!.commands.setContent("Half a thought"));
  await act(async () => root.render(chat("sub-1")));
  await act(async () => root.render(chat()));
  expect(composer().textContent).toBe("Half a thought");
});

test("an open thread's composer picks within its provider and sends only what changed", async () => {
  const onSend = vi.fn(async () => undefined);
  const open = (optionsDisabled?: string) =>
    render(
      <Composer
        backend="claude"
        started={{ model: "claude-opus-5-5", effort: "xhigh", permission: "plan" }}
        unavailable={{
          codex: "Codex is unavailable in this thread. Start a new thread to switch providers.",
        }}
        onSend={onSend}
        optionsDisabled={optionsDisabled}
      />,
    );
  const control = (label: string) => document.querySelector(`[aria-label="${label}"]`)!;
  // happy-dom doesn't disable a disabled fieldset's controls, which browsers do.
  const off = (label: string) => control(label).closest("fieldset")!.disabled;

  open("The model, effort, and access can change once it finishes");
  expect(off("Model: Claude Opus 5.5")).toBe(true);
  expect(off("Reasoning effort: Extra high")).toBe(true);
  expect(off("Access: Plan")).toBe(true);
  act(() => unmount());

  open();
  expect(off("Model: Claude Opus 5.5")).toBe(false);
  expect(off("Reasoning effort: Extra high")).toBe(false);
  expect(off("Access: Plan")).toBe(false);
  // The model menu lists only Claude's models; Codex is in the rail, disabled, saying why.
  const menu = document.getElementById(
    control("Model: Claude Opus 5.5").getAttribute("popovertarget")!,
  )!;
  const listed = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  expect(listed.every((m) => m.textContent?.includes("Claude"))).toBe(true);
  expect(menu.querySelector<HTMLButtonElement>('button[aria-label="Claude"]')!.disabled).toBe(
    false,
  );
  expect(menu.querySelector<HTMLButtonElement>('button[aria-label="Codex"]')!.disabled).toBe(true);

  await act(async () =>
    listed.find((m) => m.textContent?.startsWith("Claude Sonnet 5.5"))!.click(),
  );
  act(() => {
    const slider = document.querySelector<HTMLInputElement>('input[type="range"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "0");
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  });
  type("Just the summary");
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click(),
  );
  // Access is still the run's, so it isn't sent.
  expect(onSend).toHaveBeenCalledWith(
    "Just the summary",
    { model: "claude-sonnet-5-5", effort: "low" },
    [],
    [],
  );
});

test("/effort and /permissions open their own menus", async () => {
  fakeBridge(1);
  render(
    <Composer
      menus={{ hostId: "local" }}
      backend="claude"
      started={{ model: "claude-opus-5-5", effort: "xhigh", permission: "plan" }}
      onSend={async () => undefined}
    />,
  );
  const opened = (label: string) => {
    const button = document.querySelector<HTMLButtonElement>(`[aria-label^="${label}"]`)!;
    const click = vi.fn();
    button.addEventListener("click", click);
    return click;
  };
  const model = opened("Model:");
  for (const [command, label] of [
    ["effort", "Reasoning effort:"],
    ["permissions", "Access:"],
  ] as const) {
    const control = opened(label);
    act(() => void composer().editor!.chain().focus().insertContent(`/${command}`).run());
    const entry = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) =>
      o.textContent?.startsWith(`/${command}`),
    )!;
    await act(async () => entry.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(control).toHaveBeenCalledOnce();
  }
  expect(model).not.toHaveBeenCalled();
});

test("a stale Claude thread compacts before the next message, unless Keep is picked", async () => {
  const onSend = vi.fn(async (_text: string): Promise<string | undefined> => undefined);
  render(
    <Composer
      backend="claude"
      started={{ model: "claude-opus-5-5", effort: "xhigh", permission: "plan" }}
      onSend={onSend}
      connected
      contextAndFast
      // Long past Claude's hour of prompt cache.
      requestUsage={{
        kind: "requestUsage",
        backend: "claude",
        accountId: "claude",
        at: "2026-10-11T00:00:00Z",
        usage: { model: "claude-opus-5-5", contextTokens: 415_000, contextWindow: 1_000_000 },
      }}
    />,
  );
  const toggle = () =>
    document.querySelector<HTMLButtonElement>(
      '[aria-label="Compact 415k tokens of history before sending"]',
    )!;
  const send = async (text: string) => {
    type(text);
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click(),
    );
  };
  expect(toggle().getAttribute("aria-pressed")).toBe("true");
  await send("Pick up where we left off");
  expect(onSend.mock.calls.map(([text]) => text)).toEqual([
    "/compact",
    "Pick up where we left off",
  ]);
  // A `/compact` of its own, with instructions or not, isn't compacted first.
  onSend.mockClear();
  await send("/compact keep the API notes");
  expect(onSend.mock.calls.map(([text]) => text)).toEqual(["/compact keep the API notes"]);

  onSend.mockClear();
  act(() => toggle().click());
  expect(toggle().getAttribute("aria-pressed")).toBe("false");
  expect(toggle().textContent).toContain("Keep");
  await send("Keep going");
  expect(onSend.mock.calls.map(([text]) => text)).toEqual(["Keep going"]);

  // Another model doesn't share the cache either, so the offer stays.
  const menu = document.getElementById(
    document.querySelector('[aria-label="Model: Claude Opus 5.5"]')!.getAttribute("popovertarget")!,
  )!;
  await act(async () =>
    [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find((m) => m.textContent?.startsWith("Claude Sonnet 5.5"))!
      .click(),
  );
  expect(document.querySelector('[aria-label="Model: Claude Sonnet 5.5"]')).not.toBeNull();
  expect(toggle()).not.toBeNull();
});

test("an open thread's new Access goes to the running run at once", async () => {
  const onPermission = vi.fn();
  render(
    <Composer
      backend="claude"
      started={{ model: "claude-opus-5-5", effort: "xhigh", permission: "manual" }}
      onSend={async () => undefined}
      onPermission={onPermission}
    />,
  );
  const pick = async (label: string, option: string) => {
    const control = document.querySelector(`[aria-label="${label}"]`)!;
    const menu = document.getElementById(control.getAttribute("popovertarget")!)!;
    const item = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((m) =>
      m.textContent?.startsWith(option),
    )!;
    await act(async () => item.click());
  };
  await pick("Access: Supervised", "Supervised");
  expect(onPermission).not.toHaveBeenCalled();
  await pick("Access: Supervised", "Full access");
  expect(onPermission).toHaveBeenCalledExactlyOnceWith("bypass");
  // Back again before the run reports the switch: the run must hear it too.
  await pick("Access: Full access", "Supervised");
  expect(onPermission).toHaveBeenLastCalledWith("manual");
});

test("another provider's model moves an open thread there, with every option and the account", async () => {
  const onSend = vi.fn(async () => undefined);
  render(
    <Composer
      backend="claude"
      started={{ model: "claude-opus-5-5", effort: "xhigh", permission: "plan" }}
      onSend={onSend}
    />,
  );
  const control = (label: string) => document.querySelector(`[aria-label="${label}"]`);
  const menu = document.getElementById(
    control("Model: Claude Opus 5.5")!.getAttribute("popovertarget")!,
  )!;
  expect(menu.querySelector<HTMLButtonElement>('button[aria-label="Codex"]')!.disabled).toBe(false);
  act(() => menu.querySelector<HTMLButtonElement>('button[aria-label="Codex"]')!.click());
  const astra = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((m) =>
    m.textContent?.startsWith("GPT-6 Astra"),
  )!;
  await act(async () => astra.click());
  // Codex has no Plan, so Plan becomes Auto-accept edits.
  expect(control("Access: Plan")).toBeNull();
  type("Carry on");
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click(),
  );
  expect(onSend).toHaveBeenCalledWith(
    "Carry on",
    {
      model: "gpt-6-astra",
      effort: "xhigh",
      permission: "edit",
      account: { kind: "subscription", backend: "codex" },
    },
    [],
    [],
  );
});

// The musing row: what stands for the agent's next step while nothing is in flight, a running
// "Working" line of its own rather than a fold's header.
const musingRow = () =>
  [...document.querySelectorAll('[role="log"] [data-index]')].find((r) =>
    [...r.querySelectorAll("[data-slot=trace-line][data-status=running]")].some(
      (line) => !line.closest("summary") && line.textContent === "Working",
    ),
  );

test("until its transcript loads, only a chat that just started shows its first message, with the loader", async () => {
  fakeBridge(8);
  // The transcript is still on its way.
  window.parallax.request = vi.fn(() => new Promise<never>(() => {}));
  render(<AgentChat hostId="local" runId={runId} prompt="Add a README" />);
  await settle();
  // Its first message alone would show as all the thread holds.
  expect(transcriptText()).toBe("");
  expect(document.body.textContent).toContain("Loading…");
  act(() => unmount());

  render(<AgentChat hostId="local" runId={runId} prompt="Add a README" going />);
  await settle();
  expect(document.querySelector('[role="log"] .bg-selected')!.textContent).toBe("Add a README");
  expect(musingRow()!.textContent).toBe("Working");
});

test("in a fork, only a turn that ended past the copied history offers Fork, at that turn", async () => {
  window.parallax = {
    connectionState: async () => ({ status: "connecting" as const }),
    onConnectionState: () => () => {},
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const copiedAt = "2026-10-04T10:00:00.000Z";
  const rows: Item[] = [
    { kind: "user", key: "p", text: "Plan it", at: copiedAt },
    { kind: "tool", key: "t1", callId: "1", name: "Bash", status: "ok", at: copiedAt },
    { kind: "assistant", key: "a1", text: "Planned", at: copiedAt },
    { kind: "end", key: "e1", outcome: { status: "completed" }, at: copiedAt },
    { kind: "user", key: "f", text: "Build it", turnId: "turn-2", at: "2026-10-04T10:05:00Z" },
    { kind: "assistant", key: "a2", text: "Built", at: "2026-10-04T10:06:00Z" },
    { kind: "user", key: "g", text: "Ship it", turnId: "turn-3", at: "2026-10-04T10:07:00Z" },
  ];
  const onFork = vi.fn(async () => undefined);
  const run = { id: "fork", status: "running", backend: "claude" } as AgentRun;
  render(
    <ForkContext value={{ hostId: "local", run, onFork }}>
      <TranscriptView rows={rows} sent={new Map()} live copiedAt={copiedAt} />
    </ForkContext>,
  );

  const forks = () => [...document.querySelectorAll('button[aria-label="Fork from here"]')];
  // The prompt and the last reply of the turn that ended offer it, at that turn.
  expect(forks().map((b) => b.closest(".group\\/prompt")!.textContent)).toEqual([
    expect.stringContaining("Build it"),
    expect.stringContaining("Built"),
  ]);
  // Prompts and replies show when they were sent, but the copied ones' time is the fork's.
  expect(
    [...document.querySelectorAll("time")].map((t) => t.closest(".group\\/prompt")!.textContent),
  ).toEqual([
    expect.stringContaining("Build it"),
    expect.stringContaining("Built"),
    expect.stringContaining("Ship it"),
  ]);
  // happy-dom has no popovers: the Fork menus get the event a browser sends as one opens.
  act(() => {
    for (const menu of document.querySelectorAll('[role="menu"][aria-label="Fork"]'))
      menu.dispatchEvent(Object.assign(new Event("beforetoggle"), { newState: "open" }));
  });
  const keep = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
    b.textContent?.startsWith("Keep"),
  )!;
  await act(async () => keep.click());
  expect(onFork).toHaveBeenCalledWith("turn-2", {});
});
test("a hidden update draws nothing, while the agent's reply to it shows and keeps its turn (PLX-1247)", () => {
  window.parallax = {
    connectionState: async () => ({ status: "connecting" as const }),
    onConnectionState: () => () => {},
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const rows: Item[] = [
    { kind: "user", key: "p", text: "Open the PR", turnId: "turn-1" },
    { kind: "assistant", key: "a1", text: "Opened" },
    { kind: "end", key: "e1", outcome: { status: "completed" } },
    { kind: "user", key: "u", text: "A check failed", turnId: "turn-2", wake: true, hidden: true },
    { kind: "assistant", key: "a2", text: "Fixed the check" },
    { kind: "end", key: "e2", outcome: { status: "completed" } },
  ];
  const onFork = vi.fn(async () => undefined);
  const run = { id: "run", status: "completed", backend: "claude" } as AgentRun;
  render(
    <ForkContext value={{ hostId: "local", run, onFork }}>
      <TranscriptView rows={rows} sent={new Map()} live={false} />
    </ForkContext>,
  );
  expect(document.body.textContent).not.toContain("A check failed");
  expect(document.body.textContent).not.toContain("From Parallax");
  expect(document.body.textContent).toContain("Fixed the check");
  // The update's turn is still there for its reply's Fork.
  const forks = [...document.querySelectorAll('button[aria-label="Fork from here"]')];
  expect(forks.map((b) => b.closest(".group\\/prompt")!.textContent)).toEqual([
    expect.stringContaining("Open the PR"),
    expect.stringContaining("Opened"),
    expect.stringContaining("Fixed the check"),
  ]);
});

test("opening a full transcript waits for layout before loading history (PLX-1937)", async () => {
  const older = vi.fn();
  const rows: Item[] = [{ kind: "assistant", key: "a", text: "The newest reply." }];
  render(<TranscriptView rows={rows} sent={new Map()} live={false} onNearTop={older} />);
  const log = document.querySelector<HTMLElement>('[role="log"]')!;
  // Following the end of the estimated rows still leaves the top within a screen.
  let height = 2152;
  Object.defineProperties(log, {
    clientHeight: { value: 1440 },
    scrollHeight: { get: () => height },
  });
  const scroll = (top: number) =>
    act(() => {
      log.scrollTop = top;
      log.dispatchEvent(new Event("scroll"));
    });
  scroll(height - log.clientHeight);
  // The replies grow before the virtualizer finishes scrolling to their end.
  height = 2705;
  scroll(log.scrollTop);
  scroll(height - log.clientHeight);
  await settle();
  expect(older).not.toHaveBeenCalled();

  // A jump or restored position can scroll without a wheel or key event.
  scroll(250);
  expect(older).toHaveBeenCalled();
});

test("a transcript left open loads ahead of the reader, and further once they scroll up (PLX-1979)", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const older = vi.fn();
    const rows: Item[] = [{ kind: "assistant", key: "a", text: "The newest reply." }];
    render(<TranscriptView rows={rows} sent={new Map()} live={false} onNearTop={older} />);
    const log = document.querySelector<HTMLElement>('[role="log"]')!;
    Object.defineProperties(log, {
      clientHeight: { value: 100 },
      scrollHeight: { value: 400, configurable: true },
    });
    const scroll = (top: number) =>
      act(() => {
        log.scrollTop = top;
        log.dispatchEvent(new Event("scroll"));
      });
    scroll(300);
    await settle();
    expect(older).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1000));
    expect(older).toHaveBeenLastCalledWith(true);

    // Within a screen of the top, a failure is worth saying.
    scroll(50);
    expect(older).toHaveBeenLastCalledWith(false);

    // Not at the end of a transcript that short, which the reader only follows.
    Object.defineProperty(log, "scrollHeight", { value: 150 });
    scroll(50);
    expect(older).toHaveBeenLastCalledWith(true);
  } finally {
    vi.useRealTimers();
  }
});

test("jumping to an earlier prompt loads history even close to the end (PLX-1937)", async () => {
  const older = vi.fn();
  const rows: Item[] = [
    { kind: "user", key: "first", text: "First" },
    { kind: "user", key: "last", text: "Last" },
  ];
  render(<TranscriptView rows={rows} sent={new Map()} live={false} onNearTop={older} />);
  const log = document.querySelector<HTMLElement>('[role="log"]')!;
  Object.defineProperties(log, {
    clientHeight: { value: 1440 },
    scrollHeight: { value: 1485 },
  });
  log.scrollTop = 45;
  act(() => void log.dispatchEvent(new Event("scroll")));
  await settle();
  expect(log.scrollTop).toBe(45);
  expect(older).not.toHaveBeenCalled();

  const first = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Go to prompt 1: First"]',
  )!;
  act(() => first.click());
  expect(log.scrollTop).toBe(16);
  act(() => void log.dispatchEvent(new Event("scroll")));
  expect(older).toHaveBeenCalled();
});

test("a page that still cannot scroll after layout loads more history (PLX-1937)", async () => {
  const older = vi.fn();
  const rows: Item[] = [{ kind: "assistant", key: "a", text: "A short reply." }];
  render(<TranscriptView rows={rows} sent={new Map()} live={false} onNearTop={older} />);
  await settle();
  expect(older).toHaveBeenCalled();
});

test("scrolling up from the end, however little, stops following until it scrolls back down (PLX-1031)", () => {
  window.parallax = {
    connectionState: async () => ({ status: "connecting" as const }),
    onConnectionState: () => () => {},
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const rows: Item[] = [
    { kind: "user", key: "p", text: "Explain it" },
    { kind: "assistant", key: "a1", text: "It works like this." },
  ];
  const root = render(<TranscriptView rows={rows} sent={new Map()} live={false} />);
  // happy-dom lays nothing out: the list's heights and position, as a browser would have them.
  const log = document.querySelector<HTMLElement>('[role="log"]')!;
  let height = 1000;
  let top = 0;
  Object.defineProperties(log, {
    scrollHeight: { get: () => height },
    clientHeight: { get: () => 300 },
    scrollTop: {
      get: () => top,
      set: (v: number) => {
        top = v;
      },
    },
  });
  const scroll = (deltaY: number, to: number) =>
    act(() => {
      log.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
      top = to;
      log.dispatchEvent(new Event("scroll"));
    });
  // An update the list re-renders for, which grows it.
  const update = () => {
    height += 100;
    rows.push({ kind: "assistant", key: `a${rows.length}`, text: "More." });
    act(() => root.render(<TranscriptView rows={[...rows]} sent={new Map()} live={false} />));
  };

  scroll(5, 700);
  // A scroll up that a box in it takes, such as a tool's output, leaves it following.
  const box = log.appendChild(document.createElement("div"));
  box.style.overflowY = "auto";
  Object.defineProperties(box, {
    scrollHeight: { get: () => 400 },
    clientHeight: { get: () => 200 },
    scrollTop: { get: () => 100 },
  });
  act(() => {
    box.dispatchEvent(new WheelEvent("wheel", { deltaY: -5, bubbles: true }));
  });
  update();
  expect(top).toBe(height);
  scroll(5, height - 300);
  // 5px up from the end, an update leaves it where the user put it.
  scroll(-5, 695);
  update();
  expect(top).toBe(695);
  // Back down near the end, it follows again.
  scroll(5, height - 300 - 10);
  update();
  expect(top).toBe(height);
});
test("a tool named like an object's own property, or a status from a newer plxd, is read as any other", () => {
  const tool: Item = { kind: "tool", key: "t", callId: "1", name: "constructor", input: {} };
  render(<RowView row={tool} live open={false} onToggle={() => {}} />);
  expect(said()).toBe("Running");
  act(() => unmount());
  render(<RowView row={{ ...tool, status: "ok" }} live open={false} onToggle={() => {}} />);
  expect(said()).toBe("Succeeded");
  act(() => unmount());
  // A status from a newer plxd reads as no result, rather than breaking the row.
  row({ ...tool, status: "cancelled" as AgentToolStatus });
  expect(said()).toBe("No result");
});
test("a message a finished run couldn't take goes back in the box", async () => {
  const send = async (text: string) => {
    type(text);
    await act(async () => {
      composer().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await settle();
  };
  // plxd answers with the run its CLI failed to start again, and no turn follows.
  fakeBridge(8, { sent: { status: "failed", error: "the CLI didn't start" } });
  await renderChat();
  await send("Also mention the tests.");
  expect(composer().textContent).toBe("Also mention the tests.");
  expect(transcriptText()).not.toContain("Also mention the tests.");
});

test("a message of images alone still shows the threads it attached", () => {
  window.parallax = {
    connectionState: async () => ({ status: "connecting" as const }),
    onConnectionState: () => () => {},
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const state = {
    ...emptyThreads,
    threads: [{ id: "t", title: "Attached thread", repo: "r", createdAt: "2026-10-04T10:00:00Z" }],
  } as ThreadsState;
  const rows: Item[] = [{ kind: "user", key: "p", text: "", images: ["i"], threads: ["t"] }];
  render(
    <ThreadLinksContext value={{ hostId: "local", state, open: () => {} }}>
      <TranscriptView rows={rows} sent={new Map()} live={false} />
    </ThreadLinksContext>,
  );
  expect(document.querySelector('[title="Open Attached thread"]')).not.toBeNull();
});
