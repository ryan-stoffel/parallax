// The laptop that the hero's cable goes into, and the phone beside it.
import { Group } from "three";
import { glaze, joint, LAPTOP, LOOK, settle, TIP } from "./laptop.js";
import { glare, halo, machined, screen, shade, surface, tuned } from "./materials.js";
import { make } from "./models.js";
import { Follow, held, inView, Lean, onPage, picture, still } from "./shared.js";

/** A screen that goes from one picture to the next through the app's own dark, so no two are ever mixed. */
function changing(first) {
  const maps = {};
  const get = (name) => (maps[name] ??= screen(picture(name)).map);
  const material = screen(get(first));
  const uniforms = { next: { value: material.map }, blend: { value: 0 } };
  let went = 1; // how much of the change is behind it
  return {
    material: tuned(material, "two screens", { uniforms, head: "uniform sampler2D next; uniform float blend;", color: `
      vec3 page = blend < .5 ? diffuseColor.rgb : texture2D(next, vMapUv).rgb;
      diffuseColor.rgb = mix(vec3(.0056), page, smoothstep(.06, 1., abs(blend * 2. - 1.)));` }),
    /** Fetches a picture and gets it ready to draw, before it is asked for. */
    ready: (name) => get(name).image?.complete,
    show(name) {
      material.map = uniforms.next.value;
      uniforms.next.value = get(name);
      went = 0;
    },
    step(seconds) {
      const here = Boolean(uniforms.next.value.image);
      const moving = went < 1;
      if (here) went = Math.min(1, went + seconds / CHANGE);
      uniforms.blend.value = went;
      return moving || !here;
    },
  };
}

const CHANGE = 0.42; // seconds, for one screen to give way to the next
const OPEN = -Math.PI / 2 - 0.1; // the lid's angle: a little past upright

/** What the laptop and the phone show, and for how many seconds. Then round again. */
const SHOWS = [
  ["laptop-orchestrator", "phone-threads", 5],
  ["laptop-tested", "phone-thread", 4],
  ["laptop-reviewed", "phone-approval", 4],
  ["laptop-merged", "phone-inbox", 4],
];
const SAYS = "A laptop and a phone. The laptop goes through four screens: an orchestrator thread called Launch week that asks where the total should go on a phone, then a thread called Composer Model Mentions as its agents report their tests, as a review finds two blockers, and as it's told to merge when ready. The phone shows its own list, a thread, an approval, and what needs an answer. They hold still while this has keyboard focus.";

export const desk = {
  ...LOOK,
  build(models, view) {
    const [face, small] = [changing("laptop-orchestrator"), changing("phone-threads")];
    const { bezel, void: dark, titanium } = surface;
    // Its hinge is at the origin, and it is 3.2 across.
    const laptop = make(models.laptop, machined(face.material));
    const lid = laptop.getObjectByName("lid");
    laptop.scale.setScalar(LAPTOP);
    laptop.position.copy(lid.position).multiplyScalar(-LAPTOP);
    glaze(lid, 0.07);
    laptop.add(shade(0.146, 0.1, 0.026));
    const phone = make(models.phone, { titanium, bezel, void: dark, "phone-screen": small.material });
    const gloss = make(models.phone.filter((part) => part.material === "phone-screen"), { "phone-screen": glare(0.12) });
    gloss.position.z = 0.002;
    phone.add(gloss);
    const under = halo(0x2a55ff, 0.5, 4.6, 0.7);
    under.position.set(0, -0.42, 0.4);
    const all = new Group().add(laptop, phone, under);
    view.scene.add(all);

    // They change by themselves while they can be seen, wherever a mouse is. Keyboard focus holds them,
    // and so does a tap, until the next.
    let at = 0, left = SHOWS[0][2];
    const { element } = view;
    const hold = held(element);
    if (!still) {
      element.tabIndex = 0;
      element.setAttribute("aria-label", SAYS);
    }

    const lean = new Lean();
    const lit = new Follow(0, 3);
    const rise = new Follow(0, 3.2);
    let tuck = 0;
    // Where the cable's port is on the page, however the laptop leans, or a point that far out from it.
    const socket = laptop.getObjectByName("port_usbc");
    const port = (out = 0) => onPage(view, 0, 0, out, socket);
    return {
      layout(box, area) {
        phone.scale.setScalar(0.62);
        lid.rotation.x = OPEN;
        const unit = settle(view.camera, all, port, box, area);
        joint.port = port;
        // And the phone stays on the page.
        phone.position.set(1.52, 0.5, 2.3);
        tuck = Math.max(onPage(view, 0.56, 0, 0, phone).x + 10 - document.documentElement.clientWidth, 0) / unit;
      },
      late() {
        lit.value = rise.value = 1;
      },
      update({ step, seconds }) {
        lit.goal = joint.lit || seconds < 0 ? 1 : 0.35;
        const next = SHOWS[(at + 1) % SHOWS.length];
        if (!still && inView(view.box) > 0.4 && !hold.on && !element.matches(":focus-visible")) {
          left -= step;
          const loaded = left < 3 && [face.ready(next[0]), small.ready(next[1])].every(Boolean);
          if (left <= 0 && loaded) {
            at = (at + 1) % SHOWS.length;
            left = next[2];
            face.show(next[0]), small.show(next[1]);
          }
        }
        rise.goal = 1;
        const moving = [lean.step(view.box, step), lit.step(step), face.step(step), small.step(step), rise.step(step)].some(Boolean);
        all.rotation.y = lean.x.value * 0.05;
        all.rotation.x = TIP + lean.y.value * 0.02;
        lid.rotation.x = OPEN + joint.jolt * 0.02; // it gives a little as the plug goes in
        under.material.uniforms.power.value = 0.16 + lit.value * 0.42;
        const { x, y } = { x: lean.x.value, y: lean.y.value };
        phone.position.set(1.52 - tuck + x * 0.02, 0.5, 2.3 + (1 - rise.value) * 0.6);
        phone.rotation.set(-0.06 + y * 0.05, -0.2 + x * 0.12, -0.02);
        return moving;
      },
    };
  },
};
