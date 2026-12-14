/**
 * Render one shot with the Cycles backend:
 *
 *   spec + shot ──(Three.js runtime: load, sample every frame, export set)──▶ scene.json + set.glb
 *   scene.json ──(blender -b render_contract.py)──▶ frames/f0000.png …   (+ report.json: device, timings, identity)
 *   frames ──(ffmpeg, scaled to the run's size)──▶ the same intermediate MP4 the Three.js backend writes
 *
 * Downstream (audio, captions, compose, QC) cannot tell which backend drew a shot, except through the run record.
 * Framing samples for QC come from the Three.js runtime: camera and character positions are the same by
 * construction (one scene contract), so the geometry check is backend-independent.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec, ShotSpec } from '../../core/schema.js';
import type { TimelineShot } from '../../core/timeline.js';
import type { Logger } from '../../core/logger.js';
import { loadRenderConfig } from '../../core/config.js';
import { outputTail } from '../../core/paths.js';
import { ffmpeg } from '../../lib/media/ffmpeg.js';
import { INTERMEDIATE_ARGS } from '../../lib/media/encoding.js';
import type { RenderShotResult, RuntimeSession } from '../render/host/index.js';
import type { QualityProfile } from '../render/index.js';
import { buildSceneContract } from './contract.js';
import { PY_DIR, runBlender, type BlenderInstall } from './blender.js';
import { profileFor, renderSize, type RunQuality } from './profiles.js';
import { frameKey, prepareFrames, recordFrame } from './resume.js';
import { cyclesAdapterFacts } from './fingerprint.js';
import { encodeGraded } from './grade-stage.js';

export { CYCLES_ENTRY, cyclesSourceFiles, cyclesSourceHash } from './fingerprint.js';

export interface CyclesReport {
  device: string;
  blender: string;
  samples: number;
  width: number;
  height: number;
  buildSeconds: number;
  frameSeconds: number[];
  identities: Record<string, string>;
  /** worst fingertip-to-target distance while a hand was fully on its target (press, reach, type), mm */
  contactMaxMm: number | null;
  /** rest-pose proportions per cast member (shoulder height above the floor, arm + hand reach), metres */
  body?: Record<string, { height: number; shoulderZ: number; reach: number; shoulderHalfWidth?: number }>;
  buildStages?: Record<string, number>;
  warnings: string[];
}

export interface CyclesShotResult extends RenderShotResult {
  backend: 'cycles';
  profile: string;
  report: CyclesReport;
  /** frames kept from an interrupted earlier attempt with the same inputs (resume.ts) */
  resumedFrames: number;
}

