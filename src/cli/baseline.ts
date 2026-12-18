/**
 * Visual and rendering baseline: one reference frame per shot, rendered by both backends, with the settings that
 * produced it, its cost and its memory.
 *
 *   npx tsx src/cli/baseline.ts [project=testbed-reference-suite] [quality=preview] [S01:1 S02:1 ...]
 *                               [--frames N] [--no-history]
 *
 * For each shot (default: every shot at 1 s):
 *   threejs  RuntimeSession load + the frame (full post: grade, bloom), then N − 1 more frames (default N = 3):
 *            the first frame includes shader compilation (cold), the others are the steady per-frame cost (warm);
 *            Chromium resident memory (all its processes; the JS heap figure Chromium reports is coarse), draw calls
 *   cycles   scene contract (src/engines/cycles) + render_contract.py on the frame and the next one: build time,
 *            the first frame (BVH and kernel set-up) and the second (steady state), Blender's peak resident memory
 * and records the camera, lights, fog, colour management, the quality/profile settings of each backend, the software
 * (Node, Chromium, Three.js, Blender, git commit) and the cache state the run started from: the runtime bundle and
 * the identity models either reused (warm) or built by this run (cold; their build time is reported, not hidden in
 * a shot). VRAM is recorded as not measurable (no GPU on the reference machine).
 *
 * Output: output/<project>/baseline/<run>/ with both frames, a side-by-side sheet per shot, contact.jpg (every
 * shot) and baseline.json; unless --no-history, one summary line per run is appended to
 * docs/benchmarks/history.jsonl (committed: the history is kept, earlier runs are never rewritten).
 * Nothing here changes a production; it reads the spec and renders stills only.
 * Uses Blender (one process at a time) and the Three.js runtime; ignores feature flags (Cycles always runs).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { REVISION as THREE_REVISION } from 'three';
import { parseProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { projectDir, paths } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { loadRenderConfig } from '../core/config.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { QUALITY } from '../engines/render/index.js';
import { qualityArg } from './command.js';
import { RuntimeSession, buildPayload, ensureRuntimeBuilt, runtimeBuildCurrent } from '../engines/render/host/index.js';
import { PY_DIR, buildSceneContract, chooseDevice, detectHardware, findBlender, identityAsset, identityAssetReady, profileFor, runBlender } from '../engines/cycles/index.js';
import { castCharacter, characters } from '../engines/character/index.js';
import { prepareIdentityModels, shotModels } from '../pipeline/identity-models.js';
import { wholeNumberOption } from './args.js';

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const FRAMES = Math.max(2, wholeNumberOption('--frames', flag('--frames'), 3));
const HISTORY = !argv.includes('--no-history');
const positional = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--frames');
const [project = 'testbed-reference-suite', q = 'preview', ...reqArgs] = positional;
const quality = qualityArg(q);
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
  // cache state at the start: cold (built by this run, timed) or warm (reused)
  const modelsWarm = spec.cast.filter((m) => characters[m.character]?.cinematic).every((m) => identityAssetReady(identityAsset(castCharacter(spec, m.id)!)));
  let t = Date.now();
  const { models, skipped } = await prepareIdentityModels(spec, log, { ...process.env, FAE_CINEMATIC_IDENTITIES: '1' });
  const modelsMs = Date.now() - t;
  const runtimeWarm = runtimeBuildCurrent();
  t = Date.now();
  await ensureRuntimeBuilt(log);
  const runtimeMs = Date.now() - t;
  const threeQ = QUALITY[quality];
  const git = (...a: string[]) => {
    try {
      return execFileSync('git', a, { encoding: 'utf8' }).trim();
    } catch {
      return null;
    }
  };
  const report: Record<string, unknown> = {
    project,
    quality,
    runId,
    machine: {
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model,
      memoryGb: Math.round(os.totalmem() / 2 ** 30),
      gpu: 'none (SwiftShader / Cycles CPU)',
      vram: 'not measurable (no GPU)',
      os: `${os.type()} ${os.release()}`,
    },
    software: { node: process.version, threejs: THREE_REVISION, blender: blender.version, commit: git('rev-parse', '--short', 'HEAD'), dirty: (git('status', '--porcelain') ?? '').length > 0 },
    caches: { runtime: runtimeWarm ? 'warm' : 'cold', runtimeBuildMs: runtimeMs, identityModels: modelsWarm ? 'warm' : 'cold', identityModelsMs: modelsMs },
    framesPerShot: { threejs: FRAMES, cycles: 2 },
    blender: blender.version,
    device,
    threejs: { quality: threeQ, colour: COLOUR.threejs },
    cycles: { profile, colour: COLOUR.cycles },
    models,
    modelsSkipped: skipped,
    shots: {},
  };
  const session = await RuntimeSession.open(threeQ, log);
  (report.software as Record<string, unknown>).chromium = session.browser.version();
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
      // shaders compiled: the steady per-frame cost (frames after the first)
      const steadyMs: number[] = [];
      for (let k = 1; k < FRAMES; k++) {
        t0 = Date.now();
        await session.renderPng(Math.min(frame + k, timing.renderFrames - 1));
        steadyMs.push(Date.now() - t0);
      }
      const nextFrameMs = median(steadyMs);
      const heap = await session.page.evaluate(() => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0);
      const chromiumMb = chromiumRssMb();
      const threeFile = path.join(out, `${tag}_threejs.png`);
      fs.writeFileSync(threeFile, png);
      // Cycles: the same shot through the scene contract
      const built = await buildSceneContract({ session, spec, shot, timing, threeQuality: threeQ, profile, device, dir });
      const cdir = path.join(dir, 'cycles');
      const rep = path.join(cdir, 'report.json');
      t0 = Date.now();
      const frames = [frame, Math.min(frame + 1, timing.renderFrames - 1)].filter((f, k, a) => a.indexOf(f) === k);
      const run = await runBlender(blender.path, path.join(PY_DIR, 'render_contract.py'), [built.file, cdir, rep, frames.join(',')], {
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
          steadyFrameMs: steadyMs,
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
          nextFrameSeconds: cyc.frameSeconds[1] ?? null,
          wallSeconds: wallS,
          peakRssMb: cyc.peakRssMb ?? null,
          warnings: cyc.warnings,
        },
      };
      (report.shots as Record<string, unknown>)[id] = entry;
      console.log(
        `${tag} threejs load ${(loadMs / 1000).toFixed(1)} s frame ${(frameMs / 1000).toFixed(1)} s (next ${(nextFrameMs / 1000).toFixed(1)} s) chromium ${chromiumMb} MB | cycles build ${cyc.buildSeconds} s frame ${cyc.frameSeconds[0]} s (next ${cyc.frameSeconds[1] ?? '?'} s) peak ${cyc.peakRssMb ?? '?'} MB`,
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
  if (HISTORY) {
    const shots = report.shots as Record<
      string,
      {
        threejs: { loadMs: number; frameMs: number; nextFrameMs: number; chromiumRssMb: number };
        cycles: { buildSeconds: number; frameSeconds: number; nextFrameSeconds: number | null; peakRssMb: number | null };
      }
    >;
    const line = {
      runId,
      project,
      quality,
      machine: report.machine,
      software: report.software,
      caches: report.caches,
      shots: Object.fromEntries(
        Object.entries(shots).map(([id, e]) => [
          id,
          {
            threejs: { loadMs: e.threejs.loadMs, frameMs: e.threejs.frameMs, nextFrameMs: e.threejs.nextFrameMs, rssMb: e.threejs.chromiumRssMb },
            cycles: { buildS: e.cycles.buildSeconds, frameS: e.cycles.frameSeconds, nextFrameS: e.cycles.nextFrameSeconds, peakRssMb: e.cycles.peakRssMb },
          },
        ]),
      ),
    };
    const hist = path.join(paths.root, 'docs', 'benchmarks', 'history.jsonl');
    fs.mkdirSync(path.dirname(hist), { recursive: true });
    fs.appendFileSync(hist, JSON.stringify(line) + '\n');
    console.log(`history: ${path.relative(process.cwd(), hist)} (appended)`);
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
