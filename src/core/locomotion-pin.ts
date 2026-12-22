/**
 * The locomotion pin (docs/FOOT_CONTACT.md, "Locomotion 2.0.0"): the productions that keep legacy locomotion 1.0.0,
 * byte-identical to the films that were made. The protected productions keep the pipeline they were made with;
 * changing it is the owner's decision ("Unpin ARCHIVE 001–003 and re-render with locomotion 2?"). Every other
 * production uses the contact-space locomotion plan 2.0.0.
 *
 * These are the only readers of the pin: the payload, the shot keys, Cycles, audio, QC, the validator and the
 * reports call them. No environment variable or config key selects legacy.
 */
import { PROTECTED_PRODUCTIONS } from './delivery.js';

export const LOCOMOTION_PLAN_VERSION = '2.0.0';
export const LOCOMOTION_LEGACY_VERSION = '1.0.0';

export const LEGACY_LOCOMOTION_PRODUCTIONS: readonly string[] = [...PROTECTED_PRODUCTIONS];

export function locomotionVersionFor(specId: string, pins: readonly string[] = LEGACY_LOCOMOTION_PRODUCTIONS): '2.0.0' | '1.0.0' {
  return pins.includes(specId) ? LOCOMOTION_LEGACY_VERSION : LOCOMOTION_PLAN_VERSION;
}

/** The locomotion a report names for a production (production plan, character contracts). */
export type LocomotionLabel = 'locomotion 2.0.0 (plan)' | 'legacy 1.0.0 (pinned)';
export function locomotionLabel(specId: string, pins: readonly string[] = LEGACY_LOCOMOTION_PRODUCTIONS): LocomotionLabel {
  return pins.includes(specId) ? `legacy ${LOCOMOTION_LEGACY_VERSION} (pinned)` : `locomotion ${LOCOMOTION_PLAN_VERSION} (plan)`;
}

export function locomotionModeFor(specId: string, pins: readonly string[] = LEGACY_LOCOMOTION_PRODUCTIONS): 'plan' | 'legacy' {
  return pins.includes(specId) ? 'legacy' : 'plan';
}
