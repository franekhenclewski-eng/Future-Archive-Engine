/**
 * Everything the checks say about a spec before anything is drawn, for its three readers: `fae validate`, the preflight
 * (`spec.valid`) and the first stage of a run. The story validator (engines/story) knows the spec and the plans; the
 * render backends (backends.ts) and the staging against the measured bodies (staging.ts) belong to the pipeline. Only the
 * story validator reports errors; the other two warn. Their warnings come first: they say what the picture will show, and
 * the preflight writes out only the first five.
 *
 * Regression: the preflight and the run asked the story validator alone, so a hand that cannot reach its key, a seat at
 * another height than its chair and a shot that falls back to Three.js were named by `fae validate` only. Then a cast
 * member's character file that cannot be read stopped the backends' check, and with it hid every error of the spec.
 */
import type { ProductionSpec } from '../core/schema.js';
import { validateSpec } from '../engines/story/index.js';
import { backendIssues } from './backends.js';
import { reachIssues } from './staging.js';

export interface SpecIssue {
  severity: 'error' | 'warning';
  shot?: string;
  message: string;
}

/** A check of the pipeline; where it cannot read a spec that the story validator refuses, a warning that says so. */
function warnings(what: string, check: (spec: ProductionSpec) => SpecIssue[], spec: ProductionSpec, story: SpecIssue[]): SpecIssue[] {
  try {
    return check(spec);
  } catch (e) {
    if (story.some((i) => i.severity === 'error')) return [{ severity: 'warning', message: `the check of ${what} could not run: ${(e as Error).message}` }];
    throw e;
  }
}

export function specIssues(spec: ProductionSpec): SpecIssue[] {
  const story = validateSpec(spec);
  return [...warnings('the render backends', backendIssues, spec, story), ...warnings('the staging', reachIssues, spec, story), ...story];
}
