// Opens a model that art/pack.mjs packed: plain numbers, so the CSP needs to allow no WebAssembly. Nothing of
// three.js or the page is here, so a test can run it.
//
// A file is a line of JSON, then streams of bytes that gzip does well with. Triangles come so that each shares
// an edge with one a moment before it, and a point is told by how far it is from where that triangle's
// neighbor says it would be.
export const EDGES = 32; // how many edges back a triangle's neighbor may be
export const ALONE = 255; // a triangle that shares none

/** Reads the streams in turn. Each is `long` numbers of 16 bits, its low bytes first and then its high ones. */
class Words {
  constructor(bytes, start, long) {
    Object.assign(this, { bytes, at: start, long });
  }
  /** The next one, from -32768 to 32767, nearest to 0 written smallest. */
  next() {
    const n = this.bytes[this.at] | (this.bytes[this.at + this.long] << 8);
    this.at++;
    return (n >>> 1) ^ -(n & 1);
  }
}

/** The nodes of a file as they are in it, each with its parts: a material's name, and typed arrays for a geometry. */
export function unpack(buffer) {
  const bytes = new Uint8Array(buffer);
  const end = bytes.indexOf(10);
  const { nodes, lengths } = JSON.parse(new TextDecoder().decode(bytes.subarray(0, end)));
  let start = end + 1;
  const stream = (long, wide = 2) => {
    const words = new Words(bytes, start, long);
    start += long * wide;
    return words;
  };
  const [triangles, points] = lengths;
  const codes = stream(triangles, 1);
  const others = stream(lengths[2]);
  const spots = [0, 1, 2].map(() => stream(points));
  const turns = [0, 1, 2].map(() => stream(points, 1));

  const open = ({ material, points, triangles, print, grain }, { step, from }) => {
    const index = points > 65535 ? new Uint32Array(triangles * 3) : new Uint16Array(triangles * 3);
    const whole = new Int32Array(points * 3);
    const normal = new Int8Array(points * 3);
    const edges = new Int32Array(EDGES * 3); // two points, and the one across from them
    let [last, known] = [0, 0];
    /** A new point, near where the edge from `a` to `b` and `c` across from it would have it. */
    const add = (a, b, c) => {
      const to = known * 3;
      for (let k = 0; k < 3; k++) {
        const near = a < 0 ? (known ? whole[to - 3 + k] : 0) : whole[a * 3 + k] + whole[b * 3 + k] - whole[c * 3 + k];
        whole[to + k] = near + spots[k].next();
        const turn = a < 0 ? (known ? normal[to - 3 + k] : 0) : normal[a * 3 + k];
        normal[to + k] = turn + turns[k].bytes[turns[k].at++];
      }
      return known++;
    };
    const other = (a, b, c) => {
      const back = others.next();
      return back ? known - back : add(a, b, c);
    };
    const keep = (a, b, c) => {
      edges.set([a, b, c], last * 3);
      last = (last + 1) % EDGES;
    };
    for (let i = 0; i < index.length; i += 3) {
      const code = codes.bytes[codes.at++];
      let a, b, c;
      if (code === ALONE) (a = other(-1)), (b = other(-1)), (c = other(-1)), keep(b, a, c);
      else {
        const at = ((last - 1 - (code >> 1) + EDGES * 2) % EDGES) * 3;
        [a, b] = [edges[at], edges[at + 1]];
        c = code & 1 ? other(a, b, edges[at + 2]) : add(a, b, edges[at + 2]);
      }
      keep(c, b, a), keep(a, c, b);
      index[i] = a, index[i + 1] = b, index[i + 2] = c;
    }
    const position = Float32Array.from(whole, (n, i) => from[i % 3] + n * step);
    const more = {};
    if (print) {
      // A picture lies flat on its part, so where a point is says where it is in the picture.
      more.uv = new Float32Array(points * 2);
      for (let i = 0; i < points; i++) for (let k = 0; k < 2; k++) more.uv[i * 2 + k] = Math.min(print[k * 4] * position[i * 3] + print[k * 4 + 1] * position[i * 3 + 1] + print[k * 4 + 2] * position[i * 3 + 2] + print[k * 4 + 3], 1);
    }
    if (grain) {
      // And a grain is laid on from the side that a face looks to.
      more.uv1 = new Float32Array(points * 2);
      const sides = stream(points, 1);
      for (let i = 0; i < points; i++) {
        const side = bytes[sides.at + i];
        more.uv1[i * 2] = position[i * 3 + (side === 1 ? 1 : 0)];
        more.uv1[i * 2 + 1] = 1 - position[i * 3 + (side ? 2 : 1)];
      }
    }
    return { material, position, normal, index, ...more };
  };
  // The nodes are opened in the order they were packed in.
  return nodes.map(({ parts = [], ...node }) => ({ ...node, parts: parts.map((part) => open(part, node)) }));
}
