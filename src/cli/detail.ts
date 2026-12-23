/**
 * Character detail engine command line (Stage III Part V, global stage 4; opt-in, validation only, nothing here
 * touches a production, a character's files or a renderer's production path).
 *
 *   npm run detail -- head-export <dressed dir|dressed.blend>… [--config <json>] [--mode preview|validation]   (needs Blender)
 *   npm run detail -- views <dressed dir|dressed.blend> <plan.json> <out dir> [--threads 3] [--mode …]       (needs Blender)
 *   npm run detail -- iris [colour…] [--write <file>]
 *   npm run detail -- optics [preset[@version]…]
 *   npm run detail -- check <name|export.json>… [--write <file>]
 *   npm run detail -- expressions [appearance.json…] [--head <name|export.json>]
 *   npm run detail -- fixture <full export.json> <out.json> mouth|face
 *   npm run detail -- scalp-fixture <full export.json> <out.json> [id] [--torso <torso.json>]
 *   npm run detail -- bench [--repeat 5] [--write <file>]
 *   npm run detail -- hair-body|hair-export|hair-plan|hair-colour|hair-sequence …   (src/cli/detail-hair.ts)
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
 * optics      effective transmission of material presets used as covers (visors, glasses; default: every version of every
 *             glass preset): one pass and two passes
 *             (optics.ts).
 * check       eye, face, rig-contract and oral checks of head exports (eyes.ts, face.ts, rig-contracts.ts, oral.ts): one
 *             line per check, a count per status; a name is read from output/_detail/head/<name>.json. Nothing renders.
 * expressions judges the `expressions` block of appearance.json files (expression.ts); with no file, every
 *             appearance.json under output/_characters. --head compares the axes with a head export's.
 * fixture     reduces a full head export to a test fixture (fixture.ts; tests/fixtures/character-detail/README-face.md).
 * scalp-fixture  the hair tests' scalp fixture of a full head export (hair/scalp.ts buildScalpFixture;
 *             tests/fixtures/character-detail/README-hair.md); --torso adds the torso surface written by hair-body.
 * bench       shot-planning time, cache and determinism benchmark (detail-bench.ts); exits 1 if a plan is not
 *             repeatable.
 * hair-*      the hair validation pipeline: body/torso export, groom and level export with measures, render plans
 *             (rendered with `views`), LOD colour of renders and dynamics sequences; documented in detail-hair.ts.
 *
 * head-export and views write files, so they need a run mode (--mode, or FAE_CHARACTER_DETAIL); with the default
 * `disabled` nothing runs. iris, optics, check and expressions only read and print (check and iris write a report only
 * with --write); fixture and scalp-fixture write the file they are given (a test fixture, by hand) and are not a run
 * of the engine.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { paths } from '../core/paths.js';
import { materials as lookMaterials } from '../core/look/index.js';
import { loadRenderConfig } from '../core/config.js';
import { findBlender } from '../engines/cycles/index.js';
import { characterSystem } from '../engines/character/index.js';
import { readRgb } from '../lib/media/image.js';
import { bench } from './detail-bench.js';
import { hairBody, hairColour, hairExport, hairPlan, hairSequence, type HairCliContext } from './detail-hair.js';
import {
  FIXTURE_PRESETS,
  IRIS_VERSION,
  buildScalpFixture,
  OPTICS_VERSION,
  RIG_CONTRACT_VERSION,
  checkIris,
  eyeReport,
  faceReport,
  judgeExpressions,
  measureIris,
  oralReport,
  presetOptics,
  readExpressions,
  readHeadExport,
  resolveDetailMode,
  rigChecks,
  writeHeadFixture,
  MAKEHUMAN_EYE_WINDOWS,
  MAKEHUMAN_IRIS_RINGS,
  torsoSurfaceFromFile,
  type DetailCheck,
  type FixturePreset,
  type TorsoSurfaceFile,
} from '../engines/character-detail/index.js';

const SCRIPTS = path.join(paths.root, 'src', 'engines', 'character-detail', 'blender');
const EYE_TEXTURES = path.join(paths.root, 'assets', 'cache', 'makehuman', 'proxies', 'eyes', 'materials');
/** The glass presets of the look library, every version of each: the two visors are as different as two presets. */
const COVER_PRESETS = lookMaterials.all().flatMap((p) => (p.id.startsWith('glass-') ? [`${p.id}@${p.version}`] : []));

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
    console.log([ref.padEnd(22), o.metalness, o.transmission, o.ior, o.tint.toFixed(4), o.fresnel0.toFixed(4), o.single.toPrecision(4), o.double.toPrecision(4)].join('  '));
  }
}

/** A head export by name (output/_detail/head/<name>.json) or path. */
function headFile(ref: string): string {
  const f = ref.endsWith('.json') ? ref : path.join(paths.output, '_detail', 'head', `${ref}.json`);
  if (!fs.existsSync(f)) throw new Error(`detail: no head export ${f} (run: npm run detail -- head-export <dressed dir> --mode validation)`);
  return f;
}

function printChecks(checks: DetailCheck[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const k of checks) {
    counts[k.status] = (counts[k.status] ?? 0) + 1;
    console.log(`  ${k.status.padEnd(10)} ${k.id}: ${k.detail}`);
  }
  return counts;
}

