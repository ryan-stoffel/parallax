// Draws the models of the home page and the docs' home: one canvas that follows the scroll, and one view of it for each
// scene on screen. The canvas moves with the page and reaches past the screen's edges, so the models
// never slip against the text while the browser scrolls between two frames.
//
// A scene's code, models, and screens come one scene at a time, the nearest to the reader first. Until all
// of it is there, the page's own picture of the scene stays, and leaves in the same frame that draws the scene.
import { ACESFilmicToneMapping, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { load } from "./models.js";
import { NEEDS } from "./needs.js";
import { lightRoom } from "./room.js";
import { BENCH, SCENES } from "./scenes.js";
import { built, clamp, page, pointer, still, wake } from "./shared.js";

const PAST = 0.18; // how far the canvas reaches past the screen, as a share of its height
const SOON = 1.2; // how many screens away a scene gets ready to be drawn
const LONG = 8000; // milliseconds until a scene's picture stops waiting for it, as long as home.css waits for a script
const PATIENCE = 500; // and until a dialog does without the laptop
export const views = [];
const root = document.documentElement;
let renderer, room, canvas, ratio, size, frame = 0, slow = 0, last = 0;
let early; // replies to what was asked for before this ran
let bench = BENCH;
let cast = views; // what the canvas draws: the page's scenes, or a dialog's while it is lent
let base = 0; // where the canvas's parent starts on the page

function layout() {
  const { clientWidth: width } = root;
  const height = innerHeight;
  if (!size || size.width !== width || Math.abs(size.height - height) > 120 || height > size.height) {
    size = { width, height, over: Math.round(height * PAST) };
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height + size.over * 2);
  }
  for (const view of cast) {
    const box = view.element?.getBoundingClientRect();
    if (box) view.box = { x: box.left, y: box.top + scrollY, width: box.width, height: box.height };
    if (view.clip) {
      const clip = view.clip.getBoundingClientRect();
      view.inside = { x: clip.left, y: clip.top + scrollY, width: clip.width, height: clip.height };
    }
    if (view.update && !view.place) fit(view);
  }
  // Some views, like the cable, are placed by what the others work out.
  for (const view of cast) if (view.update && view.place) fit(view, view.place());
  page.dirty = true;
}

function fit(view, box = view.box) {
  view.box = box;
  if (!box?.width || !box.height) return;
  const { x = 0, y = 0 } = view.pad ?? {};
  view.area = { x: box.x - box.width * x, y: box.y - box.height * y, width: box.width * (1 + 2 * x), height: box.height * (1 + 2 * y) };
  view.camera.aspect = view.area.width / view.area.height;
  view.layout?.(box, view.area);
  view.camera.updateProjectionMatrix();
  view.camera.updateMatrixWorld();
}

const near = (box, by) => box && box.y < scrollY + size.height + by && box.y + box.height > scrollY - by;

/** How far `box` is from the screen, in pixels. */
const away = (box) => Math.max(box.y - scrollY - size.height, scrollY - box.y - box.height, 0);
const onScreen = (view) => Boolean(view.element && view.box?.width) && near(view.box, 0);

/** A scene's code and models. Asking again gives the same. */
const bring = (view) =>
  Promise.all([
    view.load(),
    ...NEEDS[view.at].map((name) => {
      const asked = early.get(name);
      early.delete(name);
      return load(name, asked);
    }),
  ]);

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
/** Lets the browser see to the reader between two long steps. */
const breath = () => pause(0);

const pictureOf = (view) => view.element?.querySelector(".still");

/** Gets a scene ready to draw, in the place of `view`, which only says where it goes. */
async function build(view) {
  view.asked = true;
  const [scene, ...models] = await bring(view);
  // The app's screens are larger than the picture that the reader is waiting for, so that goes first.
  if (onScreen(view)) await Promise.race([pictureOf(view)?.decode().catch(() => {}), pause(1500)]);
  await document.fonts.load("500 20px Sora").catch(() => {}); // for the letters on the keys
  Object.assign(scene, view);
  if (view === bench) bench = scene;
  else views[views.indexOf(view)] = scene;
  scene.scene = new Scene();
  scene.scene.environment = room;
  scene.camera = new PerspectiveCamera(scene.fov ?? 20, 1, 1, 100);
  await breath();
  const [made, files] = built(() => scene.build(Object.assign({}, ...models), scene));
  Object.assign(scene, made);
  layout();
  await breath();
  await Promise.all([files, renderer.compileAsync(scene.scene, scene.camera)]);
  // Where the reader has been looking at the picture, the scene goes on from that.
  if (onScreen(scene)) scene.late?.();
  scene.ready = true;
  scene.born = performance.now();
  page.dirty = true;
  return scene;
}

