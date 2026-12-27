"""Builds the home page's models and writes them where the page loads them, in public/models.
README.md, "The home page's models", says how to run it.

    python models.py [file ...]      keys devices cards glass chip counter light
"""
import gzip
import json
import math
import struct
import sys
from pathlib import Path

import bpy  # first: it provides bmesh and mathutils
import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).parent))
import marks
from shapes import boxed, fillet, fresh, group, link, logo_polys, loft, paint, raised, ring, slab, solid, tube, turned

OUT = marks.ROOT / "site/public/models"
OUT.mkdir(exist_ok=True)

LOGOS = {"opencode": "OpenCodeLogo", "claude": "ClaudeLogo", "codex": "OpenAILogo", "cursor": "CursorLogo", "grok": "GrokLogo", "ollama": "OllamaLogo"}


def write(name, objects):
    """One .glb with plain attributes: no compression, so the page needs no decoder."""
    bpy.ops.object.select_all(action="DESELECT")
    for ob in objects:
        ob.select_set(True)
        boxed(ob.data)
    path = OUT / f"{name}.glb"
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", use_selection=True, export_yup=False, export_apply=False, export_materials="EXPORT", export_animations=False, export_cameras=False, export_lights=False, export_vertex_color="NONE")
    pack(path)
    faces = sum(len(p.vertices) - 2 for ob in objects for p in ob.data.polygons)
    print(f"{name}.glb.gz: {(OUT / f'{name}.glb.gz').stat().st_size // 1024} KB, {faces} triangles", flush=True)


PLANAR = {"cap", "tray", "floor", "laptop-screen", "phone-screen", "card", "pcb", "die", "enamel", "leaf"}  # these carry a picture
BOXED = {"cap", "rail", "card"}  # and these a grain, on a second set of coordinates


def pack(path):
    """Halves a .glb with KHR_mesh_quantization, which three.js reads with no decoder, and gzips it,
    which the browser undoes: 16-bit
    positions and coordinates, 8-bit normals, and only the coordinates a material uses."""
    raw = path.read_bytes()
    size = struct.unpack("<I", raw[12:16])[0]
    doc, blob = json.loads(raw[20 : 20 + size]), raw[28 + size :]
    views, access, out = [], [], bytearray()

    def read(i):
        a = doc["accessors"][i]
        v = doc["bufferViews"][a["bufferView"]]
        kind = {5126: "<f4", 5125: "<u4", 5123: "<u2", 5121: "u1"}[a["componentType"]]
        wide = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]
        at = v.get("byteOffset", 0) + a.get("byteOffset", 0)
        return np.frombuffer(blob, kind, a["count"] * wide, at).reshape(a["count"], wide)

    def add(data, code, kind, target, normalized=True, stride=0, **more):
        while len(out) % 4:
            out.append(0)
        views.append({"buffer": 0, "byteOffset": len(out), "byteLength": data.nbytes, "target": target, **({"byteStride": stride} if stride else {})})
        out.extend(data.tobytes())
        access.append({"bufferView": len(views) - 1, "componentType": code, "count": len(data), "type": kind, **({"normalized": True} if normalized else {}), **more})
        return len(access) - 1

    def padded(data, to):
        return np.hstack([data, np.zeros((len(data), to - data.shape[1]), data.dtype)])

    for node in doc["nodes"]:
        parts = doc["meshes"][node["mesh"]]["primitives"]
        spots = [read(p["attributes"]["POSITION"]) for p in parts]
        low, high = np.min([x.min(0) for x in spots], 0), np.max([x.max(0) for x in spots], 0)
        middle, reach = (low + high) / 2, float((high - low).max() / 2)
        for part, spot in zip(parts, spots):
            has, name = part["attributes"], doc["materials"][part["material"]]["name"]
            q = np.round((spot - middle) / reach * 32767).astype("<i2")
            new = {"POSITION": add(padded(q, 4), 5122, "VEC3", 34962, stride=8, min=q.min(0).tolist(), max=q.max(0).tolist())}
            new["NORMAL"] = add(padded(np.round(read(has["NORMAL"]) * 127).astype("i1"), 4), 5120, "VEC3", 34962, stride=4)
            if name in PLANAR:
                new["TEXCOORD_0"] = add(np.round(np.clip(read(has["TEXCOORD_0"]), -1, 1) * 32767).astype("<i2"), 5122, "VEC2", 34962, stride=4)
            if name in BOXED:
                new["TEXCOORD_1"] = add(read(has["TEXCOORD_1"]), 5126, "VEC2", 34962, False, stride=8)
            index = read(part["indices"])
            small = len(spot) < 65536
            part["indices"] = add(index.astype("<u2" if small else "<u4"), 5123 if small else 5125, "SCALAR", 34963, False)
            part["attributes"] = new
        node["scale"] = [reach] * 3
        node["translation"] = [float(a + b) for a, b in zip(middle, node.get("translation", (0, 0, 0)))]
    while len(out) % 4:
        out.append(0)
    doc.update(bufferViews=views, accessors=access, buffers=[{"byteLength": len(out)}], extensionsUsed=["KHR_mesh_quantization"], extensionsRequired=["KHR_mesh_quantization"])
    for m in doc["materials"]:
        for key in [k for k in m if k != "name"]:
            del m[key]
    doc["asset"] = {"version": "2.0"}
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    whole = (struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(out)) + struct.pack("<II", len(text), 0x4E4F534A) + text + struct.pack("<II", len(out), 0x004E4942) + bytes(out))
    path.with_name(f"{path.name}.gz").write_bytes(gzip.compress(whole, 9, mtime=0))
    path.unlink()


