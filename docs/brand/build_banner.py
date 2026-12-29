"""Build the Blood Meridian README banners as text-free SVGs.

Shapes the wordmark and tagline with HarfBuzz, converts every glyph to an SVG
path with fontTools, and writes a dark and a light variant next to this file.

Usage:
    python3 -P -s build_banner.py /path/to/CrimsonPro[wght].ttf

Needs fonttools and uharfbuzz on PYTHONPATH. See README.md in this directory.
"""

import io
import sys
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

OUT = Path(__file__).resolve().parent

W, H = 1280, 400
CRIMSON = "#d4152b"

THEMES = {
    "dark": {"ground": "#0e0e10", "ink": "#ece7dc", "soft": "#a9a49a", "line": "#57544e"},
    "light": {"ground": "#f4f1ea", "ink": "#16151a", "soft": "#57534c", "line": "#b3ab9c"},
}

WORDMARK = "BLOOD MERIDIAN"
TAGLINE = "Meridian, ported to Blood. Same port, same files, a fraction of the memory."

# Layout.
HORIZON_Y = 300
SUN_X, SUN_R = 208, 124
SUN_CY = HORIZON_Y + 36  # centre below the horizon, so the sun is partly set
MERIDIAN_TOP, MERIDIAN_BOTTOM = 64, 336
TEXT_LEFT, TEXT_RIGHT = 424, 1196
WORDMARK_BASELINE = 196
TAGLINE_GAP = 52  # wordmark baseline to tagline baseline
WORDMARK_TRACKING = 0.14  # em
WORDMARK_WGHT, TAGLINE_WGHT = 600, 400


def num(x):
    s = f"{x:.1f}"
    if s.endswith(".0"):
        s = s[:-2]
    return "0" if s == "-0" else s


class Face:
    def __init__(self, path, wght):
        font = TTFont(path)
        self.tt = instancer.instantiateVariableFont(font, {"wght": wght})
        buf = io.BytesIO()
        self.tt.save(buf)
        self.hb_font = hb.Font(hb.Face(buf.getvalue()))
        self.upem = self.tt["head"].unitsPerEm
        self.glyphs = self.tt.getGlyphSet()
        self.order = self.tt.getGlyphOrder()

    def shape(self, text):
        buf = hb.Buffer()
        buf.add_str(text)
        buf.guess_segment_properties()
        hb.shape(self.hb_font, buf, {"kern": True, "liga": True})
        return [
            (self.order[i.codepoint], p.x_advance, p.x_offset, p.y_offset)
            for i, p in zip(buf.glyph_infos, buf.glyph_positions)
        ]

    def width(self, text, size, tracking=0.0):
        run = self.shape(text)
        units = sum(a for _, a, _, _ in run) + tracking * self.upem * (len(run) - 1)
        return units * size / self.upem

    def path(self, text, size, x, baseline, tracking=0.0):
        scale = size / self.upem
        pen = SVGPathPen(self.glyphs, ntos=num)
        pen_x = 0.0
        for name, adv, xo, yo in self.shape(text):
            t = (scale, 0, 0, -scale, x + (pen_x + xo) * scale, baseline - yo * scale)
            self.glyphs[name].draw(TransformPen(pen, t))
            pen_x += adv + tracking * self.upem
        return pen.getCommands()


def fit_size(face, text, width, tracking=0.0):
    return width / face.width(text, 1000, tracking) * 1000


def build(font_path):
    bold = Face(font_path, WORDMARK_WGHT)
    book = Face(font_path, TAGLINE_WGHT)

    block = TEXT_RIGHT - TEXT_LEFT
    word_size = fit_size(bold, WORDMARK, block, WORDMARK_TRACKING)
    tag_size = fit_size(book, TAGLINE, block)
    word_d = bold.path(WORDMARK, word_size, TEXT_LEFT, WORDMARK_BASELINE, WORDMARK_TRACKING)
    tag_d = book.path(TAGLINE, tag_size, TEXT_LEFT, WORDMARK_BASELINE + TAGLINE_GAP)
    print(f"wordmark {word_size:.1f}px, tagline {tag_size:.1f}px", file=sys.stderr)

    for name, c in THEMES.items():
        svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-labelledby="t d">
<title id="t">Blood Meridian</title>
<desc id="d">A crimson sun partly set below a low horizon, cut by a thin vertical meridian line, beside the words BLOOD MERIDIAN and the tagline: {TAGLINE}</desc>
<defs><clipPath id="sky"><rect width="{W}" height="{HORIZON_Y}"/></clipPath></defs>
<rect width="{W}" height="{H}" fill="{c['ground']}"/>
<line x1="0" y1="{HORIZON_Y}" x2="{W}" y2="{HORIZON_Y}" stroke="{c['line']}" stroke-width="1.5"/>
<circle cx="{SUN_X}" cy="{SUN_CY}" r="{SUN_R}" fill="{CRIMSON}" clip-path="url(#sky)"/>
<line x1="{SUN_X}" y1="{MERIDIAN_TOP}" x2="{SUN_X}" y2="{MERIDIAN_BOTTOM}" stroke="{c['ink']}" stroke-width="1.5"/>
<path fill="{c['ink']}" d="{word_d}"/>
<path fill="{c['soft']}" d="{tag_d}"/>
</svg>
"""
        out = OUT / f"blood-meridian-{name}.svg"
        out.write_text(svg)
        print(f"{out.name}: {len(svg.encode())} bytes", file=sys.stderr)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    build(sys.argv[1])
