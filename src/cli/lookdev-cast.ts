/**
 * Character look-dev: builds an in-memory spec in the lab set with every cast definition and a set of
 * acting/close-up shots (hands, visor, back view, device operation), renders stills and tiles them into
 * one contact sheet: output/_lookdev/cast/sheet.jpg
 *
 *   npx tsx src/cli/lookdev-cast.ts [preview|final] [times, e.g. 1.6,2.4] [--as-production]
 *
 * It draws the newest figures that the library has, or stops; with --as-production those that a film draws today.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { paths, projectDir } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { QUALITY, type QualityName } from '../engines/render/index.js';
import { renderStills } from '../engines/render/host/index.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { characters } from '../engines/character/index.js';
import { lookdevModels } from '../pipeline/identity-models.js';

const asProduction = process.argv.includes('--as-production');
const args = process.argv.slice(2).filter((a) => a !== '--as-production');
const q = (args[0] ?? 'preview') as QualityName;
const base = JSON.parse(fs.readFileSync(path.join(projectDir('archive-001-the-last-signal'), 'project.json'), 'utf8'));
const ids = Object.keys(characters);
const cast = ids.map((c) => ({ id: c, character: c, role: characters[c].name }));
const shot = (id: string, chars: unknown[], camera: unknown, extra: Record<string, unknown> = {}) => ({
  id,
  beat: 'development',
  duration: 3,
  description: `look-dev ${id}`,
  environment: { template: 'lab-interior' },
  props: [],
  characters: chars,
  camera,
  lighting: { preset: 'work', exposure: 1.15 },
  tracks: { 'lab.screens': [[0, 1]], 'lab.power': [[0, 1]] },
  narration: [],
  audio: { ambience: [], sfx: [], musicIntensity: 0 },
  transitionOut: { type: 'cut', duration: 0 },
  ...extra,
});
const stat = (position: number[], target: number[]) => ({ type: 'static', position, target });
const lineup = ids.map((c, i) => ({ cast: c, at: [-2.55 + i * 0.85, 0, 1.2], rotationY: 0, actions: [] }));
const shots = [
  shot('S01', lineup, { size: 'wide', lens: 18, rig: stat([0, 1.15, 4.3], [0, 0.95, 1.2]) }),
  shot(
    'S02',
    lineup.slice(0, 4).map((c) => ({ ...c, rotationY: Math.PI })),
    { size: 'wide', lens: 24, rig: stat([-1.3, 1.15, 3.4], [-1.3, 0.95, 1.2]) },
  ),
  // biosuit operating the console (IK hands), over the shoulder
  shot('S03', [{ cast: 'mira-solberg', at: 'consoleOperator', rotationY: -1.5708, holding: 'none', actions: [{ clip: 'operate', start: 0, target: [-3.4, 0.93, -0.6] }] }], {
    size: 'medium',
    lens: 40,
    rig: stat([-1.6, 1.65, 0.35], [-3.3, 1.15, -0.65]),
  }),
  // hand close-up: press
  shot('S04', [{ cast: 'kaito-reyes', at: [-2.95, 0, -1.2], rotationY: -1.5708, actions: [{ clip: 'press', start: 0, target: [-3.52, 0.96, -1.05], expression: 'focus' }] }], {
    size: 'close',
    lens: 45,
    rig: stat([-3.15, 1.45, -0.05], [-3.4, 1.0, -1.1]),
  }),
  // examining a sample, face visible
  shot('S05', [{ cast: 'teodor-vance', at: [0, 0, 1.0], rotationY: 0.3, holding: 'sample-vial', expression: 'awe', actions: [{ clip: 'examine', start: 0 }] }], {
    size: 'medium-close',
    lens: 50,
    rig: stat([0.75, 1.55, 2.6], [0.1, 1.45, 1.1]),
  }),
  // flashlight walk
  shot('S06', [{ cast: 'ilse-maren', at: [0.4, 0, 2.2], holding: 'flashlight', actions: [{ clip: 'walk', start: 0, path: [[0.4, 0, -1.5]], speed: 0.9 }] }], {
    size: 'medium-wide',
    lens: 32,
    rig: stat([1.6, 1.4, -2.6], [0.4, 1.0, 0.6]),
  }),
  // tablet + writing, civilian listening, operator with headset
  shot(
    'S07',
    [
      { cast: 'ana-petrov', at: [-0.5, 0, 1.6], rotationY: 0.4, holding: 'clipboard', expression: 'concern', actions: [{ clip: 'write', start: 0 }] },
      { cast: 'operator-hale', at: [0.6, 0, 1.0], rotationY: -0.4, actions: [{ clip: 'listen', start: 0 }] },
    ],
    { size: 'medium', lens: 35, rig: stat([0, 1.45, 3.6], [0, 1.25, 1.0]) },
  ),
  shot(
    'S08',
    [
      { cast: 'jonah-okafor', at: [-0.4, 0, 1.0], rotationY: 0.2, holding: 'tablet', actions: [{ clip: 'kneel', start: 0 }] },
      { cast: 'mira-solberg', at: [0.7, 0, 0.8], rotationY: -0.3, actions: [{ clip: 'point', start: 0, target: [3, 1.6, -4] }] },
    ],
    { size: 'medium-wide', lens: 30, rig: stat([0.2, 1.3, 4.0], [0.1, 0.9, 0.9]) },
  ),
  // hands detail: tablet held, fingers
  shot('S09', [{ cast: 'operator-hale', at: [0, 0, 1.0], holding: 'tablet', actions: [] }], { size: 'close', lens: 50, rig: stat([0.75, 1.35, 2.3], [0.15, 0.98, 1.3]) }),
];
const spec = parseProductionSpec({ ...base, id: 'lookdev-cast', cast, shots, voice: { provider: 'silent', voice: 'x', rate: 1, treatment: 'none' } });
const times = (args[1] ?? '1.6').split(',').map(Number);
const out = path.join(paths.output, '_lookdev', 'cast');
const log = new Logger('lookdev');
const models = await lookdevModels(spec, log, { asProduction });
fs.rmSync(out, { recursive: true, force: true });
const files = await renderStills(
  spec,
  shots.flatMap((s) => times.map((t) => ({ shotId: s.id, time: t }))),
  QUALITY[q],
  out,
  log,
  models,
);
const inputs = files.flatMap((f) => ['-i', f]);
const cols = Math.min(files.length, 5);
const rows = Math.ceil(files.length / cols);
const graph =
  files.map((_, i) => `[${i}]scale=360:640[s${i}]`).join(';') +
  ';' +
  files.map((_, i) => `[s${i}]`).join('') +
  `xstack=inputs=${files.length}:layout=${files.map((_, i) => `${(i % cols) * 360}_${Math.floor(i / cols) * 640}`).join('|')}:fill=0x111111[out]`;
await ffmpeg([...inputs, '-filter_complex', graph, '-map', '[out]', '-frames:v', '1', '-q:v', '3', path.join(out, 'sheet.jpg')]);
console.log(path.join(out, 'sheet.jpg'), `${cols}x${rows}`);
