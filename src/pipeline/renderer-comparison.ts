/**
 * Renderer comparison suite (brief §4.3, §4.4; docs/production/RENDERER_COMPARISON.md): which visual properties the
 * Three.js and Cycles backends must keep consistent, which may differ and why, and which are not compared, as data,
 * and one summary over the reports of the existing comparison tools.
 *
 * The tools measure; this module only reads what they wrote. Nothing here renders, changes a limit or re-decides a
 * verdict:
 *   parity              character level (src/cli/parity.ts): metrics per renderer pair, classified by the tool itself
 *                       against PARITY_LIMITS and config/parity-known.json (src/engines/qc/parity-verdict.ts)
 *   lookref             region level per reference scene (src/cli/lookref.ts): reported, no cross-renderer limit
 *   reference-library   `check` of a lookref run against the recorded references (limits: style.ts referenceQc)
 *   baseline            cost and memory of both backends (src/cli/baseline.ts)
 *   cycles-temporal     Cycles sampling and denoising on a moving window (src/cli/cycles-temporal.ts)
 *   colorcheck          the delivery colour path on chart and frames (src/cli/colorcheck.ts)
 *
 * A report that is missing is "not-run", never a pass. The suite fails (exit 1) only on the tools' own failing
 * verdicts: parity's (the total pair decides, as in parity itself) and the reference check's; it is incomplete
 * (exit 2) when a step produced no report or left out a shot it was asked for.
 *
 * Pure: no file system, no processes. src/cli/renderer-compare.ts runs the tools and passes their reports in.
 */
import { PARITY_LIMITS, type ParityCategory, type ParityMetric } from '../engines/qc/index.js';
import { referenceQc } from '../core/style.js';
import type { ReferenceCategory } from './reference-library.js';

/** The comparison tools the suite knows, in the order it runs them. */
export const SUITE_TOOLS = ['parity', 'lookref', 'reference-library', 'baseline', 'cycles-temporal', 'colorcheck'] as const;
export type SuiteTool = (typeof SUITE_TOOLS)[number];

/** Entry script of each tool (repository-relative). */
export const TOOL_SCRIPTS: Readonly<Record<SuiteTool, string>> = Object.freeze({
  parity: 'src/cli/parity.ts',
  lookref: 'src/cli/lookref.ts',
  'reference-library': 'src/cli/reference-library.ts',
  baseline: 'src/cli/baseline.ts',
  'cycles-temporal': 'src/cli/cycles-temporal.ts',
  colorcheck: 'src/cli/colorcheck.ts',
});

/**
 * must-match   the backends are meant to agree; a limit (a parity limit, a reference-check limit) or a test catches a
 *              departure
 * may-differ   the backends may differ for a documented cause; the difference is measured and reported, and the
 *              reference check catches a change against the recorded difference
 * not-compared the backends are not compared on this property, for the stated reason (a measurement inside one
 *              backend may still be listed)
 */
export type PropertyClass = 'must-match' | 'may-differ' | 'not-compared';
export type ParityPair = 'total' | 'renderer' | 'material' | 'pose';
export type LookrefRegion = 'frame' | 'figure' | 'set' | 'reflective';

export type PropertyMeasure =
  /** parity metric on these pairs; the total pair decides parity's exit code, renderer and material are classified, pose is reported */
  | { tool: 'parity'; metric: ParityMetric; pairs: ParityPair[] }
  /** lookref Cycles/Three.js comparison of a region (`renderers.look` or `renderers.legacy`); reported, no limit */
  | { tool: 'lookref'; metric: 'luminanceRatio' | 'deltaE' | 'dEv'; regions: LookrefRegion[]; transform?: 'look' | 'legacy'; categories?: ReferenceCategory[] }
  /** reference-library check of the lookref run: deviations from the recorded reference in these regions and metrics */
  | { tool: 'reference-library'; regions: LookrefRegion[]; metrics: Array<'luminance' | 'deltaE'>; categories?: ReferenceCategory[] }
  /** cycles-temporal per setting (Cycles only) */
  | { tool: 'cycles-temporal'; metric: 'psnrMean' | 'temporalError' | 'secondDifference' }
  /** colorcheck: mean ΔE of each input through each delivery colour pipeline */
  | { tool: 'colorcheck'; metric: 'imageDeltaE' }
  /** a test of `npm run check` that enforces the relationship; never run by the suite */
  | { tool: 'test'; file: string; what: string };

export interface RendererProperty {
  /** kebab-case id, stable (history lines use it) */
  id: string;
  /** the property as brief §4.4 names it */
  name: string;
  class: PropertyClass;
  measures: PropertyMeasure[];
  /** may-differ: the documented cause of the accepted difference */
  cause?: string;
  /** not-compared: why the backends are not compared */
  reason?: string;
  /** what the measures cannot tell apart, or a documented exception */
  note?: string;
  /** where the relationship is documented (repository path, optional #anchor) */
  doc: string;
}

const P = (metric: ParityMetric, pairs: ParityPair[] = ['total', 'renderer']): PropertyMeasure => ({ tool: 'parity', metric, pairs });

/**
 * The eighteen properties of brief §4.4, in its order. Editing a class, a cause or a measure is a decision about the
 * renderer relationship: docs/production/RENDERER_COMPARISON.md says how.
 */
