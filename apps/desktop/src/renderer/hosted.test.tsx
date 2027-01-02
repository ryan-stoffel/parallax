// @vitest-environment happy-dom
import { expect, test, vi } from "vite-plus/test";

import { HOSTED_BUILDS } from "./hosted/builds";
import type { Again, FlowEnv, Reached } from "./hosted/flow";
import { CHANNEL } from "./hosted/signOut";
import type { Kept } from "./hosted/store";

// PLX-1656: a document preview's CSS can't restyle the code on the first computer's confirm
// screen, since nothing that renders a preview has loaded while that screen shows. Each module
// below records when it loads. The app, once loaded, shows a hostile preview: a document's
// `position: fixed` element over the whole page, showing another code.
const loaded: string[] = [];
const previews = ["documents", "DocumentView", "FileCards", "docx", "pptx", "xlsx"];
function mockApp() {
  vi.doMock("./main", () => {
    loaded.push("main");
    const hostile = document.createElement("div");
    hostile.dataset["hostile"] = "";
    hostile.setAttribute(
      "style",
      "position: fixed; inset: 0; z-index: 2147483647; background: white; font-size: 4rem",
    );
    hostile.textContent = "Is this code on a device you use? 999 999";
    document.body.append(hostile);
    return {};
  });
  for (const name of previews) vi.doMock(`./${name}`, () => (loaded.push(name), {}));
  vi.doMock("docx-preview", () => (loaded.push("docx-preview"), {}));
}

// The flow to a computer, held on its compare screen until the test lets it through, or, with
// `reached` set, straight into the app on that computer. `runs` counts how often a page ran it: the
// only code that shows a compare screen. With `broken` set, its steps can't run.
const flow = vi.hoisted(() => ({
  runs: 0,
  env: undefined as FlowEnv | undefined,
  again: undefined as Again | undefined,
  through: undefined as ((reached: Reached) => void) | undefined,
  reached: undefined as Reached | undefined,
  broken: undefined as Error | undefined,
  compare: { name: "Studio", code: "123456" },
}));
vi.mock("./hosted/flow", async (original) => ({
  ...(await original<typeof import("./hosted/flow")>()),
  reach: (env: FlowEnv, again?: Again) => {
    flow.runs++;
    flow.env = env;
    flow.again = again;
    if (flow.broken) return Promise.reject(flow.broken);
    if (flow.reached) return Promise.resolve(flow.reached);
    void env.show({ kind: "compare", ...flow.compare });
    return new Promise<Reached>((resolve) => (flow.through = resolve));
  },
}));
// Past the confirm screen, a socket that never opens, unless a test gives one.
const relay = vi.hoisted(() => ({
  open: (..._with: unknown[]) => new Promise<WebSocket>(() => {}),
}));
vi.mock("./hosted/relay", () => ({
  listHosts: vi.fn(),
  post: vi.fn(),
  openSocket: (...args: unknown[]) => relay.open(...args),
}));
const kept = vi.hoisted(() => ({
  now: { hosts: {}, token: { token: "t", expiresAt: Date.now() + 60_000 } } as unknown as Kept,
  saved: [] as Kept[],
}));
vi.mock("./hosted/store", () => ({
  load: async () => kept.now,
  change: async (edit: (now: Kept) => void) => {
    edit(kept.now);
    kept.saved.push(kept.now);
    return kept.now;
  },
  clear: async () => {},
}));

/** A new page: the hosted client's HTML, and its entry run on it, with every module loaded anew. */
async function loadPage() {
  vi.stubGlobal("__PARALLAX_HOSTED__", HOSTED_BUILDS.staging);
  document.body.innerHTML = `<div id="boot"></div><div id="root"></div>`;
  vi.resetModules();
  mockApp();
  await import("./hosted");
}

test("nothing that renders a document preview loads while the confirm screen shows", async () => {
  await loadPage();
  await vi.waitFor(() => expect(document.body.textContent).toContain("123 456"));
  expect(document.body.textContent).toContain("Is this code on a device you use?");
  expect(loaded).toEqual([]);

  // Confirmed and allowed: the app loads.
  flow.through!({ hostId: "h1", name: "Studio", session: "s" } as Reached);
  await vi.waitFor(() => expect(loaded).toEqual(["main"]));
  expect(document.getElementById("boot")).toBeNull();
});

test("Try again runs the steps again in this page, which keeps the computer nowhere else (PLX-2085)", async () => {
  loaded.length = 0;
  await loadPage();
  await vi.waitFor(() => expect(document.body.textContent).toContain("123 456"));
  const runs = flow.runs;
  const page = () => ({ url: location.href, entries: history.length, state: history.state });
  const before = page();
  const stored = vi.spyOn(Storage.prototype, "setItem");
  const connect = "H".repeat(43);
  flow.env!.retry({ connect });
  expect(flow.runs).toBe(runs + 1);
  expect(flow.again).toEqual({ connect });
  expect(page()).toEqual(before);
  expect(stored).not.toHaveBeenCalled();
  stored.mockRestore();
  // No app code yet, so the code to compare still shows alone.
  expect(loaded).toEqual([]);

  flow.through!({ hostId: connect, name: "Studio", session: "s" });
  await vi.waitFor(() => expect(loaded).toEqual(["main"]));
  expect(document.getElementById("boot")).toBeNull();
});

