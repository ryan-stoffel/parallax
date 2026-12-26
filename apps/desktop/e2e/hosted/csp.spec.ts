/// <reference lib="dom" />
// The functions page.evaluate runs are the page's, so they see the DOM.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:https";
import { connect, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

import {
  _electron,
  expect,
  test,
  type ConsoleMessage,
  type ElectronApplication,
  type Page,
  type Worker,
} from "@playwright/test";

import { HOSTED_BUILDS, hostedCsp } from "../../src/renderer/hosted/builds";
import { stopServe } from "../launch";

// The hosted browser client against its own CSP (0108, PLX-1657): the staging build from
// web/dist-staging, served at its real origin through Playwright's routes with its real CSP meta
// tag, in Electron's Chromium (as web.spec.ts). The relay is a routed WebSocket that carries the
// page's pinned TLS to a fake-backend plxd's listener, as packages/relay-tls's test does, so the
// app runs as it would through Parallax Relay. The page opens a thread with a KaTeX formula, a
// video, and a PDF (pdf.js's worker), a pull request whose author has an avatar, and a color
// theme, and no CSP violation may happen. Every other request is aborted, so nothing leaves. A
// guest link's page loads the same way, as far as its Open button (PLX-1828).

const desktop = path.join(import.meta.dirname, "../..");
const plxd = process.env["PLXD_PATH"] ?? path.join(desktop, "../../target/debug/plxd");
const site = path.join(desktop, "../../web/dist-staging");
const build = HOSTED_BUILDS.staging;
const PR = "https://github.com/me/app/pull/1";
/** The two pages' files, by the path the Worker serves each at (web/builds.mjs). */
const pages: Record<string, string> = { "/": "index.html", "/g": "guest.html" };

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

// What `gh api graphql` answers for the pull request: its author has an avatar on GitHub, and its
// body has an image there.
const graphql = JSON.stringify({
  data: {
    viewer: { login: "me" },
    repository: {
      mergeCommitAllowed: false,
      squashMergeAllowed: true,
      rebaseMergeAllowed: true,
      pullRequest: {
        number: 1,
        url: PR,
        title: "Add a README",
        body: "Adds a README.\n\n![Screenshot](https://github.com/me/app/assets/shot.png)",
        state: "OPEN",
        isDraft: false,
        updatedAt: "2026-11-30T12:00:00Z",
        mergedAt: null,
        author: { login: "octocat", avatarUrl: "https://avatars.githubusercontent.com/u/583231" },
        baseRefName: "main",
        headRefName: "parallax/readme",
        headRefOid: "abc123",
        headRepository: { nameWithOwner: "me/app" },
        mergeable: "MERGEABLE",
        mergeStateStatus: "CLEAN",
        reviewDecision: null,
        changedFiles: 1,
        additions: 3,
        deletions: 0,
        commits: {
          nodes: [
            {
              commit: {
                checkSuites: { pageInfo: { hasNextPage: false }, nodes: [] },
                statusCheckRollup: { contexts: { nodes: [] } },
              },
            },
          ],
        },
        comments: { nodes: [] },
        reviews: { nodes: [] },
        reviewThreads: { nodes: [] },
      },
    },
  },
});

/** A port nothing listens on now, for plxd's remote listener. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

let dataDir: string;
let attach: ChildProcessWithoutNullStreams;
let call: (method: string, params: object) => Promise<Record<string, any>>;
let port: number;
let hostId: string;
let browser: ElectronApplication;
let page: Page;
/** Every CSP violation the page or a worker reported. */
const violations: string[] = [];
/** The page's workers, whose own violation events are read at the end. */
const workers: Worker[] = [];

test.beforeAll(async () => {
  if (!existsSync(path.join(site, "index.html")))
    throw new Error(`no hosted build at ${site}; run pnpm build:hosted staging`);
  dataDir = mkdtempSync(path.join(tmpdir(), "parallax-e2e-hosted-"));
  // A tailscale that finds no tailnet, and a gh that answers for the one pull request.
  const bin = path.join(dataDir, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "tailscale"), "#!/bin/sh\nexit 1\n");
  writeFileSync(path.join(dataDir, "graphql.json"), graphql);
  writeFileSync(
    path.join(bin, "gh"),
    `#!/bin/sh
case "$1 $2" in
  'api graphql')
    case "$*" in
      *behindBy*) echo '{"data":{"repository":{"ref":{"compare":{"behindBy":0}}}}}' ;;
      *) cat '${path.join(dataDir, "graphql.json")}' ;;
    esac ;;
  'pr diff') printf 'diff --git a/README.md b/README.md\\n' ;;
  *) exit 1 ;;
esac
`,
  );
  for (const name of ["tailscale", "gh"]) chmodSync(path.join(bin, name), 0o755);
  port = await freePort();
  attach = spawn(plxd, ["attach"], {
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env["PATH"] ?? ""}`,
      PLXD_DATA_DIR: dataDir,
      PLXD_FAKE_BACKEND: path.join(import.meta.dirname, "csp.json"),
      PLXD_REMOTE_PORT: String(port),
    },
  });
  const waiting = new Map<number, (message: Record<string, any>) => void>();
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
  await call("initialize", {
    protocol: { min: 1, max: 1 },
    client: { name: "e2e", version: "0" },
    capabilities: {},
  });
  await call("host/settings/set", { remote: true, remoteWeb: true });
  await call("accounts/defaults/set", {
    role: "worker",
    account: { kind: "subscription", backend: "fake" },
  });
  await expect
    .poll(async () => (await call("remote/sessions", {}))["result"])
    .toMatchObject({ listening: true });
  hostId = (await call("relay/id", {}))["result"].hostId;

  const env: NodeJS.ProcessEnv = { ...process.env, PLX_WEB_URL: "about:blank" };
  delete env["ELECTRON_RUN_AS_NODE"];
  browser = await _electron.launch({
    args: [
      path.join(import.meta.dirname, "../browser.cjs"),
      `--user-data-dir=${mkdtempSync(path.join(tmpdir(), "parallax-e2e-hosted-browser-"))}`,
    ],
    env: env as Record<string, string>,
  });
  page = await browser.firstWindow();
  // Chromium logs each refusal. Its note that a meta tag can't carry `frame-ancestors` isn't one:
  // the Worker's header does (0108).
  const refusal = (message: ConsoleMessage) => {
    if (/Refused to|violates the following Content Security Policy/.test(message.text()))
      violations.push(message.text());
  };
  page.on("console", refusal);
  // A worker has its own console and its own violation events. Its listener starts once Playwright
  // sees the worker, so a refusal while its script first runs shows only on its console.
  page.on("worker", (worker) => {
    workers.push(worker);
    worker.on("console", refusal);
    void worker
      .evaluate(() => {
        const scope = self as unknown as { refused: string[] };
        scope.refused = [];
        self.addEventListener("securitypolicyviolation", (e) =>
          scope.refused.push(`worker ${e.effectiveDirective} refused ${e.blockedURI}`),
        );
      })
      .catch(() => {});
  });
  const context = browser.context();
  await context.exposeFunction("reportViolation", (v: string) => violations.push(v));
  await context.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (e) =>
      (window as unknown as { reportViolation(v: string): void }).reportViolation(
        `${e.effectiveDirective} refused ${e.blockedURI} "${e.sample}" at ${e.sourceFile}:${e.lineNumber}`,
      ),
    ),
  );
  // Nothing reaches the network: the client's files, the relay, and plxd are all routed here.
  await context.route("**/*", (route) => route.abort());
  await context.route(`${build.origin}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    const name = pages[pathname] ?? pathname.slice(1);
    const file = path.join(site, name);
    if (!file.startsWith(site) || !existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({
      body: readFileSync(file),
      contentType: types[path.extname(file)] ?? "application/octet-stream",
    });
  });
  const cors = { "Access-Control-Allow-Origin": build.origin };
  await context.route(`${build.relay}/v1/hosts/*/tickets`, (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({
          status: 204,
          headers: {
            ...cors,
            "Access-Control-Allow-Methods": "POST",
            "Access-Control-Allow-Headers": "authorization",
          },
        })
      : route.fulfill({ headers: cors, json: { ticket: "ticket" } }),
  );
  // The relay's stream: binary frames to and from plxd's listener, after `ready`.
  await context.routeWebSocket(/\/v1\/hosts\/[^/]+\/connect/, (ws) => {
    const tcp = connect(port, "127.0.0.1");
    const queued: Buffer[] = [];
    tcp.on("connect", () => queued.splice(0).forEach((bytes) => tcp.write(bytes)));
    ws.onMessage((data) => {
      if (typeof data === "string") return;
      if (tcp.connecting) queued.push(data);
      else tcp.write(data);
    });
    tcp.on("data", (data) => ws.send(data));
    tcp.on("close", () => ws.close());
    tcp.on("error", () => ws.close());
    ws.onClose(() => tcp.end());
    ws.send("ready");
  });
});

test.afterAll(async () => {
  await browser?.close();
  attach?.kill();
  if (dataDir) await stopServe(dataDir);
});

/** A one-second WebM, recorded from a canvas in a page with no CSP. */
async function recordClip(): Promise<Buffer> {
  const base64 = await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 48 });
    const ctx = canvas.getContext("2d")!;
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: "video/webm" });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    const stopped = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start();
    for (let frame = 0; frame < 30; frame++) {
      ctx.fillStyle = `hsl(${frame * 12} 70% 50%)`;
      ctx.fillRect(0, 0, 64, 48);
      await new Promise((resolve) => setTimeout(resolve, 33));
    }
    recorder.stop();
    await stopped;
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    return btoa(String.fromCharCode(...bytes));
  });
  return Buffer.from(base64, "base64");
}

