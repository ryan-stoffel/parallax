// The files a user adds to an orchestrator (0111): picked or dropped, whole folders included, then
// sent to its host with `host/upload` and kept in its `files/` with `context/addFile`.
import { t } from "i18next";

import type { ConnectionState } from "../preload/bridge";
import { describeError } from "./errors";
import { uploadBytes, uploadFiles, type UploadCaps } from "./uploads";

/** A file to add, and where it goes under `files/`: its name, after its folders in a folder. */
export type StagedFile = { path: string; file: File };

/** The most files one drop or folder adds, so a whole source tree isn't sent by accident. */
export const MAX_FILES = 500;
/** The largest file plxd keeps for an orchestrator (daemon/src/context/memory.rs). */
const MAX_BYTES = 256 * 1024 * 1024;

/** What the host's plxd takes, or undefined where it keeps no files for an orchestrator. */
export function contextCaps(connection?: ConnectionState): UploadCaps | undefined {
  if (connection?.status !== "connected" || !("orchestratorFiles" in connection.capabilities))
    return undefined;
  const caps = uploadBytes(connection);
  return caps && { ...caps, maxBytes: Math.min(caps.maxBytes, MAX_BYTES) };
}

/** plxd refuses a hidden file, such as `.env` or `.git/config`. */
const hidden = (path: string) => path.split("/").some((part) => part.startsWith("."));

/**
 * Whether plxd takes `path` under `files/`, as `validate_relative_path` (daemon/src/context/mod.rs)
 * says: at most 255 bytes, with no `:`, `\`, or character that would break a line.
 */
const nameable = (path: string) =>
  !/[:\\\p{Cc}\u2028\u2029]/u.test(path) && new TextEncoder().encode(`files/${path}`).length <= 255;

/** The files an `<input type="file">` picked, one with `webkitdirectory` included. */
export const pickedFiles = (files: Iterable<File>): StagedFile[] =>
  [...files].map((file) => ({ path: file.webkitRelativePath || file.name, file }));

/**
 * The files dropped, with every file inside a dropped folder. It stops soon after `MAX_FILES`,
 * which `addable` then refuses. A file or folder that can't be read is left out, and `problem` says
 * why. The drop's items are read before it first waits, since the browser empties them once the
 * event ends.
 */
export async function droppedFiles(
  data: DataTransfer,
): Promise<{ files: StagedFile[]; problem?: string }> {
  const entries = [...data.items].flatMap((item) => {
    const entry = item.kind === "file" ? item.webkitGetAsEntry?.() : undefined;
    return entry ? [entry] : [];
  });
  if (entries.length === 0) return { files: pickedFiles(data.files) };
  const found: StagedFile[] = [];
  let problem: string | undefined;
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (found.length > MAX_FILES || (hidden(path) && path.includes("/"))) return;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      found.push({ path, file });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // Each read answers some of the folder's entries, and none once it has answered them all.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      );
      if (batch.length === 0) return;
      for (const child of batch) await tryWalk(child, `${path}/${child.name}`);
    }
  };
  const tryWalk = (entry: FileSystemEntry, path: string) =>
    walk(entry, path).catch((error: unknown) => {
      problem ??= t("A file couldn't be read: {{error}}", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  for (const entry of entries) await tryWalk(entry, entry.name);
  return { files: found, problem };
}

/**
 * The ones of `files` that can be added, and why any can't. Hidden files inside a folder are left
 * out without a word, as `.DS_Store` should be.
 */
export function addable(
  files: StagedFile[],
  caps: UploadCaps,
): { files: StagedFile[]; problem?: string } {
  const seen = files.filter((f) => !hidden(f.path));
  if (seen.length > MAX_FILES)
    return {
      files: [],
      problem: t("That’s more than {{count}} files. Add a smaller folder.", { count: MAX_FILES }),
    };
  const big = seen.find((f) => f.file.size > caps.maxBytes);
  const misnamed = seen.find((f) => !nameable(f.path));
  const alone = files.find((f) => hidden(f.path) && !f.path.includes("/"));
  return {
    files: seen.filter((f) => f.file.size <= caps.maxBytes && nameable(f.path)),
    problem: big
      ? t("{{file}} is larger than this host takes.", { file: big.file.name })
      : misnamed
        ? t("Rename {{file}} to add it. Its path is too long, or has a “:” or “\\”.", {
            file: misnamed.file.name,
          })
        : alone
          ? t("{{file}} is hidden, so agents can’t be given it.", { file: alone.file.name })
          : files.length > 0 && seen.length === 0
            ? t("There are no files in that folder.")
            : undefined,
  };
}

/** `files` with `more` added, each taking the place of one already at its path. */
export function withFiles(files: StagedFile[], more: StagedFile[]): StagedFile[] {
  const next = new Map([...files, ...more].map((f) => [f.path, f]));
  return [...next.values()];
}

/**
 * `more` split into the files `files` has nothing at the path of, and those that would replace a
 * different one there, which is the user's to decide. One it already has is in neither.
 */
export function sorted(
  files: StagedFile[],
  more: StagedFile[],
): { fresh: StagedFile[]; clashing: StagedFile[] } {
  const at = new Map(files.map((f) => [f.path, f.file]));
  const same = (a: File, b: File) => a.size === b.size && a.lastModified === b.lastModified;
  return {
    fresh: more.filter((f) => !at.has(f.path)),
    clashing: more.filter((f) => {
      const had = at.get(f.path);
      return had && !same(had, f.file);
    }),
  };
}

/** Rows to list files as: one for each file, or for each folder added, with its files. */
export type StagedRow = { name: string; folder: boolean; files: StagedFile[]; bytes: number };

export function stagedRows(files: StagedFile[]): StagedRow[] {
  const rows = new Map<string, StagedRow>();
  for (const f of files) {
    const name = f.path.split("/", 1)[0]!;
    const folder = f.path.includes("/");
    const key = `${folder}/${name}`;
    const row = rows.get(key) ?? { name, folder, files: [], bytes: 0 };
    row.files.push(f);
    row.bytes += f.file.size;
    rows.set(key, row);
  }
  return [...rows.values()];
}

/** Sends `f` to `hostId` and keeps it for `orchestrator`. Resolves to why not, or undefined. */
export async function addContextFile(
  hostId: string,
  orchestrator: string,
  f: StagedFile,
  caps: UploadCaps,
  onProgress?: (share: number) => void,
): Promise<string | undefined> {
  let paths: string[] | string;
  try {
    paths = await uploadFiles(hostId, [f.file], caps.chunkBytes, (_, share) => onProgress?.(share));
  } catch (error) {
    // The browser won't read a file that was edited, moved, or deleted since it was picked.
    // One in a folder goes back in its place only with its folder.
    if (error instanceof DOMException)
      return t("Changed on disk. Add {{file}} again.", { file: f.path.split("/", 1)[0] });
    return error instanceof Error ? error.message : String(error);
  }
  if (typeof paths === "string") return paths;
  const answer = await window.parallax.request(hostId, "context/addFile", {
    project: orchestrator,
    upload: paths[0]!,
    path: f.path,
  });
  return "error" in answer ? describeError(answer.error) : undefined;
}
