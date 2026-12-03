/** Public interface of the quality-control engine. Contract: see manifest.ts. */
export { manifest } from './manifest.js';
export { runChecks, productionBlockers, overallStatus, type CheckResult, type CheckStatus, type QcInputs } from './checks.js';
export { makePreviews, writeReport, summarize, type QcReport } from './report.js';
