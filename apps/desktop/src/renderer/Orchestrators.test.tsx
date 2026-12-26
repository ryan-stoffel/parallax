// @vitest-environment happy-dom
import type { TiptapEditorHTMLElement } from "@tiptap/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";

import type {
  ConnectionState,
  RpcResponse,
  SshHost,
  SubscriptionMessage,
  ParallaxBridge,
} from "../preload/bridge";
import type {
  ParallaxEvent,
  AgentOutputItem,
  AgentRun,
  InboxItem,
  LoggedEvent,
  Orchestrator,
  Repo,
  Thread,
} from "../protocol/generated/protocol";
import { App } from "./App";
import { threadTabs } from "./tabState";
import { pinLayout } from "./pins";
import { scopeStore } from "./scope";
import { sectionsStore } from "./Sidebar";
import { moreShown } from "./SidebarNav";
import {
  navDefaults,
  pinnedProjects,
  setSidebarView,
  sidebarCollapsed,
  sidebarDefaults,
  sidebarMode,
  sidebarNav,
  sidebarPrefs,
  sidebarView,
} from "./sidebarPrefs";
import { fakeWatch } from "./fakeWatch";
import { projectsBeta } from "./projectList";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// happy-dom has no popovers. The Workspace menu's items are in the DOM either way. Showing one
// sends only the event that draws an icon picker, and keeps what it was shown under.
HTMLElement.prototype.hidePopover = () => {};
let popoverSources: (HTMLElement | undefined)[];
HTMLElement.prototype.showPopover = function (this: HTMLElement, options?: ShowPopoverOptions) {
  popoverSources.push(options?.source);
  this.dispatchEvent(
    Object.assign(new Event("beforetoggle"), { oldState: "closed", newState: "open" }),
  );
};
// happy-dom lays nothing out: a tall transcript and short rows, so the virtualized list renders all.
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

const parallax: Repo = {
  id: "r-parallax",
  name: "parallax",
  path: "/src/parallax",
  createdAt: "2026-09-29T09:00:00Z",
};
const orchestrator = (name: string, updatedAt: string): Orchestrator => ({
  id: `p-${name}`,
  name,
  repoPath: `/src/${name}`,
  branch: "main",
  createdAt: "2026-09-20T12:00:00Z",
  updatedAt,
});
const now = Date.parse("2026-09-29T12:00:00Z");

type Answer = (
  params: Record<string, unknown>,
  host: string,
) => RpcResponse<unknown> | Promise<RpcResponse<unknown>>;
let answers: Record<string, Answer>;
let capabilities: Record<string, object>;
const request = vi.fn(async (host: string, method: string, params: Record<string, unknown>) => {
  const answer = answers[method];
  return answer
    ? { logId: "log-1", ...(await answer(params, host)) }
    : { error: { code: -32601, message: `${method} isn't faked` } };
});
const pickFolder = vi.fn<() => Promise<string | null>>();
const listFolders = vi.fn<ParallaxBridge["listFolders"]>();
const createRepo = vi.fn<ParallaxBridge["createRepo"]>();
// Every subscription gets every event; each keeps what's its own.
let listeners: Set<(message: SubscriptionMessage) => void>;
const deliver = (message: SubscriptionMessage) => listeners.forEach((l) => l(message));
// The saved SSH hosts, and each host's connection state: connected unless set here.
let sshHosts: SshHost[];
let states: Record<string, ConnectionState>;
let stateListeners: Set<(hostId: string, state: ConnectionState) => void>;

beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ["Date"] });
  request.mockClear();
  localStorage.clear();
  sidebarView.set("full");
  sidebarCollapsed.set("hidden");
  sidebarPrefs.set(sidebarDefaults);
  sidebarNav.set(navDefaults);
  // These tests are Traditional's head (0090); one below covers Inbox and Traditional's list (0094).
  sidebarMode.set("traditional");
  pinnedProjects.set([]);
  // Most of these tests cover Projects; one below covers Settings › Beta's switch (PLX-1582).
  projectsBeta.set(true);
  moreShown.set(false);
  sectionsStore.set({});
  scopeStore.set("all");
  popoverSources = [];
  listeners = new Set();
  capabilities = {};
  sshHosts = [];
  states = {};
  stateListeners = new Set();
  answers = {
    "thread/list": () => ({ result: { repos: [parallax], threads: [], seq: 7 } }),
    "agent/list": () => ({ result: { runs: [], seq: 7 } }),
    "orchestrator/list": () => ({
      result: {
        orchestrators: [
          orchestrator("ember", "2026-09-26T12:00:00Z"),
          orchestrator("photon", "2026-09-29T09:00:00Z"),
        ],
        seq: 7,
      },
    }),
  };
  window.parallax = {
    onHostUpdate: () => () => {},
    onProfile: () => () => {},
    onAccountMove: () => () => {},
    onConnectNotice: () => () => {},
    onRelayUsage: () => () => {},
    platform: "darwin",
    command: async () => ({ state: "unavailable", path: "", onPath: true }),
    setThemeSource: vi.fn(),
    connectionState: async (hostId) =>
      states[hostId] ?? { status: "connected", plxd: "0.1.0", protocol: 1, capabilities },
    onConnectionState: (listener) => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    watch: fakeWatch(() => window.parallax),
    subscribe: (_host, _params, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    request,
    pickFolder,
    listFolders,
    createRepo,
    hosts: async () => sshHosts,
    onHosts: () => () => {},
    onConnect: () => () => {},
    onDevices: () => () => {},
    onAccessRequests: () => () => {},
    onLocalName: (listener: (name: string) => void) => {
      listener("This Mac");
      return () => {};
    },
    setZoom: () => {},
    openTargets: async () => [],
    terminalApps: async () => [],
    terminalApp: async () => null,
    openTargetIcons: async () => ({}),
  } as Partial<ParallaxBridge> as ParallaxBridge;
});

let unmount = () => {};
afterEach(() => {
  // The app keeps its notifications between tests, so close this test's.
  for (const close of document.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Notifications"] [aria-label="Close"]',
  ))
    act(() => close.click());
  act(() => unmount());
  vi.useRealTimers();
});

async function renderApp() {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(<App />));
  unmount = () => {
    root.unmount();
    document.body.innerHTML = "";
  };
  await settle();
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => {});
};
const click = async (element: Element | null | undefined) => {
  await act(async () => (element as HTMLElement).click());
  await settle();
};
/** Opens the orchestrators page from its sidebar row (0090). */
const openProjectsPage = () =>
  act(() =>
    [...document.querySelectorAll<HTMLButtonElement>("#sidebar button")]
      .find((b) => b.textContent === "Projects")!
      .click(),
  );
// Each orchestrator's row, by name, in its repo's folder in the Traditional sidebar (0093).
const orchestratorRows = () =>
  [...document.querySelectorAll('#sidebar li[data-kind="orchestrator"] [data-title]')].map(
    (t) => t.textContent,
  );
const crumbs = () =>
  // The trail, then the tab, on a page that has one, where it names the page instead of a crumb.
  [
    ...new Set(
      [
        ...document.querySelectorAll('[aria-label="Breadcrumb"] li'),
        ...document.querySelectorAll('[aria-label="Open tabs"] [aria-selected="true"]'),
      ].map((el) => el.textContent),
    ),
  ];
const dialog = () => document.querySelector<HTMLDialogElement>('dialog[aria-label="New project"]')!;
// The main pane's composer, whose editor Tiptap keeps on its element for tests.
const composer = () =>
  document.querySelector<TiptapEditorHTMLElement>('main [role="textbox"][aria-label="Message"]');
const calls = (method: string) =>
  request.mock.calls.filter(([, m]) => m === method).map(([, , params]) => params);
/** The messages sent, as `message.dispatch` commands (0059), with the ids `agent/send` named. */
const sentMessages = () =>
  calls("orchestration/dispatch")
    .filter((p) => p["type"] === "message.dispatch")
    .map((p) => ({ runId: p["threadId"], turnId: p["messageId"], text: p["text"] }));
/** The runs Stop interrupted, as `run.interrupt` commands. */
const stops = () =>
  calls("orchestration/dispatch")
    .filter((p) => p["type"] === "run.interrupt")
    .map((p) => ({ runId: p["threadId"] }));
/** The host each `method` call went to, in order. */
const hostsOf = (method: string) =>
  request.mock.calls.filter(([, m]) => m === method).map(([host]) => host);
const typeInto = (box: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** The add palette's options, or the folders of its folder step, by name. */
const paletteOptions = () => [
  ...dialog().querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]'),
];
const paletteOption = (name: string) =>
  paletteOptions().find((b) => b.textContent?.startsWith(name));
// The sidebar's row under New thread (0090).
const openPalette = async () => {
  await click(
    [...document.querySelectorAll("#sidebar button")].find((b) => b.textContent === "New project"),
  );
};
// An orchestrator thread starts from New thread's picker.
const openNewOrchestrator = async () => {
  await click(
    [...document.querySelectorAll("#sidebar button")].find((b) =>
      b.textContent?.startsWith("New thread"),
    ),
  );
  const picker = document.querySelector('dialog[aria-label="New thread in"]')!;
  await click(picker.querySelector('input[type="radio"][value="orchestrator"]'));
};
/** New thread's dialog, on its Orchestrator side. */
const creation = () =>
  document.querySelector<HTMLDialogElement>('dialog[aria-label="New orchestrator thread"]');
const nameBox = () =>
  creation()!.querySelector<HTMLInputElement>('input[placeholder="Orchestrator name"]')!;
const createButton = () =>
  creation()!.querySelector<HTMLButtonElement>('button[type="submit"]:not([name])')!;

test("lists plxd's orchestrators as rows, most recently active first, and adds one from orchestrator.created", async () => {
  await renderApp();
  expect(orchestratorRows()).toEqual(["photon", "ember"]);

  await act(async () =>
    deliver({
      type: "event",
      event: {
        subscription: "s-1",
        seq: 8,
        time: "2026-09-29T12:00:00Z",
        event: {
          kind: "orchestrator.created",
          orchestrator: orchestrator("parallax", "2026-09-29T12:00:00Z"),
        },
      },
    }),
  );
  expect(orchestratorRows()).toEqual(["parallax", "photon", "ember"]);
});

test("Create orchestrator names it after its repository, shows plxd's error, retries with the same id, then opens it", async () => {
  answers["orchestrator/create"] = () => ({
    error: {
      code: -32000,
      message: "/src/parallax is not the top folder of a git repository: it has no .git.",
      data: { kind: "notARepository" },
    },
  });
  await renderApp();
  await openNewOrchestrator();
  expect(creation()!.open).toBe(true);
  // Filled in for the repository last used, so Enter alone would create it.
  expect(nameBox().value).toBe("parallax");
  expect(document.activeElement).toBe(nameBox());
  expect(creation()!.querySelector('[aria-label="Workspace: parallax on This Mac"]')).toBeTruthy();
  // This plxd keeps no brief or files for an orchestrator, so neither is asked for.
  expect(creation()!.querySelector("textarea")).toBeNull();
  expect(creation()!.textContent).not.toContain("Context");
  typeInto(nameBox(), "");
  expect(createButton().disabled).toBe(true);
  typeInto(nameBox(), "parallax");

  await click(createButton());
  expect(creation()!.querySelector('[role="alert"]')?.textContent).toBe(
    "/src/parallax is not the top folder of a git repository: it has no .git.",
  );
  expect(creation()!.open).toBe(true);

  answers["orchestrator/create"] = (p) => ({
    result: { orchestrator: { ...orchestrator("parallax", "2026-09-29T12:00:00Z"), id: p["id"] } },
  });
  await click(createButton());
  const [first, retry] = calls("orchestrator/create");
  expect(first).toEqual({
    id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7/),
    name: "parallax",
    repoPath: "/src/parallax",
  });
  expect(retry).toEqual(first);
  expect(hostsOf("orchestrator/create")).toEqual(["local", "local"]);
  expect([...document.querySelectorAll("dialog")].some((d) => d.open)).toBe(false);
  expect(crumbs()).toEqual(["parallax"]);
  expect(orchestratorRows()).toContain("parallax");
});

