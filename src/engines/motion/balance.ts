/**
 * Balance of the motion engine (Stage III Part IV §9, global stage 4): the whole-body centre of mass from de Leva's
 * segment table, the support polygon of the feet on the ground, the stability margin, and a conservative balance
 * correction that moves the pelvis over the support while the feet stay on their anchors.
 *
 * Segment masses and centres of mass: de Leva (1996), "Adjustments to Zatsiorsky–Seluyanov's segment inertia
 * parameters", J. Biomech. 29(9) (the physics engine's DE_LEVA_MASS / DE_LEVA_COM). The trunk centres (head, thorax,
 * abdomen, pelvis) are placed on the skeleton's chain at fixed fractions (TRUNK_FRACTIONS), an approximation recorded
 * as such: the rig has no landmarks for omphalion or xiphion.
 *
 * Quasi-static: the margin is that of the ground projection of the centre of mass, not of a zero-moment point; at
 * walking speed it is reported, not enforced (a walking body is outside its single support for part of every step).
 */
import { DE_LEVA_COM, DE_LEVA_MASS, convexHull, polygonMargin } from '../physics/index.js';
import { add, clamp, lerp3, normalize, qRotate, scale, sub, type V3, type Xform } from './math.js';
import { hasJoint, jointBone, tailPos, worldTransforms, type MotionPose, type Side, type Skeleton } from './skeleton.js';
import { plantFeet } from './ik.js';
import { jointAxes } from './anatomy.js';

export type MassModel = 'male' | 'female' | 'mean';

/** Where the trunk segments' centres sit on the chain hip centre → spine base → neck base → head → head top. */
export const TRUNK_FRACTIONS = { pelvis: 0.5, abdomen: 0.25, thorax: 0.7, head: 0.5 } as const;

type SegKey = 'head' | 'thorax' | 'abdomen' | 'pelvis' | 'upperArm' | 'forearm' | 'hand' | 'thigh' | 'shank' | 'foot';

function table(model: MassModel): { mass: Record<SegKey, number>; com: Partial<Record<SegKey, number>> } {
  if (model !== 'mean') return { mass: DE_LEVA_MASS[model], com: DE_LEVA_COM[model] };
  const mass = Object.fromEntries(Object.keys(DE_LEVA_MASS.male).map((k) => [k, (DE_LEVA_MASS.male[k as SegKey] + DE_LEVA_MASS.female[k as SegKey]) / 2])) as Record<SegKey, number>;
  const com = Object.fromEntries(Object.keys(DE_LEVA_COM.male).map((k) => [k, ((DE_LEVA_COM.male[k as SegKey] ?? 0) + (DE_LEVA_COM.female[k as SegKey] ?? 0)) / 2])) as Partial<Record<SegKey, number>>;
  return { mass, com };
}

export interface SegmentMass {
  segment: string;
  /** share of body mass, % */
  mass: number;
  centre: V3;
}

