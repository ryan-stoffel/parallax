import { expect, test } from "@playwright/test";

import { uuidv7 } from "../src/renderer/uuidv7";
import { close, launch, openThread, printFailure, type Launched } from "./launch";

// PLX-196: a thread whose fake agent asks before writing a long file and before a command, then
// hands over its plan, as Claude Code does through plxd (0031). The fake prints each answer it
// reads as the agent's text, so the transcript shows what reached it. Its own app and plxd, since
// the fake plays one script.

test.describe.configure({ mode: "serial" });

let launched: Launched;

test.afterEach(async () => {
  const { status, expectedStatus } = test.info();
  if (status !== expectedStatus) await printFailure(launched);
});

test.afterEach(() => close(launched));

test("answers a thread's permission requests from the card over the composer, and keeps them as lines", async () => {
  launched = await launch("approvals.json");
  const { page } = launched;
  await expect
    .poll(() => page.evaluate(`window.parallax.connectionState("local").then((s) => s.status)`))
    .toBe("connected");
  // As in app.spec.ts: the fake's account runs threads once it's the default.
  const set = await page.evaluate(`window.parallax.request("local", "accounts/defaults/set", {
    role: "worker",
    account: { kind: "subscription", backend: "fake" },
  })`);
  expect(set).not.toHaveProperty("error");
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();

  await page.getByRole("textbox", { name: "Message" }).fill("Run the tests, then plan the release");
  await page.getByRole("button", { name: "Send" }).click();

  // The command, pinned over the composer, outside the transcript.
  const pinned = page.getByRole("region", { name: "Approval requests" });
  const transcript = page.getByRole("log", { name: "Transcript" });
  // The answer as the fake read it, a JSON line with keys in any order.
  const echoed = (...fields: string[]) =>
    fields.reduce((p, field) => p.filter({ hasText: field }), transcript.locator("p"));
  // A new card ignores a pointer's clicks for 500 ms after it shows (PLX-259), so the first click
  // on each card waits that out once the card is seen.
  const settle = () => page.waitForTimeout(600);

  // First a long file.
  const approve = pinned.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeVisible();
  await settle();
  await approve.click();
  await expect(transcript.getByText("Approved", { exact: true })).toBeVisible();

  await expect(pinned.getByText("pnpm test", { exact: true })).toBeVisible();
  await expect(pinned).toContainText("Always allow adds Bash(pnpm test:*)");
  await expect(transcript.getByText("Waiting for approval", { exact: true })).toBeVisible();
  await settle();
  await pinned.getByRole("button", { name: "Always allow" }).click();
  await expect(transcript.getByText("Always allowed", { exact: true })).toBeVisible();
  await expect(echoed('"decision":"allow"', '"always":true')).toBeVisible();

  // Then the plan, sent back with a note.
  await expect(pinned.getByText("Proposed plan")).toBeVisible();
  await expect(pinned.getByText("Tag the release.")).toBeVisible();
  await settle();
  await pinned.getByRole("button", { name: "Keep planning" }).click();
  const note = pinned.getByRole("textbox", { name: "What should change" });
  await expect(note).toBeFocused();
  await note.fill("Cover the changelog too.");
  await note.press("Enter");
  await expect(transcript.getByText("Kept planning", { exact: true })).toBeVisible();
  await expect(echoed('"decision":"deny"', '"message":"Cover the changelog too."')).toBeVisible();
  await expect(transcript.getByText("The fake agent is done asking.")).toBeVisible();
  await expect(pinned).toHaveCount(0);

  // Rebuilt from the log, they're lines, never cards again.
  await page.reload();
  await openThread(page, /Run the tests, then plan the release/);
  await expect(transcript.getByText("Always allowed", { exact: true })).toBeVisible();
  await expect(transcript.getByText("Kept planning", { exact: true })).toBeVisible();
  await expect(transcript.getByText("Proposed plan")).toBeVisible();
  await expect(pinned).toHaveCount(0);
});

