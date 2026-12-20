/**
 * Retargeting of the motion engine (Stage III Part IV, G3; global stage 4): a pose of one validated skeleton carried
 * onto another through the canonical joints of both skeletons' explicit mappings. Bone names never matter; a renamed
 * rig works through its own mapping and a rig without one is refused.
 *
 * Method. For every canonical joint both skeletons map, each target bone of the joint's chain takes the world-space
 * rotation delta (posed world rotation × rest world rotation⁻¹, the root's placement included) of the source bone at
 * the same place in the chain, applied to its own rest rotation: targetWorld = delta · restWorldTarget. Bones are
 * processed parents before children and converted back to local basis rotations against the target's already posed
 * parent, so every transferred bone's world rotation is exact whatever happens above it. A segment's world direction
 * thus moves from its rest direction exactly as the source segment moves from its rest, and anatomical joint angles
 * (anatomy.ts) carry over unchanged between skeletons whose rest orientations match.
 *
 * - Chains of equal length transfer bone for bone. Chains of different length (a 5-bone spine onto a 3-bone one) are
 *   resampled by rest length: each chain is parameterised 0–1 along its bones (head to the next bone's head; the last
 *   bone to the head of the first mapped canonical child, so the spine runs to the neck, else its own length), and
 *   each target bone takes the source delta at its own mid-length, interpolated (slerp) between the deltas of the two
 *   source bones whose mid-lengths enclose it. A bent chain keeps its overall curve (the fixture's 5-bone spine bent
 *   30° onto 3 bones: the neck lands within ~2 mm, bone-count resampling missed by 24 mm); such chains are listed in
 *   the report.
 * - Target bones no transferred joint maps keep their rest basis (identity). With an identity basis a bone's world
 *   delta is its parent's, so helper bones between mapped joints (MakeHuman's metacarpals, an armature root above the
 *   pelvis) follow their parent rigidly, and the mapped joints below them still get their own exact world rotation;
 *   only their positions follow the target's rest offsets. Leaf helpers (face, other toes) stay at rest.
 * - Optional joints only one skeleton maps are skipped and listed; source bones outside the transferred joints that
 *   carry a rotation are reported (their motion is not transferred), never dropped silently.
 * - The transfer is relative to each rest pose: where the rest poses differ (an A-pose source, a T-pose target) the
 *   target keeps the difference. Joints whose rest segment directions differ by more than REST_MISMATCH_DEG are
 *   reported; the retarget is not refused for it.
 *
 * Root motion. The root keeps its rotation (heading included). Its translation is chosen so that the target's pelvis
 * joint follows the source pelvis joint's path scaled by `scale` = target leg length ÷ source leg length (hip joint
 * height of the rest pose, `validation.measures.legLength`): horizontally about `origin`, vertically about `floor`.
 * For a uniformly scaled copy of a skeleton this is exactly the root translation scaled. `feetOnGround` then moves
 * the root vertically so the target's lowest foot joint is as high above its standing height as the source's
 * (scaled), which keeps planted feet on the floor across different leg proportions.
 *
 * Refusal. A source or target skeleton whose validation failed, a required joint either mapping lacks, a leg length
 * that is not a plausible hip height, or a malformed pose makes retargetPose and retargetClip throw with every reason
 * listed; retargetReport gives the same reasons as a report with ok: false, without throwing.
 */
import { DEG, clamp, dist, dot, qAngle, qConj, qMul, qNormalize, qRotate, qSlerp, sub, xMul, type Q, type V3, type Xform } from './math.js';
import { segmentDirection } from './anatomy.js';
import { CANONICAL_JOINTS, CANONICAL_PARENT, REQUIRED_JOINTS, jointBone, lowestFootJoint, worldTransforms, type CanonicalJoint, type MotionPose, type Skeleton } from './skeleton.js';

export interface RetargetOptions {
  /** world height of the floor the source motion stands on (default 0): vertical root motion scales about it */
  floor?: number;
  /** horizontal point (x, y) root motion scales about (default the world origin) */
  origin?: readonly [number, number];
  /** move the target root vertically so its lowest foot joint keeps the source's height above standing (scaled) */
  feetOnGround?: boolean;
  /** root translation scale; default target leg length ÷ source leg length */
  rootScale?: number;
}

