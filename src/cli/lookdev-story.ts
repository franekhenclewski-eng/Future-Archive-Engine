/**
 * Story look-dev: one still per shot of a composed draft (or of an existing project), tiled into a contact
 * sheet. Use it to check the composer's staging tables (worlds.ts) and a draft before rendering it.
 *
 *   npx tsx src/cli/lookdev-story.ts <structure> <world> [seed] [draft|preview|final]
 *   npx tsx src/cli/lookdev-story.ts --project <id> [draft|preview|final]
 *
 * Output: output/_lookdev/story/<name>.jpg (+ the frames in a folder of the same name).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec } from '../core/schema.js';
import { paths } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { QUALITY, type QualityName } from '../engines/render/index.js';
import { qualityArg } from './command.js';
import { renderStills } from '../engines/render/host/index.js';
import { drawtextFromFile, ffmpeg, withLabelFiles } from '../lib/media/ffmpeg.js';
import { STRUCTURES, WORLDS, composeStory as composeFilm } from '../engines/story/index.js';
import { loadSpec } from '../pipeline/production.js';

const args = process.argv.slice(2);
let spec: ProductionSpec;
let name: string;
let q: QualityName;
if (args[0] === '--project') {
  spec = loadSpec(args[1]);
  name = args[1];
  q = qualityArg(args[2] ?? 'draft');
} else {
  const [st, w, seed] = args;
  if (!STRUCTURES[st] || !WORLDS[w])
    throw new Error(`usage: lookdev-story <structure> <world> [seed] [quality]\n structures: ${Object.keys(STRUCTURES).join(', ')}\n worlds: ${Object.keys(WORLDS).join(', ')}`);
  spec = composeFilm({ id: `lookdev-${st}`, archiveNumber: 99, topic: 'look-dev', structure: STRUCTURES[st], world: WORLDS[w], seed: Number(seed ?? 7) }).spec;
  name = `${st}--${w}`;
  q = qualityArg(args[3] ?? 'draft');
}
const out = path.join(paths.output, '_lookdev', 'story', name);
fs.rmSync(out, { recursive: true, force: true });
const t0 = Date.now();
const files = await renderStills(
  spec,
  spec.shots.map((s) => ({ shotId: s.id, time: Math.round(s.duration * 0.6 * 30) / 30 })),
  QUALITY[q],
  out,
  new Logger('lookdev'),
);
const cols = Math.min(files.length, 6);
const W = 270;
const H = 480;
const font = path.join(paths.fonts, 'JetBrainsMono-Bold.ttf');
// a label is free text from the spec (story.intent): drawtext reads each from its own file, never from the filtergraph
const labels = files.map((_, i) => `${spec.shots[i].id} ${spec.shots[i].story?.intent ?? spec.shots[i].beat}`);
const sheet = path.join(paths.output, '_lookdev', 'story', `${name}.jpg`);
await withLabelFiles(labels, (labelFiles) => {
  const graph =
    labelFiles.map((file, i) => `[${i}]scale=${W}:${H},${drawtextFromFile(font, file, 'x=8:y=8:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.5')}[s${i}]`).join(';') +
    ';' +
    files.map((_, i) => `[s${i}]`).join('') +
    `xstack=inputs=${files.length}:layout=${files.map((_, i) => `${(i % cols) * W}_${Math.floor(i / cols) * H}`).join('|')}:fill=0x111111[out]`;
  return ffmpeg([...files.flatMap((f) => ['-i', f]), '-filter_complex', graph, '-map', '[out]', '-frames:v', '1', '-q:v', '3', sheet]);
});
console.log(sheet, `${((Date.now() - t0) / 1000).toFixed(0)}s`);
for (const s of spec.shots) console.log(`${s.id} ${s.story?.role ?? s.beat} ${s.story?.intent ?? ''} ${s.environment.template}/${s.lighting.preset}: ${s.narration[0]?.text ?? ''}`);
