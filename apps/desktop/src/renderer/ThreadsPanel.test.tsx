// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge, SubscriptionMessage } from "../preload/bridge";
import type {
  AgentRun,
  ContextFile,
  InboxItem,
  Orchestrator,
  Question,
} from "../protocol/generated/protocol";
import { useOrchestratorContext } from "./ContextPanel";
import { useInbox, waitsOnAnswer } from "./Inbox";
import { ThreadQuestion, ThreadsPanel, waitingCount } from "./ThreadsPanel";
import type { Item } from "./transcript";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// happy-dom has no popovers.
HTMLElement.prototype.showPopover = () => {};
HTMLElement.prototype.hidePopover = () => {};

const at = "2026-10-04T12:00:00Z";
const file = (path: string, modifiedAt = at): ContextFile => ({ path, size: 10, modifiedAt });
const run = (id: string, more: Partial<AgentRun> = {}): AgentRun =>
  ({
    id,
    project: "o-1",
    prompt: id,
    policy: "workspaceWrite",
    status: "completed",
    backend: "claude",
    accountId: "a-1",
    createdAt: at,
    updatedAt: at,
    ...more,
  }) as AgentRun;
const item = (id: string, runId: string, kind: InboxItem["kind"], text: string): InboxItem =>
  ({ id, run: runId, kind, text, createdAt: at }) as InboxItem;

let unmount = () => {};
afterEach(() => act(() => unmount()));

async function render(node: React.ReactNode) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(node));
  unmount = () => {
    root.unmount();
    document.body.innerHTML = "";
  };
  for (let i = 0; i < 10; i++) await act(async () => {});
}

test("the context files follow the orchestrator's own events", async () => {
  let listener: (message: SubscriptionMessage) => void = () => {};
  const subscribe = vi.fn<ParallaxBridge["subscribe"]>((_host, _params, heard) => {
    listener = heard;
    return () => {};
  });
  window.parallax = {
    request: async (_host: string, method: string) =>
      method === "agent/list"
        ? { logId: "log-1", result: { runs: [], seq: 7 } }
        : { logId: "log-1", result: { files: [file("notes.md")] } },
    subscribe,
    connectionState: async () => ({ status: "connected", plxd: "", protocol: 1, capabilities: {} }),
    onConnectionState: () => () => {},
  } as Partial<ParallaxBridge> as ParallaxBridge;
  function Files() {
    const { files, error } = useOrchestratorContext("local", "o-1", true);
    return <p>{error ?? files.map((f) => `${f.path} ${f.modifiedAt}`).join(", ")}</p>;
  }
  await render(<Files />);

  // plxd refuses `shell` without `project` (PLX-1340).
  expect(subscribe.mock.calls[0]?.[1]).toEqual({
    after: 7,
    project: "o-1",
    shell: true,
    logId: "log-1",
  });
  const later = "2026-10-04T12:05:00Z";
  act(() =>
    listener({
      type: "event",
      event: {
        subscription: "s-1",
        seq: 8,
        time: later,
        project: "o-1",
        event: { kind: "context.changed", file: file("notes.md", later) },
      },
    } as SubscriptionMessage),
  );
  expect(document.body.textContent).toBe(`notes.md ${later}`);
});

const orchestrator = { id: "o-1", name: "ember", repoPath: "/repo", run: "k" } as Orchestrator;
const runs = [
  run("k"),
  run("asks", { status: "running" }),
  // Its newest inbox item is from the turn before this one.
  run("works", { status: "running", branch: "parallax/works" }),
  run("broke", { status: "failed" }),
  run("unread", { diff: { commit: "c", files: 2, insertions: 96, deletions: 12 } }),
  run("read", { pullRequests: ["https://github.com/o/r/pull/41"] }),
];
const items = [
  item("i-1", "asks", "needsYou", 'asks: "Which date format?"'),
  { ...item("i-2", "works", "done", "works: finished the first pass"), seenAt: at },
  item("i-3", "broke", "failed", "broke: tests failed"),
  item("i-4", "unread", "done", "unread: done"),
  { ...item("i-5", "read", "done", "read: done"), seenAt: at },
];

