#!/usr/bin/env python3
"""
Labelled comparison / contact sheet as a small JPEG (fit for docs/ in git).

  make_sheet.py OUT.jpg --cols 3 --width 1800 [--crop x0,y0,x1,y1] [--title "..."] "label=path.png" ...

`--crop` takes fractions of each image (e.g. 0,0.1,1,0.8) so close-ups of the same region line up.
Images are scaled to the same cell width; a missing file becomes a grey cell named MISSING (never silently skipped).
"""
import argparse
import os

from PIL import Image, ImageDraw, ImageFont


def font(size):
    for f in ('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 'DejaVuSans.ttf'):
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            continue
    return ImageFont.load_default()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('out')
    ap.add_argument('cells', nargs='+')
    ap.add_argument('--cols', type=int, default=3)
    ap.add_argument('--width', type=int, default=1800)
    ap.add_argument('--crop', default='')
    ap.add_argument('--title', default='')
    ap.add_argument('--quality', type=int, default=82)
    a = ap.parse_args()
    cw = a.width // a.cols
    crop = [float(v) for v in a.crop.split(',')] if a.crop else None
    tiles = []
    for c in a.cells:
        label, _, path = c.rpartition('=')  # the path is after the last '=' (labels may contain '=')
        if os.path.exists(path):
            im = Image.open(path).convert('RGB')
            if crop:
                w, h = im.size
                im = im.crop((int(crop[0] * w), int(crop[1] * h), int(crop[2] * w), int(crop[3] * h)))
        else:
            im = Image.new('RGB', (cw, cw), (60, 60, 60))
            label = f'{label} — MISSING'
        im = im.resize((cw, round(im.height * cw / im.width)), Image.LANCZOS)
        tiles.append((label, im))
    lab_h = 34
    rows = [tiles[i:i + a.cols] for i in range(0, len(tiles), a.cols)]
    row_h = [max(t[1].height for t in r) + lab_h for r in rows]
    top = 46 if a.title else 0
    sheet = Image.new('RGB', (cw * a.cols, top + sum(row_h)), (12, 12, 14))
    d = ImageDraw.Draw(sheet)
    if a.title:
        d.text((12, 10), a.title, fill=(235, 235, 235), font=font(24))
    y = top
    for r, rh in zip(rows, row_h):
        for i, (label, im) in enumerate(r):
            sheet.paste(im, (i * cw, y + lab_h))
            d.text((i * cw + 8, y + 6), label, fill=(220, 220, 220), font=font(20))
        y += rh
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    sheet.save(a.out, quality=a.quality, optimize=True)
    print(f'wrote {a.out} {sheet.size[0]}x{sheet.size[1]} {os.path.getsize(a.out) // 1024} KB')


if __name__ == '__main__':
    main()
