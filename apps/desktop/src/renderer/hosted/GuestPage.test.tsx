// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge } from "../../preload/bridge";
// Loaded before the tests, so the page's own import of it is quick.
import "../AgentChat";
import "../markdownTest";
import { guestBridge } from "./guestBridge";
import { GuestPage, type GuestConnector } from "./GuestPage";
import { GuestRefused } from "./guestLink";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// happy-dom lays nothing out: a tall transcript and small rows, so the virtualized list renders
// every row (as AgentChat.test.tsx does).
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

const THREAD = "01a0d349-6e00-7c9e-80e2-0426486a8cae";
const TIME = "2026-11-30T16:00:00Z";

/** A plxd that answers `guest/subscribe` with one reply holding a link to `url`. */
function connector(url: string): GuestConnector {
  const entries = [
    {
      seq: 2,
      time: TIME,
      items: [{ kind: "text", messageId: "m1", text: `See [the docs](${url}).` }],
    },
  ];
  const socket = {
    onmessage: null as ((event: { data: string }) => void) | null,
    onclose: null,
    send(text: string) {
      const { id } = JSON.parse(text) as { id: number };
      const thread = { id: THREAD, title: "Shared", status: "completed", createdAt: TIME };
      const result = { subscription: "s", snapshot: { seq: 2, thread, entries, more: false } };
      queueMicrotask(() =>
        socket.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id, result }) }),
      );
    },
    close() {},
  };
  return {
    signIn: async () => ({
      threadId: THREAD,
      expiresAt: "2099-01-01T00:00:00Z",
      canSuggest: false,
    }),
    socket: async () => socket as unknown as WebSocket,
    forget: async () => {},
  };
}

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

/** Renders the page for `url`'s link, clicks Open, and lets the thread load. */
async function open(url: string, Page = GuestPage) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<Page link connector={connector(url)} />));
  await act(async () => host.querySelector("button")!.click());
  for (let i = 0; i < 20; i++) await act(async () => {});
  return host;
}

/** Opens a new page whose import of AgentChat gets what `load` answers. */
async function openWith(load: () => object) {
  vi.resetModules();
  vi.doMock("../AgentChat", load);
  return open("https://example.com/docs", (await import("./GuestPage")).GuestPage);
}

test("a reply's https link shows on the guest page with its stand-in bridge", async () => {
  window.parallax = guestBridge();
  const page = await open("https://example.com/docs");
  expect(page.querySelector("a[href='https://example.com/docs']")?.textContent).toBe("the docs");
  expect(page.querySelector("[role=alert]")).toBeNull();
  expect(page.querySelector("h1")?.textContent).toBe("Shared");
});

test("a link's site icon asks no bridge where there is none", async () => {
  delete (window as { parallax?: ParallaxBridge }).parallax;
  const page = await open("https://example.org/guide");
  expect(page.querySelector("a[href='https://example.org/guide']")).not.toBeNull();
  expect(page.querySelector("[role=alert]")).toBeNull();
});

test("the stand-in bridge refuses host requests and returns unsubscribes", async () => {
  const bridge = guestBridge();
  expect(bridge.platform).toBe("web");
  expect(await bridge.siteIcon("https://example.com")).toBeUndefined();
  expect(await bridge.request("h", "guest/list", {})).toHaveProperty("error");
  expect(typeof bridge.onHosts(() => {})).toBe("function");
});

test("the page deletes an expired link's key and one that only ended keeps it", async () => {
  window.parallax = guestBridge();
  for (const [kind, calls] of [
    ["expired", 1],
    ["ended", 0],
  ] as const) {
    const forget = vi.fn(async () => {});
    const refused: GuestConnector = {
      signIn: () => Promise.reject(new GuestRefused({ kind })),
      socket: () => Promise.reject(new GuestRefused({ kind })),
      forget,
    };
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root!.render(<GuestPage link connector={refused} />));
    await act(async () => host.querySelector("button")!.click());
    expect(host.querySelector("[role=alert]")).not.toBeNull();
    expect(forget).toHaveBeenCalledTimes(calls);
    act(() => root!.unmount());
  }
});

test("the page says it's opening the thread until the transcript's code is there", async () => {
  let arrive = (_chat: object) => {};
  const page = await openWith(() => new Promise<object>((resolve) => (arrive = resolve)));
  expect(page.textContent).toBe("Opening the thread…");
  await act(async () => arrive({ TranscriptView: () => "the transcript" }));
  expect(page.textContent).toContain("the transcript");
});

test("Try again reloads the page when the transcript's code didn't load", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  const page = await openWith(() => {
    throw new Error("the file is gone");
  });
  expect(page.querySelector("h1")?.textContent).toBe("Shared");
  const alert = page.querySelector("[role=alert]")!;
  expect(alert.textContent).toContain("Part of this thread couldn't be shown.");
  act(() => alert.querySelector("button")!.click());
  expect(reload).toHaveBeenCalledOnce();
});

test("Try again shows a transcript that threw again, without a reload", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  let broken = true;
  const TranscriptView = () => {
    if (broken) throw new Error("broken");
    return "the transcript";
  };
  const page = await openWith(() => ({ TranscriptView }));
  broken = false;
  act(() => page.querySelector<HTMLElement>("[role=alert] button")!.click());
  expect(page.textContent).toContain("the transcript");
  expect(reload).not.toHaveBeenCalled();
});