/** A one-page PDF that says "Notes". */
function pdf(): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "<< /Length 36 >>\nstream\nBT /F1 24 Tf 20 40 Td (Notes) Tj ET\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let text = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = text.length;
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) text += `${String(at).padStart(10, "0")} 00000 n \n`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, "latin1");
}

/**
 * Signs this browser in as the hosted client keeps a computer it confirmed: its own DPoP key, a
 * session for it from plxd (paired with a code, as plxd's web client is, since no Clerk runs
 * here), and a token the routed relay takes.
 */
async function signIn(): Promise<void> {
  await page.goto(`${build.origin}/`);
  // The policy in force is exactly the build's, so a missing or changed tag fails here.
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
    "content",
    hostedCsp(build),
  );
  // The first load makes the key and asks for a link from a device the user already uses.
  const keyed = () =>
    page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const open = indexedDB.open("parallax-hosted", 1);
          open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains("kept")) return resolve(false);
            const get = db.transaction("kept").objectStore("kept").get("kept");
            get.onsuccess = () => resolve(!!get.result);
          };
        }),
    );
  await expect.poll(keyed).toBe(true);
  const url = `https://127.0.0.1:${port}/api/pair/browser`;
  // An ES256 DPoP proof from the kept key, as hosted/crypto.ts makes one.
  const proof = await page.evaluate(
    (url) =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open("parallax-hosted", 1);
        open.onsuccess = () => {
          const get = open.result.transaction("kept").objectStore("kept").get("kept");
          get.onsuccess = async () => {
            const key = (get.result as { key: CryptoKeyPair }).key;
            const b64 = (bytes: ArrayBuffer | Uint8Array) =>
              btoa(String.fromCharCode(...new Uint8Array(bytes)))
                .replaceAll("+", "-")
                .replaceAll("/", "_")
                .replace(/=+$/, "");
            const part = (value: object) => b64(new TextEncoder().encode(JSON.stringify(value)));
            const { kty, crv, x, y } = await crypto.subtle.exportKey("jwk", key.publicKey);
            const head = part({ typ: "dpop+jwt", alg: "ES256", jwk: { kty, crv, x, y } });
            const claims = part({
              htm: "POST",
              htu: url,
              jti: crypto.randomUUID(),
              iat: Math.floor(Date.now() / 1000),
            });
            const signature = await crypto.subtle.sign(
              { name: "ECDSA", hash: "SHA-256" },
              key.privateKey,
              new TextEncoder().encode(`${head}.${claims}`),
            );
            resolve(`${head}.${claims}.${b64(signature)}`);
          };
        };
      }),
    url,
  );
  const { code } = (await call("remote/pair", {}))["result"];
  const body = JSON.stringify({ code, clientLabel: "Hosted CSP test" });
  const session = await new Promise<string>((resolve, reject) => {
    const sent = request(
      url,
      {
        method: "POST",
        rejectUnauthorized: false,
        headers: { DPoP: proof, "Content-Type": "application/json" },
      },
      (answer) => {
        let text = "";
        answer.on("data", (chunk) => (text += chunk));
        answer.on("end", () => {
          const token = (JSON.parse(text) as { accessToken?: string }).accessToken;
          if (token) resolve(token);
          else reject(new Error(`plxd didn't pair: ${answer.statusCode} ${text}`));
        });
      },
    );
    sent.on("error", reject);
    sent.end(body);
  });
  await page.evaluate(
    ({ hostId, session }) =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open("parallax-hosted", 1);
        open.onsuccess = () => {
          const store = open.result.transaction("kept", "readwrite").objectStore("kept");
          const get = store.get("kept");
          get.onsuccess = () => {
            const now = Date.now();
            const kept = {
              ...get.result,
              token: { token: "relay-token", issuedAt: now, expiresAt: now + 3_600_000 },
              hosts: { [hostId]: { name: "Test computer", session } },
            };
            store.put(kept, "kept").onsuccess = () => resolve();
          };
        };
      }),
    { hostId, session },
  );
}

