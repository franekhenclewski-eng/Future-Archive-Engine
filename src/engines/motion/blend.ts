/**
 * Animation clips and pose blending of the motion engine (Stage III Part IV, global stage 4): sampling a fixed-rate
 * clip at any time, crossfading poses and clips with an eased weight, bone masks built from canonical joints, layered
 * blending (override and additive) and the upper/lower body split.
 *
 * Interpolation is per bone on the basis rotations (shortest-arc slerp) and on the root placement (translation lerp,
 * rotation slerp). Every function is pure: it returns a new pose and never mutates its inputs. Nothing depends on
 * randomness or the clock, so the same inputs give bit-identical outputs. A weight of exactly 0 or 1 returns copies of
 * the inputs' values (no renormalisation), so a finished blend does not drift from the pose it ends on.
 *
 * Masks are per-bone weights in [0, 1], indexed like the skeleton's bones. The root placement (`MotionPose.root`) is
 * carried by the skeleton's root bone, the pelvis, which belongs to the lower body: a layer moves the root by its
 * mask's weight at that bone unless it says otherwise (`rootWeight`).
 */
import { clamp, qConj, qMul, qNormalize, qSlerp, smootherstep, smoothstep, xIdentity, xInverse, xLerp, xMul, type Q, type V3, type Xform } from './math.js';
import { REQUIRED_JOINTS, clonePose, type CanonicalJoint, type MotionPose, type Skeleton } from './skeleton.js';

/** A fixed-rate sequence of poses of one skeleton: frame k is at time k / fps seconds. */
export interface MotionClip {
  name?: string;
  /** frames per second, > 0 */
  fps: number;
  frames: MotionPose[];
}

/** A pose as a function of time in seconds (a sampled clip, a crossfade); {@link bakeClip} turns one into a clip. */
export type PoseSampler = (t: number) => MotionPose;

export interface SampleOptions {
  /** wrap time around the clip: the period is frames / fps and the last frame blends back into the first; default clamp */
  loop?: boolean;
}

/** Times within this many frames of a frame time sample that frame exactly (k / fps · fps is not always k in floating point). */
export const FRAME_SNAP = 1e-9;

const cloneXform = (x: Xform): Xform => ({ q: [...x.q] as Q, t: [...x.t] as V3 });

function checkPose(p: MotionPose, bones: number, what: string): void {
  if (p.local.length !== bones) throw new Error(`motion: ${what} has ${p.local.length} bones, expected ${bones}`);
}

function unitWeight(x: number, what: string): number {
  if (!(x >= 0 && x <= 1)) throw new Error(`motion: ${what} ${x} is outside [0, 1]`);
  return x;
}

function checkClip(clip: MotionClip, what = 'clip'): void {
  const label = clip.name ? `${what} ${clip.name}` : what;
  if (!(clip.fps > 0 && Number.isFinite(clip.fps))) throw new Error(`motion: ${label} has fps ${clip.fps}; it must be a positive number`);
  if (clip.frames.length === 0) throw new Error(`motion: ${label} has no frames`);
}

/** Interpolate two poses at w ∈ (0, 1): per-bone shortest-arc slerp, root translation lerp and rotation slerp. */
function mix(a: MotionPose, b: MotionPose, w: number): MotionPose {
  return { root: xLerp(a.root, b.root, w), local: a.local.map((q, i) => qSlerp(q, b.local[i], w)) };
}

/**
 * Crossfade two poses of one skeleton by weight w (clamped to [0, 1]): per-bone shortest-arc slerp of the bases, root
 * translation lerp and rotation slerp. w = 0 returns a copy of `a`, w = 1 a copy of `b`, with their exact values.
 */
export function crossfade(a: MotionPose, b: MotionPose, w: number): MotionPose {
  if (Number.isNaN(w)) throw new Error('motion: crossfade weight is NaN');
  checkPose(b, a.local.length, 'crossfade target pose');
  const k = clamp(w, 0, 1);
  if (k === 0) return clonePose(a);
  if (k === 1) return clonePose(b);
  return mix(a, b, k);
}

/** Length of a clip in seconds: (frames − 1) / fps when clamped, frames / fps when looping (the wrap segment included). */
export function clipDuration(clip: MotionClip, opts: SampleOptions = {}): number {
  checkClip(clip);
  return (opts.loop ? clip.frames.length : clip.frames.length - 1) / clip.fps;
}

/**
 * The clip's pose at time t (seconds), interpolated between the two nearest frames (see {@link crossfade}). Clamped
 * (default): before the first frame the first, after the last frame the last. Looping: time wraps with period
 * frames / fps and the last frame interpolates back into the first, so a cyclic clip must not repeat its first frame
 * at the end. A time on a frame (within {@link FRAME_SNAP} frames) returns a copy of that frame.
 */
