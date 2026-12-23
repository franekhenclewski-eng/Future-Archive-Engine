/**
 * The correction of a moving body as a function of time (Stage III Part VI, global stage 4; ADR-051, ADR-052).
 *
 * The correctives solve one pose at a time. On animation the contact solve amplifies the motion of the skin
 * (docs/deformation/TEMPORAL.md §9.1), so a correction solved afresh at every instant changes faster than the skin and
 * reads as jumps. Two modes solve at whole film frames only and make the correction between and beside them from those:
 *
 * `temporal: 'path-envelope'`, the default (src/core/path-envelope.ts, TEMPORAL.md §12). A frame keeps its own correction bit for bit
 * unless the correction would have to change by more than 0.8 of the largest motion of the skin in the step, or by more
 * than 8 mm. Only there, and only at the vertices concerned, the longer correction of a neighbouring frame is led in and
 * out along the path that the skin itself moves. So no step changes a correction by more than that, a pose that is held
 * changes nothing, and away from such steps every frame has what the solvers gave it, contacts included.
 *
 * `temporal: 'key-blend'` (src/core/key-blend.ts, TEMPORAL.md §11), the first attempt: the corrections of whole frames
 * are the keys of a cubic B-spline in time, each key widened to the longest correction of its frame and the two beside
 * it, so that a frame is not given less than its own by the average. It misses the rule of §11.1: when the skin stops or
 * starts between two frames the blend still reads the moving frame beside it, so the correction creeps on while the skin
 * stands still (§11.2).
 *
 * In both the skin is posed at the time asked for; the correction is a displacement in the armature's space and is added
 * to it. No state and no lag: a result depends on the poses of the track and on t alone, so frames can be made in any
 * order, alone or in parallel.
 *
 * Between two frames neither mode solves anything: the path envelope takes the straight line between the corrections of
 * the two frames. Contact is what the solver left at whole frames; where limbs pass each other inside one frame, the line
 * can press them into each other for an instant that no frame shows (§12.6).
 */
import { blendKeys, keySupport, type KeyRange, type KeyWeight } from '../../core/key-blend.js';
import { pathEnvelope } from '../../core/path-envelope.js';
import { stableJson } from '../../core/generation/artifact.js';
import type { CorrectiveDiagnostics, DeformationConfig } from './contracts.js';
import type { PoseSpaceModel } from './correctives/pose-space.js';
import { deformPose, skinPose, type PreparedBody } from './deform.js';
import { configFingerprint, hashNumbers, poseFingerprint, sha256 } from './fingerprint.js';
import { modelFingerprints } from './run.js';

/** Version of the way corrections are made over time; part of every fingerprint of a track that does. */
export const TEMPORAL_BLEND_VERSION = '2.0.0';

/**
 * The path envelope: a correction changes by at most `share` of the skin's largest motion in the step and `capM` metres;
 * `reachM` is longer than any correction (the longest of the measured tracks is 38 mm). Chosen on windows of the three
 * tracks before any whole one was run (TEMPORAL.md §12.3).
 */
export const PATH_ENVELOPE = { share: 0.8, capM: 0.008, reachM: 0.05 } as const;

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
  /**
   * the frames the correction is made of, with their weights and the reports of the solve at their frame; one of weight 1
   * per pose
   */
  keys: TrackKey[];
}

export interface TrackKey extends KeyWeight {
  /** the solve's own report; in a hold that of its first frame, whose correction the whole hold has ('path-envelope') */
  correctives: CorrectiveDiagnostics[];
  outOfRange: string[];
  /**
   * 'path-envelope': vertices whose correction at this frame is not the solve's own, the largest difference, and the
   * frames read for it
   */
  envelope?: { raised: number; mostMm: number; reads: number[] };
}

export interface TrackDeformer {
  at(t: number): TrackDeformation;
  /**
   * identity of the result at t: body, configuration, models, blend version, the pose at t and every pose of the track
   * that can shape it
   */
  fingerprintAt(t: number): string;
}

/**
 * The frames whose poses decide the result at time t under 'key-blend': the keys' own frames and one more on each side.
 */
