/**
 * The production QC check `foot-contact`: do the feet of every character hold on the ground, in every shot, on the
 * backend that drew it (docs/FOOT_CONTACT.md)?
 *
 * The render backend measures the drawn body when it renders the shot and records a FootContactSummary in the shot's
 * state; a reused shot keeps the record of its render, so QC reads the same measurement again. This check judges the
 * recorded values against the owner's limits (FOOT_CONTACT_LIMITS, character/contact-metrics.ts), not the record's own
 * verdict alone.
 *
 * - `fail` (blocks): a value over its limit, a discontinuity, an unexplained lock loss, a frame that is not the same
 *   when it is evaluated on its own, something the record could not measure, or no measurement at all. A shot with
 *   characters and no measurement is a gap in the evidence, never a pass; the next run closes it for a Three.js shot,
 *   whose feet the render stage measures without rendering it again (pipeline/shot-render.ts). A record that is not evidence about the
 *   delivered frames fails too: one made with another version of the metrics (what passed then may not pass now), or by
 *   another backend than the one that drew the shot. So does motion of the other kind: legacy in a production that is
 *   not pinned to it, and anything else in one that is.
 * - `warn` (does not block): a production pinned to, and drawn with, legacy locomotion. The owner decides whether it is
 *   made again.
 * - `pass`: every shot with characters is measured and within every limit, or no shot has a character.
 */
import { locomotionVersionFor, LOCOMOTION_LEGACY_VERSION } from '../../core/locomotion-pin.js';
import type { ProductionSpec } from '../../core/schema.js';
import { CONTACT_METRICS_VERSION, FOOT_CONTACT_LIMITS, type FootContactSummary } from '../character/index.js';
import type { CheckResult } from './checks.js';

const TITLE = 'Feet hold on the ground (drift, penetration, lift, IK error, pops, lost contact)';

/** The measured values with their limits: millimetres, then counts. */
const VALUES: ReadonlyArray<{ name: string; unit: ' mm' | ''; limit: number; of: (s: FootContactSummary) => number }> = [
  { name: 'stance drift', unit: ' mm', limit: FOOT_CONTACT_LIMITS.driftMm, of: (s) => s.maxMm.drift },
  { name: 'ground penetration', unit: ' mm', limit: FOOT_CONTACT_LIMITS.penetrationMm, of: (s) => s.maxMm.penetration },
  { name: 'stance lift', unit: ' mm', limit: FOOT_CONTACT_LIMITS.liftMm, of: (s) => s.maxMm.lift },
  { name: 'IK contact error', unit: ' mm', limit: FOOT_CONTACT_LIMITS.ikErrorMm, of: (s) => s.maxMm.ikError },
  { name: 'discontinuities', unit: '', limit: FOOT_CONTACT_LIMITS.discontinuities, of: (s) => s.discontinuities },
  { name: 'unexplained lock losses', unit: '', limit: FOOT_CONTACT_LIMITS.unexplainedLockLoss, of: (s) => s.unexplainedLockLoss },
  { name: 'fresh-frame mismatch', unit: ' mm', limit: 0, of: (s) => s.freshMismatchMm },
  { name: 'swing drag', unit: ' mm', limit: FOOT_CONTACT_LIMITS.driftMm, of: (s) => s.maxMm.drag },
];
/** The ones a passing check names: the distances that may be more than zero. */
const DISTANCES = VALUES.filter((v) => v.unit && v.limit > 0);

/**
 * A value as text: a decimal for millimetres, and as many more as it takes to tell a value over its limit from the limit
 * (5.04 mm is not "5.0 mm (limit 5 mm)"). A recorded NaN or Infinity comes back from JSON as null.
 */
function show(v: number, unit: string, limit?: number): string {
  if (!Number.isFinite(v)) return 'not a number';
  if (!unit) return `${v}`;
  let digits = v < 0.1 && v > 0 ? 4 : 1;
  while (limit !== undefined && v > limit && Number(v.toFixed(digits)) <= limit && digits < 9) digits++;
  return `${v.toFixed(digits)}${unit}`;
}

/** Why one measurement does not pass (empty: it passes). A value that is not a number does not pass. */
export function footContactIssues(s: FootContactSummary): string[] {
  const out = VALUES.filter((v) => !(v.of(s) <= v.limit + 1e-9 && Number.isFinite(v.of(s)))).map((v) => `${v.name} ${show(v.of(s), v.unit, v.limit)} (limit ${v.limit}${v.unit})`);
  // what was not measured says more than the zeros beside it
  if (s.unmeasured?.length) out.unshift(`not measured: ${s.unmeasured.slice(0, 3).join(' | ')}${s.unmeasured.length > 3 ? ` | and ${s.unmeasured.length - 3} more` : ''}`);
  return out.length || s.pass ? out : [`the measurement did not pass${s.report ? ` (${s.report})` : ''}`];
}

