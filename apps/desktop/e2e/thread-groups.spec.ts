import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { uuidv7 } from "../src/renderer/uuidv7";
import { close, launch, printFailure, type Launched } from "./launch";

// Thread groups (0109): a thread joins a new group from its row's menu and plxd keeps it, and a
// group another client makes, as an agent's tools do, shows without a reload.

let launched: Launched | undefined;
test.afterEach(async () => {
  const { status, expectedStatus } = test.info();
  if (launched && status !== expectedStatus) await printFailure(launched);
  await close(launched);
});

test("a thread joins a group plxd keeps, and another client's group shows at once", async () => {
  launched = await launch("agent.json");
  const { page } = launched;
  await expect
    .poll(() => page.evaluate(`window.parallax.connectionState("local").then((s) => s.status)`))
    .toBe("connected");
  await page.evaluate(`window.parallax.request("local", "accounts/defaults/set", {
    role: "worker",
    account: { kind: "subscription", backend: "fake" },
  })`);

  const repo = path.join(mkdtempSync(path.join(tmpdir(), "parallax-e2e-repo-")), "quill");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo]);
  const identity = ["-c", "user.name=parallax", "-c", "user.email=parallax@localhost"];
  execFileSync("git", ["-C", repo, ...identity, "commit", "-q", "--allow-empty", "-m", "Start"]);
  const params = { id: uuidv7(), path: repo };
  await page.evaluate(`window.parallax.request("local", "repo/add", ${JSON.stringify(params)})`);

  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await page
    .getByRole("dialog", { name: "New thread in" })
    .getByRole("option", { name: /^quill/ })
    .click();
  await page.getByRole("textbox", { name: "Message" }).fill("Draft the release notes");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();

  const sidebar = page.locator("#sidebar");
  const groups = sidebar.getByRole("list", { name: "Groups" });
  const row = sidebar.locator("li[data-kind='thread']");
  await expect(row).toHaveCount(1);

  // Its row's menu makes a group of it, named at once.
  await row
    .locator("button")
    .first()
    .click({ button: "right", position: { x: 8, y: 8 } });
  await page.getByRole("menuitem", { name: "Add to group…" }).click();
  await page.getByRole("menuitem", { name: "New group" }).click();
  const name = page.getByRole("textbox", { name: "Group name" });
  await name.fill("Release");
  await name.press("Enter");
  await expect(groups.getByRole("button", { name: /^Release/ })).toBeVisible();
  await expect(groups.locator("li[data-kind='thread']")).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath("thread-group.png") });

  // plxd keeps it.
  const kept = await page.evaluate(
    `window.parallax.request("local", "thread/list", {}).then((a) => a.result.groups)`,
  );
  expect(kept).toMatchObject([{ name: "Release", threads: [expect.any(String)] }]);

  // Another client's group reaches the sidebar as an event.
  const made = { id: uuidv7(), name: "Reading" };
  await page.evaluate(
    `window.parallax.request("local", "threadGroup/create", ${JSON.stringify(made)})`,
  );
  await expect(groups.getByRole("button", { name: /^Reading/ })).toBeVisible();

  // A reload lists them from plxd again.
  await page.reload();
  await expect(groups.getByRole("button", { name: /^Release/ })).toBeVisible();
  await expect(groups.getByRole("button", { name: /^Reading/ })).toBeVisible();
  await expect(groups.locator("li[data-kind='thread']")).toHaveCount(1);
});
