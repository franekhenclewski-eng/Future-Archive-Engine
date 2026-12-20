/**
 * Anatomical joint model of the motion engine (Stage III Part IV, global stage 4): joint frames in the skeleton's rest
 * frame, anatomical posing (flexion, abduction, twist in degrees), measurement, and joint limits.
 *
 * Frames are expressed in the armature's rest frame (Z up, the character faces −Y, its left is +X) and act on the
 * joint's first bone relative to its parent (the parent's motion is removed before measuring, so the hip's frame moves
 * with the pelvis). Three kinds of joint are measured three ways, each exact for what {@link setJoint} writes:
 *
 * - ball (hip, shoulder): the bone's direction against the anatomical position — flexion is the angle forward from
 *   hanging down, abduction the angle out to the side — absolute, so the rest pose's arm abduction reads as such;
 *   twist is relative to rest (swing–twist about the bone's own direction).
 * - hinge (knee, elbow, fingers): the bone's direction in the hinge's plane — flexion absolute (the rest bend is
 *   added, so a straight knee reads 0), abduction the deviation out of the plane — and twist as for ball joints.
 * - log (ankle, wrist, spine, neck, head, pelvis): the rotation vector of the joint's rotation relative to rest on three
 *   orthonormal axes; a chain (spine, neck) sums its bones.
 *
 * Positive angles are flexion (forward for hip, shoulder and spine; backward for knee; toward the palm for elbow, wrist
 * and fingers; toes up for the ankle), abduction (away from the midline; inversion for the ankle; left bend for the
 * spine) and internal rotation (left turn for the spine and neck).
 *
 * Limits are absolute anatomical ranges of motion of a healthy adult (degrees), the American Academy of Orthopaedic
 * Surgeons' averages (AAOS 1965, "Joint Motion: Method of Measuring and Recording", as tabulated in Soucie et al. 2011,
 * Haemophilia 17:500–507, which reports similar normal values) rounded to 5°; finger limits are the grasp engine's
 * (GRASP_ESTIMATES.jointLimits). They are plausibility limits for synthetic motion, not clinical norms for a person; the
 * spine and neck limits are totals over their chains. The flexion–abduction box of a ball joint approximates the real
 * (coupled) range, so the shoulder's adduction bound opens as the arm rises forward (reaching across the body) and
 * flexion is not checked near ±90° abduction, where it is undefined.
 */
import { DEG, clamp, cross, dot, normalize, qAxisAngle, qConj, qExp, qFromTo, qLog, qMul, qNormalize, qRotate, scale, smoothstep, sub, type Q, type V3, type Xform } from './math.js';
import { CANONICAL_JOINTS, CANONICAL_PARENT, hasJoint, jointBone, restDir, worldTransforms, type CanonicalJoint, type MotionPose, type Side, type Skeleton } from './skeleton.js';

export type JointKind = 'ball' | 'hinge' | 'log';

export interface JointAxes {
  joint: CanonicalJoint;
  kind: JointKind;
  /** bones of the joint (the first carries the joint; twist is summed over all; a log chain spreads over all) */
  bones: readonly number[];
  /** rotation axes (rest frame, orthonormal for log joints); positive rotation = flexion, abduction, internal rotation */
  flex: V3;
  abd: V3;
  twist: V3;
  /** ball joints: hanging direction (anatomical position), forward and lateral directions */
  neutral?: V3;
  forward?: V3;
  lateral?: V3;
  /** hinge joints: rest direction of the bone, and the directions positive flexion and abduction move it */
  dir?: V3;
  flexDir?: V3;
  abdDir?: V3;
  /** hinge joints: rest flexion (degrees) */
  restBend?: number;
  /** ball and hinge joints: rest direction of the segment (joint centre to the next joint's centre), the measured line */
  segment?: V3;
  /** limb joints whose later bones are twist segments (reset by setJoint); fingers keep their phalanges */
  twistSegments?: boolean;
  /** +1 left, −1 right, 0 midline: the sense of internal rotation about the bone */
  side: 1 | -1 | 0;
}

export interface JointLimits {
  flex: readonly [number, number];
  abd: readonly [number, number];
  twist: readonly [number, number];
}

