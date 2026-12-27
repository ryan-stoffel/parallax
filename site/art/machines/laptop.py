"""A 14-inch laptop, 312.6 x 221.2 x 15.5 mm closed. Measurements: Apple's published size, and the MIT-licensed
react-3d-mockups (c) 2026 Ye Joo Park for the ports, keyboard well, speakers, notch and trackpad."""
import math, sys
from lib import *
fresh()
W, D, FOOT, DECK, LID, RAD = 312.6, 221.2, 0.9, 11.6, 3.9, 9.0
YB, OPEN = D / 2, 110
# ---- the base
b = Build("base")
b.turned(W, D, RAD, [*arc(4.2, 4.2, FOOT + 4.2, -90, 0, 6), *arc(.55, .55, DECK - .55, 0, 90, 3)], "aluminium", n=12)
c = Build("cut")
KW, KD, KY = 278.7, 114.9, 38.9
c.box(KW, KD, 5, 3.2, "well", T(0, KY, DECK - 1.7), e=.01, n=5)
TW, TD, TY = 129.7, 81.6, -61.7
c.box(TW + .5, TD + .5, 5, 3.6, "port", T(0, TY, DECK - .45), e=.01, n=6)
# the hinge's channel, and a full-width step the lid's edge turns into
c.box(288, 20, 20, 1.2, "black_plastic", T(0, YB + 10 - 8.4, DECK - 7.2), e=.01, n=3)
c.box(W + 20, 20, 20, .1, "aluminium", T(0, YB + 10 - 2.2, DECK - 1.7), e=.01, n=1)
# the finger scoop
r, rings = 4.3, []
for k in range(-14, 15):
    x = math.sin(k / 14 * math.pi / 2); s = math.sqrt(max(1 - abs(x) ** 7, 1e-5))
    rings.append([(x * 27.2, -D / 2 - r + 2.5 + r * s * math.cos(a), DECK + .15 + r * s * math.sin(a)) for a in [math.tau * i / 28 for i in range(28)]])
c.loft(rings, "aluminium")
PZ = 7.35
ports = {"left": [("magsafe", 82.7, 17.6, 3.3), ("usbc", 64.1, 8.9, 2.9), ("usbc", 49.3, 8.9, 2.9), ("jack", 36.5, 4.0, 4.0)], "right": [("hdmi", 82.7, 14.6, 4.9), ("usbc", 64.1, 8.9, 2.9), ("sd", 39.7, 26.7, 2.7)]}
inner = Build("ports")
for side, sx, M in (("left", -1, LEFT), ("right", 1, RIGHT)):
    for kind, y, w, h in ports[side]:
        at = T(sx * W / 2, y, PZ) @ M
        deep = {"magsafe": 1.1, "jack": 9, "hdmi": 8, "sd": 9}.get(kind, 7)
        c.box(w, h, deep + 4, {"hdmi": .9, "magsafe": 1.4}.get(kind, h / 2), "port", at @ T(0, 0, -deep), e=.01, n=6)
        if kind == "usbc": inner.box(6.6, .75, 5.2, .3, "contact", at @ T(0, 0, -6.6), e=.1, n=2)
        if kind == "hdmi": inner.box(11.4, 1.1, 6, .2, "contact", at @ T(0, .3, -7.4), e=.1, n=1)
        if kind == "magsafe":
            for k in range(-2, 3): inner.disc(.62, "contact", at @ T(k * 2.5, 0, -1.0), 10)
        if kind == "sd": inner.box(23, .5, .4, .1, "contact", at @ T(0, 0, -6), e=.05, n=1)
