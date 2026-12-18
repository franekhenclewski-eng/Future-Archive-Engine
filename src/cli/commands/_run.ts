/** Shared by `produce` and `render`: run options from the command line, the run, and its summary. */
import path from 'node:path';
import { outDir } from '../../core/paths.js';
import { runPipeline, type RunOptions, type RunResult, type StageName } from '../../pipeline/runner.js';
import type { FrameRange } from '../../pipeline/run-context.js';
import type { ParsedArgs } from '../args.js';
import { flag, operator, opt, qualityOpt } from '../command.js';

/** --audio mix|none */
export function audioOpt(args: ParsedArgs): RunOptions['audio'] {
  const a = opt(args, 'audio');
  if (a === undefined) return undefined;
  if (a !== 'mix' && a !== 'none') throw new Error(`--audio takes mix or none, not "${a}"`);
  return a;
}

/**
 * --frames png|none (keep the rendered frames, or stream them into the encoder); with `allowRange` (render --shot S)
 * also a frame range `a-b` (both inclusive, from 0) of the one selected shot.
 */
export function framesOpt(args: ParsedArgs, allowRange: { shots?: string[] } | false): Pick<RunOptions, 'frames' | 'frameRange'> {
  const f = opt(args, 'frames');
  if (f === undefined) return {};
  if (f === 'png' || f === 'none') return { frames: f };
  const m = /^(\d+)-(\d+)$/.exec(f);
  if (!m) throw new Error(`--frames takes png, none${allowRange ? ' or a frame range a-b (render --shot S only)' : ''}, not "${f}"`);
  if (!allowRange) throw new Error('a frame range (--frames a-b) is for `render --shot S` only');
  if (allowRange.shots?.length !== 1) throw new Error('a frame range (--frames a-b) needs exactly one shot (--shot S)');
  const range: FrameRange = { first: Number(m[1]), last: Number(m[2]) };
  if (range.first > range.last) throw new Error(`--frames ${f}: the first frame comes after the last`);
  return { frameRange: range };
}

/**
 * The exit code of a command that ran the pipeline: 1 when the run failed, was interrupted (a signal, a full disk) or
 * was cancelled, so a script or a CI step that runs it stops there; 0 when it ended as asked.
 */
export const runExitCode = (status: RunResult['status']): number => (status === 'failed' || status === 'interrupted' || status === 'cancelled' ? 1 : 0);

/** Run the pipeline with the command line's options and print the result. */
export async function produce(args: ParsedArgs, id: string, extra: Partial<RunOptions> & { stopAfter?: StageName; force?: boolean | string[]; only?: string[] } = {}): Promise<RunResult> {
  const forceOpt = opt(args, 'force');
  const force = extra.force ?? (forceOpt ? forceOpt.split(',') : flag(args, 'force'));
  const quality = qualityOpt(args);
  const res = await runPipeline(id, {
    quality,
    workers: opt(args, 'workers') ? Number(opt(args, 'workers')) : undefined,
    force,
    approveScript: flag(args, 'yes') ? { by: operator() } : undefined,
    stopAfter: extra.stopAfter ?? (opt(args, 'stop-after') as StageName | undefined),
    narration: opt(args, 'narration'),
    only: extra.only,
    ...(extra.frames !== undefined ? { frames: extra.frames } : {}),
    ...(extra.frameRange !== undefined ? { frameRange: extra.frameRange } : {}),
    ...(extra.audio !== undefined ? { audio: extra.audio } : {}),
  });
  console.log(`\nresult: ${res.status}`);
  if (res.finalFile) console.log(`film:   ${path.relative(process.cwd(), res.finalFile)}`);
  if (res.report) {
    console.log(`QC:     ${res.report.status.toUpperCase()} (${path.relative(process.cwd(), path.join(outDir(id).qc, 'report.md'))})`);
    // only a final-quality film can be approved (`fae approve` refuses any other, and the run records it for review only)
    const ready =
      res.report.production.state === 'blocked'
        ? `BLOCKED — ${res.report.production.blockers.join('; ')}`
        : quality === 'final'
          ? `ready for review (NOT approved — after watching it, run: npm run fae -- approve ${id} film)`
          : `for review only (a ${quality} film cannot be approved)`;
    console.log(`ready:  ${ready}`);
    for (const c of res.report.checks.filter((c) => c.status !== 'pass')) console.log(`  ${c.status.toUpperCase()} ${c.title}: ${c.detail}`);
  }
  console.log(`log:    ${path.relative(process.cwd(), res.logFile)}`);
  return res;
}
