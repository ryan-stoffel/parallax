// What the site promises of its own pages: no script but the home page's own file, nothing loaded
// from another origin, nothing collected, and every local link and file resolves. `node --test`.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle } from "../build.mjs";
import { FILES } from "../worker/download.js";

const site = dirname(dirname(fileURLToPath(import.meta.url)));
const pub = join(site, "public");
const files = readdirSync(pub);
const pages = files.filter((name) => name.endsWith(".html"));
const scripts = files.filter((name) => /\.m?js$/.test(name));
const read = (name) => readFileSync(join(pub, name), "utf8");

/** Whether the site serves `path`, as `html_handling` resolves it: `/privacy` is `privacy.html`. The Worker answers a download. */
const served = (path) => path === "/" || Object.keys(FILES).some((system) => path === `/download/${system}`) || existsSync(join(pub, path)) || existsSync(join(pub, `${path}.html`));

test("the store pages exist", () => {
  for (const name of ["privacy.html", "support.html", "delete-account.html", "404.html", "index.html"])
    assert.ok(pages.includes(name), name);
});

test("only the home page runs script, from its own file, and none is inline", () => {
  for (const name of pages) {
    const allowed = name === "index.html" ? '<script type="module" src="/home.js"></script>' : "";
    const html = allowed ? read(name).replace(allowed, "") : read(name);
    if (allowed) assert.notEqual(html, read(name), `${name} runs ${allowed}`);
    assert.doesNotMatch(html, /<script|<style|\sstyle=|\son[a-z]+=|javascript:/i, name);
  }
});

test("the scripts the site serves are what src/ builds, with the licenses beside them", async () => {
  assert.deepEqual(scripts.sort(), ["home.js", "stage.js"]);
  for (const [name, text] of Object.entries(await bundle()))
    assert.ok(read(name) === text, `public/${name} is out of date: run pnpm build`);
});

