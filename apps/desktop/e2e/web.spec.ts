import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { stopServe } from "./launch";

// The web client (PLX-651): plxd serves the renderer build over HTTPS on its remote listener, and
// a browser pairs with the code the host shows. The browser is Electron's Chromium (browser.cjs),
// trusting plxd's self-signed certificate as a user who accepted it would.

const desktop = path.join(import.meta.dirname, "..");
const plxd = process.env["PLXD_PATH"] ?? path.join(desktop, "../../target/debug/plxd");

/** A port nothing listens on now, for plxd's remote listener, so a developer's own plxd keeps 7341. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test.describe.configure({ mode: "serial" });

let dataDir: string;
let attach: ChildProcessWithoutNullStreams;
let call: (method: string, params: object) => Promise<Record<string, unknown>>;
let browser: ElectronApplication;
let page: Page;
let url: string;

test.beforeAll(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), "parallax-e2e-web-"));
  const port = await freePort();
  url = `https://127.0.0.1:${port}/`;
  attach = spawn(plxd, ["attach"], {
    env: {
      ...process.env,
      PLXD_DATA_DIR: dataDir,
      PLXD_FAKE_BACKEND: path.join(import.meta.dirname, "web.json"),
      PLXD_WEB_DIR: path.join(desktop, "dist/renderer"),
      PLXD_REMOTE_PORT: String(port),
      // Its serve would otherwise outlive a run whose afterAll doesn't get to stop it (PLX-1510).
      PLXD_EXIT_WITH: String(process.pid),
    },
  });
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();
  createInterface({ input: attach.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as { id?: number };
    if (message.id !== undefined) waiting.get(message.id)?.(message);
  });
  let id = 0;
  call = (method, params) =>
    new Promise((resolve) => {
      waiting.set(++id, resolve);
      attach.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const protocol = { min: 1, max: 1 };
  await call("initialize", { protocol, client: { name: "e2e", version: "0" }, capabilities: {} });
  await call("host/settings/set", { remote: true, remoteWeb: true });
  await call("accounts/defaults/set", {
    role: "worker",
    account: { kind: "subscription", backend: "fake" },
  });
  await expect
    .poll(async () => (await call("remote/sessions", {}))["result"])
    .toMatchObject({ listening: true });
  const env: NodeJS.ProcessEnv = { ...process.env, PLX_WEB_URL: url };
  delete env["ELECTRON_RUN_AS_NODE"]; // As launch.ts does: it would run Electron as Node.
  browser = await _electron.launch({
    args: [
      path.join(import.meta.dirname, "browser.cjs"),
      "--ignore-certificate-errors",
      `--user-data-dir=${mkdtempSync(path.join(tmpdir(), "parallax-e2e-browser-"))}`,
    ],
    env: env as Record<string, string>,
  });
  page = await browser.firstWindow();
});

test.afterAll(async () => {
  await browser?.close();
  attach?.kill();
  await stopServe(dataDir);
});

test("a browser that hasn't paired gets nothing but the pairing screen", async () => {
  await expect(page.getByRole("heading", { name: "Pair this browser" })).toBeVisible();
  const refused = await page.evaluate(
    async (wsUrl) => {
      const ticket = await fetch("/api/auth/websocket-ticket", { method: "POST" });
      const socket = await new Promise((resolve) => {
        const ws = new WebSocket(wsUrl);
        ws.onopen = () => resolve("open");
        ws.onerror = () => resolve("refused");
      });
      return { ticket: ticket.status, socket };
    },
    url.replace("https:", "wss:") + "ws?wsTicket=guess",
  );
  expect(refused).toEqual({ ticket: 401, socket: "refused" });
  const code = page.getByRole("textbox", { name: "Code" });
  await code.fill("AAA-AAA");
  await page.getByRole("button", { name: "Pair" }).click();
  await expect(page.getByRole("alert")).toHaveText(/wrong, used, or expired/);
  await page.screenshot({ path: test.info().outputPath("web-refused.png") });
});

test("a paired browser lists threads, opens one, and sends a message", async () => {
  const { result } = (await call("remote/pair", {})) as { result: { code: string } };
  await page.getByRole("textbox", { name: "Code" }).fill(result.code);
  await page.screenshot({ path: test.info().outputPath("web-pairing.png") });
  await page.getByRole("button", { name: "Pair" }).click();
  // The page reloads into the app.
  const state = `window.parallax?.connectionState("local").then((s) => s.status)`;
  await expect.poll(() => page.evaluate(state).catch(() => "reloading")).toBe("connected");
  // Two threads, started from the browser.
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  for (const prompt of ["Add a README", "Fix the flaky test"]) {
    await page.getByRole("button", { name: "New thread", exact: true }).first().click();
    // New thread opens the repository picker; its first row is where the thread goes.
    await page.getByRole("dialog", { name: "New thread in" }).getByRole("option").first().click();
    await box.fill(prompt);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("The fake agent is on it.")).toBeVisible();
  }
  const thread = (title: string) =>
    page.getByRole("navigation").getByRole("button", { name: new RegExp(title) });
  await expect(thread("Add a README")).toBeVisible();
  await expect(thread("Fix the flaky test")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("web-threads.png") });
  await thread("Add a README").click();
  const transcript = page.getByRole("log", { name: "Transcript" });
  await expect(transcript.getByText("Add a README", { exact: true })).toBeVisible();
  await box.fill("Mention the web client");
  await box.press("Enter");
  await expect(transcript.getByText("Mention the web client").first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("web-sent.png") });
  const sessions = (await call("remote/sessions", {}))["result"] as { sessions: unknown[] };
  expect(sessions.sessions).toHaveLength(1);
});

test("a guest's long message is read before Send, by mouse and by keyboard", async () => {
  const { result } = (await call("agent/list", {})) as { result: { runs: { id: string }[] } };
  const text = Array.from({ length: 60 }, (_, i) => `${i + 1}. A line of a long message`).join(
    "\n",
  );
  const link = {
    id: "e2e-link",
    threadId: result.runs[0]!.id,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    canSuggest: true,
    suggestions: [
      { id: "019ab000-0000-7000-8000-000000000001", text, at: new Date().toISOString() },
    ],
  };
  // A guest signs in through Parallax Connect, which this test has none of, so its message is put
  // in plxd's answer here.
  await page.routeWebSocket(/\/ws\b/, (browserSide) => {
    const plxdSide = browserSide.connectToServer();
    const lists = new Set<unknown>();
    browserSide.onMessage((data) => {
      const { id, method } = JSON.parse(String(data)) as { id?: number; method?: string };
      if (method === "guest/list") lists.add(id);
      plxdSide.send(data);
    });
    plxdSide.onMessage((data) => {
      const { id } = JSON.parse(String(data)) as { id?: number };
      const answer = { jsonrpc: "2.0", id, result: { links: [link] } };
      browserSide.send(lists.delete(id) ? JSON.stringify(answer) : data);
    });
  });
  await page.reload();
  // Its thread is the one that shows Needs you.
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /Needs you/ })
    .click();
  const list = page.getByRole("group", { name: "From your guest" });
  const more = list.getByRole("button", { name: "Show more" });
  const send = list.getByRole("button", { name: "Send", exact: true });
  await expect(list).toBeInViewport();
  await expect(send).not.toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("web-guest.png") });

  // Send is level with the message's last line.
  const lines = (await list.getByText("60. A line of a long message").boundingBox())!;
  const button = (await send.boundingBox())!;
  expect(button.y).toBeGreaterThan(lines.y + lines.height - 2 * button.height);

  // The keys reach the text, then Show more, then Send and Dismiss.
  await list.focus();
  await page.keyboard.press("PageDown");
  await expect.poll(() => list.evaluate((box) => box.scrollTop)).toBeGreaterThan(0);
  await expect(send).not.toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(more).toBeFocused();
  await expect(async () => {
    if (await more.isVisible()) await page.keyboard.press("Enter");
    await expect(send).toBeInViewport({ ratio: 1, timeout: 500 });
  }).toPass();
  await expect(more).toBeHidden();
  await page.keyboard.press("Tab");
  await expect(send).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(list.getByRole("button", { name: "Dismiss" })).toBeFocused();
});
