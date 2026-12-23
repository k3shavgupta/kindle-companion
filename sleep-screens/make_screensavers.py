#!/usr/bin/env python3
# Renders fun, minimal sleep screens for a 600x800 e-ink Kindle.
# Run:  python make_screensavers.py   (macOS only: it uses the New York font)
# Output: out/*.png  (8-bit grayscale, snapped to the 16 e-ink gray levels)

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

# --- Canvas -----------------------------------------------------------------
W, H = 600, 800          # native Kindle resolution (portrait)
SS = 4                   # supersampling: draw 4x bigger, shrink = smooth edges
OUT = Path(__file__).parent / "out"

# --- Palette ----------------------------------------------------------------
# E-ink shows 16 grays (0, 17, 34 ... 255), so every value is a multiple of 17.
PAPER = 255              # light background
INK = 34                 # near-black lines and text
SOFT = 102               # quiet captions on paper
NIGHT = 17               # dark background
GLOW = 221               # light lines/text on dark
SHADE = 51               # barely-there shapes on dark
HUSH = 136               # quiet captions on dark

# --- Fonts (macOS system fonts) ---------------------------------------------
SERIF = "/System/Library/Fonts/NewYork.ttf"
SERIF_ITALIC = "/System/Library/Fonts/NewYorkItalic.ttf"


def font(path, px):
    # Sizes are given at final resolution; scale up for the supersampled canvas
    return ImageFont.truetype(path, px * SS)


def canvas(bg):
    img = Image.new("L", (W * SS, H * SS), bg)
    return img, ImageDraw.Draw(img)


def finish(img, name):
    # Shrink with a high-quality filter (this is where anti-aliasing happens)
    small = img.resize((W, H), Image.LANCZOS)
    # Snap each pixel to the nearest e-ink gray level -> crisp, no dithering mush
    small = small.point(lambda v: min(255, round(v / 17) * 17))
    small.save(OUT / name, optimize=True)
    print("wrote", OUT / name)


# --- Drawing helpers (all coordinates in final 600x800 pixels) --------------

def s(*pts):
    # Scale a flat list of numbers up to the supersampled canvas
    return [p * SS for p in pts]


def stroke(d, pts, w, color):
    # Polyline with rounded joints AND rounded end caps (Pillow lacks caps)
    big = [(x * SS, y * SS) for x, y in pts]
    d.line(big, fill=color, width=w * SS, joint="curve")
    r = w * SS / 2
    for x, y in (big[0], big[-1]):
        d.ellipse([x - r, y - r, x + r, y + r], fill=color)


