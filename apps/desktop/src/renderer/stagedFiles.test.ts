// @vitest-environment happy-dom
import { expect, test } from "vite-plus/test";

import { addable, droppedFiles, MAX_FILES, sorted, stagedRows, withFiles } from "./stagedFiles";

const caps = { maxBytes: 10 };
const file = (path: string, size = 1) => ({
  path,
  file: new File(["x".repeat(size)], path.split("/").at(-1)!),
});
const paths = (files: { path: string }[]) => files.map((f) => f.path);

test("addable leaves out a folder's hidden files, and says why a file or a folder can't be added", () => {
  expect(addable([file("a/.DS_Store"), file("a/.git/config"), file("a/spec.md")], caps)).toEqual({
    files: [expect.objectContaining({ path: "a/spec.md" })],
    problem: undefined,
  });
  const big = addable([file("ok.md"), file("video.mov", 11)], caps);
  expect(paths(big.files)).toEqual(["ok.md"]);
  expect(big.problem).toBe("video.mov is larger than this host takes.");
  expect(addable([file(".env")], caps)).toEqual({
    files: [],
    problem: ".env is hidden, so agents can’t be given it.",
  });
  expect(addable([file("a/.DS_Store")], caps).problem).toBe("There are no files in that folder.");
  // What plxd refuses: `files/` and the path are at most 255 bytes.
  const long = "é".repeat(124);
  const named = addable([file(`${long}x`), file(`${long}xy`), file("9:30.md"), file("a\\b")], caps);
  expect(paths(named.files)).toEqual([`${long}x`]);
  expect(named.problem).toBe(
    `Rename ${long}xy to add it. Its path is too long, or has a “:” or “\\”.`,
  );
  const many = Array.from({ length: MAX_FILES + 1 }, (_, i) => file(`a/${i}`));
  expect(addable(many, caps)).toEqual({
    files: [],
    problem: "That’s more than 500 files. Add a smaller folder.",
  });
  // A small repository isn't refused for what's in its `.git`.
  const git = Array.from({ length: MAX_FILES }, (_, i) => file(`a/.git/objects/${i}`));
  expect(paths(addable([...git, file("a/spec.md")], caps).files)).toEqual(["a/spec.md"]);
});

test("adding a file again replaces it, and a folder's files share a row", () => {
  const files = withFiles(
    [file("notes.md", 1), file("a/b.md", 2)],
    [file("notes.md", 5), file("a/c/d.md", 3)],
  );
  expect(stagedRows(files).map((r) => [r.name, r.folder, r.files.length, r.bytes])).toEqual([
    ["notes.md", false, 1, 5],
    ["a", true, 2, 5],
  ]);
});

test("a file that would replace a different one is asked about, and the same one again is ignored", () => {
  const had = [file("notes.md", 1), file("a/b.md", 2)];
  const again = { path: "notes.md", file: had[0]!.file };
  const { fresh, clashing } = sorted(had, [again, file("a/b.md", 4), file("new.md")]);
  expect(paths(fresh)).toEqual(["new.md"]);
  expect(paths(clashing)).toEqual(["a/b.md"]);
});

test("a dropped folder gives every file in it, however many reads that takes, but no hidden folder's", async () => {
  type Tree = { [name: string]: Tree | string };
  const entry = (name: string, tree: Tree | string): FileSystemEntry =>
    typeof tree === "string"
      ? ({
          name,
          isFile: true,
          file: (done: (f: File) => void) => done(new File([tree], name)),
        } as unknown as FileSystemEntry)
      : ({
          name,
          isFile: false,
          createReader: () => {
            const left = Object.entries(tree).map(([n, t]) => entry(n, t));
            // One at a time, as Chromium answers a large folder in parts.
            return {
              readEntries: (done: (e: FileSystemEntry[]) => void) => done(left.splice(0, 1)),
            };
          },
        } as unknown as FileSystemEntry);
  const dropped = [
    entry("design", {
      "spec.md": "x",
      icons: { "a.svg": "x", "b.svg": "x" },
      ".git": { config: "x" },
    }),
    entry("notes.md", "x"),
  ];
  const data = {
    items: dropped.map((e) => ({ kind: "file", webkitGetAsEntry: () => e })),
    files: [],
  } as unknown as DataTransfer;
  const { files, problem } = await droppedFiles(data);
  expect(paths(files)).toEqual([
    "design/spec.md",
    "design/icons/a.svg",
    "design/icons/b.svg",
    "notes.md",
  ]);
  expect(problem).toBeUndefined();
});

test("a dropped file that can't be read is left out and said, and the rest are added", async () => {
  const entry = (name: string, readable: boolean) => ({
    name,
    isFile: true,
    file: (done: (f: File) => void, fail: (e: Error) => void) =>
      readable ? done(new File(["x"], name)) : fail(new Error("Permission denied")),
  });
  const data = {
    items: [entry("locked.md", false), entry("notes.md", true)].map((e) => ({
      kind: "file",
      webkitGetAsEntry: () => e,
    })),
    files: [],
  } as unknown as DataTransfer;
  const { files, problem } = await droppedFiles(data);
  expect(paths(files)).toEqual(["notes.md"]);
  expect(problem).toBe("A file couldn't be read: Permission denied");
});
