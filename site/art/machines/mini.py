"""A small square desktop computer, 127 x 127 x 50 mm, after the 2024 Mac mini's public size and ports. No logo."""
import sys
from lib import *
fresh(); W, H, RAD, LOW = 127.0, 50.0, 29.0, 6.2
def soft(hw, r, n=22):
    """A rounded square whose corners ease into the sides, as Apple's do."""
    out, e = [], 2.35
    for q in range(4):
        for i in range(n + 1):
            a = math.pi / 2 * i / n; c, s = abs(math.cos(a)), math.sin(a); k = (c ** e + s ** e) ** (-1 / e); x, y = c * k, s * k
            x, y = hw - r + r * x, hw - r + r * y
            for _ in range(q): x, y = -y, x
            out.append((x, y))
    return out
b = Build("body")
prof = [*arc(2.6, 2.6, LOW + 2.6, -90, 0, 5), *arc(1.1, 1.1, H - 1.1, 0, 90, 5)]
b.loft([[(x, y, z) for x, y in soft(W / 2 - i, RAD - i)] for i, z in prof], "aluminium")
c, p = Build("cut"), Build("ports"); mid = 24.5
def pill(M, w, h, deep, r, tongue=None):
    c.box(w, h, deep + 5, r, "port", M @ T(0, 0, -deep), e=.01, n=6)
    if tongue: p.box(tongue[0], tongue[1], deep - 1.6, min(tongue) / 2.2, "contact", M @ T(0, 0, -deep + .1), e=.1, n=2)
front = lambda x, z=mid: T(x, -W / 2, z) @ FRONT
back = lambda x, z: T(x, W / 2, z) @ BACK
for x in (-33, -20): pill(front(x), 3.1, 9.0, 7, 1.55, (.8, 6.6))
pill(front(33.5), 4.1, 4.1, 9, 2.05); p.cyl(.75, .25, "led", front(21) @ T(0, 0, -.1), 14, e=.08)
RZ = 25
c.box(16.5, 10.5, 12, 3.6, "port", back(39, RZ) @ T(0, 0, -7), e=.01, n=6)          # mains: a figure-eight inlet's two pins
for q in (-3.6, 3.6): p.cyl(1.15, 5.4, "contact", back(39, RZ) @ T(q, 0, -6.9), 12, e=.4)
c.box(13.6, 11.4, 14, .7, "port", back(18, RZ) @ T(0, 0, -9), e=.01, n=2)
for k in range(8): p.box(.55, 5, .3, .1, "contact", back(18, RZ) @ T(-3.85 + 1.1 * k, 1.6, -8.95), e=.05, n=1)
pill(back(0, RZ), 5.0, 14.6, 8, .9, (1.1, 11.2))
for x in (-15.5, -27.5, -39.5): pill(back(x, RZ), 3.1, 9.0, 7, 1.55, (.8, 6.6))
body = b.done(cut=c); ports = p.done()
f = Build("foot")
f.cyl(49.5, 5.4, "black_plastic", T(0, 0, .9), 72, e=.9); f.cyl(46, .9, "rubber", T(0, 0, 0), 72)
for k in range(72):                                                                    # the air slots round the foot
    a = 360 * k / 72; f.flat(2.3, 2.6, .8, "vent", R("Z", a) @ T(0, -49.6, 3.5) @ FRONT, 2)
foot = f.done()
root = bpy.data.objects.new("mini", None); bpy.context.scene.collection.objects.link(root)
for o in (body, ports, foot): metres(o).parent = root
empty("port_front", (-33, -W / 2, mid), "front", root); empty("port_front_2", (-20, -W / 2, mid), "front", root)
empty("port_back", (-15.5, W / 2, RZ), "back", root); empty("port_ethernet", (18, W / 2, RZ), "back", root)
export("mini", {"title": "Small desktop computer, 127 mm square", "note": "Original model built from public dimensions."})
