// A key that can be pressed, as the hero, the footer, and the docs' keyboard have them.
import { Vector4 } from "three";
import { cap } from "./materials.js";
import { heard } from "./code.js";
import { make } from "./models.js";
import { Follow, onPage, Spring, still } from "./shared.js";

export const REST = 0.055; // the tray's floor to a cap's foot
export const stand = (x, wide = 1) => new Vector4(x, 0, wide / 2 - 0.02, 0.48);

/** A key that travels on its own axis, and glows a little more while the pointer is on it. */
export class Key {
  down = new Spring(0, 900, 34);
  hot = new Follow(0, 10);
  constructor(parts, options, x, rest = REST) {
    this.material = cap(options);
    this.object = make(parts, { cap: this.material });
    this.object.position.set(x, 0, rest);
    Object.assign(this, { x, rest, what: options.what, wide: options.wide ?? 1, held: false, over: false, lit: false });
  }
  press(hold = 120) {
    if (still) return;
    this.held = true;
    setTimeout(() => (this.held = false), hold);
  }
  step(seconds) {
    this.down.goal = this.held ? 0.13 : this.lit ? 0.06 : this.over ? 0.035 : 0;
    this.hot.goal = this.lit ? 2.4 : this.held ? 1 : this.over ? 0.6 : 0;
    const moving = [this.down.step(seconds), this.hot.step(seconds)].some(Boolean) || this.held;
    this.object.position.z = this.rest - Math.max(this.down.value, -0.03);
    this.material.with.hot.value = this.hot.value;
    return moving;
  }
  /** Puts `element` over the key on the page. */
  cover(view, element) {
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const x of [-this.wide / 2, this.wide / 2])
      for (const y of [-0.5, 0.5])
        for (const z of [0, 0.66]) {
          const lean = z ? 0.8 : 1;
          const at = onPage(view, x * lean, y * lean, z, this.object);
          [left, top, right, bottom] = [Math.min(left, at.x), Math.min(top, at.y), Math.max(right, at.x), Math.max(bottom, at.y)];
        }
    Object.assign(element.style, { left: `${left - view.box.x}px`, top: `${top - view.box.y}px`, width: `${right - left}px`, height: `${bottom - top}px` });
  }
  follow(element) {
    element.addEventListener("pointerenter", () => (this.over = true));
    element.addEventListener("pointerleave", () => (this.over = this.held = false));
    element.addEventListener("pointerdown", () => (this.held = !still));
    addEventListener("pointerup", () => (this.held = false));
  }
}

/** Calls `take` with each key that is typed, while `view` shows. */
export function typed(view, take) {
  addEventListener("keydown", (event) => {
    if (!heard(event, document.activeElement)) return;
    const box = view.element.getBoundingClientRect();
    if (box.bottom > 0 && box.top < innerHeight) take(event.key);
  });
}
