"""Turns font files (and logos) into the outline data three.js extrudes into the 3D text on the home page.

three.js cannot read a .ttf directly. Its FontLoader wants each letter's outline written out as a
list of drawing steps ("typeface" JSON). This script writes that list, and only for the characters
the page can use, which keeps each file small.

Needs fontTools (pip install fonttools). Run:

    python scripts/fonts/build_world_fonts.py <folder with the Fraunces .ttf files> public/world/fonts

The folder must hold static (not variable) cuts named as in FONTS below. They can be downloaded from
Google Fonts: text optical size (opsz 9) for the three small cuts, since it keeps thin strokes sturdy.

Company logos in scripts/fonts/logos are written out the same way, as a "font" called logo.json in
which each logo is one letter (see LOGOS). The page can then build a logo exactly like a letter.
"""

import json
import re
import sys
from pathlib import Path

from fontTools.pens.basePen import BasePen
from fontTools.pens.transformPen import TransformPen
from fontTools.svgLib.path import parse_path
from fontTools.ttLib import TTFont

# Output name -> (source file, whether visitors can type in this cut).
FONTS = {
    "heading": ("Fraunces-Black.ttf", True),
    "text": ("Fraunces-500.ttf", True),
    "strong": ("Fraunces-700.ttf", False),
    "italic": ("Fraunces-500-Italic.ttf", False),
}

# Letter in logo.json -> file in scripts/fonts/logos.
LOGOS = {"r": "revolut.svg"}

# Printable ASCII plus the few extras the copy uses (curly quotes, degree sign, dashes).
CHARACTERS = [chr(c) for c in range(32, 127)] + list("‘’“”°–—é")
# Accented Latin letters, only for the cuts the contact form shows typed text in. Without them
# a visitor called José or Łukasz would see question marks where their name should be.
ACCENTED = [chr(c) for c in range(0xA1, 0x180)]

# three.js treats this many units as one em, whatever the font itself uses.
RESOLUTION = 1000


def signed_area(corners):
    """Positive when the points run anticlockwise, negative when they run clockwise."""
    return sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(corners, corners[1:] + corners[:1])) / 2


def reverse(loop):
    """The same loop, drawn the other way round."""
    corners, segments = loop
    return corners[::-1], [(letter, controls[::-1]) for letter, controls in segments[::-1]]


def inside(point, corners):
    """True when the point is inside the shape with these corners (curves are treated as straight lines)."""
    x, y = point
    hit = False
    for (x0, y0), (x1, y1) in zip(corners, corners[1:] + corners[:1]):
        if (y0 > y) != (y1 > y) and x < x0 + (y - y0) * (x1 - x0) / (y1 - y0):
            hit = not hit
    return hit


class OutlinePen(BasePen):
    """Collects a glyph's outline, one closed loop at a time, as the drawing steps three.js expects."""

    def __init__(self, glyph_set, scale):
        super().__init__(glyph_set)
        self.scale = scale
        # Each loop is a list of points it passes through, and a list of segments between them.
        # A segment is (letter, control points): "l" straight, "q" one control point, "b" two.
        self.loops = []

    def _xy(self, point):
        return round(point[0] * self.scale), round(point[1] * self.scale)

    def _add(self, letter, controls, end):
        corners, segments = self.loops[-1]
        corners.append(self._xy(end))
        segments.append((letter, [self._xy(point) for point in controls]))

    def _moveTo(self, point):
        self.loops.append(([self._xy(point)], []))

    def _lineTo(self, point):
        self._add("l", [], point)

    def _qCurveToOne(self, control, end):
        self._add("q", [control], end)

    def _curveToOne(self, control_a, control_b, end):
        self._add("b", [control_a, control_b], end)

    def outline(self, even_odd=False):
        """All loops as one string of steps, in the order and direction three.js can make sense of.

        three.js decides what is solid and what is a hole (the inside of an "o") purely from which way
        round each loop runs, and it expects the solid parts to come first. Most glyphs already run
        the expected way, solid parts clockwise. A few are stored mirrored, the "g" of this font
        among them, and come out as a broken scrap unless every loop in them is turned around.
        """
        loops = self.loops
        if even_odd:
            # Logos drawn with the "even-odd" rule do not care which way a loop runs: a loop is a hole
            # simply because it sits inside another one. So count how many loops each one is inside,
            # and turn it to run the way three.js expects for a solid part or a hole.
            turned = []
            for i, loop in enumerate(loops):
                depth = sum(1 for j, other in enumerate(loops) if j != i and inside(loop[0][0], other[0]))
                hole = depth % 2 == 1
                turned.append(reverse(loop) if (signed_area(loop[0]) > 0) != hole else loop)
            loops = turned
        else:
            # The biggest loop of a glyph is always a solid part, so its direction tells us which way the glyph runs.
            biggest = max(loops, key=lambda loop: abs(signed_area(loop[0])))
            if signed_area(biggest[0]) > 0:
                loops = [reverse(loop) for loop in loops]
        # Solid parts (clockwise) first, holes after. The sort keeps everything else in its original order.
        loops = sorted(loops, key=lambda loop: signed_area(loop[0]) > 0)

        steps = []
        for corners, segments in loops:
            steps.append("m %d %d" % corners[0])
            for (letter, controls), end in zip(segments, corners[1:]):
                # three.js reads the end point first and the control points after it.
                steps.append(letter + "".join(" %d %d" % point for point in [end] + controls))
        return " ".join(steps)


