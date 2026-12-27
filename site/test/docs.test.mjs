// The documentation's build: what it makes of Markdown, what it refuses, and what the search finds.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { draft } from "../build.mjs";
import { docs, GROUPS } from "../docs-build/docs.mjs";
import { STEPS, TASKS } from "../docs-build/home.mjs";
import { parse, words } from "../docs-build/markdown.mjs";
import { close, cut, forms, Search } from "../src/search.js";

const page = (body, top = "title: A page\ndescription: What it says.\nsources: [a.rs]") => `---\n${top}\n---\n\n${body}\n`;
const html = (body) => parse(page(body), "a/b.md").html;
/** That a page is refused, at a line of its body, for a reason. */
const refuses = (body, why, line = 1) => assert.throws(() => html(body), (error) => error.message.startsWith(`a/b.md:${line + 6}: `) && error.message.includes(why), `${body} should be refused: ${why}`);
/** The HTML with only the elements named, so a test can show that text made no other. */
const tags = (text) => [...new Set([...text.matchAll(/<(\w+)/g)].map(([, name]) => name))].sort();

// ---- The parser ---------------------------------------------------------------------------------

const NASTY = `a < b && "c" 'd' > e & <3`;
const SAFE = `a &lt; b &amp;&amp; &quot;c&quot; 'd' &gt; e &amp; &lt;3`;

test("text is escaped wherever it can stand", () => {
  assert.equal(html(NASTY), `<p>${SAFE}</p>`);
  assert.equal(html(`- ${NASTY}`), `<ul><li>${SAFE}</li></ul>`);
  assert.match(html(`## ${NASTY}`), new RegExp(`>${SAFE.replace(/[.*+?^$|]/g, "\\$&")}</a></h2>`));
  assert.ok(html(`> [!NOTE]\n> ${NASTY}`).includes(`<p>${SAFE}</p>`));
  assert.ok(html(`**x ${NASTY}** and *y ${NASTY}*`).includes(`<strong>x ${SAFE}</strong> and <em>y ${SAFE}</em>`));
  assert.ok(html(`[${NASTY}](/x)`).includes(`<a href="/x">${SAFE}</a>`));
  assert.ok(html("<kbd>\"></kbd>").includes("<kbd>&quot;&gt;</kbd>"));
  const table = html(`| A | ${NASTY} | C |\n| --- | --- | --- |\n| ${NASTY} | x | y |`);
  assert.ok(table.includes(`<td role="cell">${SAFE}</td>`) && table.includes(`data-label="${SAFE}"`), table);
  // In code even a whole element is only text.
  const script = `<script>alert("x")</script>`;
  const written = "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;";
  assert.equal(html(`\`${script}\``), `<p><code>${written}</code></p>`);
  for (const language of ["sh", "powershell", "json", "toml", "text"]) {
    const code = html(`\`\`\`${language}\n${script} $A "b" # c <i>\n[x] = 1 & 'y' --z\n\`\`\``);
    assert.deepEqual(tags(code).filter((name) => name !== "span"), ["code", "div", "pre"], language);
    assert.equal(words(code), `${script} $A "b" # c <i> [x] = 1 & 'y' --z`, `${language} says what was written`);
  }
  assert.ok(html(`\\<b> \\*x\\* \\[y](z)`).includes("&lt;b&gt; *x* [y](z)"));
});

test("a page's title and description are escaped in its head, its body, and the search", () => {
  const out = build({ "start/requirements.md": page("Text with `<img src=x onerror=alert(1)>` in it.", `title: ${NASTY}\ndescription: ${NASTY}\nsources: [a.rs]`) });
  const made = out["docs/start/requirements.html"];
  assert.ok(made.includes(`<title>${SAFE} · `) && made.includes(`<h1>${SAFE}</h1>`) && made.includes(`content="${SAFE}"`));
  assert.ok(out["docs.html"].includes(`>${SAFE}</a>`));
  for (const name of Object.keys(out).filter((name) => name.endsWith(".html"))) assert.doesNotMatch(out[name], /<img src=x|a < b/, name);
  // The search file holds plain text, which src/find.js adds to the page as text and never as HTML.
  const [hit] = new Search(JSON.parse(out["docs/search.json"])).find("onerror").hits;
  assert.ok(hit.cut.map(([text]) => text).join("").includes("<img src=x onerror=alert(1)>"));
  assert.doesNotMatch(readFileSync(new URL("../src/find.js", import.meta.url), "utf8"), /innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser/);
});

