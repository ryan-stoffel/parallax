"""Shapes the models are built from: lofted solids with real fillets, tubes, and extruded marks.
Blender's axes, z up."""
import math

import bpy  # first: it provides bmesh
import bmesh

import marks


def fresh():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def paint(name, color=(0.5, 0.5, 0.5), rough=0.5, metal=0.0):
    """A named material. The page gives each name its real one; this is what the fallback starts from."""
    m = bpy.data.materials.get(name)
    if not m:
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        p = m.node_tree.nodes["Principled BSDF"]
        p.inputs["Base Color"].default_value = (*color, 1)
        p.inputs["Roughness"].default_value = rough
        p.inputs["Metallic"].default_value = metal
    return m


def link(ob, parent=None):
    bpy.context.scene.collection.objects.link(ob)
    if parent:
        ob.parent = parent
    return ob


def ring(hw, hd, r, steps=10, sides=0):
    """A rounded rectangle's outline, counterclockwise, with `sides` extra points on each side."""
    r = max(min(r, hw, hd), 1e-4)
    out = []
    for cx, cy, a0 in ((hw - r, hd - r, 0), (r - hw, hd - r, 90), (r - hw, r - hd, 180), (hw - r, r - hd, 270)):
        out += [(cx + r * math.cos(math.radians(a0 + 90 * i / steps)), cy + r * math.sin(math.radians(a0 + 90 * i / steps))) for i in range(steps + 1)]
    if not sides:
        return out
    n, full = steps + 1, []
    for c in range(4):
        full += out[c * n : (c + 1) * n]
        a, b = full[-1], out[(c + 1) * n % len(out)]
        full += [(a[0] + (b[0] - a[0]) * k / (sides + 1), a[1] + (b[1] - a[1]) * k / (sides + 1)) for k in range(1, sides + 1)]
    return full


def mesh_object(name, verts, faces, mat, uv=None):
    data = bpy.data.meshes.new(name)
    data.from_pydata(verts, [], faces)
    data.materials.append(paint(mat) if isinstance(mat, str) else mat)
    for f in data.polygons:
        f.use_smooth = True
    layer = data.uv_layers.new(name="UVMap")
    for loop in data.loops:
        x, y, z = data.vertices[loop.vertex_index].co
        layer.data[loop.index].uv = uv(x, y, z) if uv else (x, y - z)
    data.validate()
    return link(bpy.data.objects.new(name, data))


def loft(name, rings, mat, uv=None, bottom=True, top=True):
    """A solid through `rings`, each a list of (x, y, z)."""
    n = len(rings[0])
    verts = [p for r in rings for p in r]
    faces = []
    for k in range(len(rings) - 1):
        a, b = k * n, (k + 1) * n
        faces += [(a + i, a + (i + 1) % n, b + (i + 1) % n, b + i) for i in range(n)]
    if bottom:
        faces.append(tuple(reversed(range(n))))
    if top:
        faces.append(tuple(range(len(verts) - n, len(verts))))
    return mesh_object(name, verts, faces, mat, uv)


def fillet(points, radius, steps=4):
    """A polyline of (inset, z) with its corners rounded."""
    out = [points[0]]
    for a, b, c in zip(points, points[1:], points[2:]):
        ab, bc = math.dist(a, b), math.dist(b, c)
        r = min(radius, ab * 0.49, bc * 0.49)
        p = [b[i] + (a[i] - b[i]) * r / ab for i in (0, 1)]
        q = [b[i] + (c[i] - b[i]) * r / bc for i in (0, 1)]
        for k in range(steps + 1):
            t = k / steps
            out.append(tuple((1 - t) ** 2 * p[i] + 2 * t * (1 - t) * b[i] + t * t * q[i] for i in (0, 1)))
    return out + [points[-1]]


def turned(name, w, d, r, profile, mat, uv=None, steps=10, bottom=True, top=True):
    """A rounded rectangle carried along a profile of (inset, z), from the bottom up."""
    return loft(name, [[(x, y, z) for x, y in ring(w / 2 - i, d / 2 - i, r - i, steps)] for i, z in profile], mat, uv, bottom, top)


