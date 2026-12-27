"""A small stack of rack servers: 1U storage node, 2U with 24 small bays, 1U with a vented bezel. No maker's marks.
19-inch faces (482.6 mm over the ears, 1U = 44.45 mm), 700 mm deep."""
import sys
from lib import *
fresh()
U, FACE, BODY, DEEP = 44.45, 482.6, 434.0, 700.0
F = -DEEP / 2                                   # the front face's plane
root = bpy.data.objects.new("server", None); bpy.context.scene.collection.objects.link(root)

def hexes(b, w, h, pitch, r, mat, M, z=0):
    """A field of dark hexagons in a w by h patch."""
    dy = pitch * .866; rows, cols = int(h / dy), int(w / pitch)
    for j in range(rows):
        n = cols - (j % 2)
        for i in range(n): b.disc(r, mat, M @ T((i - (n - 1) / 2) * pitch, (j - (rows - 1) / 2) * dy, z), 6, math.pi / 6)

def grille(b, w, h, cell, wall, deep, mat, M):
    """A real honeycomb: every cell has walls, so it catches light as the view turns."""
    dx, dy = cell * math.sqrt(3), cell * 1.5; rows = int((h - cell * .5) / dy); cols = int((w - dx / 2) / dx)
    for j in range(rows):
        for i in range(cols):
            cx = (i - (cols - 1) / 2) * dx + (dx / 4 if j % 2 else -dx / 4); cy = (j - (rows - 1) / 2) * dy
            o = [(cell * math.sin(math.tau * k / 6), cell * math.cos(math.tau * k / 6)) for k in range(6)][::-1]; s = 1 - wall / cell
            v = [(cx + x, cy + y, deep) for x, y in o] + [(cx + x * s, cy + y * s, deep) for x, y in o] + [(cx + x * s, cy + y * s, 0) for x, y in o]
            b.add(v, [(k, (k + 1) % 6, 6 + (k + 1) % 6, 6 + k) for k in range(6)] + [(6 + k, 6 + (k + 1) % 6, 12 + (k + 1) % 6, 12 + k) for k in range(6)], mat, M)
    return cols * dx + dx / 2, rows * dy + cell * .5

def chassis(b, h, top):
    """The tray and its lid, with a seam, screws, rails and side vents; then the ears and their handles."""
    H = h - .9
    b.box(BODY, DEEP - 4, H - 1.6, .6, "chassis", T(0, 2, 0), e=.5, both=True)
    b.box(BODY - 1.2, DEEP - 34, 1.6, .8, "chassis", T(0, 17, H - 1.7), e=.45)               # the lid, set back from the front
    b.box(BODY - 1.2, 28, 1.3, .6, "chassis", T(0, F + 16.5, H - 1.7), e=.4)                     # the fixed strip ahead of it
    b.box(62, 24, .8, 4, "black_plastic", T(0, F + 120, H - .35), e=.3); b.box(40, 9, .8, 4, "accent", T(0, F + 122, H + .3), e=.3)   # the lid's latch
    for x in (-190, 190):
        for y in (-250, 0, 300): b.cyl(3.2, .5, "steel", T(x, y, H - .15), 10, e=.2, bottom=False); b.flat(4, .9, .1, "vent", T(x, y, H + .36), 1)
    if top: hexes(b, 300, 44, 8.4, 3.0, "vent", T(0, F + 200, 0), H - .06)      # hidden inside the stack on the others
    for s, M in ((-1, LEFT), (1, RIGHT)):
        at = T(s * BODY / 2, 0, H / 2) @ M
        b.box(DEEP - 60, 15, 1.2, .8, "steel", at @ T(0, -2, 0), e=.4)
        for k in range(5): b.cyl(3.6, .9, "chassis", at @ T(-260 + 130 * k, -2, 1.1), 10, e=.3, bottom=False)
    for s in (-1, 1):  # ears
        w = (FACE - BODY) / 2 + 9; x = s * (FACE / 2 - w / 2); M = T(x, F, h / 2 - .45) @ FRONT
        b.box(w, H, 3.2, 2.2, "chassis", M @ T(0, 0, -1), e=.7, both=True)
        b.box(w - 9, H - 9, 6.5, 2.6, "black_plastic", M @ T(s * 1.2, 0, 1.6), e=1.4, soft=2)
        b.box(11, H - 17, 1.0, 1.8, "vent", M @ T(s * 1.2, 0, 7.5), e=.3)
        b.cyl(3.9, 2.4, "steel", M @ T(s * 1.2, 0, 7.8), 18, e=.6); b.flat(5.2, .9, .1, "vent", M @ T(s * 1.2, 0, 10.25), 1); b.flat(.9, 5.2, .1, "vent", M @ T(s * 1.2, 0, 10.26), 1)