/** What a shot's state says about its feet, and which backend drew it (ShotState in src/pipeline/state.ts; absent: Three.js). */
export type FootContactStates = Readonly<Record<string, { footContact?: FootContactSummary; backend?: string } | undefined>>;

/** Why a record is no evidence about the frames of its shot (undefined: it is). */
function notEvidence(f: FootContactSummary, drawnBy: string): string | undefined {
  if (f.version !== CONTACT_METRICS_VERSION) return `measured with contact metrics ${f.version}, this engine judges by ${CONTACT_METRICS_VERSION}`;
  if (f.backend !== drawnBy) return `measured on ${f.backend}, drawn by ${drawnBy}`;
  return undefined;
}

export function footContactCheck(spec: ProductionSpec, states: FootContactStates): CheckResult {
  const shots = spec.shots.filter((s) => s.characters.length > 0).map((s) => ({ id: s.id, footContact: states[s.id]?.footContact, drawnBy: states[s.id]?.backend ?? 'threejs' }));
  const expected = locomotionVersionFor(spec.id);
  const data = { locomotion: expected, limits: { ...FOOT_CONTACT_LIMITS }, shots: Object.fromEntries(shots.map((s) => [s.id, s.footContact ?? null])) };
  const result = (status: CheckResult['status'], detail: string): CheckResult => ({
    id: 'foot-contact',
    title: TITLE,
    status,
    detail,
    data,
    ...(status === 'warn' ? { blocksProduction: false } : {}),
  });
  if (!shots.length) return result('pass', 'no shot has a character');

  // a reused shot keeps the record of its render; only a missing or an older one is made again without --force, and only
  // by a backend that can measure a shot it does not draw (feetToMeasure in pipeline/shot-render.ts)
  const again = (bad: ReadonlyArray<{ id: string; why: string }>): CheckResult => {
    const ids = bad.map((b) => b.id);
    const open = shots.filter((s) => ids.includes(s.id) && s.drawnBy === 'threejs' && s.footContact?.version !== CONTACT_METRICS_VERSION).map((s) => s.id);
    const measure = open.length ? `. The next run measures ${open.join(', ')} again without rendering` : '';
    return result('fail', `${bad.map((b) => `${b.id} ${b.why}`).join('; ')}. Render again: ${ids.join(', ')} (--force=${ids.join(',')})${measure}`);
  };
  const otherKind = shots
    .filter((s) => s.footContact && s.footContact.locomotion !== expected)
    .map((s) => ({ id: s.id, why: `drawn with locomotion ${s.footContact!.locomotion}, this production ${expected === LOCOMOTION_LEGACY_VERSION ? 'is pinned to' : 'uses'} ${expected}` }));

  if (expected === LOCOMOTION_LEGACY_VERSION) {
    if (otherKind.length) return again(otherKind);
    const said = shots.map(({ id, footContact: f }) => {
      if (!f) return `${id} not measured`;
      // legacy has no leg IK, so there is no IK error to give; a record of older metrics has no swing drag
      const values = VALUES.filter((v) => v.name !== 'IK contact error' && v.of(f) !== undefined).map((v) => `${v.name} ${show(v.of(f), v.unit)}`);
      const notes = [
        ...(f.version === CONTACT_METRICS_VERSION ? [] : [`metrics ${f.version}, now ${CONTACT_METRICS_VERSION}`]),
        ...(f.unmeasured?.length ? [`not measured: ${f.unmeasured[0]}${f.unmeasured.length > 1 ? ` and ${f.unmeasured.length - 1} more` : ''}`] : []),
      ];
      return `${id}${notes.length ? ` (${notes.join('; ')})` : ''} ${values.join(', ')}`;
    });
    return result('warn', `pinned to legacy locomotion ${LOCOMOTION_LEGACY_VERSION} (owner decision pending): ${said.join('; ')}`);
  }

  const bad: Array<{ id: string; why: string }> = [];
  for (const { id, footContact: f, drawnBy } of shots) {
    const other = otherKind.find((o) => o.id === id);
    if (!f) bad.push({ id, why: 'no foot-contact measurement' });
    else if (other) bad.push(other);
    else {
      const why = notEvidence(f, drawnBy) ?? footContactIssues(f).join(', ');
      if (why) bad.push({ id, why: `${f.backend}: ${why}` });
    }
  }
  if (bad.length) return again(bad);
  const worst = DISTANCES.map((v) => `${v.name} ${show(Math.max(...shots.map((s) => v.of(s.footContact!))), v.unit)}`);
  // a finding of the measurement that does not gate (contact-metrics.ts ContactWarning) is still said
  const noted = shots.flatMap((s) => (s.footContact!.warnings ?? []).map((w) => `${s.id} ${w.cast}.${w.side} ${w.code} ${show(w.valueMm, ' mm')} in ${w.frames} frame(s)`));
  return result('pass', `${shots.length} shot(s) with characters measured; worst: ${worst.join(', ')}; no pop, no unexplained lost contact${noted.length ? `; noted: ${noted.join(', ')}` : ''}`);
}
