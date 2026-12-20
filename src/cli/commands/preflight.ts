/**
 * `fae preflight <id>`: the dependency checks a run would make before its first frame (src/pipeline/preflight.ts),
 * without running it. Reads only (one probe file in the output directory, removed again with any directory made for
 * it). Exit 1 on a blocking error.
 */
import { loadSpec } from '../../pipeline/production.js';
import { STAGES, type StageName } from '../../pipeline/run-context.js';
import { preflight, projectIdProblem, type PreflightCheck, type PreflightOptions } from '../../pipeline/preflight.js';
import type { ParsedArgs } from '../args.js';
import { opt, flag, qualityOpt, type CliCommand } from '../command.js';
import { audioOpt, framesOpt } from './_run.js';

const MARK: Record<PreflightCheck['severity'], string> = { error: 'ERROR', warn: 'WARN ', info: 'ok   ' };

/**
 * The run `fae preflight` checks for, from its command line: `produce <id>` with the same options, or with `--shot`,
 * `render <id> --shot …` (which stops after the render stage). Refuses what those commands would refuse.
 */
export function preflightOptions(args: ParsedArgs, id: string): PreflightOptions {
  const stop = opt(args, 'stop-after');
  if (stop !== undefined && !(STAGES as readonly string[]).includes(stop)) throw new Error(`--stop-after takes a stage (${STAGES.join(', ')}), not "${stop}"`);
  const shot = opt(args, 'shot');
  const only = shot ? shot.split(',') : undefined;
  if (only && stop !== undefined && stop !== 'render') throw new Error('--shot checks what `render --shot` needs, and that run stops after the render stage: leave out --stop-after');
  const workers = opt(args, 'workers');
  if (workers !== undefined && !(Number.isInteger(Number(workers)) && Number(workers) > 0)) throw new Error(`--workers takes a positive whole number, not "${workers}"`);
  return {
    quality: qualityOpt(args),
    projectId: id,
    stopAfter: only ? 'render' : (stop as StageName | undefined),
    only,
    workers: workers !== undefined ? Number(workers) : undefined,
    narration: opt(args, 'narration'),
    ...framesOpt(args, { shots: only }),
    audio: audioOpt(args),
  };
}

export const command: CliCommand = {
  name: 'preflight',
  section: 'Production',
  usage: `  preflight <id> [--quality q] [--shot S] [--stop-after stage] [--frames png|none] [--audio mix|none]
            [--narration P] [--workers N] [--json]
                                                        the checks a run makes before its first frame (tools, renderers,
                                                        characters, narration, disk, memory, output, protection),
                                                        scoped to the stages it reaches; nothing renders (exit 1 on an error)`,
  async run(args) {
    const id = args.positional[0];
    // an id that is a path would resolve outside the projects and output trees: refused before anything is read
    const problem = projectIdProblem(id);
    if (problem) throw new Error(`${problem} (usage: preflight <id> [--quality q] [--shot S] [--stop-after stage] [--json])`);
    const options = preflightOptions(args, id);
    const report = await preflight(loadSpec(id), options);
    process.exitCode = report.blocking ? 1 : 0;
    if (flag(args, 'json')) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(`${report.project} — preflight at ${report.quality}, the run stops after ${report.stopsAfter}${options.only ? ` (shots ${options.only.join(', ')})` : ''}`);
    for (const c of report.checks) {
      console.log(`  ${MARK[c.severity]} ${c.id}${c.subject ? ` [${c.subject}]` : ''}: ${c.detail}`);
      if (c.remedy && c.severity !== 'info') console.log(`        remedy: ${c.remedy}`);
    }
    const n = report.counts;
    console.log(`result: ${n.error} error(s), ${n.warn} warning(s), ${n.info} ok — ${report.blocking ? 'BLOCKED: the run would stop in its preflight stage' : 'the run may start'}`);
    console.log(
      `not covered: ${report.coverage
        .filter((c) => c.status === 'n/a')
        .map((c) => `${c.item} (${c.note})`)
        .join('; ')}`,
    );
  },
};
