// The laptop with the diff, the phones, the machines on their floor, the counter, and the chip.
import { BufferAttribute, BufferGeometry, Color, CubicBezierCurve3, Curve, Group, Mesh, MeshPhysicalMaterial, PlaneGeometry, ShaderMaterial, TubeGeometry, Vector2, Vector3, Vector4 } from "three";
import { glaze, LAPTOP } from "./laptop.js";
import { adding, drawn, EMBER, glare, halo, light, LIT, machined, OPEN, ORANGE, screen, surface, tuned } from "./materials.js";
import { make } from "./models.js";
import { clamp, Follow, frame, held, Lean, mix, onPage, page, passed, picture, pixels, smooth, still, upright } from "./shared.js";

/** A phone or a lid with its screen lit and glass over it. */
function lit(parts, name, map, gloss, more) {
  const object = make(parts, { ...more, [name]: screen(map) });
  const sheen = make(parts.filter((part) => part.material === name), { [name]: glare(gloss) });
  sheen.position.z = 0.002;
  return object.add(sheen);
}

// ---- Review -----------------------------------------------------------------------------------

/** A laptop that opens on a diff as it comes up the page, and turns with the pointer or a drag. */
export const review = {
  fov: 14,
  pad: { x: 0.12, y: 0.12 },
  build(models, view) {
    const laptop = make(models.laptop, machined(screen(picture("laptop-diff"))));
    const lid = laptop.getObjectByName("lid");
    glaze(lid, 0.09);
    laptop.scale.setScalar(LAPTOP);
    const blue = halo(0x2a55ff, 0.5, 4.6, 3.6);
    const warm = halo(ORANGE, 0.34, 3.6, 2.6);
    blue.position.set(-0.5, 0.8, -2.2), warm.position.set(1.05, 0.35, -2.1);
    const turn = new Group().add(laptop);
    view.scene.add(blue, warm, turn);
    const lean = new Lean();
    const open = new Follow(still ? 1 : 0, 4.5);
    const target = new Vector3(0, 0.86, 0);
    // A sideways drag turns it. Let go, it comes back to face the reader.
    const spin = new Follow(0, 14);
    let held = null;
    view.element.addEventListener("pointerdown", (event) => {
      held = { x: event.clientX, from: spin.value };
      view.element.setPointerCapture(event.pointerId);
    });
    view.element.addEventListener("pointermove", (event) => {
      if (!held) return;
      spin.pace = 14;
      spin.goal = clamp(held.from + ((event.clientX - held.x) / view.box.width) * 2.4, -1.25, 0.75);
      page.dirty = true;
    });
    for (const end of ["pointerup", "pointercancel", "lostpointercapture"])
      view.element.addEventListener(end, () => {
        held = null;
        if (!still) (spin.goal = 0), (spin.pace = 1.5);
      });
    return {
      layout() {
        frame(view.camera, target, 13, 5.1);
      },
      late: () => (open.value = 1),
      update({ step }) {
        const at = passed(view.box);
        open.goal = still ? 1 : smooth(clamp((at - 0.16) / 0.26));
        const moving = [lean.step(view.box, step), open.step(step), spin.step(step)].some(Boolean);
        lid.rotation.x = mix(-0.02, -Math.PI / 2 - 0.2, open.value);
        turn.rotation.y = 0.5 - open.value * 0.16 + lean.x.value * 0.12 + spin.value;
        turn.rotation.x = lean.y.value * 0.03;
        return moving;
      },
    };
  },
};

// ---- Phones -----------------------------------------------------------------------------------

/**
 * The screens that come down the page, nearest lane first. Each is on one phone, so none shows twice.
 * `back` and `side` are how far a lane is behind the first and to the right of it, in phones' widths.
 */
const LANES = [
  { shows: ["phone-threads", "phone-approval", "phone-changes"], back: 0, side: 0.1, pace: 24, from: 0.1, gap: 2.62 },
  { shows: ["phone-inbox", "phone-thread", "phone-question"], back: 2.6, side: 1.72, pace: 17, from: 0.55, gap: 2.9 },
  { shows: ["phone-search", "phone-details", "phone-new-thread"], back: 6, side: -0.7, pace: 11, from: 0.25, gap: 3.3 },
];
/**
 * What the phones are told, in the words apps/mobile/src/push.ts sends: a thread's title, then what
 * happened or the start of the agent's reply. The threads are ones the screens show. After them, the
 * phones that have that thread open, since the app keeps quiet about it there.
 */
