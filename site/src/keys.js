// The keys: the hero's five, the loose ones around the last headline, and the footer's P L X.
import { Group, Vector3, Vector4 } from "three";
import { cap, halo, light, ORANGE, surface, tray } from "./materials.js";
import { Code, CODE, heard } from "./code.js";
import { Encore } from "./encore.js";
import { make } from "./models.js";
import { clamp, Follow, frame, Lean, onPage, page, pixels, Spring, still, upright } from "./shared.js";

const REST = 0.055; // the tray's floor to a cap's foot
const stand = (x, wide = 1) => new Vector4(x, 0, wide / 2 - 0.02, 0.48);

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
function typed(view, take) {
  addEventListener("keydown", (event) => {
    if (!heard(event, document.activeElement)) return;
    const box = view.element.getBoundingClientRect();
    if (box.bottom > 0 && box.top < innerHeight) take(event.key);
  });
}

const GAP = 1.065;

export const hero = {
  at: "#keys",
  needs: ["keys"],
  eager: true,
  fov: 15,
  pad: { x: 0.12, y: 0.25 },
  build(models, view) {
    const names = ["opencode", "claude", "mark", "codex", "cursor"];
    const links = [...view.element.querySelectorAll(".key")];
    const root = upright();
    const row = names.map((what, i) => (i - 2) * GAP);
    root.add(make(models.rail, { rail: surface.rail, tray: tray(row.map((x) => stand(x)), 0.1), void: surface.void, steel: surface.steel }));
    const keys = names.map((what, i) => {
      const middle = what === "mark";
      return new Key(models.cap, middle ? { what, color: 0x1d4cff, reach: 1.7, ink: 1 } : { what, reach: 0.16 }, row[i], middle ? 0.17 : REST);
    });
    root.add(...keys.map((key) => key.object));
    const stem = make(models.stem, { tray: surface.void, glow: light(0xa9c3ff, 3.2) });
    stem.position.z = -0.02;
    const shine = halo(0x3d6dff, 0.55, 3.4, 1.5);
    shine.position.set(0, -0.62, 0.02);
    shine.material.depthTest = false;
    root.add(stem, shine);
    keys.forEach((key, i) => key.follow(links[i]));
    typed(view, (key) => keys[key - 1]?.press());
    const lean = new Lean();
    const target = new Vector3(0, -0.02, 0.05);
    let rippled = 0;
    const scene = view.scene;
    scene.add(root);
    // Under the bar's front edge, where the cable goes in.
    hero.port = () => onPage(view, 0, -0.66, -0.4, root);
    return {
      layout() {
        root.rotation.set(-Math.PI / 2, 0, 0);
        frame(view.camera, target, 37, 7.1);
        view.camera.updateMatrixWorld();
        view.camera.updateProjectionMatrix();
        keys.forEach((key, i) => key.cover(view, links[i]));
      },
      update({ step, seconds }) {
        // Each key goes down once as the page opens.
        while (rippled < keys.length && seconds > 0.35 + rippled * 0.11) keys[rippled++].press(110);
        let moving = lean.step(view.box, step, 0.6);
        root.rotation.z = lean.x.value * 0.045;
        root.rotation.x = -Math.PI / 2 + lean.y.value * 0.03;
        for (const key of keys) moving = key.step(step) || moving;
        return moving || rippled < keys.length;
      },
    };
  },
};

/** Where each loose key hangs: across and down the box as shares of it, its width in pixels, and its tilt. */
const LOOSE = {
  wide: [
    ["claude", 0.085, 0.4, 178, [-0.72, -0.34, 0.3]],
    ["opencode", 0.215, 0.2, 92, [-0.8, 0.4, -0.5]],
    ["grok", 0.2, 0.66, 116, [-0.45, -0.5, 0.62]],
    ["codex", 0.915, 0.41, 178, [-0.72, 0.36, -0.28]],
    ["cursor", 0.785, 0.19, 92, [-0.8, -0.42, 0.46]],
    ["ollama", 0.8, 0.66, 116, [-0.45, 0.5, -0.58]],
  ],
  slim: [
    ["claude", 0.17, 0.13, 92, [-0.72, -0.34, 0.3]],
    ["opencode", 0.46, 0.075, 58, [-0.8, 0.3, -0.4]],
    ["grok", 0.16, 0.8, 74, [-0.45, -0.5, 0.62]],
    ["codex", 0.81, 0.135, 92, [-0.72, 0.36, -0.28]],
    ["ollama", 0.83, 0.8, 74, [-0.45, 0.5, -0.58]],
  ],
};

export const sky = {
  at: "#sky",
  within: "#sky",
  needs: ["keys"],
  fov: 24,
  build(models, view) {
    const lean = new Lean();
    const all = new Map();
    view.scene.add(new Group());
    for (const [what] of LOOSE.wide) {
      const object = make(models.cap, { cap: cap({ what, reach: 0.42, color: 0x1a2546 }) });
      const holder = new Group().add(object);
      object.position.z = -0.32;
      view.scene.children[0].add(holder);
      all.set(what, holder);
    }
    let places = [];
    return {
      layout(box) {
        pixels(view.camera, box.height);
        const slim = box.width < 760;
        // Between a phone and a desktop the outer keys stay whole, and just come in a little.
        const fit = slim ? 1 : clamp(box.width / 1440, 0.62, 1.1);
        places = LOOSE[slim ? "slim" : "wide"].map(([what, x, y, wide, tilt], i) => ({
          holder: all.get(what),
          x: clamp((x - 0.5) * Math.min(box.width, 1500), wide * fit * 0.72 - box.width / 2, box.width / 2 - wide * fit * 0.72),
          y: (0.5 - y) * box.height,
          scale: wide * fit,
          tilt,
          i,
        }));
        for (const holder of all.values()) holder.visible = false;
        for (const { holder, scale } of places) (holder.visible = true), holder.scale.setScalar(scale);
      },
      update({ now, step }) {
        lean.step(view.box, step);
        const t = still ? 0 : now / 1000;
        for (const { holder, x, y, scale, tilt, i } of places) {
          const far = scale / 110;
          holder.position.set(x - lean.x.value * 26 * far, y + lean.y.value * 18 * far + Math.sin(t * (0.55 + i * 0.05) + i * 1.7) * 9, 0);
          holder.rotation.set(tilt[0] + Math.sin(t * 0.43 + i) * 0.07 + lean.y.value * 0.16, tilt[1] + Math.sin(t * 0.37 + i * 2.1) * 0.1 + lean.x.value * 0.22, tilt[2] + Math.sin(t * 0.31 + i * 0.8) * 0.05);
        }
        return true;
      },
    };
  },
};

