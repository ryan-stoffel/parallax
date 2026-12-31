import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { close, launch, openThread, printFailure, type Launched } from "./launch";

// Another computer's localhost sites (PLX-1993, 0117) on a real connection: two apps, each with its
// own fake-backend plxd, paired through `plxd dial` over HTTPS. A site runs in the mini's thread, and
// the laptop's browser panel opens it. Both are this computer, so what shows the page came through the
// mini's plxd is that it stops loading once the laptop's access ends, with the site still up. A fake
// `tailscale` comes first on PATH, since an isolated data folder doesn't isolate the tailnet.

/** A port nothing listens on now. */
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

// The mini's site: a page whose script posts a form and talks over a WebSocket, as a dev server's
// does for hot reload. Node has no WebSocket server, so it writes the one frame it sends by hand. It
// prints each address asked for.
const site = `
const { createServer } = require("node:http");
const { createHash } = require("node:crypto");
const server = createServer((request, response) => {
  console.log(request.url);
  if (request.url === "/early") return response.writeHead(401).end();
  if (request.method === "POST") {
    let size = 0;
    request.on("data", (d) => (size += d.length)).on("end", () => response.end("posted " + size));
    return;
  }
  response.setHeader("Content-Type", "text/html");
  response.end(\`<title>The mini's site</title><p id="post"></p><p id="socket"></p><script>
    const show = (id) => (text) => (document.getElementById(id).textContent = text);
    fetch("/form", { method: "POST", body: "x".repeat(3000000) }).then((r) => r.text()).then(show("post"));
    new WebSocket("ws://" + location.host).onmessage = (e) => show("socket")(e.data);
  </script>\`);
});
server.on("upgrade", (request, socket) => {
  const key = request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
  const accept = createHash("sha1").update(key).digest("base64");
  socket.on("error", () => {});
  socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n" +
    "Sec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n");
  socket.write(Buffer.concat([Buffer.from([0x81, 5]), Buffer.from("hello")]));
});
server.listen(Number(process.argv[1]), "127.0.0.1", () => console.log("up"));
`;

/** Runs `site` on `port` from `folder`, as a dev server started in a thread. */
async function serve(folder: string, port: number, asked: string[]): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["-e", site, String(port)], {
    cwd: folder,
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve) => child.stdout!.once("data", resolve));
  child.stdout!.on("data", (lines: Buffer) => asked.push(...lines.toString().trim().split("\n")));
  return child;
}

/**
 * Runs a server of the laptop's own on every address it has. It answers `/link` with a page that goes
 * to `/link` at the address `ways` has for it, and `/redirect` with a redirect in the same way.
 */
