// What the site promises of its own pages: no script but the site's own files, nothing loaded from
// another origin, nothing collected, and every local link and file resolves. `node --test`.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, draft } from "../build.mjs";
import { footer, head, header } from "../parts.mjs";
import { FILES } from "../worker/download.js";

const site = dirname(dirname(fileURLToPath(import.meta.url)));
const pub = join(site, "public");
const files = readdirSync(pub);
const pages = files.filter((name) => name.endsWith(".html") && name !== "docs.html");
const scripts = files.filter((name) => /\.m?js$/.test(name));
const read = (name) => readFileSync(join(pub, name), "utf8");

/** The pages docs-build/ makes, which test/docs.test.mjs has more on. */
const docs = files.includes("docs") ? readdirSync(join(pub, "docs"), { recursive: true }).filter((name) => name.endsWith(".html")).map((name) => `docs/${name}`) : [];
if (files.includes("docs.html")) docs.push("docs.html");
/** The docs that other pages link to, until their text is in (PLX-1948). This goes when `draft` in build.mjs does. */
const UNWRITTEN = new Set(draft && !docs.length ? ["/docs", "/docs/start/install", "/docs/computers/connect", "/docs/help", "/docs/help/connect"] : []);

/** Whether the site serves `path`, as `html_handling` resolves it: `/privacy` is `privacy.html`. The Worker answers a download. */
const served = (path) => path === "/" || path === "/counts" || UNWRITTEN.has(path) || Object.keys(FILES).some((system) => path === `/download/${system}`) || existsSync(join(pub, path)) || existsSync(join(pub, `${path}.html`));

test("the store pages exist", () => {
  for (const name of ["privacy.html", "support.html", "delete-account.html", "404.html", "index.html", "download.html", "licenses.html"])
    assert.ok(pages.includes(name), name);
});

test("a page runs site.js, the home page home.js too, a long page read.js, the docs docs.js, and none is inline", () => {
  for (const name of [...pages, ...docs]) {
    let html = read(name);
    const own = name === "index.html" ? ["home"] : docs.includes(name) ? ["docs"] : html.includes('class="contents"') ? ["read"] : [];
    for (const file of ["site", ...own]) {
      const script = `<script type="module" src="/${file}.js"></script>`;
      assert.ok(html.includes(script), `${name} runs ${script}`);
      html = html.replace(script, "");
    }
    assert.doesNotMatch(html, /<script|<style|\sstyle=|\son[a-z]+=|javascript:/i, name);
  }
});

test("the scripts are what src/ builds, and each page has the shared parts as they are now", async () => {
  assert.deepEqual(scripts.sort(), ["docs.js", "home.js", "read.js", "site.js", "stage.js"]);
  const built = await bundle();
  assert.deepEqual(docs.filter((name) => !(name in built)), [], "a page whose text is gone");
  for (const [name, text] of Object.entries(built))
    assert.ok(read(name) === text, `public/${name} is out of date: run pnpm build`);
});