/** A folder listing for `listFolders`, under /Users/me. */
const folders = (dir: string, names: string[]) => ({
  path: dir,
  folders: names.map((name) => ({ name, path: `${dir}/${name}` })),
});
const tree: Record<string, string[]> = {
  "/Users/me": ["Desktop", "Developer", "Documents", ".config"],
  "/Users/me/Developer": ["parallax", "photon"],
};
const listTree = async (input: string) => {
  const dir = input.replace(/^~/, "/Users/me").replace(/\/$/, "");
  return folders(dir, tree[dir] ?? []);
};
const field = () => dialog().querySelector<HTMLInputElement>("input")!;
const action = (label: string) =>
  [...dialog().querySelectorAll("button")].find((b) => b.textContent?.startsWith(label));
const pressKey = (key: string, init: KeyboardEventInit = {}) =>
  act(() => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, ...init }),
    );
  });

test("a failed clone says why above the folders, where a long list can't push it out of view (PLX-1007)", async () => {
  listFolders.mockImplementation(listTree);
  answers["repo/clone"] = () => ({
    error: {
      code: -32000,
      message: "repository 'https://github.com/ryan-stoffel/photon.git/' not found",
      data: { kind: "cloneFailed" },
    },
  });
  await renderApp();
  await openPalette();
  await click(paletteOption("Clone from GitHub"));
  typeInto(field(), "ryan-stoffel/photon");
  pressKey("Enter");
  await settle();
  await click(action("Clone"));

  const alert = dialog().querySelector('[role="alert"]')!;
  expect(alert.textContent).toBe(
    "repository 'https://github.com/ryan-stoffel/photon.git/' not found",
  );
  const folders = dialog().querySelector('[role="listbox"][aria-label="Folders"]')!;
  expect(alert.compareDocumentPosition(folders) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(dialog().open).toBe(true);
});

/** An orchestrator's row in the Traditional sidebar, by its name (0093). */
const rowButton = (name: string) =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '#sidebar li[data-kind="orchestrator"] button[data-row]',
    ),
  ].find((b) => b.querySelector("[data-title]")?.textContent === name)!;
