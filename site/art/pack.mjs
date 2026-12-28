// Packs the models for the page: from art/models/*.glb.gz, which the Python scripts write, to
// assets/models/*.bin, which src/unpack.js opens. Run it after them, and then `pnpm build`:
//
//   node art/pack.mjs
//
// A packed file has the parts that one scene needs, so none is downloaded for another's. The shapes are the
// same: a point moves by half of STEP at most, which is a small part of a pixel, and a normal not at all.
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { constants, gunzipSync, gzipSync } from "node:zlib";
import { ALONE, EDGES } from "../src/unpack.js";

const site = fileURLToPath(new URL("..", import.meta.url));
const FROM = join(site, "art/models");
const TO = join(site, "assets/models");

/** Which objects of which file go in each. The laptop, the servers, and the small desktop are in meters. */
export const PACKS = {
  keys: { from: "keys", only: ["cap", "rail", "stem"] },
  return: { from: "keys", only: ["return"] },
  board: { from: "keys", only: ["board"] },
  plug: { from: "keys", only: ["plug"] },
  dock: { from: "keys", only: ["dock"] },
  cards: { from: "cards" },
  chip: { from: "chip" },
  counter: { from: "counter" },
  phone: { from: "phone" },
  laptop: { from: "laptop", step: 1e-5 },
  mini: { from: "mini", step: 1e-5 },
  server: { from: "server", step: 1e-5 },
};
export const STEP = 1e-4;
const NEAR = 3e-4; // how far off a texture's coordinates may be: a sixth of a pixel of the finest one

const KINDS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDTHS = { SCALAR: 1, VEC2: 2, VEC3: 3 };

/** A .glb with quantized attributes, as models.py and machines/lib.py write it: its nodes, each with its parts. */
export function glb(name) {
  const file = gunzipSync(readFileSync(join(FROM, `${name}.glb.gz`)));
  const buffer = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
  const size = new DataView(buffer).getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, size)));
  const attribute = (index) => {
    const { bufferView, componentType, count, type, normalized } = doc.accessors[index];
    const view = doc.bufferViews[bufferView];
    const Kind = KINDS[componentType];
    const width = WIDTHS[type];
    const stride = (view.byteStride ?? width * Kind.BYTES_PER_ELEMENT) / Kind.BYTES_PER_ELEMENT;
    const from = new Kind(buffer, 28 + size + view.byteOffset, count * stride);
    const to = normalized && Kind === Int16Array ? new Float32Array(count * width) : new Kind(count * width);
    for (let i = 0; i < count; i++) for (let k = 0; k < width; k++) to[i * width + k] = from[i * stride + k] / (to.constructor === Kind ? 1 : 32767);
    return to;
  };
  return doc.nodes.map(({ mesh, scale = [1, 1, 1], translation = [0, 0, 0], ...node }) => ({
    ...node,
    ...(mesh === undefined ? { translation } : {}),
    parts: (doc.meshes[mesh]?.primitives ?? []).map(({ material, indices, attributes: { POSITION, NORMAL, TEXCOORD_0, TEXCOORD_1 } }) => ({
      material: doc.materials[material].name,
      position: Float64Array.from(attribute(POSITION), (n, i) => n * scale[i % 3] + translation[i % 3]),
      normal: attribute(NORMAL),
      index: attribute(indices),
      ...(TEXCOORD_0 !== undefined && { uv: attribute(TEXCOORD_0) }),
      ...(TEXCOORD_1 !== undefined && { uv1: attribute(TEXCOORD_1) }),
    })),
  }));
}

/**
 * The flat picture that a part's coordinates are: each a sum of shares of x, y, and z, and a number more.
 * models.py stops at 1, and so does the page, so what lies past it can't tell.
 */
