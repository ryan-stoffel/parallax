// Packs Sora for the site: `node art/font.mjs` writes assets/sora.woff2 from art/sora/sora-500.ttf.
// The site sets only the name Parallax, a few digits, and the letters on the keys in it, so the outlines
// of everything past ASCII are left out. The glyphs keep their numbers, so the kerning between the ones
// that stay is the font's own.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const FROM = join(here, "sora/sora-500.ttf");
export const [FIRST, LAST] = [0x20, 0x7e];

/** The tables of a TrueType font, by tag. */
export function tables(font) {
  const all = {};
  for (let i = 0, at = 12; i < font.readUInt16BE(4); i++, at += 16) {
    const start = font.readUInt32BE(at + 8);
    all[font.toString("latin1", at, at + 4)] = font.subarray(start, start + font.readUInt32BE(at + 12));
  }
  return all;
}

/** Which glyph the font has for a character. */
export function glyphOf(cmap, code) {
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const at = cmap.readUInt32BE(8 + i * 8);
    if (cmap.readUInt16BE(at) !== 4) continue;
    const twice = cmap.readUInt16BE(at + 6);
    for (let s = 0; s < twice; s += 2) {
      if (cmap.readUInt16BE(at + 14 + s) < code) continue;
      const [first, delta, offset] = [2, 2 + twice, 2 + twice * 2].map((past) => cmap.readUInt16BE(at + 14 + twice + past + s));
      if (first > code) return 0;
      if (!offset) return (code + delta) & 0xffff;
      const glyph = cmap.readUInt16BE(at + 16 + twice * 3 + s + offset + (code - first) * 2);
      return glyph && (glyph + delta) & 0xffff;
    }
  }
  return 0;
}

/** The outline of each glyph, as the bytes the font has for it. */
export function outlines({ head, loca, glyf, maxp }) {
  const long = head.readInt16BE(50);
  const at = (i) => (long ? loca.readUInt32BE(i * 4) : loca.readUInt16BE(i * 2) * 2);
  return Array.from({ length: maxp.readUInt16BE(4) }, (_, i) => glyf.subarray(at(i), at(i + 1)));
}

/** The glyphs that `glyph` is put together from. */
function* partsOf(glyph) {
  if (!glyph.length || glyph.readInt16BE(0) >= 0) return;
  for (let at = 10, flags = 0x20; flags & 0x20; ) {
    flags = glyph.readUInt16BE(at);
    yield glyph.readUInt16BE(at + 2);
    at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
  }
}

const words = (...all) => Buffer.from(all.flatMap((word) => [(word >> 8) & 255, word & 255]));

/** The font with ASCII alone, as tables. */
export function subset(font) {
  const { GSUB, post, ...rest } = tables(font); // features the page doesn't use, and the glyphs' names
  const glyphs = outlines(rest);
  const codes = Array.from({ length: LAST - FIRST + 1 }, (_, i) => FIRST + i);
  const ids = codes.map((code) => glyphOf(rest.cmap, code));
  const kept = new Set([0, ...ids]);
  for (const id of kept) for (const part of partsOf(glyphs[id])) kept.add(part);

  const held = glyphs.map((glyph, i) => (kept.has(i) ? Buffer.concat([glyph, Buffer.alloc(-glyph.length & 3)]) : Buffer.alloc(0)));
  let end = 0;
  const loca = words(0, ...held.map((glyph) => (end += glyph.length) / 2));
  // Two stretches, the second being the one that every such table ends with.
  const table = words(4, 32 + codes.length * 2, 0, 4, 4, 1, 0, LAST, 0xffff, 0, FIRST, 0xffff, 0, 1, 4, 0, ...ids);
  const cmap = Buffer.concat([words(0, 1, 3, 1, 0, 12), table]);
  const plain = Buffer.from(post.subarray(0, 32));
  plain.writeUInt32BE(0x30000);
  const head = Buffer.from(rest.head);
  head.writeInt16BE(0, 50);
  const os2 = Buffer.from(rest["OS/2"]);
  os2.writeUInt16BE(FIRST, 64), os2.writeUInt16BE(LAST, 66);
  return { ...rest, head, loca, cmap, post: plain, "OS/2": os2, glyf: Buffer.concat(held) };
}

// The tags WOFF2 has numbers for, as far as this font needs them.
const KNOWN = ["cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS"];

function base128(value) {
  const bytes = [value & 127];
  while ((value >>>= 7)) bytes.unshift((value & 127) | 128);
  return Buffer.from(bytes);
}

/** WOFF2, with its tables as they are rather than reordered, which brotli makes up for in a font this small. */
export function woff2(all) {
  const names = Object.keys(all).sort((a, b) => (a < b ? -1 : 1));
  const list = names.map((tag) => {
    const known = KNOWN.indexOf(tag);
    const as = tag === "glyf" || tag === "loca" ? 3 << 6 : 0;
    return Buffer.concat([Buffer.from([as | (known < 0 ? 63 : known)]), known < 0 ? Buffer.from(tag, "latin1") : Buffer.alloc(0), base128(all[tag].length)]);
  });
  const body = Buffer.concat(names.map((tag) => all[tag]));
  const packed = brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_FONT, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } });
  const head = Buffer.alloc(48);
  const directory = Buffer.concat(list);
  const length = head.length + directory.length + packed.length;
  const pad = Buffer.alloc(-length & 3);
  head.write("wOF2", "latin1");
  head.writeUInt32BE(0x10000, 4);
  head.writeUInt32BE(length + pad.length, 8);
  head.writeUInt16BE(names.length, 12);
  head.writeUInt32BE(names.reduce((sum, tag) => sum + ((all[tag].length + 3) & ~3), 12 + names.length * 16), 16);
  head.writeUInt32BE(packed.length, 20);
  return Buffer.concat([head, directory, packed, pad]);
}

export const pack = () => woff2(subset(readFileSync(FROM)));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = pack();
  writeFileSync(join(here, "../assets/sora.woff2"), file);
  console.log(`sora.woff2: ${(file.length / 1024).toFixed(1)} KB`);
}