// An orchestrator row's menu, which a right-click on it opens.
const menuItems = (name: string) => {
  const card = rowButton(name).closest("li")!;
  act(() => void card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
  return [...card.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')];
};
const menuItem = (name: string, item: string) =>
  menuItems(name).find((b) => b.textContent === item);

const modeChoice = (within: Element) =>
  [...within.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter((r) =>
    ["auto", "bypass"].includes(r.value),
  );

test("a press on the add palette's backdrop closes it, and one inside it doesn't", async () => {
  await renderApp();
  await openPalette();
  const press = (target: Element) =>
    act(() => {
      target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
  press(paletteOption("Clone from GitHub")!);
  expect(dialog().open).toBe(true);
  press(dialog());
  expect(dialog().open).toBe(false);
});

test("with orchestratorPermission and orchestratorAutonomy, Create orchestrator asks for full access, on by default, and autonomy, the same on a retry", async () => {
  capabilities = { orchestratorPermission: {}, orchestratorAutonomy: {} };
  let fails = 1;
  answers["orchestrator/create"] = (p) =>
    fails-- > 0
      ? { error: { code: -32000, message: "not a repository" } }
      : {
          result: {
            orchestrator: { ...orchestrator("parallax", "2026-09-29T12:00:00Z"), id: p["id"] },
          },
        };
  await renderApp();
  await openNewOrchestrator();
  expect(modeChoice(creation()!)).toEqual([]);
  const fullAccess = creation()!.querySelector<HTMLButtonElement>(
    '[role="switch"][aria-label="Full access"]',
  )!;
  expect(fullAccess.getAttribute("aria-checked")).toBe("true");
  expect(creation()!.querySelector('[aria-label="Autonomy: Routine"]')).toBeTruthy();

  await click(createButton());
  await click(fullAccess);
  await click(
    [...creation()!.querySelectorAll('[role="menuitemradio"]')].find((b) =>
      b.textContent?.startsWith("Ask me"),
    ),
  );
  await click(createButton());
  const [first, second] = calls("orchestrator/create");
  expect(first).toEqual({
    id: expect.any(String),
    name: "parallax",
    repoPath: "/src/parallax",
    permission: "bypass",
    autonomy: "routine",
  });
  expect(second).toEqual({ ...first, id: expect.any(String), permission: "auto", autonomy: "ask" });
  expect(second!["id"]).not.toBe(first!["id"]);
  expect([...document.querySelectorAll("dialog")].some((d) => d.open)).toBe(false);
});

test("with orchestratorPermission, an orchestrator not in Bypass offers Full access…, a one-way move to Bypass, and one in Bypass offers no mode", async () => {
  capabilities = { orchestratorPermission: {} };
  answers["orchestrator/list"] = () => ({
    result: {
      orchestrators: [
        { ...orchestrator("ember", "2026-09-26T12:00:00Z"), permission: "auto" },
        { ...orchestrator("photon", "2026-09-29T09:00:00Z"), permission: "bypass" },
      ],
      seq: 7,
    },
  });
  answers["orchestrator/update"] = (p) => ({
    result: {
      orchestrator: {
        ...orchestrator("ember", "2026-09-26T12:00:00Z"),
        permission: p["permission"],
      },
    },
  });
  await renderApp();
  expect(menuItem("photon", "Full access…")).toBeUndefined();
  await click(menuItem("ember", "Full access…"));
  const access = document.querySelector<HTMLDialogElement>(
    'dialog[aria-label="ember full access"]',
  )!;
  expect(access.open).toBe(true);
  expect(access.textContent).toContain("Agents running now keep asking until they next start.");
  expect(access.textContent).toContain("You can't switch back.");
  expect(modeChoice(access)).toEqual([]);
  await click(
    [...access.querySelectorAll("button")].find((b) => b.textContent === "Give full access"),
  );
  expect(access.open).toBe(false);
  expect(calls("orchestrator/update")).toEqual([{ orchestrator: "p-ember", permission: "bypass" }]);
  expect(menuItem("ember", "Full access…")).toBeUndefined();
});

/** An orchestrator run, as `orchestrator/start` answers it (0024). */
const orchestratorRun = (id: string, prompt: string): AgentRun => ({
  id,
  project: "p-ember",
  prompt,
  policy: "noWrite",
  status: "running",
  backend: "claude",
  accountId: "claude",
  orchestratorThread: id,
  createdAt: "2026-09-29T12:00:00Z",
  updatedAt: "2026-09-29T12:00:00Z",
});
/** `agent/events` for whichever of `runs` is asked for: it started, then said it would plan. */
const serveEvents = (runs: () => (AgentRun | undefined)[]) => (params: Record<string, unknown>) => {
  const r = runs().find((run) => run?.id === params["runId"])!;
  const events: LoggedEvent[] = [
    { seq: 8, time: "", event: { kind: "agent.started", runId: r.id, run: r } },
    {
      seq: 9,
      time: "",
      event: {
        kind: "agent.output",
        runId: r.id,
        items: [{ kind: "text", text: "I'll plan it." }],
      },
    },
  ];
  return { result: { events: events.filter((e) => e.seq > Number(params["after"])), more: false } };
};
const openEmber = () => click(rowButton("ember"));
const type = (text: string) => act(() => void composer()!.editor!.commands.setContent(text));
const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`main button[aria-label="${label}"]`);
const transcript = () => document.querySelector('[role="log"]')?.textContent ?? "";

test("an orchestrator's first message starts its orchestrator and shows at once; ones sent meanwhile, later ones, and Stop go to its run", async () => {
  capabilities = { orchestrator: {} };
  let started: AgentRun | undefined;
  answers["accounts/defaults/get"] = () => ({
    result: { orchestrator: { kind: "subscription", backend: "claude" } },
  });
  let release = () => {};
  answers["orchestrator/start"] = async (p) => {
    await new Promise<void>((resolve) => (release = resolve));
    started = orchestratorRun(p["runId"] as string, p["prompt"] as string);
    return { result: { run: started } };
  };
  answers["agent/events"] = serveEvents(() => [started]);
  answers["orchestration/dispatch"] = () => ({ result: { seq: 1 } });
  await renderApp();
  await openEmber();
  // Claude's models and permission modes: an orchestrator runs in the mode it's given (0027).
  expect(
    document.querySelector('main button[aria-label^="Model: Claude Opus 5.5"]'),
  ).not.toBeNull();
  expect(document.querySelector('main [data-access="edit"][aria-checked="true"]')).not.toBeNull();
  // Every message goes to the orchestrator, with no target to pick.
  expect(document.querySelector('main button[aria-label^="Sends to: "]')).toBeNull();

  type("Add a dark mode");
  await click(button("Send"));
  // The message shows at once, as a thread's does, and the box takes the next one.
  expect(transcript()).toContain("Add a dark mode");
  expect(composer()!.getAttribute("aria-placeholder")).toBe(
    "Reply, add detail, or steer what it does next",
  );
  type("Fix the login bug");
  await click(button("Send"));
  expect(transcript()).toContain("Fix the login bug");
  expect(sentMessages()).toEqual([]);
  await act(async () => release());
  await settle();
  expect(calls("orchestrator/start")).toEqual([
    {
      orchestrator: "p-ember",
      runId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7/),
      prompt: "Add a dark mode",
      model: "claude-opus-5-5",
      effort: "high",
      permission: "edit",
    },
  ]);
  expect(transcript()).toContain("Add a dark mode");
  expect(transcript()).toContain("I'll plan it.");
  // The line under the box says the host and checkout, not a thread's worktree or the full path.
  const main = document.querySelector("main")!;
  const place = main.querySelector(".composer-place")!.textContent;
  expect(place).toMatch(/^This Macmain/);
  expect(place).not.toContain("Worktree");
  expect(main.textContent).not.toContain("/src/ember");

  type("Start with the settings page");
  await click(button("Send"));
  expect(sentMessages()).toEqual([
    { runId: started!.id, turnId: expect.any(String), text: "Fix the login bug" },
    { runId: started!.id, turnId: expect.any(String), text: "Start with the settings page" },
  ]);
  await click(button("Stop"));
  expect(stops()).toEqual([{ runId: started!.id }]);
  expect(calls("orchestrator/start")).toHaveLength(1);
});

test("with orchestratorPermission, an orchestrator's composers have no permission picker or mode, and send no permission", async () => {
  capabilities = { orchestrator: {}, orchestratorPermission: {} };
  let started: AgentRun | undefined;
  answers["orchestrator/list"] = () => ({
    result: {
      orchestrators: [{ ...orchestrator("ember", "2026-09-26T12:00:00Z"), permission: "bypass" }],
      seq: 7,
    },
  });
  answers["accounts/defaults/get"] = () => ({
    result: { orchestrator: { kind: "subscription", backend: "claude" } },
  });
  answers["orchestrator/start"] = (p) => {
    started = {
      ...orchestratorRun(p["runId"] as string, p["prompt"] as string),
      permission: "edit",
    };
    return { result: { run: started } };
  };
  answers["agent/events"] = serveEvents(() => [started]);
  answers["orchestration/dispatch"] = () => ({ result: { seq: 1 } });
  const access = () => document.querySelector("main [data-access]");
  const main = () => document.querySelector("main")!.textContent;
  await renderApp();
  await openEmber();
  expect(access()).toBeNull();
  expect(main()).not.toContain("Bypass");

  type("Add a dark mode");
  await click(button("Send"));
  expect(calls("orchestrator/start")).toEqual([
    expect.not.objectContaining({ permission: expect.anything() }),
  ]);
  // The orchestrator's chat too, though its run says another mode.
  expect(access()).toBeNull();
  expect(main()).not.toContain("Bypass");
  type("Start with the settings page");
  await click(button("Send"));
  expect(sentMessages()).toEqual([
    { runId: started!.id, turnId: expect.any(String), text: "Start with the settings page" },
  ]);
});

const orchestratorRunId = "01a0d390-2c3d-7e4f-9a0b-1c2d3e4f5a6b";
/** A subagent of ember's orchestrator, which started it unless `orchestratorThread` is cleared. */
const subagent = (id: string, prompt: string, more: Partial<AgentRun> = {}): AgentRun => ({
  ...orchestratorRun(id, prompt),
  policy: "workspaceWrite",
  orchestratorThread: orchestratorRunId,
  ...more,
});
/** A thread's row in the side panel's Threads tab, which an orchestrator opens on. */
const threadRow = (title: string) =>
  [...document.querySelectorAll("#side-panel [data-thread]")].find((b) =>
    b.textContent?.startsWith(title),
  );

// --- PLX-196: permission requests in an orchestrator ---

const bashAsk = (approvalId: string): AgentOutputItem => ({
  kind: "approvalRequested",
  approvalId,
  toolName: "Bash",
  input: { command: "git tag v1.2.0" },
  callId: `toolu_${approvalId}`,
  expiresAt: "2026-09-29T12:30:00Z",
});
/**
 * Ember open on its orchestrator, if it has one, with `runs` after it. Each run's log is its start,
 * then `items` for it as one output. plxd advertises approvals, and allows what's answered.
 */
async function openEmberAsking(
  orchestratorRun: AgentRun | undefined,
  runs: AgentRun[],
  items: Record<string, AgentOutputItem[]>,
  more: string[] = [],
) {
  capabilities = {
    orchestrator: {},
    approvals: {},
    ...Object.fromEntries(more.map((name) => [name, {}])),
  };
  const all = [...(orchestratorRun ? [orchestratorRun] : []), ...runs];
  answers["orchestrator/list"] = () => ({
    result: {
      orchestrators: [
        { ...orchestrator("ember", "2026-09-26T12:00:00Z"), run: orchestratorRun?.id },
        orchestrator("photon", "2026-09-26T11:00:00Z"),
      ],
      seq: 7,
    },
  });
  answers["agent/list"] = (p) => ({
    result: {
      runs: [undefined, "p-ember"].includes(p["orchestrator"] as string) ? all : [],
      seq: 7,
    },
  });
  answers["agent/events"] = (params) => {
    const r = all.find((run) => run.id === params["runId"])!;
    const events: LoggedEvent[] = [
      {
        seq: 8,
        time: "2026-09-29T12:00:00Z",
        event: { kind: "agent.started", runId: r.id, run: r },
      },
    ];
    if (items[r.id])
      events.push({
        seq: 9,
        time: "2026-09-29T12:00:01Z",
        event: { kind: "agent.output", runId: r.id, items: items[r.id]! },
      });
    return {
      result: { events: events.filter((e) => e.seq > Number(params["after"])), more: false },
    };
  };
  answers["agent/approve"] = () => ({ result: { decision: "allowed", by: "user" } });
  await renderApp();
  // One with a thread at work is in the folded Working section.
  if (!rowButton("ember"))
    await click(
      [...document.querySelectorAll("#sidebar summary")].find((el) =>
        el.textContent?.startsWith("Working"),
      ),
    );
  await openEmber();
}
const pinned = () => document.querySelector('main section[aria-label="Approval requests"]');
const pinnedButton = (name: string) =>
  [...(pinned()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === name);
const asking = (run: AgentRun): AgentRun => ({ ...run, approvals: true });

test("a first message names the provider the orchestrator's settings chose, and isn't sent to another (0112)", async () => {
  capabilities = { orchestrator: {}, orchestratorModels: {}, providers: {} };
  const provider = (id: string) => ({
    instance: { id, kind: id, name: id, enabled: true, args: [], env: [], models: [] },
    installed: true,
    models: [],
    permissions: ["edit"],
    efforts: true,
    orchestrator: true,
  });
  answers["providers/list"] = () => ({
    result: { providers: [provider("claude"), provider("codex")] },
  });
  answers["accounts/defaults/get"] = () => ({
    result: { orchestrator: { kind: "subscription", backend: "claude" } },
  });
  answers["orchestrator/list"] = () => ({
    result: {
      orchestrators: [
        {
          ...orchestrator("ember", "2026-09-29T12:00:00Z"),
          runModel: { backend: "codex", model: "gpt-6-astra", effort: "high" },
        },
      ],
      seq: 7,
    },
  });
  answers["orchestrator/start"] = () => ({
    error: { code: -32000, message: "Codex isn't signed in", data: { kind: "accountNotFound" } },
  });
  await renderApp();
  await openEmber();
  type("Add a dark mode");
  await click(button("Send"));
  // Claude's account isn't tried with Codex's model.
  expect(calls("orchestrator/start")).toEqual([
    expect.objectContaining({
      model: "gpt-6-astra",
      effort: "high",
      account: { kind: "subscription", backend: "codex" },
    }),
  ]);
  expect(composer()!.textContent).toBe("Add a dark mode");
});

test("with approvals, an orchestrator started here asks plxd to forward its requests", async () => {
  capabilities = { orchestrator: {}, approvals: {} };
  answers["accounts/defaults/get"] = () => ({
    result: { orchestrator: { kind: "subscription", backend: "claude" } },
  });
  let started: AgentRun | undefined;
  answers["orchestrator/start"] = (p) => {
    started = orchestratorRun(p["runId"] as string, p["prompt"] as string);
    return { result: { run: started } };
  };
  answers["agent/events"] = serveEvents(() => [started]);
  await renderApp();
  await openEmber();
  type("Add a dark mode");
  await click(button("Send"));
  expect(calls("orchestrator/start")).toEqual([expect.objectContaining({ approvals: true })]);
});

test("an orchestrator's chat is the conversation, with its threads' states and each turn's steps a click away", async () => {
  capabilities = { orchestrator: {} };
  const docs = subagent("01a0d391-0000-7000-8000-000000000002", "Write the docs");
  const tag = subagent("01a0d391-0000-7000-8000-000000000003", "Tag it", { status: "completed" });
  const lead = orchestratorRun(orchestratorRunId, "Plan the release");
  const tool = (callId: string, name: string, output: string): AgentOutputItem[] => [
    { kind: "toolCall", callId, name, input: {} },
    { kind: "toolResult", callId, status: "ok", output },
  ];
  const launch = (callId: string, run: AgentRun) =>
    tool(callId, "mcp__plxd__thread_launch", JSON.stringify({ runId: run.id, title: run.prompt }));
  await openEmberAsking({ ...lead, status: "completed" }, [docs, tag], {
    [lead.id]: [
      { kind: "text", text: "Let me look around first." },
      ...tool("c1", "Bash", "ok"),
      ...launch("c2", docs),
      ...launch("c3", tag),
      { kind: "text", text: "Both are under way." },
      { kind: "turnFinished" },
      {
        kind: "turnStarted",
        turnId: "w1",
        wake: true,
        text: `Parallax, not the user: these threads ended.\n\n- Run ${tag.id} (Tag it): completed. It has committed no changes.`,
      },
      { kind: "text", text: "The tag is ready." },
      { kind: "turnFinished" },
    ] as AgentOutputItem[],
  });
  const log = () => document.querySelector('main [role="log"]')!;
  const part = (label: string) => log().querySelector(`section[aria-label="${label}"]`)!;
  expect(log().textContent).toContain("Both are under way.");
  expect(log().textContent).not.toContain("Let me look around first.");
  expect(log().textContent).not.toContain("Parallax, not the user");
  expect(part("Threads started").textContent).toBe("Write the docsWorkingTag itDone");
  expect(part("Thread updates").textContent).toBe("Tag itFinished");
  expect(log().textContent).toContain("1 thread working");

  // A turn's steps open in place, and fold away again.
  const steps = () =>
    [...log().querySelectorAll<HTMLElement>("button[aria-expanded]")].find((b) =>
      /steps?$/.test(b.textContent ?? ""),
    )!;
  await click(steps());
  expect(log().textContent).toContain("Let me look around first.");
  await click(steps());
  expect(log().textContent).not.toContain("Let me look around first.");

  // One of its threads opens beside the chat.
  await click(part("Threads started").querySelector("button"));
  expect(panelThread("Write the docs")).not.toBeNull();
  expect(log().textContent).toContain("The tag is ready.");
});

/** The child open in the side panel, by its title. */
const panelThread = (title: string) =>
  document.querySelector(`#side-panel section[aria-label="${title}"]`);

test("a child's request is pinned in the orchestrator's chat by name, its row says it waits, and Open its chat opens it in the side panel", async () => {
  const docs = asking(subagent("01a0d391-0000-7000-8000-000000000002", "Write the docs"));
  await openEmberAsking(asking(orchestratorRun(orchestratorRunId, "Plan the release")), [docs], {
    [docs.id]: [bashAsk("s1")],
  });
  expect(pinned()!.textContent).toContain("Thread: Write the docs");
  expect(pinned()!.textContent).toContain("git tag v1.2.0");
  expect(threadRow("Write the docs")!.textContent).toContain("Wants to run Bash: git tag v1.2.0");

  // The orchestrator's chat stays in the main pane, and the request is pinned once, in the child's.
  await click(pinnedButton("Open its chat"));
  expect(crumbs()[0]).toBe("ember");
  expect(composer()).not.toBeNull();
  expect(pinned()).toBeNull();
  const open = panelThread("Write the docs")!;
  const own = open.querySelector('section[aria-label="Approval requests"]')!;
  expect(own.textContent).toContain("git tag v1.2.0");
  expect(own.textContent).not.toContain("Thread:");
  // Find and the focus after a request go to the chat used last, while it's on screen.
  const focused = () => document.querySelector("[data-focused]")?.closest("#side-panel");
  await act(async () =>
    open.querySelector('[role="log"]')!.dispatchEvent(new Event("pointerdown", { bubbles: true })),
  );
  expect(focused()).not.toBeNull();
  // Behind another tab, its request is pinned in the orchestrator's chat again.
  await click(document.querySelector("#side-panel-tab-K"));
  expect(focused()).toBeNull();
  expect(pinned()!.textContent).toContain("Thread: Write the docs");
  await click(document.querySelector("#side-panel-tab-O"));
  expect(pinned()).toBeNull();
  await click(open.querySelector('[aria-label="Breadcrumb"] button'));
  expect(panelThread("Write the docs")).toBeNull();

  // Answered from the orchestrator's chat, for the subagent's run.
  await click(pinnedButton("Approve"));
  expect(calls("agent/approve")).toEqual([{ runId: docs.id, approvalId: "s1", decision: "allow" }]);
  expect(pinned()).toBeNull();
  await act(async () =>
    deliver({
      type: "event",
      event: {
        subscription: "s",
        seq: 10,
        time: "",
        event: {
          kind: "agent.output",
          runId: docs.id,
          items: [{ kind: "approvalResolved", approvalId: "s1", decision: "allowed", by: "user" }],
        },
      },
    }),
  );
  expect(threadRow("Write the docs")!.textContent).not.toContain("Wants to run");

  // Deleted while it's open, as from another window, it gives way to the list, without its row.
  await click(threadRow("Write the docs"));
  expect(panelThread("Write the docs")).not.toBeNull();
  await act(async () =>
    deliver({
      type: "event",
      event: {
        subscription: "s",
        seq: 11,
        time: "",
        event: { kind: "thread.deleted", runId: docs.id, repo: parallax.id },
      },
    }),
  );
  expect(panelThread("Write the docs")).toBeNull();
  expect(document.querySelector('#side-panel [role="searchbox"]')).not.toBeNull();
  expect(threadRow("Write the docs")).toBeUndefined();
});

test("the sidebar's stack counts what its threads left unread before the app opened (0113)", async () => {
  const docs = {
    ...subagent("01a0d391-0000-7000-8000-000000000002", "Write the docs"),
    status: "completed",
  } as AgentRun;
  const news = (id: string, seenAt?: string) =>
    ({ id, run: docs.id, kind: "done", text: "done", createdAt: "", seenAt }) as InboxItem;
  answers["inbox/list"] = (p) => ({
    result: { items: p["orchestrator"] === "p-ember" ? [news("i-1", "now"), news("i-2")] : [] },
  });
  await openEmberAsking(orchestratorRun(orchestratorRunId, "Plan the release"), [docs], {});
  expect(rowButton("ember").textContent).toContain("1 thread to review");
  expect(rowButton("photon").textContent).not.toContain("to review");

  // One with no chat yet names its computer on the card that shows on hover.
  await act(async () => {
    rowButton("photon")
      .closest("li")!
      .dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 700));
  });
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("This Mac");
});

test("a paused orchestrator says when it resumes, whatever its threads are doing (0113)", async () => {
  const docs = subagent("01a0d391-0000-7000-8000-000000000002", "Write the docs");
  const lead: AgentRun = {
    ...orchestratorRun(orchestratorRunId, "Plan the release"),
    status: "waiting",
    resumeAt: "2026-09-29T15:00:00Z",
  };
  const threads: Thread[] = [{ id: lead.id, repo: parallax.id, createdAt: "2026-09-29T09:00:00Z" }];
  answers["thread/list"] = () => ({ result: { repos: [parallax], threads, seq: 7 } });
  for (const [status, kind, says] of [
    ["completed", "done", "1 thread to review"],
    ["failed", "failed", "1 thread failed"],
    ["running", undefined, "1 thread working"],
  ] as const) {
    answers["inbox/list"] = (p) => ({
      result: {
        items:
          kind && p["orchestrator"] === "p-ember"
            ? [{ id: `i-${status}`, run: docs.id, kind, text: "", createdAt: "" }]
            : [],
      },
    });
    await openEmberAsking(lead, [{ ...docs, status }], {});
    expect(rowButton("ember").textContent).toMatch(new RegExp(`Resumes .*${says}`));
    act(() => unmount());
  }
});

test("the icon rail's Working has an orchestrator at work, though a thread of its failed (0113)", async () => {
  sidebarMode.set("inbox");
  sidebarView.set("rail");
  const docs = subagent("01a0d391-0000-7000-8000-000000000002", "Write the docs");
  answers["inbox/list"] = (p) => ({
    result: {
      items:
        p["orchestrator"] === "p-ember"
          ? [{ id: "i-1", run: docs.id, kind: "failed", text: "", createdAt: "" }]
          : [],
    },
  });
  answers["orchestrator/list"] = () => ({
    result: {
      orchestrators: [{ ...orchestrator("ember", "2026-09-29T09:00:00Z"), run: orchestratorRunId }],
      seq: 7,
    },
  });
  answers["agent/list"] = () => ({
    result: {
      runs: [orchestratorRun(orchestratorRunId, "Plan"), { ...docs, status: "failed" }],
      seq: 7,
    },
  });
  await renderApp();
  expect(inSidebar("All threads").dataset["detail"]).toContain("Failed");
  expect(inSidebar("Working").dataset["detail"]).toBe("1 thread");
});

test("a thread open in the side panel is read while it's in front, not with a dialog over it", async () => {
  const docs = subagent("01a0d391-0000-7000-8000-000000000002", "Write the docs");
  const news = (id: string): InboxItem => ({
    id,
    run: docs.id,
    kind: "done",
    text: "Write the docs: done",
    createdAt: "",
  });
  answers["inbox/list"] = () => ({ result: { items: [], seq: 7 } });
  answers["inbox/seen"] = (p) => ({
    result: { items: (p["items"] as string[]).map((id) => ({ ...news(id), seenAt: "now" })) },
  });
  await openEmberAsking(orchestratorRun(orchestratorRunId, "Plan the release"), [docs], {}, [
    "inbox",
  ]);
  await click(threadRow("Write the docs"));
  const finish = (id: string, seq: number) =>
    act(async () =>
      deliver({
        type: "event",
        event: {
          subscription: "s",
          seq,
          time: "",
          project: "p-ember",
          event: {
            kind: "inbox.added",
            item: news(id),
          },
        },
      }),
    );
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", metaKey: true })),
  );
  await settle();
  await finish("i-1", 10);
  // Longer than it takes to read one in front.
  const wait = () => act(() => new Promise((resolve) => setTimeout(resolve, 1200)));
  await wait();
  expect(calls("inbox/seen")).toEqual([]);
  const read = (...items: string[]) =>
    vi.waitFor(
      () =>
        expect(calls("inbox/seen")).toEqual(
          items.map((id) => ({ orchestrator: "p-ember", items: [id] })),
        ),
      { timeout: 3000 },
    );
  await click(document.querySelector('[aria-label="Close settings"]'));
  await read("i-1");

  // Nor with the orchestrator's own settings over it.
  await click(document.querySelector('[aria-label="Orchestrator settings"]'));
  expect(document.querySelector("dialog[open]")).not.toBeNull();
  await finish("i-2", 11);
  await wait();
  expect(calls("inbox/seen")).toHaveLength(1);
  await click(document.querySelector('dialog[open] [aria-label="Close"]'));
  await read("i-1", "i-2");
}, 15_000);

test("the count under the chat moves to its threads once, not again when the orchestrator reopens", async () => {
  const lead = { ...orchestratorRun(orchestratorRunId, "Plan the release"), status: "completed" };
  const docs = subagent("01a0d391-0000-7000-8000-000000000002", "Write the docs");
  await openEmberAsking(lead as AgentRun, [docs], {});
  const focused = () => document.activeElement?.closest("[data-thread]") ?? null;
  expect(focused()).toBeNull();
  await click(
    [...document.querySelectorAll('main [role="log"] button')].find(
      (b) => b.textContent === "1 thread working",
    ),
  );
  expect(focused()).toBe(threadRow("Write the docs"));
  await click(rowButton("photon"));
  expect(crumbs()).toEqual(["photon"]);
  await openEmber();
  expect(threadRow("Write the docs")).toBeDefined();
  expect(focused()).toBeNull();
});

test("a permission request whose inbox item gets here first isn't read, while its thread is open", async () => {
  const docs = subagent("01a0d391-0000-7000-8000-000000000002", "Write the docs");
  answers["inbox/list"] = () => ({ result: { items: [], seq: 7 } });
  answers["inbox/seen"] = () => ({ result: { items: [] } });
  await openEmberAsking(orchestratorRun(orchestratorRunId, "Plan the release"), [docs], {}, [
    "inbox",
  ]);
  await click(threadRow("Write the docs"));
  const event = (seq: number, event: ParallaxEvent) =>
    act(async () =>
      deliver({
        type: "event",
        event: { subscription: "s", seq, time: "", project: "p-ember", event },
      }),
    );
  await event(10, {
    kind: "inbox.added",
    item: {
      id: "i-1",
      run: docs.id,
      kind: "needsYou",
      text: "Write the docs: waiting for permission to use Bash",
      createdAt: "",
    },
  });
  await event(11, {
    kind: "agent.output",
    runId: docs.id,
    items: [bashAsk("a-1")],
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 1200)));
  expect(calls("inbox/seen")).toEqual([]);
});

