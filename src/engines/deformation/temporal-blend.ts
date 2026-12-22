/**
 * The correction of a moving body as a function of time (Stage III Part VI, global stage 4; ADR-051).
 *
 * The correctives solve one pose at a time. On animation the contact solve amplifies the motion of the skin
 * (docs/deformation/TEMPORAL.md §9.1), so a correction solved afresh at every instant changes faster than the skin and
 * reads as jumps. With `temporal: 'key-blend'` the correctives run at whole film frames only, and the corrections found there are the keys of a
 * cubic B-spline in time (src/core/key-blend.ts). The skin is still posed at the time asked for; only the correction is
 * blended:
 *
 *   positions(t) = skinned(pose(t)) + blend(key(f), t)
 *   key(f)       = per vertex the longest of the corrections at f − 1, f and f + 1
 *   correction   = deformed − skinned
 *
 * Why the longest of three. The spline is an average of a frame and its neighbours, so where a neighbour needs less
 * correction the frame would get less than its own and the skin would sink back into the contact the solve had resolved.
 * With these keys every key in a frame's blend reaches at least as far as that frame's own correction does; skin that is
 * about to touch, or has just parted, is moved one frame longer instead.
 *
 * No state and no lag: a result depends on the poses of the track and on t alone, so frames can be made in any order,
 * alone or in parallel, and a pose that is held keeps its own correction bit for bit. A correction is a displacement in
 * the armature's space and is blended there: for a limb that turns by θ a frame the kernel is symmetric, so only θ²/6 of
 * its length is lost (0.1 % at 4° a frame). The blend does not pass through its keys, so what the contact solve reached
 * at a frame has to be measured again on the result (TEMPORAL.md §11).
 *
 * Opt-in, not the default: when the skin stops or starts between two frames the blend still reads the moving frame beside
 * it, so the correction creeps on by a few hundredths of a millimetre while the skin stands still (§11.2).
 */
import { blendKeys, keySupport, type KeyRange, type KeyWeight } from '../../core/key-blend.js';
import { stableJson } from '../../core/generation/artifact.js';
import type { CorrectiveDiagnostics, DeformationConfig } from './contracts.js';
import type { PoseSpaceModel } from './correctives/pose-space.js';
import { deformPose, skinPose, type PreparedBody } from './deform.js';
import { configFingerprint, poseFingerprint, sha256 } from './fingerprint.js';
import { modelFingerprints } from './run.js';

/** Version of the way keys are chosen and blended; part of every track fingerprint. */
export const TEMPORAL_BLEND_VERSION = '1.0.0';

/**
 * The poses of a whole motion. `first` and `last` are the motion's own ends (the shot), never those of the frames that
 * happen to be made: a frame rendered alone must have the neighbours it has in the film.
 */
export interface PoseTrack extends KeyRange {
  /** posed bone matrices at time t in frames; whole frames are the film's own poses, `t` between them for motion blur */
  bonesAt(t: number): ArrayLike<number>;
}

export interface TrackDeformation {
  t: number;
  /** skinned positions at t, and the correction added to them (m, 3 per vertex) */
  skinned: Float64Array;
  correction: Float64Array;
  positions: Float64Array;
  /** the keys of the blend with their weights and the reports of the solve at their frame; one of weight 1 without blend */
  keys: Array<KeyWeight & { correctives: CorrectiveDiagnostics[]; outOfRange: string[] }>;
}

export interface TrackDeformer {
  at(t: number): TrackDeformation;
  /** identity of the result at t: body, configuration, models, blend version, the pose at t and of every frame it reads */
  fingerprintAt(t: number): string;
}

/** The frames whose poses decide the result at time t of a blended track: the keys' own frames and one more on each side. */
export function blendFrames(range: KeyRange, t: number): number[] {
  const keys = keySupport(range, t);
  const from = Math.max(range.first, keys[0].frame - 1),
    to = Math.min(range.last, keys[keys.length - 1].frame + 1);
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

interface Key {
  correction: Float64Array;
  correctives: CorrectiveDiagnostics[];
  outOfRange: string[];
}

/** Kept at a time: what one time between frames needs, four keys from the corrections of six frames, and a few more. */
const KEYS_KEPT = 5;
const SOLVED_KEPT = 8;

/** Remembers the last `n` results of a function of the frame. */
function keep<T>(n: number, make: (frame: number) => T): (frame: number) => T {
  const kept = new Map<number, T>();
  return (frame) => {
    const value = kept.has(frame) ? (kept.get(frame) as T) : make(frame);
    kept.delete(frame);
    kept.set(frame, value);
    if (kept.size > n) kept.delete(kept.keys().next().value as number);
    return value;
  };
}

const squared = (a: ArrayLike<number>, i: number): number => a[i] * a[i] + a[i + 1] * a[i + 1] + a[i + 2] * a[i + 2];

/**
 * Deforms a body along a track. With `config.temporal` = 'per-pose' the correctives run on the pose at t itself; with
 * 'key-blend' they run on whole frames and the corrections are blended. Keys are solved when they are first needed and
 * the last few are kept, so a track read in order solves every frame once.
 */
export function trackDeformer(prepared: PreparedBody, config: DeformationConfig, track: PoseTrack, models: Readonly<Record<string, PoseSpaceModel>> = {}): TrackDeformer {
  const solve = (t: number): Key & { skinned: Float64Array } => {
    const boneMatrices = track.bonesAt(t);
    const { skinned } = skinPose(prepared, config, boneMatrices);
    const d = deformPose(prepared, config, { name: `t${t}`, boneMatrices }, models);
    return { skinned, correction: d.positions.map((x, i) => x - skinned[i]), correctives: d.correctives, outOfRange: d.outOfRange };
  };
  const solved = keep(SOLVED_KEPT, (f): Key => {
    const { correction, correctives, outOfRange } = solve(f);
    return { correction, correctives, outOfRange };
  });
  const keyAt = keep(KEYS_KEPT, (f): Float64Array => {
    const out = solved(f).correction.slice();
    for (const g of [f - 1, f + 1]) {
      if (g < track.first || g > track.last) continue;
      const c = solved(g).correction;
      for (let i = 0; i < out.length; i += 3) {
        if (!(squared(c, i) > squared(out, i))) continue;
        for (let k = 0; k < 3; k++) out[i + k] = c[i + k];
      }
    }
    return out;
  });
  const blended = config.temporal === 'key-blend';
  return {
    at(t) {
      if (!blended) {
        const { skinned, correction, correctives, outOfRange } = solve(t);
        return { t, skinned, correction, positions: skinned.map((x, i) => x + correction[i]), keys: [{ frame: t, weight: 1, correctives, outOfRange }] };
      }
      const { skinned } = skinPose(prepared, config, track.bonesAt(t));
      const correction = blendKeys({ first: track.first, last: track.last, at: keyAt }, t);
      const keys = keySupport(track, t).map((k) => ({ ...k, correctives: solved(k.frame).correctives, outOfRange: solved(k.frame).outOfRange }));
      return { t, skinned, correction, positions: skinned.map((x, i) => x + correction[i]), keys };
    },
    fingerprintAt(t) {
      const pose = (x: number): string => poseFingerprint(prepared.identity, config, track.bonesAt(x));
      const used = modelFingerprints(config, models);
      return sha256(
        stableJson({
          config: configFingerprint(config),
          temporal: config.temporal,
          pose: pose(t),
          ...(blended ? { blend: TEMPORAL_BLEND_VERSION, at: blendFrames(track, t).map((f) => [f - t, pose(f)]) } : {}),
          ...(used ? { models: used } : {}),
        }),
      ).slice(0, 24);
    },
  };
}
