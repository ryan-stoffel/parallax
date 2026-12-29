// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { ConnectionState, ParallaxBridge } from "../preload/bridge";
import type { Repo } from "../protocol/generated/protocol";
import { MoveThread } from "./MoveThread";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

type Answers = Record<string, (host: string, params: Record<string, unknown>) => unknown>;

/** The bridge: `answers` by method, with the saved host `ssh:mini` connected and moving threads. The
 * hosts in `carrying` move uncommitted work too. */
function bridge(answers: Answers, carrying: string[] = []) {
  const request = vi.fn(async (host: string, method: string, params: Record<string, unknown>) => {
    const answer = answers[method];
    return answer ? answer(host, params) : { error: { code: -32601, message: method } };
  });
  const parallax = {
    connectionState: vi.fn(async (host: string): Promise<ConnectionState> => ({
      status: "connected",
      plxd: "1",
      protocol: 1,
      capabilities: { threadMove: {}, ...(carrying.includes(host) && { threadMoveWork: {} }) },
    })),
    onConnectionState: () => () => {},
    hosts: async () => [{ id: "ssh:mini", name: "Mac mini" }],
    onHosts: (listener: (hosts: unknown[]) => void) => {
      listener([{ id: "ssh:mini", name: "Mac mini" }]);
      return () => {};
    },
    onLocalName: () => () => {},
    onDevices: () => () => {},
    onConnect: () => () => {},
    request,
  };
  window.parallax = parallax as unknown as ParallaxBridge;
  return request;
}

const repo = { id: "r1", name: "parallax", path: "/src/parallax" } as Repo;

const exported = { runId: "t1", prompt: "Fix it", backend: "claude", approvals: true };

const inspected = {
  branch: "parallax/fix",
  pushed: ["p1"],
  commits: ["c2", "p1"],
  pointers: false,
  untracked: [],
  untrackedCount: 0,
  images: false,
  cut: false,
};

const ok = (result: unknown) => () => ({ result });

async function open(props: Partial<Parameters<typeof MoveThread>[0]> = {}) {
  const handlers = { onClose: vi.fn(), onOpen: vi.fn() };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(<MoveThread hostId="local" runId="t1" title="Fix it" {...handlers} {...props} />),
  );
  return handlers;
}

const moveHere = async () => {
  await act(() =>
    vi.waitFor(() => expect(document.querySelector("li button:not(:disabled)")).toBeTruthy()),
  );
  await act(async () => document.querySelector<HTMLButtonElement>("li button")!.click());
};

const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === name)!.click(),
  );

const text = () => document.querySelector("dialog")!.textContent;

test("a thread in a repository pushes its branch, moves onto it there, and is archived here", async () => {
  // This computer's plxd is older, so the branch goes through origin.
  const request = bridge(
    {
      "thread/export": ok(exported),
      "agent/gitStatus": ok({ branch: "parallax/fix", changes: 0, ahead: 1, origin: true }),
      "repo/remote": ok({ url: "git@github.com:me/parallax.git" }),
      "agent/push": ok({}),
      "repo/match": ok({ repo: { id: "r9" } }),
      "repo/fetchBase": ok({ commit: "abc" }),
      "thread/receive": ok({ thread: { id: "t9" } }),
      "thread/archive": ok({ thread: { id: "t1" } }),
    },
    ["ssh:mini"],
  );
  const { onOpen } = await open({ repo });
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain("Moved to Mac mini")));
  expect(request.mock.calls.map(([host, method, params]) => [host, method, params])).toEqual([
    ["local", "thread/export", { runId: "t1" }],
    ["local", "agent/gitStatus", { runId: "t1" }],
    ["local", "repo/remote", { repo: "r1" }],
    ["ssh:mini", "repo/match", { origin: "git@github.com:me/parallax.git" }],
    ["local", "agent/push", { runId: "t1" }],
    ["local", "repo/fetchBase", { repo: "r1", base: "refs/heads/parallax/fix" }],
    ["ssh:mini", "repo/fetchBase", { repo: "r9", base: "origin/parallax/fix" }],
    ["ssh:mini", "thread/receive", { thread: exported, repo: "r9", base: "origin/parallax/fix" }],
    ["local", "thread/archive", { runId: "t1", archived: true }],
  ]);
  await press("Open thread");
  expect(onOpen).toHaveBeenCalledWith("ssh:mini", "t9");
});

test("uncommitted changes stop the move before anything leaves this computer", async () => {
  // The other computer's plxd is older, so the branch goes through origin.
  const request = bridge(
    {
      "thread/inspectWork": ok(inspected),
      "thread/export": ok(exported),
      "agent/gitStatus": ok({ branch: "parallax/fix", changes: 2, ahead: 0, origin: true }),
    },
    ["local"],
  );
  await open({ repo });
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain("uncommitted changes")));
  const methods = request.mock.calls.map(([, method]) => method);
  expect(methods).not.toContain("agent/push");
  expect(methods).not.toContain("thread/receive");
  expect(methods).not.toContain("thread/archive");
});

