// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge } from "../preload/bridge";
import type { PreviewTab } from "../protocol/generated/protocol";
import type { AgentTabs } from "./Browser";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// What the browser's toolbar asks of main: unsubscribes for its listeners, and nothing to report.
const bridge = new Proxy(
  { platform: "darwin", downloads: async () => [], extensions: async () => [] },
  {
    get: (target, name) =>
      name in target
        ? target[name as keyof typeof target]
        : String(name).startsWith("on")
          ? () => () => {}
          : async () => undefined,
  },
);

let root: Root | undefined;
beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  Object.assign(window, { parallax: bridge as unknown as ParallaxBridge });
  Object.assign(HTMLElement.prototype, { hidePopover() {}, showPopover() {} });
  const observer = class {
    observe() {}
    disconnect() {}
  };
  Object.assign(globalThis, { ResizeObserver: observer });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const tab = (tabId: string, title: string): PreviewTab =>
  ({ tabId, title, url: `https://${tabId}.test/` }) as PreviewTab;

/** A thread's panel, which `draw` redraws with new props. */
async function panel() {
  const { SidePanel } = await import("./SidePanel");
  const onClose = vi.fn();
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  const draw = (props: {
    open?: boolean;
    browse?: { url?: string; agentTab?: string };
    agentTabs?: AgentTabs;
    scope?: string;
    orchestrator?: { threads: (shown: boolean) => ReactNode; context: ReactNode; waiting: number };
    showThreads?: object;
  }) =>
    act(() =>
      root!.render(
        <SidePanel
          scope="thread"
          open
          onClose={onClose}
          expanded={false}
          onExpandedChange={() => {}}
          {...props}
        />,
      ),
    );
  return { draw, onClose };
}

const strip = () =>
  [...document.querySelectorAll<HTMLElement>('ul[aria-label="Open views"] li')].map(
    (li) => li.querySelector("[id^=side-panel-tab-] span")?.textContent,
  );
const click = (name: string) =>
  act(() =>
    [...document.querySelectorAll("button")]
      .find((b) => (b.getAttribute("aria-label") ?? b.textContent)?.startsWith(name))!
      .click(),
  );

test("the list's Browser opens a tab, and closing the last one collapses the panel with no blank tab", async () => {
  const { draw, onClose } = await panel();
  draw({});
  click("Browser");
  expect(strip()).toEqual(["New Tab"]);
  expect(document.querySelector('input[aria-label="Address"]')).not.toBeNull();

  // Another empty tab reuses the blank one.
  click("Open a view");
  click("Browser");
  expect(strip()).toEqual(["New Tab"]);

  click("Close New Tab");
  expect(strip()).toEqual([]);
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector('input[aria-label="Address"]')).toBeNull();
});

test("the user's and the agent's tabs share the strip in the order opened, and an empty request shows the last one", async () => {
  const { draw } = await panel();
  const close = vi.fn();
  const agentTabs = (tabs: PreviewTab[]): AgentTabs => ({
    hostId: "local",
    runId: "run",
    tabs,
    close,
  });
  draw({});
  // Each new request object opens another.
  draw({ browse: { url: "https://mine.test/" } });
  draw({ browse: { url: "https://mine.test/" } });
  expect(strip()).toHaveLength(2);

  const opened = { agentTab: "a" };
  draw({ browse: opened, agentTabs: agentTabs([tab("a", "Agent page")]) });
  expect(strip().at(-1)).toBe("Agent page");
  const front = () => document.querySelector('[aria-current="true"] span')?.textContent;
  expect(front()).toBe("Agent page");

  // A view in front, then the shortcut's empty request, comes back to it.
  click("Open a view");
  draw({ browse: {}, agentTabs: agentTabs([tab("a", "Agent page")]) });
  expect(front()).toBe("Agent page");

  click("Close Agent page");
  expect(close).toHaveBeenCalledWith("a");
});

test("saved tabs come back into the strip, and open their page only once shown in an open panel", async () => {
  localStorage.setItem(
    "parallax.browserTabs",
    JSON.stringify({
      thread: {
        tabs: [
          { url: "https://one.test/", title: "One" },
          { url: "https://two.test/", title: "Two" },
        ],
        current: 1,
      },
    }),
  );
  const { draw } = await panel();
  draw({ open: false });
  expect(strip()).toEqual(["One", "Two"]);
  expect(document.querySelector("webview")).toBeNull();

  draw({ open: true });
  await act(async () => {});
  const views = [...document.querySelectorAll("webview")].map((v) => v.getAttribute("src"));
  expect(views).toEqual(["https://two.test/"]);

  // Closing one saves the rest.
  click("Close Two");
  const saved = JSON.parse(localStorage.getItem("parallax.browserTabs")!) as {
    thread: { tabs: { url: string }[] };
  };
  expect(saved.thread.tabs.map((t) => t.url)).toEqual(["https://one.test/"]);
});

