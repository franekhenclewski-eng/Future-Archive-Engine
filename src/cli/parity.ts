/**
 * Cross-renderer parity check for the shared cinematic identities.
 *
 *   npx tsx src/cli/parity.ts [project=testbed-material-parity] [quality=preview] [S01:1 S02:1 ...] [--own-pose] [--lighting] [--strict] [--no-history]
 *   npx tsx src/cli/parity.ts --verdict=<run dir>     classify an earlier run's report.json again (no rendering)
 *
 * For each listed shot (default: every shot at 1 s) it renders, at one frame and the same camera and light:
 *
 *   cycles        Cycles, procedural materials (the cinematic look)
 *   cycles-spec   Cycles, every character material replaced by its shared specification (FAE_CYCLES_SPEC_MATERIALS)
 *   threejs       Three.js drawing the shared identity model (identity asset GLB, same specification)
 *   + per renderer a shadow plate (the characters cast shadows and show in reflections but the camera does not see
 *     them: frame minus plate = the character, for the shading metrics and the shadow) and a matte (object-ID
 *     mask: characters flat white, opaque set flat black, no light, fog or post — render/runtime/matte.ts and
 *     cycles/blender/parity.py apply the same rule). The silhouette is measured on the mattes: geometry only, so a
 *     dark visor on a dark wall is not lost as it is in a frame-minus-plate mask (doc 09 §9.2.5). The plate mask is
 *     still reported per pair (`diagnosis`) to tell a segmentation failure from a geometric difference.
 *
 * One authoritative pose: the two backends have different animation systems (Blender: acting.py/locomotion.py;
 * Three.js: the procedural rig retargeted onto the shared skeleton), so a frame used to compare renderers and poses
 * at once. The Three.js model's bone matrices at the frame (SkinnedIdentity.snapshot) are therefore saved to
 * pose.json and every Cycles pass above draws exactly that pose (FAE_POSE_FILE, cycles/blender/pose_source.py).
 * The pose difference is measured on its own instead, Cycles against Cycles:
 *   cycles-own (+ plate, matte)   Cycles, procedural materials, Blender's own acting pose
 * `--own-pose` skips the shared pose (every Cycles pass then uses Blender's acting, as before).
 *
 * `--lighting` adds the controlled lighting comparison (doc 09 §9.2.6): one more Blender process renders the renderer
 * pair's Cycles frame once per experiment, each changing one cause (shadow-casting lights, bounce light, emissive
 * bounce, view transform; cycles/blender/parity.py modifiers), and Three.js renders once more with Khronos PBR
 * Neutral. Each experiment reports the figure's and the head's luminance ratio and colour difference and the set's
 * luminance ratio against Three.js; nothing in production changes.
 *
 * Blender runs twice per shot: one process renders own frame/plate/matte, then applies the shared pose and renders
 * frame/plate/matte again (FAE_PARITY_PASSES, cycles/blender/parity.py; each pass restores what it changed); a
 * second renders cycles-spec (the specification materials are a build-time choice). Before: five processes.
 *
 * and compares (src/engines/qc/parity.ts):
 *   material  cycles vs cycles-spec   what the specification loses against the procedural material (same renderer)
 *   renderer  cycles-spec vs threejs  what the renderer changes for the same specification
 *   total     cycles vs threejs       what a viewer sees between the two backends
 *   pose      cycles-own vs cycles    what the two animation systems change (same renderer and materials);
 *                                     reported, not a pass/fail criterion of this check
 *
 * Output: output/<project>/parity/<run>/ (one directory per run; earlier runs are kept) with every frame, a
 * side-by-side sheet and a matte overlay (grey both, red Cycles only, green Three.js only) per shot and report.json
 * (metrics, failures and the limits used, the verdict, and the reproducibility metadata of src/pipeline/bench-meta.ts).
 * Unless --no-history, a run that finishes appends one `parity` line to docs/benchmarks/history.jsonl (the metrics of
 * every pair and the verdict counts; src/pipeline/renderer-comparison.ts parityHistoryLine), so parity results are
 * kept like the other benchmarks. Uses Blender (one process at a time) and the Three.js runtime; ignores feature flags.
 *
 * Verdict (src/engines/qc/parity-verdict.ts, docs/BENCHMARKING.md): every metric of every comparison is classified
 * as pass, known (a documented gap in config/parity-known.json, no worse than recorded), resolved (a recorded gap
 * that now passes: remove the record), regression (worse than recorded) or new (an unexplained failure). The limits
 * are unchanged. Exit code 1 when a total comparison has a regression or a new failure, or a comparison errors;
 * `--strict` exits 1 on any total failure, known or not (the behaviour before the categories).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { projectDir, paths } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { loadRenderConfig } from '../core/config.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { readRgb as readImage, writeRgbPng } from '../lib/media/image.js';
import { QUALITY } from '../engines/render/index.js';
import { qualityArg } from './command.js';
import { RuntimeSession, buildPayload, ensureRuntimeBuilt, renderStills } from '../engines/render/host/index.js';
import { PY_DIR, buildSceneContract, chooseDevice, detectHardware, findBlender, profileFor, runBlender } from '../engines/cycles/index.js';
import type { LightingExperiment } from '../engines/render/index.js';
import {
  PARITY_LIMITS,
  classifyComparison,
  compareRenders,
  matteMask,
  parseKnownGaps,
  regionLuminance,
  setLuminanceRatio,
  summariseVerdicts,
  type MetricVerdict,
  type ParityMetric,
  type RenderSet,
  type RgbImage,
} from '../engines/qc/index.js';
import { prepareIdentityModels, shotModels } from '../pipeline/identity-models.js';
import { benchMeta } from '../pipeline/bench-meta.js';
import { parityHistoryLine, type ParityReport } from '../pipeline/renderer-comparison.js';

const args = process.argv.slice(2);
const ownPose = args.includes('--own-pose');
const lighting = args.includes('--lighting');
const strict = args.includes('--strict');
const history = !args.includes('--no-history');
const verdictRun = args.find((a) => a.startsWith('--verdict='))?.split('=')[1];
const [project = 'testbed-material-parity', q = 'preview', ...reqArgs] = args.filter((a) => !a.startsWith('--'));

/**
 * `--lighting`: the controlled lighting comparison. Each experiment changes one cause on the Cycles side (specification
 * materials, the shared pose: the renderer pair) and is compared with the Three.js frame of the same tone mapping;
 * `all` changes every cause at once. Read against the renderer pair: what moves the ratios towards 1 is a cause.
 */