// The sidebar's orchestrators section (PLX-340).
const flaky: Thread = { id: "t-flaky", repo: parallax.id, createdAt: "2026-09-29T11:00:00Z" };
/** A thread, newer than either orchestrator, and ember's two finished subagents. */
const withThread = () => {
  const done = { status: "completed" as const };
  answers["thread/list"] = () => ({ result: { repos: [parallax], threads: [flaky], seq: 7 } });
  answers["agent/list"] = () => ({
    result: {
      runs: [
        { ...orchestratorRun(flaky.id, "Fix the flaky test"), ...done, project: parallax.id },
        subagent("a-1", "Plan", done),
        subagent("a-2", "Ship", done),
      ],
      seq: 7,
    },
  });
};
/** Every row's title, in the sidebar's order. */
const sidebarTitles = () =>
  [...document.querySelectorAll('#sidebar li[data-kind="thread"] [data-title]')].map(
    (t) => t.textContent,
  );

const deleteDialog = () =>
  [...document.querySelectorAll("dialog")].find((d) =>
    d.querySelector("h2")?.textContent?.startsWith("Delete this"),
  )!;

test("Delete… asks first, shows plxd's error in the dialog, then deletes the open orchestrator and leaves its page", async () => {
  capabilities = { orchestratorEdit: {}, orchestratorDelete: {} };
  withThread();
  answers["orchestrator/delete"] = () => ({
    error: { code: -32000, message: "The orchestrator's worktree is locked." },
  });
  await renderApp();
  await click(rowButton("ember"));
  expect(crumbs()).toEqual(["ember"]);
  expect(menuItems("ember").map((b) => b.textContent)).toEqual([
    "Pin to top",
    "Rename…",
    "Change icon…",
    "Delete…",
  ]);
  expect(menuItem("ember", "Delete…")!.className).toContain("text-danger");

  await click(menuItem("ember", "Delete…"));
  expect(deleteDialog().open).toBe(true);
  expect(deleteDialog().querySelector("h2")!.textContent).toBe("Delete this orchestrator?");
  expect(deleteDialog().querySelector("p")!.textContent).toBe(
    "“ember” goes for good, with its 2 agents' transcripts, worktrees, and branches. Running agents are stopped first.",
  );
  const confirm = () =>
    [...deleteDialog().querySelectorAll("button")].find((b) => b.textContent === "Delete");
  await click(confirm());
  expect(deleteDialog().querySelector('[role="alert"]')!.textContent).toBe(
    "The orchestrator's worktree is locked.",
  );
  expect(deleteDialog().open).toBe(true);

  answers["orchestrator/delete"] = () => ({ result: {} });
  await click(confirm());
  expect(calls("orchestrator/delete")).toEqual([
    { orchestrator: "p-ember" },
    { orchestrator: "p-ember" },
  ]);
  expect(deleteDialog().open).toBe(false);
  expect(crumbs().at(-1)).toBe("New thread");
  expect(sidebarTitles()).toEqual(["Fix the flaky test"]);
  expect(orchestratorRows()).toEqual(["photon"]);
});

