// A build's manifest (0108): every file's SHA-256, as `sha256sum` writes it, which the site
// serves at /manifest.sha256, the release attaches, and `plx web verify` checks the live site with.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const MANIFEST = "manifest.sha256";

/** Workers static assets' limits: 25 MiB a file, and 20,000 files on the Free plan. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES = 20_000;

/** Every file under `dir` but the manifest, as sorted `/`-separated paths. @param {string} dir */
export function listFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter((path) => path !== MANIFEST)
    .sort();
}

/** Why `dir` can't be uploaded as a Worker's static assets, if anything. @param {string} dir */
export function limitProblems(dir) {
  const files = listFiles(dir);
  const problems = files
    .filter((path) => statSync(join(dir, path)).size > MAX_FILE_BYTES)
    .map((path) => `${path} is over 25 MiB`);
  if (files.length > MAX_FILES) problems.push(`${files.length} files is over ${MAX_FILES}`);
  return problems;
}

/** The manifest of `dir`: one `<sha256>  <path>` line per file. @param {string} dir */
export function manifestOf(dir) {
  return listFiles(dir)
    .map((path) => `${createHash("sha256").update(readFileSync(join(dir, path))).digest("hex")}  ${path}\n`)
    .join("");
}
