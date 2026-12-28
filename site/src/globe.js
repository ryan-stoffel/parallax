// The globe: a computer that stays at home, a phone that goes from place to place, and the line between them.
import { Box3, BufferAttribute, BufferGeometry, Color, CustomBlending, Euler, Group, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, OneFactor, OneMinusSrcAlphaFactor, PlaneGeometry, ShaderMaterial, SphereGeometry, Vector2, Vector3 } from "three";
import { files } from "./files.js";
import { glaze } from "./laptop.js";
import { adding, COBALT, glare, halo, LIT, machined, ORANGE, screen, surface } from "./materials.js";
import { make } from "./models.js";
import { letters, message } from "./relay.js";
import { clamp, Follow, frame, held, inView, Lean, mix, page, passed, picture, smooth, still, waitFor } from "./shared.js";

const DOTS = 16000; // as art/land.mjs counts them
/**
 * Where the computer stays, and the places the phone goes round, as longitude and latitude. They are
 * open country and open sea, spread so that both ends can be seen at once, and stand for nowhere.
 */
const HOME = [18, 48];
const AWAY = [[-104, 44], [-58, -11], [36, -6], [78, 20], [132, -24], [106, 40], [-172, 32]];
/** What is said at each: what the phone sends, and what the computer answers. */
const TALK = [["Run tests", "All pass"], ["Ship it", "Merged"], ["Fix login", "Fixed"]];
/** Seconds into a stop: sent, there, answered, back, and gone on to the next place. */
const [SENT, THERE, ANSWERED, BACK, LEAVES, NEXT] = [1.1, 2.1, 3.2, 4.2, 5.5, 7.3];
const [HIGH_UP, BULGE] = [1.04, 0.44]; // how far out the line starts and ends, and how much farther its middle is

const toward = (lon, lat) => {
  const [a, b] = [(lon * Math.PI) / 180, (lat * Math.PI) / 180];
  return new Vector3(Math.cos(b) * Math.sin(a), Math.sin(b), Math.cos(b) * Math.cos(a));
};

const NOISE = "float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5;";
/** The two ends in the globe's own turn, and the waves that spread from them: how far each is, and how strong. */
const ENDS = "uniform vec3 home, away; uniform vec2 rings[2];";

