import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import { uuidv7 } from "../src/renderer/uuidv7";
import { close, launch, printFailure, type Launched } from "./launch";

// Move to another computer (PLX-1538) on a real connection: two apps, each with its own
// fake-backend plxd, the laptop paired with the mini through `plxd dial` as in read-only.spec.ts.
// The laptop moves its thread to the mini from the sidebar, and its follow-up runs there.

/** A port nothing listens on now, for the mini's remote listener. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** A folder holding a `tailscale` that always fails. */
function fakeTailscale(): string {
  const bin = mkdtempSync(path.join(tmpdir(), "parallax-e2e-tailscale-"));
  const name = path.join(bin, process.platform === "win32" ? "tailscale.cmd" : "tailscale");
  writeFileSync(name, process.platform === "win32" ? "@exit /b 1\r\n" : "#!/bin/sh\nexit 1\n");
  chmodSync(name, 0o755);
  return bin;
}

const connected = (page: Page, id: string) =>
  expect
    .poll(() =>
      page.evaluate(`window.parallax.connectionState(${JSON.stringify(id)}).then((s) => s.status)`),
    )
    .toBe("connected");

/** Makes the fake backend `page`'s host's default account. */
const fakeDefault = (page: Page) =>
  page.evaluate(`window.parallax.request("local", "accounts/defaults/set", {
    role: "worker", account: { kind: "subscription", backend: "fake" }
  })`);

let mini: Launched | undefined;
let laptop: Launched | undefined;
test.afterEach(async () => {
  if (test.info().status !== test.info().expectedStatus)
    for (const each of [mini, laptop]) if (each) await printFailure(each);
  await close(laptop);
  await close(mini);
});

