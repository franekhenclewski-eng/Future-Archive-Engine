import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PARITY_LIMITS } from '../src/engines/qc/parity.js';
import { classifyComparison, classifyMetric, limitExcess, parseKnownGaps, summariseVerdicts, type KnownParityGap } from '../src/engines/qc/parity-verdict.js';

const gap = (metric: KnownParityGap['metric'], value: number): KnownParityGap => ({
  project: 'p',
  quality: 'preview',
  shot: 'S02',
  pair: 'total',
  metric,
  value,
  run: 'r',
  cause: 'c',
  doc: 'docs/x.md',
});

describe('parity verdict categories', () => {
  it('measures the relative excess over the violated bound', () => {
    expect(limitExcess(1.0, { min: 0.8, max: 1.25 })).toBe(0);
    expect(limitExcess(1.5, { max: 1.25 })).toBeCloseTo(0.2, 9);
    expect(limitExcess(0.6, { min: 0.8 })).toBeCloseTo(0.25, 9);
    expect(limitExcess(NaN, { min: 0.8 })).toBe(Infinity);
  });

  it('tells pass, resolved, known, regression and new apart without touching the limits', () => {
    const lim = PARITY_LIMITS.luminanceRatio;
    expect(classifyMetric('luminanceRatio', 1.1, lim, undefined).category).toBe('pass');
    expect(classifyMetric('luminanceRatio', 1.1, lim, gap('luminanceRatio', 1.45)).category).toBe('resolved');
    expect(classifyMetric('luminanceRatio', 1.45, lim, gap('luminanceRatio', 1.45)).category).toBe('known');
    // within the drift (3 % of the bound: 1.45 + 0.0375)
    expect(classifyMetric('luminanceRatio', 1.48, lim, gap('luminanceRatio', 1.45)).category).toBe('known');
    // a known gap that narrows is still known while it fails
    expect(classifyMetric('luminanceRatio', 1.3, lim, gap('luminanceRatio', 1.45)).category).toBe('known');
    expect(classifyMetric('luminanceRatio', 1.6, lim, gap('luminanceRatio', 1.45)).category).toBe('regression');
    expect(classifyMetric('luminanceRatio', 1.6, lim, undefined).category).toBe('new');
    // a known brightness excess does not excuse a failure on the other side of the range
    expect(classifyMetric('luminanceRatio', 0.5, lim, gap('luminanceRatio', 1.45)).category).toBe('regression');
  });

  it('classifies a whole comparison against the gaps of its own shot and pair only', () => {
    const gaps = [gap('luminanceRatio', 1.281), gap('headLuminanceRatio', 2.17), { ...gap('colourDeltaE', 20), shot: 'S03' }];
    const v = classifyComparison(
      { project: 'p', quality: 'preview', shot: 'S02', pair: 'total' },
      { silhouetteIoU: 0.945, luminanceRatio: 1.281, headLuminanceRatio: 2.17, colourDeltaE: 13 },
      PARITY_LIMITS,
      gaps,
    );
    const by = Object.fromEntries(v.map((x) => [x.metric, x.category]));
    expect(by).toEqual({ silhouetteIoU: 'pass', luminanceRatio: 'known', colourDeltaE: 'new', headLuminanceRatio: 'known' });
    const s = summariseVerdicts(v);
    expect(s.counts).toEqual({ pass: 1, resolved: 0, known: 2, regression: 0, new: 1 });
    expect(s.acceptable).toBe(false);
    expect(summariseVerdicts(v.filter((x) => x.category !== 'new')).acceptable).toBe(true);
  });

  it('the committed known-gap list parses and names documents that exist', () => {
    const gaps = parseKnownGaps(JSON.parse(fs.readFileSync('config/parity-known.json', 'utf8')), Object.keys(PARITY_LIMITS));
    expect(gaps.length).toBeGreaterThan(0);
    for (const g of gaps) expect(fs.existsSync(g.doc.split('#')[0])).toBe(true);
    expect(() => parseKnownGaps({ gaps: [{ ...gaps[0], metric: 'nope' }] }, Object.keys(PARITY_LIMITS))).toThrow(/unknown metric/);
    expect(() => parseKnownGaps({}, [])).toThrow();
  });
});
