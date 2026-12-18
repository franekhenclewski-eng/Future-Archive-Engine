/**
 * A vitest reporter that `npm run verify` (scripts/verify.mjs, step F6) adds next to the JSON reporter. vitest 5.1.2's
 * JSON report leaves out the errors of describe blocks (a `beforeAll` or `afterAll` hook of the block that throws or
 * times out) and the unhandled errors and rejections, so a run with one of them next to a timed-out test looked like
 * timeouts only. This reporter writes them, read through vitest's public reporter API, as JSON to the file named by
 * $FAE_VITEST_ERRORS_FILE (vitestRunErrors in verify-steps.mjs, read back by vitestAudit). It writes nothing when that
 * variable is unset.
 */
import fs from 'node:fs';
import path from 'node:path';
import { VITEST_ERRORS_ENV, vitestRunErrors } from './verify-steps.mjs';

export default class VitestErrorsReporter {
  /**
   * @param {ReadonlyArray<any>} testModules
   * @param {ReadonlyArray<any>} unhandledErrors
   * @param {string} reason
   */
  onTestRunEnd(testModules, unhandledErrors, reason) {
    const file = process.env[VITEST_ERRORS_ENV];
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(vitestRunErrors(testModules, unhandledErrors, reason), null, 2) + '\n');
  }
}