/** Centre of mass of each segment and of the whole body (world), for a pose. */
export function centreOfMass(skel: Skeleton, world: readonly Xform[], model: MassModel = 'mean'): { com: V3; segments: SegmentMass[] } {
  const { mass, com } = table(model);
  const H = (j: Parameters<typeof jointBone>[1]): V3 => world[jointBone(skel, j)].t;
  const segments: SegmentMass[] = [];
  const hipC = lerp3(H('thigh.L'), H('thigh.R'), 0.5);
  const spineBase = H('spine');
  const neckBase = H('neck');
  const headBase = H('head');
  const headTop = tailPos(skel, world, jointBone(skel, 'head'));
  segments.push({ segment: 'pelvis', mass: mass.pelvis, centre: lerp3(hipC, spineBase, TRUNK_FRACTIONS.pelvis) });
  segments.push({ segment: 'abdomen', mass: mass.abdomen, centre: lerp3(spineBase, neckBase, TRUNK_FRACTIONS.abdomen) });
  segments.push({ segment: 'thorax', mass: mass.thorax, centre: lerp3(spineBase, neckBase, TRUNK_FRACTIONS.thorax) });
  segments.push({ segment: 'head', mass: mass.head, centre: lerp3(headBase, headTop, TRUNK_FRACTIONS.head) });
  for (const s of ['L', 'R'] as const) {
    const knuckle = hasJoint(skel, `middle.${s}`) ? H(`middle.${s}`) : tailPos(skel, world, jointBone(skel, `hand.${s}`));
    const toe = hasJoint(skel, `toes.${s}`) ? H(`toes.${s}`) : tailPos(skel, world, jointBone(skel, `foot.${s}`));
    const limb: Array<[SegKey, V3, V3]> = [
      ['upperArm', H(`upperarm.${s}`), H(`forearm.${s}`)],
      ['forearm', H(`forearm.${s}`), H(`hand.${s}`)],
      ['hand', H(`hand.${s}`), knuckle],
      ['thigh', H(`thigh.${s}`), H(`shin.${s}`)],
      ['shank', H(`shin.${s}`), H(`foot.${s}`)],
      // the foot's centre: half way from the ankle to the toe base (de Leva gives the foot from heel to toe tip)
      ['foot', H(`foot.${s}`), toe],
    ];
    for (const [k, a, b] of limb) segments.push({ segment: `${k}.${s}`, mass: mass[k], centre: lerp3(a, b, (com[k] ?? 50) / 100) });
  }
  const total = segments.reduce((t, g) => t + g.mass, 0);
  let c: V3 = [0, 0, 0];
  for (const g of segments) c = add(c, scale(g.centre, g.mass / total));
  return { com: c, segments };
}

/** Sole of a foot: heel (inner, outer), ball (inner, outer) and toe tip, each in the frame of the bone it moves with. */
export interface FootSole {
  side: Side;
  /** points in the local frame of `bones[i]` */
  local: V3[];
  /** bone each point moves with (the foot; the toe tip with the toes when the rig has them) */
  bones: number[];
  /** height of the ankle above the sole at rest */
  ankleHeight: number;
}

/**
 * The sole points of each foot, from the rest skeleton standing on `ground` (z): heel under the ankle and a little
 * behind, the ball under the toe base, the toe tip, each widened by `halfWidth` to the inner and outer side.
 */
export function footSoles(skel: Skeleton, ground = 0, halfWidth = 0.045, heelBack = 0.05): Record<Side, FootSole> {
  const out = {} as Record<Side, FootSole>;
  for (const s of ['L', 'R'] as const) {
    const fb = jointBone(skel, `foot.${s}`);
    const rest = skel.restWorld[fb];
    const ankle = rest.t;
    const toeBase = hasJoint(skel, `toes.${s}`) ? skel.restWorld[jointBone(skel, `toes.${s}`)].t : add(ankle, qRotate(rest.q, [0, skel.lengths[fb], 0]));
    const toeTipBone = hasJoint(skel, `toes.${s}`) ? jointBone(skel, `toes.${s}`) : fb;
    const toeTip = add(skel.restWorld[toeTipBone].t, qRotate(skel.restWorld[toeTipBone].q, [0, skel.lengths[toeTipBone], 0]));
    const fwd = normalize([toeBase[0] - ankle[0], toeBase[1] - ankle[1], 0]);
    const lat: V3 = [-fwd[1], fwd[0], 0];
    const g = (p: V3): V3 => [p[0], p[1], ground];
    const world: V3[] = [
      add(g(ankle), add(scale(fwd, -heelBack), scale(lat, halfWidth * 0.7))),
      add(g(ankle), add(scale(fwd, -heelBack), scale(lat, -halfWidth * 0.7))),
      add(g(toeBase), scale(lat, halfWidth)),
      add(g(toeBase), scale(lat, -halfWidth)),
      g(toeTip),
    ];
    const bones = [fb, fb, fb, fb, toeTipBone];
    const inv = (p: V3, b: number): V3 => {
      const r = skel.restWorld[b];
      return qRotate([r.q[0], -r.q[1], -r.q[2], -r.q[3]], sub(p, r.t));
    };
    out[s] = { side: s, local: world.map((p, i) => inv(p, bones[i])), bones, ankleHeight: ankle[2] - ground };
  }
  return out;
}

/** World positions of a foot's sole points in a pose. */
export function solePoints(skel: Skeleton, world: readonly Xform[], sole: FootSole): V3[] {
  void skel;
  return sole.local.map((p, i) => add(qRotate(world[sole.bones[i]].q, p), world[sole.bones[i]].t));
}

