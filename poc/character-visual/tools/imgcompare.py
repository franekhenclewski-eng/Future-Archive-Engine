#!/usr/bin/env python3
"""
Image comparison for render benchmarks and visual regression (numpy + Pillow only).

  imgcompare.py REFERENCE CANDIDATE [--heatmap out.png] [--json]
  imgcompare.py --regress BASELINE_DIR CANDIDATE_DIR [--threshold 0.97] [--heatmaps DIR]

Metrics on luma (Rec. 709): PSNR (dB) and SSIM (11x11 Gaussian window, sigma 1.5, the standard constants).
The candidate is resized to the reference size when they differ (so a half-resolution render can be scored against
a full-resolution reference). In --regress mode every PNG present in both directories is compared; a frame with
SSIM below the threshold is reported as CHANGED. A changed frame is not automatically a regression: the report
lists it for a person to look at (an intended improvement also changes frames).
"""
import argparse
import json
import os
import sys

import numpy as np
from PIL import Image


def luma(path, size=None):
    im = Image.open(path).convert('RGB')
    if size and im.size != size:
        im = im.resize(size, Image.LANCZOS)
    a = np.asarray(im, dtype=np.float64) / 255.0
    return 0.2126 * a[..., 0] + 0.7152 * a[..., 1] + 0.0722 * a[..., 2], im.size


def _gauss(sigma=1.5, radius=5):
    x = np.arange(-radius, radius + 1)
    k = np.exp(-(x * x) / (2 * sigma * sigma))
    return k / k.sum()


def _blur(img, k):
    # separable convolution, 'valid' region
    tmp = np.apply_along_axis(lambda r: np.convolve(r, k, mode='valid'), 1, img)
    return np.apply_along_axis(lambda c: np.convolve(c, k, mode='valid'), 0, tmp)


def ssim(a, b):
    k = _gauss()
    c1, c2 = (0.01) ** 2, (0.03) ** 2
    mu_a, mu_b = _blur(a, k), _blur(b, k)
    saa = _blur(a * a, k) - mu_a ** 2
    sbb = _blur(b * b, k) - mu_b ** 2
    sab = _blur(a * b, k) - mu_a * mu_b
    m = ((2 * mu_a * mu_b + c1) * (2 * sab + c2)) / ((mu_a ** 2 + mu_b ** 2 + c1) * (saa + sbb + c2))
    return float(m.mean()), m


def psnr(a, b):
    mse = float(np.mean((a - b) ** 2))
    return 99.0 if mse == 0 else 10 * np.log10(1.0 / mse)


def compare(ref, cand, heatmap=None, work=540):
    """Scores at a working width (default 540 px) for speed; both images are resampled to it."""
    im = Image.open(ref)
    w = min(work, im.size[0])
    size = (w, round(im.size[1] * w / im.size[0]))
    a, _ = luma(ref, size)
    b, _ = luma(cand, size)
    s, m = ssim(a, b)
    if heatmap:
        h = np.clip((1 - m) * 4, 0, 1)
        rgb = np.stack([h, h * 0.35, 1 - h], axis=-1)
        Image.fromarray((rgb * 255).astype(np.uint8)).save(heatmap)
    return {'ssim': round(s, 4), 'psnr': round(psnr(a, b), 2)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('paths', nargs='*')
    ap.add_argument('--heatmap')
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--regress', nargs=2, metavar=('BASELINE', 'CANDIDATE'))
    ap.add_argument('--threshold', type=float, default=0.97)
    ap.add_argument('--heatmaps')
    a = ap.parse_args()
    if a.regress:
        base, cand = a.regress
        names = sorted(n for n in os.listdir(base) if n.endswith('.png') and os.path.exists(os.path.join(cand, n)))
        if not names:
            print('no common frames', file=sys.stderr)
            return 2
        if a.heatmaps:
            os.makedirs(a.heatmaps, exist_ok=True)
        changed = 0
        for n in names:
            r = compare(os.path.join(base, n), os.path.join(cand, n), os.path.join(a.heatmaps, n) if a.heatmaps else None)
            flag = 'CHANGED' if r['ssim'] < a.threshold else 'same'
            changed += flag == 'CHANGED'
            print(f"{flag:8s} {n}  ssim {r['ssim']:.4f}  psnr {r['psnr']:.1f} dB")
        print(f'{changed}/{len(names)} frames changed (ssim < {a.threshold}); inspect them before accepting')
        return 0
    r = compare(a.paths[0], a.paths[1], a.heatmap)
    print(json.dumps(r) if a.json else f"ssim {r['ssim']:.4f}  psnr {r['psnr']:.2f} dB")
    return 0


if __name__ == '__main__':
    sys.exit(main())
