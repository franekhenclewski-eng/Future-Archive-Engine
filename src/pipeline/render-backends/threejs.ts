/**
 * The Three.js backend (ADR-046): the default renderer, and the backend every shot falls back to. It draws a shot in
 * the run's browser session and either keeps the frames (`png`, every tier's setting in config/render.json since the
 * WP11 activation, ADR-037 amendment 2026-12-21: output/<id>/frames/<quality>/<shot>/, src/lib/media/frames.ts) and
 * encodes the shot from the validated set, or streams them into the encoder (`none`: `--frames none`, or a
 * configuration file without the frames block) (ADR-037). Moved unchanged from src/pipeline/shot-render.ts.
 */
import path from 'node:path';
import { measureFeet, payloadHashOf, renderShot, renderShotFrames, type RendererFingerprint } from '../../engines/render/host/index.js';
import { QUALITY, QUALITY_VERSIONS, profileHash, type QualityName } from '../../engines/render/index.js';
import { encoderInfo } from '../../lib/media/ffmpeg.js';
import { encodeShotFromFrames } from '../../lib/media/encode-frames.js';
import {
  describeKeyDiff,
  describeSequence,
  discardedFrames,
  frameRangeRefusal,
  FrameRangeError,
  frameResumeCapable,
  forgetFrames,
  inspectFrames,
  prepareFrames,
  releaseFrames,
  validateSequence,
  type FrameSetSpec,
} from '../../lib/media/frames.js';
import { hashJson } from '../production.js';
import { RENDER_RETRY } from '../jobs.js';
import type { RunContext } from '../run-context.js';
import type { ShotFrameSet } from '../state.js';
import type { BackendCapabilities, BackendRenderOutput, RenderBackend, ShotPlan, ShotRenderRequest } from './types.js';

/** A Three.js shot's plan: nothing but the name, and why it is not the backend the shot asked for (when it is not). */
export interface ThreeShotPlan extends ShotPlan {
  backend: 'threejs';
  fallback?: string;
}

/** The folder of a Three.js shot's kept frames: output/<id>/frames/<quality>/<shot>/. */
export const threeFramesDir = (framesRoot: string, quality: QualityName, shotId: string) => path.join(framesRoot, quality, shotId);

/**
 * The kept-frame set of a Three.js shot. The key covers what draws the pixels: the shot key (visual fields, cast,
 * runtime bundle, quality, fps, seed, identity models), the payload the host builds (R3), the frame count, the PNG
 * layout and the Chromium/WebGL build. `facts` repeats the inputs readably, for the log of a key change.
 */
export function threeFrameSet(a: {
  spec: RunContext['spec'];
  shotId: string;
  quality: QualityName;
  profile: RunContext['quality'];
  shotKey: string;
  renderFrames: number;
  models?: Record<string, string>;
  browser: RendererFingerprint;
  runtimeHash?: string;
  engine?: { git: string; dirty: boolean };
  runId: string;
}): FrameSetSpec {
  const shot = a.spec.shots.find((s) => s.id === a.shotId);
  if (!shot) throw new Error(`unknown shot ${a.shotId}`);
  const payloadHash = payloadHashOf(a.spec, shot, a.profile, a.models);
  const size: [number, number] = [a.profile.width, a.profile.height];
  const key = hashJson({ v: 1, shotKey: a.shotKey, payloadHash, renderFrames: a.renderFrames, size, format: 'png', depth: 8, channels: 'rgba', browser: a.browser });
  return {
    key,
    facts: {
      shotKey: a.shotKey,
      runtimeHash: a.runtimeHash ?? 'unknown',
      qualityProfile: `${QUALITY_VERSIONS[a.quality]} ${profileHash(a.profile)}`,
      payloadHash,
      models: a.models && Object.keys(a.models).length ? JSON.stringify(a.models) : 'none',
      renderFrames: String(a.renderFrames),
      fps: String(a.spec.format.fps),
      seed: String(a.spec.seed),
      chromium: a.browser.chromium,
      gl: a.browser.gl,
      'engine.git': a.engine?.git ?? 'unknown',
      'engine.dirty': String(a.engine?.dirty ?? 'unknown'),
    },
    backend: 'threejs',
    shot: a.shotId,
    quality: a.quality,
    width: size[0],
    height: size[1],
    fps: a.spec.format.fps,
    total: a.renderFrames,
    channels: 'rgba',
    runId: a.runId,
  };
}

/**
 * Whole-shot renders of nondeterministic shots (M4) that have not finished, by run state, then shot: the selected frames
 * that drew differently. When an attempt ends in the middle of one, the folder is incomplete outside the selected range;
 * the next attempt goes on with the whole shot, as the range can no longer be spliced into anything.
 */
