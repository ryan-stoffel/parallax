import { expect, test } from "vitest";

import {
  approvalCode,
  asLists,
  commitment,
  emptyBook,
  forgetRequest,
  keptValue,
  lacks,
  Limited,
  listedThoughRemoved,
  merged,
  newRequest,
  REQUEST_LIFETIME_MS,
  setupRun,
  sourcesFor,
  trustedFor,
} from "./access";
import { WrongHost } from "./routes";

const random = (count: number) => new Uint8Array(count).fill(9);

// Computed apart from this code, from remote.rs's formulas, so the phone and plxd show one code.
test("the commitment and code match plxd's", () => {
  const host = new Uint8Array(32).fill(1);
  const client = new Uint8Array(32).fill(2);
  expect(commitment(host)).toBe("ZoQ6KShdUPgkGbfSVYmS8qgYFq541Chmhf9lDsqnzEY");
  expect(approvalCode(host, client, "A".repeat(43), "B".repeat(43))).toBe("647062");
});

test("a kept value is reused for its request, and another request or commitment fails", () => {
  const { book, value } = newRequest(emptyBook(), "r1", "c1", 0, random);
  expect(keptValue(book, "r1", "c1", 1000)).toEqual(value);
  expect(() => keptValue(book, "r2", "c1", 1000)).toThrow(WrongHost);
  expect(() => keptValue(book, "r1", "c2", 1000)).toThrow(WrongHost);
  // Once it lapses, the host may start another.
  expect(keptValue(book, "r2", "c2", REQUEST_LIFETIME_MS)).toBeUndefined();
  expect(keptValue(forgetRequest(book), "r2", "c2", 1000)).toBeUndefined();
});

test("at most 5 new requests and 5 setup runs a host an hour", () => {
  let book = emptyBook();
  for (let i = 0; i < 5; i++) book = forgetRequest(newRequest(book, `r${i}`, "c", i, random).book);
  expect(() => newRequest(book, "r5", "c", 10, random)).toThrow(Limited);
  expect(newRequest(book, "r5", "c", 60 * 60_000 + 5, random).book.requests).toHaveLength(1);

  let runs = emptyBook();
  for (let i = 0; i < 5; i++) runs = setupRun(runs, i);
  expect(() => setupRun(runs, 10)).toThrow(Limited);
  expect(setupRun(runs, 60 * 60_000 + 5).setupRuns).toHaveLength(1);
});

const hostLists = (approvedHosts: string[], allowedHosts: string[] = []) => ({
  approvedClients: [],
  removedClients: [],
  approvedHosts,
  allowedHosts,
});

test("a computer adds to another's lists only if that one's list vouches for it, or it's proved", () => {
  const a = { id: "a", lists: hostLists(["b"]) };
  const b = { id: "b", lists: hostLists(["c"]) };
  const c = { id: "c", lists: hostLists(["a"]) };
  const fake = { id: "fake", lists: hostLists(["a", "b", "c", "fake"]) };
  const known = [a, b, c, fake];

  // Following the lists from `a`: `b`, then `c`. The fake lists them all, and none lists it.
  expect(sourcesFor(a, known, [], [])).toEqual([a, b, c]);
  // The fake's own list decides for the fake, and only for it.
  expect(sourcesFor(fake, known, [], [])).toEqual(known);
  // A computer this phone proved counts for all, and vouches for those it lists.
  const alone = { id: "alone", lists: hostLists([]) };
  expect(sourcesFor(alone, [alone, a, b, fake], ["a"], [])).toEqual([alone, a, b]);
});

test("a marked computer adds to no lists, even if listed or proved, and keeps its own", () => {
  const a = { id: "a", lists: hostLists(["clicked", "b"]) };
  const b = { id: "b", lists: hostLists([], ["clicked"]) };
  const clicked = { id: "clicked", lists: hostLists(["c"]) };
  const c = { id: "c", lists: hostLists([]) };
  // `b` marks it, and `a` lists `b`, so what it lists counts for nothing.
  expect(sourcesFor(a, [a, b, clicked, c], [], [])).toEqual([a, b]);
  // Marked here, and typed later: still marked.
  expect(sourcesFor(c, [c, clicked], ["clicked"], ["clicked"])).toEqual([c]);
  expect(sourcesFor(clicked, [c, clicked], [], ["clicked"])).toContain(clicked);

  // An older client reads only `approvedHosts`, so a marked computer stays out of it.
  const union = merged([a.lists, b.lists], ["a", "clicked"], ["clicked"]);
  expect(union.approvedHosts).toEqual(["a", "b"]);
  expect(union.allowedHosts).toEqual(["clicked"]);
});

test("lists merge with removal winning, and a host lacking any entry gets a merge", () => {
  const a = { approvedClients: ["k1", "k2"], removedClients: [], approvedHosts: ["h1"] };
  const b = { approvedClients: ["k3"], removedClients: ["k2"], approvedHosts: [] };
  const union = merged([a, b], ["h2"]);
  expect(union).toEqual({
    approvedClients: ["k1", "k3"],
    removedClients: ["k2"],
    approvedHosts: ["h1", "h2"],
  });
  expect(lacks(a, union)).toBe(true);
  expect(lacks(union, union)).toBe(false);
});

