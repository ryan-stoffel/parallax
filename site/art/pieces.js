// Runs in the page, for pieces.mjs: one still life for each reading page, made of the home page's keys.
import { ACESFilmicToneMapping, Group, PerspectiveCamera, PMREMGenerator, Scene, Vector3, Vector4, WebGLRenderer } from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { cap, light, surface, tray } from "../src/materials.js";
import { load, make } from "../src/models.js";
import { frame, upright } from "../src/shared.js";

const BLUE = { color: 0x1d4cff, reach: 1.5, ink: 1 };
const RED = { color: 0xff5512, under: 0xff5a1c, reach: 1.1, ink: 0.95 };
const DARK = { reach: 0.42, color: 0x1a2546 };

/** What is printed on the keys that the page has no symbol for. */
const INK = {
  erase: '<path fill-rule="evenodd" d="M8.3 4.5H20a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H8.3a2.5 2.5 0 0 1-1.9-.9L1.3 12.7a1.1 1.1 0 0 1 0-1.4l5.1-5.9a2.5 2.5 0 0 1 1.9-.9zM10.6 8.2L9.2 9.6l2.4 2.4-2.4 2.4 1.4 1.4 2.4-2.4 2.4 2.4 1.4-1.4-2.4-2.4 2.4-2.4-1.4-1.4-2.4 2.4z"/>',
};

const loose = (models, options, turn, at = [0, 0, 0], size = 1, model = "cap") => {
  const object = make(models[model], { cap: cap(options) });
  object.position.z = -0.32;
  const holder = new Group().add(object);
  holder.rotation.set(...turn);
  holder.position.set(...at);
  holder.scale.setScalar(size);
  return holder;
};

/** Each piece: its size in pixels, how many units wide it is, and what is in it. */
const PIECES = {
  privacy: { size: [640, 640], wide: 1.95, build: (m) => [loose(m, { what: "lock", ...BLUE }, [-0.74, -0.36, 0.3])] },
  support: { size: [640, 640], wide: 1.95, build: (m) => [loose(m, { what: "?", ...BLUE }, [-0.74, 0.36, -0.26])] },
  licenses: { size: [640, 640], wide: 1.95, build: (m) => [loose(m, { what: "©", ...DARK, ink: 1 }, [-0.74, -0.34, 0.26])] },
  "delete-account": { size: [880, 640], wide: 2.75, build: (m) => [loose(m, { what: "erase", wide: 1.95, ...RED }, [-0.78, -0.26, 0.2], [0, 0, 0], 1, "return")] },
  download: {
    size: [960, 640],
    wide: 3.5,
    build: (m) => [
      loose(m, { what: "apple", ...DARK }, [-0.72, 0.4, 0.34], [-1.12, 0.12, -0.3], 0.86),
      loose(m, { what: "windows", ...BLUE }, [-0.74, -0.08, 0.06], [0.02, -0.08, 0.35], 1.06),
      loose(m, { what: "tux", ...DARK }, [-0.72, -0.4, -0.36], [1.14, 0.16, -0.3], 0.86),
    ],
  },
  // The key in the middle has come off, and its light is still on.
  404: {
    size: [1280, 760],
    wide: 4.9,
    build(m) {
      const row = [-1.065, 0, 1.065];
      const root = upright();
      const stands = [new Vector4(-1.065, 0, 0.48, 0.48), new Vector4(0, 0, 0.48, 0.48), new Vector4(1.065, 0, 0.48, 0.48)];
      const rail = make(m.rail, { rail: surface.rail, tray: tray(stands, 0.1), void: surface.void, steel: surface.steel });
      rail.scale.x = 0.62;
      root.add(rail);
      for (const x of [row[0], row[2]]) {
        const key = make(m.cap, { cap: cap({ what: "4", reach: 0.2 }) });
        key.position.set(x, 0, 0.055);
        root.add(key);
      }
      const stem = make(m.stem, { tray: surface.void, glow: light(0x3a66ff, 2.6) });
      stem.position.z = -0.02;
      root.add(stem);
      const off = loose(m, { what: "0", ...BLUE, reach: 1.7 }, [-0.86, 0.3, 0.42], [0.12, 1.36, 0.1]);
      const all = new Group().add(root, off);
      all.position.y = -0.52;
      return [all];
    },
    rise: 30,
  },
};

export async function take(name) {
  const { size, wide, build, rise = 0 } = PIECES[name];
  const symbols = document.querySelector(".sprites");
  for (const [id, paths] of Object.entries(INK)) {
    if (document.getElementById(id)) continue;
    const symbol = document.createElementNS("http://www.w3.org/2000/svg", "symbol");
    symbol.id = id;
    symbol.setAttribute("viewBox", "0 0 24 24");
    symbol.innerHTML = paths;
    symbols.append(symbol);
  }
  const canvas = document.createElement("canvas");
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.setPixelRatio(2);
  renderer.setSize(...size);
  const [studio, models] = await Promise.all([new HDRLoader().loadAsync("/models/studio.hdr"), load("keys"), document.fonts.load("500 20px Sora")]);
  const scene = new Scene();
  scene.environment = new PMREMGenerator(renderer).fromEquirectangular(studio).texture;
  scene.add(...build(models));
  const camera = new PerspectiveCamera(16, size[0] / size[1], 1, 100);
  frame(camera, new Vector3(0, 0, 0), rise, wide);
  camera.updateProjectionMatrix();
  await renderer.compileAsync(scene, camera);
  renderer.render(scene, camera);
  const small = new OffscreenCanvas(...size);
  const ctx = small.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, ...size);
  const bytes = new Uint8Array(await (await small.convertToBlob({ type: "image/webp", quality: 0.84 })).arrayBuffer());
  renderer.dispose();
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

export const names = Object.keys(PIECES);
