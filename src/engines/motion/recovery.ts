/**
 * Conservative recovery of a motion track from its motion QC findings (Stage III Part IV, global stage 4). Only
 * observable, local fixes, each recorded with its frames and magnitude:
 *
 * 1. `foot-relock`: frames of a planted foot flagged by `foot-slide` or `foot-drift` are re-solved with two-bone leg
 *    IK (ik.ts `solveTwoBone`, knee pole `kneePole`) to the plant's lock transform; on declared heel-strike or heel-off
 *    frames the foot keeps its roll and is moved so its loaded pivot (heel or ball) is back where the lock puts it. A
 *    frame where the IK does not bring the pivot closer to its lock is left as it was.
 * 2. `limit-clamp`: frames of a `joint-limit` finding get the flagged axis clamped into its range (anatomy.ts
 *    `limitsFor` with the same effective range and unwrapping as the check) through `setJoint`; the joint's other
 *    angles keep their measure. `setJoint` puts a limb joint's rotation on its first bone (twist segments reset, the
 *    twist sum kept) and spreads a chain's (spine, neck) evenly over its bones.
 * 3. `pop-smooth`: a `pose-pop` finding of one or two frames (a single-frame spike shows as the change into the frame
 *    and the change out of it) gets the popping bone's rotation at the spike frame replaced by the halfway slerp of its
 *    two neighbours: a 3-frame window, nothing wider. Longer pops and pops at the track's ends are left alone.
 *
 * Guard (do no harm): an edit that would worsen anything the track constrains at that frame (a planted foot's drift
 * from its lock, an attached object's deviation from its carrier, a geometric contact's gap) by more than
 * {@link RECOVERY_GUARD_MM}, or push a foot below its surface past the penetration warning, is not applied and is
 * reported as skipped with the reason; a re-lock is not judged on its own foot's drift at that frame. Without the
 * guard, smoothing a knee pop on a planted leg trades a 20° pop for a 3 cm foot skate (seen on the locomotion
 * generator's walk).
 *
 * Re-lock edges (recovery 1.1.0): a re-lock is judged on its own foot where a run of re-locked frames meets a frame
 * of the same plant that it leaves as it was. If the foot would slide there by more than the slide warning threshold
 * and by more than {@link RECOVERY_GUARD_MM} beyond its slide before, the whole run is put back and its frames are
 * reported as left, with the slide. A foot that creeps off its lock and cannot be re-locked on the later frames (they
 * would push it into the floor) otherwise takes the whole creep in one step: on the e2e-03 walk the slide into frame
 * 16 went from 1.8 to 6.7 mm/frame and the one into frame 45 from 2.9 to 8.5 mm/frame, two errors the input did not
 * have (docs/motion/README.md). A run whose edges stay within that bound, or that has no such edge (it reaches both
 * ends of its plant), is applied as in 1.0.0.
 *
 * Re-lock net (recovery 1.2.0): a run whose edge fails that bound is still applied when it removes more slide than
 * its edges add: over the slides it changes (into its first frame, between its frames, into the frame after it), the
 * slide it takes away exceeds the slide it adds by more than {@link RECOVERY_GUARD_MM}, and the worst of those slides
 * falls, so the largest slide there and its severity can only go down (a smaller slide finding the edge step makes is
 * reported as introduced). 1.1.0 judged the edge alone and kept a 6 mm/frame slide error whose re-lock leaves a
 * 2.5 mm/frame warning at its edge (the edge went from 0.5 to 2.5 mm/frame).
 *
 * Order: pops, then limits, then feet (the re-lock comes last). Nothing outside the flagged frames is changed, and
 * nothing else is fixed: penetration, root speed, contacts, attachments, objects and stages are
 * reported as skipped with the reason. Motion QC is re-run on the result; an action is `resolved` only when the re-run
 * reports none of the findings it addressed (same check, joint, object and axis over the finding's frames or the frames
 * the action changed plus the next one, so a pop that only moved by a frame counts as not fixed), and findings the
 * re-run reports that the input QC did not are listed as `introduced` (a fix can cost something elsewhere: a re-locked
 * leg past a joint limit).
 *
 * Deterministic: findings are processed in their sorted order; no randomness, no clocks.
 */
