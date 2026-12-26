// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";

import samples from "../../../../crates/parallax-protocol/samples/v1/agents.json";
import type { ParallaxBridge } from "../preload/bridge";
import type { AgentRun, LoggedEvent } from "../protocol/generated/protocol";
import { localId, type Host } from "./hosts";
import type { PullRequests } from "./PullRequests";
import { ThreadBar } from "./ThreadBar";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const started = (
  (samples as { method?: string; params?: unknown }[])
    .filter((m) => m.method === "events/event")
    .map((m) => m.params as LoggedEvent)[0]!.event as { run: AgentRun }
).run;
const run: AgentRun = {
  ...started,
  status: "completed",
  branch: "parallax/readme",
  diff: { commit: "abc", files: 1, insertions: 1, deletions: 0 },
};
const host = { id: localId, name: "macbook" } as Host;
const render = (props: {
  run: AgentRun;
  canOpenPr: boolean;
  onPrOpened?: (url: string) => void;
  prs?: PullRequests;
}) =>
  act(() => {
    root ??= createRoot(document.body.appendChild(document.createElement("div")));
    root.render(
      <ThreadBar
        hostId={localId}
        host={host}
        title="Add a README"
        onPrOpened={() => {}}
        {...props}
      />,
    );
  });

test("it says where the thread runs, then its branch, then its pull request", () => {
  const url = "https://github.com/acme/web/pull/41";
  render({ run: { ...run, pullRequests: [url] }, canOpenPr: true });
  expect(document.body.textContent).toBe("macbookparallax/readme#41");
  // Each is an icon and its word, which a narrow box leaves as its title and name.
  const items = [...document.querySelectorAll<HTMLElement>(".composer-item, .composer-pr")];
  expect(items.map((item) => [item.title, item.querySelectorAll("svg").length])).toEqual([
    ["macbook", 1],
    ["Branch: parallax/readme", 1],
    [url, 1],
  ]);
  expect(document.querySelector(`a[href="${url}"]`)?.textContent).toBe("#41");
  // A thread with a pull request has no Create PR, and none has a button for its branch yet.
  expect(document.querySelectorAll("button")).toHaveLength(0);

  // A started thread doesn't say it's in the checkout, which can't be chosen anymore.
  render({ run: { ...run, checkout: true }, canOpenPr: false });
  expect(document.body.textContent).toBe("macbookparallax/readme");
});

test("only a pull request's icon takes its state's color", () => {
  const url = "https://github.com/acme/web/pull/41";
  const prs = { urls: [url], get: () => ({ pr: { state: "merged", title: "Add a README" } }) };
  render({
    run: { ...run, pullRequests: [url] },
    canOpenPr: false,
    prs: prs as unknown as PullRequests,
  });
  const link = document.querySelector<HTMLAnchorElement>("a[href]")!;
  expect(link.title).toBe("Add a README");
  expect(link.querySelector("svg")!.getAttribute("class")).toContain("text-project-violet");
  expect(link.className + link.querySelector("span")!.className).not.toContain("text-");
});