test("a card's menu shows a hidden sidebar before it opens a dialog the sidebar holds", async () => {
  const essays: Repo = {
    id: "s-essays",
    name: "Essays",
    path: "/data/spaces/s-essays",
    project: true,
    createdAt: "2026-09-29T11:00:00Z",
  };
  capabilities = { projects: {} };
  answers["thread/list"] = () => ({ result: { repos: [essays], threads: [], seq: 7 } });
  await renderApp();
  const open = projectCard("Essays");
  const card = open.closest("li")!;
  await click(document.querySelector('button[aria-label="Hide sidebar"]'));
  const hidden = () => !!document.getElementById("sidebar")!.closest("[hidden]");
  expect(hidden()).toBe(true);
  act(() => void open.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
  await click(
    [...card.querySelectorAll('[role="menu"] [role="menuitem"]')].find(
      (b) => b.textContent === "Rename…",
    ),
  );
  expect(hidden()).toBe(false);
  expect([...document.querySelectorAll("dialog")].some((d) => d.open)).toBe(true);
});

test("a hidden sidebar peeks from the window's left edge until the pointer leaves it, and docks from its toggle", async () => {
  await renderApp();
  await click(document.querySelector('button[aria-label="Hide sidebar"]'));
  const sidebar = document.getElementById("sidebar")!;
  const workspace = document.querySelector("[data-sidebar-open]")!;
  // React's enter and leave come from mouseover and mouseout.
  const pointer = (type: string, target: Element) =>
    act(
      () =>
        void target.dispatchEvent(
          new MouseEvent(type, { bubbles: true, relatedTarget: document.body }),
        ),
    );

  pointer("mouseover", document.querySelector(".sidebar-peek-edge")!);
  expect(sidebar.hidden).toBe(false);
  expect(sidebar.dataset["peek"]).toBe("true");
  expect(workspace.getAttribute("data-sidebar-open")).toBe("false");

  pointer("mouseout", sidebar);
  expect(sidebar.hidden).toBe(true);

  pointer("mouseover", document.querySelector(".sidebar-peek-edge")!);
  await click(sidebar.querySelector('button[aria-label="Show sidebar"]'));
  expect(sidebar.hidden).toBe(false);
  expect(sidebar.dataset["peek"]).toBeUndefined();
  expect(workspace.getAttribute("data-sidebar-open")).toBe("true");
  expect(document.querySelector(".sidebar-peek-edge")).toBeNull();
});

/** The rail's pinned icons, by name, and its lists. */
const railPins = () =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '#sidebar ul[aria-label="Pinned orchestrator threads"] button[data-row]',
    ),
  ].map((b) => b.getAttribute("aria-label"));
const inSidebar = (label: string) =>
  document.querySelector<HTMLButtonElement>(`#sidebar button[aria-label="${label}"]`)!;

test("the icon rail shows New thread, the pinned orchestrators, and every other thread in a flyout", async () => {
  sidebarMode.set("inbox");
  capabilities = { pins: {} };
  pinnedProjects.set(["local/p-ember"]);
  sidebarView.set("rail");
  await renderApp();
  expect(railPins()).toEqual(["ember"]);
  // Nothing is working, snoozed, or archived, so only All threads has an icon.
  expect(
    [...document.querySelectorAll('#sidebar [role="group"][aria-label="Threads"] > button')].map(
      (b) => b.getAttribute("aria-label"),
    ),
  ).toEqual(["All threads"]);
  await click(inSidebar("ember"));
  expect(crumbs()).toEqual(["ember"]);
  expect(inSidebar("ember").getAttribute("aria-current")).toBe("page");

  const flyout = document.querySelector<HTMLElement>("#sidebar .rail-flyout")!;
  await act(async () => flyout.showPopover());
  await settle();
  const titles = () => [...flyout.querySelectorAll("[data-title]")].map((n) => n.textContent);
  expect(titles()).toEqual(expect.arrayContaining(["ember", "photon"]));
  typeInto(flyout.querySelector<HTMLInputElement>('input[type="search"]')!, "phot");
  expect(titles()).toEqual(["photon"]);
  const count = Number(/^\d+/.exec(inSidebar("All threads").dataset["detail"]!)![0]);
  expect(flyout.querySelector("h2")!.nextElementSibling!.textContent).toBe(`1 of ${count}`);

  act(() => inSidebar("New thread").click());
  expect(
    document.querySelector<HTMLDialogElement>('dialog[aria-label="New thread in"]')?.open,
  ).toBe(true);
});

test("Mod+S goes between the full sidebar and the collapsed view last chosen, and Alt+Down moves a rail icon", async () => {
  sidebarMode.set("inbox");
  capabilities = { pins: {} };
  pinnedProjects.set(["local/p-ember", "local/p-photon"]);
  await renderApp();
  const modS = () => pressKey("s", { code: "KeyS", metaKey: true });
  modS();
  expect(sidebarView.get()).toBe("hidden");
  modS();
  expect(sidebarView.get()).toBe("full");
  act(() => setSidebarView("rail"));
  modS();
  expect(sidebarView.get()).toBe("full");
  modS();
  expect(sidebarView.get()).toBe("rail");

  const [first, second] = railPins();
  act(() => {
    inSidebar(first!).dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }),
    );
  });
  expect(railPins()).toEqual([second, first]);
});

test("a move on the rail leaves the full sidebar's other pins where they are", async () => {
  sidebarMode.set("inbox");
  capabilities = { pins: {} };
  pinnedProjects.set(["local/p-ember", "local/p-photon"]);
  // Another pin between them, which the rail doesn't show.
  pinLayout.set({ order: ["local/p-ember", "local/other", "local/p-photon", "local/last"] });
  sidebarView.set("rail");
  await renderApp();
  expect(railPins()).toEqual(["ember", "photon"]);
  act(() => {
    inSidebar("photon").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }),
    );
  });
  expect(railPins()).toEqual(["photon", "ember"]);
  expect(pinLayout.get().order).toEqual([
    "local/p-photon",
    "local/p-ember",
    "local/other",
    "local/last",
  ]);
  pinLayout.set({ order: [] });
});

test("on the rail, / opens All threads, and picked threads get their bar in it", async () => {
  sidebarMode.set("inbox");
  sidebarView.set("rail");
  withThread();
  await renderApp();
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  pressKey("/", { code: "Slash" });
  await settle();
  const flyout = document.querySelector<HTMLElement>("#sidebar .rail-flyout")!;
  expect(flyout.getAttribute("aria-label")).toBe("All threads");
  expect(flyout.querySelector('input[type="search"]')).toBeTruthy();
  const row = flyout.querySelector<HTMLElement>('[data-kind="thread"] [data-row]')!;
  await act(async () =>
    row.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true, ctrlKey: true })),
  );
  const bars = () => [
    ...document.querySelectorAll('#sidebar [role="toolbar"][aria-label="Selected threads"]'),
  ];
  expect(bars()).toHaveLength(1);
  expect(flyout.contains(bars()[0]!)).toBe(true);
});

test("toasts show in the rail's open list, and on the page again once the rail goes with it open", async () => {
  sidebarMode.set("inbox");
  sidebarView.set("rail");
  await renderApp();
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  pressKey("/", { code: "Slash" });
  // happy-dom has no popovers, so this is the event a browser sends once the list is open.
  await act(async () =>
    document
      .querySelector("#sidebar .rail-flyout")!
      .dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" })),
  );
  const toasts = () => [
    ...document.querySelectorAll('#sidebar [role="status"][aria-live="polite"]'),
  ];
  const inFlyout = () => toasts().map((n) => n.closest(".rail-flyout") !== null);
  expect(inFlyout()).toEqual([true]);
  act(() => setSidebarView("full"));
  expect(inFlyout()).toEqual([false]);
  act(() => setSidebarView("rail"));
  expect(inFlyout()).toEqual([false]);
});

test("without orchestratorDelete there's no Delete…, and another client's orchestrator.deleted removes the open orchestrator's row and leaves its page", async () => {
  capabilities = { orchestratorEdit: {} };
  await renderApp();
  expect(menuItem("ember", "Delete…")).toBeUndefined();
  await click(rowButton("ember"));
  expect(crumbs()).toEqual(["ember"]);

  await act(async () =>
    deliver({
      type: "event",
      event: {
        subscription: "s-1",
        seq: 8,
        time: "",
        event: { kind: "orchestrator.deleted", orchestrator: "p-ember" },
      },
    }),
  );
  await settle();
  expect(crumbs().at(-1)).toBe("New thread");
  expect(orchestratorRows()).toEqual(["photon"]);
});

/** A Project's card on the Projects page, which this opens, by its name (0090, 0093). */
const projectCard = (name: string) => {
  openProjectsPage();
  return [
    ...document.querySelectorAll<HTMLButtonElement>(
      'main li[data-kind="project"] button[data-row]',
    ),
  ].find((b) => b.querySelector("[data-title]")?.textContent === name)!;
};
/** The Projects page's cards' names, in the order they show. */
const projectNames = () =>
  [...document.querySelectorAll('main li[data-kind="project"] [data-title]')].map(
    (t) => t.textContent,
  );

/** A sidebar button, by its text. */
const sidebarButton = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("#sidebar button")].find(
    (b) => b.textContent === text,
  );

test("Projects are off until Settings › Beta turns them on, or a computer lists one (PLX-1582)", async () => {
  const essays: Repo = {
    id: "s-essays",
    name: "Essays",
    path: "/data/spaces/s-essays",
    project: true,
    createdAt: "2026-09-29T11:00:00Z",
  };
  capabilities = { projects: {} };
  projectsBeta.adopt(undefined);
  localStorage.removeItem("parallax.beta.projects");
  await renderApp();
  // Off: the head adds a repository, and offers no Projects page.
  expect(sidebarButton("New project")).toBeUndefined();
  expect(sidebarButton("Add repository")).toBeDefined();
  expect(sidebarButton("Projects")).toBeUndefined();
  expect(projectsBeta.get()).toBeUndefined();
  unmount();

  // Someone who already has a Project keeps them: the unset switch turns on, and stays on.
  answers["thread/list"] = () => ({ result: { repos: [parallax, essays], threads: [], seq: 7 } });
  await renderApp();
  expect(projectsBeta.get()).toBe(true);
  expect(localStorage.getItem("parallax.beta.projects")).toBe("true");
  expect(sidebarButton("New project")).toBeDefined();
  expect(sidebarButton("Projects")).toBeDefined();
  unmount();

  // A switch the user turned off stays off.
  projectsBeta.set(false);
  await renderApp();
  expect(projectsBeta.get()).toBe(false);
  expect(sidebarButton("Projects")).toBeUndefined();
});

test("Usage waits under More until Settings shows it in the head, and pinned Projects list by name", async () => {
  const essays: Repo = {
    id: "s-essays",
    name: "Essays",
    path: "/data/spaces/s-essays",
    project: true,
    createdAt: "2026-09-29T11:00:00Z",
  };
  capabilities = { projects: {} };
  answers["thread/list"] = () => ({ result: { repos: [essays], threads: [], seq: 7 } });
  await renderApp();
  // Folded under More, out of reach until it opens.
  const fold = () => sidebarButton("Usage")!.closest<HTMLElement>("[aria-controls], [id]")!;
  expect(fold().id).toBe(sidebarButton("More")!.getAttribute("aria-controls"));
  expect(fold().inert).toBe(true);
  await click(sidebarButton("More"));
  expect(fold().inert).toBe(false);
  await click(sidebarButton("Less"));
  expect(fold().inert).toBe(true);
  // Settings › Appearance › Sidebar's switch for it puts it in the head.
  await act(async () => sidebarNav.set({ ...sidebarNav.get(), usage: true }));
  expect(sidebarButton("Usage")!.closest("[inert]")).toBeNull();

  // Pinning a Project from its card lists it under Pinned as a card: its icon and "Project", then
  // its name, with no status. It opens the Project.
  openProjectsPage();
  await click(document.querySelector('main button[aria-label="Pin Essays"]'));
  expect(pinnedProjects.get()).toEqual(["local/s-essays"]);
  const pinned = () => document.querySelector('#sidebar section[aria-label="Pinned"]')!;
  const project = pinned().querySelector('li[data-kind="project"]')!;
  expect(project.querySelector("button[data-row]")!.textContent).toBe("ProjectEssays");
  expect(project.querySelector("[data-status]")!.textContent).toBe("");
  await click(project.querySelector("button[data-row]"));
  expect(crumbs()).toEqual(["Essays"]);

  // A pinned orchestrator thread lists after the pinned Projects, out of its folder.
  await act(async () => pinnedProjects.set([...pinnedProjects.get(), "local/p-ember"]));
  expect(
    [...pinned().querySelectorAll("li[data-kind] [data-title]")].map((t) => t.textContent),
  ).toEqual(["Essays", "ember"]);
  expect(
    [
      ...document.querySelectorAll(
        '#sidebar ul[aria-label="Threads"] li[data-kind="orchestrator"] [data-title]',
      ),
    ].map((t) => t.textContent),
  ).not.toContain("ember");
  await click(pinned().querySelector('li[data-kind="orchestrator"] button[data-row]'));
  expect(crumbs()).toEqual(["ember"]);

  // The heading folds the section, and a card's pin unpins it.
  await click(pinned().querySelector("button[aria-expanded]"));
  expect(project.closest("[inert]")).not.toBeNull();
  await click(pinned().querySelector("button[aria-expanded]"));
  expect(project.closest("[inert]")).toBeNull();
  await click(pinned().querySelector('button[aria-label="Unpin Essays"]'));
  expect(pinnedProjects.get()).toEqual(["local/p-ember"]);
});

