import fs from 'node:fs';
import { resolveRecordedPath } from '../../core/paths.js';
import { validateSpec } from '../../engines/story/index.js';
import { approve, fileSha256, loadRecord, loadSpec, scriptHash } from '../../pipeline/production.js';
import { operator, opt, type CliCommand } from '../command.js';

export const command: CliCommand = {
  name: 'approve',
  section: 'Story',
  usage: `  approve <id> script|film                              record a manual approval (bound to content hash)`,
  async run(args) {
    const [id, what] = args.positional;
    const spec = loadSpec(id);
    if (what === 'script') {
      const errors = validateSpec(spec).filter((i) => i.severity === 'error');
      if (errors.length) throw new Error(`cannot approve: ${errors.length} validation error(s)`);
      await approve(id, 'script', scriptHash(spec), operator(), opt(args, 'note'));
      console.log(`script approved (hash ${scriptHash(spec)})`);
    } else if (what === 'film') {
      const rec = loadRecord(id);
      const last = [...rec.history].reverse().find((h) => h.output);
      if (!last?.output) throw new Error('no produced film to approve');
      if (last.qc === 'fail') throw new Error('the last film failed QC — it cannot be approved');
      if (last.quality !== 'final') throw new Error(`the last film is a ${last.quality} render — only a final-quality film can be approved`);
      if (!last.production) throw new Error('the last film was produced before production-readiness checks existed — produce it again');
      if (last.production.state === 'blocked') throw new Error(`the last film is BLOCKED from production readiness — it cannot be approved:\n  ${last.production.blockers.join('\n  ')}`);
      const review = [...(rec.reviews ?? [])].reverse().find((r) => r.hash === last.output!.sha256);
      if (review?.state === 'changes-requested') throw new Error(`the creative review of this film requested changes (${review.by}: ${review.note ?? 'no note'}) — produce a new version first`);
      const file = resolveRecordedPath(last.output.file);
      if (!fs.existsSync(file) || fileSha256(file) !== last.output.sha256) throw new Error(`film file missing or changed since QC: ${last.output.file}`);
      await approve(id, 'film', last.output.sha256, operator(), opt(args, 'note'));
      console.log(`film approved: ${last.output.file} (sha256 ${last.output.sha256.slice(0, 16)}…) — ready to publish`);
    } else throw new Error('usage: approve <id> script|film');
  },
};