export function sampleClip(clip: MotionClip, t: number, opts: SampleOptions = {}): MotionPose {
  checkClip(clip);
  if (!Number.isFinite(t)) throw new Error(`motion: clip time ${t} is not finite`);
  const n = clip.frames.length;
  if (n === 1) return clonePose(clip.frames[0]);
  let u = t * clip.fps;
  const r = Math.round(u);
  if (Math.abs(u - r) < FRAME_SNAP) u = r;
  if (opts.loop) u = ((u % n) + n) % n;
  else if (u <= 0) return clonePose(clip.frames[0]);
  else if (u >= n - 1) return clonePose(clip.frames[n - 1]);
  const i0 = Math.floor(u);
  const f = u - i0;
  if (f === 0) return clonePose(clip.frames[i0]);
  const a = clip.frames[i0];
  const b = clip.frames[i0 + 1 < n ? i0 + 1 : 0];
  checkPose(b, a.local.length, `frame ${i0 + 1 < n ? i0 + 1 : 0} of ${clip.name ?? 'the clip'}`);
  return mix(a, b, f);
}

/**
 * Sample a pose function into a clip: frame k is `sample(t0 + k / fps)`, k = 0 … frameCount − 1.
 */
export function bakeClip(sample: PoseSampler, fps: number, frameCount: number, opts: { name?: string; t0?: number } = {}): MotionClip {
  if (!(fps > 0 && Number.isFinite(fps))) throw new Error(`motion: bake fps ${fps}; it must be a positive number`);
  if (!(Number.isInteger(frameCount) && frameCount >= 1)) throw new Error(`motion: bake frame count ${frameCount}; it must be a positive integer`);
  const t0 = opts.t0 ?? 0;
  if (!Number.isFinite(t0)) throw new Error(`motion: bake start time ${t0} is not finite`);
  const frames = Array.from({ length: frameCount }, (_, k) => sample(t0 + k / fps));
  return opts.name === undefined ? { fps, frames } : { name: opts.name, fps, frames };
}

/** Easing of a crossfade weight: smoothstep (C1, zero slope at both ends) or smootherstep (C2, zero slope and curvature). */
export type BlendCurve = 'smoothstep' | 'smootherstep';
export const BLEND_CURVES: readonly BlendCurve[] = ['smoothstep', 'smootherstep'];

/**
 * Eased weight of a transition that starts at `start` and lasts `duration` seconds: 0 up to the start, 1 from the end
 * on, the curve in between (0.5 at the middle). A duration of 0 is a cut at `start` (0 before, 1 from it on). The
 * curves are clamped, so the weight stays in [0, 1].
 */
export function crossfadeWeight(t: number, start: number, duration: number, curve: BlendCurve = 'smootherstep'): number {
  if (!BLEND_CURVES.includes(curve)) throw new Error(`motion: unknown blend curve ${String(curve)} (expected ${BLEND_CURVES.join(' or ')})`);
  if (!(duration >= 0 && Number.isFinite(duration))) throw new Error(`motion: crossfade duration ${duration}; it must be a non-negative number`);
  if (Number.isNaN(t) || !Number.isFinite(start)) throw new Error(`motion: crossfade time ${t} or start ${start} is not a number`);
  // the ends are compared on time, not on (t − start) / duration, so t = start + duration is exactly 1 in floating point
  if (t >= start + duration) return 1;
  if (t <= start) return 0;
  const x = (t - start) / duration;
  return curve === 'smoothstep' ? smoothstep(x) : smootherstep(x);
}

export interface ClipCrossfadeOptions {
  /** easing of the weight; default smootherstep */
  curve?: BlendCurve;
  /** sample clip A looping (default clamped) */
  loopA?: boolean;
  /** sample clip B looping (default clamped) */
  loopB?: boolean;
  /** time in clip B (seconds) when the transition starts; default 0, B starts playing when the fade begins */
  bOffset?: number;
}

/**
 * Transition from clip A to clip B: a pose function of global time t (seconds). Clip A plays at t; clip B plays at
 * t − start + bOffset; the weight of B is {@link crossfadeWeight}. Before `start` the result is exactly A's sample, from
 * `start + duration` on exactly B's, and it is continuous at both ends (the eased weight is 0 and 1 there with zero
 * slope). {@link bakeClip} turns it into a clip.
 */
