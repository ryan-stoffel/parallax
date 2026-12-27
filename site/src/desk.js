// The cable that leaves the hero's bar, and the laptop and phone it joins.
import { BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Mesh, MeshPhysicalMaterial, Vector2 } from "three";
import { braid, glare, halo, light, machined, ORANGE, screen, shade, surface, tuned } from "./materials.js";
import { make } from "./models.js";
import { clamp, Follow, Lean, mix, onPage, passed, picture, pixels, pointer, smooth, Spring, still } from "./shared.js";
import { hero } from "./keys.js";

const COUNT = 180; // points along the cable
const SIDES = 16; // and around it
const FINE = 240; // steps the curve is measured in
// Along a plug from its origin, in its own width: where its shoulder stops inside the hero's dock and
// against the laptop's side, and where the cable starts.
const DOCKED = 1.28;
const FLUSH = 1.12;
const NECK = 0.86;
const HOVER = 0.72; // how far off the laptop it lines up before it goes in
const RUN = HOVER + 0.3; // the straight stretch before the plug, which takes that move
const BEND = 1.25; // the radius of the turn into it

/** How wide a plug is, and how much room the cable needs beside the laptop's port. */
const plugged = () => clamp(document.documentElement.clientWidth / 1440, 0.4, 1) * 46;
const margin = () => {
  const wide = document.documentElement.clientWidth;
  return clamp(wide * 0.022, 9, 34) + Math.max(0, (wide - 1480) * 0.39);
};
const room = (unit) => (FLUSH + NECK + RUN + BEND) * unit + margin();

/**
 * The way from the hero's plug to the laptop's: across above the heading, down the page's side, and
 * round into the port along its own axis. Points as [x, y, distance].
 */
function way(from, port, axis, over, unit, edge) {
  const out = (n) => ({ x: port.x + axis.x * n * unit, y: port.y + axis.y * n * unit });
  // It runs straight in from the page's side, however far that is.
  const radius = BEND * unit;
  const run = Math.max(RUN, (port.x - edge) / unit - FLUSH - NECK - BEND);
  const [end, turn] = [out(FLUSH + NECK), out(FLUSH + NECK + run)];
  const angle = Math.atan2(-axis.x, axis.y); // from straight down to the way in
  const center = { x: turn.x + Math.cos(angle) * radius, y: turn.y + Math.sin(angle) * radius };
  const side = center.x - radius;
  const drop = from.y - over;
  const points = [];
  const add = (x, y) => {
    const last = points.at(-1);
    points.push([x, y, last ? last[2] + Math.hypot(x - last[0], y - last[1]) : 0]);
  };
  for (let i = 0; i <= 90; i++) {
    const [t, u] = [i / 90, 1 - i / 90];
    const across = 3 * u * t * t + t * t * t;
    add(mix(from.x, side, across), from.y - drop * (3 * u * u * t * 0.88 + 3 * u * t * t * 0.12 + t * t * t));
  }
  for (let i = 1; i <= 30; i++) add(side, mix(over, center.y, i / 30));
  for (let i = 1; i <= 30; i++) add(center.x - Math.cos((angle * i) / 30) * radius, center.y - Math.sin((angle * i) / 30) * radius);
  for (let i = 1; i <= 10; i++) add(mix(turn.x, end.x, i / 10), mix(turn.y, end.y, i / 10));
  return points;
}