test("a key read-only anywhere is read-only everywhere, and a host without the mark gets it", () => {
  const lists = { approvedClients: ["k1"], removedClients: [], approvedHosts: [] };
  const marked = { ...lists, readOnlyClients: ["k1"] };
  // A fake computer's malformed marks are no lists at all.
  expect(asLists(marked)).toEqual(marked);
  expect(asLists({ ...lists, readOnlyClients: "k1" })).toBeUndefined();
  // A host that never heard of the mark, or a plxd from before it, can't take it off.
  const union = merged([lists, marked], []);
  expect(union.readOnlyClients).toEqual(["k1"]);
  expect(merged([marked, lists], []).readOnlyClients).toEqual(["k1"]);
  expect(lacks(lists, union)).toBe(true);
  expect(lacks(marked, union)).toBe(false);
  // A removal doesn't touch the mark, and the mark doesn't touch a removal.
  const removed = { ...lists, approvedClients: [], removedClients: ["k1"] };
  expect(merged([marked, removed], [])).toMatchObject({
    readOnlyClients: ["k1"],
    removedClients: ["k1"],
  });
});

test("which read-only keys are browsers' spreads, except to a computer from before 0116", () => {
  const lists = { approvedClients: ["b1"], removedClients: [], approvedHosts: [], readOnlyClients: ["b1"] };
  const knows = { ...lists, browserClients: ["b1"], requireApproval: false };
  expect(asLists(knows)).toEqual(knows);
  expect(asLists({ ...knows, browserClients: "b1" })).toBeUndefined();
  expect(asLists({ ...knows, requireApproval: "no" })).toBeUndefined();
  const union = merged([lists, knows], []);
  expect(union.browserClients).toEqual(["b1"]);
  expect(lacks({ ...lists, requireApproval: false }, union)).toBe(true);
  expect(lacks(knows, union)).toBe(false);
  // An older one never keeps it, so asking for a merge would never end.
  expect(lacks(lists, union)).toBe(false);
});

test("a removed computer stays out of what the phone copies, until it's set up again (0115)", () => {
  const lists = (approvedHosts: string[], hostRemovals?: Record<string, number>) => ({
    approvedClients: [] as string[],
    removedClients: [],
    approvedHosts,
    ...(hostRemovals && { hostRemovals }),
  });
  const a = { id: "a", lists: lists(["b"], { lost: 1 }) };
  // It was off during the removal, or is an older plxd: it still lists the lost one, with no count.
  const b = { id: "b", lists: lists(["a", "lost"]) };
  const lost = { id: "lost", lists: { ...lists(["lost"], { lost: 2 }), approvedClients: ["k"] } };
  const known = [a, b, lost];
  const unionFor = (target: (typeof known)[number], all = known) => {
    const { sources, removals } = trustedFor(target, all, [], []);
    const own = sources.map((s) => s.lists);
    return merged(own, [], [], removals);
  };
  // The lost one says it's back, and no other computer does.
  expect(sourcesFor(a, known, [], [])).toEqual([a, b]);
  expect(unionFor(a)).toMatchObject({ approvedClients: [], approvedHosts: ["a", "b"], hostRemovals: { lost: 1 } });
  // The one that was off hears of it, though its list named the lost one.
  const union = unionFor(b);
  expect(union).toMatchObject({ approvedClients: [], approvedHosts: ["a", "b"], hostRemovals: { lost: 1 } });
  expect(lacks(b.lists, union)).toBe(true);
  // An older plxd can't take the count, so it isn't asked to again and again, but told to forget.
  expect(lacks({ ...b.lists, approvedHosts: ["a", "b", "lost"] }, union, false)).toBe(false);
  expect(listedThoughRemoved(b.lists, union)).toEqual(["lost"]);
  expect(listedThoughRemoved(a.lists, union)).toEqual([]);

  // Set up again there, it's back on both.
  const again = { id: "b", lists: lists(["a", "lost"], { lost: 2 }) };
  expect(unionFor(a, [a, again]).approvedHosts).toEqual(["a", "b", "lost"]);
  // This phone's own older proof of it doesn't make it a source.
  expect(sourcesFor(a, known, ["lost"], [])).not.toContain(lost);
  // Two that removed each other are both out, whichever a third one heard first.
  const cross = { ...lost, lists: { ...lost.lists, hostRemovals: { a: 1 } } };
  expect(unionFor({ id: "b", lists: lists(["a", "lost"]) }, [a, b, cross])).toMatchObject({
    approvedHosts: [],
    hostRemovals: { a: 1, lost: 1 },
  });
  // While it's removed, what it says of a third computer counts only as another removal.
  const third = (count: number) => ({ id: "lost", lists: lists(["a", "lost"], { third: count }) });
  const old = { id: "b", lists: lists(["a", "b", "lost"]) };
  const knows = { id: "a", lists: lists(["a", "b"], { lost: 1, third: 1 }) };
  expect(unionFor(old, [knows, old, third(2)]).hostRemovals).toEqual({ lost: 1, third: 1 });
  expect(unionFor(old, [a, old, third(3)]).hostRemovals).toEqual({ lost: 1, third: 3 });
  // One far past any the user could reach leaves room to set the computer up again.
  for (const count of [0xffffffff, 0xfffffffe]) {
    const high = { id: "a", lists: lists(["a", "b"], { lost: count }) };
    expect(unionFor(old, [high, old]).hostRemovals).toEqual({ lost: count % 2 ? 99 : 100 });
  }
  // Counts that aren't a map are no lists at all.
  expect(asLists({ ...a.lists, hostRemovals: 3 })).toBeUndefined();
});
