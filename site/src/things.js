// The phones, the machines on their floor, the glass block, the counter, and the chip.
import { BufferAttribute, BufferGeometry, Color, CubicBezierCurve3, Curve, Group, Mesh, MeshPhysicalMaterial, PlaneGeometry, ShaderMaterial, TubeGeometry, Vector2, Vector3, Vector4 } from "three";
import { glaze, LAPTOP } from "./desk.js";
import { adding, drawn, EMBER, glare, halo, light, machined, OPEN, ORANGE, screen, surface, tuned } from "./materials.js";
import { make } from "./models.js";
import { clamp, Follow, frame, Lean, mix, onPage, passed, picture, pixels, smooth, still, upright } from "./shared.js";

/** A phone or a lid with its screen lit and glass over it. */
function lit(parts, name, map, gloss, more) {
  const object = make(parts, { ...more, [name]: screen(map) });
  const sheen = make(parts.filter((part) => part.material === name), { [name]: glare(gloss) });
  sheen.position.z = 0.002;
  return object.add(sheen);
}

// ---- Phones -----------------------------------------------------------------------------------

/** The screens that come across, nearest lane first. Each is on one phone, so none shows twice. */
const LANES = [
  { shows: ["phone-threads", "phone-approval", "phone-changes"], back: 0, pace: 22, from: 0, lift: 0 },
  { shows: ["phone-inbox", "phone-thread", "phone-question"], back: 2.1, pace: 15, from: 0.36, lift: 0.17 },
  { shows: ["phone-search", "phone-details", "phone-new-thread"], back: 5.2, pace: 10, from: 0.68, lift: 0.46 },
];
const ASKS = "phone-approval"; // the one the notification belongs to

