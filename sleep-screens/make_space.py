#!/usr/bin/env python3
# Procedural spaceship illustrations for a 600x800 e-ink Kindle.
# Everything is drawn from code (no AI images), so it's free and fully original.
# Run:    python make_space.py   (needs: pip install pillow numpy)
# Output: space/*.png (grayscale, dithered to the 16 e-ink grays)

import math
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

# --- Canvas -----------------------------------------------------------------
W, H = 600, 800          # Kindle screen, portrait
SS = 2                   # draw at 2x, shrink at the end = smooth edges
CW, CH = W * SS, H * SS
OUT = Path(__file__).parent / "space"
INK = 0.04               # outline colour (0 = black, 1 = white)

# Pixel-centre coordinate grids, expressed in *final* 600x800 units,
# so every formula below reads in screen pixels regardless of SS
YY, XX = np.mgrid[0:CH, 0:CW].astype(np.float32)
YY = (YY + 0.5) / SS
XX = (XX + 0.5) / SS


# --- Low-level helpers ------------------------------------------------------

def box(x0, y0, x1, y1):
    # Screen-px rectangle -> canvas-px list for PIL
    return [x0 * SS, y0 * SS, x1 * SS, y1 * SS]


def poly(pts):
    # Screen-px points -> canvas-px points for PIL
    return [(x * SS, y * SS) for x, y in pts]


def shape(draw):
    # Run a PIL drawing function on a blank layer and return it as a 0..1 mask
    m = Image.new("L", (CW, CH), 0)
    draw(ImageDraw.Draw(m))
    return np.asarray(m, np.float32) / 255


def blur(m, r):
    # Soften a mask (r in screen px) - used for glows, beams and exhaust
    im = Image.fromarray((np.clip(m, 0, 1) * 255).astype(np.uint8))
    return np.asarray(im.filter(ImageFilter.GaussianBlur(r * SS)), np.float32) / 255


def edge(m, w=1.2):
    # Thin ring just outside a mask = an inked outline, like a hand illustration
    k = int(round(w * SS)) * 2 + 1
    im = Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(k))
    return np.clip(np.asarray(im, np.float32) / 255 - m, 0, 1)


def paint(img, m, value, alpha=1.0):
    # Blend `value` (number or array) into the image wherever the mask is on
    a = m * alpha
    img += (value - img) * a


def part(img, m, value, w=1.2):
    # Filled shape + ink outline in one go
    paint(img, m, value)
    if w:
        paint(img, edge(m, w), INK)


def vgrad(y0, y1, v0, v1):
    # Vertical gradient from v0 (at y0) to v1 (at y1)
    t = np.clip((YY - y0) / (y1 - y0), 0, 1)
    return v0 + (v1 - v0) * t


def lambert(cx, cy, rx, ry, light, lo, hi):
    # Fake 3D shading of a sphere/ellipsoid; a huge rx or ry turns it into a tube.
    # light = (x, y) direction the light comes FROM, e.g. (-0.5, -0.7) = upper-left
    nx = (XX - cx) / rx
    ny = (YY - cy) / ry
    nz = np.sqrt(np.clip(1 - nx * nx - ny * ny, 0, 1))
    lx, ly = light
    lz = math.sqrt(max(0.0, 1 - lx * lx - ly * ly))
    return lo + (hi - lo) * np.clip(nx * lx + ny * ly + nz * lz, 0, 1)


def noise(rng, scale, octaves=4):
    # Smooth fractal noise in 0..1: coarse random grids, upscaled and summed
    out = np.zeros((CH, CW), np.float32)
    amp, total = 1.0, 0.0
    for o in range(octaves):
        n = max(2, int(scale * 2 ** o))
        grid = rng.random((int(n * H / W) + 2, n + 1)).astype(np.float32)
        up = Image.fromarray(grid, "F").resize((CW, CH), Image.BICUBIC)
        out += np.asarray(up, np.float32) * amp
        total += amp
        amp *= 0.5
    out /= total
    return (out - out.min()) / (out.max() - out.min())


def rot(pts, cx, cy, ang):
    # Rotate local points (radians, clockwise on screen) and move them to (cx, cy)
    c, s = math.cos(ang), math.sin(ang)
    return [(cx + x * c - y * s, cy + x * s + y * c) for x, y in pts]


def local(cx, cy, ang):
    # Inverse of rot(): screen grids -> (across, along) coordinates of a rotated object
    c, s = math.cos(ang), math.sin(ang)
    dx, dy = XX - cx, YY - cy
    return dx * c + dy * s, -dx * s + dy * c


def finish(img, name):
    # Downscale with Lanczos, then Floyd-Steinberg dither to the 16 e-ink grays:
    # gradients stay smooth instead of banding, and it reads like engraving
    big = Image.fromarray(np.clip(img, 0, 1).astype(np.float32) * 255, "F")
    small = big.resize((W, H), Image.LANCZOS)
    small = Image.fromarray(np.clip(np.asarray(small), 0, 255).astype(np.uint8), "L")
    pal = Image.new("P", (1, 1))
    pal.putpalette([v for g in range(0, 256, 17) for v in (g, g, g)] + [0, 0, 0] * 240)
    out = small.convert("RGB").quantize(palette=pal, dither=Image.Dither.FLOYDSTEINBERG).convert("L")
    out.save(OUT / name, optimize=True)
    print("wrote", OUT / name)