def usb(b, M): b.frame(15.4, 7.8, .8, 13, 5.4, .4, .7, "steel", M, 2, "port", -.4, "steel"); b.box(11.6, 1.7, .9, .2, "contact", M @ T(0, .9, -.4), e=.1, n=1)
def rj45(b, M, on="led"):
    b.frame(17, 15.4, .8, 12.4, 10, .5, .9, "steel", M, 2, "port", -1.2, "port"); b.flat(6, 2.6, .2, "port", M @ T(0, -5.9, .93), 1)
    for k in range(8): b.flat(.65, 3.4, .05, "contact", M @ T(-3.9 + k * 1.1, 3, -1.1), 1)
    b.flat(3, 1.5, .2, on, M @ T(-5.4, 6.5, .95), 1); b.flat(3, 1.5, .2, "led", M @ T(5.4, 6.5, .95), 1)

def lamp(b, M, mat, r=1.15): b.loft([[(q * math.cos(math.tau * k / 8), q * math.sin(math.tau * k / 8), z) for k in range(8)] for q, z in ((r, 0), (r * .8, .5))], mat, M, bottom=False)

def rear(b, h):
    """Two power supplies, the board's sockets, and vented slots."""
    M0 = T(0, DEEP / 2, 0) @ BACK; H = h - .9
    at = lambda x, y, z=0: M0 @ T(x, y, z)
    b.box(BODY - 4, H - 4, 1.0, .6, "chassis", at(0, H / 2, -1), e=.3)
    tall = min(H - 5, 40)
    for k in range(2):                                             # power supplies, one lamp each
        x, y = -176 + k * 74, 2 + tall / 2
        b.box(71, tall, 2.4, 1, "steel", at(x, y, -.4), e=.5)
        b.frame(29, 23, 2, 25, 19, 1.5, 1.2, "black_plastic", at(x - 17, y - 3, 2), 3, "vent", -.3, "port")
        for q in (-6, 0, 6): b.box(1.8, 5.2, 3, .3, "contact", at(x - 17 + q, y - 3 + (2 if q == 0 else -1.5), 1.8), e=.2, n=1, bottom=False)
        hexes(b, 32, tall - 6, 5.6, 2.2, "vent", at(x + 17, y), 2.05)
        for q in (-1, 1): b.box(4, 4, 11, 1.6, "black_plastic", at(x + 17 + q * 13, y + tall / 2 - 7.5, 1.8), e=.5, n=2, bottom=False)
        b.box(30, 4, 4, 1.8, "black_plastic", at(x + 17, y + tall / 2 - 7.5, 11.5), e=.9, soft=2)
        b.box(5, 13, 3, 1.2, "accent", at(x + 32.2, y - 8, 1.9), e=.6, n=2, bottom=False); lamp(b, at(x - 17, y + tall / 2 - 5, 2), "led")
    y = 11.5
    for k in range(2): rj45(b, at(-22 + k * 19.5, y, .1), "led_accent" if k else "led")
    for k in range(2): usb(b, at(16 + k * 0, y - 4.2 + k * 8.6, .1))
    b.frame(32, 12.6, 3, 17.4, 8, 2.4, 1.6, "steel", at(45, y, 0), 3, "bezel", .3, "steel")            # the monitor's socket
    for q in (-1, 1): b.cyl(2.5, 4, "steel", at(45 + q * 12.4, y, .4), 6)
    rj45(b, at(75, y, .1)); b.cyl(3, 1, "bezel", at(93, y, 0), 16, e=.3); lamp(b, at(93, y, 1), "led", 1.4)
    for k in range(2):                                             # card slots
        x = 137 + k * 0; yy = (10.5 + k * 19) if h < 50 else (13 + k * 21)
        b.box(108, 15.5, 1.3, .8, "steel", at(x + 15, yy, 0), e=.4); hexes(b, 96, 13, 6, 2.4, "vent", at(x + 13, yy), 1.35)
    hexes(b, 104, 13, 6, 2.4, "vent", at(20, 30), .06)
    if h > 50:
        hexes(b, 150, 30, 6.4, 2.5, "vent", at(-140, 65), .06)
        for q in range(3): b.box(82, 26, 1.3, 1, "steel", at(-20 + 88 * q, 66, 0), e=.4); hexes(b, 72, 22, 6, 2.4, "vent", at(-20 + 88 * q, 66), 1.35)
    return M0

