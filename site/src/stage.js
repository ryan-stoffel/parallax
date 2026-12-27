// Draws the home page's models: one canvas that follows the scroll, and one view of it for each
// scene on screen. The canvas moves with the page and reaches past the screen's edges, so the models
// never slip against the text while the browser scrolls between two frames.
import { ACESFilmicToneMapping, PerspectiveCamera, PMREMGenerator, Scene, WebGLRenderer } from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { board, hero, sky } from "./keys.js";
import { cable, desk } from "./desk.js";
import { cards } from "./cards.js";
import { chip, counter, glass, machines, phones, proof } from "./things.js";
import { load } from "./models.js";
import { clamp, page, pointer, still, wake } from "./shared.js";

const PAST = 0.18; // how far the canvas reaches past the screen, as a share of its height
export const views = [];
let renderer, room, canvas, ratio, size, frame = 0, slow = 0, last = 0;

function layout() {
  const { clientWidth: width } = document.documentElement;
  const height = innerHeight;
  if (!size || size.width !== width || Math.abs(size.height - height) > 120 || height > size.height) {
    size = { width, height, over: Math.round(height * PAST) };
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height + size.over * 2);
  }
  for (const view of views) {
    const box = view.element?.getBoundingClientRect();
    if (box) view.box = { x: box.left, y: box.top + scrollY, width: box.width, height: box.height };
    if (view.clip) {
      const clip = view.clip.getBoundingClientRect();
      view.inside = { x: clip.left, y: clip.top + scrollY, width: clip.width, height: clip.height };
    }
    if (view.update && !view.place) fit(view);
  }
  // Some views, like the cable, are placed by what the others work out.
  for (const view of views) if (view.update && view.place) fit(view, view.place());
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

async function build(view) {
  view.asked = true;
  const models = Object.assign({}, ...(await Promise.all((view.needs ?? []).map(load))));
  view.scene = new Scene();
  view.scene.environment = room;
  view.camera = new PerspectiveCamera(view.fov ?? 20, 1, 1, 100);
  Object.assign(view, view.build(models, view));
  layout();
  await renderer.compileAsync(view.scene, view.camera);
  view.ready = true;
  view.born = performance.now();
  view.element?.classList.add("shown");
  page.dirty = true;
}

/** Draws one frame. The page's own loop calls it; so does anything that wants to time it. */
export function draw(now = performance.now(), always = false) {
  const step = Math.min((now - last) / 1000, 0.05);
  last = now;
  const top = scrollY - size.over;
  let moving = page.dirty || top !== canvas.top;
  const seen = [];
  for (const view of views) {
    if (!view.asked && near(view.box, size.height * (view.eager ? 9 : 1.2))) build(view).catch(fail);
    if (view.ready && near(view.area, 0)) seen.push(view);
  }
  // The cable last, since it goes where the others have moved to.
  for (const view of [...seen].sort((a, b) => !!a.place - !!b.place)) {
    if (view.update({ now, step, still, view, seconds: (now - view.born) / 1000 }) && !still) moving = true;
  }
  if (!moving && !always) return false;
  page.dirty = false;
  if (top !== canvas.top) canvas.style.transform = `translate3d(0, ${(canvas.top = top)}px, 0)`;
  renderer.setScissorTest(false);
  renderer.setClearColor(0, 0);
  renderer.clear();
  renderer.setScissorTest(true);
  const tall = size.height + size.over * 2;
  for (const { scene, camera, area, inside, solid } of seen) {
    const flip = (b) => [b.x, tall - (b.y - top) - b.height, b.width, b.height];
    renderer.setViewport(...flip(area));
    const cut = inside ?? area;
    const y = Math.max(cut.y, top);
    const low = Math.min(cut.y + cut.height, top + tall);
    if (low <= y) continue;
    renderer.setScissor(...flip({ x: Math.max(cut.x, 0), y, width: Math.min(cut.width, size.width), height: low - y }));
    renderer.clearDepth();
    // What glass bends is drawn over this color, so it can't be clear there.
    renderer.setClearColor(0, solid ? 1 : 0);
    renderer.render(scene, camera);
  }
  return true;
}

function loop(now) {
  frame = requestAnimationFrame(loop);
  // Fewer pixels when frames come late for a second and a half.
  const gap = now - last;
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

function fail(error) {
  console.warn(error);
  stop();
}

/** Puts the page's own pictures back. */
function stop() {
  cancelAnimationFrame(frame);
  document.documentElement.classList.remove("live");
  canvas.remove();
}

export async function start() {
  canvas = document.createElement("canvas");
  canvas.className = "stage";
  canvas.setAttribute("aria-hidden", "true");
  renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.autoClear = false;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.transmissionResolutionScale = 0.5;
  const small = Math.min(innerWidth, innerHeight) < 600;
  // A plain screen gets half as many pixels again, or thin metal edges break into dots.
  ratio = clamp(devicePixelRatio || 1, 1.5, small ? 1.75 : 2);
  const [light] = await Promise.all([new HDRLoader().loadAsync("/models/studio.hdr"), document.fonts.load("500 20px Sora")]);
  const rooms = new PMREMGenerator(renderer);
  room = rooms.fromEquirectangular(light).texture;
  light.dispose();
  rooms.dispose();

  document.documentElement.classList.add("live");
  document.body.prepend(canvas);
  canvas.addEventListener("webglcontextlost", stop);
  // In the order they are painted: the cable's ends go behind the bar and the laptop.
  views.push(cable, hero, desk, cards, phones, machines, glass, counter, proof, chip, sky, board);
  for (const view of views) {
    view.element = document.querySelector(view.at);
    view.clip = view.within && document.querySelector(view.within);
  }
  addEventListener("pointermove", (event) => Object.assign(pointer, { x: event.clientX, y: event.clientY + scrollY, near: event.pointerType === "mouse" }), { passive: true });
  document.documentElement.addEventListener("pointerleave", () => (pointer.near = false));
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
