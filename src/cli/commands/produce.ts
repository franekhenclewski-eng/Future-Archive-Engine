import type { CliCommand } from '../command.js';
import { audioOpt, framesOpt, produce, runExitCode } from './_run.js';

export const command: CliCommand = {
  name: 'produce',
  section: 'Production',
  usage: `  produce <id> [--quality final|high|preview|draft] [--workers N] [--force[=S01,S02]] [--stop-after <stage>] [--narration P]
          [--frames png|none] [--audio mix|none]
                                                        run the whole pipeline (resumable, cached). final needs an approved
                                                        script; draft/preview run unapproved scripts, labelled UNAPPROVED.
                                                        --narration flite = explicit scratch voice (never allowed for final);
                                                        --frames png keeps the Three.js frames (none streams them);
                                                        --audio none makes a film without a soundtrack (never approved)`,
  async run(args) {
    const res = await produce(args, args.positional[0], { ...framesOpt(args, false), audio: audioOpt(args) });
    process.exitCode = runExitCode(res.status);
  },
};
