/**
 * Cross-renderer parity check for the shared cinematic identities.
 *
 *   npx tsx src/cli/parity.ts [project=testbed-material-parity] [quality=preview] [S01:1 S02:1 ...]
 *
 * For each listed shot (default: every shot at 1 s) it renders, at one frame and the same camera and light:
 *
 *   cycles        Cycles, procedural materials (the cinematic look)
 *   cycles-spec   Cycles, every character material replaced by its shared specification (FAE_CYCLES_SPEC_MATERIALS)
 *   threejs       Three.js drawing the shared identity model (identity asset GLB, same specification)
 *   + a plate per renderer (the same frame without characters), so the metrics see the character, not the set
 *
 * and compares (src/engines/qc/parity.ts):
 *   material  cycles vs cycles-spec   what the specification loses against the procedural material (same renderer)
 *   renderer  cycles-spec vs threejs  what the renderer changes for the same specification
 *   total     cycles vs threejs       what a viewer sees between the two backends
 *
 * Output: output/<project>/parity/<run>/ (one directory per run; earlier runs are kept) with every frame, a
 * side-by-side sheet per shot and report.json (metrics, failures and the limits used). Exit code 1 when any total
 * comparison fails its limits. Uses Blender (one process at a time) and the Three.js runtime; ignores feature flags.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseProductionSpec, type ProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { projectDir, paths } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { loadRenderConfig } from '../core/config.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { QUALITY, type QualityName } from '../engines/render/index.js';
import { RuntimeSession, ensureRuntimeBuilt, renderStills } from '../engines/render/host/index.js';
import { PY_DIR, buildSceneContract, chooseDevice, detectHardware, findBlender, profileFor, runBlender } from '../engines/cycles/index.js';
import { compareRenders, type RgbImage } from '../engines/qc/index.js';
import { prepareIdentityModels, shotModels } from '../pipeline/identity-models.js';

const [project = 'testbed-material-parity', q = 'preview', ...reqArgs] = process.argv.slice(2);
const quality = q as QualityName;
const log = new Logger('parity');

function readRgb(file: string, width: number, height: number): Promise<RgbImage> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-i', file, '-vf', `scale=${width}:${height}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    const chunks: Buffer[] = [];
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.on('error', reject);
    p.on('close', (code) => {
      const data = new Uint8Array(Buffer.concat(chunks));
      if (code !== 0 || data.length !== width * height * 3) reject(new Error(`ffmpeg decode ${file}: exit ${code}, ${data.length} bytes`));
      else resolve({ width, height, data });
    });
  });
}

const withoutCharacters = (spec: ProductionSpec, shotId: string): ProductionSpec => ({
  ...spec,
  shots: spec.shots.map((s) => (s.id === shotId ? { ...s, characters: [] } : s)),
});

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
  const report: Record<string, unknown> = { project, quality, profile: profile.name, runId, models, shots: {} };
  let failed = 0;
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
      const plateFile = path.join(dir, 'scene-plate.json');
      fs.writeFileSync(plateFile, JSON.stringify({ ...contract, characters: [] }));
      const cycles = async (name: string, file: string, env: NodeJS.ProcessEnv = {}) => {
        const fdir = path.join(dir, name);
        fs.mkdirSync(fdir, { recursive: true });
        const t0 = Date.now();
        const run = await runBlender(blender.path, path.join(PY_DIR, 'render_contract.py'), [file, fdir, path.join(fdir, 'report.json'), String(frame)], {
          env,
          onLine: (l) => /^(Traceback|Error)/.test(l) && log.warn(l.slice(0, 200)),
        });
        if (run.code !== 0) throw new Error(`blender ${name} exit ${run.code}: ${run.lines.slice(-8).join(' | ')}`);
        log.info('cycles', { shot: id, pass: name, seconds: Math.round((Date.now() - t0) / 1000) });
        const png = path.join(out, `${tag}_${name}.png`);
        fs.copyFileSync(path.join(fdir, `f${String(frame).padStart(4, '0')}.png`), png);
        return png;
      };
      const files = {
        cycles: await cycles('cycles', rawFile),
        cyclesSpec: await cycles('cycles-spec', rawFile, { FAE_CYCLES_SPEC_MATERIALS: '1' }),
        cyclesPlate: await cycles('cycles-plate', plateFile),
        threejs: '',
        threejsPlate: '',
      };
      const still = async (s: ProductionSpec, name: string, m?: Record<string, string>) => {
        const [f] = await renderStills(s, [{ shotId: id, time: frame / spec.format.fps }], QUALITY[quality], path.join(dir, name), log, m, 'raw');
        const png = path.join(out, `${tag}_${name}.png`);
        fs.copyFileSync(f, png);
        return png;
      };
      files.threejs = await still(spec, 'threejs', shotModels(spec, id, models));
      files.threejsPlate = await still(withoutCharacters(spec, id), 'threejs-plate');
      // compare at the Three.js resolution of this quality (the Cycles profile may render at another scale)
      const { width, height } = QUALITY[quality];
      const img = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([k, f]) => [k, await readRgb(f, width, height)] as const))) as Record<keyof typeof files, RgbImage>;
      const pair = (a: 'cycles' | 'cyclesSpec', b: 'cyclesSpec' | 'threejs') => {
        try {
          return compareRenders({ frame: img[a], plate: img.cyclesPlate }, { frame: img[b], plate: b === 'threejs' ? img.threejsPlate : img.cyclesPlate });
        } catch (e) {
          return { error: (e as Error).message };
        }
      };
      const res = { material: pair('cycles', 'cyclesSpec'), renderer: pair('cyclesSpec', 'threejs'), total: pair('cycles', 'threejs') };
      (report.shots as Record<string, unknown>)[id] = { frame, cast: shot.characters.map((c) => c.cast), ...res };
      const total = res.total as { failures?: unknown[]; error?: string };
      if (total.error || total.failures?.length) failed++;
      for (const [k, v] of Object.entries(res)) {
        const x = v as { metrics?: Record<string, number>; failures?: { metric: string }[]; error?: string };
        console.log(
          `${tag} ${k.padEnd(8)} ${
            x.error ??
            Object.entries(x.metrics!)
              .map(([m, n]) => `${m}=${n.toFixed(3)}`)
              .join(' ')
          }${x.failures?.length ? `  FAIL: ${x.failures.map((f) => f.metric).join(', ')}` : ''}`,
        );
      }
      const sheet = path.join(out, `${tag}_sheet.png`);
      const order = [files.cycles, files.cyclesSpec, files.threejs];
      const scaled = order.map((_, k) => `[${k}]scale=${width}:${height}[i${k}]`).join(';');
      await ffmpeg(['-y', ...order.flatMap((f) => ['-i', f]), '-filter_complex', `${scaled};[i0][i1][i2]hstack=3`, sheet]);
      console.log(path.relative(process.cwd(), sheet));
    }
  } finally {
    await session.close();
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
  console.log(`report: ${path.relative(process.cwd(), path.join(out, 'report.json'))}`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
