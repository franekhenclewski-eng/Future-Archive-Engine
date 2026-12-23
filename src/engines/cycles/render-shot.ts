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
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec, ShotSpec } from '../../core/schema.js';
import type { TimelineShot } from '../../core/timeline.js';
import type { Logger } from '../../core/logger.js';
import { shotSeed } from '../../core/math.js';
import { loadRenderConfig } from '../../core/config.js';
import { outDir, outputTail } from '../../core/paths.js';
import { encodeShotFromFrames, partialFile } from '../../lib/media/encode-frames.js';
import {
  closeFrames,
  describeKeyDiff,
  describeSequence,
  discardedFrames,
  FRAME_ATTEMPTS,
  FrameFailedError,
  frameKey,
  frameName,
  frameRangeRefusal,
  FrameRangeError,
  forgetFrames,
  glbContentHash,
  inspectFrames,
  prepareFrames,
  readManifest,
  recordFailedFrame,
  recordFrameFile,
  samePicture,
  validateSequence,
  type ForgottenFrame,
  type FrameSetSpec,
} from '../../lib/media/frames.js';
import type { RenderShotResult, RuntimeSession } from '../render/host/index.js';
import type { QualityProfile } from '../render/index.js';
import { buildSceneContract } from './contract.js';
import {
  CONTACT_VALUES,
  contactSchedule,
  contactValueText,
  floorSampler,
  footContactIssues,
  footPointsOf,
  measureContact,
  planShot,
  sampleAt,
  summarizeContact,
  type ContactReport,
  type FootContactSample,
  type FootContactSummary,
  type ShotPlans,
} from '../character/index.js';
import { PY_DIR, runBlender, type BlenderInstall } from './blender.js';
import { profileFor, renderSize, type RunQuality } from './profiles.js';
import { cyclesAdapterFacts } from './fingerprint.js';
import { encodeGraded, NO_GRADE, postControls } from './grade-stage.js';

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
  /**
   * Scene contract 2.0.0: every frame's feet as Blender drew them (evaluated meshes and bones, world y-up), by cast id,
   * seated frames included; the planned points and the floor are applied here (cyclesFootContact).
   */
  footContact?: Record<string, FootContactSample[]>;
  warnings: string[];
}

export interface CyclesShotResult extends RenderShotResult {
  backend: 'cycles';
  profile: string;
  report: CyclesReport;
  /** frames kept from an earlier attempt with the same inputs, not rendered by this one (frames.ts) */
  resumedFrames: number;
  /** the kept frames the intermediate was encoded from (ShotState.frameSet) */
  frameSet: { key: string; manifestSha256: string | null; count: number; reused: number; rendered: number; discarded: number };
  /** a selected-frame re-render: frames whose new PNG differs from the record they replaced (determinism canary) */
  nondeterministic: number[];
  /** the drawn feet measured against the plan (contact-metrics.ts); the full report is `footContact.report` */
  footContact?: FootContactSummary;
}

/**
 * Measure the feet Blender drew (report.footContact) against the shot's locomotion plans: the planned heel, ball and
 * tip of each frame (footPointsOf the plan's foot pose, identity drawer), the contact windows and the set's floor.
 * `frames`: the frames of the shot, every one of which has to be sampled. `seed` of the shot: the open ground of a set
 * is drawn from it (floors.ts).
 */
export function cyclesFootContact(raw: Record<string, FootContactSample[]>, plans: ShotPlans, envId: string, fps: number, frames: number, seed?: number): ContactReport {
  const samples: FootContactSample[] = [];
  for (const [cast, list] of Object.entries(raw)) {
    const plan = plans.plans[cast];
    if (!plan) continue;
    const foot = plan.drawers.identity.foot;
    for (const s of list) {
      const ps = sampleAt(plan, s.t, 'identity');
      const feet = { ...s.feet };
      for (const side of ['L', 'R'] as const) {
        const pts = footPointsOf(ps.feet[side], foot);
        feet[side] = { ...s.feet[side], plan: { ...s.feet[side].plan, heel: pts.heel, ball: pts.ball, tip: pts.tip } };
      }
      samples.push({ ...s, feet });
    }
  }
  const schedules = Object.fromEntries(Object.entries(plans.plans).map(([c, p]) => [c, contactSchedule(p)]));
  const floor = floorSampler(envId, seed);
  return measureContact({ samples, schedules, floor: (x, z) => floor(x, z).y, fps, frames });
}

/**
 * cyclesFootContact, with the full report written next to the frames (`<workDir>/foot-contact.json`) and the summary a
 * shot record carries, which names that file relative to the production's output folder (as the Three.js host does).
 */