export const RENDERER_PROPERTIES: readonly RendererProperty[] = Object.freeze([
  {
    id: 'geometry',
    name: 'Geometry',
    class: 'must-match',
    measures: [P('silhouetteIoU')],
    note: 'object-ID mattes of the characters (the set is the same exported GLB in both); one silhouette covers geometry, proportions and skinning, told apart by the plate-mask diagnosis and the pose pair',
    doc: 'docs/character-visual/09-shared-identity-models.md',
  },
  {
    id: 'character-proportions',
    name: 'Character proportions',
    class: 'must-match',
    measures: [P('silhouetteIoU')],
    note: 'both backends draw the same shared identity model in the same pose, so a proportion difference shows as silhouette',
    doc: 'docs/character-visual/09-shared-identity-models.md',
  },
  {
    id: 'skinning',
    name: 'Skinning',
    class: 'must-match',
    measures: [P('silhouetteIoU', ['total', 'renderer', 'pose'])],
    note: "the shared bone matrices skinned by each backend (total, renderer); the pose pair (Cycles' own acting against the shared pose) is an animation difference, reported and not classified",
    doc: 'docs/character-visual/09-shared-identity-models.md',
  },
  {
    id: 'materials',
    name: 'Materials',
    class: 'must-match',
    measures: [P('colourDeltaE', ['total', 'renderer', 'material'])],
    note: 'the material pair is what the shared specification loses against the procedural Cycles material; sheen and anisotropy are approximate in Cycles',
    doc: 'docs/MATERIALS.md',
  },
  {
    id: 'textures',
    name: 'Textures',
    class: 'must-match',
    measures: [P('detailRatio')],
    note: 'compared through detailRatio only (mean |Laplacian| inside the figure): there is no dedicated texture measure, and the suit materials are procedural',
    doc: 'docs/MATERIALS.md',
  },
  {
    id: 'lighting',
    name: 'Lighting',
    class: 'must-match',
    measures: [
      P('luminanceRatio'),
      P('headLuminanceRatio'),
      { tool: 'lookref', metric: 'luminanceRatio', regions: ['figure', 'set'] },
      { tool: 'reference-library', regions: ['figure', 'set'], metrics: ['luminance'] },
    ],
    note: "known gaps (Three.js shadows only the key light, its ambient is unoccluded, it has no bounce light) are recorded with their causes in config/parity-known.json; the set's light is reported per region",
    doc: 'docs/LIGHTING.md',
  },
  {
    id: 'shadows',
    name: 'Shadows',
    class: 'must-match',
    measures: [P('shadowDelta')],
    note: 'shadow maps against ray-traced shadows: contact shadows and penumbrae are correct only in Cycles',
    doc: 'docs/RENDERER_COMPATIBILITY.md',
  },
  {
    id: 'reflections',
    name: 'Reflections',
    class: 'may-differ',
    measures: [
      { tool: 'lookref', metric: 'luminanceRatio', regions: ['reflective'] },
      { tool: 'lookref', metric: 'deltaE', regions: ['reflective'] },
      { tool: 'reference-library', regions: ['reflective'], metrics: ['luminance', 'deltaE'] },
    ],
    cause: 'Three.js reflects a PMREM probe of the room; Cycles traces the room and the other objects',
    doc: 'docs/RENDERER_COMPATIBILITY.md',
  },
  {
    id: 'roughness',
    name: 'Roughness',
    class: 'must-match',
    measures: [P('highlightDelta')],
    note: 'roughness is part of the shared material specification; its visible effect is the share of specular-highlight pixels',
    doc: 'docs/MATERIALS.md',
  },
  {
    id: 'transparency',
    name: 'Transparency',
    class: 'must-match',
    measures: [
      P('headDetailRatio'),
      P('headColourDeltaE'),
      { tool: 'lookref', metric: 'luminanceRatio', regions: ['frame', 'reflective'], categories: ['glass'] },
      { tool: 'reference-library', regions: ['frame', 'reflective'], metrics: ['luminance', 'deltaE'], categories: ['glass'] },
    ],
    note: 'the see-through visor must match (head metrics); glass behind glass and caustics are a documented Three.js limitation, reported on the glass reference scene',
    doc: 'docs/KNOWN_LIMITATIONS.md',
  },
  {
    id: 'volumetrics',
    name: 'Volumetrics',
    class: 'may-differ',
    measures: [
      { tool: 'lookref', metric: 'luminanceRatio', regions: ['frame', 'set'], categories: ['smoke-steam', 'deep-atmosphere'] },
      { tool: 'reference-library', regions: ['frame', 'set'], metrics: ['luminance', 'deltaE'], categories: ['smoke-steam', 'deep-atmosphere'] },
    ],
    cause: 'Three.js fog has a constant colour and no in-scattering (the opt-in in-scattering pass is off by default); Cycles scatters the lights in a volume',
    doc: 'docs/ATMOSPHERE.md',
  },
  {
    id: 'hair',
    name: 'Hair',
    class: 'not-compared',
    measures: [],
    reason: 'hair is drawn by neither production renderer (PRODUCTION_RENDERERS_DRAW_APPEARANCE is false); hair views are compared only in validation (src/pipeline/appearance-compare.ts)',
    doc: 'docs/character-system/PRODUCTION_APPEARANCE.md',
  },
  {
    id: 'denoising',
    name: 'Denoising',
    class: 'not-compared',
    measures: [{ tool: 'cycles-temporal', metric: 'psnrMean' }],
    reason: 'Cycles only: Three.js rasterises and has no sampling noise to denoise; Cycles is measured against its own high-sample reference',
    doc: 'docs/TEMPORAL_QUALITY.md',
  },
  {
    id: 'color-management',
    name: 'Color management',
    class: 'must-match',
    measures: [
      { tool: 'lookref', metric: 'deltaE', regions: ['frame'] },
      { tool: 'reference-library', regions: ['frame'], metrics: ['deltaE'] },
      { tool: 'test', file: 'tests/look.test.ts', what: 'the shared post stage applies the Three.js grade math to Cycles frames' },
    ],
    note: 'one working space, light units, display encode and frame format in both; legacy (no look) shots keep different view transforms and legacy Cycles frames have no grade, by decision',
    doc: 'docs/COLOR_MANAGEMENT.md',
  },
  {
    id: 'exposure',
    name: 'Exposure',
    class: 'must-match',
    measures: [
      { tool: 'lookref', metric: 'dEv', regions: ['frame'] },
      { tool: 'reference-library', regions: ['frame'], metrics: ['luminance'] },
    ],
    note: 'both backends take the same exposure per frame from the scene contract; a frame difference in EV also carries the lighting differences',
    doc: 'docs/COLOR_MANAGEMENT.md',
  },
  {
    id: 'tone-mapping',
    name: 'Tone mapping',
    class: 'must-match',
    measures: [
      { tool: 'lookref', metric: 'deltaE', regions: ['frame'], transform: 'look' },
      { tool: 'lookref', metric: 'deltaE', regions: ['frame'], transform: 'legacy' },
      { tool: 'reference-library', regions: ['frame'], metrics: ['luminance', 'deltaE'] },
    ],
    note: 'look shots use the same curve in both (AgX base or Khronos PBR Neutral); legacy shots keep ACES Filmic against AgX Medium High Contrast by decision, reported in the legacy column',
    doc: 'docs/COLOR_MANAGEMENT.md',
  },
  {
    id: 'output-color-space',
    name: 'Output color space',
    class: 'not-compared',
    measures: [
      { tool: 'colorcheck', metric: 'imageDeltaE' },
      { tool: 'test', file: 'tests/delivery-color.test.ts', what: 'the delivery colour pipelines' },
    ],
    reason:
      'both backends write 8-bit sRGB PNG frames into one encode path (src/lib/media/encoding.ts), so nothing backend-specific is left to compare; the delivery conversion itself is measured by colorcheck',
    doc: 'docs/COLOR_MANAGEMENT.md',
  },
  {
    id: 'image-stability',
    name: 'Image stability',
    class: 'not-compared',
    measures: [
      { tool: 'cycles-temporal', metric: 'temporalError' },
      { tool: 'cycles-temporal', metric: 'secondDifference' },
    ],
    reason:
      'each backend is judged against itself: Three.js films by the temporal shot QC (src/engines/qc/temporal.ts), Cycles by cycles-temporal against a high-sample reference; the open Three.js glint defect is recorded in the known limitations',
    doc: 'docs/TEMPORAL_QUALITY.md',
  },
] satisfies RendererProperty[]);