test("the scripts collect, store, and send nothing, as the privacy policy says", () => {
  const policy = read("privacy.html").replace(/\s+/g, " ");
  assert.match(policy, /They load only from this site, and collect and store nothing\./);
  for (const name of readdirSync(join(site, "src"))) {
    const code = readFileSync(join(site, "src", name), "utf8");
    assert.doesNotMatch(
      code,
      /https?:|XMLHttpRequest|WebSocket|EventSource|sendBeacon|cookie|localStorage|sessionStorage|indexedDB|caches|serviceWorker|eval|Function\(|innerHTML|createObjectURL/,
      name,
    );
    // They ask for files by a path on this site, and send nothing with it.
    for (const [, asked] of code.matchAll(/\bfetch\(([^)]*)\)/g)) assert.match(asked, /^(`\/models\/[^,]*`|"\/counts", \{ cache \}|"\/docs\/search\.json")$/, `${name} fetches ${asked}`);
    for (const [, path] of code.matchAll(/["'`](\/[a-z][^"'`]*)["'`]/g)) if (!path.includes("${") && !(path.startsWith("/docs/") && !docs.length)) assert.ok(served(path), `${name} loads ${path}`);
  }
});

globalThis.matchMedia = () => ({ matches: true, addEventListener() {} }); // src/ asks for it as it loads

test("with motion reduced, a frame is drawn after any input, or a focus ring on the canvas would not show", async () => {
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

test("a command that sets up another computer installs the nightly, as the site's download does", () => {
  const commands = pages.flatMap((name) => [...read(name).replace(/<[^>]+>/g, "").matchAll(/npx plx-cli (?:connect|setup|add).{0,20}/g)].map(([command]) => command));
  assert.ok(commands.length);
  for (const command of commands) assert.match(command, /^npx plx-cli \w+ --channel nightly\b/);
});

test("every model and screen the page asks for is there, and no other", () => {
  const [stage, page] = [read("stage.js"), read("index.html") + readFileSync(join(site, "docs-build/home.mjs"), "utf8")];
  for (const file of readdirSync(join(pub, "models"))) assert.match(stage, new RegExp(`"${file.split(".")[0]}"|/models/${file}`), file);
  for (const file of readdirSync(join(pub, "screens"))) {
    const name = file.split(".")[0];
    assert.ok(stage.includes(name) || page.includes(name), `nothing shows ${file}`);
  }
  for (const [name] of stage.matchAll(/\b(?:laptop|phone)-[a-z-]+(?=["'`])/g))
    if (name !== "phone-screen") assert.ok(served(`/screens/${name}.avif`), name); // the name of a part of the phone's model
  for (const file of readdirSync(join(pub, "art"))) assert.ok(page.includes(`/art/${file}`), `nothing shows ${file}`);
});