/** Ranges of motion in degrees (see the header for sources). Ankle and wrist are relative to the rest pose. */
export const JOINT_LIMITS: Readonly<Record<string, JointLimits>> = {
  hip: { flex: [-30, 125], abd: [-30, 45], twist: [-45, 45] },
  knee: { flex: [0, 140], abd: [-5, 5], twist: [-15, 15] },
  ankle: { flex: [-50, 20], abd: [-15, 35], twist: [-10, 10] },
  shoulder: { flex: [-60, 180], abd: [-30, 180], twist: [-90, 70] },
  elbow: { flex: [0, 150], abd: [-5, 5], twist: [-80, 80] },
  wrist: { flex: [-70, 80], abd: [-30, 20], twist: [-5, 5] },
  spine: { flex: [-25, 80], abd: [-35, 35], twist: [-45, 45] },
  neck: { flex: [-45, 45], abd: [-45, 45], twist: [-60, 60] },
  fingerMcp: { flex: [-20, 90], abd: [-20, 20], twist: [-5, 5] },
  fingerPip: { flex: [0, 100], abd: [-5, 5], twist: [-5, 5] },
  fingerDip: { flex: [0, 80], abd: [-5, 5], twist: [-5, 5] },
  thumbCmc: { flex: [-20, 60], abd: [-10, 60], twist: [-30, 30] },
  thumbMcp: { flex: [0, 55], abd: [-5, 5], twist: [-5, 5] },
  thumbIp: { flex: [-10, 80], abd: [-5, 5], twist: [-5, 5] },
};

/** Tolerance (degrees) a measured angle may exceed its limit before QC reports it. */
export const LIMIT_TOLERANCE_DEG = 2;

/** Ball-joint flexion is not measured against its limit beyond this abduction: the direction is near the flexion axis. */
export const BALL_FLEX_UNDEFINED_ABD = 75;

const X: V3 = [1, 0, 0],
  Y: V3 = [0, 1, 0],
  Z: V3 = [0, 0, 1];
const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];
const sideSign = (s: Side): 1 | -1 => (s === 'L' ? 1 : -1);
/** Component of v orthogonal to the unit n, normalized. */
const orth = (v: V3, n: V3): V3 => normalize(sub(v, scale(n, dot(v, n))));

/**
 * Rest direction of a joint's segment: from its first bone's head to the head of its one mapped canonical child (the
 * thigh's line runs hip to knee even where the first bone is a short, angled helper); the bone's own direction when it
 * has none or several.
 */
export function segmentDirection(skel: Skeleton, j: CanonicalJoint): V3 {
  const kids = CANONICAL_JOINTS.filter((c) => CANONICAL_PARENT[c] === j && hasJoint(skel, c));
  const b = jointBone(skel, j);
  if (kids.length !== 1) return restDir(skel, b);
  const d = sub(skel.restWorld[jointBone(skel, kids[0])].t, skel.restWorld[b].t);
  return Math.hypot(...d) > 1e-6 ? normalize(d) : restDir(skel, b);
}

