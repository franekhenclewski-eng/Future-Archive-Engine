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
 *   when it is evaluated on its own, legacy motion in a production that is not pinned to it, something that could not be
 *   measured (named), a record of other metrics (CONTACT_METRICS_VERSION: it could pass or fail differently today), or no
 *   measurement at all. A shot with characters and no measurement is a gap in the evidence, never a pass; the next run
 *   closes it: the render stage measures a finished Three.js shot again without rendering it (pipeline/shot-render.ts).
 * - `warn` (does not block): a production pinned to legacy locomotion. The owner decides whether it is made again.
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
];

/** A value as text: a decimal for millimetres; a recorded NaN or Infinity comes back from JSON as null. */
const show = (v: number, unit: string): string => (Number.isFinite(v) ? `${unit ? v.toFixed(v < 0.1 && v > 0 ? 4 : 1) : v}${unit}` : 'not a number');

/** Why one measurement does not pass (empty: it passes). A value that is not a number does not pass. */
export function footContactIssues(s: FootContactSummary): string[] {
  const out = VALUES.filter((v) => !(v.of(s) <= v.limit + 1e-9 && Number.isFinite(v.of(s)))).map((v) => `${v.name} ${show(v.of(s), v.unit)} (limit ${v.limit}${v.unit})`);
  // what was not measured says more than the zeros beside it
  if (s.unmeasured?.length) out.unshift(`not measured: ${s.unmeasured.slice(0, 3).join(' | ')}${s.unmeasured.length > 3 ? ` | and ${s.unmeasured.length - 3} more` : ''}`);
  if (s.version !== CONTACT_METRICS_VERSION) out.unshift(`measured with foot-contact metrics ${s.version}, these limits need ${CONTACT_METRICS_VERSION}`);
  return out.length || s.pass ? out : [`the measurement did not pass${s.report ? ` (${s.report})` : ''}`];
}

/** What a shot's state says about its feet (ShotState in src/pipeline/state.ts). */
export type FootContactStates = Readonly<Record<string, { footContact?: FootContactSummary } | undefined>>;

export function footContactCheck(spec: ProductionSpec, states: FootContactStates): CheckResult {
  const shots = spec.shots.filter((s) => s.characters.length > 0).map((s) => ({ id: s.id, footContact: states[s.id]?.footContact }));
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

  if (expected === LOCOMOTION_LEGACY_VERSION) {
    const said = shots.map(({ id, footContact: f }) => {
      if (!f) return `${id} not measured`;
      // legacy has no leg IK, so there is no IK error to give
      const values = VALUES.filter((v) => v.name !== 'IK contact error').map((v) => `${v.name} ${show(v.of(f), v.unit)}`);
      const notes = [
        ...(f.locomotion === expected ? [] : [`drawn with locomotion ${f.locomotion}`]),
        ...(f.version === CONTACT_METRICS_VERSION ? [] : [`metrics ${f.version}, now ${CONTACT_METRICS_VERSION}`]),
        ...(f.unmeasured?.length ? [`not measured: ${f.unmeasured[0]}${f.unmeasured.length > 1 ? ` and ${f.unmeasured.length - 1} more` : ''}`] : []),
      ];
      return `${id}${notes.length ? ` (${notes.join('; ')})` : ''} ${values.join(', ')}`;
    });
    return result('warn', `pinned to legacy locomotion ${LOCOMOTION_LEGACY_VERSION} (owner decision pending): ${said.join('; ')}`);
  }

  const bad: Array<{ id: string; why: string }> = [];
  for (const { id, footContact: f } of shots) {
    if (!f) bad.push({ id, why: 'no foot-contact measurement' });
    else if (f.locomotion !== expected) bad.push({ id, why: `drawn with locomotion ${f.locomotion}, this production uses ${expected}` });
    else {
      const issues = footContactIssues(f);
      if (issues.length) bad.push({ id, why: `${f.backend}: ${issues.join(', ')}` });
    }
  }
  if (bad.length) return result('fail', `${bad.map((b) => `${b.id} ${b.why}`).join('; ')}. Render again: ${bad.map((b) => b.id).join(', ')}`);
  const worst = VALUES.slice(0, 4).map((v) => `${v.name} ${show(Math.max(...shots.map((s) => v.of(s.footContact!))), v.unit)}`);
  return result('pass', `${shots.length} shot(s) with characters measured; worst: ${worst.join(', ')}; no pop, no unexplained lost contact`);
}