const LIGHTING: Array<{ id: string; mods: string[]; three?: LightingExperiment; why: string }> = [
  { id: 'shadows', mods: ['shadows'], why: 'only the lights Three.js shadows cast shadows' },
  { id: 'direct', mods: ['direct'], why: 'no bounce light (diffuse and glossy bounces 0)' },
  { id: 'noemit', mods: ['noemit'], why: 'emissive set surfaces light nothing by bounce' },
  { id: 'neutral', mods: ['neutral'], three: { tone: 'neutral' }, why: 'both renderers Khronos PBR Neutral at the same exposure' },
  { id: 'noambient', mods: [], three: { noAmbient: true }, why: 'Three.js without hemisphere lights and probe (Cycles as rendered)' },
  { id: 'all', mods: ['shadows', 'direct', 'noemit', 'neutral'], three: { tone: 'neutral' }, why: 'shadows, direct, noemit and neutral at once' },
];
const quality = qualityArg(q);
const log = new Logger('parity');

/** Shared reader; Three.js stills are RGBA with opaque alpha, ignored as before. */
const readRgb = (file: string, width: number, height: number): Promise<RgbImage> => readImage(file, { width, height, alpha: 'drop' });

/** Two mattes as one picture: grey where both have the character, red reference only, green candidate only. */
async function maskOverlay(a: RgbImage, b: RgbImage, file: string) {
  const ma = matteMask(a);
  const mb = matteMask(b);
  const px = Buffer.alloc(ma.length * 3);
  for (let i = 0; i < ma.length; i++) {
    if (ma[i] && mb[i]) px.fill(200, i * 3, i * 3 + 3);
    else if (ma[i]) px[i * 3] = 255;
    else if (mb[i]) px[i * 3 + 1] = 255;
  }
  await writeRgbPng({ width: a.width, height: a.height, data: new Uint8Array(px) }, file);
}

