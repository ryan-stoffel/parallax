// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import samples from "../../../../crates/parallax-protocol/samples/v1/pull-requests.json";
import type { ConnectionState, ParallaxBridge } from "../preload/bridge";
import type {
  PrFailureLog,
  PrGuideResult,
  PrStatusResult,
  PullRequest,
} from "../protocol/generated/protocol";
import { githubText, numberOf } from "./github";
import {
  guideModel,
  LinkedPullRequests,
  linkedPr,
  majorityLook,
  mergedReads,
  PullRequestList,
  PullRequestView,
  usePullRequests,
} from "./PullRequests";
import { PullRequestsPage } from "./PullRequestsPage";
import { parseDiff } from "./parseDiff";
import "./markdownTest";
import { Notifications } from "./notifications";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// happy-dom has no popovers. The menus are in the DOM either way.
HTMLElement.prototype.hidePopover = () => {};
HTMLElement.prototype.showPopover = () => {};
// The notifications, outside the body, which a test's cleanup clears.
const notices = document.documentElement.appendChild(document.createElement("div"));
createRoot(notices).render(<Notifications />);

// The sample's pull request: open, two checks with one pending, and one comment.
const sample = (samples as { id?: number; result?: PullRequest }[]).find(
  (m) => m.id === 2 && m.result,
)!.result!;
const url = (n: number) => `https://github.com/me/app/pull/${n}`;
const prOf = (n: number, more: Partial<PullRequest> = {}): PullRequest => ({
  ...sample,
  number: n,
  url: url(n),
  title: `Change ${n}`,
  ...more,
});
const now = Date.parse("2026-10-02T13:10:00Z");

let read: Record<string, PullRequest>;
let actions: Record<string, () => object>;
let status: Partial<PrStatusResult> | undefined;
let logs: PrFailureLog[];
let guide: PrGuideResult | undefined;
let diff: object;
const request = vi.fn(async (_host: string, method: string, params: Record<string, unknown>) => {
  if (method === "pr/view") {
    const result = read[params["url"] as string];
    return { logId: "l", ...(result ? { result } : { error: { code: -32603, message: "no" } }) };
  }
  if (method === "pr/act") return { logId: "l", ...actions[params["action"] as string]!() };
  if (method === "pr/status")
    return status
      ? {
          logId: "l",
          result: { url: params["url"], reasons: [], unresolvedThreads: [], ...status },
        }
      : { logId: "l", error: { code: -32601, message: "no" } };
  if (method === "pr/guide") return { logId: "l", result: guide };
  if (method === "pr/diff") return { logId: "l", ...diff };
  if (method === "pr/failureLog")
    return { logId: "l", result: { url: params["url"], failures: logs } };
  return { logId: "l", result: {} };
});
// The host's plxd: `prWatch` for status, logs, and writes; `prDiff` for the Files tab.
let capabilities: Record<string, object>;
let hear: (hostId: string, state: ConnectionState) => void;

beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ["Date"] });
  request.mockReset();
  mergedReads.clear();
  read = {};
  actions = {};
  status = undefined;
  logs = [];
  guide = undefined;
  diff = { result: { diff: "", truncated: false } };
  capabilities = { pullRequests: {}, prDiff: {}, prWatch: {} };
  window.parallax = {
    platform: "darwin",
    request,
    connectionState: async () => ({ status: "connected", plxd: "0", protocol: 1, capabilities }),
    onConnectionState: (listener) => ((hear = listener), () => {}),
    siteIcon: async () => undefined,
  } as Partial<ParallaxBridge> as ParallaxBridge;
});

let root: Root | undefined;
afterEach(() => {
  // Notifications outlive a render, so close this test's.
  for (const close of notices.querySelectorAll<HTMLButtonElement>('button[aria-label="Close"]'))
    act(() => close.click());
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const tab = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) =>
    t.textContent?.startsWith(name),
  )!;
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
  );

const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => {});
};

/** Reads `urls` for run-1 and renders what `view` makes of them. */
async function render(
  urls: string[],
  view: (prs: ReturnType<typeof usePullRequests>) => React.ReactNode,
) {
  function Harness() {
    return <>{view(usePullRequests("local", "run-1", urls, true))}</>;
  }
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<Harness />));
  await settle();
}

test("Thread details counts a pull request's passed checks of those that count, spinning while one runs", async () => {
  read = {
    [url(1)]: prOf(1, {
      title: "A long title that wraps onto a second line in Thread details",
      checks: [...sample.checks, { name: "docs", state: "skipped" }],
    }),
  };
  await render([url(1)], (prs) => <LinkedPullRequests prs={prs} onOpen={() => {}} />);
  const checks = document.querySelector('[role="img"]')!;
  expect(checks.textContent).toBe("1/2");
  expect(checks.getAttribute("aria-label")).toBe("1 of 2 checks passed, 1 running");
  expect(checks.querySelector("svg")!.getAttribute("class")).toContain("animate-spin");
  expect(document.querySelector(".line-clamp-2")!.textContent).toBe(read[url(1)]!.title);
});