def slat(b, w, h, d, mat, M):
    """A plain bar with a chamfer along its long edges."""
    x, y, c = w / 2, h / 2, .4
    P = [(-y, 0), (-y, d - c), (-y + c, d), (y - c, d), (y, d - c), (y, 0)]
    b.add([(s * x, *p) for s in (-1, 1) for p in P], [(i + 1, i, i + 6, i + 7) for i in range(5)], mat, M)

def big_bay(b, M, w, h, on):
    """A 3.5-inch carrier: a vented face, a lever with its catch, and two lamps."""
    b.box(w, h, 2, 1, "carrier", M, e=.5)
    b.frame(w - 1.4, h - 1.4, 1.2, w - 22, h - 7.5, 1, 3.4, "carrier", M @ T(0, 0, 1.6), 2, "vent", 0)
    grille(b, w - 23, h - 7, 4.0, 1.1, 2.2, "steel", M @ T(0, 0, 1.75))
    b.box(6.4, h - 5, 2.6, 1.3, "bezel", M @ T(w / 2 - 5.6, 0, 4.6), e=.8, soft=2, bottom=False); b.box(3.4, 5, .8, .8, "accent", M @ T(w / 2 - 5.6, -h / 2 + 7, 7.1), e=.25)
    lamp(b, M @ T(-w / 2 + 5.4, 4, 4.9), "led"); lamp(b, M @ T(-w / 2 + 5.4, -.5, 4.9), on)

def small_bay(b, M, w, h, on):
    """A 2.5-inch carrier, standing."""
    b.box(w, h, 2, .8, "carrier", M, e=.4, n=1, bottom=False)
    b.frame(w - .8, h - .8, 1, w - 4.8, h - 26, .8, 3.6, "carrier", M @ T(0, 0, 1.6), 1, "vent", 0)
    n = 11
    for k in range(n): slat(b, w - 4.6, 1.5, 2.3, "steel", M @ T(0, (k - (n - 1) / 2) * (h - 27) / n, 1.7))
    b.box(w - 4, 8.6, 2.4, 1.2, "bezel", M @ T(0, h / 2 - 6.6, 4.6), e=.7, n=2, bottom=False)
    b.box(w - 7.5, 2.6, .7, .7, "accent", M @ T(0, h / 2 - 8.6, 6.8), e=.2, n=1, bottom=False)
    lamp(b, M @ T(-2.4, -h / 2 + 6.2, 5), "led", 1.0); lamp(b, M @ T(2.4, -h / 2 + 6.2, 5), on, 1.0)