export interface RetargetReport {
  /** false when the retarget was refused; `issues` then says why */
  ok: boolean;
  /** canonical joints transferred (mapped in both skeletons), in canonical order */
  mappedJoints: CanonicalJoint[];
  /** required joints a skeleton does not map, as "source:hand.L" / "target:hand.L" (any entry: refused) */
  unmappedRequired: string[];
  /** optional joints only one skeleton maps, as "<skeleton that lacks it>:<joint>" (not transferred) */
  skippedJoints: string[];
  /** transferred joints whose chains differ in bone count (rotations resampled along the chain) */
  resampledChains: CanonicalJoint[];
  /** target bones above or between transferred joints that no joint maps: kept at rest basis, following their parent rigidly */
  restHelpers: string[];
  /** root translation scale (target leg length ÷ source leg length unless given) */
  scale: number;
  /** vertical root correction made by feetOnGround, metres (a clip: the largest in magnitude); 0 when off */
  groundCorrection: number;
  /** every reason for a refusal, and every non-blocking loss (skipped joints, resampled chains, rotations not carried) */
  issues: string[];
}

export interface RetargetResult {
  pose: MotionPose;
  report: RetargetReport;
}

/**
 * Plausible ratio of the hip joint height of a rest pose standing on z = 0 to the leg's thigh + shin length (the ankle
 * height and the hip's slant make it a little above 1; the CC0 fixture reads 1.08). Outside it the rest pose does not
 * stand on z = 0 and the leg length is not a leg length, so the root scale would be wrong: refused.
 */
export const LEG_LENGTH_RATIO_RANGE: readonly [number, number] = [0.95, 1.3];

/** A source bone basis rotated by more than this (radians) counts as carrying motion. */
export const ROTATION_EPSILON = 1e-6;

/**
 * Rest segment directions (anatomy.ts segmentDirection) of a transferred joint further apart than this, degrees, are
 * reported: rotations transfer relative to each rest pose, so a T-pose target keeps its difference from an A-pose source.
 */
export const REST_MISMATCH_DEG = 10;

interface Take {
  a: number;
  b: number;
  f: number;
}

interface Plan {
  report: RetargetReport;
  /** per target bone: the source bones (and slerp fraction) whose world delta it takes; null keeps the rest basis */
  take: Array<Take | null>;
  /** source bones in a transferred chain */
  carried: Uint8Array;
  /** source bones with a transferred bone below them */
  above: Uint8Array;
  pelvisS: number;
  pelvisT: number;
  restLowS: number;
  restLowT: number;
  floor: number;
  origin: readonly [number, number];
  feetOnGround: boolean;
}

/** The joint is mapped to bones that all exist (works on refused skeletons too, whose `joints` is empty). */
function mapsJoint(skel: Skeleton, j: CanonicalJoint): boolean {
  const bones = skel.mapping[j];
  return !!bones && bones.length > 0 && bones.every((b) => skel.index.has(b));
}

const listed = (xs: readonly string[], max = 8): string => `${xs.slice(0, max).join(', ')}${xs.length > max ? `, … (${xs.length} in all)` : ''}`;

/**
 * Mid-length of each bone of a joint's chain as a fraction 0–1 of the chain's rest length: bones run head to the next
 * bone's head, the last one to the head of the first canonical child both skeletons map (else its own length).
 */
function chainMids(skel: Skeleton, j: CanonicalJoint, transferred: ReadonlySet<CanonicalJoint>): number[] {
  const bones = skel.joints.get(j)!;
  const child = CANONICAL_JOINTS.find((c) => CANONICAL_PARENT[c] === j && transferred.has(c));
  const end = (i: number): number =>
    i + 1 < bones.length
      ? dist(skel.restWorld[bones[i]].t, skel.restWorld[bones[i + 1]].t)
      : child
        ? dist(skel.restWorld[bones[i]].t, skel.restWorld[jointBone(skel, child)].t)
        : skel.lengths[bones[i]];
  const lens = bones.map((_, i) => end(i));
  const total = lens.reduce((a, b) => a + b, 0);
  if (!(total > 1e-9)) return bones.map((_, i) => (i + 0.5) / bones.length);
  let c = 0;
  return lens.map((l) => {
    const mid = (c + l / 2) / total;
    c += l;
    return mid;
  });
}

function ancestorFlags(skel: Skeleton, marked: Uint8Array): Uint8Array {
  const out = new Uint8Array(skel.bones.length);
  for (let b = 0; b < skel.bones.length; b++) if (marked[b]) for (let x = skel.parents[b]; x >= 0 && !out[x]; x = skel.parents[x]) out[x] = 1;
  return out;
}

