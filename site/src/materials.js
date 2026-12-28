// What things are made of. Every surface is lit by the room in room.js.
import {
  AddEquation,
  CanvasTexture,
  Color,
  CustomBlending,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  OneFactor,
  PlaneGeometry,
  RepeatWrapping,
  RGBAFormat,
  ShaderMaterial,
  SRGBColorSpace,
  Vector2,
} from "three";

export const COBALT = 0x1f4dff;
export const ORANGE = 0xff4a1f; // the mark's own
export const EMBER = 0xff330d; // what tone mapping shows as ORANGE when it is lit in full

/**
 * Adds light, so a glow has no edge to show. What it adds to the canvas's alpha is its brightest
 * channel: over an empty canvas a color brighter than its alpha isn't one a page can hold, and some
 * browsers leave it out. A shader of its own ends with `LIT`, and `tuned` does it for the rest.
 */
export const LIT = "gl_FragColor.a = max(gl_FragColor.a, max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)));";
export const adding = {
  blending: CustomBlending,
  blendEquation: AddEquation,
  blendSrc: OneFactor,
  blendDst: OneFactor,
  blendSrcAlpha: OneFactor,
  blendDstAlpha: OneFactor,
  depthWrite: false,
  transparent: true,
};

/**
 * Three's own material with a few lines of ours. `spot` and `face` are the point and its normal in
 * the model's own units. `color` may change diffuseColor, `rough` roughnessFactor, `bump` normal,
 * `glow` totalEmissiveRadiance, and `last` outgoingLight.
 */
export function tuned(material, key, { uniforms = {}, head = "", color = "", rough = "", bump = "", glow = "", last = "" }) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 spot; varying vec3 face;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nspot = position; face = normal;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 spot; varying vec3 face;\n${head}`)
      .replace("#include <color_fragment>", `#include <color_fragment>\n${color}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${rough}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${bump}`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${glow}`)
      .replace("#include <opaque_fragment>", `${last}\n#include <opaque_fragment>`)
      // An added light's own alpha is what it adds, and nothing else.
      .replace("#include <dithering_fragment>", `#include <dithering_fragment>\n${material.blending === CustomBlending ? `gl_FragColor.a = 0.; ${LIT}` : ""}`);
  };
  material.customProgramCacheKey = () => key;
  material.with = uniforms;
  return material;
}

// ---- Textures ---------------------------------------------------------------------------------

/** A tile of bumps as a normal map: `height(x, y)` in pixels, wrapping. */
function bumps(size, strength, height, channel = 1) {
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) h[y * size + x] = height(x, y);
  const data = new Uint8Array(size * size * 4);
  const at = (x, y) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dx = (at(x - 1, y) - at(x + 1, y)) * strength;
      const dy = (at(x, y - 1) - at(x, y + 1)) * strength;
      const long = Math.sqrt(dx * dx + dy * dy + 1);
      const spot = (y * size + x) * 4;
      data[spot] = 127.5 + (127.5 * dx) / long;
      data[spot + 1] = 127.5 + (127.5 * dy) / long;
      data[spot + 2] = 127.5 + 127.5 / long;
      data[spot + 3] = 255 * Math.min(at(x, y), 1);
    }
  const map = new DataTexture(data, size, size, RGBAFormat);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 8;
  map.channel = channel;
  map.needsUpdate = true;
  return map;
}

let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

/** Smooth noise that wraps: a lattice of `cells` by `cells` random heights across the tile. Quickest row by row. */
function lattice(size, cells) {
  const values = Float32Array.from({ length: cells * cells }, random);
  const ease = (t) => t * t * (3 - 2 * t);
  const n = (p, q) => values[(q % cells) * cells + (p % cells)];
  const row = new Float64Array(cells + 1); // the heights along the last `y`
  let last;
  return (x, y) => {
    if (y !== last) {
      const v = (y / size) * cells;
      const j = Math.floor(v);
      const b = ease(v - j);
      for (let i = 0; i <= cells; i++) row[i] = n(i, j) * (1 - b) + n(i, j + 1) * b;
      last = y;
    }
    const u = (x / size) * cells;
    const i = Math.floor(u);
    const a = ease(u - i);
    return row[i] * (1 - a) + row[i + 1] * a;
  };
}

const once = (make) => {
  let made;
  return () => (made ??= make());
};

const leather = once(() => {
  const [a, b, c] = [lattice(512, 60), lattice(512, 110), lattice(512, 190)];
  const map = bumps(512, 2.4, (x, y) => Math.abs(a(x, y) - 0.5) * 0.9 + Math.abs(b(x, y) - 0.5) * 0.7 + c(x, y) * 0.2);
  map.repeat.set(2, 2);
  return map;
});

