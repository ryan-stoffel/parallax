import { expect, test } from "vite-plus/test";

import type { PullRequest } from "../protocol/generated/protocol";
import {
  compareRows,
  defaultView,
  inView,
  matchesSearch,
  prStatus,
  type Sortable,
} from "./organize";

test("a View shows any of its repos, and any or all of its tags", () => {
  const view = { ...defaultView, repos: ["mac/a", "none"] };
  expect(inView(view, "mac/a", [])).toBe(true);
  expect(inView(view, undefined, [])).toBe(true);
  expect(inView(view, "mac/b", [])).toBe(false);

  const tagged = { ...defaultView, tags: ["ui", "bug"] };
  expect(inView(tagged, "mac/b", ["bug"])).toBe(true);
  expect(inView({ ...tagged, tagMode: "all" }, "mac/b", ["bug"])).toBe(false);
  expect(inView({ ...tagged, tagMode: "all" }, "mac/b", ["bug", "ui"])).toBe(true);
});

test("search matches every word in the title, and #word the start of a tag", () => {
  expect(matchesSearch("flaky fix", "Fix the flaky test", [])).toBe(true);
  expect(matchesSearch("#rel", "Fix the flaky test", ["release"])).toBe(true);
  expect(matchesSearch("#rel flaky", "Fix the flaky test", ["ui"])).toBe(false);
});

test("a row's PR status is its most urgent pull request's, and none until one is read", () => {
  const pr = (change: Partial<PullRequest>) =>
    ({ state: "open", draft: false, reviewRequests: [], ...change }) as PullRequest;
  expect(prStatus([])).toBe("none");
  expect(prStatus([undefined])).toBe("none");
  expect(prStatus([pr({ state: "merged" }), pr({ draft: true })])).toBe("draft");
  expect(prStatus([pr({ reviewRequests: ["ryan"] }), pr({ checksState: "failed" })])).toBe(
    "failing",
  );
});

test("status sorts what needs the user first, then the most recent", () => {
  const row = (title: string, attention: Sortable["attention"], at: string): Sortable => ({
    title,
    attention,
    at,
    created: at,
    pr: "none",
  });
  const rows = [
    row("old idle", "settled", "2026-10-01T00:00:00Z"),
    row("asks", "needsYou", "2026-09-01T00:00:00Z"),
    row("new idle", "settled", "2026-10-02T00:00:00Z"),
    row("works", "working", "2026-09-02T00:00:00Z"),
  ];
  expect(rows.sort(compareRows("status")).map((r) => r.title)).toEqual([
    "asks",
    "works",
    "new idle",
    "old idle",
  ]);
});
