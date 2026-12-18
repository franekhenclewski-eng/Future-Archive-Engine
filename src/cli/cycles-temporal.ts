/**
 * Cycles temporal stability benchmark (docs/TEMPORAL_QUALITY.md): a window of consecutive frames of a moving shot,
 * rendered at several sample counts, with and without OpenImageDenoise, with a fixed or an animated noise seed,
 * against a high-sample reference sequence of the same frames.
 *
 *   npx tsx src/cli/cycles-temporal.ts [project=testbed-temporal-reference] [shot ...] [--frames=6] [--scale=0.25]
 *        [--settings=4d,8d,16d,32d,16r,16d-anim,32d-prod] [--reference=128] [--no-history]
 *
 * Setting names: <samples>d (denoised) or <samples>r (raw), adaptive sampling off so the count is exact; "-anim"
 * adds the animated seed; "32d-prod" is the production profile's own sampling (32 samples, adaptive threshold 0.02,
 * denoised). The reference uses the animated seed too, so its residual noise does not repeat the fixed pattern of
 * the settings under test. Per setting: per-frame PSNR, temporal error, static flicker and mean drift
 * (src/engines/qc/temporal.ts), the no-reference flicker index, frame time, build time and peak RSS. Frames are the
 * raw path-traced image (grade and post dropped). Output: output/_bench/temporal/<run>/ (frames, report.json, a
 * sheet of one frame per setting, and per setting an MP4 of the window and of its difference to the reference).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { paths, projectDir } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { loadRenderConfig } from '../core/config.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { readRgb } from '../lib/media/image.js';
import { QUALITY } from '../engines/render/index.js';
import { RuntimeSession, ensureRuntimeBuilt } from '../engines/render/host/index.js';
import { PY_DIR, buildSceneContract, chooseDevice, detectHardware, findBlender, profileFor, runBlender } from '../engines/cycles/index.js';
import { flickerIndex, temporalAgainstReference } from '../engines/qc/index.js';
import { benchMeta } from '../pipeline/bench-meta.js';

const argv = process.argv.slice(2);
const opt = (k: string) => argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const FRAMES = Number(opt('frames') ?? 6);
const SCALE = Number(opt('scale') ?? 0.25);
const REFERENCE = Number(opt('reference') ?? 128);
const SETTINGS = (opt('settings') ?? '4d,8d,16d,32d,16r,16d-anim,32d-prod').split(',');
const HISTORY = !argv.includes('--no-history');
const [project = 'testbed-temporal-reference', ...only] = argv.filter((a) => !a.startsWith('--'));
const log = new Logger('cycles-temporal');

interface Setting {
  name: string;
  samples: number;
  denoise: boolean;
  adaptiveThreshold: number;
  animatedSeed: boolean;
}

export function parseSetting(name: string): Setting {
  if (name === '32d-prod') return { name, samples: 32, denoise: true, adaptiveThreshold: 0.02, animatedSeed: false };
  const m = /^(\d+)([dr])(-anim)?$/.exec(name);
  if (!m) throw new Error(`setting "${name}": expected <samples>d, <samples>r, optional -anim, or 32d-prod`);
  return { name, samples: Number(m[1]), denoise: m[2] === 'd', adaptiveThreshold: 0, animatedSeed: !!m[3] };
}

/**
 * Create the directory of a new run under `root` and return it. A run id counts seconds, so a run started in the same
 * second as another has the same one: it is refused, since both would write the same scene, frame and report files.
 */
export function newRunDir(root: string, runId: string): string {
  const out = path.join(root, runId);
  fs.mkdirSync(root, { recursive: true });
  try {
    fs.mkdirSync(out);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    throw new Error(`${out} exists: another run started in the same second, and two runs must not share their files. Start this one again.`);
  }
  return out;
}