test("Thread details shows 3 linked pull requests, 10 after Show more, and past those View all", async () => {
  const urls = Array.from({ length: 12 }, (_, i) => url(i + 1));
  read = Object.fromEntries(urls.map((u, i) => [u, prOf(i + 1)]));
  const onOpen = vi.fn();
  await render(urls, (prs) => <LinkedPullRequests prs={prs} onOpen={onOpen} />);
  const titles = () => [...document.querySelectorAll(".line-clamp-2")].map((t) => t.textContent);
  expect(titles()).toEqual(["Change 12", "Change 11", "Change 10"]);
  expect(button("View all 12")).toBeUndefined();
  act(() => button("Show 7 more")!.click());
  expect(titles()).toHaveLength(10);
  act(() => button("View all 12")!.click());
  expect(onOpen).toHaveBeenCalledWith();
});

test("githubText makes HTML images Markdown, and linkedPr finds a linked one from any of its tabs", () => {
  expect(githubText('<img alt="A [b]" src="https://x/y.png" />')).toBe("![A b](https://x/y.png)");
  // Code shows the tag as written.
  const code = '`<img src="a.png">` and\n```html\n<img src="b.png">\n```\n';
  expect(githubText(code)).toBe(code);
  expect(linkedPr(`${url(42)}/files#diff`, [url(4), url(42)])).toBe(url(42));
  expect(linkedPr(url(7), [url(42)])).toBeUndefined();
});

test("a read sent before a merge doesn't overwrite the merge's answer", async () => {
  read = { [url(42)]: prOf(42) };
  actions = { merge: () => ({ result: prOf(42, { state: "merged" }) }) };
  let prs!: ReturnType<typeof usePullRequests>;
  await render([url(42)], (p) => {
    prs = p;
    return null;
  });
  let answer!: () => void;
  request.mockImplementationOnce(
    () => new Promise((resolve) => (answer = () => resolve({ logId: "l", result: prOf(42) }))),
  );
  const polled = prs.refresh(url(42));
  vi.setSystemTime(now + 1000);
  await act(() => prs.act(url(42), "merge"));
  vi.setSystemTime(now + 2000);
  await act(async () => {
    answer();
    await polled;
  });
  expect(prs.get(url(42))?.pr?.state).toBe("merged");
});

test("https images in the description and comments load wherever they're hosted, and others stay links", async () => {
  read = {
    [url(42)]: prOf(42, {
      body: "![The toast](https://raw.githubusercontent.com/me/app/1/toast.gif) ![Badge](https://files.example.com/a.png) ![Plain](http://example.com/b.png)",
      comments: [
        {
          author: "rev",
          body: "![Shot](https://github.com/user-attachments/assets/1)",
          createdAt: sample.updatedAt,
        },
      ],
    }),
  };
  await render([url(42)], (prs) => <PullRequestView url={url(42)} prs={prs} onCompose={vi.fn()} />);
  const images = () =>
    [...document.querySelectorAll(".gh-markdown img")].map((img) => [
      img.getAttribute("alt"),
      img.getAttribute("src"),
    ]);
  expect(images()).toEqual([
    ["The toast", "https://raw.githubusercontent.com/me/app/1/toast.gif"],
    ["Badge", "https://files.example.com/a.png"],
  ]);
  const plain = [...document.querySelectorAll(".gh-markdown a")].find(
    (a) => a.textContent === "Plain",
  );
  expect(plain?.getAttribute("href")).toBe("http://example.com/b.png");
  act(() => tab("Timeline").click());
  expect(images()).toEqual([["Shot", "https://github.com/user-attachments/assets/1"]]);
});

test("parseDiff marks the part of a line that changed, unless little is shared", () => {
  const [file] = parseDiff(
    [
      "diff --git a/a.ts b/a.ts",
      "@@ -1,2 +1,2 @@",
      "-const total = sum + price;",
      "+const total = sum + price * qty;",
      "-abc",
      "+xyz",
    ].join("\n"),
  );
  const marked = file!.lines.filter((l) => l.mark).map((l) => l.text.slice(...l.mark!));
  expect(marked).toEqual(["", " * qty"]);
  expect(file!.lines.at(-1)!.mark).toBeUndefined();

  // One emoji for another shares its first half, which a mark must not split.
  const [emoji] = parseDiff(
    ["diff --git a/a b/a", "@@ -1 +1 @@", "-status: 😀 ok", "+status: 😁 ok"].join("\n"),
  );
  expect(emoji!.lines.slice(1).map((l) => l.text.slice(...l.mark!))).toEqual(["😀", "😁"]);
});

