/**
 * Renders the character benchmark (scenes A/B/C) with the CURRENT Three.js pipeline at final quality: the baseline
 * for docs/character-visual/. Usage: npx tsx poc/character-visual/threejs-current/render.ts [quality]
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../../../src/core/schema.js';
import { renderStills } from '../../../src/engines/render/host/index.js';
import { QUALITY, type QualityName } from '../../../src/engines/render/profiles.js';
import { Logger } from '../../../src/core/logger.js';

const here = path.dirname(new URL(import.meta.url).pathname);
const raw = JSON.parse(fs.readFileSync(path.join(here, 'spec.json'), 'utf8'));
delete raw._comment;
const spec = parseProductionSpec(raw);
const q = (process.argv[2] as QualityName) ?? 'final';
const out = path.resolve('output/poc-character/threejs-current');
const t0 = Date.now();
const files = await renderStills(
  spec,
  [
    { shotId: 'S01', time: 2.5 },
    { shotId: 'S02', time: 2.6 },
    { shotId: 'S03', time: 1.2 },
    { shotId: 'S03', time: 3.4 },
  ],
  QUALITY[q],
  out,
  new Logger('poc'),
);
files.forEach((f) => console.log(path.relative(process.cwd(), f)));
console.log(`rendered ${files.length} stills at ${q} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
