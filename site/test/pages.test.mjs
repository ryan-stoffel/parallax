// What the site promises of its own pages: no script but the site's own files and Cloudflare's Web
// Analytics, nothing else loaded from another origin, nothing collected by the site's own, and every local
// link and file resolves. `node --test`.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";
import { bundle } from "../build.mjs";
import { footer, head, header, VISITS, visited } from "../parts.mjs";
import { FILES } from "../worker/download.js";

const site = dirname(dirname(fileURLToPath(import.meta.url)));
const pub = join(site, "public");
const files = readdirSync(pub);
const pages = files.filter((name) => name.endsWith(".html") && name !== "docs.html");
const read = (name) => readFileSync(join(pub, name), "utf8");
/** What the build puts in public/assets, each with a hash in its name, by the plain name: `art/hero.webp`. */
const HASHED = /\.([A-Za-z0-9]{8})(?=\.\w+$)/;
const assets = readdirSync(join(pub, "assets"), { recursive: true }).map((name) => name.replaceAll("\\", "/")).filter((name) => statSync(join(pub, "assets", name)).isFile());
const plain = (name) => name.replace(HASHED, "");
const scripts = [...files, ...assets].filter((name) => /\.m?js$/.test(name));
const stylesheets = [...files, ...assets.map((name) => `assets/${name}`)].filter((name) => name.endsWith(".css"));
const at = (name) => {
  const found = assets.filter((file) => plain(file) === name);
  assert.equal(found.length, 1, `one ${name}`);
  return `/assets/${found[0]}`;
};
const inside = (folder) => assets.map(plain).filter((name) => name.startsWith(`${folder}/`)).map((name) => name.slice(folder.length + 1));

/** A page without Cloudflare's Web Analytics, the one thing it may load from elsewhere. A test below has which pages have it. */
const own = (html) => html.replace(VISITS, "");

/** The pages docs-build/ makes, which test/docs.test.mjs has more on. */
const docs = ["docs.html", ...readdirSync(join(pub, "docs"), { recursive: true }).filter((name) => name.endsWith(".html")).map((name) => `docs/${name}`)];

/** The address of a page of public/, as the build gives it to parts.mjs. The 404 page has none. */
const address = (name) => (name === "index.html" ? "/" : name === "404.html" ? undefined : `/${name.slice(0, -5)}`);

/** Whether the site serves `path`, as `html_handling` resolves it: `/privacy` is `privacy.html`. The Worker answers a download. */
const served = (path) => path === "/" || path === "/counts" || Object.keys(FILES).some((system) => path === `/download/${system}`) || existsSync(join(pub, path)) || existsSync(join(pub, `${path}.html`));

test("the store pages exist", () => {
  for (const name of ["privacy.html", "support.html", "delete-account.html", "404.html", "index.html", "download.html", "licenses.html"])
    assert.ok(pages.includes(name), name);
});

test("a page runs site.js, the home page home.js too, a long page read.js, the docs docs.js, and none is inline", () => {
  for (const name of [...pages, ...docs]) {
    let html = own(read(name));
    const more = name === "index.html" ? ["home"] : docs.includes(name) ? ["docs"] : html.includes('class="contents"') ? ["read"] : [];
    for (const file of ["site", ...more]) {
      const script = `<script type="module" src="${at(`${file}.js`)}"></script>`;
      assert.ok(html.includes(script), `${name} runs ${script}`);
      html = html.replace(script, "");
    }
    assert.doesNotMatch(html, /<script|<style|\sstyle=|\son[a-z]+=|javascript:/i, name);
  }
});

test("the scripts are what src/ builds, and each page has the shared parts as they are now", async () => {
  const scenes = ["board", "cable", "cards", "deck", "desk", "globe", "hero", "install", "relay", "sky", "things"];
  assert.deepEqual(scripts.map(plain).filter((name) => name !== "chunk.js").sort(), ["docs", "home", "read", "site", "stage", ...scenes].map((name) => `${name}.js`).sort());
  const built = await bundle();
  assert.deepEqual(docs.filter((name) => !(name in built)), [], "a page whose text is gone");
  assert.deepEqual(assets.filter((name) => !(`assets/${name}` in built)), [], "a file that nothing makes");
  for (const [name, body] of Object.entries(built))
    assert.ok(readFileSync(join(pub, name)).equals(Buffer.from(body)), `public/${name} is out of date: run pnpm build`);
});

