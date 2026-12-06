import { describe, expect, it } from 'vitest';
import { falloffAdjustment, falloffs, lookIssues, referenceDistance, resolveLook, threeAttenuation } from '../src/core/look/index.js';
import { LookSelection } from '../src/core/schema.js';

const physical = falloffs.require('physical@1.0.0');
const authored = falloffs.require('authored@1.0.0');

describe('light falloff contract (src/core/look/falloff.ts)', () => {
  it('Three.js attenuation: inverse power, clamp, range window', () => {
    expect(threeAttenuation(2, 2, 0)).toBeCloseTo(0.25, 12);
    expect(threeAttenuation(0.05, 2, 0)).toBe(100); // 1 / max(d², 0.01)
    expect(threeAttenuation(4, 1.5, 8)).toBeCloseTo((1 / 8) * (1 - 1 / 16) ** 2, 12);
    expect(threeAttenuation(9, 1.5, 8)).toBe(0);
  });

  it('authored leaves every light as it is', () => {
    expect(falloffAdjustment(authored, { decay: 1.5, distance: 8 }, 3)).toEqual({ decay: 1.5, distance: 8, intensityScale: 1 });
  });

  it('physical: decay 2, no range, the same light at the reference distance', () => {
    const light = { decay: 1.5, distance: 12 };
    const d = 3;
    const adj = falloffAdjustment(physical, light, d);
    expect(adj.decay).toBe(2);
    expect(adj.distance).toBe(0);
    expect(adj.intensityScale * threeAttenuation(d, 2, 0)).toBeCloseTo(threeAttenuation(d, 1.5, 12), 12);
    // 1/d² is steeper than d^-1.5: nearer the lamp than the reference the light is now stronger, farther weaker
    expect(adj.intensityScale * threeAttenuation(1, 2, 0)).toBeGreaterThan(threeAttenuation(1, 1.5, 12));
    expect(adj.intensityScale * threeAttenuation(5, 2, 0)).toBeLessThan(threeAttenuation(5, 1.5, 12));
    // beyond the authored range the light no longer stops
    expect(adj.intensityScale * threeAttenuation(13, 2, 0)).toBeGreaterThan(0);
  });

  it('a light already physical is untouched', () => {
    expect(falloffAdjustment(physical, { decay: 2, distance: 0 }, 3)).toEqual({ decay: 2, distance: 0, intensityScale: 1 });
  });

  it('the reference distance: half the range when the subject is beyond it, at least the minimum', () => {
    expect(referenceDistance(physical, 3, 12)).toBe(3);
    expect(referenceDistance(physical, 10, 12)).toBe(6);
    expect(referenceDistance(physical, 0.1, 0)).toBe(0.5);
    // a lamp out of the subject's reach keeps its own pool instead of being switched off
    expect(falloffAdjustment(physical, { decay: 1.5, distance: 4 }, 10).intensityScale).toBeGreaterThan(0);
  });

  it('opt-in through the spec look, without a preset or rig; never in ARCHIVE', () => {
    expect(LookSelection.parse({ falloff: 'physical@1.0.0' })).toEqual({ falloff: 'physical@1.0.0' });
    expect(resolveLook({ falloff: 'physical@1.0.0' })?.falloff?.decay).toBe(2);
    expect(resolveLook({ preset: 'lab-clean@1.1.0' })?.falloff).toBeUndefined();
    expect(() => resolveLook({ falloff: 'physical@9.0.0' })).toThrow(/unknown falloff/);
    expect(lookIssues('testbed-x', { falloff: 'physical@1.0.0' }).warnings.join()).toMatch(/experimental.*physical@1\.0\.0/);
    expect(lookIssues('archive-009-x', { falloff: 'physical@1.0.0' }).errors.join()).toMatch(/not allowed in ARCHIVE/);
    expect(lookIssues('testbed-x', { falloff: 'physical@1.0.0' }).errors).toEqual([]);
  });

  it('probeCap is not read as a component reference', () => {
    const r = lookIssues('testbed-x', { preset: 'exterior-day@1.1.0', probeCap: 'unoccluded' }, [{ id: 'S01', environment: { template: 'station-exterior' } }]);
    expect(r.errors).toEqual([]);
    expect(lookIssues('archive-009-x', { preset: 'exterior-day@1.1.0', probeCap: 'unoccluded' }, [{ id: 'S01' }]).errors.join()).toMatch(/probeCap/);
  });
});