export async function renderShotCycles(opts: {
  session: RuntimeSession;
  spec: ProductionSpec;
  shot: ShotSpec;
  timing: TimelineShot;
  /** The run's Three.js quality (delivery size of this run; the Cycles frames are scaled to it). */
  quality: QualityProfile;
  runQuality: RunQuality;
  blender: BlenderInstall;
  device: string;
  outFile: string;
  workDir: string;
  log: Logger;
  onFrame?: (frame: number, total: number) => void;
}): Promise<CyclesShotResult> {
  const { session, spec, shot, timing, quality, log } = opts;
  const t0 = Date.now();
  const profile = profileFor(loadRenderConfig(), opts.runQuality);
  const built = await buildSceneContract({ session, spec, shot, timing, threeQuality: quality, profile, device: opts.device, dir: opts.workDir });
  const size = renderSize(spec.format.width, spec.format.height, profile.spec);
  log.info('scene contract written', { shot: shot.id, profile: profile.name, device: opts.device, render: `${size.width}x${size.height}`, setBytes: fs.statSync(built.setFile).size });

  // frames of an interrupted attempt with exactly these inputs are kept (resume.ts); anything else starts clean
  const framesDir = path.join(opts.workDir, 'frames');
  const total = timing.renderFrames;
  const key = frameKey([built.file, built.setFile], cyclesAdapterFacts(opts.blender.version));
  const prep = prepareFrames(framesDir, key, total, size.width, size.height);
  const reportFile = path.join(opts.workDir, 'report.json');
  const reportKeyFile = reportFile + '.key';
  const reportReusable = fs.existsSync(reportFile) && fs.existsSync(reportKeyFile) && fs.readFileSync(reportKeyFile, 'utf8') === key;
  let todo = prep.missing;
  if (!todo.length && !reportReusable) {
    // every frame is there but not the report of that render: render the last frame again for it
    todo = [total - 1];
    fs.rmSync(path.join(framesDir, `f${String(total - 1).padStart(4, '0')}.png`), { force: true });
  }
  if (prep.reused.length) log.info('cycles resume', { shot: shot.id, reused: prep.reused.length, toRender: todo.length, discarded: prep.discarded.length });
  const tr = Date.now();
  if (todo.length) {
    fs.rmSync(reportFile, { force: true });
    fs.rmSync(reportKeyFile, { force: true });
    const frameArg = prep.reused.length ? [todo.join(',')] : [];
    const run = await runBlender(opts.blender.path, path.join(PY_DIR, 'render_contract.py'), [built.file, framesDir, reportFile, ...frameArg], {
      onLine: (line) => {
        const m = /^FAE_FRAME (\d+)/.exec(line);
        if (m) {
          if (!recordFrame(framesDir, Number(m[1]))) log.warn('cycles frame not recorded', { shot: shot.id, frame: Number(m[1]) });
          opts.onFrame?.(Number(m[1]), total);
        } else if (/^(FAE_WARN|Traceback|Error)/.test(line)) log.warn('blender', { shot: shot.id, line: line.slice(0, 300) });
      },
    });
    if (run.code !== 0 || !fs.existsSync(reportFile)) throw new Error(`blender failed for ${shot.id} (exit ${run.code}): ${outputTail(run.lines.slice(-12).join(' | '), 1500, ' | ')}`);
    fs.writeFileSync(reportKeyFile, key);
  }
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8')) as CyclesReport;
  for (const w of report.warnings) log.warn('cycles adapter', { shot: shot.id, warning: w });
  const pngs = fs.readdirSync(framesDir).filter((f) => f.endsWith('.png'));
  if (pngs.length !== total) throw new Error(`blender wrote ${pngs.length} frames for ${shot.id}, expected ${total}`);
  const unrecorded = prepareFrames(framesDir, key, total, size.width, size.height).missing;
  if (unrecorded.length) throw new Error(`cycles frames ${unrecorded.join(', ')} of ${shot.id} are not complete PNGs`);

  fs.mkdirSync(path.dirname(opts.outFile), { recursive: true });
  const tmp = opts.outFile + '.partial.mp4';
  const lookGrade = built.contract.look?.grade;
  if (lookGrade) {
    // a spec look: the shared post stage grades the display-referred frames like the Three.js shader does
    const g = await encodeGraded({ framesDir, width: size.width, height: size.height, fps: spec.format.fps, grade: lookGrade, outFile: tmp, scale: quality });
    log.info('cycles look grade', { shot: shot.id, frames: g.frames, msPerFrame: Math.round(g.gradeMs / Math.max(1, g.frames)) });
  } else
    await ffmpeg([
      '-framerate',
      String(spec.format.fps),
      '-i',
      path.join(framesDir, 'f%04d.png'),
      '-vf',
      `scale=${quality.width}:${quality.height}:flags=lanczos`,
      ...INTERMEDIATE_ARGS,
      '-r',
      String(spec.format.fps),
      '-an',
      tmp,
    ]);
  fs.renameSync(tmp, opts.outFile);

  // framing samples from the same scene contract (the runtime still holds the shot buildSceneContract loaded)
  const framing = [];
  if (shot.characters.length)
    for (const q of [0.25, 0.5, 0.75]) {
      const frame = Math.min(timing.frames - 1, Math.round(timing.frames * q));
      framing.push({ frame, views: await session.inspect(frame) });
    }
  const seconds = (Date.now() - t0) / 1000;
  return {
    backend: 'cycles',
    profile: profile.name,
    report,
    file: opts.outFile,
    frames: total,
    seconds,
    msPerFrame: (Date.now() - tr) / Math.max(1, todo.length),
    resumedFrames: prep.reused.length,
    diagnostics: { ok: true, controls: [], unknownTracks: [], drawCalls: 0, triangles: 0, lights: built.contract.samples[0]?.lights.length ?? 0, errors: [] },
    framing,
  };
}
