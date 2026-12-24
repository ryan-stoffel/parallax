// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge, Profile } from "../preload/bridge";
import type { ContextFile, Orchestrator } from "../protocol/generated/protocol";
import {
  givenOf,
  greetingFor,
  OrchestratorWelcome,
  suggestionsFor,
  type Given,
  type JustGiven,
} from "./OrchestratorWelcome";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let unmount = () => {};
afterEach(() => act(() => unmount()));

const file = (path: string, size = 10): ContextFile => ({
  path,
  size,
  modifiedAt: "2026-10-04T12:00:00Z",
});

/** The greeting, for a signed-in user, one signed out (null), or one not known yet. */
async function welcome(given?: ContextFile[] | JustGiven, profile?: Partial<Profile> | null) {
  window.parallax = {
    onProfile: (listener) => {
      if (profile !== undefined) listener(profile as Profile | null);
      return () => {};
    },
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const onSuggest = vi.fn();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  unmount = () => {
    root.unmount();
    document.body.innerHTML = "";
  };
  await act(async () =>
    root.render(
      <OrchestratorWelcome
        orchestrator={
          {
            id: "o-1",
            name: "Scheduler rewrite",
            repoPath: "/src/ember",
            createdAt: "2026-10-04T12:00:00Z",
          } as Orchestrator
        }
        given={given}
        onSuggest={onSuggest}
      />,
    ),
  );
  return onSuggest;
}

test("a repository goes by its folder's name, on Windows too", () => {
  const at = (repoPath: string) => givenOf({ repoPath } as Orchestrator, []).repo;
  expect(at("/src/ember/")).toBe("ember");
  expect(at("C:\\src\\ember")).toBe("ember");
});

test("it greets the user by name, names the orchestrator and what it was given, and a suggestion goes to the composer", async () => {
  const onSuggest = await welcome([file("brief.md"), file("files/a.pdf"), file("files/b.pdf")], {
    firstName: "Ada",
  });
  expect(document.querySelector("section p:last-of-type")!.textContent).toBe(
    "Hi Ada, let’s get started on Scheduler rewrite. I can use your 2 files to plan the work in your brief.",
  );
  const buttons = [...document.querySelectorAll("button")];
  expect(buttons.map((b) => b.textContent)).toEqual([
    "Make a plan",
    "Summarize files",
    "Review recent work",
  ]);
  act(() => buttons[0]!.click());
  expect(onSuggest).toHaveBeenCalledWith(
    "Break the goal in my brief into steps. Flag dependencies and wait for my approval before starting threads.",
  );
});

test("signed out, it greets without a name, and it says nothing until what it was given is known", async () => {
  await welcome([], null);
  expect(document.body.textContent).toContain("Hi, I can review ember to help start");
  act(() => unmount());
  await welcome(undefined, null);
  expect(document.body.textContent).toBe("");
});

test("one just made is greeted by what the form put in, before its files are listed", async () => {
  await welcome({ goal: true, files: 1 }, null);
  expect(document.body.textContent).toContain(
    "I can use your 1 file to plan the work in your brief.",
  );
  expect([...document.querySelectorAll("button")].map((b) => b.textContent)).toContain(
    "Summarize files",
  );
});

test("every mix of what it was given gets a sentence and three different ways to begin", () => {
  for (const goal of [true, false])
    for (const files of [0, 1, 3])
      for (const repo of [undefined, "ember"]) {
        const given: Given = { goal, files, repo };
        const greeting = greetingFor("Docs", given, "Ada");
        expect(greeting).toMatch(/^Hi Ada, /);
        expect(greeting).toContain("\u0001Docs\u0001");
        const labels = suggestionsFor(given).map((s) => s.label);
        expect(new Set(labels).size).toBe(3);
        // Nothing offers what it wasn't given.
        if (!files) expect(labels).not.toContain("Summarize files");
        if (!repo) expect(labels).not.toContain("Review recent work");
        if (!goal) expect(labels).not.toContain("Make a plan");
      }
});

test("an orchestrator named for its repository isn't told of it twice", () => {
  const given = { goal: false, files: 0, repo: "ember" };
  expect(greetingFor("Ember", given)).toBe(
    "Hi, let’s get started on \u0001Ember\u0001. I can review recent changes in the repository.",
  );
});