async function main() {
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(project), 'project.json'), 'utf8')));
  const timeline = buildTimeline(spec);
  const reqs = reqArgs.length ? reqArgs : spec.shots.map((s) => `${s.id}:1`);
  const runId = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const out = path.join(paths.output, project, 'parity', runId);
  fs.mkdirSync(out, { recursive: true });
  const cfg = loadRenderConfig();
  const blender = findBlender(cfg).install;
  if (!blender) throw new Error('Blender not found (set FAE_BLENDER)');
  const device = chooseDevice((process.env.FAE_CYCLES_DEVICE as 'auto' | 'cpu' | 'gpu' | undefined) ?? cfg.cycles.device, await detectHardware(blender.path));
  const profile = profileFor(cfg, quality);
  const { models, skipped } = await prepareIdentityModels(spec, log, { ...process.env, FAE_CINEMATIC_IDENTITIES: '1' });
  if (Object.keys(skipped).length) throw new Error(`no shared model for ${JSON.stringify(skipped)}`);
  await ensureRuntimeBuilt(log);
  const session = await RuntimeSession.open(QUALITY[quality], log);
  const report: Record<string, unknown> = { project, quality, profile: profile.name, runId, models, poseSource: ownPose ? 'own' : 'threejs', ...benchMeta(blender.version), shots: {} };
  let finished = false;
  try {
    for (const r of reqs) {
      const [id, t] = r.split(':');
      const shot = spec.shots.find((s) => s.id === id);
      if (!shot) throw new Error(`unknown shot ${id}`);
      const frame = Math.round(Number(t ?? 1) * spec.format.fps);
      const tag = `${id}_f${String(frame).padStart(4, '0')}`;
      const timing = timeline.shots.find((s) => s.id === id)!;
      const dir = path.join(out, id);
      const built = await buildSceneContract({ session, spec, shot, timing, threeQuality: QUALITY[quality], profile, device, dir });
      // raw images on both sides: tone mapping only, no bloom (contract post) and no Three.js grade; post effects
      // spread a bright suit or LED over the set and would be measured as silhouette
      const { post: _post, ...contract } = JSON.parse(fs.readFileSync(built.file, 'utf8'));
      const rawFile = path.join(dir, 'scene-raw.json');
      fs.writeFileSync(rawFile, JSON.stringify(contract));
      // One Blender process renders several passes from one built scene (cycles/blender/parity.py): the character
      // build is ~90 % of a pass. `own` passes come first (the shared pose replaces Blender's acting).
      const blenderRun = async (name: string, passes: string[], env: NodeJS.ProcessEnv = {}) => {
        const fdir = path.join(dir, name);
        fs.mkdirSync(fdir, { recursive: true });
        const t0 = Date.now();
        const run = await runBlender(blender.path, path.join(PY_DIR, 'render_contract.py'), [rawFile, fdir, path.join(fdir, 'report.json'), String(frame)], {
          env: { ...env, FAE_PARITY_PASSES: passes.join(',') },
          onLine: (l) => /^(Traceback|Error)/.test(l) && log.warn(l.slice(0, 200)),
        });
        if (run.code !== 0) throw new Error(`blender ${name} exit ${run.code}: ${run.lines.slice(-8).join(' | ')}`);
        log.info('cycles', { shot: id, process: name, passes: passes.length, seconds: Math.round((Date.now() - t0) / 1000) });
        const copy = (pass: string, as: string) => {
          const png = path.join(out, `${tag}_${as}.png`);
          fs.copyFileSync(path.join(fdir, pass, `f${String(frame).padStart(4, '0')}.png`), png);
          return png;
        };
        return { copy, report: JSON.parse(fs.readFileSync(path.join(fdir, 'report.json'), 'utf8')) };
      };
      // the Three.js model's pose at this frame, drawn by every shared-pose Cycles pass
      let poseEnv: NodeJS.ProcessEnv = {};
      if (!ownPose) {
        await session.load(buildPayload(spec, shot, QUALITY[quality], shotModels(spec, id, models), 'raw'));
        const poses = await session.poses(frame);
        const missing = shot.characters.map((c) => c.cast).filter((c) => !poses[c]);
        if (missing.length) throw new Error(`no shared-model pose for ${missing.join(', ')} in ${id}`);
        const poseFile = path.join(dir, 'pose.json');
        fs.writeFileSync(poseFile, JSON.stringify(poses));
        poseEnv = { FAE_POSE_FILE: poseFile };
      }
      const P = ownPose ? 'own' : 'shared';
      const main = await blenderRun('cycles', [...(ownPose ? [] : ['own:frame', 'own:plate', 'own:matte']), `${P}:frame`, `${P}:plate`, `${P}:matte`], poseEnv);
      const specRun = await blenderRun('cycles-spec', [`${P}:frame`], { ...poseEnv, FAE_CYCLES_SPEC_MATERIALS: '1' });
      const files = {
        cycles: main.copy(`${P}-frame`, 'cycles'),
        cyclesPlate: main.copy(`${P}-plate`, 'cycles-plate'),
        cyclesMatte: main.copy(`${P}-matte`, 'cycles-matte'),
        cyclesSpec: specRun.copy(`${P}-frame`, 'cycles-spec'),
        cyclesOwn: ownPose ? '' : main.copy('own-frame', 'cycles-own'),
        cyclesOwnPlate: ownPose ? '' : main.copy('own-plate', 'cycles-own-plate'),
        cyclesOwnMatte: ownPose ? '' : main.copy('own-matte', 'cycles-own-matte'),
        threejs: '',
        threejsPlate: '',
        threejsMatte: '',
      };
      const litRun = lighting
        ? await blenderRun(
            'cycles-lighting',
            LIGHTING.filter((v) => v.mods.length).map((v) => `${P}:frame+${v.mods.join('+')}`),
            { ...poseEnv, FAE_CYCLES_SPEC_MATERIALS: '1' },
          )
        : null;
      const litFiles = litRun ? Object.fromEntries(LIGHTING.filter((v) => v.mods.length).map((v) => [v.id, litRun.copy(`${P}-frame+${v.mods.join('+')}`, `cycles-spec-${v.id}`)])) : {};
      const poseReport = main.report.poseSource ?? null;
      const still = async (name: string, post: 'raw' | 'shadow-plate' | 'matte', experiment?: LightingExperiment) => {
        const [f] = await renderStills(spec, [{ shotId: id, time: frame / spec.format.fps }], QUALITY[quality], path.join(dir, name), log, shotModels(spec, id, models), post, experiment);
        const png = path.join(out, `${tag}_${name}.png`);
        fs.copyFileSync(f, png);
        return png;
      };
      files.threejs = await still('threejs', 'raw');
      files.threejsPlate = await still('threejs-plate', 'shadow-plate');
      files.threejsMatte = await still('threejs-matte', 'matte');
      // compare at the Three.js resolution of this quality (the Cycles profile may render at another scale)
      const { width, height } = QUALITY[quality];
      const img = Object.fromEntries(
        await Promise.all(
          Object.entries(files)
            .filter(([, f]) => f)
            .map(async ([k, f]) => [k, await readRgb(f, width, height)] as const),
        ),
      ) as Record<keyof typeof files, RgbImage>;
      const set = (k: 'cycles' | 'cyclesSpec' | 'threejs' | 'cyclesOwn'): RenderSet =>
        k === 'threejs'
          ? { frame: img.threejs, plate: img.threejsPlate, matte: img.threejsMatte }
          : k === 'cyclesOwn'
            ? { frame: img.cyclesOwn, plate: img.cyclesOwnPlate, matte: img.cyclesOwnMatte }
            : { frame: img[k], plate: img.cyclesPlate, matte: img.cyclesMatte };
      const pair = (a: Parameters<typeof set>[0], b: Parameters<typeof set>[0]) => {
        try {
          return compareRenders(set(a), set(b));
        } catch (e) {
          return { error: (e as Error).message };
        }
      };
      const res: Record<string, unknown> = { material: pair('cycles', 'cyclesSpec'), renderer: pair('cyclesSpec', 'threejs'), total: pair('cycles', 'threejs') };
      if (!ownPose) res.pose = pair('cyclesOwn', 'cycles');
      if (litRun) {
        // one Three.js still per distinct experiment (the pose and the mattes do not change)
        const threeFrames = new Map<string, RgbImage>();
        const three = async (v: { three?: LightingExperiment }): Promise<RenderSet> => {
          const key = Object.keys(v.three ?? {})
            .sort()
            .join('-');
          if (key && !threeFrames.has(key)) threeFrames.set(key, await readRgb(await still(`threejs-${key}`, 'raw', v.three), width, height));
          return { frame: key ? threeFrames.get(key)! : img.threejs, plate: img.threejsPlate, matte: img.threejsMatte };
        };
        // ratios Three.js / Cycles, as in the renderer pair (reference = Cycles)
        const row = (cycles: RenderSet, threejs: RenderSet) => {
          const m = compareRenders(cycles, threejs).metrics;
          return {
            luminanceRatio: m.luminanceRatio,
            headLuminanceRatio: m.headLuminanceRatio,
            colourDeltaE: m.colourDeltaE,
            headColourDeltaE: m.headColourDeltaE,
            setLuminanceRatio: setLuminanceRatio(cycles, threejs),
            // absolute mean linear luminance per renderer: which side an experiment moved
            cycles: regionLuminance(cycles),
            threejs: regionLuminance(threejs),
          };
        };
        const table: Record<string, ReturnType<typeof row> & { why: string }> = { baseline: { ...row(set('cyclesSpec'), set('threejs')), why: 'the renderer pair as rendered' } };
        for (const v of LIGHTING) {
          const cyc: RenderSet = v.mods.length ? { frame: await readRgb(litFiles[v.id], width, height), plate: img.cyclesPlate, matte: img.cyclesMatte } : set('cyclesSpec');
          table[v.id] = { ...row(cyc, await three(v)), why: v.why };
        }
        res.lighting = table;
        console.log(`${tag} lighting (Three.js / Cycles-spec): figure lum, head lum, figure ΔE, head ΔE, set lum | Cycles figure, set | Three.js figure, set (linear)`);
        for (const [k, r] of Object.entries(table))
          console.log(
            `${tag}   ${k.padEnd(9)} ${[r.luminanceRatio, r.headLuminanceRatio, r.colourDeltaE, r.headColourDeltaE, r.setLuminanceRatio].map((x) => x.toFixed(3).padStart(7)).join(' ')} | ${[r.cycles.figure, r.cycles.set, r.threejs.figure, r.threejs.set].map((x) => x.toFixed(4)).join(' ')}   ${r.why}`,
          );
      }
      // silhouette overlay of the renderer pair: grey both, red Cycles only, green Three.js only
      await maskOverlay(img.cyclesMatte, img.threejsMatte, path.join(out, `${tag}_matte-overlay.png`));
      (report.shots as Record<string, unknown>)[id] = { frame, cast: shot.characters.map((c) => c.cast), poseSource: poseReport, ...res };
      // the renderer pairs; the lighting table (no metrics of its own) was printed above
      for (const [k, v] of Object.entries(res).filter(([key]) => key !== 'lighting')) {
        const x = v as {
          metrics?: Record<string, number>;
          failures?: { metric: string }[];
          error?: string;
          method?: string;
          diagnosis?: { causes: { kind: string; detail: string }[]; plateMask?: { iou: number } };
        };
        if (x.diagnosis) for (const c of x.diagnosis.causes) console.log(`${tag} ${k.padEnd(8)}   ${c.kind}: ${c.detail}`);
        console.log(
          `${tag} ${k.padEnd(8)} ${
            x.error ??
            Object.entries(x.metrics!)
              .map(([m, n]) => `${m}=${n.toFixed(3)}`)
              .join(' ')
          }${x.method ? ` [${x.method}${x.diagnosis?.plateMask ? `, plate-mask IoU ${x.diagnosis.plateMask.iou.toFixed(3)}` : ''}]` : ''}${x.failures?.length ? `  ${k === 'pose' ? 'differs' : 'FAIL'}: ${x.failures.map((f) => f.metric).join(', ')}` : ''}`,
        );
      }
      const sheet = path.join(out, `${tag}_sheet.png`);
      const order = [files.cycles, files.cyclesSpec, files.threejs];
      const scaled = order.map((_, k) => `[${k}]scale=${width}:${height}[i${k}]`).join(';');
      await ffmpeg(['-y', ...order.flatMap((f) => ['-i', f]), '-filter_complex', `${scaled};[i0][i1][i2]hstack=3`, sheet]);
      console.log(path.relative(process.cwd(), sheet));
    }
    finished = true;
  } finally {
    await session.close();
    const ok = verdict(report);
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    if (!ok) process.exitCode = 1;
    // a run that stopped part-way is not history (its report.json says what it did)
    if (finished && history) fs.appendFileSync(path.join(paths.root, 'docs', 'benchmarks', 'history.jsonl'), JSON.stringify(parityHistoryLine(report as unknown as ParityReport)) + '\n');
  }
  console.log(`report: ${path.relative(process.cwd(), path.join(out, 'report.json'))}`);
}