test("the hosted client runs under its own CSP with nothing refused", async () => {
  const clip = await recordClip();
  await signIn();
  await page.reload();
  const state = `window.parallax?.connectionState("local").then((s) => s.status)`;
  await expect.poll(() => page.evaluate(state).catch(() => "loading")).toBe("connected");

  // A thread: a KaTeX formula, a pull request, then a video and a PDF.
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await page.getByRole("button", { name: "New thread", exact: true }).first().click();
  await page.getByRole("dialog", { name: "New thread in" }).getByRole("option").first().click();
  await box.fill("Explain it");
  await box.press("Enter");
  const transcript = page.getByRole("log", { name: "Transcript" });
  await expect(transcript.locator(".katex").first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("hosted-katex.png") });
  // echoCwd's line, the thread's folder, is in the turn's folded work.
  await transcript.getByText("Worked briefly").first().click();
  const folder = transcript.getByText(/^\//).first();
  await expect(folder).toBeVisible();
  const cwd = (await folder.innerText()).trim();
  writeFileSync(path.join(cwd, "clip.webm"), clip);
  writeFileSync(path.join(cwd, "notes.pdf"), pdf());
  await box.fill("Show them");
  await box.press("Enter");
  const video = transcript.locator("video");
  await expect(video).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
  // The PDF's thumbnail, drawn by pdf.js's worker, which loads from the client's own origin.
  await expect(transcript.locator("canvas").first()).toBeVisible();
  expect(page.workers().map((w) => w.url())).toContainEqual(
    expect.stringMatching(new RegExp(`^${build.origin}/assets/pdf\\.worker`)),
  );
  await page.screenshot({ path: test.info().outputPath("hosted-thread.png") });

  // The pull request: its author's initial, no avatar, and its body's image as a link.
  await page.getByRole("button", { name: "Show side panel" }).click();
  await page.getByRole("button", { name: /^Pull requests/ }).click();
  await page.getByRole("list", { name: "Pull requests" }).getByText("Add a README").click();
  await expect(page.locator("span[aria-hidden]", { hasText: /^o$/ }).first()).toBeVisible();
  await expect(page.locator('img[src*="github"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Screenshot" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("hosted-pull-request.png") });

  // A color theme from Settings › Appearance, which offers no Open VSX here: the dark one, with
  // its accent changed, which the theme's run-time stylesheet sets.
  await page.keyboard.press("ControlOrMeta+Comma");
  await page.getByRole("button", { name: "Appearance" }).click();
  await expect(page.getByRole("button", { name: "Add theme" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Dark theme:/ }).click();
  await expect(page.getByRole("menu", { name: "Dark theme" })).toBeVisible();
  await expect(page.getByText("Add a theme from Open VSX…")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Use the dark theme" }).click();
  const colors = page.getByRole("region", { name: "Colors" });
  await colors.getByText("Dark", { exact: true }).click();
  await colors.getByRole("textbox", { name: "Accent" }).fill("#e0457b");
  const accent = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent"));
  await expect.poll(accent).toBe("#e0457b");
  await page.screenshot({ path: test.info().outputPath("hosted-theme.png") });

  // pdf.js's worker, at least, is still running and was listening.
  let listening = 0;
  for (const worker of workers) {
    const refused = await worker
      .evaluate(() => (self as unknown as { refused?: string[] }).refused)
      .catch(() => undefined);
    if (refused) listening++;
    violations.push(...(refused ?? []));
  }
  expect(listening).toBeGreaterThan(0);
  expect(violations).toEqual([]);
});

/** A guest link's address. Until Open is clicked, only its shape is checked. */
const guestLink = `${build.origin}/g#${[43, 22, 43].map((length) => "A".repeat(length)).join(".")}`;
const transcriptFile = /\/assets\/AgentChat-[^/]+\.js$/;

test("a guest link's page shows Open without the transcript's code, then runs it", async () => {
  // Held back, so Open has to show without it.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let asked = 0;
  await page.route(transcriptFile, async (route) => {
    asked++;
    await held;
    await route.fallback();
  });
  await page.goto(guestLink, { waitUntil: "commit" });
  await expect(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
    "content",
    hostedCsp(build),
  );
  await page.screenshot({ path: test.info().outputPath("hosted-guest.png") });

  // Running it is what asks for the Markdown parser.
  const parser = page.waitForRequest(/\/assets\/md4c-/);
  release();
  await parser;
  expect(asked).toBe(1);
  expect(violations).toEqual([]);
});

test("a guest link's page never runs a transcript file that doesn't match its hash", async () => {
  await page.route(transcriptFile, (route) =>
    route.fulfill({ contentType: "text/javascript", body: "globalThis.changed = true;" }),
  );
  // The browser refuses the file before the page's script runs. An import alone would then fetch it
  // again, with no hash to match.
  const refused = page.waitForEvent("console", (message) => /integrity/.test(message.text()));
  await page.route(/\/assets\/guest-[^/]+\.js$/, async (route) => {
    await refused;
    await route.fallback();
  });
  const failed = page.waitForEvent("console", (message) =>
    message.text().includes("The guest transcript didn't load"),
  );
  // Going to the address it already has would load nothing.
  await page.goto("about:blank");
  await page.goto(guestLink, { waitUntil: "commit" });
  await failed;
  expect(await page.evaluate(() => "changed" in globalThis)).toBe(false);
});
