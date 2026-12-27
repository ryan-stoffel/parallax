"""Mesh building in millimetres, Blender axes (z up, front is -y). Written out in metres."""
import gzip, json, math, shutil, struct, sys, tempfile, warnings
from pathlib import Path
warnings.filterwarnings("ignore")
import bpy, numpy as np
from mathutils import Matrix, Vector
OUT = Path(__file__).resolve().parents[2] / "public/models"
PAINT = {  # what the file starts from; the page gives each name its own
    "aluminium": ((.60, .61, .63), .30, 1), "trackpad": ((.56, .57, .59), .26, 1), "keys": ((.018, .018, .02), .55, 0), "well": ((.008, .008, .009), .6, 0),
    "legend": ((.75, .76, .78), .6, 0), "glass": ((.004, .004, .005), .06, 0), "screen": ((.02, .03, .06), .3, 0), "menubar": ((.0, .0, .0), .15, 0),
    "black_plastic": ((.014, .014, .016), .5, 0), "rubber": ((.02, .02, .022), .8, 0), "port": ((.006, .006, .007), .5, 0), "contact": ((.45, .43, .38), .35, 1),
    "speaker": ((.004, .004, .004), .9, 0), "led": ((.75, .85, 1), .4, 0), "led_accent": ((1, .32, .04), .4, 0), "chassis": ((.055, .058, .065), .42, 1),
    "bezel": ((.03, .10, .42), .34, .6), "steel": ((.42, .43, .45), .34, 1), "vent": ((.003, .003, .004), .9, 0), "accent": ((.95, .28, .03), .4, 0), "carrier": ((.03, .031, .035), .45, .3)}
GLOW = {"led": 2.0, "led_accent": 2.5}

def fresh(): bpy.ops.wm.read_factory_settings(use_empty=True)
def T(x=0, y=0, z=0): return Matrix.Translation((x, y, z))
def R(axis, deg): return Matrix.Rotation(math.radians(deg), 4, axis)
FRONT = R("X", 90)            # a part drawn flat (x right, y up, z out) now faces the front (-y)
BACK = R("Z", 180) @ FRONT    # ... the back
LEFT, RIGHT = R("Z", -90) @ FRONT, R("Z", 90) @ FRONT

def material(name):
    m = bpy.data.materials.get(name)
    if not m:
        (c, rough, metal), m = PAINT[name], bpy.data.materials.new(name)
        m.use_nodes = True; p = m.node_tree.nodes["Principled BSDF"]
        p.inputs["Base Color"].default_value = (*c, 1); p.inputs["Roughness"].default_value = rough; p.inputs["Metallic"].default_value = metal
        if name in GLOW: p.inputs["Emission Color"].default_value = (*c, 1); p.inputs["Emission Strength"].default_value = GLOW[name]
    return m

def ring(hw, hd, r, n=6):
    r = max(min(r, hw, hd), 1e-4); out = []
    for cx, cy, a0 in ((hw - r, hd - r, 0), (r - hw, hd - r, 90), (r - hw, r - hd, 180), (hw - r, r - hd, 270)):
        out += [(cx + r * math.cos(math.radians(a0 + 90 * i / n)), cy + r * math.sin(math.radians(a0 + 90 * i / n))) for i in range(n + 1)]
    return out

def arc(r, inset0, z0, a0, a1, n):
    """Profile points of an edge round: centre (inset0, z0)."""
    return [(inset0 - r * math.cos(math.radians(a0 + (a1 - a0) * k / n)), z0 + r * math.sin(math.radians(a0 + (a1 - a0) * k / n))) for k in range(n + 1)]

