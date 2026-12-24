import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { uuidv7 } from "../src/renderer/uuidv7";
import { close, launch, printFailure, type Launched } from "./launch";

// The sidebar as a rail of icons, and an orchestrator thread created from it (0111, PLX-1764).

let launched: Launched | undefined;
test.afterEach(async () => {
  const { status, expectedStatus } = test.info();
  if (launched && status !== expectedStatus) await printFailure(launched);
  await close(launched);
});

test("the sidebar drags to a rail, which creates, pins, and lists orchestrators, and stays a rail", async () => {
  launched = await launch("agent.json");
  const { page } = launched;
  await expect
    .poll(() => page.evaluate(`window.parallax.connectionState("local").then((s) => s.status)`))
    .toBe("connected");
  const repo = path.join(mkdtempSync(path.join(tmpdir(), "parallax-e2e-repo-")), "quill");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo]);
  const identity = ["-c", "user.name=parallax", "-c", "user.email=parallax@localhost"];
  execFileSync("git", ["-C", repo, ...identity, "commit", "-q", "--allow-empty", "-m", "Start"]);
  const params = { id: uuidv7(), path: repo };
  await page.evaluate(`window.parallax.request("local", "repo/add", ${JSON.stringify(params)})`);

  const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(crumbs).toContainText("quill");
  // It covers the window as the app opens, and a drag doesn't wait for it as a click does.
  await expect(page.getByTestId("splash")).toHaveCount(0);

  const sidebar = page.locator("#sidebar");
  const width = async () => (await sidebar.boundingBox())?.width;
  const edge = (await page.getByRole("separator", { name: "Resize sidebar" }).boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, 300);
  await page.mouse.down();
  await page.mouse.move(120, 300, { steps: 6 });
  await page.mouse.up();
  await expect.poll(width).toBe(52);

  // New thread's Orchestrator side is ready to create, so Enter does.
  await sidebar.getByRole("button", { name: "New thread", exact: true }).click();
  await page.keyboard.press("Tab");
  const dialog = page.getByRole("dialog", { name: "New orchestrator thread" });
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("quill");
  await page.keyboard.type("Winter release");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(crumbs).toContainText("Winter release");

  // It isn't pinned yet, so it's in All threads.
  await sidebar.getByRole("button", { name: "All threads", exact: true }).click();
  const row = sidebar.locator('li[data-kind="orchestrator"]', { hasText: "Winter release" });
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin to top" }).click();
  await page.keyboard.press("Escape");
  const pin = sidebar.getByRole("button", { name: "Winter release", exact: true });
  await expect(pin).toBeVisible();

  // The rail has no search of its own, so / opens the list that does.
  await pin.focus();
  await page.keyboard.press("/");
  await expect(sidebar.getByRole("searchbox")).toBeFocused();
  await page.keyboard.type("winter");
  await page.keyboard.press("Escape");
  await expect(sidebar.getByRole("searchbox")).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(pin).toBeFocused();

  await page.reload();
  await expect(pin).toBeVisible();
  expect(await width()).toBe(52);
  await pin.click();
  await expect(crumbs).toContainText("Winter release");
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await expect.poll(width).toBeGreaterThan(200);
});