test("the scripts collect, store, and send nothing, as the privacy policy says", () => {
  const policy = read("privacy.html").replace(/\s+/g, " ");
  assert.match(policy, /Our own scripts load only from this site, and collect and store nothing\./);
  for (const name of readdirSync(join(site, "src"))) {
    const code = readFileSync(join(site, "src", name), "utf8");
    assert.doesNotMatch(
      code,
      /https?:|XMLHttpRequest|WebSocket|EventSource|sendBeacon|cookie|localStorage|sessionStorage|indexedDB|caches|serviceWorker|eval|Function\(|innerHTML|createObjectURL/,
      name,
    );
    // They ask for files by a path on this site, and send nothing with it.
    for (const [, asked] of code.matchAll(/\bfetch\(([^)]*)\)/g)) assert.match(asked, /^(files\[(`\$\{name\}\.bin`|"land\.bin"|"search\.json")\]|"\/counts", \{ cache \})$/, `${name} fetches ${asked}`);
    for (const [, path] of code.matchAll(/["'`](\/[a-z][^"'`]*)["'`]/g)) if (!path.includes("${")) assert.ok(served(path), `${name} loads ${path}`);
    // Nor do they bring in a script by an address that isn't the build's own.
    for (const [, asked] of code.matchAll(/\bimport\(([^)]*)\)/g)) assert.match(asked, /^(path|"\.\/[\w-]+\.js")$/, `${name} imports ${asked}`);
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
  const page = read("index.html") + read("docs.html");
  // The scenes' own words, and not files.js's table, which the build makes of what is there.
  const stage = readdirSync(join(site, "src")).map((name) => readFileSync(join(site, "src", name), "utf8").replace(/^\s*\/?[/*].*$/gm, "")).join("\n");
  for (const file of inside("models")) assert.match(stage, new RegExp(`"${file.split(".")[0]}"|"${file}"`), file);
  for (const file of inside("screens")) assert.ok(stage.includes(`"${file.split(".")[0]}"`), `nothing shows ${file}`);
  for (const [name] of stage.matchAll(/\b(?:laptop|phone)-[a-z-]+(?=["'`])/g))
    if (name !== "phone-screen") at(`screens/${name}.avif`); // the name of a part of the phone's model
  for (const file of inside("art")) assert.ok(page.includes(at(`art/${file}`)), `nothing shows ${file}`);
});

