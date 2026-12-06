/**
 * Cycles sampling and denoising benchmark (docs/BENCHMARKING.md): one frame of a reference scene rendered at several
 * sample counts, with and without the OpenImageDenoise pass, against a high-sample reference of the same frame.
 *
 *   npx tsx src/cli/cycles-sampling.ts [project] [shot ...] [--scale=0.25] [--samples=4,8,16,32,64] [--raw=16,64]
 *                                      [--reference=256] [--no-history]
 *
 * Per shot the scene contract is built once (the look's grade and post are dropped: the raw path-traced frame is
 * measured), then Blender renders the middle frame once per setting, with the review profile's other settings
 * (bounces, volumes, adaptive threshold off so the sample count is exact). Each setting reports render time, scene
 * build time, peak RSS (Blender's own ru_maxrss) and fidelity against the reference (PSNR on luma, RMSE, mean ratio:
 * src/engines/qc/noise.ts). Output: output/_bench/sampling/<run>/ (frames, report.json, sheet.png); unless
 * --no-history, one line with the reproducibility metadata (src/pipeline/bench-meta.ts) is appended to
 * docs/benchmarks/history.jsonl. One Blender process at a time; nothing on disk outside output/ changes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { paths, projectDir } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { loadRenderConfig } from '../core/config.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { QUALITY } from '../engines/render/index.js';
import { RuntimeSession, ensureRuntimeBuilt } from '../engines/render/host/index.js';
import { PY_DIR, buildSceneContract, chooseDevice, detectHardware, findBlender, profileFor, runBlender } from '../engines/cycles/index.js';
import { fidelity, type ImageLike } from '../engines/qc/index.js';
import { benchMeta } from '../pipeline/bench-meta.js';

const log = new Logger('cycles-sampling');
const argv = process.argv.slice(2);
const opt = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const nums = (s: string | undefined, d: number[]) => (s ? s.split(',').map(Number) : d);
const SCALE = Number(opt('scale') ?? 0.25);
const SAMPLES = nums(opt('samples'), [4, 8, 16, 32, 64]);
const RAW = nums(opt('raw'), [16, 64]);
const REFERENCE = Number(opt('reference') ?? 256);
const HISTORY = !argv.includes('--no-history');
const [project = 'testbed-cinematic-reference', ...only] = argv.filter((a) => !a.startsWith('--'));

function decode(file: string): Promise<ImageLike> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]);
    let dims = '';
    p.stdout.on('data', (d) => (dims += d));
    p.on('close', () => {
      const [width, height] = dims.trim().split(',').map(Number);
      const d = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
      const chunks: Buffer[] = [];
      d.stdout.on('data', (c: Buffer) => chunks.push(c));
      d.on('error', reject);
      d.on('close', () => resolve({ width, height, data: new Uint8Array(Buffer.concat(chunks)) }));
    });
  });
}

interface Setting {
  name: string;
  samples: number;
  denoise: boolean;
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
  const out = path.join(paths.output, '_bench', 'sampling', runId);
  fs.mkdirSync(out, { recursive: true });
  const settings: Setting[] = [
    ...SAMPLES.map((s) => ({ name: `${s}-denoised`, samples: s, denoise: true })),
    ...RAW.map((s) => ({ name: `${s}-raw`, samples: s, denoise: false })),
    { name: `${REFERENCE}-reference`, samples: REFERENCE, denoise: true },
  ];
  const meta = benchMeta(blender.version);
  const report: Record<string, unknown> = { kind: 'cycles-sampling', runId, project, scale: SCALE, device, baseProfile: profile.name, ...meta, shots: {} };
  await ensureRuntimeBuilt(log);
  const session = await RuntimeSession.open(QUALITY.preview, log);
  const sheetRows: string[] = [];
  try {
    for (const shot of shots) {
      const id = shot.id;
      const frame = Math.round((shot.duration * spec.format.fps) / 2);
      const dir = path.join(out, id);
      const built = await buildSceneContract({ session, spec, shot, timing: timeline.shots.find((s) => s.id === id)!, threeQuality: QUALITY.preview, profile, device, dir });
      const base = JSON.parse(fs.readFileSync(built.file, 'utf8'));
      delete base.post;
      if (base.look) delete base.look.grade;
      const results: Record<string, Record<string, unknown>> = {};
      const frames: Record<string, string> = {};
      // reference first, so a failure shows before the sweep
      for (const st of [settings[settings.length - 1], ...settings.slice(0, -1)]) {
        const c = structuredClone(base);
        c.profile.spec = { ...c.profile.spec, resolutionScale: SCALE, samples: st.samples, adaptiveThreshold: 0, denoise: st.denoise };
        const file = path.join(dir, `scene-${st.name}.json`);
        fs.writeFileSync(file, JSON.stringify(c));
        const fdir = path.join(dir, `frames-${st.name}`);
        const rep = path.join(dir, `report-${st.name}.json`);
        const t0 = Date.now();
        const run = await runBlender(blender.path, path.join(PY_DIR, 'render_contract.py'), [file, fdir, rep, String(frame)], {
          onLine: (l) => /^(Traceback|Error)/.test(l) && log.warn(l.slice(0, 200)),
        });
        if (run.code !== 0) throw new Error(`blender ${id} ${st.name} exit ${run.code}: ${run.lines.slice(-6).join(' | ')}`);
        const r = JSON.parse(fs.readFileSync(rep, 'utf8'));
        frames[st.name] = path.join(fdir, `f${String(frame).padStart(4, '0')}.png`);
        results[st.name] = {
          samples: st.samples,
          denoise: st.denoise,
          frameS: r.frameSeconds[0],
          buildS: r.buildSeconds,
          wallS: Math.round((Date.now() - t0) / 100) / 10,
          peakRssMb: r.peakRssMb,
          size: `${r.width}x${r.height}`,
        };
        log.info('setting', { shot: id, setting: st.name, ...results[st.name] });
      }
      const ref = await decode(frames[settings[settings.length - 1].name]);
      for (const st of settings.slice(0, -1)) Object.assign(results[st.name], fidelity(await decode(frames[st.name]), ref));
      (report.shots as Record<string, unknown>)[id] = { frame, settings: results };
      // sheet row: every setting, the reference last
      const row = path.join(out, `${id}-row.png`);
      const files = settings.map((s) => frames[s.name]);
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
  console.log(`\n${'shot'.padEnd(5)} ${'setting'.padEnd(15)} ${'frame s'.padStart(8)} ${'build s'.padStart(8)} ${'RSS MB'.padStart(7)} ${'PSNR'.padStart(6)} ${'RMSE'.padStart(6)} mean`);
  for (const [id, s] of Object.entries(report.shots as Record<string, { settings: Record<string, Record<string, number>> }>))
    for (const [name, r] of Object.entries(s.settings))
      console.log(
        `${id.padEnd(5)} ${name.padEnd(15)} ${String(r.frameS).padStart(8)} ${String(r.buildS).padStart(8)} ${String(r.peakRssMb).padStart(7)} ${String(r.psnr ?? 'ref').padStart(6)} ${String(r.rmse ?? '').padStart(6)} ${r.meanRatio ?? ''}`,
      );
  console.log(`report: ${path.relative(process.cwd(), path.join(out, 'report.json'))}`);
  if (HISTORY) {
    const { shots: s, ...head } = report;
    fs.appendFileSync(path.join(paths.root, 'docs', 'benchmarks', 'history.jsonl'), JSON.stringify({ ...head, shots: s }) + '\n');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
