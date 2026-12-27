"""The outlines of the marks on the models, read from the app's own SVG paths in
apps/desktop/src/renderer/logos.tsx, so a logo is never redrawn by hand."""

import re
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
LOGOS = (ROOT / "apps/desktop/src/renderer/logos.tsx").read_text()


def logo(name):
    """The viewBox and path data of one logo component."""
    body = LOGOS.split(f"export function {name}(")[1].split("\nexport function")[0]
    box = [float(n) for n in re.search(r'viewBox="([^"]+)"', body)[1].split()]
    return box, re.findall(r'\sd="([^"]+)"', body)


def flatten(value):
    """Polygons from a recording pen's commands."""
    polys, here = [], []
    for op, args in value:
        if op == "moveTo":
            here = [args[0]]
        elif op == "lineTo":
            here.append(args[0])
        elif op == "curveTo":
            p0, (p1, p2, p3) = here[-1], args
            for t in np.linspace(0, 1, 17)[1:]:
                a, b, c, d = (1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t**3
                here.append(tuple(a * p0[i] + b * p1[i] + c * p2[i] + d * p3[i] for i in (0, 1)))
        elif op == "qCurveTo":
            points = list(args)
            for i, q in enumerate(points[:-1]):
                last = i == len(points) - 2
                end = points[-1] if last else tuple((q[k] + points[i + 1][k]) / 2 for k in (0, 1))
                p0 = here[-1]
                for t in np.linspace(0, 1, 13)[1:]:
                    here.append(tuple((1 - t) ** 2 * p0[k] + 2 * t * (1 - t) * q[k] + t * t * end[k] for k in (0, 1)))
        elif op in ("closePath", "endPath") and len(here) > 2:
            polys.append(here)
            here = []
    if len(here) > 2:
        polys.append(here)
    return polys
