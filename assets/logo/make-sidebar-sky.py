# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==13.0.0", "numpy==2.5.5"]
# ///
"""Cuts the web app sidebar's sky from the logo's source photo.

Run from the repo root:
    uv run assets/logo/make-sidebar-sky.py

Downloads the full photo from Unsplash and writes sidebar-sky.jpg next to this file.
"""

import io
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

HERE = Path(__file__).parent
# The full-size file behind https://unsplash.com/photos/iBZEei_i0WU. The download link on that
# page sends urllib to a bot check, so the script asks the image host directly.
PHOTO_URL = "https://images.unsplash.com/photo-1787617512598-525c6c507342?fm=jpg&q=85"
# A full-width band of the 4240 x 5660 photo: clouds on the left, open blue sky on the right.
CROP = (0, 1800, 4240, 2860)
# Twice a 384 x 96 px band, so on a 2x screen each pixel of grain is 1 screen pixel.
SIZE = (768, 192)
# Smooths away the photo's own grain and compression blotches while the cloud shapes stay.
BLUR = 3
# Even film grain laid over the smoothed sky, as a brightness standard deviation out of 255.
GRAIN = 3

with urllib.request.urlopen(PHOTO_URL) as response:
    photo = Image.open(io.BytesIO(response.read())).convert("RGB")
sky = photo.crop(CROP).resize(SIZE, Image.LANCZOS).filter(ImageFilter.GaussianBlur(BLUR))
# The grain is make-logo.py's: brightness noise softened with its 4 neighbors.
raw = np.pad(np.random.default_rng(7).normal(0, 1, (SIZE[1], SIZE[0])), 1, mode="reflect")
grain = raw[1:-1, 1:-1] * 0.5 + (raw[:-2, 1:-1] + raw[2:, 1:-1] + raw[1:-1, :-2] + raw[1:-1, 2:]) * 0.125
grain = grain / grain.std() * GRAIN
noisy = np.clip(np.asarray(sky).astype(float) + grain[..., None], 0, 255).astype(np.uint8)
# Full color resolution keeps the grain from smearing.
Image.fromarray(noisy).save(HERE / "sidebar-sky.jpg", quality=92, subsampling=0, optimize=True)