test("the Projects page filters, sorts, and searches its cards, and says when nothing matches", async () => {
  const project = (
    id: string,
    name: string,
    createdAt: string,
    extra: Partial<Repo> = {},
  ): Repo => ({
    id,
    name,
    path: `/data/spaces/${id}`,
    project: true,
    createdAt,
    ...extra,
  });
  const repos = [
    project("s-essays", "Essays", "2026-09-27T10:00:00Z", { files: ["/data/uploads/a/brief.pdf"] }),
    project("s-apartment", "Apartment", "2026-09-29T10:00:00Z", { instructions: "Be brief." }),
    project("s-recipes", "Recipes", "2026-09-28T10:00:00Z"),
  ];
  const thread = (id: string, project: string, createdAt: string): Thread => ({
    id,
    repo: project,
    createdAt,
    title: id,
  });
  const threads = [
    thread("t-1", "s-recipes", "2026-09-30T09:00:00Z"),
    thread("t-2", "s-recipes", "2026-09-29T09:00:00Z"),
    thread("t-3", "s-essays", "2026-09-28T09:00:00Z"),
  ];
  capabilities = { projects: {} };
  answers["thread/list"] = () => ({ result: { repos, threads, seq: 7 } });
  pinnedProjects.set(["local/s-apartment"]);
  await renderApp();
  openProjectsPage();
  await settle();
  // Its own heading names it; the top bar doesn't repeat it.
  expect(crumbs()).toEqual([]);
  // Most recently active first, then each sort the menu offers.
  expect(projectNames()).toEqual(["Recipes", "Apartment", "Essays"]);
  const sortBy = async (label: string) =>
    click(
      [...document.querySelectorAll('main [role="menuitemradio"]')].find(
        (b) => b.textContent === label,
      ),
    );
  await sortBy("Name");
  expect(projectNames()).toEqual(["Apartment", "Essays", "Recipes"]);
  await sortBy("Created");
  expect(projectNames()).toEqual(["Apartment", "Recipes", "Essays"]);
  await sortBy("Most threads");
  expect(projectNames()).toEqual(["Recipes", "Essays", "Apartment"]);

  // A card's details: its threads, files, and instructions.
  const details = (name: string) =>
    projectCard(name).querySelector("[data-title]")!.nextElementSibling!.textContent;
  expect(details("Essays")).toBe("1 thread1 file");
  expect(details("Apartment")).toBe("0 threadsInstructions");

  // Each filter, then a search, which nothing matches.
  const show = async (name: string) =>
    click(
      [...document.querySelectorAll('main fieldset[aria-label="Show"] label')].find(
        (l) => l.textContent === name,
      ),
    );
  await show("Pinned");
  expect(projectNames()).toEqual(["Apartment"]);
  await show("With files");
  expect(projectNames()).toEqual(["Essays"]);
  await show("With instructions");
  expect(projectNames()).toEqual(["Apartment"]);
  await show("All");
  typeInto(
    document.querySelector<HTMLInputElement>('main input[aria-label="Search projects"]')!,
    "zzz",
  );
  await settle();
  expect(projectNames()).toEqual([]);
  expect(document.querySelector("main")!.textContent).toContain("Nothing matches “zzz”.");
  await click(
    [...document.querySelectorAll("main button")].find(
      (b) => b.textContent === "Show all projects",
    ),
  );
  expect(projectNames()).toEqual(["Recipes", "Essays", "Apartment"]);
});

test("a Project is made from the Projects page, opens to New thread in it, and keeps its icon, instructions, and files", async () => {
  capabilities = { projects: {}, projectContext: {}, threadAttention: {} };
  const project: Repo = {
    id: "s-essays",
    name: "Essays",
    path: "/data/spaces/s-essays",
    project: true,
    createdAt: "2026-09-29T11:00:00Z",
    files: ["/data/uploads/a/brief.pdf", "/data/uploads/b/notes.md"],
  };
  answers["project/create"] = (p) => ({ result: { repo: { ...project, id: p["id"], files: [] } } });
  answers["repo/update"] = (p) => ({
    result: { repo: { ...project, ...p, id: p["repo"] } },
  });
  await renderApp();
  openProjectsPage();
  const create = [...document.querySelectorAll("dialog")].find(
    (d) => d.querySelector("h2")?.textContent === "Create Project",
  )!;
  await click(
    [...document.querySelectorAll("main button")].find((b) => b.textContent === "New project"),
  );
  typeInto(create.querySelector<HTMLInputElement>('input[aria-label="Name"]')!, " Essays ");
  await act(async () => create.querySelector("form")!.requestSubmit());
  await settle();
  const [made] = calls("project/create");
  expect(made).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: "Essays" });
  // A Project's page is the Project, so its crumbs end there.
  expect(crumbs()).toEqual(["Essays"]);
  // Its icon in the header opens the icon picker under it.
  const icon = document.querySelector<HTMLElement>('main button[aria-label="Change icon"]')!;
  await click(icon);
  expect(popoverSources.at(-1)).toBe(icon);

  // Its instructions and files, in the tray under the composer.
  await click(document.querySelector('main button[aria-label="Add instructions"]'));
  const editor = [...document.querySelectorAll<HTMLDialogElement>("main dialog")].find(
    (d) => d.querySelector("h2")?.textContent === "Instructions for Essays",
  )!;
  expect(editor.open).toBe(true);
  const box = editor.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      box,
      "Cite a source for every claim.",
    );
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => editor.querySelector("form")!.requestSubmit());
  await settle();
  expect(calls("repo/update")).toEqual([
    { repo: made!["id"], instructions: "Cite a source for every claim." },
  ]);

  const files = document.querySelector('main section[aria-label="Files"]')!;
  expect(
    [...files.querySelectorAll('button[aria-label^="Remove "]')].map((b) =>
      b.getAttribute("aria-label"),
    ),
  ).toEqual(["Remove brief.pdf", "Remove notes.md"]);
  await click(files.querySelector('button[aria-label="Remove brief.pdf"]'));
  expect(calls("repo/update").at(-1)).toEqual({
    repo: made!["id"],
    files: ["/data/uploads/b/notes.md"],
  });
});

