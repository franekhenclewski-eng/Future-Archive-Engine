/**
 * What `body.build` produces, measured on generated bodies (decision D6). docs/character-system/BUILD_CALIBRATION.md.
 */
import { describe, expect, it } from 'vitest';
import { BODY_PROVIDERS, BUILD_CALIBRATION, buildMeasures, bodyRequest, parseCharacterSpec } from '../src/engines/character/system/index.js';
import fs from 'node:fs';

describe('build calibration (D6)', () => {
  it('is recorded for the current generator', () => {
    const p = BODY_PROVIDERS['mh-skeletal']!;
    expect(BUILD_CALIBRATION.generator).toBe(`${p.id}@${p.version}`);
  });

  it('is increasing and close to linear in both BMI and waist-to-height', () => {
    const pts = BUILD_CALIBRATION.points;
    for (let i = 1; i < pts.length; i++) {
      expect(pts[i]!.bmi).toBeGreaterThan(pts[i - 1]!.bmi);
      expect(pts[i]!.waistToHeight).toBeGreaterThan(pts[i - 1]!.waistToHeight);
    }
    // the straight line through the ends is within 0.15 BMI and 0.01 waist-to-height of every point
    const a = pts[0]!;
    const z = pts[pts.length - 1]!;
    for (const p of pts) {
      expect(Math.abs(a.bmi + p.build * (z.bmi - a.bmi) - p.bmi)).toBeLessThan(0.15);
      expect(Math.abs(a.waistToHeight + p.build * (z.waistToHeight - a.waistToHeight) - p.waistToHeight)).toBeLessThan(0.01);
    }
  });

  it('interpolates the measured points and scales BMI, not waist-to-height, with height', () => {
    expect(buildMeasures(0.5)).toEqual({ bmi: 21.47, waistToHeight: 0.427 });
    expect(Math.abs(buildMeasures(0.625).bmi - (21.47 + 22.54) / 2)).toBeLessThanOrEqual(0.006);
    const tall = buildMeasures(0.5, 1.93);
    expect(tall.waistToHeight).toBe(0.427);
    expect(tall.bmi).toBeCloseTo(23.68, 1); // measured on the 1.93 m calibration body: 23.68
    expect(buildMeasures(-1)).toEqual(buildMeasures(0));
    expect(buildMeasures(2)).toEqual(buildMeasures(1));
  });

  it('leaves the generator request unchanged: build is still the weight value it was', () => {
    const spec = parseCharacterSpec(JSON.parse(fs.readFileSync('config/characters/e2e/e2e-02-tall-heavy.json', 'utf8')));
    expect(bodyRequest(spec, { skeletalForm: 1 }).macro.weight).toBe(spec.body.build);
  });
});
