import path from "node:path";

import { expect, test } from "@playwright/test";

import { uuidv7 } from "../src/renderer/uuidv7";
import { direct, startEmber } from "./ember";
import { close, closeNotices, launch, printFailure, type Launched } from "./launch";

// Work an orchestrator's threads finished waits for the user's approval, and is answered from
// Needs you (PLX-1956). Each thread writes notes.txt and is done.

let launched: Launched | undefined;
test.afterEach(async () => {
  const { status, expectedStatus } = test.info();
  if (launched && status !== expectedStatus) await printFailure(launched);
  await close(launched);
});

test("finished work is looked at, landed, or sent back, and what waits lands from Settings", async () => {
  test.setTimeout(90_000);
  launched = await launch("landing.json");
  const { page, dataDir } = launched;
  const { request, id } = await startEmber(page);
  const proof = process.env["PLX_PROOF_DIR"];
  const shot = async (name: string) => {
    if (!proof) return;
    await closeNotices(page);
    await page.screenshot({ path: path.join(proof, `landing-${name}.png`) });
  };

  /** Starts a thread, waits until it's done, and queues it to land, as the orchestrator does. */
  const ready = async (prompt: string) => {
    const runId = uuidv7();
    const account = { kind: "subscription", backend: "fake" };
    await request("agent/start", {
      runId,
      project: id,
      policy: "workspaceWrite",
      account,
      prompt,
    });
    await expect
      .poll(async () => {
        const { runs } = await request<{ runs: { id: string; status: string; diff?: object }[] }>(
          "agent/list",
          { project: id },
        );
        const run = runs.find((r) => r.id === runId);
        return run?.status === "completed" && !!run.diff;
      })
      .toBe(true);
    await direct(dataDir, "land/queue", { runId });
    return runId;
  };
  const statusOf = async (runId: string) => {
    const { landings } = await request<{ landings: { runId: string; status: string }[] }>(
      "land/list",
      { orchestrator: id },
    );
    return landings.find((l) => l.runId === runId)?.status;
  };

  await page.locator('#sidebar li[data-kind="orchestrator"]').filter({ hasText: "ember" }).click();
  const needsYou = page.locator('section[aria-label="Needs you"]');
  const row = (title: string) => needsYou.getByRole("listitem").filter({ hasText: title });
  const notes = await ready("Write the notes");
  const guide = await ready("Write the guide");
  const plan = await ready("Write the plan");
  await expect(needsYou.getByRole("listitem")).toHaveCount(3);
  await shot("needs-you");

  await row("Write the notes").getByRole("button", { name: "See changes" }).click();
  const panel = page.locator('aside[aria-label="Side panel"]');
  await expect(panel).toContainText("notes.txt");
  await expect(panel).toContainText("Notes from the agent.");
  await expect(panel.getByRole("button", { name: "Edit from here" })).toHaveCount(0);
  await shot("changes");
  await panel
    .getByRole("button", { name: /^Orchestrator/ })
    .first()
    .click();

  // Another device lands one, and this window's row goes with no click here.
  await direct(dataDir, "land/approve", { runId: plan });
  await expect(row("Write the plan")).toHaveCount(0);

  await closeNotices(page);
  await row("Write the notes").getByRole("button", { name: "Land", exact: true }).click();
  await expect(row("Write the notes")).toHaveCount(0);
  await expect.poll(() => statusOf(notes)).toBe("landed");

  // Sent back, it does another turn and asks again.
  await row("Write the guide").getByRole("button", { name: "Send back" }).click();
  await row("Write the guide").getByRole("textbox").fill("Say who it's for.");
  await shot("send-back");
  await row("Write the guide").getByRole("textbox").press("Enter");
  await expect(row("Write the guide")).toContainText("ready to land again");
  await expect.poll(() => statusOf(guide)).toBe("waiting");

  await closeNotices(page);
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Orchestrators", exact: true }).click();
  await settings.getByRole("tab", { name: /ember/ }).click();
  await settings.getByRole("switch", { name: "Land automatically" }).click();
  const offer = settings.locator("div").filter({ hasText: /^1 thread still waits/ });
  await expect(offer.first()).toBeVisible();
  expect(await statusOf(guide)).toBe("waiting");
  await settings.getByRole("button", { name: "Land now" }).scrollIntoViewIfNeeded();
  await shot("settings");
  await settings.getByRole("button", { name: "Land now" }).click();
  await expect(offer).toHaveCount(0);
  await expect.poll(() => statusOf(guide)).toBe("landed");
  await page.keyboard.press("Escape");
  await expect(needsYou).toHaveCount(0);
  await shot("done");
});