test("each reading page has a picture of its own at its head, and no 3D", () => {
  const seen = pages.filter((name) => name !== "index.html").map((name) => {
    const [, picture] = /<img class="piece[^"]*" src="\/pieces\/([^"]+)"/.exec(read(name)) ?? [];
    assert.ok(picture, name);
    assert.doesNotMatch(read(name), /stage\.js|home\.js|\/models\//, name);
    return picture;
  });
  assert.deepEqual(seen.sort(), readdirSync(join(pub, "pieces")).sort());
  for (const picture of seen) assert.ok(statSync(join(pub, "pieces", picture)).size < 40_000, `${picture} is small`);
});

test("a long page lists its own sections, and the list needs no script", () => {
  for (const name of ["privacy.html", "delete-account.html"]) {
    const [nav] = /<nav class="contents".*?<\/nav>/s.exec(read(name));
    const listed = [...nav.matchAll(/<a href="#([^"]+)">(.*?)<\/a>/g)].map(([, id, title]) => `<h2 id="${id}">${title}</h2>`);
    assert.deepEqual(listed, read(name).match(/<h2 id=.*?<\/h2>/g), name);
    assert.match(nav, /<details>\s*<summary>/, "the browser opens it on a phone");
  }
});

test("the contents list marks the section being read", async () => {
  const { reading } = await import("../src/read.js");
  assert.equal(reading([500, 900, 1400], false), 0, "above the first");
  assert.equal(reading([-300, 32, 180], false), 1, "a short section that a link led to, not the next one");
  assert.equal(reading([-900, -400, 300], false), 1);
  assert.equal(reading([-900, 300, 600], true), 2, "the page's end");
  assert.equal(reading([-900, 300, 600], true, 1), 1, "at the end, the one asked for");
  assert.equal(reading([-900, 300, 600], true, 0), 2, "unless it is long gone");
});

test("the addresses that the stores, the phone app, and other pages link to are still there", () => {
  const ids = {
    "privacy.html": "who yours account relay relay-stores logs push phone desktop browser browser-trust browser-storage guests browser-cloudflare other use processors retention delete security children rights gdpr ccpa changes contact",
    "support.html": "guides problem contact account security",
    "delete-account.html": "phone desktop web deleted kept",
  };
  for (const [name, list] of Object.entries(ids)) for (const id of list.split(" ")) assert.ok(read(name).includes(` id="${id}"`), `${name}#${id}`);
});

test("the header has Docs, Support, Privacy, and GitHub, marks where you are, and works without script", () => {
  const links = (html) => [...html.matchAll(/<a\b[^>]*href="([^"]*)"([^>]*)>/g)].map(([, href, rest]) => [href, /aria-current="(\w+)"/.exec(rest)?.[1]]);
  const at = (path) => links(header(path)).filter(([href]) => ["/docs", "/support", "/privacy"].includes(href)).map(([, now]) => now);
  assert.deepEqual(links(header("/")).map(([href]) => href), ["#main", "/", "/docs", "/support", "/privacy", "https://github.com/ryan-stoffel/parallax"]);
  assert.deepEqual(at("/privacy"), [undefined, undefined, "page"]);
  assert.deepEqual(at("/docs"), ["page", undefined, undefined]);
  assert.deepEqual(at("/docs/connect/guide"), ["true", undefined, undefined], "a page in a section marks the section");
  assert.deepEqual(at("/"), [undefined, undefined, undefined]);
  assert.deepEqual(at(undefined), [undefined, undefined, undefined], "the 404 page has no address");
  // The browser opens the menu on a phone by itself, and the numbers aren't there until they are known.
  assert.match(header("/"), /<nav id="menu"[^>]* popover>/);
  assert.match(header("/"), /<button[^>]* popovertarget="menu"/);
  assert.match(header("/"), /<span class="tally" aria-hidden="true" hidden>/);
  assert.doesNotMatch(header("/").replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]*>/g, ""), /\d/, "no number is written into it");
  for (const name of pages) {
    const html = read(name);
    assert.ok(html.includes(`<!--head-->${head}<!--/head-->`), name);
    assert.equal(html.match(/ id="main"/g)?.length, 1, `${name} has a place for the skip link`);
    assert.equal(html.match(/<header\b/g).length + html.match(/<footer\b/g).length, 2, name);
  }
  assert.ok(footer("/").includes('id="board"') && !footer("/privacy").includes('id="board"'), "only the home page has the keyboard");
});

test("the GitHub button's numbers are short to see and whole to hear, and never too large", async () => {
  const { said, short } = await import("../src/site.js");
  const shown = { 0: "0", 4: "4", 999: "999", 1000: "1k", 1099: "1k", 1234: "1.2k", 9999: "9.9k", 10_000: "10k", 12_345: "12k", 999_999: "999k", 1_000_000: "1M", 1_260_000: "1.2M" };
  for (const [count, text] of Object.entries(shown)) assert.equal(short(Number(count)), text);
  assert.equal(said({ stars: 4, forks: 1 }), "4 stars, 1 fork");
  assert.equal(said({ stars: 1, forks: 12_345 }), "1 star, 12,345 forks");
});

test("an open page asks for the counts less and less often", async () => {
  const { waits } = await import("../src/site.js");
  assert.deepEqual([1, 2, 3, 4, 5, 6, 200].map((asks) => waits(asks) / 60_000), [1, 2, 4, 8, 10, 10, 10]);
  let day = 0;
  for (let time = 0; time < 86_400_000; time += waits(day)) day++;
  assert.equal(day, 147, "from one visible all day");
});

test("the licenses cover the font, and are the same in both places", () => {
  const [text, page] = [read("licenses.txt"), read("licenses.html")];
  assert.ok(text.includes(read("OFL.txt").trim()), "the font's license is there whole");
  for (const name of ["three.js", "react-3d-mockups", "Sora", "LobeHub", "Simple Icons", "Inter", "Codicons", "Natural Earth"]) assert.ok(text.includes(name) && page.includes(name), name);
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
  for (const name of [...pages, ...docs]) {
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
  for (const name of [...pages, ...docs]) {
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