export function blendFrames(range: KeyRange, t: number): number[] {
  const keys = keySupport(range, t);
  const from = Math.max(range.first, keys[0].frame - 1),
    to = Math.min(range.last, keys[keys.length - 1].frame + 1);
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

interface Solved {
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

/** Largest distance between the same vertex of two poses of the skin (m). */
function largestMotion(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let most = 0;
  for (let i = 0; i < a.length; i += 3) most = Math.max(most, (a[i] - b[i]) ** 2 + (a[i + 1] - b[i + 1]) ** 2 + (a[i + 2] - b[i + 2]) ** 2);
  return Math.sqrt(most);
}

/**
 * The corrections of whole frames under the path envelope. Solves are made when a frame reads them and kept while frames
 * near it do.
 */
function envelopeTrack(
  solve: (f: number) => Solved,
  skinned: (f: number) => Float64Array,
  range: KeyRange,
): (frames: readonly number[]) => Array<{ correction: Float64Array; key: Omit<TrackKey, keyof KeyWeight> }> {
  const kept = new Map<number, Solved>();
  const solved = (f: number): Solved => {
    let s = kept.get(f);
    if (!s) kept.set(f, (s = solve(f)));
    return s;
  };
  const skin = keep(2, skinned);
  const envelope = pathEnvelope(
    { first: range.first, last: range.last, own: (f) => solved(f).correction, motion: (f) => largestMotion(skin(f - 1), skin(f)) },
    { share: PATH_ENVELOPE.share, cap: PATH_ENVELOPE.capM, reach: PATH_ENVELOPE.reachM },
  );
  const made = keep(2, (f) => {
    const e = envelope(f);
    const { correctives, outOfRange } = solved(e.standsFor);
    const tooLong = e.tooLong.map(
      (x) => `path-envelope: frame ${x.frame} corrects ${x.points} vertices by up to ${(x.longest * 1000).toFixed(1)} mm, more than the ${PATH_ENVELOPE.reachM * 1000} mm it looks for`,
    );
    return { correction: e.displacement, key: { correctives, outOfRange: [...outOfRange, ...tooLong], envelope: { raised: e.raised, mostMm: e.most * 1000, reads: e.reads } } };
  });
  return (frames) => {
    const out = frames.map(made);
    const used = new Set(out.flatMap((x) => x.key.envelope.reads));
    for (const f of kept.keys()) if (!used.has(f)) kept.delete(f);
    return out;
  };
}

/**
 * Deforms a body along a track. With `config.temporal` = 'per-pose' the correctives run on the pose at t itself; with
 * 'path-envelope' and 'key-blend' they run on whole frames and the correction at t is made from those. Frames are solved
 * when they are first needed and the last few are kept, so a track read in order solves every frame once.
 */
export function trackDeformer(prepared: PreparedBody, config: DeformationConfig, track: PoseTrack, models: Readonly<Record<string, PoseSpaceModel>> = {}): TrackDeformer {
  const solve = (t: number): Solved & { skinned: Float64Array } => {
    const boneMatrices = track.bonesAt(t);
    const { skinned } = skinPose(prepared, config, boneMatrices);
    const d = deformPose(prepared, config, { name: `t${t}`, boneMatrices }, models);
    return { skinned, correction: d.positions.map((x, i) => x - skinned[i]), correctives: d.correctives, outOfRange: d.outOfRange };
  };
  const skinnedAt = (t: number): Float64Array => skinPose(prepared, config, track.bonesAt(t)).skinned;
  const solveOnly = (f: number): Solved => {
    const { correction, correctives, outOfRange } = solve(f);
    return { correction, correctives, outOfRange };
  };
  const solved = keep(SOLVED_KEPT, solveOnly);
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
  const envelope = config.temporal === 'path-envelope' ? envelopeTrack(solveOnly, skinnedAt, track) : undefined;
  let poses: string | undefined;
  /**
   * every pose of the track, in order: which of them shape a frame of the envelope depends on the solves, so all of them
   * count
   */
  const wholeTrack = (): string => (poses ??= sha256(stableJson(Array.from({ length: track.last - track.first + 1 }, (_, i) => hashNumbers(track.bonesAt(track.first + i))))));
  return {
    at(t) {
      if (config.temporal === 'per-pose') {
        const { skinned, correction, correctives, outOfRange } = solve(t);
        return { t, skinned, correction, positions: skinned.map((x, i) => x + correction[i]), keys: [{ frame: t, weight: 1, correctives, outOfRange }] };
      }
      const skinned = skinnedAt(t);
      if (envelope) {
        if (!Number.isFinite(t)) throw new Error(`path envelope: the time must be a finite number of frames, got ${t}`);
        // before the first and after the last frame the correction is the one of that frame
        const inside = Math.min(track.last, Math.max(track.first, t));
        const f = Math.floor(inside),
          u = inside - f;
        const [a, b] = envelope(u > 0 ? [f, f + 1] : [f]);
        const correction = b ? a.correction.map((x, i) => (b.correction[i] === x ? x : x + u * (b.correction[i] - x))) : a.correction;
        const keys = [{ frame: f, weight: 1 - u, ...a.key }, ...(b ? [{ frame: f + 1, weight: u, ...b.key }] : [])];
        return { t, skinned, correction, positions: skinned.map((x, i) => x + correction[i]), keys };
      }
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
          ...(config.temporal === 'key-blend' ? { blend: TEMPORAL_BLEND_VERSION, at: blendFrames(track, t).map((f) => [f - t, pose(f)]) } : {}),
          ...(config.temporal === 'path-envelope' ? { blend: TEMPORAL_BLEND_VERSION, envelope: PATH_ENVELOPE, at: t - track.first, track: wholeTrack() } : {}),
          ...(used ? { models: used } : {}),
        }),
      ).slice(0, 24);
    },
  };
}
