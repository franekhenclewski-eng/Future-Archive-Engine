/**
 * The correction of a moving body as a function of time (Stage III Part VI, global stage 4; ADR-052).
 *
 * The correctives solve one pose at a time. On animation the contact solve amplifies the motion of the skin
 * (docs/deformation/TEMPORAL.md §9.1), so a correction solved afresh at every instant changes faster than the skin and
 * reads as jumps. `temporal: 'path-envelope'`, the default (src/core/path-envelope.ts, TEMPORAL.md §12), solves at whole
 * film frames only. A frame keeps its own correction, bit for bit, except at the vertices whose correction would have to
 * change faster than their budget; there the longer correction of a neighbouring frame is led in and out. The budget of a
 * vertex in a step from one frame to the next is
 *
 *  - 0.8 of the largest motion of the skin near it (within 50 mm: no correction measured is longer than 38 mm, so the
 *    other side of its contact is among it), and never more than 8 mm;
 *  - where the skin near it moves little or not at all, 0.25 mm, so that a correction that was led on is let go slowly
 *    instead of staying until this part of the body moves again;
 *  - in any case no more than 0.8 of the largest motion of the skin anywhere: a pose that is held changes nothing.
 *
 * The skin is posed at the time asked for; the correction is a displacement in the armature's space and is added to it. A
 * result depends on the poses of the track and on t alone, not on what was asked before. It can depend on a frame far away
 * (a leg that stands still keeps its way to an earlier contact), so the first call solves the whole track.
 *
 * Between two frames nothing is solved: the correction is the straight line between those of the two frames. Contact is what
 * the solver left at whole frames; where limbs pass each other inside one frame, the line can press them into each other
 * for an instant that no frame shows (§12.6).
 */
import type { KeyRange, KeyWeight } from '../../core/key-blend.js';
import { pathEnvelope, type EnvelopeFrame } from '../../core/path-envelope.js';
import { stableJson } from '../../core/generation/artifact.js';
import type { CorrectiveDiagnostics, DeformationConfig } from './contracts.js';
import type { PoseSpaceModel } from './correctives/pose-space.js';
import { deformPose, skinPose, type PreparedBody } from './deform.js';
import { configFingerprint, hashNumbers, poseFingerprint, sha256 } from './fingerprint.js';
import { motionNear } from './near-motion.js';
import { modelFingerprints } from './run.js';

/** Version of the way corrections are made over time; part of every fingerprint of a track that does. */
export const TEMPORAL_BLEND_VERSION = '3.0.0';

/**
 * The budgets of the path envelope (above): a share of the motion within `nearM` metres, a cap and the least a vertex may
 * change while the body moves (m). Written down before a whole track was run (TEMPORAL.md §12.3 and §12.8).
 */
export const PATH_ENVELOPE = { share: 0.8, capM: 0.008, nearM: 0.05, stillM: 0.00025 } as const;

/**
 * The poses of a whole motion. `first` and `last` are the motion's own ends (the shot), never those of the frames that
 * happen to be made: a frame rendered alone must have the neighbours it has in the film.
 */
export interface PoseTrack extends KeyRange {
  /** posed bone matrices at time t in frames; whole frames are the film's own poses, `t` between them for motion blur */
  bonesAt(t: number): ArrayLike<number>;
}

/** The arrays and reports are the caller's own: writing into them changes no other result. */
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
  /** 'path-envelope': vertices whose correction at this frame is not the solve's own, and the largest difference */
  envelope?: { raised: number; mostMm: number };
}

export interface TrackDeformer {
  at(t: number): TrackDeformation;
  /**
   * identity of the result at t: body, configuration, models, blend version, the pose at t and every pose of the track
   * that can shape it
   */
  fingerprintAt(t: number): string;
}

type Report = Pick<TrackKey, 'correctives' | 'outOfRange'>;

/** Every vertex's budget for the step from skin `a` to skin `b` (m). */
function stepBudgets(a: Float64Array, b: Float64Array): Float64Array {
  const { share, capM, nearM, stillM } = PATH_ENVELOPE;
  const near = motionNear(a, b, nearM, capM / share);
  const body = share * near.reduce((most, x) => Math.max(most, x), 0);
  return near.map((x) => Math.min(capM, body, Math.max(share * x, stillM)));
}