const wholeShot = new WeakMap<object, Map<string, number[]>>();
const wholeShotOf = (ctx: RunContext): Map<string, number[]> => {
  const run = ctx.state ?? ctx;
  return wholeShot.get(run) ?? wholeShot.set(run, new Map()).get(run)!;
};

/**
 * A Three.js shot with kept frames: prepare the folder (frames of an earlier attempt with the same key are kept), render
 * what is missing (a partial set resumes only on a resume-capable tier, after the overlap canary; elsewhere it is
 * rendered again from frame 0), validate, encode, verify, then release the frames per `frames.retain`.
 */
async function renderThreeKept(req: ShotRenderRequest): Promise<BackendRenderOutput & { frameSet: ShotFrameSet }> {
  const { ctx, shotId, shot, timing, session, onFrame, policy } = req;
  const { spec, quality, opts, dirs } = ctx;
  const wlog = req.log;
  const t0 = Date.now();
  const dir = threeFramesDir(dirs.frames, opts.quality, shotId);
  const set = threeFrameSet({
    spec,
    shotId,
    quality: opts.quality,
    profile: quality,
    shotKey: req.key,
    renderFrames: timing.renderFrames,
    models: req.models,
    browser: await session.fingerprint(),
    runtimeHash: ctx.runtimeHash,
    engine: ctx.entry?.engine,
    runId: req.runTag,
  });
  const capable = frameResumeCapable('threejs', opts.quality, policy.capable);
  let todo: number[];
  let resume = false;
  let previous: Awaited<ReturnType<typeof forgetFrames>> | undefined;
  // frame files deleted before the render: unrecorded (an interrupted writer's), damaged, of other inputs, or kept frames
  // a tier that cannot resume renders again
  let discarded: number;
  const slot = `${opts.quality}/${shotId}`;
  const unfinished = wholeShotOf(ctx).get(slot);
  if (req.frameRange && !unfinished) {
    const refusal = frameRangeRefusal(inspectFrames(dir, set), shotId, req.frameRange);
    if (refusal) throw new FrameRangeError(refusal);
    if (!capable)
      throw new FrameRangeError(
        `a selected-frame re-render of ${shotId} needs a seek-deterministic tier: Three.js ${opts.quality} is not resume-capable yet (FRAME_RESUME_CAPABLE, tests/frame-seek-determinism.test.ts); re-render the shot`,
      );
    discarded = discardedFrames(prepareFrames(dir, set).discarded);
    todo = Array.from({ length: req.frameRange.last - req.frameRange.first + 1 }, (_, i) => req.frameRange!.first + i);
    previous = forgetFrames(dir, todo, set.key);
    wlog.info('frames: re-rendering selected frames', { shot: shotId, frames: `${req.frameRange.first}-${req.frameRange.last}` });
  } else {
    if (unfinished) wlog.info('frames: going on with the whole-shot render of a nondeterministic shot', { shot: shotId, nondeterministic: unfinished });
    let prep = prepareFrames(dir, set);
    discarded = discardedFrames(prep.discarded);
    if (prep.stale && prep.keyDiff) wlog.warn('frames discarded: the render configuration changed', { shot: shotId, discarded: prep.discarded.length, changes: describeKeyDiff(prep.keyDiff) });
    const partial = prep.reused.length > 0 && prep.missing.length > 0;
    if (partial && !capable) {
      wlog.info(`frames: Three.js ${opts.quality} is not resume-capable yet (FRAME_RESUME_CAPABLE): rendering ${shotId} again from frame 0`, { shot: shotId, kept: prep.reused.length });
      prep = prepareFrames(dir, set, { discard: true });
      discarded += discardedFrames(prep.discarded);
    } else if (prep.reused.length) wlog.info('frames: resuming the shot from its kept frames', { shot: shotId, kept: prep.reused.length, toRender: prep.missing.length });
    todo = prep.missing;
    resume = partial && capable;
  }
  const f = await renderShotFrames({
    session,
    spec,
    shot,
    timing,
    quality,
    models: req.models,
    dir,
    set,
    todo,
    resume,
    ...(previous ? { previous } : {}),
    log: wlog,
    signal: ctx.signal,
    onFrame,
    shotKey: req.key,
    // recorded before the frames go: an attempt that ends in the whole-shot render leaves its event and its reason
    onNondeterministic: (frames) => {
      wholeShotOf(ctx).set(slot, frames);
      req.event({ type: 'frames.nondeterministic', shot: shotId, backend: 'threejs', frames, rerendered: true });
    },
  });
  if (f.canary && !f.canary.match) req.event({ type: 'frames.seek-nondeterministic', shot: shotId, quality: opts.quality, ...f.canary });
  wholeShotOf(ctx).delete(slot);
  const nondeterministic = unfinished ?? f.nondeterministic;
  const v = validateSequence(dir, set);
  if (!v.ok) throw new Error(`frames of ${shotId} cannot be encoded: ${describeSequence(v)}`);
  await encodeShotFromFrames({ dir, fps: spec.format.fps, count: set.total, outFile: req.outFile, runId: req.runTag, verify: req.verify });
  const frameSet: ShotFrameSet = {
    mode: 'png',
    key: set.key,
    ...(v.manifestSha256 ? { manifestSha256: v.manifestSha256 } : {}),
    count: set.total,
    reused: f.reused,
    rendered: f.rendered.length,
    // with those deleted during the render: an overlap canary that did not match, a nondeterministic frame (M4)
    discarded: discarded + f.discarded,
    ...(nondeterministic.length ? { nondeterministic } : {}),
    encoder: await encoderInfo(),
  };
  if (policy.retain === 'until-shot-verified') {
    const bytes = releaseFrames(dir, set.key, policy.retain);
    wlog.info('frames released: the shot verified (retain: until-shot-verified)', { shot: shotId, bytes });
  }
  return {
    result: {
      file: req.outFile,
      frames: set.total,
      seconds: (Date.now() - t0) / 1000,
      msPerFrame: f.msPerFrame,
      diagnostics: f.diagnostics,
      framing: f.framing,
      ...(f.footContact ? { footContact: f.footContact } : {}),
    },
    frameSet,
    ...(f.footContact ? { record: { footContact: f.footContact } } : {}),
  };
}