/** The scene's own picture goes. The first to come also lets the rest of the page's pictures load. */
function reveal(view) {
  view.shown = true;
  view.element?.classList.add("shown");
  root.classList.add("free");
}

/** The picture of the scene at `at` is what there is to see, and that of what hangs from it. A scene that comes late still takes over. */
function keep(at) {
  for (const view of views) if (view.at === at || view.hangs === at) view.element.classList.add("kept");
}

const { saveData, effectiveType = "4g" } = navigator.connection ?? {};
const thrifty = Boolean(saveData) || effectiveType !== "4g";
const idle = () => new Promise((done) => ("requestIdleCallback" in window ? requestIdleCallback(done, { timeout: 400 }) : setTimeout(done, 80)));
const making = new Set();
let ahead = false;

/**
 * Starts on the scene nearest to the reader. One at a time, so that a phone never has two to compile at once,
 * unless the reader has come to one while another is still on its way.
 */
function next() {
  if (cast !== views) return;
  const middle = (box) => Math.abs(box.y + box.height / 2 - scrollY - size.height / 2);
  // The cable last: it joins two others, and its box is as tall as the way between them.
  const [first] = views
    .filter((view) => !view.asked && view.box)
    .sort((a, b) => away(a.box) - away(b.box) || (a.at === "#cable") - (b.at === "#cable") || middle(a.box) - middle(b.box));
  if (!first) return;
  const far = away(first.box);
  if (making.size && (far || [...making].some(onScreen))) return;
  if (far > size.height * SOON) return void bringMore();
  making.add(first);
  const late = setTimeout(keep, LONG, first.at);
  build(first)
    .catch((error) => (console.warn(error), root.classList.add("free"), keep(first.at)))
    .then(() => clearTimeout(late))
    .then(idle)
    .then(() => making.delete(first));
}

/** While nothing else is going on, brings the files of the scenes farther on, but not on a connection that is slow or paid for. */
async function bringMore() {
  if (thrifty || ahead || making.size) return;
  ahead = true;
  for (const view of [...views].sort((a, b) => away(a.box) - away(b.box))) {
    if (view.asked) continue;
    await idle();
    while (making.size) await pause(200);
    await bring(view).catch(() => {}); // it is asked for again when it's near
    // And its picture, for a reader who gets there at once.
    const picture = pictureOf(view);
    if (!picture) continue;
    picture.loading = "eager";
    await picture.decode().catch(() => {});
  }
}

/** Draws one frame. The page's own loop calls it; so does anything that wants to time it. */
export function draw(now = performance.now(), always = false) {
  const step = Math.min((now - last) / 1000, 0.05);
  last = now;
  const top = scrollY - size.over;
  let moving = page.dirty || top !== canvas.top;
  const seen = [];
  for (const view of cast) {
    if (view.ready && near(view.area, 0)) seen.push(view);
  }
  // The cable last, since it goes where the others have moved to.
  for (const view of [...seen].sort((a, b) => !!a.place - !!b.place)) {
    if (view.update({ now, step, still, view, seconds: (now - view.born) / 1000 }) && !still) moving = true;
  }
  // One that was passed while it was on its way counts too, but not a cable that has nothing to hang from.
  for (const view of cast) if (view.ready && view.area && !view.shown && !seen.includes(view)) reveal(view);
  if (!moving && !always) return false;
  page.dirty = false;
  if (top !== canvas.top) canvas.style.transform = `translate3d(0, ${(canvas.top = top) - base}px, 0)`;
  renderer.setScissorTest(false);
  renderer.setClearColor(0, 0);
  renderer.clear();
  renderer.setScissorTest(true);
  const tall = size.height + size.over * 2;
  for (const { scene, camera, area, inside } of seen) {
    const flip = (b) => [b.x, tall - (b.y - top) - b.height, b.width, b.height];
    renderer.setViewport(...flip(area));
    const cut = inside ?? area;
    const y = Math.max(cut.y, top);
    const low = Math.min(cut.y + cut.height, top + tall);
    if (low <= y) continue;
    renderer.setScissor(...flip({ x: Math.max(cut.x, 0), y, width: Math.min(cut.width, size.width), height: low - y }));
    renderer.clearDepth();
    renderer.render(scene, camera);
  }
  for (const view of seen) if (!view.shown) reveal(view);
  return true;
}

