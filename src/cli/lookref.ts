/**
 * Cinematic reference suite: render the look library's reference scenes in both backends, before and after the look,
 * and measure them by region (docs/REFERENCE_SCENES.md).
 *
 *   npx tsx src/cli/lookref.ts [project=testbed-cinematic-reference] [quality=preview] [S01 S02 ...]
 *                              [--lights=S01,S09 [--groups=ambient,set]] [--no-legacy] [--no-history] [--reuse-cycles=<run dir>]
 *                              [--ambient-occlusion=<0..1 | set@x.y.z>] [--atmosphere=<id@x.y.z>] [--shaft-scale=<x>] [--falloff]
 *                              [--probe-cap=unoccluded] [--falloff-model=<id@x.y.z>] [--inscatter=<strength>]
 *
 * Per shot, at the middle frame:
 *   threejs-look / cycles-look      the shot with its spec `look` (Cycles frames through the shared post stage)
 *   threejs-legacy / cycles-legacy  the same shot with the look removed: the production behaviour (before)
 *   matte, matte-reflective         object-ID masks (Three.js): characters; metallic/glossy objects
 *   --lights: every light group of the look rendered alone in both renderers (raw: no bloom, no grade): key, fill,
 *             rim, …, "set" (the environment's own lights) and "ambient" (hemisphere + probe / world light);
 *             --groups limits them. The set solo is also rendered in Three.js without the additive haze cones and
 *             glow sprites (experiment noAdditive), which only Three.js draws, to isolate their share.
 * Metrics (src/engines/qc/color-metrics.ts) per region: characters, set, reflective objects, and with --lights the
 * directly lit and shadowed set (from the key alone). Renderer pairs are compared (Cycles against Three.js), and each
 * renderer against itself before/after the look.
 *
 * --ambient-occlusion: every shot's look gets this `ambientOcclusion` (src/core/look/occlusion.ts) for the run only, to
 *   check a calibration against an earlier run; the spec on disk does not change.
 * --atmosphere: every shot's look uses this atmosphere profile for the run only (e.g. clear@1.0.0 to isolate a medium).
 * --shaft-scale: every Three.js render multiplies the atmosphere's light-shaft strength (experiment shaftScale).
 * --falloff: the set solo also in Three.js with physical decay (set-decay2) and without range cut-off (set-physical).
 * --probe-cap=unoccluded: every shot's look gets `probeCap: "unoccluded"` for the run only (runtime/probe.ts).
 * --falloff-model: every shot's look uses this set-light falloff model for the run only (src/core/look/falloff.ts).
 * --inscatter: every Three.js render adds the screen-space in-scattering pass at this strength (experiment inscatter,
 *   runtime/inscatter.ts); combine with --shaft-scale=0 to drop the additive shaft cones it replaces.
 * --reuse-cycles takes a comma-separated list of runs; a frame comes from the first with the same inputs.
 * --reuse-cycles: take a Cycles frame from an earlier run instead of rendering it when every input of that frame is
 *   unchanged (src/engines/cycles/fingerprint.ts cyclesReuseKey): the scene contract apart from `look.refs` (the
 *   component names) and the minor contract version, the set's content, the frame, the Blender adapter sources, the
 *   pinned MakeHuman assets and the Blender version. E.g. after a Three.js-only change such as a bloom model. Runs
 *   older than the key (no reuse-key.txt) are never reused. Reused frames are listed in the report.
 *
 * Output: output/<project>/lookref/<run>/ (frames, per-shot sheets, look.jpg, before-after.jpg, report.json); unless
 * --no-history one summary line is appended to docs/benchmarks/history.jsonl. One Blender process at a time.
 * Three.js draws the cinematic identities from their shared model (as the parity check does).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { parseProductionSpec, type ProductionSpec, type ShotSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { projectDir, paths } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { loadRenderConfig } from '../core/config.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { readRgb as readImage, writeRgbPng } from '../lib/media/image.js';
import { gradeImage, type GradeParams } from '../core/look/grade.js';
import { resolveLook } from '../core/look/index.js';
import { QUALITY, type LightingExperiment } from '../engines/render/index.js';
import { qualityArg } from './command.js';
import { RuntimeSession, ensureRuntimeBuilt, renderStills } from '../engines/render/host/index.js';
import { PY_DIR, buildSceneContract, chooseDevice, cyclesAdapterFacts, cyclesReuseKey, detectHardware, findBlender, profileFor, runBlender } from '../engines/cycles/index.js';
import { compareRegions, erode, litShadowMasks, matteMask, regionMetrics, type ImageLike } from '../engines/qc/index.js';
import { prepareIdentityModels, shotModels } from '../pipeline/identity-models.js';
import { benchMeta } from '../pipeline/bench-meta.js';

const argv = process.argv.slice(2);
const flag = (name: string) => argv.find((a) => a === name || a.startsWith(`${name}=`));
const lightsArg = flag('--lights');
const LIGHT_SHOTS = new Set(lightsArg?.includes('=') ? lightsArg.split('=')[1].split(',') : []);
const groupsArg = flag('--groups');
/** with --lights: only these light groups (e.g. ambient,set), to save Cycles renders */
const ONLY_GROUPS = groupsArg?.includes('=') ? new Set(groupsArg.split('=')[1].split(',')) : undefined;
const LEGACY = !flag('--no-legacy');
const HISTORY = !flag('--no-history');
const reuseArg = flag('--reuse-cycles');
/** one or more earlier runs (comma-separated): a frame is taken from the first run that has it with the same inputs */
const REUSE_RUNS = reuseArg?.includes('=') ? reuseArg.split('=')[1].split(',').filter(Boolean) : [];
const REUSE = REUSE_RUNS.length ? REUSE_RUNS.join(',') : undefined;
const aoArg = flag('--ambient-occlusion')?.split('=')[1];
/** --ambient-occlusion=<0..1 | set@x.y.z>: every shot's look gets this ambientOcclusion (calibration check; the spec on disk is unchanged) */
const AMBIENT_OCCLUSION = aoArg === undefined ? undefined : /^set@/.test(aoArg) ? aoArg : Number(aoArg);
/** --atmosphere=<id@version>: every shot's look uses this atmosphere (isolation experiments; the spec on disk is unchanged) */
const ATMOSPHERE = flag('--atmosphere')?.split('=')[1];
/** --shaft-scale=<x>: every Three.js render scales the atmosphere's light shafts (shaft calibration) */
const SHAFT_SCALE = flag('--shaft-scale') ? Number(flag('--shaft-scale')!.split('=')[1]) : undefined;
/** --falloff: with the set solo, also Three.js with physical decay and without range cut-off (contract gap) */
const FALLOFF = !!flag('--falloff');
/** --probe-cap=unoccluded: every shot's look gets this probeCap (the spec on disk is unchanged) */
const PROBE_CAP = flag('--probe-cap')?.split('=')[1];
if (PROBE_CAP !== undefined && PROBE_CAP !== 'unoccluded') throw new Error('--probe-cap: only "unoccluded"');
/** --falloff-model=<id@version>: every shot's look uses this falloff model (the spec on disk is unchanged) */
const FALLOFF_MODEL = flag('--falloff-model')?.split('=')[1];
/** --inscatter=<strength>: every Three.js render adds the in-scattering pass (experiment inscatter) */
const INSCATTER = flag('--inscatter') ? Number(flag('--inscatter')!.split('=')[1]) : undefined;
const [project = 'testbed-cinematic-reference', q = 'preview', ...only] = argv.filter((a) => !a.startsWith('--'));
const quality = qualityArg(q);
const log = new Logger('lookref');