test("parseDiff numbers each side, and keeps renames and binary files", () => {
  const files = parseDiff(
    [
      "diff --git a/a.txt b/a.txt",
      "index 1..2 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -10,3 +10,3 @@ fn main",
      " keep",
      "--- gone",
      "+++ here",
      "\\ No newline at end of file",
      "diff --git a/old.png b/new.png",
      "rename from old.png",
      "rename to new.png",
      "Binary files a/old.png and b/new.png differ",
      "",
    ].join("\n"),
  );
  expect(files).toEqual([
    {
      path: "a.txt",
      added: 1,
      removed: 1,
      binary: false,
      lines: [
        { op: "@", text: "@@ -10,3 +10,3 @@ fn main", hidden: 9, context: "fn main" },
        { op: " ", text: "keep", old: 10, new: 10 },
        { op: "-", text: "-- gone", old: 11 },
        { op: "+", text: "++ here", new: 11 },
      ],
    },
    { path: "new.png", oldPath: "old.png", added: 0, removed: 0, binary: true, lines: [] },
  ]);
  // A path with ` b/` in it, and one git quotes.
  expect(
    parseDiff(
      [
        "diff --git a/x b/y.bin b/x b/y.bin",
        "Binary files a/x b/y.bin and b/x b/y.bin differ",
        'diff --git "a/caf\\303\\251.md" "b/caf\\303\\251.md"',
        '--- "a/caf\\303\\251.md"',
        '+++ "b/caf\\303\\251.md"',
      ].join("\n"),
    ).map((f) => f.path),
  ).toEqual(["x b/y.bin", "caf\\303\\251.md"]);
});

