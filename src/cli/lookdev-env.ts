/**
 * Environment look-dev: renders a set of fixed views of one location under one lighting preset (no story,
 * optional stand-in character for scale) and tiles them into output/_lookdev/env/<env>-<preset>.jpg
 *
 *   npx tsx src/cli/lookdev-env.ts <environment> [preset] [preview|final] [time]
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { paths, projectDir } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { QUALITY, type QualityName } from '../engines/render/profiles.js';
import { renderStills } from '../engines/render/host/stills.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { environments } from '../engines/render/library/catalog.js';

type V = [number, number, number];
/** Per-location look-dev views: camera position, target, lens; optional stand-in character position. */
const VIEWS: Record<string, Array<{ pos: V; target: V; lens: number; stand?: V; rot?: number }>> = {
  'biotech-lab': [
    { pos: [3.5, 1.7, 4.6], target: [-0.5, 1.2, -4], lens: 18 },
    { pos: [0.4, 1.55, -1.6], target: [0, 1.3, -6.8], lens: 28, stand: [-1.0, 0, -2.2], rot: Math.PI },
    { pos: [-2.6, 1.5, 2.6], target: [-5.3, 1.1, -0.2], lens: 32, stand: [-4.55, 0, -0.2], rot: -Math.PI / 2 },
    { pos: [2.4, 1.6, 0.6], target: [5.3, 1.3, -0.6], lens: 30 },
    { pos: [-0.8, 0.9, -5.2], target: [0, 1.35, -6.8], lens: 40 },
    { pos: [-4.0, 2.2, -4.0], target: [3, 0.8, -6.8], lens: 20 },
  ],
  'control-center': [
    { pos: [5.5, 2.6, 5.2], target: [-1, 1.6, -8], lens: 18 },
    { pos: [0.6, 2.1, 2.4], target: [0, 2.0, -9.8], lens: 24, stand: [0, 0.7, 1.85], rot: Math.PI },
    { pos: [-1.6, 1.35, -3.3], target: [0.2, 1.1, -5.2], lens: 32, stand: [0, 0, -4.15], rot: Math.PI },
    { pos: [6.6, 1.7, -1], target: [-2, 1.6, -9], lens: 24 },
    { pos: [-6.4, 1.6, -2.6], target: [-7.5, 1.0, -7], lens: 28 },
    { pos: [0, 1.3, -0.6], target: [0, 1.9, -9.8], lens: 40 },
  ],
  'service-corridor': [
    { pos: [0.3, 1.6, 3.4], target: [0, 1.3, -14], lens: 20, stand: [0.2, 0, -3], rot: Math.PI },
    { pos: [-0.9, 1.5, -2.6], target: [1.6, 1.2, -6.6], lens: 24 },
    { pos: [3.0, 1.6, -5.6], target: [6.5, 1.3, -9], lens: 22 },
    { pos: [0.6, 1.0, -6.5], target: [0, 0.2, -10], lens: 26 },
    { pos: [0, 1.5, -15], target: [0, 1.4, -22], lens: 30, stand: [0.3, 0, -19.5], rot: Math.PI },
    { pos: [5.0, 1.55, -7.2], target: [6.7, 1.6, -8.0], lens: 40 },
  ],
  observatory: [
    { pos: [4.6, 1.6, 4.6], target: [0, 3.5, -2], lens: 16 },
    { pos: [0.4, 1.0, 5.6], target: [0, 5.5, -4.5], lens: 20, stand: [0.6, 0, 3.4], rot: Math.PI },
    { pos: [-2.2, 1.55, 1.8], target: [-4.6, 1.2, 4.6], lens: 28, stand: [-3.7, 0, 3.7], rot: Math.PI * 1.25 },
    { pos: [2.6, 1.3, 2.6], target: [0, 2.6, 0], lens: 24 },
    { pos: [0.2, 1.4, 4.2], target: [0, 230, -160], lens: 30 },
    { pos: [-5.5, 0.8, -3], target: [3, 4, 2], lens: 18 },
  ],
  'research-platform': [
    { pos: [6, 2.2, 9.2], target: [-4, 2.5, -8], lens: 18 },
    { pos: [-3, 1.6, -1], target: [-6, 1.6, -8], lens: 26, stand: [-6, 0, -6.6], rot: Math.PI },
    { pos: [-3, 1.7, 4], target: [0, 2.5, 9.2], lens: 24 },
    { pos: [3, 1.5, -2], target: [8, 8, -9], lens: 20 },
    { pos: [-6, 1.7, 8.8], target: [0, -12, 40], lens: 24, stand: [-5, 0, 9.3], rot: 0 },
    { pos: [9, 1.6, 6], target: [6.8, 0.8, 2.4], lens: 35 },
  ],
  'array-exterior': [
    { pos: [-3, 1.7, 26], target: [10, 5, -40], lens: 24 },
    { pos: [3, 1.6, -8], target: [10, 8, -16], lens: 20, stand: [4, 0, -11], rot: Math.PI },
    { pos: [-8, 2.0, -6], target: [0, 4, -28], lens: 24 },
    { pos: [20, 1.6, -5], target: [40, 6, -60], lens: 40 },
    { pos: [6, 1.6, 6], target: [5, 1.4, -18], lens: 35, stand: [2, 0, -10], rot: Math.PI },
    { pos: [0, 1.0, 10], target: [60, 30, -200], lens: 28 },
  ],
};

