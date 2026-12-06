/**
 * Scene-build cache benchmark and pixel check (docs/PERFORMANCE.md, "Scene-build cache").
 *
 *   npx tsx src/cli/build-cache-bench.ts [project=testbed-cinematic-reference] [shot ...] [--scale=0.25] [--no-history]
 *
 * Per shot one scene contract is built, then Blender renders the same frame four times:
 *   fresh-a, fresh-b  FAE_BUILD_CACHE=0: the build as before Part 4, twice (the noise floor of two identical runs)
 *   cold              an empty cache directory: builds and writes the cache
 *   warm              the same directory again: appends the cached characters
 * and reports build time per stage, frame time, peak RSS, the cache status per character, and the pixel difference
 * (PSNR on luma, src/engines/qc/noise.ts) of every run against fresh-a. Output: output/_bench/build-cache/<run>/.
 * One Blender process at a time; nothing outside output/ changes (unless the history line is written).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { paths, projectDir } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { loadRenderConfig } from '../core/config.js';
import { readRgb } from '../lib/media/image.js';
import { QUALITY } from '../engines/render/index.js';
import { RuntimeSession, ensureRuntimeBuilt } from '../engines/render/host/index.js';
import { PY_DIR, buildSceneContract, chooseDevice, detectHardware, findBlender, profileFor, runBlender } from '../engines/cycles/index.js';
import { fidelity } from '../engines/qc/index.js';
import { benchMeta } from '../pipeline/bench-meta.js';

const argv = process.argv.slice(2);
const opt = (k: string) => argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const SCALE = Number(opt('scale') ?? 0.25);
const HISTORY = !argv.includes('--no-history');
const [project = 'testbed-cinematic-reference', ...only] = argv.filter((a) => !a.startsWith('--'));
const log = new Logger('build-cache');

const RUNS = [
  { name: 'fresh-a', cache: 'off' },
  { name: 'fresh-b', cache: 'off' },
  { name: 'cold', cache: 'dir' },
  { name: 'warm', cache: 'dir' },
] as const;

async function main() {
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(project), 'project.json'), 'utf8')));
  const timeline = buildTimeline(spec);
  const shots = spec.shots.filter((s) => (only.length ? only.includes(s.id) : s.characters.length > 0));
  const cfg = loadRenderConfig();
  const blender = findBlender(cfg).install;
  if (!blender) throw new Error('Blender not found (set FAE_BLENDER)');
  const device = chooseDevice('cpu', await detectHardware(blender.path));
  const profile = profileFor(cfg, 'preview');
  const runId = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const out = path.join(paths.output, '_bench', 'build-cache', runId);
  fs.mkdirSync(out, { recursive: true });
  const report: Record<string, unknown> = { kind: 'build-cache', runId, project, scale: SCALE, device, profile: profile.name, ...benchMeta(blender.version), shots: {} };
  await ensureRuntimeBuilt(log);
  const session = await RuntimeSession.open(QUALITY.preview, log);
  try {
    for (const shot of shots) {
      const id = shot.id;
      const frame = Math.round((shot.duration * spec.format.fps) / 2);
      const dir = path.join(out, id);
      const built = await buildSceneContract({ session, spec, shot, timing: timeline.shots.find((s) => s.id === id)!, threeQuality: QUALITY.preview, profile, device, dir });
      const c = JSON.parse(fs.readFileSync(built.file, 'utf8'));
      c.profile.spec = { ...c.profile.spec, resolutionScale: SCALE };
      fs.writeFileSync(built.file, JSON.stringify(c));
      const cacheDir = path.join(dir, 'build-cache');
      const runs: Record<string, Record<string, unknown>> = {};
      const frames: Record<string, string> = {};
      for (const r of RUNS) {
        const fdir = path.join(dir, `frames-${r.name}`);
        const rep = path.join(dir, `report-${r.name}.json`);
        const t0 = Date.now();
        const run = await runBlender(blender.path, path.join(PY_DIR, 'render_contract.py'), [built.file, fdir, rep, String(frame)], {
          env: { FAE_BUILD_CACHE: r.cache === 'off' ? '0' : cacheDir },
          onLine: (l) => /^(Traceback|Error)/.test(l) && log.warn(l.slice(0, 200)),
        });
        if (run.code !== 0) throw new Error(`blender ${id} ${r.name} exit ${run.code}: ${run.lines.slice(-6).join(' | ')}`);
        const j = JSON.parse(fs.readFileSync(rep, 'utf8'));
        frames[r.name] = path.join(fdir, `f${String(frame).padStart(4, '0')}.png`);
        const characters = Object.entries(j.buildStages as Record<string, number>).filter(([k]) => k.startsWith('character:'));
        runs[r.name] = {
          buildS: j.buildSeconds,
          charactersS: Math.round(characters.reduce((a, [, v]) => a + v, 0) * 10) / 10,
          stages: j.buildStages,
          frameS: j.frameSeconds[0],
          wallS: Math.round((Date.now() - t0) / 100) / 10,
          peakRssMb: j.peakRssMb,
          buildCache: Object.fromEntries(Object.entries(j.buildCache ?? {}).map(([k, v]) => [k, (v as { status: string }).status])),
        };
        log.info('run', { shot: id, run: r.name, ...runs[r.name] });
      }
      const ref = await readRgb(frames['fresh-a']);
      for (const r of RUNS.slice(1)) runs[r.name].vsFreshA = fidelity(await readRgb(frames[r.name]), ref);
      runs.warm.vsCold = fidelity(await readRgb(frames.warm), await readRgb(frames.cold));
      const statuses = Object.values(runs.warm.buildCache as Record<string, string>);
      (report.shots as Record<string, unknown>)[id] = { frame, characters: shot.characters.length, hitRateWarm: statuses.filter((s) => s === 'hit').length / Math.max(1, statuses.length), runs };
      fs.rmSync(path.join(dir, 'set.glb'), { force: true });
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  } finally {
    await session.close();
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
  console.log(`\n${'shot'.padEnd(5)} ${'run'.padEnd(8)} ${'build s'.padStart(8)} ${'chars s'.padStart(8)} ${'frame s'.padStart(8)} ${'RSS MB'.padStart(7)} ${'PSNR vs fresh-a'.padStart(16)} cache`);
  for (const [id, s] of Object.entries(report.shots as Record<string, { runs: Record<string, Record<string, unknown>> }>))
    for (const [name, r] of Object.entries(s.runs))
      console.log(
        `${id.padEnd(5)} ${name.padEnd(8)} ${String(r.buildS).padStart(8)} ${String(r.charactersS).padStart(8)} ${String(r.frameS).padStart(8)} ${String(r.peakRssMb).padStart(7)} ${String((r.vsFreshA as { psnr?: number } | undefined)?.psnr ?? '-').padStart(16)} ${JSON.stringify(r.buildCache)}`,
      );
  console.log(`report: ${path.relative(process.cwd(), path.join(out, 'report.json'))}`);
  if (HISTORY) fs.appendFileSync(path.join(paths.root, 'docs', 'benchmarks', 'history.jsonl'), JSON.stringify(report) + '\n');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
