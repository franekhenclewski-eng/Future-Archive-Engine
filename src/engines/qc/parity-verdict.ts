/**
 * Parity verdict categories (docs/BENCHMARKING.md §Parity verdicts): a parity comparison that fails its limits is not
 * automatically a regression. Some gaps are known and explained (docs/character-visual/09-shared-identity-models.md
 * §9.2.6: the shadow policy and the ambient model make Three.js figures brighter), and they are listed with the value
 * measured when they were explained in config/parity-known.json. The limits themselves (PARITY_LIMITS) do not change.
 *
 * Per metric of a comparison:
 *   pass        inside the limits, nothing recorded
 *   resolved    inside the limits although a known gap is recorded: the record is stale and should be removed
 *   known       outside the limits, recorded, and no further outside than recorded (+ drift)
 *   regression  outside the limits, recorded, but further outside than recorded by more than the drift
 *   new         outside the limits and not recorded: an unexplained failure
 *
 * "How far outside" is the relative excess over the violated bound: (min − v) / min or (v − max) / max, 0 inside.
 * The drift absorbs sampling noise between runs (default 0.03: three percent of the bound).
 */
import type { ParityMetric } from './parity.js';

export type ParityCategory = 'pass' | 'resolved' | 'known' | 'regression' | 'new';

export interface KnownParityGap {
  project: string;
  quality: string;
  shot: string;
  pair: string;
  metric: ParityMetric;
  /** the value measured when the gap was explained */
  value: number;
  /** the parity run that measured it */
  run: string;
  /** why it fails, in one sentence */
  cause: string;
  /** where the cause is documented (repository path, optional #anchor) */
  doc: string;
}

export interface ParityLimit {
  min?: number;
  max?: number;
}

export interface MetricVerdict {
  metric: ParityMetric;
  value: number;
  category: ParityCategory;
  excess: number;
  known?: KnownParityGap;
}

export const PARITY_DRIFT = 0.03;

/** Relative excess of v over the bound it violates; 0 when v is inside the limit. */
export function limitExcess(v: number, lim: ParityLimit): number {
  if (!Number.isFinite(v)) return Infinity;
  if (lim.min !== undefined && v < lim.min) return (lim.min - v) / Math.abs(lim.min || 1);
  if (lim.max !== undefined && v > lim.max) return (v - lim.max) / Math.abs(lim.max || 1);
  return 0;
}

/** The category of one metric of one comparison. */
export function classifyMetric(metric: ParityMetric, value: number, lim: ParityLimit, known: KnownParityGap | undefined, drift = PARITY_DRIFT): MetricVerdict {
  const excess = limitExcess(value, lim);
  if (excess === 0) return { metric, value, excess, category: known ? 'resolved' : 'pass', ...(known ? { known } : {}) };
  if (!known) return { metric, value, excess, category: 'new' };
  const recorded = limitExcess(known.value, lim);
  return { metric, value, excess, known, category: excess <= recorded + drift ? 'known' : 'regression' };
}

/** Every metric of one comparison, classified against the known gaps of that project/quality/shot/pair. */
export function classifyComparison(
  key: { project: string; quality: string; shot: string; pair: string },
  metrics: Partial<Record<ParityMetric, number>>,
  limits: Partial<Record<ParityMetric, ParityLimit>>,
  knownGaps: KnownParityGap[],
  drift = PARITY_DRIFT,
): MetricVerdict[] {
  const mine = knownGaps.filter((g) => g.project === key.project && g.quality === key.quality && g.shot === key.shot && g.pair === key.pair);
  return (Object.entries(limits) as [ParityMetric, ParityLimit][])
    .filter(([m]) => metrics[m] !== undefined)
    .map(([m, lim]) =>
      classifyMetric(
        m,
        metrics[m]!,
        lim,
        mine.find((g) => g.metric === m),
        drift,
      ),
    );
}

/** Counts per category, and whether the comparison is acceptable (no regression and no new failure). */
export function summariseVerdicts(v: MetricVerdict[]): { counts: Record<ParityCategory, number>; acceptable: boolean } {
  const counts: Record<ParityCategory, number> = { pass: 0, resolved: 0, known: 0, regression: 0, new: 0 };
  for (const x of v) counts[x.category]++;
  return { counts, acceptable: counts.regression === 0 && counts.new === 0 };
}

/** Validate the known-gap list (config/parity-known.json); throws on a malformed entry. */
export function parseKnownGaps(raw: unknown, metrics: readonly string[]): KnownParityGap[] {
  const list = (raw as { gaps?: unknown }).gaps;
  if (!Array.isArray(list)) throw new Error('parity-known: expected { "gaps": [...] }');
  return list.map((g, i) => {
    const e = g as Record<string, unknown>;
    for (const k of ['project', 'quality', 'shot', 'pair', 'metric', 'run', 'cause', 'doc'] as const)
      if (typeof e[k] !== 'string' || !e[k]) throw new Error(`parity-known gap ${i}: ${k} must be a non-empty string`);
    if (typeof e.value !== 'number' || !Number.isFinite(e.value)) throw new Error(`parity-known gap ${i}: value must be a number`);
    if (!metrics.includes(e.metric as string)) throw new Error(`parity-known gap ${i}: unknown metric ${String(e.metric)}`);
    return e as unknown as KnownParityGap;
  });
}
