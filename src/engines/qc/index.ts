/** Public interface of the quality-control engine. Contract: see manifest.ts. */
export { manifest } from './manifest.js';
export { runChecks, productionBlockers, overallStatus, type CheckResult, type CheckStatus, type QcInputs } from './checks.js';
export { makePreviews, writeReport, summarize, contextBlockers, type QcReport, type RunContext } from './report.js';
export { framingIssues, exposureVerdict, classifyNarrationLine, captionSyncIssues, type CharacterViewSample, type FramingIssue, type LineCheck } from './analysis.js';