/** The tab over `runs`, with a spy for each thing it can do. */
async function threads({ questions = [] }: { questions?: Question[] } = {}) {
  const spies = {
    seen: vi.fn(async () => {}),
    answer: vi.fn(async () => undefined as string | undefined),
    onOpen: vi.fn(),
    onAnswered: vi.fn(),
  };
  const agents = { runs, waiting: {}, asks: {} };
  const inbox = {
    items,
    questions,
    landings: [],
    seen: spies.seen,
    answer: spies.answer,
    land: vi.fn(),
  };
  let set: (props: { openId?: string; reveal?: object }) => void = () => {};
  function Panel() {
    const [props, setProps] = useState<{ openId?: string; reveal?: object }>({});
    set = setProps;
    return (
      <>
        <ThreadsPanel
          orchestrator={orchestrator}
          agents={agents}
          inbox={inbox}
          answerable={questions.length > 0}
          onOpen={spies.onOpen}
          {...props}
        />
        {props.openId && (
          <ThreadQuestion runId={props.openId} inbox={inbox} onAnswered={spies.onAnswered} />
        )}
      </>
    );
  }
  await render(<Panel />);
  return {
    ...spies,
    waiting: waitingCount(orchestrator, agents, inbox),
    set: (props: { openId?: string; reveal?: object }) => act(async () => set(props)),
  };
}
const section = (label: string) =>
  document.querySelector(`section[aria-label="${label}"]`)?.textContent;
const listed = () =>
  [...document.querySelectorAll("[data-thread] [data-title]")].map((e) => e.textContent);
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === name || b.textContent?.startsWith(name),
  )!;
