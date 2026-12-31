import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";

// The desktop's connection log, `connection.log` in the user data folder's `logs`
// (`~/.parallax/desktop/logs/` unless `--user-data-dir` moves it), whose lines
// `protocol/connectionLog.ts` documents, and beside it `attempts.log`, with each try that failed
// (PLX-1996). Past 1 MiB a file moves to `.1`, and the older one to `.2`. Logging never gets in a
// connection's way, so a failed write is dropped.

const MAX_BYTES = 1024 * 1024;
const KEPT = 2;

let folder: string | undefined;

/** Starts writing to `dir`. Until this runs, as in tests, lines go nowhere. */
export function startConnectionLog(dir: string): void {
  mkdirSync(dir, { recursive: true });
  folder = dir;
}

/** Appends a line to `connection.log`. */
export const writeConnectionLine = (line: string) => write("connection.log", line);

/** Appends a failed try's line to `attempts.log`. */
export const writeAttemptLine = (line: string) => write("attempts.log", line);

/** Appends `line` to the file called `name`, first rotating a full one. */
function write(name: string, line: string): void {
  if (!folder) return;
  const file = path.join(folder, name);
  try {
    if (size(file) >= MAX_BYTES) rotate(file);
    appendFileSync(file, `${line}\n`, { mode: 0o600 });
  } catch {
    // See above.
  }
}

const size = (at: string) => statSync(at, { throwIfNoEntry: false })?.size ?? 0;

function rotate(at: string): void {
  rmSync(`${at}.${KEPT}`, { force: true });
  for (let n = KEPT - 1; n >= 1; n--) {
    if (size(`${at}.${n}`) > 0) renameSync(`${at}.${n}`, `${at}.${n + 1}`);
  }
  renameSync(at, `${at}.1`);
}
