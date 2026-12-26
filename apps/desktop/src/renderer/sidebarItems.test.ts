import { expect, test } from "vite-plus/test";

import type { AgentRun, Orchestrator, Repo, Thread } from "../protocol/generated/protocol";
import type { Draft } from "./drafts";
import type { Host } from "./hosts";
import {
  dayOf,
  draftItems,
  folderGroups,
  orchestrationOf,
  sidebarItems,
  todayGroups,
  type HostThreads,
  type Item,
} from "./sidebarItems";
import { emptyThreads, type ThreadsView } from "./threads";

const repo = (id: string, name: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  name,
  path: `/src/${name}`,
  createdAt: "2026-10-01T09:00:00Z",
  ...extra,
});
const zeta = repo("r-zeta", "zeta");
const alpha = repo("r-alpha", "Alpha");
const scratch = repo("r-scratch", "scratch", { scratch: true });
const essays = repo("s-essays", "Essays", { project: true });
const thread = (
  id: string,
  repoId: string,
  minutes: number,
  extra: Partial<Thread> = {},
): Thread => ({
  id,
  repo: repoId,
  createdAt: new Date(Date.parse("2026-10-29T12:00:00Z") - minutes * 60_000).toISOString(),
  ...extra,
});
const host = (id: string): Host => ({ id, name: id === "local" ? "This Mac" : "Studio" }) as Host;
const listed = (
  id: string,
  repos: Repo[],
  threads: Thread[],
  extra: { orchestrators?: Orchestrator[]; runs?: Record<string, AgentRun> } = {},
): HostThreads => ({
  host: host(id),
  view: {
    state: {
      ...emptyThreads,
      repos,
      threads,
      orchestrators: extra.orchestrators ?? [],
      runs: extra.runs ?? {},
    },
    capabilities: {},
  } as unknown as ThreadsView,
});

test("sidebarItems lists threads and orchestrators with their repo, keeps an orchestrator's threads inside it, and reads a marked-unread finished thread as done", () => {
  const orchestrator: Orchestrator = {
    id: "p-ember",
    name: "ember",
    repoPath: zeta.path,
    createdAt: "2026-10-01T09:00:00Z",
    updatedAt: "2026-10-29T11:00:00Z",
  } as Orchestrator;
  const runs = {
    "t-done": {
      id: "t-done",
      status: "completed",
      updatedAt: "2026-10-29T11:30:00Z",
      branch: "fix/flaky",
      pullRequests: ["https://github.com/acme/zeta/pull/12"],
    },
    "t-child": { id: "t-child", status: "running", project: "p-ember" },
  } as unknown as Record<string, AgentRun>;
  const seen = { seenAt: "2026-10-29T12:00:00Z" };
  const items = sidebarItems(
    [
      listed(
        "local",
        [zeta],
        [thread("t-done", zeta.id, 30, seen), thread("t-child", zeta.id, 10)],
        { orchestrators: [orchestrator], runs },
      ),
    ],
    ["local/t-done"],
  );
  expect(items.map((i) => [i.kind, i.key, i.repo?.name])).toEqual([
    ["thread", "local/t-done", "zeta"],
    ["orchestrator", "local/p-ember", "zeta"],
  ]);
  expect(items[0]!.attention).toBe("done");
  expect(items[0]!.text).toBe("Thread zeta fix/flaky #12");
});

test("draftItems keeps drafts on listed hosts in scope that hold every word, keyed apart from rows", () => {
  const draft = (id: string, hostId: string, groupId: string, text: string) =>
    ({ id, hostId, groupId, text, doc: {}, images: [], files: [], threads: [] }) as Draft;
  const hosts = [listed("local", [zeta, scratch], [])];
  const list = [
    draft("d1", "local", zeta.id, "Fix the flaky test"),
    draft("d2", "local", scratch.id, "Tidy the README"),
    draft("d3", "gone", zeta.id, "On a computer no longer listed"),
  ];
  expect(draftItems(list, hosts, "all", []).map((d) => d.key)).toEqual(["draft:d1", "draft:d2"]);
  expect(draftItems(list, hosts, "none", []).map((d) => d.key)).toEqual(["draft:d2"]);
  expect(draftItems(list, hosts, "repo:local/r-zeta", []).map((d) => d.key)).toEqual(["draft:d1"]);
  expect(draftItems(list, hosts, "all", ["flaky", "fix"]).map((d) => d.key)).toEqual(["draft:d1"]);
});

