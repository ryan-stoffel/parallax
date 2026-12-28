// The keyboard on the docs' home. What is typed in the search goes down on it, and the keys that lead on
// to a word in the docs light up. Its keys and its case are the hero's, made wider.
import { BufferAttribute, Color, Vector3, Vector4 } from "three";
import { Key } from "./keys.js";
import { halo, light, surface, tray } from "./materials.js";
import { make } from "./models.js";
import { Follow, frame, Lean, mix, page, still, upright } from "./shared.js";

const GAP = 0.065;
const PITCH = 1 + GAP;
/** Each row from its left: a letter for a key, or how many keys wide a blank one is. */
const ROWS = [
  [1.5, ..."qwertyuiop", "Backspace"],
  [2.05, ..."asdfghjkl", "Enter"],
  [2.3, ..."zxcvbnm", 1, "/", 1.7],
  [1.5, 1.5, " ", 1.5, 1.5],
];
const WIDE = { Backspace: 1.5, Enter: 1.95, " ": 7 };
const PRINT = { Backspace: "back", Enter: "return", " ": undefined };
const FULL = 13; // keys across
const LOW = 0.055; // a key's foot over the tray, dark and lit
const HIGH = 0.15;
const DARK = new Color(0x18213c);
const EXAMPLE = "worktree"; // typed once as the page opens

/** A model with its middle drawn out, by `x` and `y` to each side. Its corners keep their shape, and its grain its size. */
function stretch(parts, x, y = 0) {
  return parts.map(({ material, geometry }) => {
    const wider = geometry.clone();
    const { position: spots, uv1: grain, uv: print } = wider.attributes;
    for (let i = 0; i < spots.count; i++) {
      const [a, b] = [spots.getX(i), spots.getY(i)];
      const [across, along] = [Math.sign(a) * x, Math.sign(b) * y];
      if (grain) {
        const [u, v] = [grain.getX(i), grain.getY(i)];
        grain.setXY(i, u + (Math.abs(u - a) < 1e-3 ? across : along), v - (Math.abs(1 - v - b) < 1e-3 ? along : 0));
      }
      spots.setXY(i, a + across, b + along);
      if (material === "cap") print.setX(i, 0.5 + (a + across) / (1 + 2 * x));
    }
    return { material, geometry: wider };
  });
}

/** A key that can also light up, and stands higher while it does. */
class Lamp extends Key {
  glow = new Follow(0, 11);
  constructor(parts, { bright = 0x1d4cff, dark = DARK, under, ...options }, x, y) {
    super(parts, { ...options, ...(under && { under }), color: new Color(dark), reach: 0.1, ink: 0.42 }, x, LOW);
    this.object.position.y = y;
    this.colors = [new Color(dark), new Color(bright)];
  }
  set on(on) {
    this.glow.goal = on ? 1 : 0;
  }
  step(seconds) {
    const changed = this.glow.step(seconds);
    const t = this.glow.value;
    this.rest = mix(LOW, HIGH, t);
    const { reach, ink } = this.material.with;
    this.material.color.lerpColors(...this.colors, t);
    reach.value = mix(0.1, 1.4, t);
    ink.value = mix(0.42, 0.95, t);
    if (this.stem) {
      this.stem.visible = t > 0.01;
      this.stem.shine.color.copy(this.stem.full).multiplyScalar(t);
    }
    return super.step(seconds) || changed;
  }
}