def bezier(p0, p1, p2, p3, n=40):
    # Points along a cubic Bézier curve, for smooth hand-drawn lines
    out = []
    for i in range(n + 1):
        t = i / n
        a, b, c, e = (1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t ** 2, t ** 3
        out.append((a * p0[0] + b * p1[0] + c * p2[0] + e * p3[0],
                    a * p0[1] + b * p1[1] + c * p2[1] + e * p3[1]))
    return out


def text(d, x, y, msg, fnt, color, anchor="ms"):
    # anchor "ms" = horizontally centred on x, sitting on baseline y
    d.text((x * SS, y * SS), msg, font=fnt, fill=color, anchor=anchor)


# --- The designs ------------------------------------------------------------

def moon_phases():
    # A row of seven moon phases, waxing -> full -> waning, on a night sky
    img, d = canvas(NIGHT)
    r, gap, cy = 28, 76, 400
    x0 = W / 2 - 3 * gap
    # Phase angle 0 = new moon, 180 = full; full sits in the middle of the row
    for i, phase in enumerate((45, 90, 135, 180, 225, 270, 315)):
        cx = x0 + i * gap
        # 1) the dark side, so every moon reads as a full circle
        d.ellipse(s(cx - r, cy - r, cx + r, cy + r), fill=SHADE)
        # 2) build the lit part on a mask: one half-disc +/- a terminator ellipse
        mask = Image.new("L", img.size, 0)
        m = ImageDraw.Draw(mask)
        waxing = phase < 180
        # Waxing = right half lit (90°..270° in Pillow is the left half)
        start, end = (-90, 90) if waxing else (90, 270)
        m.pieslice(s(cx - r, cy - r, cx + r, cy + r), start, end, fill=255)
        rx = abs(math.cos(math.radians(phase))) * r       # terminator half-width
        gibbous = 90 < phase < 270
        # Gibbous: the ellipse ADDS light; crescent: it CARVES light away
        m.ellipse(s(cx - rx, cy - r, cx + rx, cy + r), fill=255 if gibbous else 0)
        img.paste(GLOW, mask=mask)
    text(d, W / 2, cy + 100, "lights out", font(SERIF_ITALIC, 22), HUSH)
    finish(img, "01-moon-phases.png")


def sleeping_cat():
    # Line-art cat face with closed eyes, whiskers and drifting z's
    img, d = canvas(PAPER)
    cx, cy, rx, ry, w = 300, 450, 150, 128, 6

    # Head outline
    d.ellipse(s(cx - rx, cy - ry, cx + rx, cy + ry), outline=INK, width=w * SS)

    # Ears: a paper-filled triangle hides the head line under the ear,
    # then two strokes draw the ear's sides, so head and ears read as one line
    def on_head(deg):
        t = math.radians(deg)
        return (cx + rx * math.cos(t), cy + ry * math.sin(t))
    for a, b, tip in ((-157, -113, (178, 285)), (-23, -67, (422, 285))):
        p, q = on_head(a), on_head(b)
        d.polygon([(x * SS, y * SS) for x, y in (p, tip, q)], fill=PAPER)
        stroke(d, [p, tip, q], w, INK)

    # Closed eyes: gentle downward curves
    for ex in (235, 365):
        stroke(d, bezier((ex - 30, 455), (ex - 12, 476), (ex + 12, 476), (ex + 30, 455)), w, INK)

    # Nose (tiny rounded triangle) and "ω" mouth
    d.polygon(s(288, 496, 312, 496, 300, 510), fill=INK)
    stroke(d, bezier((300, 510), (300, 524), (282, 528), (276, 516)), 4, INK)
    stroke(d, bezier((300, 510), (300, 524), (318, 528), (324, 516)), 4, INK)

    # Whiskers, three per side, reaching past the cheeks
    for dy, ey in ((-6, -22), (8, 8), (22, 38)):
        stroke(d, [(200, 512 + dy), (112, 512 + ey)], 3, INK)
        stroke(d, [(400, 512 + dy), (488, 512 + ey)], 3, INK)

    # z z Z, growing as they float away
    for x, y, size in ((448, 250, 26), (482, 208, 36), (522, 155, 50)):
        text(d, x, y, "z", font(SERIF_ITALIC, size), INK)

    text(d, W / 2, 700, "Do not disturb.", font(SERIF_ITALIC, 22), SOFT)
    finish(img, "02-sleeping-cat.png")


def shh():
    # One huge word, a whisper of a caption
    img, d = canvas(NIGHT)
    text(d, 46, 500, "Shh.", font(SERIF, 190), GLOW, anchor="ls")
    text(d, 56, 560, "the book is sleeping", font(SERIF_ITALIC, 24), HUSH, anchor="ls")
    finish(img, "03-shh.png")


def bookmark():
    # A ribbon bookmark hanging from the top edge, notched like a real one
    img, d = canvas(PAPER)
    left, right, bottom, notch = 430, 486, 440, 26
    d.polygon(s(left, 0, right, 0, right, bottom,
                (left + right) / 2, bottom - notch, left, bottom), fill=INK)
    # Caption sits just left of the ribbon tip, right-aligned to it
    text(d, left - 24, bottom - 8, "You left off here.", font(SERIF_ITALIC, 28), INK, anchor="rs")
    finish(img, "04-bookmark.png")


def sunset():
    # Retro striped sun sinking into the horizon
    img, d = canvas(NIGHT)
    cx, hy, r = 300, 470, 150
    # Upper half of the sun (Pillow angles: 180..360 = top half)
    d.pieslice(s(cx - r, hy - r, cx + r, hy + r), 180, 360, fill=GLOW)
    # Cut night-coloured bands through the bottom; thicker near the horizon
    for top, h in ((382, 5), (404, 9), (428, 13), (452, 18)):
        d.rectangle(s(cx - r - 2, top, cx + r + 2, top + h), fill=NIGHT)
    # Horizon line
    stroke(d, [(70, hy), (530, hy)], 3, GLOW)
    text(d, W / 2, 560, "see you tomorrow", font(SERIF_ITALIC, 22), HUSH)
    finish(img, "05-sunset.png")


def tea():
    # Line-art cup with rising steam
    img, d = canvas(PAPER)
    w = 6
    # Cup body: the lower half of an ellipse, plus a rim line on top
    d.arc(s(215, 330, 385, 550), 0, 180, fill=INK, width=w * SS)
    stroke(d, [(205, 440), (395, 440)], w, INK)
    # Handle: a smooth loop on the right that meets the cup wall
    stroke(d, bezier((383, 458), (448, 448), (440, 530), (364, 522)), w, INK)
    # Saucer
    stroke(d, [(180, 570), (420, 570)], w, INK)
    # Two wisps of steam (gentle sine waves rising from the cup)
    for x0, phase in ((272, 0.0), (328, math.pi)):
        pts = [(x0 + 9 * math.sin(phase + (410 - y) / 17), y) for y in range(410, 299, -3)]
        stroke(d, pts, 4, INK)
    text(d, W / 2, 660, "Steeping…", font(SERIF_ITALIC, 26), SOFT)
    finish(img, "06-tea.png")


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    for old in OUT.glob("*.png"):   # clear the previous set
        old.unlink()
    for make in (moon_phases, sleeping_cat, shh, bookmark, sunset, tea):
        make()