def convert(path, characters):
    font = TTFont(path)
    scale = RESOLUTION / font["head"].unitsPerEm
    glyph_set = font.getGlyphSet()
    cmap = font.getBestCmap()
    metrics = font["hmtx"].metrics

    glyphs = {}
    for character in characters:
        name = cmap.get(ord(character))
        if name is None:
            continue
        pen = OutlinePen(glyph_set, scale)
        glyph_set[name].draw(pen)
        glyph = {"ha": round(metrics[name][0] * scale)}
        if pen.loops:
            glyph["o"] = pen.outline()
        glyphs[character] = glyph

    head, hhea, post = font["head"], font["hhea"], font["post"]
    return {
        "glyphs": glyphs,
        "familyName": font["name"].getDebugName(1),
        "ascender": round(hhea.ascent * scale),
        "descender": round(hhea.descent * scale),
        "underlinePosition": round(post.underlinePosition * scale),
        "underlineThickness": round(post.underlineThickness * scale),
        "boundingBox": {
            "xMin": round(head.xMin * scale),
            "yMin": round(head.yMin * scale),
            "xMax": round(head.xMax * scale),
            "yMax": round(head.yMax * scale),
        },
        "resolution": RESOLUTION,
    }


def convert_logos(folder):
    """Every logo as one letter of a made-up font, one em tall and sitting on the baseline."""
    glyphs = {}
    for character, filename in LOGOS.items():
        svg = (folder / filename).read_text(encoding="utf-8")
        _, _, width, height = (float(v) for v in re.search(r'viewBox="([^"]+)"', svg).group(1).split())
        scale = RESOLUTION / height
        pen = OutlinePen(None, 1)
        # SVG measures downwards from the top, fonts upwards from the baseline, so the drawing is flipped.
        flipped = TransformPen(pen, (scale, 0, 0, -scale, 0, RESOLUTION))
        for d in re.findall(r'<path[^>]*\sd="([^"]+)"', svg):
            parse_path(d, flipped)
        glyphs[character] = {"ha": round(width * scale), "o": pen.outline(even_odd=True)}
    return {
        "glyphs": glyphs,
        "familyName": "Logos",
        "ascender": RESOLUTION,
        "descender": 0,
        "underlinePosition": 0,
        "underlineThickness": 0,
        "boundingBox": {"xMin": 0, "yMin": 0, "xMax": RESOLUTION, "yMax": RESOLUTION},
        "resolution": RESOLUTION,
    }


def write(out, data):
    out.write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print("%s: %d glyphs, %d KB" % (out, len(data["glyphs"]), out.stat().st_size // 1024))


def main():
    source, target = Path(sys.argv[1]), Path(sys.argv[2])
    target.mkdir(parents=True, exist_ok=True)
    for name, (filename, typed) in FONTS.items():
        write(target / (name + ".json"), convert(source / filename, CHARACTERS + (ACCENTED if typed else [])))
    write(target / "logo.json", convert_logos(Path(__file__).parent / "logos"))


if __name__ == "__main__":
    main()