class Build:
    """Gathers parts into one object, so the page draws each material once."""
    def __init__(s, name): s.name, s.v, s.f, s.m = name, [], [], []
    def add(s, verts, faces, mat, M=Matrix()):
        k = len(s.v); s.v += [tuple(M @ Vector(p)) for p in verts]
        s.f += [tuple(i + k for i in f) for f in faces]; s.m += [mat] * len(faces) if isinstance(mat, str) else mat
    def loft(s, rings, mat, M=Matrix(), bottom=True, top=True, cap=None):
        n = len(rings[0]); f = [(a + i, a + (i + 1) % n, a + n + (i + 1) % n, a + n + i) for a in range(0, n * (len(rings) - 1), n) for i in range(n)]; m = [mat] * len(f)
        if bottom: f.append(tuple(reversed(range(n)))); m.append(mat)
        if top: f.append(tuple(range(n * (len(rings) - 1), n * len(rings)))); m.append(cap or mat)
        s.add([p for r in rings for p in r], f, m, M)
    def turned(s, w, d, r, profile, mat, M=Matrix(), n=6, **k):
        s.loft([[(x, y, z) for x, y in ring(w / 2 - i, d / 2 - i, r - i, n)] for i, z in profile], mat, M, **k)
    def box(s, w, d, h, r, mat, M=Matrix(), e=0.3, n=3, soft=1, both=False, bottom=True, **k):
        """A rounded box standing on z = 0 with its top edge softened (and its bottom, with both)."""
        p = (arc(e, e, e, -90, 0, soft) if both else [(0, 0)]) + arc(e, e, h - e, 0, 90, soft)
        s.turned(w, d, r, p, mat, M, n, bottom=bottom, **k)
    def flat(s, w, h, r, mat, M=Matrix(), n=3): s.add([(x, y, 0) for x, y in ring(w / 2, h / 2, r, n)], [tuple(range(4 * (n + 1)))], mat, M)
    def disc(s, r, mat, M=Matrix(), n=12, a=0): s.add([(r * math.cos(math.tau * k / n + a), r * math.sin(math.tau * k / n + a), 0) for k in range(n)], [tuple(range(n))], mat, M)
    def cyl(s, r, h, mat, M=Matrix(), n=16, e=0.0, **k):
        P = [(0, 0), (0, h)] if not e else [(0, 0), *arc(e, e, h - e, 0, 90, 2)]
        s.loft([[((r - i) * math.cos(math.tau * k2 / n), (r - i) * math.sin(math.tau * k2 / n), z) for k2 in range(n)] for i, z in P], mat, M, **k)
    def frame(s, w, h, r, iw, ih, ir, depth, mat, M=Matrix(), n=4, floor=None, sink=0, inside=None):
        """A plate with a hole: face at z = depth, the hole's walls going down to z = sink, and a floor there."""
        a, b = ring(w / 2, h / 2, r, n), ring(iw / 2, ih / 2, ir, n); c = len(a)
        v = [(*p, 0) for p in a] + [(*p, depth) for p in a] + [(*p, depth) for p in b] + [(*p, sink) for p in b]
        f = [(q * c + i, q * c + (i + 1) % c, q * c + c + (i + 1) % c, q * c + c + i) for q in range(3) for i in range(c)]; m = [mat] * (2 * c) + [inside or mat] * c
        if floor: f.append(tuple(range(3 * c, 4 * c))); m.append(floor)
        s.add(v, f, m, M)
    def done(s, cut=None, angle=35, weigh=True):
        d = bpy.data.meshes.new(s.name); d.from_pydata(s.v, [], s.f); names = list(dict.fromkeys(s.m))
        for n in names: d.materials.append(material(n))
        d.polygons.foreach_set("material_index", [names.index(m) for m in s.m]); d.validate()
        o = bpy.data.objects.new(s.name, d); bpy.context.scene.collection.objects.link(o)
        bpy.ops.object.select_all(action="DESELECT"); o.select_set(True); bpy.context.view_layer.objects.active = o
        if cut:
            c = cut.done(weigh=False); q = o.modifiers.new("cut", "BOOLEAN"); q.operation, q.object, q.solver, q.material_mode = "DIFFERENCE", c, "EXACT", "TRANSFER"; q.use_self = True
            bpy.ops.object.select_all(action="DESELECT"); o.select_set(True); bpy.context.view_layer.objects.active = o
            bpy.ops.object.modifier_apply(modifier="cut"); bpy.data.objects.remove(c)
        if weigh:
            import bmesh
            b = bmesh.new(); b.from_mesh(o.data); bmesh.ops.remove_doubles(b, verts=b.verts, dist=1e-4) if cut else None; b.to_mesh(o.data); b.free()
            bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle))
            q = o.modifiers.new("w", "WEIGHTED_NORMAL"); q.keep_sharp, q.weight = True, 100
            for m in list(o.modifiers): bpy.ops.object.modifier_apply(modifier=m.name)
        return o

def text(b, words, size, mat, at, z, align="CENTER", res=1, font=[None]):
    """Lettering as flat outlines, in Blender's own copy of Inter (OFL)."""
    if not font[0] or font[0] not in bpy.data.fonts.values():
        p = next(Path(sys.prefix).rglob("Inter.woff2")); font[0] = bpy.data.fonts.load(str(p))
    c = bpy.data.curves.new("t", "FONT"); c.body, c.size, c.font, c.resolution_u, c.align_x, c.align_y = words, size, font[0], res, align, "CENTER"
    o = bpy.data.objects.new("t", c); bpy.context.scene.collection.objects.link(o); bpy.context.view_layer.update()
    d = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    b.add([v.co[:] for v in d.vertices], [tuple(p.vertices) for p in d.polygons], mat, T(*at, z)); bpy.data.objects.remove(o)

def empty(name, at, side, parent=None):
    """An anchor whose +z, as three.js sees it, points out of the port."""
    o = bpy.data.objects.new(name, None); bpy.context.scene.collection.objects.link(o)
    o.location = [v / 1000 for v in at]; o.rotation_euler = (0, 0, math.radians({"front": 0, "back": 180, "left": -90, "right": 90}[side])); o.parent = parent; return o

def metres(o):
    o.data.transform(Matrix.Scale(.001, 4)); return o