export function crossfadeClips(a: MotionClip, b: MotionClip, start: number, duration: number, opts: ClipCrossfadeOptions = {}): PoseSampler {
  checkClip(a, 'clip A');
  checkClip(b, 'clip B');
  checkPose(b.frames[0], a.frames[0].local.length, 'clip B');
  const curve = opts.curve ?? 'smootherstep';
  const bOffset = opts.bOffset ?? 0;
  if (!Number.isFinite(bOffset)) throw new Error(`motion: crossfade bOffset ${bOffset} is not finite`);
  crossfadeWeight(start, start, duration, curve); // validates start, duration and curve up front
  const loopA = { loop: opts.loopA ?? false };
  const loopB = { loop: opts.loopB ?? false };
  return (t: number): MotionPose => {
    const w = crossfadeWeight(t, start, duration, curve);
    if (w === 0) return sampleClip(a, t, loopA);
    const pb = sampleClip(b, t - start + bOffset, loopB);
    return w === 1 ? pb : crossfade(sampleClip(a, t, loopA), pb, w);
  };
}

/** Per-bone blend weights in [0, 1], indexed like the skeleton's bones. */
export type BoneMask = Float64Array;

export interface MaskOptions {
  /** also cover every bone below the joints' bones (a limb with its hand and fingers, the face under the head); default true */
  includeDescendants?: boolean;
  /** weight of the covered bones, in [0, 1]; default 1 */
  weight?: number;
}

/**
 * Mask of canonical joints: every bone of each joint's chain (and, by default, every bone below them) gets `weight`,
 * the others 0. A required joint the skeleton does not map throws; an optional one (toes, fingers, hip bones) that it
 * does not map covers nothing.
 */
export function maskFromJoints(skel: Skeleton, joints: readonly CanonicalJoint[], opts: MaskOptions = {}): BoneMask {
  const weight = unitWeight(opts.weight ?? 1, 'mask weight');
  const n = skel.bones.length;
  const covered = new Uint8Array(n);
  for (const j of joints) {
    const bones = skel.joints.get(j);
    if (!bones?.length) {
      if (REQUIRED_JOINTS.includes(j)) throw new Error(`motion: mask joint ${j} is required but the skeleton does not map it`);
      continue;
    }
    for (const b of bones) covered[b] = 1;
  }
  // parents come before children in a valid rig, so one forward pass covers whole subtrees
  if (opts.includeDescendants ?? true)
    for (let b = 0; b < n; b++) {
      const p = skel.parents[b];
      if (p >= 0 && covered[p]) covered[b] = 1;
    }
  const out = new Float64Array(n);
  for (let b = 0; b < n; b++) if (covered[b]) out[b] = weight;
  return out;
}

/** One part of a mask specification: joints with the options of {@link maskFromJoints}. */
export interface MaskPart {
  readonly joints: readonly CanonicalJoint[];
  readonly includeDescendants?: boolean;
  readonly weight?: number;
}
/** A mask as joints rather than bones, so it applies to any valid skeleton; parts combine by the larger weight. */
export type MaskSpec = readonly MaskPart[];

/** Upper body: the spine chain and everything above it (neck, head, shoulders, arms, hands, fingers). */
export const UPPER_BODY: MaskSpec = Object.freeze([Object.freeze({ joints: Object.freeze(['spine'] as const), includeDescendants: true })]);
/** Lower body: the pelvis (the skeleton's root bone, which carries the root placement) and both legs down to the toes. */
export const LOWER_BODY: MaskSpec = Object.freeze([
  Object.freeze({ joints: Object.freeze(['pelvis'] as const), includeDescendants: false }),
  Object.freeze({ joints: Object.freeze(['hip.L', 'thigh.L', 'hip.R', 'thigh.R'] as const), includeDescendants: true }),
]);

/** Bone mask of a specification: per bone, the largest weight any part gives it. */
export function maskFromSpec(skel: Skeleton, spec: MaskSpec): BoneMask {
  const out = new Float64Array(skel.bones.length);
  for (const part of spec) {
    const m = maskFromJoints(skel, part.joints, { includeDescendants: part.includeDescendants, weight: part.weight });
    for (let b = 0; b < out.length; b++) if (m[b] > out[b]) out[b] = m[b];
  }
  return out;
}

/** Mask of {@link UPPER_BODY} for a skeleton. */
export const upperBodyMask = (skel: Skeleton): BoneMask => maskFromSpec(skel, UPPER_BODY);
/** Mask of {@link LOWER_BODY} for a skeleton. */
export const lowerBodyMask = (skel: Skeleton): BoneMask => maskFromSpec(skel, LOWER_BODY);

