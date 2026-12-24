import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { uuidv7 } from "../src/renderer/uuidv7";
import { close, launch, printFailure, type Launched } from "./launch";

// An orchestrator's row offers a thread's actions, against a real plxd rather than a fixture
// (PLX-1176, 0093): plxd has to list the orchestrator's run as a thread for the row to have them.

let launched: Launched | undefined;
test.afterEach(async () => {
  const { status, expectedStatus } = test.info();
  if (launched && status !== expectedStatus) await printFailure(launched);
  await close(launched);
});

/** Connects, then creates and starts the orchestrator "ember" in a new repository. */
async function startEmber(page: Page) {
  const request = async <T>(method: string, params: object) => {
    const answer = (await page.evaluate(
      `window.parallax.request("local", ${JSON.stringify(method)}, ${JSON.stringify(params)})`,
    )) as { result?: T; error?: unknown };
    expect(answer.error).toBeUndefined();
    return answer.result as T;
  };
  await expect
    .poll(() => page.evaluate(`window.parallax.connectionState("local").then((s) => s.status)`))
    .toBe("connected");

  const repo = path.join(mkdtempSync(path.join(tmpdir(), "parallax-e2e-repo-")), "ember");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo]);
  const identity = ["-c", "user.name=parallax", "-c", "user.email=parallax@localhost"];
  execFileSync("git", ["-C", repo, ...identity, "commit", "-q", "--allow-empty", "-m", "Start"]);

  await request("accounts/defaults/set", {
    role: "orchestrator",
    account: { kind: "subscription", backend: "fake" },
  });
  const id = uuidv7();
  await request("orchestrator/create", { id, name: "ember", repoPath: repo });
  const { run } = await request<{ run: { id: string } }>("orchestrator/start", {
    orchestrator: id,
    runId: uuidv7(),
    prompt: "Plan it.",
  });

  // The requests above went around the app's state, so it reads them anew.
  await page.reload();
  // The load event comes before the app takes keys, and a slow machine shows the gap.
  await expect(page.locator("#sidebar details").filter({ hasText: /^Working/ })).toBeVisible();
  return { request, id, run };
}

test("an orchestrator's row pins and archives as a thread's does", async () => {
  launched = await launch("agent.json");
  const { page } = launched;
  const { request, run } = await startEmber(page);
  // Working's drawer holds it while it works, folded until opened (0075).
  const working = page.locator("#sidebar details").filter({ hasText: /^Working/ });
  await working.locator("summary").click();
  const row = page.locator('#sidebar li[data-kind="orchestrator"]').filter({ hasText: "ember" });
  await expect(row).toHaveCount(1);
  await expect(row.locator('span[title^="parallax/ember"]')).toBeVisible();
  await row.hover();
  await row.getByRole("button", { name: "Orchestrator actions" }).click();
  const menu = page.getByRole("menu", { name: "Orchestrator actions" });
  for (const name of ["Pin to top", "Rename", "Archive", "Change icon…", "Autonomy…", "Delete…"])
    await expect(menu.getByRole("menuitem", { name, exact: true })).toBeVisible();
  const proof = process.env["PLX_PROOF_DIR"];
  if (proof) {
    // The popover opens with a transition.
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(proof, "orchestrator-menu.png") });
  }

  await menu.getByRole("menuitem", { name: "Pin to top" }).click();
  const threadOf = async () => {
    const { threads } = await request<{
      threads: { id: string; pinned?: boolean; archived?: boolean }[];
    }>("thread/list", {});
    return threads.find((t) => t.id === run.id);
  };
  await expect.poll(async () => (await threadOf())?.pinned).toBe(true);

  await row.hover();
  await row.getByRole("button", { name: "Orchestrator actions" }).click();
  await menu.getByRole("menuitem", { name: "Archive", exact: true }).click();
  await expect.poll(async () => (await threadOf())?.archived).toBe(true);
  await expect(page.locator('#sidebar ul[aria-label="Threads"] li')).toHaveCount(0);
  if (proof) await page.screenshot({ path: path.join(proof, "orchestrator-archived.png") });
});

// The Context tab's Plan follows the board while it's open (PLX-1539): the window's
// subscription has to reach plxd with its project, which no fixture checks.
test("an orchestrator's plan shows a board item as plxd adds it", async () => {
  launched = await launch("agent.json");
  const { page } = launched;
  const { request, id } = await startEmber(page);

  const working = page.locator("#sidebar details").filter({ hasText: /^Working/ });
  await working.locator("summary").click();
  await page.locator('#sidebar li[data-kind="orchestrator"]').filter({ hasText: "ember" }).click();
  const panel = page.locator('aside[aria-label="Side panel"]');
  await panel.getByRole("button", { name: "Context", exact: true }).click();
  const plan = panel.locator('section[aria-label="Plan"]');
  await expect(plan).toBeVisible();
  // Past the tab's own first read, so only an event can bring the item.
  await page.waitForTimeout(1000);
  await expect(plan).not.toContainText("one thread adds it");

  await request("board/add", {
    orchestrator: id,
    text: "**Search command**: one thread adds it",
    section: "now",
  });
  await expect(plan).toContainText("one thread adds it");
  await expect(plan.getByRole("alert")).toHaveCount(0);
  const proof = process.env["PLX_PROOF_DIR"];
  if (proof) await page.screenshot({ path: path.join(proof, "orchestrator-plan.png") });
});

