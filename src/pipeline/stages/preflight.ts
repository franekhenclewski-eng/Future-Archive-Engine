/**
 * The dependency checks before rendering (tools, renderers, characters, audio, disk, memory, output, resume,
 * protection). No check runs yet: the stage records itself done with the detail "no checks yet".
 */
import type { PreflightOutcome, RunContext } from '../run-context.js';

export async function preflightStage(ctx: RunContext): Promise<PreflightOutcome> {
  const outcome: PreflightOutcome = { checks: [], blocking: false };
  ctx.preflight = outcome;
  return outcome;
}

/** The detail the stage records: what it checked. */
export function preflightDetail(outcome: PreflightOutcome): string | undefined {
  return outcome.checks.length ? undefined : 'no checks yet';
}