/**
 * What the Three.js runtime reproduces (src/engines/render/runtime): depth of field and ambient occlusion are
 * screen-space passes on the tiers that switch them on (post.ts: BokehPass, GTAOPass; QUALITY `dof`, `ao`); haze is
 * FogExp2 with an opt-in single-scattering approximation (inscatter.ts); bounce light is one ambient probe per shot
 * (probe.ts); refraction is the physical material's screen-space transmission (pbr.ts); no motion blur
 * (src/core/look/camera.ts); a rasteriser has no sampling noise to denoise; no generated hair (strands or cards) on the
 * production path (a library character's hair is a procedural shape, src/engines/character/runtime/body.ts buildHair).
 */
export const THREEJS_CAPABILITIES: BackendCapabilities = Object.freeze({
  motionBlur: 'none',
  depthOfField: 'approximate',
  volumetrics: 'approximate',
  denoising: 'none',
  ambientOcclusion: 'approximate',
  bounceLight: 'approximate',
  refraction: 'approximate',
  hair: 'none',
});

export const threejsBackend: RenderBackend<ThreeShotPlan> = Object.freeze<RenderBackend<ThreeShotPlan>>({
  name: 'threejs' as const,
  label: 'Three.js',
  capabilities: THREEJS_CAPABILITIES,
  frames: 'configurable' as const,
  // a browser session per job (each failed attempt reopens it): no memory of its own beyond the session's
  job: Object.freeze({ slots: Object.freeze({ chromium: 1 as const }), retry: RENDER_RETRY.threejs }),
  models: true,
  fallback: true,
  settings(quality: QualityName) {
    const p = QUALITY[quality];
    return { backend: 'threejs' as const, quality, profile: { name: quality, version: QUALITY_VERSIONS[quality], hash: profileHash(p) }, values: { ...p } };
  },
  blockers: () => [],
  prepare: async () => ({ plan: { backend: 'threejs' as const } }),
  // the asset name carries the identity and builder hashes: a rebuilt model is a legitimate re-render
  keySalt: (_plan: ThreeShotPlan, extra: { models?: Record<string, string> }) => (extra.models ? { models: extra.models } : undefined),
  async render(req: ShotRenderRequest) {
    const { ctx } = req;
    if (req.frames === 'none') {
      const r = await renderShot({
        session: req.session,
        spec: ctx.spec,
        shot: req.shot,
        timing: req.timing,
        quality: ctx.quality,
        outFile: req.outFile,
        log: req.log,
        onFrame: req.onFrame,
        models: req.models,
        signal: ctx.signal,
        owner: { quality: ctx.opts.quality, key: req.key, runId: req.runTag },
      });
      await req.verify(r.file);
      return { result: r, ...(r.footContact ? { record: { footContact: r.footContact } } : {}) };
    }
    return renderThreeKept(req);
  },
  measureFeet: ({ ctx, shot, timing, session, key, runTag, models, log }) =>
    measureFeet({ session, spec: ctx.spec, shot, quality: ctx.quality, models, frames: timing.renderFrames, owner: { quality: ctx.opts.quality, key, runId: runTag }, log, signal: ctx.signal }),
  checks: () => [],
});