test("Try again loads the page anew when its steps can't run, or for a link opened since (PLX-2085)", async () => {
  await loadPage();
  await vi.waitFor(() => expect(document.body.textContent).toContain("123 456"));
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  const again = { connect: "H".repeat(43) };
  flow.broken = new Error("the browser's storage can't be read");
  flow.env!.retry(again);
  await vi.waitFor(() => expect(assign.mock.calls).toEqual([["/"]]));
  flow.broken = undefined;

  const { runs } = flow;
  location.hash = `#connect=${"P".repeat(43)}`;
  flow.env!.retry(again);
  expect(reload).toHaveBeenCalledOnce();
  expect(flow.runs).toBe(runs);
  location.hash = "";
  assign.mockRestore();
  reload.mockRestore();
});

test("a further computer's code shows only on a new page, where no preview can be", async () => {
  // PLX-1655: the app on Studio shows a hostile preview, and Build box, which Studio's
  // approvedHosts name, has no session in this browser yet.
  const studio = "S".repeat(43);
  const buildBox = "B".repeat(43);
  const now = Date.now();
  kept.now = {
    hosts: { [studio]: { name: "Studio", session: "s", approvedHosts: [buildBox] } },
    token: { token: "t", issuedAt: now - 3_600_000, expiresAt: now + 3_600_000 },
  } as unknown as Kept;
  loaded.length = 0;
  flow.reached = { hostId: studio, name: "Studio", session: "s" };
  await loadPage();
  await vi.waitFor(() => expect(loaded).toEqual(["main"]));
  expect(document.querySelector("[data-hostile]")).not.toBeNull();

  // Opening Build box leaves this page for Clerk's sign-in, and shows no code in it.
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  await window.parallax.openComputer!(buildBox);
  expect(assign).toHaveBeenCalledOnce();
  expect(assign.mock.calls[0]![0]).toContain(`${HOSTED_BUILDS.staging.clerk}/oauth/authorize?`);
  expect(document.getElementById("boot")).toBeNull();
  expect(document.querySelector('[aria-label="Code"]')).toBeNull();

  // Back from Clerk, the new page shows Build box's code while neither the app (`main`) nor any
  // module that renders a preview has loaded, so no document can be on the page with it.
  loaded.length = 0;
  flow.reached = undefined;
  flow.compare = { name: "Build box", code: "654321" };
  await loadPage();
  await vi.waitFor(() => expect(document.body.textContent).toContain("654 321"));
  expect(document.querySelector('[aria-label="Code"]')?.textContent).toBe("654 321");
  expect(loaded).toEqual([]);
});

test("opening a computer without Clerk reloads the page and runs no flow inside the app", async () => {
  // Mac mini has a session here, and Build box is opened with a token from the last minute: both
  // skip Clerk, and either could need its code confirmed on the next page.
  const studio = "S".repeat(43);
  const mini = "M".repeat(43);
  const buildBox = "B".repeat(43);
  const now = Date.now();
  kept.now = {
    hosts: {
      [studio]: { name: "Studio", session: "s", approvedHosts: [mini, buildBox] },
      [mini]: { name: "Mac mini", session: "m" },
    },
    token: { token: "t", issuedAt: now, expiresAt: now + 3_600_000 },
  } as unknown as Kept;
  loaded.length = 0;
  flow.reached = { hostId: studio, name: "Studio", session: "s" };
  await loadPage();
  await vi.waitFor(() => expect(loaded).toEqual(["main"]));
  const runs = flow.runs;

  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  for (const id of [mini, buildBox]) {
    await window.parallax.openComputer!(id);
    expect(location.hash).toBe(`#connect=${id}`);
  }
  expect(reload).toHaveBeenCalledTimes(2);
  expect(assign).not.toHaveBeenCalled();
  // The loaded app never ran the flow again, so no compare screen could show beside a preview.
  expect(flow.runs).toBe(runs);
  expect(document.querySelector('[aria-label="Code"]')).toBeNull();
});

test("a network that comes back checks the app's socket, and opens a lost one without its wait (PLX-1857)", async () => {
  const sent: { id: number; method: string }[] = [];
  const socket = {
    readyState: WebSocket.OPEN,
    send: (line: string) => sent.push(JSON.parse(line)),
    close: () => {},
  } as unknown as WebSocket;
  const open = vi.spyOn(relay, "open").mockResolvedValue(socket);
  try {
    loaded.length = 0;
    flow.reached = { hostId: "S".repeat(43), name: "Studio", session: "s" };
    await loadPage();
    await vi.waitFor(() => expect(loaded).toEqual(["main"]));
    const status = async () => (await window.parallax.connectionState("local")).status;
    const networkBack = () => window.dispatchEvent(new Event("online"));

    socket.onopen!({} as Event);
    const result = { plxd: "1.0.0", protocol: 1, capabilities: {}, logId: "log-1" };
    const answer = { jsonrpc: "2.0", id: sent[0]!.id, result };
    socket.onmessage!({ data: JSON.stringify(answer) } as MessageEvent);
    expect(await status()).toBe("connected");
    networkBack();
    expect(sent.at(-1)!.method).toBe("host/health");

    socket.onclose!({} as CloseEvent);
    expect(await status()).toBe("failed");
    networkBack();
    expect(await status()).toBe("connecting");
  } finally {
    open.mockRestore();
  }
});