/** Hairlines along x, for a brushed metal. */
const hairlines = once(() => {
  const rows = Float32Array.from({ length: 256 }, random);
  const long = lattice(256, 32);
  const map = bumps(256, 0.8, (x, y) => rows[y] * 0.6 + long(x / 8, y) * 0.4);
  map.repeat.set(0.5, 2.5);
  return map;
});

/** Strands that cross over and under each other, for the cable. Its alpha is how high a spot stands. */
export const braid = once(() =>
  bumps(128, 9, (x, y) => {
    const [p, q] = [((x + y) / 128) * 2, ((x - y) / 128) * 2];
    const over = (Math.floor(p) + Math.floor(q)) % 2 === 0;
    const [across, down] = over ? [q, p] : [p, q];
    const [a, b] = [across - Math.floor(across), down - Math.floor(down)];
    return Math.sqrt(1 - (2 * a - 1) ** 2) * (0.62 + 0.38 * Math.sin(Math.PI * b));
  }, 0),
);

/** One of the page's own SVG symbols, `size` across and centered on x and y. */
export function symbol(ctx, id, x, y, size) {
  const source = document.getElementById(id);
  const [left, top, w, h] = source.getAttribute("viewBox").split(/\s+/).map(Number);
  const unit = size / Math.max(w, h);
  ctx.save();
  ctx.translate(x - (left + w / 2) * unit, y - (top + h / 2) * unit);
  ctx.scale(unit, unit);
  for (const path of source.querySelectorAll("path")) {
    ctx.globalAlpha = Number(path.getAttribute("fill-opacity") ?? 1);
    ctx.fill(new Path2D(path.getAttribute("d")), path.getAttribute("fill-rule") ?? "nonzero");
  }
  ctx.restore();
}

/** The Parallax mark: two circles, and white where they overlap. */
function mark(ctx, x, y, size) {
  const unit = size / 19;
  const circle = (c) => {
    const path = new Path2D();
    path.arc(x + (c - 12) * unit, y + (c - 12) * unit, 7 * unit, 0, Math.PI * 2);
    return path;
  };
  ctx.fillStyle = "#79a5ff";
  ctx.fill(circle(9.5));
  ctx.fillStyle = "#ff330d"; // EMBER
  ctx.fill(circle(14.5));
  ctx.save();
  ctx.clip(circle(9.5));
  ctx.fillStyle = "#fff";
  ctx.fill(circle(14.5));
  ctx.restore();
}

/** A picture drawn once, as a texture. The models' coordinates run down from the top, as a canvas does. */
export function drawn(width, height, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext("2d"), width, height);
  const map = new CanvasTexture(canvas);
  map.flipY = false;
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

/** What is printed on a key: a logo's id, "mark", "return", "back", or a letter. Ink on black, `fine` pixels to a key. */
const legend = (what, wide, fine) =>
  drawn(Math.round(fine * wide), fine, (ctx) => {
    ctx.scale(fine / 512, fine / 512);
    const [w, h] = [512 * wide, 512];
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = ctx.strokeStyle = "#fff";
    const [x, y] = [w / 2, h / 2];
    if (what === "mark") mark(ctx, x, y, 236);
    else if (what === "return") {
      ctx.lineWidth = 27;
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.stroke(new Path2D(`M${x + 90} ${y - 72}V${y + 26}H${x - 90}M${x - 34} ${y - 30}L${x - 90} ${y + 26}L${x - 34} ${y + 82}`));
    } else if (what === "back") {
      ctx.lineWidth = 24;
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.stroke(new Path2D(`M${x + 88} ${y}H${x - 88}M${x - 34} ${y - 56}L${x - 88} ${y}L${x - 34} ${y + 56}`));
    } else if (what.length === 1) {
      ctx.font = "500 236px Sora, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(what, x, y + 84);
    } else symbol(ctx, what, x, y, 188);
  });

// ---- Surfaces ---------------------------------------------------------------------------------

const physical = (color, roughness, more) => new MeshPhysicalMaterial({ color, roughness, ...more });
const metal = (color, roughness, more) => physical(color, roughness, { metalness: 1, ...more });
export const light = (color, power = 1) => new MeshBasicMaterial({ color: new Color(color).multiplyScalar(power) });