test("HTML, pictures, and what the format lacks are refused, with the line", () => {
  for (const tag of ["<b>x</b>", "<script>x</script>", "<br>", "</div>", "<!-- x -->", "<img src=x>", "<kbd class=x>A</kbd>", "<KBD>A</KBD>", "<svg/onload=x>"]) refuses(`Text ${tag}`, "HTML other than <kbd>");
  refuses("![x](/y.png)", "a picture");
  refuses("&lt;b&gt;", "write the character itself");
  refuses("# Title", "the page's only #");
  refuses("## A\n\n#### B", "only ## and ###", 3);
  refuses("Text\n\n### B", "no ## above it", 3);
  refuses("## Same\n\n## Same!", "#same is taken", 3);
  refuses("```\nx\n```", "code needs a language");
  refuses("```js\nx\n```", "code needs a language");
  refuses("```sh\nx", "code with no end");
  refuses("> quoted", "a quote that isn't");
  refuses("> [!DANGER]\n> x", "a quote that isn't");
  refuses("---", "a rule across the page");
  refuses("    indented", "belongs to nothing");
  refuses("a `b", "a ` with no end");
  refuses("a **b", "** with no end");
  refuses("- a\n\n  ## B", "a heading inside a list", 3);
  refuses("| A | B |\n| --- | --- |\n| 1 |", "1 cells where the table has 2", 3);
  refuses("| A | B |\n| 1 | 2 |", "a row of dashes");
});