/** Types `text` into a textarea as a user would, so React sees the change. */
const type = (el: HTMLTextAreaElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const sent = (method: string) => request.mock.calls.filter((c) => c[1] === method).map((c) => c[2]);

test("the merge box keeps Merge off while GitHub blocks it, says why, and merges once it's clean", async () => {
  read = { [url(42)]: prOf(42) };
  status = { mergeState: "BLOCKED", reasons: ["1 check is still running.", "Review required."] };
  await render([url(42)], (prs) => <PullRequestView url={url(42)} prs={prs} onCompose={vi.fn()} />);
  const box = () => document.querySelector('[aria-label="Merge"]')!;
  expect(box().querySelector('[role="status"]')!.textContent).toBe("Waiting for checks");
  expect(box().textContent).toContain("Review required.");
  expect(button("Squash and merge")!.disabled).toBe(true);

  read = { [url(42)]: prOf(42, { mergeState: "clean", checks: [sample.checks[0]!] }) };
  status = { mergeState: "CLEAN" };
  actions = { squash: () => ({ result: prOf(42, { state: "merged", mergedBy: "me" }) }) };
  await act(async () => button("Refresh (synced just now)")!.click());
  await settle();
  expect(box().querySelector('[role="status"]')!.textContent).toBe("Ready to merge");
  await act(async () => button("Squash and merge")!.click());
  await settle();
  // Without `prActions`, plxd gets only the action it knows.
  expect(sent("pr/act")).toEqual([{ runId: "run-1", url: url(42), action: "squash" }]);
  expect(box().querySelector('[role="status"]')!.textContent).toBe("Merged");
});

test("the merge box adds no text while the rows say it, and the header marks a conflict", async () => {
  read = { [url(42)]: prOf(42) };
  status = { mergeState: "BLOCKED", reasons: ["pending: e2e (macos-26), rust (windows-2025)"] };
  await render([url(42)], (prs) => <PullRequestView url={url(42)} prs={prs} onCompose={vi.fn()} />);
  const box = document.querySelector('[aria-label="Merge"]')!;
  expect(box.querySelector('[role="status"]')!.className).toContain("sr-only");
  expect(box.textContent).not.toContain("pending:");

  read = { [url(42)]: prOf(42, { mergeState: "dirty" }) };
  status = { mergeState: "DIRTY", mergeable: "CONFLICTING" };
  await act(async () => button("Refresh (synced just now)")!.click());
  await settle();
  expect(document.querySelector('header [aria-label="Conflicts with main"]')).not.toBeNull();
});

test("merging deletes the branch as the method menu says, and Delete branch then goes away", async () => {
  capabilities = { ...capabilities, prActions: {} };
  read = { [url(42)]: prOf(42, { mergeState: "clean", checks: [sample.checks[0]!] }) };
  status = { mergeState: "CLEAN" };
  actions = {
    squash: () => ({ result: prOf(42, { state: "merged", mergedBy: "me" }) }),
    deleteBranch: () => ({ result: prOf(42, { state: "merged", mergedBy: "me" }) }),
  };
  await render([url(42)], (prs) => <PullRequestView url={url(42)} prs={prs} onCompose={vi.fn()} />);
  const setting = document.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!;
  expect(setting.textContent).toContain("Delete branch after merging");
  expect(setting.getAttribute("aria-checked")).toBe("true");
  act(() => setting.click());
  expect(setting.getAttribute("aria-checked")).toBe("false");

  await act(async () => button("Squash and merge")!.click());
  await settle();
  expect(sent("pr/act")[0]).toMatchObject({ action: "squash", deleteBranch: false });
  await act(async () => button("Delete branch")!.click());
  await settle();
  expect(sent("pr/act")[1]).toMatchObject({ action: "deleteBranch" });
  expect(button("Delete branch")).toBeUndefined();
  // Coming back to the Summary tab doesn't offer it again.
  act(() => tab("Code").click());
  await settle();
  act(() => tab("Summary").click());
  await settle();
  expect(button("Delete branch")).toBeUndefined();
});

test("deleting one pull request's branch leaves Delete branch on another of the thread's", async () => {
  capabilities = { ...capabilities, prActions: {} };
  const merged = { state: "merged", mergedBy: "me" } as const;
  read = { [url(42)]: prOf(42, merged), [url(43)]: prOf(43, merged) };
  actions = { deleteBranch: () => ({ result: prOf(42, merged) }) };
  let open!: (n: number) => void;
  function Switcher({ prs }: { prs: ReturnType<typeof usePullRequests> }) {
    const [n, setN] = useState(42);
    open = setN;
    return <PullRequestView url={url(n)} prs={prs} onCompose={vi.fn()} />;
  }
  await render([url(42), url(43)], (prs) => <Switcher prs={prs} />);
  await act(async () => button("Delete branch")!.click());
  await settle();
  expect(button("Delete branch")).toBeUndefined();
  act(() => open(43));
  await settle();
  expect(button("Delete branch")).toBeDefined();
  act(() => open(42));
  await settle();
  expect(button("Delete branch")).toBeUndefined();
});

test("a failed check opens its log from pr/failureLog, marked required, and Fix asks for ci_failure_log", async () => {
  const failed = { name: "test", state: "failed", conclusion: "failure", workflow: "CI" } as const;
  read = { [url(42)]: prOf(42, { checks: [sample.checks[0]!, failed], checksState: "failed" }) };
  status = { mergeState: "BLOCKED", checks: [{ name: "test", how: "failure", required: true }] };
  logs = [{ name: "test", how: "failure", log: "error: expected 2, got 3" }];
  const onCompose = vi.fn();
  await render([url(42)], (prs) => (
    <PullRequestView url={url(42)} prs={prs} onCompose={onCompose} />
  ));
  // The status box's checks row folds open to every check, the failed one first.
  const checksRow = button("1 check failed1 of 2 passed")!;
  expect(checksRow.getAttribute("aria-expanded")).toBe("false");
  act(() => checksRow.click());
  const rows = [...document.querySelectorAll('section[aria-label="CI"] li')];
  expect(rows.map((r) => r.querySelector("[title]")!.textContent)).toEqual(["test", "build"]);
  expect(rows[0]!.textContent).toContain("Required");
  await act(async () => rows[0]!.querySelector<HTMLButtonElement>("[aria-expanded]")!.click());
  await settle();
  expect(sent("pr/failureLog")).toEqual([{ url: url(42), check: "test" }]);
  expect(document.querySelector(`[aria-label="test's log"]`)!.textContent).toBe(
    "error: expected 2, got 3",
  );
  act(() => button("Fix in this thread")!.click());
  const [prompt] = onCompose.mock.calls[0]!;
  expect(prompt).toContain("ci_failure_log");
  expect(prompt).not.toMatch(/\bgh\b/);
});

test("Timeline puts unresolved threads first, and replies, resolves, and comments through pr/write", async () => {
  read = { [url(42)]: prOf(42) };
  status = {
    mergeState: "BLOCKED",
    unresolvedThreads: [{ id: "T1", path: "README.md", author: "rev", body: "Say which Node." }],
  };
  await render([url(42)], (prs) => <PullRequestView url={url(42)} prs={prs} onCompose={vi.fn()} />);
  expect(tab("Timeline").textContent).toBe("Timeline2");
  act(() => tab("Timeline").click());
  const sections = [...document.querySelectorAll("section")].map((s) =>
    s.getAttribute("aria-label"),
  );
  expect(sections.indexOf("Unresolved threads")).toBeLessThan(sections.indexOf("Timeline"));
  const thread = document.querySelector('[aria-label="Thread on README.md"]')!;
  const inThread = (name: string) =>
    [...thread.querySelectorAll("button")].find((b) => b.textContent === name)!;
  await act(async () => inThread("Reply").click());
  type(thread.querySelector("textarea")!, "Node 24");
  await act(async () =>
    [...thread.querySelectorAll("button")].findLast((b) => b.textContent === "Reply")!.click(),
  );
  await settle();
  await act(async () => inThread("Resolve").click());
  await settle();
  type(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!, "Nice");
  await act(async () => button("Comment")!.click());
  await settle();
  expect(sent("pr/write")).toEqual([
    { url: url(42), write: { kind: "replyToThread", reviewThreadId: "T1", body: "Node 24" } },
    { url: url(42), write: { kind: "replyToThread", reviewThreadId: "T1", resolve: true } },
    { url: url(42), write: { kind: "comment", body: "Nice" } },
  ]);
});

test("the merge menu lists GitHub's methods with their lines, and the choice relabels Merge", async () => {
  read = { [url(42)]: prOf(42, { mergeState: "clean", mergeMethods: ["merge", "squash"] }) };
  status = { mergeState: "CLEAN" };
  await render([url(42)], (prs) => <PullRequestView url={url(42)} prs={prs} onCompose={vi.fn()} />);
  expect(button("Create a merge commit")).toBeDefined();
  const options = [
    ...document.querySelectorAll('[aria-label="Merge method"] [role="menuitemradio"]'),
  ];
  expect(options.map((o) => [o.textContent, o.getAttribute("aria-checked")])).toEqual([
    [
      "Create a merge commitAll commits from this branch will be added to the base branch via a merge commit.",
      "true",
    ],
    [
      "Squash and mergeThe commits from this branch will be combined into one commit in the base branch.",
      "false",
    ],
  ]);
  const preview = () => document.querySelector('[aria-label="Commit message"]')!.textContent;
  expect(preview()).toContain("Merge pull request #42 from");
  act(() => (options[1] as HTMLButtonElement).click());
  expect(button("Squash and merge")!.disabled).toBe(false);
  expect(preview()).toContain("Change 42 (#42)");
});

test("the description's pencil edits the body in place and saves it through pr/write", async () => {
  read = { [url(42)]: prOf(42) };
  await render([url(42)], (prs) => <PullRequestView url={url(42)} prs={prs} onCompose={vi.fn()} />);
  act(() => button("Edit description")!.click());
  type(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]')!, "New");
  await act(async () => button("Save")!.click());
  await settle();
  expect(sent("pr/write")).toEqual([{ url: url(42), write: { kind: "edit", body: "New" } }]);
});

test("without prWatch the view still reads, with no status, logs, or writes", async () => {
  capabilities = { pullRequests: {} };
  read = { [url(42)]: prOf(42) };
  await render([url(42)], (prs) => <PullRequestView url={url(42)} prs={prs} onCompose={vi.fn()} />);
  act(() => tab("Timeline").click());
  expect(document.body.textContent).toContain("Commenting and reviewing need a newer plxd");
  expect(sent("pr/status")).toEqual([]);
});

test("the Guide keeps its step across a trip to Code, and Regenerate spins while it writes", async () => {
  capabilities = { ...capabilities, prGuide: {} };
  read = { [url(42)]: prOf(42, { headSha: "h1" }) };
  guide = {
    generating: true,
    guide: {
      headSha: "h1",
      overview: "Adds a README.",
      steps: [
        {
          title: "Write it",
          explanation: "The steps.",
          hunks: [{ path: "README.md", start: 1, end: 2 }],
        },
        { title: "Link it", explanation: "From the docs.", hunks: [] },
      ],
      createdAt: "2026-10-02T12:00:00Z",
    },
  };
  await render([url(42)], (prs) => <PullRequestView url={url(42)} prs={prs} onCompose={vi.fn()} />);
  expect(sent("pr/guide")).toMatchObject([{ url: url(42), headSha: "h1" }]);
  act(() => tab("Guide").click());
  expect(button("Writing a new guide")?.disabled).toBe(true);
  act(() => button("Next step")!.click());
  expect(document.querySelector('[aria-label="Guide steps"]')!.textContent).toContain(
    "Step 1 of 2",
  );
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('ul[aria-label="Changes in this step"] button')!
      .click(),
  );
  await settle();
  expect(tab("Code").getAttribute("aria-selected")).toBe("true");
  act(() => tab("Guide").click());
  expect(document.querySelector('[aria-label="Guide steps"]')!.textContent).toContain(
    "Step 1 of 2",
  );
});