export const cable = {
  at: "#cable",
  needs: ["keys"],
  fov: 12,
  /** From the hero's port down to the laptop's. */
  place() {
    if (!hero.port || !desk.port) return null;
    const width = document.documentElement.clientWidth;
    const [from, to] = [hero.port(), desk.port()];
    return { x: 0, y: from.y - 60, width, height: to.y - from.y + 140 };
  },
  build(models, view) {
    const ring = SIDES + 1;
    const [spots, normals, along, tangents] = [3, 3, 2, 4].map((width) => new BufferAttribute(new Float32Array(COUNT * ring * width), width));
    const index = [];
    for (let i = 0; i < COUNT - 1; i++)
      for (let k = 0; k < SIDES; k++) {
        const a = i * ring + k;
        index.push(a, a + 1, a + ring, a + 1, a + ring + 1, a + ring);
      }
    const geometry = new BufferGeometry();
    Object.entries({ position: spots, normal: normals, uv: along, tangent: tangents }).forEach(([name, attribute]) => geometry.setAttribute(name, attribute));
    geometry.setIndex(index);
    const [pulse, laps] = [{ value: -1 }, { value: 1 }];
    const jacket = tuned(new MeshPhysicalMaterial({ color: 0x6b7488, roughness: 0.46, normalMap: braid(), normalScale: new Vector2(0.9, 0.9), clearcoat: 0.2, clearcoatRoughness: 0.5 }), "jacket", {
      uniforms: { pulse, laps, warm: { value: new Color(ORANGE) } },
      head: "uniform float pulse, laps; uniform vec3 warm;",
      color: "float weave = texture2D(normalMap, vNormalMapUv).a; diffuseColor.rgb *= mix(.08, 1., weave * weave);",
      glow: "float ahead = (pulse * laps - vNormalMapUv.x) * .11; totalEmissiveRadiance += warm * (.35 + weave) * 1.7 * smoothstep(-.12, 0., ahead) * exp(-max(ahead, 0.) * 1.5);",
    });
    const tube = new Mesh(geometry, jacket);
    tube.frustumCulled = false;
    const lamps = [0, 1].map(() => light(ORANGE, 0.12));
    const ends = lamps.map((lamp, i) => {
      const plug = make(models.plug, { rubber: surface.rubber, steel: surface.steel, lamp });
      const dock = i ? new Group() : make(models.dock, { dock: surface.navy, void: surface.void, lamp });
      const glow = halo(0xff6a2a, 0, 5.2, 3.4);
      glow.position.set(0, 0.3, -0.6);
      dock.add(glow);
      // The first plug points up into the bar. The second lies flat, as the laptop's port does.
      if (i) plug.rotation.set(0, -Math.PI / 2, 0, "ZYX");
      else dock.rotation.z = Math.PI;
      return { plug, dock, glow, lamp };
    });
    view.scene.add(tube, ...ends.flatMap(({ plug, dock }) => [plug, dock]));
    view.scene.environmentRotation.set(0.5, 0.5, 0);
    view.scene.environmentIntensity = 1.4;
    const travel = new Follow(still ? 1 : 0, 6);
    const slack = { x: new Spring(0, 26, 4.6), y: new Spring(0, 26, 5.4) };
    const jolt = new Spring(0, 320, 15);
    const power = new Follow(still ? 1 : 0, 9);
    const steps = Array.from({ length: FINE + 1 }, () => [0, 0, 0]);
    const heading = document.querySelector("#desk h2");
    let unit = 1, over = 0, seat = still ? 1 : 0, joined = 0, was = scrollY;

    /** Lays the braid over the curve: rings the same distance apart, all as thick, square to its run. */
    const lay = (at, r) => {
      let total = 0;
      steps.forEach((step, i) => {
        const [x, y] = at(i / FINE);
        if (i) total += Math.hypot(x - steps[i - 1][0], y - steps[i - 1][1]);
        step[0] = x, step[1] = y, step[2] = total;
      });
      const pitch = r * 2.1;
      laps.value = total / pitch;
      for (let i = 0, k = 0; i < COUNT; i++) {
        const goal = (i / (COUNT - 1)) * total;
        while (k < FINE - 1 && steps[k + 1][2] < goal) k++;
        const [a, b, before, after] = [steps[k], steps[k + 1], steps[Math.max(k - 1, 0)], steps[Math.min(k + 2, FINE)]];
        const t = clamp((goal - a[2]) / (b[2] - a[2] || 1));
        // Its direction is blended between the two steps, or the light on it would show facets.
        let [tx, ty] = [mix(b[0] - before[0], after[0] - a[0], t), mix(b[1] - before[1], after[1] - a[1], t)];
        const size = Math.hypot(tx, ty) || 1;
        tx /= size, ty /= size;
        const [x, y] = [mix(a[0], b[0], t), mix(a[1], b[1], t)];
        for (let side = 0; side < ring; side++) {
          const angle = (side / SIDES) * Math.PI * 2;
          const [c, s] = [Math.cos(angle), Math.sin(angle)];
          const at_ = i * ring + side;
          normals.setXYZ(at_, -ty * c, tx * c, s);
          spots.setXYZ(at_, x - ty * c * r, y + tx * c * r, s * r);
          tangents.setXYZW(at_, tx, ty, 0, 1);
          along.setXY(at_, goal / pitch, (side / SIDES) * 3);
        }
      }
      for (const attribute of [spots, normals, tangents, along]) attribute.needsUpdate = true;
    };

    return {
      layout(box) {
        pixels(view.camera, box.height);
        unit = plugged();
        over = heading.getBoundingClientRect().top + scrollY;
        for (const { plug, dock } of ends) plug.scale.setScalar(unit), dock.scale.setScalar(unit);
      },
      update({ now, step }) {
        const box = view.box;
        const local = ({ x, y }) => ({ x: x - box.x - box.width / 2, y: box.y + box.height / 2 - y });
        const [bar, port, beyond] = [hero.port(), desk.port(), desk.port(0.01)].map(local);
        const far = Math.hypot(beyond.x - port.x, beyond.y - port.y) || 1;
        const axis = { x: (beyond.x - port.x) / far, y: (beyond.y - port.y) / far };
        const first = { x: bar.x, y: bar.y - DOCKED * unit };
        const route = way({ x: first.x, y: first.y - NECK * unit }, port, axis, local({ x: 0, y: over }).y + 0.2 * unit, unit, local({ x: margin(), y: 0 }).x);
        // Scrolling carries the free end from under the bar to a point in line with the laptop's port.
        const from = box.y + 60 - innerHeight * 0.8;
        const to = box.y + box.height - 80 - innerHeight * 0.88;
        travel.goal = still ? 1 : clamp((scrollY - from) / Math.max(to - from, 1));
        travel.step(step);
        const t = travel.value;
        // Then it goes in by itself: it gathers speed, slows, and stops against the shoulder.
        const going = t > 0.992;
        seat = still ? 1 : clamp(seat + (going ? step / 0.62 : -step / 0.3));
        if (seat === 1 && !joined) {
          joined = now;
          if (!still) jolt.speed = -9;
        } else if (seat < 1) joined = 0;
        jolt.step(step);
        power.goal = joined ? 1 : 0;
        power.step(step);
        desk.lit = Boolean(joined);
        desk.jolt = jolt.value;

        // The slack swings after the page, and settles.
        const speed = clamp((scrollY - was) / Math.max(step, 0.004) / 1600, -1, 1);
        was = scrollY;
        slack.y.goal = still ? 0 : speed * 1.1 * unit;
        slack.x.goal = still ? 0 : speed * 0.4 * unit + Math.sin(now / 1700) * 0.07 * unit;
        slack.x.step(step), slack.y.step(step);
        // How much of the way is paid out: as far down the page as the scroll asks, then the last straight bit.
        const whole = route.at(-1)[2];
        const [least, most] = [3.4 * unit, whole - HOVER * unit];
        const [top, floor] = [route[0][1], route.at(-1)[1]];
        const goal = mix(top - least, floor, t);
        let k = route.findIndex(([, y]) => y <= goal);
        if (k < 1) k = route.length - 1;
        const [a, b] = [route[k - 1], route[k]];
        const paid = mix(a[2], b[2], clamp((a[1] - goal) / (a[1] - b[1] || 1)));
        const reach = seat > 0 ? mix(most, whole, smooth(seat)) : mix(Math.min(paid, most), most, smooth(clamp((t - 0.86) / 0.13)));
        const swing = still ? 0 : (1 - smooth(clamp(t * 1.6))) * Math.sin(now / 1100) * 0.3 * unit;
        let m = 1;
        const at = (u) => {
          const s = u * reach;
          if (u === 0) m = 1;
          while (m < route.length - 1 && route[m][2] < s) m++;
          const [c, d] = [route[m - 1], route[m]];
          const n = (s - c[2]) / (d[2] - c[2]);
          const loose = 16 * u * u * (1 - u) * (1 - u); // slack: most in the middle, and none of it at the plugs
          return [mix(c[0], d[0], n) + slack.x.value * loose + swing * u * u, mix(c[1], d[1], n) + slack.y.value * loose];
        };
        lay(at, 0.132 * unit);
        const [tail, tip] = [steps[FINE - 3], steps[FINE]];
        const long = Math.hypot(tip[0] - tail[0], tip[1] - tail[1]);
        const ahead = seat > 0 ? { x: -axis.x, y: -axis.y } : { x: (tip[0] - tail[0]) / long, y: (tip[1] - tail[1]) / long };
        ends[0].dock.position.set(bar.x, bar.y, 0);
        ends[0].plug.position.set(first.x, first.y, 0);
        ends[1].dock.position.set(port.x, port.y, 0);
        ends[1].plug.position.set(tip[0] + ahead.x * NECK * unit, tip[1] + ahead.y * NECK * unit, 0);
        ends[1].plug.rotation.z = Math.atan2(-ahead.x, ahead.y);

        // The bar's end is always live; the other lights once it is home, and then so does the laptop.
        [1, power.value].forEach((on, i) => {
          ends[i].lamp.color.set(ORANGE).multiplyScalar(0.12 + on * 2.9);
          ends[i].glow.material.uniforms.power.value = on * (i ? 0.36 : 0.14);
        });
        pulse.value = joined && !still ? ((now - joined) % 4200) / 1500 : -9;
        return true;
      },
    };
  },
};