test("folderGroups makes a folder per host and repo, by name, puts a Project's added threads under it, and No repo last", () => {
  const hosts = [
    listed(
      "local",
      [zeta, alpha, scratch, essays],
      [
        thread("t-1", zeta.id, 1),
        thread("t-2", scratch.id, 2),
        thread("t-3", alpha.id, 3),
        thread("t-4", zeta.id, 4, { project: essays.id }),
        thread("t-5", zeta.id, 5),
      ],
    ),
  ];
  const rows = sidebarItems(hosts, []).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const folders = folderGroups(rows, false);
  expect(folders.map((f) => [f.key, f.label, f.host, f.rows.map((i) => i.key)])).toEqual([
    ["local/r-alpha", "Alpha", undefined, ["local/t-3"]],
    ["local/s-essays", "Essays", undefined, ["local/t-4"]],
    ["local/r-zeta", "zeta", undefined, ["local/t-1", "local/t-5"]],
    ["local/none", "No project", undefined, ["local/t-2"]],
  ]);
  // Newer work in a folder doesn't move it.
  const newer = sidebarItems(
    [listed("local", [zeta, alpha], [thread("t-3", alpha.id, 1), thread("t-1", zeta.id, 0)])],
    [],
  );
  expect(folderGroups(newer, false).map((f) => f.label)).toEqual(["Alpha", "zeta"]);
});

test("folderGroups names the computer only when there are several, keeping same-named repos apart", () => {
  const rows = sidebarItems(
    [
      listed("local", [zeta], [thread("t-1", zeta.id, 1)]),
      listed("studio", [repo("r-zeta-2", "zeta")], [thread("t-2", "r-zeta-2", 2)]),
    ],
    [],
  );
  expect(folderGroups(rows, true).map((f) => [f.key, f.label, f.host])).toEqual([
    ["studio/r-zeta-2", "zeta", "Studio"],
    ["local/r-zeta", "zeta", "This Mac"],
  ]);
});

test("todayGroups groups by repo or day where each group's newest row falls", () => {
  const now = Date.parse("2026-10-29T12:00:00Z");
  const rows = sidebarItems(
    [
      listed(
        "local",
        [zeta, alpha],
        [
          thread("t-1", zeta.id, 5),
          thread("t-2", alpha.id, 10),
          thread("t-3", zeta.id, 60 * 24 * 2),
        ],
      ),
    ],
    [],
  ).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  expect(todayGroups(rows, "repo", now, false).map((g) => [g.label, g.rows.length])).toEqual([
    ["zeta", 2],
    ["Alpha", 1],
  ]);
  expect(todayGroups(rows, "day", now, false).map((g) => [g.key, g.rows.length])).toEqual([
    ["Today", 2],
    ["Earlier this week", 1],
  ]);
  expect(dayOf("2026-10-28T12:00:00Z", now)).toBe("Yesterday");
});

test("a backing orchestrator thread lists once with its lifecycle metadata and Project", () => {
  const run = { id: "t-orchestrator", project: "p-ember", status: "completed" } as AgentRun;
  const orchestrator: Orchestrator = {
    id: "p-ember",
    name: "ember",
    repoPath: zeta.path,
    run: run.id,
    createdAt: "2026-10-01T09:00:00Z",
    updatedAt: "2026-10-29T11:00:00Z",
  };
  const backing = thread(run.id, orchestrator.id, 10, {
    pinned: true,
    archived: true,
    project: essays.id,
  });
  const h = listed("local", [zeta, essays], [backing], {
    orchestrators: [orchestrator],
    runs: { [run.id]: run },
  });
  const items = sidebarItems([h], ["local/p-ember"]);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    kind: "thread",
    key: "local/p-ember",
    thread: backing,
    orchestration: { orchestrator, runs: [run] },
    attention: "done",
  });
  expect(folderGroups(items, false)[0]?.label).toBe("Essays");
  // Thread/list and agent/list can arrive independently.
  h.view.state.runs = {};
  expect(sidebarItems([h], [])).toHaveLength(1);
});

test("a backing orchestrator thread rises when its snooze ends, unless its runs are working (PLX-1322)", () => {
  const woke = "2026-10-29T11:30:00Z";
  const orchestrator = {
    id: "p-ember",
    name: "ember",
    repoPath: zeta.path,
    run: "t-lead",
    updatedAt: "2026-10-29T11:00:00Z",
  } as Orchestrator;
  const at = (status: string) =>
    sidebarItems(
      [
        listed("local", [zeta], [thread("t-lead", zeta.id, 90, { snoozedUntil: woke })], {
          orchestrators: [orchestrator],
          runs: { "t-lead": { id: "t-lead", project: "p-ember", status } as AgentRun },
        }),
      ],
      [],
    )[0]?.at;
  expect(at("completed")).toBe(woke);
  expect(at("running")).toBe(orchestrator.updatedAt);
  expect(at("waiting")).toBe(orchestrator.updatedAt);
});