/** Rest-frame anatomical frames of every joint a skeleton maps. */
export function jointAxes(skel: Skeleton): Map<CanonicalJoint, JointAxes> {
  const out = new Map<CanonicalJoint, JointAxes>();
  const put = (a: JointAxes) => out.set(a.joint, a);
  const bones = (j: CanonicalJoint) => skel.joints.get(j) ?? [];
  // trunk: +X turns the upright chain forward, +Y bends it to the character's left, +Z turns it to the left
  for (const j of ['pelvis', 'spine', 'neck', 'head'] as const) if (hasJoint(skel, j)) put({ joint: j, kind: 'log', bones: bones(j), flex: X, abd: Y, twist: Z, side: 0 });
  for (const s of ['L', 'R'] as const) {
    const k = sideSign(s);
    const lat: V3 = [k, 0, 0];
    const fwd: V3 = [0, -1, 0];
    const down: V3 = [0, 0, -1];
    const hinge = (j: CanonicalJoint, axis: V3, abdTowards: V3, twistSegments: boolean): void => {
      const d = segmentDirection(skel, j);
      const flex = orth(axis, d);
      const abdDir = dot(flex, abdTowards) >= 0 ? flex : neg(flex);
      const a: JointAxes = {
        joint: j,
        kind: 'hinge',
        bones: bones(j),
        flex,
        abd: normalize(cross(d, abdDir)),
        twist: k > 0 ? d : neg(d),
        dir: d,
        flexDir: cross(flex, d),
        abdDir,
        segment: d,
        twistSegments,
        side: k,
      };
      a.restBend = restBend(skel, a);
      put(a);
    };
    const ball = (j: CanonicalJoint): void => {
      const d = segmentDirection(skel, j);
      put({ joint: j, kind: 'ball', bones: bones(j), flex: neg(X), abd: [0, -k, 0], twist: k > 0 ? d : neg(d), neutral: down, forward: fwd, lateral: lat, segment: d, twistSegments: true, side: k });
    };
    if (hasJoint(skel, `thigh.${s}`)) ball(`thigh.${s}`);
    if (hasJoint(skel, `upperarm.${s}`)) ball(`upperarm.${s}`);
    if (hasJoint(skel, `shin.${s}`)) hinge(`shin.${s}`, X, lat, true);
    if (hasJoint(skel, `forearm.${s}`) && hasJoint(skel, `upperarm.${s}`)) {
      const u = segmentDirection(skel, `upperarm.${s}`);
      const f = segmentDirection(skel, `forearm.${s}`);
      const c = cross(u, f);
      // a straight rest arm: the elbow bends forward
      hinge(`forearm.${s}`, Math.hypot(...c) > 0.05 ? normalize(c) : normalize(cross(u, fwd)), lat, true);
    }
    if (hasJoint(skel, `foot.${s}`)) put({ joint: `foot.${s}`, kind: 'log', bones: bones(`foot.${s}`), flex: neg(X), abd: [0, k, 0], twist: [0, 0, -k], side: k });
    if (hasJoint(skel, `hand.${s}`)) {
      const h = restDir(skel, jointBone(skel, `hand.${s}`));
      const palm = palmFrame(skel, s);
      // abduction is radial deviation (toward the thumb): about the palm normal on the left, against it on the right
      put({ joint: `hand.${s}`, kind: 'log', bones: bones(`hand.${s}`), flex: palm.flexAxis, abd: scale(palm.normal, k), twist: k > 0 ? h : neg(h), side: k });
    }
    for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky'] as const) {
      const j = `${f}.${s}` as CanonicalJoint;
      if (!hasJoint(skel, j)) continue;
      const palm = palmFrame(skel, s);
      const d = restDir(skel, bones(j)[0]);
      // flexion turns the finger toward the palm normal: axis = d × normal
      hinge(j, normalize(cross(d, palm.normal)), palm.flexAxis, false);
    }
  }
  return out;
}

/** Palm frame of a hand in the rest pose: the curl side of the fingers (normal) and the flexion axis across the knuckles. */
export function palmFrame(skel: Skeleton, s: Side): { normal: V3; flexAxis: V3 } {
  const k = sideSign(s);
  const h = restDir(skel, jointBone(skel, `hand.${s}`));
  const mid = skel.joints.get(`middle.${s}`);
  let normal: V3 | null = null;
  if (mid && mid.length >= 2) {
    const a = restDir(skel, mid[0]),
      c = restDir(skel, mid[mid.length - 1]);
    const curl = sub(c, a);
    const perp = sub(curl, scale(a, dot(curl, a)));
    if (Math.hypot(...perp) > 0.02) normal = orth(normalize(perp), h);
  }
  // no measurable rest curl: the palm faces the body's midline in the generator's rest pose
  if (!normal) normal = orth([-k, 0, 0], h);
  return { normal, flexAxis: normalize(cross(h, normal)) };
}

export interface AnatomicalAngles {
  flex?: number;
  abd?: number;
  twist?: number;
}

