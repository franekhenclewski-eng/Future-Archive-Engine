/**
 * Image-size rule for documentation (docs/ASSET_STRATEGY.md, "Images in docs/"): every tracked JPEG or PNG under the
 * docs folder is at most 300 KiB = 307,200 bytes. Four sheets added before the rule covered every image there are
 * allowlisted by name, each with a reason; an entry that no longer matches an oversized tracked image fails, so the
 * list can only shrink.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

/** 300 KiB. */
export const DOC_IMAGE_MAX_BYTES = 300 * 1024;

const D = 'docs';
const IMAGE = /\.(?:jpe?g|png)$/i;

const LEGACY = 'iteration-2 sheet of 2026-12-04, shown in character-visual/06-iteration-2.md; added before the rule covered every image here';

/** Tracked images allowed over the limit: path → reason. Never add to it; make the new sheet smaller instead. */
export const DOC_IMAGE_ALLOW: Readonly<Record<string, string>> = {
  [`${D}/character-visual/motion-sheet-iter2.jpg`]: LEGACY,
  [`${D}/character-visual/walk-4view-iter2.jpg`]: LEGACY,
  [`${D}/character-visual/engine-benchmark-A.jpg`]: LEGACY,
  [`${D}/character-visual/comparison-iter2.jpg`]: LEGACY,
};

export interface ImageEntry {
  path: string;
  bytes: number;
}

/** Is this repository path an image under the docs folder? */
export const isDocImage = (p: string) => p.startsWith(`${D}/`) && IMAGE.test(p);

/** Every violation of the rule, as readable lines; empty when the rule holds. */
export function imageSizeProblems(images: readonly ImageEntry[], allow: Readonly<Record<string, string>>, max = DOC_IMAGE_MAX_BYTES): string[] {
  const out: string[] = [];
  const oversized = new Set<string>();
  for (const { path, bytes } of images) {
    if (!isDocImage(path) || bytes <= max) continue;
    oversized.add(path);
    if (!(path in allow)) out.push(`${path}: ${bytes} bytes is over ${max} (300 KiB); make the sheet smaller`);
  }
  for (const [path, reason] of Object.entries(allow)) {
    if (!oversized.has(path)) out.push(`${path}: allowlisted, but it is not an oversized tracked image under ${D}/; remove the entry`);
    if (!reason.trim()) out.push(`${path}: allowlist entry without a reason`);
  }
  return out;
}

function trackedDocImages(): ImageEntry[] {
  return execFileSync('git', ['ls-files', '--', `${D}/`], { encoding: 'utf8' })
    .split('\n')
    .filter(isDocImage)
    .map((path) => ({ path, bytes: fs.statSync(path).size }));
}

describe('docs images', () => {
  it('every tracked image under docs/ is at most 300 KiB, except the allowlisted legacy sheets', () => {
    const images = trackedDocImages();
    expect(images.length).toBeGreaterThan(50); // guards against an empty listing passing silently
    expect(imageSizeProblems(images, DOC_IMAGE_ALLOW)).toEqual([]);
  });

  it('the rule itself: limit inclusive, unlisted oversized images and stale or empty entries flagged', () => {
    const images: ImageEntry[] = [
      { path: `${D}/ok.jpg`, bytes: 1000 },
      { path: `${D}/edge.jpg`, bytes: 307_200 },
      { path: `${D}/one-over.png`, bytes: 307_201 },
      { path: `${D}/sub/BIG.JPEG`, bytes: 500_000 },
      { path: `${D}/legacy.jpg`, bytes: 400_000 },
      { path: `${D}/shrunk.jpg`, bytes: 200_000 },
      { path: `${D}/notes.json`, bytes: 900_000 },
      { path: 'assets/fonts/huge.png', bytes: 900_000 },
    ];
    const allow = { [`${D}/legacy.jpg`]: 'older than the rule', [`${D}/shrunk.jpg`]: 'was large once', [`${D}/gone.jpg`]: 'deleted since', [`${D}/one-over.png`]: ' ' };
    const problems = imageSizeProblems(images, allow);
    expect(problems.map((p) => p.split(':')[0])).toEqual([`${D}/sub/BIG.JPEG`, `${D}/shrunk.jpg`, `${D}/gone.jpg`, `${D}/one-over.png`]);
    expect(problems.join('\n')).toContain('one-over.png: allowlist entry without a reason');
    // with no allowlist, exactly the three oversized docs images are reported (one byte over counts; JSON and non-docs files do not)
    expect(imageSizeProblems(images, {}).filter((p) => p.includes('over 307200'))).toHaveLength(3);
  });
});
