/**
 * Character detail engine command line (Stage III Part V; opt-in, validation only, nothing here touches a production,
 * a character's files or a renderer's production path).
 *
 *   npm run detail -- head-export <dressed dir|dressed.blend>… [--config <json>] [--mode preview|validation]   (needs Blender)
 *   npm run detail -- views <dressed dir|dressed.blend> <plan.json> <out dir> [--threads 3] [--mode …]       (needs Blender)
 *   npm run detail -- iris [colour…] [--write <file>]
 *   npm run detail -- optics [preset[@version]…]
 *
 * head-export runs blender/head_export.py on a dressed character (opened read-only, nothing saved) and writes
 *             fae.character-detail.head-export/1 to output/_detail/head/<name>.json: posed head, eye, teeth, tongue,
 *             brow, lash, hair and helmet geometry for jaw and gaze states, bone frames, and ray-cast visibility per
 *             view (docs/character-detail/README.md).
 * views       renders the close detail views of plan.json with blender/detail_views.py into <out dir> (one PNG per
 *             shot, views.json). Pictures for a person to look at; nothing here judges them
 *             (docs/character-detail/VISUAL_VALIDATION.md).
 * iris        measures the iris ring of the catalogue's eye textures and checks each against the provisional range
 *             of its declared colour (iris.ts). Reads assets/cache/makehuman (scripts/fetch-makehuman.sh --appearance).
 * optics      effective transmission of material presets used as covers (visors, glasses): one pass and two passes
 *             (optics.ts).
 *
 * head-export and views write files, so they need a run mode (--mode, or FAE_CHARACTER_DETAIL); with the default
 * `disabled` nothing runs. iris and optics only read and print.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { paths } from '../core/paths.js';
import { loadRenderConfig } from '../core/config.js';
import { findBlender } from '../engines/cycles/index.js';
import { characterSystem } from '../engines/character/index.js';
import { readRgb } from '../lib/media/image.js';
import { IRIS_VERSION, OPTICS_VERSION, checkIris, measureIris, presetOptics, resolveDetailMode, MAKEHUMAN_EYE_WINDOWS, MAKEHUMAN_IRIS_RINGS } from '../engines/character-detail/index.js';

const SCRIPTS = path.join(paths.root, 'src', 'engines', 'character-detail', 'blender');
const EYE_TEXTURES = path.join(paths.root, 'assets', 'cache', 'makehuman', 'proxies', 'eyes', 'materials');
const COVER_PRESETS = ['glass-clear', 'glass-tinted', 'glass-visor', 'glass-reflective', 'glass-frosted', 'glass-layered'];

interface Cli {
  positional: string[];
  options: Map<string, string>;
}

function parse(argv: string[]): Cli {
  const positional: string[] = [];
  const options = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    if (eq >= 0) options.set(a.slice(2, eq), a.slice(eq + 1));
    else {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`option ${a} needs a value`);
      options.set(a.slice(2), v);
      i++;
    }
  }
  return { positional, options };
}

/** The dressed.blend of a dressed-character directory, or the .blend given. */
function blendOf(p: string): string {
  const f = fs.existsSync(p) && fs.statSync(p).isDirectory() ? path.join(p, 'dressed.blend') : p;
  if (!f.endsWith('.blend') || !fs.existsSync(f)) throw new Error(`detail: no dressed.blend at ${p}`);
  return path.resolve(f);
}

function blenderBin(): string {
  const found = findBlender(loadRenderConfig());
  if (!found.install) throw new Error(`detail: Blender not found (pinned ${found.pinned}): ${found.tried.join('; ')}`);
  return found.install.path;
}

/** Runs a detail script on a .blend (opened read-only: the scripts never save). Throws with the script's error line. */
function runOnBlend(bin: string, blend: string, script: string, args: string[], threads: number): number {
  const t0 = Date.now();
  const r = spawnSync(bin, ['-b', '--factory-startup', blend, '-t', String(threads), '--python-exit-code', '1', '--python', path.join(SCRIPTS, script), '--', 'x', ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, EGL_PLATFORM: process.env.EGL_PLATFORM ?? 'surfaceless' },
  });
  const lines = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.split('\n');
  if (r.status !== 0) {
    const err = lines.filter((l) => l.startsWith('FAE_')).join('\n') || lines.slice(-20).join('\n');
    throw new Error(`detail: ${script} failed (exit ${r.status}) on ${blend}\n${err}`);
  }
  return (Date.now() - t0) / 1000;
}

