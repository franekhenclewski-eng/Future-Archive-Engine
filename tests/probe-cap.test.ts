import { describe, expect, it } from 'vitest';
import { PROBE_CAP, probeLevels } from '../src/engines/render/runtime/probe.js';
import { resolveLook } from '../src/core/look/index.js';
import { LookSelection } from '../src/core/schema.js';

describe('environment probe cap (runtime/probe.ts)', () => {
  it('legacy mode: the exported level is the rendered level, capped', () => {
    expect(probeLevels(0.4, 0.5)).toEqual({ render: 0.2, exported: 0.2 });
    expect(probeLevels(2, 0.5, 0.8)).toEqual({ render: PROBE_CAP, exported: PROBE_CAP });
  });

  it('unoccluded mode equals legacy without an occlusion factor or below the cap', () => {
    for (const a of [0, 0.3, 1, 1.5, 3]) expect(probeLevels(a, 0.5, 1, 'unoccluded')).toEqual(probeLevels(a, 0.5));
    // 0.5 × 0.5 = 0.25; unoccluded 0.25 / 0.8 = 0.3125 < cap
    expect(probeLevels(0.5, 0.5, 0.8, 'unoccluded')).toEqual(probeLevels(0.5, 0.5, 0.8));
  });

  it('unoccluded mode: the exported level × 1/occlusion (what Cycles receives) does not depend on the factor', () => {
    // S10-like: hemisphere total 1.486 at occlusion 0.8 → unoccluded 1.8575
    const unoccluded = 1.8575;
    const cycles = (occ: number, mode: 'occluded' | 'unoccluded') => probeLevels(unoccluded * occ, 0.5, occ, mode).exported / occ;
    expect(cycles(0.8, 'unoccluded')).toBeCloseTo(PROBE_CAP, 10);
    expect(cycles(0.9, 'unoccluded')).toBeCloseTo(PROBE_CAP, 10);
    // the legacy cap grows with 1 / factor (the finding in docs/LIGHTING.md)
    expect(cycles(0.8, 'occluded')).toBeCloseTo(0.75, 10);
    expect(cycles(0.9, 'occluded')).toBeCloseTo(PROBE_CAP / 0.9, 10);
    // Three.js renders the same in both modes
    expect(probeLevels(unoccluded * 0.8, 0.5, 0.8, 'unoccluded').render).toBe(probeLevels(unoccluded * 0.8, 0.5, 0.8).render);
  });

  it('the spec field is optional, resolves into the look and needs a rig', () => {
    expect(resolveLook({ preset: 'exterior-day@1.1.0' })?.probeCap).toBeUndefined();
    expect(resolveLook({ preset: 'exterior-day@1.1.0', probeCap: 'unoccluded' })?.probeCap).toBe('unoccluded');
    expect(() => resolveLook({ grade: resolveLook({ preset: 'exterior-day@1.1.0' })!.refs.grade, probeCap: 'unoccluded' })).toThrow(/probeCap needs a lighting rig/);
  });

  it('the schema accepts only "unoccluded"', () => {
    expect(LookSelection.safeParse({ preset: 'exterior-day@1.1.0', probeCap: 'unoccluded' }).success).toBe(true);
    expect(LookSelection.safeParse({ preset: 'exterior-day@1.1.0', probeCap: 'occluded' }).success).toBe(false);
    expect(LookSelection.parse({ preset: 'exterior-day@1.1.0' })).not.toHaveProperty('probeCap');
  });
});
