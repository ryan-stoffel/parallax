"""Writes the screenshots that the page's laptop and phones show: python screens.py <folder of screenshots>

Each is a real capture of the app: `desktop-real-*` on Ryan's own threads, and the others on made-up data. The laptop's are 16:10 and the phone's 1206x2622.
"""

import sys
from pathlib import Path

from PIL import Image

OUT = Path(__file__).parent.parent / "assets/screens"
SCREENS = {
    # name here: (screenshot, width)
    "laptop-orchestrator": ("desktop-orchestrator", 2560),
    "laptop-tested": ("desktop-real-mentions", 2560),
    "laptop-reviewed": ("desktop-real-review", 2560),
    "laptop-merged": ("desktop-real-merge", 2560),
    "laptop-diff": ("desktop-thread-diff", 2048),
    "laptop-game": ("desktop-real-game", 1600),
    # As wide as each lane of phones needs on a 2x screen: the nearest first.
    "phone-threads": ("mobile-threads-dark", 640),
    "phone-approval": ("mobile-approval-dark", 640),
    "phone-changes": ("mobile-changes-dark", 640),
    "phone-inbox": ("mobile-inbox-dark", 560),
    "phone-question": ("mobile-question-dark", 560),
    "phone-thread": ("mobile-thread-dark", 560),
    "phone-search": ("mobile-search-dark", 480),
    "phone-new-thread": ("mobile-new-thread-dark", 480),
    "phone-details": ("mobile-details-dark", 480),
}

OUT.mkdir(parents=True, exist_ok=True)
for old in OUT.glob("*.avif"):
    if old.stem not in SCREENS:
        old.unlink()
for name, (source, width) in SCREENS.items():
    image = Image.open(Path(sys.argv[1]) / f"{source}.png").convert("RGB")
    image = image.resize((width, round(image.height * width / image.width)), Image.Resampling.LANCZOS)
    # Full color for every pixel, or small colored text smears.
    image.save(OUT / f"{name}.avif", quality=72, subsampling="4:4:4", speed=2)
    print(name, *image.size, (OUT / f"{name}.avif").stat().st_size)