import { DEG, add, clamp, dist, qAngle, qConj, qMul, qSlerp, sub, xApply, type Q, type V3, type Xform } from './math.js';
import { clonePose, hasJoint, jointBone, worldTransforms, type CanonicalJoint, type MotionPose, type Side, type Skeleton } from './skeleton.js';
import { effectiveRange, jointAxes, limitsFor, measureJoint, setJoint, unwrapInto } from './anatomy.js';
import { kneePole, solveTwoBone } from './ik.js';
import { footSoles } from './balance.js';
import { attachedPose, type MotionTrack } from './track.js';
import { penetrationOf } from '../character/index.js';
import {
  MOTION_QC_THRESHOLDS,
  compareFindings,
  contactGapMm,
  footLowestZ,
  footPivots,
  motionQc,
  pivotRule,
  plantAt,
  plantDrift,
  plantSlide,
  poseDeviation,
  type MotionQcOptions,
  type MotionQcResult,
  type QcFinding,
} from './qc.js';

/** Version of the recovery rules (1.1.0: the re-lock edge check; 1.2.0: a run that removes more slide than its edge adds is kept; see the header). */
export const MOTION_RECOVERY_VERSION = '1.2.0';

/**
 * How much (mm) a recovery edit may worsen anything the track constrains at that frame: a planted foot's drift from
 * its lock, an attached object's deviation from where its bone carries it, a geometric contact's gap. A re-lock is not
 * judged on its own foot. An edit beyond it is not applied (reported as skipped).
 */
export const RECOVERY_GUARD_MM = 0.5;

export type RecoveryKind = 'foot-relock' | 'limit-clamp' | 'pop-smooth';
export const RECOVERY_KINDS: readonly RecoveryKind[] = ['foot-relock', 'limit-clamp', 'pop-smooth'];

export interface RecoveryAction {
  kind: RecoveryKind;
  /** first and last frame (inclusive) the action changed */
  frames: [number, number];
  /** foot joint (foot-relock), canonical joint (limit-clamp) or bone name (pop-smooth) */
  joint: string;
  /** largest change made: how far the foot's loaded pivot moved (mm) or how far the angle / bone turned (degrees) */
  magnitude: number;
  unit: 'mm' | 'deg';
  detail: string;
  /** the findings of the input QC this action addresses */
  addresses: QcFinding[];
  /** true only when the re-run QC reports none of the addressed findings any more (see the header for the matching) */
  resolved: boolean;
}

export interface RecoveryOptions extends MotionQcOptions {
  /** fixes to apply (default all) */
  fixes?: readonly RecoveryKind[];
}

export interface RecoveryResult {
  /** the recovered track (a copy; the input is not changed) */
  track: MotionTrack;
  actions: RecoveryAction[];
  /** every finding of the re-run QC */
  remaining: QcFinding[];
  /** findings of the re-run that the input QC did not report */
  introduced: QcFinding[];
  /** findings recovery did not act on, with the reason */
  skipped: Array<{ finding: QcFinding; reason: string }>;
  /** the re-run QC */
  qc: MotionQcResult;
}

/** Same check, joint, object and axis, overlapping frames. */
export const sameFinding = (a: QcFinding, b: QcFinding): boolean =>
  a.check === b.check && a.joint === b.joint && a.object === b.object && a.axis === b.axis && a.frames[0] <= b.frames[1] && b.frames[0] <= a.frames[1];

const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;

