/**
 * The selected frames of a run's shots that drew differently from their record (`render --frames a-b`), kept from the
 * moment they are found until the shot is finished: its file encoded and verified, its record made. An attempt that ends
 * in between (the page is gone, the disk is full, the encoder fails) has replaced the frames it compared with, so the
 * retry of the same run would find nothing to report; it reads them here.
 */
import type { RunContext } from '../run-context.js';

const open = new WeakMap<object, Map<string, number[]>>();

/** By `<quality>/<shot>`, for the run of `ctx` (the attempts of one run share its state, each has a copy of its context). */
export function openNondeterminism(ctx: RunContext): Map<string, number[]> {
  const run = ctx.state ?? ctx;
  return open.get(run) ?? open.set(run, new Map()).get(run)!;
}
