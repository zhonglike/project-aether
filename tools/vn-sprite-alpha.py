#!/usr/bin/env python3
"""VN sprite alpha extraction: border flood-fill white keying.

Generated sprites sit on a plain white background. A global white chroma
key would eat interior whites (cream sweater, white ribbon, white tee), so
this keys only near-white pixels CONNECTED to the image border (flood
fill), then feathers the boundary and erodes one pixel to kill the white
fringe. Interior whites enclosed by line art survive.

Honest limits: soft watercolor edges that fade into the background can
leave a faint halo on dark backgrounds; very light hair strands touching
the background may thin slightly. Documented in docs/VN_REPORT.md.
"""
import sys
from collections import deque
from PIL import Image, ImageFilter
import numpy as np


def extract_alpha(src: str, dst: str) -> dict:
    img = Image.open(src).convert('RGB')
    arr = np.asarray(img).astype(np.int16)
    h, w, _ = arr.shape
    # Near-white: bright and low saturation.
    mx = arr.max(axis=2)
    mn = arr.min(axis=2)
    near_white = (mn > 235) & ((mx - mn) < 18)

    # Flood fill from border through near-white pixels.
    bg = np.zeros((h, w), dtype=bool)
    dq: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            if near_white[y, x] and not bg[y, x]:
                bg[y, x] = True
                dq.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if near_white[y, x] and not bg[y, x]:
                bg[y, x] = True
                dq.append((y, x))
    while dq:
        y, x = dq.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and near_white[ny, nx] and not bg[ny, nx]:
                bg[ny, nx] = True
                dq.append((ny, nx))

    alpha = np.where(bg, 0, 255).astype(np.uint8)
    alpha_img = Image.fromarray(alpha, 'L')
    # Erode 1px (MinFilter) to remove white fringe, then feather.
    alpha_img = alpha_img.filter(ImageFilter.MinFilter(3))
    alpha_img = alpha_img.filter(ImageFilter.GaussianBlur(0.6))

    out = img.convert('RGBA')
    out.putalpha(alpha_img)
    # Crop to content bbox with padding.
    bbox = alpha_img.getbbox()
    pad = 8
    box = (max(0, bbox[0] - pad), max(0, bbox[1] - pad),
           min(w, bbox[2] + pad), min(h, bbox[3] + pad))
    out = out.crop(box)
    out.save(dst, 'WEBP', quality=92)
    return {'src': src, 'dst': dst, 'size': out.size, 'bbox': box}


if __name__ == '__main__':
    for pair in sys.argv[1:]:
        src, dst = pair.split('=')
        print(extract_alpha(src, dst))