test("the scripts collect, store, and send nothing, as the privacy policy says", () => {
  const policy = read("privacy.html").replace(/\s+/g, " ");
  assert.match(policy, /They load only this site's own files, and collect and store nothing\./);
  for (const name of readdirSync(join(site, "src"))) {
    const code = readFileSync(join(site, "src", name), "utf8");
    assert.doesNotMatch(
      code,
      /https?:|XMLHttpRequest|WebSocket|EventSource|sendBeacon|cookie|localStorage|sessionStorage|indexedDB|caches|serviceWorker|eval|Function\(|innerHTML|createObjectURL/,
      name,
    );
    // They ask for files by a path on this site, and send nothing with it.
    for (const [, asked] of code.matchAll(/\bfetch\(([^)]*)\)/g)) assert.match(asked, /^`\/models\/[^,]*`$/, `${name} fetches ${asked}`);
    for (const [, path] of code.matchAll(/["'`](\/[a-z][^"'`]*)["'`]/g)) if (!path.includes("${")) assert.ok(served(path), `${name} loads ${path}`);
  }
});

test("with motion reduced, a frame is drawn after any input, or a focus ring on the canvas would not show", async () => {
  globalThis.matchMedia = () => ({ matches: true });
  const { page, still, wake } = await import("../src/shared.js");
  assert.ok(still);
  const target = new EventTarget();
  wake(target);
  for (const type of ["focusin", "focusout", "pointerover", "pointerout", "pointerdown", "pointerup", "keydown", "click"]) {
    page.dirty = false;
    target.dispatchEvent(new Event(type));
    assert.ok(page.dirty, type);
  }
  assert.match(readFileSync(join(site, "src/stage.js"), "utf8"), /^  wake\(document\);$/m);
});

test("the footer's keys take P, L, X, Return in order, and leave everything else alone", async () => {
  const { Code, heard } = await import("../src/code.js");
  const type = (code, keys, start = 0, gap = 200) => keys.map((key, i) => code.take(key, start + i * gap));
  const code = new Code();
  assert.deepEqual(type(code, ["p", "L", "x"]), [false, false, false]);
  assert.equal(code.lit, 3);
  assert.equal(code.take("Enter", 700), true);
  assert.equal(code.lit, 0, "and can be typed again");
  assert.equal(type(code, ["p", "l", "x", "enter"], 5000).at(-1), true);

  type(code, ["p", "l", "k"]);
  assert.equal(code.lit, 0, "a wrong key puts them out");
  type(code, ["p", "l", "p"]);
  assert.equal(code.lit, 1, "a P starts over");
  type(code, ["l", "Shift", "ArrowDown", "x"], 600);
  assert.equal(code.lit, 3, "Shift and the arrows are no try");
  code.tick(1200 + 3001);
  assert.equal(code.lit, 0, "a pause puts them out");
  type(code, ["p", "l", "x"]);
  assert.equal(code.take("Enter", 9000), false, "too late");

  const inside = (match) => ({ closest: (selector) => (selector.split(", ").includes(match) ? {} : null) });
  assert.ok(heard({ key: "p" }, inside("body")));
  assert.ok(heard({ key: "Enter" }, null));
  for (const held of ["repeat", "metaKey", "ctrlKey", "altKey"]) assert.ok(!heard({ key: "p", [held]: true }, null), held);
  assert.ok(!heard({ key: "p" }, inside("input")), "typing in a field");
  assert.ok(!heard({ key: "p" }, inside("dialog")), "in the terminal's dialog");
  assert.ok(heard({ key: "p" }, inside("a")));
  for (const control of ["a", "button"]) assert.ok(!heard({ key: "Enter" }, inside(control)), `Enter belongs to the focused ${control}`);
});

test("the download buttons know each system, and give no file to a phone or an Intel Mac", async () => {
  const { exactly, systemOf } = await import("../src/get.js");
  const agent = (inside, maxTouchPoints = 0) => systemOf({ userAgent: `Mozilla/5.0 (${inside})`, maxTouchPoints });
  assert.equal(agent("Macintosh; Intel Mac OS X 10_15_7"), "mac");
  assert.equal(agent("Macintosh; Intel Mac OS X 10_15_7", 5), "phone", "an iPad");
  assert.equal(agent("iPhone; CPU iPhone OS 26_0 like Mac OS X"), "phone");
  assert.equal(agent("Linux; Android 16; Pixel 10"), "phone");
  assert.equal(agent("Windows NT 10.0; Win64; x64", 10), "windows", "a touch screen");
  assert.equal(agent("X11; Linux x86_64; rv:150.0"), "linux");
  assert.equal(agent("X11; Linux aarch64"), "linux-arm64");
  for (const unknown of ["X11; CrOS x86_64 14541.0.0", "X11; FreeBSD amd64", "X11; Linux armv7l"]) assert.equal(agent(unknown), undefined, unknown);

  assert.equal(exactly("mac", "x86"), "intel");
  assert.equal(exactly("mac", "", "Intel(R) HD Graphics 400, or similar"), "intel");
  for (const known of [["mac", "arm"], ["mac", "", "Apple M1, or similar"], ["mac", "", "WebKit WebGL"], ["mac"]]) assert.equal(exactly(...known), "mac");
  assert.equal(exactly("windows", "arm"), "windows-arm64");
  assert.equal(exactly("linux", "arm"), "linux-arm64");
  assert.equal(exactly("windows", "x86", "Intel"), "windows");
  assert.equal(exactly("phone", "arm"), "phone");
  assert.equal(exactly(undefined, "arm"), undefined);
});

test("the terminal's commands are the README's", () => {
  const readme = readFileSync(join(site, "../README.md"), "utf8");
  const commands = [...read("index.html").matchAll(/<pre\b[^>]*><code>(.*?)<\/code>/g)].map(([, command]) => command);
  assert.equal(commands.length, 2);
  for (const command of commands) assert.ok(readme.includes(`\n${command}\n`), command);
});

test("every model and screen the page asks for is there, and no other", () => {
  const [stage, page] = [read("stage.js"), read("index.html")];
  for (const file of readdirSync(join(pub, "models"))) assert.match(stage, new RegExp(`"${file.split(".")[0]}"|/models/${file}`), file);
  for (const file of readdirSync(join(pub, "screens"))) {
    const name = file.split(".")[0];
    assert.ok(stage.includes(name) || page.includes(name), `nothing shows ${file}`);
  }
  for (const [name] of stage.matchAll(/\b(?:laptop|phone)-[a-z-]+(?=["'`])/g))
    if (name !== "phone-screen") assert.ok(served(`/screens/${name}.avif`), name); // the name of a part of the phone's model
  for (const file of readdirSync(join(pub, "art"))) assert.ok(page.includes(`/art/${file}`), `nothing shows ${file}`);
});

test("stylesheets load only files the site serves", () => {
  for (const name of files.filter((file) => file.endsWith(".css"))) {
    const css = read(name);
    assert.doesNotMatch(css, /@import/, name);
    for (const [, url] of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g))
      assert.ok(/^\/(?!\/)/.test(url) && served(url), `${name} loads ${url}`);
  }
});

test("pages load only their own files, and every local link resolves", () => {
  for (const name of pages) {
    const html = read(name);
    for (const [tag, element] of html.matchAll(/<(\w+)\b[^>]*>/g)) {
      for (const [, url] of tag.matchAll(/\s(?:src|srcset|href)="([^"]*)"/g)) {
        // A link may leave the site. Anything the page loads may not.
        if (element === "a" && /^(https:\/\/|mailto:)/.test(url)) continue;
        if (url.startsWith("#")) {
          assert.ok(html.includes(`id="${url.slice(1)}"`), `${name} points at ${url}, which it doesn't have`);
          continue;
        }
        assert.ok(url.startsWith("/") && !url.startsWith("//"), `${name} loads ${url} from another origin`);
        assert.ok(served(url.split("#")[0]), `${name} points at ${url}, which the site doesn't serve`);
      }
    }
  }
});

test("every email address is marked so Cloudflare doesn't rewrite it", () => {
  // Cloudflare's Email Address Obfuscation, on by default, replaces an address with
  // "[email protected]" and a script to decode it, which the CSP blocks.
  for (const name of pages) {
    const html = read(name).replace(/<!--email_off-->.*?<!--\/email_off-->/g, "");
    assert.doesNotMatch(html, /mailto:|\w@\w/, name);
  }
});

test("the headers apply to every path and allow no other origin", () => {
  const headers = read("_headers");
  assert.match(headers, /^\/\*$/m);
  const csp = headers.match(/Content-Security-Policy: (.*)/)?.[1] ?? "";
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /connect-src 'self';/);
  assert.doesNotMatch(csp, /https?:|\*|unsafe|blob:|data:/);
});