const NEWS = [
  ["Stripe webhook retries", "Needs your approval", "phone-approval"],
  ["Dark mode for receipts", "Finished"],
  ["Upgrade to Node 26", "Failed"],
  ["Fix the double charge on refresh", "Finished"],
  ["Cart totals off by a cent", "Fixed. Totals now add up first and round once, at the end.", "phone-thread", "phone-changes"],
  ["Order confirmation email", "Finished"],
];
const EVERY = 1.3; // seconds between two of them
const STAYS = 4.2; // and how long each is there
const MOST = 4; // at once
const QUIET = 3; // how long a phone's screen is clear after them

/** The notifications: elements that go from phone to phone, each phone's newest in front of the one before. */
function news(first) {
  const free = [first, ...Array.from({ length: still ? 1 : MOST - 1 }, () => first.cloneNode(true))].map((element) => ({ element, on: false, back: new Follow(0, 9) }));
  first.after(...free.slice(1).map(({ element }) => element));
  const queue = [...NEWS]; // the one told longest ago first
  const count = new Map(); // how many each phone has had
  let left = 0.4, last, top = 2;
  return {
    /** Gives the next one to a phone in the middle of the view, going round them all. */
    step(seconds, phones) {
      left -= seconds;
      for (const phone of phones) phone.quiet = Math.max(0, (phone.quiet ?? 0) - seconds);
      const toast = free.find(({ on }) => !on);
      if (left > 0 || !toast) return;
      const here = phones.filter((phone) => phone.shown > 0.9 && !phone.quiet);
      if (!here.length) return;
      // Two in a row on one phone stack. Then it is another's turn.
      const had = (phone) => count.get(phone) ?? 0;
      const phone = here.find((one) => one === last && had(one) % 2 === 1) ?? here.filter((one) => !free.some((other) => other.on && other.phone === one)).sort((a, b) => had(a) - had(b))[0];
      if (!phone) return;
      const [item] = queue.splice(queue.findIndex(([, , ...open]) => !open.includes(phone.name)), 1);
      queue.push(item);
      count.set(phone, had(phone) + 1);
      toast.element.querySelector("b").textContent = item[0];
      toast.element.querySelector("i").textContent = item[1];
      for (const other of free) if (other.on && other.phone === phone) other.back.goal += 1;
      toast.element.style.zIndex = String(top++);
      Object.assign(toast, { on: true, phone, age: 0 });
      toast.back.value = toast.back.goal = 0;
      last = phone;
      left = EVERY;
    },
    /** Puts each on its phone's top edge. `place` says where that is on the page. */
    draw(seconds, place) {
      for (const toast of free) {
        const { style } = toast.element;
        if (!toast.on) {
          style.opacity = "0";
          continue;
        }
        if (!still) toast.age += seconds;
        toast.back.step(seconds);
        const come = still ? 1 : 1 - (1 - clamp(toast.age / 0.5)) ** 3;
        const go = still ? 0 : smooth(clamp((toast.age - STAYS) / 0.45));
        const { x, y, size, shown } = place(toast.phone);
        const back = toast.back.value;
        // It drops in over the top of the screen, and goes up the same way. An older one waits behind.
        const lift = (1 - come) * -64 - go * 46 + back * 15;
        style.translate = `calc(${x.toFixed(1)}px - 50%) calc(${(y + lift * size).toFixed(1)}px - 50%)`;
        style.scale = (size * (0.86 + 0.14 * come) * (1 - 0.07 * back)).toFixed(4);
        style.opacity = (come * (1 - go) * shown * (back > 1.5 ? 0 : 1 - back * 0.25)).toFixed(3);
        style.setProperty("--words", clamp(1 - back * 1.6).toFixed(3)); // or an older one's would show through
        if (go === 1) (toast.on = false), (toast.phone.quiet = QUIET);
      }
    },
  };
}
const SLOPE = { wide: 1, slim: 0.7 }; // the way down, from level: toward the bottom left

