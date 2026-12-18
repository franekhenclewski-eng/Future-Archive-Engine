/**
 * What a run must have proved before it may end `succeeded` or `awaiting-approval` (HistoryEntry.evidence): the QC
 * verdict (stages/qc.ts), the validation of the encoded film (`video`, stages/compose.ts: validateVideo, ok required)
 * and the catalogue registration (`registered`, stages/register.ts: the version number the film was registered as).
 */
import type { RunEvidence } from './production.js';

export type EvidenceKey = keyof RunEvidence;

export const REQUIRED_EVIDENCE: readonly EvidenceKey[] = ['qc', 'video', 'registered'];