const NOT_RECOVERED: Readonly<Record<string, string>> = {
  'track-structure': 'not recovered: the track data is inconsistent; fix the generator',
  'foot-slide-unchecked': 'information only',
  'foot-penetration': 'not recovered: lifting a foot changes the leg and the plant; fix the generator or the plant ground',
  'root-speed': 'not recovered: the root path is the generator’s; retiming it is not a local fix',
  'contact-gap': 'not recovered: moving a hand or an object to close a gap changes the interaction; fix the generator',
  'contact-unmeasurable': 'not recovered: the track does not provide what the contact claims',
  attachment: 'not recovered: an attachment that does not hold is a generator defect',
  'unsupported-object': 'not recovered: placing an object on a support is a scene decision',
  'object-moves-by-itself': 'not recovered: an object moved without a cause is a generator defect',
  'required-stage': 'not recovered: a stage that did not happen cannot be fixed by editing poses',
  'optional-stage': 'not recovered: a stage that did not happen cannot be fixed by editing poses',
};

const frameRuns = (frames: readonly number[]): Array<[number, number]> => {
  const s = [...new Set(frames)].sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  for (const f of s) {
    const lastRun = out[out.length - 1];
    if (lastRun && f === lastRun[1] + 1) lastRun[1] = f;
    else out.push([f, f]);
  }
  return out;
};

/**
 * Apply the conservative fixes for the findings of `qc` (the QC of `track` with the same options) and re-run motion
 * QC on the result. The input track is not changed.
 */
