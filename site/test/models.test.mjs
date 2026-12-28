// What the page downloads in place of what the art scripts write: the packed models, the light, and the font are
// the same things made smaller. `node --test`.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { FIRST, glyphOf, LAST, outlines, subset, tables } from "../art/font.mjs";
import { chosen, pack, PACKS, STEP } from "../art/pack.mjs";
import { unpack } from "../src/unpack.js";

const site = dirname(dirname(fileURLToPath(import.meta.url)));
const packed = (name) => gunzipSync(readFileSync(join(site, `assets/models/${name}.bin`)));
const opened = (name) => {
  const bytes = packed(name);
  return unpack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
};

test("the packed models are what art/pack.mjs makes of Blender's files now", () => {
  assert.deepEqual(readdirSync(join(site, "assets/models")).sort(), [...Object.keys(PACKS), "land"].map((name) => `${name}.bin`).sort());
  // Unzipped, since another zlib may pack the same bytes another way.
  for (const [name, what] of Object.entries(PACKS)) assert.ok(packed(name).equals(pack(chosen(what), what.step ?? STEP)), `${name}.bin is out of date: run node art/pack.mjs`);
});

test("a packed model has every triangle of Blender's file, with its points and normals where they were", () => {
  for (const [name, what] of Object.entries(PACKS)) {
    const step = what.step ?? STEP;
    const now = opened(name);
    chosen(what).forEach((node, n) => {
      const same = now[n];
      assert.deepEqual([same.name, same.children, same.rotation, same.parts.map(({ material }) => material)], [node.name, node.children, node.rotation, node.parts.map(({ material }) => material)], name);
      node.parts.forEach((part, p) => {
        const other = same.parts[p];
        assert.equal(other.index.length, part.index.length, `${name}: ${part.material}`);
        /** Each triangle's corners by their normals, starting with the least, and then their places. */
        const list = ({ index, normal, position }) => {
          const all = [];
          for (let i = 0; i < index.length; i += 3) {
            const three = [index[i], index[i + 1], index[i + 2]].map((v) => ({ v, turn: normal.slice(v * 3, v * 3 + 3).join(), at: [...position.slice(v * 3, v * 3 + 3)] }));
            for (let k = 0; k < 3; k++) all.push({ key: [0, 1, 2].map((j) => three[(k + j) % 3].turn).join("|"), at: [0, 1, 2].flatMap((j) => three[(k + j) % 3].at) });
          }
          return Map.groupBy(all, ({ key }) => key);
        };
        const [was, is] = [list(part), list(other)];
        assert.deepEqual([...is.keys()].sort(), [...was.keys()].sort(), `${name}: the normals of ${part.material}`);
        for (const [key, triangles] of was) {
          const [here, there] = [triangles, is.get(key)].map((group) => group.map(({ at }) => at).sort((a, b) => a[0] - b[0]));
          assert.equal(there.length, here.length);
          let first = 0;
          for (const at of here) {
            while (there[first][0] < at[0] - step * 3) first++;
            let i = first;
            while (i < there.length && !there[i].every((x, k) => Math.abs(x - at[k]) < step * 3)) i++;
            assert.ok(i < there.length, `${name}: a triangle of ${part.material} moved`);
          }
        }
      });
    });
  }
});

test("a scene's models are all packed, and each packed one is some scene's", async () => {
  const { NEEDS } = await import("../src/needs.js");
  assert.deepEqual([...new Set(Object.values(NEEDS).flat())].sort(), Object.keys(PACKS).sort());
  const scenes = readFileSync(join(site, "src/scenes.js"), "utf8");
  assert.deepEqual([...scenes.matchAll(/at: "(#\w+)"/g)].map(([, at]) => at).sort(), Object.keys(NEEDS).sort());
});

globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {} }); // src/ asks for it as it loads

test("the cable finds the laptop's port where the model has it", async () => {
  const { HINGE, PORT } = await import("../src/laptop.js");
  const laptop = opened("laptop");
  const named = (name) => laptop.find((node) => node.name === name);
  const near = (a, b, what) => a.forEach((x, k) => assert.ok(Math.abs(x - b[k]) < 1e-5, `${what}: ${a} and ${b}`));
  near(HINGE, named("lid").translation, "the hinge");
  near(PORT.position, named("port_usbc").translation, "the port");
  near(PORT.quaternion, named("port_usbc").rotation, "the port's way");
});