/** A key's cap: matte and finely grained, lit from below by `under`, and darker down between its neighbors. */
export function cap({ what, wide = 1, color = 0x18213c, under = COBALT, reach = 0, ink = 0.8, fine = 512 }) {
  const material = physical(color, 0.5, {
    normalMap: leather(),
    normalScale: new Vector2(0.34, 0.34),
    clearcoat: 0.3,
    clearcoatRoughness: 0.4,
    map: what ? legend(what, wide, fine) : null,
  });
  return tuned(material, what ? "legend" : "blank", {
    uniforms: { under: { value: new Color(under) }, reach: { value: reach }, ink: { value: ink }, hot: { value: 0 } },
    head: "uniform vec3 under; uniform float reach, ink, hot;",
    color: `
      vec3 print = vec3(0.);
      #ifdef USE_MAP
        print = texture2D(map, vMapUv).rgb * step(.5, face.z);
        diffuseColor.rgb = mix(diffuse, print * .3, max(print.r, max(print.g, print.b)));
      #endif`,
    glow: `
      float low = exp(-spot.z * 6.) * (1. - smoothstep(.3, .8, face.z));
      // Light from behind catches the back of the lip.
      float crest = smoothstep(.08, .5, face.y) * smoothstep(.4, .6, spot.z) * (1. - smoothstep(.86, 1., face.z));
      totalEmissiveRadiance += mix(vec3(.42, .55, 1.), under, .35) * crest * 1.3;
      totalEmissiveRadiance += under * (reach + hot * .5) * low + print * (ink + hot * .5) + under * hot * .03;`,
    last: "outgoingLight *= mix(.42, 1., smoothstep(-.02, .36, spot.z + reach * .25));",
  });
}

/** How much of the room a spot on the ground sees past the boxes on it: each a middle and half a size. */
export const OPEN = (count) => `
  uniform vec4 stands[${count}];
  uniform vec2 turns[${count}];
  float open(vec2 p, float soft) {
    float seen = 1.;
    for (int i = 0; i < ${count}; i++) {
      vec2 q = p - stands[i].xy;
      q = abs(vec2(q.x * turns[i].x + q.y * turns[i].y, q.y * turns[i].x - q.x * turns[i].y)) - stands[i].zw;
      float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.);
      seen *= 1. - .95 * exp(-max(d, 0.) / soft);
    }
    return seen;
  }`;

/** The tray under a row of keys: dark where a key stands, and faintly lit between them. */
export const tray = (stands, power) =>
  tuned(physical(0x0a1020, 0.5, { metalness: 0.5 }), `tray${stands.length}`, {
    uniforms: { stands: { value: stands }, turns: { value: stands.map(() => new Vector2(1, 0)) }, power: { value: power } },
    head: `${OPEN(stands.length)} uniform float power;`,
    glow: "totalEmissiveRadiance += vec3(.02, .09, 1.) * power * open(spot.xy, .05);",
    last: "outgoingLight *= open(spot.xy, .1);",
  });

const spaceGray = (color, roughness) =>
  tuned(metal(color, roughness), "gray", {
    head: "float speck(vec2 p) { p = fract(floor(p) * vec2(.1031, .1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }",
    rough: `
      vec2 blast = (abs(face.y) > .5 ? spot.xz : spot.xy) * 1100.;
      float grit = (speck(blast) - .5) * (1. - smoothstep(.45, 1.3, fwidth(blast.x) + fwidth(blast.y)));
      roughnessFactor += grit * .1;`,
    last: `
      outgoingLight = mix(vec3(dot(outgoingLight, vec3(.2126, .7152, .0722))), outgoingLight, .3);
      outgoingLight *= mix(.3, .92, smoothstep(-.9, .75, spot.z - spot.x * .35)) * (1. + grit * .1);
      // Too thin to draw from far off, so it fades there.
      float lip = smoothstep(.15, .45, abs(face.y)) * (1. - smoothstep(.7, .95, abs(face.y))) * (1. - smoothstep(.25, .8, fwidth(face.y)));
      outgoingLight += vec3(.5, .56, .68) * lip * .5;`,
  });