async function main() {
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(project), 'project.json'), 'utf8')));
  const timeline = buildTimeline(spec);
  const shots = spec.shots.filter((s) => !only.length || only.includes(s.id));
  const cfg = loadRenderConfig();
  const blender = findBlender(cfg).install;
  if (!blender) throw new Error('Blender not found (set FAE_BLENDER)');
  const device = chooseDevice('cpu', await detectHardware(blender.path));
  const profile = profileFor(cfg, 'preview');
  const runId = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const out = newRunDir(path.join(paths.output, '_bench', 'temporal'), runId);
  const settings = SETTINGS.map(parseSetting);
  const reference: Setting = { name: `${REFERENCE}d-reference`, samples: REFERENCE, denoise: true, adaptiveThreshold: 0, animatedSeed: true };
  const report: Record<string, unknown> = { kind: 'cycles-temporal', runId, project, scale: SCALE, frames: FRAMES, device, baseProfile: profile.name, ...benchMeta(blender.version), shots: {} };
  await ensureRuntimeBuilt(log);
  const session = await RuntimeSession.open(QUALITY.preview, log);
  const sheetRows: string[] = [];
  try {
    for (const shot of shots) {
      const id = shot.id;
      const total = Math.round(shot.duration * spec.format.fps);
      const first = Math.max(0, Math.round(total / 2 - FRAMES / 2));
      const window = Array.from({ length: FRAMES }, (_, i) => first + i);
      const dir = path.join(out, id);
      const built = await buildSceneContract({ session, spec, shot, timing: timeline.shots.find((s) => s.id === id)!, threeQuality: QUALITY.preview, profile, device, dir });
      const base = JSON.parse(fs.readFileSync(built.file, 'utf8'));
      delete base.post;
      if (base.look) delete base.look.grade;
      const results: Record<string, Record<string, unknown>> = {};
      const seqFiles: Record<string, string[]> = {};
      for (const st of [reference, ...settings]) {
        const c = structuredClone(base);
        c.profile.spec = { ...c.profile.spec, resolutionScale: SCALE, samples: st.samples, adaptiveThreshold: st.adaptiveThreshold, denoise: st.denoise, animatedSeed: st.animatedSeed };
        const file = path.join(dir, `scene-${st.name}.json`);
        fs.writeFileSync(file, JSON.stringify(c));
        const fdir = path.join(dir, `frames-${st.name}`);
        const rep = path.join(dir, `report-${st.name}.json`);
        const t0 = Date.now();
        const run = await runBlender(blender.path, path.join(PY_DIR, 'render_contract.py'), [file, fdir, rep, window.join(',')], {
          onLine: (l) => /^(Traceback|Error)/.test(l) && log.warn(l.slice(0, 200)),
        });
        if (run.code !== 0) throw new Error(`blender ${id} ${st.name} exit ${run.code}: ${run.lines.slice(-6).join(' | ')}`);
        const r = JSON.parse(fs.readFileSync(rep, 'utf8'));
        seqFiles[st.name] = window.map((f) => path.join(fdir, `f${String(f).padStart(4, '0')}.png`));
        const times = r.frameSeconds as number[];
        results[st.name] = {
          samples: st.samples,
          denoise: st.denoise,
          adaptiveThreshold: st.adaptiveThreshold,
          animatedSeed: st.animatedSeed,
          frameS: Math.round((times.reduce((a, b) => a + b, 0) / times.length) * 100) / 100,
          buildS: r.buildSeconds,
          wallS: Math.round((Date.now() - t0) / 100) / 10,
          peakRssMb: r.peakRssMb,
          size: `${r.width}x${r.height}`,
        };
        log.info('setting', { shot: id, setting: st.name, ...results[st.name] });
      }
      const ref = await Promise.all(seqFiles[reference.name].map((f) => readRgb(f)));
      Object.assign(results[reference.name], { flicker: flickerIndex(ref) });
      for (const st of settings) {
        const seq = await Promise.all(seqFiles[st.name].map((f) => readRgb(f)));
        Object.assign(results[st.name], temporalAgainstReference(seq, ref), { flicker: flickerIndex(seq) });
        // the window as a clip, and |test − reference| amplified ×4, for viewing
        const pattern = path.join(dir, `frames-${st.name}`, 'f%04d.png');
        await ffmpeg(['-start_number', String(first), '-framerate', '6', '-i', pattern, '-frames:v', String(FRAMES), '-pix_fmt', 'yuv420p', '-crf', '16', path.join(dir, `${st.name}.mp4`)]);
        await ffmpeg([
          '-start_number',
          String(first),
          '-framerate',
          '6',
          '-i',
          pattern,
          '-start_number',
          String(first),
          '-framerate',
          '6',
          '-i',
          path.join(dir, `frames-${reference.name}`, 'f%04d.png'),
          '-filter_complex',
          '[0][1]blend=all_mode=difference,lutrgb=r=val*4:g=val*4:b=val*4',
          '-frames:v',
          String(FRAMES),
          '-pix_fmt',
          'yuv420p',
          '-crf',
          '16',
          path.join(dir, `${st.name}-diff.mp4`),
        ]);
      }
      (report.shots as Record<string, unknown>)[id] = { window, reference: reference.name, settings: results };
      const row = path.join(out, `${id}-row.png`);
      const mid = Math.floor(FRAMES / 2);
      const files = [...settings.map((s) => seqFiles[s.name][mid]), seqFiles[reference.name][mid]];
      await ffmpeg([
        ...files.flatMap((f) => ['-i', f]),
        '-filter_complex',
        `${files.map((_, i) => `[${i}:v]scale=-2:320[p${i}]`).join(';')};${files.map((_, i) => `[p${i}]`).join('')}hstack=inputs=${files.length}`,
        row,
      ]);
      sheetRows.push(row);
      fs.rmSync(path.join(dir, 'set.glb'), { force: true });
    }
  } finally {
    await session.close();
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
  if (sheetRows.length)
    await ffmpeg([...sheetRows.flatMap((f) => ['-i', f]), '-filter_complex', `${sheetRows.map((_, i) => `[${i}:v]`).join('')}vstack=inputs=${sheetRows.length}`, path.join(out, 'sheet.png')]);
  console.log(
    `\n${'shot'.padEnd(5)} ${'setting'.padEnd(18)} ${'frame s'.padStart(8)} ${'PSNR'.padStart(6)} ${'min'.padStart(6)} ${'t.err'.padStart(6)} ${'s.flick'.padStart(8)} ${'drift'.padStart(7)} ${'2nd diff'.padStart(9)}`,
  );
  for (const [id, s] of Object.entries(report.shots as Record<string, { settings: Record<string, Record<string, unknown>> }>))
    for (const [name, r] of Object.entries(s.settings))
      console.log(
        `${id.padEnd(5)} ${name.padEnd(18)} ${String(r.frameS).padStart(8)} ${String(r.psnrMean ?? 'ref').padStart(6)} ${String(r.psnrMin ?? '').padStart(6)} ${String(r.temporalError ?? '').padStart(6)} ${String(r.staticFlicker ?? (r as { staticFlickerReference?: number }).staticFlickerReference ?? '').padStart(8)} ${String(r.meanDrift ?? '').padStart(7)} ${String((r.flicker as { secondDifference: number }).secondDifference).padStart(9)}`,
      );
  console.log(`report: ${path.relative(process.cwd(), path.join(out, 'report.json'))}`);
  if (HISTORY) fs.appendFileSync(path.join(paths.root, 'docs', 'benchmarks', 'history.jsonl'), JSON.stringify(report) + '\n');
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
