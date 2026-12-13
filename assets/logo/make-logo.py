# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==13.0.0", "numpy==2.5.5"]
# ///
"""Draws Ciel's logo: a sun made of square pixels over a blurred, grainy sunset sky.

Run from the repo root:
    uv run assets/logo/make-logo.py

Reads sky-crop.png next to this file. Next to it, writes ciel-logo.png, one
ciel-logo-<size>.png per small icon size, the macOS app icon ciel-logo-macos.png, the Windows
app icon ciel-logo.ico, the sun alone as ciel-sun.svg and ciel-sun.png, and the web app's
small suns as ciel-sun-<size>.svg and ciel-sun-<size>@2x.svg.
Also writes ../icon.svg and the web app's icons in apps/web/public.
Every random step has a fixed seed, so a rerun gives the same logo.
"""

import base64
import io
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).parent
WEB_PUBLIC = HERE.parent.parent / "apps" / "web" / "public"
SIZE = 1024
# The sun is drawn on a CELLS x CELLS grid of square pixels. CELLS must divide SIZE, or the
# PNG's grid stops short of the edge and the sun no longer lines up with the sky and the SVG.
CELLS = 64
# The sun's radius as a share of the icon's width.
SUN_RADIUS = 0.36
# Icon sizes below CELLS px cannot show that grid, so each gets its own sun on a grid where
# 1 cell is 1 screen pixel. 20, 30, 36, 40 and 60 are the sizes Windows asks for at higher
# display scaling; it blurs the next larger file when one is missing.
SMALL_SIZES = (16, 20, 24, 30, 32, 36, 40, 48, 60)
# The web app shows the sun alone on these grids, with 1 cell per CSS pixel. The sun on a grid of 18
# fills 13 px and the one on 26 fills 19 px. A 2x screen gets the sun on a grid twice as fine, with
# 1 cell per screen pixel.
WEB_SUN_GRIDS = (18, 26)
# The Windows icon's sizes made from the big logo, after the small files.
ICO_LARGE_SIZES = (64, 96, 128, 256)
# macOS draws an app icon as a rounded square of 824 px on a 1024 px canvas, with clear space around.
MACOS_ICON_SIZE = 824
CORNER = 0.225  # corner radius as a share of the icon's width
BLUR = 10
GRAIN = 11
# 0 gives the regular checker pattern of ordered dithering, 1 a fully irregular one.
PATTERN_NOISE = 0.35
BAYER = np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]])


def background():
    """The sky crop, enlarged, blurred, and covered in film grain."""
    img = Image.open(HERE / "sky-crop.png").convert("RGB").resize((SIZE, SIZE), Image.LANCZOS)
    img = img.filter(ImageFilter.GaussianBlur(BLUR))
    # Grain is brightness noise, softened with its 4 neighbors so it looks like photo grain.
    raw = np.pad(np.random.default_rng(7).normal(0, 1, (SIZE, SIZE)), 1, mode="reflect")
    grain = raw[1:-1, 1:-1] * 0.5 + (raw[:-2, 1:-1] + raw[2:, 1:-1] + raw[1:-1, :-2] + raw[1:-1, 2:]) * 0.125
    grain = grain / grain.std() * GRAIN
    noisy = np.asarray(img).astype(float) + grain[..., None]
    return Image.fromarray(np.clip(noisy, 0, 255).astype(np.uint8))


def rank(values):
    """Replaces each value with its rank, scaled to 0..1, so the values spread evenly."""
    return (values.ravel().argsort().argsort().reshape(values.shape) + 0.5) / values.size