export function recoverTrack(skel: Skeleton, track: MotionTrack, qc: MotionQcResult, opts: RecoveryOptions = {}): RecoveryResult {
  const fixes = new Set<RecoveryKind>(opts.fixes ?? RECOVERY_KINDS);
  const out: MotionTrack = { ...structuredClone({ ...track, frames: [] }), frames: track.frames.map(clonePose) };
  const n = out.frames.length;
  const axes = opts.axes ?? jointAxes(skel);
  const findings = [...qc.findings].sort(compareFindings);
  const actions: Omit<RecoveryAction, 'resolved'>[] = [];
  const skipped: Array<{ finding: QcFinding; reason: string }> = [];
  const skip = (finding: QcFinding, reason: string): void => {
    skipped.push({ finding, reason });
  };
  // a track that does not fit the skeleton is not edited at all (the QC stopped at it too)
  const fatal = !skel.validation.ok || track.skeleton.bones !== skel.bones.length || n === 0 || !(track.fps > 0) || track.frames.some((p) => p.local.length !== skel.bones.length);
  const handled = new Set<QcFinding>();
  /** a finding's frames clipped to the track */
  const span = (f: QcFinding): [number, number] => [Math.max(0, f.frames[0]), Math.min(n - 1, f.frames[1])];
  const th = { ...MOTION_QC_THRESHOLDS, ...opts.thresholds };
  const floor = opts.floor ?? 0;
  const soles = opts.soles ?? (opts.restGround !== undefined ? footSoles(skel, opts.restGround) : undefined);
  const objects = new Map(track.objects.map((o) => [o.id, o]));

  /**
   * What the track constrains at frame f, measured (mm): a planted foot's drift from its lock, an attached object's
   * deviation from where its bone carries it, a geometric contact's gap. `except` leaves out one foot's plant and
   * contacts (the foot being re-locked).
   */
  const constrained = (world: readonly Xform[], f: number, except?: Side): Array<{ what: string; mm: number }> => {
    const list: Array<{ what: string; mm: number }> = [];
    for (const s of ['L', 'R'] as const) {
      const plant = s === except ? undefined : plantAt(track.plants, s, f);
      if (plant) list.push({ what: `planted foot.${s} (drift from its lock)`, mm: plantDrift(world[jointBone(skel, `foot.${s}`)], plant, pivotRule(plant, f), footPivots(skel, s, soles)) * 1000 });
    }
    for (const at of track.attachments) {
      const o = objects.get(at.object);
      if (!o || o.poses.length !== n || f < at.frames[0] || f > at.frames[1] || !(at.bone >= 0 && at.bone < world.length)) continue;
      list.push({ what: `${at.object} attached to ${skel.bones[at.bone]}`, mm: poseDeviation(o.shape, attachedPose(world[at.bone], at.offset), o.poses[f]) * 1000 });
    }
    for (const c of track.contacts) {
      if (c.kind !== 'geometric-contact' || f < c.frames[0] || f > c.frames[1] || !hasJoint(skel, c.joint)) continue;
      if (except && (c.joint === `foot.${except}` || c.joint === `toes.${except}`)) continue;
      const o = objects.get(c.target);
      const plane = !o && (c.target === 'floor' || c.target === 'ground');
      if (!plane && (!o || o.poses.length !== n)) continue;
      list.push({ what: `contact ${c.id} (${c.joint} gap)`, mm: contactGapMm(skel, world, c.joint, plane ? null : { shape: o!.shape, pose: o!.poses[f] }, floor, th.contactSkinMm, soles) });
    }
    return list;
  };
  /** Why an edited pose may not replace the current one at frame f (it makes a constraint worse); null when it may. */
  const guard = (before: MotionPose, after: MotionPose, f: number, except?: Side): string | null => {
    const wb = worldTransforms(skel, before),
      wa = worldTransforms(skel, after);
    const cb = constrained(wb, f, except),
      ca = constrained(wa, f, except);
    for (let i = 0; i < cb.length; i++) if (ca[i].mm > cb[i].mm + RECOVERY_GUARD_MM) return `it would worsen ${cb[i].what} from ${cb[i].mm.toFixed(1)} to ${ca[i].mm.toFixed(1)} mm`;
    for (const s of ['L', 'R'] as const) {
      const plant = plantAt(track.plants, s, f);
      const surface = plant ? plant.ground : floor;
      const [db, da] = penetrationOf([footLowestZ(skel, wb, s, soles), footLowestZ(skel, wa, s, soles)], [surface, surface]).map((m) => m * 1000);
      if (da > Math.max(db, th.penetrationWarnMm) + 1e-6) return `it would push foot.${s} ${da.toFixed(1)} mm below its surface`;
    }
    return null;
  };

  if (!fatal) {
    // 1. pops: halfway slerp of the two neighbours at the spike frame
    for (const f of findings.filter((x) => x.check === 'pose-pop')) {
      handled.add(f);
      if (!fixes.has('pop-smooth')) {
        skip(f, 'pop-smooth not requested');
        continue;
      }
      const b = f.joint !== undefined ? skel.index.get(f.joint) : undefined;
      const [a, e] = f.frames;
      if (b === undefined) skip(f, `bone ${f.joint} is not in the skeleton`);
      else if (e - a > 1) skip(f, `pop over ${e - a + 1} frames: wider than a 3-frame window can smooth`);
      else if (a < 1 || a + 1 >= n) skip(f, 'pop at the end of the track: no neighbour on one side');
      else {
        const before = out.frames[a].local[b];
        const next = qSlerp(out.frames[a - 1].local[b], out.frames[a + 1].local[b], 0.5);
        const q: Q = next[0] < 0 ? [-next[0], -next[1], -next[2], -next[3]] : next;
        const trial = clonePose(out.frames[a]);
        trial.local[b] = q;
        const blocked = guard(out.frames[a], trial, a);
        if (blocked) {
          skip(f, `pop not smoothed: ${blocked}`);
          continue;
        }
        out.frames[a] = trial;
        const turned = qAngle(qMul(qConj(before), q)) / DEG;
        actions.push({
          kind: 'pop-smooth',
          frames: [a, a],
          joint: f.joint!,
          magnitude: r4(turned),
          unit: 'deg',
          detail: `bone ${f.joint} at frame ${a} set halfway between frames ${a - 1} and ${a + 1} (turned ${turned.toFixed(1)}°)`,
          addresses: [f],
        });
      }
    }

    // 2. joint limits: clamp the flagged axis into its range on the flagged frames
    for (const f of findings.filter((x) => x.check === 'joint-limit')) {
      handled.add(f);
      if (!fixes.has('limit-clamp')) {
        skip(f, 'limit-clamp not requested');
        continue;
      }
      const ax = f.joint !== undefined ? axes.get(f.joint as CanonicalJoint) : undefined;
      if (!ax || !f.axis) {
        skip(f, `joint ${f.joint} has no anatomical axes`);
        continue;
      }
      const axis = f.axis;
      const changed: number[] = [];
      const blocked: string[] = [];
      let magnitude = 0;
      let peakRange: readonly [number, number] = limitsFor(ax)[axis];
      const [a0, e0] = span(f);
      for (let fr = a0; fr <= e0; fr++) {
        const pose = out.frames[fr];
        const m = measureJoint(skel, worldTransforms(skel, pose), ax);
        const range = effectiveRange(ax, axis, limitsFor(ax)[axis], m);
        const v = unwrapInto(m[axis], range);
        const target = clamp(v, range[0], range[1]);
        if (Math.abs(target - v) < 1e-9) continue;
        const trial = clonePose(pose);
        setJoint(skel, trial, ax, { ...m, [axis]: target });
        const why = guard(pose, trial, fr);
        if (why) {
          blocked.push(`frame ${fr}: ${why}`);
          continue;
        }
        out.frames[fr] = trial;
        changed.push(fr);
        if (Math.abs(target - v) > magnitude) {
          magnitude = Math.abs(target - v);
          peakRange = range;
        }
      }
      if (!changed.length) {
        skip(f, blocked.length ? `not clamped: ${blocked.join('; ')}` : 'no frame of the range is outside the limit any more');
        continue;
      }
      for (const [a, e] of frameRuns(changed))
        actions.push({
          kind: 'limit-clamp',
          frames: [a, e],
          joint: f.joint!,
          magnitude: r4(magnitude),
          unit: 'deg',
          detail: `${f.joint} ${axis} clamped into its range on ${e - a + 1} frame(s), up to ${magnitude.toFixed(1)}° (range ${peakRange[0].toFixed(0)}–${peakRange[1].toFixed(0)}° at the largest clamp)${blocked.length ? `; not clamped: ${blocked.join('; ')}` : ''}`,
          addresses: [f],
        });
    }

    // 3. feet: re-lock the flagged frames of each planted foot
    for (const side of ['L', 'R'] as const) {
      const joint = `foot.${side}`;
      const flagged = findings.filter((x) => (x.check === 'foot-slide' || x.check === 'foot-drift') && x.joint === joint);
      for (const f of flagged) handled.add(f);
      if (!flagged.length) continue;
      if (!fixes.has('foot-relock')) {
        for (const f of flagged) skip(f, 'foot-relock not requested');
        continue;
      }
      const fb = jointBone(skel, `foot.${side}`);
      const pv = footPivots(skel, side, soles);
      const frames = frameRuns(
        flagged.flatMap((x) => {
          const [a, e] = span(x);
          return Array.from({ length: Math.max(0, e - a + 1) }, (_, i) => a + i);
        }),
      );
      const changed: number[] = [];
      /** frames left as they were, and why */
      const left = new Map<number, string>();
      /** per re-locked frame: its pose before the re-lock (to put a rejected run back) and what the re-lock did (mm) */
      const relocked = new Map<number, { before: MotionPose; moved: number; after: number; shortfall: number }>();
      for (const [a, e] of frames)
        for (let fr = a; fr <= e; fr++) {
          const plant = plantAt(out.plants, side, fr);
          if (!plant) continue;
          const rule = pivotRule(plant, fr);
          const pose = out.frames[fr];
          const w0 = worldTransforms(skel, pose);
          const cur = w0[fb];
          const before = plantDrift(cur, plant, rule, pv);
          // already back on its lock (an earlier fix, or the slide was into this frame from a displaced one)
          if (before * 1000 <= RECOVERY_GUARD_MM) {
            left.set(fr, `already within ${RECOVERY_GUARD_MM} mm of the lock`);
            continue;
          }
          const target: Xform = rule === 'either' ? plant.lock : moveToLock(cur, plant.lock, rule === 'heel' ? pv.heel : pv.ball);
          const trial: MotionPose = clonePose(pose);
          const res = solveTwoBone(skel, trial, 'leg', side, { position: target.t, orientation: target.q, pole: kneePole(skel, side, target, axes) }, axes);
          const after = plantDrift(worldTransforms(skel, trial)[fb], plant, rule, pv);
          if (!(after < before - 1e-7)) {
            left.set(fr, 'leg IK did not bring the foot closer to its lock');
            continue;
          }
          const why = guard(pose, trial, fr, side);
          if (why) {
            left.set(fr, `re-lock not applied: ${why}`);
            continue;
          }
          out.frames[fr] = trial;
          changed.push(fr);
          const pivotMoved = Math.max(
            ...(rule === 'heel' ? [pv.heel] : rule === 'ball' ? [pv.ball] : [pv.heel, pv.ball]).map((p) => dist(xApply(cur, p), xApply(worldTransforms(skel, trial)[fb], p))),
          );
          relocked.set(fr, { before: pose, moved: pivotMoved * 1000, after: after * 1000, shortfall: res.shortfall * 1000 });
        }
      // 1.1.0: the slide where a re-locked run meets a frame it leaves as it was. A foot that creeps off its lock
      // re-locked on its flagged frames only would take the whole creep in one step into the next frame (a skate the
      // input did not have), so a run that makes that step slide more than the warning threshold and more than
      // before (beyond the guard) is put back as it was, whole, unless it removes more slide than it adds (1.2.0).
      const slideAt = (f: number, poseAt: (g: number) => MotionPose): number | null => {
        const plant = plantAt(out.plants, side, f);
        // measured as the QC measures it: inside one plant, not into its first frame, not on unchecked heel frames
        if (!plant || f <= plant.frames[0] || f >= n) return null;
        const rule = pivotRule(plant, f);
        if (rule === 'heel' && !pv.soles) return null;
        return plantSlide(worldTransforms(skel, poseAt(f - 1))[fb], worldTransforms(skel, poseAt(f))[fb], rule, pv) * 1000;
      };
      const asBefore = (g: number): MotionPose => relocked.get(g)?.before ?? out.frames[g];
      const asNow = (g: number): MotionPose => out.frames[g];
      /** per kept run (by its first frame): the edge it kept despite the 1.1.0 bound (1.2.0), for the action's detail */
      const netKept = new Map<number, string>();
      for (const [a, e] of frameRuns(changed)) {
        let edge: { b: number; was: number; now: number } | null = null;
        for (const b of [a, e + 1]) {
          const was = slideAt(b, asBefore),
            now = slideAt(b, asNow);
          if (was === null || now === null || now <= Math.max(was + RECOVERY_GUARD_MM, th.slideWarnMm)) continue;
          edge = { b, was, now };
          break;
        }
        if (!edge) continue;
        // 1.2.0: weigh the edge step against what the run removes. Every slide the run changes is in [a, e + 1]
        // (into a from the untouched a − 1, between re-locked frames, into the untouched e + 1)
        let removed = 0,
          added = 0,
          worstWas = 0,
          worstNow = 0;
        for (let g = a; g <= e + 1; g++) {
          const was = slideAt(g, asBefore),
            now = slideAt(g, asNow);
          if (was === null || now === null) continue;
          removed += Math.max(0, was - now);
          added += Math.max(0, now - was);
          worstWas = Math.max(worstWas, was);
          worstNow = Math.max(worstNow, now);
        }
        const net = `removes ${removed.toFixed(1)} mm/frame of slide over frames ${a}–${e + 1} and adds ${added.toFixed(1)}, worst slide there ${worstWas.toFixed(1)} → ${worstNow.toFixed(1)} mm/frame`;
        if (removed > added + RECOVERY_GUARD_MM && worstNow < worstWas) {
          netKept.set(a, `applied although foot.${side} slides ${edge.now.toFixed(1)} mm/frame (${edge.was.toFixed(1)} before) between frames ${edge.b - 1} and ${edge.b}: the re-lock ${net}`);
          continue;
        }
        const why = `re-lock not applied: foot.${side} would slide ${edge.now.toFixed(1)} mm/frame (${edge.was.toFixed(1)} before) between frames ${edge.b - 1} and ${edge.b}, where the re-locked frames ${a === e ? a : `${a}–${e}`} meet a frame left as it was (the re-lock ${net})`;
        for (let g = a; g <= e; g++) {
          out.frames[g] = relocked.get(g)!.before;
          relocked.delete(g);
          left.set(g, why);
        }
      }
      changed.splice(0, changed.length, ...changed.filter((g) => relocked.has(g)));
      let magnitude = 0,
        residual = 0,
        shortfall = 0;
      for (const fr of changed) {
        const x = relocked.get(fr)!;
        magnitude = Math.max(magnitude, x.moved);
        residual = Math.max(residual, x.after);
        shortfall = Math.max(shortfall, x.shortfall);
      }
      /** why the frames of a range were left as they were, grouped by reason */
      const whyLeft = (a: number, e: number): string => {
        const by = new Map<string, number[]>();
        for (let fr = a; fr <= e; fr++) {
          const r = left.get(fr);
          if (r) by.set(r, [...(by.get(r) ?? []), fr]);
        }
        return [...by].map(([r, fs]) => `${fs.length === 1 ? `frame ${fs[0]}` : `${fs.length} frames (${fs[0]}–${fs[fs.length - 1]})`} ${r}`).join('; ');
      };
      if (!changed.length) {
        for (const f of flagged) skip(f, `foot.${side} not re-locked: ${whyLeft(...span(f))}`);
        continue;
      }
      for (const [a, e] of frameRuns(changed))
        actions.push({
          kind: 'foot-relock',
          frames: [a, e],
          joint,
          magnitude: r4(magnitude),
          unit: 'mm',
          detail: `foot.${side} re-locked with leg IK on ${e - a + 1} frame(s): pivot moved up to ${magnitude.toFixed(1)} mm, left up to ${residual.toFixed(2)} mm from its lock (IK shortfall ${shortfall.toFixed(2)} mm)${netKept.has(a) ? `; ${netKept.get(a)}` : ''}${whyLeft(a, e) ? `; left as they were: ${whyLeft(a, e)}` : ''}`,
          addresses: flagged.filter((x) => x.frames[0] <= e && a <= x.frames[1]),
        });
      const covered = new Set(actions.filter((x) => x.kind === 'foot-relock' && x.joint === joint).flatMap((x) => x.addresses));
      for (const f of flagged) if (!covered.has(f)) skip(f, `foot.${side} not re-locked: ${whyLeft(...span(f))}`);
    }
  }

  for (const f of findings) if (!handled.has(f)) skip(f, fatal ? NOT_RECOVERED['track-structure'] : (NOT_RECOVERED[f.check] ?? 'no recovery for this check'));

  const rerun = motionQc(skel, out, opts);
  // an addressed finding is still there when the re-run reports the same check on the same joint/object/axis over its
  // frames or over the frames the action changed plus the next one (frame-to-frame measures at e + 1 depend on frame e):
  // a pop that only moved by a frame is not fixed
  const still = (f: QcFinding, a: Omit<RecoveryAction, 'resolved'>): boolean => {
    const span: QcFinding = { ...f, frames: [Math.min(f.frames[0], a.frames[0]), Math.max(f.frames[1], a.frames[1] + 1)] };
    return rerun.findings.some((g) => sameFinding(span, g));
  };
  const done: RecoveryAction[] = actions.map((a) => ({ ...a, resolved: a.addresses.every((f) => !still(f, a)) }));
  const introduced = rerun.findings.filter((g) => !findings.some((f) => sameFinding(f, g)));
  return { track: out, actions: done, remaining: rerun.findings, introduced, skipped, qc: rerun };
}

/** A foot transform with the current roll, translated so a pivot (foot-bone frame) sits where the lock puts it. */
function moveToLock(cur: Xform, lock: Xform, pivot: V3): Xform {
  return { q: cur.q, t: add(cur.t, sub(xApply(lock, pivot), xApply(cur, pivot))) };
}