export function measureCyclesFeet(m: { raw: Record<string, FootContactSample[]>; plans: ShotPlans; envId: string; seed?: number; fps: number; frames: number; workDir: string; outputDir: string }): {
  report: ContactReport;
  summary: FootContactSummary;
} {
  const report = cyclesFootContact(m.raw, m.plans, m.envId, m.fps, m.frames, m.seed);
  const file = path.join(m.workDir, 'foot-contact.json');
  fs.mkdirSync(m.workDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report) + '\n');
  const rel = path.relative(m.outputDir, file).split(path.sep).join('/');
  return { report, summary: summarizeContact(report, { backend: 'cycles', locomotion: m.plans.version, report: rel }) };
}

/**
 * Measure the feet of a finished shot again from what its render kept, without Blender or a browser: the report beside
 * the frames holds every frame's feet as Blender drew them, so another version of the metrics judges the same samples
 * (and writes `foot-contact.json` again). `key` is the key of the frame set the shot was encoded from
 * (ShotState.frameSet.key), and the report is only read under that key: a render of other inputs that started since has
 * replaced it or taken it away. What makes a measurement impossible is returned as the reason.
 */
export function measureKeptCyclesFeet(m: {
  spec: ProductionSpec;
  shot: ShotSpec;
  frames: number;
  key?: string;
  workDir: string;
  outputDir: string;
}): { summary: FootContactSummary } | { missing: string } {
  const { reportFile, reportKeyFile } = reportFiles(m.workDir);
  if (!m.key) return { missing: 'its record does not name the frames it was encoded from' };
  if (!fs.existsSync(reportFile) || !fs.existsSync(reportKeyFile)) return { missing: 'the report of its render is gone' };
  if (fs.readFileSync(reportKeyFile, 'utf8') !== m.key) return { missing: 'the report beside its frames is of another render' };
  let raw: CyclesReport['footContact'];
  try {
    raw = (JSON.parse(fs.readFileSync(reportFile, 'utf8')) as CyclesReport).footContact;
  } catch (e) {
    return { missing: `the report of its render cannot be read (${(e as Error).message.slice(0, 200)})` };
  }
  if (!raw) return { missing: 'the report of its render has no foot samples' };
  const shotIndex = m.spec.shots.findIndex((s) => s.id === m.shot.id);
  const plans = planShot(m.spec, shotIndex);
  if (plans.mode !== 'plan') return { missing: 'a production pinned to legacy locomotion has no plan to measure the feet against' };
  return {
    summary: measureCyclesFeet({
      raw,
      plans,
      envId: m.shot.environment.template,
      seed: shotSeed(m.spec.seed, shotIndex),
      fps: m.spec.format.fps,
      frames: m.frames,
      workDir: m.workDir,
      outputDir: m.outputDir,
    }).summary,
  };
}

/** The report of a shot's last Blender run and the frame key it belongs to. */
const reportFiles = (workDir: string) => ({ reportFile: path.join(workDir, 'report.json'), reportKeyFile: path.join(workDir, 'report.json.key') });

/** The adapter's warning about feet outside the limits begins with this (the backend check renews it with the record). */
export const FOOT_WARNING = 'foot contact outside the P0 limits: ';

/** That warning for a measurement: what does not pass, as the film check says it (undefined: it passes). */
export function footContactWarning(s: FootContactSummary): string | undefined {
  const issues = footContactIssues(s);
  return issues.length ? `${FOOT_WARNING}${issues.join(', ')}` : undefined;
}

const sha16 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);

/** What a line of render_contract.py's output reports. */
export type BlenderLine = { kind: 'frame'; frame: number; ms?: number } | { kind: 'built' } | { kind: 'warn' } | null;

/**
 * Read one line of render_contract.py's output: a finished frame (`FAE_FRAME 12 3.41s`), the end of the scene build
 * (`FAE_BUILD 8.2s device=CPU 540x960`), a warning or error, or nothing of interest. The builder's own
 * `FAE_BUILD_CACHE …` lines are printed during the build, so they do not end it.
 */
export function blenderLine(line: string): BlenderLine {
  const m = /^FAE_FRAME (\d+)(?: ([\d.]+)s)?/.exec(line);
  if (m) return { kind: 'frame', frame: Number(m[1]), ...(m[2] ? { ms: Math.round(Number(m[2]) * 1000) } : {}) };
  if (/^FAE_BUILD [\d.]+s\b/.test(line)) return { kind: 'built' };
  if (/^(FAE_WARN|Traceback|Error)/.test(line)) return { kind: 'warn' };
  return null;
}

