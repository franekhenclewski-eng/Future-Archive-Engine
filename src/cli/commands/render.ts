import { opt, type CliCommand } from '../command.js';
import { audioOpt, framesOpt, produce, runExitCode } from './_run.js';

export const command: CliCommand = {
  name: 'render',
  section: 'Production',
  usage: `  render <id> [--shot S05[,S06]] [--quality q] [--workers N] [--force[=S01,S02]] [--frames png|none|a-b]
                                                        render shots only (--shot: only those shots, re-rendered;
                                                        --force: every shot, or the listed ones, re-rendered;
                                                        --frames png keeps the Three.js frames, none streams them;
                                                        --frames a-b: those kept frames of one --shot, rendered again)`,
  async run(args) {
    const shot = opt(args, 'shot');
    const only = shot ? shot.split(',') : undefined;
    // --shot re-renders its shots; otherwise produce() reads --force[=S01,S02] as `produce` does (a list stays a list)
    const res = await produce(args, args.positional[0], { stopAfter: 'render', ...(only ? { force: only } : {}), only, ...framesOpt(args, { shots: only }), audio: audioOpt(args) });
    process.exitCode = runExitCode(res.status);
  },
};