test("Code reads the diff again for a new head or base and on Refresh, and keeps it when a read fails (PLX-1855)", async () => {
  const main = { headSha: "h1", baseBranch: "main" };
  const next = { headSha: "h1", baseBranch: "next" };
  const pushed = { headSha: "h2", baseBranch: "next" };
  read = { [url(42)]: prOf(42, main) };
  const patch = "--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n # App\n+Run it.\n";
  diff = {
    result: { diff: `diff --git a/README.md b/README.md\n${patch}`, truncated: false },
  };
  await render([url(42)], (prs) => <PullRequestView url={url(42)} prs={prs} onCompose={vi.fn()} />);
  await act(async () => tab("Code").click());
  await settle();

  // GitHub's copy changes, and the window's focus reads it.
  const changed = async (more: Partial<PullRequest>) => {
    read = { [url(42)]: prOf(42, more) };
    vi.setSystemTime(Date.now() + 60_000);
    await act(async () => window.dispatchEvent(new Event("focus")));
    await settle();
  };
  await changed({ ...main, updatedAt: "2026-10-02T13:11:00Z" });
  await changed(next);
  await changed(pushed);
  expect(sent("pr/view")).toHaveLength(4);
  const asked = { runId: "run-1", url: url(42) };
  expect(sent("pr/diff")).toEqual([main, next, pushed].map((at) => ({ ...asked, ...at })));

  // Refresh names neither, so plxd asks GitHub.
  const refresh = async () => {
    await act(async () => button("Refresh (synced just now)")!.click());
    await settle();
  };
  await refresh();
  expect(sent("pr/diff").slice(3)).toEqual([asked]);
  diff = { error: { code: -32000, message: "gh timed out" } };
  await refresh();
  expect(sent("pr/diff").slice(4)).toEqual([asked]);
  expect(notices.textContent).toContain("Couldn't read the diff");
  expect(document.body.textContent).toContain("1 file+1 −0");
});

