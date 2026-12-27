/**
 * Dev helper: npx tsx src/cli/lookdev.ts <project> <quality> S01:1.5 S02:2 ... [--as-production]
 *
 * A trial render draws the newest figures that the library has: the cinematic identities from their shared identity
 * models (the same GLB the Cycles backend's characters are built from). It stops when one of them cannot be built, and
 * names the cast members that the library has no newer figure of. --as-production draws the figures that a film draws
 * today (threejs.cinematicIdentities of config/render.json, FAE_CINEMATIC_IDENTITIES).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { projectDir, paths } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { QUALITY } from '../engines/render/index.js';
import { renderStills } from '../engines/render/host/index.js';
import { lookdevModels } from '../pipeline/identity-models.js';
import { qualityArg } from './command.js';

const asProduction = process.argv.includes('--as-production');
const [project, q, ...shots] = process.argv.slice(2).filter((a) => a !== '--as-production');
// an unknown quality is refused here, before the project is read, as `fae --quality` refuses it
const quality = QUALITY[qualityArg(q ?? 'preview')];
const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(project), 'project.json'), 'utf8')));
const reqs = shots.map((s) => ({ shotId: s.split(':')[0], time: Number(s.split(':')[1] ?? 1) }));
const out = path.join(paths.output, project, 'lookdev');
const log = new Logger('lookdev');

async function main() {
  await renderStills(spec, reqs, quality, out, log, await lookdevModels(spec, log, { asProduction, shots: reqs.map((r) => r.shotId) }));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
