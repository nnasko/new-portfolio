"""Paints the six small tiling textures the /world models use, straight from code.

They are detail maps: near-white pictures of board gaps, wood grain, mortar lines and so on.
three.js multiplies them with the colours stored in each model, so one picture of planks does
for a red door, a grey deck and a brown crate alike.

Everything here is plain numpy, so it runs inside Blender's Python with nothing to install.
Pictures are painted with flat tones and hard edges, like gouache, which suits the low-poly
models and also makes the PNG files small.

Rows of the arrays run upwards (row 0 is the bottom of the picture), the same way round as UVs
in Blender, so "up" in a painting function is up on a wall.
"""

import os
import struct
import zlib

import numpy as np

SIZE = 512
NAMES = ("planks", "timber", "stone", "shingles", "plaster", "cloth")


def _noise(seed, sigma_u, sigma_v):
    """Smooth noise in -1..1 that tiles, made by blurring random values in frequency space."""
    rng = np.random.default_rng(seed)
    spectrum = np.fft.fft2(rng.standard_normal((SIZE, SIZE)))
    fv = np.fft.fftfreq(SIZE)[:, None]
    fu = np.fft.fftfreq(SIZE)[None, :]
    spectrum *= np.exp(-2 * np.pi ** 2 * ((fu * sigma_u) ** 2 + (fv * sigma_v) ** 2))
    field = np.real(np.fft.ifft2(spectrum))
    return field / np.abs(field).max()


def _steps(field, levels):
    """Snaps smooth noise to a few flat tones, which is what makes it look painted, not sprayed."""
    edges = np.linspace(-0.6, 0.6, len(levels) - 1)
    return np.asarray(levels)[np.digitize(field, edges)]


def _grid():
    v, u = np.mgrid[0:SIZE, 0:SIZE]
    return u.astype(np.float64), v.astype(np.float64)


def _wrap(distance):
    """Shortest distance round the edge of the tile, so shapes that cross it join up."""
    return (distance + SIZE / 2) % SIZE - SIZE / 2


def _tinted(tone, warmth):
    """Tone (0..1) and warmth (-1..1) to RGB. Warm pushes red up and blue down a touch."""
    rgb = np.stack([tone * (1 + 0.035 * warmth), tone, tone * (1 - 0.05 * warmth)], axis=-1)
    return np.clip(rgb, 0, 1)


def _split(rng, total, low, high):
    """Random widths between low and high that add up to exactly `total`."""
    widths = []
    while sum(widths) < total - low:
        widths.append(rng.uniform(low, high))
    widths = np.array(widths)
    return np.round(np.cumsum(widths * total / widths.sum())).astype(int)


def paint_planks(seed=1):
    """Four boards stacked up the picture, grain running along it."""
    rng = np.random.default_rng(seed)
    u, v = _grid()
    board_h = SIZE // 4
    tone = np.ones((SIZE, SIZE))
    warm = np.zeros((SIZE, SIZE))
    grain = _noise(seed + 10, 70, 3.2)
    for i in range(4):
        rows = slice(i * board_h, (i + 1) * board_h)
        # Each board is two lengths butted together, a shade apart.
        joint = rng.integers(60, SIZE - 60)
        left, right = rng.uniform(0.86, 0.99), rng.uniform(0.86, 0.99)
        tone[rows] = np.where(u[rows] < joint, left, right)
        # Mostly warm, now and then a greyer, weathered length.
        warm[rows] = np.where(u[rows] < joint, rng.uniform(-0.5, 1), rng.uniform(-0.5, 1))
        # Slide the grain along a different amount for each board, or it would run straight through them all.
        streaks = np.roll(grain, int(rng.integers(0, SIZE)), axis=1)[rows]
        tone[rows] *= _steps(streaks, [0.88, 0.95, 1.0, 1.0, 1.05])
        # A knot on some boards: a dark eye inside a paler ring.
        if rng.random() < 0.6:
            ku, kv = rng.integers(40, SIZE - 40), i * board_h + rng.integers(40, board_h - 40)
            d = np.hypot(_wrap(u - ku) / 1.7, v - kv)
            tone[(d < 15) & (d >= 8)] *= 0.86
            tone[d < 8] = 0.55
        # The butt joint, with a nail either side of it.
        local = v[rows] - i * board_h
        tone[rows][np.abs(u[rows] - joint) < 3] = 0.5
        for du in (-16, 16):
            for dv in (board_h * 0.25, board_h * 0.75):
                tone[rows][np.hypot(u[rows] - joint - du, local - dv) < 4.5] = 0.45
    # The gaps between boards: a dark groove, and the lit top edge of the board below it.
    edge = v % board_h
    tone[edge < 6] = 0.42
    lit = (edge >= board_h - 5)
    tone[lit] *= 1.06
    return _tinted(np.clip(tone, 0, 1), warm)