# ---- keys -----------------------------------------------------------------------------------


def keycap(name, w=1.0, h=0.62, top=0.80, dish=0.045, slant=0.16, steps=9, sides=9):
    """A sculpted cap: walls that lean in, a soft lip, and a top hollowed like a cylinder."""
    lean, back = (1 - top) / 2, 0.035
    hw, hd = w / 2 - lean, 0.5 - lean
    sides = round(sides * max(1, w))
    rings = []
    for z, i in ((0, 0.016), (0.004, 0.006), (0.016, 0)):
        rings.append([(x, y, z) for x, y in ring(w / 2 - i, 0.5 - i, 0.085, steps, sides)])
    for i in range(1, 9):
        t = i / 8
        inset = lean * (0.82 * t + 0.18 * t * t)
        rings.append([(x, y + back * t, h * 0.90 * t + 0.016 * (1 - t)) for x, y in ring(w / 2 - inset, 0.5 - inset, 0.085 + 0.045 * t, steps, sides)])
    lip = 0.055
    for i in range(1, 8):
        a = math.radians(90 * i / 7)
        inset = lip * (1 - math.cos(a))
        rings.append([(x, y + back, h * 0.90 + h * 0.10 * math.sin(a)) for x, y in ring(hw - inset, hd - inset, 0.13 - inset * 0.6, steps, sides)])
    edge = rings[-1]
    for k in (0.94, 0.86, 0.76, 0.64, 0.5, 0.34, 0.17, 0.02):
        rings.append([(x * k, back + (y - back) * k, h) for x, y, _ in edge])

    def shape(p):
        x, y, z = p
        t = max(0.0, min(1.0, z / h))
        bowl = dish * max(0.0, 1 - (x / hw) ** 2) * max(0.0, (t - 0.6) / 0.4) ** 1.5
        return x, y, z - bowl + slant * y * t

    return loft(name, [[shape(p) for p in r] for r in rings], "cap", lambda x, y, z: (0.5 + x / w, 0.5 + (y - back) / 1.0))


def rail(name, w):
    """The bar the keys stand on: one dark extrusion with a step, a groove, and a tray."""
    body = turned(
        "body", w, 1.44, 0.12,
        fillet([(0.12, -0.44), (0.03, -0.44), (0.0, -0.36), (0, -0.075), (0.035, -0.02), (0.035, 0.03), (0.09, 0.03), (0.09, -0.045), (0.125, -0.045)], 0.022, 4),
        "rail", lambda x, y, z: (x, y + z), top=False,
    )
    tray = turned("tray", w - 0.24, 1.20, 0.05, [(0, -0.046), (0.0, -0.045), (0.02, -0.045)], "tray", lambda x, y, z: (0.5 + x / (w - 0.24), 0.5 + y / 1.20), bottom=False)
    return group(name, [body, tray])