function requireWritingMode(c: Cli): void {
  const m = resolveDetailMode({ requested: c.options.get('mode') });
  if (!m.writes) {
    console.log(`character-detail mode is ${m.mode} (${m.source}): nothing runs. Pass --mode validation or set FAE_CHARACTER_DETAIL.`);
    process.exit(0);
  }
}

async function headExport(c: Cli): Promise<void> {
  if (!c.positional.length) throw new Error('usage: head-export <dressed dir|dressed.blend>… [--config <json>]');
  requireWritingMode(c);
  const bin = blenderBin();
  const outDir = path.join(paths.output, '_detail', 'head');
  fs.mkdirSync(outDir, { recursive: true });
  const config = c.options.get('config');
  for (const p of c.positional) {
    const blend = blendOf(p);
    const name = path.basename(path.dirname(blend));
    const out = path.join(outDir, `${name}.json`);
    const s = runOnBlend(bin, blend, 'head_export.py', config ? [out, path.resolve(config)] : [out], Number(c.options.get('threads') ?? 3));
    console.log(`${name}: ${path.relative(paths.root, out)} (${s.toFixed(1)} s)`);
  }
}

async function views(c: Cli): Promise<void> {
  const [p, plan, out] = c.positional;
  if (!p || !plan || !out) throw new Error('usage: views <dressed dir|dressed.blend> <plan.json> <out dir>');
  requireWritingMode(c);
  fs.mkdirSync(out, { recursive: true });
  const s = runOnBlend(blenderBin(), blendOf(p), 'detail_views.py', [path.resolve(plan), path.resolve(out)], Number(c.options.get('threads') ?? 3));
  console.log(`views: ${out} (${s.toFixed(1)} s)`);
}

async function iris(c: Cli): Promise<void> {
  const colours = c.positional.length ? c.positional : [...characterSystem.appearance.EYES];
  const rows = [];
  for (const colour of colours) {
    const file = path.join(EYE_TEXTURES, `${colour}_eye.png`);
    if (!fs.existsSync(file)) throw new Error(`detail: no eye texture ${file} (run scripts/fetch-makehuman.sh --appearance)`);
    const m = measureIris(await readRgb(file, { alpha: 'drop' }), MAKEHUMAN_EYE_WINDOWS, MAKEHUMAN_IRIS_RINGS);
    const check = checkIris(colour, m);
    rows.push({ colour, texture: path.relative(paths.root, file), mean: m.mean, check });
    console.log(`${colour.padEnd(11)} ${check.status.padEnd(5)} hue ${check.hueDeg.toFixed(1)}° sat ${check.saturation.toFixed(3)}  ${check.detail}`);
  }
  const write = c.options.get('write');
  if (write) {
    fs.mkdirSync(path.dirname(write), { recursive: true });
    fs.writeFileSync(write, JSON.stringify({ version: IRIS_VERSION, rows }, null, 1) + '\n');
  }
}

function optics(c: Cli): void {
  const refs = c.positional.length ? c.positional : COVER_PRESETS;
  console.log(`optics ${OPTICS_VERSION}: preset, metalness, transmission, ior, tint, F0, one pass, two passes`);
  for (const ref of refs) {
    const o = presetOptics(ref);
    console.log([ref.padEnd(18), o.metalness, o.transmission, o.ior, o.tint.toFixed(4), o.fresnel0.toFixed(4), o.single.toPrecision(4), o.double.toPrecision(4)].join('  '));
  }
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  const c = parse(rest);
  if (cmd === 'head-export') return headExport(c);
  if (cmd === 'views') return views(c);
  if (cmd === 'iris') return iris(c);
  if (cmd === 'optics') return optics(c);
  console.log('usage: npm run detail -- head-export|views|iris|optics … (see src/cli/detail.ts)');
  if (cmd) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