/** Frames are read with the shared reader; Three.js stills are RGBA with opaque alpha, which is ignored (as before). */
const readRgb = (file: string, width?: number, height?: number): Promise<ImageLike> => readImage(file, width === undefined ? { alpha: 'drop' } : { width, height, alpha: 'drop' });
const writePng = writeRgbPng;

/** The spec without any look: the production behaviour the look is compared against. */
function withoutLook(spec: ProductionSpec): ProductionSpec {
  const { look: _l, ...rest } = spec;
  return { ...rest, shots: spec.shots.map(({ look: _s, ...s }) => s as ShotSpec) } as ProductionSpec;
}

/** File beside each Cycles variant's contract: the key its frame was rendered under (fingerprint.ts cyclesReuseKey). */
const REUSE_KEY = 'reuse-key.txt';

type Group = string;
const groupOf = (l: { group?: string; type: string }): Group => l.group ?? (l.type === 'hemisphere' ? 'ambient' : 'set');

async function main() {
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(project), 'project.json'), 'utf8')));
  if (AMBIENT_OCCLUSION !== undefined) for (const s of spec.shots) s.look = { ...s.look, ambientOcclusion: AMBIENT_OCCLUSION };
  if (ATMOSPHERE) for (const s of spec.shots) s.look = { ...s.look, atmosphere: ATMOSPHERE };
  if (PROBE_CAP) for (const s of spec.shots) if (s.look || spec.look) s.look = { ...s.look, probeCap: 'unoccluded' };
  if (FALLOFF_MODEL) for (const s of spec.shots) s.look = { ...s.look, falloff: FALLOFF_MODEL };
  const legacySpec = withoutLook(spec);
  const timeline = buildTimeline(spec);
  const shots = spec.shots.filter((s) => !only.length || only.includes(s.id));
  const runId = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const out = path.join(paths.output, project, 'lookref', runId);
  fs.mkdirSync(out, { recursive: true });
  const cfg = loadRenderConfig();
  const blender = findBlender(cfg).install;
  if (!blender) throw new Error('Blender not found (set FAE_BLENDER)');
  const device = chooseDevice((process.env.FAE_CYCLES_DEVICE as 'auto' | 'cpu' | 'gpu' | undefined) ?? cfg.cycles.device, await detectHardware(blender.path));
  const profile = profileFor(cfg, quality);
  const adapterFacts = cyclesAdapterFacts(blender.version);
  const { models } = await prepareIdentityModels(spec, log, { ...process.env, FAE_CINEMATIC_IDENTITIES: '1' });
  await ensureRuntimeBuilt(log);
  const session = await RuntimeSession.open(QUALITY[quality], log);
  const { width, height } = QUALITY[quality];
  const report: Record<string, unknown> = {
    project,
    quality,
    profile: profile.name,
    runId,
    ...(AMBIENT_OCCLUSION !== undefined ? { ambientOcclusion: AMBIENT_OCCLUSION } : {}),
    ...(ATMOSPHERE ? { atmosphere: ATMOSPHERE } : {}),
    ...(SHAFT_SCALE !== undefined ? { shaftScale: SHAFT_SCALE } : {}),
    ...(PROBE_CAP ? { probeCap: PROBE_CAP } : {}),
    ...(FALLOFF_MODEL ? { falloffModel: FALLOFF_MODEL } : {}),
    ...(INSCATTER !== undefined ? { inscatter: INSCATTER } : {}),
    commit: execSync('git rev-parse --short HEAD').toString().trim(),
    ...benchMeta(blender.version),
    shots: {},
  };
  const timings: Record<string, { threejsMs: number[]; cyclesS: number[]; cyclesReused?: string[] }> = {};
  try {
    for (const shot of shots) {
      const id = shot.id;
      const fps = spec.format.fps;
      const frame = Math.round((shot.duration * fps) / 2);
      const timing = timeline.shots.find((s) => s.id === id)!;
      const dir = path.join(out, id);
      fs.mkdirSync(dir, { recursive: true });
      timings[id] = { threejsMs: [], cyclesS: [] };
      const tm = timings[id];
      const reused: string[] = [];
      const look = resolveLook(spec.look, shot.look, shot.environment.template);
      const still = async (s: ProductionSpec, name: string, post: 'full' | 'raw' | 'matte', experiment?: LightingExperiment) => {
        const t0 = Date.now();
        const extra = { ...(SHAFT_SCALE !== undefined ? { shaftScale: SHAFT_SCALE } : {}), ...(INSCATTER !== undefined ? { inscatter: INSCATTER } : {}) };
        const exp: LightingExperiment | undefined = Object.keys(extra).length ? { ...experiment, ...extra } : experiment;
        const [f] = await renderStills(s, [{ shotId: id, time: frame / fps }], QUALITY[quality], path.join(dir, name), log, shotModels(s, id, models), post, exp);
        tm.threejsMs.push(Date.now() - t0);
        const png = path.join(dir, `${name}.png`);
        fs.copyFileSync(f, png);
        return png;
      };
      const cycles = async (s: ProductionSpec, name: string, o: { solo?: Group; raw?: boolean } = {}) => {
        const wdir = path.join(dir, `work-${name}`);
        const built = await buildSceneContract({ session, spec: s, shot: s.shots.find((x) => x.id === id)!, timing, threeQuality: QUALITY[quality], profile, device, dir: wdir });
        const c = JSON.parse(fs.readFileSync(built.file, 'utf8'));
        if (o.raw) {
          delete c.post;
          if (c.look) delete c.look.grade;
        }
        if (o.solo) {
          for (const smp of c.samples) {
            smp.lights = smp.lights.filter((l: { group?: string; type: string }) => groupOf(l) === o.solo);
            if (o.solo !== 'ambient') delete smp.ambientProbe;
          }
        }
        const file = path.join(wdir, 'scene-lookref.json');
        fs.writeFileSync(file, JSON.stringify(c));
        const png = path.join(dir, `${name}.png`);
        const fname = `f${String(frame).padStart(4, '0')}.png`;
        const rendered = path.join(wdir, 'frames', fname);
        // every input of the frame: contract, set content, frame, adapter sources, pinned assets, Blender (fingerprint.ts)
        const key = cyclesReuseKey(c, built.setFile, frame, adapterFacts);
        fs.writeFileSync(path.join(wdir, REUSE_KEY), key);
        const keyOf = (dirPath: string) => (fs.existsSync(path.join(dirPath, REUSE_KEY)) ? fs.readFileSync(path.join(dirPath, REUSE_KEY), 'utf8') : '');
        const candidates = REUSE_RUNS.map((r) => path.join(r, id, `work-${name}`));
        const prior = candidates.find((d) => keyOf(d) === key && fs.existsSync(path.join(d, 'frames', fname))) ?? candidates.find((d) => keyOf(d)) ?? '';
        const priorKey = prior ? keyOf(prior) : '';
        if (priorKey === key && fs.existsSync(path.join(prior, 'frames', fname))) {
          fs.mkdirSync(path.dirname(rendered), { recursive: true });
          fs.copyFileSync(path.join(prior, 'frames', fname), rendered);
          reused.push(name);
        } else {
          if (REUSE)
            log.info('cycles frame rendered (the reused run has no frame with the same inputs)', {
              shot: id,
              variant: name,
              reason: priorKey ? 'inputs differ' : 'no reuse key (run older than the adapter fingerprint)',
            });
          const t0 = Date.now();
          const run = await runBlender(blender.path, path.join(PY_DIR, 'render_contract.py'), [file, path.join(wdir, 'frames'), path.join(wdir, 'report.json'), String(frame)], {
            onLine: (l) => /^(Traceback|Error)/.test(l) && log.warn(l.slice(0, 200)),
          });
          if (run.code !== 0) throw new Error(`blender ${id} ${name} exit ${run.code}: ${run.lines.slice(-8).join(' | ')}`);
          tm.cyclesS.push((Date.now() - t0) / 1000);
        }
        const g = c.look?.grade as GradeParams | undefined;
        if (g) {
          // the shared post stage, as cycles/grade-stage.ts applies it to a production shot
          const img = await readRgb(rendered);
          await writePng({ ...img, data: gradeImage(img.data, img.width, img.height, frame, g) }, png);
        } else fs.copyFileSync(rendered, png);
        fs.rmSync(path.join(wdir, 'set.glb'), { force: true });
        return png;
      };

      const files: Record<string, string> = {};
      files['threejs-look'] = await still(spec, 'threejs-look', 'full');
      files['cycles-look'] = await cycles(spec, 'cycles-look');
      if (LEGACY) {
        files['threejs-legacy'] = await still(legacySpec, 'threejs-legacy', 'full');
        files['cycles-legacy'] = await cycles(legacySpec, 'cycles-legacy');
      }
      files.matte = await still(spec, 'matte', 'matte');
      files['matte-reflective'] = await still(spec, 'matte-reflective', 'matte', { matte: 'reflective' });
      const img = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([k, f]) => [k, await readRgb(f, width, height)] as const)));
      const figure = shot.characters.length ? erode(matteMask(img.matte), width, height) : undefined;
      const set = figure ? figure.map((v) => (v ? 0 : 1)) : undefined;
      const reflective = erode(matteMask(img['matte-reflective']), width, height);
      const hasReflective = reflective.some((v) => v);
      const regions = (im: ImageLike) => ({
        frame: regionMetrics(im),
        ...(figure ? { figure: regionMetrics(im, figure), set: regionMetrics(im, set) } : {}),
        ...(hasReflective ? { reflective: regionMetrics(im, reflective) } : {}),
      });
      const metrics: Record<string, ReturnType<typeof regions>> = {};
      for (const k of ['threejs-look', 'cycles-look', 'threejs-legacy', 'cycles-legacy']) if (img[k]) metrics[k] = regions(img[k]);
      const cmp = (a: string, b: string) => {
        if (!metrics[a] || !metrics[b]) return undefined;
        const ra = metrics[a] as Record<string, ReturnType<typeof regionMetrics>>;
        const rb = metrics[b] as Record<string, ReturnType<typeof regionMetrics>>;
        return Object.fromEntries(Object.keys(ra).map((r) => [r, compareRegions(ra[r], rb[r])]));
      };
      const entry: Record<string, unknown> = {
        description: shot.description,
        look: look?.refs ?? null,
        frame,
        metrics,
        renderers: { look: cmp('threejs-look', 'cycles-look'), legacy: cmp('threejs-legacy', 'cycles-legacy') },
        beforeAfter: { threejs: cmp('threejs-legacy', 'threejs-look'), cycles: cmp('cycles-legacy', 'cycles-look') },
      };

      // per-light diagnostics: each light group alone, raw, in both renderers
      if (LIGHT_SHOTS.has(id) && look?.lighting) {
        const groups = [...new Set([...look.lighting.lights.map((l) => l.role), 'set', 'ambient'])].filter((g) => !ONLY_GROUPS || ONLY_GROUPS.has(g));
        const lights: Record<string, unknown> = {};
        let keyOnly: ImageLike | null = null;
        for (const g of groups) {
          const t = await readRgb(await still(spec, `threejs-solo-${g}`, 'raw', { solo: g }), width, height);
          const cy = await readRgb(await cycles(spec, `cycles-solo-${g}`, { solo: g, raw: true }), width, height);
          if (g === 'key' || (g === 'sun' && !keyOnly)) keyOnly = t;
          const lt = { frame: regionMetrics(t), ...(figure ? { figure: regionMetrics(t, figure), set: regionMetrics(t, set) } : {}) };
          const lc = { frame: regionMetrics(cy), ...(figure ? { figure: regionMetrics(cy, figure), set: regionMetrics(cy, set) } : {}) };
          lights[g] = {
            threejs: Object.fromEntries(Object.entries(lt).map(([k, v]) => [k, v?.luminance ?? null])),
            cycles: Object.fromEntries(Object.entries(lc).map(([k, v]) => [k, v?.luminance ?? null])),
            cyclesOverThreejs: Object.fromEntries(Object.keys(lt).map((k) => [k, compareRegions(lt[k as 'frame'], lc[k as 'frame'])?.luminanceRatio ?? null])),
          };
          if (g === 'set') {
            // the set's additive haze cones and glow sprites are Three.js only (the contract does not export them):
            // the same solo without them isolates their share of the set-light difference (Three.js only)
            const tn = await readRgb(await still(spec, 'threejs-solo-set-noadditive', 'raw', { solo: g, noAdditive: true }), width, height);
            const ln = { frame: regionMetrics(tn), ...(figure ? { figure: regionMetrics(tn, figure), set: regionMetrics(tn, set) } : {}) };
            lights['set-noadditive'] = {
              threejs: Object.fromEntries(Object.entries(ln).map(([k, v]) => [k, v?.luminance ?? null])),
              cycles: lights[g] && (lights[g] as { cycles: unknown }).cycles,
              cyclesOverThreejs: Object.fromEntries(Object.keys(ln).map((k) => [k, compareRegions(ln[k as 'frame'], lc[k as 'frame'])?.luminanceRatio ?? null])),
            };
            // --falloff: Cycles' lamps fall off as 1/d² with no range; the set's Three.js lights use decay 1.3–1.8 and a
            // range. The same solo (without additive elements) with decay 2, then also without the range.
            if (FALLOFF)
              for (const [variant, exp] of [
                ['set-decay2', { solo: g, noAdditive: true, decay2: true }],
                ['set-physical', { solo: g, noAdditive: true, decay2: true, noCutoff: true }],
              ] as const) {
                const tf = await readRgb(await still(spec, `threejs-solo-${variant}`, 'raw', exp), width, height);
                const lf = { frame: regionMetrics(tf), ...(figure ? { figure: regionMetrics(tf, figure), set: regionMetrics(tf, set) } : {}) };
                lights[variant] = {
                  threejs: Object.fromEntries(Object.entries(lf).map(([k, v]) => [k, v?.luminance ?? null])),
                  cycles: lights[g] && (lights[g] as { cycles: unknown }).cycles,
                  cyclesOverThreejs: Object.fromEntries(Object.keys(lf).map((k) => [k, compareRegions(lf[k as 'frame'], lc[k as 'frame'])?.luminanceRatio ?? null])),
                };
              }
          }
        }
        entry.lights = lights;
        if (keyOnly) {
          const { lit, shadow } = litShadowMasks(keyOnly, set);
          const by = (k: string) => (img[k] ? { lit: regionMetrics(img[k], lit), shadow: regionMetrics(img[k], shadow) } : undefined);
          const lr = { 'threejs-look': by('threejs-look'), 'cycles-look': by('cycles-look') };
          entry.litShadow = {
            ...lr,
            renderers: { lit: compareRegions(lr['threejs-look']!.lit, lr['cycles-look']!.lit), shadow: compareRegions(lr['threejs-look']!.shadow, lr['cycles-look']!.shadow) },
          };
        }
      }
      entry.timing = { threejsMs: tm.threejsMs, cyclesS: tm.cyclesS.map((s) => Math.round(s * 10) / 10) };
      if (REUSE) {
        entry.cyclesReused = { from: REUSE, variants: reused };
        tm.cyclesReused = reused; // cache status in the history line: these variants cost no Cycles time
      }
      (report.shots as Record<string, unknown>)[id] = entry;
      fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
      // per-shot sheet: legacy (top) and look (bottom), Three.js left, Cycles right
      const tiles = LEGACY ? ['threejs-legacy', 'cycles-legacy', 'threejs-look', 'cycles-look'] : ['threejs-look', 'cycles-look'];
      const inputs = tiles.flatMap((t) => ['-i', files[t]]);
      const scaled = tiles.map((_, i) => `[${i}:v]scale=270:480[t${i}]`).join(';');
      const grid = LEGACY ? `${scaled};[t0][t1]hstack[a];[t2][t3]hstack[b];[a][b]vstack` : `${scaled};[t0][t1]hstack`;
      await ffmpeg([...inputs, '-filter_complex', grid, '-frames:v', '1', path.join(out, `${id}_sheet.png`)]);
      log.info('shot done', { shot: id, threejsMs: tm.threejsMs.reduce((a, b) => a + b, 0), cyclesS: Math.round(tm.cyclesS.reduce((a, b) => a + b, 0)) });
    }
  } finally {
    await session.close();
  }
  // contact sheets: look pairs (Three.js | Cycles) and before/after quads
  const ids = shots.map((s) => s.id);
  const sheet = async (tiles: string[], tw: number, th: number, cols: number, file: string) => {
    const per = ids.map((id) => tiles.map((t) => path.join(out, id, `${t}.png`)));
    const inputs = per.flat().flatMap((f) => ['-i', f]);
    const n = tiles.length;
    const cells = per.map((_, i) => `${tiles.map((__, j) => `[${i * n + j}:v]scale=${tw}:${th}[c${i}_${j}]`).join(';')};${tiles.map((__, j) => `[c${i}_${j}]`).join('')}hstack=inputs=${n}[r${i}]`);
    const rows = Math.ceil(ids.length / cols);
    const layout = ids.map((_, i) => `${(i % cols) * tw * n}_${Math.floor(i / cols) * th}`).join('|');
    const fc = ids.length > 1 ? `${cells.join(';')};${ids.map((_, i) => `[r${i}]`).join('')}xstack=inputs=${ids.length}:layout=${layout}:fill=black` : `${cells[0]};[r0]null`;
    await ffmpeg([...inputs, '-filter_complex', fc, '-frames:v', '1', '-q:v', '5', file]);
    return { file, size: `${tw * n * Math.min(cols, ids.length)}x${th * rows}` };
  };
  await sheet(['threejs-look', 'cycles-look'], 180, 320, 5, path.join(out, 'look.jpg'));
  if (LEGACY) await sheet(['threejs-legacy', 'cycles-legacy', 'threejs-look', 'cycles-look'], 135, 240, 2, path.join(out, 'before-after.jpg'));
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  if (HISTORY) {
    // reproducibility metadata (bench-meta.ts) and, per shot, which Cycles frames were reused instead of rendered
    const line = { kind: 'lookref', runId, project, quality, commit: report.commit, machine: report.machine, software: report.software, fingerprints: report.fingerprints, shots: timings };
    fs.appendFileSync(path.join(paths.root, 'docs', 'benchmarks', 'history.jsonl'), JSON.stringify(line) + '\n');
  }
  console.log(`lookref: ${path.relative(process.cwd(), out)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