export interface SupportState {
  /** feet whose sole is within `contactHeight` of the ground */
  feet: Side[];
  /** convex hull of the touching sole points (x, y), counter-clockwise */
  polygon: Array<[number, number]>;
  com: V3;
  /** signed distance of the centre of mass's ground projection to the polygon's edges (> 0 inside), metres */
  margin: number;
}

/** Support polygon and stability margin of a pose. */
export function supportState(skel: Skeleton, world: readonly Xform[], soles: Record<Side, FootSole>, ground = 0, contactHeight = 0.02, model: MassModel = 'mean'): SupportState {
  const pts: Array<[number, number]> = [];
  const feet: Side[] = [];
  for (const s of ['L', 'R'] as const) {
    const sp = solePoints(skel, world, soles[s]);
    const touching = sp.filter((p) => p[2] - ground <= contactHeight);
    if (touching.length) feet.push(s);
    for (const p of touching) pts.push([p[0], p[1]]);
  }
  const polygon = convexHull(pts);
  const { com } = centreOfMass(skel, world, model);
  return { feet, polygon, com, margin: polygon.length >= 3 ? polygonMargin(polygon, [com[0], com[1]]) : -Infinity };
}

/** Centroid of a polygon's vertices. */
export const polygonCentre = (poly: ReadonlyArray<readonly [number, number]>): [number, number] => [poly.reduce((t, p) => t + p[0], 0) / poly.length, poly.reduce((t, p) => t + p[1], 0) / poly.length];

export interface BalanceResult {
  marginBefore: number;
  marginAfter: number;
  /** horizontal pelvis shift applied, metres */
  shift: [number, number];
  /** the shift was capped at `maxShift` before the wanted margin was reached */
  capped: boolean;
}

/**
 * Move the pelvis horizontally until the centre of mass is `wanted` metres inside the support polygon (toward the
 * polygon's centre), re-solving the legs to their anchors after each move: a few fixed-point steps, since moving the
 * pelvis moves the centre of mass by less than the pelvis (the feet stay). Never moves more than `maxShift`.
 */
export function balance(
  skel: Skeleton,
  pose: MotionPose,
  anchors: Record<Side, Xform>,
  soles: Record<Side, FootSole>,
  opts: { wanted?: number; maxShift?: number; ground?: number; model?: MassModel } = {},
): BalanceResult {
  const wanted = opts.wanted ?? 0.03;
  const maxShift = opts.maxShift ?? 0.15;
  const axes = jointAxes(skel);
  const st0 = supportState(skel, worldTransforms(skel, pose), soles, opts.ground ?? 0, 0.02, opts.model);
  let shift: [number, number] = [0, 0];
  let st = st0;
  let capped = false;
  for (let it = 0; it < 6 && st.polygon.length >= 3 && st.margin < wanted; it++) {
    const c = polygonCentre(st.polygon);
    const d = [c[0] - st.com[0], c[1] - st.com[1]];
    const dl = Math.hypot(d[0], d[1]);
    if (dl < 1e-6) break;
    // the margin grows roughly as fast as the centre of mass moves toward the centre: ask for the missing margin,
    // scaled up because the centre of mass follows the pelvis only partly
    const step = clamp((wanted - st.margin) * 1.4, 0, dl);
    let next: [number, number] = [shift[0] + (d[0] / dl) * step, shift[1] + (d[1] / dl) * step];
    const nl = Math.hypot(next[0], next[1]);
    if (nl > maxShift) {
      next = [(next[0] / nl) * maxShift, (next[1] / nl) * maxShift];
      capped = true;
    }
    const delta: V3 = [next[0] - shift[0], next[1] - shift[1], 0];
    pose.root = { q: pose.root.q, t: add(pose.root.t, delta) };
    plantFeet(skel, pose, anchors, axes);
    shift = next;
    st = supportState(skel, worldTransforms(skel, pose), soles, opts.ground ?? 0, 0.02, opts.model);
    if (capped) break;
  }
  return { marginBefore: st0.margin, marginAfter: st.margin, shift, capped };
}
