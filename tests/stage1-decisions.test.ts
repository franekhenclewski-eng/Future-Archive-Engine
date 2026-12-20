/**
 * Internal Stage 1 (global stage 1) decisions implemented in internal Stage 2 Part II (global stage 3): D2 (shot QC
 * blocking), D3 (bloom input clamp), D6 (qc.intentional).
 */
import { describe, expect, it } from 'vitest';
import { applyDeclarations, type Finding } from '../src/engines/qc/index.js';
import { shotQcCheck, SHOT_QC_BLOCKING } from '../src/pipeline/shot-qc.js';
import { clampBloomInput, lookIssues, resolveLook, REGISTRIES } from '../src/core/look/index.js';
import { parseProductionSpec, QC_DECLARABLE_CHECKS } from '../src/core/schema.js';
import { clone, loadArchive001 } from './helpers.js';

const finding = (over: Partial<Finding>): Finding => ({
  check: 'fireflies',
  class: 'anomaly',
  frame: 10,
  value: 5,
  limit: 1,
  unit: 'per Mpx',
  explanation: 'isolated bright pixels',
  humanReview: false,
  ...over,
});
const counts = (fs: Finding[]) => ({
  'hard-failure': fs.filter((f) => f.class === 'hard-failure').length,
  anomaly: fs.filter((f) => f.class === 'anomaly').length,
  artistic: fs.filter((f) => f.class === 'artistic').length,
  intentional: fs.filter((f) => f.class === 'intentional').length,
});
const result = (findings: Finding[]) => ({ findings, counts: counts(findings), humanReview: true, metrics: {} as never });

describe('D6: declared intentional effects', () => {
  const flare = { effect: 'lens flare', reason: 'the beacon flares the lens on purpose', checks: ['fireflies', 'clipping'] };

  it('reclassifies a matching finding, keeps its measurement and asks for review', () => {
    const fs = [finding({})];
    applyDeclarations(fs, [flare]);
    expect(fs[0].class).toBe('intentional');
    expect(fs[0].declared).toEqual({ effect: 'lens flare', reason: flare.reason, was: 'anomaly' });
    expect(fs[0].value).toBe(5);
    expect(fs[0].humanReview).toBe(true);
    expect(fs[0].explanation).toMatch(/^declared intentional \(lens flare\)/);
  });

  it('never reclassifies a hard failure', () => {
    const fs = [finding({ check: 'fireflies', class: 'hard-failure' })];
    applyDeclarations(fs, [flare]);
    expect(fs[0].class).toBe('hard-failure');
    expect(fs[0].declared).toBeUndefined();
  });

  it('matches only the named checks, frames and region', () => {
    const fs = [
      finding({ check: 'shimmer' }), // not declared
      finding({ frame: 40, lastFrame: 41 }), // outside the frames
      finding({ frame: 5, region: { x: 0.8, y: 0.8, w: 0.1, h: 0.1 } }), // outside the region
      finding({ frame: 5 }), // whole-frame finding against a local declaration: not attributable
      finding({ frame: 5, region: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 } }), // matches
    ];
    applyDeclarations(fs, [{ ...flare, frames: [0, 20], region: { x: 0, y: 0, w: 0.3, h: 0.3 } }]);
    expect(fs.map((f) => f.class)).toEqual(['anomaly', 'anomaly', 'anomaly', 'anomaly', 'intentional']);
  });

  it('the spec field is optional, strict and limited to declarable checks', () => {
    const spec = clone(loadArchive001());
    expect(spec.shots[0].qc).toBeUndefined();
    const raw = JSON.parse(JSON.stringify(spec));
    raw.shots[0].qc = { intentional: [{ effect: 'blinking beacon', reason: 'the beacon blinks in the story', checks: ['popping'], at: [0, 1.5] }] };
    expect(parseProductionSpec(raw).shots[0].qc?.intentional[0].checks).toEqual(['popping']);
    raw.shots[0].qc.intentional[0].checks = ['blank-frame'];
    expect(() => parseProductionSpec(raw)).toThrow();
    expect(QC_DECLARABLE_CHECKS).not.toContain('blank-frame');
    expect(QC_DECLARABLE_CHECKS).not.toContain('corrupt-frame');
    expect(QC_DECLARABLE_CHECKS).not.toContain('missing-texture');
  });
});

describe('D2: production QC blocks only on shot-QC hard failures', () => {
  it('a hard failure blocks production readiness and says where and why', () => {
    const c = shotQcCheck({ S01: result([]), S02: result([finding({ check: 'blank-frame', class: 'hard-failure', frame: 7, explanation: 'nothing rendered' })]) });
    expect(c.status).toBe('warn');
    expect(c.blocksProduction).toBe(true);
    expect(c.detail).toContain('S02 f7 blank-frame: nothing rendered');
  });

  it('anomalies and artistic findings never block', () => {
    const c = shotQcCheck({ S01: result([finding({}), finding({ check: 'focus', class: 'artistic' })]) });
    expect(c.status).toBe('warn');
    expect(c.blocksProduction).toBeFalsy();
  });

  it('declared intentional findings pass and are listed', () => {
    const f = finding({});
    applyDeclarations([f], [{ effect: 'lens flare', reason: 'on purpose, by design', checks: ['fireflies'] }]);
    const c = shotQcCheck({ S01: result([f]) });
    expect(c.status).toBe('pass');
    expect((c.data as { declared: unknown[] }).declared).toHaveLength(1);
  });

  it('blocking is on because criterion J is accepted, and can be read as off', () => {
    expect(SHOT_QC_BLOCKING.enabled).toBe(true);
    const c = shotQcCheck({ S01: result([finding({ class: 'hard-failure', check: 'corrupt-frame' })]) }, { enabled: false });
    expect(c.blocksProduction).toBe(false);
  });
});

describe('D3: bloom input clamp', () => {
  it('limits luminance above the ceiling, keeps hue, and leaves darker pixels alone', () => {
    expect(clampBloomInput([0.5, 0.5, 0.5], 4)).toEqual([0.5, 0.5, 0.5]);
    const out = clampBloomInput([100, 50, 10], 4);
    const l = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2];
    expect(l).toBeCloseTo(4, 6);
    expect(out[0] / out[1]).toBeCloseTo(2, 6);
    expect(clampBloomInput([100, 50, 10], 0)).toEqual([100, 50, 10]); // 0 = off
  });

  it('is opt-in: absent = no clamp; named = resolved component', () => {
    expect(resolveLook({ preset: 'rim-silhouette@1.1.0' })?.bloomClamp).toBeUndefined();
    const r = resolveLook({ preset: 'rim-silhouette@1.1.0', bloomClamp: 'glint-clamp@1.0.0' });
    expect(r?.bloomClamp?.ceiling).toBe(128);
    expect(r?.refs.bloomClamp).toBe('glint-clamp@1.0.0');
    expect(REGISTRIES.bloomClamp.require('glint-clamp@1.0.0').renderers.cycles).toBe('none');
  });

  it('is experimental: refused in ARCHIVE productions, a warning elsewhere; unknown versions are errors', () => {
    expect(lookIssues('archive-009-x', { bloomClamp: 'glint-clamp@1.0.0' }).errors.join()).toMatch(/experimental/);
    expect(lookIssues('testbed-temporal-reference', { bloomClamp: 'glint-clamp@1.0.0' }).warnings.join()).toMatch(/glint-clamp@1.0.0/);
    expect(lookIssues('testbed-temporal-reference', { bloomClamp: 'glint-clamp@9.0.0' }).errors.join()).toMatch(/not in the look library/);
  });
});