def slab(name, w, d, h, r, mat, at=(0, 0, 0), edge=0.03, steps=8, soft=4, uv=None):
    """A rounded box standing on z = 0, its top and bottom edges filleted."""
    profile = fillet([(edge * 1.5, 0), (0, 0), (0, h), (edge * 1.5, h)], edge, soft)
    ob = turned(name, w, d, r, profile, mat, uv, steps)
    ob.location = at
    return ob


def tube(name, points, r, mat, sides=12, cyclic=False):
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution, curve.resolution_u = "3D", r, sides // 4, 10
    line = curve.splines.new("BEZIER")
    line.bezier_points.add(len(points) - 1)
    line.use_cyclic_u = cyclic
    for b, p in zip(line.bezier_points, points):
        b.co = p
        b.handle_left_type = b.handle_right_type = "AUTO"
    curve.materials.append(paint(mat))
    return solid(link(bpy.data.objects.new(name, curve)))


def raised(name, polys, size, depth, bevel, mat, at=(0, 0, 0)):
    """Outlines, already centered in a unit square with y up, stood up from the surface with a bevel."""
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions, curve.fill_mode = "2D", "BOTH"
    curve.extrude, curve.bevel_depth, curve.bevel_resolution = depth / 2, bevel, 2
    for poly in polys:
        kept = []
        for p in poly:
            if not kept or math.dist(p, kept[-1]) > 0.004:
                kept.append(p)
        if math.dist(kept[0], kept[-1]) <= 0.004:
            kept.pop()
        if len(kept) < 3:
            continue
        s = curve.splines.new("POLY")
        s.points.add(len(kept) - 1)
        s.use_cyclic_u = True
        for q, p in zip(s.points, kept):
            q.co = (p[0] * size, p[1] * size, 0, 1)
    curve.materials.append(paint(mat))
    ob = solid(link(bpy.data.objects.new(name, curve)))
    ob.location = at
    return ob


def logo_polys(component, only=None):
    """A logo's outlines from the app's own SVG paths, centered in a unit square, y up."""
    from fontTools.pens.recordingPen import RecordingPen
    from fontTools.svgLib.path import parse_path

    (x, y, w, h), paths = marks.logo(component)
    unit, out = 1 / max(w, h), []
    for i, d in enumerate(paths):
        if only is not None and i not in only:
            continue
        pen = RecordingPen()
        parse_path(d, pen)
        out += [[((p[0] - x - w / 2) * unit, (y + h / 2 - p[1]) * unit) for p in poly] for poly in marks.flatten(pen.value)]
    return out


def solid(ob):
    """A curve object as a mesh."""
    bpy.context.view_layer.update()
    data = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    name = ob.name
    bpy.data.objects.remove(ob)
    mesh = bmesh.new()
    mesh.from_mesh(data)
    bmesh.ops.remove_doubles(mesh, verts=mesh.verts, dist=1e-5)
    mesh.to_mesh(data)
    mesh.free()
    while data.uv_layers:
        data.uv_layers.remove(data.uv_layers[0])
    layer = data.uv_layers.new(name="UVMap")
    for loop in data.loops:
        x, y, z = data.vertices[loop.vertex_index].co
        layer.data[loop.index].uv = (x, y - z)
    for f in data.polygons:
        f.use_smooth = True
    return link(bpy.data.objects.new(name, data))


def group(name, parts, at=(0, 0, 0)):
    """`parts` as one object, so the page draws each of its materials once. Flat faces stay flat."""
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    first = bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(parts) > 1:
        bpy.ops.object.join()
    first.name = first.data.name = name
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(38))
    weigh = first.modifiers.new("weigh", "WEIGHTED_NORMAL")
    weigh.keep_sharp, weigh.weight = True, 100
    for m in list(first.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)
    first.location = at
    return first


def boxed(data):
    """A second set of coordinates, laid on from the side each face looks to, for a grain."""
    layer = data.uv_layers.new(name="Grain")
    for face in data.polygons:
        n = [abs(c) for c in face.normal]
        u, v = (0, 1) if n[2] > 0.6 else (1, 2) if n[0] > n[1] else (0, 2)
        for i in face.loop_indices:
            at = data.vertices[data.loops[i].vertex_index].co
            layer.data[i].uv = at[u], at[v]
