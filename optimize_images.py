#!/usr/bin/env python3
"""optimize_images.py STATIC_DIR [CACHE_DIR]

For every large photo (PNG/JPEG over 250 KB) in STATIC_DIR, write a smaller
WebP copy next to it: same name + ".webp" (photo.png -> photo.png.webp),
at most 1600 px wide. The image render hook serves the WebP copy and keeps
the original as fallback. The original files are never changed.

CACHE_DIR (the previous static_notes/) is checked first, so unchanged images
are not converted again on every build.
"""
import os, shutil, sys
from PIL import Image

MIN_BYTES = 250_000
MAX_WIDTH = 1600

def main(root, cache=None):
    made = reused = 0
    for d, _, files in os.walk(root):
        for f in files:
            if not f.lower().endswith((".png", ".jpg", ".jpeg")):
                continue
            src = os.path.join(d, f)
            if os.path.getsize(src) < MIN_BYTES:
                continue
            dst = src + ".webp"
            old = os.path.join(cache, os.path.relpath(dst, root)) if cache else None
            if old and os.path.exists(old) and os.path.getmtime(old) >= os.path.getmtime(src):
                shutil.copy2(old, dst); reused += 1; continue
            with Image.open(src) as im:
                im = im.convert("RGBA" if im.mode in ("RGBA", "LA", "P") else "RGB")
                if im.width > MAX_WIDTH:
                    im = im.resize((MAX_WIDTH, round(im.height * MAX_WIDTH / im.width)), Image.LANCZOS)
                im.save(dst, "WEBP", quality=80, method=6)
            made += 1
    print(f"Images: {made} WebP copies made, {reused} reused")

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None)
