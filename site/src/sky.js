// The loose keys around the last headline.
import { Group } from "three";
import { cap } from "./materials.js";
import { make } from "./models.js";
import { clamp, Lean, pixels, still } from "./shared.js";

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