/** The surfaces several models share, each made when first asked for. */
export const surface = new Proxy(
  {
    rail: () => metal(0x3b4768, 0.4, { normalMap: hairlines(), normalScale: new Vector2(0.25, 0.25) }),
    steel: () => metal(0xa9b4cc, 0.3),
    navy: () => metal(0x46557f, 0.34),
    // Space gray: finely blasted, neutral in the blue room, darker toward its far side, with a lit edge.
    aluminum: () => spaceGray(0x9a9896, 0.44),
    titanium: () => metal(0xb4bccb, 0.24),
    gold: () => metal(0xe0a050, 0.28),
    pad: () => spaceGray(0x7d7b79, 0.38),
    notch: () => metal(0x5a6274, 0.4),
    void: () => physical(0x020307, 0.55),
    rubber: () => physical(0x3b404d, 0.45, { clearcoat: 0.3, clearcoatRoughness: 0.45 }),
    bezel: () => physical(0x020204, 0.12, { clearcoat: 1, clearcoatRoughness: 0.05 }),
    keyboard: () => physical(0x0b0d13, 0.5),
    // Its long top falls off into the dark behind it.
    chassis: () => tuned(metal(0x2c3140, 0.46, { envMapIntensity: 0.75 }), "chassis", { last: "outgoingLight *= mix(.16, 1., pow(smoothstep(-.42, .4, spot.z), 1.6));" }),
    carrier: () => metal(0x20263a, 0.42),
    cobalt: () => metal(0x2450f0, 0.36),
    accent: () => physical(ORANGE, 0.45),
    plastic: () => physical(0x040406, 0.85, { envMapIntensity: 0.25 }),
    black: () => light(0),
    legend: () => light(0xaab2c4, 0.8),
    led: () => light(0xbfd4ff, 2.4),
    lamp: () => light(ORANGE, 2.6),
  },
  { get: (made, name) => (typeof made[name] === "function" ? (made[name] = made[name]()) : made[name]) },
);

/** A screen shows its picture as it is: no tone mapping, no light on it. */
export function screen(map) {
  map.flipY = false;
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 16;
  return new MeshBasicMaterial({ map, toneMapped: false });
}

/** What the laptop, the servers, and the small desktop are made of, by the names in their files. */
export const machined = (face) => ({
  aluminium: surface.aluminum, trackpad: surface.pad, legend: surface.legend, keys: surface.keyboard,
  glass: surface.bezel, menubar: surface.black, screen: face ?? surface.black,
  well: surface.void, port: surface.void, speaker: surface.void, vent: surface.void, black_plastic: surface.plastic, rubber: surface.plastic,
  chassis: surface.chassis, carrier: surface.carrier, bezel: surface.cobalt, accent: surface.accent,
  steel: surface.steel, contact: surface.steel, led: surface.led, led_accent: surface.lamp,
});

/** The shade under a machine that stands on nothing we draw: `x` by `z` is half its foot. */
export function shade(x, z, soft) {
  const material = new ShaderMaterial({
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    uniforms: { half_: { value: new Vector2(x, z) }, soft: { value: soft } },
    vertexShader: "varying vec2 at; void main() { at = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: `
      uniform vec2 half_; uniform float soft; varying vec2 at;
      void main() {
        float d = length(max(abs(at) - half_, 0.));
        gl_FragColor = vec4(0., 0., 0., .92 * exp(-d * d / (soft * soft)));
      }`,
  });
  const mesh = new Mesh(new PlaneGeometry(2 * x + soft * 6, 2 * z + soft * 6), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = 2;
  return mesh;
}

/** The glass over a screen, which only adds what it reflects. */
export const glare = (power) => tuned(physical(0, 0.06, { envMapIntensity: power, ...adding }), "glare", {});

/** A soft round light, `size` across. */
export function halo(color, power, width, height = width) {
  const material = new ShaderMaterial({
    ...adding,
    uniforms: { color: { value: new Color(color) }, power: { value: power } },
    vertexShader: "varying vec2 at; void main() { at = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    // The grain breaks up the bands a slow fade shows in eight bits.
    fragmentShader: `
      uniform vec3 color; uniform float power; varying vec2 at;
      void main() {
        float d = clamp(1. - length(at), 0., 1.);
        float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5;
        // Fades evenly to the eye, and still counts as light when glass bends it.
        vec3 seen = max(pow(color, vec3(.4545)) * power * d * d * (3. - 2. * d) + n / 255., 0.);
        gl_FragColor = vec4(pow(seen, vec3(2.2)), 0.);
        #include <colorspace_fragment>
        ${LIT}
      }`,
  });
  return new Mesh(new PlaneGeometry(width, height), material);
}

/** A round, even light with a crisp edge, brighter toward the rim. */
export function disc(color, radius) {
  const material = new ShaderMaterial({
    ...adding,
    uniforms: { color: { value: new Color(color) }, power: { value: 0 } },
    vertexShader: "varying vec2 at; void main() { at = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: `
      uniform vec3 color; uniform float power; varying vec2 at;
      void main() {
        float d = length(at) * 1.25;
        float edge = 1. - smoothstep(.985, 1.005, d);
        float past = exp(-max(d - 1., 0.) * 9.) * (1. - smoothstep(1.1, 1.25, d));
        gl_FragColor = vec4(color * power * (edge * mix(.35, 1., d * d) + (1. - edge) * past * .35), 0.);
        #include <colorspace_fragment>
        ${LIT}
      }`,
  });
  return new Mesh(new PlaneGeometry(radius * 2.5, radius * 2.5), material);
}