/** Rotation of a bone relative to rest in the rest frame, with the parent's motion removed (parent at rest). */
export function relativeDelta(skel: Skeleton, world: readonly Xform[], b: number): Q {
  const p = skel.parents[b];
  if (p < 0) return qNormalize(qMul(world[b].q, qConj(skel.restWorld[b].q)));
  // world_b = parentDelta · restWorld_b · basis_b with parentDelta = world_p · restWorld_p⁻¹
  const own = qMul(qConj(qMul(world[p].q, qConj(skel.restWorld[p].q))), world[b].q);
  return qNormalize(qMul(own, qConj(skel.restWorld[b].q)));
}

/** Basis rotation (w ≥ 0) of a non-root bone recovered from world transforms: world_b = world_parent · restLocal_b · basis. */
export function boneBasis(skel: Skeleton, world: readonly Xform[], x: number): Q {
  const p = skel.parents[x];
  if (p < 0) return [1, 0, 0, 0];
  const n = qNormalize(qMul(qConj(qMul(world[p].q, skel.restLocal[x].q)), world[x].q));
  return n[0] < 0 ? [-n[0], -n[1], -n[2], -n[3]] : n;
}

/** Twist (degrees) of a basis about the bone's own direction (local +Y): the swing–twist decomposition's twist. */
export const twistAboutBone = (q: Q): number => (2 * Math.atan2(q[2], q[0])) / DEG;

/** Twist (degrees) of a rotation about a unit axis: the swing–twist decomposition's twist (w ≥ 0 taken). */
export function twistAbout(q: Q, axis: V3): number {
  const sg = q[0] < 0 ? -1 : 1;
  return (2 * Math.atan2(sg * (q[1] * axis[0] + q[2] * axis[1] + q[3] * axis[2]), sg * q[0])) / DEG;
}

/** Unit direction from three orthonormal directions and two angles (degrees): cos b (cos a · base + sin a · u) + sin b · v. */
function direction(base: V3, u: V3, v: V3, a: number, b: number): V3 {
  const ca = Math.cos(a * DEG),
    sa = Math.sin(a * DEG),
    cb = Math.cos(b * DEG),
    sb = Math.sin(b * DEG);
  return normalize([cb * (ca * base[0] + sa * u[0]) + sb * v[0], cb * (ca * base[1] + sa * u[1]) + sb * v[1], cb * (ca * base[2] + sa * u[2]) + sb * v[2]]);
}

/** The rest-frame rotation of a joint's first bone that gives these anatomical angles (absolute, see the header). */
export function jointRotation(a: JointAxes, angles: Required<AnatomicalAngles>): Q {
  if (a.kind === 'log')
    return qExp([
      (a.flex[0] * angles.flex + a.abd[0] * angles.abd + a.twist[0] * angles.twist) * DEG,
      (a.flex[1] * angles.flex + a.abd[1] * angles.abd + a.twist[1] * angles.twist) * DEG,
      (a.flex[2] * angles.flex + a.abd[2] * angles.abd + a.twist[2] * angles.twist) * DEG,
    ]);
  const d0 = a.segment!;
  const target = a.kind === 'ball' ? direction(a.neutral!, a.forward!, a.lateral!, angles.flex, angles.abd) : direction(a.dir!, a.flexDir!, a.abdDir!, angles.flex - (a.restBend ?? 0), angles.abd);
  // twist about the rest direction first, then the shortest swing to the target direction: the basis's swing–twist
  // decomposition then returns exactly this twist
  return qNormalize(qMul(qFromTo(d0, target), qAxisAngle(d0, a.side * angles.twist * DEG)));
}

/** Bone basis for a rest-frame rotation R of the bone (parent at rest): restRot⁻¹ · R · restRot. */
function toBasis(skel: Skeleton, b: number, R: Q): Q {
  const r = skel.restWorld[b].q;
  const q = qNormalize(qMul(qMul(qConj(r), R), r));
  return q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
}

/**
 * Pose a joint by anatomical angles (degrees; absolute as described in the header), replacing its bones' bases. A
 * log chain spreads its rotation evenly over its bones; a limb joint puts it on its first bone and resets its twist
 * segments to rest. Angles left out keep the joint's current measure.
 */