def export(name, extras):
    objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    for o in objs:
        if o.name not in ("screen",):
            while o.data.uv_layers: o.data.uv_layers.remove(o.data.uv_layers[0])
        for q in list(o.data.attributes):
            if q.name.startswith(("sharp",)) is False and not q.is_required and not q.is_internal and q.name not in ("material_index", "UVMap", "custom_normal"): o.data.attributes.remove(q)
    p = Path(tempfile.mkdtemp()) / f"{name}.glb"
    bpy.ops.export_scene.gltf(filepath=str(p), export_format="GLB", export_yup=True, export_apply=False, export_animations=False, export_cameras=False, export_lights=False, export_vertex_color="NONE", export_texcoords=True)
    quantize(p, extras)
    (OUT / f"{name}.glb.gz").write_bytes(gzip.compress(p.read_bytes(), 9, mtime=0)); shutil.rmtree(p.parent)

def quantize(p, extras):
    """16-bit positions, 8-bit normals (KHR_mesh_quantization, which three.js's GLTFLoader reads with no decoder)."""
    raw = p.read_bytes(); n = struct.unpack("<I", raw[12:16])[0]; doc, blob = json.loads(raw[20:20 + n]), raw[28 + n:]
    views, acc, out = [], [], bytearray()
    def read(i):
        a = doc["accessors"][i]; v = doc["bufferViews"][a["bufferView"]]; w = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]
        return np.frombuffer(blob, {5126: "<f4", 5125: "<u4", 5123: "<u2", 5121: "u1"}[a["componentType"]], a["count"] * w, v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, w)
    def put(d, code, kind, target, stride=0, **k):
        while len(out) % 4: out.append(0)
        views.append({"buffer": 0, "byteOffset": len(out), "byteLength": d.nbytes, "target": target, **({"byteStride": stride} if stride else {})}); out.extend(d.tobytes())
        acc.append({"bufferView": len(views) - 1, "componentType": code, "count": len(d), "type": kind, **k}); return len(acc) - 1
    pad = lambda d: np.hstack([d, np.zeros((len(d), 4 - d.shape[1]), d.dtype)])
    tris, extra = 0, []
    for node in list(doc["nodes"]):
        if "mesh" not in node: continue
        parts = doc["meshes"][node["mesh"]]["primitives"]; P = [read(q["attributes"]["POSITION"]) for q in parts]
        lo, hi = np.min([x.min(0) for x in P], 0), np.max([x.max(0) for x in P], 0); mid, reach = (lo + hi) / 2, float((hi - lo).max() / 2)
        for q, x in zip(parts, P):
            i = np.round((x - mid) / reach * 32767).astype("<i2"); A = {"POSITION": put(pad(i), 5122, "VEC3", 34962, 8, normalized=True, min=i.min(0).tolist(), max=i.max(0).tolist())}
            nn = read(q["attributes"]["NORMAL"]); A["NORMAL"] = put(pad(np.round(nn * 127).astype("i1")), 5120, "VEC3", 34962, 4, normalized=True)
            if "TEXCOORD_0" in q["attributes"]: A["TEXCOORD_0"] = put(read(q["attributes"]["TEXCOORD_0"]).astype("<f4"), 5126, "VEC2", 34962)
            ix = read(q["indices"]); tris += len(ix) // 3; s = len(x) < 65535
            q["indices"] = put(ix.astype("<u2" if s else "<u4"), 5123 if s else 5125, "SCALAR", 34963); q["attributes"] = A
        # the unpacking scale goes on an unnamed child, so the named node keeps a clean transform the page can turn
        extra.append((node, {"mesh": node.pop("mesh"), "name": node["name"] + "_mesh", "scale": [reach] * 3, "translation": [float(v) for v in mid]}))
    for node, child in extra: doc["nodes"].append(child); node.setdefault("children", []).append(len(doc["nodes"]) - 1)
    while len(out) % 4: out.append(0)
    doc.update(bufferViews=views, accessors=acc, buffers=[{"byteLength": len(out)}], extensionsRequired=["KHR_mesh_quantization"]); doc["extensionsUsed"] = sorted({*doc.get("extensionsUsed", []), "KHR_mesh_quantization"})
    doc["asset"] = {"version": "2.0", "extras": extras}
    t = json.dumps(doc, separators=(",", ":")).encode(); t += b" " * (-len(t) % 4)
    p.write_bytes(struct.pack("<III", 0x46546C67, 2, 28 + len(t) + len(out)) + struct.pack("<II", len(t), 0x4E4F534A) + t + struct.pack("<II", len(out), 0x4E4942) + bytes(out))
    print(f"{p.name}: {tris} triangles, {p.stat().st_size // 1024} KB, {len(gzip.compress(p.read_bytes(), 9)) // 1024} KB gzipped"); print("nodes", [d.get("name") for d in doc["nodes"] if not d.get("name", "").endswith("_mesh")]); print("materials", [m["name"] for m in doc["materials"]])
