import { expect, test } from "vitest";

import { guestRows, piecesOf } from "./guestText";

test("a guest's long message is whole in its pieces, each short enough to draw", () => {
  const lines = Array.from({ length: 5000 }, (_, i) => (i % 7 ? `line ${i}` : "")).join("\n");
  const words = "سلام दुनिया hello 👩🏽‍💻 ".repeat(1500);
  const unbroken = "字".repeat(20_000);
  for (const text of ["Thanks!", "a\n\nb\n", lines, words, unbroken, `${lines}\n${words}${unbroken}`]) {
    const pieces = piecesOf(text);
    // A line break between two pieces is the one their edge shows.
    expect(pieces.join("").replaceAll("\n", "")).toBe(text.replaceAll("\n", ""));
    for (const piece of pieces) {
      expect(piece.split("\n").length).toBeLessThanOrEqual(20);
      expect([...piece].length).toBeLessThanOrEqual(820);
    }
  }
  expect(piecesOf(lines).join("\n")).toBe(lines);
  expect(piecesOf("Thanks!")).toEqual(["Thanks!"]);
});

test("each message starts and ends with its own rows, also one that is only files", () => {
  const at = "2026-12-31T01:00:00Z";
  const rows = guestRows([
    { id: "a", text: "line\n".repeat(50), at },
    { id: "b", text: "", at, files: [{ name: "a.txt", size: 1 }] },
  ]);
  expect(rows.map(({ key, first, last }) => [key, first, last])).toEqual([
    ["a/0", true, false],
    ["a/1", false, false],
    ["a/2", false, true],
    ["b/0", true, true],
  ]);
});