/** The footer's row, as art/models.py's `board` is wide: middle, width, and what is printed. */
const ROW = [[-6.42], [-5.32], [-4.22], [-3.12], [-2.02, 1, "P"], [-0.92, 1, "L"], [0.18, 1, "X"], [1.755, 1.95, "return"], [3.33], [4.43], [5.53], [6.63]];

export const board = {
  at: "#board",
  needs: ["keys"],
  fov: 15,
  pad: { x: 0, y: 1 }, // room above the footer for what the keys do
  build(models, view) {
    const root = upright(make(models.board, { rail: surface.rail, tray: tray(ROW.map(([x, wide]) => stand(x, wide)), 0.1), void: surface.void, steel: surface.steel }));
    const stem = (x, wide, color) => {
      const glow = light(color, 2.6);
      const full = glow.color.clone();
      const object = make(models.stem, { tray: surface.void, glow });
      object.position.set(x, 0, -0.02);
      object.scale.x = wide;
      root.add(object);
      return { set value(share) { glow.color.copy(full).multiplyScalar(share); } };
    };
    const keys = {};
    const row = ROW.map(([x, wide = 1, what]) => {
      const bright = what === "return" ? { color: 0xff5512, under: 0xff5a1c, reach: 1.1, ink: 0.9 } : what ? { color: 0x1d4cff, reach: 1.5, ink: 0.9 } : { reach: 0.1 };
      const key = new Key(models[wide > 1 ? "return" : "cap"], { what, wide, ...bright }, x, what ? 0.17 : REST);
      if (what) key.stem = stem(x, wide, what === "return" ? 0xffa284 : 0xa9c3ff);
      if (what) keys[what === "return" ? "enter" : what.toLowerCase()] = key;
      root.add(key.object);
      return key;
    });
    const shine = halo(0x3d6dff, 0.5, 5.4, 1.5);
    shine.position.set(-0.92, -0.62, 0.02);
    const warm = halo(ORANGE, 0.34, 3.6, 1.4);
    warm.position.set(1.755, -0.62, 0.02);
    shine.material.depthTest = warm.material.depthTest = false;
    root.add(shine, warm);
    view.scene.add(root);
    const encore = new Encore(row, ROW[7][0]);
    root.add(encore.lights);
    const code = new Code();
    const foot = view.element.parentElement;
    const take = (key) => {
      if (code.take(key, performance.now())) encore.start();
      page.dirty = true;
    };
    for (const span of view.element.querySelectorAll(".key")) {
      keys[span.dataset.key].follow(span);
      span.addEventListener("click", () => take(span.dataset.key));
    }
    typed(view, (key) => {
      keys[key.toLowerCase()]?.press();
      take(key);
    });
    const lean = new Lean();
    const target = new Vector3(0.13, 0.05, 0);
    let played = still ? 9 : 0;
    let since = 0;
    return {
      layout(box, area) {
        const wide = clamp(box.width / 135, 6.1, 11);
        frame(view.camera, target, 38, wide);
        // The row rises from the footer's foot, which cuts off what it stands on.
        const unit = box.width / wide;
        const low = box.height / 2 - unit * 0.46;
        // The mark hangs over the row: between the words, or over them where they leave no room.
        const beside = box.width > 1000;
        const size = beside ? 0.56 * Math.min(1, 135 / unit) : clamp(box.width / unit / 7.6, 0.8, 0.95);
        encore.hang(target.x + (beside ? -0.32 : 0), beside ? 1.86 : 3.2, size);
        view.camera.setViewOffset(area.width, area.height, 0, -low, area.width, area.height);
        view.camera.updateMatrixWorld();
        view.camera.updateProjectionMatrix();
        for (const span of view.element.querySelectorAll(".key")) keys[span.dataset.key].cover(view, span);
      },
      update({ step, now }) {
        // P, L, X, Return, once, when the row has come into view.
        if (scrollY + innerHeight > view.box.y + view.box.height * 0.8) since += step;
        while (played < 4 && since > 0.3 + played * 0.17) keys[CODE[played++]].press(130);
        let moving = lean.step(view.box, step);
        root.rotation.z = lean.x.value * 0.03;
        code.tick(now);
        CODE.forEach((name, i) => (keys[name].lit = i < code.lit));
        for (const key of row) moving = key.step(step) || moving;
        // With motion reduced nothing else asks for a frame, and its light still has to come and go.
        if (encore.step(step) || (still && code.lit)) moving = page.dirty = true;
        foot.classList.toggle("playing", encore.on && !still);
        return moving || played < 4;
      },
    };
  },
};
