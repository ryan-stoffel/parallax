import { expect, test } from "vitest";

import type { Catalog } from "../../desktop/src/renderer/modelMentions";
import { draftLink, linked, mentionsIn, outgoing, relinked, sentLink, tokenMention, type Mention, type Names, type Takes } from "./mentions";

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
const names: Names = {
  computer: () => "Mac mini",
  title: takes.title,
  kind: (instance) => (instance === "codex" ? "codex" : ""),
  known: (token) => ["/babysit-pr", "@src/__init__.py"].includes(token),
};

test("a draft's chips go as the desktop sends them, each named once beside the text", () => {
  const draft = `Ask ${draftLink(astra)} on ${draftLink(mini)} about ${draftLink(thread)}, ${draftLink(remote)} and ${draftLink(astra)} `;
  expect(outgoing(draft, takes)).toEqual({
    text: `Ask @"GPT 6.3 Astra" on @"Mac mini" about @"${thread.name}", @"Say "hi"" and @"GPT 6.3 Astra"`,
    ...refs,
  });
});

test("a link survives the message box writing its label without escapes", () => {
  const written = draftLink(thread).replace(/\\/g, "");
  expect(mentionsIn(`See ${written} `)).toEqual([thread]);
  expect(relinked(written)).toBe(draftLink(thread));
});

test("a chip's room for its icon isn't sent, though the message box writes it outside the link", () => {
  const written = `Ask ${draftLink(mini).replace(/^\[(\u00a0+)(.*?)(\u00a0+)\](.*)$/, "$1[$2]$4$3")} now`;
  expect(written).toMatch(/^Ask \u00a0{6}\[Mac/);
  expect(outgoing(written, takes).text).toBe('Ask @"Mac mini" now');
  expect(relinked(written)).toBe(`Ask ${draftLink(mini)} now`);
});

test("a long name is cut in its chip, not in what's sent", () => {
  const long: Mention = { ...thread, name: `See https://a.co/b ${"and more ".repeat(20)}`.trim() };
  expect(sentLink(long)).toMatch(/^\[See a\.co\/b (and more ){2}and…\]/);
  expect(outgoing(draftLink(long), { ...takes, title: () => long.name }).text).toBe(`@"${long.name}"`);
});

test("what the computer can't take stays as text alone", () => {
  const none: Takes = { title: () => undefined, maxThreads: 0, lists: () => false, catalog: undefined };
  const draft = [thread, mini, remote, astra].map(draftLink).join(" ");
  expect(outgoing(draft, none)).toEqual({
    text: `@"${thread.name}" @"Mac mini" @"Say "hi"" @"GPT 6.3 Astra"`,
  });
});

test("a sent message's names become chips again, and send the same after an edit", () => {
  const text = `Ask @"GPT 6.3 Astra" on @"Mac mini" about @"${thread.name}" and @"Say "hi"", not @"nobody"`;
  const chips = linked(text, refs, names);
  expect(mentionsIn(chips).map((m) => m.name)).toEqual(["GPT 6.3 Astra", "Mac mini", thread.name, "Say \"hi\""]);
  expect(outgoing(chips, takes)).toEqual({ text, ...refs });
});

test("a thread renamed since keeps its chip, and one no name is left for leads the text", () => {
  const titles: Record<string, string> = { t1: "New name", t2: "Other" };
  const chips = linked('See @"Old name"', { threads: ["t1", "t2"] }, { ...names, title: (id) => titles[id] });
  expect(mentionsIn(chips).map((m) => m.name)).toEqual(["Other", "New name"]);
});

test("a chip in the message box has room for its icon and stays on one line", () => {
  const label = draftLink(mini).slice(1, draftLink(mini).indexOf("]"));
  expect(label).toMatch(/^\u00a0{6}Mac\u00a0mini\u00a0$/);
});

test("each chip's URL says which icon it has", () => {
  const icon = (m: Mention) => /plx-mention:(\w+):/.exec(sentLink(m))?.[1];
  expect([thread, remote, mini, astra, { ...astra, kind: "acp" }, tokenMention("/x"), tokenMention("@a/b.ts")].map(icon))
    .toEqual(["thread", "thread", "mini", "codex", "agent", "skill", "file"]);
});

test("a skill and a file go as their text, and come back as chips when the thread knows them", () => {
  const skill = tokenMention("/babysit-pr");
  const file = tokenMention("@src/__init__.py");
  expect([skill.name, file.name]).toEqual(["babysit-pr", "__init__.py"]);
  const draft = `${draftLink(skill)} then ${draftLink(file)}`;
  const text = "/babysit-pr then @src/__init__.py";
  expect(outgoing(draft, takes)).toEqual({ text });
  expect(mentionsIn(linked(text, {}, names))).toEqual([skill, file]);
  expect(outgoing(linked(text, {}, names), takes)).toEqual({ text });
  for (const plain of [
    "/other and @src/other.py",
    "`/babysit-pr`",
    "```\n/babysit-pr\n```",
    "~~~\n@src/__init__.py\n~~~",
    "[Open @src/__init__.py now](https://example.com)",
    "[Open \\] @src/__init__.py now](https://example.com)",
  ])
    expect(linked(plain, {}, names)).toBe(plain);
});