export const deck = {
  fov: 15,
  pad: { x: 0, y: 0.22 },
  keys: new Map(),
  /** Which keys are lit, while something is typed. */
  lit: undefined,
  /** Told of a key pressed here. The page sets it. */
  take: () => {},
  touched: false,

  /** Puts a key down for a moment, as `event.key` names it. */
  press(name) {
    this.touched = true;
    this.keys.get(name.length === 1 ? name.toLowerCase() : name)?.press();
    page.dirty = true;
  },
  /** Lights `keys`, each by name. With none given it goes back to how it was, and an empty set means nothing leads on. */
  light(keys, typing = false) {
    this.touched ||= typing;
    this.lit = keys && !keys.size ? new Set(["Backspace"]) : keys;
    page.dirty = true;
  },

  build(models, view) {
    const root = upright();
    const spots = ROWS.flatMap((row, r) => {
      let x = -FULL / 2;
      return row.map((what) => {
        const name = typeof what === "number" ? undefined : what;
        const units = name ? (WIDE[name] ?? 1) : what;
        const spot = { name, x: (x + units / 2) * PITCH, y: (1.5 - r) * PITCH, wide: units * PITCH - GAP };
        x += units;
        return spot;
      });
    });
    const stands = spots.map(({ x, y, wide }) => new Vector4(x, y, wide / 2 - 0.02, 0.48));
    root.add(make(stretch(models.rail, 4.265, 1.64), { rail: surface.rail, tray: tray(stands, 0.07), void: surface.void, steel: surface.steel }));
    const caps = new Map();
    const shape = (wide) => {
      if (Math.abs(wide - 1) < 0.01) return models.cap;
      if (!caps.has(wide)) caps.set(wide, stretch(models.cap, (wide - 1) / 2));
      return caps.get(wide);
    };
    const all = spots.map(({ name, x, y, wide }) => {
      const back = name === "Enter";
      const what = name && (name in PRINT ? PRINT[name] : name.toUpperCase());
      // Return and Backspace carry a picture as wide as they are.
      const parts = back ? models.return : shape(wide);
      const key = new Lamp(parts, { what, wide: name ? wide : 1, fine: 256, ...(name === " " && { bright: 0x1537c4 }), ...(back && { bright: 0xff5512, dark: 0x2b1a1c, under: 0xff5a1c }) }, x, y);
      root.add(key.object);
      if (!name) return key;
      this.keys.set(name, key);
      const shine = light(back ? 0xff5a22 : 0x3f6dff, 1.5); // in color, not burnt out to white
      const stem = make(stretch(models.stem, (wide - 1) / 2), { tray: surface.void, glow: shine });
      stem.position.set(x, y, -0.02);
      root.add(stem);
      key.stem = Object.assign(stem, { shine, full: shine.color.clone() });
      return key;
    });
    const shines = [halo(0x3d6dff, 0.42, 9, 2.4), halo(0x3d6dff, 0.3, 14, 5.4)];
    shines[0].position.set(0, -2.2, 0.02);
    shines[1].position.set(0, 0, -0.03);
    for (const shine of shines) shine.material.depthTest = false;
    root.add(shines[0]);
    view.scene.add(root);

    // Something to press over each key that types.
    const pads = [...this.keys].map(([name, key]) => {
      const pad = document.createElement("span");
      pad.className = "key";
      // The field keeps the focus.
      pad.addEventListener("pointerdown", (event) => event.preventDefault());
      pad.addEventListener("mousedown", (event) => event.preventDefault());
      pad.addEventListener("click", () => {
        this.touched = true;
        this.take(name);
      });
      key.follow(pad);
      view.element.append(pad);
      return [key, pad];
    });

    const lean = new Lean();
    const target = new Vector3(0, 0, 0.12);
    let played = still ? 99 : 0;
    let waiting = false;
    return {
      // Its picture has Return lit, which goes out as the word is typed.
      late: () => {
        waiting = true;
        for (const name of ["/", "Enter"]) this.keys.get(name).glow.value = 1;
      },
      layout(box) {
        // A narrow page shows the letters and Return, and lets the ends run off it.
        const slim = box.width < 760;
        target.x = slim ? 0.78 : 0;
        frame(view.camera, target, 47, slim ? 12.9 : 15.4);
        view.camera.updateMatrixWorld();
        view.camera.updateProjectionMatrix();
        for (const [key, pad] of pads) key.cover(view, pad);
      },
      update: ({ step, seconds }) => {
        // Types one word by itself, and stops at once if the reader starts to.
        if (this.touched) played = 99;
        while (played < EXAMPLE.length && seconds > 0.7 + played * 0.13) this.keys.get(EXAMPLE[played++]).press(100);
        const idle = still || played >= EXAMPLE.length || (waiting && !played);
        for (const [name, key] of this.keys) key.on = this.lit ? this.lit.has(name) : name === "/" || (name === "Enter" && idle);
        let moving = lean.step(view.box, step, 0.5);
        root.rotation.z = lean.x.value * 0.025;
        root.rotation.x = -Math.PI / 2 + lean.y.value * 0.02;
        for (const key of all) moving = key.step(step) || moving;
        return moving || played < EXAMPLE.length;
      },
    };
  },
};