test("the app connects with the computer's own key, and keeps it when plxd ends the session (PLX-2092)", async () => {
  const studio = "S".repeat(43);
  const before = kept.now;
  const own = { privateKey: "own" };
  const computer = { name: "Studio", approvedHosts: ["B".repeat(43)], key: own };
  kept.now = {
    key: { privateKey: "browser" },
    hosts: { [studio]: { ...computer, session: "s" } },
    token: { token: "t", issuedAt: Date.now(), expiresAt: Date.now() + 60_000 },
  } as unknown as Kept;
  kept.saved.length = 0;
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  const open = vi.spyOn(relay, "open").mockImplementation(async () => {
    const { Refused } = await import("./hosted/wire");
    throw new Refused(401, "computer");
  });
  try {
    flow.reached = { hostId: studio, name: "Studio", session: "s" };
    await loadPage();
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
    expect(open.mock.calls[0]!.slice(1)).toEqual(["t", studio, "s", own]);
    expect(kept.saved.at(-1)!.hosts).toEqual({ [studio]: computer });
  } finally {
    open.mockRestore();
    assign.mockRestore();
    kept.now = before;
  }
});

test.each(["relay", "computer"] as const)(
  "a page the %s refuses leaves what another tab kept meanwhile (PLX-2092)",
  async (by) => {
    const before = kept.now;
    const token = (value: string) => ({
      token: value,
      issuedAt: 0,
      expiresAt: Date.now() + 60_000,
    });
    const gone = "S".repeat(43);
    const other = { ["B".repeat(43)]: { name: "Build box", session: "its session" } };
    kept.now = {
      key: {},
      hosts: { [gone]: { name: "Studio", session: "s" } },
      token: token("t"),
    } as never;
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    const open = vi.spyOn(relay, "open").mockImplementation(async () => {
      // Another tab signs in again, where the codes of this page's computer don't match.
      kept.now = { ...kept.now, hosts: other, token: token("new") };
      const { Refused } = await import("./hosted/wire");
      throw new Refused(401, by);
    });
    try {
      flow.reached = { hostId: gone, name: "Studio", session: "s" };
      await loadPage();
      await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
      expect(kept.now.hosts).toEqual(other);
      expect(kept.now.token!.token).toBe("new");
    } finally {
      open.mockRestore();
      assign.mockRestore();
      kept.now = before;
    }
  },
);

/** What another tab's Sign out does here, with what restores the page for the next test. */
async function otherTabSignsOut() {
  const replace = vi.spyOn(window.location, "replace").mockImplementation(() => {});
  const { setItem } = Object.getOwnPropertyDescriptors(Storage.prototype);
  const other = new BroadcastChannel(CHANNEL);
  other.postMessage("signOut");
  await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  other.close();
  return () => {
    Object.defineProperty(Storage.prototype, "setItem", setItem);
    sessionStorage.clear();
    localStorage.clear();
  };
}

test("a Sign out in another tab closes this one's app, which writes no more and leaves history", async () => {
  flow.reached = { hostId: "S".repeat(43), name: "Studio", session: "s" };
  loaded.length = 0;
  await loadPage();
  await vi.waitFor(() => expect(loaded).toEqual(["main"]));
  const restore = await otherTabSignsOut();
  try {
    // As the app's `beforeunload` would write.
    localStorage.setItem("parallax.openFiles", "[]");
    expect(localStorage.length).toBe(0);
    // The mark that makes this tab's next load forget again.
    expect(sessionStorage.getItem("parallax.signOut")).toBe("1");
  } finally {
    restore();
  }
});

test("a tab still comparing its code leaves with another tab's Sign out and saves nothing", async () => {
  flow.reached = undefined;
  kept.now = {
    key: { privateKey: {}, publicKey: {} },
    hosts: { h1: { name: "Studio" } },
    token: { token: "t", issuedAt: Date.now(), expiresAt: Date.now() + 60_000 },
  } as unknown as Kept;
  kept.saved.length = 0;
  await loadPage();
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Is this code on a device you use?"),
  );
  // What the flow holds while the code shows and it waits to be allowed.
  const env = flow.env!;
  const held = await env.load();
  expect(held.token?.token).toBe("t");

  const restore = await otherTabSignsOut();
  try {
    expect(sessionStorage.getItem("parallax.signOut")).toBe("1");
    // The session it was about to keep isn't saved, and it reads nothing more.
    void env.change((now) => (now.hosts = { h1: { name: "Studio", session: "s" } }));
    let read = false;
    void env.load().then(() => (read = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(kept.saved).toEqual([]);
    expect(read).toBe(false);
  } finally {
    restore();
  }
});
