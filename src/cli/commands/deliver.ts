import path from 'node:path';
import { flag, opt, type CliCommand } from '../command.js';

export const command: CliCommand = {
  name: 'deliver',
  section: 'Story',
  usage: `  deliver <id>                                          package the last film: MP4, QC, reports, spec, versions, manifest
  deliver --verify <dir>                                re-hash a delivery package against its manifest.json (exit 1 on
                                                        a changed, missing or extra file)`,
  async run(args) {
    const { deliver, verifyDelivery } = await import('../../pipeline/deliver.js');
    if (flag(args, 'verify')) {
      const dir = opt(args, 'verify') || args.positional[0];
      if (!dir) throw new Error('usage: deliver --verify <delivery dir>');
      const v = verifyDelivery(path.resolve(dir));
      for (const p of v.problems) console.log(`  ${p.issue.toUpperCase()} ${p.path}: ${p.detail}`);
      console.log(v.problems.length ? `✗ ${v.problems.length} problem(s): the package does not match its manifest.json` : `✓ ${v.files} file(s) match manifest.json`);
      process.exitCode = v.problems.length ? 1 : 0;
      return;
    }
    const r = deliver(args.positional[0]);
    console.log(`${path.relative(process.cwd(), r.dir)}/`);
    for (const f of r.files) console.log(`  ${f.path.padEnd(48)} ${String(f.bytes).padStart(10)}  ${f.sha256.slice(0, 12)}`);
    console.log(`\nlimitations (${r.limitations.length}):`);
    for (const l of r.limitations) console.log(`  - ${l}`);
  },
};
