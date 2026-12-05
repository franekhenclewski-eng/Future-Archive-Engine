/**
 * Visual and rendering baseline: one reference frame per shot, rendered by both backends, with the settings that
 * produced it, its cost and its memory.
 *
 *   npx tsx src/cli/baseline.ts [project=testbed-reference-suite] [quality=preview] [S01:1 S02:1 ...]
 *
 * For each shot (default: every shot at 1 s):
 *   threejs  RuntimeSession load + one frame (full post: grade, bloom), load and frame time — the first frame
 *            includes shader compilation, so the next frame is timed too (steady state) — Chromium resident
 *            memory (all its processes; the JS heap figure Chromium reports is coarse), draw calls
 *   cycles   scene contract (src/engines/cycles) + render_contract.py on that one frame; build and frame time and
 *            Blender's peak resident memory, from its report
 * and records the camera, lights, fog, colour management and the quality/profile settings of each backend.
 *
 * Output: output/<project>/baseline/<run>/ with both frames, a side-by-side sheet per shot, contact.jpg (every
 * shot) and baseline.json. Nothing here changes a production; it reads the spec and renders stills only.
 * Uses Blender (one process at a time) and the Three.js runtime; ignores feature flags (Cycles always runs).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { projectDir, paths } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { loadRenderConfig } from '../core/config.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { QUALITY, type QualityName } from '../engines/render/index.js';
import { RuntimeSession, buildPayload, ensureRuntimeBuilt } from '../engines/render/host/index.js';
import { PY_DIR, buildSceneContract, chooseDevice, detectHardware, findBlender, profileFor, runBlender } from '../engines/cycles/index.js';
import { prepareIdentityModels, shotModels } from '../pipeline/identity-models.js';

const [project = 'testbed-reference-suite', q = 'preview', ...reqArgs] = process.argv.slice(2);
const quality = q as QualityName;
const log = new Logger('baseline');

/** Resident memory of every headless Chromium process (MB, summed; shared pages counted per process, so an upper
 *  bound). The baseline runs one browser, so this is that browser's tree. */
function chromiumRssMb(): number {
  let kb = 0;
  for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      const st = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      if (!/^Name:\s*chrome/m.test(st)) continue;
      kb += Number(/^VmRSS:\s*(\d+)/m.exec(st)?.[1] ?? 0);
    } catch {
      // process ended while scanning
    }
  }
  return Math.round(kb / 1024);
}

/** Colour management of each backend, as implemented (runtime post / render_contract.py configure). */
const COLOUR = {
  threejs: 'sRGB output, ACESFilmic tone mapping, exposure = lighting.exposure × post.exposure, shared grade + bloom',
  cycles: 'Filmic-family AgX view, look "AgX - Medium High Contrast", exposure = log2(exposure / 0.6), bloom via compositor glare',
};

