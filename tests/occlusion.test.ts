import { describe, expect, it } from 'vitest';
import { OCCLUSION_TABLES, lookIssues, resolveAmbientOcclusion, resolveLook, tableDefaults, visibility } from '../src/core/look/index.js';
import { LookSelection } from '../src/core/schema.js';

describe('ambient occlusion calibration', () => {
  it('derives visibility from the measured ratio and the rig factor, never above 1', () => {
    expect(visibility({ shot: 'x', environment: 'e', region: 'figure', ratio: 0.4, rigOcclusion: 0.35, run: 'r' })).toBeCloseTo(0.14, 9);
    expect(visibility({ shot: 'x', environment: 'e', region: 'figure', ratio: 1.39, rigOcclusion: 0.9, run: 'r' })).toBe(1);
  });

  it('uses the median per environment, rounded, within (0, 1]', () => {
    const d = tableDefaults({
      version: '0.0.0',
      measurements: [
        { shot: 'a', environment: 'lab', region: 'figure', ratio: 0.2, rigOcclusion: 0.5, run: 'r' },
        { shot: 'b', environment: 'lab', region: 'figure', ratio: 0.4, rigOcclusion: 0.5, run: 'r' },
        { shot: 'c', environment: 'lab', region: 'frame', ratio: 1.0, rigOcclusion: 0.5, run: 'r' },
        { shot: 'd', environment: 'out', region: 'figure', ratio: 3, rigOcclusion: 0.9, run: 'r' },
      ],
    });
    expect(d).toEqual({ lab: 0.2, out: 1 });
  });

  it('every published table covers each environment once per measured shot and stays within (0, 1]', () => {
    for (const t of OCCLUSION_TABLES) {
      const shots = t.measurements.map((m) => m.shot);
      expect(new Set(shots).size).toBe(shots.length);
      for (const v of Object.values(tableDefaults(t))) expect(v > 0 && v <= 1).toBe(true);
    }
  });

  it('resolves a number, a table entry, and refuses what it cannot resolve', () => {
    expect(resolveAmbientOcclusion(0.2)).toEqual({ value: 0.2, source: 'shot' });
    const lab = resolveAmbientOcclusion('set@1.0.0', 'lab-interior');
    expect(lab.source).toBe('set@1.0.0:lab-interior');
    expect(lab.value).toBe(tableDefaults(OCCLUSION_TABLES[0])['lab-interior']);
    expect(() => resolveAmbientOcclusion('set@9.9.9', 'lab-interior')).toThrow(/no occlusion table/);
    expect(() => resolveAmbientOcclusion('set@1.0.0', 'nowhere')).toThrow(/no measurement/);
    expect(() => resolveAmbientOcclusion('set@1.0.0')).toThrow(/environment/);
    expect(() => resolveAmbientOcclusion(1.5)).toThrow();
  });

  it('the schema accepts (0, 1] and set@version only', () => {
    expect(LookSelection.safeParse({ ambientOcclusion: 0.3 }).success).toBe(true);
    expect(LookSelection.safeParse({ ambientOcclusion: 'set@1.0.0' }).success).toBe(true);
    expect(LookSelection.safeParse({ ambientOcclusion: 0 }).success).toBe(false);
    expect(LookSelection.safeParse({ ambientOcclusion: 1.2 }).success).toBe(false);
    expect(LookSelection.safeParse({ ambientOcclusion: 'lab' }).success).toBe(false);
  });

  it('replaces only the rig factor, leaves the registered rig untouched, and needs a rig', () => {
    const base = resolveLook(undefined, { lighting: 'laboratory@1.0.0' })!;
    const r = resolveLook(undefined, { lighting: 'laboratory@1.0.0', ambientOcclusion: 0.07 }, 'lab-interior')!;
    expect(r.lighting!.ambient.threejsOcclusion).toBe(0.07);
    expect(r.lighting!.lights).toEqual(base.lighting!.lights);
    expect(r.ambientOcclusion).toEqual({ value: 0.07, source: 'shot' });
    expect(resolveLook(undefined, { lighting: 'laboratory@1.0.0' })!.lighting!.ambient.threejsOcclusion).toBe(0.35);
    expect(() => resolveLook(undefined, { grade: 'cinematic-neutral@1.1.0', ambientOcclusion: 0.2 })).toThrow(/lighting rig/);
    // without the field nothing changes
    expect(base.ambientOcclusion).toBeUndefined();
  });

  it('the validator reports unresolvable values per shot and refuses the calibration in ARCHIVE productions', () => {
    const shots = [
      { id: 'S01', environment: { template: 'lab-interior' }, look: { ambientOcclusion: 'set@1.0.0' } },
      { id: 'S02', environment: { template: 'nowhere' } },
    ];
    const prod = { lighting: 'laboratory@1.0.0' };
    const ok = lookIssues('testbed-x', prod, [shots[0]]);
    expect(ok.errors).toEqual([]);
    const bad = lookIssues('testbed-x', { ...prod, ambientOcclusion: 'set@1.0.0' }, shots);
    expect(bad.errors.some((e) => e.startsWith('shot S02') && /no measurement/.test(e))).toBe(true);
    const archive = lookIssues('archive-009-x', prod, [shots[0]]);
    expect(archive.errors.some((e) => /not allowed in ARCHIVE/.test(e))).toBe(true);
  });
});