def panel(b, M, h):
    """The control strip: power button with its ring, USB, lamps."""
    b.box(27, h, 2.6, 1.4, "black_plastic", M, e=.6)
    b.cyl(5.4, 1.2, "steel", M @ T(0, h / 2 - 9, 2.5), 24, e=.4); b.disc(4.2, "led", M @ T(0, h / 2 - 9, 3.75), 18); b.cyl(3.6, .9, "black_plastic", M @ T(0, h / 2 - 9, 3.6), 20, e=.3)
    usb(b, M @ T(0, h / 2 - 22, 2.6) @ R("Z", 0))
    for k in range(3): lamp(b, M @ T(-6 + 6 * k, -h / 2 + 6, 2.6), ("led", "led", "led_accent")[k])

def unit(name, z, h, dress):
    b = Build(name); chassis(b, h, name == "unit_3"); rear(b, h); usb_at = dress(b, h - .9)
    import collections; c = collections.Counter()
    for q, m in zip(b.f, b.m): c[m] += len(q) - 2
    print(name, sum(c.values()), dict(c))
    o = metres(b.done(angle=32)); o.parent = root; o.location.z = z / 1000
    empty("port_back" if name == "unit_2" else f"{name}_port_back", (2.5, DEEP / 2 + 1, 11.5), "back", o)   # the first network socket, seen from the front at +x
    empty("port_front" if name == "unit_2" else f"{name}_port_front", (usb_at[0], F - 3.4, usb_at[1]), "front", o)
    return o

FM = lambda x, z, y=0: T(x, F, z) @ FRONT @ T(0, 0, y)
def store(b, H):
    b.box(BODY - 2, H - .6, 1.4, .8, "black_plastic", FM(0, H / 2, -1.2), e=.3)
    w = 97.5
    for k in range(4): big_bay(b, FM(-BODY / 2 + 4 + w / 2 + k * (w + 2.0), H / 2), w, 32, "led_accent" if k == 2 else "led")
    panel(b, FM(BODY / 2 - 17, H / 2), H - 4); return BODY / 2 - 17, H / 2 + (H - 4) / 2 - 22
def fast(b, H):
    b.box(BODY - 2, H - .6, 1.4, .8, "black_plastic", FM(0, H / 2, -1.2), e=.3); w = 16.3
    for k in range(24): small_bay(b, FM(-BODY / 2 + 5 + w / 2 + k * (w + .45), H / 2), w, 79, "led_accent" if k in (5, 17) else "led")
    panel(b, FM(BODY / 2 - 15.5, H / 2), H - 6); return BODY / 2 - 15.5, H / 2 + (H - 6) / 2 - 22
def vented(b, H):
    b.box(BODY - 2, H - .6, 1.4, .8, "vent", FM(0, H / 2, -1.2), e=.3); cx = -17
    b.frame(BODY - 38, H - 1.4, 2.4, BODY - 50, H - 12, 2, 6, "bezel", FM(cx, H / 2), 3, None, 0)
    grille(b, BODY - 49, H - 9.8, 5.3, 1.2, 4.4, "bezel", FM(cx, H / 2, .4))
    b.box(46, 1.7, .6, .8, "led_accent", FM(cx, 3.4, 5.8), e=.2)
    panel(b, FM(BODY / 2 - 17, H / 2), H - 4); return BODY / 2 - 17, H / 2 + (H - 4) / 2 - 22
foot = 7
unit("unit_1", foot, U, store); unit("unit_2", foot + U, 2 * U, fast); unit("unit_3", foot + 3 * U, U, vented)
f = Build("feet")
for x in (-185, 185):
    for y in (-300, 300): f.cyl(17, foot + .4, "rubber", T(x, y, foot + .4) @ R("X", 180), 24, e=1.4)
metres(f.done()).parent = root
export("server", {"title": "Stack of three rack servers", "note": "Original model."})