async function serveHere(ways: Record<string, string>, asked: string[]): Promise<Server> {
  const server = createHttpServer((request, response) => {
    asked.push(request.url!);
    const next = ways[request.url!]! + request.url;
    if (request.url === "/redirect") response.writeHead(302, { location: next });
    else response.setHeader("Content-Type", "text/html");
    response.end(request.url === "/link" ? `<script>location = "${next}"</script>` : "");
  });
  server.on("upgrade", (request, socket) => {
    asked.push(request.url!);
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return server;
}

const connected = (page: Page, id: string) =>
  expect
    .poll(() =>
      page.evaluate(`window.parallax.connectionState(${JSON.stringify(id)}).then((s) => s.status)`),
    )
    .toBe("connected");

const ask = <T>(page: Page, method: string, params: object) =>
  page.evaluate<T>(
    `window.parallax.request("local", ${JSON.stringify(method)}, ${JSON.stringify(params)})
      .then((a) => a.error ? Promise.reject(new Error(a.error.message)) : a.result)`,
  );

/** What `script` gives in the page the side panel's browser shows, or undefined before there's one. */
const inPage = (app: ElectronApplication, script: string) =>
  app.evaluate(async ({ webContents }, script) => {
    const tab = webContents.getAllWebContents().find((c) => c.getType() === "webview");
    return tab?.executeJavaScript(script) as Promise<unknown> | undefined;
  }, script);

/** Whether the page the side panel's browser shows is in the session of a computer's sites. */
const inItsSession = (app: ElectronApplication) =>
  app.evaluate(({ webContents }) => {
    const tab = webContents.getAllWebContents().find((c) => c.getType() === "webview");
    return tab?.session.storagePath?.includes("localhost-");
  });

/** The page's address and text, or undefined while there's none to read. */
const pageText = (app: ElectronApplication) =>
  Promise.race([
    inPage(app, "location.href + ' ' + document.body.innerText").catch(() => undefined),
    // A page that goes away meanwhile never answers.
    new Promise((resolve) => setTimeout(resolve, 1000)),
  ]);

let mini: Launched | undefined;
let laptop: Launched | undefined;
let server: ChildProcess | undefined;
let here: Server | undefined;
test.afterEach(async () => {
  if (test.info().status !== test.info().expectedStatus)
    for (const each of [mini, laptop]) if (each) await printFailure(each);
  server?.kill();
  here?.closeAllConnections();
  here?.close();
  await close(laptop);
  await close(mini);
});

test("a thread on another computer opens that computer's localhost site, until its access ends", async () => {
  const bin = fakeTailscale();
  const remotePort = await freePort();
  process.env["PLXD_REMOTE_PORT"] = String(remotePort);
  mini = await launch("web.json", bin);
  delete process.env["PLXD_REMOTE_PORT"];
  const host = mini.page;
  await connected(host, "local");
  await ask(host, "host/settings/set", { remote: true });
  await ask(host, "accounts/defaults/set", {
    role: "worker",
    account: { kind: "subscription", backend: "fake" },
  });
  // Settings reads the account set above, which New thread then uses.
  await host.getByRole("button", { name: "Profile", exact: true }).click();
  await host.getByRole("menuitem", { name: "Settings" }).click();
  await host.getByRole("button", { name: "Close settings" }).click();
  await host.getByRole("textbox", { name: "Message" }).fill("Add a README");
  await host.getByRole("button", { name: "Send", exact: true }).click();
  await expect(host.getByText("The fake agent is on it.")).toBeVisible();

  // The site runs in the thread's folder on the mini.
  const { threads } = await ask<{ threads: { repo: string }[] }>(host, "thread/list", {});
  const { runs } = await ask<{ runs: { worktreePath: string }[] }>(host, "agent/list", {
    project: threads[0]!.repo,
  });
  const port = await freePort();
  const asked: string[] = [];
  server = await serve(runs[0]!.worktreePath, port, asked);

  await expect
    .poll(() => ask<{ listening: boolean }>(host, "remote/sessions", {}))
    .toMatchObject({ listening: true });
  const { code } = await ask<{ code: string }>(host, "remote/pair", {});
  laptop = await launch("web.json", bin);
  const device = laptop.page;
  await connected(device, "local");
  const target = JSON.stringify({ address: `127.0.0.1:${remotePort}` });
  expect(
    await device.evaluate(`window.parallax.pairLan(${target}, ${JSON.stringify(code)})`),
  ).toBeUndefined();

  // The thread's browser lists the site, and a click opens it.
  await openThread(device, /Add a README/);
  await device.getByRole("button", { name: "Show side panel" }).click();
  await device.getByRole("button", { name: /^Browser/ }).click();
  const listed = device.getByRole("button", { name: `localhost:${port}` });
  await expect(listed).toBeVisible();
  await device.screenshot({ path: test.info().outputPath("list.png") });
  await listed.click();
  await expect
    .poll(() => pageText(laptop!.app))
    .toMatch(new RegExp(`^http://localhost:${port}/ posted 3000000\\s+hello$`));
  await device.screenshot({ path: test.info().outputPath("site.png") });
  // The site answers this one before it has read it.
  const early = `fetch("/early", { method: "POST", body: "x".repeat(5000000) }).then((r) => r.status)`;
  expect(await inPage(laptop.app, early)).toBe(401);

  // Its page reaches nothing of the laptop's own, by any address or name for it.
  const askedHere: string[] = [];
  // A server on every address may print `0.0.0.0` as its own.
  const ways = { "/redirect": `http://localhost:${port}`, "/link": `http://0.0.0.0:${port}` };
  here = await serveHere(ways, askedHere);
  const herePort = (here.address() as AddressInfo).port;
  const lan = Object.values(networkInterfaces())
    .flatMap((held) => held ?? [])
    .find(({ family, internal }) => family === "IPv4" && !internal)!.address;
  const names = ["[::ffff:127.0.0.1]", "localtest.me", lan];
  const tries = names.map((name) => `${name}:${herePort}`);
  const answers = await inPage(
    laptop.app,
    `Promise.all(${JSON.stringify(tries)}.flatMap((at) => [
      fetch("http://" + at + "/fetch", { mode: "no-cors" }).then(() => at, () => "refused"),
      new Promise((done) => {
        const socket = new WebSocket("ws://" + at + "/socket");
        socket.onopen = () => done(at);
        socket.onerror = () => done("refused");
      }),
    ]))`,
  );
  expect(new Set(answers as string[])).toEqual(new Set(["refused"]));
  expect(askedHere).toEqual([]);

  // A web page's link or redirect to localhost opens from the mini, and never asks the laptop first.
  for (const [way, to] of Object.entries(ways)) {
    const address = device.getByRole("combobox", { name: "Address" });
    // Focus shows the whole address, which the text then replaces.
    await address.click();
    await address.fill(`http://${lan}:${herePort}${way}`);
    await address.press("Enter");
    await expect
      .poll(() => pageText(laptop!.app))
      .toMatch(new RegExp(`^${to}${way} posted 3000000\\s+hello$`));
    expect(await inItsSession(laptop.app)).toBe(true);
    await expect.poll(() => asked.filter((url) => url === way)).toHaveLength(1);
  }

  // Revoking the laptop ends its connections to the site.
  const { sessions } = await ask<{ sessions: { id: string }[] }>(host, "remote/sessions", {});
  expect(sessions).toHaveLength(1);
  await host.evaluate(`window.parallax.revokeDevice(${JSON.stringify(sessions[0]!.id)})`);
  await device.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(device.getByRole("alert").filter({ hasText: "isn't connected" })).toBeVisible();
  await device.screenshot({ path: test.info().outputPath("revoked.png") });
});
