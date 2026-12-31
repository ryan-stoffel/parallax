import { expect, test } from "vitest";

import type { Catalog } from "../../desktop/src/renderer/modelMentions";
import { linked, linkOf, mentionsIn, outgoing, relinked, type Mention, type Takes } from "./mentions";

const thread: Mention = { at: "thread", runId: "t1", name: "Fix [login] (again) @home *now*" };
const mini: Mention = { at: "computer", computer: "c1", name: "Mac mini" };
const remote: Mention = { at: "remote", computer: "c1", runId: "r1", name: "Say \"hi\"" };
const astra: Mention = { at: "model", backend: "codex", model: "astra", name: "GPT 6.3 Astra", kind: "codex" };

const catalog = {
  hostId: "h",
  instances: [{ id: "codex", name: "Codex", kind: "codex", enabled: true }],
  models: [{ id: "astra", name: "GPT 6.3 Astra", provider: "codex", contexts: [] }],
  known: [{ id: "astra", name: "GPT 6.3 Astra", provider: "codex", contexts: [] }],
} as unknown as Catalog;
const takes: Takes = {
  title: (id) => ({ t1: thread.name })[id],
  maxThreads: 8,
  lists: (id) => id === "c1",
  catalog,
};
const refs = {
  threads: ["t1"],
  computers: ["c1"],
  remoteThreads: [{ computer: "c1", runId: "r1", title: "Say \"hi\"" }],
  models: [{ backend: "codex", model: "astra", name: "GPT 6.3 Astra" }],
};

test("a draft's chips go as the desktop sends them, each named once beside the text", () => {
  const draft = `Ask ${linkOf(astra)} on ${linkOf(mini)} about ${linkOf(thread)}, ${linkOf(remote)} and ${linkOf(astra)} `;
  expect(outgoing(draft, takes)).toEqual({
    text: `Ask @"GPT 6.3 Astra" on @"Mac mini" about @"${thread.name}", @"Say "hi"" and @"GPT 6.3 Astra"`,
    ...refs,
  });
});

test("a link survives the message box writing its label without escapes", () => {
  const written = linkOf(thread).replace(/\\/g, "");
  expect(mentionsIn(`See ${written} `)).toEqual([thread]);
  expect(relinked(written)).toBe(linkOf(thread));
});

test("a long name is cut in its chip, not in what's sent", () => {
  const long: Mention = { ...thread, name: `See https://a.co/b ${"and more ".repeat(20)}`.trim() };
  const link = linkOf(long);
  expect(link).toMatch(/^\[See a\.co\/b (and more ){3}an…\]/);
  expect(outgoing(link, { ...takes, title: () => long.name }).text).toBe(`@"${long.name}"`);
});

test("what the computer can't take stays as text alone", () => {
  const none: Takes = { title: () => undefined, maxThreads: 0, lists: () => false, catalog: undefined };
  const draft = [thread, mini, remote, astra].map(linkOf).join(" ");
  expect(outgoing(draft, none)).toEqual({
    text: `@"${thread.name}" @"Mac mini" @"Say "hi"" @"GPT 6.3 Astra"`,
  });
});

test("a sent message's names become chips again, and send the same after an edit", () => {
  const text = `Ask @"GPT 6.3 Astra" on @"Mac mini" about @"${thread.name}" and @"Say "hi"", not @"nobody"`;
  const chips = linked(text, refs, () => "Mac mini", takes.title);
  expect(mentionsIn(chips).map((m) => m.name)).toEqual(["GPT 6.3 Astra", "Mac mini", thread.name, "Say \"hi\""]);
  expect(outgoing(chips, takes)).toEqual({ text, ...refs });
});

test("a thread renamed since keeps its chip, and one no name is left for leads the text", () => {
  const titles: Record<string, string> = { t1: "New name", t2: "Other" };
  const chips = linked('See @"Old name"', { threads: ["t1", "t2"] }, () => undefined, (id) => titles[id]);
  expect(mentionsIn(chips).map((m) => m.name)).toEqual(["Other", "New name"]);
});