export const phones = {
  at: "#tilt",
  needs: ["phone"],
  fov: 20,
  pad: { x: 0, y: 0.12 },
  build(models, view) {
    const { titanium, bezel, void: dark } = surface;
    const toast = view.element.querySelector(".toast");
    // A narrow screen has room for two lanes.
    const lanes = LANES.slice(0, document.documentElement.clientWidth < 700 ? 2 : 3).map((lane, l) => ({
      ...lane,
      phones: lane.shows.map((name, i) => {
        const holder = new Group().add(lit(models.phone, "phone-screen", picture(`/screens/${name}.avif`), 0.12, { titanium, bezel, void: dark }));
        view.scene.add(holder);
        return { name, holder, i, phase: l * 1.9 + i * 2.4 };
      }),
    }));
    const lean = new Lean();
    const seen = new Follow(0, 1.9);
    // Dragging pushes them along, and they coast to a stop.
    const push = { speed: 0, at: 0, held: null };
    view.element.addEventListener("pointerdown", (event) => (push.held = event.clientX));
    addEventListener("pointermove", (event) => {
      if (push.held === null) return;
      push.at += event.clientX - push.held;
      push.speed = (event.clientX - push.held) * 40;
      push.held = event.clientX;
    }, { passive: true });
    for (const end of ["pointerup", "pointercancel"]) addEventListener(end, () => (push.held = null));
    let wide = 1, drift = 0;
    return {
      layout(box, area) {
        pixels(view.camera, area.height);
        wide = clamp(box.width * 0.2, 196, 300);
        const far = view.camera.position.z;
        for (const lane of lanes) {
          lane.z = -lane.back * wide;
          lane.scale = far / (far - lane.z);
          // Room for the lane's phones to come in from one side and leave at the other.
          lane.span = Math.max((box.width + wide * 1.7) / lane.scale, lane.phones.length * wide * (lane.back ? 1.9 : 1.72));
        }
      },
      update({ step }) {
        const box = view.box;
        const at = passed(box);
        if (at > 0.24) seen.goal = 1;
        lean.step(box, step), seen.step(step);
        if (push.held === null) push.at += push.speed * step, (push.speed *= Math.exp(-2.6 * step));
        if (!still && seen.goal) drift += step;
        const scrolled = still ? 0 : (at - 0.5) * box.width * 0.42;
        const away = 1 - seen.value;
        for (const lane of lanes) {
          for (const { name, holder, i, phase } of lane.phones) {
            // The thread list starts in the middle, and the lanes behind fill the gaps.
            const start = (i + lane.from) * (lane.span / lane.phones.length);
            const run = start - (drift * lane.pace + (scrolled - push.at) / (1 + lane.back * 0.35));
            const x = ((((run + lane.span / 2) % lane.span) + lane.span) % lane.span) - lane.span / 2 + away * away * box.width * (0.5 + 0.2 * i);
            const share = (x * lane.scale) / (box.width / 2);
            const bob = still ? 0 : Math.sin(drift * 0.6 + phase) * 7;
            holder.position.set(x, -x * 0.07 + (lane.lift + (lane.back ? 0 : (i % 2 ? 1 : -1) * 0.05)) * wide + bob, lane.z);
            holder.scale.setScalar(wide);
            // Each turns a little toward the reader as it passes.
            holder.rotation.set(-0.1 + lean.y.value * 0.06, -0.12 - clamp(share, -1.2, 1.2) * 0.3 + lean.x.value * 0.1, -0.19);
            if (name !== ASKS || !toast) continue;
            const spot = onPage(view, 0, -0.16, 0.3, holder);
            toast.style.translate = `${(spot.x - box.x - box.width / 2).toFixed(1)}px ${(spot.y - box.y - box.height / 2).toFixed(1)}px`;
            toast.style.opacity = (clamp((1.12 - Math.abs(share)) * 5) * clamp(seen.value * 2 - 0.9)).toFixed(3);
          }
        }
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
  at: "#floor",
  needs: ["laptop", "server", "mini", "keys"],
  fov: 24,
  pad: { x: 0, y: 0.08 },
  build(models, view) {
    const map = picture("/screens/laptop-game.avif");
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

// ---- Glass ------------------------------------------------------------------------------------

/** The mark's own colors, lit a little from inside. */
const marks = (power, first = 0x2f6bff, ember = power) =>
  Object.fromEntries(
    [["mark-first", first], ["mark-second", EMBER, ember], ["mark-both", 0xffffff]].map(([name, color, own = power]) => [
      name,
      new MeshPhysicalMaterial({ color, roughness: 0.32, clearcoat: 0.6, clearcoatRoughness: 0.2, emissive: color, emissiveIntensity: own }),
    ]),
  );

export const glass = {
  at: "#glass",
  solid: true,
  needs: ["glass"],
  fov: 20,
  pad: { x: 0.3, y: 0.3 },
  build(models, view) {
    const clear = new MeshPhysicalMaterial({
      color: 0xf4f7ff,
      roughness: 0.02,
      transmission: 1,
      thickness: 0.75,
      ior: 1.32,
      dispersion: 0.4,
      attenuationColor: new Color(0x4d7dff),
      attenuationDistance: 2.6,
      specularIntensity: 1,
      envMapIntensity: 1.15,
    });
    // Light gathers in the bevels, as it does in a real block.
    tuned(clear, "glass", { glow: "float rim = 1. - smoothstep(.6, .99, max(abs(face.x), max(abs(face.y), abs(face.z)))); totalEmissiveRadiance += vec3(.12, .28, 1.) * rim * .5;" });
    const turn = new Group();
    turn.add(
      make(models.plinth, { plinth: surface.navy, glow: light(0x7ea6ff, 2.4) }),
      make(models.mark, marks(0.9, 0x3f7dff, 2.4)),
      make(models.block, { glass: clear }),
    );
    const root = upright(turn);
    const back = halo(0x2350ff, 0.62, 6.6);
    back.position.set(0, 1.6, -2.4);
    back.material.transparent = false; // so the glass bends it
    back.renderOrder = -1;
    const foot = halo(0x2350ff, 0.42, 6.4, 1.6);
    foot.position.set(0, 0.05, -1.4);
    view.scene.add(back, root, foot);
    const lean = new Lean();
    const target = new Vector3(0, 1.36, 0);
    return {
      layout() {
        frame(view.camera, target, 8, 8.2);
      },
      update({ now, step }) {
        const scrolled = still ? 0 : clamp(passed(view.box)) - 0.5;
        lean.step(view.box, step, 0.8);
        turn.rotation.z = 0.36 - scrolled * 0.5 + lean.x.value * 0.2 + (still ? 0 : Math.sin(now / 3400) * 0.05);
        root.rotation.x = -Math.PI / 2 + lean.y.value * 0.04;
        return true;
      },
    };
  },
};

// ---- Counter ----------------------------------------------------------------------------------

const DIGITS = [1, 0, 8, 0];
const SLOTS = [-1.8, -0.34, 0.72, 1.78];

export const counter = {
  at: "#flip",
  needs: ["counter"],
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
    const wheels = DIGITS.map((digit, i) => {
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
      return { top, bottom, flap, digit, turned: 0, turns: i ? 11 + (i - 1) * 7 : 1 };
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
    /** How many whole turns and what share of the next a wheel has made after `t` seconds: quick, then slower. */
    const at = (wheel, t) => {
      const total = wheel.turns * 0.125 + 0.5;
      const share = clamp(t / total);
      return wheel.turns * (1 - (1 - share) ** 1.7);
    };
    return {
      layout(box, area) {
        pixels(view.camera, area.height);
        all.scale.setScalar(box.width / 5.12);
      },
      update({ now, step }) {
        const top = view.box.y + view.box.height;
        if (began === 0 && scrollY + innerHeight * 0.88 > top) began = now;
        const t = began < 0 ? 1e3 : began ? (now - began) / 1000 : 0;
        let turning = began === 0;
        const hundreds = at(wheels[1], t);
        wheels.forEach((wheel, i) => {
          // The thousands turn over as the hundreds come around, so it only ever counts up to the number.
          const turned = i ? at(wheel, t) : clamp(hundreds - wheels[1].turns + 1);
          const whole = Math.min(Math.floor(turned + 1e-6), wheel.turns);
          const part = whole === wheel.turns ? 0 : turned - whole;
          const from = (wheel.digit + 100 - wheel.turns + whole) % 10;
          const to = part ? (from + 1) % 10 : from;
          wheel.top.show(to, to);
          wheel.bottom.show(from, from);
          wheel.flap.object.visible = part > 0;
          wheel.flap.show(from, to);
          wheel.flap.object.rotation.x = smooth(clamp(part)) * Math.PI;
          if (whole < wheel.turns) turning = true;
        });
        const moving = lean.step(view.box, step, 1);
        all.rotation.set(-0.06 + lean.y.value * 0.1, lean.x.value * 0.14, 0);
        return moving || turning;
      },
    };
  },
};

// ---- Proof ------------------------------------------------------------------------------------

/** A laptop that opens as it comes up the page, on the thread the words beside it are about. */
export const proof = {
  at: "#proof",
  needs: ["laptop"],
  fov: 14,
  pad: { x: 0.12, y: 0.12 },
  build(models, view) {
    const laptop = make(models.laptop, machined(screen(picture("/screens/laptop-ci.avif"))));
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
    return {
      layout() {
        frame(view.camera, target, 13, 5.1);
      },
      update({ step }) {
        const at = passed(view.box);
        open.goal = still ? 1 : smooth(clamp((at - 0.16) / 0.26));
        const moving = [lean.step(view.box, step), open.step(step)].some(Boolean);
        lid.rotation.x = mix(-0.02, -Math.PI / 2 - 0.2, open.value);
        turn.rotation.y = 0.5 - open.value * 0.16 + lean.x.value * 0.09;
        turn.rotation.x = lean.y.value * 0.03;
        return moving;
      },
    };
  },
};

// ---- Chip -------------------------------------------------------------------------------------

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
  at: "#chip",
  needs: ["chip"],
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
