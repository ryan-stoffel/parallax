import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { uuidv7 } from "../src/renderer/uuidv7";
import { close, launch, printFailure, type Launched } from "./launch";

// The line under the composer and its menus in the built app (PLX-1771): what fits at each width,
// where the menus open, and what a hover, a click, and the keyboard do, which unit tests' page
// without layout or popovers can't say.

let launched: Launched | undefined;
test.afterEach(async () => {
  const { status, expectedStatus } = test.info();
  if (launched && status !== expectedStatus) await printFailure(launched);
  await close(launched);
});

const ask = (page: Page, method: string, params: object) =>
  page.evaluate(
    `window.parallax.request("local", ${JSON.stringify(method)}, ${JSON.stringify(params)}).then((a) => {
      if (a.error) throw new Error(a.error.message);
      return a.result;
    })`,
  );

/** New Thread on a repository with a few branches. */
async function start() {
  launched = await launch("composer.json");
  const { page } = launched;
  await expect
    .poll(() => page.evaluate(`window.parallax.connectionState("local").then((s) => s.status)`))
    .toBe("connected");
  await ask(page, "accounts/defaults/set", {
    role: "worker",
    account: { kind: "subscription", backend: "fake" },
  });
  const repo = path.join(mkdtempSync(path.join(tmpdir(), "parallax-e2e-repo-")), "quill");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-C",
      repo,
      "-c",
      "user.name=parallax",
      "-c",
      "user.email=parallax@localhost",
      ...args,
    ]);
  git("init", "-q", "--initial-branch=main");
  git("commit", "-q", "--allow-empty", "-m", "Start");
  git("branch", "feature/notes");
  await ask(page, "repo/add", { id: uuidv7(), path: repo });
  // The app starts on New Thread, in the only repository there is.
  await expect(page.locator("button.composer-branch")).toHaveText("main");
  return launched;
}

/** A thread that has linked #4567, with a model and an effort to pick. */
async function thread() {
  const app = await start();
  const { page } = app;
  await page.getByRole("textbox", { name: "Message" }).fill("Draft the release notes");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".composer-pr")).toHaveText("#4567");
  // The fake backend offers no models. As a Claude Code instance, its threads show all there is. Any
  // program there is will do, since nothing more is sent.
  await ask(page, "providers/save", {
    instance: {
      id: "fake",
      kind: "claude",
      name: "Fake",
      enabled: true,
      program: "node",
      args: [],
      env: [],
      models: [],
    },
  });
  return app;
}

/** Loads the window again, and opens the thread, since the app starts on New Thread. */
async function reopen(page: Page) {
  await page.reload();
  await page.locator("#sidebar li[data-kind='thread'] button").first().click();
  await expect(page.locator(".composer-pr")).toHaveText("#4567");
  await expect(page.locator(".composer-effort")).toBeVisible();
}

/** The model's button, and its menu. */
const model = (page: Page) => page.locator("button:has(> .composer-model)");
const modelMenu = (page: Page) => page.locator(".model-menu:popover-open");

test("a new thread's branch opens a list, and picking one changes it", async () => {
  const { page } = await start();
  const branch = page.locator("button.composer-branch");
  await expect(branch).toHaveText("main");
  await expect(branch).toHaveAttribute("title", "From main");
  await branch.click();
  const list = page.getByRole("menu", { name: "Ref" });
  await list.getByRole("menuitemradio", { name: "feature/notes" }).click();
  await expect(list).toBeHidden();
  await expect(branch).toHaveText("feature/notes");

  // By keyboard too: it's in the tab order, and Enter opens it.
  await branch.focus();
  await page.keyboard.press("Enter");
  const search = list.getByRole("searchbox", { name: "Search refs" });
  await expect(search).toBeFocused();
  await page.keyboard.type("main");
  await expect(search).toHaveValue("main");
  await page.keyboard.press("Enter");
  await expect(branch).toHaveText("main");
  await expect(branch).toBeFocused();
});

