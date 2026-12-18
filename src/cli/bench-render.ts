/**
 * Render-cost benchmark: renders the same frames of ARCHIVE 001 with each rendering feature toggled and
 * prints the median ms/frame per variant (first frame of each shot excluded: shader compile).
 *
 *   npx tsx src/cli/bench-render.ts [final|preview] [S01,S02,...]
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { paths, projectDir } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { QUALITY } from '../engines/render/index.js';
import { qualityArg } from './command.js';
import { renderStills } from '../engines/render/host/index.js';

const q = qualityArg(process.argv[2] ?? 'final');
const shots = (process.argv[3] ?? 'S01,S02,S04,S08').split(',');
const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir('archive-001-the-last-signal'), 'project.json'), 'utf8')));
const base = { ...QUALITY[q], ao: false, dof: false, envMap: false };
const variants: Record<string, typeof base> = {
  base,
  envMap: { ...base, envMap: true },
  ao: { ...base, ao: true },
  dof: { ...base, dof: true },
  all: { ...base, ao: true, dof: true, envMap: true },
};
const results: Record<string, number> = {};
for (const [name, quality] of Object.entries(variants)) {
  const lines: number[] = [];
  const log = new Logger('bench');
  const orig = log.info.bind(log);
  log.info = (msg: string, data?: Record<string, unknown>) => {
    if (msg === 'still' && typeof data?.ms === 'number') lines.push(data.ms);
    return orig(msg, data);
  };
  const out = path.join(paths.output, '_bench', `${q}-${name}`);
  await renderStills(
    spec,
    shots.flatMap((s) => [1.0, 1.2, 1.4].map((time) => ({ shotId: s, time }))),
    quality,
    out,
    log,
  );
  const measured = lines.filter((_, i) => i % 3 !== 0).sort((a, b) => a - b);
  results[name] = measured[Math.floor(measured.length / 2)];
}
console.log(JSON.stringify({ quality: q, shots, medianMsPerFrame: results }, null, 1));