/** The complement of a mask: 1 − w per bone. */
export function invertMask(mask: BoneMask): BoneMask {
  return Float64Array.from(mask, (w) => 1 - w);
}

export type LayerMode = 'override' | 'additive';

/** A pose layer for {@link blendLayers}. */
export interface PoseLayer {
  pose: MotionPose;
  /** per-bone weights; bones at 0 are left as they are */
  mask: BoneMask;
  /** layer weight in [0, 1], multiplied into the mask */
  weight: number;
  /** override: blend toward the layer's pose; additive: add the layer's change from its reference */
  mode: LayerMode;
  /** additive only: the pose the layer's change is measured from; default the rest pose with an identity root */
  reference?: MotionPose;
  /** weight in [0, 1] of the root placement (× weight); default the mask's weight at the skeleton's root bone (the pelvis) */
  rootWeight?: number;
}

/**
 * Apply pose layers in order on top of a base pose. Per bone, with w = layer weight × mask:
 * - override: the current basis slerps toward the layer's basis by w (w = 1 copies it, w = 0 leaves it);
 * - additive: delta = pose · reference⁻¹ (the layer's change from its reference), applied as slerp(identity, delta, w) ·
 *   current, so adding a layer onto its own reference gives the layer's pose and adding the reference gives no change.
 * The root placement is blended the same way (override: lerp/slerp; additive: the root delta pose.root ·
 * reference.root⁻¹ applied in the world) with weight × rootWeight.
 */
export function blendLayers(skel: Skeleton, base: MotionPose, layers: readonly PoseLayer[]): MotionPose {
  const n = skel.bones.length;
  checkPose(base, n, 'base pose');
  const rootBone = skel.parents.findIndex((p) => p < 0);
  let root = cloneXform(base.root);
  const local: Q[] = base.local.map((q) => [...q] as Q);
  layers.forEach((layer, i) => {
    const what = `layer ${i}`;
    checkPose(layer.pose, n, `${what} pose`);
    if (layer.mask.length !== n) throw new Error(`motion: ${what} mask has ${layer.mask.length} weights, expected ${n}`);
    for (let b = 0; b < n; b++) unitWeight(layer.mask[b], `${what} mask weight of ${skel.bones[b]}`);
    const weight = unitWeight(layer.weight, `${what} weight`);
    if (layer.mode !== 'override' && layer.mode !== 'additive') throw new Error(`motion: ${what} has unknown mode ${String(layer.mode)}`);
    if (layer.mode === 'override' && layer.reference) throw new Error(`motion: ${what} is an override layer; a reference only applies to additive layers`);
    const ref = layer.reference;
    if (ref) checkPose(ref, n, `${what} reference`);
    const rw = weight * unitWeight(layer.rootWeight ?? (rootBone >= 0 ? layer.mask[rootBone] : 0), `${what} root weight`);
    for (let b = 0; b < n; b++) {
      const w = weight * layer.mask[b];
      if (w === 0) continue;
      if (layer.mode === 'override') {
        local[b] = w === 1 ? ([...layer.pose.local[b]] as Q) : qSlerp(local[b], layer.pose.local[b], w);
      } else {
        const delta = ref ? qNormalize(qMul(layer.pose.local[b], qConj(ref.local[b]))) : layer.pose.local[b];
        local[b] = qNormalize(qMul(w === 1 ? delta : qSlerp([1, 0, 0, 0], delta, w), local[b]));
      }
    }
    if (rw > 0) {
      if (layer.mode === 'override') root = rw === 1 ? cloneXform(layer.pose.root) : xLerp(root, layer.pose.root, rw);
      else {
        const delta = ref ? xMul(layer.pose.root, xInverse(ref.root)) : layer.pose.root;
        root = xMul(rw === 1 ? delta : xLerp(xIdentity(), delta, rw), root);
      }
    }
  });
  return { root, local };
}

/**
 * Upper/lower body split: the pelvis, legs and root placement from `lowerPose`, the spine and everything above it
 * (neck, head, arms, hands) from `upperPose`; bones in neither region follow `lowerPose`. The upper body rides on the
 * lower body's pelvis, so its world positions equal `upperPose`'s where both poses place the root and pelvis alike.
 * Pass a precomputed `upperMask` (from {@link upperBodyMask}) when splitting many frames.
 */
export function splitBody(skel: Skeleton, lowerPose: MotionPose, upperPose: MotionPose, opts: { upperMask?: BoneMask } = {}): MotionPose {
  return blendLayers(skel, lowerPose, [{ pose: upperPose, mask: opts.upperMask ?? upperBodyMask(skel), weight: 1, mode: 'override', rootWeight: 0 }]);
}
