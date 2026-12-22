/**
 * Renderer comparison suite (src/pipeline/renderer-comparison.ts, src/cli/renderer-compare.ts): the eighteen
 * properties of brief §4.4 as data, the summary over the tools' own reports (a missing report is "not-run", never a
 * pass), the suite's steps, the frozen limits, the effect-cost variants of bench-render, and the command end to end on
 * reused fixture runs (nothing is rendered).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { PARITY_DRIFT, PARITY_LIMITS, classifyComparison, summariseVerdicts, type KnownParityGap, type ParityMetric } from '../src/engines/qc/index.js';
import { referenceQc } from '../src/core/style.js';
import { QUALITY, QUALITY_ORDER } from '../src/engines/render/index.js';
import { REFERENCE_CATEGORIES, loadLibrary } from '../src/pipeline/reference-library.js';
import {
  KNOB_VALUES,
  RENDERER_PROPERTIES,
  SUITE_TOOLS,
  TOOL_SCRIPTS,
  benchTimes,
  benchVariants,
  expectedShots,
  identifyRun,
  parityHistoryLine,
  parseReferenceCheck,
  propertyRows,
  suiteHistoryLine,
  suiteSteps,
  summarise,
  summaryMarkdown,
  type CoverageEntry,
  type ParityPair,
  type ParityReport,
  type StepRun,
  type SuiteStep,
} from '../src/pipeline/renderer-comparison.js';

const REPO = path.join(import.meta.dirname, '..');

/** Brief §4.4, in its order. */
const BRIEF_PROPERTIES = [
  'Geometry',
  'Character proportions',
  'Skinning',
  'Materials',
  'Textures',
  'Lighting',
  'Shadows',
  'Reflections',
  'Roughness',
  'Transparency',
  'Volumetrics',
  'Hair',
  'Denoising',
  'Color management',
  'Exposure',
  'Tone mapping',
  'Output color space',
  'Image stability',
];

describe('the eighteen properties of brief §4.4', () => {
  it('are all present, in the brief order, with unique ids', () => {
    expect(RENDERER_PROPERTIES.map((p) => p.name)).toEqual(BRIEF_PROPERTIES);
    expect(new Set(RENDERER_PROPERTIES.map((p) => p.id)).size).toBe(18);
  });

  it('each has a tool that measures it, or a reason why it is not compared, and a document that exists', () => {
    for (const p of RENDERER_PROPERTIES) {
      const tools = p.measures.filter((m) => m.tool !== 'test');
      if (p.class === 'not-compared') expect(p.reason?.length ?? 0, `${p.id}: a not-compared property says why`).toBeGreaterThan(20);
      else expect(tools.length, `${p.id}: a ${p.class} property needs a measuring tool`).toBeGreaterThan(0);
      if (p.class === 'may-differ') expect(p.cause?.length ?? 0, `${p.id}: a may-differ property names its cause`).toBeGreaterThan(20);
      expect(fs.existsSync(path.join(REPO, p.doc.split('#')[0])), `${p.id}: ${p.doc}`).toBe(true);
      for (const m of p.measures) {
        if (m.tool === 'test') expect(fs.existsSync(path.join(REPO, m.file)), m.file).toBe(true);
        else expect(SUITE_TOOLS).toContain(m.tool);
        if (m.tool === 'parity') {
          expect(Object.keys(PARITY_LIMITS), `${p.id}: ${m.metric}`).toContain(m.metric);
          for (const pair of m.pairs) expect(['total', 'renderer', 'material', 'pose']).toContain(pair);
        }
        if ((m.tool === 'lookref' || m.tool === 'reference-library') && m.categories) for (const c of m.categories) expect(REFERENCE_CATEGORIES).toContain(c);
      }
    }
  });

  it('every must-match property has a gate (parity, the reference check or a test); every may-differ one the reference check', () => {
    for (const p of RENDERER_PROPERTIES) {
      const tools = p.measures.map((m) => m.tool);
      if (p.class === 'must-match')
        expect(
          tools.some((t) => t === 'parity' || t === 'reference-library' || t === 'test'),
          p.id,
        ).toBe(true);
      if (p.class === 'may-differ') expect(tools, p.id).toContain('reference-library');
    }
  });

  it('every must-match property with a parity measure includes the total pair, the one parity gates', () => {
    for (const p of RENDERER_PROPERTIES.filter((x) => x.class === 'must-match')) for (const m of p.measures) if (m.tool === 'parity') expect(m.pairs, `${p.id} ${m.metric}`).toContain('total');
  });

  it('each tool of the suite has an entry script', () => {
    for (const t of SUITE_TOOLS) expect(fs.existsSync(path.join(REPO, TOOL_SCRIPTS[t])), TOOL_SCRIPTS[t]).toBe(true);
  });
});

