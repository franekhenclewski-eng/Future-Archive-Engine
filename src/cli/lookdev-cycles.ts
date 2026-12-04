/**
 * Dev helper: Cycles look-dev stills next to the Three.js stills of the same frames.
 *
 *   npx tsx src/cli/lookdev-cycles.ts <project> <quality> S03:0 S03:1.5 ...
 *
 * Builds the scene contract of each listed shot (as a run would), renders only the requested frames in Blender with
 * the profile for <quality>, renders the same frames in Three.js, and writes both into
 * output/<project>/lookdev-cycles/ as <shot>_f<frame>_cycles.png and <shot>_f<frame>_threejs.png, plus a
 * side-by-side <shot>_f<frame>_pair.png. Ignores the feature flag (it is a development tool) but not the blockers.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { projectDir, paths } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { loadRenderConfig } from '../core/config.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { QUALITY, type QualityName } from '../engines/render/index.js';
import { RuntimeSession, ensureRuntimeBuilt, renderStills } from '../engines/render/host/index.js';
import { PY_DIR, buildSceneContract, chooseDevice, cyclesBlockers, detectHardware, findBlender, profileFor, runBlender } from '../engines/cycles/index.js';

const [project, q = 'draft', ...reqs] = process.argv.slice(2);
const quality = q as QualityName;
const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(project), 'project.json'), 'utf8')));
const timeline = buildTimeline(spec);
const out = path.join(paths.output, project, 'lookdev-cycles');
const log = new Logger('lookdev-cycles');

async function main() {
  const cfg = loadRenderConfig();
  const blender = findBlender(cfg).install;
  if (!blender) throw new Error('Blender not found (set FAE_BLENDER)');
  const device = chooseDevice((process.env.FAE_CYCLES_DEVICE as 'auto' | 'cpu' | 'gpu' | undefined) ?? cfg.cycles.device, await detectHardware(blender.path));
  const profile = profileFor(cfg, quality);
  const byShot = new Map<string, number[]>();
  for (const r of reqs) {
    const [id, t] = r.split(':');
    const frame = Math.round(Number(t ?? 1) * spec.format.fps);
    byShot.set(id, [...(byShot.get(id) ?? []), frame]);
  }
  await ensureRuntimeBuilt(log);
  const session = await RuntimeSession.open(QUALITY[quality], log);
  try {
    for (const [id, frames] of byShot) {
      const shot = spec.shots.find((s) => s.id === id);
      if (!shot) throw new Error(`unknown shot ${id}`);
      const blockers = cyclesBlockers(spec, shot);
      if (blockers.length) throw new Error(`${id} cannot use Cycles: ${blockers.join('; ')}`);
      const timing = timeline.shots.find((t) => t.id === id)!;
      const dir = path.join(out, id);
      const built = await buildSceneContract({ session, spec, shot, timing, threeQuality: QUALITY[quality], profile, device, dir });
      const framesDir = path.join(dir, 'frames');
      fs.mkdirSync(framesDir, { recursive: true });
      const t0 = Date.now();
      const run = await runBlender(blender.path, path.join(PY_DIR, 'render_contract.py'), [built.file, framesDir, path.join(dir, 'report.json'), frames.join(',')], {
        onLine: (l) => /^(FAE_|Traceback|Error)/.test(l) && log.info(l.slice(0, 200)),
      });
      if (run.code !== 0) throw new Error(`blender exit ${run.code}: ${run.lines.slice(-8).join(' | ')}`);
      log.info('cycles frames', { shot: id, seconds: Math.round((Date.now() - t0) / 1000) });
      const stills = await renderStills(
        spec,
        frames.map((f) => ({ shotId: id, time: f / spec.format.fps })),
        QUALITY[quality],
        dir,
        log,
      );
      for (const [i, f] of frames.entries()) {
        const tag = `${id}_f${String(f).padStart(4, '0')}`;
        const cy = path.join(out, `${tag}_cycles.png`);
        const th = path.join(out, `${tag}_threejs.png`);
        fs.copyFileSync(path.join(framesDir, `f${String(f).padStart(4, '0')}.png`), cy);
        fs.copyFileSync(stills[i], th);
        const { width, height } = QUALITY[quality];
        await ffmpeg(['-y', '-i', cy, '-i', th, '-filter_complex', `[0]scale=${width}:${height}[a];[1]scale=${width}:${height}[b];[a][b]hstack=2`, path.join(out, `${tag}_pair.png`)]);
        console.log(path.relative(process.cwd(), path.join(out, `${tag}_pair.png`)));
      }
    }
  } finally {
    await session.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