test("a request for an agent's tab whose thread is no longer open opens nothing", async () => {
  const { draw } = await panel();
  draw({});
  draw({ browse: { agentTab: "a" } });
  expect(strip()).toEqual([]);
  expect(document.querySelector('input[aria-label="Address"]')).toBeNull();
});

test("a link's new tab saves in the strip's order, right after the tab it came from", async () => {
  localStorage.setItem(
    "parallax.browserTabs",
    JSON.stringify({
      thread: {
        tabs: [
          { url: "https://one.test/", title: "One" },
          { url: "https://two.test/", title: "Two" },
        ],
        current: 0,
      },
    }),
  );
  const { draw } = await panel();
  draw({});
  await act(async () => {});
  // A second browse opens after the tab in front, as a link's new tab opens after its own.
  draw({ browse: { url: "https://three.test/" } });
  await act(async () => {});
  expect(strip()).toEqual(["One", "three.test", "Two"]);
  const saved = JSON.parse(localStorage.getItem("parallax.browserTabs")!) as {
    thread: { tabs: { url: string }[] };
  };
  expect(saved.thread.tabs.map((t) => t.url)).toEqual([
    "https://one.test/",
    "https://three.test/",
    "https://two.test/",
  ]);
});

test("a page takes focus when the user shows it, not when it falls to the front", async () => {
  const { draw } = await panel();
  const close = vi.fn();
  const agentTabs: AgentTabs = { hostId: "local", runId: "run", tabs: [tab("a", "Agent")], close };
  draw({});
  draw({ browse: { url: "https://mine.test/" }, agentTabs });
  draw({ browse: { agentTab: "a" }, agentTabs });
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  const frame = () => act(async () => void (await new Promise(requestAnimationFrame)));
  await act(async () => {});
  await frame();
  const onPage = () => focus.mock.contexts.filter((el) => (el as Element).tagName === "WEBVIEW");
  focus.mockClear();

  // The thread's agent tabs aren't listed yet on coming back, so its page falls to the front.
  draw({});
  await frame();
  expect(document.querySelector('[aria-current="true"] span')?.textContent).toBe("mine.test");
  expect(onPage()).toEqual([]);

  click("mine.test");
  await frame();
  expect(onPage()).toHaveLength(1);
  focus.mockRestore();
});

test("an orchestrator's Threads and Context come first and never close, and + opens the views beside them", async () => {
  const { draw, onClose } = await panel();
  const orchestrator = { threads: () => "Its threads", context: "Its context", waiting: 2 };
  const pins = () =>
    [...document.querySelectorAll('ul[aria-label="Orchestrator"] li')].map((li) => li.textContent);
  const shown = () => document.querySelector("#side-panel")!.textContent;
  draw({ scope: "o-1", orchestrator });
  expect(pins()).toEqual(["Threads2", "Context"]);
  expect(shown()).toContain("Its threads");
  expect(document.querySelector('ul[aria-label="Orchestrator"] [aria-label^="Close"]')).toBeNull();

  click("Context");
  expect(shown()).toContain("Its context");
  // The list the + opens is every thread's, and Escape goes back to where it was opened.
  click("Open a view");
  const views = [...document.querySelectorAll("#side-panel nav button")].map((b) => b.textContent);
  expect(views).toEqual(["BrowserB", "DeviceM", "TerminalT", "FilesF", "DiffD", "Pull requestsP"]);
  // Its first view takes focus, and the arrow keys go through the rest, around either end.
  const press = (key: string) =>
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });
  expect(document.activeElement?.textContent).toBe("BrowserB");
  press("ArrowDown");
  expect(document.activeElement?.textContent).toBe("DeviceM");
  press("End");
  press("ArrowDown");
  expect(document.activeElement?.textContent).toBe("BrowserB");
  act(() => {
    document
      .querySelector("#side-panel")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(shown()).toContain("Its context");

  // Closing the last view it opened leaves the two, and the panel open.
  click("Open a view");
  click("Browser");
  expect(strip()).toContain("New Tab");
  click("Close New Tab");
  expect(onClose).not.toHaveBeenCalled();
  expect(pins()).toHaveLength(2);

  draw({ scope: "o-1", orchestrator, showThreads: {} });
  expect(shown()).toContain("Its threads");
});