base = b.done(cut=c)
# ---- keyboard
k = Build("keyboard"); G = Build("legends")
U, V, GAP = 19.0, 18.55, 2.35; x0, y0 = -14.5 * U / 2, KY + 3 * V; TOP = DECK - .12
rows = [
    [("esc", 1.5)] + [(f"F{i}", 1) for i in range(1, 13)] + [("@", 1)],
    [(q, 1) for q in ("~\n`", "!\n1", "@\n2", "#\n3", "$\n4", "%\n5", "^\n6", "&\n7", "*\n8", "(\n9", ")\n0", "_\n-", "+\n=")] + [("delete>", 1.5)],
    [("<tab", 1.5)] + [(q, 1) for q in "QWERTYUIOP"] + [("{\n[", 1), ("}\n]", 1), ("|\n\\", 1)],
    [("<caps lock", 1.75)] + [(q, 1) for q in "ASDFGHJKL"] + [(":\n;", 1), ("\"\n'", 1), ("return>", 1.75)],
    [("<shift", 2.25)] + [(q, 1) for q in "ZXCVBNM"] + [("<\n,", 1), (">\n.", 1), ("?\n/", 1), ("shift>", 2.25)],
    [("<fn", 1), ("<control", 1), ("<option", 1), ("<command", 1.25), ("", 5), ("command>", 1.25), ("option>", 1), (None, 3)]]
def key(x, y, w, h):
    # softly dished top: rim, then a slightly lower middle
    k.turned(w, h, 1.9, [(0, DECK - 1.6), (0, TOP - .35), (.12, TOP - .1), (.42, TOP)], "keys", T(x, y, 0), n=4, bottom=False)
def words(s, x, y, w, h):
    z = TOP + .05
    if s.startswith("<") and len(s) > 2 and "\n" not in s: text(G, s[1:], 2.9, "legend", (x - w / 2 + 1.7, y - h / 2 + 3.1), z, "LEFT")
    elif s.endswith(">") and len(s) > 2 and "\n" not in s: text(G, s[:-1], 2.9, "legend", (x + w / 2 - 1.7, y - h / 2 + 3.1), z, "RIGHT")
    elif "\n" in s:
        a, d = s.split("\n"); text(G, a, 4.6, "legend", (x, y + 3.1), z); text(G, d, 4.6, "legend", (x, y - 3.1), z)
    elif s == "esc": text(G, s, 2.9, "legend", (x - w / 2 + 1.7, y - h / 2 + 3.1), z, "LEFT")
    elif s[0] == "F" and len(s) > 1: text(G, s, 2.9, "legend", (x, y - h / 2 + 3.1), z)
    else: text(G, s, 6.0, "legend", (x, y), z)
for r_, row in enumerate(rows):
    x, y = x0, y0 - V * (r_ + .5)
    for s, u in row:
        w, h, cx = u * U - GAP, V - 1.75, x + u * U / 2
        if s is None:
            hh = (h - 1.0) / 2
            for q, (dx, dy) in {"l": (-1, -1), "d": (0, -1), "u": (0, 1), "r": (1, -1)}.items():
                px, py = cx + dx * U, y + dy * (hh + 1.0) / 2; key(px, py, U - GAP, hh)
                t = {"l": 180, "d": 270, "u": 90, "r": 0}[q]; G.add([(1.0, 0, 0), (-.7, 1.0, 0), (-.7, -1.0, 0)], [(0, 1, 2)], "legend", T(px, py, TOP + .05) @ R("Z", t))
        else:
            key(cx, y, w, h)
            if s == "@": k.cyl(5.9, .16, "glass", T(cx, y, TOP - .1), 28, e=.05)
            elif s: words(s, cx, y, w, h)
        x += u * U
keyboard, legends = k.done(), G.done(weigh=False)
# ---- the rest of the base's parts
p = Build("trackpad"); p.box(TW, TD, .43, 3.4, "trackpad", T(0, TY, DECK - .45), e=.12, n=6, bottom=False); trackpad = p.done()
p = Build("details")
sx0, nx, ny, px, py = 147.95, 10, 82, 1.32, 1.29
for side in (-1, 1):
    for i in range(nx):
        for j in range(ny): p.disc(.43, "speaker", T(side * sx0 + (i - (nx - 1) / 2) * px, KY + (j - (ny - 1) / 2) * py, DECK + .02), 6)
for x in (-128.4, 128.4):
    for y in (-83, 83): p.cyl(9.55, FOOT + .3, "rubber", T(x, y, FOOT + .3) @ R("X", 180), 28, e=.35)
