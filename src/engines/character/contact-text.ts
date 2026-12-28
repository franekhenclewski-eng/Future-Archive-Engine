/**
 * A foot-contact measurement in words: the measured values with their limits, a value as text, and why a measurement
 * does not pass. The film check (qc/foot-contact-check.ts) and the warning of the Cycles adapter (cycles/render-shot.ts)
 * read it here, so the same measurement is never within its limit in one place and over it in the other.
 */
import { FOOT_CONTACT_LIMITS, type FootContactSummary } from './contact-metrics.js';

/** One value of a FootContactSummary, with its limit. */
export interface ContactValue {
  name: string;
  unit: ' mm' | '';
  limit: number;
  of: (s: FootContactSummary) => number;
}

/** The measured values with their limits: millimetres, then counts. */
export const CONTACT_VALUES: readonly ContactValue[] = [
  { name: 'stance drift', unit: ' mm', limit: FOOT_CONTACT_LIMITS.driftMm, of: (s) => s.maxMm.drift },
  { name: 'ground penetration', unit: ' mm', limit: FOOT_CONTACT_LIMITS.penetrationMm, of: (s) => s.maxMm.penetration },
  { name: 'stance lift', unit: ' mm', limit: FOOT_CONTACT_LIMITS.liftMm, of: (s) => s.maxMm.lift },
  { name: 'IK contact error', unit: ' mm', limit: FOOT_CONTACT_LIMITS.ikErrorMm, of: (s) => s.maxMm.ikError },
  { name: 'discontinuities', unit: '', limit: FOOT_CONTACT_LIMITS.discontinuities, of: (s) => s.discontinuities },
  { name: 'unexplained lock losses', unit: '', limit: FOOT_CONTACT_LIMITS.unexplainedLockLoss, of: (s) => s.unexplainedLockLoss },
  { name: 'fresh-frame mismatch', unit: ' mm', limit: 0, of: (s) => s.freshMismatchMm },
  { name: 'swing drag', unit: ' mm', limit: FOOT_CONTACT_LIMITS.driftMm, of: (s) => s.maxMm.drag },
];

/**
 * A value as text: a decimal for millimetres, and as many more as it takes to tell a value over its limit from the limit
 * (5.04 mm is not "5.0 mm (limit 5 mm)"). A recorded NaN or Infinity comes back from JSON as null.
 */
export function contactValueText(v: number, unit: string, limit?: number): string {
  if (!Number.isFinite(v)) return 'not a number';
  if (!unit) return `${v}`;
  let digits = v < 0.1 && v > 0 ? 4 : 1;
  while (limit !== undefined && v > limit && Number(v.toFixed(digits)) <= limit && digits < 9) digits++;
  return `${v.toFixed(digits)}${unit}`;
}

/** Why one measurement does not pass (empty: it passes). A value that is not a number does not pass. */
export function footContactIssues(s: FootContactSummary): string[] {
  const out = CONTACT_VALUES.filter((v) => !(v.of(s) <= v.limit + 1e-9 && Number.isFinite(v.of(s)))).map((v) => `${v.name} ${contactValueText(v.of(s), v.unit, v.limit)} (limit ${v.limit}${v.unit})`);
  if (s.flights?.faults) out.push(`${s.flights.faults} of ${s.flights.planned} flights of a run with a foot on the floor or a pelvis that does not fall freely (limit 0)`);
  // what was not measured says more than the zeros beside it
  if (s.unmeasured?.length) out.unshift(`not measured: ${s.unmeasured.slice(0, 3).join(' | ')}${s.unmeasured.length > 3 ? ` | and ${s.unmeasured.length - 3} more` : ''}`);
  return out.length || s.pass ? out : [`the measurement did not pass${s.report ? ` (${s.report})` : ''}`];
}