def lengthwise(parts):
    """Parts turned about z, laid along y instead."""
    for p in parts:
        p.rotation_euler.x -= math.radians(90)
        x, y, z = p.location
        p.location = (x, z, -y)
    return parts


SEAT = 1.12  # from a plug's origin to its shoulder, which comes to rest inside the dock


def plug():
    """The cable's end, pointing up the y axis, a unit wide. Its neck narrows to the cable in five ribs."""
    shell = turned("shell", 1.0, 0.56, 0.20, fillet([(0.12, 0), (0, 0), (0, SEAT), (0.10, SEAT)], 0.075, 4), "rubber", steps=8)
    tip = turned("tip", 0.66, 0.24, 0.12, fillet([(0.03, 1.10), (0, 1.10), (0, 1.60), (0.03, 1.60)], 0.02, 2), "steel", steps=8)
    ribs = [(0.085, -0.95)]
    for k in range(5):
        z, inset = -0.93 + k * 0.18, 0.062 - k * 0.019
        ribs += [(inset + 0.004, z), (inset, z + 0.12), (inset + 0.026, z + 0.135), (inset + 0.024, z + 0.165)]
    neck = turned("neck", 0.46, 0.46, 0.23, fillet(ribs + [(-0.03, 0.02)], 0.012, 3), "rubber", steps=6)
    lamp = slab("lamp", 0.11, 0.11, 0.012, 0.055, "lamp", edge=0.004)
    lamp.rotation_euler, lamp.location = (math.radians(90), 0, 0), (0, -0.274, 0.72)
    side = slab("side", 0.11, 0.11, 0.012, 0.055, "lamp", edge=0.004)  # seen when the plug lies flat
    side.rotation_euler, side.location = (math.radians(90), 0, math.radians(90)), (0.494, 0, 0.72)
    return group("plug", lengthwise([shell, tip, neck, lamp, side]))


def dock():
    """What a plug goes into: a collar that opens up the y axis, with a ring of light in its rim."""
    w, d, h = 1.20, 0.76, 0.34
    collar = turned("collar", w, d, 0.27, fillet([(0.0, -0.3), (0, h), (0.085, h), (0.085, 0.02)], 0.028, 5), "dock", steps=10, bottom=False, top=False)
    well = turned("well", w - 0.17, d - 0.17, 0.185, [(0, 0.019), (0, 0.02), (0.01, 0.02)], "void", steps=10, bottom=False)
    glow = tube("glow", [(x, y, h - 0.012) for x, y in ring(w / 2 - 0.088, d / 2 - 0.088, 0.182, 8)], 0.014, "lamp", 6, True)
    band = tube("band", [(x, y, 0.13) for x, y in ring(w / 2, d / 2, 0.27, 8)], 0.012, "void", 6, True)
    return group("dock", lengthwise([collar, well, glow, band]))


def keys():
    fresh()
    write("keys", [
        keycap("cap"),
        keycap("return", w=1.95),
        rail("rail", 5.72),
        rail("board", 15.2),
        group("stem", [slab("stem", 0.98, 0.98, 0.05, 0.07, "tray", edge=0.012), slab("glow", 0.93, 0.93, 0.07, 0.07, "glow", at=(0, 0, 0.05), edge=0.012)]),
        plug(),
        dock(),
    ])


# ---- phone ------------------------------------------------------------------------------------


def stand(parts, turn=90):
    """Parts made lying down, stood up to face the reader (-y)."""
    for p in parts:
        p.rotation_euler = (math.radians(turn), 0, 0)
    return parts


def flat(name, w, h, mat, at, r=0.0):
    """A screen: a rounded sheet with its picture's coordinates, facing up."""
    ob = loft(name, [[(x, y, 0) for x, y in ring(w / 2, h / 2, r, 8)]], mat, lambda x, y, z: (0.5 + x / w, 0.5 + y / h), bottom=False)
    ob.location = at
    return ob


