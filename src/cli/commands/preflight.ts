/**
 * `fae preflight <id>`: the dependency checks a run would make before its first frame (src/pipeline/preflight.ts),
 * without running it. Reads only (one probe file in the output directory, removed again). Exit 1 on a blocking error.
 */
import { loadSpec } from '../../pipeline/production.js';
import { STAGES, type StageName } from '../../pipeline/run-context.js';
import { assertProjectId, preflight, type PreflightCheck } from '../../pipeline/preflight.js';
import { opt, flag, qualityOpt, type CliCommand } from '../command.js';
import { audioOpt, framesOpt } from './_run.js';

const MARK: Record<PreflightCheck['severity'], string> = { error: 'ERROR', warn: 'WARN ', info: 'ok   ' };

export const command: CliCommand = {
  name: 'preflight',
  section: 'Production',
  usage: `  preflight <id> [--quality q] [--shot S] [--stop-after stage] [--frames png|none] [--audio mix|none]
            [--narration P] [--workers N] [--json]
                                                        the checks a run makes before its first frame (tools, renderers,
                                                        characters, narration, disk, memory, output, protection),
                                                        scoped to the stages it reaches; nothing renders (exit 1 on an error)`,
  async run(args) {
    const id = assertProjectId(args.positional[0]);
    const stop = opt(args, 'stop-after');
    if (stop !== undefined && !(STAGES as readonly string[]).includes(stop)) throw new Error(`--stop-after takes a stage (${STAGES.join(', ')}), not "${stop}"`);
    const shot = opt(args, 'shot');
    const only = shot ? shot.split(',') : undefined;
    const workers = opt(args, 'workers');
    if (workers !== undefined && !(Number.isInteger(Number(workers)) && Number(workers) > 0)) throw new Error(`--workers takes a positive whole number, not "${workers}"`);
    const spec = loadSpec(id);
    const report = await preflight(spec, {
      quality: qualityOpt(args),
      projectId: id,
      // as `render --shot` runs: the render stage only
      stopAfter: only ? 'render' : (stop as StageName | undefined),
      only,
      workers: workers !== undefined ? Number(workers) : undefined,
      narration: opt(args, 'narration'),
      ...framesOpt(args, { shots: only }),
      audio: audioOpt(args),
    });
    process.exitCode = report.blocking ? 1 : 0;
    if (flag(args, 'json')) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(`${report.project} — preflight at ${report.quality}, the run stops after ${report.stopsAfter}${only ? ` (shots ${only.join(', ')})` : ''}`);
    for (const c of report.checks) {
      console.log(`  ${MARK[c.severity]} ${c.id}${c.subject ? ` [${c.subject}]` : ''}: ${c.detail}`);
      if (c.remedy && c.severity !== 'info') console.log(`        remedy: ${c.remedy}`);
    }
    const n = report.counts;
    console.log(`result: ${n.error} error(s), ${n.warn} warning(s), ${n.info} ok — ${report.blocking ? 'BLOCKED: the run would stop in its preflight stage' : 'the run may start'}`);
    console.log(`not covered: ${report.coverage.filter((c) => c.status === 'n/a').map((c) => `${c.item} (${c.note})`).join('; ')}`);
  },
};
