# Brand assets

This directory holds the README banner for Blood Meridian, in a dark and a light
variant:

| File | Use |
| --- | --- |
| `blood-meridian-dark.svg` | Banner for dark themes (`prefers-color-scheme: dark`). |
| `blood-meridian-light.svg` | Banner for light themes, and the default. |
| `build_banner.py` | Script that generates both SVGs. |

Both are 1280 × 400 static SVGs: a crimson sun partly set below a low horizon,
a thin vertical meridian line through the sun's centre, and the wordmark and
tagline. The artwork is original geometry and is not derived from any book
cover.

## Colours

The two variants share one accent and differ only in ground and ink:

| Role | Dark | Light |
| --- | --- | --- |
| Ground | `#0e0e10` | `#f4f1ea` |
| Wordmark and meridian | `#ece7dc` | `#16151a` |
| Tagline | `#a9a49a` | `#57534c` |
| Horizon | `#57544e` | `#b3ab9c` |
| Sun (accent) | `#d4152b` | `#d4152b` |

## Type

The text is set in **Crimson Pro**, by the Crimson Pro Project Authors, licensed
under the [SIL Open Font License 1.1](https://openfontlicense.org/). The
wordmark uses weight 600 with 0.14 em letter-spacing; the tagline uses weight
400. Both are sized to fill the same text column.

All text is converted to SVG paths, because GitHub serves SVGs through `<img>`,
where web fonts do not load. The files therefore contain no `<text>`, no
external references, no scripts, and no raster images. The font is not
committed.

## Regenerate the banners

The script shapes the text with HarfBuzz (`uharfbuzz`), instances the variable
font with `fontTools`, and writes each glyph outline as a path with one decimal
place of precision.

To regenerate both SVGs, run the following from any directory outside the repo:

```sh
T="$(mktemp -d)"
python3 -m pip install --target "$T/lib" fonttools uharfbuzz
mkdir "$T/font"
curl -sSLf -o "$T/font/CrimsonPro.ttf" \
  'https://github.com/google/fonts/raw/main/ofl/crimsonpro/CrimsonPro%5Bwght%5D.ttf'
cd "$T" && PYTHONPATH="$T/lib" python3 -P -s \
  /path/to/blood-meridian/docs/brand/build_banner.py "$T/font/CrimsonPro.ttf"
```

The banners were built with fontTools 4.69.1, uharfbuzz 0.57.0, and the
`CrimsonPro[wght].ttf` from `google/fonts` with SHA-256
`16aa9fb7300a93637da51fac03a071b2ff08b6bbf65f99c794c25f040b58af6a`. Layout
constants (sun size, horizon height, text column, weights) sit at the top of
`build_banner.py`.

To preview a variant, render it to PNG:

```sh
rsvg-convert -w 1280 docs/brand/blood-meridian-dark.svg -o dark.png
```
