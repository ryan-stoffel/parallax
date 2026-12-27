// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vite-plus/test";

import type { PullRequest } from "../protocol/generated/protocol";
import type { PullRequests } from "./PullRequests";
import { WaitingPill } from "./WaitingPill";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const merged = "https://github.com/o/r/pull/934";
const unread = "https://github.com/o/r/pull/935";
const prs: PullRequests = {
  urls: [merged, unread],
  get: (url) =>
    url === merged ? { pr: { state: "merged", draft: false } as PullRequest } : undefined,
  refresh: async () => {},
  act: async () => undefined,
};

function render(watching: string[]) {
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root!.render(
      <WaitingPill
        hostId="local"
        runId="run"
        background={[]}
        watching={watching}
        pullRequests={prs}
      />,
    ),
  );
}

const chip = (n: number) =>
  [...document.querySelectorAll<HTMLAnchorElement>("a")].find((a) => a.textContent === `#${n}`);

test("a watched pull request's number is a link in its state's color, beside GitHub's mark in the text's", () => {
  render([merged]);
  expect(document.body.textContent).toContain("Monitoring pull request #934");
  const link = chip(934)!;
  expect(link.getAttribute("href")).toBe(merged);
  expect(link.querySelector("span span span")?.className).toContain("text-project-violet");
  expect(link.querySelector("svg")?.getAttribute("class")).toContain("text-foreground");
  // The state's color is the number's text, over the same neutral fill as a thread's chip.
  expect(link.querySelector('[class*="bg-foreground/"]')).not.toBeNull();
  expect(link.innerHTML).not.toContain("bg-project-violet");
});

test("one not read yet shows neutral, and each has its own chip", () => {
  render([merged, unread]);
  expect(document.body.textContent).toContain("Monitoring 2 pull requests");
  expect(chip(934)!.innerHTML).toContain("text-project-violet");
  expect(chip(935)!.innerHTML).toContain("text-muted-foreground");
});

test("the pill says how many it watches, and its panel lists every one", () => {
  render([merged, unread, "https://github.com/o/r/pull/936"]);
  expect(document.querySelector(".pill-body")!.textContent).toBe("Monitoring 3 pull requests");
  expect(document.querySelector(".pill-body a")).toBeNull();
  const panel = document.querySelector("[popover]")!;
  expect(document.querySelector(".pill-body")!.getAttribute("popovertarget")).toBe(panel.id);
  expect([...panel.querySelectorAll("a")].map((a) => a.textContent)).toEqual([
    "#934",
    "#935",
    "#936",
  ]);
});