test("guideModel falls back to the naming model when the default's instance can't write guides", () => {
  const prefs = {
    model: { provider: "pi", id: "pi-model" },
    effort: "high" as const,
    naming: { provider: "codex", id: "gpt-6-luna" },
    namingEffort: "low" as const,
  };
  const listed = (kind: string) =>
    ({ providers: [{ instance: { id: "pi", kind } }] }) as unknown as Parameters<
      typeof guideModel
    >[1];
  expect(guideModel(prefs, listed("pi"))).toEqual({
    backend: "codex",
    model: "gpt-6-luna",
    effort: "low",
  });
  expect(guideModel(prefs, listed("claude"))).toEqual({
    backend: "pi",
    model: "pi-model",
    effort: "high",
  });
  expect(guideModel({ ...prefs, model: undefined }, listed("claude")).effort).toBe("low");
});

test("the Pull requests page opens a row's PR view in place, and goes back to the list as it was (PLX-1283)", async () => {
  read = { [url(1)]: prOf(1), [url(2)]: prOf(2) };
  const entry = (n: number) => ({
    hostId: "h",
    runId: "r",
    threadTitle: `Thread ${n}`,
    url: url(n),
  });
  const onOpenThread = vi.fn();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <PullRequestsPage
        entries={[entry(1), entry(2)]}
        onOpenThread={onOpenThread}
        onCompose={vi.fn()}
        onSetUpGithub={vi.fn()}
      />,
    ),
  );
  const search = () => document.querySelector<HTMLInputElement>('input[type="search"]')!;
  const rows = () => [...document.querySelectorAll<HTMLElement>("li[data-pr] > div > button")];
  const press = (key: string, target: EventTarget = window) =>
    act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  const nav = () => document.querySelector('nav[aria-label="Pull request"]');

  // J and K move between rows, and leave the search box's typing alone.
  await press("j");
  expect(document.activeElement).toBe(rows()[0]);
  await press("j");
  expect(document.activeElement).toBe(rows()[1]);
  await press("k");
  expect(document.activeElement).toBe(rows()[0]);
  search().focus();
  await press("j", search());
  expect(document.activeElement).toBe(search());

  const row = rows().find((b) => b.textContent?.includes("Change 2"))!;
  await act(async () => row.click());
  expect(document.querySelector("h2")?.textContent).toContain("Change 2");
  expect(onOpenThread).not.toHaveBeenCalled();
  await act(async () => [...nav()!.querySelectorAll("button")].at(-1)!.click());
  expect(onOpenThread).toHaveBeenCalledWith(entry(2));

  // Escape comes back to the same list, mounted all along.
  const list = document.querySelector('ul[aria-label="Pull requests"]');
  await press("Escape");
  expect(nav()).toBeNull();
  expect(document.querySelector('ul[aria-label="Pull requests"]')).toBe(list);
  act(() => root.unmount());
});