# --- Scenery building blocks -------------------------------------------------

def sky(top, bottom, horizon=H):
    # Night sky gradient; returns a fresh image array
    return vgrad(0, horizon, top, bottom).astype(np.float32).copy()


def stars(img, rng, n, y_max=H, x_range=(0, W)):
    # Mostly faint specks with a few bright ones that get a sparkle cross
    layer = Image.new("L", (CW, CH), 0)
    d = ImageDraw.Draw(layer)
    for _ in range(n):
        x, y = rng.uniform(*x_range), rng.uniform(0, y_max)
        b = rng.random() ** 2.4                     # brightness skewed faint
        r = 0.45 + 1.2 * b
        v = int(255 * (0.3 + 0.7 * b))
        d.ellipse(box(x - r, y - r, x + r, y + r), fill=v)
        if b > 0.8:                                 # sparkle on the brightest
            L = 3 + 7 * b
            d.line(poly([(x - L, y), (x + L, y)]), fill=v // 2, width=1)
            d.line(poly([(x, y - L), (x, y + L)]), fill=v // 2, width=1)
    np.maximum(img, np.asarray(layer, np.float32) / 255, out=img)


def puff(img, cx, cy, r, lo, hi, light, soft=0.0, wrap=0.0, tex=None):
    # One shaded ball (cloud billow, smoke puff, porthole glass) - drawn
    # only inside its bounding box for speed.
    #   soft: feathered edge as a fraction of r (0 = crisp) -> fluffy clouds
    #   wrap: light wraps round the ball (0 = hard sphere, 1 = very flat)
    #   tex:  full-canvas noise that mottles the surface
    x0, x1 = max(0, int((cx - r - 1) * SS)), min(CW, int((cx + r + 1) * SS) + 1)
    y0, y1 = max(0, int((cy - r - 1) * SS)), min(CH, int((cy + r + 1) * SS) + 1)
    if x0 >= x1 or y0 >= y1:
        return
    xs, ys = XX[y0:y1, x0:x1], YY[y0:y1, x0:x1]
    d = np.hypot(xs - cx, ys - cy)
    if soft:
        t = np.clip((r - d) / (soft * r), 0, 1)
        a = t * t * (3 - 2 * t)                      # smoothstep feather
    else:
        a = np.clip((r - d) * SS + 0.5, 0, 1)       # crisp anti-aliased edge
    nx, ny = (xs - cx) / r, (ys - cy) / r
    nz = np.sqrt(np.clip(1 - nx * nx - ny * ny, 0, 1))
    lx, ly = light
    lz = math.sqrt(max(0.0, 1 - lx * lx - ly * ly))
    lit = np.clip((nx * lx + ny * ly + nz * lz + wrap) / (1 + wrap), 0, 1)
    v = lo + (hi - lo) * lit
    if tex is not None:
        v = v * (0.88 + 0.24 * tex[y0:y1, x0:x1])
    reg = img[y0:y1, x0:x1]
    reg += (v - reg) * a


def cloud_bank(img, rng, x_range, top, n, rmin, rmax, lo, hi, light, depth=260, tex=None):
    # Storybook cumulus built from towers of soft billows:
    #  - a few "towers" poke up along the top line, each a dome of billows
    #  - filler billows pack the inside, darker the deeper they sit
    # Billows are drawn top-to-bottom so lower ones overlap the shaded
    # undersides of the ones behind - that's what makes clouds look puffy.
    x0, x1 = x_range
    rim = [(x, top(x) + rmax * 0.8) for x in np.linspace(x0, x1, 90)]
    body = shape(lambda d: d.polygon(poly(rim + [(x1, H + 80), (x0, H + 80)]), fill=255))
    paint(img, blur(body, 6), lo + (hi - lo) * 0.25)
    discs = []
    # Towers: domes of billows, big ones at the base, small ones at the crown
    tx = x0 + rng.uniform(0, 60)
    while tx < x1:
        tw = rng.uniform(1.6, 3.2) * rmax                    # tower width
        crown = top(tx) - rng.uniform(0, 0.6) * rmax         # how high it pokes up
        discs.append((crown + tw * 0.6, tx, tw * 0.42, 0.0))  # the tower's core
        for _ in range(int(tw / rmax * 7)):
            ang = rng.uniform(math.pi * 1.05, math.pi * 1.95)   # around the upper half
            k = rng.uniform(0.45, 0.85)
            r = rng.uniform(0.18, 0.34) * tw * (1.15 - 0.5 * abs(math.sin(ang)) * k)
            x = tx + math.cos(ang) * tw * 0.5 * k
            y = crown + tw * 0.5 + math.sin(ang) * tw * 0.5 * k
            discs.append((y, x, r, 0.0))
        tx += tw * rng.uniform(0.55, 0.9)
    # Filler: most sit near the top edge, a few deep inside
    for _ in range(n):
        x = rng.uniform(x0, x1)
        dep = rng.random() ** 1.5 * depth
        r = (rmin + (rmax - rmin) * rng.random() ** 2) * (1 + 0.5 * dep / depth)
        discs.append((top(x) + rmax * 0.6 + dep, x, r, dep / depth))
    for y, x, r, deep in sorted(discs):
        shade = 1 - 0.28 * deep                             # deeper = in shadow
        puff(img, x, y, r, lo * shade, hi * shade, light, soft=0.28, wrap=0.35, tex=tex)


def moon(img, rng, cx, cy, r, light, glow=True):
    # Cratered moon with a soft halo
    if glow:
        halo = blur(shape(lambda d: d.ellipse(box(cx - r, cy - r, cx + r, cy + r), fill=255)), r * 0.6)
        paint(img, halo, 0.6, 0.35)
    disc = shape(lambda d: d.ellipse(box(cx - r, cy - r, cx + r, cy + r), fill=255))
    paint(img, disc, lambert(cx, cy, r, r, light, 0.06, 0.95))
    for _ in range(int(r / 4)):                       # craters: darker dimples
        a, k = rng.uniform(0, 2 * math.pi), rng.uniform(0, 0.75) * r
        x, y, cr = cx + k * math.cos(a), cy + k * math.sin(a), rng.uniform(0.06, 0.16) * r
        m = shape(lambda d: d.ellipse(box(x - cr, y - cr, x + cr, y + cr), fill=255)) * disc
        paint(img, m, 0.0, 0.18)


def ringed_planet(img, rng, cx, cy, r, tilt, light, ring_in=1.3, ring_out=2.25, flat=0.24):
    # Banded gas giant with a tilted ring. The ring is split into a back half
    # (hidden behind the planet) and a front half (drawn over it).
    th = math.radians(tilt)
    dx, dy = XX - cx, YY - cy
    u = (dx * math.cos(th) + dy * math.sin(th)) / r        # along the ring plane
    w = (-dx * math.sin(th) + dy * math.cos(th)) / r       # across it
    d = np.sqrt(u * u + (w / flat) ** 2)                   # "radius" in the ring plane
    px = 1.0 / (r * flat * SS)                             # ~1 canvas px in d units
    ring = np.clip((d - ring_in) / px + 0.5, 0, 1) * np.clip((ring_out - d) / px + 0.5, 0, 1)
    ring *= 1 - ((d > 1.76) & (d < 1.84))                  # the dark gap between rings
    tex = np.clip(0.55 + 0.17 * np.sin(d * 37) + 0.1 * np.sin(d * 91 + 1), 0, 1)
    lit = np.clip(0.75 + 0.35 * (u * light[0] * -1 < 0), 0, 1)   # lit side a bit brighter
    paint(img, ring * (w < 0), tex * 0.8 * lit)            # back half
    planet = np.clip((r - np.hypot(dx, dy)) * SS + 0.5, 0, 1)
    shade = lambert(cx, cy, r, r, light, 0.02, 0.92)
    bands = 0.08 * np.sin(w * 11 + noise(rng, 2, 3) * 5) + 0.05 * np.sin(w * 29)
    paint(img, planet, np.clip(shade * (1 + bands * 2.2), 0, 1))
    # The ring's shadow: a dark band on the planet hugging the inside of the front ring
    shadow = planet * ((d > 1.1) & (d < 1.26) & (w > 0)).astype(np.float32)
    paint(img, shadow, 0.02, 0.55)
    paint(img, ring * (w >= 0), tex * 0.92 * lit)          # front half


def rocket(img, cx, cy, h, ang=0.0, flame=True, light=(-0.6, -0.3)):
    # Classic finned rocket. Built pointing up in local coords, then rotated.
    a = math.radians(ang)
    w = h * 0.3                                            # body width

    def half(t):                                           # body half-width, nose (0) -> base (1)
        if t < 0.42:
            return w / 2 * math.sin(t / 0.42 * math.pi / 2) ** 0.8
        if t < 0.85:
            return w / 2
        return w / 2 * (1 - 0.25 * (t - 0.85) / 0.15)

    R = lambda pts: poly(rot(pts, cx, cy, a))              # local -> PIL points
    if flame:                                              # exhaust: soft outer + hot core
        for fw, fl, val, alpha in ((w * 0.42, h * 0.75, 0.8, 0.85), (w * 0.2, h * 0.38, 1.0, 1.0)):
            pts = [(fw * math.sin(t), h * 0.56 + fl / 2 * (1 - math.cos(t)))
                   for t in np.linspace(0, 2 * math.pi, 50)]
            paint(img, blur(shape(lambda d: d.polygon(R(pts), fill=255)), 2.5), val, alpha)
    # Side fins (behind the body)
    for sgn, tone in ((-1, 0.6), (1, 0.28)):
        fin = [(sgn * w * 0.45, h * 0.16), (sgn * w * 0.98, h * 0.42),
               (sgn * w * 1.02, h * 0.6), (sgn * w * 0.42, h * 0.47)]
        part(img, shape(lambda d: d.polygon(R(fin), fill=255)), tone)
    # Nozzle bell
    noz = [(-w * 0.3, h * 0.46), (w * 0.3, h * 0.46), (w * 0.38, h * 0.57), (-w * 0.38, h * 0.57)]
    part(img, shape(lambda d: d.polygon(R(noz), fill=255)), 0.22)
    # Body with tube shading across its width
    ts = np.linspace(0, 1, 70)
    right = [(half(t), -h / 2 + t * h) for t in ts]
    body_pts = right + [(-x, y) for x, y in reversed(right)]
    body = shape(lambda d: d.polygon(R(body_pts), fill=255))
    u, v = local(cx, cy, a)
    nx = np.clip(u / (w / 2), -1, 1)
    lx = light[0]
    tube = 0.18 + 0.76 * np.clip(nx * lx + np.sqrt(1 - nx * nx) * 0.8, 0, 1)
    tube = np.where(v < -h * 0.22, tube * 0.55, tube)      # painted nose cone
    tube = np.where((v > h * 0.12) & (v < h * 0.19), tube * 0.45, tube)   # stripe
    part(img, body, tube)
    # Rivet line along the stripe
    rv = [rot([(x, h * 0.225)], cx, cy, a)[0] for x in np.linspace(-w * 0.4, w * 0.4, 7)]
    paint(img, shape(lambda d: [d.ellipse(box(x - 0.7, y - 0.7, x + 0.7, y + 0.7), fill=255) for x, y in rv]) * body, 0.1)
    # Front fin (thin, in front of the body)
    mid = [(-w * 0.06, h * 0.24), (w * 0.06, h * 0.24), (w * 0.08, h * 0.52), (-w * 0.08, h * 0.52)]
    part(img, shape(lambda d: d.polygon(R(mid), fill=255)), 0.45)
    # Porthole
    px, py = rot([(0, -h * 0.04)], cx, cy, a)[0]
    puff(img, px, py, w * 0.26, 0.06, 0.12, light)
    puff(img, px, py, w * 0.19, 0.55, 1.0, light)


# --- Scene 1: patchwork airship-spaceship above the clouds -------------------

def airship(img, rng, cx, cy, light):
    T = lambda pts: poly([(cx + x, cy + y) for x, y in pts])
    B = lambda x0, y0, x1, y1: box(cx + x0, cy + y0, cx + x1, cy + y1)
    rx, ry = 165, 58

    # Engine exhaust trailing behind (drawn first, the ship sits on top)
    for ey in (-14, 16):
        for length, val, alpha, soft in ((160, 0.75, 0.6, 7), (70, 1.0, 0.95, 2.5)):
            m = shape(lambda d: d.ellipse(B(-200 - length, ey - 7, -192, ey + 7), fill=255))
            paint(img, blur(m, soft), val, alpha)

    # Tail fins
    fin_tone = vgrad(cy - 116, cy + 104, 0.72, 0.28)
    for fin in ([(-108, -38), (-178, -114), (-150, -118), (-68, -50)],
                [(-108, 38), (-172, 100), (-146, 104), (-72, 48)]):
        part(img, shape(lambda d: d.polygon(T(fin), fill=255)), fin_tone)

    # Engine pods with glowing nozzles
    for ey in (-14, 16):
        pod = shape(lambda d: d.rounded_rectangle(B(-204, ey - 10, -138, ey + 10), radius=4 * SS, fill=255))
        part(img, pod, lambert(cx, cy + ey, 1e6, 10, (0, -0.75), 0.2, 0.8))
        part(img, shape(lambda d: d.ellipse(B(-210, ey - 11, -199, ey + 11), fill=255)), 0.15)
        paint(img, shape(lambda d: d.ellipse(B(-208, ey - 6, -202, ey + 6), fill=255)), 1.0)

    # Superstructure - drawn BEFORE the hull so the hull hides the bases
    def walls(x0, x1):        # vertical walls, lit from the left
        return lambert(cx + (x0 + x1) / 2, cy, (x1 - x0) / 2 * 1.4, 1e6, (-0.6, 0), 0.28, 0.85)

    def windows(rects, lit=0.95):
        m = shape(lambda d: [d.rectangle(B(*r), fill=255) for r in rects])
        paint(img, m, lit)

    # Lookout tower, pointy roof, mast and a pennant streaming in the wind
    part(img, shape(lambda d: d.rectangle(B(-62, -140, -42, -30), fill=255)), walls(-62, -42))
    windows([(-56, -128, -48, -118), (-56, -104, -48, -94)])
    part(img, shape(lambda d: d.polygon(T([(-67, -140), (-52, -168), (-37, -140)]), fill=255)), 0.3)
    paint(img, shape(lambda d: d.line(T([(-52, -168), (-52, -216)]), fill=255, width=2 * SS)), 0.15)
    part(img, shape(lambda d: d.polygon(T([(-52, -216), (-98, -209), (-86, -203), (-100, -196), (-52, -199)]), fill=255)), 0.85)
    puff(img, cx - 52, cy - 217, 2.2, 0.9, 1.0, light)
    # Cottage with a pitched roof
    part(img, shape(lambda d: d.rectangle(B(-42, -98, 8, -30), fill=255)), walls(-42, 8))
    windows([(-34, -88, -26, -79), (-16, -88, -8, -79), (-34, -68, -26, -59), (-16, -68, -8, -59)])
    part(img, shape(lambda d: d.polygon(T([(-49, -98), (-17, -128), (15, -98)]), fill=255)), vgrad(cy - 128, cy - 98, 0.45, 0.22))
    # Observatory: base, glass dome with ribs, and a telescope
    part(img, shape(lambda d: d.rectangle(B(8, -84, 70, -30), fill=255)), walls(8, 70))
    windows([(16, -72, 24, -64), (32, -72, 40, -64), (48, -72, 56, -64)], 0.6)
    paint(img, shape(lambda d: d.line(T([(48, -100), (82, -128)]), fill=255, width=5 * SS)), 0.2)
    dome = shape(lambda d: d.pieslice(B(11, -112, 67, -56), 180, 360, fill=255))
    paint(img, dome, lambert(cx + 39, cy - 84, 28, 28, light, 0.4, 1.0))
    ribs = shape(lambda d: [d.line(T([(39, -84), (39 + 28 * math.cos(math.radians(t)), -84 + 28 * math.sin(math.radians(t)))]),
                                   fill=255, width=SS) for t in (210, 240, 270, 300, 330)])
    paint(img, ribs * dome, 0.2, 0.7)
    paint(img, edge(dome), INK)
    # Workshop with a chimney puffing smoke
    part(img, shape(lambda d: d.rectangle(B(70, -72, 118, -30), fill=255)), walls(70, 118))
    puff(img, cx + 94, cy - 50, 7, 0.05, 0.1, light)
    puff(img, cx + 94, cy - 50, 5, 0.7, 1.0, light)
    part(img, shape(lambda d: d.rectangle(B(92, -100, 104, -72), fill=255)), 0.3)
    part(img, shape(lambda d: d.rectangle(B(89, -105, 107, -99), fill=255)), 0.2)
    for i in range(14):                                   # drifts back as the ship flies on
        t = i / 13
        x, y = 97 - 85 * t, -110 - 48 * t + 6 * math.sin(t * 7)
        puff(img, cx + x, cy + y, 5 + 9 * t, 0.5, 0.88 - 0.15 * t, light, soft=0.8, wrap=1.0)

    # Nose cone and the main hull
    nose = shape(lambda d: d.polygon(T([(118, -44), (196, -8), (205, 0), (196, 8), (118, 44)]), fill=255))
    part(img, nose, lambert(cx, cy, 1e6, 44, (0, -0.75), 0.18, 0.75))
    hull = shape(lambda d: d.ellipse(B(-rx, -ry, rx, ry), fill=255))
    paint(img, hull, lambert(cx, cy, 1e6, ry, (0, -0.75), 0.16, 0.86))
    # Hull details, all clipped to the hull: stripes, plate seams, rivets
    paint(img, hull * shape(lambda d: d.rectangle(B(-rx, 18, rx, 27), fill=255)), 0.1, 0.6)
    paint(img, hull * shape(lambda d: d.rectangle(B(-rx, -35, rx, -30), fill=255)), 0.98, 0.35)
    seam_x = list(range(-140, 160, 28))
    paint(img, hull * shape(lambda d: [d.line(T([(x, -ry), (x, ry)]), fill=255, width=SS) for x in seam_x]), 0.06, 0.55)

    def rivets(d):
        for x in seam_x:
            for y in range(-52, 54, 7):
                for ox in (-3.5, 3.5):
                    d.ellipse(B(x + ox - 0.8, y - 0.8, x + ox + 0.8, y + 0.8), fill=255)
    paint(img, hull * shape(rivets), 0.08, 0.6)
    paint(img, edge(hull, 1.4), INK)
    # Row of portholes, most of them lit
    for x in range(-112, 125, 26):
        lit = rng.random() > 0.2
        puff(img, cx + x, cy - 4, 7.5, 0.06, 0.14, light)
        puff(img, cx + x, cy - 4, 5.2, 0.7 if lit else 0.2, 1.0 if lit else 0.45, light)

    # Gondola hanging below on struts
    struts = shape(lambda d: [d.line(T(p), fill=255, width=2 * SS) for p in
                              ([(-40, 50), (-30, 78)], [(30, 50), (24, 78)], [(-4, 56), (-4, 78)])])
    paint(img, struts, 0.1)
    gond = shape(lambda d: d.ellipse(B(-58, 70, 52, 100), fill=255))
    part(img, gond, lambert(cx - 3, cy + 85, 1e6, 15, (0, -0.75), 0.2, 0.78))
    windows([(x, 79, x + 7, 87) for x in range(-42, 40, 14)])
    # Navigation lights: nose tip and fin tips
    for x, y in ((205, 0), (-164, -116), (-159, 102)):
        puff(img, cx + x, cy + y, 2.4, 0.95, 1.0, light)


def searchlight(img, x, y, ang, spread, length, strength):
    # Soft cone of light that fades with distance
    a0, a1 = math.radians(ang - spread), math.radians(ang + spread)
    cone = [(x, y), (x + length * math.cos(a0), y + length * math.sin(a0)),
            (x + length * math.cos(a1), y + length * math.sin(a1))]
    m = blur(shape(lambda d: d.polygon(poly(cone), fill=255)), 4)
    fade = np.clip(1 - np.hypot(XX - x, YY - y) / length, 0, 1)
    paint(img, m, 1.0, strength * fade)


def cloud_voyager():
    rng, nrng = random.Random(11), np.random.default_rng(11)
    light = (-0.5, -0.72)                                   # moonlight from upper-left
    img = sky(0.03, 0.22, 760)
    img += (noise(nrng, 3) - 0.5) * 0.04
    stars(img, rng, 300, y_max=560)
    moon(img, rng, 100, 110, 44, (0.6, -0.35))
    tex = noise(nrng, 12, 4)                                # mottling for the clouds
    cloud_bank(img, rng, (-60, 660), lambda x: 380 + 0.42 * x + 20 * math.sin(x / 45),
               90, 14, 52, 0.34, 0.95, light, tex=tex)
    airship(img, rng, 345, 395, light)
    searchlight(img, 342, 495, 66, 8, 300, 0.35)
    cloud_bank(img, rng, (-60, 660), lambda x: 715 + 18 * math.sin(x / 70) - 0.08 * x,
               45, 20, 58, 0.42, 0.98, light, depth=110, tex=tex)
    finish(img, "01-cloud-voyager.png")


# --- Scene 2: a little rocket passing a giant ringed planet -------------------

def ringed_giant():
    rng, nrng = random.Random(22), np.random.default_rng(22)
    img = sky(0.02, 0.1)
    # Faint diagonal Milky Way band made of noise
    dist = np.abs((XX - 600) * 0.6 + (YY - 0) * 0.8 - 200)   # distance from a diagonal line
    img += 0.09 * np.exp(-(dist / 110) ** 2) * noise(nrng, 6)
    stars(img, rng, 520)
    ringed_planet(img, nrng, 170, 740, 290, -17, (0.55, -0.6))
    moon(img, rng, 505, 470, 15, (0.55, -0.6), glow=False)
    moon(img, rng, 60, 300, 7, (0.55, -0.6), glow=False)
    # Curving exhaust trail behind the rocket
    trail = []
    p0, p1, p2, p3 = (392, 258), (330, 345), (250, 380), (90, 395)
    for t in np.linspace(0, 1, 60):
        x = (1 - t) ** 3 * p0[0] + 3 * (1 - t) ** 2 * t * p1[0] + 3 * (1 - t) * t ** 2 * p2[0] + t ** 3 * p3[0]
        y = (1 - t) ** 3 * p0[1] + 3 * (1 - t) ** 2 * t * p1[1] + 3 * (1 - t) * t ** 2 * p2[1] + t ** 3 * p3[1]
        trail.append((x, y, 2 + 9 * t, 1 - t))
    m = np.zeros((CH, CW), np.float32)
    for x, y, r, k in trail:   # dotted puffs that widen and fade with age
        m = np.maximum(m, k * shape(lambda d: d.ellipse(box(x - r, y - r, x + r, y + r), fill=255)))
    paint(img, blur(m, 2), 0.85, 0.7)
    rocket(img, 430, 210, 120, ang=38)
    finish(img, "02-ringed-giant.png")


# --- Scene 3: lighthouse and a parked rocket on a tiny moon -------------------

def lighthouse(img, x, ground, h, light):
    top = ground - h
    lamp = (x, top - 18)
    searchlight(img, *lamp, -22, 7, 720, 0.4)              # sweeping beam
    glow = blur(shape(lambda d: d.ellipse(box(x - 30, top - 48, x + 30, top + 12), fill=255)), 10)
    paint(img, glow, 1.0, 0.5)
    tower = shape(lambda d: d.polygon(poly([(x - 26, ground + 8), (x + 26, ground + 8), (x + 16, top), (x - 16, top)]), fill=255))
    tone = lambert(x, 0, 26, 1e6, (light[0], 0), 0.25, 0.92)
    stripes = ((YY - top) // (h / 6)) % 2 == 1                # painted bands
    part(img, tower, np.where(stripes, tone * 0.45, tone))
    part(img, shape(lambda d: d.rectangle(box(x - 25, top - 6, x + 25, top), fill=255)), 0.15)   # gallery
    paint(img, shape(lambda d: [d.line(poly([(xx, top - 15), (xx, top - 6)]), fill=255, width=SS)
                                for xx in range(int(x - 23), int(x + 24), 5)]), 0.15)          # railing
    paint(img, shape(lambda d: d.line(poly([(x - 24, top - 15), (x + 24, top - 15)]), fill=255, width=SS)), 0.15)
    part(img, shape(lambda d: d.rectangle(box(x - 11, top - 32, x + 11, top - 6), fill=255)), 0.97)  # lamp room
    paint(img, shape(lambda d: d.line(poly([(x, top - 32), (x, top - 6)]), fill=255, width=SS)), 0.3)
    part(img, shape(lambda d: d.polygon(poly([(x - 16, top - 32), (x, top - 50), (x + 16, top - 32)]), fill=255)), 0.2)
    puff(img, x, top - 52, 3, 0.4, 0.9, light)
    door = shape(lambda d: d.rounded_rectangle(box(x - 6, ground - 18, x + 6, ground + 2), radius=5 * SS, fill=255))
    part(img, door, 0.1)


def lighthouse_moon():
    rng, nrng = random.Random(33), np.random.default_rng(33)
    light = (-0.55, -0.65)
    img = sky(0.02, 0.17)
    stars(img, rng, 480, y_max=720)
    ringed_planet(img, nrng, 110, 145, 40, -24, (0.5, -0.5), flat=0.3)
    # The ground: the top of a huge cratered moon
    gx, gy, gr = 300, 1260, 570
    ground_y = lambda x: gy - math.sqrt(gr * gr - (x - gx) ** 2)
    surface = np.clip((gr - np.hypot(XX - gx, YY - gy)) * SS + 0.5, 0, 1)
    tex = noise(nrng, 8, 5)
    paint(img, surface, lambert(gx, gy, gr, gr, light, 0.12, 0.82) * (0.85 + 0.3 * tex))
    for _ in range(16):    # foreshortened craters with a lit far rim
        x = rng.uniform(-20, 620)
        y = rng.uniform(ground_y(x) + 10, 800)
        rx = rng.uniform(8, 34) * (0.6 + (y - 690) / 200)
        ry = rx * 0.32
        m = shape(lambda d: d.ellipse(box(x - rx, y - ry, x + rx, y + ry), fill=255)) * surface
        inner = shape(lambda d: d.ellipse(box(x - rx * 0.92, y - ry * 1.1, x + rx * 0.78, y + ry * 0.55), fill=255))
        paint(img, m, 0.08, 0.45)
        paint(img, np.clip(m - inner, 0, 1), 0.85, 0.6)
    paint(img, edge(surface, 1.0), 0.6, 0.5)   # bright rim where moon meets sky
    lighthouse(img, 190, ground_y(190), 190, light)
    rocket(img, 425, ground_y(425) - 0.58 * 170 - 2, 170, ang=0, flame=False, light=light)
    # A tiny flag planted between them
    fx = 318
    paint(img, shape(lambda d: d.line(poly([(fx, ground_y(fx) + 2), (fx, ground_y(fx) - 34)]), fill=255, width=SS)), 0.85)
    part(img, shape(lambda d: d.polygon(poly([(fx, ground_y(fx) - 34), (fx + 20, ground_y(fx) - 29), (fx, ground_y(fx) - 23)]), fill=255)), 0.9, 0.8)
    finish(img, "03-lighthouse-moon.png")


# --- Scene 4: a vast mothership over mountains --------------------------------

def ridge(rng, y0, amp, rough=0.55, n=9):
    # Jagged mountain line by midpoint displacement
    pts = np.zeros(2 ** n + 1)
    pts[0], pts[-1] = rng.uniform(-1, 1), rng.uniform(-1, 1)
    step, scale = 2 ** n, 1.0
    while step > 1:
        half = step // 2
        for i in range(half, 2 ** n, step):
            pts[i] = (pts[i - half] + pts[i + half]) / 2 + rng.uniform(-1, 1) * scale
        scale *= rough
        step = half
    xs = np.linspace(-5, W + 5, len(pts))
    return [(x, y0 + amp * p) for x, p in zip(xs, pts)] + [(W + 5, H + 5), (-5, H + 5)]


def mothership():
    rng, nrng = random.Random(44), np.random.default_rng(44)
    img = sky(0.03, 0.32, 690)                                # dusk glow at the horizon
    stars(img, rng, 260, y_max=600)
    for y0, amp, tone in ((600, 60, 0.26), (650, 50, 0.15)):  # far ranges
        part(img, shape(lambda d: d.polygon(poly(ridge(rng, y0, amp)), fill=255)), tone, 0)

    # Tractor beam from the core down to the hills, with faint streaks
    cx, cy, rx, ry = 300, 40, 470, 235
    beam = shape(lambda d: d.polygon(poly([(cx - 55, cy + 30), (cx + 55, cy + 30), (cx + 130, 670), (cx - 130, 670)]), fill=255))
    fade = vgrad(cy, 670, 0.5, 0.18)
    paint(img, blur(beam, 6), 1.0, fade)
    streaks = shape(lambda d: [d.line(poly([(cx + o * 0.4, cy + 40), (cx + o, 660)]), fill=255, width=SS)
                               for o in (rng.uniform(-110, 110) for _ in range(9))])
    paint(img, blur(streaks, 1.5) * blur(beam, 6), 1.0, 0.35)
    pool = blur(shape(lambda d: d.ellipse(box(cx - 150, 640, cx + 150, 690), fill=255)), 12)
    paint(img, pool, 0.9, 0.5)
    part(img, shape(lambda d: d.polygon(poly(ridge(rng, 720, 45, 0.6)), fill=255)), 0.06, 0)  # near range

    # Underside of the ship: concentric panels, spokes, greebles and lights
    ex, ey = (XX - cx) / rx, (YY - cy) / ry
    rr = np.sqrt(ex * ex + ey * ey)
    hull = np.clip((1 - rr) * ry * SS + 0.5, 0, 1)
    base = 0.44 - 0.3 * rr + 0.05 * ((rr * 7).astype(int) % 2)
    paint(img, hull, base + (noise(nrng, 10, 3) - 0.5) * 0.06)
    for k in (0.93, 0.79, 0.63, 0.47, 0.31):                  # panel ring seams
        paint(img, np.clip(1 - np.abs(rr - k) * ry / 1.1, 0, 1) * hull, 0.05, 0.85)
    ang = np.arctan2(ey, ex)
    for k0, k1, count in ((0.31, 0.63, 24), (0.63, 0.93, 48)):  # radial seams
        f = (ang / (2 * math.pi) * count) % 1
        dist = np.minimum(f, 1 - f) * (2 * math.pi / count) * rr * ry
        band = (rr > k0) & (rr < k1)
        paint(img, np.clip(1 - dist / 0.7, 0, 1) * band * hull, 0.08, 0.6)

    def greebles(d, tone_pick):
        for _ in range(140):
            t, k = rng.uniform(0.05, math.pi - 0.05), rng.choice((0.71, 0.86, 0.55, 0.39))
            x, y = cx + rx * k * math.cos(t), cy + ry * k * math.sin(t)
            gw, gh = rng.uniform(4, 12), rng.uniform(2.5, 6)
            if rng.random() < tone_pick:
                d.rectangle(box(x - gw / 2, y - gh / 2, x + gw / 2, y + gh / 2), fill=255)
    paint(img, shape(lambda d: greebles(d, 0.5)) * hull, 0.1, 0.9)
    paint(img, shape(lambda d: greebles(d, 0.35)) * hull, 0.6, 0.8)
    lights = shape(lambda d: [d.ellipse(box(cx + rx * k * math.cos(t) - 1.6, cy + ry * k * math.sin(t) - 1.6,
                                            cx + rx * k * math.cos(t) + 1.6, cy + ry * k * math.sin(t) + 1.6), fill=255)
                              for k, step in ((0.86, 8), (0.55, 12)) for t in np.radians(np.arange(4, 180, step))])
    paint(img, blur(lights, 3), 1.0, 0.6)
    paint(img, lights, 1.0)
    paint(img, np.clip(1 - np.abs(rr - 0.985) * ry / 1.2, 0, 1), 0.55, 0.8)   # rim catching dusk light
    core = np.clip((0.17 - rr) * ry * SS + 0.5, 0, 1)
    paint(img, blur(core, 18), 1.0, 0.55)
    paint(img, core, 0.97)
    paint(img, np.clip(1 - np.abs(rr - 0.12) * ry / 1.0, 0, 1), 0.6, 0.7)
    # Two little escort saucers
    for x, y, s in ((95, 410, 1.0), (505, 345, 0.8)):
        part(img, shape(lambda d: d.ellipse(box(x - 16 * s, y - 4 * s, x + 16 * s, y + 4 * s), fill=255)), 0.12, 0.8)
        part(img, shape(lambda d: d.pieslice(box(x - 7 * s, y - 9 * s, x + 7 * s, y + 3 * s), 180, 360, fill=255)), 0.45, 0.8)
        puff(img, x, y + 5 * s, 2 * s, 0.9, 1.0, (0, -1))
    finish(img, "04-mothership.png")


# --- Scene 5: lift-off through a sea of clouds ---------------------------------

def liftoff():
    rng, nrng = random.Random(55), np.random.default_rng(55)
    light = (0.0, -0.85)
    img = sky(0.02, 0.24, 700)
    stars(img, rng, 380, y_max=600)
    moon(img, rng, 480, 120, 30, (-0.6, -0.2))
    tex = noise(nrng, 12, 4)
    cloud_bank(img, rng, (-60, 660), lambda x: 640 + 16 * math.sin(x / 50), 70, 16, 50, 0.34, 0.92, light, depth=150, tex=tex)
    # Smoke column: puffs widen and wander as they fall back toward the clouds
    nozzle = (300, 404)
    col = []
    for i in range(70):
        t = i / 69
        y = nozzle[1] + 20 + t * (650 - nozzle[1])
        r = 7 + 38 * t ** 1.3
        x = nozzle[0] + rng.gauss(0, 3 + 22 * t)
        col.append((y, x, r))
    for y, x, r in sorted(col):
        hi = 0.98 - 0.12 * (y - nozzle[1]) / 250          # brightest near the flame
        puff(img, x, y, r, 0.45, hi, light, soft=0.35, wrap=0.4, tex=tex)
    rocket(img, 300, 300, 180, ang=0)
    finish(img, "05-liftoff.png")


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    for make in (cloud_voyager, ringed_giant, lighthouse_moon, mothership, liftoff):
        make()
