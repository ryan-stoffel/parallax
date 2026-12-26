import { expect, test, type Locator } from "@playwright/test";

import { uuidv7 } from "../src/renderer/uuidv7";
import { close, launch, printFailure, type Launched } from "./launch";

// The top bar's tabs in the built app, with real drags and the window's own keys (PLX-1289), with
// Settings › Beta's Tabs on.

let launched: Launched | undefined;
test.afterEach(async () => {
  const { status, expectedStatus } = test.info();
  if (launched && status !== expectedStatus) await printFailure(launched);
  await close(launched);
});

test("threads open in tabs, drag to reorder and tile, and close with the keyboard", async () => {
  launched = await launch("agent.json");
  const { page } = launched;
  await expect
    .poll(() => page.evaluate(`window.parallax.connectionState("local").then((s) => s.status)`))
    .toBe("connected");
  await page.evaluate(`window.parallax.request("local", "accounts/defaults/set", {
    role: "worker",
    account: { kind: "subscription", backend: "fake" },
  })`);
  // Tabs are a Beta setting, off until turned on.
  await page.evaluate(`localStorage.setItem("parallax.beta.tabs", "true")`);
  await page.reload();

  const strips = page.getByRole("tablist", { name: "Open tabs" });
  const tabs = strips.getByRole("tab");
  const panes = page.locator("[data-pane]");
  const start = async (prompt: string) => {
    await page.getByRole("textbox", { name: "Message" }).fill(prompt);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(tabs.and(page.getByTitle(prompt))).toHaveAttribute("aria-selected", "true");
  };
  // Holds the mouse's real path, so the app sees dragenter and dragover as it would from a hand.
  const drag = async (from: Locator, x: number, y: number) => {
    const box = (await from.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 10 });
    await page.mouse.move(x + 1, y + 1);
    await page.mouse.up();
  };

  // New thread alone has no tab. A pane's only tab starts at its card's left edge, and among others
  // a tab starts further in, except on Linux, whose tabs have no curves to make room for.
  await expect(tabs).toHaveCount(0);
  await start("First");
  const flush = async () => {
    const card = (await page.locator(".pane-card").first().boundingBox())!;
    const tab = (await page.locator("[data-tab]").first().boundingBox())!;
    return Math.abs(card.x - tab.x) < 1;
  };
  await expect.poll(flush).toBe(true);
  await page.getByRole("button", { name: "New tab" }).click();
  await expect(tabs).toHaveText(["First", "New thread"]);
  await expect.poll(flush).toBe(process.platform === "linux");
  await start("Second");
  await expect(tabs).toHaveText(["First", "Second"]);

  // Dragged past the second tab's middle, the first lands after it.
  const second = (await tabs.nth(1).boundingBox())!;
  await drag(tabs.nth(0), second.x + second.width - 2, second.y + second.height / 2);
  await expect(tabs).toHaveText(["Second", "First"]);

  // Dragged to the window's left side, a tab opens in a pane of its own there.
  const pane = page.getByRole("log", { name: "Transcript" }).first();
  const paneBox = (await pane.boundingBox())!;
  await drag(tabs.nth(0), paneBox.x + 20, paneBox.y + paneBox.height / 2);
  await expect(panes).toHaveCount(2);
  await expect(strips).toHaveCount(2);
  await expect(strips.nth(0).getByRole("tab")).toHaveText(["Second"]);
  await expect(strips.nth(1).getByRole("tab")).toHaveText(["First"]);
  await expect.poll(flush).toBe(true);

  // Dragged to the other pane's tabs, it joins them, and the pane it left closes.
  // Over its plus, which is past its tabs however little room they have.
  const target = (await page.getByRole("button", { name: "New tab" }).nth(1).boundingBox())!;
  await drag(tabs.nth(0), target.x + target.width / 2, target.y + target.height / 2);
  await expect(panes).toHaveCount(0);
  await expect(strips).toHaveCount(1);
  await expect(tabs).toHaveText(["First", "Second"]);

  await page.keyboard.press("ControlOrMeta+T");
  await expect(tabs).toHaveCount(3);
  // Closes the tab, and not the window, which is what the keys mean by default.
  await page.keyboard.press("ControlOrMeta+W");
  await expect(tabs).toHaveCount(2);
  // The next tab, wrapping around.
  const selected = tabs.and(page.locator('[aria-selected="true"]'));
  const before = await selected.textContent();
  await page.keyboard.press("Control+Tab");
  await expect(selected).not.toHaveText(before!);
  await page.keyboard.press("Control+Shift+Tab");
  await expect(selected).toHaveText(before!);
});

