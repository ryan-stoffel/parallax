// What the home page does when one of its scripts fails or never comes: `src/stage.js` and `src/terminal.js`
// run here with a page and a renderer that are only made up. `node --test`.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const site = dirname(dirname(fileURLToPath(import.meta.url)));
const { build } = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"))("esbuild");
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const never = () => new Promise(() => {});
async function until(met, what) {
  for (const end = performance.now() + 5000; !met(); await pause(2)) assert.ok(performance.now() < end, what);
}

class Element extends EventTarget {
  #classes = new Set();
  classList = {
    add: (...names) => names.forEach((name) => this.#classes.add(name)),
    remove: (...names) => names.forEach((name) => this.#classes.delete(name)),
    contains: (name) => this.#classes.has(name),
    toggle: (name, on) => (on ? this.#classes.add(name) : this.#classes.delete(name)),
  };
  style = {};
  inside = {}; // what a selector finds in it
  text = "";
  isConnected = true;
  constructor(y = 0, height = 100) {
    super();
    this.box = { left: 0, top: y, width: 1000, height };
  }
  get textContent() {
    return this.text;
  }
  set textContent(text) {
    this.text = text;
  }
  getBoundingClientRect = () => this.box;
  querySelector = (selector) => this.inside[selector]?.[0] ?? null;
  querySelectorAll = (selector) => this.inside[selector] ?? [];
  getContext = () => ({ drawImage() {} });
  getAttribute = () => this.controls;
  matches = () => false;
  setAttribute() {}
  prepend(child) {
    child.parent = this;
  }
  replaceWith(child) {
    child.parent = undefined;
  }
  after() {}
  remove() {}
  focus() {}
  replaceChildren() {}
}

const root = Object.assign(new Element(), { clientWidth: 1000 });
const body = new Element();
let found = {}; // what a selector finds on the page
globalThis.document = Object.assign(new EventTarget(), {
  documentElement: root,
  body,
  fonts: { load: async () => {} },
  createElement: () => new Element(),
  querySelector: (selector) => found[selector]?.[0] ?? null,
  querySelectorAll: (selector) => found[selector] ?? [],
  getElementById: (id) => found[`#${id}`][0],
});
Object.assign(globalThis, {
  window: globalThis,
  scrollY: 0,
  innerWidth: 1000,
  innerHeight: 800,
  devicePixelRatio: 1,
  addEventListener() {},
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  ResizeObserver: class { observe() {} },
  requestAnimationFrame: (run) => setTimeout(() => run(performance.now()), 1),
  cancelAnimationFrame: clearTimeout,
  sooner: (run, ms, ...more) => setTimeout(run, ms / 50, ...more), // stage.js's own clock, so that a test needn't wait
});

const instead = {
  three: `export * from ${JSON.stringify(join(site, "node_modules/three/build/three.module.js"))};
    export class WebGLRenderer { debug = {}; setPixelRatio() {} setSize() {} setScissorTest() {} setClearColor() {} clear() {} clearDepth() {} setViewport() {} setScissor() {} render() {} async compileAsync() {} }`,
  "./models.js": "export const load = async () => ({});",
  "./room.js": "export const lightRoom = () => null;",
  "./needs.js": "export const NEEDS = new Proxy({}, { get: () => [] });",
  "./scenes.js": "export const { SCENES, BENCH } = globalThis.play;",
};
const folder = mkdtempSync(join(tmpdir(), "parallax-site-"));
after(() => rmSync(folder, { recursive: true }));
const made = join(folder, "stage.mjs");
await build({
  entryPoints: [join(site, "src/stage.js")],
  bundle: true,
  format: "esm",
  outfile: made,
  define: { setTimeout: "sooner" },
  plugins: [{
    name: "made up",
    setup({ onResolve, onLoad }) {
      onResolve({ filter: /^(three|\.\/(models|room|needs|scenes)\.js)$/ }, ({ path, importer }) => (importer.endsWith("stage.js") ? { path, namespace: "made-up" } : undefined));
      onLoad({ filter: /./, namespace: "made-up" }, ({ path }) => ({ contents: instead[path], resolveDir: site }));
    },
  }],
});
let runs = 0;

/** Runs stage.js with `loads`, how each scene's code comes, by its place. A scene is ten screens below the one before it. */
async function play(t, loads, bench = never) {
  const drawn = (more) => async () => ({ build: () => ({ update: () => false }), ...more });
  const [asked, warned] = [[], []];
  const places = { "#keys": 0, "#cable": 100, "#near": 900, "#far": 8000, "#farther": 16000 };
  found = Object.fromEntries(Object.entries(places).map(([at, y]) => [at, [new Element(y, at === "#cable" ? 0 : 100)]]));
  const { SCENES } = await import("../src/scenes.js");
  const real = SCENES.find(({ at }) => at === "#cable");
  globalThis.play = {
    SCENES: Object.keys(places).map((at) => ({ ...(at === "#cable" ? real : {}), at, load: () => (asked.push(at), (loads[at] ?? drawn())()) })),
    BENCH: { at: "#bench", load: () => bench() },
  };
  for (const name of ["live", "plain", "free"]) root.classList.remove(name);
  t.mock.method(console, "warn", (error) => error instanceof Error && warned.push(error.message)); // three.js warns that it is there twice
  const strays = [];
  const stray = (error) => strays.push(error);
  process.on("unhandledRejection", stray);
  const stage = await import(`${pathToFileURL(made)}?${runs++}`);
  const canvas = new Element();
  stage.start({ canvas, early: new Map(), context: {} });
  t.after(() => {
    canvas.dispatchEvent(new Event("webglcontextlost")); // it stops drawing
    process.off("unhandledRejection", stray);
  });
  const is = (at, name) => found[at][0].classList.contains(name);
  return { stage, canvas, asked, warned, strays, is, drawn };
}

test("without the hero, the cable keeps its picture, and the other scenes load ahead", { timeout: 10_000 }, async (t) => {
  const { cable } = await import("../src/cable.js");
  const { asked, warned, strays, is } = await play(t, {
    "#keys": async () => assert.fail("404"),
    // The cable's own place, which it has only once the hero says where its port is.
    "#cable": async () => ({ place: cable.place, build: () => ({ update: () => assert.fail("it is drawn") }) }),
  });
  await until(() => asked.includes("#farther"), "the farthest scene is asked for");
  await until(() => is("#near", "shown"), "one that is near is drawn");
  await pause(20);
  assert.ok(asked.includes("#far"));
  assert.ok(is("#keys", "kept") && is("#cable", "kept"), "their pictures are what there is");
  assert.ok(!is("#keys", "shown") && !is("#cable", "shown") && !is("#near", "kept"));
  assert.deepEqual(warned, ["404"]);
  assert.deepEqual(strays, [], "nothing else is thrown");
});

test("a scene that takes too long keeps its picture until it comes", { timeout: 10_000 }, async (t) => {
  let come;
  const { is, drawn } = await play(t, { "#keys": () => new Promise((done) => (come = done)) });
  await until(() => is("#keys", "kept") && is("#cable", "kept"), "the pictures stop waiting");
  assert.ok(!is("#keys", "shown"));
  come(await drawn()());
  await until(() => is("#keys", "shown"), "it still takes over");
});

test("the canvas goes to the terminal's dialog only once the laptop is ready, and the wait has an end", { timeout: 10_000 }, async (t) => {
  let come;
  const begun = [];
  const { stage, canvas, is, drawn } = await play(t, {}, () => new Promise((done) => (come = done)));
  const place = new Element();
  assert.equal(await stage.lend(place), undefined, "files that never come");
  assert.equal(canvas.parent, body, "leave the canvas to the page");
  await until(() => is("#near", "shown"), "which goes on drawing");

  come(await drawn({ begin: () => begun.push(1), close() {}, nod() {} })());
  let lent;
  for (let tries = 0; !lent && tries < 500; tries++) lent = await stage.lend(place);
  assert.ok(lent, "and once they come, the dialog gets the laptop");
  assert.equal(canvas.parent, place);
  assert.equal(begun.length, 1);
  lent.end();
});

test("a laptop that fails gives the terminal's dialog nothing, and is asked for again the next time", { timeout: 10_000 }, async (t) => {
  let asks = 0;
  const { stage, canvas } = await play(t, {}, async () => (asks++, assert.fail("404")));
  await assert.rejects(stage.lend(new Element()));
  await assert.rejects(stage.lend(new Element()));
  assert.equal(asks, 2);
  assert.equal(canvas.parent, body);
});

test("the terminal's dialog shows its command and Copy button without the laptop", { timeout: 10_000 }, async () => {
  const { terminal } = await import("../src/terminal.js");
  const [dialog, screen, copy, link] = Array.from({ length: 4 }, () => new Element());
  const tabs = ["sh", "ps"].map((id) => Object.assign(new Element(), { controls: id }));
  const panels = tabs.map(() => {
    const code = Object.assign(new Element(), { text: "a command", replaceChildren: (...parts) => (code.parts = parts) });
    return Object.assign(new Element(), { inside: { code: [code] } });
  });
  dialog.inside = { "[role=tab]": tabs, ".note": [new Element(), new Element()], "[role=tablist]": [new Element()] };
  copy.inside = { ".say": [new Element()] };
  dialog.showModal = () => (dialog.open = true);
  found = { "#terminal": [dialog], "#term": [screen], "#copy": [copy], "#bench": [new Element()], "#sh": [panels[0]], "#ps": [panels[1]], "[data-terminal]": [link] };
  let expected = 0;
  // What stage.js gives when the laptop fails, and when it isn't there in time.
  for (const lend of [async () => assert.fail("404"), async () => undefined]) {
    const open = terminal(() => ({ lend, expect: () => expected++ }), () => false);
    await open(link);
    assert.ok(screen.classList.contains("on") && !dialog.classList.contains("drawn"), "the plain frame");
    assert.equal(panels[0].inside.code[0].parts[0].textContent, "a command");
    dialog.open = false;
    dialog.dispatchEvent(new Event("close"));
  }
  assert.equal(expected, 0, "opening the page asks for nothing");
  link.dispatchEvent(new Event("pointerenter"));
  assert.ok(expected, "pointing at the button does");
});

test("the cable and the notification wait for a script no longer than one could come", () => {
  const css = readFileSync(join(site, "assets/css/home.css"), "utf8").replace(/\s+/g, " ");
  const waits = (rule) => assert.ok(css.includes(rule), rule);
  // `plain` is a browser that draws nothing, `live` one that draws, and `kept` a scene that stage.js has given up on.
  waits(":root:not(.plain) .cable:not(.kept) svg { animation: waiting 8s; }");
  waits(":root:not(.plain) .tilt:not(.shown, .kept) .toast { visibility: hidden; }");
  waits(":root:not(.plain, .live) .tilt .toast { animation: alone 0s 8s forwards !important; }");
  waits("@keyframes alone { to { visibility: visible; } }");
  // Both are hidden by nothing else, and only where a script could show them.
  assert.equal(css.match(/\.toast \{ visibility: hidden/g).length, 1);
  waits("@media (scripting: enabled) { :root:not(.plain) .tilt");
});