async function main() {
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(project), 'project.json'), 'utf8')));
  const timeline = buildTimeline(spec);
  const reqs = reqArgs.length ? reqArgs : spec.shots.map((s) => `${s.id}:1`);
  const runId = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const out = path.join(paths.output, project, 'baseline', runId);
  fs.mkdirSync(out, { recursive: true });
  const cfg = loadRenderConfig();
  const blender = findBlender(cfg).install;
  if (!blender) throw new Error('Blender not found (set FAE_BLENDER)');
  const device = chooseDevice((process.env.FAE_CYCLES_DEVICE as 'auto' | 'cpu' | 'gpu' | undefined) ?? cfg.cycles.device, await detectHardware(blender.path));
  const profile = profileFor(cfg, quality);
  const { models, skipped } = await prepareIdentityModels(spec, log, { ...process.env, FAE_CINEMATIC_IDENTITIES: '1' });
  await ensureRuntimeBuilt(log);
  const threeQ = QUALITY[quality];
  const report: Record<string, unknown> = {
    project,
    quality,
    runId,
    machine: { cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, memoryGb: Math.round(os.totalmem() / 2 ** 30), gpu: 'none (SwiftShader / Cycles CPU)' },
    blender: blender.version,
    device,
    threejs: { quality: threeQ, colour: COLOUR.threejs },
    cycles: { profile, colour: COLOUR.cycles },
    models,
    modelsSkipped: skipped,
    shots: {},
  };
  const session = await RuntimeSession.open(threeQ, log);
  const sheets: string[] = [];
  try {
    for (const r of reqs) {
      const [id, t] = r.split(':');
      const shot = spec.shots.find((s) => s.id === id);
      if (!shot) throw new Error(`unknown shot ${id}`);
      const timing = timeline.shots.find((s) => s.id === id)!;
      const frame = Math.min(Math.round(Number(t ?? 1) * spec.format.fps), timing.renderFrames - 1);
      const tag = `${id}_f${String(frame).padStart(4, '0')}`;
      const dir = path.join(out, id);
      fs.mkdirSync(dir, { recursive: true });
      // Three.js: the shot as the pipeline renders it (shared identity models where the cast has one)
      let t0 = Date.now();
      const loaded = await session.load(buildPayload(spec, shot, threeQ, shotModels(spec, id, models)));
      const loadMs = Date.now() - t0;
      t0 = Date.now();
      const png = await session.renderPng(frame);
      const frameMs = Date.now() - t0;
      t0 = Date.now();
      await session.renderPng(Math.min(frame + 1, timing.renderFrames - 1)); // shaders compiled: the steady per-frame cost
      const nextFrameMs = Date.now() - t0;
      const heap = await session.page.evaluate(() => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0);
      const chromiumMb = chromiumRssMb();
      const threeFile = path.join(out, `${tag}_threejs.png`);
      fs.writeFileSync(threeFile, png);
      // Cycles: the same shot through the scene contract
      const built = await buildSceneContract({ session, spec, shot, timing, threeQuality: threeQ, profile, device, dir });
      const cdir = path.join(dir, 'cycles');
      const rep = path.join(cdir, 'report.json');
      t0 = Date.now();
      const run = await runBlender(blender.path, path.join(PY_DIR, 'render_contract.py'), [built.file, cdir, rep, String(frame)], {
        onLine: (l) => /^(Traceback|Error)/.test(l) && log.warn(l.slice(0, 200)),
      });
      if (run.code !== 0) throw new Error(`blender exit ${run.code}: ${run.lines.slice(-8).join(' | ')}`);
      const wallS = Math.round((Date.now() - t0) / 1000);
      const cyc = JSON.parse(fs.readFileSync(rep, 'utf8'));
      const cyclesFile = path.join(out, `${tag}_cycles.png`);
      fs.copyFileSync(path.join(cdir, `f${String(frame).padStart(4, '0')}.png`), cyclesFile);
      const s = built.contract.samples[frame];
      const lightTypes: Record<string, number> = {};
      for (const l of s.lights) lightTypes[l.type] = (lightTypes[l.type] ?? 0) + 1;
      const entry = {
        frame,
        description: shot.description,
        environment: { template: shot.environment.template, preset: shot.lighting.preset, space: built.contract.environment.space, exportNotes: built.contract.environment.exportNotes },
        camera: { lens: shot.camera.lens, position: s.camera.position, dof: shot.camera.dof },
        lights: { count: s.lights.length, castShadows: s.lights.filter((l) => l.castShadow).length, types: lightTypes },
        exposure: s.exposure,
        fogDensity: s.fogDensity,
        ambientProbe: s.ambientProbe ?? null,
        cast: shot.characters.map((c) => c.cast),
        threejs: {
          width: threeQ.width,
          height: threeQ.height,
          loadMs,
          frameMs,
          nextFrameMs,
          jsHeapMb: Math.round(heap / 2 ** 20),
          chromiumRssMb: chromiumMb,
          drawCalls: loaded.drawCalls,
          triangles: loaded.triangles,
        },
        cycles: {
          width: cyc.width,
          height: cyc.height,
          samples: cyc.samples,
          buildSeconds: cyc.buildSeconds,
          buildStages: cyc.buildStages,
          frameSeconds: cyc.frameSeconds[0],
          wallSeconds: wallS,
          peakRssMb: cyc.peakRssMb ?? null,
          warnings: cyc.warnings,
        },
      };
      (report.shots as Record<string, unknown>)[id] = entry;
      console.log(
        `${tag} threejs load ${(loadMs / 1000).toFixed(1)} s frame ${(frameMs / 1000).toFixed(1)} s (next ${(nextFrameMs / 1000).toFixed(1)} s) chromium ${chromiumMb} MB | cycles build ${cyc.buildSeconds} s frame ${cyc.frameSeconds[0]} s peak ${cyc.peakRssMb ?? '?'} MB`,
      );
      const sheet = path.join(out, `${tag}_sheet.png`);
      const { width, height } = threeQ;
      await ffmpeg(['-y', '-i', threeFile, '-i', cyclesFile, '-filter_complex', `[0]scale=${width}:${height}[a];[1]scale=${width}:${height}[b];[a][b]hstack=2`, sheet]);
      sheets.push(sheet);
    }
  } finally {
    await session.close();
    fs.writeFileSync(path.join(out, 'baseline.json'), JSON.stringify(report, null, 2) + '\n');
  }
  if (sheets.length) {
    // contact sheet: one row per shot (Three.js | Cycles), small enough for docs/
    const contact = path.join(out, 'contact.jpg');
    const rows = sheets.map((_, k) => `[${k}]scale=-2:480[r${k}]`).join(';');
    await ffmpeg(['-y', ...sheets.flatMap((f) => ['-i', f]), '-filter_complex', `${rows};${sheets.map((_, k) => `[r${k}]`).join('')}hstack=${sheets.length}`, '-q:v', '4', contact]);
    console.log(path.relative(process.cwd(), contact));
  }
  console.log(`baseline: ${path.relative(process.cwd(), path.join(out, 'baseline.json'))}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
