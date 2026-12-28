// The hero's five keys in their bar.
import { Vector3 } from "three";
import { halo, light, surface, tray } from "./materials.js";
import { Key, REST, stand, typed } from "./keys.js";
import { joint } from "./laptop.js";
import { make } from "./models.js";
import { frame, Lean, onPage, upright } from "./shared.js";

const GAP = 1.065;

export const hero = {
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
    joint.bar = () => onPage(view, 0, -0.66, -0.4, root);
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