HY, HZ, HR = YB - 5.0, DECK - 2.75, 3.15
p.cyl(HR, 286, "black_plastic", T(-143, HY, HZ) @ R("Y", 90), 24)
details = p.done()
ports_o = inner.done()
# ---- the lid, drawn shut; its origin is the hinge's axis
AY, AZ = YB - 1.0, DECK + .25
L = T(0, -AY, -AZ)
l = Build("lid"); z0 = DECK + .12
l.turned(W, D, RAD, [*arc(.3, .3, z0 + .3, -90, 0, 2), *arc(1.0, 1.0, z0 + LID - 1.0, 0, 90, 5)], "aluminium", L, n=12)
down = R("X", 180)
l.turned(W - 2.4, D - 2.4, RAD - 1.2, [(0, -.05), (0, .06), (.1, .12)], "glass", L @ T(0, 0, z0) @ down, n=12, bottom=False)
SW, SH, FULL = 302.5, 302.5 * 10 / 16, 196.45
top = -YB + 5.25                       # the panel's top edge, on the side away from the hinge
# the strip beside the notch, above the 16:10 picture
strip, nw, nr = FULL - SH, 36.8, 1.3; nh = strip - .95
m = Build("menubar"); zf = z0 - .16
def half(s):
    o, i = SW / 2, nw / 2; R0 = 3.8
    pts = [(o, 0)] + [(o, strip - R0)] + [(o - R0 + R0 * math.cos(math.radians(a)), strip - R0 + R0 * math.sin(math.radians(a))) for a in range(15, 91, 15)]
    pts += [(i + .8, strip)] + [(i + .8 - .8 * math.sin(math.radians(a)), strip - .8 + .8 * math.cos(math.radians(a))) for a in (30, 60, 90)]
    pts += [(i, strip - nh + nr)] + [(i - nr + nr * math.cos(math.radians(a)), strip - nh + nr - nr * math.sin(math.radians(a))) for a in (30, 60, 90)] + [(0, strip - nh), (0, 0)]
    pts = [(s * x, y) for x, y in pts]; return pts if s > 0 else pts[::-1]
for s in (1, -1):
    q = half(s); m.add([(x, -(y), 0) for x, y in q], [tuple(reversed(range(len(q))))], "menubar", L @ T(0, top + strip, zf))
l.disc(1.5, "port", L @ T(0, top + 3.3, z0 - .14) @ down, 20); l.disc(.8, "glass", L @ T(0, top + 3.3, z0 - .16) @ down, 16)
sc = Build("screen"); ya, yb = top + strip, top + FULL
sc.add([(-SW / 2, yb, zf), (SW / 2, yb, zf), (SW / 2, ya, zf), (-SW / 2, ya, zf)], [(3, 2, 1, 0)], "screen", L)
lid, bar, screen = l.done(), m.done(), sc.done(weigh=False)
uv = screen.data.uv_layers.new(name="UVMap")
lo_y, hi_y = ya - AY, yb - AY
for q in screen.data.loops:
    x, y, _ = screen.data.vertices[q.vertex_index].co; uv.data[q.index].uv = ((x + SW / 2) / SW, (hi_y - y) / (hi_y - lo_y))
root = bpy.data.objects.new("laptop", None); bpy.context.scene.collection.objects.link(root)
for o in (base, keyboard, legends, trackpad, details, ports_o): metres(o); o.parent = root
for o in (lid, bar, screen): metres(o)
lid.parent = root; lid.location = (0, AY / 1000, AZ / 1000); lid.rotation_euler = (math.radians(-OPEN), 0, 0)
bar.parent = screen.parent = lid
empty("port_usbc", (-W / 2, 49.3, PZ), "left", root); empty("port_usbc_2", (-W / 2, 64.1, PZ), "left", root); empty("port_usbc_right", (W / 2, 64.1, PZ), "right", root)
export("laptop", {"title": "14-inch laptop", "note": "Built from public measurements; dimensions partly from react-3d-mockups (MIT, (c) 2026 Ye Joo Park)."})