test("an orchestrator's open threads are those waiting, working, or with unread news, most urgent first", () => {
  const orchestrator = {
    id: "p-ember",
    name: "ember",
    run: "t-lead",
    repoPath: zeta.path,
    createdAt: "2026-10-01T09:00:00Z",
    updatedAt: "2026-10-29T11:00:00Z",
  } as Orchestrator;
  const child = (id: string, status: string, updatedAt = "2026-10-29T11:00:00Z", more = {}) => ({
    [id]: { id, status, updatedAt, project: "p-ember", policy: "workspaceWrite", ...more },
  });
  const news = (run: string, kind: string) => ({ id: `i-${run}`, run, kind });
  const runs = {
    ...child("t-lead", "completed"),
    ...child("t-read", "completed"),
    ...child("t-ready", "completed"),
    ...child("t-failed", "failed"),
    ...child("t-old", "running", "2026-10-29T10:00:00Z"),
    ...child("t-new", "running"),
    ...child("t-asks", "running"),
    ...child("t-helper", "running", undefined, { policy: "noWrite" }),
  } as unknown as Record<string, AgentRun>;
  const unread = {
    "t-lead": [news("t-lead", "needsYou")],
    "t-ready": [news("t-ready", "done")],
    "t-failed": [news("t-failed", "failed")],
    "t-asks": [news("t-asks", "needsYou")],
  } as unknown as ThreadsView["state"]["unread"];
  const row = (more: Partial<ThreadsView["state"]>, lead: Partial<Thread> = {}) => {
    const one = listed("local", [zeta], [thread("t-lead", zeta.id, 30, lead)], {
      orchestrators: [orchestrator],
      runs,
    });
    Object.assign(one.view.state, more);
    const item = sidebarItems([one], [])[0]!;
    return item.kind === "thread" ? item.orchestration! : item;
  };
  const open = (o: ReturnType<typeof row>) => o.open.map((t) => [t.run.id, t.group]);
  expect(open(row({ unread }))).toEqual([
    ["t-asks", "waiting"],
    ["t-failed", "failed"],
    ["t-new", "working"],
    ["t-old", "working"],
    ["t-ready", "ready"],
  ]);
  // Its own run's attention is apart from its threads'.
  expect(row({ unread }).own).toBe("settled");
  // An older plxd doesn't say what's unread, so a thread that ended doesn't count.
  expect(open(row({}))).toEqual([
    ["t-new", "working"],
    ["t-asks", "working"],
    ["t-old", "working"],
  ]);
  // An archived one has no pile.
  expect(open(row({ unread }, { archived: true }))).toEqual([]);
});

test("an orchestrator's row asks for what its card says, for counts, jumps, and dots", () => {
  const ember = {
    id: "p-ember",
    name: "ember",
    run: "t-lead",
    repoPath: zeta.path,
    createdAt: "2026-10-01T09:00:00Z",
    updatedAt: "2026-10-29T11:00:00Z",
  } as Orchestrator;
  const item = (children: Record<string, [status: string, news?: string]>, lead = "completed") => {
    const one = listed("local", [zeta], [thread("t-lead", zeta.id, 30)], {
      orchestrators: [ember],
      runs: Object.fromEntries(
        Object.entries({ ...children, "t-lead": [lead] }).map(([id, [status]]) => [
          id,
          { id, status, updatedAt: "", project: "p-ember", policy: "workspaceWrite" },
        ]),
      ) as unknown as Record<string, AgentRun>,
    });
    one.view.state.unread = Object.fromEntries(
      Object.entries(children).flatMap(([run, [, kind]]) =>
        kind ? [[run, [{ id: `i-${run}`, run, kind }]]] : [],
      ),
    ) as unknown as ThreadsView["state"]["unread"];
    return sidebarItems([one], [])[0]!;
  };
  expect(item({ a: ["completed"] }).attention).toBe("settled");
  // A question isn't a permission request, but it waits on the user all the same.
  expect(item({ a: ["running", "needsYou"], b: ["failed", "failed"] }).attention).toBe("needsYou");
  expect(item({ a: ["completed", "done"] }).attention).toBe("done");
  expect(item({ a: ["completed", "done"], b: ["running"] }).attention).toBe("working");
  expect(item({ a: ["completed", "done"] }, "running").attention).toBe("working");
  // A failure or a question comes before work, a thread's or its own, which still counts as work.
  const shows = (row: Item) => [row.attention, orchestrationOf(row)?.atWork];
  expect(shows(item({ a: ["failed", "failed"], b: ["running"] }))).toEqual(["failed", true]);
  expect(shows(item({ a: ["failed", "failed"] }, "running"))).toEqual(["failed", true]);
  expect(shows(item({ a: ["running", "needsYou"] }, "running"))).toEqual(["needsYou", true]);
  expect(shows(item({ a: ["failed", "failed"] }))).toEqual(["failed", false]);
  // A thread that waits on the user isn't at work, though its run goes on.
  expect(shows(item({ a: ["running", "needsYou"] }))).toEqual(["needsYou", false]);
});