test("each reading page has a picture of its own at its head, and no 3D", () => {
  const seen = pages.filter((name) => name !== "index.html").map((name) => {
    const [, picture] = /<img class="piece[^"]*" src="\/assets\/pieces\/([^"]+)"/.exec(read(name)) ?? [];
    assert.ok(picture, name);
    assert.doesNotMatch(read(name), /\/(stage|home)\.|\/models\//, name);
    return picture;
  });
  assert.deepEqual(seen.sort(), readdirSync(join(pub, "assets/pieces")).sort());
  for (const picture of seen) assert.ok(statSync(join(pub, "assets/pieces", picture)).size < 40_000, `${picture} is small`);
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
    assert.ok(html.replace(new RegExp(HASHED.source.replace("$", "\\b"), "g"), "").includes(`<!--head-->${head(address(name))}<!--/head-->`), name);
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
  assert.deepEqual(stylesheets.map((name) => plain(name)).sort(), ["docs", "home", "read", "site", "text"].map((name) => `assets/css/${name}.css`));
  for (const name of stylesheets) {
    const css = read(name);
    assert.doesNotMatch(css, /@import/, name);
    for (const [, url] of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g))
      assert.ok(/^\/(?!\/)/.test(url) && served(url), `${name} loads ${url}`);
  }
});

test("pages load only their own files, and every local link resolves", () => {
  for (const name of [...pages, ...docs]) {
    const html = own(read(name));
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

/** Each rule of public/_headers: its path, then its lines. */
const rules = read("_headers").replace(/^#.*$/gm, "").trim().split(/\n(?=\S)/).map((rule) => rule.split("\n").map((line) => line.trim()).filter(Boolean));

test("the headers allow no other origin, but for Web Analytics on parallax.codes alone", () => {
  assert.deepEqual(rules.map(([path]) => path), ["/*", "/assets/*", "https://parallax.codes/*"]);
  const [every, , live] = rules;
  const policies = every.filter((line) => /content-security-policy/i.test(line));
  assert.deepEqual(policies, ["Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"]);
  // The same, with the script's own address and the one it reports to. The first line takes the other policy away.
  const wider = policies[0]
    .replace("script-src 'self'", "script-src 'self' https://static.cloudflareinsights.com/beacon.min.js")
    .replace("connect-src 'self'", "connect-src 'self' https://cloudflareinsights.com/cdn-cgi/rum");
  assert.deepEqual(live.slice(1), ["! Content-Security-Policy", wider]);
});

test("every page counts visits with Ryan's snippet, but the account deletion page and the 404 page", () => {
  assert.equal(VISITS, `<script async type="module" fetchpriority="low" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "ed747a91f318439d86ec75999bbd5847", "spa": false}'></script>`);
  for (const name of [...pages, ...docs]) {
    const without = ["404.html", "delete-account.html"].includes(name);
    assert.equal(visited(address(name)), !without, name);
    assert.equal(read(name).split(VISITS).length - 1, without ? 0 : 1, name);
    assert.doesNotMatch(own(read(name)), /<[^>]*(cloudflareinsights|cf-beacon)/, name); // the policy's text names it
  }
  // Without `async` the page's own scripts would wait for it, and one that never came would hold them up.
  for (const name of scripts) assert.doesNotMatch(read(`assets/${name}`), /cloudflareinsights|__cfBeacon/, name);
});

test("a file's address changes with what it holds, and everything a page loads has such an address", () => {
  const made = new Set();
  for (const name of assets) {
    const [, hash] = HASHED.exec(name) ?? [];
    assert.ok(hash, `${name} has no hash`);
    // The scripts' are esbuild's own, and a test above builds those again.
    if (!name.endsWith(".js")) assert.equal(hash, createHash("sha256").update(readFileSync(join(pub, "assets", name))).digest("hex").slice(0, 8), name);
    made.add(`/assets/${name}`);
  }
  // The icons keep their names, which others link to.
  const kept = ["/mark.svg", "/mark-dark.svg"];
  const used = new Set();
  for (const name of [...pages, ...docs]) {
    for (const [tag] of own(read(name)).matchAll(/<(?:link|script|img|source)\b[^>]*>/g))
      for (const [, url] of tag.matchAll(/\s(?:src|srcset|href)="([^"]*)"/g)) assert.ok(kept.includes(url) || (made.has(url) && used.add(url)), `${name} loads ${url}`);
  }
  for (const name of [...scripts, ...stylesheets.map((path) => path.slice(7))])
    for (const [url] of read(`assets/${name}`).matchAll(/\/assets\/[\w./-]+/g)) assert.ok(made.has(url) && used.add(url), `${name} loads ${url}`);
  // Scripts bring in others by a name beside them.
  for (const name of scripts) for (const [, file] of read(`assets/${name}`).matchAll(/["']\.\/([\w-]+\.\w+\.js)["']/g)) assert.ok(made.has(`/assets/${file}`) && used.add(`/assets/${file}`), `${name} loads ${file}`);
  assert.deepEqual([...made].filter((url) => !used.has(url)), [], "files nothing loads");
});

test("a browser keeps what has a hash for good, and asks about everything else", () => {
  assert.ok(![...rules[0], ...rules[2]].some((line) => /^cache-control/i.test(line)), "Cloudflare's own is max-age=0, must-revalidate");
  assert.deepEqual(rules[1].slice(1), ["Cache-Control: public, max-age=31536000, immutable"]);
  // Cloudflare's own 404 page would have that year too. The Worker's has none.
  assert.match(readFileSync(join(site, "wrangler.toml"), "utf8"), /^not_found_handling = "none"$/m);
});

test("the first screen asks for the page, the hero's picture, and what draws its model, and for little of each", () => {
  const html = read("index.html");
  const pictures = [...html.matchAll(/<img\b[^>]*class="still"[^>]*>/g)].map(([tag]) => tag);
  const [hero, ...others] = pictures;
  assert.ok(hero.includes(at("art/hero.webp")) && hero.includes('fetchpriority="high"') && !hero.includes("lazy"), hero);
  assert.ok(others.length > 8);
  for (const tag of others) assert.match(tag, / loading="lazy"/, tag);
  assert.doesNotMatch(html, /rel="(?:preload|modulepreload|prefetch)"/, "a browser that can't draw the models would get them too");

  const home = read(at("home.js").slice(1));
  const list = (text) => [...text.matchAll(/"(\/assets\/[^"]+)"/g)].map(([, url]) => url);
  const named = Object.fromEntries([...home.matchAll(/"(#\w+)":(\[(?:"\/assets[^\]]*)?\])/g)].map(([, scene, urls]) => [scene, list(urls)]));
  assert.deepEqual(Object.keys(named).sort(), ["#cable", "#keys"], "it knows of the first screen's scenes only");
  const code = list(home).filter((url) => url.endsWith(".js"));
  assert.ok(code.includes(at("stage.js")) && named["#keys"].includes(at("hero.js")));
  for (const later of ["cards", "deck", "desk", "globe", "relay", "sky", "things", "board", "install"]) assert.ok(!code.includes(at(`${later}.js`)), `${later} can wait`);
  // Every script that one of those brings in as it loads is asked for with it, and not found one by one.
  for (const url of code) for (const [, file] of read(url.slice(1)).matchAll(/(?:from|import)\s*"\.\/([^"]+)"/g)) assert.ok(code.includes(`/assets/${file}`), `${url} needs ${file}`);

  const size = (url) => brotliCompressSync(readFileSync(join(pub, url)), { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).length; // as Cloudflare does
  const sum = (urls) => urls.reduce((total, url) => total + size(url), 0) / 1024;
  assert.ok(sum(["index.html", at("css/site.css"), at("css/home.css"), at("site.js"), at("home.js"), at("sora.woff2")]) < 60, "the page");
  assert.ok(sum(code) < 175, `the scripts: ${sum(code)}`);
  assert.ok(sum(["keys", "plug", "dock"].map((name) => at(`models/${name}.bin`))) < 50, "the models");
  for (const url of others.flatMap((tag) => tag.match(/\/assets\/[^"]+/g))) assert.ok(existsSync(join(pub, url)), url);
});

test("nothing is asked for that the browser can't draw, and what it can is asked for at once", async (t) => {
  const classes = new Set();
  const root = {};
  globalThis.document = { documentElement: root };
  t.after(() => delete globalThis.document);
  const { code, files: table } = await import("../src/files.js");
  const { begin } = await import("../src/start.js");
  root.classList = { add: (...names) => names.forEach((name) => classes.add(name)), remove: (name) => classes.delete(name) };
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => (asked.push(url), new Response("")));
  code.stage = "data:text/javascript,export const start = (begun) => (globalThis.begun = begun)";
  code.scenes = { "#keys": [], "#cable": [] };
  for (const name of ["keys", "plug", "dock"]) table[`${name}.bin`] = `/${name}`;
  let graphics = null;
  const made = [];
  Object.assign(globalThis, {
    window: globalThis,
    addEventListener() {},
    requestAnimationFrame: (run) => setTimeout(run),
  });
  document.createElement = () => ({ getContext: (kind, options) => (made.push([kind, options]), graphics) });

  const { WebGL2RenderingContext: had } = globalThis;
  delete globalThis.WebGL2RenderingContext;
  assert.equal(await begin(["#keys"]).stage, undefined);
  assert.ok(classes.has("plain") && !made.length, "a browser without WebGL2 keeps the pictures");

  classes.clear();
  globalThis.WebGL2RenderingContext = had ?? class {};
  assert.equal(await begin(["#keys"]).stage, undefined);
  assert.ok(classes.has("plain"), "so does one that would draw slowly");
  assert.ok(made[0][1].failIfMajorPerformanceCaveat);
  assert.deepEqual(asked, [], "and neither gets a model");

  classes.clear();
  graphics = { RENDERER: 1, getParameter: () => "A chip" };
  const { chip, stage } = begin(["#keys", "#cable"]);
  assert.equal(await chip, "A chip");
  assert.ok(await stage);
  assert.deepEqual(asked, ["/keys", "/plug", "/dock"]);
  assert.deepEqual([...globalThis.begun.early.keys()], ["keys", "plug", "dock"]);
  assert.equal(globalThis.begun.context, graphics, "and stage.js goes on with the same canvas");
  assert.ok(!classes.has("plain"));
});

test("a section's picture goes only when its own model is there", () => {
  const css = readFileSync(join(site, "assets/css/home.css"), "utf8") + readFileSync(join(site, "assets/css/docs.css"), "utf8");
  assert.match(css, /^\.shown \.still \{\n  display: none;\n\}/m);
  assert.doesNotMatch(css, /\.live\b[^{]*\{[^}]*(?:display: none|visibility: hidden|opacity: 0)/, "a canvas that has yet to draw a scene hides nothing");
  // And one that never gets a script shows every picture.
  assert.match(css, /@media \(scripting: enabled\) \{\n  :root:not\(\.free\) \.still\[loading="lazy"\]/);
});