/** A screen that goes from one picture to the next through the app's own dark, so no two are ever mixed. */
function changing(first) {
  const maps = {};
  const get = (name) => (maps[name] ??= screen(picture(`/screens/${name}.avif`)).map);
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
export const LAPTOP = 10.24; // the laptop's file is in meters
const OPEN = -Math.PI / 2 - 0.1; // the lid's angle: a little past upright

/** Puts glass over a lid's screen. */
export function glaze(lid, power) {
  const face = lid.getObjectByName("screen_mesh").children[0];
  face.material.side = DoubleSide;
  // The picture and its black corners lie on the glass, so they are lifted off it by a hair.
  for (const name of ["screen", "menubar"]) lid.getObjectByName(name).position.y = -0.0002;
  const sheen = new Mesh(face.geometry, glare(power));
  sheen.position.y = -0.0004;
  sheen.material.side = DoubleSide;
  lid.add(sheen);
}

/** What the laptop and the phone show, and for how many seconds. Then round again. */
const SHOWS = [
  ["laptop-orchestrator", "phone-threads", 8],
  ["laptop-tested", "phone-thread", 5],
  ["laptop-reviewed", "phone-approval", 5],
  ["laptop-merged", "phone-inbox", 5],
];
const SAYS = "A laptop and a phone. The laptop goes through four screens: an orchestrator thread called Launch week that asks where the total should go on a phone, then a thread called Composer Model Mentions as its agents report their tests, as a review finds two blockers, and as it's told to merge when ready. The phone shows its own list, a thread, an approval, and what needs an answer. They hold still while this has focus.";

export const desk = {
  at: "#devices",
  needs: ["phone", "laptop"],
  fov: 10,
  pad: { x: 0.1, y: 0.16 },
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

    // They change by themselves, only on screen, and not while the reader is on the laptop.
    let at = 0, left = SHOWS[0][2];
    const { element } = view;
    if (!still) {
      element.tabIndex = 0;
      element.setAttribute("aria-label", SAYS);
    }
    const onLaptop = () => {
      const x = (pointer.x - view.box.x) / view.box.width;
      const y = (pointer.y - view.box.y) / view.box.height;
      return (pointer.near && x > 0.12 && x < 0.95 && y > 0 && y < 1) || element.matches(":focus-visible");
    };

    const lean = new Lean();
    const lit = new Follow(0, 3);
    const rise = new Follow(0, 3.2);
    let unit = 1, tuck = 0;
    // Where the cable's port is on the page, however the laptop leans, or a point that far out from it.
    const socket = laptop.getObjectByName("port_usbc");
    desk.port = (out = 0) => onPage(view, 0, 0, out, socket);
    return {
      layout(box, area) {
        pixels(view.camera, area.height);
        unit = Math.min(box.width * (box.width < 700 ? 0.23 : 0.238), box.height * 0.385);
        all.scale.setScalar(unit);
        all.position.set(-unit * 0.15, -box.height * 0.5 + unit * 0.5, 0);
        phone.scale.setScalar(0.62);
        all.rotation.set(0, 0, 0);
        lid.rotation.x = OPEN;
        view.camera.updateMatrixWorld();
        view.camera.updateProjectionMatrix();
        // It makes room for the cable at its side.
        all.position.x += Math.max(room(plugged()) - desk.port().x, 0);
        // And the phone stays on the page.
        phone.position.set(1.52, 0.5, 2.3);
        tuck = Math.max(onPage(view, 0.56, 0, 0, phone).x + 10 - document.documentElement.clientWidth, 0) / unit;
      },
      update({ step, seconds }) {
        lit.goal = desk.lit || seconds < 0 ? 1 : 0.35;
        const next = SHOWS[(at + 1) % SHOWS.length];
        const here = passed(view.box);
        if (!still && here > 0.25 && here < 0.85 && !onLaptop()) {
          left -= step;
          const loaded = left < 4 && [face.ready(next[0]), small.ready(next[1])].every(Boolean);
          if (left <= 0 && loaded) {
            at = (at + 1) % SHOWS.length;
            left = next[2];
            face.show(next[0]), small.show(next[1]);
          }
        }
        rise.goal = 1;
        const moving = [lean.step(view.box, step), lit.step(step), face.step(step), small.step(step), rise.step(step)].some(Boolean);
        all.rotation.y = lean.x.value * 0.05;
        all.rotation.x = 0.1 + lean.y.value * 0.02;
        lid.rotation.x = OPEN + (desk.jolt ?? 0) * 0.02; // it gives a little as the plug goes in
        under.material.uniforms.power.value = 0.16 + lit.value * 0.42;
        const { x, y } = { x: lean.x.value, y: lean.y.value };
        phone.position.set(1.52 - tuck + x * 0.02, 0.5, 2.3 + (1 - rise.value) * 0.6);
        phone.rotation.set(-0.06 + y * 0.05, -0.2 + x * 0.12, -0.02);
        return moving;
      },
    };
  },
};