function loop(now) {
  frame = requestAnimationFrame(loop);
  // Fewer pixels when frames come late for a second and a half.
  const gap = now - last;
  next();
  if (draw(now) && gap < 200) {
    slow = Math.max(0, slow + (gap > 24 ? 1 : -1));
    if (slow > 60 && ratio > 1) {
      slow = 0;
      ratio = Math.max(1, ratio * 0.8);
      size = null;
      layout();
    }
  }
}

/** Puts the page's own pictures back. */
function stop() {
  cancelAnimationFrame(frame);
  root.classList.remove("live");
  root.classList.add("plain", "free");
  for (const { element } of [...views, bench]) element?.classList.remove("shown");
  canvas.remove();
  if (cast !== views) bench.lost();
}

/** Asks for the laptop's files, for a reader who may be about to open the dialog. */
export const expect = () => void bring(bench).catch(() => {}); // it is asked for again when it's lent

let readying; // the laptop, until it is ready

/**
 * Lends the canvas to a dialog, for the laptop that `element` leaves room for. A picture of the
 * page's models stays behind it. `lit` is called when the laptop's screen is open, and
 * `lost` if the browser drops the canvas. Gives a way to close the lid, one to nudge it, and one to
 * give the canvas back, or nothing if the laptop isn't ready in time.
 */
export async function lend(element, lit, lost) {
  if (!canvas.isConnected || cast !== views) return undefined;
  // The page keeps the canvas until then, or files that never come would hold it.
  if (!bench.ready) await Promise.race([(readying ??= build(bench).finally(() => (readying = undefined))), pause(PATIENCE)]);
  if (!bench.ready || !canvas.isConnected || cast !== views) return undefined;
  const behind = document.createElement("canvas");
  Object.assign(behind, { width: canvas.width, height: canvas.height, className: "stage" });
  Object.assign(behind.style, { width: canvas.style.width, height: canvas.style.height, transform: canvas.style.transform });
  draw(performance.now(), true);
  behind.getContext("2d").drawImage(canvas, 0, 0);
  canvas.after(behind);
  Object.assign(bench, { element, lit, lost });
  cast = [bench];
  base = scrollY;
  canvas.top = undefined;
  element.prepend(canvas);
  const end = () => {
    if (cast === views) return;
    cast = views;
    base = 0;
    canvas.top = undefined;
    if (canvas.isConnected) behind.replaceWith(canvas), layout(), draw(performance.now(), true);
    else behind.remove();
  };
  layout();
  bench.begin();
  return { end, close: bench.close, nod: bench.nod };
}

/** The scene that goes at `at`, once its code is there. */
export const scene = (at) => SCENES.find((view) => view.at === at).load();

/** Starts drawing, on the canvas and with the replies that start.js has. */
export function start(begun) {
  ({ canvas, early } = begun);
  canvas.className = "stage";
  canvas.setAttribute("aria-hidden", "true");
  renderer = new WebGLRenderer({ canvas, context: begun.context, antialias: true, alpha: true });
  renderer.debug.checkShaderErrors = false; // asking makes the browser wait for each shader
  renderer.autoClear = false;
  renderer.toneMapping = ACESFilmicToneMapping;
  const small = Math.min(innerWidth, innerHeight) < 600;
  // A plain screen gets half as many pixels again, or thin metal edges break into dots.
  ratio = clamp(devicePixelRatio || 1, 1.5, small ? 1.75 : 2);
  room = lightRoom(renderer);

  root.classList.add("live");
  document.body.prepend(canvas);
  canvas.addEventListener("webglcontextlost", stop);
  for (const scene of SCENES) {
    const view = { ...scene, element: document.querySelector(scene.at) };
    if (!view.element) continue;
    view.clip = view.within && document.querySelector(view.within);
    views.push(view);
  }
  addEventListener("pointermove", (event) => Object.assign(pointer, { x: event.clientX, y: event.clientY + scrollY, near: event.pointerType === "mouse" }), { passive: true });
  root.addEventListener("pointerleave", () => (pointer.near = false));
  wake(document);
  layout();
  new ResizeObserver(layout).observe(document.body);
  addEventListener("resize", layout);
  document.addEventListener("visibilitychange", () => {
    cancelAnimationFrame(frame);
    // Not once the canvas is gone, which a phone may do to a page in the background.
    if (!document.hidden && canvas.isConnected) frame = requestAnimationFrame(loop);
  });
  frame = requestAnimationFrame(loop);
}