// PLX-1771: each tile's request is its own.
test("a request in each tile opens in its own, Esc closes the focused tile's, and one out of sight waits", async () => {
  launched = await launch("tile-requests.json");
  const { page } = launched;
  await expect
    .poll(() => page.evaluate(`window.parallax.connectionState("local").then((s) => s.status)`))
    .toBe("connected");
  await page.evaluate(`window.parallax.request("local", "accounts/defaults/set", {
    role: "worker",
    account: { kind: "subscription", backend: "fake" },
  })`);
  await page.evaluate(`localStorage.setItem("parallax.beta.tabs", "true")`);
  await page.reload();
  const tabs = page.getByRole("tablist", { name: "Open tabs" }).getByRole("tab");
  const start = async (prompt: string) => {
    await page.getByRole("textbox", { name: "Message" }).fill(prompt);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(tabs.and(page.getByTitle(prompt))).toHaveAttribute("aria-selected", "true");
  };
  await start("First");
  await page.getByRole("button", { name: "New tab" }).click();
  await start("Second");
  const transcript = (await page.getByRole("log", { name: "Transcript" }).first().boundingBox())!;
  const tab = (await tabs.nth(0).boundingBox())!;
  await page.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
  await page.mouse.down();
  await page.mouse.move(transcript.x + 20, transcript.y + transcript.height / 2, { steps: 10 });
  await page.mouse.move(transcript.x + 21, transcript.y + transcript.height / 2 + 1);
  await page.mouse.up();
  await expect(page.locator("[data-pane]")).toHaveCount(2);

  const ids = await page.evaluate<Record<string, string>>(
    `window.parallax.request("local", "agent/list", {}).then(({ result }) =>
      Object.fromEntries(result.runs.map((r) => [r.prompt, r.id])))`,
  );
  const next = (prompt: string) =>
    page.evaluate(
      `window.parallax.request("local", "orchestration/dispatch", ${JSON.stringify({
        type: "message.dispatch",
        threadId: ids[prompt],
        messageId: uuidv7(),
        text: "Next",
        dispatchMode: { type: "steer_active" },
      })})`,
    );
  const tile = (name: string) => page.locator("[data-pane]").and(page.getByLabel(name));
  const approve = (name: string) =>
    tile(name).getByRole("button", { name: "Approve", exact: true });
  const pill = (name: string) => tile(name).getByRole("region", { name: "Approval requests" });

  // Both open, though the first is still there as the second comes.
  await next("First");
  await expect(approve("First")).toBeVisible();
  await next("Second");
  await expect(approve("Second")).toBeVisible();
  await expect(approve("First")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("tile-requests.png") });

  await tile("Second").getByRole("textbox", { name: "Message" }).click();
  await expect(tile("Second")).toHaveAttribute("data-focused", "");
  // A click elsewhere left both open.
  await expect(approve("First")).toBeVisible();
  await expect(approve("Second")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(approve("Second")).toBeHidden();
  await expect(approve("First")).toBeVisible();
  await pill("Second").locator("button[popovertarget]").click();
  await expect(approve("Second")).toBeVisible();
  for (const name of ["First", "Second"]) {
    await page.waitForTimeout(600);
    await approve(name).click();
    await expect(pill(name)).toHaveCount(0);
  }

  // Stacked out of sight, the first tile's waits there, and doesn't keep the one on screen shut.
  // Without the sidebar, the top right tile has room for its tab and the window's buttons, which on
  // Windows share its row with the window controls.
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  await page.getByRole("button", { name: "Maximize thread" }).click();
  await expect(tile("First")).toBeHidden();
  await next("First");
  await expect(page.locator('section[aria-label="Approval requests"]')).toHaveCount(1);
  await next("Second");
  await expect(approve("Second")).toBeVisible();
  await expect(page.locator('section[aria-label="Approval requests"]')).toHaveCount(2);
  await expect(page.locator(".pill-panel:popover-open")).toHaveCount(1);
  await page.getByRole("button", { name: "Restore tiles" }).click();
  await expect(approve("First")).toBeVisible();
  await expect(approve("Second")).toBeVisible();
});
