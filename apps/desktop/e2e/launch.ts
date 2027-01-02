import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

import { expect, _electron, type ElectronApplication, type Page } from "@playwright/test";

// The built app against a real plxd whose workers are the fake backend playing a script from
// this folder (PLX-16). PLXD_PATH defaults to the repo's debug build, which must have the fake
// backend: `cargo build -p plxd --features fake-backend`, then `pnpm build` and `pnpm e2e`.
// Never point it at an installed plxd: without the feature, serve refuses to start.

const desktop = path.join(import.meta.dirname, "..");
export const plxd = process.env["PLXD_PATH"] ?? path.join(desktop, "../../target/debug/plxd");

/** A launched app, and the folder its plxd keeps its data and log in. */
export interface Launched {
  app: ElectronApplication;
  page: Page;
  dataDir: string;
}

/**
 * A port nothing listens on, for a plxd's remote listener (`PLXD_REMOTE_PORT`) or a test's own
 * server. That one listens seconds later, so the port is below those a system gives to outgoing
 * connections, which start at 32768 on Linux and at 49152 on macOS and Windows.
 */
export async function freePort(): Promise<number> {
  for (let tries = 1; ; tries++) {
    const port = randomInt(20_000, 32_768);
    const server = createServer().listen(port, "0.0.0.0");
    try {
      await once(server, "listening");
    } catch (error) {
      if (tries === 20) throw error;
      continue;
    }
    server.close();
    await once(server, "close");
    return port;
  }
}

/**
 * Launches the app with a plxd of its own, whose workers play `script`, a fake backend script in
 * this folder or at an absolute path. `bin`, when given, goes first on PATH. `recordVideo`, when
 * given, records the window as Playwright's option of that name does. `dataDir`, when given, is
 * an earlier launch's, for plxd to start from its data again. plxd stops when the app exits
 * (PLX-990), unless `outliveApp`, for a test that reopens the app on a plxd still running: then it
 * stops when this test process exits, or at `close`. `settings`, when given, is the app's
 * settings.json to start from, such as hosts it already has. `program`, when given, is the plxd to
 * run instead of `plxd`, such as a copy that can update itself.
 */
export async function launch(
  script: string,
  bin?: string,
  recordVideo?: { dir: string; size?: { width: number; height: number } },
  dataDir = mkdtempSync(path.join(tmpdir(), "parallax-e2e-")),
  outliveApp = false,
  settings?: object,
  program = plxd,
): Promise<Launched> {
  if (!existsSync(program)) throw new Error(`no plxd at ${program}; see the top of launch.ts`);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PLXD_PATH: program,
    PLXD_DATA_DIR: dataDir,
    PLXD_FAKE_BACKEND: path.resolve(import.meta.dirname, script),
    PLX_SKIP_ONBOARDING: "1",
  };
  if (bin) {
    // Windows spells it Path, and a second PATH key would leave which one wins to chance.
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
    env[pathKey] = `${bin}${path.delimiter}${env[pathKey] ?? ""}`;
  }
  // As in scripts/ci/launch-app: these would run Electron as Node, or load the dev server.
  delete env["ELECTRON_RUN_AS_NODE"];
  delete env["PLX_DEV_SERVER_URL"];
  delete env["PLXD_EXIT_WITH"];
  if (outliveApp) env["PLXD_EXIT_WITH"] = String(process.pid);
  // Unset variables are undefined in `process.env`, and launch skips them.
  // Its own userData too, so a local run never shares the developer's app profile or hosts.
  const userDataDir = mkdtempSync(path.join(tmpdir(), "parallax-e2e-app-"));
  if (settings)
    writeFileSync(
      path.join(userDataDir, "settings.json"),
      JSON.stringify({ hosts: [], ...settings }),
    );
  const app = await _electron.launch({
    args: [desktop, `--user-data-dir=${userDataDir}`],
    env: env as Record<string, string>,
    ...(recordVideo && { recordVideo }),
  });
  try {
    return { app, page: await app.firstWindow(), dataDir };
  } catch (error) {
    // The caller never gets this app, so no hook could close it.
    kill(app);
    throw error;
  }
}

/**
 * The pid of each `serve` that `plxd attach` started, oldest first. They come from the log, since
 * Windows won't read plxd.lock while serve holds it locked.
 */
export function servePids(dataDir: string): number[] {
  const log = path.join(dataDir, "logs/plxd.log");
  const text = existsSync(log) ? readFileSync(log, "utf8") : "";
  return [...text.matchAll(/listening.* pid=(\d+)/g)].map((m) => Number.parseInt(m[1]!, 10));
}

/**
 * Closes the notices on screen, as a person would. One left alone stays 8 s over the window's top
 * right, and a click on what's under it waits for it to go (PLX-1882). Errors, the only ones with
 * the role `alert`, stay up: one in the way has to block the next click and fail the test
 * (PLX-1890).
 */