function makePlan(source: Skeleton, target: Skeleton, opts: RetargetOptions): Plan {
  const issues: string[] = [];
  const errors: string[] = [];
  for (const [side, skel] of [
    ['source', source],
    ['target', target],
  ] as const) {
    if (!skel.validation.ok) {
      const errs = skel.validation.issues.filter((i) => i.severity === 'error');
      errors.push(`${side} skeleton failed validation (${errs.length} error${errs.length === 1 ? '' : 's'})`);
      for (const e of errs) errors.push(`${side}: [${e.code}] ${e.message}`);
    }
  }
  const unmappedRequired: string[] = [];
  for (const j of REQUIRED_JOINTS) for (const side of ['source', 'target'] as const) if (!mapsJoint(side === 'source' ? source : target, j)) unmappedRequired.push(`${side}:${j}`);
  if (unmappedRequired.length) errors.push(`required joints not mapped: ${unmappedRequired.join(', ')}`);

  const mappedJoints: CanonicalJoint[] = [];
  const skippedJoints: string[] = [];
  for (const j of CANONICAL_JOINTS) {
    const s = mapsJoint(source, j),
      t = mapsJoint(target, j);
    if (s && t) mappedJoints.push(j);
    else if (s !== t && !REQUIRED_JOINTS.includes(j)) skippedJoints.push(`${s ? 'target' : 'source'}:${j}`);
  }
  const lackT = skippedJoints.filter((x) => x.startsWith('target:')).map((x) => x.slice(7));
  const lackS = skippedJoints.filter((x) => x.startsWith('source:')).map((x) => x.slice(7));
  if (lackT.length) issues.push(`optional joints the target does not map are not transferred: ${lackT.join(', ')}`);
  if (lackS.length) issues.push(`optional joints the source does not map keep their rest basis on the target: ${lackS.join(', ')}`);

  // root scale from the leg lengths, unless the caller gives one; a leg length that is not a hip height is refused
  let scale = NaN;
  if (opts.rootScale !== undefined) {
    if (!(Number.isFinite(opts.rootScale) && opts.rootScale > 0)) errors.push(`rootScale ${opts.rootScale} is not a positive finite number`);
    else {
      scale = opts.rootScale;
      issues.push(`root scale ${scale} given by the caller (leg lengths not used)`);
    }
  } else if (source.validation.ok && target.validation.ok) {
    const legs: number[] = [];
    for (const [side, skel] of [
      ['source', source],
      ['target', target],
    ] as const) {
      const m = skel.validation.measures;
      if (!m) {
        errors.push(`${side} skeleton has no proportion measures: no leg length for the root scale`);
        continue;
      }
      const ratio = m.legLength / (m.thigh + m.shin);
      if (!(m.legLength > 0) || !(ratio >= LEG_LENGTH_RATIO_RANGE[0] && ratio <= LEG_LENGTH_RATIO_RANGE[1]))
        errors.push(
          `${side} leg length ${m.legLength.toFixed(4)} m is not a hip height: it is ${ratio.toFixed(3)} × thigh + shin (plausible ${LEG_LENGTH_RATIO_RANGE[0]}–${LEG_LENGTH_RATIO_RANGE[1]}); the rest pose must stand on z = 0, or pass rootScale`,
        );
      else legs.push(m.legLength);
    }
    if (legs.length === 2) scale = legs[1] / legs[0];
  }
  const floor = opts.floor ?? 0;
  const origin = opts.origin ?? ([0, 0] as const);
  if (!Number.isFinite(floor)) errors.push(`floor ${floor} is not finite`);
  if (!(Number.isFinite(origin[0]) && Number.isFinite(origin[1]))) errors.push(`origin ${origin.join(', ')} is not finite`);

  const ok = errors.length === 0;
  const report: RetargetReport = {
    ok,
    mappedJoints,
    unmappedRequired,
    skippedJoints,
    resampledChains: [],
    restHelpers: [],
    scale,
    groundCorrection: 0,
    issues: [...errors, ...issues],
  };
  const plan: Plan = {
    report,
    take: [],
    carried: new Uint8Array(source.bones.length),
    above: new Uint8Array(source.bones.length),
    pelvisS: -1,
    pelvisT: -1,
    restLowS: 0,
    restLowT: 0,
    floor,
    origin,
    feetOnGround: !!opts.feetOnGround,
  };
  if (!ok) return plan;

  // per target bone: which source bones it takes its world delta from
  const take: Array<Take | null> = new Array(target.bones.length).fill(null);
  const transferred = new Set(mappedJoints);
  for (const j of mappedJoints) {
    const sb = source.joints.get(j)!,
      tb = target.joints.get(j)!;
    const n = sb.length,
      m = tb.length;
    for (const b of sb) plan.carried[b] = 1;
    if (n === m) {
      tb.forEach((b, k) => (take[b] = { a: sb[k], b: sb[k], f: 0 }));
      continue;
    }
    report.resampledChains.push(j);
    issues.push(`${j}: ${n} source bone${n === 1 ? '' : 's'} onto ${m} target bone${m === 1 ? '' : 's'}, rotations resampled along the chain by rest length (exact only for equal counts)`);
    const ms = chainMids(source, j, transferred),
      mt = chainMids(target, j, transferred);
    tb.forEach((b, k) => {
      const u = mt[k];
      if (u <= ms[0]) return void (take[b] = { a: sb[0], b: sb[0], f: 0 });
      if (u >= ms[n - 1]) return void (take[b] = { a: sb[n - 1], b: sb[n - 1], f: 0 });
      let i = 0;
      while (ms[i + 1] < u) i++;
      take[b] = { a: sb[i], b: sb[i + 1], f: (u - ms[i]) / (ms[i + 1] - ms[i]) };
    });
  }
  const mismatch = mappedJoints.map((j) => [j, Math.acos(clamp(dot(segmentDirection(source, j), segmentDirection(target, j)), -1, 1)) / DEG] as const).filter(([, a]) => a > REST_MISMATCH_DEG);
  if (mismatch.length)
    issues.push(
      `rest poses differ at ${listed(mismatch.map(([j, a]) => `${j} (${a.toFixed(1)}°)`))}: rotations transfer relative to each rest pose, so the target keeps these differences (match the rest poses for the same absolute pose)`,
    );
  plan.take = take;
  plan.above = ancestorFlags(source, plan.carried);
  const takenT = Uint8Array.from(take, (x) => (x ? 1 : 0));
  const aboveT = ancestorFlags(target, takenT);
  report.restHelpers = target.bones.filter((_, b) => !takenT[b] && aboveT[b]);
  report.issues = [...issues];
  plan.pelvisS = jointBone(source, 'pelvis');
  plan.pelvisT = jointBone(target, 'pelvis');
  plan.restLowS = lowestFootJoint(source, source.restWorld);
  plan.restLowT = lowestFootJoint(target, target.restWorld);
  return plan;
}

