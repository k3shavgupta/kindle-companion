#!/usr/bin/env python3
# Turns any picture into a Kindle sleep screen: 600x800, grayscale, e-ink dithered.
# Run:  python prepare_image.py OUT_NAME.png INPUT [OUT_NAME.png INPUT ...]   (needs: pip install pillow)
# Output goes to custom/

import sys
from pathlib import Path

from PIL import Image, ImageEnhance, ImageOps

W, H = 600, 800
OUT = Path(__file__).parent / "custom"


def kindleize(src, name):
    img = ImageOps.exif_transpose(Image.open(src))      # respect phone rotation
    # Some pictures are partly see-through (e.g. a faint sky); viewers show
    # them over white, so flatten onto white instead of just dropping alpha
    if img.mode in ("RGBA", "LA", "P"):
        img = img.convert("RGBA")
        img = Image.alpha_composite(Image.new("RGBA", img.size, "white"), img)
    img = img.convert("RGB")
    # Cover-crop to the screen's 3:4 shape (centre crop), then resize
    img = ImageOps.fit(img, (W, H), Image.LANCZOS, centering=(0.5, 0.5))
    gray = img.convert("L")                              # colour -> luminance
    # Stretch the tones a little (ignore the 0.5% extremes) so e-ink shows real
    # blacks and whites, then a touch of contrast and sharpening for the panel
    gray = ImageOps.autocontrast(gray, cutoff=0.5)
    gray = ImageEnhance.Contrast(gray).enhance(1.1)
    gray = ImageEnhance.Sharpness(gray).enhance(1.3)
    # Floyd-Steinberg dither to the 16 grays the screen can show
    pal = Image.new("P", (1, 1))
    pal.putpalette([v for g in range(0, 256, 17) for v in (g, g, g)] + [0, 0, 0] * 240)
    out = gray.convert("RGB").quantize(palette=pal, dither=Image.Dither.FLOYDSTEINBERG).convert("L")
    OUT.mkdir(exist_ok=True)
    out.save(OUT / name, optimize=True)
    print("wrote", OUT / name, "from", img.size)


if __name__ == "__main__":
    args = sys.argv[1:]
    for name, src in zip(args[0::2], args[1::2]):
        kindleize(src, name)