test("text that wraps goes over the actions, with one editor and one left edge, until the box is empty", async () => {
  const { page } = await start();
  const message = page.getByRole("textbox", { name: "Message" });
  const read = () =>
    page.evaluate(() => {
      const box = document.querySelector<HTMLElement>(".composer-shell")!;
      const input = box.querySelector<HTMLElement>(".composer-input")!;
      const text = document.createRange();
      text.selectNodeContents(input.querySelector("p")!);
      const rect = (el: Element | Range) => el.getBoundingClientRect().toJSON() as DOMRect;
      return {
        stacked: box.hasAttribute("data-stacked"),
        kept: input.hasAttribute("data-kept"),
        lines: Math.round(
          rect(text).height / Number.parseFloat(getComputedStyle(input).lineHeight),
        ),
        text: rect(text),
        attach: rect(box.querySelector(".composer-attach")!),
        place: rect(document.querySelector(".composer-place")!),
        image: box.querySelector("fieldset img") && rect(box.querySelector("fieldset img")!),
      };
    });
  await message.click();
  // A mark of its own, which a new editor wouldn't have.
  await message.evaluate((el) => el.setAttribute("data-kept", ""));
  await page.keyboard.type("one line");
  let now = await read();
  expect(now).toMatchObject({ stacked: false, lines: 1 });
  expect(now.text.left).toBeGreaterThan(now.attach.right);

  // A character at a time to just past the row's room, which fits on one line at full width.
  for (let i = 0; i < 300 && !now.stacked; i++) {
    await page.keyboard.type("n");
    now = await read();
    // Checked at each: a word that has wrapped has already moved.
    expect(now.lines).toBe(1);
    if (i % 6 === 5) await page.keyboard.type(" ");
  }
  expect(now).toMatchObject({ stacked: true, lines: 1 });
  expect(now.text.bottom).toBeLessThan(now.attach.top + 1);
  expect(Math.abs(now.text.left - now.place.left)).toBeLessThan(1.5);
  // Typing goes on where it was, and one line again doesn't put it back.
  await page.keyboard.type("END");
  await expect(message).toHaveText(/END$/);
  for (let i = 0; i < 12; i++) await page.keyboard.press("Backspace");
  expect(await read()).toMatchObject({ stacked: true, lines: 1 });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect.poll(async () => (await read()).stacked).toBe(false);

  // An image's thumbnail starts at the same edge, and its tag is no taller than a line.
  await message.evaluate((el) => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const clipboardData = new DataTransfer();
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    clipboardData.items.add(new File([bytes], "a.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }));
  });
  const tag = message.locator('[data-chip="imageRef"]');
  await expect(tag).toHaveText("Image 1");
  expect((await tag.boundingBox())!.height).toBeLessThan(23);
  now = await read();
  expect(now).toMatchObject({ stacked: true, kept: true, lines: 1 });
  expect(Math.abs(now.image!.left - now.place.left)).toBeLessThan(1.5);
});

test("the box is as far from the window's bottom in a narrow column as in a wide one", async () => {
  const { page } = await thread();
  const gaps = await page.evaluate(() =>
    [900, 400].map((width) => {
      const composer = document.querySelector<HTMLElement>(".composer")!;
      const column = composer.closest<HTMLElement>("[class~='@container']")!;
      column.style.width = `${width}px`;
      const bottom = column.getBoundingClientRect().bottom;
      return [".composer-shell", ".composer-settings"].map(
        (s) => bottom - composer.querySelector(s)!.getBoundingClientRect().bottom,
      );
    }),
  );
  expect(gaps[1]).toEqual(gaps[0]);
});

test("the pull request under the box is never cut, in any language or width", async () => {
  test.setTimeout(120_000);
  const { page } = await thread();
  // German, Greek, Hungarian, and French have the longest words.
  for (const language of ["en", "de", "el", "hu", "fr"]) {
    await page.evaluate(`localStorage.setItem("parallax.language", "${language}")`);
    await reopen(page);
    for (const width of [768, 600, 480, 400, 328, 296]) {
      const line = await page.evaluate((width) => {
        const box = document.querySelector<HTMLElement>(".composer")!;
        box.style.width = `${width}px`;
        const rect = (selector: string) =>
          box.querySelector(selector)!.getBoundingClientRect().toJSON() as DOMRect;
        const link = box.querySelector(".composer-pr")!;
        const name = box.querySelector<HTMLElement>(".composer-branch > span")!;
        const room = rect(".composer-branch-room");
        const branch = rect(".composer-branch");
        return {
          line: rect(".composer-settings"),
          pr: rect(".composer-pr"),
          whole: link.scrollWidth <= link.clientWidth,
          pickers: rect(".composer-pickers"),
          effort: rect(".composer-effort"),
          // Wrapped out of sight with no room.
          branch: branch.top < room.bottom - 1 ? branch : undefined,
          branchCut: name.scrollWidth > name.clientWidth,
        };
      }, width);
      const at = `${language} at ${width}px`;
      expect(line.whole, `${at}: the number shows whole`).toBe(true);
      expect(line.pr.right, `${at}: clear of the model`).toBeLessThan(line.pickers.left);
      expect(line.effort.right, `${at}: all within the line`).toBeLessThan(line.line.right);
      if (line.branch)
        expect(line.branch.right, `${at}: clear of the branch`).toBeLessThan(line.pr.left);
      // In full wherever the box is at its own width.
      if (width === 768) expect(line.branchCut, `${at}: the branch in full`).toBe(false);
    }
  }
});

test("several pull requests list on hover, and stay listed on a click or Enter", async () => {
  const { app, page } = await thread();
  // Over the transcript, where nothing opens.
  const away = async () => {
    const box = (await page.getByRole("log", { name: "Transcript" }).boundingBox())!;
    await page.mouse.move(box.x + 5, box.y + 5);
  };
  await page.getByRole("textbox", { name: "Message" }).fill("And the docs");
  await page.keyboard.press("Enter");
  const button = page.getByRole("button", { name: "2 pull requests" });
  await expect(button).toHaveText("+2");
  const list = page.getByRole("menu", { name: "Pull requests" });
  const rows = list.getByRole("menuitem");

  await button.hover();
  await expect(rows).toHaveText([/^#4568/, /^#4567/]);
  // The pointer can cross to it, and it closes once off both.
  await rows.first().hover();
  await page.waitForTimeout(400);
  await expect(list).toBeVisible();
  await away();
  await expect(list).toBeHidden();

  // Over the line, from the button's left edge where it fits, else to its right edge. This window
  // fits any display: the list fits beside the button without the sidebar, and not with it.
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(900, 600),
  );
  await expect.poll(() => page.evaluate("innerWidth")).toBe(900);
  for (const sidebar of [true, false]) {
    if (!sidebar) await page.getByRole("button", { name: "Hide sidebar" }).click();
    await expect(page.locator("#sidebar")).toBeVisible({ visible: sidebar });
    // Once the page has settled around it.
    await expect(async () => {
      const x = (await button.boundingBox())!.x;
      await page.waitForTimeout(100);
      expect((await button.boundingBox())!.x).toBe(x);
    }).toPass();
    await button.hover();
    await expect(list).toBeVisible();
    await list.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const [at, over] = [(await button.boundingBox())!, (await list.boundingBox())!];
    expect(at.x + over.width > 900).toBe(sidebar);
    expect(over.x).toBeGreaterThanOrEqual(0);
    expect(over.y).toBeGreaterThanOrEqual(0);
    expect(over.x + over.width).toBeLessThanOrEqual(900);
    expect(over.y + over.height).toBeLessThanOrEqual(at.y);
    const off = sidebar ? over.x + over.width - (at.x + at.width) : over.x - at.x;
    expect(Math.abs(off)).toBeLessThan(2);
    await away();
    await expect(list).toBeHidden();
  }

  // Esc closes it from the composer, with the pointer still on it.
  await page.getByRole("textbox", { name: "Message" }).click();
  await button.hover();
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
  await away();

  // A click keeps it, and Escape closes it.
  await button.hover();
  await expect(list).toBeVisible();
  await button.click();
  await away();
  await page.waitForTimeout(400);
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();

  await button.focus();
  await page.keyboard.press("Enter");
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  // Its pull request opens in the app, and the list closes.
  await page.keyboard.press("Enter");
  await expect(list).toBeHidden();
  await expect(page.getByText("#4567").last()).toBeVisible();
});

test("the model's menu fits a short window, keeps every provider in reach, and stays open for its access", async () => {
  const { app, page } = await thread();
  // More providers than a line has room for.
  for (let i = 0; i < 9; i++)
    await ask(page, "providers/save", {
      instance: {
        id: `agent-${i}`,
        kind: "acp",
        name: `Agent ${i}`,
        enabled: true,
        program: "node",
        // Asked who's signed in, it answers nothing and exits.
        args: ["--version"],
        env: [],
        models: Array.from({ length: i === 8 ? 12 : 1 }, (_, n) => ({
          id: `model-${i}-${n}`,
          name: `Model ${i}.${n}`,
        })),
      },
    });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(900, 480),
  );
  await reopen(page);
  await expect.poll(() => page.evaluate("innerHeight")).toBeLessThan(500);

  await model(page).click();
  const menu = modelMenu(page);
  await expect(menu.getByRole("searchbox")).toBeFocused();
  const inView = async () => {
    // Once it has grown in.
    await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const box = (await menu.boundingBox())!;
    const view = await page.evaluate<{ width: number; height: number }>(
      "({ width: innerWidth, height: innerHeight })",
    );
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(view.width);
    expect(box.y + box.height).toBeLessThanOrEqual(view.height);
    return box;
  };
  const box = await inView();
  // The search keeps a width worth typing in, and every provider's button is in the menu.
  expect((await menu.getByRole("searchbox").boundingBox())!.width).toBeGreaterThan(80);
  for (let i = 0; i < 9; i++) {
    const button = (await menu.getByRole("button", { name: `Agent ${i}` }).boundingBox())!;
    expect(button.x).toBeGreaterThanOrEqual(box.x);
    expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width);
  }

  // One model or twelve, nothing moves.
  await menu.getByRole("button", { name: "Agent 0" }).click();
  await expect(menu.getByRole("menuitemradio", { name: "Model 0.0" })).toBeVisible();
  expect(await inView()).toEqual(box);
  await menu.getByRole("button", { name: "Agent 8" }).click();
  await expect(menu.getByRole("menuitemradio", { name: "Model 8.0" })).toBeVisible();
  expect(await inView()).toEqual(box);

  // An access level is picked with the menu still open, and the model's tooltip says it.
  const full = menu.getByRole("menuitemradio", { name: "Full access" });
  await full.click();
  await expect(menu).toBeVisible();
  await expect(full).toHaveAttribute("aria-checked", "true");
  // Up from the search is the last row, scrolled to.
  await menu.getByRole("searchbox").focus();
  await page.keyboard.press("ArrowUp");
  await expect(full).toBeFocused();
  await expect(full).toBeInViewport({ ratio: 1 });
  // A tooltip shows over the menu it's in, not under it.
  await full.hover();
  await expect(page.locator("[role=tooltip]:popover-open")).toHaveText(
    "Runs commands and edits files without asking.",
  );
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(model(page)).toBeFocused();
  await expect(model(page)).toHaveAttribute("title", /Access: Full access$/);

  // Enter on a model whose provider lacks the level closes the menu, and what it says as the focus
  // comes back is what the thread now has, as does a notice.
  await model(page).click();
  await menu.getByRole("menuitemradio", { name: "Auto", exact: true }).click();
  await menu.getByRole("searchbox").focus();
  await page.keyboard.type("Model 0.0");
  // Off the menu, so nothing else comes under it as the menu closes.
  await page.mouse.move(box.x - 20, box.y + 20);
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  const tooltip = page.locator("[role=tooltip]:popover-open");
  await expect(tooltip).toHaveText("Model 0.0 · Access: Auto-accept edits");
  const notices = page.getByRole("region", { name: "Notifications" });
  await expect(notices).toContainText("Access is now Auto-accept edits");
  await expect(notices).toContainText("Agent 0 doesn't have Auto.");
  // The arrows reach the level it lacks, which says why and does nothing.
  await page.keyboard.press("Enter");
  await expect(menu.getByRole("searchbox")).toBeFocused();
  const auto = menu.getByRole("menuitemradio", { name: "Auto", exact: true });
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(auto).toBeFocused();
  await expect(tooltip).toHaveText("Agent 0 doesn't have this access level");
  await page.keyboard.press("Enter");
  await expect(auto).toHaveAttribute("aria-checked", "false");
  await expect(menu).toBeVisible();
});