export async function closeNotices(page: Page) {
  const notices = page.getByRole("region", { name: "Notifications", exact: true });
  const close = notices.getByRole("status").getByRole("button", { name: "Close" });
  // One can go by itself between looking and clicking.
  await expect(async () => {
    while (await close.count()) await close.first().click({ timeout: 1000 });
  }).toPass();
}

/**
 * Opens a thread from its sidebar row, found by its text. A working thread's row waits in the
 * Working drawer, folded until opened (0075), and it can finish between looking and clicking,
 * moving its row, so the pair is retried. The click lands at the row's left edge, since a short
 * row's hover actions cover its middle.
 */
export async function openThread(page: Page, text: RegExp) {
  const row = page.locator("#sidebar li[data-kind='thread'] > button").filter({ hasText: text });
  const working = page.locator("#sidebar details").filter({ hasText: /^Working/ });
  await expect(async () => {
    // Right after a reload neither is there yet. Clicking the row then waits 2 s for nothing if it's
    // in the drawer, whose rows only render once it's open (PLX-1882).
    await row.or(working).first().waitFor({ timeout: 2000 });
    if ((await working.count()) && (await working.getAttribute("open")) === null)
      await working.locator("summary").click();
    await row.first().click({ position: { x: 8, y: 8 }, timeout: 2000 });
  }).toPass();
}

/**
 * After a test that failed: plxd's log and the window's text. A stuck window's error is printed in
 * place of its text, since throwing it would skip the `close` that comes next.
 */
export async function printFailure({ page, dataDir }: Launched) {
  const log = path.join(dataDir, "logs/plxd.log");
  if (existsSync(log)) console.log(`--- ${log}\n${readFileSync(log, "utf8")}`);
  console.log(`--- the window's text\n${await page.locator("body").innerText().catch(String)}`);
}

/** Quits the app, and stops the `serve` that `plxd attach` started. */
export async function close(launched: Launched | undefined, patience?: number) {
  if (!launched) return;
  try {
    await quit(launched.app, patience);
  } finally {
    await stopServe(launched.dataDir);
  }
}

/**
 * Quits the app. Playwright sets no limit on how long that takes, so an app still there after
 * `patience` ms is killed, and the test fails (PLX-1510). A quit takes 0.3 s on Linux and Windows
 * and up to 2.8 s on macOS, and 20 s still fits in the hook's 60 s after printFailure has waited
 * 30 s for the same stuck app. A test that quits its app itself calls this too, not `app.close()`:
 * a second `app.close()` returns at once while the first still waits, so the hook couldn't tell
 * that the app is stuck (PLX-1890).
 */
export async function quit(app: ElectronApplication, patience = 20_000) {
  if (await Promise.race([app.close().then(() => true), sleep(patience, false)])) return;
  kill(app);
  throw new Error(`the app didn't quit in ${patience / 1000} s, so it was killed`);
}

/**
 * Kills `app` and every process it started. Playwright does the same, but only when its worker
 * exits, up to a minute after the test failed.
 */
function kill(app: ElectronApplication) {
  try {
    const pid = app.process().pid!;
    // On Windows this is the shell Playwright starts Electron in. Elsewhere it leads its own group.
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"]);
    else process.kill(-pid, "SIGKILL");
  } catch {
    // It has already exited.
  }
}

/** Stops the `serve` that `plxd attach` started for `dataDir`, and waits until it exits. */
export async function stopServe(dataDir: string) {
  const pid = servePids(dataDir).at(-1) ?? 0;
  // Never pid 0 or below, which process.kill reads as a whole process group.
  if (Number.isSafeInteger(pid) && pid > 1) {
    // A dev or test serve stops by itself once its app has exited (PLX-990), so it may be gone.
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
    // Seeding or reopening this data directory must wait until SQLite has closed on Windows.
    await expect.poll(() => alive(pid)).toBe(false);
    // Windows reports the process gone before it has unmapped plxd.sqlite3-shm, and opening the
    // database in that window fails with SQLITE_IOERR_TRUNCATE (PLX-683). Wait until a read works.
    const file = path.join(dataDir, "plxd.sqlite3");
    await expect.poll(() => !existsSync(file) || readable(file)).toBe(true);
  }
}

/** Whether process `pid` is still running, or is a zombie not yet reaped. */
export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/** Whether `file`'s database opens and reads, through its WAL. */
function readable(file: string) {
  try {
    const db = new DatabaseSync(file);
    try {
      db.prepare("SELECT COUNT(*) FROM sqlite_master").get();
    } finally {
      db.close();
    }
    return true;
  } catch {
    return false;
  }
}