/** The sea: nearly black, lit along its edge, with a mark where each end stands. */
const sea = (uniforms) =>
  new ShaderMaterial({
    uniforms,
    vertexShader: "varying vec3 own, turned; void main() { own = position; turned = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: `
      ${ENDS} varying vec3 own, turned;
      float mark(vec3 at, vec3 end, float size) {
        float d = acos(clamp(dot(at, end), -1., 1.)), w = fwidth(d);
        return smoothstep(w, -w, abs(d - size) - .003) + smoothstep(w, -w, d - size * .32) + .55 * exp(-d * d / (size * size * 5.));
      }
      void main() {
        vec3 at = normalize(own), N = normalize(turned);
        float edge = pow(1. - clamp(N.z, 0., 1.), 3.2);
        float sky = .5 + .5 * dot(N, normalize(vec3(-.35, .85, .4)));
        vec3 c = mix(vec3(.012, .02, .06), vec3(.035, .065, .2), sky);
        c += vec3(.16, .34, 1.) * edge * mix(.12, .85, sky);
        c += vec3(.34, .55, 1.) * mark(at, home, .075) + vec3(1., .44, .24) * mark(at, away, .055);
        for (int i = 0; i < 2; i++) {
          float d = acos(clamp(dot(at, i == 0 ? home : away), -1., 1.)) - rings[i].x;
          c += (i == 0 ? vec3(.2, .4, 1.) : vec3(1., .4, .2)) * exp(-d * d * 500.) * rings[i].y * .5;
        }
        ${NOISE}
        gl_FragColor = vec4(c + n / 255., 1.);
      }`,
  });

/** The land: a dot for each number in the file, turned to lie on the sphere. */
function land(places, uniforms) {
  const spots = new Float32Array(places.length * 3);
  places.forEach((i, n) => {
    const [up, turn] = [1 - (2 * i + 1) / DOTS, i * Math.PI * (3 - Math.sqrt(5))];
    const out = Math.sqrt(1 - up * up);
    spots.set([out * Math.sin(turn), up, out * Math.cos(turn)], n * 3);
  });
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.setAttribute("spot", new InstancedBufferAttribute(spots, 3));
  geometry.instanceCount = places.length;
  const material = new ShaderMaterial({
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    depthWrite: false,
    uniforms,
    vertexShader: `
      ${ENDS} attribute vec3 spot; varying vec2 p; varying vec3 c;
      void main() {
        p = position.xy;
        vec3 x = normalize(cross(vec3(0., 1., 0.), spot)), y = cross(spot, x);
        vec3 N = normalize(normalMatrix * spot);
        vec4 at = modelViewMatrix * vec4(spot, 1.);
        float facing = clamp(dot(N, normalize(-at.xyz)), 0., 1.);
        float sky = .5 + .5 * dot(N, normalize(vec3(-.35, .85, .4)));
        c = mix(vec3(.09, .19, .72), vec3(.3, .48, 1.), sky) * smoothstep(0., .45, facing);
        float grow = 1.;
        for (int i = 0; i < 2; i++) {
          float a = acos(clamp(dot(spot, i == 0 ? home : away), -1., 1.)), d = a - rings[i].x;
          float wave = exp(-d * d * 160.) * rings[i].y;
          float near = exp(-a * a * 26.) * .75;
          c = mix(c, i == 0 ? vec3(.66, .8, 1.) : vec3(1., .5, .28), clamp(wave + near, 0., 1.) * smoothstep(0., .3, facing));
          grow += wave * .45;
        }
        gl_Position = projectionMatrix * modelViewMatrix * vec4(spot * 1.002 + (x * p.x + y * p.y) * .0089 * grow, 1.);
      }`,
    fragmentShader: `
      varying vec2 p; varying vec3 c;
      void main() {
        float d = length(p), w = fwidth(d);
        float cover = smoothstep(1., 1. - max(w * 1.4, .05), d);
        gl_FragColor = vec4(c * cover, cover);
      }`,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -3;
  return mesh;
}

/** The line, which always turns its flat side to the reader, and the light that runs along it. */
function line() {
  const uniforms = { a: { value: new Vector3() }, h: { value: new Vector3() }, light: { value: new Vector3(-1, 1, 0) }, hue: { value: new Color() } };
  const long = 96;
  const points = new Float32Array((long + 1) * 6);
  const index = [];
  for (let i = 0; i <= long; i++) points.set([i / long, -1, 0, i / long, 1, 0], i * 6);
  for (let i = 0; i < long; i++) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(points, 3)).setIndex(index);
  const material = new ShaderMaterial({
    ...adding,
    transparent: false, // so that what stands at its ends is drawn over it
    side: 2,
    uniforms,
    vertexShader: `
      uniform vec3 a, h; varying vec2 p;
      vec3 at(float s) {
        float turn = acos(clamp(dot(a, h), -1., 1.));
        vec3 dir = (a * sin((1. - s) * turn) + h * sin(s * turn)) / sin(turn);
        return dir * (${HIGH_UP.toFixed(2)} + ${BULGE.toFixed(2)} * turn / 1.6 * sin(3.14159 * s));
      }
      void main() {
        p = position.xy;
        vec4 v = modelViewMatrix * vec4(at(p.x), 1.), next = modelViewMatrix * vec4(at(p.x + .004), 1.);
        v.xyz += normalize(cross(next.xyz - v.xyz, v.xyz)) * p.y * .07;
        gl_Position = projectionMatrix * v;
      }`,
    fragmentShader: `
      uniform vec3 light, hue; varying vec2 p;
      void main() {
        float x = abs(p.y), w = fwidth(x);
        float core = smoothstep(.055 + w, .055 - w * .5, x), soft = exp(-x * 5.) * (1. - x);
        // The light is brightest at its head, with a tail behind it.
        float behind = (light.x - p.x) * light.y;
        float tail = step(0., behind) * exp(-behind * 5.5) + exp(-behind * behind * 2600.);
        float head = exp(-behind * behind * 5200.) * exp(-x * x * 14.);
        vec3 c = vec3(.2, .4, 1.) * (core * .75 + soft * .22);
        c += (hue * (core * 1.4 + soft * .9) * tail + mix(hue, vec3(1.), .65) * head * 1.3) * light.z;
        gl_FragColor = vec4(min(c, 1.), 0.);
        ${LIT}
      }`,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return { mesh, uniforms };
}

/** The air around it. */
const air = () =>
  new Mesh(new PlaneGeometry(3.4, 3.4), new ShaderMaterial({
    ...adding,
    transparent: false,
    vertexShader: "varying vec2 at; void main() { at = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: `
      varying vec2 at;
      void main() {
        float d = max(length(at) - .99, 0.), up = .5 + .5 * dot(normalize(at), normalize(vec2(-.35, .85)));
        ${NOISE}
        vec3 c = vec3(.13, .28, 1.) * (exp(-d * 16.) * .62 + exp(-d * 4.6) * .3 * smoothstep(.7, .2, d)) * mix(.3, 1., up);
        gl_FragColor = vec4(max(c + n / 255. * smoothstep(.7, .5, d), 0.), 0.);
        ${LIT}
      }`,
  }));

export const globe = {
  fov: 18,
  pad: { x: 0.22, y: 0.1 },
  build(models, view) {
    const { titanium, bezel, void: dark } = surface;
    const phone = make(models.phone, { titanium, bezel, void: dark, "phone-screen": screen(picture("phone-thread")) });
    const gloss = make(models.phone.filter((part) => part.material === "phone-screen"), { "phone-screen": glare(0.12) });
    gloss.position.z = 0.002;
    phone.add(gloss);
    phone.scale.setScalar(0.33);
    const face = screen(picture("laptop-orchestrator"));
    const laptop = make(models.laptop, machined(face));
    const lid = laptop.getObjectByName("lid");
    lid.rotation.x = -Math.PI / 2 - 0.26;
    glaze(lid, 0.035);
    const size = new Box3().setFromObject(laptop);
    laptop.scale.setScalar(0.74 / (size.max.x - size.min.x));

    const uniforms = { home: { value: toward(...HOME) }, away: { value: new Vector3() }, rings: { value: [new Vector2(), new Vector2()] } };
    const { home: { value: home }, away: { value: away }, rings: { value: rings } } = uniforms;
    const ball = new Mesh(new SphereGeometry(1, 96, 64), sea(uniforms));
    ball.renderOrder = -4;
    const earth = new Group().add(ball);
    waitFor(fetch(files["land.bin"]).then(async (answer) => {
      if (!answer.ok) return;
      earth.add(land(new Uint16Array(await answer.arrayBuffer()), uniforms));
      page.dirty = true;
    }));
    const thread = line();
    const [cool, warm] = [halo(COBALT, 0.6, 1.9, 1.5), halo(ORANGE, 0.3, 1.3, 1.5)];
    const sky = air();
    sky.position.z = -0.12;
    // Drawn in turn: the air, the globe, its land, the two glows that light it, and the line. What stands
    // in front comes last, and forgets how near the globe is, so that no part of it sinks in.
    sky.renderOrder = -5;
    thread.mesh.onAfterRender = (renderer) => renderer.clearDepth();
    for (const glow of [cool, warm]) (glow.material.transparent = glow.material.depthTest = false), (glow.renderOrder = -2);
    const sheet = letters();
    const talk = TALK.map((pair) => pair.map((says, up) => message(says, up ? 0xff5a26 : 0x3f6dff, sheet)));
    const all = new Group().add(sky, earth, cool, warm, laptop, phone, thread.mesh, ...talk.flat().map(({ mesh }) => mesh));
    view.scene.add(all);
    for (const { mesh } of talk.flat()) (mesh.material.depthTest = false), (mesh.renderOrder = 6);

    const stops = AWAY.map((spot) => toward(...spot));
    /** The place `t` stops along: a smooth way round through all of them. */
    const where = (t) => {
      const [i, f] = [Math.floor(t), t - Math.floor(t)];
      const [a, b, c, d] = [-1, 0, 1, 2].map((n) => stops[(((i + n) % stops.length) + stops.length) % stops.length]);
      const spline = (k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * f + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * f * f + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * f ** 3);
      return away.set(spline("x"), spline("y"), spline("z")).normalize();
    };

    const lean = new Lean();
    const at = new Follow(0, 5);
    const lit = new Follow(0, 6);
    let base = 0, idle = 0, from = 0, to = 1, clock = still ? THERE - 0.45 : 0, turn = 0, slim = false, wide = 1, drag = null, level = 0.5;
    const hold = held(view.element);
    view.element.addEventListener("pointerdown", (event) => {
      drag = { x: event.clientX, base };
      view.element.setPointerCapture(event.pointerId);
    });
    view.element.addEventListener("pointermove", (event) => {
      if (!drag) return;
      base = drag.base - ((event.clientX - drag.x) / view.box.width) * 2.4;
      clock = Math.min(clock, LEAVES); // it stays where it was put, until it goes on
      page.dirty = true;
    });
    for (const end of ["pointerup", "pointercancel", "lostpointercapture"]) view.element.addEventListener(end, () => (drag = null));

    const [mid, side, face3, spot, tilt] = [new Vector3(), new Vector3(), new Vector3(), new Vector3(), new Euler()];
    /** Puts a message by an end of the line: it comes up, can be read, and goes into the line or away. */
    const say = ({ mesh, wide: long }, by, since, until, high) => {
      const shown = smooth(clamp((clock - since) / 0.28)) * (1 - smooth(clamp((clock - until + 0.25) / 0.25)));
      mesh.visible = shown > 0.01;
      const size = slim ? 0.4 : 0.3;
      const most = wide * 0.42 - (long * size) / 2;
      mesh.position.set(clamp(by.position.x, -most, most), by.position.y + high, by.position.z + 0.3);
      mesh.scale.setScalar(shown * size);
      mesh.material.uniforms.shown.value = clamp(shown * 1.6 - 0.4);
    };

    return {
      layout(box) {
        slim = box.width < 560;
        wide = slim ? 2.47 : 2.4;
        frame(view.camera, new Vector3(0, slim ? 0.19 : 0.02, 0.1), 0, wide * (1 + 2 * view.pad.x));
      },
      late() {
        clock = THERE - 0.14;
        lit.value = 1;
        level = passed(view.box);
      },
      update({ step }) {
        lean.step(view.box, step);
        if (!hold.on) idle += step;
        if (!still && !hold.on && !drag && inView(view.box) > 0.25) clock += step;
        if (clock >= NEXT) (clock -= NEXT), (base = to), (turn += 1);
        if (clock < LEAVES) (from = base), (to = Math.floor(base + 0.4) + 1);
        else base = mix(from, to, smooth((clock - LEAVES) / (NEXT - LEAVES)));
        // Scrolling carries it along too.
        at.goal = base + (still ? 0 : (passed(view.box) - level) * 1.3);
        at.step(step);

        // The globe turns so that the middle of the line faces the reader, or a little south of it, so
        // that it bows up from the globe and isn't seen end on.
        where(at.value);
        mid.addVectors(home, away).normalize();
        side.crossVectors(home, away).normalize();
        face3.copy(mid).addScaledVector(side, -Math.tanh(side.y * 3) * 0.5).normalize();
        earth.rotation.set(Math.asin(face3.y) + lean.y.value * 0.06, -Math.atan2(face3.x, face3.z) + lean.x.value * 0.1, 0);
        tilt.copy(earth.rotation);
        const [h, a] = [thread.uniforms.h.value.copy(home).applyEuler(tilt), thread.uniforms.a.value.copy(away).applyEuler(tilt)];

        const bob = (n) => (still ? 0 : Math.sin(idle * 0.9 + n) * 0.012);
        phone.position.copy(a).multiplyScalar(1.24), (phone.position.y += bob(0)), (phone.position.z += 0.22);
        phone.rotation.set(-0.06 + lean.y.value * 0.08, clamp(-a.x * 0.5, -0.4, 0.4) + lean.x.value * 0.12, clamp(-a.x * 0.12, -0.1, 0.1));
        laptop.position.copy(h).multiplyScalar(1.12), (laptop.position.y += bob(2) - 0.16), (laptop.position.z += 0.2);
        laptop.rotation.set(0.2 + lean.y.value * 0.06, clamp(-h.x * 0.45, -0.4, 0.4) + lean.x.value * 0.1, 0);

        // Out from the phone, in at the computer, and back.
        const out = clamp((clock - SENT) / (THERE - SENT));
        const home_ = clamp((clock - ANSWERED) / (BACK - ANSWERED));
        const { light, hue } = thread.uniforms;
        if (clock < ANSWERED) light.value.set(smooth(out) * 1.3, 1, out > 0 && out < 1 ? 1 : 0), hue.value.setRGB(0.42, 0.62, 1);
        else light.value.set(1 - smooth(home_) * 1.3, -1, home_ < 1 ? 1 : 0), hue.value.setRGB(1, 0.42, 0.2);
        const got = clock > THERE - 0.15 && clock < LEAVES;
        lit.goal = got ? 1 : 0;
        lit.step(step);
        if (still) lit.value = 1;
        const flash = got ? Math.exp(-(clock - THERE + 0.15) * 1.6) : 0;
        face.color.setScalar(mix(0.4, 1.1, lit.value) + flash * 0.5);
        cool.material.uniforms.power.value = 0.5 + 0.2 * lit.value + 0.5 * flash;
        cool.position.copy(laptop.position).add(spot.set(0, 0.2, -0.25));
        const back = clamp((clock - BACK) / 1.4);
        warm.material.uniforms.power.value = 0.2 + (back > 0 && back < 1 ? 0.35 * (1 - back) : 0);
        warm.position.copy(phone.position).add(spot.set(0, 0, -0.2));
        const spread = clamp((clock - THERE + 0.1) / 1.7);
        rings[0].set(spread * 1.5, spread > 0 && spread < 1 ? (1 - spread) ** 1.5 : 0);
        rings[1].set(back * 0.9, back > 0 && back < 1 ? (1 - back) ** 1.5 : 0);

        const [asks, answers] = talk[turn % talk.length];
        for (const { mesh } of talk.flat()) mesh.visible = false;
        if (clock < ANSWERED) say(asks, phone, still ? -1 : 0.05, still ? 9 : SENT + 0.1, 0.39);
        else if (clock < BACK - 0.1) say(answers, laptop, THERE + 0.2, ANSWERED + 0.1, 0.62);
        else say(answers, phone, BACK - 0.05, LEAVES, 0.39);
        if (clock >= THERE + 0.2 && clock < ANSWERED) say(answers, laptop, THERE + 0.2, ANSWERED + 0.1, 0.62);
        return !still;
      },
    };
  },
};
