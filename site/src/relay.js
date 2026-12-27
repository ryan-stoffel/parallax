// The relay: a phone and a computer, the glass between them, and the messages that only the two ends can read.
import { BackSide, Color, ExtrudeGeometry, Group, Mesh, Path, PlaneGeometry, ShaderMaterial, Shape, Vector2, Vector3 } from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { adding, cap, COBALT, drawn, glare, halo, light, LIT, machined, ORANGE, screen, surface, tuned } from "./materials.js";
import { make } from "./models.js";
import { clamp, frame, held, Lean, mix, picture, smooth, still, upright } from "./shared.js";

/**
 * What the two say, a pair at a time: what the phone sends, and what the computer sends as it does.
 * Each answers the one that came before it from the other side.
 */
const TALK = [["Allow", "Tests pass"], ["Ship it", "Merged"], ["Fix login", "Run tests?"]];
const [REST, STAY] = [1, 1.1]; // seconds each can be read, before it leaves and once it is there
const LONG = 12; // the most characters in one
const [ADVANCE, HIGH, PAD] = [0.137, 0.6, 0.24]; // a character's width, and a message's height and the room at its ends

/** Every printable character, 16 to a row. */
export const letters = () =>
  drawn(1024, 576, (ctx, w, h) => {
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.font = "600 92px ui-monospace, 'SF Mono', Menlo, Consolas, monospace";
    for (let n = 0; n < 95; n++) ctx.fillText(String.fromCharCode(32 + n), (n % 16) * 64 + 32, Math.floor(n / 16) * 96 + 72);
  });