/** A Radiance file, as Blender writes it: rows of bytes, each color with one exponent. */
function hdr(path) {
  const bytes = readFileSync(path);
  const start = bytes.indexOf("+X 512\n");
  const out = new Float32Array(512 * 256 * 3);
  for (let y = 0, at = start + 7; y < 256; y++) {
    at += 4;
    const row = [0, 1, 2, 3].map(() => {
      const line = new Uint8Array(512);
      for (let x = 0; x < 512; ) {
        const n = bytes[at++];
        if (n > 128) line.fill(bytes[at++], x, (x += n - 128));
        else for (let i = 0; i < n; i++) line[x++] = bytes[at++];
      }
      return line;
    });
    for (let x = 0; x < 512; x++) for (let k = 0; k < 3; k++) out[(y * 512 + x) * 3 + k] = row[3][x] ? row[k][x] * 2 ** (row[3][x] - 136) : 0;
  }
  return out;
}

test("the light the page draws is the one that Blender renders", async () => {
  const { BOXES, DARK } = await import("../src/room.js");
  const { Vector3 } = await import("three");
  const all = BOXES.map(([at, size, power, color, fade]) => {
    const middle = new Vector3(...at);
    const face = middle.clone().negate().normalize();
    const across = new Vector3(0, 0, 1).cross(face);
    if (across.lengthSq() < 1e-9) across.set(1, 0, 0);
    across.normalize();
    return { middle, size, face, across, up: face.clone().cross(across), power, color, fade };
  });
  // The same lines as room.js's shader.
  const seen = (way) => {
    let [near, color] = [1e9, DARK];
    for (const box of all) {
      const t = box.middle.dot(box.face) / way.dot(box.face);
      if (!(t > 0 && t < near)) continue;
      const on = way.clone().multiplyScalar(t).sub(box.middle);
      const [u, v] = [box.across, box.up].map((side, k) => 0.5 - Math.abs(on.dot(side) / box.size[k]));
      if (Math.min(u, v) < 0) continue;
      near = t;
      color = box.color.map((c) => c * box.power * Math.min(u / box.fade, 1) * Math.min(v / box.fade, 1));
    }
    return color;
  };
  const real = hdr(join(site, "art/models/studio.hdr"));
  let [off, sum] = [0, 0];
  for (let y = 1; y < 256; y += 3)
    for (let x = 1; x < 512; x += 3) {
      const own = [0, 0, 0];
      for (let i = 0; i < 16; i++) {
        const turn = ((x + ((i % 4) + 0.5) / 4) / 512 + 0.75) * 2 * Math.PI;
        const rise = (0.5 - (y + ((i >> 2) + 0.5) / 4) / 256) * Math.PI;
        seen(new Vector3(Math.cos(rise) * Math.sin(turn), Math.cos(rise) * Math.cos(turn), Math.sin(rise))).forEach((c, k) => (own[k] += c / 16));
      }
      own.forEach((c, k) => ((off += Math.abs(c - real[(y * 512 + x) * 3 + k])), (sum += real[(y * 512 + x) * 3 + k])));
    }
  assert.ok(off / sum < 0.015, `the two differ by ${((off / sum) * 100).toFixed(2)}%`);
});

test("the packed font has the letters the site sets in it, as Sora draws and spaces them", () => {
  const whole = readFileSync(join(site, "art/sora/sora-500.ttf"));
  const [full, own] = [tables(whole), subset(whole)];
  // WOFF2: a list of the tables, and all of them in one brotli stream, in order of their tags.
  const file = readFileSync(join(site, "assets/sora.woff2"));
  assert.equal(file.toString("latin1", 0, 4), "wOF2");
  assert.equal(file.readUInt32BE(8), file.length);
  const size = file.readUInt32BE(20);
  const start = [0, 1, 2, 3].map((pad) => file.length - pad - size).find((at) => {
    try {
      return brotliDecompressSync(file.subarray(at, at + size)).length;
    } catch {
      return false;
    }
  });
  const body = brotliDecompressSync(file.subarray(start, start + size));
  assert.ok(body.equals(Buffer.concat(Object.keys(own).sort((a, b) => (a < b ? -1 : 1)).map((tag) => own[tag]))), "sora.woff2 is out of date: run node art/font.mjs");
  const [was, is] = [outlines(full), outlines(own)];
  for (let code = FIRST; code <= LAST; code++) {
    const glyph = glyphOf(own.cmap, code);
    assert.equal(glyph, glyphOf(full.cmap, code), String.fromCharCode(code));
    assert.ok(is[glyph].subarray(0, was[glyph].length).equals(was[glyph]), String.fromCharCode(code));
  }
  for (const spacing of ["GPOS", "hmtx", "hhea"]) assert.ok(own[spacing].equals(full[spacing]), spacing);
  // What is set in Sora: the name, the steps' numbers, and what the keys say.
  const said = [...readdirSync(join(site, "src"))].filter((name) => /^(deck|board|hero|sky)\.js$/.test(name)).map((name) => readFileSync(join(site, "src", name), "utf8")).join("");
  for (const [, letter] of said.matchAll(/what: "(.)"/g)) assert.ok(letter >= " " && letter <= "~", letter);
  assert.ok(existsSync(join(site, "public/OFL.txt")));
});