def phone():
    """A phone lying on its back, its glass up, one unit wide."""
    fresh()
    w, h, t, r = 1.0, 2.099, 0.108, 0.165  # its screen is 1206 by 2622
    frame = turned("frame", w, h, r, fillet([(0.035, 0), (0.0, 0.0), (0, t), (0.016, t)], 0.026, 5), "titanium", steps=16)
    glass = turned("glass", w - 0.030, h - 0.030, r - 0.015, fillet([(0, t - 0.004), (0, t + 0.004), (0.02, t + 0.004)], 0.004, 2), "bezel", steps=16)
    screen = flat("screen", w - 0.064, h - 0.064, "phone-screen", (0, 0, t + 0.0052), r - 0.032)
    parts = [frame, glass, screen]
    for side, y, long in ((-1, 0.62, 0.07), (-1, 0.44, 0.13), (-1, 0.27, 0.13), (1, 0.40, 0.22)):
        parts.append(slab("button", 0.018, long, 0.040, 0.008, "titanium", at=(side * (w / 2 + 0.002), y, t / 2 - 0.02), edge=0.006, steps=3, soft=2))
    for y in (-0.72, 0.80):
        for side in (-1, 1):
            parts.append(slab("seam", 0.004, 0.014, t - 0.03, 0.001, "void", at=(side * (w / 2 - 0.0012), y, 0.015), edge=0.0005, steps=1, soft=1))
    write("phone", [group("phone", parts)])


# ---- provider cards ----------------------------------------------------------------------------


def cards():
    """One blank, and each provider's mark standing up from it. The page engraves the waves."""
    fresh()
    w, h = 1.0, 2.07
    out = [group("card", [turned("card", w, h, 0.072, fillet([(0.02, 0), (0, 0), (0, 0.030), (0.012, 0.030)], 0.0065, 4), "card", lambda x, y, z: (0.5 + x / w, 0.5 + y / h), steps=12)])]
    for name, component in LOGOS.items():
        if name == "opencode":
            parts = [raised("a", logo_polys(component, {1}), 1, 0.05, 0.012, "logo"), raised("b", logo_polys(component, {0}), 1, 0.012, 0.006, "logo-dim")]
        else:
            parts = [raised("a", logo_polys(component), 1, 0.05, 0.010, "logo")]
        out.append(group(f"logo-{name}", parts))
    write("cards", out)


# ---- glass ------------------------------------------------------------------------------------


def disc(name, which, mat, thick=0.03):
    """The mark's first or second circle without their overlap, or the overlap."""
    n, r, c = 160, 7 / 19, 2.5 / 19  # the mark spans 19 of its 24 units
    first = [(-c + r * math.cos(k / n * math.tau), c + r * math.sin(k / n * math.tau)) for k in range(n)]
    second = [(-x, -y) for x, y in first]
    inside = lambda p, q: math.dist(p, q) < r - 1e-6
    lens = [p for p in first if inside(p, (c, -c))] + [p for p in second if inside(p, (-c, c))]
    lens.sort(key=lambda p: math.atan2(p[1], p[0]))
    if which == "both":
        poly = lens
    else:
        circle, other = (first, (c, -c)) if which == "first" else (second, (-c, c))
        # Start just after the bite, go around the outside, and come back along the other circle.
        out = [not inside(p, other) for p in circle]
        start = next(k for k in range(n) if out[k] and not out[k - 1])
        around = []
        k = start
        while out[k % n]:
            around.append(circle[k % n])
            k += 1
        bite = [p for p in (second if which == "first" else first) if inside(p, (-c, c) if which == "first" else (c, -c))]
        bite.sort(key=lambda p: math.dist(p, around[-1]))
        poly = around + bite
    return raised(name, [poly], 1.0, thick, 0.004, mat)


def glass():
    """The mark sealed in a block, on a plinth. The block faces -y."""
    fresh()
    block = turned("block", 2.5, 2.5, 0.40, fillet([(0.16, 0), (0, 0), (0, 0.72), (0.16, 0.72)], 0.10, 8), "glass", steps=20)
    block.rotation_euler, block.location = (math.radians(90), 0, 0), (0, 0.36, 1.62)
    marks_ = [disc("first", "first", "mark-first"), disc("second", "second", "mark-second"), disc("both", "both", "mark-both")]
    for m in marks_:
        m.scale = (1.52,) * 3
        m.rotation_euler, m.location = (math.radians(90), 0, 0), (0, 0, 1.66)
    plinth = [
        turned("plinth", 3.10, 1.34, 0.16, fillet([(0.05, 0), (0, 0.02), (0, 0.24), (0.05, 0.27), (0.12, 0.27)], 0.02, 4), "plinth"),
        slab("strip", 2.30, 0.50, 0.012, 0.05, "glow", at=(0, 0, 0.265), edge=0.004),
        turned("rim", 3.112, 1.352, 0.166, [(0.004, 0.120), (0, 0.124), (0, 0.140), (0.004, 0.144)], "glow"),
    ]
    write("glass", [group("block", [block]), group("mark", marks_), group("plinth", plinth)])