test("a fetch that leaves the other computer on an older commit stops the move", async () => {
  const request = bridge({
    "thread/export": ok(exported),
    "agent/gitStatus": ok({ branch: "parallax/fix", changes: 0, ahead: 1, origin: true }),
    "repo/remote": ok({ url: "git@github.com:me/parallax.git" }),
    "agent/push": ok({}),
    "repo/match": ok({ repo: { id: "r9" } }),
    // Offline, the other computer's fetch keeps what it fetched last.
    "repo/fetchBase": (host) => ({ result: { commit: host === "local" ? "new" : "old" } }),
  });
  await open({ repo });
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain("Mac mini couldn't fetch")));
  const methods = request.mock.calls.map(([, method]) => method);
  expect(methods).not.toContain("thread/receive");
  expect(methods).not.toContain("thread/archive");
});

test("a thread with no repo moves only its conversation", async () => {
  const request = bridge({
    "thread/export": ok({ runId: "t1", prompt: "Hi", backend: "claude", approvals: true }),
    "thread/receive": ok({ thread: { id: "t9" } }),
    "thread/archive": ok({ thread: { id: "t1" } }),
  });
  await open({ repo: { ...repo, scratch: true } });
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain("Moved to Mac mini")));
  expect(request.mock.calls.map(([, method]) => method)).toEqual([
    "thread/export",
    "thread/receive",
    "thread/archive",
  ]);
});

const MIB = 1024 * 1024;
const both = ["local", "ssh:mini"];

/** What both computers answer as a thread's work moves in a bundle of `size` bytes. */
const carried = (size = 10): Answers => ({
  "thread/inspectWork": ok(inspected),
  "repo/remote": ok({ url: "git@github.com:me/parallax.git" }),
  "repo/match": ok({ repo: { id: "r9" } }),
  "repo/hasCommits": ok({ commits: ["p1"], branchTip: "p1" }),
  "thread/packWork": ok({
    tip: "tip",
    branch: "parallax/fix",
    turn: "turn",
    bundle: { id: "out", size, sha256: "abc" },
  }),
  "bundle/begin": ok({ id: "in" }),
  "bundle/read": (_, { offset }) => ({ result: { data: `from ${String(offset)}` } }),
  "bundle/write": ok({}),
  "bundle/drop": ok({}),
  "thread/export": ok(exported),
  "thread/receive": ok({ thread: { id: "t9" } }),
  "thread/finishMove": ok({ thread: { id: "t1" } }),
  "thread/undoMove": ok({}),
});

test("a thread takes its uncommitted work with it, pushing nothing", async () => {
  const request = bridge(carried(MIB + 1), both);
  await open({ repo });
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain("Moved to Mac mini")));
  const history = { branch: "parallax/fix", pushed: ["p1"], commits: ["c2", "p1"] };
  // The first is the dialog's own, for what it says stays behind.
  expect(
    request.mock.calls.slice(1).map(([host, method, params]) => [host, method, params]),
  ).toEqual([
    ["local", "thread/inspectWork", { runId: "t1" }],
    ["local", "repo/remote", { repo: "r1" }],
    ["ssh:mini", "repo/match", { origin: "git@github.com:me/parallax.git" }],
    ["ssh:mini", "repo/hasCommits", { repo: "r9", ...history }],
    ["local", "thread/packWork", { runId: "t1", have: ["p1"], branchTip: "p1" }],
    ["ssh:mini", "bundle/begin", { size: MIB + 1, sha256: "abc" }],
    ["local", "bundle/read", { id: "out", offset: 0, length: MIB }],
    ["ssh:mini", "bundle/write", { id: "in", offset: 0, data: "from 0" }],
    ["local", "bundle/read", { id: "out", offset: MIB, length: 1 }],
    ["ssh:mini", "bundle/write", { id: "in", offset: MIB, data: `from ${MIB}` }],
    ["local", "bundle/drop", { id: "out" }],
    ["local", "thread/export", { runId: "t1" }],
    [
      "ssh:mini",
      "thread/receive",
      { thread: exported, repo: "r9", work: { bundle: "in", tip: "tip", branch: "parallax/fix" } },
    ],
    [
      "local",
      "thread/finishMove",
      { runId: "t1", tip: "tip", branch: "parallax/fix", turn: "turn" },
    ],
  ]);
});

