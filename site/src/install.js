// The laptop behind the terminal dialog. It rises from under the page and opens until its screen
// faces the reader square on, exactly where the dialog's own text is.
import { Box3, Color, Group, MeshBasicMaterial, Vector3 } from "three";
import { glaze, LAPTOP } from "./desk.js";
import { halo, machined, shade } from "./materials.js";
import { make } from "./models.js";
import { Follow, mix, pixels, Spring, still } from "./shared.js";

const PAST = 0.36; // how far past upright the lid stops, in radians: that is also how much of the keys shows

export const install = {
  needs: ["laptop"],
  fov: 16,
  build(models, view) {
    const face = new MeshBasicMaterial({ color: 0x000000, toneMapped: false });
    const laptop = make(models.laptop, machined(face));
    const lid = laptop.getObjectByName("lid");
    glaze(lid, 0.05);
    laptop.scale.setScalar(LAPTOP);
    laptop.position.copy(lid.position).multiplyScalar(-LAPTOP);
    laptop.add(shade(0.146, 0.1, 0.026));
    const all = new Group().add(laptop);
    const blue = halo(0x2a55ff, 0, 9, 5.4);
    view.scene.add(blue, all);
    // The screen's middle and width, with the lid open and the whole turned to match.
    lid.rotation.x = -Math.PI / 2 - PAST;
    all.rotation.x = PAST;
    all.updateWorldMatrix(true, true);
    const glass = new Box3().setFromObject(lid.getObjectByName("screen_mesh"));
    const [middle, wide] = [glass.getCenter(new Vector3()), glass.max.x - glass.min.x];
    const [rise, open, power] = [new Follow(0, 5), new Follow(0, 5.2), new Follow(0, 5)];
    const nod = new Spring(0, 300, 13);
    const color = new Color(0x04060d);
    let unit = 1, drop = 1, told = false, gone;
    const rest = new Vector3();
    Object.assign(view, {
      begin() {
        told = false, gone = undefined;
        for (const part of [rise, open, power]) part.value = 0, part.goal = 0;
        rise.goal = 1;
      },
      close: () => new Promise((done) => ((gone = done), (rise.goal = open.goal = power.goal = 0), (rise.pace = 9), (open.pace = 11))),
      nod: () => (nod.speed = 5),
    });
    return {
      layout(box, area) {
        pixels(view.camera, area.height);
        const term = view.element.querySelector(".term").getBoundingClientRect();
        unit = term.width / wide;
        all.scale.setScalar(unit);
        rest.set(term.left + term.width / 2 - area.x - area.width / 2, area.y - scrollY + area.height / 2 - term.top - term.height / 2, 0).addScaledVector(middle, -unit);
        drop = area.height / 2 + rest.y + unit * 1.2;
        blue.scale.setScalar(unit);
        blue.position.copy(rest).add(new Vector3(0, unit * 0.8, -unit * 2.2));
      },
      update({ step }) {
        if (!gone) {
          rise.pace = 5, open.pace = 5.2;
          open.goal = power.goal = still || rise.value > 0.62 ? 1 : 0;
        }
        const moving = [rise.step(step), open.step(step), power.step(step), nod.step(step)].some(Boolean);
        if (!told && !gone && open.value > 0.985) (told = true), view.lit?.();
        if (gone && open.value < 0.12) gone(), (gone = undefined);
        const up = rise.value;
        all.position.set(rest.x, rest.y - (1 - up) * drop, rest.z);
        all.rotation.set(PAST, (1 - open.value) * -0.34, 0);
        lid.rotation.x = mix(-0.02, -Math.PI / 2 - PAST, open.value) + nod.value * 0.05;
        face.color.copy(color).multiplyScalar(open.value);
        blue.material.uniforms.power.value = power.value * 0.66 + nod.value * 0.4;
        return moving;
      },
    };
  },
};