# ---- chip -------------------------------------------------------------------------------------


def chip():
    """The host daemon as a chip: a lid, a board, and a tray, which the page lifts apart."""
    fresh()
    face = lambda x, y, z: (0.5 + x / 3.2, 0.5 + y / 3.2)
    lid = [
        turned("lid", 3.2, 3.2, 0.62, fillet([(0.10, 0), (0, 0), (0, 0.40), (0.30, 0.40)], 0.11, 8), "enamel", face, steps=20),
        turned("skirt", 3.12, 3.12, 0.58, fillet([(0.06, -0.09), (0, -0.09), (0, 0.01)], 0.02, 3), "steel", steps=20, top=False),
    ]
    for which, mat in (("first", "mark-first"), ("second", "mark-second"), ("both", "mark-both")):
        d = disc(which, which, mat, 0.012)
        d.scale, d.location = (1.86, 1.86, 1.0), (0, 0, 0.402)
        lid.append(d)
    board = [turned("pcb", 3.0, 3.0, 0.42, fillet([(0.01, 0), (0, 0), (0, 0.075), (0.01, 0.075)], 0.008, 2), "pcb", lambda x, y, z: (0.5 + x / 3.0, 0.5 + y / 3.0), steps=14)]
    for sx in (-1, 1):
        for sy in (-1, 1):
            board.append(tube("ring", [(sx * 1.27 + 0.085 * math.cos(a), sy * 1.27 + 0.085 * math.sin(a), 0.080) for a in (0, math.pi / 2, math.pi, 1.5 * math.pi)], 0.024, "gold", 8, True))
    for k in range(26):
        at = -1.0 + k * 0.08
        for pos, size in (((at, -1.42), (0.044, 0.13)), ((at, 1.42), (0.044, 0.13)), ((-1.42, at), (0.13, 0.044)), ((1.42, at), (0.13, 0.044))):
            board.append(slab("pad", *size, 0.008, 0.01, "gold", at=(*pos, 0.072), edge=0.003, steps=2, soft=1))
    board += [
        slab("socket", 1.38, 1.38, 0.10, 0.12, "steel", at=(0, 0, 0.07), edge=0.028),
        slab("die", 1.16, 1.16, 0.13, 0.09, "die", at=(0, 0, 0.15), edge=0.03, uv=lambda x, y, z: (0.5 + x / 1.16, 0.5 + y / 1.16)),
    ]
    for x, y, w, d, h in ((-1.0, 0.55, 0.34, 0.62, 0.13), (-1.02, -0.35, 0.30, 0.42, 0.10), (1.0, -0.55, 0.34, 0.62, 0.13), (1.02, 0.42, 0.30, 0.36, 0.10), (-0.45, -1.02, 0.52, 0.30, 0.13), (0.28, -1.02, 0.52, 0.30, 0.13), (0.45, 1.02, 0.62, 0.28, 0.10), (-0.40, 1.02, 0.30, 0.28, 0.13)):
        board.append(slab("part", w, d, h, 0.03, "part", at=(x, y, 0.072), edge=0.014, steps=4, soft=3))
        long, wide = (w, d) if w > d else (d, w)
        for k in range(round(long / 0.07)):
            off = (k + 0.5) * 0.07 - long / 2
            for side in (-1, 1):
                at, size = ((x + off, y + side * (wide / 2 + 0.012)), (0.03, 0.04)) if w > d else ((x + side * (wide / 2 + 0.012), y + off), (0.04, 0.03))
                board.append(slab("leg", *size, 0.022, 0.004, "steel", at=(*at, 0.072), edge=0.004, steps=1, soft=1))
    for k in range(7):
        for x in (-0.80 + 0.06 * (k % 2), 0.80):
            board.append(slab("cap", 0.045, 0.062, 0.046, 0.008, "gold" if k % 3 else "part", at=(x, k * 0.10 - 0.3, 0.072), edge=0.008, steps=2, soft=2))
    tray = [
        turned("tray", 3.2, 3.2, 0.62, fillet([(0.09, 0), (0, 0), (0, 0.33), (0.10, 0.36), (0.10, 0.39), (0.20, 0.39), (0.20, 0.33), (0.26, 0.33)], 0.03, 5), "steel", steps=20, top=False),
        turned("floor", 2.72, 2.72, 0.40, [(0, 0.329), (0, 0.33), (0.01, 0.33)], "well", steps=14, bottom=False),
    ]
    for sx in (-1, 1):
        for sy in (-1, 1):
            tray += [slab("post", 0.22, 0.22, 0.17, 0.11, "steel", at=(sx * 1.24, sy * 1.24, 0.33), edge=0.022, steps=8), slab("bore", 0.10, 0.10, 0.004, 0.05, "void", at=(sx * 1.24, sy * 1.24, 0.498), edge=0.001, steps=6)]
    tray += stand([slab("slit", 0.028, 0.14, 0.004, 0.013, "void", at=(-0.75 + k * 0.062, -1.599, 0.19), edge=0.001, steps=2, soft=1) for k in range(15)])
    tray += stand([slab("lamp", 0.22, 0.036, 0.006, 0.016, "lamp", at=(0.62, -1.599, 0.19), edge=0.002, steps=3, soft=1)])
    write("chip", [group("chip-lid", lid), group("chip-board", board), group("chip-tray", tray)])