// ---------------------------------------------------------------------------------------------------------------
// Steps

export type SuiteMode = 'quick' | 'full';

export interface SuiteStep {
  id: string;
  tool: SuiteTool;
  /** the testbed it reads (projectDir: FAE_PROJECTS_DIR when set) */
  project?: string;
  /** arguments after the script; the runner appends the inputs of `after` and --no-history */
  args: string[];
  /** shot ids the step must report; undefined: every shot of the testbed */
  shots?: string[];
  /** takes the run directory (reference-library check) or the look frames (colorcheck) of the lookref step */
  after?: 'lookref';
  /** the tool appends to docs/benchmarks/history.jsonl and understands --no-history */
  history: boolean;
}

/**
 * The suite's steps. quick: the renderer plan's measurements M1–M5 (parity of the hybrid and material testbeds,
 * the cinematic reference suite with per-light runs of S01, S05, S09, its reference check, the baseline). The hybrid
 * frames are the recorded baseline's (S01:1 S02:1 S03:2.2, docs/BENCHMARKING.md), so its known gaps stay comparable.
 * full: the same over every shot (per-light runs of every reference shot), plus the Cycles temporal benchmark and the
 * delivery colour check of the lookref frames, so all six tools run.
 */
export function suiteSteps(mode: SuiteMode, shotsOf: (project: string) => string[]): SuiteStep[] {
  const lookrefShots = shotsOf('testbed-cinematic-reference');
  const steps: SuiteStep[] = [
    {
      id: 'parity-hybrid',
      tool: 'parity',
      project: 'testbed-hybrid-control',
      args: ['testbed-hybrid-control', 'preview', 'S01:1', 'S02:1', 'S03:2.2', '--lighting'],
      shots: ['S01', 'S02', 'S03'],
      history: true,
    },
    { id: 'parity-material', tool: 'parity', project: 'testbed-material-parity', args: ['testbed-material-parity', 'preview'], history: true },
    {
      id: 'lookref',
      tool: 'lookref',
      project: 'testbed-cinematic-reference',
      args: ['testbed-cinematic-reference', 'preview', `--lights=${mode === 'full' ? lookrefShots.join(',') : 'S01,S05,S09'}`],
      history: true,
    },
    { id: 'reference-check', tool: 'reference-library', args: ['check'], after: 'lookref', history: false },
    { id: 'baseline', tool: 'baseline', project: 'testbed-reference-suite', args: ['testbed-reference-suite', 'preview', '--frames', '3'], history: true },
  ];
  if (mode === 'full')
    steps.push(
      { id: 'cycles-temporal', tool: 'cycles-temporal', project: 'testbed-temporal-reference', args: ['testbed-temporal-reference'], history: true },
      { id: 'colorcheck', tool: 'colorcheck', args: [], after: 'lookref', history: false },
    );
  return steps;
}

/** The shots a step has to report. */
export function expectedShots(step: SuiteStep, shotsOf: (project: string) => string[]): string[] {
  if (step.shots) return step.shots;
  if (step.tool === 'reference-library' || step.tool === 'colorcheck' || !step.project) return [];
  return shotsOf(step.project);
}

/**
 * Which tool wrote a run directory, from where the tools put their runs:
 * <out>/<project>/{parity,lookref,baseline}/<run>, <out>/_bench/temporal/<run>, <out>/_color/<run>.
 */
