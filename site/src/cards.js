// The provider cards: slabs of brushed metal with raised logos and engraved waves, dealt in a fan.
import { Group, NoColorSpace, ShaderMaterial, Vector3 } from "three";
import { drawn, symbol } from "./materials.js";
import { make } from "./models.js";
import { clamp, Follow, Lean, pixels, Spring, still } from "./shared.js";

const WIDE = 222; // a card's width in the units home.css draws it in, which the shader counts in too
const TALL = 2.07;
const DEEP = 7.03; // from a card's top down to the point the fan turns about, in widths
const COLORS = {
  opencode: [0.2, 0.225, 0.275],
  claude: [0.54, 0.185, 0.068],
  codex: [0.045, 0.2, 0.86],
  cursor: [0.045, 0.05, 0.068],
  grok: [0.25, 0.12, 0.52],
  ollama: [0.3, 0.335, 0.4],
};

/** The strip of a card that is printed: its text in red, with green where it is the smaller line, and in blue the shadow its logo casts. */
const [TOP, DOWN, FINE] = [10, 156, 4];
function print(element, logo) {
  const unit = element.offsetWidth / WIDE;
  const map = drawn(WIDE * FINE, (DOWN - TOP) * FINE, (ctx) => {
    ctx.scale(FINE, FINE);
    ctx.translate(0, -TOP);
    ctx.globalCompositeOperation = "lighter";
    ctx.filter = `blur(${1.3 * FINE}px)`;
    ctx.fillStyle = "#00f";
    symbol(ctx, element.dataset.name, logo.x + 0.4, logo.y + 1.6, logo.size);
    ctx.filter = "none";
    for (const line of element.querySelectorAll("h3, code, p")) {
      const style = getComputedStyle(line);
      const size = parseFloat(style.fontSize) / unit;
      ctx.font = `${style.fontWeight - 30} ${size}px ${style.fontFamily}`;
      ctx.letterSpacing = `${(parseFloat(style.letterSpacing) || 0) / unit}px`;
      ctx.fillStyle = line.localName === "h3" ? "#f00" : "#ff0";
      const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: low } = ctx.measureText("x");
      ctx.fillText(line.textContent, line.offsetLeft / unit, line.offsetTop / unit + (parseFloat(style.lineHeight) / unit - up - low) / 2 + up);
    }
  });
  map.colorSpace = NoColorSpace; // it says how much, not what color
  return map;
}

const vertexShader = `
  uniform vec3 place; uniform vec3 size;
  varying vec3 spot, face, own;
  void main() {
    own = normal;
    // A logo is lit where it stands on its card.
    spot = position * size + place;
    face = normalize(normal / size);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }`;

/** Metal under one lamp. Its colors are what the screen shows, so nothing maps them again. */
const metal = `
  uniform vec3 color, lamp, eye; uniform float seed, unit;
  varying vec3 spot, face, own;
  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float hum(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
  }`;

