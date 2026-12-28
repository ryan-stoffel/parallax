// The footer's keys, P L X and Return among them, and what they do when they are typed.
import { Vector3 } from "three";
import { halo, light, ORANGE, surface, tray } from "./materials.js";
import { Code, CODE } from "./code.js";
import { Encore } from "./encore.js";
import { Key, REST, stand, typed } from "./keys.js";
import { make } from "./models.js";
import { clamp, frame, Lean, page, still, upright } from "./shared.js";

/** The footer's row, as art/models.py's `board` is wide: middle, width, and what is printed. */
const ROW = [[-6.42], [-5.32], [-4.22], [-3.12], [-2.02, 1, "P"], [-0.92, 1, "L"], [0.18, 1, "X"], [1.755, 1.95, "return"], [3.33], [4.43], [5.53], [6.63]];

export const board = {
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