export function setJoint(skel: Skeleton, pose: MotionPose, axes: JointAxes, angles: AnatomicalAngles, world?: readonly Xform[]): void {
  const partial = angles.flex === undefined || angles.abd === undefined || angles.twist === undefined;
  const cur = partial ? measureJoint(skel, world ?? worldTransforms(skel, pose), axes) : null;
  const full = { flex: angles.flex ?? cur!.flex, abd: angles.abd ?? cur!.abd, twist: angles.twist ?? cur!.twist };
  if (axes.kind === 'log') {
    const n = axes.bones.length;
    const R = jointRotation(axes, { flex: full.flex / n, abd: full.abd / n, twist: full.twist / n });
    for (const b of axes.bones) pose.local[b] = toBasis(skel, b, R);
    return;
  }
  if (axes.twistSegments) for (const b of axes.bones.slice(1)) pose.local[b] = [1, 0, 0, 0];
  pose.local[axes.bones[0]] = toBasis(skel, axes.bones[0], jointRotation(axes, full));
}

/** Add anatomical angles (degrees) to a joint's current measure. */
export function addJoint(skel: Skeleton, pose: MotionPose, axes: JointAxes, delta: AnatomicalAngles, world = worldTransforms(skel, pose)): void {
  const m = measureJoint(skel, world, axes);
  setJoint(skel, pose, axes, { flex: m.flex + (delta.flex ?? 0), abd: m.abd + (delta.abd ?? 0), twist: m.twist + (delta.twist ?? 0) });
}

/** Measured anatomical angles of a joint (degrees). See the header for what is absolute and what is relative to rest. */
export function measureJoint(skel: Skeleton, world: readonly Xform[], axes: JointAxes): { flex: number; abd: number; twist: number } {
  if (axes.kind === 'log') {
    let f = 0,
      a = 0,
      t = 0;
    for (const x of axes.bones) {
      const rv = qLog(relativeDelta(skel, world, x));
      f += dot(rv, axes.flex);
      a += dot(rv, axes.abd);
      t += dot(rv, axes.twist);
    }
    return { flex: f / DEG, abd: a / DEG, twist: t / DEG };
  }
  const b = axes.bones[0];
  const seg = axes.segment!;
  // twist about the segment line, summed over the twist segments (a finger's phalanges flex, they do not twist)
  const twistBones = axes.twistSegments ? axes.bones : axes.bones.slice(0, 1);
  const twist = axes.side * twistBones.reduce((sum, x) => sum + twistAbout(relativeDelta(skel, world, x), seg), 0);
  const d = qRotate(relativeDelta(skel, world, b), seg);
  if (axes.kind === 'ball') {
    const flex = Math.atan2(dot(d, axes.forward!), dot(d, axes.neutral!)) / DEG;
    const abd = Math.asin(clamp(dot(d, axes.lateral!), -1, 1)) / DEG;
    return { flex, abd, twist };
  }
  const rel = Math.atan2(dot(d, axes.flexDir!), dot(d, axes.dir!)) / DEG;
  const abd = Math.asin(clamp(dot(d, axes.abdDir!), -1, 1)) / DEG;
  return { flex: rel + (axes.restBend ?? 0), abd, twist };
}

/** Rest flexion of a hinge: the angle from the parent segment to the joint's bone about the hinge axis (degrees). */
export function restBend(skel: Skeleton, axes: JointAxes): number {
  const b = axes.bones[0];
  if (skel.parents[b] < 0) return 0;
  const u = normalize(sub(skel.restWorld[b].t, skel.restWorld[segmentStart(skel, b)].t));
  const f = axes.segment ?? restDir(skel, b);
  return Math.atan2(dot(cross(u, f), axes.flex), dot(u, f)) / DEG;
}

/** The first bone of the segment that ends at bone b (walks up through twist segments, which share b's line). */
function segmentStart(skel: Skeleton, b: number): number {
  for (const bs of skel.joints.values()) if (bs.indexOf(skel.parents[b]) >= 0) return bs[0];
  return skel.parents[b];
}

export interface LimitViolation {
  joint: CanonicalJoint;
  axis: 'flex' | 'abd' | 'twist';
  value: number;
  range: readonly [number, number];
  /** degrees beyond the range */
  excess: number;
}

