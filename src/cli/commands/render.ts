import { opt, flag, type CliCommand } from '../command.js';
import { audioOpt, framesOpt, produce, runExitCode } from './_run.js';

export const command: CliCommand = {
  name: 'render',
  section: 'Production',
  usage: `  render <id> [--shot S05[,S06]] [--quality q] [--workers N] [--frames png|none|a-b]
                                                        render shots only (--shot: only those shots, re-rendered;
                                                        --frames a-b: those frames of one --shot, not available yet)`,
  async run(args) {
    const shot = opt(args, 'shot');
    const only = shot ? shot.split(',') : undefined;
    const res = await produce(args, args.positional[0], { stopAfter: 'render', force: only ?? flag(args, 'force'), only, ...framesOpt(args, { shots: only }), audio: audioOpt(args) });
    process.exitCode = runExitCode(res.status);
  },
};