// PLX-1771: what shares a request's place on screen, and the pointer.
test("a request ignores a click meant for the last one, stays under the composer's menus, and outlasts voice input", async () => {
  launched = await launch("requests.json");
  const { page } = launched;
  await expect
    .poll(() => page.evaluate(`window.parallax.connectionState("local").then((s) => s.status)`))
    .toBe("connected");
  await page.evaluate(`window.parallax.request("local", "accounts/defaults/set", {
    role: "worker",
    account: { kind: "subscription", backend: "fake" },
  })`);
  await page.reload();
  const composer = page.getByRole("textbox", { name: "Message" });
  // Another thread first, for the composer's `@` to list.
  await composer.fill("Write the notes");
  await composer.press("Enter");
  const question = page.getByRole("group", { name: "Question from the agent" });
  await expect(question).toBeVisible();
  await page.keyboard.press("ControlOrMeta+N");
  await expect(page.locator("dialog[open]")).toContainText("No repo");
  await page.keyboard.press("Enter");
  await expect(question).toHaveCount(0);
  await composer.fill("Run the checks");
  await composer.press("Enter");

  const pill = page.getByRole("region", { name: "Approval requests" });
  const approve = pill.getByRole("button", { name: "Approve", exact: true });
  const settle = () => page.waitForTimeout(600);
  const center = async (of: typeof approve) => {
    const box = (await of.boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
  };
  /** Comes to Approve from elsewhere on its card, once it's been seen, and clicks it. */
  const answer = async () => {
    await settle();
    const [x, y] = await center(approve);
    await page.mouse.move(x, y - 30);
    await approve.click();
  };
  const press = async () => {
    await page.mouse.down();
    await page.mouse.up();
  };
  const answerByKeys = async () => {
    await question.focus();
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
  };
  // As a steer, which reaches the fake agent's stdin while its turn stays open.
  const next = async () => {
    const threadId = await page.evaluate(
      `window.parallax.request("local", "agent/list", {}).then(({ result }) =>
        result.runs.find((run) => run.prompt === "Run the checks").id)`,
    );
    await page.evaluate(
      `window.parallax.request("local", "orchestration/dispatch", ${JSON.stringify({
        type: "message.dispatch",
        threadId,
        messageId: uuidv7(),
        text: "Next",
        dispatchMode: { type: "steer_active" },
      })})`,
    );
  };

  // The question opens, and the approval behind it waits. Once the question goes, it's open.
  await expect(question).toBeVisible();
  await expect(pill).toContainText("pnpm test");
  await expect(approve).toBeHidden();
  await answerByKeys();
  await expect(approve).toBeVisible();
  const [x, y] = await center(approve);
  await settle();
  await page.mouse.move(x, y - 4);
  await page.mouse.move(x, y);
  await press();
  await expect(pill).toHaveCount(0);

  // The next pair, with the pointer resting where Approve will be. It crossed the approval's pill on
  // the way, and long ago, but the card hasn't been seen: a press doesn't approve it.
  await next();
  await expect(question).toBeVisible();
  const [pillX, pillY] = await center(pill);
  await page.mouse.move(pillX, pillY);
  await page.mouse.move(x, y);
  await settle();
  await answerByKeys();
  await expect(approve).toBeVisible();
  expect(await center(approve)).toEqual([x, y]);
  await settle();
  await press();
  await settle();
  await expect(approve).toBeVisible();
  await expect(approve).toBeEnabled();

  // The composer's menu opens over the card, and Esc closes the menu and not the card.
  const menu = page.getByRole("listbox", { name: "Threads and files" });
  const onTop = () =>
    menu.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const at = (dy: number) =>
        document.elementFromPoint(box.left + box.width / 2, box.top + dy) as Element;
      return [10, box.height / 2, box.height - 10].every((dy) => el.contains(at(dy)));
    });
  await composer.focus();
  await page.keyboard.type("@");
  await expect(menu).toBeVisible();
  await expect.poll(onTop).toBe(true);
  await expect(approve).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("menu-over-request.png") });
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(approve).toBeVisible();
  // Come to from elsewhere, it goes.
  await answer();
  await expect(pill).toHaveCount(0);

  // One that comes while the menu is open waits for it to close.
  await page.keyboard.press("Backspace");
  await page.keyboard.type("@");
  await expect(menu).toBeVisible();
  await next();
  await expect(pill).toContainText("pnpm build");
  await settle();
  await expect(approve).toBeHidden();
  await expect.poll(onTop).toBe(true);
  await page.keyboard.press("Escape");
  await expect(approve).toBeVisible();
  await answer();
  await expect(pill).toHaveCount(0);
  await page.keyboard.press("Backspace");

  // One that comes during voice input can be answered, and voice input goes on.
  await page.evaluate(`navigator.mediaDevices.getUserMedia = () => new Promise(() => {})`);
  await page.getByRole("button", { name: "Voice input", exact: true }).click();
  const voice = page.getByRole("button", { name: "Cancel voice input" });
  await expect(voice).toBeVisible();
  await next();
  await expect(approve).toBeVisible();
  await answer();
  await expect(pill).toHaveCount(0);
  await expect(voice).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(voice).toBeHidden();
});