const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const mergedPr = (n: number) => prOf(n, { state: "merged" });
/** A merged one whose checks are done, so nothing a list shows of it changes. */
const settledPr = (n: number) => prOf(n, { state: "merged", checks: [sample.checks[0]!] });
/** The numbers of the pull requests asked for since the last call. */
const readSince = () => {
  const numbers = sent("pr/view").map((params) => Number(numberOf(params["url"] as string)));
  request.mockClear();
  return numbers;
};
/** Holds each request until its answer is called, oldest first. */
const holdRequests = () => {
  const held: (() => void)[] = [];
  const answer = request.getMockImplementation()!;
  request.mockImplementation(
    (...params) => new Promise((resolve) => held.push(() => resolve(answer(...params)))),
  );
  return held;
};
const reconnect = () => {
  const up = { status: "connected", plxd: "0", protocol: 1, capabilities } as ConnectionState;
  act(() => hear("local", { status: "connecting" }));
  act(() => hear("local", up));
};
/** A sidebar row's pull requests, as the state its icon shows. */
const Row = ({ prs }: { prs: number[] }) => (
  <p>{majorityLook(usePullRequests("local", "run-1", prs.map(url), false, false)).label}</p>
);
/** The open thread's pull requests, with the view of the one numbered `open`. */
const Thread = ({ prs, open }: { prs: number[]; open?: number }) => {
  const its = usePullRequests("local", "run-1", prs.map(url), true);
  return open && <PullRequestView url={url(open)} prs={its} onCompose={vi.fn()} />;
};
const Page = ({ prs }: { prs: number[] }) => (
  <PullRequestsPage
    entries={prs.map((n) => ({ hostId: "local", runId: "r", threadTitle: "T", url: url(n) }))}
    onOpenThread={vi.fn()}
    onCompose={vi.fn()}
    onSetUpGithub={vi.fn()}
  />
);
const show = async (view: React.ReactNode) => {
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(view));
  await settle();
};

test("a sidebar row reads a merged pull request once, and the others again (PLX-1844)", async () => {
  read = { [url(2)]: mergedPr(2), [url(3)]: mergedPr(3), [url(4)]: prOf(4) };
  await show(<Row prs={upTo(4)} />);
  expect(readSince()).toEqual([4, 3, 2, 1]);
  // The first one's read failed, so a reconnect tries it again.
  read[url(1)] = mergedPr(1);
  reconnect();
  await settle();
  expect(readSince()).toEqual([4, 1]);
  reconnect();
  await settle();
  expect(readSince()).toEqual([4]);
  // Drawn again, its icon counts the merged ones it didn't read itself.
  await show(null);
  await show(<Row prs={upTo(4)} />);
  expect(readSince()).toEqual([4]);
  expect(document.querySelector("p")!.textContent).toBe("Merged");
  // One more is linked. It's closed, so it can be reopened, and is read again too.
  read[url(5)] = prOf(5, { state: "closed" });
  await show(<Row prs={upTo(5)} />);
  expect(readSince()).toEqual([5, 4]);
  reconnect();
  await settle();
  expect(readSince()).toEqual([5, 4]);
});

test("the open thread reads 16 at a time, newest first, and a merged one once (PLX-1977)", async () => {
  read = Object.fromEntries(upTo(40).map((n) => [url(n), n > 2 ? settledPr(n) : prOf(n)]));
  const answers = request.getMockImplementation()!;
  const held = holdRequests();
  let prs!: ReturnType<typeof usePullRequests>;
  await render(upTo(40).map(url), (its) => ((prs = its), null));
  expect(readSince()).toEqual(upTo(40).slice(24).reverse());
  while (held.length > 0) {
    expect(held.length).toBeLessThanOrEqual(16);
    await act(async () => held.shift()!());
  }
  expect(readSince()).toEqual(upTo(24).reverse());
  request.mockImplementation(answers);
  reconnect();
  await settle();
  expect(readSince()).toEqual([2, 1]);
  // Opened again, it shows the merged ones it didn't read this time.
  await show(null);
  await render(upTo(40).map(url), (its) => ((prs = its), null));
  expect(readSince()).toEqual([2, 1]);
  expect(prs.get(url(40))?.pr?.state).toBe("merged");
  // A failed read keeps what it had, beside the error, until a reconnect reads it again.
  delete read[url(40)];
  await act(() => prs.refresh(url(40)));
  expect(prs.get(url(40))).toMatchObject({ pr: { state: "merged" }, error: {} });
  read[url(40)] = settledPr(40);
  readSince();
  reconnect();
  await settle();
  expect(readSince()).toEqual([40, 2, 1]);
  expect(prs.get(url(40))?.error).toBeUndefined();
});