const env = process.argv[2] ?? 'biotech-lab';
const entry = environments[env];
if (!entry) throw new Error(`unknown environment ${env}`);
const preset = process.argv[3] || Object.keys(entry.lightingPresets)[0];
const q = (process.argv[4] ?? 'preview') as QualityName;
const time = Number(process.argv[5] ?? '1.5');
const views = VIEWS[env];
if (!views) throw new Error(`no look-dev views for ${env}`);
const base = JSON.parse(fs.readFileSync(path.join(projectDir('archive-001-the-last-signal'), 'project.json'), 'utf8'));
const shots = views.map((v, i) => ({
  id: `S${String(i + 1).padStart(2, '0')}`,
  beat: 'development',
  duration: 3,
  description: `look-dev ${env} view ${i + 1}`,
  environment: { template: env },
  props: [],
  characters: v.stand ? [{ cast: 'stand-in', at: v.stand, rotationY: v.rot ?? 0, actions: [] }] : [],
  camera: { size: 'wide', lens: v.lens, rig: { type: 'static', position: v.pos, target: v.target } },
  lighting: { preset, exposure: 1.0 },
  tracks: {},
  narration: [],
  audio: { ambience: [], sfx: [], musicIntensity: 0 },
  transitionOut: { type: 'cut', duration: 0 },
}));
const spec = parseProductionSpec({ ...base, id: 'lookdev-env', cast: [{ id: 'stand-in', character: 'kaito-reyes', role: 'scale' }], shots, voice: { provider: 'silent', voice: 'x', rate: 1, treatment: 'none' } });
const out = path.join(paths.output, '_lookdev', 'env', `${env}-${preset}`);
fs.rmSync(out, { recursive: true, force: true });
const t0 = Date.now();
const files = await renderStills(spec, shots.map((s) => ({ shotId: s.id, time })), QUALITY[q], out, new Logger('lookdev'));
const cols = Math.min(files.length, 3);
const graph = files.map((_, i) => `[${i}]scale=360:640[s${i}]`).join(';') + ';' + files.map((_, i) => `[s${i}]`).join('') + `xstack=inputs=${files.length}:layout=${files.map((_, i) => `${(i % cols) * 360}_${Math.floor(i / cols) * 640}`).join('|')}:fill=0x111111[out]`;
const sheet = path.join(paths.output, '_lookdev', 'env', `${env}-${preset}.jpg`);
await ffmpeg([...files.flatMap((f) => ['-i', f]), '-filter_complex', graph, '-map', '[out]', '-frames:v', '1', '-q:v', '3', sheet]);
console.log(sheet, `${((Date.now() - t0) / 1000).toFixed(0)}s`);
