/**
 * Delivery colour pipelines (src/core/delivery.ts, src/lib/media/encoding.ts): legacy stays byte-for-byte what every
 * earlier film used, bt709@1.0.0 is opt-in and makes the tagged BT.709 stream decode to the source colours. The
 * encode tests run the real film path with ffmpeg on the patch chart (src/lib/media/colorcheck.ts).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTimeline } from '../src/core/timeline.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { DELIVERY_COLORS, PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { buildVideoGraph } from '../src/engines/editing/compose.js';
import { validateSpec } from '../src/engines/story/validate.js';
import { deliveryColorFilter } from '../src/lib/media/encoding.js';
import { chartImage, colorTags, decodeRgb, encodeThroughDelivery, measurePatches, writeRgbPng } from '../src/lib/media/colorcheck.js';
import { clone, loadArchive001 } from './helpers.js';

describe('delivery colour: configuration', () => {
  const spec = loadArchive001();
  const tl = buildTimeline(spec);

  it('legacy adds nothing to the composition graph; bt709@1.0.0 converts the matrix before the encode format', () => {
    const def = buildVideoGraph(tl, { width: 1080, height: 1920 }).graph;
    expect(buildVideoGraph(tl, { width: 1080, height: 1920 }, undefined, 'legacy').graph).toBe(def);
    expect(def).not.toMatch(/color_matrix/);
    expect(deliveryColorFilter('legacy')).toBe('');
    const fixed = buildVideoGraph(tl, { width: 1080, height: 1920 }, undefined, 'bt709@1.0.0').graph;
    expect(fixed).toContain('scale=in_color_matrix=bt601:out_color_matrix=bt709:in_range=tv:out_range=tv');
    expect(fixed.trimEnd().endsWith(`${deliveryColorFilter('bt709@1.0.0')},format=yuv420p[vout]`)).toBe(true);
  });

  it('a spec without delivery parses as before; unknown pipelines are refused', () => {
    const raw = JSON.parse(fs.readFileSync(path.join('projects', 'archive-001-the-last-signal', 'project.json'), 'utf8'));
    expect('delivery' in raw).toBe(false);
    expect('delivery' in parseProductionSpec(raw)).toBe(false);
    expect(parseProductionSpec({ ...raw, delivery: { color: 'bt709@1.0.0' } }).delivery?.color).toBe('bt709@1.0.0');
    expect(() => parseProductionSpec({ ...raw, delivery: { color: 'bt709' } })).toThrow();
    expect(() => parseProductionSpec({ ...raw, delivery: { matrix: 'bt709' } })).toThrow();
  });

  it('the protected productions keep their pipeline; other productions may choose', () => {
    for (const id of PROTECTED_PRODUCTIONS) expect(fs.existsSync(path.join('projects', id, 'project.json')), id).toBe(true);
    for (const color of DELIVERY_COLORS) {
      const archive = clone(spec);
      archive.delivery = { color };
      expect(validateSpec(archive).filter((i) => i.severity === 'error' && /delivery\.color/.test(i.message))).toHaveLength(1);
      const other = clone(spec);
      other.id = 'archive-004-colour-test';
      other.delivery = { color };
      expect(validateSpec(other).filter((i) => /delivery\.color/.test(i.message))).toHaveLength(0);
    }
    expect(validateSpec(spec).filter((i) => /delivery\.color/.test(i.message))).toHaveLength(0);
  });
});

describe('delivery colour: encoded pixels and tags (ffmpeg)', () => {
  it('legacy shifts saturated colours under the BT.709 tag; bt709@1.0.0 decodes to the source within the 8-bit floor', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-color-'));
    try {
      const chart = chartImage();
      const png = path.join(dir, 'chart.png');
      await writeRgbPng(chart.image, png);
      const { width, height } = chart.image;
      const res: Record<string, ReturnType<typeof measurePatches>> = {};
      for (const color of DELIVERY_COLORS) {
        const enc = await encodeThroughDelivery(png, path.join(dir, 'enc'), color);
        expect(await colorTags(enc.delivery)).toMatchObject({ color_space: 'bt709', color_primaries: 'bt709', color_transfer: 'bt709', color_range: 'tv' });
        res[color] = measurePatches(await decodeRgb(enc.delivery, width, height));
      }
      const floor = measurePatches(await decodeRgb(path.join(dir, 'enc', 'intermediate.mp4'), width, height));
      const by = (c: string, n: string) => res[c].find((p) => p.name === n)!.deltaE;
      // the finding: a saturated green, a pure green, cyan
      expect(by('legacy', 'green')).toBeGreaterThan(6);
      expect(by('legacy', 'pure green')).toBeGreaterThan(12);
      expect(by('legacy', 'cyan')).toBeGreaterThan(8);
      for (const p of res['bt709@1.0.0']) {
        const f = floor.find((q) => q.name === p.name)!.deltaE;
        expect(p.deltaE, p.name).toBeLessThanOrEqual(f + 1.5); // the 8-bit 4:2:0 floor plus the YUV → YUV rounding
        expect(p.deltaE, p.name).toBeLessThan(3);
      }
      // neutral greys, white and black are the same in both (the matrices agree on Y for R = G = B)
      for (const p of res.legacy.filter((x) => x.kind === 'grey' || x.name === 'white' || x.name === 'black')) expect(p.deltaE, p.name).toBeLessThan(0.6);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