function refuse(report: RetargetReport): never {
  throw new Error(`motion: retarget refused (${report.issues.length} reason${report.issues.length === 1 ? '' : 's'}):\n- ${report.issues.join('\n- ')}`);
}

const finite = (xs: readonly number[]): boolean => xs.every((v) => Number.isFinite(v));

function checkPose(source: Skeleton, pose: MotionPose, label: string): void {
  if (!pose || !pose.root || !Array.isArray(pose.local)) throw new Error(`motion: retarget refused: ${label} is not a pose`);
  if (pose.local.length !== source.bones.length) throw new Error(`motion: retarget refused: ${label} has ${pose.local.length} bone rotations, the source skeleton has ${source.bones.length} bones`);
  if (!finite(pose.root.q) || !finite(pose.root.t)) throw new Error(`motion: retarget refused: ${label} has a non-finite root`);
  pose.local.forEach((q, b) => {
    if (!q || q.length !== 4 || !finite(q) || Math.hypot(q[0], q[1], q[2], q[3]) < 1e-9) throw new Error(`motion: retarget refused: ${label} has an invalid rotation for bone ${source.bones[b]}`);
  });
}

interface Applied {
  pose: MotionPose;
  dz: number;
  lostAbove: string[];
  lostLeaf: string[];
}

