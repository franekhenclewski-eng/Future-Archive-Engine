/**
 * Everything the checks say about a spec before anything is drawn, for its three readers: `fae validate`, the preflight
 * (`spec.valid`) and the first stage of a run. The story validator (engines/story) knows the spec and the plans; the
 * render backends (backends.ts) and the staging against the measured bodies (staging.ts) belong to the pipeline. Only the
 * story validator reports errors; the other two warn. Their warnings come first: they say what the picture will show, and
 * the preflight writes out only the first five.
 *
 * Regression: the preflight and the run asked the story validator alone, so a hand that cannot reach its key, a seat at
 * another height than its chair and a shot that falls back to Three.js were named by `fae validate` only.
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

export const specIssues = (spec: ProductionSpec): SpecIssue[] => [...backendIssues(spec), ...reachIssues(spec), ...validateSpec(spec)];