test("a link goes to this site, to https, or to an address, and nowhere else", () => {
  for (const to of ["/docs/start#a-b", "/", "/download", "#there", "https://example.com/a?b=c&d=(e)", "mailto:someone", "/docs/a/b"]) assert.equal(tags(html(`[x](${to})`)).join(), "a,p", to);
  assert.ok(html("[x](https://example.com/?a=1&b=2)").includes('href="https://example.com/?a=1&amp;b=2"'));
  for (const to of [
    "javascript:alert`1`", "JavaScript:x", "java\\script:x", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "http://example.com", "ftp://example.com",
    "//example.com", "/\\example.com", "\\\\example.com", "https:example.com", "https://a@example.com", "../start", "/docs/../privacy", "/docs/..", "start/install", "docs", "?x", "/docs?x=1", "", "/a%2e%2e",
  ]) assert.throws(() => html(`[x](${to})`), /neither a path on this site/, to);
  // What can't be read as a link is refused too, so it isn't printed as text either.
  for (const text of ['[x](/a "title")', "[x](/a b)", '[x]("onclick=y)']) assert.throws(() => html(text), /can't be read|neither/, text);
  assert.throws(() => html("[](/x)"), /no text/);
});

test("lists nest, count on, and hold code, tables, and callouts", () => {
  assert.equal(html("- a\n  - b\n    - c\n  - d\n- e"), "<ul><li>a\n<ul><li>b\n<ul><li>c</li></ul></li><li>d</li></ul></li><li>e</li></ul>");
  assert.equal(html("1. a\n   - b\n2. c"), "<ol><li>a\n<ul><li>b</li></ul></li><li>c</li></ol>");
  assert.equal(html("3. a\n4. b"), '<ol start="3"><li>a</li><li>b</li></ol>');
  assert.equal(html("- a\n  goes on\n- b"), "<ul><li>a\ngoes on</li><li>b</li></ul>");
  assert.equal(html("- a\n\n- b"), "<ul><li><p>a</p></li><li><p>b</p></li></ul>");
  assert.equal(html("- a\n\nAfter"), "<ul><li>a</li></ul>\n<p>After</p>");
  assert.equal(html("- a\n1. b"), "<ul><li>a</li></ul>\n<ol><li>b</li></ol>");
  const steps = html("1. Run it:\n\n   ```sh\n   if x\n     y  # - not a list\n   ```\n\n2. Read:\n\n   > [!TIP]\n   > Short.\n\n   | A | B |\n   | --- | --- |\n   | 1 | 2 |");
  assert.equal(steps.match(/<ol>/g).length, 1, "one list");
  assert.ok(words(steps.replace(/\n/g, "¶")).includes("if x¶ y # - not a list"), steps);
  assert.ok(steps.includes('class="callout tip"') && steps.includes("<table"));
  refuses("10. a\n  - b", "put 4 spaces", 2);
});

test("a table's cells hold code, and a pipe in one is written \\|", () => {
  const table = html("| Key | Does |\n| --- | :-: |\n| `a \\| b` | c \\| d |\n| `**x**` | <kbd>\\|</kbd> |\n| | [`x`](/y) |");
  for (const cell of ['<code class="one">a | b</code>', "c | d", '<code class="one">**x**</code>', "<kbd>|</kbd>", "", '<a href="/y"><code>x</code></a>']) assert.ok(table.includes(`<td role="cell">${cell}</td>`), cell);
  refuses("| A | B |\n| --- | --- |\n| `a | b` | c |", "3 cells", 3);
  assert.ok(html("| A | B |\n| --- | --- |\n| ` ``` ` | `` a`b `` |").includes("<code class=\"one\">```</code></td><td role=\"cell\"><code>a`b</code>"));
  assert.ok(html("| A | B |\n| --- | --- |\n| `a_name_of_many_parts_x` | `a_b` |").includes("<code>a_<wbr>name_<wbr>of_<wbr>many_<wbr>parts_<wbr>x</code></td><td role=\"cell\"><code>a_b</code>"), "a long name breaks between its parts");
  assert.ok(html("| A | B |\n| --- | --- |\n| x | `~/.parallax/projects/<name>` |").includes("<code>~/<wbr>.parallax/<wbr>projects/&lt;name&gt;</code>"));
  assert.doesNotMatch(table, /data-label/, "two columns fit a phone");
});

test("marks stand where they are meant, and nowhere in a name", () => {
  assert.equal(html("a snake_case_name and __init__.py *x*, 2 * 3 * 4"), "<p>a snake_case_name and __init__.py <em>x</em>, 2 * 3 * 4</p>");
  assert.equal(html("**Settings > `a*b*` > *C***"), "<p><strong>Settings &gt; <code>a*b*</code> &gt; <em>C</em></strong></p>");
  assert.equal(html("<kbd>Mod</kbd>+<kbd>&</kbd> or <kbd>A</kbd>"), '<p><span class="keys"><kbd>Mod</kbd>+<kbd>&amp;</kbd></span> or <kbd>A</kbd></p>');
  assert.equal(parse(page("## Mentions: @ and #\n\nText"), "a.md").headings[0].text, "Mentions: @ and #");
  assert.equal(html("`<kbd>` is not <kbd>K</kbd>"), "<p><code>&lt;kbd&gt;</code> is not <kbd>K</kbd></p>");
});

test("a heading's address is its words, in lowercase, with hyphens for spaces", () => {
  const ids = (body) => parse(page(body), "a.md").headings.map(({ id }) => id);
  assert.deepEqual(ids("## Add a computer\n\n### What's `plxd`?\n\n## 2. A/B & C, d-e"), ["add-a-computer", "whats-plxd", "2-ab-c-d-e"]);
});

test("the front matter has a title, a description, and sources, and no more", () => {
  const top = (text) => () => parse(page("Text", text), "a.md");
  assert.throws(() => parse("Text", "a.md"), /a\.md:1: no front matter/);
  assert.throws(top("title: A\ndescription: B"), /no sources/);
  assert.throws(top("title: A\nsources: [a]"), /no description/);
  assert.throws(top("description: A\nsources: [a]"), /no title/);
  assert.throws(top("title: A\ndescription: B\nsources: []"), /sources is a list/);
  assert.throws(top("title: A\ndescription: B\nsources: [a]\ndate: x"), /a\.md:5: front matter takes/);
});

// ---- The build ----------------------------------------------------------------------------------

const folder = mkdtempSync(join(tmpdir(), "parallax-docs-"));
after(() => rmSync(folder, { recursive: true }));
let count = 0;

/** The least that builds: every section, with every page and heading the home page names. */
function least() {
  const files = {};
  for (const name of GROUPS.flatMap(({ sections }) => sections)) files[`${name}/index.md`] = page("## First\n\nText.", `title: The ${name}\ndescription: All of it.\nsources: [a.rs]`);
  for (const to of [...STEPS.map(([, , [, to]]) => to), ...TASKS.map(([, to]) => to), "/docs/start/requirements"]) {
    const [path, hash] = to.split("#");
    files[`${path.slice(6)}.md`] = page(`${hash ? `## ${hash.replaceAll("-", " ")}\n\n` : ""}Text.`, `title: ${path}\ndescription: One of them.\nsources: [a.rs]`);
  }
  return files;
}

/** Builds `least()` with `changes`: a file's new text, or undefined to leave it out. */
function build(changes = {}, options) {
  const files = { ...least(), ...changes };
  const root = join(folder, String(++count));
  const lists = {};
  for (const [name, text] of Object.entries(files)) {
    if (text === undefined) continue;
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
    const [section, file] = name.split("/");
    if (file.endsWith(".md")) (lists[section] ??= []).push(file.slice(0, -3));
  }
  for (const [name, pages] of Object.entries(lists))
    if (!(`${name}/section.json` in files)) writeFileSync(join(root, name, "section.json"), JSON.stringify({ title: name, summary: "What it holds.", pages }));
  return docs(root, options);
}
const breaks = (changes, why, options) => assert.throws(() => build(changes, options), (error) => {
  assert.equal(error.name, "Error");
  assert.ok(error.problems?.some((problem) => problem.includes(why)), `${why}\n${error.message}`);
  return true;
});
const text = (body) => page(body, "title: T\ndescription: D.\nsources: [a.rs]");
const section = (pages, more) => JSON.stringify({ title: "Start", summary: "S.", pages, ...more });
const start = ["index", "install", "sign-in", "first-thread", "uninstall", "requirements"];

test("the whole of it builds: a home, a page for each file, and the search's file", () => {
  const out = build();
  assert.ok(out["docs.html"] && out["docs/start.html"] && out["docs/start/install.html"] && out["docs/search.json"]);
  const made = out["docs/start/install.html"];
  assert.equal(made.match(/aria-current="page"/g).length, 1, "the sidebar marks one page");
  assert.ok(made.includes("https://github.com/ryan-stoffel/parallax/edit/develop/site/docs/start/install.md"));
  assert.ok(made.includes('rel="prev"') && made.includes('rel="next"'));
  assert.ok(!out["docs/start.html"].includes('rel="prev"') && !out["docs/help/connect.html"].includes('rel="next"'), "the first and the last");
  const sections = [...out["docs.html"].matchAll(/<h4><a href="\/docs\/([\w-]+)">/g)].map(([, name]) => name);
  assert.deepEqual(sections, GROUPS.flatMap(({ sections: names }) => names), "in the sidebar's order");
});

test("an address in the text is marked so Cloudflare leaves it alone", () => {
  const made = build({ "start/install.md": text("Run `ssh you@build-box`, or [write](https://example.com):\n\n```sh\nssh me@host.example.com\n```") })["docs/start/install.html"];
  for (const address of ["you@build-box", "me@host.example.com"]) assert.ok(made.includes(`<!--email_off-->${address}<!--/email_off-->`), address);
});

test("the build says all that is wrong at once", () => {
  assert.throws(() => build({ "start/install.md": text("[x](/docs/nowhere)\n\n[y](/docs/start#gone)"), "git/index.md": "x" }), ({ problems }) => problems.length >= 3);
});

test("a broken link or heading stops the build", () => {
  breaks({ "start/install.md": text("[x](/docs/nowhere)") }, "start/install.md:7: /docs/nowhere goes to a page that isn't there");
  breaks({ "start/install.md": text("[x](/docs/start#gone)") }, "/docs/start has #first");
  breaks({ "start/install.md": text("[x](#gone)") }, "#gone goes to a heading that isn't there");
  build({ "start/install.md": text("## Here\n\n[x](#here), [y](/docs/start#first), [z](/docs)") });
});

test("a link to the rest of the site is checked against its pages", () => {
  build({ "start/install.md": text("[a](/), [b](/download), [c](/download/mac), [d](/privacy), [e](/support), [f](/delete-account), [g](/licenses.txt)") });
  for (const to of ["/downloads", "/download/beos", "/privacy#gone", "/privacy.html", "/wrangler", "/docs.css2"]) breaks({ "start/install.md": text(`[x](${to})`) }, `${to} goes to`);
});

test("section.json and the files must agree", () => {
  breaks({ "start/section.json": section([...start, "gone"]) }, "lists gone, and there is no gone.md");
  breaks({ "start/section.json": section(start.slice(0, -1)) }, "start/requirements.md: section.json doesn't list it");
  breaks({ "start/section.json": section([...start, "install"]) }, "lists install twice");
  breaks({ "start/section.json": section(start.toReversed()) }, "index goes first");
  breaks({ "start/section.json": section(start, { summary: "" }) }, "no summary");
  breaks({ "start/section.json": section([...start, "../x"]) }, "can't be an address");
  breaks({ "start/section.json": "{" }, "start/section.json: ");
  breaks({ "start/notes.txt": "x" }, "start/notes.txt: only pages");
  breaks({ "recipes/index.md": text("x") }, "recipes/: not one of the sections");
  breaks({ "help/index.md": undefined, "help/connect.md": undefined }, "help/: the section is missing");
});

test("a page the home page names must exist, and its tasks fill two columns", () => {
  for (const [, to] of [...STEPS.map(([, , link]) => link), ...TASKS]) {
    const file = `${to.split("#")[0].slice(6)}.md`;
    breaks({ [file]: undefined }, `docs-build/home.mjs: ${to} goes to a page that isn't there`);
    breaks({ [file]: undefined }, `docs-build/home.mjs: ${to} goes to a page that isn't there`, { draft: true });
  }
  assert.equal(TASKS.length % 2, 0);
  assert.equal(new Set(TASKS.map(([, to]) => to)).size, TASKS.length);
});

test("a draft may be short of a section, and of nothing else", () => {
  const out = build({ "help/index.md": undefined, "help/connect.md": undefined, "start/install.md": text("[x](/docs/help/connect)") }, { draft: true });
  assert.ok(!/<main[^]*<\/main>/.exec(out["docs.html"])[0].includes("/docs/help"), "the footer still links to it");
  breaks({ "start/requirements.md": text("[x](/docs/start/gone)") }, "isn't there", { draft: true });
  assert.deepEqual(docs(join(folder, "none"), { draft: true }), {});
});

// ---- The search ---------------------------------------------------------------------------------

const search = new Search({
  pages: [["/docs/threads", "Threads", "Threads"], ["/docs/git/worktrees", "Worktrees", "Git"], ["/docs/phone", "The phone app", "Phone and browser"]],
  parts: [
    [0, "", "", "A thread is one chat with an agent. Each can have a worktree."],
    [0, "approvals", "Approvals", "The agent asks before it runs a command. You don't have to answer at once."],
    [1, "", "", "A worktree is a checkout of its own, such as ~/.parallax/worktrees."],
    [1, "clean-up", "Clean up worktrees", "Parallax deletes what is left. Zoë's café."],
    [2, "", "", "Approve a command from the phone."],
  ],
});
const found = (query, every = true) => search.find(query).hits.filter((hit) => hit.every === every).map(({ url }) => url);

test("a part without every word comes after those that have them all, and isn't counted", () => {
  const { hits, total } = search.find("phone command");
  assert.deepEqual([total, hits.map(({ every }) => every)], [1, [true, false]]);
  assert.deepEqual([search.find("approvals zoe").total, found("approvals zoe", false)], [0, ["/docs/threads#approvals", "/docs/git/worktrees#clean-up"]]);
  assert.deepEqual(found("approvals qqqq", false), ["/docs/threads#approvals"], "a word the docs don't have");
  assert.deepEqual(found("worktree", false), [], "one word has nothing to come close to");
  assert.deepEqual([...search.next("approvals qqqq")], ["Enter"], "Enter opens the closest");
});

test("small words never rule a part out, unless there is nothing else", () => {
  assert.deepEqual(found("how do I clean up my worktrees"), found("clean up worktrees"));
  assert.deepEqual(found("clean up m"), found("clean up"), "nor does the start of one, while it is typed");
  assert.ok(search.next("clean up m").has("y"));
  assert.deepEqual(found("you"), ["/docs/threads#approvals"]);
  assert.deepEqual(found("why would you"), []);
});

test("a word is found in its other forms", () => {
  assert.ok(forms("connecting").includes("connect") && forms("running").includes("run") && forms("changes").includes("change"));
  assert.deepEqual([forms("access"), forms("api"), forms("bus")], [[], [], []]);
  assert.deepEqual(found("approving"), found("approve"));
});

// The rest runs on the docs as they are, once their text is in.
const file = docs(undefined, { draft })["docs/search.json"];
const real = file && new Search(JSON.parse(file));
const written = { skip: !real && "the docs have no text yet" };

test("everyday questions find their page among the first three", written, () => {
  const lost = Object.entries({
    "delete my account": "/docs/help/delete-account",
    "how do I install": "/docs/start/install",
    "add another computer": "/docs/computers/connect",
    "use my phone": "/docs/phone-and-browser/phone",
    "api key": "/docs/providers/api-keys",
    "undo changes": "/docs/threads/checkpoints",
    "merge a pull request": "/docs/git/merge",
    "turn off telemetry": "/docs/security/usage-events",
    "stop an agent": "/docs/threads/composer",
    "not connecting": "/docs/help/connect",
    "keyboard shortcuts": "/docs/threads/shortcuts",
    uninstall: "/docs/start/uninstall",
  }).flatMap(([query, page]) => {
    const first = real.find(query).hits.slice(0, 3).map(({ url }) => url);
    return first.some((url) => url.split("#")[0] === page) ? [] : [`"${query}" should find ${page}, and finds ${first.join(", ") || "nothing"}`];
  });
  assert.deepEqual(lost, []);
});

test("the keys that are lit are those that lead on", written, () => {
  for (const whole of ["delete my account", "how do i install", "turn off telemetry", "why is it", "undo changes"])
    for (let long = 0; long <= whole.length; long++) {
      const query = whole.slice(0, long);
      const lit = real.next(query);
      assert.equal(lit.has("Enter"), real.find(query).hits.length > 0, `Enter after "${query}"`);
      for (const key of lit) if (key !== "Enter") assert.ok(real.find(query + key).total, `"${key}" after "${query}"`);
      for (const key of "abcdefghijklmnopqrstuvwxyz") {
        // A dark key can still find something by a slip of a letter or another form of the word, which isn't worth lighting.
        const last = (query + key).split(" ").at(-1);
        if (!lit.has(key) && real.starting(last).length) assert.equal(real.find(query + key).total, 0, `"${key}" is dark after "${query}"`);
      }
    }
});

test("the search finds a title before a heading, and a heading before text", () => {
  assert.deepEqual(found("worktree"), ["/docs/git/worktrees", "/docs/git/worktrees#clean-up", "/docs/threads"]);
  assert.deepEqual(found("WORKTREES"), ["/docs/git/worktrees", "/docs/git/worktrees#clean-up", "/docs/threads"]);
  assert.equal(found("clean up worktrees")[0], "/docs/git/worktrees#clean-up");
  assert.deepEqual(found("phone command"), ["/docs/phone"], "every word must be there");
  assert.deepEqual(found("approvals zoe"), []);
  assert.deepEqual(found("dont"), ["/docs/threads#approvals"], "without the apostrophe");
  assert.deepEqual(found("cafe zoë"), ["/docs/git/worktrees#clean-up"], "with accents or without");
  for (const none of ["", "  ", "?!", "qqqq", "<>"]) assert.deepEqual(found(none), [], none);
});

test("a slip of one letter still finds it", () => {
  for (const [typed, url] of [["wroktree", "/docs/git/worktrees"], ["aprov", "/docs/threads#approvals"], ["phnoe", "/docs/phone"], ["worktreess", "/docs/git/worktrees"]]) assert.equal(found(typed)[0], url, typed);
  for (const [a, b] of [["cat", "cut"], ["cat", "cats"], ["cat", "at"], ["cat", "act"], ["cat", "cat"]]) assert.ok(close(a, b), `${a} ${b}`);
  for (const [a, b] of [["cat", "dog"], ["cat", "tac"], ["cat", "catty"]]) assert.ok(!close(a, b), `${a} ${b}`);
});

test("the lit keys are the ones that lead on to something", () => {
  const next = (query) => [...search.next(query)].sort().join("");
  assert.equal(next("worktre"), "Entere");
  assert.equal(next("worktree"), " Enters");
  assert.ok(search.next("").has("w") && !search.next("").has("q"));
  assert.ok(search.next("phone ").has("c") && !search.next("phone ").has("z"), "only words that stand with the ones before");
  assert.equal(next("qq"), "");
});

test("what is cut out of a text is its own words, with the found ones marked", () => {
  const text = `${"Some words before it. ".repeat(20)}The worktree's <b> is here. ${"And some after. ".repeat(20)}`;
  const pieces = cut(text, new Set(["worktrees"]), ["work"]);
  assert.deepEqual(pieces.filter(([, match]) => match).length, 1);
  assert.ok(text.includes(pieces.map(([piece]) => piece).join("").replace(/^… | …$/g, "")));
  assert.ok(pieces.map(([piece]) => piece).join("").length < 220);
});