// PLX-1771: in a queue, each card's Approve takes the last one's place under the pointer.
test("a double-click on one approval never answers the next, however slow it is, and nor does a held key", async () => {
  launched = await launch("approvals-queue.json");
  const { page } = launched;
  await expect
    .poll(() => page.evaluate(`window.parallax.connectionState("local").then((s) => s.status)`))
    .toBe("connected");
  await page.evaluate(`window.parallax.request("local", "accounts/defaults/set", {
    role: "worker",
    account: { kind: "subscription", backend: "fake" },
  })`);
  await page.reload();
  await page.getByRole("textbox", { name: "Message" }).fill("Run the checks");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const pill = page.getByRole("region", { name: "Approval requests" });
  const approve = pill.getByRole("button", { name: "Approve", exact: true });
  const card = (n: number) => pill.getByText(`check ${n}`, { exact: true });
  const press = async (clickCount: number) => {
    await page.mouse.down({ clickCount });
    await page.mouse.up({ clickCount });
  };
  const place = async () => {
    const box = (await approve.boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
  };
  /** Comes to Approve from elsewhere on the card, once the card has been seen. */
  const come = async () => {
    await page.waitForTimeout(600);
    const [x, y] = await place();
    await page.mouse.move(x, y - 30);
    await page.mouse.move(x, y);
    return [x, y] as const;
  };

  let n = 1;
  await expect(card(n)).toBeVisible();
  // `gap` is counted from the next card's showing. Systems let a double-click take 500 ms and more.
  // Without a detail of 2, the two clicks weren't a double-click to the system.
  for (const [gap, clickCount] of [
    [340, 2],
    [450, 2],
    [450, 1],
    [900, 2],
    [900, 1],
  ] as const) {
    const [x, y] = await come();
    await press(1);
    n++;
    await expect(card(n)).toBeVisible();
    await page.waitForTimeout(gap);
    await page.mouse.move(x + 1, y);
    await press(clickCount);
    // Long enough for an answer to have brought the one after it.
    await page.waitForTimeout(400);
    await expect(card(n)).toBeVisible();
    await expect(approve).toBeEnabled();
  }
  // Past the wait, and with the pointer moved to it, the rest of a double-click still isn't its own.
  await come();
  await press(1);
  n++;
  await expect(card(n)).toBeVisible();
  await come();
  await press(2);
  await page.waitForTimeout(400);
  await expect(card(n)).toBeVisible();
  // One click meant for it goes.
  await press(1);
  n++;
  await expect(card(n)).toBeVisible();

  // Enter held on Approve repeats.
  await approve.focus();
  await page.keyboard.down("Enter");
  n++;
  await expect(card(n)).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.down("Enter");
    await page.waitForTimeout(50);
  }
  await page.keyboard.up("Enter");
  await page.waitForTimeout(400);
  await expect(card(n)).toBeVisible();
  await expect(approve).toBeEnabled();
});