const card = (color, seed) =>
  new ShaderMaterial({
    uniforms: {
      color: { value: color }, seed: { value: seed }, unit: { value: 1 }, ring: { value: 0 }, map: { value: null },
      lamp: { value: new Vector3() }, eye: { value: new Vector3() }, place: { value: new Vector3() }, size: { value: new Vector3(1, 1, 1) },
    },
    vertexShader,
    fragmentShader: `
      ${metal}
      uniform float ring; uniform sampler2D map;
      void main() {
        // From the card's top left corner, down and to the right.
        vec2 g = vec2(spot.x + .5, ${(TALL / 2).toFixed(4)} - spot.y) * ${WIDE}.;
        vec2 size = vec2(${WIDE}., ${(TALL * WIDE).toFixed(1)});
        vec3 to = (lamp - spot) * ${WIDE}.; to.y = -to.y;
        vec3 V = normalize(eye - spot); V.y = -V.y;
        vec3 H = normalize(normalize(to) + V);
        float reach = 1. / (1. + dot(to.xy, to.xy) / 62000.);

        // Brushing runs across the card: long in x, a hair in y.
        float fine = clamp(unit * 1.4, 0., 1.);
        float grain = (hum(vec2(g.x * .035 + seed * 9., g.y * 2.6)) * .6 + hum(vec2(g.x * .16, g.y * 5.1 + seed)) * .4 - .5) * fine;
        vec3 N = normalize(vec3(0, grain * .34, 1));

        // Engraved waves on the lower half, each line a groove with a lit wall and a dark one.
        float x = g.x / ${WIDE}.;
        float base = 236. + seed * 7.;
        float crest = base - 34. * sin(x * 3.3 + seed * 1.7) - 13. * sin(x * 7.1 + seed * 2.9);
        float ease = 1. - .55 * smoothstep(0., 190., g.y - crest);
        float line = (g.y - base + (base - crest) * ease) / 7.4;
        float w = fwidth(line), f = fract(line) - .5;
        float cut = smoothstep(.17 + w, .17 - w * .5, abs(f)) * smoothstep(-.4, .6, line);
        vec3 C = normalize(vec3(-.25 * sign(f), sign(f) * .95, 1));

        float sheen = pow(max(dot(N, H), 0.), 34.);
        float broad = pow(max(dot(N, H), 0.), 5.);
        vec3 tint = color * (1.06 - .62 * g.y / size.y);
        vec3 lit = tint * (.92 + grain * .2) + tint * broad * reach * 1.15 + mix(color, vec3(1), .42) * sheen * reach * .55;
        float glint = pow(max(dot(C, H), 0.), 7.);
        lit = mix(lit, lit * .45 + mix(color, vec3(.82, .87, 1.), .62) * (.24 + glint * reach * 2.1), cut);

        // The print, and the shade under the logo.
        vec2 at = vec2(x, (g.y - ${TOP}.) / ${DOWN - TOP}.);
        vec3 ink = texture2D(map, clamp(at, 0., 1.)).rgb * step(.9, face.z);
        ink.r = smoothstep(.22, 1., ink.r); // as thin as the page would draw it
        lit *= 1. - .24 * ink.b;
        // Under the words the metal gets no brighter than they can be read on, 4.5 to 1 for the small ones.
        float bright = dot(pow(clamp(lit, 0., 1.), vec3(2.2)), vec3(.2126, .7152, .0722));
        float words = smoothstep(66., 104., g.y) * smoothstep(196., 150., g.y);
        lit *= mix(1., pow(min(1., .155 / max(bright, .001)), .4545), words);
        lit = mix(lit, mix(vec3(.98), vec3(.94, .95, .98), ink.g), ink.r);

        // A bright silver bevel that catches the light on the side that faces it.
        vec2 p = g - size * .5, q = abs(p) - size * .5 + 16.;
        float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - 16.;
        vec2 away = q.x > 0. && q.y > 0. ? normalize(q) * sign(p) : q.x > q.y ? vec2(sign(p.x), 0) : vec2(0, sign(p.y));
        float edge = max(smoothstep(2.4 + 1. / unit, 1., -d), step(face.z, .9));
        float facing = max(dot(normalize(to.xy + 1e-4), away), 0.);
        float rim = .30 + 1.5 * facing * facing * reach + .5 * smoothstep(.3, 1., -away.y) + .1 * grain;
        lit *= 1. - .5 * smoothstep(5., 2.4, -d) * (1. - edge);
        lit = mix(lit, vec3(.78, .84, .98) * rim * (face.z < .3 ? .55 : 1.), edge);
        lit = mix(lit, vec3(.88, .93, 1.), ring * smoothstep(5.6, 4.6, -d));
        gl_FragColor = vec4(lit, 1.);
      }`,
  });