/**
 * Deforms a body along a track. With `config.temporal` = 'per-pose' the correctives run on the pose at t itself; with
 * 'path-envelope' they run once on every whole frame of the track that does not stand still, when the first result is asked
 * for, and the correction at t is made from those.
 */
export function trackDeformer(prepared: PreparedBody, config: DeformationConfig, track: PoseTrack, models: Readonly<Record<string, PoseSpaceModel>> = {}): TrackDeformer {
  const skinnedAt = (t: number): Float64Array => skinPose(prepared, config, track.bonesAt(t)).skinned;
  const solve = (t: number, skinned: Float64Array): Report & { correction: Float64Array } => {
    const d = deformPose(prepared, config, { name: `t${t}`, boneMatrices: track.bonesAt(t) }, models);
    return { correction: d.positions.map((x, i) => x - skinned[i]), correctives: d.correctives, outOfRange: d.outOfRange };
  };
  const reports = new Map<number, Report>();
  /** the skin at the last frame read; the envelope reads the track once and in order */
  let skin: { frame: number; at: Float64Array } | undefined;
  const skinOf = (f: number): Float64Array => (skin?.frame === f ? skin.at : (skin = { frame: f, at: skinnedAt(f) }).at);
  const envelope = pathEnvelope({
    first: track.first,
    last: track.last,
    budget: (f) => {
      const before = skinOf(f - 1);
      return stepBudgets(before, skinOf(f));
    },
    own: (f) => {
      const { correction, ...report } = solve(f, skinOf(f));
      reports.set(f, report);
      return correction;
    },
  });
  const keyOf = (frame: number, weight: number, e: EnvelopeFrame): TrackKey => ({
    frame,
    weight,
    ...structuredClone(reports.get(e.standsFor) as Report),
    envelope: { raised: e.raised, mostMm: e.most * 1000 },
  });
  let poses: string | undefined;
  /**
   * every pose of the track, in order: which of them shape a frame of the envelope depends on the solves, so all of them
   * count
   */
  const wholeTrack = (): string => (poses ??= sha256(stableJson(Array.from({ length: track.last - track.first + 1 }, (_, i) => hashNumbers(track.bonesAt(track.first + i))))));
  return {
    at(t) {
      const skinned = skinnedAt(t);
      if (config.temporal === 'per-pose') {
        const { correction, ...report } = solve(t, skinned);
        return { t, skinned, correction, positions: skinned.map((x, i) => x + correction[i]), keys: [{ frame: t, weight: 1, ...report }] };
      }
      if (!Number.isFinite(t)) throw new Error(`path envelope: the time must be a finite number of frames, got ${t}`);
      // before the first and after the last frame the correction is the one of that frame
      const inside = Math.min(track.last, Math.max(track.first, t));
      const f = Math.floor(inside),
        u = inside - f;
      const a = envelope(f),
        b = u > 0 ? envelope(f + 1) : undefined;
      const correction = b ? a.displacement.map((x, i) => (b.displacement[i] === x ? x : x + u * (b.displacement[i] - x))) : a.displacement;
      return { t, skinned, correction, positions: skinned.map((x, i) => x + correction[i]), keys: [keyOf(f, 1 - u, a), ...(b ? [keyOf(f + 1, u, b)] : [])] };
    },
    fingerprintAt(t) {
      const used = modelFingerprints(config, models);
      return sha256(
        stableJson({
          config: configFingerprint(config),
          temporal: config.temporal,
          pose: poseFingerprint(prepared.identity, config, track.bonesAt(t)),
          ...(config.temporal === 'path-envelope' ? { blend: TEMPORAL_BLEND_VERSION, envelope: PATH_ENVELOPE, at: t - track.first, track: wholeTrack() } : {}),
          ...(used ? { models: used } : {}),
        }),
      ).slice(0, 24);
    },
  };
}