function flat({ position, uv }) {
  const count = uv.length / 2;
  return [0, 1].flatMap((k) => {
    const at = (found, i) => Math.min(found[0] * position[i * 3] + found[1] * position[i * 3 + 1] + found[2] * position[i * 3 + 2] + found[3], 1);
    let off;
    for (const all of [true, false]) {
      // Least squares, over what each of the three and 1 add. An axis the part has no depth in adds nothing.
      const sum = Array.from({ length: 4 }, () => new Float64Array(5));
      for (let i = 0; i < count; i++) {
        if (!all && uv[i * 2 + k] === 1) continue;
        const row = [position[i * 3], position[i * 3 + 1], position[i * 3 + 2], 1, uv[i * 2 + k]];
        for (let a = 0; a < 4; a++) for (let b = 0; b < 5; b++) sum[a][b] += row[a] * row[b];
      }
      for (let a = 0; a < 4; a++) sum[a][a] += 1e-9 * count;
      for (let a = 0; a < 4; a++)
        for (let b = 0; b < 4; b++) {
          if (a === b) continue;
          const share = sum[b][a] / sum[a][a];
          for (let c = a; c < 5; c++) sum[b][c] -= share * sum[a][c];
        }
      const found = sum.map((row, a) => Number((row[4] / row[a]).toFixed(6)));
      off = 0;
      for (let i = 0; i < count; i++) off = Math.max(off, Math.abs(at(found, i) - uv[i * 2 + k]));
      if (off < NEAR) return found;
    }
    throw new Error(`a picture that isn't flat: ${off}`);
  });
}
/** What has no picture on it, though its file says where one would be. */
const PLAIN = ["tray", "glow", "rail", "card", "leaf", "enamel"];

/** Which side each point's grain is laid on from: 0 the top, 1 the right, 2 the front. */
function laid({ position, uv1 }) {
  return Uint8Array.from({ length: uv1.length / 2 }, (_, i) => {
    const [x, y, z] = position.subarray(i * 3);
    const [u, v] = [uv1[i * 2], 1 - uv1[i * 2 + 1]];
    const off = [[x, y], [y, z], [x, z]].map(([a, b]) => Math.max(Math.abs(a - u), Math.abs(b - v)));
    const best = off.indexOf(Math.min(...off));
    if (off[best] > NEAR) throw new Error(`a grain that is laid on from no side: ${off}`);
    return best;
  });
}

/** Puts triangles in an order where most have a neighbor just before them. */
function walk(index) {
  const count = index.length / 3;
  const beside = new Map(); // the triangles on each edge, by the edge as its neighbor has it
  const key = (a, b) => a * 2 ** 20 + b;
  for (let t = 0; t < count; t++)
    for (let k = 0; k < 3; k++) {
      const at = key(index[t * 3 + ((k + 1) % 3)], index[t * 3 + k]);
      if (!beside.has(at)) beside.set(at, []);
      beside.get(at).push(t);
    }
  const done = new Uint8Array(count);
  const out = [];
  let first = 0;
  const recent = [];
  for (;;) {
    let next = -1;
    for (let i = recent.length - 1; i >= 0 && next < 0; i--) {
      next = beside.get(recent[i])?.find((t) => !done[t]) ?? -1;
      if (next < 0) recent.splice(i, 1);
    }
    if (next < 0) {
      while (first < count && done[first]) first++;
      if (first === count) return out;
      next = first;
    }
    done[next] = 1;
    const [a, b, c] = index.subarray(next * 3, next * 3 + 3);
    out.push(a, b, c);
    recent.push(key(a, b), key(b, c), key(c, a));
    if (recent.length > EDGES - 4) recent.splice(0, recent.length - EDGES + 4);
  }
}