/** A message. `sealed` turns it, a character at a time, into others that keep changing. */
export function message(says, hue, letters) {
  const size = new Vector2(says.length * ADVANCE + PAD * 2, HIGH);
  const uniforms = {
    size: { value: size },
    codes: { value: Array.from({ length: LONG }, (_, i) => (says.charCodeAt(i) || 32) - 32) },
    count: { value: says.length },
    letters: { value: letters },
    hue: { value: new Color(hue).convertLinearToSRGB() },
    sealed: { value: 0 },
    time: { value: 0 },
    shown: { value: 1 },
  };
  const material = new ShaderMaterial({
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    uniforms,
    vertexShader: "varying vec2 p; uniform vec2 size; void main() { p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: `
      uniform vec2 size; uniform float codes[${LONG}]; uniform float count, sealed, time, shown; uniform vec3 hue; uniform sampler2D letters;
      varying vec2 p;
      float hash(vec2 q) { q = fract(q * vec2(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }
      void main() {
        vec2 q = abs(p) - size * .5 + ${(HIGH / 2).toFixed(3)};
        float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - ${(HIGH / 2).toFixed(3)};
        float w = fwidth(d);
        float cover = smoothstep(w * .5, -w * .5, d);
        float edge = cover * smoothstep(-w * 2.2, -w * .8, d);

        float x = (p.x + count * ${(ADVANCE / 2).toFixed(4)}) / ${ADVANCE};
        float i = floor(x), ink = 0., other = 0.;
        if (i >= 0. && i < count) {
          other = step(.04 + .92 * hash(vec2(i, count)), sealed);
          float code = codes[int(i)];
          // Each changes about four times a second, and no two at once.
          if (other > .5) code = 1. + floor(hash(vec2(i + 3., floor(time * 4. + hash(vec2(i, 7.))) )) * 93.);
          vec2 cell = vec2(fract(x), .5 - p.y / ${(ADVANCE * 1.5).toFixed(4)});
          vec2 on = (vec2(mod(code, 16.), floor(code / 16.)) + clamp(cell, .02, .98)) / vec2(16., 6.);
          ink = textureGrad(letters, on, dFdx(p) / ${ADVANCE} / vec2(16., -9.), dFdy(p) / ${ADVANCE} / vec2(16., -9.)).r * step(abs(cell.y - .5), .5);
        }
        // Solid where it can be read. Sealed, only an outline and what it was turned into.
        vec3 body = hue * mix(.78, 1.12, smoothstep(-.5, .5, p.y / size.y)) + .3 * edge * smoothstep(-.1, .5, p.y / size.y);
        float solid = cover * mix(1., .3, sealed);
        vec3 c = body * solid + mix(vec3(0.), mix(hue, vec3(.75, .84, 1.), .5) * .85, sealed) * edge;
        vec3 print = mix(vec3(1.), mix(hue, vec3(.86, .92, 1.), .84), other);
        c = mix(c, print, ink);
        gl_FragColor = vec4(c, cover * mix(1., .86, sealed)) * shown; // what flows behind it stays out of its letters
        ${LIT}
      }`,
  });
  const mesh = new Mesh(new PlaneGeometry(size.x + 0.04, size.y + 0.04), material);
  mesh.renderOrder = 4;
  return { mesh, uniforms, wide: size.x };
}

/** Bits that never stop, along the glass and back: faint, so that it isn't empty between two messages. */
function bits(long) {
  const uniforms = { size: { value: new Vector2(long, 0.3) }, time: { value: 0 } };
  const material = new ShaderMaterial({
    ...adding,
    uniforms,
    vertexShader: "varying vec2 p; void main() { p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: `
      uniform vec2 size; uniform float time; varying vec2 p;
      float hash(vec2 q) { q = fract(q * vec2(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }
      void main() {
        float way = p.y > 0. ? 1. : -1.;
        float x = (p.x - way * time * .62) / .13;
        float n = hash(vec2(floor(x), way + 5.));
        vec2 q = abs(vec2((fract(x) - .5) * .13, p.y - way * .075)) - vec2(n > .62 ? .038 : .012, .012);
        float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - .008;
        float w = fwidth(p.y);
        float on = smoothstep(w, -w, d) * step(.3, n) * smoothstep(size.x * .5 - .15, size.x * .5 - .7, abs(p.x));
        gl_FragColor = vec4((way > 0. ? vec3(.3, .5, 1.) : vec3(1., .42, .2)) * on * .42, 0.);
        #include <colorspace_fragment>
        ${LIT}
      }`,
  });
  const mesh = new Mesh(new PlaneGeometry(long, 0.3), material);
  mesh.position.z = -0.25;
  mesh.renderOrder = 2;
  return { mesh, uniforms };
}

/** A rounded frame, `deep` thick and `thick` across, around an opening of `w` by `h`. */
function collar(w, h, thick, deep, round) {
  const outline = (Kind, x, y, r) => {
    const path = new Kind();
    path.moveTo(-x + r, -y);
    path.lineTo(x - r, -y), path.absarc(x - r, -y + r, r, -Math.PI / 2, 0);
    path.lineTo(x, y - r), path.absarc(x - r, y - r, r, 0, Math.PI / 2);
    path.lineTo(-x + r, y), path.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI);
    path.lineTo(-x, -y + r), path.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5);
    return path;
  };
  const shape = outline(Shape, w / 2 + thick, h / 2 + thick, round + thick);
  shape.holes.push(outline(Path, w / 2, h / 2, round));
  const bevel = Math.min(thick, deep) * 0.28;
  const geometry = new ExtrudeGeometry(shape, { depth: deep - bevel * 2, bevelSize: bevel, bevelThickness: bevel, bevelOffset: -bevel, bevelSegments: 4, curveSegments: 20 });
  return geometry.translate(0, 0, bevel - deep / 2);
}

/**
 * Where everything is, in units: with the glass across the page, and down it on a narrow one. A message
 * waits `far` from the middle and `off` to one side, so the next can leave as the last arrives. Its
 * `trip` takes so many seconds, and the next pair starts `every` so many, to go in as the last comes out.
 */
const PLANS = {
  wide: { look: [13.7, 0, 0], glass: 5.7, across: 1.12, far: 5, off: 0.62, phone: [-5.6, 0, 2.05, 0.34], computer: [5.6, -1.15, 6, -0.5], relay: [1.8, 1.9], trip: 4.2, every: 3.6 },
  slim: { look: [5.1, 0, -0.06], glass: 2.5, across: 2, far: 2.3, off: 1.12, phone: [0, 2.5, 1.08, 0.2], computer: [0, -2.72, 4, -0.3], relay: [0.8, 2.66], trip: 2.9, every: 3.1 },
};
const DEEP = 1.1;
const SIDE = 0.2; // of the scene's width, past each side of it, for the two glows to fade out in

export const relay = {
  at: "#wire",
  needs: ["phone", "server", "keys"],
  fov: 14,
  pad: { x: SIDE, y: 0.1 },
  build(models, view) {
    const { titanium, bezel, void: dark, navy } = surface;
    const phone = make(models.phone, { titanium, bezel, void: dark, "phone-screen": screen(picture("/screens/phone-approval.avif")) });
    const gloss = make(models.phone.filter((part) => part.material === "phone-screen"), { "phone-screen": glare(0.12) });
    gloss.position.z = 0.002;
    phone.add(gloss);
    const computer = make(models.server, machined());
    const pane = tuned(glare(0.5), "pane", {
      glow: "float rim = pow(1. - abs(dot(normal, normalize(vViewPosition))), 2.2); totalEmissiveRadiance += vec3(.16, .34, 1.) * (rim * .85 + .018);",
    });
    const behind = tuned(glare(0.2), "pane back", {
      glow: "float rim = pow(1. - abs(dot(normal, normalize(vViewPosition))), 2.); totalEmissiveRadiance += vec3(.05, .14, .7) * (rim * .5 + .02);",
    });
    behind.side = BackSide;
    const block = tuned(navy.clone(), "relay", { glow: "totalEmissiveRadiance += vec3(.006, .012, .06) + vec3(.05, .11, .5) * pow(1. - abs(dot(normal, normalize(vViewPosition))), 3.);" });
    const lock = make(models.cap, { cap: cap({ what: "lock", color: 0x1d4cff, reach: 1.3, ink: 0.95 }) });
    const [glow, warm] = [halo(COBALT, 0.4, 1), halo(ORANGE, 0.2, 1)];
    const tube = new Group();
    const all = new Group().add(phone, computer, tube, upright(lock));
    const holder = lock.parent;
    // First, and with no depth, so that all of both is behind the phone and the computer.
    for (const [i, one] of [glow, warm].entries()) (one.material.transparent = one.material.depthTest = false), (one.renderOrder = i - 2);
    view.scene.add(glow, warm, all);
    const sheet = letters();
    const talk = TALK.flatMap((pair, i) => pair.map((says, up) => ({ i, up, ...message(says, up ? 0xff5a26 : 0x3f6dff, sheet) })));
    all.add(...talk.map(({ mesh }) => mesh));
    const lean = new Lean();
    const hold = held(view.element);
    let plan, slim, stream, t = 0; // seconds it has run, which a tap holds

    /** The glass, its two mouths, and the relay in the middle: a solid case, which messages cross unseen. */
    const pipe = () => {
      for (const { geometry } of tube.children) geometry.dispose();
      tube.clear();
      const { glass, across, relay: [wide, tall] } = plan;
      stream = bits(glass);
      tube.add(stream.mesh);
      const add = (geometry, material, x = 0, order = 0) => {
        const mesh = new Mesh(geometry, material);
        mesh.position.x = x;
        mesh.renderOrder = order;
        tube.add(mesh);
        return mesh;
      };
      const body = new RoundedBoxGeometry(glass, across, DEEP, 10, 0.4);
      add(body, behind, 0, 1), add(body, pane, 0, 6);
      add(new RoundedBoxGeometry(wide, tall, DEEP + 0.55, 8, 0.2), block);
      const lamp = light(COBALT, 1.7);
      for (const side of [-1, 1]) {
        // An opening faces along the glass, so its width is the glass's depth.
        const mouth = add(collar(DEEP - 0.1, across - 0.1, 0.13, 0.2, 0.4), navy, (side * glass) / 2);
        const ring = add(collar(DEEP - 0.08, across - 0.08, 0.05, 0.06, 0.4), lamp, side * (glass / 2 + 0.12));
        const neck = add(collar(DEEP - 0.02, across - 0.02, 0.12, 0.3, 0.4), navy, (side * wide) / 2);
        const seam = add(collar(DEEP + 0.1, across + 0.1, 0.05, 0.06, 0.4), lamp, side * (wide / 2 + 0.16));
        for (const part of [mouth, ring, neck, seam]) part.rotation.y = Math.PI / 2;
      }
      tube.rotation.z = slim ? Math.PI / 2 : 0;
    };

    /** Puts a message at `way`, from 0 to 1, on its way from its sender to its reader. */
    const put = ({ mesh, uniforms, up, wide }, way, size = 1) => {
      const along = mix(-plan.far, plan.far, up ? 1 - way : way);
      // How far it is from the glass's mouth, once all of it is out. It's sealed before it goes in.
      const out = Math.abs(along) - plan.glass / 2 - (slim ? HIGH : wide) / 2 - 0.16;
      const aside = smooth(clamp(out / (slim ? 0.45 : 0.6))) * plan.off * (way < 0.5 ? -1 : 1);
      mesh.position.set(slim ? aside : along, slim ? -along : aside, smooth(clamp(out / 0.6)) * 1.2);
      mesh.scale.setScalar(size);
      mesh.visible = size > 0.01;
      mesh.material.depthTest = out < 0; // in front of the phone and the computer
      uniforms.sealed.value = 1 - clamp((out + 0.1) / 0.45);
      uniforms.time.value = t;
      uniforms.shown.value = clamp(size * 1.6 - 0.4);
    };

    return {
      layout(box) {
        const narrow = box.width < 700;
        if (narrow !== slim) (slim = narrow), (plan = PLANS[slim ? "slim" : "wide"]), pipe();
        const [wide, x, y] = plan.look;
        frame(view.camera, new Vector3(x, y, 0), slim ? 2 : 6, wide * (1 + SIDE * 2));
        const [px, py, ps, pt] = plan.phone;
        phone.position.set(px, py, -1), phone.scale.setScalar(ps), phone.rotation.set(-0.04, pt, slim ? 0 : -0.03);
        const [cx, cy, cs, ct] = plan.computer;
        computer.position.set(cx, cy, -2.6), computer.scale.setScalar(cs), computer.rotation.set(slim ? 0.2 : 0.06, ct, 0);
        holder.position.set(0, 0, DEEP / 2 + 0.24);
        holder.rotation.x = -0.12;
        holder.scale.setScalar(slim ? 0.62 : 0.95);
        glow.scale.set(slim ? 7 : 6.4, slim ? 6 : 6, 1), glow.position.set(px + (slim ? 0 : 0.6), py, -2.5);
        warm.scale.set(slim ? 7 : 6.4, slim ? 5 : 5.2, 1), warm.position.set(cx + (slim ? 0 : 0.2), slim ? cy : -0.4, -3);
        // Held still: one leaving, one there, and one sealed on each side of the relay.
        if (still) [0, 1, 0.68, 0.7].forEach((t, i) => put(talk[i], t)), talk.slice(4).forEach((one) => put(one, 0, 0));
      },
      update({ step }) {
        lean.step(view.box, step);
        all.rotation.set(lean.y.value * 0.05, lean.x.value * 0.09, 0);
        if (still) return false;
        if (!hold.on) t += step;
        phone.position.y = plan.phone[1] + Math.sin(t * 0.8) * 0.05;
        stream.uniforms.time.value = t;
        const [round, whole] = [plan.every * TALK.length, REST + plan.trip + STAY];
        for (const one of talk) {
          if (t < one.i * plan.every) {
            put(one, 0, 0);
            continue;
          }
          const age = (t - one.i * plan.every) % round;
          const size = smooth(clamp(age / 0.32)) * (1 - smooth(clamp((age - whole + 0.3) / 0.3)));
          put(one, clamp((age - REST) / plan.trip), size);
        }
        return true;
      },
    };
  },
};