def paint_timber(seed=2):
    """One solid baulk of wood: long grain bands, a few drying cracks, no joints."""
    rng = np.random.default_rng(seed)
    u, v = _grid()
    tone = _steps(_noise(seed + 10, 95, 5.5), [0.82, 0.9, 0.96, 1.0, 1.0])
    tone = tone * _steps(_noise(seed + 11, 50, 2.6), [0.93, 1.0, 1.0, 1.04])
    warm = _steps(_noise(seed + 12, 120, 30), [-1.0, 0.0, 1.0])
    # Cracks: thin dark slivers that taper to a point at both ends.
    for _ in range(7):
        cu, cv, half = rng.integers(0, SIZE), rng.integers(0, SIZE), rng.uniform(45, 110)
        along = np.abs(_wrap(u - cu)) / half
        width = 3.2 * (1 - along ** 2)
        tone[(along < 1) & (np.abs(_wrap(v - cv)) < width)] = 0.5
    return _tinted(np.clip(tone, 0, 1), warm * 0.6)


def paint_stone(seed=3):
    """Coursed rubble: four rows of roughly squared blocks with mortar between them."""
    rng = np.random.default_rng(seed)
    u, v = _grid()
    tone = np.full((SIZE, SIZE), 0.5)
    warm = np.zeros((SIZE, SIZE))
    mottle = _steps(_noise(seed + 10, 13, 13), [0.88, 0.96, 1.0, 1.0, 1.05])
    tops = [0, 138, 250, 388, SIZE]
    for row in range(4):
        v0, v1 = tops[row], tops[row + 1]
        ends = _split(rng, SIZE, 84, 176)
        shift = int(rng.integers(0, SIZE))
        start = 0
        for end in ends:
            # Signed distance to a rounded rectangle, so the corners of each stone are knocked off.
            cu, cv = (start + end) / 2 + shift, (v0 + v1) / 2
            hu, hv, radius = (end - start) / 2, (v1 - v0) / 2, rng.uniform(14, 30)
            du = np.abs(_wrap(u - cu)) - (hu - radius)
            dv = np.abs(v - cv) - (hv - radius)
            dist = np.hypot(np.maximum(du, 0), np.maximum(dv, 0)) + np.minimum(np.maximum(du, dv), 0) - radius
            inside = dist < -5
            base = rng.uniform(0.74, 1.0)
            tone[inside] = base * mottle[inside]
            warm[inside] = rng.uniform(-0.7, 1)
            # Chiselled edges: light along the top and left, shade along the bottom and right.
            rim = inside & (dist > -14)
            tone[rim & ((v - cv) / hv > np.abs(_wrap(u - cu)) / hu)] = base * 1.07
            tone[rim & ((v - cv) / hv < -np.abs(_wrap(u - cu)) / hu)] = base * 0.84
            start = end
    return _tinted(np.clip(tone, 0, 1), warm)


def paint_shingles(seed=4):
    """Four rows of hand-split shingles. Each row hangs over the one below and shades the top of it."""
    rng = np.random.default_rng(seed)
    u, v = _grid()
    row_h = SIZE // 4
    tone = np.ones((SIZE, SIZE))
    warm = np.zeros((SIZE, SIZE))
    # For every column of every row: the shingle's tone, its warmth, how far its bottom edge
    # stops short of the row line, and how near the column is to the shingle's side.
    rows = []
    for _ in range(4):
        ends = _split(rng, SIZE, 66, 118)
        shift = int(rng.integers(0, SIZE))
        t, w, drop, side = (np.zeros(SIZE) for _ in range(4))
        start = 0
        for end in ends:
            cols = (np.arange(start, end) + shift) % SIZE
            t[cols] = rng.uniform(0.8, 1.0) if rng.random() > 0.12 else rng.uniform(0.66, 0.74)
            w[cols] = rng.uniform(-0.5, 1)
            drop[cols] = rng.uniform(0, 12)
            side[cols] = np.minimum(np.arange(start, end) - start, end - 1 - np.arange(start, end))
            start = end
        rows.append((t, w, drop, side))
    grain = _steps(_noise(seed + 10, 3, 60), [0.94, 1.0, 1.0, 1.04])
    for r in range(4):
        t, w, drop, side = rows[r]
        below_t, below_w, _, _ = rows[(r - 1) % 4]
        up_drop = rows[(r + 1) % 4][2]
        local = v[r * row_h:(r + 1) * row_h] - r * row_h
        band_t = np.broadcast_to(t, local.shape).copy() * grain[r * row_h:(r + 1) * row_h]
        band_w = np.broadcast_to(w, local.shape).copy()
        # The gap down each side of a shingle.
        band_t[np.broadcast_to(side, local.shape) < 3] = 0.52
        # The thick bottom edge catches the light.
        butt = (local >= drop) & (local < drop + 6)
        band_t[butt] *= 1.08
        # Under the row above: the top of this row sits in its shadow.
        shadow = local > row_h - 16 + up_drop * 0.5
        band_t[shadow] *= 0.6
        # Below this shingle's own bottom edge the row beneath shows through, deep in shade.
        gap = local < drop
        band_t[gap] = (np.broadcast_to(below_t, local.shape) * 0.5)[gap]
        band_w[gap] = np.broadcast_to(below_w, local.shape)[gap]
        tone[r * row_h:(r + 1) * row_h] = band_t
        warm[r * row_h:(r + 1) * row_h] = band_w
    return _tinted(np.clip(tone, 0, 1), warm)


