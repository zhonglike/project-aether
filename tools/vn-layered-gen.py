#!/usr/bin/env python3
"""Generate layered-character assets for Lin Xi from the white-background
originals: base body (full canvas, alpha-extracted), face overlays
(normal/smile/blink) restricted to a face ellipse so expression swaps
change only the face layer. Blink face draws skin-tone eyelids over the
eyes of the normal face (mechanism demo, honestly simple).
Output: samples/vn-letters-of-the-tide/art/linxi-{base,face-normal,
face-smile,face-blink}.webp
"""
import os
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.join(os.path.dirname(__file__), '..', 'samples')
ART = os.path.join(ROOT, 'vn-letters-of-the-tide', 'art')
SRC = os.path.join(ROOT, 'vn-art')

def alpha_extract(im: Image.Image) -> Image.Image:
    """Border flood-fill white keying (same approach as vn-sprite-alpha.py)."""
    im = im.convert('RGB')
    w, h = im.size
    px = im.load()
    from collections import deque
    seen = [[False] * w for _ in range(h)]
    q = deque()
    def is_white(x, y):
        r, g, b = px[x, y]
        return r > 238 and g > 238 and b > 238
    for x in range(w):
        for y in (0, h - 1):
            if is_white(x, y) and not seen[y][x]:
                seen[y][x] = True; q.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            if is_white(x, y) and not seen[y][x]:
                seen[y][x] = True; q.append((x, y))
    while q:
        x, y = q.popleft()
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx, ny = x + dx, y + dy
            if 0 <= nx < w and 0 <= ny < h and not seen[ny][nx] and is_white(nx, ny):
                seen[ny][nx] = True; q.append((nx, ny))
    out = im.convert('RGBA')
    opx = out.load()
    for y in range(h):
        for x in range(w):
            if seen[y][x]:
                opx[x, y] = (255, 255, 255, 0)
    return out

def face_layer(alpha_img: Image.Image) -> Image.Image:
    w, h = alpha_img.size
    mask = Image.new('L', (w, h), 0)
    d = ImageDraw.Draw(mask)
    cx, cy, rx, ry = int(w * 0.50), int(h * 0.155), int(w * 0.135), int(h * 0.085)
    d.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(6))
    out = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    out.paste(alpha_img, (0, 0), mask)
    return out

def blink_face(face: Image.Image) -> Image.Image:
    out = face.copy()
    w, h = out.size
    d = ImageDraw.Draw(out)
    skin = (243, 214, 196, 255)
    lash = (60, 48, 44, 255)
    for ex in (0.452, 0.548):
        cx, cy = int(w * ex), int(h * 0.152)
        rw, rh = int(w * 0.030), int(h * 0.011)
        d.ellipse([cx - rw, cy - rh, cx + rw, cy + rh], fill=skin)
        d.line([cx - rw, cy + rh // 2, cx + rw, cy + rh // 2], fill=lash, width=4)
    return out

def save(im: Image.Image, name: str) -> None:
    path = os.path.join(ART, name)
    im.save(path, 'WEBP', quality=90)
    print('wrote', path, im.size)

normal = alpha_extract(Image.open(os.path.join(SRC, 'linxi-sprite.webp')))
smile = alpha_extract(Image.open(os.path.join(SRC, 'linxi-sprite-smile.webp')))
# Downscale to match processed sprite weight (height ~1200).
def scale(im: Image.Image) -> Image.Image:
    w, h = im.size
    return im.resize((int(w * 1200 / h), 1200), Image.LANCZOS)

save(scale(normal), 'linxi-base.webp')
fn = face_layer(normal)
save(scale(fn), 'linxi-face-normal.webp')
save(scale(face_layer(smile)), 'linxi-face-smile.webp')
save(scale(blink_face(fn)), 'linxi-face-blink.webp')

# Composite proof sheet for visual check.
proof = scale(normal)
proof.alpha_composite(scale(face_layer(smile)))
proof.thumbnail((300, 600))
proof.save('/tmp/layered-proof.png')
print('proof /tmp/layered-proof.png')