# ---- counter ----------------------------------------------------------------------------------


def counter():
    """A split-flap digit's upper leaf, hinged at the origin, and the case around four of them."""
    fresh()
    w, h, gap = 1.0, 0.70, 0.012
    leaf = turned("leaf", w, h, 0.10, fillet([(0.008, 0), (0, 0), (0, 0.05), (0.008, 0.05)], 0.010, 3), "leaf", lambda x, y, z: (0.5 + x / w, 0.5 + 0.5 * (y + h / 2 + gap) / (h + gap)), steps=8)
    for v in leaf.data.vertices:  # square where the two leaves meet
        if v.co.y < 0:
            i = max(0.0, -v.co.y - (h / 2 - 0.10))
            v.co.x = math.copysign(min(w / 2, abs(v.co.x) + 0.10 - math.sqrt(max(0.0, 0.01 - i * i))), v.co.x)
        v.co.y += h / 2 + gap
    pin = slab("pin", 0.05, 0.16, 0.11, 0.02, "steel", edge=0.012, steps=4)
    wide, tall = 5.12, 1.98
    case = [
        turned("case", wide, tall, 0.44, fillet([(0.06, -0.10), (0, -0.10), (0, 0.26), (0.10, 0.26), (0.10, 0.02), (0.13, 0.02)], 0.036, 5), "steel", steps=16, top=False),
        turned("back", wide - 0.25, tall - 0.25, 0.32, [(0, 0.019), (0, 0.02), (0.01, 0.02)], "void", steps=12, bottom=False),
    ]
    write("counter", [group("leaf", [leaf]), group("pin", [pin]), group("case", case)])


# ---- light ------------------------------------------------------------------------------------


def cycles(samples):
    s = bpy.context.scene
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.get_devices()
    for d in prefs.devices:
        d.use = d.type != "CPU"
    s.render.engine, s.cycles.device, s.cycles.samples = "CYCLES", "GPU", samples
    s.cycles.use_denoising = True
    s.view_settings.view_transform = "Raw"
    return s