export const phones = {
  fov: 20,
  pad: { x: 0.35, y: 0.05 },
  build(models, view) {
    const { titanium, bezel, void: dark } = surface;
    const toasts = news(view.element.querySelector(".toast"));
    const lanes = LANES.map((lane, l) => ({
      ...lane,
      phones: lane.shows.map((name, i) => {
        const holder = new Group().add(lit(models.phone, "phone-screen", picture(name), 0.12, { titanium, bezel, void: dark }));
        view.scene.add(holder);
        return { name, holder, i, phase: l * 1.9 + i * 2.4 };
      }),
    }));
    const lean = new Lean();
    const seen = new Follow(0, 1.7);
    // Dragging pushes them along, and they coast to a stop.
    const push = { speed: 0, at: 0, held: null };
    view.element.addEventListener("pointerdown", ({ clientX: x, clientY: y }) => (push.held = { x, y }));
    addEventListener("pointermove", ({ clientX: x, clientY: y }) => {
      if (!push.held) return;
      const far = (y - push.held.y) * down - (x - push.held.x) * left;
      push.at += far;
      push.speed = far * 40;
      push.held = { x, y };
    }, { passive: true });
    for (const end of ["pointerup", "pointercancel"]) addEventListener(end, () => (push.held = null));
    const hold = held(view.element);
    let wide = 1, drift = 0, slim = false, down = 0, left = 0, level = 0.5;
    return {
      layout(box, area) {
        pixels(view.camera, area.height);
        slim = box.width > document.documentElement.clientWidth * 0.9; // the words are above them, not beside
        const slope = SLOPE[slim ? "slim" : "wide"];
        (down = Math.sin(slope)), (left = Math.cos(slope));
        wide = slim ? clamp(box.width * 0.44, 150, 230) : clamp(Math.min(box.width * 0.29, box.height * 0.285), 170, 290);
        const far = view.camera.position.z;
        for (const lane of lanes) {
          lane.z = -lane.back * wide;
          lane.scale = far / (far - lane.z);
          // Room for a phone to come in whole from past the top, and to leave past the bottom.
          lane.span = Math.max((box.height / down + wide * 3) / lane.scale, lane.phones.length * wide * lane.gap);
        }
      },
      late() {
        seen.value = 1;
        level = passed(view.box);
      },
      update({ step }) {
        const box = view.box;
        const at = passed(box);
        if (at > 0.2) seen.goal = 1;
        lean.step(box, step), seen.step(step);
        if (!push.held) push.at += push.speed * step, (push.speed *= Math.exp(-2.6 * step));
        if (!still && seen.goal && !hold.on) drift += step;
        const scrolled = still ? 0 : (at - level) * box.height * 0.36;
        const away = 1 - seen.value;
        for (const lane of lanes) {
          const share = 1 / (1 + lane.back * 0.3);
          for (const phone of lane.phones) {
            const { holder, i, phase } = phone;
            const start = (i + lane.from) * (lane.span / lane.phones.length);
            const run = start + drift * lane.pace + (scrolled + push.at) * share;
            // How far down its lane it is, from the middle.
            const s = ((((run + lane.span / 2) % lane.span) + lane.span) % lane.span) - lane.span / 2 - away * away * box.height * (0.5 + 0.25 * i);
            const side = (lane.side * (slim ? 0.8 : 1) * wide) / lane.scale + (slim ? 0 : box.width * 0.07);
            const bob = still ? 0 : Math.sin(drift * 0.6 + phase) * 6;
            let x = side - s * left;
            if (slim) {
              // The words are above, so one comes in from past the right edge, not from under them.
              const over = (-s * down + wide * 1.05) * lane.scale - box.height * 0.54;
              const out = (box.width / 2 + wide * lane.scale * 0.85) / lane.scale;
              x = mix(x, Math.max(x, out), clamp(over / (wide * 0.75) + 1) ** 1.5);
            }
            holder.position.set(x, bob - s * down, lane.z);
            holder.scale.setScalar(wide);
            // Each turns a little toward the reader as it passes.
            const off = clamp((s * lane.scale) / (box.height / 2), -1.3, 1.3);
            holder.rotation.set(-0.12 + off * 0.12 + lean.y.value * 0.06, -0.24 + off * 0.14 + lean.x.value * 0.1, -0.3);
            phone.nearness = lane.scale;
            // The middle of its top edge, and whether that is well inside the section.
            const top = (phone.top = onPage(view, 0, 0.83, 0.1, holder));
            const [high, aside] = [top.y - box.y - box.height / 2, top.x - box.x - box.width / 2].map(Math.abs);
            phone.shown = clamp((0.8 - high / (box.height / 2)) * 6) * clamp((box.width / 2 - 24 - aside) / 30) * clamp(seen.value * 2 - 0.9);
          }
        }
        if (!hold.on) toasts.step(still ? 1 : step, lanes.slice(0, 2).flatMap((lane) => lane.phones));
        toasts.draw(hold.on ? 0 : step, ({ holder, shown, nearness, top: { x, y } }) => {
          // As wide as the phone and a little more, and whole on a small screen.
          const size = clamp((holder.scale.x * nearness) / 285, 0.74, 1);
          const half = (380 * size) / 2 + 8;
          const middle = clamp(x, box.x + half, Math.max(box.x + half, box.x + box.width - half));
          return { x: middle - box.x - box.width / 2, y: y - box.y - box.height / 2, size, shown };
        });
        return !still;
      },
    };
  },
};