export function identifyRun(dir: string): { tool: SuiteTool; project?: string; runId: string } | null {
  const parts = dir.split(/[\\/]+/).filter(Boolean);
  const [project, kind, runId] = parts.slice(-3);
  if (!runId) {
    if (parts.length >= 2 && parts.at(-2) === '_color') return { tool: 'colorcheck', runId: parts.at(-1)! };
    return null;
  }
  if (kind === '_color') return { tool: 'colorcheck', runId };
  if (project === '_bench' && kind === 'temporal') return { tool: 'cycles-temporal', runId };
  if (kind === 'parity' || kind === 'lookref' || kind === 'baseline') return { tool: kind, project, runId };
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Reports (the fields the summary reads; the tools write more)

export interface ParityPairResult {
  metrics?: Partial<Record<ParityMetric, number>>;
  error?: string;
}
export interface ParityReport {
  project: string;
  quality: string;
  runId?: string;
  shots: Record<string, Partial<Record<ParityPair, ParityPairResult>> & { frame?: number }>;
  verdict?: {
    acceptable: boolean;
    shots: Record<
      string,
      Partial<Record<ParityPair, { counts: Record<ParityCategory, number>; metrics: Array<{ metric: ParityMetric; value: number; category: ParityCategory }> } | { error: string }>>
    >;
  };
  commit?: string | null;
  software?: { commit?: string | null };
  fingerprints?: Record<string, unknown>;
}

type RegionCompare = { luminanceRatio: number; deltaE: number; dEv: number } | null;
export interface LookrefReport {
  project: string;
  runId?: string;
  commit?: string;
  shots: Record<string, { renderers?: { look?: Partial<Record<LookrefRegion, RegionCompare>>; legacy?: Partial<Record<LookrefRegion, RegionCompare>> } }>;
  fingerprints?: Record<string, unknown>;
}

export interface BaselineReport {
  project: string;
  runId?: string;
  software?: { commit?: string | null };
  shots: Record<
    string,
    {
      threejs: { frameMs: number; nextFrameMs: number; chromiumRssMb: number };
      cycles: { buildSeconds: number; frameSeconds: number; nextFrameSeconds: number | null; peakRssMb: number | null };
    }
  >;
}

export interface TemporalReport {
  project: string;
  runId?: string;
  shots: Record<string, { reference?: string; settings: Record<string, { psnrMean?: number; temporalError?: number; flicker?: { secondDifference?: number } }> }>;
  fingerprints?: Record<string, unknown>;
}

export interface ColorcheckReport {
  runId?: string;
  inputs: Record<string, Record<string, { image?: { mean: number } }>>;
}

/** One entry of `reference-library check` output. */
export interface ReferenceCheckEntry {
  id: string;
  state: 'matches' | 'changed' | 'not-measured' | 'no-reference';
  /** `now` null: the run has no measurement of the region */
  deviations: Array<{ renderer: string; region: string; metric: string; reference: number; now: number | null; limit: number }>;
}

const REFERENCE_STATES: Readonly<Record<string, ReferenceCheckEntry['state']>> = { CHANGED: 'changed', matches: 'matches', 'not measured': 'not-measured', 'no reference': 'no-reference' };

/** Parse the output of `reference-library check` (src/cli/reference-library.ts): one line per entry, one indented line per deviation. */
export function parseReferenceCheck(output: string): ReferenceCheckEntry[] {
  const out: ReferenceCheckEntry[] = [];
  for (const line of output.split('\n')) {
    const head = /^(\S+)\s+(CHANGED|matches|not measured|no reference)\s*$/.exec(line);
    if (head) {
      out.push({ id: head[1], state: REFERENCE_STATES[head[2]], deviations: [] });
      continue;
    }
    const dev = /^\s+(threejs|cycles) (\w+) (luminance|deltaE): (\S+) → (not measured|\S+) \(limit (\S+)\)\s*$/.exec(line);
    if (dev && out.length)
      out.at(-1)!.deviations.push({ renderer: dev[1], region: dev[2], metric: dev[3], reference: Number(dev[4]), now: dev[5] === 'not measured' ? null : Number(dev[5]), limit: Number(dev[6]) });
  }
  return out;
}

/** A reference scene: which testbed shot it is and what it covers (testbeds/reference-library.json). */
export interface CoverageEntry {
  id: string;
  testbed: string;
  shot: string;
  covers: readonly string[];
  /** the regions its recorded reference measures (either renderer); undefined: not known, every region counts */
  regions?: readonly string[];
}

// ---------------------------------------------------------------------------------------------------------------
// Summary

/** What happened to one step: the runner fills it, the summariser reads it. */
export interface StepRun {
  step: SuiteStep;
  /** the run directory, relative to the output directory */
  dir?: string;
  runId?: string;
  /** the parsed report; undefined when there is none */
  report?: unknown;
  /** the child's exit code; null when the run was reused (not run here), did not start, or was ended by a signal */
  exitCode: number | null;
  /** the signal that ended the child, when it did not exit by itself */
  signal?: string;
  reused: boolean;
  /** stdout of the step (the reference check's result is only printed) */
  output?: string;
  seconds?: number;
  /** load average (1, 5, 15 min) before and after the step */
  load?: { before: number[]; after: number[] };
  /** why the step did not run or its report could not be read */
  error?: string;
  /** shots the report has to contain */
  expectedShots: string[];
}

export type MeasureStatus = 'pass' | 'known' | 'resolved' | 'regression' | 'new' | 'changed' | 'error' | 'measured' | 'not-run';
export type RowStatus = MeasureStatus | 'not-compared';

/** Worst first. A row's status is the worst of its measures (tests excluded: the suite does not run them). */
export const STATUS_ORDER: readonly RowStatus[] = ['regression', 'new', 'changed', 'error', 'not-run', 'known', 'resolved', 'pass', 'measured', 'not-compared'];

const worst = (xs: RowStatus[], none: RowStatus): RowStatus => (xs.length ? xs.reduce((a, b) => (STATUS_ORDER.indexOf(b) < STATUS_ORDER.indexOf(a) ? b : a)) : none);

export interface MeasureValue {
  /** where: project, shot and pair or region */
  at: string;
  value: number | null;
  status: MeasureStatus;
}

export interface MeasureResult {
  tool: PropertyMeasure['tool'];
  label: string;
  /** the limit, as the tool applies it */
  limit?: string;
  status: MeasureStatus | 'test';
  values: MeasureValue[];
  note?: string;
}

export interface PropertyRow {
  id: string;
  name: string;
  class: PropertyClass;
  status: RowStatus;
  measures: MeasureResult[];
  cause?: string;
  reason?: string;
  note?: string;
  doc: string;
}

export interface StepSummary {
  id: string;
  tool: SuiteTool;
  project?: string;
  runId?: string;
  dir?: string;
  reused: boolean;
  exitCode: number | null;
  seconds?: number;
  load?: { before: number[]; after: number[] };
  status: 'ok' | 'failed' | 'incomplete' | 'not-run';
  detail: string[];
}

export interface CostRow {
  shot: string;
  threejsFrameMs: number;
  threejsNextFrameMs: number;
  threejsRssMb: number;
  cyclesBuildS: number;
  cyclesFrameS: number;
  cyclesNextFrameS: number | null;
  cyclesPeakRssMb: number | null;
}

export interface Summary {
  steps: StepSummary[];
  rows: PropertyRow[];
  cost: CostRow[];
  verdict: { exitCode: 0 | 1 | 2; failures: string[]; incomplete: string[] };
}

const limitText = (m: ParityMetric) => {
  const l = PARITY_LIMITS[m] as { min?: number; max?: number };
  return [l.min !== undefined ? `≥ ${l.min}` : '', l.max !== undefined ? `≤ ${l.max}` : ''].filter(Boolean).join(', ') + ` (PARITY_LIMITS.${m})`;
};

function parityValues(m: Extract<PropertyMeasure, { tool: 'parity' }>, runs: StepRun[]): MeasureValue[] {
  const out: MeasureValue[] = [];
  for (const run of runs) {
    const r = run.report as ParityReport | undefined;
    const project = r?.project ?? run.step.project ?? '?';
    if (!r) {
      out.push({ at: `${project} (no report)`, value: null, status: 'not-run' });
      continue;
    }
    for (const shot of run.expectedShots) if (!r.shots[shot]) out.push({ at: `${project} ${shot}`, value: null, status: 'not-run' });
    for (const [shot, res] of Object.entries(r.shots))
      for (const pair of m.pairs) {
        const x = res[pair];
        if (!x) continue;
        const at = `${project} ${shot} ${pair}`;
        if (x.error || !x.metrics) {
          out.push({ at, value: null, status: 'error' });
          continue;
        }
        const value = x.metrics[m.metric];
        if (value === undefined) continue;
        if (pair === 'pose') {
          out.push({ at, value, status: 'measured' });
          continue;
        }
        const v = r.verdict?.shots?.[shot]?.[pair];
        if (!v || 'error' in v) {
          out.push({ at, value, status: 'error' });
          continue;
        }
        out.push({ at, value, status: v.metrics.find((y) => y.metric === m.metric)?.category ?? 'pass' });
      }
  }
  return out;
}

function shotsFor(report: { project: string; shots: Record<string, unknown> }, categories: readonly string[] | undefined, coverage: readonly CoverageEntry[]): string[] {
  const all = Object.keys(report.shots);
  if (!categories) return all;
  const pick = new Set(coverage.filter((e) => e.testbed === report.project && e.covers.some((c) => categories.includes(c))).map((e) => e.shot));
  return all.filter((s) => pick.has(s));
}

function measure(m: PropertyMeasure, runs: StepRun[], coverage: readonly CoverageEntry[]): MeasureResult {
  const of = (tool: SuiteTool) => runs.filter((r) => r.step.tool === tool);
  const result = (label: string, values: MeasureValue[], extra: Partial<MeasureResult> = {}): MeasureResult => ({
    tool: m.tool,
    label,
    values,
    status: values.length
      ? (worst(
          values.map((v) => v.status),
          'not-run',
        ) as MeasureStatus)
      : 'not-run',
    ...extra,
  });
  switch (m.tool) {
    case 'parity': {
      const runsOf = of('parity');
      if (!runsOf.length) return result(`parity ${m.metric} (${m.pairs.join(', ')})`, [], { note: 'no parity step in this run' });
      return result(`parity ${m.metric} (${m.pairs.join(', ')})`, parityValues(m, runsOf), { limit: limitText(m.metric) });
    }
    case 'lookref': {
      const transform = m.transform ?? 'look';
      const label = `lookref ${m.metric} Cycles/Three.js, ${m.regions.join(', ')}${transform === 'legacy' ? ' (legacy, no look)' : ''}${m.categories ? ` [${m.categories.join(', ')}]` : ''}`;
      const run = of('lookref')[0];
      const r = run?.report as LookrefReport | undefined;
      if (!r) return result(label, [], { note: run ? 'no lookref report' : 'no lookref step in this run' });
      const values: MeasureValue[] = [];
      for (const shot of shotsFor(r, m.categories, coverage))
        for (const region of m.regions) {
          const c = r.shots[shot]?.renderers?.[transform]?.[region];
          if (c && Number.isFinite(c[m.metric])) values.push({ at: `${shot} ${region}`, value: c[m.metric], status: 'measured' });
        }
      return result(label, values, values.length ? { limit: 'none (reported)' } : { note: 'the run has no such region in the selected shots' });
    }
    case 'reference-library': {
      const label = `reference check ${m.metrics.join(', ')}, ${m.regions.join(', ')}${m.categories ? ` [${m.categories.join(', ')}]` : ''}`;
      const limit = `luminance drift ≤ ${referenceQc.maxLuminanceDrift}, ΔE ≤ ${referenceQc.maxDeltaE} (style.ts referenceQc)`;
      const run = of('reference-library')[0];
      if (!run || run.output === undefined) return result(label, [], { note: run?.error ?? 'no reference check in this run' });
      const lookref = of('lookref')[0]?.report as LookrefReport | undefined;
      const byId = new Map(coverage.map((e) => [e.id, e]));
      const values: MeasureValue[] = [];
      for (const e of parseReferenceCheck(run.output)) {
        const cov = byId.get(e.id);
        if (e.state === 'no-reference') continue;
        if (m.categories && !(cov && cov.covers.some((c) => m.categories!.includes(c as ReferenceCategory)))) continue;
        if (lookref && cov && cov.testbed !== lookref.project) continue;
        // a scene whose recorded reference has none of these regions checked nothing for this property: not a pass
        if (cov?.regions && !m.regions.some((r) => cov.regions!.includes(r))) continue;
        const devs = e.deviations.filter((d) => (m.regions as string[]).includes(d.region) && (m.metrics as string[]).includes(d.metric));
        if (devs.length) for (const d of devs) values.push({ at: `${e.id} ${d.renderer} ${d.region} ${d.metric}`, value: d.now, status: d.now === null ? 'not-run' : 'changed' });
        else values.push({ at: `${e.id}${cov ? ` (${cov.shot})` : ''}`, value: null, status: 'pass' });
      }
      return result(label, values, values.length ? { limit } : { limit, note: 'no recorded reference was checked for this property' });
    }
    case 'cycles-temporal': {
      const label = `cycles-temporal ${m.metric} per setting (Cycles only)`;
      const run = of('cycles-temporal')[0];
      const r = run?.report as TemporalReport | undefined;
      if (!r) return result(label, [], { note: run ? 'no cycles-temporal report' : 'not part of this run (--full runs it; --reuse=<run dir> reads one)' });
      const values: MeasureValue[] = [];
      for (const [shot, s] of Object.entries(r.shots))
        for (const [name, st] of Object.entries(s.settings)) {
          if (name === s.reference) continue;
          const value = m.metric === 'secondDifference' ? st.flicker?.secondDifference : st[m.metric];
          if (typeof value === 'number') values.push({ at: `${shot} ${name}`, value, status: 'measured' });
        }
      return result(label, values, { limit: 'none (reported)' });
    }
    case 'colorcheck': {
      const label = 'colorcheck mean ΔE per input and delivery pipeline';
      const run = of('colorcheck')[0];
      const r = run?.report as ColorcheckReport | undefined;
      if (!r) return result(label, [], { note: run ? 'no colorcheck report' : 'not part of this run (--full runs it; --reuse=<run dir> reads one)' });
      const values: MeasureValue[] = [];
      for (const [input, e] of Object.entries(r.inputs))
        for (const [pipeline, x] of Object.entries(e))
          if (typeof x?.image?.mean === 'number' && pipeline !== 'intermediateFloor') values.push({ at: `${input} ${pipeline}`, value: x.image.mean, status: 'measured' });
      return result(label, values, { limit: 'none (reported)' });
    }
    case 'test':
      return { tool: 'test', label: `${m.file}: ${m.what}`, status: 'test', values: [], note: 'run by npm run check, not by this suite' };
  }
}

/** One row per property: its measures and status. */
export function propertyRows(runs: StepRun[], properties: readonly RendererProperty[] = RENDERER_PROPERTIES, coverage: readonly CoverageEntry[] = []): PropertyRow[] {
  return properties.map((p) => {
    const measures = p.measures.map((m) => measure(m, runs, coverage));
    const statuses = measures.filter((m) => m.status !== 'test').map((m) => m.status as RowStatus);
    const status: RowStatus = p.class === 'not-compared' ? 'not-compared' : worst(statuses, 'not-run');
    return {
      id: p.id,
      name: p.name,
      class: p.class,
      status,
      measures,
      ...(p.cause ? { cause: p.cause } : {}),
      ...(p.reason ? { reason: p.reason } : {}),
      ...(p.note ? { note: p.note } : {}),
      doc: p.doc,
    };
  });
}

/** The verdict of one step, from its own report or output. */
export function stepSummary(run: StepRun): StepSummary {
  const { step } = run;
  const base = { id: step.id, tool: step.tool, project: step.project, runId: run.runId, dir: run.dir, reused: run.reused, exitCode: run.exitCode, seconds: run.seconds, load: run.load };
  // a step run here that ended without an exit code was killed (or never started): never a finished run
  const abnormal = !run.reused && run.exitCode === null;
  const exitNote = run.exitCode ? [`exit code ${run.exitCode}`] : abnormal && run.signal ? [`ended by ${run.signal}`] : [];
  if (step.tool === 'reference-library') {
    if (run.output === undefined) return { ...base, status: 'not-run', detail: [run.error ?? 'did not run'] };
    const entries = parseReferenceCheck(run.output);
    const changed = entries.filter((e) => e.state === 'changed');
    const unmeasured = entries.filter((e) => e.state === 'not-measured');
    const describe = (e: ReferenceCheckEntry) =>
      `${e.id} ${e.state === 'changed' ? 'CHANGED' : 'not measured'}: ${e.deviations.map((d) => `${d.renderer} ${d.region} ${d.metric} ${d.reference} → ${d.now ?? 'not measured'}`).join('; ')}`;
    if (changed.length) return { ...base, status: 'failed', detail: [...changed, ...unmeasured].map(describe) };
    if (unmeasured.length) return { ...base, status: 'incomplete', detail: unmeasured.map(describe) };
    if (run.exitCode !== 0) return { ...base, status: 'incomplete', detail: [...exitNote, 'no CHANGED entry was printed: the check did not finish'] };
    if (!entries.length) return { ...base, status: 'incomplete', detail: ['no reference entry was checked'] };
    return { ...base, status: 'ok', detail: [`${entries.filter((e) => e.state === 'matches').length} match, ${entries.filter((e) => e.state === 'no-reference').length} without a reference`] };
  }
  const report = run.report as { shots?: Record<string, unknown>; inputs?: Record<string, unknown> } | undefined;
  if (!report) return { ...base, status: 'not-run', detail: [run.error ?? 'no report', ...exitNote] };
  const missing = run.expectedShots.filter((s) => !report.shots?.[s]);
  const detail: string[] = missing.length ? [`missing shot(s): ${missing.join(', ')}`] : [];
  if (step.tool === 'parity') {
    const v = (report as ParityReport).verdict;
    if (!v) return { ...base, status: 'incomplete', detail: [...detail, 'the report has no verdict (parity writes one into every report since Part 3): run parity again'] };
    if (!v.acceptable) {
      const bad: string[] = [];
      for (const [shot, pairs] of Object.entries(v.shots))
        for (const [pair, x] of Object.entries(pairs)) {
          if (!x) continue;
          if ('error' in x) bad.push(`${shot} ${pair} error: ${x.error}`);
          else for (const m of x.metrics) if (m.category === 'regression' || m.category === 'new') bad.push(`${shot} ${pair} ${m.metric}=${m.value} ${m.category}`);
        }
      return { ...base, status: 'failed', detail: [...detail, 'parity verdict: NOT acceptable (the total pair decides)', ...bad] };
    }
  }
  if (missing.length) return { ...base, status: 'incomplete', detail };
  if (run.exitCode || abnormal) return { ...base, status: 'incomplete', detail: [...exitNote, `the tool ${run.exitCode ? 'failed' : 'did not exit normally'} although its report looks complete`] };
  return { ...base, status: 'ok', detail: step.tool === 'parity' ? ['parity verdict: acceptable'] : [] };
}

/** Fold the steps' reports into the summary. */
export function summarise(runs: StepRun[], opts: { properties?: readonly RendererProperty[]; coverage?: readonly CoverageEntry[] } = {}): Summary {
  const steps = runs.map(stepSummary);
  const rows = propertyRows(runs, opts.properties, opts.coverage);
  const baseline = runs.find((r) => r.step.tool === 'baseline')?.report as BaselineReport | undefined;
  const cost: CostRow[] = baseline
    ? Object.entries(baseline.shots).map(([shot, e]) => ({
        shot,
        threejsFrameMs: e.threejs.frameMs,
        threejsNextFrameMs: e.threejs.nextFrameMs,
        threejsRssMb: e.threejs.chromiumRssMb,
        cyclesBuildS: e.cycles.buildSeconds,
        cyclesFrameS: e.cycles.frameSeconds,
        cyclesNextFrameS: e.cycles.nextFrameSeconds,
        cyclesPeakRssMb: e.cycles.peakRssMb,
      }))
    : [];
  const failures = steps.filter((s) => s.status === 'failed').flatMap((s) => s.detail.map((d) => `${s.id}: ${d}`));
  const incomplete = steps.filter((s) => s.status === 'incomplete' || s.status === 'not-run').flatMap((s) => s.detail.map((d) => `${s.id}: ${d}`));
  return { steps, rows, cost, verdict: { exitCode: failures.length ? 1 : incomplete.length ? 2 : 0, failures, incomplete } };
}

// ---------------------------------------------------------------------------------------------------------------
// Output

/** One cell of a markdown table: a pipe or a line break in a detail would split the row. */
const cell = (v: unknown) =>
  String(v ?? '')
    .replaceAll('|', '\\|')
    .replace(/\r?\n/g, '<br>');

const fmt = (v: number | null) => (v === null ? '' : Number.isInteger(v) ? String(v) : v.toFixed(3));

/** summary.md: the steps, the verdict, one row per property and the cost table. */
export function summaryMarkdown(s: Summary, head: { runId: string; mode: SuiteMode; commit: string | null }): string {
  const L: string[] = [];
  const verdict = s.verdict.exitCode === 0 ? 'PASS' : s.verdict.exitCode === 1 ? 'FAIL' : 'INCOMPLETE';
  L.push(`# Renderer comparison ${head.runId} (${head.mode})`, '');
  L.push(`Commit ${head.commit ?? 'unknown'}. Verdict: **${verdict}** (exit code ${s.verdict.exitCode}).`, '');
  for (const f of s.verdict.failures) L.push(`- FAIL ${f}`);
  for (const f of s.verdict.incomplete) L.push(`- INCOMPLETE ${f}`);
  if (s.verdict.failures.length || s.verdict.incomplete.length) L.push('');
  L.push('## Steps', '', '| Step | Tool | Testbed | Run | Reused | Exit | Seconds | Load before → after | Status |', '|---|---|---|---|---|---|---|---|---|');
  for (const x of s.steps)
    L.push(
      `| ${x.id} | ${x.tool} | ${cell(x.project)} | ${cell(x.dir)} | ${x.reused ? 'yes' : 'no'} | ${x.exitCode ?? ''} | ${x.seconds ?? ''} | ${x.load ? `${x.load.before.join(' ')} → ${x.load.after.join(' ')}` : ''} | ${x.status}${x.detail.length ? `: ${cell(x.detail.join('; '))}` : ''} |`,
    );
  L.push('', '## Properties (brief §4.4)', '');
  L.push(
    "Status: the worst of the row's measures. Only the parity verdict (its total pair) and the reference check decide the exit code; renderer and material pairs are classified and reported, lookref values are reported.",
    '',
  );
  L.push('| Property | Class | Status | Measures | Cause, reason or note |', '|---|---|---|---|---|');
  for (const r of s.rows) {
    const measures = r.measures
      .map((m) => {
        const vals = m.values.map((v) => `${v.at}${v.value === null ? '' : ` ${fmt(v.value)}`}${v.status === 'measured' || v.status === 'pass' ? '' : ` ${v.status.toUpperCase()}`}`);
        return `${m.label}${m.limit ? ` [${m.limit}]` : ''}: ${m.status === 'test' ? m.note : vals.length ? vals.join('; ') : m.status.toUpperCase()}${m.status !== 'test' && m.note && !vals.length ? ` (${m.note})` : ''}`;
      })
      .join('<br>');
    L.push(`| ${r.name} | ${r.class} | ${r.status} | ${cell(measures) || '—'} | ${cell([r.cause, r.reason, r.note].filter(Boolean).join(' — '))} ([doc](${r.doc})) |`);
  }
  if (s.cost.length) {
    L.push('', '## Cost (baseline)', '', '| Shot | Three.js frame ms | next ms | RSS MB | Cycles build s | frame s | next s | peak RSS MB |', '|---|---|---|---|---|---|---|---|');
    for (const c of s.cost)
      L.push(
        `| ${cell(c.shot)} | ${c.threejsFrameMs} | ${c.threejsNextFrameMs} | ${c.threejsRssMb} | ${c.cyclesBuildS} | ${c.cyclesFrameS} | ${c.cyclesNextFrameS ?? ''} | ${c.cyclesPeakRssMb ?? ''} |`,
      );
  }
  return L.join('\n') + '\n';
}

/** The `renderer-compare` line of docs/benchmarks/history.jsonl (no local paths: run ids only). */
export function suiteHistoryLine(s: Summary, head: { runId: string; mode: SuiteMode } & Record<string, unknown>): Record<string, unknown> {
  return {
    kind: 'renderer-compare',
    ...head,
    steps: s.steps.map((x) => ({
      id: x.id,
      tool: x.tool,
      project: x.project ?? null,
      runId: x.runId ?? null,
      reused: x.reused,
      exitCode: x.exitCode,
      seconds: x.seconds ?? null,
      load: x.load ?? null,
      status: x.status,
    })),
    properties: Object.fromEntries(s.rows.map((r) => [r.id, r.status])),
    exitCode: s.verdict.exitCode,
  };
}

/** The `parity` line of docs/benchmarks/history.jsonl: the metrics of every pair and the tool's own verdict counts. */
export function parityHistoryLine(report: ParityReport & { profile?: string; poseSource?: string; machine?: unknown }): Record<string, unknown> {
  const shots: Record<string, unknown> = {};
  for (const [shot, res] of Object.entries(report.shots)) {
    const pairs: Record<string, unknown> = {};
    for (const pair of ['total', 'renderer', 'material', 'pose'] as const) {
      const x = res[pair];
      if (x) pairs[pair] = x.error ? { error: x.error } : (x.metrics ?? null);
    }
    shots[shot] = { frame: res.frame ?? null, ...pairs };
  }
  const counts: Record<string, unknown> = {};
  for (const [shot, pairs] of Object.entries(report.verdict?.shots ?? {}))
    counts[shot] = Object.fromEntries(Object.entries(pairs).map(([pair, x]) => [pair, x && 'error' in x ? { error: x.error } : x?.counts]));
  return {
    kind: 'parity',
    runId: report.runId ?? null,
    project: report.project,
    quality: report.quality,
    profile: report.profile ?? null,
    poseSource: report.poseSource ?? null,
    commit: report.software?.commit ?? null,
    machine: report.machine ?? null,
    software: report.software ?? null,
    fingerprints: report.fingerprints ?? null,
    shots,
    verdict: report.verdict ? { acceptable: report.verdict.acceptable, counts } : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Effect-cost variants (src/cli/bench-render.ts; brief §4.5)

/** The Three.js tier knobs bench-render varies. */
export interface TierKnobs {
  samples: number;
  shadowMapSize: number;
  textureSize: number;
  ao: boolean;
  dof: boolean;
  envMap: boolean;
}

/** Values tried for each numeric knob (the range the tiers use). */
export const KNOB_VALUES = Object.freeze({ samples: [0, 2, 4], shadowMapSize: [512, 1024, 2048], textureSize: [256, 512, 1024] });

/**
 * The variants of a tier: `base` is the tier with ambient occlusion, depth of field and environment reflections off;
 * `envMap`, `ao`, `dof` turn one effect on, `all` all three (the variants bench-render always had); each numeric knob
 * at each other value of KNOB_VALUES (`samples=0`, `shadowMapSize=512`, `textureSize=256`, …) changes that knob alone
 * from the base. Every variant differs from the base in exactly the setting its name says.
 */
export function benchVariants<T extends TierKnobs>(tier: T): Record<string, T> {
  const base = { ...tier, ao: false, dof: false, envMap: false };
  const out: Record<string, T> = { base, envMap: { ...base, envMap: true }, ao: { ...base, ao: true }, dof: { ...base, dof: true }, all: { ...base, ao: true, dof: true, envMap: true } };
  for (const [k, values] of Object.entries(KNOB_VALUES) as Array<[keyof typeof KNOB_VALUES, readonly number[]]>) for (const v of values) if (v !== tier[k]) out[`${k}=${v}`] = { ...base, [k]: v };
  return out;
}

/** The times bench-render renders each shot at, in seconds; the first is left out of the timing (shader compile). */
export const BENCH_TIMES: readonly number[] = Object.freeze([1, 1.2, 1.4]);

/**
 * The three times of a shot of `frames` rendered frames: BENCH_TIMES when the shot is long enough for them, else a
 * third, two thirds and the end of it. Always three different frames: past its end a shot repeats its last frame, and
 * timing that twice measures one frame, not two. A shot with fewer than three frames is refused.
 */
export function benchTimes(shot: string, frames: number, fps: number): number[] {
  const last = frames - 1;
  if (last < BENCH_TIMES.length - 1) throw new Error(`${shot} has ${frames} frame(s); bench-render needs ${BENCH_TIMES.length} different ones`);
  if (Math.round(BENCH_TIMES[BENCH_TIMES.length - 1] * fps) <= last) return [...BENCH_TIMES];
  return BENCH_TIMES.map((_, i) => Math.floor((last * (i + 1)) / BENCH_TIMES.length) / fps);
}