/** One part's streams, with its triangles in the order of `index`. */
function tell({ position, normal }, index, { step, from }) {
  const whole = Int32Array.from(position, (n, i) => Math.round((n - from[i % 3]) / step));
  const count = position.length / 3;
  const place = new Int32Array(count).fill(-1); // where each point is in the packed order
  const order = [];
  const [codes, others, spots, turns] = [[], [], [[], [], []], [[], [], []]];
  let edges = [];
  const small = (n) => {
    if (n < -32768 || n > 32767) throw new Error(`too far: ${n}`);
    return ((n << 1) ^ (n >> 31)) & 0xffff;
  };
  const add = (point, a, b, c) => {
    const before = order.at(-1);
    for (let k = 0; k < 3; k++) {
      const near = a === undefined ? (order.length ? whole[before * 3 + k] : 0) : whole[a * 3 + k] + whole[b * 3 + k] - whole[c * 3 + k];
      spots[k].push(small(whole[point * 3 + k] - near));
      const turn = a === undefined ? (order.length ? normal[before * 3 + k] : 0) : normal[a * 3 + k];
      turns[k].push((normal[point * 3 + k] - turn) & 255);
    }
    place[point] = order.length;
    order.push(point);
  };
  const other = (point, ...near) => {
    if (place[point] < 0) others.push(0), add(point, ...near);
    else others.push(small(order.length - place[point]));
  };
  for (let i = 0; i < index.length; i += 3) {
    let best;
    for (let k = 0; k < 3; k++) {
      const [a, b, c] = [index[i + k], index[i + ((k + 1) % 3)], index[i + ((k + 2) % 3)]];
      const at = edges.findIndex(([p, q]) => p === a && q === b);
      if (at < 0) continue;
      const code = at * 2 + (place[c] < 0 ? 0 : 1);
      if (!best || code < best.code) best = { code, at, a, b, c };
    }
    if (best) {
      const { code, at, a, b, c } = best;
      codes.push(code);
      if (code & 1) other(c);
      else add(c, a, b, edges[at][2]);
      edges.unshift([a, c, b], [c, b, a]);
    } else {
      const [a, b, c] = index.slice(i, i + 3);
      codes.push(ALONE);
      other(a), other(b), other(c);
      edges.unshift([a, c, b], [c, b, a], [b, a, c]);
    }
    edges = edges.slice(0, EDGES);
  }
  if (order.length !== count) throw new Error(`${count - order.length} points in no triangle`);
  return { codes, others, spots, turns, order };
}

const press = (bytes) => gzipSync(bytes, { level: 9, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY });
const planes = (words) => [...words.map((n) => n & 255), ...words.map((n) => n >> 8)];

/** The bytes of a packed file, before gzip. */
export function pack(nodes, least) {
  const parts = [];
  const out = nodes.map(({ parts: own, ...node }) => {
    if (!own.length) return node;
    const [low, high] = [Math.min, Math.max].map((pick) => [0, 1, 2].map((k) => own.reduce((most, { position }) => position.reduce((n, x, i) => (i % 3 === k ? pick(n, x) : n), most), pick === Math.min ? Infinity : -Infinity)));
    const step = Math.max(least, Math.max(...high.map((n, k) => n - low[k])) / 32000);
    const place = { step, from: low };
    return {
      ...node,
      ...place,
      parts: own.map((part) => {
        const told = [part.index, walk(part.index)].map((index) => tell(part, index, place));
        const size = ({ codes, others, spots, turns }) => press(Uint8Array.from([...codes, ...planes(others), ...spots.flatMap(planes), ...turns.flat()])).length;
        const best = size(told[0]) <= size(told[1]) ? told[0] : told[1];
        const sides = part.uv1 && laid(part);
        parts.push({ ...best, sides: sides ? best.order.map((i) => sides[i]) : [] });
        return { material: part.material, points: best.order.length, triangles: best.codes.length, ...(part.uv && !PLAIN.includes(part.material) && { print: flat(part) }), ...(part.uv1 && { grain: 1 }) };
      }),
    };
  });
  const all = (what) => parts.flatMap(what);
  const [codes, others] = [all((part) => part.codes), all((part) => part.others)];
  const head = JSON.stringify({ lengths: [codes.length, all((part) => part.order).length, others.length], nodes: out });
  return Buffer.concat([
    Buffer.from(`${head}\n`),
    Buffer.from(codes),
    Buffer.from(planes(others)),
    ...[0, 1, 2].map((k) => Buffer.from(planes(all((part) => part.spots[k])))),
    ...[0, 1, 2].map((k) => Buffer.from(all((part) => part.turns[k]))),
    Buffer.from(all((part) => part.sides)),
  ]);
}

/** The nodes that go in one packed file. */
export const chosen = ({ from, only }) => glb(from).filter(({ name }) => !only || only.includes(name));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const name of readdirSync(TO)) if (name.endsWith(".bin") && name !== "land.bin") rmSync(join(TO, name));
  for (const [name, what] of Object.entries(PACKS)) {
    const bytes = pack(chosen(what), what.step ?? STEP);
    const small = press(bytes);
    writeFileSync(join(TO, `${name}.bin`), small);
    console.log(`${name}.bin: ${(small.length / 1024).toFixed(1)} KB, from ${(bytes.length / 1024).toFixed(1)}`);
  }
}
