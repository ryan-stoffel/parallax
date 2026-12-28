// What every scene uses: the pointer, damped motion, and the ways from a model to the page.
import { Group, Texture, Vector3 } from "three";
import { files } from "./files.js";

export const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
export const pointer = { x: 0, y: 0, near: false };
/** Set to draw the next frame even if nothing moves. */
export const page = { dirty: true };
/**
 * Draws a frame after anything the reader does under `target`. With motion reduced nothing else asks
 * for one, so a key that lights up or a card's focus ring would not show.
 */
export function wake(target) {
  for (const type of ["focusin", "focusout", "pointerover", "pointerout", "pointerdown", "pointerup", "keydown", "click"])
    target.addEventListener(type, () => (page.dirty = true), { capture: true, passive: true });
}

export const $ = (selector) => document.querySelector(selector);
export const clamp = (x, low = 0, high = 1) => Math.min(high, Math.max(low, x));
export const smooth = (x) => x * x * (3 - 2 * x);
export const mix = (a, b, t) => a + (b - a) * t;

/** A number that follows `goal` without overshooting, at a rate the frame rate doesn't change. */
export class Follow {
  constructor(value = 0, pace = 7) {
    Object.assign(this, { value, goal: value, pace });
  }
  /** Whether it is still on its way. */
  step(seconds) {
    this.value = still ? this.goal : mix(this.goal, this.value, Math.exp(-this.pace * seconds));
    if (Math.abs(this.goal - this.value) > 1e-4) return true;
    this.value = this.goal;
    return false;
  }
}

/** One that does overshoot, a little: for keys and cards. */
export class Spring {
  constructor(value = 0, pull = 260, drag = 22) {
    Object.assign(this, { value, goal: value, speed: 0, pull, drag });
  }
  step(seconds) {
    if (still) this.value = this.goal;
    for (let left = seconds; left > 0; left -= 1 / 240) {
      const t = Math.min(left, 1 / 240);
      this.speed += ((this.goal - this.value) * this.pull - this.speed * this.drag) * t;
      this.value += this.speed * t;
    }
    if (Math.abs(this.goal - this.value) + Math.abs(this.speed) * 0.1 > 1e-4) return true;
    this.value = this.goal;
    this.speed = 0;
    return false;
  }
}

/** Where the pointer is over `box`, from -1 to 1 each way, followed slowly. Zero when it's away. */
export class Lean {
  x = new Follow(0, 4);
  y = new Follow(0, 4);
  step(box, seconds, reach = 0.35) {
    const x = (pointer.x - box.x) / box.width;
    const y = (pointer.y - box.y) / box.height;
    const over = pointer.near && x > -reach && x < 1 + reach && y > -reach && y < 1 + reach;
    this.x.goal = over && !still ? clamp(x * 2 - 1, -1, 1) : 0;
    this.y.goal = over && !still ? clamp(y * 2 - 1, -1, 1) : 0;
    const a = this.x.step(seconds);
    return this.y.step(seconds) || a;
  }
}

/** How far `box` has come up the screen: 0 as its top comes in at the bottom, 1 as its bottom leaves at the top. */
export const passed = (box) => (scrollY + innerHeight - box.y) / (innerHeight + box.height);

/** How much of `box` is on the screen, as a share of what could be. */
export const inView = (box) => clamp((Math.min(box.y + box.height, scrollY + innerHeight) - Math.max(box.y, scrollY)) / Math.min(box.height, innerHeight));

/** Something that moves by itself, which a tap holds and the next lets go: a finger has no other way to stop it. */
export function held(element) {
  const state = { on: false };
  let finger = false; // Safari's click says it's a mouse's, even after a tap
  element.addEventListener("pointerdown", (event) => (finger = event.pointerType === "touch"));
  element.addEventListener("click", () => finger && (state.on = !state.on));
  return state;
}

let waits; // what the scene that is being built needs before it can be shown
/** Runs `build`, and gives what it gives, and a promise for the files it asked for. One that fails holds nothing up. */
export function built(build) {
  const all = (waits = []);
  try {
    return [build(), Promise.allSettled(all)];
  } finally {
    waits = undefined;
  }
}
export function waitFor(promise) {
  promise.catch(() => {});
  waits?.push(promise);
}

/** One of the app's screens, as a texture. */
export function picture(name) {
  const map = new Texture();
  const image = new Image();
  image.src = files[`${name}.avif`];
  // Decoded before it's drawn, or the frame that first shows it would wait for that.
  waitFor(image.decode().then(() => {
    map.image = image;
    map.needsUpdate = true;
    page.dirty = true;
  }));
  return map;
}

/** Models are built with z up; this stands them in a scene with y up and z toward the reader. */
export function upright(...children) {
  const group = new Group();
  group.rotation.x = -Math.PI / 2;
  if (children.length) group.add(...children);
  return group;
}

/** Backs `camera` off until one unit at z = 0 is one CSS pixel. */
export function pixels(camera, height) {
  camera.position.set(0, 0, height / 2 / Math.tan((camera.fov * Math.PI) / 360));
  camera.far = camera.position.z * 3;
  camera.near = camera.position.z / 20;
}

/** Looks at `target` from `rise` degrees up and `side` degrees around, with `width` units across the view. */
export function frame(camera, target, rise, width, side = 0) {
  const far = width / 2 / Math.tan((camera.fov * Math.PI) / 360) / camera.aspect;
  const up = (rise * Math.PI) / 180;
  const turn = (side * Math.PI) / 180;
  camera.position.set(Math.sin(turn) * Math.cos(up), Math.sin(up), Math.cos(turn) * Math.cos(up)).multiplyScalar(far).add(target);
  camera.near = far / 10;
  camera.far = far * 4;
  camera.lookAt(target);
}

const spot = new Vector3();
/** Where a point in a view's scene is on the page. */
export function onPage(view, x, y, z, object) {
  spot.set(x, y, z);
  if (object) object.updateWorldMatrix(true, false), spot.applyMatrix4(object.matrixWorld);
  spot.project(view.camera);
  return { x: view.area.x + ((spot.x + 1) / 2) * view.area.width, y: view.area.y + ((1 - spot.y) / 2) * view.area.height };
}
