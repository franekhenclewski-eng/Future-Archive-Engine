/**
 * Dev helper: npx tsx src/cli/lookdev.ts <project> <quality> S01:1.5 S02:2 ...
 *
 * With FAE_CINEMATIC_IDENTITIES=1 the cinematic identities are drawn from their shared identity models (the same
 * GLB the Cycles backend's characters are built from), as a production render with the flag would.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { projectDir, paths } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { QUALITY } from '../engines/render/index.js';
import { renderStills } from '../engines/render/host/index.js';
import { prepareIdentityModels } from '../pipeline/identity-models.js';
import { qualityArg } from './command.js';

const [project, q, ...shots] = process.argv.slice(2);
// an unknown quality is refused here, before the project is read, as `fae --quality` refuses it
const quality = QUALITY[qualityArg(q ?? 'preview')];
const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(project), 'project.json'), 'utf8')));
const reqs = shots.map((s) => ({ shotId: s.split(':')[0], time: Number(s.split(':')[1] ?? 1) }));
const out = path.join(paths.output, project, 'lookdev');
const log = new Logger('lookdev');

async function main() {
  const { models } = await prepareIdentityModels(spec, log);
  await renderStills(spec, reqs, quality, out, log, Object.keys(models).length ? models : undefined);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