describe('the limits the suite reads are frozen (brief §4.4: no difference is hidden by a weaker threshold)', () => {
  it('PARITY_LIMITS, PARITY_DRIFT and the reference-check limits have their published values', () => {
    // Changing one of these is a decision with a stated reason (docs/BENCHMARKING.md rule 6): change this test with it.
    expect(PARITY_LIMITS).toEqual({
      silhouetteIoU: { min: 0.85 },
      luminanceRatio: { min: 0.8, max: 1.25 },
      colourDeltaE: { max: 12 },
      detailRatio: { min: 0.5, max: 2.0 },
      highlightDelta: { max: 0.05 },
      shadowDelta: { max: 0.1 },
      headLuminanceRatio: { min: 0.6, max: 1.6 },
      headColourDeltaE: { max: 18 },
      headDetailRatio: { min: 0.4, max: 2.5 },
    });
    expect(PARITY_DRIFT).toBe(0.03);
    expect(referenceQc).toEqual({ maxLuminanceDrift: 0.05, maxDeltaE: 2 });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// fixtures

const ALL_PASS: Record<ParityMetric, number> = {
  silhouetteIoU: 0.94,
  luminanceRatio: 1.05,
  colourDeltaE: 6,
  detailRatio: 1.1,
  highlightDelta: 0.01,
  shadowDelta: 0.02,
  headLuminanceRatio: 1.1,
  headColourDeltaE: 8,
  headDetailRatio: 1.2,
};

const gap = (shot: string, pair: string, metric: ParityMetric, value: number): KnownParityGap => ({
  project: 'testbed-hybrid-control',
  quality: 'preview',
  shot,
  pair,
  metric,
  value,
  run: 'r',
  cause: 'c',
  doc: 'docs/BENCHMARKING.md',
});

type PairInput = Partial<Record<ParityPair, Partial<Record<ParityMetric, number>> | { error: string }>>;

/** A parity report as src/cli/parity.ts writes it, its verdict made by the same functions parity's verdict() uses. */
function parityReport(project: string, shots: Record<string, PairInput>, known: KnownParityGap[] = [], opts: { noVerdict?: boolean } = {}): ParityReport {
  const report: ParityReport = { project, quality: 'preview', runId: '20990101-000000', shots: {}, software: { commit: 'abc1234' } };
  const verdictShots: NonNullable<ParityReport['verdict']>['shots'] = {};
  let acceptable = true;
  for (const [shot, pairs] of Object.entries(shots)) {
    report.shots[shot] = { frame: 30 };
    verdictShots[shot] = {};
    for (const [pair, x] of Object.entries(pairs) as Array<[ParityPair, Partial<Record<ParityMetric, number>> | { error: string }]>) {
      if ('error' in x) {
        report.shots[shot][pair] = { error: x.error as string };
        if (pair !== 'pose') verdictShots[shot][pair] = { error: x.error as string };
        if (pair === 'total') acceptable = false;
        continue;
      }
      const metrics = { ...ALL_PASS, ...x } as Record<ParityMetric, number>;
      report.shots[shot][pair] = { metrics };
      if (pair === 'pose') continue;
      const v = classifyComparison({ project, quality: 'preview', shot, pair }, metrics, PARITY_LIMITS, known);
      const s = summariseVerdicts(v);
      verdictShots[shot][pair] = { counts: s.counts, metrics: v.filter((m) => m.category !== 'pass') };
      if (pair === 'total' && !s.acceptable) acceptable = false;
    }
  }
  if (!opts.noVerdict) report.verdict = { acceptable, shots: verdictShots };
  return report;
}

const steps = suiteSteps('quick', () => ['S01', 'S02', 'S03']);
const step = (id: string): SuiteStep => steps.find((s) => s.id === id)!;

const region = (luminanceRatio: number) => ({ luminanceRatio, deltaE: 1.5, dEv: 0.1 });
const lookrefReport = {
  project: 'testbed-cinematic-reference',
  runId: '20990101-000002',
  shots: {
    S03: { renderers: { look: { frame: region(0.9), reflective: region(1.4) }, legacy: { frame: region(0.8) } } },
    S05: { renderers: { look: { frame: region(0.7), figure: region(0.9), set: region(0.6) } } },
  },
};
const COVERAGE: CoverageEntry[] = [
  { id: 'metal-glass', testbed: 'testbed-cinematic-reference', shot: 'S03', covers: ['metal', 'glass', 'lab'] },
  { id: 'emergency-smoke', testbed: 'testbed-cinematic-reference', shot: 'S05', covers: ['smoke-steam', 'high-contrast'] },
];
const baselineReport = {
  project: 'testbed-reference-suite',
  shots: { S01: { threejs: { frameMs: 900, nextFrameMs: 450, chromiumRssMb: 700 }, cycles: { buildSeconds: 40, frameSeconds: 5, nextFrameSeconds: 4.6, peakRssMb: 1300 } } },
};

/** Runs of the quick steps, every one with a passing report unless replaced. */
function quickRuns(over: Partial<Record<string, Partial<StepRun>>> = {}): StepRun[] {
  const base: Record<string, StepRun> = {
    'parity-hybrid': {
      step: step('parity-hybrid'),
      report: parityReport('testbed-hybrid-control', {
        S01: { total: {}, renderer: {}, material: {}, pose: { silhouetteIoU: 0.81 } },
        S02: { total: {}, renderer: {} },
        S03: { total: {}, renderer: {} },
      }),
      exitCode: 0,
      reused: false,
      expectedShots: ['S01', 'S02', 'S03'],
    },
    'parity-material': {
      step: step('parity-material'),
      report: parityReport('testbed-material-parity', { S01: { total: {}, renderer: {}, material: {} } }),
      exitCode: 0,
      reused: false,
      expectedShots: ['S01'],
    },
    lookref: { step: step('lookref'), report: lookrefReport, exitCode: 0, reused: false, expectedShots: ['S03', 'S05'] },
    'reference-check': { step: step('reference-check'), exitCode: 0, reused: false, output: 'metal-glass            matches\nemergency-smoke        matches\n', expectedShots: [] },
    baseline: { step: step('baseline'), report: baselineReport, exitCode: 0, reused: false, expectedShots: ['S01'] },
  };
  return Object.entries(base).map(([id, r]) => ({ ...r, ...over[id] }) as StepRun);
}

const row = (s: ReturnType<typeof summarise>, id: string) => s.rows.find((r) => r.id === id)!;

describe('summarise: the tools own verdicts, folded per property', () => {
  it('everything passing: every compared property passes or is measured, exit 0', () => {
    const s = summarise(quickRuns(), { coverage: COVERAGE });
    expect(s.verdict).toEqual({ exitCode: 0, failures: [], incomplete: [] });
    expect(s.steps.map((x) => x.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    for (const id of ['geometry', 'materials', 'textures', 'lighting', 'shadows', 'roughness', 'transparency']) expect(row(s, id).status, id).toBe('pass');
    expect(row(s, 'reflections').status).toBe('pass'); // the reference check passed; lookref values are reported
    expect(row(s, 'hair').status).toBe('not-compared');
    // the pose pair is reported, never classified
    const skin = row(s, 'skinning').measures[0].values.find((v) => v.at.endsWith('S01 pose'))!;
    expect(skin).toEqual({ at: 'testbed-hybrid-control S01 pose', value: 0.81, status: 'measured' });
    expect(s.cost).toEqual([{ shot: 'S01', threejsFrameMs: 900, threejsNextFrameMs: 450, threejsRssMb: 700, cyclesBuildS: 40, cyclesFrameS: 5, cyclesNextFrameS: 4.6, cyclesPeakRssMb: 1300 }]);
  });

  it('a recorded gap within its value is known (exit 0); beyond it a regression (exit 1); inside the limit resolved', () => {
    const known = [gap('S02', 'total', 'luminanceRatio', 1.281)];
    const withValue = (v: number) =>
      quickRuns({ 'parity-hybrid': { report: parityReport('testbed-hybrid-control', { S01: { total: {} }, S02: { total: { luminanceRatio: v } }, S03: { total: {} } }, known) } });
    let s = summarise(withValue(1.28));
    expect(row(s, 'lighting').status).toBe('known');
    expect(s.verdict.exitCode).toBe(0);
    s = summarise(withValue(1.6));
    expect(row(s, 'lighting').status).toBe('regression');
    expect(s.verdict.exitCode).toBe(1);
    expect(s.verdict.failures.join('\n')).toMatch(/parity-hybrid: S02 total luminanceRatio=1.6 regression/);
    s = summarise(withValue(1.1));
    expect(row(s, 'lighting').status).toBe('resolved');
    expect(s.verdict.exitCode).toBe(0);
  });

  it('an unexplained failure of the total pair is new and fails the suite', () => {
    const s = summarise(quickRuns({ 'parity-hybrid': { report: parityReport('testbed-hybrid-control', { S01: { total: { silhouetteIoU: 0.7 } }, S02: { total: {} }, S03: { total: {} } }) } }));
    for (const id of ['geometry', 'character-proportions', 'skinning']) expect(row(s, id).status).toBe('new');
    expect(s.verdict.exitCode).toBe(1);
  });

  it('a renderer-pair failure is shown, but only the total pair decides the exit code, as in parity itself', () => {
    const s = summarise(
      quickRuns({ 'parity-hybrid': { report: parityReport('testbed-hybrid-control', { S01: { total: {}, renderer: { shadowDelta: 0.3 } }, S02: { total: {} }, S03: { total: {} } }) } }),
    );
    expect(row(s, 'shadows').status).toBe('new');
    expect(s.verdict.exitCode).toBe(0);
  });

  it('a missing report is not-run, never a pass, and makes the run incomplete (exit 2)', () => {
    const s = summarise(quickRuns({ 'parity-hybrid': { report: undefined, error: 'the tool created no run directory (exit code 1)', exitCode: 1 } }));
    const geometry = row(s, 'geometry');
    expect(geometry.status).toBe('not-run');
    expect(geometry.measures[0].values).toContainEqual({ at: 'testbed-hybrid-control (no report)', value: null, status: 'not-run' });
    expect(s.steps[0].status).toBe('not-run');
    expect(s.verdict.exitCode).toBe(2);
    // no parity step at all: still not-run
    const none = summarise(quickRuns().filter((r) => r.step.tool !== 'parity'));
    expect(row(none, 'geometry').status).toBe('not-run');
    expect(row(none, 'shadows').status).toBe('not-run');
  });

  it('a shot the step was asked for and did not report is not-run (exit 2)', () => {
    const s = summarise(quickRuns({ 'parity-hybrid': { report: parityReport('testbed-hybrid-control', { S01: { total: {} }, S02: { total: {} } }) } }));
    expect(row(s, 'geometry').measures[0].values).toContainEqual({ at: 'testbed-hybrid-control S03', value: null, status: 'not-run' });
    expect(row(s, 'geometry').status).toBe('not-run');
    expect(s.steps[0]).toMatchObject({ status: 'incomplete', detail: ['missing shot(s): S03'] });
    expect(s.verdict.exitCode).toBe(2);
  });

  it('a comparison that errored is an error and fails the suite; a report without a verdict is incomplete', () => {
    let s = summarise(
      quickRuns({ 'parity-hybrid': { report: parityReport('testbed-hybrid-control', { S01: { total: { error: 'blender exit 1' } }, S02: { total: {} }, S03: { total: {} } }), exitCode: 1 } }),
    );
    expect(row(s, 'geometry').status).toBe('error');
    expect(s.verdict.exitCode).toBe(1);
    s = summarise(quickRuns({ 'parity-hybrid': { report: parityReport('testbed-hybrid-control', { S01: { total: {} }, S02: { total: {} }, S03: { total: {} } }, [], { noVerdict: true }) } }));
    expect(row(s, 'geometry').status).toBe('error');
    expect(s.steps[0].status).toBe('incomplete');
    expect(s.verdict.exitCode).toBe(2);
  });

  it('a tool that exits non-zero with a complete report is incomplete, not passed', () => {
    const s = summarise(quickRuns({ baseline: { exitCode: 1 } }));
    expect(s.steps.find((x) => x.id === 'baseline')!.status).toBe('incomplete');
    expect(s.verdict.exitCode).toBe(2);
  });

  it('a tool run here that was killed by a signal (no exit code) is incomplete, even with a complete report; a reused run is not', () => {
    const s = summarise(quickRuns({ baseline: { exitCode: null, signal: 'SIGKILL' }, 'parity-material': { exitCode: null, reused: true } }));
    expect(s.steps.find((x) => x.id === 'baseline')).toMatchObject({ status: 'incomplete', detail: ['ended by SIGKILL', 'the tool did not exit normally although its report looks complete'] });
    expect(s.steps.find((x) => x.id === 'parity-material')!.status).toBe('ok');
    expect(s.verdict.exitCode).toBe(2);
  });

  it('a CHANGED reference scene fails the suite, in the properties whose region and metric changed', () => {
    const output = ['metal-glass            CHANGED', '   cycles reflective luminance: 0.2 → 0.3 (limit 0.05)', 'emergency-smoke        matches', ''].join('\n');
    const s = summarise(quickRuns({ 'reference-check': { output, exitCode: 1 } }), { coverage: COVERAGE });
    expect(s.verdict.exitCode).toBe(1);
    expect(s.verdict.failures).toEqual(['reference-check: metal-glass CHANGED: cycles reflective luminance 0.2 → 0.3']);
    expect(row(s, 'reflections').status).toBe('changed');
    expect(row(s, 'transparency').status).toBe('changed'); // the glass scene, reflective region
    expect(row(s, 'lighting').status).toBe('pass'); // figure and set did not change
    expect(row(s, 'color-management').status).toBe('pass'); // only luminance changed, not ΔE
  });

  it('a scene the run did not measure leaves the suite incomplete, and its properties not-run', () => {
    const output = ['metal-glass            not measured', '   cycles reflective luminance: 0.2 → not measured (limit 0.05)', 'emergency-smoke        matches', ''].join('\n');
    const s = summarise(quickRuns({ 'reference-check': { output, exitCode: 1 } }), { coverage: COVERAGE });
    expect(s.verdict.exitCode).toBe(2);
    expect(s.verdict.incomplete).toEqual(['reference-check: metal-glass not measured: cycles reflective luminance 0.2 → not measured']);
    expect(row(s, 'reflections').status).toBe('not-run');
    expect(row(s, 'lighting').status).toBe('pass');
    // next to a scene that did change, the failure outranks it and both are named
    const both = summarise(
      quickRuns({
        'reference-check': { output: output.replace('emergency-smoke        matches', 'emergency-smoke        CHANGED\n   threejs figure luminance: 0.1 → 0.3 (limit 0.05)'), exitCode: 1 },
      }),
    );
    expect(both.verdict.failures).toEqual([
      'reference-check: emergency-smoke CHANGED: threejs figure luminance 0.1 → 0.3',
      'reference-check: metal-glass not measured: cycles reflective luminance 0.2 → not measured',
    ]);
  });

  it('a scene whose recorded reference has none of the regions of a property is no pass for it', () => {
    // metal-glass (S03) has no character: its reference records frame and reflective only (testbeds/reference-library.json)
    const coverage: CoverageEntry[] = [
      { ...COVERAGE[0], regions: ['frame', 'reflective'] },
      { ...COVERAGE[1], regions: ['frame', 'figure', 'set', 'reflective'] },
    ];
    const lightingCheck = (cov: CoverageEntry[]) => row(summarise(quickRuns(), { coverage: cov }), 'lighting').measures.find((m) => m.tool === 'reference-library')!;
    expect(lightingCheck(coverage).values).toEqual([{ at: 'emergency-smoke (S05)', value: null, status: 'pass' }]);
    expect(row(summarise(quickRuns(), { coverage }), 'reflections').measures.find((m) => m.tool === 'reference-library')!.values).toHaveLength(2);
    // no recorded figure or set region at all: the check measured nothing for lighting, so it is not-run, not pass
    const none = lightingCheck([coverage[0], { ...coverage[1], regions: ['frame'] }]);
    expect(none.status).toBe('not-run');
    expect(none.values).toEqual([]);
  });

  it('a reference check that stopped without a result is incomplete; without a lookref run it is not-run', () => {
    let s = summarise(quickRuns({ 'reference-check': { output: 'Error: no report.json in x\n', exitCode: 1 } }));
    expect(s.steps.find((x) => x.id === 'reference-check')!.status).toBe('incomplete');
    expect(s.verdict.exitCode).toBe(2);
    s = summarise(quickRuns({ lookref: { report: undefined, error: 'no report.json' }, 'reference-check': { output: undefined, exitCode: null, error: 'no lookref run to read' } }));
    expect(row(s, 'reflections').status).toBe('not-run');
    expect(row(s, 'volumetrics').status).toBe('not-run');
    expect(s.verdict.exitCode).toBe(2);
  });

  it('lookref values are reported per region, for the shots of the reference categories a property names', () => {
    const rows = propertyRows(quickRuns(), undefined, COVERAGE);
    const vol = rows.find((r) => r.id === 'volumetrics')!.measures[0];
    expect(vol.values).toEqual([
      { at: 'S05 frame', value: 0.7, status: 'measured' },
      { at: 'S05 set', value: 0.6, status: 'measured' },
    ]);
    const refl = rows.find((r) => r.id === 'reflections')!.measures[0];
    expect(refl.values).toEqual([{ at: 'S03 reflective', value: 1.4, status: 'measured' }]);
    const tone = rows.find((r) => r.id === 'tone-mapping')!.measures[1];
    expect(tone.values).toEqual([{ at: 'S03 frame', value: 1.5, status: 'measured' }]);
  });

  it('tests are listed, never counted; not-compared rows stay not-compared; tools outside the run are not-run', () => {
    const s = summarise(quickRuns(), { coverage: COVERAGE });
    const cm = row(s, 'color-management');
    expect(cm.measures.find((m) => m.tool === 'test')).toMatchObject({ status: 'test', values: [] });
    const stability = row(s, 'image-stability');
    expect(stability.status).toBe('not-compared');
    expect(stability.measures.every((m) => m.status === 'not-run')).toBe(true);
    const temporal = {
      step: suiteSteps('full', () => ['S01']).find((x) => x.tool === 'cycles-temporal')!,
      report: {
        project: 'testbed-temporal-reference',
        shots: { S01: { reference: '128d-reference', settings: { '128d-reference': {}, '16d': { psnrMean: 41.2, temporalError: 0.8, flicker: { secondDifference: 0.4 } } } } },
      },
      exitCode: 0,
      reused: true,
      expectedShots: ['S01'],
    } satisfies StepRun;
    const t = summarise([...quickRuns(), temporal]);
    expect(row(t, 'denoising').measures[0].values).toEqual([{ at: 'S01 16d', value: 41.2, status: 'measured' }]);
    expect(row(t, 'denoising').status).toBe('not-compared');
  });
});

describe('summary output', () => {
  it('summary.md names every property, its class and status, and the verdict', () => {
    const s = summarise(quickRuns({ 'parity-hybrid': { report: undefined, error: 'no report' } }), { coverage: COVERAGE });
    const md = summaryMarkdown(s, { runId: 'r1', mode: 'quick', commit: 'abc1234' });
    expect(md).toMatch(/Verdict: \*\*INCOMPLETE\*\* \(exit code 2\)/);
    for (const name of BRIEF_PROPERTIES) expect(md).toContain(`| ${name} |`);
    expect(md).toMatch(/\| Geometry \| must-match \| not-run \|/);
    expect(md).toMatch(/\| Hair \| not-compared \| not-compared \|/);
  });

  it('a pipe or a line break in a detail stays inside its table cell', () => {
    const s = summarise(quickRuns({ baseline: { report: undefined, error: 'spawn failed: a | b\nsecond line' } }));
    const md = summaryMarkdown(s, { runId: 'r1', mode: 'quick', commit: null });
    const line = md.split('\n').find((l) => l.startsWith('| baseline |'))!;
    expect(line).toMatch(/\| not-run: spawn failed: a \\\| b<br>second line \|$/);
    // every row of a table has the cells its header has
    let columns = 0;
    for (const l of md.split('\n')) {
      const n = l.startsWith('|') ? l.split(/(?<!\\)\|/).length : 0;
      if (n && columns) expect(n, l).toBe(columns);
      columns = n;
    }
  });

  it('the history lines hold run ids and verdicts, no local paths', () => {
    const runs = quickRuns().map((r) => ({ ...r, dir: path.join('testbed-x', 'parity', 'r'), seconds: 12.5, load: { before: [1, 1, 1], after: [2, 2, 2] } }));
    const line = suiteHistoryLine(summarise(runs), { runId: 'r1', mode: 'quick', commit: 'abc1234' });
    expect(line).toMatchObject({ kind: 'renderer-compare', runId: 'r1', mode: 'quick', exitCode: 0 });
    expect(Object.keys(line.properties as object)).toHaveLength(18);
    expect((line.steps as Array<Record<string, unknown>>)[0]).toEqual({
      id: 'parity-hybrid',
      tool: 'parity',
      project: 'testbed-hybrid-control',
      runId: null,
      reused: false,
      exitCode: 0,
      seconds: 12.5,
      load: { before: [1, 1, 1], after: [2, 2, 2] },
      status: 'ok',
    });
    expect(JSON.stringify(line)).not.toContain(os.tmpdir());
    expect(JSON.stringify(line)).not.toContain('testbed-x/parity');

    const known = [gap('S02', 'total', 'luminanceRatio', 1.281)];
    const p = parityHistoryLine(parityReport('testbed-hybrid-control', { S02: { total: { luminanceRatio: 1.28 }, renderer: {}, pose: { silhouetteIoU: 0.8 } } }, known));
    expect(p).toMatchObject({ kind: 'parity', project: 'testbed-hybrid-control', quality: 'preview', commit: 'abc1234', verdict: { acceptable: true } });
    expect((p.shots as Record<string, Record<string, Record<string, number>>>).S02.total.luminanceRatio).toBe(1.28);
    expect((p.shots as Record<string, Record<string, Record<string, number>>>).S02.pose.silhouetteIoU).toBe(0.8);
    expect((p.verdict as { counts: Record<string, Record<string, Record<string, number>>> }).counts.S02.total).toEqual({ pass: 8, resolved: 0, known: 1, regression: 0, new: 0 });
  });

  it('parses the reference check output', () => {
    const out = ['lab                    matches', 'metal-glass            CHANGED', '   threejs frame deltaE: 0 → 2.4 (limit 2)', 'night-exterior         no reference', ''].join('\n');
    expect(parseReferenceCheck(out)).toEqual([
      { id: 'lab', state: 'matches', deviations: [] },
      { id: 'metal-glass', state: 'changed', deviations: [{ renderer: 'threejs', region: 'frame', metric: 'deltaE', reference: 0, now: 2.4, limit: 2 }] },
      { id: 'night-exterior', state: 'no-reference', deviations: [] },
    ]);
  });
});

describe('suite steps', () => {
  const shotsOf = (p: string) => (p === 'testbed-cinematic-reference' ? ['S01', 'S05', 'S09', 'S10'] : ['S01', 'S02']);

  it('quick is the renderer plan M1–M5 at preview, on the hybrid baseline frames', () => {
    const q = suiteSteps('quick', shotsOf);
    expect(q.map((s) => [s.id, s.tool, ...s.args])).toEqual([
      ['parity-hybrid', 'parity', 'testbed-hybrid-control', 'preview', 'S01:1', 'S02:1', 'S03:2.2', '--lighting'],
      ['parity-material', 'parity', 'testbed-material-parity', 'preview'],
      ['lookref', 'lookref', 'testbed-cinematic-reference', 'preview', '--lights=S01,S05,S09'],
      ['reference-check', 'reference-library', 'check'],
      ['baseline', 'baseline', 'testbed-reference-suite', 'preview', '--frames', '3'],
    ]);
    expect(q.find((s) => s.id === 'reference-check')!.after).toBe('lookref');
    expect(expectedShots(q[0], shotsOf)).toEqual(['S01', 'S02', 'S03']);
    expect(expectedShots(q[1], shotsOf)).toEqual(['S01', 'S02']);
    expect(expectedShots(q[3], shotsOf)).toEqual([]);
  });

  it('full runs all six tools, with per-light runs of every reference shot', () => {
    const f = suiteSteps('full', shotsOf);
    expect([...new Set(f.map((s) => s.tool))].sort()).toEqual([...SUITE_TOOLS].sort());
    expect(f.find((s) => s.id === 'lookref')!.args).toContain('--lights=S01,S05,S09,S10');
    expect(f.find((s) => s.tool === 'colorcheck')!.after).toBe('lookref');
  });

  it('knows which tool wrote a run directory', () => {
    expect(identifyRun('/o/testbed-hybrid-control/parity/20261206-064000')).toEqual({ tool: 'parity', project: 'testbed-hybrid-control', runId: '20261206-064000' });
    expect(identifyRun('/o/testbed-cinematic-reference/lookref/r/')).toEqual({ tool: 'lookref', project: 'testbed-cinematic-reference', runId: 'r' });
    expect(identifyRun('/o/testbed-reference-suite/baseline/r')).toMatchObject({ tool: 'baseline' });
    expect(identifyRun('/o/_bench/temporal/20261206-120502')).toEqual({ tool: 'cycles-temporal', runId: '20261206-120502' });
    expect(identifyRun('/o/_color/20261206-071543')).toEqual({ tool: 'colorcheck', runId: '20261206-071543' });
    expect(identifyRun('/o/archive-001-the-last-signal/renders/S01')).toBeNull();
  });
});

describe('bench-render effect variants (brief §4.5)', () => {
  it('keep the five variants bench-render always had, and vary each tier knob alone from the base', () => {
    for (const q of QUALITY_ORDER) {
      const tier = QUALITY[q];
      const v = benchVariants(tier);
      const base = { ...tier, ao: false, dof: false, envMap: false };
      expect(v.base).toEqual(base);
      expect(v.envMap).toEqual({ ...base, envMap: true });
      expect(v.ao).toEqual({ ...base, ao: true });
      expect(v.dof).toEqual({ ...base, dof: true });
      expect(v.all).toEqual({ ...base, ao: true, dof: true, envMap: true });
      for (const [k, values] of Object.entries(KNOB_VALUES) as Array<[keyof typeof KNOB_VALUES, readonly number[]]>)
        for (const x of values) {
          const name = `${k}=${x}`;
          if (x === tier[k]) expect(v[name], `${q} ${name} is the tier itself`).toBeUndefined();
          else {
            const differs = Object.keys(base).filter((key) => (v[name] as unknown as Record<string, unknown>)[key] !== (base as unknown as Record<string, unknown>)[key]);
            expect(differs, `${q} ${name}`).toEqual([k]);
          }
        }
      // the published tier is never changed by building its variants
      expect(QUALITY[q]).toBe(tier);
    }
  });

  it('times three different frames of a shot of any length, and refuses one that has fewer', () => {
    // the frame a still is taken at (engines/render/host/stills.ts)
    const framesOf = (n: number, fps: number) => benchTimes('S01', n, fps).map((t) => Math.min(Math.round(t * fps), n - 1));
    // a shot of 1.4 s and one frame keeps the times of every earlier measurement
    expect(benchTimes('S01', 43, 30)).toEqual([1, 1.2, 1.4]);
    expect(framesOf(43, 30)).toEqual([30, 36, 42]);
    // 1.2 s (the cinematic reference): 1.2 and 1.4 s were both its last frame
    expect(framesOf(36, 30)).toEqual([11, 23, 35]);
    for (const fps of [24, 25, 30, 60]) for (let n = 3; n <= 3 * fps; n++) expect(new Set(framesOf(n, fps)).size, `${n} frames at ${fps}`).toBe(3);
    for (const n of [0, 1, 2]) expect(() => benchTimes('S01', n, 30)).toThrow(`S01 has ${n} frame(s); bench-render needs 3 different ones`);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// end to end: the command on reused fixture runs (renders nothing)

describe('renderer-compare command (reused runs, nothing rendered)', () => {
  const tsx = path.join(REPO, 'node_modules', '.bin', 'tsx');
  const lib = loadLibrary();
  const refShots = lib.entries.filter((e) => e.kind === 'lookref' && e.testbed === 'testbed-cinematic-reference' && e.reference?.metrics);

  /** A fixture output tree with one run of each quick step; returns the run directories. */
  function fixtureTree(opts: { lookrefScale?: number; parityHybrid?: ParityReport | null } = {}) {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-renderer-compare-'));
    const write = (dir: string, file: string, data: unknown) => {
      fs.mkdirSync(dir, { recursive: true });
      if (data !== null) fs.writeFileSync(path.join(dir, file), JSON.stringify(data));
      return dir;
    };
    const hybrid = write(
      path.join(out, 'testbed-hybrid-control', 'parity', '20990101-000000'),
      'report.json',
      opts.parityHybrid === undefined ? parityReport('testbed-hybrid-control', { S01: { total: {}, renderer: {} }, S02: { total: {} }, S03: { total: {} } }) : opts.parityHybrid,
    );
    const material = write(
      path.join(out, 'testbed-material-parity', 'parity', '20990101-000001'),
      'report.json',
      parityReport('testbed-material-parity', { S01: { total: {} }, S02: { total: {} }, S03: { total: {} } }),
    );
    // the recorded reference measurements themselves: the check matches unless scaled
    const shots: Record<string, unknown> = {};
    for (const s of referenceTestbedShots()) shots[s] = { metrics: {}, renderers: { look: { frame: region(1) } } };
    for (const e of refShots) {
      const m = e.reference!.metrics!;
      const metrics: Record<string, Record<string, { luminance: number; lab: number[] }>> = {};
      for (const [renderer, key] of [
        ['threejs', 'threejs-look'],
        ['cycles', 'cycles-look'],
      ] as const)
        metrics[key] = Object.fromEntries(
          Object.entries(m[renderer] ?? {}).map(([reg, v]) => [reg, { luminance: v!.luminance * (renderer === 'cycles' && e.shot === 'S05' ? (opts.lookrefScale ?? 1) : 1), lab: v!.lab }]),
        );
      (shots[e.shot] as { metrics: unknown }).metrics = metrics;
    }
    const lookref = write(path.join(out, 'testbed-cinematic-reference', 'lookref', '20990101-000002'), 'report.json', {
      project: 'testbed-cinematic-reference',
      runId: '20990101-000002',
      quality: 'preview',
      shots,
    });
    const baseline = write(path.join(out, 'testbed-reference-suite', 'baseline', '20990101-000003'), 'baseline.json', {
      project: 'testbed-reference-suite',
      shots: Object.fromEntries(['S01', 'S02', 'S03', 'S04', 'S05'].map((s) => [s, baselineReport.shots.S01])),
    });
    return { out, dirs: [hybrid, material, lookref, baseline] };
  }
  function referenceTestbedShots(): string[] {
    const spec = JSON.parse(fs.readFileSync(path.join(REPO, 'testbeds', 'testbed-cinematic-reference', 'project.json'), 'utf8')) as { shots: Array<{ id: string }> };
    return spec.shots.map((s) => s.id);
  }
  /** `reuse`: the --reuse arguments (default: one with every directory) */
  function run(out: string, dirs: string[], reuse: string[] = [`--reuse=${dirs.join(',')}`]) {
    // a Blender that does not exist: a step that is not reused fails at once instead of rendering
    const env: NodeJS.ProcessEnv = { ...process.env, FAE_OUTPUT_DIR: out, FAE_BLENDER: path.join(out, 'no-blender'), NODE_NO_WARNINGS: '1' };
    delete env.FAE_PROJECTS_DIR;
    const r = spawnSync(tsx, [path.join(REPO, 'src', 'cli', 'renderer-compare.ts'), '--quick', '--no-history', ...reuse], { cwd: REPO, env, encoding: 'utf8', timeout: 120_000 });
    const runs = fs.existsSync(path.join(out, '_renderers')) ? fs.readdirSync(path.join(out, '_renderers')) : [];
    const summary = runs.length ? JSON.parse(fs.readFileSync(path.join(out, '_renderers', runs[0], 'summary.json'), 'utf8')) : null;
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, summary, runDir: runs.length ? path.join(out, '_renderers', runs[0]) : '' };
  }
  const history = path.join(REPO, 'docs', 'benchmarks', 'history.jsonl');

  it('summarises reused runs, runs the reference check on the lookref run, writes summary.json and summary.md, and with --no-history no history line', () => {
    const before = fs.readFileSync(history);
    const { out, dirs } = fixtureTree();
    try {
      const r = run(out, dirs);
      expect(r.status, r.stderr).toBe(0);
      expect(r.summary.verdict).toEqual({ exitCode: 0, failures: [], incomplete: [] });
      expect(r.summary.steps.map((s: { id: string; status: string; reused: boolean }) => [s.id, s.status, s.reused])).toEqual([
        ['parity-hybrid', 'ok', true],
        ['parity-material', 'ok', true],
        ['lookref', 'ok', true],
        ['reference-check', 'ok', false],
        ['baseline', 'ok', true],
      ]);
      expect(r.summary.steps[3].detail).toEqual([`${refShots.length} match, 0 without a reference`]);
      expect(r.summary.rows).toHaveLength(18);
      expect(r.summary.machine.loadAverage).toHaveLength(3);
      expect(fs.readFileSync(path.join(r.runDir, 'summary.md'), 'utf8')).toMatch(/Verdict: \*\*PASS\*\*/);
      expect(fs.readFileSync(path.join(r.runDir, 'reference-check.log'), 'utf8')).toMatch(/reference-library\.ts check/);
      expect(fs.readFileSync(history).equals(before)).toBe(true);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });

  it('takes every --reuse argument, not only the first (a dropped one would render its step again)', () => {
    const { out, dirs } = fixtureTree();
    try {
      const r = run(out, dirs, [`--reuse=${dirs.slice(0, 3).join(',')}`, `--reuse=${dirs[3]}`]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.summary.steps.map((s: { id: string; reused: boolean }) => [s.id, s.reused])).toEqual([
        ['parity-hybrid', true],
        ['parity-material', true],
        ['lookref', true],
        ['reference-check', false],
        ['baseline', true],
      ]);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });

  it('exits 1 when the reference check finds a changed scene, and 2 when a reused run has no report', () => {
    const changed = fixtureTree({ lookrefScale: 1.2 });
    const empty = fixtureTree({ parityHybrid: null });
    try {
      let r = run(changed.out, changed.dirs);
      expect(r.status, r.stderr).toBe(1);
      expect(r.summary.verdict.failures.join('\n')).toMatch(/reference-check: emergency-smoke CHANGED: cycles \w+ luminance/);
      r = run(empty.out, empty.dirs);
      expect(r.status, r.stderr).toBe(2);
      expect(r.summary.steps[0]).toMatchObject({ id: 'parity-hybrid', status: 'not-run' });
      expect(r.summary.rows.find((x: { id: string }) => x.id === 'geometry').status).toBe('not-run');
    } finally {
      fs.rmSync(changed.out, { recursive: true, force: true });
      fs.rmSync(empty.out, { recursive: true, force: true });
    }
  });
});

describe('bench-render reads the project it is given (it was hard-wired to ARCHIVE 001)', () => {
  it('--project selects the spec; an unknown variant is refused before anything renders', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-bench-render-'));
    try {
      // a scratch projects tree that holds only a testbed copy: ARCHIVE 001 cannot be read, let alone rendered
      fs.mkdirSync(path.join(tmp, 'projects', 'testbed-reference-suite'), { recursive: true });
      fs.copyFileSync(path.join(REPO, 'testbeds', 'testbed-reference-suite', 'project.json'), path.join(tmp, 'projects', 'testbed-reference-suite', 'project.json'));
      const env = { ...process.env, FAE_PROJECTS_DIR: path.join(tmp, 'projects'), FAE_OUTPUT_DIR: path.join(tmp, 'output'), NODE_NO_WARNINGS: '1' };
      const r = spawnSync(
        path.join(REPO, 'node_modules', '.bin', 'tsx'),
        [path.join(REPO, 'src', 'cli', 'bench-render.ts'), 'preview', '--project', 'testbed-reference-suite', '--shots', 'S01', '--variants', 'nope'],
        {
          cwd: REPO,
          env,
          encoding: 'utf8',
          timeout: 120_000,
        },
      );
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/unknown variant\(s\) nope; this tier has base, envMap, ao, dof, all, samples=0, samples=4, shadowMapSize=512, shadowMapSize=2048, textureSize=256, textureSize=1024/);
      expect(r.stderr).not.toMatch(/archive-001/);
      expect(fs.existsSync(path.join(tmp, 'output', '_bench'))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('a mistyped or repeated option or a --project without a value is refused, never read as the default project (ARCHIVE 001)', () => {
    // the scratch projects tree holds only a testbed: reading ARCHIVE 001 would fail with ENOENT, rendering it with a
    // real projects tree would render a protected film
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-bench-render-'));
    try {
      fs.mkdirSync(path.join(tmp, 'projects', 'testbed-reference-suite'), { recursive: true });
      fs.copyFileSync(path.join(REPO, 'testbeds', 'testbed-reference-suite', 'project.json'), path.join(tmp, 'projects', 'testbed-reference-suite', 'project.json'));
      const env = { ...process.env, FAE_PROJECTS_DIR: path.join(tmp, 'projects'), FAE_OUTPUT_DIR: path.join(tmp, 'output'), NODE_NO_WARNINGS: '1' };
      const bench = (...args: string[]) =>
        spawnSync(path.join(REPO, 'node_modules', '.bin', 'tsx'), [path.join(REPO, 'src', 'cli', 'bench-render.ts'), ...args], { cwd: REPO, env, encoding: 'utf8', timeout: 120_000 });
      for (const [args, message] of [
        [['preview', '--shots', 'S01', '--project'], /--project needs a value/],
        [['preview', '--project', '--shots', 'S01'], /--project needs a value/],
        [['preview', '--projct', 'testbed-reference-suite', '--shots', 'S01'], /unknown option --projct/],
        [['preview', '--project', 'testbed-reference-suite', '--project=testbed-reference-suite', '--variants', 'nope'], /--project is given twice/],
      ] as const) {
        const r = bench(...args);
        expect(r.status, args.join(' ')).not.toBe(0);
        expect(r.stderr, args.join(' ')).toMatch(message);
        expect(r.stderr, args.join(' ')).not.toMatch(/archive-001/);
      }
      expect(fs.existsSync(path.join(tmp, 'output', '_bench'))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('docs/production/RENDERER_COMPARISON.md', () => {
  it('lists every property with the class the data gives it', () => {
    const md = fs.readFileSync(path.join(REPO, 'docs', 'production', 'RENDERER_COMPARISON.md'), 'utf8');
    const listed = Object.fromEntries([...md.matchAll(/^\| ([A-Z][a-z]+(?: [a-z]+)*) \| (must-match|may-differ|not-compared) \|/gm)].map((m) => [m[1], m[2]]));
    expect(listed).toEqual(Object.fromEntries(RENDERER_PROPERTIES.map((p) => [p.name, p.class])));
  });
});