test("the open thread reads a merged one again while its checks run, and stays synced once they're done (PLX-1977)", async () => {
  read = { [url(1)]: mergedPr(1) };
  const list = () =>
    render([url(1)], (prs) => <PullRequestList prs={prs} onOpen={vi.fn()} />).then(readSince);
  await list();
  read[url(1)] = settledPr(1);
  await show(null);
  expect(await list()).toEqual([1]);
  vi.setSystemTime(Date.now() + 5 * 3_600_000);
  await show(null);
  expect(await list()).toEqual([]);
  expect(document.body.textContent).toContain("synced just now");
});

test("the open thread's reads go ahead of the rows' still waiting (PLX-1977)", async () => {
  const held = holdRequests();
  await show(<Row prs={upTo(30)} />);
  await show(
    <>
      <Row prs={upTo(30)} />
      <Thread prs={[40, 41]} />
    </>,
  );
  expect(readSince()).toEqual(upTo(30).slice(14).reverse());
  for (let i = 0; i < 3; i++) await act(async () => held.shift()!());
  expect(readSince()).toEqual([41, 40, 14]);
  while (held.length > 0) await act(async () => held.shift()!());
});

test("a pull request opened while its read waits is read at once, and only once (PLX-1977)", async () => {
  const held = holdRequests();
  let opened = false;
  await render(
    upTo(20).map(url),
    (prs) => opened && <PullRequestView url={url(1)} prs={prs} onCompose={vi.fn()} />,
  );
  expect(readSince()).toEqual(upTo(20).slice(4).reverse());
  // The first answer draws it, and gives its own place to the next one waiting.
  opened = true;
  await act(async () => held.shift()!());
  expect(readSince()).toEqual([4, 1]);
  while (held.length > 0) await act(async () => held.shift()!());
  expect(readSince()).toEqual([3, 2]);
  // So is the one a thread shows when the app switches to it.
  await show(<Thread prs={[]} />);
  await show(<Thread prs={upTo(20)} open={1} />);
  expect(readSince()).toEqual([...upTo(20).slice(4).reverse(), 1]);
  while (held.length > 0) await act(async () => held.shift()!());
});

test("the Pull requests page reads a merged one again only with Refresh (PLX-1844)", async () => {
  // The second one is merged too, but one of its checks still runs, which its row shows.
  read = { [url(1)]: mergedPr(1), [url(2)]: mergedPr(2), [url(3)]: prOf(3) };
  read[url(1)]!.checks = [sample.checks[0]!];
  await show(<Page prs={upTo(3)} />);
  expect(readSince()).toEqual([1, 2, 3]);
  await show(null);
  await show(<Page prs={upTo(3)} />);
  expect(readSince()).toEqual([2, 3]);
  expect(document.querySelector("ul")!.textContent).toContain("Change 1");
  act(() => button("Refresh")!.click());
  await settle();
  expect(readSince()).toEqual([1, 2, 3]);
});

test("a row and the Pull requests page read 16 at a time between them, each one once (PLX-1844)", async () => {
  // Every third one's read fails.
  const readable = upTo(41).filter((n) => n % 3 > 0);
  read = Object.fromEntries(readable.map((n) => [url(n), prOf(n)]));
  const held = holdRequests();
  const view = (last: number) => (
    <>
      <Row prs={upTo(20)} />
      <Page prs={upTo(last).slice(20)} />
    </>
  );
  await show(view(40));
  expect(held).toHaveLength(16);
  expect(button("Refresh")!.getAttribute("aria-busy")).toBe("true");
  // One more is linked while these are read, and each answer comes on its own.
  await show(view(41));
  while (held.length > 0) {
    expect(held.length).toBeLessThanOrEqual(16);
    await act(async () => held.shift()!());
  }
  expect(readSince().sort((a, b) => a - b)).toEqual(upTo(41));
  expect(button("Refresh")!.getAttribute("aria-busy")).toBe("false");
});

test("reads still waiting when a row or the Pull requests page goes away aren't sent (PLX-1844)", async () => {
  const held = holdRequests();
  await show(
    <>
      <Row prs={upTo(20)} />
      <Page prs={upTo(40).slice(20)} />
    </>,
  );
  await show(null);
  while (held.length > 0) await act(async () => held.shift()!());
  expect(readSince()).toHaveLength(16);
});