function check(c: Cli): void {
  if (!c.positional.length) throw new Error('usage: check <name|export.json>… [--write <file>]');
  const rows = [];
  for (const ref of c.positional) {
    const file = headFile(ref);
    const t0 = Date.now();
    const ex = readHeadExport(file);
    const checks = [...eyeReport(ex).checks, ...faceReport(ex).checks, ...rigChecks(ex), ...oralReport(ex).checks];
    const seconds = (Date.now() - t0) / 1000;
    console.log(`${path.relative(paths.root, file)} (exporter ${ex.doc.exporter}, rig contracts ${RIG_CONTRACT_VERSION}, ${seconds.toFixed(1)} s)`);
    const counts = printChecks(checks);
    console.log(
      `  ${Object.entries(counts)
        .map(([k, n]) => `${k} ${n}`)
        .join(', ')}`,
    );
    rows.push({ export: path.relative(paths.root, file), exporter: ex.doc.exporter, seconds, counts, checks });
  }
  const write = c.options.get('write');
  if (write) {
    fs.mkdirSync(path.dirname(write), { recursive: true });
    fs.writeFileSync(write, JSON.stringify({ rigContracts: RIG_CONTRACT_VERSION, rows }, null, 1) + '\n');
  }
}

/** Every appearance.json under a directory. */
function appearanceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => path.basename(f) === 'appearance.json')
    .map((f) => path.join(dir, f))
    .sort();
}

function expressions(c: Cli): void {
  const files = c.positional.length ? c.positional : appearanceFiles(path.join(paths.output, '_characters'));
  if (!files.length) throw new Error('detail: no appearance.json given or found under output/_characters');
  const head = c.options.get('head');
  const exportAxes = head ? readHeadExport(headFile(head)).doc.axes : undefined;
  const total: Record<string, number> = {};
  for (const f of files) {
    const checks = judgeExpressions(readExpressions(f), { exportAxes });
    const bad = checks.filter((k) => k.status !== 'PASS');
    for (const k of checks) total[k.status] = (total[k.status] ?? 0) + 1;
    console.log(`${path.relative(paths.root, f)}: ${checks.length - bad.length}/${checks.length} PASS`);
    for (const k of bad) console.log(`  ${k.status.padEnd(10)} ${k.id}: ${k.detail}`);
  }
  console.log(
    `${files.length} files: ${Object.entries(total)
      .map(([k, n]) => `${k} ${n}`)
      .join(', ')}`,
  );
}

function fixture(c: Cli): void {
  const [from, to, preset] = c.positional;
  if (!from || !to || !preset || !(preset in FIXTURE_PRESETS)) throw new Error(`usage: fixture <full export.json> <out.json> ${Object.keys(FIXTURE_PRESETS).join('|')}`);
  const bytes = writeHeadFixture(from, to, preset as FixturePreset);
  const kept = readHeadExport(to);
  console.log(`${to}: ${(bytes / 1024).toFixed(0)} KB, ${kept.components.map((k) => `${k} ${kept.vertexCount[k]}`).join(', ')}; states ${kept.doc.states.map((s) => s.name).join(', ')}`);
}

function scalpFixture(c: Cli): void {
  const [from, to, id] = c.positional;
  if (!from || !to) throw new Error('usage: scalp-fixture <full export.json> <out.json> [id] [--torso <torso.json of hair-body>]');
  const torso = c.options.get('torso');
  const fx = buildScalpFixture(
    readHeadExport(from),
    id ?? path.basename(from, '.json'),
    'neutral',
    torso ? torsoSurfaceFromFile(JSON.parse(fs.readFileSync(torso, 'utf8')) as TorsoSurfaceFile) : undefined,
  );
  fs.writeFileSync(to, JSON.stringify(fx) + '\n');
  console.log(
    `${to}: ${(fs.statSync(to).size / 1024).toFixed(0)} KB, scalp ${fx.scalp.positions.length / 3} vertices, cards ${fx.cards ? 'yes' : 'no'}, helmet ${fx.helmet ? 'yes' : 'no'}, torso ${fx.torso ? 'yes' : 'no'}`,
  );
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  const c = parse(rest);
  if (cmd === 'head-export') return headExport(c);
  if (cmd === 'views') return views(c);
  if (cmd === 'iris') return iris(c);
  if (cmd === 'optics') return optics(c);
  if (cmd === 'check') return check(c);
  if (cmd === 'expressions') return expressions(c);
  if (cmd === 'fixture') return fixture(c);
  if (cmd === 'scalp-fixture') return scalpFixture(c);
  if (cmd?.startsWith('hair-')) {
    const h: HairCliContext = { ...c, requireWritingMode: () => requireWritingMode(c), blendOf, blenderBin, runOnBlend, headFile };
    if (cmd === 'hair-body') return hairBody(h);
    if (cmd === 'hair-export') return hairExport(h);
    if (cmd === 'hair-plan') return hairPlan(h);
    if (cmd === 'hair-colour') return hairColour(h);
    if (cmd === 'hair-sequence') return hairSequence(h);
  }
  if (cmd === 'bench') {
    if (!(await bench({ repeat: Number(c.options.get('repeat') ?? 5), write: c.options.get('write') }))) process.exitCode = 1;
    return;
  }
  console.log(
    'usage: npm run detail -- head-export|views|iris|optics|check|expressions|fixture|scalp-fixture|bench|hair-body|hair-export|hair-plan|hair-colour|hair-sequence … (see src/cli/detail.ts)',
  );
  if (cmd) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
