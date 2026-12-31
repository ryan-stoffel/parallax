import { expect, test } from "vitest";

import { piecesOf } from "./guestText";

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
