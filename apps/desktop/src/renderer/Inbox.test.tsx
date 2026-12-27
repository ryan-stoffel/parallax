// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge, SubscriptionMessage } from "../preload/bridge";
import type {
  InboxItem,
  Landing,
  LandingStatus,
  Orchestrator,
} from "../protocol/generated/protocol";
import { useInbox, type InboxView } from "./Inbox";
import { OrchestratorPane } from "./settings/OrchestratorSettings";
import type { ThreadsView } from "./threads";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const at = "2026-10-04T12:00:00Z";
const item = (id: string, run: string): InboxItem => ({
  id,
  run,
  kind: "needsYou",
  text: `${run}: ready to land, waiting for your approval`,
  createdAt: at,
});
const landing = (runId: string, status: LandingStatus): Landing => ({
  runId,
  orchestrator: "o-1",
  status,
  queuedAt: at,
});

// A plxd with two children that wait to land.
let landings: Landing[];
let request: ReturnType<typeof vi.fn>;
let listener: (message: SubscriptionMessage) => void;
const calls = (method: string) =>
  request.mock.calls.filter(([, m]) => m === method).map(([, , params]) => params as object);
const send = (event: object) =>
  act(async () =>
    listener({
      type: "event",
      event: { subscription: "s", seq: 8, time: at, project: "o-1", event },
    } as SubscriptionMessage),
  );

let unmount = () => {};
beforeEach(() => {
  landings = [landing("a", "waiting"), landing("b", "waiting")];
  request = vi.fn(async (_host: string, method: string, params: { runId?: string }) => {
    if (method === "inbox/list")
      return { logId: "l", result: { items: [item("i-a", "a"), item("i-b", "b")], seq: 7 } };
    if (method === "land/list") return { result: { landings } };
    const status = method === "land/approve" ? "queued" : "sentBack";
    if (method.startsWith("land/")) {
      if (landings.find((l) => l.runId === params.runId)?.status !== "waiting")
        return { error: { code: -32000, message: "it isn't waiting for approval" } };
      landings = landings.map((l) => (l.runId === params.runId ? { ...l, status } : l));
      return { result: { landing: landings.find((l) => l.runId === params.runId) } };
    }
    return { result: {} };
  });
  window.parallax = {
    request: request as never,
    subscribe: (_host, _params, heard) => ((listener = heard), () => {}),
    connectionState: async () => ({
      status: "connected",
      plxd: "",
      protocol: 1,
      capabilities: { inbox: {}, integrationBranch: {}, landing: {}, landList: {} },
    }),
    onConnectionState: () => () => {},
  } as Partial<ParallaxBridge> as ParallaxBridge;
});
afterEach(() => act(() => unmount()));

async function render(node: React.ReactNode) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  unmount = () => {
    root.unmount();
    document.body.innerHTML = "";
  };
  await act(async () => root.render(node));
  for (let i = 0; i < 10; i++) await act(async () => {});
}

test("a landing answered here or on another device stops waiting", async () => {
  let view!: InboxView;
  function Probe() {
    view = useInbox("local", "o-1", true, false, true);
    return null;
  }
  await render(<Probe />);
  const waiting = () => view.landings.filter((l) => l.status === "waiting").map((l) => l.runId);
  expect(waiting()).toEqual(["a", "b"]);

  await act(async () => expect(await view.land("a")).toBeUndefined());
  expect(calls("land/approve")).toEqual([{ runId: "a" }]);
  expect(waiting()).toEqual(["b"]);

  // The phone sends b back, and plxd says its item is seen.
  landings = [landing("a", "landed"), landing("b", "sentBack")];
  await send({ kind: "inbox.seen", items: [{ ...item("i-b", "b"), seenAt: at }] });
  expect(waiting()).toEqual([]);
  expect(view.items.map((i) => i.seenAt)).toEqual([undefined, at]);
  await act(async () => expect(await view.land("b", "Say why.")).toMatch("isn't waiting"));
  expect(calls("land/sendBack")).toEqual([{ runId: "b", text: "Say why." }]);
});

test("an answer that ends after another orchestrator was opened leaves that one's landings", async () => {
  let view!: InboxView;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const answer = request.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
  request.mockImplementation(async (host, method, params) => {
    if (method === "land/sendBack") await held;
    if (method === "land/list" && params.orchestrator === "o-2")
      return { result: { landings: [{ ...landing("c", "waiting"), orchestrator: "o-2" }] } };
    return answer(host, method, params);
  });
  function Probe({ id }: { id: string }) {
    view = useInbox("local", id, true, false, true);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  unmount = () => root.unmount();
  const show = async (id: string) => {
    await act(async () => root.render(<Probe id={id} />));
    for (let i = 0; i < 10; i++) await act(async () => {});
  };
  await show("o-1");
  const sent = view.land("a", "Say why.");
  await show("o-2");
  expect(view.landings.map((l) => l.runId)).toEqual(["c"]);
  await act(async () => {
    release();
    await sent;
  });
  expect(view.landings.map((l) => l.runId)).toEqual(["c"]);
});

test("Land automatically offers to land what already waits, and never does on its own", async () => {
  const pane = (autoLand: boolean) => (
    <OrchestratorPane
      hostId="local"
      orchestrator={{ id: "o-1", name: "ember", repoPath: "/repo", autoLand } as Orchestrator}
      view={{ state: { repos: [] } } as unknown as ThreadsView}
    />
  );
  await render(pane(false));
  expect(document.body.textContent).not.toContain("still wait");
  act(() => unmount());

  await render(pane(true));
  expect(document.body.textContent).toContain("2 threads still wait for your approval");
  expect(calls("land/approve")).toEqual([]);
  const now = [...document.querySelectorAll("button")].find((b) => b.textContent === "Land now")!;
  await act(async () => now.click());
  expect(calls("land/approve")).toEqual([{ runId: "a" }, { runId: "b" }]);
  expect(document.body.textContent).not.toContain("still wait");
});
