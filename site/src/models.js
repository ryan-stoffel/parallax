// Reads the models: .glb files with quantized attributes and no textures, gzipped.
import { BufferAttribute, BufferGeometry, Group, Mesh } from "three";

const KINDS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDTHS = { SCALAR: 1, VEC2: 2, VEC3: 3 };
const files = new Map();

async function read(name) {
  const reply = await fetch(`/models/${name}.glb.gz`);
  if (!reply.ok) throw new Error(`${name}: ${reply.status}`);
  const buffer = await new Response(reply.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  const size = new DataView(buffer).getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, size)));
  const start = 28 + size;

  const attribute = (index) => {
    const { bufferView, componentType, count, type, normalized } = doc.accessors[index];
    const view = doc.bufferViews[bufferView];
    const Kind = KINDS[componentType];
    const width = WIDTHS[type];
    const stride = (view.byteStride ?? width * Kind.BYTES_PER_ELEMENT) / Kind.BYTES_PER_ELEMENT;
    const from = new Kind(buffer, start + view.byteOffset, count * stride);
    const to = new Kind(count * width);
    for (let i = 0; i < count; i++) for (let k = 0; k < width; k++) to[i * width + k] = from[i * stride + k];
    return new BufferAttribute(to, width, normalized);
  };

  const parts = ({ mesh, scale = [1, 1, 1], translation = [0, 0, 0] }) =>
    doc.meshes[mesh].primitives.map((part) => {
      const geometry = new BufferGeometry();
      // Positions become plain model units, which the shaders in materials.js count in.
      const packed = attribute(part.attributes.POSITION).array;
      const spots = Float32Array.from(packed, (n, i) => (n / 32767) * scale[i % 3] + translation[i % 3]);
      geometry.setAttribute("position", new BufferAttribute(spots, 3));
      geometry.setAttribute("normal", attribute(part.attributes.NORMAL));
      if ("TEXCOORD_0" in part.attributes) geometry.setAttribute("uv", attribute(part.attributes.TEXCOORD_0));
      if ("TEXCOORD_1" in part.attributes) geometry.setAttribute("uv1", attribute(part.attributes.TEXCOORD_1));
      geometry.setIndex(attribute(part.indices));
      return { material: doc.materials[part.material].name, geometry };
    });

  // A file with one root is a machine: its lid, screen, and ports keep their names and places.
  const inner = new Set(doc.nodes.flatMap((node) => node.children ?? []));
  const roots = doc.nodes.filter((_, i) => !inner.has(i));
  if (roots.length > 1 || !roots[0].children) return Object.fromEntries(roots.map((node) => [node.name, parts(node)]));
  const grow = (node) => ({
    name: node.name,
    parts: "mesh" in node ? parts(node) : [],
    children: (node.children ?? []).map((i) => grow(doc.nodes[i])),
    // A mesh's own scale and place are already in its points.
    place: "mesh" in node ? {} : { position: node.translation, quaternion: node.rotation },
  });
  return { [roots[0].name]: grow(roots[0]) };
}

/** The parts of one file, by object name. Each file is read once. */
export function load(name) {
  if (!files.has(name)) files.set(name, read(name));
  return files.get(name);
}

/** A model as an object, each of its materials looked up by name in `materials`. */
export function make(model, materials) {
  const group = new Group();
  for (const { material, geometry } of model.parts ?? model) {
    if (!materials[material]) throw new Error(`no material for ${material}`);
    group.add(new Mesh(geometry, materials[material]));
  }
  if (!model.parts) return group;
  group.name = model.name;
  for (const [what, value] of Object.entries(model.place)) if (value) group[what].fromArray(value);
  for (const child of model.children) group.add(make(child, materials));
  return group;
}