def sun_cells(cells):
    """Which cells of a `cells` x `cells` grid are lit. The sun is solid at the top right and
    thins out toward the bottom left. A cell is lit when the sun's brightness there beats the
    cell's threshold."""
    y, x = ((np.mgrid[0:cells, 0:cells] + 0.5) / cells - 0.5) / SUN_RADIUS
    brightness = (x**2 + y**2 < 1) * np.clip(0.5 + (x - y) * 0.49875, 0, 1)
    ordered = (np.tile(BAYER, (-(-cells // 4),) * 2)[:cells, :cells] + 0.5) / 16
    # The irregular part is noise with its large blotches removed, so cells don't clump.
    white = np.random.default_rng(4).random((cells, cells))
    blurred = np.asarray(Image.fromarray((white * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.6))) / 255
    irregular = rank(white - blurred)
    # Mixing 2 patterns bunches the thresholds around the middle. Ranking spreads them again.
    threshold = rank((1 - PATTERN_NOISE) * ordered + PATTERN_NOISE * irregular)
    return brightness > threshold


def rounded_mask(size):
    """Alpha mask for an icon of `size` px: opaque inside the rounded corners, clear outside."""
    big = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(big).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), radius=int(size * 4 * CORNER), fill=255)
    return big.resize((size, size), Image.LANCZOS)


def write_png(bg, cells):
    """The logo at SIZE px with rounded corners, the file large app icons are made from."""
    cell = SIZE // CELLS
    img = bg.copy()
    draw = ImageDraw.Draw(img)
    for cy, cx in zip(*np.nonzero(cells)):
        draw.rectangle((cx * cell, cy * cell, (cx + 1) * cell - 1, (cy + 1) * cell - 1), fill=(255, 255, 255))
    img = img.convert("RGBA")
    img.putalpha(rounded_mask(SIZE))
    img.save(HERE / "ciel-logo.png", optimize=True)
    return img


def write_small(bg, size):
    """The logo for a `size` px icon: the sky shrunk to that size, the sun 1 pixel per cell."""
    img = bg.resize((size, size), Image.LANCZOS)
    img.paste((255, 255, 255), mask=Image.fromarray(sun_cells(size)))
    img = img.convert("RGBA")
    img.putalpha(rounded_mask(size))
    img.save(HERE / f"ciel-logo-{size}.png", optimize=True)
    return img


def sun_path(cells):
    """SVG path data for the lit cells, 1 unit per cell, with each row's runs merged."""
    runs = []
    for cy, row in enumerate(cells):
        cx = 0
        while cx < len(row):
            if not row[cx]:
                cx += 1
                continue
            start = cx
            while cx < len(row) and row[cx]:
                cx += 1
            runs.append(f"M{start} {cy}h{cx - start}v1h-{cx - start}z")
    return "".join(runs)


def write_svg(bg, cells):
    """The same logo as a small SVG: the sky as an embedded 256 px JPEG, the sun as one path.
    Keep the file at 24,555 bytes or less. T3 Code's client caches a project icon only while
    its base64 data URL fits PROJECT_FAVICON_MAX_DATA_URL_LENGTH, 32,768 characters, and
    24,555 bytes is the largest SVG that does. A larger JPEG here loses the cache."""
    jpeg = io.BytesIO()
    bg.resize((256, 256), Image.LANCZOS).save(jpeg, "JPEG", quality=85)
    radius = CELLS * CORNER
    # A flat rectangle in the sky's average color sits under the photo. A viewer that
    # refuses the embedded JPEG and draws nothing in its place shows the white sun on it.
    average = "#%02x%02x%02x" % tuple(int(v) for v in np.asarray(bg).reshape(-1, 3).mean(axis=0))
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {CELLS} {CELLS}">\n'
        f'  <clipPath id="c"><rect width="{CELLS}" height="{CELLS}" rx="{radius:g}"/></clipPath>\n'
        f'  <rect clip-path="url(#c)" width="{CELLS}" height="{CELLS}" fill="{average}"/>\n'
        f'  <image clip-path="url(#c)" width="{CELLS}" height="{CELLS}" '
        f'href="data:image/jpeg;base64,{base64.b64encode(jpeg.getvalue()).decode()}"/>\n'
        f'  <path fill="#fff" shape-rendering="crispEdges" d="{sun_path(cells)}"/>\n'
        "</svg>\n"
    )
    (HERE.parent / "icon.svg").write_text(svg, newline="\n")


def write_sun(cells):
    """The sun alone on a transparent background, in the same place as in the logo. The SVG
    takes the surrounding text color when its markup is placed inline in a page, and is black
    when loaded as an image. The PNG is white at SIZE px."""
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {CELLS} {CELLS}">\n'
        f'  <path fill="currentColor" shape-rendering="crispEdges" d="{sun_path(cells)}"/>\n'
        "</svg>\n"
    )
    (HERE / "ciel-sun.svg").write_text(svg, newline="\n")
    lit = Image.fromarray(cells).resize((SIZE, SIZE), Image.NEAREST).convert("L")
    Image.merge("LA", (Image.new("L", (SIZE, SIZE), 255), lit)).save(HERE / "ciel-sun.png", optimize=True)


def write_web_sun(grid):
    """The sun alone for the web app, white, named by its size in CSS pixels. Both files crop the
    same area, the 2x file at twice the pixels, so the app can show either one at the same CSS size."""
    fine = sun_cells(grid * 2)
    coarse = sun_cells(grid)
    # The area in coarse cells that holds every lit cell of both grids.
    fine_rows, fine_cols = np.nonzero(fine)
    rows, cols = np.nonzero(coarse)
    top, left = min(rows.min(), fine_rows.min() // 2), min(cols.min(), fine_cols.min() // 2)
    bottom = max(rows.max() + 1, -(-(fine_rows.max() + 1) // 2))
    right = max(cols.max() + 1, -(-(fine_cols.max() + 1) // 2))
    size = bottom - top
    for scale, cells, name in ((1, coarse, f"ciel-sun-{size}.svg"), (2, fine, f"ciel-sun-{size}@2x.svg")):
        cells = cells[top * scale : bottom * scale, left * scale : right * scale]
        height, width = cells.shape
        svg = (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">\n'
            f'  <path fill="#fff" shape-rendering="crispEdges" d="{sun_path(cells)}"/>\n'
            "</svg>\n"
        )
        (HERE / name).write_text(svg, newline="\n")


def write_app_icons(logo, small):
    """The desktop and web app icons. `logo` is the big logo, `small` maps each small size to
    its icon. Every size under CELLS px uses its small icon, and every larger one shrinks `logo`."""
    def large(size):
        return logo.resize((size, size), Image.LANCZOS)

    ico = [small[size] for size in SMALL_SIZES] + [large(size) for size in ICO_LARGE_SIZES]
    ico[-1].save(HERE / "ciel-logo.ico", sizes=[im.size for im in ico], append_images=ico[:-1])
    macos = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    inset = (SIZE - MACOS_ICON_SIZE) // 2
    macos.paste(large(MACOS_ICON_SIZE), (inset, inset))
    macos.save(HERE / "ciel-logo-macos.png", optimize=True)

    favicon = [small[size] for size in (16, 24, 32, 48)]
    favicon[-1].save(WEB_PUBLIC / "favicon.ico", sizes=[im.size for im in favicon], append_images=favicon[:-1])
    small[32].save(WEB_PUBLIC / "favicon-32x32.png", optimize=True)
    for name, size in (("apple-touch-icon.png", 180), ("icon-192x192.png", 192), ("icon-512x512.png", 512)):
        large(size).save(WEB_PUBLIC / name, optimize=True)


bg = background()
cells = sun_cells(CELLS)
logo = write_png(bg, cells)
write_svg(bg, cells)
write_sun(cells)
for grid in WEB_SUN_GRIDS:
    write_web_sun(grid)
small = {size: write_small(bg, size) for size in SMALL_SIZES}
write_app_icons(logo, small)