function applyPlan(plan: Plan, source: Skeleton, target: Skeleton, pose: MotionPose): Applied {
  const ws = worldTransforms(source, pose);
  const deltas = new Map<number, Q>();
  const delta = (b: number): Q => {
    let d = deltas.get(b);
    if (!d) deltas.set(b, (d = qNormalize(qMul(ws[b].q, qConj(source.restWorld[b].q)))));
    return d;
  };
  // root: rotation (heading) kept; translation puts the target's pelvis joint on the source's scaled pelvis path
  const k = plan.report.scale;
  const [ox, oy] = plan.origin;
  const pS = ws[plan.pelvisS].t;
  const want: V3 = [ox + k * (pS[0] - ox), oy + k * (pS[1] - oy), plan.floor + k * (pS[2] - plan.floor)];
  const rootQ = [...pose.root.q] as Q;
  const root: Xform = { q: rootQ, t: sub(want, qRotate(rootQ, target.restWorld[plan.pelvisT].t)) };

  const n = target.bones.length;
  const local: Q[] = new Array(n);
  const wt: Xform[] = new Array(n);
  for (let b = 0; b < n; b++) {
    const p = target.parents[b];
    // the same composition as worldTransforms: frame = parent · restLocal (root · restWorld for the root bone)
    const frame = p < 0 ? xMul(root, target.restWorld[b]) : xMul(wt[p], target.restLocal[b]);
    const t = plan.take[b];
    let basis: Q = [1, 0, 0, 0];
    if (t) {
      const d = t.f > 0 ? qSlerp(delta(t.a), delta(t.b), t.f) : delta(t.a);
      // wanted world rotation d · restWorld; basis = frame⁻¹ · wanted (w ≥ 0)
      const q = qNormalize(qMul(qConj(frame.q), qMul(d, target.restWorld[b].q)));
      basis = q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
    }
    local[b] = basis;
    wt[b] = xMul(frame, { q: basis, t: [0, 0, 0] });
  }

  let dz = 0;
  if (plan.feetOnGround) {
    const clearS = lowestFootJoint(source, ws) - plan.floor - plan.restLowS;
    const clearT = lowestFootJoint(target, wt) - plan.floor - plan.restLowT;
    dz = k * clearS - clearT;
    root.t = [root.t[0], root.t[1], root.t[2] + dz];
  }

  const lostAbove: string[] = [],
    lostLeaf: string[] = [];
  for (let b = 0; b < source.bones.length; b++) {
    if (plan.carried[b] || qAngle(qNormalize(pose.local[b])) <= ROTATION_EPSILON) continue;
    (plan.above[b] ? lostAbove : lostLeaf).push(source.bones[b]);
  }
  return { pose: { root, local }, dz, lostAbove, lostLeaf };
}

function lossNotes(lostAbove: readonly string[], lostLeaf: readonly string[]): string[] {
  const out: string[] = [];
  if (lostAbove.length)
    out.push(`source bones outside the transferred joints are rotated: ${listed(lostAbove)}; the joints below them keep their world rotation, but their positions follow the target's rest offsets`);
  if (lostLeaf.length) out.push(`source bones outside the transferred joints are rotated and their motion is not transferred: ${listed(lostLeaf)}`);
  return out;
}

/**
 * What a retarget from `source` to `target` would transfer, and every reason it would be refused (`ok: false`),
 * without throwing and without a pose (pose-dependent notes are not included).
 */
export function retargetReport(source: Skeleton, target: Skeleton, opts: RetargetOptions = {}): RetargetReport {
  return makePlan(source, target, opts).report;
}

/**
 * Retarget one pose of `source` onto `target` (see the header for the method). Throws, with every reason listed,
 * when either skeleton is not valid, a required joint is not mapped in both, the root scale cannot be trusted, or the
 * pose does not belong to the source skeleton. The report lists what was skipped, resampled or not carried.
 */
export function retargetPose(source: Skeleton, target: Skeleton, pose: MotionPose, opts: RetargetOptions = {}): RetargetResult {
  const plan = makePlan(source, target, opts);
  if (!plan.report.ok) refuse(plan.report);
  checkPose(source, pose, 'the pose');
  const r = applyPlan(plan, source, target, pose);
  return { pose: r.pose, report: { ...plan.report, groundCorrection: r.dz, issues: [...plan.report.issues, ...lossNotes(r.lostAbove, r.lostLeaf)] } };
}

/**
 * Retarget a sequence of poses (one plan for the whole clip). Refuses like {@link retargetPose}; every pose is checked
 * before any is retargeted. The report's loss notes cover every frame; `groundCorrection` is the largest in magnitude.
 */
export function retargetClip(source: Skeleton, target: Skeleton, poses: readonly MotionPose[], opts: RetargetOptions = {}): { poses: MotionPose[]; report: RetargetReport } {
  const plan = makePlan(source, target, opts);
  if (!plan.report.ok) refuse(plan.report);
  poses.forEach((p, i) => checkPose(source, p, `frame ${i}`));
  const above = new Set<string>(),
    leaf = new Set<string>();
  let g = 0;
  const out = poses.map((p) => {
    const r = applyPlan(plan, source, target, p);
    r.lostAbove.forEach((x) => above.add(x));
    r.lostLeaf.forEach((x) => leaf.add(x));
    if (Math.abs(r.dz) > Math.abs(g)) g = r.dz;
    return r.pose;
  });
  // bone order (not frame order) for the notes, so they do not depend on which frame rotated a bone first
  const order = (s: Set<string>) => source.bones.filter((b) => s.has(b));
  const notes = poses.length === 0 ? ['empty clip: nothing was retargeted'] : lossNotes(order(above), order(leaf));
  return { poses: out, report: { ...plan.report, groundCorrection: g, issues: [...plan.report.issues, ...notes] } };
}