// Chromium closes a modal on a second Escape whatever the page says (0112), so only a real
// browser shows that text which didn't save outlives it, and that Settings saves what it can.
test("instructions survive Escape in both of an orchestrator's settings", async () => {
  launched = await launch("agent.json");
  const { page } = launched;
  const { request, id } = await startEmber(page);
  const read = async () => {
    const at = { scope: { kind: "orchestrator", id }, path: "instructions.md" };
    const answer = (await page.evaluate(
      `window.parallax.request("local", "memory/read", ${JSON.stringify(at)})`,
    )) as { result?: { content: string } };
    return answer.result?.content;
  };

  const working = page.locator("#sidebar details").filter({ hasText: /^Working/ });
  await working.locator("summary").click();
  await page.locator('#sidebar li[data-kind="orchestrator"]').filter({ hasText: "ember" }).click();
  await page.getByRole("button", { name: "Orchestrator settings" }).click();
  const settings = page.getByRole("dialog", { name: "Orchestrator settings" });
  const instructions = settings.getByLabel("Thread instructions");
  await expect(instructions).toBeEnabled();
  // Over the 32 KiB plxd keeps, so it can't save.
  const long = "Use pnpm. ".repeat(4000);
  await instructions.fill(long);
  const asking = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("Escape");
    await expect(asking).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(asking).toBeHidden();
    await expect(settings).toBeVisible();
    await expect(instructions).toHaveValue(long);
  }
  await page.keyboard.press("Escape");
  await asking.getByRole("button", { name: "Discard changes" }).click();
  await expect(settings).toBeHidden();
  expect(await read()).toBeUndefined();

  // Settings has the same field, and Escape there saves it.
  await page.evaluate(`document.activeElement?.blur()`);
  await page.keyboard.press("ControlOrMeta+Comma");
  const app = page.getByRole("dialog", { name: "Settings", exact: true });
  await app.getByRole("button", { name: "Orchestrators", exact: true }).click();
  await app.getByRole("tab", { name: /^ember/ }).click();
  const field = app.getByLabel("Thread instructions");
  await expect(field).toBeEnabled();
  await field.fill("Use pnpm.");
  await page.keyboard.press("Escape");
  await expect(app).toBeHidden();
  await expect.poll(read).toBe("Use pnpm.");
  // The request helper fails on an error, so this also shows plxd still answers.
  await request("orchestrator/list", {});
});

test("an orchestrator's settings keep what changed elsewhere, and Escape closes the top dialog", async () => {
  launched = await launch("agent.json");
  const { page } = launched;
  const { request, id } = await startEmber(page);
  const saved = async () => {
    const { orchestrators } = await request<{
      orchestrators: { id: string; name: string; checks?: string }[];
    }>("orchestrator/list", {});
    const { name, checks } = orchestrators.find((o) => o.id === id)!;
    return { name, checks };
  };
  const working = page.locator("#sidebar details").filter({ hasText: /^Working/ });
  await working.locator("summary").click();
  await page.locator('#sidebar li[data-kind="orchestrator"]').filter({ hasText: "ember" }).click();
  await page.getByRole("button", { name: "Orchestrator settings" }).click();
  const gear = page.getByRole("dialog", { name: "Orchestrator settings" });
  await gear.getByRole("tab", { name: "Landing" }).click();
  await expect(gear.getByLabel("Checks command")).toHaveValue("");
  // As another computer would.
  const elsewhere = { name: "renamed on my phone", checks: "cargo test" };
  await request("orchestrator/update", { orchestrator: id, ...elsewhere });
  await expect(gear.getByLabel("Checks command")).toHaveValue("cargo test");

  // Settings opens over it, and each Escape closes the one on top.
  await page.keyboard.press("ControlOrMeta+Comma");
  const app = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(app).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(app).toBeHidden();
  await expect(gear).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(gear).toBeHidden();
  expect(await saved()).toEqual(elsewhere);

  // So it does over a dialog with no Escape of its own.
  await page.keyboard.press("ControlOrMeta+Shift+KeyO");
  const picker = page.getByRole("dialog", { name: "New orchestrator thread" });
  await expect(picker).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(app).toBeVisible();
  const search = app.getByRole("combobox", { name: "Search settings" });
  await search.fill("thread");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(app).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(app).toBeHidden();
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
});

test("only an orchestrator's part of Settings saves or asks as it's left", async () => {
  launched = await launch("agent.json");
  const { page } = launched;
  await startEmber(page);
  await page.keyboard.press("ControlOrMeta+Comma");
  const app = page.getByRole("dialog", { name: "Settings", exact: true });

  // Enter opens a result and leaves the search box the keys.
  const search = app.getByRole("combobox", { name: "Search settings" });
  await search.fill("thread");
  await page.keyboard.press("Enter");
  await expect(search).toBeFocused();
  await search.fill("");

  await app.getByRole("button", { name: "Worktrees", exact: true }).click();
  const prefix = app.getByLabel("Branch prefix");
  const before = await prefix.inputValue();
  await prefix.fill("half/");
  await page.keyboard.press("Escape");
  await expect(app).toBeHidden();
  await page.keyboard.press("ControlOrMeta+Comma");
  await app.getByRole("button", { name: "Worktrees", exact: true }).click();
  await expect(prefix).toHaveValue(before);

  // A shortcut to another section asks, as the section's own button does.
  await app.getByRole("button", { name: "Orchestrators", exact: true }).click();
  await app.getByRole("tab", { name: /^ember/ }).click();
  const field = app.getByLabel("Thread instructions");
  await expect(field).toBeEnabled();
  const long = "Use pnpm. ".repeat(4000);
  await field.fill(long);
  await page.keyboard.press("ControlOrMeta+Comma");
  const asking = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await asking.getByRole("button", { name: "Keep editing" }).click();
  await expect(field).toHaveValue(long);
  await page.keyboard.press("ControlOrMeta+Comma");
  await asking.getByRole("button", { name: "Discard changes" }).click();
  await expect(asking).toBeHidden();
  await expect(field).toBeHidden();
  await expect(app).toBeVisible();
});
