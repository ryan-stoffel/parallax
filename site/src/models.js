// Reads the models that art/pack.mjs packed, and stands them in a scene.
import { BufferAttribute, BufferGeometry, Group, Mesh } from "three";
import { files } from "./files.js";
import { unpack } from "./unpack.js";

const read = new Map();

function shaped({ material, position, normal, index, uv, uv1 }) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(position, 3));
  geometry.setAttribute("normal", new BufferAttribute(normal, 3, true));
  if (uv) geometry.setAttribute("uv", new BufferAttribute(uv, 2));
  if (uv1) geometry.setAttribute("uv1", new BufferAttribute(uv1, 2));
  geometry.setIndex(new BufferAttribute(index, 1));
  return { material, geometry };
}

async function open(name, asked) {
  const reply = await (asked ?? fetch(files[`${name}.bin`]));
  if (!reply.ok) throw new Error(`${name}: ${reply.status}`);
  const nodes = unpack(await new Response(reply.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const parts = (node) => node.parts.map(shaped);
  // A file with one root is a machine: its lid, screen, and ports keep their names and places.
  const inner = new Set(nodes.flatMap((node) => node.children ?? []));
  const roots = nodes.filter((_, i) => !inner.has(i));
  if (roots.length > 1 || !roots[0].children) return Object.fromEntries(roots.map((node) => [node.name, parts(node)]));
  const grow = (node) => ({
    name: node.name,
    parts: parts(node),
    children: (node.children ?? []).map((i) => grow(nodes[i])),
    place: { position: node.translation, quaternion: node.rotation }, // none for a mesh, whose points have them
  });
  return { [roots[0].name]: grow(roots[0]) };
}

/** The parts of one file, by object name. Each file is read once. `asked` is its reply, when that is on its way already. */
export function load(name, asked) {
  if (!read.has(name)) {
    read.set(name, open(name, asked));
    read.get(name).catch(() => read.delete(name)); // the next to ask tries again
  }
  return read.get(name);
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