def paint_plaster(seed=5):
    """Limewashed wall: big soft patches, a few hairline cracks and pits."""
    rng = np.random.default_rng(seed)
    u, v = _grid()
    patches = _noise(seed + 10, 34, 34)
    tone = _steps(patches, [0.9, 0.94, 0.97, 1.0, 1.0])
    warm = _steps(-patches, [-0.4, 0.0, 0.5, 1.0])
    for _ in range(4):
        # A crack is a wandering line: walk it one step at a time and stamp a small dot at each step.
        pu, pv = rng.uniform(0, SIZE), rng.uniform(0, SIZE)
        heading = rng.uniform(0, np.pi)
        for _ in range(int(rng.uniform(50, 110))):
            heading += rng.uniform(-0.35, 0.35)
            pu, pv = pu + np.cos(heading) * 2, pv + np.sin(heading) * 2
            tone[np.hypot(_wrap(u - pu), _wrap(v - pv)) < 2.4] = 0.74
    for _ in range(26):
        pu, pv, r = rng.uniform(0, SIZE), rng.uniform(0, SIZE), rng.uniform(3, 5.5)
        tone[np.hypot(_wrap(u - pu), _wrap(v - pv)) < r] = 0.84
    return _tinted(np.clip(tone, 0, 1), warm * 0.7)


def paint_cloth(seed=6):
    """Canvas: fine ribs along U with fainter threads across them, and broad soft folds.
    Kept faint on purpose, so a tent reads as cloth and not as tiling."""
    u, v = _grid()
    pitch = SIZE // 16
    tone = np.where(v % pitch < 4, 0.93, 0.99)
    tone = tone * np.where(u % pitch < 3, 0.975, 1.0)
    # Folds: long shapes lying along the ribs, in three flat tones.
    tone = tone * _steps(_noise(16, 110, 34), [0.93, 0.97, 1.0, 1.0, 1.03])
    return _tinted(np.clip(tone, 0, 1), _steps(_noise(17, 60, 60), [-0.4, 0.0, 0.6]))


PAINTERS = {
    "planks": paint_planks, "timber": paint_timber, "stone": paint_stone,
    "shingles": paint_shingles, "plaster": paint_plaster, "cloth": paint_cloth,
}


def _write_png(path, rgb):
    """Minimal PNG writer (8-bit RGB), so the pixels go to disk exactly as painted."""
    data = np.round(np.clip(rgb, 0, 1) * 255).astype(np.uint8)[::-1]  # PNG rows run top to bottom
    height, width, _ = data.shape
    raw = b"".join(b"\x00" + data[y].tobytes() for y in range(height))

    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)

    with open(path, "wb") as handle:
        handle.write(b"\x89PNG\r\n\x1a\n")
        handle.write(chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)))
        handle.write(chunk(b"IDAT", zlib.compress(raw, 9)))
        handle.write(chunk(b"IEND", b""))


def _linear(srgb_value):
    return np.where(srgb_value <= 0.04045, srgb_value / 12.92, ((srgb_value + 0.055) / 1.055) ** 2.4)


def write_all(folder):
    """Paints and saves every texture. Returns, for each, how much darker it makes a surface on
    average (in linear light), so the models can be brightened by the same amount to make up for it."""
    os.makedirs(folder, exist_ok=True)
    dimming = {}
    for name in NAMES:
        rgb = PAINTERS[name]()
        _write_png(os.path.join(folder, name + ".png"), rgb)
        dimming[name] = float(_linear(rgb).mean())
        print("texture", name, "mean", round(dimming[name], 3))
    return dimming