describe("several pull requests", () => {
  const urls = [41, 42, 43].map((n) => `https://github.com/acme/web/pull/${n}`);
  const state = { [urls[0]!]: "merged", [urls[1]!]: "open", [urls[2]!]: "merged" };
  const prs = {
    urls,
    get: (url: string) => ({ pr: { state: state[url], title: `Title ${url.slice(-2)}` } }),
  } as unknown as PullRequests;
  // happy-dom has no popovers.
  const open = () => {
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    const toggle = (newState: string) => () =>
      act(() => void menu.dispatchEvent(Object.assign(new Event("toggle"), { newState })));
    const show = vi.fn(toggle("open"));
    const hide = vi.fn(toggle("closed"));
    Object.assign(menu, { showPopover: show, hidePopover: hide });
    return { menu, show, hide };
  };
  const button = () => document.querySelector<HTMLButtonElement>("button")!;
  const pointer = (type: string) =>
    act(() => void button().dispatchEvent(new PointerEvent(type, { bubbles: true })));

  test("show how many, in the icon of most of them, and list each one, newest first", () => {
    render({ run: { ...run, pullRequests: urls }, canOpenPr: false, prs });
    expect(button().getAttribute("aria-label")).toBe("3 pull requests");
    expect(button().textContent).toBe("+3");
    expect(button().querySelector("svg")!.getAttribute("class")).toContain("text-project-violet");
    const links = [...document.querySelectorAll<HTMLAnchorElement>('[role="menuitem"]')];
    expect(links.map((a) => [a.href, a.textContent, a.title])).toEqual([
      [urls[2], "#43Title 43", "Merged"],
      [urls[1], "#42Title 42", "Open"],
      [urls[0], "#41Title 41", "Merged"],
    ]);
    // In a tile that isn't focused, which hasn't read them, their repository stands in for a title.
    render({ run: { ...run, pullRequests: urls }, canOpenPr: false });
    expect(document.querySelector('[role="menuitem"]')!.textContent).toBe("#43acme/web");
  });

  test("open their list as the pointer rests on them, and close it as it leaves, unless clicked", () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    render({ run: { ...run, pullRequests: urls }, canOpenPr: false, prs });
    const { menu, show, hide } = open();
    const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
    pointer("pointerover");
    expect(show).not.toHaveBeenCalled();
    wait(100);
    expect(show).toHaveBeenCalledOnce();
    // Resting there takes no focus from the composer.
    expect(menu.contains(document.activeElement)).toBe(false);
    pointer("pointerout");
    wait(200);
    expect(hide).toHaveBeenCalledOnce();

    pointer("pointerover");
    wait(100);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => void button().dispatchEvent(click));
    // The button would close its open list.
    expect(click.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(menu.querySelector("a"));
    pointer("pointerout");
    wait(1000);
    expect(hide).toHaveBeenCalledOnce();
  });

  test("close their list on Esc with the pointer still on them, before the composer sees it", () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    render({ run: { ...run, pullRequests: urls }, canOpenPr: false, prs });
    const { hide } = open();
    const box = document.body.appendChild(document.createElement("textarea"));
    const seen = vi.fn();
    box.addEventListener("keydown", seen);
    const esc = () =>
      act(
        () =>
          void box.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          ),
      );
    box.focus();
    pointer("pointerover");
    act(() => void vi.advanceTimersByTime(100));
    esc();
    expect(hide).toHaveBeenCalledOnce();
    expect(seen).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(box);
    // Closed, Esc is the composer's again.
    esc();
    expect(seen).toHaveBeenCalledOnce();
  });

  test("focus the first of their list when it's opened with Enter", () => {
    render({ run: { ...run, pullRequests: urls }, canOpenPr: false, prs });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => void button().dispatchEvent(click));
    expect(click.defaultPrevented).toBe(false);
    open().show();
    expect(document.activeElement!.textContent).toBe("#43Title 43");
  });
});

test("Create PR opens one titled like the thread and hands it on", async () => {
  const url = "https://github.com/acme/web/pull/42";
  const request = vi.fn(async () => ({ result: { url } }));
  window.parallax = { request } as unknown as ParallaxBridge;
  const onPrOpened = vi.fn();
  render({ run, canOpenPr: true, onPrOpened });
  const create = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Create PR",
  )!;
  await act(async () => create.click());
  expect(request).toHaveBeenCalledExactlyOnceWith(localId, "agent/openPr", {
    runId: run.id,
    title: "Add a README",
  });
  expect(onPrOpened).toHaveBeenCalledExactlyOnceWith(url);
  render({ run, canOpenPr: false });
  expect(document.body.textContent).not.toContain("Create PR");
});

test("Create PR on an orchestrator's thread keeps its task's first line, not the title it shows", async () => {
  const request = vi.fn(async () => ({ result: { url: "https://github.com/acme/web/pull/43" } }));
  window.parallax = { request } as unknown as ParallaxBridge;
  const prompt = "feat: add a README\n\nThe details.";
  render({ run: { ...run, prompt, orchestratorThread: "o" }, canOpenPr: true });
  const create = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Create PR",
  )!;
  await act(async () => create.click());
  expect(request).toHaveBeenCalledExactlyOnceWith(localId, "agent/openPr", {
    runId: run.id,
    title: "feat: add a README",
  });
});