def softbox(at, size, power, color, fade=0.35):
    """A panel that faces the middle of the room, brighter in its center, as a real softbox is."""
    data = bpy.data.meshes.new("softbox")
    w, h = size[0] / 2, size[1] / 2
    data.from_pydata([(-w, -h, 0), (w, -h, 0), (w, h, 0), (-w, h, 0)], [], [(0, 1, 2, 3)])
    uv = data.uv_layers.new()
    for loop, p in zip(uv.data, ((0, 0), (1, 0), (1, 1), (0, 1))):
        loop.uv = p
    m = bpy.data.materials.new("softbox")
    m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    n.clear()
    where, split, out, glow = (n.new(k) for k in ("ShaderNodeUVMap", "ShaderNodeSeparateXYZ", "ShaderNodeOutputMaterial", "ShaderNodeEmission"))
    l.new(where.outputs[0], split.inputs[0])
    sides = []
    for axis in (0, 1):  # up from the edge over `fade` of the width, and down again
        near, far, ramp = (n.new("ShaderNodeMath") for _ in range(3))
        near.operation, far.operation = "SUBTRACT", "MINIMUM"
        near.inputs[0].default_value = 1
        l.new(split.outputs[axis], near.inputs[1])
        l.new(split.outputs[axis], far.inputs[0])
        l.new(near.outputs[0], far.inputs[1])
        ramp.operation, ramp.use_clamp = "DIVIDE", True
        ramp.inputs[1].default_value = fade
        l.new(far.outputs[0], ramp.inputs[0])
        sides.append(ramp)
    both, level = n.new("ShaderNodeMath"), n.new("ShaderNodeMath")
    both.operation = level.operation = "MULTIPLY"
    l.new(sides[0].outputs[0], both.inputs[0])
    l.new(sides[1].outputs[0], both.inputs[1])
    l.new(both.outputs[0], level.inputs[0])
    level.inputs[1].default_value = power
    glow.inputs[0].default_value = (*color, 1)
    l.new(level.outputs[0], glow.inputs[1])
    l.new(glow.outputs[0], out.inputs[0])
    data.materials.append(m)
    ob = bpy.data.objects.new("softbox", data)
    ob.location = at
    ob.rotation_euler = (-Vector(at)).to_track_quat("Z", "Y").to_euler()
    return link(ob)


def studio():
    """The room every model stands in: a big softbox above, strips behind for the rims, a low strip in
    front for the metal, and cobalt at the sides. Everything else is dark."""
    white, cool, cobalt = (1, 0.98, 0.96), (0.74, 0.83, 1.0), (0.05, 0.16, 1.0)
    softbox((-3.0, -4.0, 6.5), (6.0, 3.0), 8, white)
    softbox((0, 6.0, 5.0), (10, 1.1), 16, cool)
    softbox((0, 8.0, 1.3), (11, 1.4), 4.0, cool)
    softbox((-7.0, 1.5, 2.2), (1.2, 5.0), 9.0, cool)
    softbox((7.0, 1.5, 2.2), (1.2, 5.0), 9.0, cool)
    softbox((0, -6.0, -4.4), (9, 0.55), 5.0, cool)
    softbox((0, -6.6, -2.6), (10, 0.35), 2.2, cool)
    softbox((5.0, -5.5, 3.4), (1.0, 3.4), 3.5, cool)
    softbox((-6.0, 5.0, -1.5), (3, 3), 2.5, cobalt)
    softbox((6.0, 5.0, -1.5), (3, 3), 2.5, cobalt)
    softbox((0, 0, -6.5), (9, 6), 0.5, cobalt, 0.5)


def light():
    fresh()
    s = cycles(64)
    s.cycles.use_denoising = False
    world = bpy.data.worlds.new("room")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.016, 0.020, 0.036, 1)
    s.world = world
    studio()
    cam = bpy.data.cameras.new("room")
    cam.type, cam.panorama_type = "PANO", "EQUIRECTANGULAR"
    ob = link(bpy.data.objects.new("room", cam))
    ob.rotation_euler = (math.radians(90), 0, math.radians(-90))  # so three.js needs no turn
    s.camera = ob
    s.render.resolution_x, s.render.resolution_y = 512, 256
    s.render.image_settings.file_format = "HDR"
    s.render.filepath = str(OUT / "studio.hdr")
    bpy.ops.render.render(write_still=True)
    print(f"studio.hdr: {(OUT / 'studio.hdr').stat().st_size // 1024} KB", flush=True)


FILES = {f.__name__: f for f in (keys, phone, cards, glass, chip, counter, light)}

if __name__ == "__main__":
    for name in sys.argv[1:] or FILES:
        FILES[name]()