/** Waits for the page's animations to end, as a dialog fades in, and takes a screenshot. */
async function shot(page: Page, name: string) {
  await page.evaluate(
    "Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {})))",
  );
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

/**
 * Launches an app as a new computer has it: with an empty home folder, where it clones what it
 * lacks, and so with no Git identity.
 */
async function computer(script: string, bin: string): Promise<Launched> {
  const homeKey = process.platform === "win32" ? "USERPROFILE" : "HOME";
  const { [homeKey]: home, XDG_CONFIG_HOME: config } = process.env;
  process.env[homeKey] = mkdtempSync(path.join(tmpdir(), "parallax-e2e-home-"));
  delete process.env["XDG_CONFIG_HOME"];
  try {
    return await launch(script, bin);
  } finally {
    process.env[homeKey] = home;
    if (config !== undefined) process.env["XDG_CONFIG_HOME"] = config;
  }
}

/** Launches both apps and pairs them. Resolves to the laptop's window and its id for the mini. */
async function pairUp(): Promise<{ page: Page; miniId: string }> {
  const bin = fakeTailscale();
  const port = await freePort();
  process.env["PLXD_REMOTE_PORT"] = String(port);
  mini = await computer("move-there.json", bin);
  delete process.env["PLXD_REMOTE_PORT"];
  await connected(mini.page, "local");
  expect(
    await mini.page.evaluate(`window.parallax.request("local", "host/settings/set", {
      remote: true, deviceName: "Mac mini"
    })`),
  ).not.toHaveProperty("error");
  await expect
    .poll(() =>
      mini!.page.evaluate(
        `window.parallax.request("local", "remote/sessions", {}).then((a) => a.result)`,
      ),
    )
    .toMatchObject({ listening: true });
  const code = await mini.page.evaluate<string>(
    `window.parallax.request("local", "remote/pair", {}).then((a) => a.result.code)`,
  );

  laptop = await computer("web.json", bin);
  const page = laptop.page;
  await connected(page, "local");
  expect(await fakeDefault(page)).not.toHaveProperty("error");
  const target = JSON.stringify({ address: `127.0.0.1:${port}` });
  expect(
    await page.evaluate(`window.parallax.pairLan(${target}, ${JSON.stringify(code)})`),
  ).toBeUndefined();
  const miniId = await page.evaluate<string>(
    `window.parallax.hosts().then((hosts) => hosts.find((h) => h.routes).id)`,
  );
  await connected(page, miniId);
  return { page, miniId };
}

/** Opens Move to another computer from the sidebar row of the thread titled `title`. */
async function openMove(page: Page, title: RegExp) {
  const row = page.locator("#sidebar li[data-kind='thread']").filter({ hasText: title });
  const move = page.getByRole("menuitem", { name: "Move to another computer…" });
  await expect(async () => {
    await row.first().hover();
    await row.first().getByRole("button", { name: "Thread actions" }).click();
    await expect(move).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await move.click();
  const dialog = page.getByRole("dialog", { name: "Move to another computer" });
  await expect(dialog.getByRole("button", { name: "Move here" })).toBeEnabled();
  return dialog;
}

test("a thread moves to another computer and its follow-up runs there", async () => {
  const { page, miniId } = await pairUp();

  // A thread on the laptop, its turn done.
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.getByRole("textbox", { name: "Message" }).fill("Add a README");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("The fake agent is on it.")).toBeVisible();

  // Move to another computer, from its sidebar row.
  const dialog = await openMove(page, /Add a README/);
  await shot(page, "pick");
  await dialog.getByRole("button", { name: "Move here" }).click();
  const done = page.getByRole("dialog", { name: /^Moved to / });
  await expect(done).toBeVisible();
  await shot(page, "moved");
  await done.getByRole("button", { name: "Open thread" }).click();

  // It's the mini's now, with the conversation, and archived here.
  const there = await page.evaluate<{ threads: { archived?: boolean }[] }>(
    `window.parallax.request(${JSON.stringify(miniId)}, "thread/list", {}).then((a) => a.result)`,
  );
  expect(there.threads).toHaveLength(1);
  const here = await page.evaluate<{ threads: { archived?: boolean }[] }>(
    `window.parallax.request("local", "thread/list", {}).then((a) => a.result)`,
  );
  expect(here.threads.map((t) => t.archived)).toEqual([true]);
  const transcript = page.getByRole("log", { name: "Transcript" });
  await expect(transcript.getByText("The fake agent is on it.")).toBeVisible();

  // Its follow-up runs on the mini's agent.
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill("Carry on");
  await box.press("Enter");
  await expect(transcript.getByText("Picked it up on this computer.")).toBeVisible();
  await shot(page, "continued");
});

test("a thread takes its uncommitted and unpushed work to a computer that clones the repository", async () => {
  // It copies 24 MiB twice, which a busy machine takes a while over.
  test.setTimeout(120_000);
  const copied = { timeout: 45_000 };
  const { page, miniId } = await pairUp();
  const request = <T>(host: string, method: string, params: object) =>
    page.evaluate<T>(
      `window.parallax.request(${JSON.stringify(host)}, "${method}", ${JSON.stringify(params)}).then((a) => a.result)`,
    );
  const git = (folder: string, ...args: string[]) =>
    execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" });

  // A repository only the laptop has, and its origin.
  const folder = mkdtempSync(path.join(tmpdir(), "parallax-e2e-repo-"));
  const repo = path.join(folder, "quill");
  const origin = path.join(folder, "origin.git");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "--bare", "--initial-branch=main", origin]);
  git(repo, "init", "-q", "--initial-branch=main");
  // The laptop's turns commit as this. The mini has no identity, and the move needs none.
  git(repo, "config", "user.name", "parallax");
  git(repo, "config", "user.email", "parallax@localhost");
  git(repo, "remote", "add", "origin", pathToFileURL(origin).href);
  writeFileSync(path.join(repo, ".gitignore"), ".env\n");
  for (const name of ["staged", "edited", "both", "gone1", "gone2"])
    writeFileSync(path.join(repo, `${name}.txt`), `${name}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "Start");
  git(repo, "push", "-q", "-u", "origin", "main");
  const pushed = git(origin, "for-each-ref");

  // A thread in a worktree of it, with a commit it hasn't pushed and every kind of change.
  const added = await request<{ repo: { id: string } }>("local", "repo/add", {
    id: uuidv7(),
    path: repo,
  });
  const runId = uuidv7();
  await request("local", "thread/start", { runId, repo: added.repo.id, prompt: "Write the docs" });
  type Run = { id: string; status: string; branch?: string; worktreePath?: string };
  const run = async (host: string) =>
    (await request<{ runs: Run[] }>(host, "agent/list", {})).runs.at(-1);
  await expect.poll(async () => (await run("local"))?.status).toBe("completed");
  const here = (await run("local"))!.worktreePath!;
  const change = (round: number) => {
    const write = (name: string, text: string | Buffer) =>
      writeFileSync(path.join(here, name), text);
    write("committed.txt", `committed ${round}\n`);
    git(here, "add", "committed.txt");
    git(here, "commit", "-q", "-m", "Not pushed");
    write("staged.txt", `staged ${round}\n`);
    write("both.txt", `staged first ${round}\n`);
    git(here, "add", "staged.txt", "both.txt");
    write("both.txt", `then edited ${round}\n`);
    write("edited.txt", `edited ${round}\n`);
    rmSync(path.join(here, `gone${round}.txt`));
    mkdirSync(path.join(here, "new"), { recursive: true });
    write(`new/file${round}.bin`, Buffer.from([0, 1, round, 255]));
  };
  change(1);
  // Large enough that the copy takes a while.
  const large = randomBytes(24 * 1024 * 1024);
  writeFileSync(path.join(here, "new", "large.bin"), large);
  writeFileSync(path.join(here, ".env"), "TOKEN=stays\n");
  const state = (at: string) => ({
    status: git(at, "status", "--porcelain=v2", "--branch", "--untracked-files=all")
      .split("\n")
      .filter((line) => !/^# branch\.(upstream|ab)/.test(line)),
    staged: git(at, "diff", "--cached", "--binary", "--full-index"),
    edited: git(at, "diff", "--binary", "--full-index"),
    files: git(at, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
      .split("\0")
      .filter((name) => name && existsSync(path.join(at, name)))
      // Windows' git writes its own line endings.
      .map((name) => [
        name,
        readFileSync(path.join(at, name)).toString("latin1").replaceAll("\r\n", "\n"),
      ]),
  });
  await openMove(page, /Write the docs/);
  await expect(page.getByText("Files Git ignores, such as .env, stay here.")).toBeVisible();
  await expect(page.getByText("2 new files that Git doesn't track yet go along:")).toBeVisible();
  await shot(page, "work");
  await page.getByRole("button", { name: "Move here" }).click();
  await expect(page.getByRole("dialog", { name: /^Clone quill on / })).toBeVisible();
  await shot(page, "clone");
  await page.getByRole("button", { name: "Clone and move" }).click();

  // A message sent meanwhile isn't in what was packed, so the thread stays and its copy goes.
  await expect(page.getByText(/^Copying its changes/)).toBeVisible();
  await request("local", "agent/send", { runId, turnId: uuidv7(), text: "And a summary" });
  const failed = page.getByRole("dialog", { name: "Couldn't move it" });
  // A notice, such as the turn's end, is an alert in the dialog too.
  await expect(failed.locator('p[role="alert"]')).toHaveText(
    /changed while it was moving|is still running/,
    copied,
  );
  await shot(page, "changed");
  type Threads = { threads: { archived?: boolean }[] };
  expect((await request<Threads>(miniId, "thread/list", {})).threads).toEqual([]);
  const kept = (await request<Threads>("local", "thread/list", {})).threads;
  expect(kept.map((thread) => thread.archived ?? false)).toEqual([false]);

  // That turn's end committed all of it, so there's more to take the next time.
  await expect.poll(async () => (await run("local"))?.status).toBe("completed");
  change(2);
  const before = state(here);
  expect(before.status).toHaveLength(8);
  await failed.getByRole("button", { name: "Try again" }).click();
  await page.getByRole("button", { name: "Move here" }).click();
  await expect(page.getByRole("dialog", { name: /^Moved to / })).toBeVisible(copied);
  const { events } = await request<{ events: unknown[] }>(miniId, "agent/events", {
    runId: (await run(miniId))!.id,
    after: 0,
  });
  expect(JSON.stringify(events)).toContain("And a summary");

  const there = (await run(miniId))!.worktreePath!;
  expect(there).not.toBe(here);
  expect(state(there)).toEqual(before);
  expect(existsSync(path.join(there, ".env"))).toBe(false);
  // Nothing went to origin, and the laptop's folder is as it was.
  expect(git(origin, "for-each-ref")).toBe(pushed);
  expect(state(here)).toEqual(before);
  expect(git(repo, "for-each-ref", "refs/parallax/move")).toBe("");
});
