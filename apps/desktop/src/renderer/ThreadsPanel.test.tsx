// @vitest-environment happy-dom
import { act } from "react";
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
import { ThreadsPanel, waitingCount } from "./ThreadsPanel";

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
async function threads({
  questions = [],
  start = vi.fn(async () => undefined as string | undefined),
}: {
  questions?: Question[];
  start?: (runId: string, text: string) => Promise<string | undefined>;
} = {}) {
  const spies = {
    start,
    seen: vi.fn(async () => {}),
    answer: vi.fn(async () => undefined as string | undefined),
    onOpen: vi.fn(),
  };
  const agents = { runs, waiting: {}, start };
  const inbox = { items, questions, seen: spies.seen, answer: spies.answer };
  await render(
    <ThreadsPanel
      orchestrator={orchestrator}
      agents={agents}
      inbox={inbox}
      answerable={questions.length > 0}
      onOpen={spies.onOpen}
    />,
  );
  return { ...spies, waiting: waitingCount(orchestrator, agents, inbox) };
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
  expect(waiting).toBe(2);
  expect(section("Needs you")).toContain("asks");
  expect(section("Needs you")).toContain("tests failed");
  expect(section("Working")).toContain("parallax/works");
  expect(section("Working")).not.toContain("finished the first pass");
  expect(section("To review")).toContain("+96 −12");
  // The orchestrator's own run isn't one of them.
  expect(listed().toSorted()).toEqual(["asks", "broke", "unread", "works"]);
  await click(document.querySelector<HTMLElement>('section[aria-label="Earlier"] h3 button')!);
  expect(section("Earlier")).toContain("#41");

  // Opening a finish marks what it reported read.
  await click(button("unread"));
  expect(onOpen).toHaveBeenCalledWith("unread");
  expect(seen).toHaveBeenCalledWith(["i-4"]);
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

test("the pencil starts a thread, and a failed start keeps the task to try again as the same run", async () => {
  const start = vi
    .fn<(runId: string, text: string) => Promise<string | undefined>>()
    .mockResolvedValueOnce("The repository is gone.")
    .mockResolvedValue(undefined);
  await threads({ start });
  await click(button("Start a thread"));
  const box = () =>
    document.querySelector<HTMLTextAreaElement>('textarea[aria-label="New thread\'s task"]');
  await type("New thread's task", "Bump the version");
  await click(document.querySelector<HTMLElement>('button[type="submit"]')!);
  expect(box()!.value).toBe("Bump the version");
  await click(document.querySelector<HTMLElement>('button[type="submit"]')!);
  expect(box()).toBeNull();
  expect(start.mock.calls[0]![1]).toBe("Bump the version");
  expect(start.mock.calls[1]).toEqual(start.mock.calls[0]);
});