/** Which limit table a joint uses. */
export function limitsFor(axes: JointAxes): JointLimits {
  const j = axes.joint;
  if (j.startsWith('thigh')) return JOINT_LIMITS.hip;
  if (j.startsWith('shin')) return JOINT_LIMITS.knee;
  if (j.startsWith('foot')) return JOINT_LIMITS.ankle;
  if (j.startsWith('upperarm')) return JOINT_LIMITS.shoulder;
  if (j.startsWith('forearm')) return JOINT_LIMITS.elbow;
  if (j.startsWith('hand')) return JOINT_LIMITS.wrist;
  if (j === 'spine' || j === 'pelvis') return JOINT_LIMITS.spine;
  if (j === 'neck' || j === 'head') return JOINT_LIMITS.neck;
  if (j.startsWith('thumb')) return JOINT_LIMITS.thumbCmc;
  return JOINT_LIMITS.fingerMcp;
}

/** Shoulder adduction opens as the arm rises forward (reaching across the body); hip adduction as the thigh flexes. */
export function effectiveRange(axes: JointAxes, axis: 'flex' | 'abd' | 'twist', range: readonly [number, number], m: { flex: number }): readonly [number, number] {
  if (axis === 'abd' && axes.joint.startsWith('upperarm')) return [range[0] - 100 * smoothstep(m.flex / 90), range[1]];
  if (axis === 'abd' && axes.joint.startsWith('thigh')) return [range[0] - 20 * smoothstep(m.flex / 90), range[1]];
  return range;
}

/** Joints the limit model checks: limbs, spine, neck (fingers are the grasp engine's; the pelvis is the root). */
export const limitChecked = (j: CanonicalJoint): boolean => j !== 'pelvis' && j !== 'head' && !/^(thumb|index|middle|ring|pinky)/.test(j);

/** Joint-limit violations of a pose (flexion and abduction). */
export function limitViolations(skel: Skeleton, pose: MotionPose, axesMap = jointAxes(skel), tolerance = LIMIT_TOLERANCE_DEG, world = worldTransforms(skel, pose)): LimitViolation[] {
  const out: LimitViolation[] = [];
  for (const axes of axesMap.values()) {
    if (!limitChecked(axes.joint)) continue;
    const m = measureJoint(skel, world, axes);
    const lim = limitsFor(axes);
    for (const axis of ['flex', 'abd'] as const) {
      if (axis === 'flex' && axes.kind === 'ball' && Math.abs(m.abd) > BALL_FLEX_UNDEFINED_ABD) continue;
      const range = effectiveRange(axes, axis, lim[axis], m);
      // angles are measured in (-180, 180]; read them on the circle centred on the range so a wide range (shoulder flexion -60..180) does not wrap
      const v = unwrapInto(m[axis], range);
      const excess = v < range[0] ? range[0] - v : v > range[1] ? v - range[1] : 0;
      if (excess > tolerance) out.push({ joint: axes.joint, axis, value: +v.toFixed(2), range, excess: +excess.toFixed(2) });
    }
  }
  return out;
}

/** An angle (degrees) re-expressed on the 360° window centred on a range, so values just past ±180 compare correctly. */
export function unwrapInto(deg: number, range: readonly [number, number]): number {
  const mid = (range[0] + range[1]) / 2;
  let d = deg - mid;
  while (d > 180) d -= 360;
  while (d <= -180) d += 360;
  return mid + d;
}

/** Clamp hinge flexion (knee, elbow) into its range; returns how many joints were changed. */
export function clampHinges(skel: Skeleton, pose: MotionPose, axesMap = jointAxes(skel)): number {
  let changed = 0;
  for (const axes of axesMap.values()) {
    if (axes.kind !== 'hinge' || !(axes.joint.startsWith('shin') || axes.joint.startsWith('forearm'))) continue;
    const m = measureJoint(skel, worldTransforms(skel, pose), axes);
    const lim = limitsFor(axes).flex;
    const target = clamp(m.flex, lim[0], lim[1]);
    if (Math.abs(target - m.flex) < 1e-6) continue;
    setJoint(skel, pose, axes, { ...m, flex: target });
    changed++;
  }
  return changed;
}