const click = (element: HTMLElement) => act(async () => element.click());
const type = (label: string, text: string) =>
  act(async () => {
    const box = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[aria-label="${label}"]`,
    )!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("the tab lists each child under what the user does about it, with the finished ones they opened folded", async () => {
  const { onOpen, seen, waiting } = await threads();
  // The failure isn't waiting on them, so the tab's count is what Needs you holds.
  expect(waiting).toBe(1);
  expect(section("Needs you")).toContain("asks");
  expect(section("Failed")).toContain("tests failed");
  expect(section("Working")).toContain("parallax/works");
  expect(section("Working")).not.toContain("finished the first pass");
  expect(section("To review")).toContain("+96 −12");
  // The orchestrator starts its threads, so nothing here does.
  expect(document.querySelector('[aria-label="Start a thread"]')).toBeNull();
  // The orchestrator's own run isn't one of them.
  expect(listed().toSorted()).toEqual(["asks", "broke", "unread", "works"]);
  await click(document.querySelector<HTMLElement>('section[aria-label="Earlier"] h3 button')!);
  expect(section("Earlier")).toContain("#41");

  // Opening a finish marks what it reported read.
  await click(button("unread"));
  expect(onOpen).toHaveBeenCalledWith("unread");
  expect(seen).toHaveBeenCalledWith(["i-4"]);
});

test("a thread that waits for a secret needs the user, as its card in the sidebar says (0113)", async () => {
  const secret = {
    kind: "secret",
    key: "s",
    request: { requestId: "s-1", label: "Deploy token", reason: "To deploy." },
  } as Item;
  const agents = { runs, waiting: { works: [] }, asks: { works: [secret] } };
  const inbox = {
    items,
    questions: [],
    landings: [],
    seen: vi.fn(),
    answer: vi.fn(),
    land: vi.fn(),
  };
  await render(
    <ThreadsPanel
      orchestrator={orchestrator}
      agents={agents}
      inbox={inbox}
      answerable={false}
      onOpen={() => {}}
    />,
  );
  expect(section("Needs you")).toContain("worksNeeds you");
  expect(section("Needs you")).toContain("Deploy token");
  expect(section("Working")).toBeUndefined();
  expect(waitingCount(orchestrator, agents, inbox)).toBe(2);
});

test("opening a thread reads what only had to be looked at, not what still waits on an answer", () => {
  const landing = item("l", "a", "needsYou", "a: conflicts with the integration branch again");
  const asked = item("q", "a", "needsYou", 'a: asks "Which?", went on assuming "This."');
  const question = { id: "q-1", run: "a", question: "Which?", status: "escalated" } as Question;
  expect(waitsOnAnswer(landing, [], 0)).toBe(false);
  expect(waitsOnAnswer(landing, [], 1)).toBe(true);
  expect(waitsOnAnswer(asked, [], 0)).toBe(true);
  expect(waitsOnAnswer(asked, [question], 0)).toBe(true);
  expect(waitsOnAnswer(asked, [{ ...question, status: "answered" }], 0)).toBe(false);
  expect(waitsOnAnswer(item("d", "a", "done", "a: done"), [], 1)).toBe(false);
});

test("an item plxd or another window marks seen is read here too", async () => {
  let listener: (message: SubscriptionMessage) => void = () => {};
  window.parallax = {
    platform: "darwin",
    request: async () => ({
      result: {
        items: [item("i-1", "a", "needsYou", "a: waiting"), item("i-2", "a", "done", "a")],
      },
    }),
    subscribe: (_host: string, _params: unknown, heard: typeof listener) => {
      listener = heard;
      return () => {};
    },
    connectionState: async () => ({ status: "connected" }),
    onConnectionState: () => () => {},
  } as unknown as ParallaxBridge;
  function Unread() {
    const inbox = useInbox("local", "o-1", true, false);
    return inbox.items
      .filter((i) => !i.seenAt)
      .map((i) => i.id)
      .join(" ");
  }
  await render(<Unread />);
  expect(document.body.textContent).toBe("i-1 i-2");
  const seen = { ...item("i-1", "a", "needsYou", "a: waiting"), seenAt: at };
  await act(async () =>
    listener({
      type: "event",
      event: {
        subscription: "s",
        seq: 9,
        time: at,
        project: "o-1",
        event: { kind: "inbox.seen", items: [seen] },
      },
    }),
  );
  expect(document.body.textContent).toBe("i-2");
});

test("search and the filter narrow the list, opening every group, and Clear brings it back", async () => {
  await threads();
  // A pull request's number finds a thread in the folded group.
  await type("Search threads", "#41");
  expect(listed()).toEqual(["read"]);
  await type("Search threads", "nothing like this");
  expect(listed()).toEqual([]);
  await click(
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Clear search")!,
  );
  expect(listed()).toHaveLength(4);

  const option = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((o) =>
      o.textContent?.startsWith(name),
    )!;
  await click(option("Earlier"));
  expect(listed()).toEqual(["read"]);
  expect(button("Filter threads: Earlier")).toBeDefined();
  // A group folds here too, on its own: cleared, the list is as it was.
  await click(document.querySelector<HTMLElement>('[data-group="resolved"]')!);
  expect(listed()).toEqual([]);
  await click(option("All threads"));
  expect(listed()).toEqual(["asks", "works", "broke", "unread"]);
});

test("a child's question is answered in place, with its own pick or the user's words", async () => {
  const { answer, onOpen } = await threads({
    questions: [
      {
        id: "q-1",
        run: "asks",
        question: "Which date format?",
        assumption: "ISO 8601",
        status: "assumed",
      } as unknown as Question,
    ],
  });
  expect(section("Needs you")).toContain("Which date format?");
  await click(button("ISO 8601"));
  await type("Answer: Which date format?", "RFC 3339");
  // A search that hides the row, or its group folded, keeps what's typed.
  await type("Search threads", "nothing like it");
  expect(listed()).toEqual([]);
  await click(button("Clear search"));
  await click(button("Needs you"));
  await click(button("Needs you"));
  await click(button("Send answer"));
  expect(answer.mock.calls.map((call) => (call as unknown[]).at(-1))).toEqual([
    "ISO 8601",
    "RFC 3339",
  ]);
  expect(onOpen).not.toHaveBeenCalled();
});

test("arrow keys move through the threads, and the search box is over the first", async () => {
  await threads();
  const focused = () => document.activeElement?.querySelector("[data-title]")?.textContent;
  const press = (key: string) =>
    act(
      async () =>
        void document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        ),
    );
  act(() => document.querySelector<HTMLElement>("[data-thread]")!.focus());
  expect(focused()).toBe("asks");
  await press("ArrowDown");
  expect(focused()).toBe("works");
  await press("ArrowUp");
  await press("ArrowUp");
  expect(document.activeElement!.getAttribute("aria-label")).toBe("Search threads");
});

const asksDate = {
  id: "q-1",
  run: "asks",
  question: "Which date format?",
  assumption: "ISO 8601",
  status: "assumed",
} as unknown as Question;

test("an open thread's question is answered over its composer, with what was typed in the list", async () => {
  const { answer, onAnswered, set } = await threads({ questions: [asksDate] });
  await type("Answer: Which date format?", "RFC 3339");
  await set({ openId: "asks" });
  const open = document.querySelector<HTMLElement>('section[aria-label="Question"]')!;
  expect(open.textContent).toContain("Which date format?");
  expect(open.querySelector("input")!.value).toBe("RFC 3339");
  await click(open.querySelector<HTMLElement>('[aria-label="Send answer"]')!);
  expect(answer).toHaveBeenCalledWith(items[0], asksDate, "RFC 3339");
  expect(onAnswered).toHaveBeenCalled();
  expect(open.querySelector("input")!.value).toBe("");
  // A thread with nothing to answer shows nothing.
  await set({ openId: "works" });
  expect(document.querySelector('section[aria-label="Question"]')).toBeNull();
});

test("back from a thread, focus is on its row, or on its group once that folds it away", async () => {
  const { set } = await threads();
  const blur = () => act(() => (document.activeElement as HTMLElement).blur());
  await set({ openId: "works" });
  blur();
  await set({});
  expect(document.activeElement?.getAttribute("data-thread")).toBe("works");
  await set({ openId: "read" });
  blur();
  await set({});
  expect(document.activeElement?.getAttribute("data-group")).toBe("resolved");
});

test("the chat's count of threads shows those it counts, past a search and a fold", async () => {
  const { set } = await threads();
  await click(document.querySelector<HTMLElement>('[data-group="waiting"]')!);
  await type("Search threads", "broke");
  expect(listed()).toEqual(["broke"]);
  await set({ reveal: {} });
  expect(listed()).toEqual(["asks", "works", "broke", "unread"]);
  expect(document.activeElement?.getAttribute("data-thread")).toBe("asks");
});

test("the chat's count takes focus once, not again when the list next shows", async () => {
  const onRevealed = vi.fn();
  const panel = (key: string, reveal?: object) => (
    <ThreadsPanel
      key={key}
      orchestrator={orchestrator}
      agents={{ runs, waiting: {}, asks: {} }}
      inbox={{ items, questions: [], landings: [], seen: vi.fn(), answer: vi.fn(), land: vi.fn() }}
      answerable={false}
      onOpen={() => {}}
      reveal={reveal}
      onRevealed={onRevealed}
    />
  );
  await render(panel("a", {}));
  expect(document.activeElement?.getAttribute("data-thread")).toBe("asks");
  expect(onRevealed).toHaveBeenCalledTimes(1);
  act(() => (document.activeElement as HTMLElement).blur());
  await render(panel("b"));
  expect(document.activeElement).toBe(document.body);
});

test("answering a finished thread's question leaves focus on the group it folds into", async () => {
  const ended = [run("k"), run("asks")];
  function Panel() {
    const [read, setRead] = useState(false);
    const [asked] = items;
    return (
      <ThreadsPanel
        orchestrator={orchestrator}
        agents={{ runs: ended, waiting: {}, asks: {} }}
        inbox={{
          items: [{ ...asked!, ...(read && { seenAt: at }) }],
          questions: [read ? { ...asksDate, status: "answered" } : asksDate],
          seen: async () => {},
          answer: async () => {
            setRead(true);
            return undefined;
          },
          landings: [],
          land: async () => undefined,
        }}
        answerable
        onOpen={() => {}}
      />
    );
  }
  await render(<Panel />);
  await type("Answer: Which date format?", "RFC 3339");
  act(() => document.querySelector<HTMLElement>('[aria-label="Send answer"]')!.focus());
  await click(document.querySelector<HTMLElement>('[aria-label="Send answer"]')!);
  await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  expect(document.activeElement?.getAttribute("data-group")).toBe("resolved");
});
