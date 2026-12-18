/**
 * What a run must have proved before it may end `succeeded` or `awaiting-approval` (HistoryEntry.evidence). The list
 * grows as the pipeline gains the steps that prove each thing: the QC verdict first; then the validation of the encoded
 * film (`video`) and the catalogue registration (`registered`).
 */
import type { RunEvidence } from './production.js';

export type EvidenceKey = keyof RunEvidence;

export const REQUIRED_EVIDENCE: readonly EvidenceKey[] = ['qc'];