// ---- Machines ---------------------------------------------------------------------------------

const PLACES = {
  wide: { laptop: [-2.75, -0.35, 20], server: [0.75, 3.5, -16], desktop: [2.85, -0.85, -28] },
  slim: { laptop: [-1.15, -2.7, 9], server: [0.5, 3.35, -8], desktop: [2.2, -1.75, -24] },
};
const FEET = { laptop: [1.6, 1.08], server: [1.4, 2.25], desktop: [0.8, 0.8] };
// The other files are in meters too. The servers stand back a little, and the small desktop comes forward.
const SERVER = 6.2;
const MINI = 12.6;
/** The named ports each cable joins. Each port's own z axis points out of its machine. */
const LINKS = [
  { from: ["laptop", "port_usbc_right"], to: ["server", "port_front"], color: 0x3f74ff },
  { from: ["server", "unit_1_port_front"], to: ["desktop", "port_front"], upright: true, color: ORANGE },
];
const PLUG = 0.13; // a plug's width
const THICK = PLUG * 0.132; // and its cable's radius, as the hero's

/** A cable's run from one plug to the other: down to the floor, and across it in one curve. */
class Run extends Curve {
  constructor(from, to) {
    super();
    const reach = Math.hypot(to.at.x - from.at.x, to.at.y - from.at.y) * 0.46;
    this.line = new CubicBezierCurve3(from.at, from.at.clone().addScaledVector(from.out, reach), to.at.clone().addScaledVector(to.out, reach), to.at);
    this.rise = [from.at.z, to.at.z];
  }
  getPoint(t, target = new Vector3()) {
    this.line.getPoint(t, target);
    const fall = (at, high) => (high - THICK) * (1 - smooth(clamp(at / 0.26)));
    target.z = THICK + fall(t, this.rise[0]) + fall(1 - t, this.rise[1]);
    return target;
  }
}

const STEPS = 22; // pieces of a run that its light on the floor is measured from
const RUNS = "varying vec2 at; varying float facing; void main() { at = uv; vec4 p = modelViewMatrix * vec4(position, 1.); facing = dot(normalize(normalMatrix * normal), normalize(-p.xyz)); gl_Position = projectionMatrix * p; }";
// A soft swell of light, `long` across, that travels the length of the cable.
const SWELL = "uniform vec3 hue; uniform float beat, laps; varying vec2 at; varying float facing; float swell() { float d = at.x * laps - beat; return exp(-d * d * (d > 0. ? 60. : 5.)); }";

