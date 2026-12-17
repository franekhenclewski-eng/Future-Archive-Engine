/**
 * What a run must have proved before it may end `succeeded` or `awaiting-approval` (HistoryEntry.evidence). The list
 * grows as the pipeline gains the steps that prove each thing: the QC verdict (stages/qc.ts), the validation of the
 * encoded film (`video`, stages/compose.ts: validateVideo, ok required), then the catalogue registration (`registered`).
 */
import type { RunEvidence } from './production.js';

export type EvidenceKey = keyof RunEvidence;

export const REQUIRED_EVIDENCE: readonly EvidenceKey[] = ['qc', 'video'];