test("a thread that changed while it moved stays, and its copy goes", async () => {
  const changed = "This thread changed while it was moving, so it's still here.";
  const answers = (error: unknown): Answers => ({
    ...carried(),
    "thread/finishMove": () => ({ error }),
  });
  const refused = { code: -32000, message: changed, data: { kind: "gitRefused" } };
  let request = bridge(answers(refused), both);
  await open({ repo });
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain(changed)));
  expect(text()).toContain("The thread is still here.");
  expect(request).toHaveBeenCalledWith("ssh:mini", "thread/undoMove", {
    runId: "t9",
    tip: "tip",
  });

  // Someone changed the copy, so it stays, and the user hears where.
  act(() => root?.unmount());
  document.body.innerHTML = "";
  const stays = "The other computer has a copy of this thread, so it stays in /w/t9.";
  const undo = { "thread/undoMove": () => ({ error: { ...refused, message: stays } }) };
  bridge({ ...answers(refused), ...undo }, both);
  await open({ repo });
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain(`${changed} ${stays}`)));

  // With no answer it may be archived already, so the copy could be all there is.
  act(() => root?.unmount());
  document.body.innerHTML = "";
  request = bridge(answers({ code: -32603, message: "Connection lost" }), both);
  await open({ repo });
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain("Connection lost")));
  expect(request.mock.calls.map(([, method]) => method)).not.toContain("thread/undoMove");
});

test("a computer without the repository clones it first, once the user agrees", async () => {
  const request = bridge(
    {
      ...carried(),
      "repo/match": ok({}),
      "host/folders": (host, { path }) => ({
        result: { path: path === "~" ? "/Users/me" : path, folders: [] },
      }),
      "repo/clone": ok({ repo: { id: "r7", name: "parallax", path: "/src/parallax" } }),
    },
    both,
  );
  await open({ repo });
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain("Clone parallax on Mac mini")));
  const there = () => request.mock.calls.filter(([host]) => host === "ssh:mini").map((c) => c[1]);
  // Too much work is refused by now, and nothing there has changed.
  expect(request.mock.calls.map((c) => c[1])).toContain("thread/packWork");
  expect(there()).toEqual(["repo/match"]);

  await press("Clone and move");
  await act(() => vi.waitFor(() => expect(text()).toContain("Moved to Mac mini")));
  expect(there()).toContain("repo/clone");
  expect(request).toHaveBeenCalledWith(
    "ssh:mini",
    "thread/receive",
    expect.objectContaining({ repo: "r7" }),
  );
});

test("a move that fails partway leaves the thread here, and trying again moves it", async () => {
  let up = false;
  const request = bridge(
    {
      ...carried(),
      "bundle/write": () =>
        up ? { result: {} } : { error: { code: -32000, message: "Connection lost" } },
    },
    both,
  );
  await open({ repo });
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain("Connection lost")));
  const methods = () => request.mock.calls.map(([, method]) => method);
  expect(methods()).not.toContain("thread/receive");
  expect(methods()).not.toContain("thread/finishMove");
  expect(request).toHaveBeenCalledWith("ssh:mini", "bundle/drop", { id: "in" });

  up = true;
  const seen = () => methods().filter((method) => method === "thread/inspectWork").length;
  const before = seen();
  await press("Try again");
  expect(seen()).toBe(before + 1);
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain("Moved to Mac mini")));
});

test("the dialog says what goes along and what stays behind", async () => {
  const names = Array.from({ length: 200 }, (_, n) => `new/${n}`);
  const work = {
    ...inspected,
    pointers: true,
    filtered: "docs/a.ipynb",
    images: true,
    cut: true,
    untracked: [".env", ...names.slice(1)],
  };
  let answer: (value: unknown) => void = () => {};
  const inspecting = new Promise((resolve) => (answer = resolve));
  bridge({ ...carried(), "thread/inspectWork": () => inspecting }, both);
  await open({ repo });
  const button = () => document.querySelector<HTMLButtonElement>("li button")!;
  await act(() => vi.waitFor(() => expect(text()).toContain("Connected")));
  expect(button().disabled).toBe(true);
  await act(async () => answer({ result: { ...work, untrackedCount: 230 } }));
  expect(button().disabled).toBe(false);
  expect(text()).toContain("230 new files that Git doesn't track yet go along:.envnew/1");
  expect(text()).toContain("+30");
  expect(text()).toContain("such as docs/a.ipynb, only what's committed goes along.");
  expect(text()).toContain("Pictures in its conversation stay here.");
  expect(text()).toContain("The oldest part stays here.");
  await act(() =>
    vi.waitFor(() => expect(text()).toContain("contents of Git LFS files stay here")),
  );
  await moveHere();
  await act(() => vi.waitFor(() => expect(text()).toContain("git lfs pull")));
});

test("the dialog says what an older plxd leaves behind", async () => {
  const work = { ...inspected, untracked: ["new"], untrackedCount: 1 };
  const answers = { "thread/inspectWork": ok(work) };
  bridge(answers, ["local"]);
  await open({ repo });
  await act(() => vi.waitFor(() => expect(text()).toContain("commit everything first")));
  expect(text()).toContain(".env, stay here");
  expect(text()).not.toContain("go along");

  act(() => root?.unmount());
  document.body.innerHTML = "";
  bridge(answers, ["ssh:mini"]);
  await open({ repo: { ...repo, scratch: true } });
  await act(() => vi.waitFor(() => expect(text()).toContain("Moves only the conversation")));
  expect(text()).not.toContain("stay here");
});
