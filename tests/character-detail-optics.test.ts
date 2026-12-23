import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { combinedTransmission, coverOptics, fresnel0, presetOptics } from '../src/engines/character-detail/optics.js';

describe('effective transmission of a cover (Part V §3, §5)', () => {
  it('uses the Fresnel reflectance at normal incidence', () => {
    expect(fresnel0(1.5)).toBeCloseTo(0.04, 6);
    expect(fresnel0(1)).toBe(0);
  });

  it('lets clear glass through almost entirely', () => {
    const c = presetOptics('glass-clear@1.0.0');
    expect(c.single).toBeCloseTo(0.96, 3);
    expect(c.double).toBeCloseTo(0.9216, 3);
  });

  it('reads the glass-visor preset as effectively opaque: metallic lobe, small transmission, dark tint', () => {
    const v = presetOptics('glass-visor@1.0.0');
    // (1 − 0.65) × 0.25 × luminance(#3a2c12) × (1 − R0(1.58)); the declared "transmission 0.25" is not what passes
    expect(v.transmission).toBe(0.25);
    expect(v.single).toBeLessThan(0.003);
    expect(v.single).toBeGreaterThan(0.002);
    expect(v.double).toBeLessThan(v.single);
  });

  it('reads a thin-sheet visor as see-through: all but the share its surface answers for passes, at both surfaces', () => {
    const v = presetOptics('glass-visor@1.1.0');
    expect(v.single).toBeCloseTo(0.94, 6);
    expect(v.double).toBeCloseTo(0.8836, 6);
    // half of a clear, non-metallic sheet: the solid half still transmits as glass does
    expect(coverOptics({ metalness: 0, transmission: 1, ior: 1.5, base: '#ffffff', opacity: 0.5 }).single).toBeCloseTo(0.98, 6);
  });

  it('accepts a bare preset id (latest version) and refuses an unknown one', () => {
    expect(presetOptics('glass-visor').preset).toBe('glass-visor@1.1.0');
    expect(() => presetOptics('glass-imaginary@1.0.0')).toThrow(/unknown material preset/);
  });

  it('is zero for an opaque metal and multiplies covers in series', () => {
    expect(coverOptics({ metalness: 1, transmission: 1, base: '#ffffff' }).single).toBe(0);
    const clear = presetOptics('glass-clear');
    expect(combinedTransmission([clear, clear])).toBeCloseTo(0.96 * 0.96, 3);
    expect(combinedTransmission([])).toBe(1);
  });

  it('evaluates both surfaces of a solid shell in full: double = single² (1.0.0 applied metalness and transmission once)', () => {
    for (const id of ['glass-clear', 'glass-tinted', 'glass-visor', 'glass-reflective', 'glass-frosted', 'glass-layered']) {
      const c = presetOptics(id);
      // both values are rounded to 4 significant digits
      expect(Math.abs(c.double - c.single * c.single) / (c.single * c.single)).toBeLessThan(2e-3);
    }
    // a half-metallic, half-transmissive white sheet: 0.5 × 0.5 × (1 − 0.04) per surface
    const h = coverOptics({ metalness: 0.5, transmission: 0.5, ior: 1.5, base: '#ffffff' });
    expect(h.single).toBeCloseTo(0.24, 6);
    expect(h.double).toBeCloseTo(0.0576, 6);
  });

  it('clamps out-of-range inputs', () => {
    const c = coverOptics({ metalness: -1, transmission: 2, base: '#ffffff' });
    expect(c.metalness).toBe(0);
    expect(c.transmission).toBe(1);
  });

  // regression: the list named bare ids, so the see-through visor hid the opaque one that helmets default to
  it('`detail optics` lists both versions of the visor', () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/detail.ts', 'optics'], { encoding: 'utf8', timeout: 60_000 });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^glass-visor@1\.0\.0 .* 0\.000005199$/m);
    expect(r.stdout).toMatch(/^glass-visor@1\.1\.0 .* 0\.8836$/m);
  }, 70_000);
});