const PAIRS = ['total', 'renderer', 'material'] as const;

/**
 * Classify every comparison of a parity report against the known gaps, print one line per failing metric and return
 * whether the run is acceptable: no regression or new failure in a total comparison and no error (any total failure
 * with --strict). The verdict is also written into the report (`verdict`).
 */
function verdict(report: Record<string, unknown>): boolean {
  const known = parseKnownGaps(JSON.parse(fs.readFileSync(path.join(paths.root, 'config', 'parity-known.json'), 'utf8')), Object.keys(PARITY_LIMITS));
  const shots = report.shots as Record<string, Record<string, { metrics?: Record<ParityMetric, number>; limits?: typeof PARITY_LIMITS; error?: string }>>;
  const out: Record<string, Record<string, { counts: Record<string, number>; metrics: MetricVerdict[] } | { error: string }>> = {};
  let ok = true;
  console.log(`\nparity verdict (${known.length} known gap(s) in config/parity-known.json; limits unchanged${strict ? '; --strict' : ''})`);
  for (const [shot, res] of Object.entries(shots)) {
    out[shot] = {};
    for (const pair of PAIRS) {
      const x = res[pair];
      if (!x) continue;
      if (x.error || !x.metrics) {
        out[shot][pair] = { error: x.error ?? 'no metrics' };
        if (pair === 'total') ok = false;
        console.log(`  ${shot} ${pair.padEnd(8)} ERROR ${x.error ?? 'no metrics'}`);
        continue;
      }
      const v = classifyComparison({ project: String(report.project), quality: String(report.quality), shot, pair }, x.metrics, x.limits ?? PARITY_LIMITS, known);
      const s = summariseVerdicts(v);
      out[shot][pair] = { counts: s.counts, metrics: v.filter((m) => m.category !== 'pass') };
      if (pair === 'total' && (strict ? s.counts.known + s.counts.regression + s.counts.new > 0 : !s.acceptable)) ok = false;
      const flagged = v.filter((m) => m.category !== 'pass');
      console.log(
        `  ${shot} ${pair.padEnd(8)} ${flagged.length ? flagged.map((m) => `${m.metric}=${m.value.toFixed(3)} ${m.category.toUpperCase()}${m.known ? ` (recorded ${m.known.value}, run ${m.known.run})` : ''}`).join('; ') : 'pass'}`,
      );
    }
  }
  report.verdict = { knownGaps: 'config/parity-known.json', strict, acceptable: ok, shots: out };
  console.log(`  verdict: ${ok ? 'acceptable' : 'NOT acceptable'} (exit code ${ok ? 0 : 1}; renderer/material pairs are reported, the total pair decides)`);
  return ok;
}

if (verdictRun) {
  const file = path.join(verdictRun, 'report.json');
  const report = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  const ok = verdict(report);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