/**
 * Render one shot in Blender. Its frames are kept (frames/ under `workDir`, frames.ts): frames of an earlier attempt with
 * the same key are reused and Blender renders only the missing ones; a changed input discards them all and the log says
 * which recorded input changed. The intermediate is encoded from the validated frames (encode-frames.ts, or the graded
 * encode of a spec look), checked by `verify` before it replaces `outFile`.
 *
 * `signal` is checked before the scene is built, before Blender starts and after it ends, and it stops a Blender that is
 * drawing (runBlender: SIGTERM, then SIGKILL): the render then throws the abort reason, the frames Blender finished are
 * recorded and flushed (a later render with the same inputs draws only the rest), and the frame it was drawing is not
 * recorded as failed (an abort is not a fault of that frame).
 *
 * The result's `diagnostics` are the runtime's, from loading the shot the scene contract is resolved from (the scene
 * whose set, camera and lights Blender draws): meshes, triangles, lights, unknown tracks and runtime errors, as the
 * Three.js backend reports them for its own shots.
 */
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
  /** the run: recorded per frame and naming the partial encode (letters, digits, `-`); default a time-based id */
  runId?: string;
  signal?: AbortSignal;
  /** a selected-frame re-render of frames first…last (from 0) of the shot's current, complete frame set */
  frameRange?: { first: number; last: number };
  /** the selected frames that drew differently, before the encode: an attempt that ends there has recorded them */
  onNondeterministic?: (frames: number[]) => void;
  /** checks the encoded partial file before it replaces `outFile`; throws to refuse it */
  verify?: (partial: string) => Promise<void> | void;
}): Promise<CyclesShotResult> {
  const { session, spec, shot, timing, quality, log } = opts;
  const runId = opts.runId ?? new Date().toISOString().replace(/[:.]/g, '-');
  opts.signal?.throwIfAborted();
  const t0 = Date.now();
  const profile = profileFor(loadRenderConfig(), opts.runQuality);
  const built = await buildSceneContract({ session, spec, shot, timing, threeQuality: quality, profile, device: opts.device, dir: opts.workDir });
  const size = renderSize(spec.format.width, spec.format.height, profile.spec);
  log.info('scene contract written', { shot: shot.id, profile: profile.name, device: opts.device, render: `${size.width}x${size.height}`, setBytes: fs.statSync(built.setFile).size });

  // frames of an earlier attempt with exactly these inputs are kept (frames.ts); anything else starts clean
  const framesDir = path.join(opts.workDir, 'frames');
  const total = timing.renderFrames;
  const adapter = cyclesAdapterFacts(opts.blender.version);
  const key = frameKey([built.file, built.setFile], adapter);
  const set: FrameSetSpec = {
    key,
    // readable inputs of the key, for the log when it changes (the key itself is unchanged: scene.json + set.glb + adapter)
    facts: {
      ...adapter,
      scene: sha16(fs.readFileSync(built.file)),
      set: glbContentHash(fs.readFileSync(built.setFile)).slice(0, 16),
      profile: profile.name,
      device: opts.device,
      renderSize: `${size.width}x${size.height}`,
      renderFrames: String(total),
    },
    backend: 'cycles',
    shot: shot.id,
    quality: opts.runQuality,
    width: size.width,
    height: size.height,
    fps: spec.format.fps,
    total,
    // render_contract.py writes 8-bit RGB PNGs
    channels: 'rgb',
    runId,
  };
  let todo: number[];
  let previous: Map<number, ForgottenFrame> | undefined;
  // frame files prepareFrames deleted: unrecorded (an orphaned writer's), damaged, or of other inputs
  let discarded: number;
  if (opts.frameRange) {
    const refusal = frameRangeRefusal(inspectFrames(framesDir, set), shot.id, opts.frameRange);
    if (refusal) throw new FrameRangeError(refusal);
    discarded = discardedFrames(prepareFrames(framesDir, set).discarded);
    todo = Array.from({ length: opts.frameRange.last - opts.frameRange.first + 1 }, (_, i) => opts.frameRange!.first + i);
    previous = forgetFrames(framesDir, todo, key);
    log.info('cycles: re-rendering selected frames', { shot: shot.id, frames: `${opts.frameRange.first}-${opts.frameRange.last}` });
  } else {
    const prep = prepareFrames(framesDir, set);
    if (prep.stale && prep.keyDiff) log.warn('cycles frames discarded: the render inputs changed', { shot: shot.id, discarded: prep.discarded.length, changes: describeKeyDiff(prep.keyDiff) });
    if (prep.failed.length) log.info('cycles frames that failed before', { shot: shot.id, frames: prep.failed });
    todo = prep.missing;
    discarded = discardedFrames(prep.discarded);
    if (prep.reused.length) log.info('cycles resume', { shot: shot.id, reused: prep.reused.length, toRender: todo.length, discarded: prep.discarded.length });
  }
  const { reportFile, reportKeyFile } = reportFiles(opts.workDir);
  const reportReusable = fs.existsSync(reportFile) && fs.existsSync(reportKeyFile) && fs.readFileSync(reportKeyFile, 'utf8') === key;
  if (!todo.length && !reportReusable) {
    // every frame is there but not the report of that render: render the last frame again for it
    todo = [total - 1];
    forgetFrames(framesDir, todo, key);
  }
  const tr = Date.now();
  if (todo.length) {
    opts.signal?.throwIfAborted();
    fs.rmSync(reportFile, { force: true });
    fs.rmSync(reportKeyFile, { force: true });
    const frameArg = todo.length < total ? [todo.join(',')] : [];
    const seen = new Set<number>();
    let sceneBuilt = false;
    let recordError: unknown;
    let failure: unknown;
    try {
      const run = await runBlender(opts.blender.path, path.join(PY_DIR, 'render_contract.py'), [built.file, framesDir, reportFile, ...frameArg], {
        onLine: (line) => {
          const l = blenderLine(line);
          if (l?.kind === 'frame') {
            const f = l.frame;
            seen.add(f);
            try {
              // recorded under the key this render was prepared for (a folder re-prepared by another writer is refused)
              if (!recordFrameFile(framesDir, f, key, runId, l.ms)) log.warn('cycles frame not recorded', { shot: shot.id, frame: f });
            } catch (e) {
              recordError ??= e;
            }
            opts.onFrame?.(f, total);
          } else if (l?.kind === 'built') sceneBuilt = true;
          else if (l?.kind === 'warn') log.warn('blender', { shot: shot.id, line: line.slice(0, 300) });
        },
        signal: opts.signal,
      });
      if (run.aborted) {
        // stopped by the abort: the frame it was drawing is not a failed frame, and the frames it finished are kept
        log.info('cycles: Blender stopped by the abort', { shot: shot.id, framesFinished: seen.size, of: todo.length, ...(run.signal ? { signal: run.signal } : {}) });
        if (recordError) log.warn('cycles: a frame record failed before the abort', { shot: shot.id, error: recordError instanceof Error ? recordError.message : String(recordError) });
        throw abortReason(opts.signal);
      }
      if (recordError) throw recordError;
      if (run.code !== 0 || !fs.existsSync(reportFile)) {
        const msg = `blender failed for ${shot.id} (exit ${run.code}): ${outputTail(run.lines.slice(-12).join(' | '), 1500, ' | ')}`;
        // the frame Blender was drawing when it failed (none when the scene build failed)
        const inFlight = sceneBuilt ? todo.find((f) => !seen.has(f)) : undefined;
        if (inFlight !== undefined) {
          const failed = recordFailedFrame(framesDir, inFlight, key, msg);
          log.warn('cycles frame failed', { shot: shot.id, frame: frameName(inFlight).slice(0, -4), attempts: failed.attempts });
          if (failed.attempts >= FRAME_ATTEMPTS) throw new FrameFailedError(shot.id, inFlight, failed.attempts, failed.error);
        }
        throw new Error(msg);
      }
      fs.writeFileSync(reportKeyFile, key);
    } catch (e) {
      failure = e;
    }
    // the records reach the disk however Blender ended; a failing flush never hides Blender's own error
    try {
      closeFrames(framesDir);
    } catch (e) {
      if (failure === undefined) failure = e;
      else log.error('cycles: the frame manifest could not be written after a failed render', { shot: shot.id, error: e instanceof Error ? e.message : String(e) });
    }
    if (failure !== undefined) throw failure;
    opts.signal?.throwIfAborted();
  }
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8')) as CyclesReport;
  let footContact: FootContactSummary | undefined;
  if (report.footContact && built.plans) {
    // the drawn feet against the plan (P0 limits, contact-metrics.ts)
    const measured = measureCyclesFeet({
      raw: report.footContact,
      plans: built.plans,
      envId: shot.environment.template,
      seed: built.contract.seed,
      fps: spec.format.fps,
      frames: total,
      workDir: opts.workDir,
      outputDir: outDir(spec.id).base,
    });
    footContact = measured.summary;
    // the pipeline never gets here with one (character-production.ts); a command line tool can
    for (const [cast, p] of Object.entries(built.plans.plans))
      if (p.drawers.identity.foot.source !== 'measured')
        report.warnings.push(`${cast}: the locomotion plan has no measured foot of the build that Blender drew (${p.drawers.identity.foot.source}): run \`npm run fae -- characters measure\``);
    const warning = footContactWarning(footContact);
    if (warning) report.warnings.push(warning);
    const line = CONTACT_VALUES.map((v) => `${v.name} ${contactValueText(v.of(measured.summary), v.unit, v.limit)}`).join(', ');
    log.info('cycles foot contact', { shot: shot.id, pass: footContact.pass, measured: line });
  }
  for (const w of report.warnings) log.warn('cycles adapter', { shot: shot.id, warning: w });
  const nondeterministic: number[] = [];
  if (previous?.size) {
    // pictures, not files: Blender writes the render date and times into each PNG, so the files always differ
    const now = readManifest(framesDir)?.frames ?? {};
    for (const [f, old] of previous) {
      const rec = now[frameName(f)];
      let png: Buffer;
      try {
        png = fs.readFileSync(path.join(framesDir, frameName(f)));
      } catch {
        continue; // not rendered: validateSequence reports it
      }
      if (rec && !samePicture(old, png)) {
        nondeterministic.push(f);
        log.warn(`nondeterministic frame ${shot.id}/${frameName(f).slice(0, -4)}`, { shot: shot.id, frame: f, recorded: old.sha256, rendered: rec.sha256 });
      }
    }
  }
  if (nondeterministic.length) opts.onNondeterministic?.([...nondeterministic]);
  const v = validateSequence(framesDir, set);
  if (!v.ok) throw new Error(`cycles frames of ${shot.id} cannot be encoded: ${describeSequence(v)}`);

  fs.mkdirSync(path.dirname(opts.outFile), { recursive: true });
  const lookGrade = built.contract.look?.grade;
  const controls = postControls(shot.tracks, total, spec.format.fps);
  if (lookGrade || controls) {
    // a spec look, or a flash, glitch or fade: the shared post stage treats the display-referred frames like the
    // Three.js shader does
    const tmp = partialFile(opts.outFile, runId);
    try {
      const g = await encodeGraded({ framesDir, width: size.width, height: size.height, fps: spec.format.fps, grade: lookGrade ?? NO_GRADE, controls, outFile: tmp, scale: quality });
      log.info('cycles look grade', { shot: shot.id, frames: g.frames, msPerFrame: Math.round(g.gradeMs / Math.max(1, g.frames)) });
      await opts.verify?.(tmp);
      fs.renameSync(tmp, opts.outFile);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
  } else
    await encodeShotFromFrames({
      dir: framesDir,
      fps: spec.format.fps,
      count: total,
      scale: { width: quality.width, height: quality.height },
      outFile: opts.outFile,
      runId,
      verify: opts.verify,
      // the encoder arguments Cycles always used: the same intermediate bytes as before frames were shared (ADR-037)
      lookahead: 'as-given',
    });

  // framing samples from the same scene contract (the runtime still holds the shot buildSceneContract loaded)
  const framing = [];
  if (shot.characters.length)
    for (const q of [0.25, 0.5, 0.75]) {
      const frame = Math.min(timing.frames - 1, Math.round(timing.frames * q));
      framing.push({ frame, views: await session.inspect(frame) });
    }
  const seconds = (Date.now() - t0) / 1000;
  // the runtime's diagnostics of the scene Blender drew, logged as the Three.js backend logs its own
  const diagnostics = built.diagnostics;
  if (diagnostics.unknownTracks.length) log.warn('tracks reference unknown controls', { shot: shot.id, unknown: diagnostics.unknownTracks });
  log.info('cycles shot scene', { shot: shot.id, meshes: diagnostics.drawCalls, triangles: diagnostics.triangles, lights: diagnostics.lights, runtimeErrors: diagnostics.errors.length });
  return {
    backend: 'cycles',
    profile: profile.name,
    report,
    file: opts.outFile,
    frames: total,
    seconds,
    msPerFrame: (Date.now() - tr) / Math.max(1, todo.length),
    resumedFrames: total - todo.length,
    frameSet: { key, manifestSha256: v.manifestSha256, count: total, reused: total - todo.length, rendered: todo.length, discarded },
    nondeterministic,
    ...(footContact ? { footContact } : {}),
    diagnostics,
    framing,
  };
}

/** What an aborted render throws: the signal's reason (AbortSignal.throwIfAborted), as the other abort checks here do. */
function abortReason(signal: AbortSignal | undefined): unknown {
  return signal?.reason ?? new Error('the Cycles render was aborted');
}