test("Add puts this computer's other threads in a Project, and each archives from its card", async () => {
  capabilities = { projects: {}, projectThreads: {} };
  const project: Repo = {
    id: "s-essays",
    name: "Essays",
    path: "/data/spaces/s-essays",
    project: true,
    createdAt: "2026-09-29T10:00:00Z",
  };
  const scratch: Repo = {
    id: "r-scratch",
    name: "scratch",
    path: "/data/scratch",
    scratch: true,
    createdAt: "2026-09-29T09:00:00Z",
  };
  const fix = { ...flaky, title: "Fix the flaky test" };
  const draft: Thread = {
    id: "t-draft",
    repo: scratch.id,
    createdAt: "2026-09-29T11:30:00Z",
    title: "Draft the intro",
  };
  const outline: Thread = {
    id: "t-outline",
    repo: project.id,
    createdAt: "2026-09-29T10:30:00Z",
    title: "Outline",
  };
  answers["thread/list"] = () => ({
    result: { repos: [parallax, scratch, project], threads: [fix, draft, outline], seq: 7 },
  });
  answers["thread/setProject"] = (p) => ({
    result: {
      threads: (p["threads"] as string[]).map((id) => ({
        ...[fix, draft].find((t) => t.id === id)!,
        ...(p["project"] ? { project: p["project"] as string } : {}),
      })),
    },
  });
  await renderApp();
  await click(projectCard("Essays"));
  const threads = () =>
    [...document.querySelectorAll('main section[aria-label="Threads"] > ul > li')].map(
      (li) => li.querySelector("button span.font-semibold")?.textContent,
    );
  expect(threads()).toEqual(["Outline"]);

  // The picker lists the threads outside the Project, newest first, but not one started in it.
  await click(document.querySelector('main button[aria-label="Add threads"]'));
  const picker = document.querySelector('ul[aria-label="Threads to add"]')!.closest("dialog")!;
  expect(picker.open).toBe(true);
  const boxes = () => [...picker.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(boxes().map((b) => b.getAttribute("aria-label"))).toEqual([
    "Add Draft the intro",
    "Add Fix the flaky test",
  ]);
  await click(boxes()[0]);
  expect(picker.querySelector('button[type="submit"]')!.textContent).toBe("Add");
  await act(async () => picker.querySelector("form")!.requestSubmit());
  await settle();
  expect(calls("thread/setProject")).toEqual([{ threads: ["t-draft"], project: "s-essays" }]);
  expect(picker.open).toBe(false);
  expect(threads()).toEqual(["Draft the intro", "Outline"]);

  // Each card archives as the sidebar's does.
  answers["thread/archive"] = (p) => ({
    result: { thread: { ...draft, project: project.id, archived: p["archived"] as boolean } },
  });
  const row = document.querySelector('main section[aria-label="Threads"] > ul > li')!;
  await click(row.querySelector('button[title="Archive (E)"]'));
  expect(calls("thread/archive")).toEqual([{ runId: "t-draft", archived: true }]);
  expect(threads()).toEqual(["Outline"]);
});

test("Thread details adds the open thread to a Project and takes it out", async () => {
  capabilities = { projects: {}, projectThreads: {} };
  const project: Repo = {
    id: "s-essays",
    name: "Essays",
    path: "/data/spaces/s-essays",
    project: true,
    createdAt: "2026-09-29T10:00:00Z",
  };
  const draft: Thread = {
    id: "t-draft",
    repo: parallax.id,
    createdAt: "2026-09-29T11:30:00Z",
    title: "Draft the intro",
  };
  answers["thread/list"] = () => ({
    result: { repos: [parallax, project], threads: [draft], seq: 7 },
  });
  answers["thread/setProject"] = (p) => ({
    result: {
      threads: [{ ...draft, ...(p["project"] ? { project: p["project"] as string } : {}) }],
    },
  });
  await renderApp();
  await click(document.querySelector('#sidebar li[data-kind="thread"] button'));

  const details = document.getElementById("thread-details")!;
  await click(details.querySelector('button[aria-label="Add to a Project"]'));
  const projects = () => [
    ...details.querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Projects"] button'),
  ];
  expect(projects().map((b) => b.textContent)).toEqual(["Essays"]);
  await click(projects()[0]);
  expect(calls("thread/setProject")).toEqual([{ threads: ["t-draft"], project: "s-essays" }]);
  expect(details.querySelector('button[aria-label="Project: Essays"]')).not.toBeNull();

  await click(projects().find((b) => b.textContent === "Remove from Project"));
  expect(calls("thread/setProject").at(-1)).toEqual({ threads: ["t-draft"] });
  expect(details.querySelector('button[aria-label="Project: Essays"]')).toBeNull();
});

test("with Tabs on, a Project's page that opens first keeps its tab", async () => {
  threadTabs.set(true);
  onTestFinished(() => threadTabs.set(false));
  capabilities = { projects: {}, projectThreads: {}, projectContext: {} };
  answers["thread/list"] = () => ({
    result: {
      repos: [
        {
          id: "s-essays",
          name: "Essays",
          path: "/data/spaces/s-essays",
          project: true,
          createdAt: "2026-09-29T11:00:00Z",
        },
      ],
      threads: [],
      seq: 7,
    },
  });
  await renderApp();
  expect(crumbs()).toEqual(["Essays"]);
  expect(document.querySelector('button[aria-label="New tab"]')).not.toBeNull();
});

test("a Project's page adds threads from another computer, making the Project there", async () => {
  capabilities = { projects: {}, projectThreads: {}, projectContext: {} };
  sshHosts = [{ id: "h-mini", name: "Mac mini", destination: "mini" }];
  const essays: Repo = {
    id: "s-essays",
    name: "Essays",
    path: "/data/spaces/s-essays",
    project: true,
    instructions: "Write plainly.",
    createdAt: "2026-09-29T10:00:00Z",
  };
  const thread = (id: string, title: string, extra: Partial<Thread> = {}): Thread => ({
    id,
    repo: parallax.id,
    title,
    createdAt: "2026-09-29T11:00:00Z",
    ...extra,
  });
  const live = thread("t-live", "Live");
  const old = thread("t-old", "Old", { archived: true });
  const lead = thread("t-lead", "Lead", { repo: "p-lead" });
  const child = thread("t-child", "Child", { repo: "p-lead", parent: "t-lead" });
  const onMini = [live, old, lead, child];
  const outline = thread("t-outline", "Outline", { repo: essays.id });
  answers["thread/list"] = (_, host) => ({
    result:
      host === "h-mini"
        ? { repos: [parallax], threads: onMini, seq: 7 }
        : { repos: [essays], threads: [outline], seq: 7 },
  });
  answers["orchestrator/list"] = (_, host) => ({
    result: {
      orchestrators:
        host === "h-mini"
          ? [{ ...orchestrator("lead", "2026-09-29T09:00:00Z"), run: "t-lead" }]
          : [],
      seq: 7,
    },
  });
  let made = "";
  answers["project/create"] = (p) => {
    made = p["id"] as string;
    return { result: { repo: { ...essays, id: made, instructions: undefined } } };
  };
  answers["repo/update"] = (p) => ({
    result: { repo: { ...essays, id: p["repo"], instructions: p["instructions"] } },
  });
  answers["thread/setProject"] = (p) => ({
    result: {
      threads: (p["threads"] as string[]).map((id) => ({
        ...onMini.find((t) => t.id === id)!,
        project: p["project"] as string,
      })),
    },
  });
  answers["thread/archive"] = (p) => {
    const thread = onMini.find((t) => t.id === p["runId"])!;
    thread.archived = p["archived"] as boolean;
    return { result: { thread: { ...thread } } };
  };
  const onHost = (method: string) =>
    request.mock.calls.filter(([, m]) => m === method).map(([host, , params]) => [host, params]);
  await renderApp();
  await click(projectCard("Essays"));

  // The Mac mini's threads list, archived and orchestrator threads too, but not the child.
  await click(document.querySelector('main button[aria-label="Add threads"]'));
  const picker = document.querySelector('ul[aria-label="Threads to add"]')!.closest("dialog")!;
  const box = (title: string) =>
    picker.querySelector<HTMLInputElement>(`input[aria-label="Add ${title}"]`);
  expect(box("Live")).not.toBeNull();
  expect(box("Old")).not.toBeNull();
  expect(box("Lead")).not.toBeNull();
  expect(box("Child")).toBeNull();
  expect(box("Outline")).toBeNull();

  await click(box("Live"));
  await click(box("Old"));
  await act(async () => picker.querySelector("form")!.requestSubmit());
  await settle();

  const [[createdOn, created]] = onHost("project/create") as [[string, { id: string }]];
  expect(createdOn).toBe("h-mini");
  expect(onHost("repo/update")).toEqual([
    ["h-mini", { repo: created.id, instructions: "Write plainly." }],
  ]);
  expect(onHost("thread/setProject")).toEqual([
    ["h-mini", { threads: ["t-live", "t-old"], project: created.id }],
  ]);
  expect(onHost("thread/archive")).toEqual([["h-mini", { runId: "t-old", archived: false }]]);
  expect(
    [...document.querySelectorAll('main section[aria-label="Threads"] > ul > li')].map(
      (li) => li.querySelector("button span.font-semibold")?.textContent,
    ),
  ).toEqual(expect.arrayContaining(["Live", "Old", "Outline"]));
});

test("Thread details offers another computer's Project on a computer with none", async () => {
  capabilities = { projects: {}, projectThreads: {} };
  sshHosts = [{ id: "h-mini", name: "Mac mini", destination: "mini" }];
  const essays: Repo = {
    id: "s-essays",
    name: "Essays",
    path: "/data/spaces/s-essays",
    project: true,
    createdAt: "2026-09-29T10:00:00Z",
  };
  const draft: Thread = {
    id: "t-draft",
    repo: parallax.id,
    title: "Draft the intro",
    createdAt: "2026-09-29T11:00:00Z",
  };
  answers["thread/list"] = (_, host) => ({
    result:
      host === "h-mini"
        ? { repos: [parallax], threads: [draft], seq: 7 }
        : { repos: [essays], threads: [], seq: 7 },
  });
  answers["project/create"] = (p) => ({ result: { repo: { ...essays, id: p["id"] } } });
  answers["thread/setProject"] = (p) => ({
    result: { threads: [{ ...draft, project: p["project"] as string }] },
  });
  await renderApp();
  await click(document.querySelector('#sidebar li[data-kind="thread"] button'));

  const details = document.getElementById("thread-details")!;
  await click(details.querySelector('button[aria-label="Add to a Project"]'));
  const projects = [
    ...details.querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Projects"] button'),
  ];
  expect(projects.map((b) => b.textContent)).toEqual(["Essays"]);
  await click(projects[0]);

  const [made] = calls("project/create");
  expect(made).toMatchObject({ name: "Essays" });
  expect(calls("thread/setProject")).toEqual([{ threads: ["t-draft"], project: made!["id"] }]);
  expect(details.querySelector('button[aria-label="Project: Essays"]')).not.toBeNull();
});

test("a sidebar row's actions add its thread to a Project", async () => {
  capabilities = { projects: {}, projectThreads: {} };
  const essays: Repo = {
    id: "s-essays",
    name: "Essays",
    path: "/data/spaces/s-essays",
    project: true,
    createdAt: "2026-09-29T10:00:00Z",
  };
  const draft: Thread = {
    id: "t-draft",
    repo: parallax.id,
    createdAt: "2026-09-29T11:30:00Z",
    title: "Draft the intro",
  };
  answers["thread/list"] = () => ({
    result: { repos: [parallax, essays], threads: [draft], seq: 7 },
  });
  answers["thread/setProject"] = (p) => ({
    result: { threads: [{ ...draft, project: p["project"] as string }] },
  });
  await renderApp();
  const row = document.querySelector('#sidebar li[data-kind="thread"]')!;
  // happy-dom has no popovers: send the actions menu the event a browser sends as it opens.
  await act(async () =>
    row
      .querySelector('[role="menu"][aria-label="Thread actions"]')!
      .dispatchEvent(Object.assign(new Event("beforetoggle"), { newState: "open" })),
  );
  const item = [...row.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (b) => b.textContent === "Add to Project…",
  );
  await click(item);
  await click(row.querySelector('[role="menu"][aria-label="Projects"] button'));
  expect(calls("thread/setProject")).toEqual([{ threads: ["t-draft"], project: "s-essays" }]);
});

test("a sidebar row's actions offer another computer's Project on a computer with none", async () => {
  capabilities = { projects: {}, projectThreads: {} };
  sshHosts = [{ id: "h-mini", name: "Mac mini", destination: "mini" }];
  const essays: Repo = {
    id: "s-essays",
    name: "Essays",
    path: "/data/spaces/s-essays",
    project: true,
    createdAt: "2026-09-29T10:00:00Z",
  };
  const draft: Thread = {
    id: "t-draft",
    repo: parallax.id,
    title: "Draft the intro",
    createdAt: "2026-09-29T11:00:00Z",
  };
  answers["thread/list"] = (_, host) => ({
    result:
      host === "h-mini"
        ? { repos: [parallax], threads: [draft], seq: 7 }
        : { repos: [essays], threads: [], seq: 7 },
  });
  await renderApp();
  const row = document.querySelector('#sidebar li[data-kind="thread"]')!;
  await act(async () =>
    row
      .querySelector('[role="menu"][aria-label="Thread actions"]')!
      .dispatchEvent(Object.assign(new Event("beforetoggle"), { newState: "open" })),
  );
  expect([...row.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toContain(
    "Add to Project…",
  );
  const projects = row.querySelector('[role="menu"][aria-label="Projects"]')!;
  expect(projects.querySelector("button")?.textContent).toBe("Essays");
  // Opening it lands on its first Project, not Remove from Project.
  await act(async () =>
    projects.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" })),
  );
  expect(document.activeElement?.textContent).toBe("Essays");
});

test("a row counts unpushed commits for a repo's thread, and none for a thread with no repo", async () => {
  const scratch: Repo = {
    id: "r-scratch",
    name: "scratch",
    path: "/data/scratch",
    scratch: true,
    createdAt: "2026-09-29T09:00:00Z",
  };
  const chat: Thread = { id: "t-chat", repo: scratch.id, createdAt: "2026-09-29T11:30:00Z" };
  const done = { status: "completed" as const, branch: "parallax/work" };
  answers["thread/list"] = () => ({
    result: { repos: [parallax, scratch], threads: [flaky, chat], seq: 7 },
  });
  answers["agent/list"] = () => ({
    result: {
      runs: [
        { ...orchestratorRun(flaky.id, "Fix the flaky test"), ...done, project: parallax.id },
        { ...orchestratorRun(chat.id, "NFA to DFA help"), ...done, project: scratch.id },
      ],
      seq: 7,
    },
  });
  answers["agent/gitStatus"] = () => ({
    result: { branch: "parallax/work", changes: 0, upstream: null, ahead: 2, behind: 0 },
  });
  await renderApp();
  const unpushed = (title: string) =>
    [...document.querySelectorAll('#sidebar li[data-kind="thread"]')]
      .find((li) => li.querySelector("[data-title]")?.textContent === title)
      ?.querySelector('[title="2 commits not pushed"]');
  expect(unpushed("Fix the flaky test")).not.toBeNull();
  expect(unpushed("NFA to DFA help")).toBeNull();
});

test("an orchestrator with nothing going on shows its branch where its name says its repo", async () => {
  sidebarMode.set("inbox");
  const lead = (name: string, extra: Partial<Orchestrator>): Orchestrator => ({
    ...orchestrator(name, "2026-09-29T10:00:00Z"),
    run: `t-${name}`,
    ...extra,
  });
  const orchestrators = [
    lead("Parallax", { integrationBranch: "parallax/cut-1a2b3c4d", repoPath: parallax.path }),
    lead("uncut", { repoPath: parallax.path }),
    lead("notes", { repoPath: "", branch: undefined }),
  ];
  const threads: Thread[] = orchestrators.map((o) => ({
    id: o.run!,
    repo: parallax.id,
    createdAt: "2026-09-29T09:00:00Z",
  }));
  answers["thread/list"] = () => ({ result: { repos: [parallax], threads, seq: 7 } });
  answers["orchestrator/list"] = () => ({ result: { orchestrators, seq: 7 } });
  answers["agent/list"] = () => ({
    result: {
      runs: orchestrators.map((o): AgentRun => ({
        ...orchestratorRun(o.run!, "Plan"),
        status: "completed",
      })),
      seq: 7,
    },
  });
  await renderApp();
  const line = (name: string) => rowButton(name).querySelector("[data-status]")?.textContent;
  expect(line("Parallax")).toBe("parallax/cut-1a2b3c4d");
  expect(line("uncut")).toBe("parallax");
  expect(line("notes")).toBe("No repo");
});

test("an orchestrator at work stays in the list as a stack of its threads, not in Working (0113)", async () => {
  sidebarMode.set("inbox");
  const lead = { ...orchestrator("ember", "2026-09-29T09:00:00Z"), run: orchestratorRunId };
  const threads: Thread[] = [
    { id: orchestratorRunId, repo: parallax.id, createdAt: "2026-09-29T09:00:00Z" },
    { id: "t-flaky", repo: parallax.id, createdAt: "2026-09-29T09:00:00Z" },
  ];
  answers["thread/list"] = () => ({ result: { repos: [parallax], threads, seq: 7 } });
  answers["orchestrator/list"] = () => ({ result: { orchestrators: [lead], seq: 7 } });
  const { project: _, ...plain } = subagent("t-flaky", "Fix the flaky test");
  answers["agent/list"] = () => ({
    result: {
      runs: [
        orchestratorRun(orchestratorRunId, "Plan"),
        subagent("t-1", "Write the notes"),
        subagent("t-2", "Fix the icon"),
        { ...plain, orchestratorThread: undefined },
      ],
      seq: 7,
    },
  });
  await renderApp();
  const list = document.querySelector('#sidebar ul[aria-label="Threads"]')!;
  const [stack, ...others] = list.querySelectorAll("li");
  expect(others).toEqual([]);
  expect(stack!.querySelector("[data-status]")!.textContent).toBe("2 threads working");
  expect(stack!.querySelectorAll("[data-card]")).toHaveLength(2);
});

test("Inbox has a Projects button beside its search and Pull requests in the Profile menu but no Projects drawer, and Traditional lists each orchestrator as a row in its folder with Projects in its head", async () => {
  sidebarMode.set("inbox");
  // photon works in parallax; ember's repo isn't listed.
  answers["orchestrator/list"] = () => ({
    result: {
      orchestrators: [
        orchestrator("ember", "2026-09-26T12:00:00Z"),
        { ...orchestrator("photon", "2026-09-29T09:00:00Z"), repoPath: parallax.path },
      ],
      seq: 7,
    },
  });
  await renderApp();
  const sidebar = document.getElementById("sidebar")!;
  expect(
    [...sidebar.querySelectorAll("details summary")].some((s) =>
      s.textContent?.startsWith("Projects"),
    ),
  ).toBe(false);
  // An orchestrator thread lists by activity as a thread does, as a stack (0113): its name and age,
  // then with nothing going on, its repo.
  const rows = () =>
    [...sidebar.querySelectorAll('ul[aria-label="Threads"] li[data-kind="orchestrator"]')].map(
      (li) => li.querySelector("button[data-row]")!.textContent,
    );
  expect(rows()).toEqual(["photon3hparallax", "ember3dNo repo"]);
  expect(sidebar.querySelector('button[aria-label="New project or repository"]')).not.toBeNull();
  // Inbox's Pull requests and Usage are in the Profile menu, not the footer.
  const menuPages = () =>
    [...sidebar.querySelectorAll('[role="menu"][aria-label="Account"] [role="menuitem"]')]
      .map((b) => b.textContent)
      .filter((text) => text === "Pull requests" || text === "Usage");
  expect(menuPages()).toEqual(["Pull requests", "Usage"]);
  expect(sidebar.querySelector('button[aria-label="Pull requests"]')).toBeNull();
  expect(sidebar.querySelector('button[aria-label="Usage"]')).toBeNull();
  const projectsButton = sidebar.querySelector<HTMLButtonElement>('button[aria-label="Projects"]')!;
  await click(projectsButton);
  expect(projectsButton.getAttribute("aria-pressed")).toBe("true");

  await act(async () => sidebarMode.set("traditional"));
  expect(menuPages()).toEqual([]);
  // Under its repo's folder, which names the repo, it says its branch.
  expect(rows()).toEqual(["photon3hmain", "ember3dmain"]);
  expect(sidebarButton("Projects")).toBeDefined();
});

test("the add palette offers New Project first where the host makes Projects, and it opens Create Project; New orchestrator thread is in New thread's picker", async () => {
  await renderApp();
  await openPalette();
  expect(paletteOption("New Project")).toBeUndefined();
  act(() => dialog().close());

  capabilities = { projects: {} };
  unmount();
  await renderApp();
  await openPalette();
  expect(paletteOptions().indexOf(paletteOption("New Project")!)).toBe(0);
  expect(paletteOption("New orchestrator thread")).toBeUndefined();
  await click(paletteOption("New Project"));
  expect(dialog().open).toBe(false);
  const create = [...document.querySelectorAll("dialog")].find(
    (d) => d.querySelector("h2")?.textContent === "Create Project",
  )!;
  expect(create.open).toBe(true);
});

/** A daemon with 0093's backing Thread row, unlike the legacy fixtures above. */
function withOrchestratorThread() {
  capabilities = {
    pins: {},
    threadAttention: {},
    threadLineage: {},
    threadFork: {},
    projectThreads: {},
    autoResume: {},
    orchestratorEdit: {},
    orchestratorAutonomy: {},
    orchestratorEpochs: {},
    orchestratorDelete: {},
  };
  let thread: Thread = {
    id: orchestratorRunId,
    repo: "p-ember",
    createdAt: "2026-09-20T12:00:00Z",
    seenAt: "2026-09-29T12:00:00Z",
  };
  const project: Repo = {
    id: "s-essays",
    name: "Essays",
    path: "/data/essays",
    project: true,
    createdAt: thread.createdAt,
  };
  const run = { ...orchestratorRun(thread.id, "Keep working"), status: "completed" as const };
  answers["orchestrator/list"] = () => ({
    result: {
      orchestrators: [{ ...orchestrator("ember", "2026-09-29T12:00:00Z"), run: thread.id }],
      seq: 7,
    },
  });
  answers["thread/list"] = () => ({
    result: { repos: [parallax, project], threads: [thread], seq: 7 },
  });
  answers["agent/list"] = () => ({ result: { runs: [run], seq: 7 } });
  answers["thread/update"] = (p) => {
    thread = { ...thread, ...(p["pinned"] !== undefined && { pinned: p["pinned"] as boolean }) };
    return { result: { thread } };
  };
  answers["thread/archive"] = (p) => {
    thread = { ...thread, archived: p["archived"] as boolean };
    return { result: { thread } };
  };
  answers["thread/setProject"] = (p) => {
    thread = { ...thread, project: p["project"] as string };
    return { result: { threads: [thread] } };
  };
  answers["host/settings/get"] = () => ({ result: { autoResume: false } });
  answers["agent/autoResume"] = () => ({ result: {} });
  answers["orchestrator/fresh"] = () => ({ result: { run } });
  answers["agent/events"] = serveEvents(() => [run]);
  return { run };
}

/** Native popovers are opened explicitly because happy-dom has no default click behavior. */
async function threadMenu() {
  const card = rowButton("ember").closest("li")!;
  const menu = card.querySelector<HTMLDivElement>(
    '[role="menu"][aria-label="Orchestrator actions"]',
  )!;
  await act(async () => menu.showPopover());
  await settle();
  return (label: string) =>
    [...menu.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find((b) =>
      b.textContent?.startsWith(label),
    )!;
}

test("an orchestrator's backing thread gets the shared actions, pins and archives by its run id", async () => {
  withOrchestratorThread();
  await renderApp();
  expect(orchestratorRows()).toEqual(["ember"]);
  expect(sidebarTitles()).toEqual([]);
  let item = await threadMenu();
  for (const label of [
    "Pin to top",
    "Mark as unread",
    "Rename",
    "Archive",
    "Fork…",
    "Add to Project…",
    "Resume after usage limits",
    "Change icon…",
    "Autonomy…",
    "Fresh session",
    "Delete…",
  ])
    expect(item(label), label).toBeDefined();
  await click(item("Pin to top"));
  expect(calls("thread/update")).toContainEqual({ runId: orchestratorRunId, pinned: true });
  expect(rowButton("ember").closest("li")!.querySelector('[aria-label="Unpin"]')).not.toBeNull();
  item = await threadMenu();
  await click(item("Unpin"));
  expect(calls("thread/update")).toContainEqual({ runId: orchestratorRunId, pinned: false });
  item = await threadMenu();
  document.documentElement.classList.add("reduce-motion");
  await click(item("Archive"));
  document.documentElement.classList.remove("reduce-motion");
  expect(calls("thread/archive")).toEqual([{ runId: orchestratorRunId, archived: true }]);
});

test("shared orchestrator actions retain orchestration navigation, Project assignment, auto resume and cascading delete", async () => {
  withOrchestratorThread();
  await renderApp();
  let item = await threadMenu();
  await click(item("Add to Project…"));
  const picker = rowButton("ember")
    .closest("li")!
    .querySelector('[role="menu"][aria-label="Projects"]')!;
  await click([...picker.querySelectorAll("button")].find((b) => b.textContent === "Essays"));
  expect(calls("thread/setProject")).toEqual([
    { threads: [orchestratorRunId], project: "s-essays" },
  ]);
  item = await threadMenu();
  await click(item("Resume after usage limits"));
  expect(calls("agent/autoResume")).toEqual([{ runId: orchestratorRunId, autoResume: true }]);
  item = await threadMenu();
  await click(item("Fresh session"));
  expect(calls("orchestrator/fresh")).toEqual([{ orchestrator: "p-ember" }]);
  await click(rowButton("ember"));
  expect(crumbs()).toEqual(["ember"]);
  item = await threadMenu();
  await click(item("Delete…"));
  expect(deleteDialog().querySelector("h2")!.textContent).toBe("Delete this orchestrator?");
});

test("backed orchestrator keyboard actions share pin and unread state but rename orchestration", async () => {
  withOrchestratorThread();
  answers["orchestrator/update"] = (p) => ({
    result: {
      orchestrator: {
        ...orchestrator(p["name"] as string, "2026-09-29T12:00:00Z"),
        id: "p-ember",
        run: orchestratorRunId,
      },
    },
  });
  await renderApp();
  const key = async (value: string) => {
    await act(async () =>
      rowButton("ember").dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true })),
    );
    await settle();
  };
  await key("u");
  expect(rowButton("ember").textContent).toContain("Done");
  await key("p");
  expect(calls("thread/update")).toContainEqual({ runId: orchestratorRunId, pinned: true });
  await key("r");
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Thread name"]')!;
  typeInto(input, "new ember");
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(calls("orchestrator/update")).toEqual([{ orchestrator: "p-ember", name: "new ember" }]);
});