/** A lit cable between two ports, the light it throws on the floor, and its reflection. */
function link(uniforms) {
  const glass = new ShaderMaterial({
    uniforms,
    vertexShader: RUNS,
    fragmentShader: `${SWELL}
      void main() {
        float f = clamp(facing, 0., 1.), s = swell();
        vec3 c = hue * mix(.26, .96, f) + pow(f, 9.) * .16 + (hue * .6 + .22) * s * f;
        gl_FragColor = vec4(c, 1.);
      }`,
  });
  const path = { value: Array.from({ length: STEPS + 1 }, () => new Vector2()) };
  const pool = new ShaderMaterial({
    ...adding,
    uniforms: { ...uniforms, path },
    vertexShader: "varying vec2 at; void main() { at = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: `
      uniform vec3 hue; uniform float beat, laps; uniform vec2 path[${STEPS + 1}]; varying vec2 at;
      void main() {
        // How far this spot is from the cable, and how far along it.
        float near = 1e3, along = 0.;
        for (int i = 0; i < ${STEPS}; i++) {
          vec2 run = path[i + 1] - path[i], to = at - path[i];
          float t = clamp(dot(to, run) / dot(run, run), 0., 1.), d = length(to - run * t);
          if (d < near) near = d, along = (float(i) + t) / ${STEPS}.;
        }
        float soft = clamp(1. - near / .42, 0., 1.), d = along * laps - beat;
        float swell = exp(-d * d * (d > 0. ? 60. : 5.));
        gl_FragColor = vec4(hue * soft * soft * soft * (.3 + swell * .5), 0.);
        ${LIT}
      }`,
  });
  const [tube, mirrored, light_] = [new Mesh(new BufferGeometry(), glass), new Mesh(new BufferGeometry(), glass), new Mesh(new BufferGeometry(), pool)];
  light_.renderOrder = 2;
  return {
    tube, mirrored, light: light_, uniforms,
    lay(from, to) {
      const run = new Run(from, to);
      tube.geometry.dispose(), light_.geometry.dispose();
      tube.geometry = mirrored.geometry = new TubeGeometry(run, 128, THICK, 14);
      uniforms.laps.value = run.getLength();
      const [low, high] = [new Vector2(1e3, 1e3), new Vector2(-1e3, -1e3)];
      path.value.forEach((spot, i) => {
        const { x, y } = run.getPointAt(i / STEPS);
        low.min(spot.set(x, y)), high.max(spot);
      });
      const [wide, deep] = [high.x - low.x + 0.9, high.y - low.y + 0.9];
      light_.geometry = new PlaneGeometry(wide, deep).translate((low.x + high.x) / 2, (low.y + high.y) / 2, 0.006);
    },
  };
}

export const machines = {
  fov: 24,
  pad: { x: 0, y: 0.08 },
  build(models, view) {
    const map = picture("laptop-game");
    /** A file with y up, in the floor's units. */
    const stood = (model, scale, face) => {
      const object = make(model, machined(face));
      object.scale.setScalar(scale);
      object.rotation.x = Math.PI / 2;
      return new Group().add(object);
    };
    const machine = {
      laptop() {
        const all = stood(models.laptop, LAPTOP, screen(map));
        const lid = all.getObjectByName("lid");
        lid.rotation.x = -Math.PI / 2 - 0.32;
        glaze(lid, 0.1);
        return all;
      },
      server: () => stood(models.server, SERVER),
      desktop: () => stood(models.mini, MINI),
    };
    const names = Object.keys(machine);
    const real = names.map((name) => machine[name]());
    const mirrored = names.map((name) => machine[name]());
    const above = new Group().add(...real);
    // The floor's reflection is the machines again, upside down under it.
    const below = new Group().add(...mirrored);
    below.scale.z = -1;
    const stands = names.map(() => new Vector4());
    const turns = names.map(() => new Vector2());
    const floor = new Mesh(new PlaneGeometry(60, 60), new ShaderMaterial({
      transparent: true,
      premultipliedAlpha: true,
      uniforms: { stands: { value: stands }, turns: { value: turns }, eye: { value: new Vector3() }, spread: { value: new Vector2(7, 4.6) } },
      vertexShader: "varying vec3 at; void main() { at = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
      fragmentShader: `
        varying vec3 at; uniform vec3 eye; uniform vec2 spread;
        ${OPEN(names.length)}
        void main() {
          vec3 to = normalize(eye - at);
          float mirror = mix(.16, .55, pow(1. - to.z, 3.));
          float far = length((at.xy - vec2(0., .8)) / spread);
          float pool = pow(clamp(1. - far, 0., 1.), 1.6);
          float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5;
          vec3 c = vec3(.09, .22, 1.) * pool * mix(.2, 1., open(at.xy, .55)) * open(at.xy, .1) + n / 255.;
          float edge = smoothstep(1.7, .9, far);
          // Right beside a machine the floor is in its shade, and mirrors nothing.
          gl_FragColor = vec4(max(c, 0.), 1. - mirror * edge * smoothstep(.25, .95, open(at.xy, .16)));
          ${LIT}
        }`,
    }));
    const links = LINKS.map(({ from, to, upright: turned = false, color }) => {
      const line = link({ hue: { value: new Color(color).convertLinearToSRGB() }, beat: { value: -9 }, laps: { value: 1 } });
      above.add(line.tube);
      below.add(line.mirrored);
      const plugs = [above, below].flatMap((group) =>
        [from, to].map((name) => {
          const plug = make(models.plug, { rubber: surface.rubber, steel: surface.steel, lamp: light(color, 1.6) });
          plug.scale.setScalar(PLUG);
          plug.rotation.order = "ZYX";
          if (turned && name === to) plug.rotation.y = Math.PI / 2; // that port is on its side
          group.add(plug);
          return { plug, name };
        }),
      );
      return { ...line, plugs, ends: [from, to] };
    });
    /** Where a port is on the floor, now that its machine stands there. */
    const port = ([on, name]) => {
      const socket = real[names.indexOf(on)].getObjectByName(name);
      socket.updateWorldMatrix(true, false);
      const spot = (z) => root.worldToLocal(new Vector3(0, 0, z).applyMatrix4(socket.matrixWorld));
      const at = spot(0);
      return { at, out: spot(1).sub(at).setZ(0).normalize() };
    };
    const root = upright(below, floor, above, ...links.map((line) => line.light));
    view.scene.add(root);
    const lean = new Lean();
    const slow = new Follow(0, 4);
    let slim = false, start = 0;
    const look = () => {
      const target = slim ? new Vector3(0.1, 0.55, -0.1) : new Vector3(0, 0.62, -0.55);
      frame(view.camera, target, (slim ? 40 : 24) + slow.value * (slim ? 4 : 7), slim ? 7.5 : 10.6, lean.x.value * 5);
      view.camera.updateProjectionMatrix();
      view.camera.updateMatrixWorld();
      const { x, y, z } = view.camera.position;
      floor.material.uniforms.eye.value.set(x, -z, y);
    };
    return {
      layout(box) {
        slim = box.width < 760;
        const places = PLACES[slim ? "slim" : "wide"];
        floor.material.uniforms.spread.value.set(slim ? 3.4 : 6.6, slim ? 3.8 : 4.8);
        names.forEach((name, i) => {
          const [x, y, turn] = places[name];
          const angle = (turn * Math.PI) / 180;
          for (const object of [real[i], mirrored[i]]) {
            object.position.set(x, y, 0);
            object.rotation.z = angle;
          }
          stands[i].set(x, y, ...FEET[name]);
          turns[i].set(Math.cos(angle), Math.sin(angle));
        });
        for (const { lay, plugs, ends } of links) {
          for (const { plug, name } of plugs) {
            const { at, out } = port(name);
            plug.position.copy(at).addScaledVector(out, PLUG * 1.12);
            plug.rotation.z = Math.atan2(out.x, -out.y); // its tip points into the machine
          }
          // The cable starts inside each plug's neck.
          lay(...ends.map(port).map(({ at, out }) => ({ at: at.addScaledVector(out, PLUG * 1.98), out })));
        }
        look();
      },
      update({ now, step }) {
        lean.step(view.box, step);
        slow.goal = still ? 0 : clamp(passed(view.box) * 2 - 1, -1, 1);
        slow.step(step);
        look();
        if (still) return false;
        start ||= now;
        // One swell at a time, there and then back.
        links.forEach(({ uniforms: { beat, laps } }, i) => {
          const t = (((now - start) / 1000 + i * 2.6) % 5.2) / 5.2;
          beat.value = mix(-0.6, laps.value + 1.4, t < 0.5 ? t * 2 : 2 - t * 2);
        });
        return true;
      },
    };
  },
};

// ---- Counter ----------------------------------------------------------------------------------

const COUNT = 1080;
const LASTS = 3.8; // seconds
const WHEELS = [1000, 100, 10, 1]; // what one step of each is worth
const SLOTS = [-1.8, -0.34, 0.72, 1.78];

export const counter = {
  fov: 16,
  pad: { x: 0.12, y: 0.4 },
  build(models, view) {
    const strip = drawn(2560, 366, (ctx, w, h) => {
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#fff";
      ctx.textAlign = "center";
      ctx.font = "600 292px -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', Inter, Roboto, sans-serif";
      for (let n = 0; n < 10; n++) ctx.fillText(String(n), n * 256 + 128, h / 2 + 104);
    });
    /** A leaf that shows the top of one digit on its face, and the bottom of another on its back. */
    const leaf = () => {
      const material = tuned(new MeshPhysicalMaterial({ color: 0x232838, roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.35, map: strip }), "leaf", {
        uniforms: { front: { value: 0 }, back: { value: 0 } },
        head: "uniform float front, back;",
        color: `
          vec2 at = vec2(spot.x + .5, .5 - spot.y * sign(face.z) / 1.424);
          float ink = texture2D(map, vec2((at.x + (face.z > 0. ? front : back)) / 10., at.y)).r * step(.6, abs(face.z));
          diffuseColor.rgb = mix(diffuse * (.75 + .5 * abs(spot.y)), vec3(.95, .96, 1.), ink);`,
        glow: "totalEmissiveRadiance += vec3(.9, .94, 1.) * ink * .3;",
      });
      const object = make(models.leaf, { leaf: material });
      object.children[0].position.z = -0.025;
      return { object, show: (a, b) => ((material.with.front.value = a), (material.with.back.value = b)) };
    };
    const all = new Group();
    const { steel, void: dark } = surface;
    all.add(make(models.case, { steel, void: dark }));
    const wheels = WHEELS.map((worth, i) => {
      const [top, bottom, flap] = [leaf(), leaf(), leaf()];
      const group = new Group().add(top.object, bottom.object, flap.object);
      bottom.object.rotation.x = Math.PI;
      for (const side of [-1, 1]) {
        const pin = make(models.pin, { steel });
        pin.position.set(side * 0.515, 0, -0.02);
        group.add(pin);
      }
      group.position.set(SLOTS[i], 0, 0.13);
      all.add(group);
      return { top, bottom, flap, worth };
    });
    const comma = new Mesh(new PlaneGeometry(0.4, 0.5), new MeshPhysicalMaterial({
      color: 0, transparent: true, emissive: 0xffffff, emissiveIntensity: 0.55,
      alphaMap: drawn(128, 160, (ctx) => {
        ctx.fillStyle = "#fff";
        ctx.font = "600 200px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(",", 32, 96);
      }),
    }));
    comma.position.set(-1.07, -0.42, 0.06);
    comma.scale.y = -1;
    comma.material.side = 2;
    all.add(comma);
    view.scene.add(all);
    view.scene.environmentRotation.x = 0.6;
    const lean = new Lean();
    let began = still ? -1 : 0;
    view.element.addEventListener("click", () => (began = still ? -1 : performance.now()));
    return {
      layout(box, area) {
        pixels(view.camera, area.height);
        all.scale.setScalar(box.width / 5.12);
      },
      // Its number was there to read while it wasn't, so it doesn't go back to 0.
      late: () => (began = -1),
      update({ now, step }) {
        // It waits at 0 until it is well on the screen, wherever the page was opened.
        const middle = view.box.y + view.box.height / 2 - scrollY;
        if (began === 0 && middle < innerHeight * 0.8 && middle > 0) began = now + 250;
        const t = began < 0 ? 1 : began ? clamp((now - began) / 1000 / LASTS) : 0;
        const count = COUNT * (1 - (1 - t) ** 3.2);
        const pace = ((COUNT * 3.2) / LASTS) * (1 - t) ** 2.2; // a second
        for (const { top, bottom, flap, worth } of wheels) {
          const whole = Math.floor(count / worth + 1e-9);
          // A leaf starts to fall a moment before its number is reached, and lands as it is.
          const part = t < 1 && t > 0 ? clamp(1 - ((whole + 1) * worth - count) / clamp(pace * 0.22, 1, worth)) : 0;
          const from = whole % 10;
          const to = part ? (from + 1) % 10 : from;
          top.show(to, to);
          bottom.show(from, from);
          flap.object.visible = part > 0;
          flap.show(from, to);
          flap.object.rotation.x = smooth(part) * Math.PI;
        }
        const turning = t < 1;
        const moving = lean.step(view.box, step, 1);
        all.rotation.set(-0.06 + lean.y.value * 0.1, lean.x.value * 0.14, 0);
        return moving || turning;
      },
    };
  },
};

// ---- Chip -------------------------------------------------------------------------------------

/** The mark's own colors, lit a little from inside. */
const marks = (power, first, ember) =>
  Object.fromEntries(
    [["mark-first", first], ["mark-second", EMBER, ember], ["mark-both", 0xffffff]].map(([name, color, own = power]) => [
      name,
      new MeshPhysicalMaterial({ color, roughness: 0.32, clearcoat: 0.6, clearcoatRoughness: 0.2, emissive: color, emissiveIntensity: own }),
    ]),
  );

/** Circuit traces that run out from the socket, turn once, and end at a via. */
const traces = () =>
  drawn(1024, 1024, (ctx, n) => {
    ctx.fillStyle = "#04102f";
    ctx.fillRect(0, 0, n, n);
    ctx.strokeStyle = ctx.fillStyle = "#2f62e0";
    ctx.lineWidth = 3.4;
    ctx.lineJoin = "round";
    for (let side = 0; side < 4; side++) {
      for (let k = 0; k < 30; k++) {
        const x = 0.27 + k * 0.016;
        const bend = 0.29 - (0.1 * Math.abs(k - 14.5)) / 14.5 - 0.01 * (k % 3);
        const slide = (k - 14.5) * 0.0105;
        const end = [(x + slide) * n, (0.075 + 0.028 * (k % 4)) * n];
        ctx.beginPath();
        ctx.moveTo(x * n, 0.31 * n);
        ctx.lineTo(x * n, bend * n);
        ctx.lineTo((x + slide) * n, (bend - Math.abs(slide)) * n);
        ctx.lineTo(...end);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(...end, 5.6, 0, 7);
        ctx.fill();
      }
      ctx.translate(n, 0);
      ctx.rotate(Math.PI / 2);
    }
  });

export const chip = {
  fov: 6,
  pad: { x: 0.1, y: 0.12 },
  build(models, view) {
    const { steel, navy, gold, void: dark, lamp } = surface;
    const part = new MeshPhysicalMaterial({ color: 0x0a0d16, roughness: 0.4, clearcoat: 0.3 });
    const enamel = new MeshPhysicalMaterial({ color: 0x1b46ee, roughness: 0.42, clearcoat: 0.4, clearcoatRoughness: 0.28, envMapIntensity: 0.55 });
    tuned(enamel, "enamel", { glow: "totalEmissiveRadiance += vec3(.03, .10, .9) * (.16 + .4 * exp(-spot.z * 9.) * (1. - abs(face.z)));" });
    const well = new MeshPhysicalMaterial({ color: 0x0d1c52, roughness: 0.5, metalness: 0.3, emissive: 0x0a1f7a, emissiveIntensity: 0.35 });
    const board = new MeshPhysicalMaterial({ map: traces(), roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.25, envMapIntensity: 0.25 });
    tuned(board, "board", { glow: "totalEmissiveRadiance += diffuseColor.rgb * .9;" });
    const die = new MeshPhysicalMaterial({
      metalness: 0.4, roughness: 0.25, clearcoat: 0.8, clearcoatRoughness: 0.12,
      map: drawn(512, 512, (ctx, n) => {
        ctx.fillStyle = "#1b43c8";
        ctx.fillRect(0, 0, n, n);
        ctx.fillStyle = "#fff";
        ctx.textAlign = "center";
        ctx.font = "600 116px ui-monospace, 'SF Mono', Menlo, Consolas, monospace";
        ctx.fillText("plxd", n / 2, n / 2 + 34);
      }),
    });
    const layers = [
      make(models["chip-tray"], { steel: navy, well, void: dark, lamp }),
      make(models["chip-board"], { pcb: board, gold, steel, die, part }),
      make(models["chip-lid"], { enamel, steel, ...marks(0.3, 0x8fb4ff, 0.75) }),
    ];
    const turn = new Group().add(...layers);
    turn.rotation.z = -0.489;
    const root = upright(turn);
    view.scene.add(root);
    view.scene.environmentRotation.y = 0.8;
    const lean = new Lean();
    const lift = new Follow(0, 5.7);
    const target = new Vector3(0, 0.36, 0);
    return {
      layout() {
        frame(view.camera, target, 35.6, 5.19 * 1.2);
      },
      late: () => (lift.value = 1),
      update({ step }) {
        // Closed as it comes in from below, apart by the time it is centered, and closed again on the way back.
        const { y, height } = view.box;
        const seen = clamp((scrollY + innerHeight * 0.98 - y - height * 0.3) / (innerHeight * 0.5));
        const moving = lean.step(view.box, step, 0);
        const over = Boolean(lean.x.goal || lean.y.goal);
        lift.goal = still ? 1 : smooth(seen) * (over ? 1.14 : 1);
        const lifting = lift.step(step);
        const up = lift.value;
        layers[0].position.z = -0.057 - 1.594 * up;
        layers[1].position.z = 0.114 - 0.342 * up;
        layers[2].position.z = 0.285 + 1.594 * up;
        turn.rotation.z = -0.489 + lean.x.value * 0.06;
        root.rotation.x = -Math.PI / 2 + lean.y.value * 0.03;
        return moving || lifting;
      },
    };
  },
};