/** The logo's own silver, brighter on the side of its bevel that faces the lamp. */
const silver = (uniforms, power) =>
  new ShaderMaterial({
    uniforms: { ...uniforms, power: { value: power } },
    vertexShader,
    fragmentShader: `
      ${metal}
      uniform float power;
      void main() {
        vec3 to = lamp - spot;
        float reach = 1. / (1. + dot(to.xy, to.xy) * .8);
        float grain = hum(vec2(spot.x * 9., spot.y * 560.)) - .5;
        vec2 out_ = normalize(own.xy + 1e-5);
        float side = dot(out_, normalize(to.xy + vec2(-.12, .5)));
        float top = smoothstep(.55, .95, own.z);
        float lit = mix(.56 + .5 * side, .86 + .14 * reach + grain * .05, top);
        gl_FragColor = vec4(vec3(.875, .894, .95) * power * lit, 1.);
      }`,
  });

export const cards = {
  fov: 9,
  pad: { x: 0, y: -0.006 }, // short of the box, so the dark at its foot covers every row
  build(models, view) {
    const fan = view.element;
    const list = [...fan.querySelectorAll(".card")].map((element, i) => {
      const name = element.dataset.name;
      const slab = card(COLORS[name], i * 0.83);
      const body = make(models.card, { card: slab });
      const place = { value: new Vector3() };
      const size = { value: new Vector3() };
      const own = { ...slab.uniforms, place, size };
      const logo = make(models[`logo-${name}`], { logo: silver(own, 1), "logo-dim": silver(own, 0.42) });
      body.add(logo);
      // Each card is drawn whole, its slab and then its logo, over the ones before it, so none shows
      // through another. Each mesh says so itself: three forgets a group's order at the next group in it.
      const holder = new Group().add(new Group().add(body));
      body.children[0].renderOrder = i * 2;
      body.children[0].onBeforeRender = (renderer) => renderer.clearDepth();
      logo.children.forEach((part) => (part.renderOrder = i * 2 + 1));
      view.scene.add(holder);
      return { element, holder, body, logo, slab, place, size, i, open: new Spring(0, 62, 9.6), lift: new Spring(0, 210, 21), part: new Spring(0, 120, 18), lean: new Lean(), ring: new Follow(0, 16) };
    });
    const lamp = { x: new Follow(0.5, 7), y: new Follow(0.12, 7), held: false };
    let unit = 1, over = null, held = null, dropped = null, dealt = still ? 0 : Infinity, printed = "";

    // ---- What the pointer, a finger, and the keyboard do.
    const under = ({ clientX, clientY }) => {
      const element = document.elementFromPoint(clientX, clientY)?.closest(".card");
      return list.find((card) => card.element === element) ?? null;
    };
    const follow = (event) => {
      const box = fan.getBoundingClientRect();
      lamp.held = !still;
      lamp.x.goal = (event.clientX - box.left) / box.width;
      lamp.y.goal = (event.clientY - box.top) / box.height;
      // A finger has no hover: only its tap raises a card.
      over = event.pointerType === "touch" ? null : under(event);
      if (over !== dropped) dropped = null;
    };
    /** Holds one card up, until it is chosen again or another is. */
    const hold = (card) => {
      dropped = card === held ? card : null; // it goes down even with the pointer still over it
      held = card === held ? null : card;
    };
    const leave = () => ((over = null), (lamp.held = false));
    fan.addEventListener("pointermove", follow);
    fan.addEventListener("pointerdown", follow);
    for (const end of ["pointerleave", "pointercancel"]) fan.addEventListener(end, leave);
    addEventListener("click", (event) => hold(fan.contains(event.target) ? under(event) : null));
    list.forEach((card, i) => {
      card.element.tabIndex = i ? -1 : 0;
      card.element.addEventListener("focus", () => {
        if (!card.element.matches(":focus-visible")) return;
        card.ring.goal = 1;
      });
      card.element.addEventListener("blur", () => (card.ring.goal = 0));
      card.element.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (!event.repeat) hold(card);
        } else if (event.key === "Escape") held = null;
        const to = list[i + ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key] ?? 0)];
        if (!to || to === card) return;
        event.preventDefault();
        for (const other of list) other.element.tabIndex = other === to ? 0 : -1;
        to.element.focus({ focusVisible: true });
      });
    });

    const eye = new Vector3();
    const spot = new Vector3();
    return {
      layout(box, area) {
        pixels(view.camera, area.height);
        unit = list[0].element.offsetWidth / WIDE;
        const how = getComputedStyle(list[0].element);
        const logo = { size: 46, x: parseFloat(how.paddingLeft) / unit + 23, y: parseFloat(how.paddingTop) / unit + 23 };
        const fresh = `${how.paddingLeft} ${unit}`;
        for (const card of list) {
          const style = getComputedStyle(card.element);
          card.turn = (Number(style.getPropertyValue("--at")) * (parseFloat(style.getPropertyValue("--step")) || 7.5) * Math.PI) / 180;
          card.row = card.element.offsetTop;
          card.holder.scale.setScalar(unit * WIDE);
          card.holder.position.set(0, box.height / 2 - card.row - unit * WIDE * DEEP, 0);
          card.holder.children[0].position.y = DEEP - TALL / 2;
          card.slab.uniforms.unit.value = unit;
          card.place.value.set(logo.x / WIDE - 0.5, TALL / 2 - logo.y / WIDE, 0.03);
          card.size.value.set(logo.size / WIDE, logo.size / WIDE, 0.5);
          card.logo.position.copy(card.place.value);
          card.logo.scale.copy(card.size.value);
          if (fresh !== printed) {
            card.slab.uniforms.map.value?.dispose();
            card.slab.uniforms.map.value = print(card.element, logo);
          }
        }
        printed = fresh;
      },
      late() {
        dealt = 0;
        for (const { open } of list) open.value = 1;
      },
      update({ now, step }) {
        if (dealt === Infinity && scrollY + innerHeight > view.box.y + view.box.height * 0.55) dealt = now;
        const up = held ?? (still || over === dropped ? null : over);
        const lit = up ?? over;
        if (!lamp.held) {
          // With no pointer the lamp drifts, or goes to the card that is up.
          lamp.x.goal = lit ? lit.element.getBoundingClientRect().x / view.box.width + 0.03 : 0.5 + (still ? 0.2 : 0.42 * Math.sin(now / 2600));
          lamp.y.goal = 0.2 + (still ? -0.1 : 0.1 * Math.cos(now / 1900));
        }
        lamp.x.step(step), lamp.y.step(step);
        for (const card of list) {
          card.open.goal = now >= dealt + card.i * 38 ? 1 : 0;
          card.open.step(step);
          card.lift.goal = up === card ? 1 : 0;
          card.lift.step(step);
          card.ring.step(step);
          // The cards beside the raised one make room for it.
          const away = up && up !== card && up.row === card.row ? card.i - up.i : 0;
          card.part.goal = away ? Math.sign(away) * (away > 0 ? 0.034 : 0.016) * 0.55 ** (Math.abs(away) - 1) : 0;
          card.part.step(step);
          const turn = card.turn * card.open.value + card.part.value;
          card.holder.rotation.z = -turn;
          // The raised card turns to face the pointer; the rest lean a little with the fan.
          const own = view.box;
          const middle = own.x + own.width / 2 + Math.sin(card.turn) * unit * WIDE * (DEEP - 0.9);
          card.lean.step({ x: middle - unit * WIDE / 2, y: own.y + card.row, width: unit * WIDE, height: unit * WIDE * 1.5 }, step, 3);
          const [x, y, high] = [card.lean.x.value, card.lean.y.value, card.lift.value];
          const share = 0.25 + 0.75 * clamp(high, 0, 1.2);
          card.body.rotation.set(y * 0.11 * share - 0.02, x * 0.19 * share, 0);
          card.body.position.set(0, high * 0.15, high * 0.1);
          card.body.updateWorldMatrix(true, false);
          card.body.worldToLocal(spot.set((lamp.x.value - 0.5) * own.width, (0.5 - lamp.y.value) * own.height, unit * 210));
          card.slab.uniforms.lamp.value.copy(spot);
          card.slab.uniforms.eye.value.copy(card.body.worldToLocal(eye.copy(view.camera.position)));
          card.slab.uniforms.ring.value = card.ring.value;
        }
        return !still;
      },
    };
  },
};
