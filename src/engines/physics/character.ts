/**
 * Character physics foundation: anatomical proxies built from an internal Stage 2 (global stage 3) generated body.
 *
 * Inputs are measured, never invented: joint positions come from the body's GLB skeleton, widths and depths from
 * the body report's girths, the total mass from the body mesh volume × whole-body density. The mass is split by
 * the segment fractions of de Leva (1996), interpolated between the male and female tables by the generator's
 * `gender` macro.
 *
 * Out: segment masses and centres of mass, the whole-body COM, the support polygon of the feet, a balance margin,
 * and a ragdoll world spec (proxies as bodies, anatomical joints) for the simulator.
 *
 * Reference: P. de Leva, "Adjustments to Zatsiorsky-Seluyanov's segment inertia parameters", Journal of
 * Biomechanics 29(9), 1223–1230, 1996, Table 4 (mass % and longitudinal COM %). Values transcribed for limb
 * segments; trunk sub-segment COM is taken at the proxy centre (an approximation the docs list).
 */
import type { BodySpec, JointSpec, Layer, PhysicsWorldInput } from './contracts.js';
import type { BodySkeleton } from './skeleton.js';
import { add, cross, deg, dist, normalize, quatFromTo, rotate, scale, STANDARD_GRAVITY, sub, type Quat, type Vec3 } from './units.js';

/** whole-body density used to turn mesh volume into mass, kg/m³ (adult range ≈ 1 000–1 070 with lungs) */
export const BODY_DENSITY = 1030;
/** limb density used to size capsule proxies from segment mass, kg/m³ */
export const LIMB_DENSITY = 1060;

type SegKey = 'head' | 'thorax' | 'abdomen' | 'pelvis' | 'upperArm' | 'forearm' | 'hand' | 'thigh' | 'shank' | 'foot';

/** de Leva (1996) Table 4: segment mass, % of body mass */
export const DE_LEVA_MASS: Record<'male' | 'female', Record<SegKey, number>> = {
  male: { head: 6.94, thorax: 15.96, abdomen: 16.33, pelvis: 11.17, upperArm: 2.71, forearm: 1.62, hand: 0.61, thigh: 14.16, shank: 4.33, foot: 1.37 },
  female: { head: 6.68, thorax: 15.45, abdomen: 14.65, pelvis: 12.47, upperArm: 2.55, forearm: 1.38, hand: 0.56, thigh: 14.78, shank: 4.81, foot: 1.29 },
};
/** de Leva (1996) Table 4: longitudinal COM, % of segment length from the proximal joint (limbs) */
export const DE_LEVA_COM: Record<'male' | 'female', Partial<Record<SegKey, number>>> = {
  male: { upperArm: 57.72, forearm: 45.74, hand: 79.0, thigh: 40.95, shank: 44.59 },
  female: { upperArm: 57.54, forearm: 45.59, hand: 74.74, thigh: 36.12, shank: 44.16 },
};

export interface BodyMeasurements {
  height: number;
  ankleHeight?: number;
  footLength: number;
  feet?: { L?: { footWidth?: number }; R?: { footWidth?: number } };
  headWidth: number;
  headDepth: number;
  meshTop?: number;
  girths: Record<'chest' | 'waist' | 'hips', { width: number; depth: number; z: number }>;
}

export interface Segment {
  id: string;
  key: SegKey;
  side?: 'L' | 'R';
  massKg: number;
  /** centre of mass, world, m */
  com: Vec3;
  /** proxy: capsule between two points, a box, or a sphere */
  proxy: { type: 'capsule'; a: Vec3; b: Vec3; radius: number } | { type: 'box'; center: Vec3; halfExtents: Vec3 } | { type: 'sphere'; center: Vec3; radius: number };
}

export interface CharacterProxies {
  id: string;
  totalMassKg: number;
  /** 0 = female table, 1 = male table */
  gender: number;
  segments: Segment[];
  com: Vec3;
  /** support polygon of the feet on the ground (x, z), counter-clockwise; empty when no foot touches */
  support: Array<[number, number]>;
  /** signed distance from the COM ground projection to the support polygon edge, m (positive = inside) */
  balanceMargin: number;
  /** lowest point of each foot proxy, m (0 = on the ground plane) */
  footClearance: { L: number; R: number };
  /** forward direction of the body (from the feet), unit */
  forward: Vec3;
}

const J = (s: BodySkeleton, name: string): Vec3 => {
  const p = s.joints[name];
  if (!p) throw new Error(`skeleton has no joint ${name} (MakeHuman default skeleton expected)`);
  return p;
};

/** capsule radius whose volume at `density` holds `mass` over a length `len` (cylinder + two hemispheres) */
export function capsuleRadiusForMass(mass: number, len: number, density = LIMB_DENSITY): number {
  let lo = 0.001;
  let hi = 0.5;
  for (let i = 0; i < 60; i++) {
    const r = (lo + hi) / 2;
    const v = Math.PI * r * r * len + (4 / 3) * Math.PI * r ** 3;
    if (v * density > mass) hi = r;
    else lo = r;
  }
  return (lo + hi) / 2;
}

/** convex hull of 2-D points (monotone chain), counter-clockwise */
export function convexHull(points: Array<[number, number]>): Array<[number, number]> {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const crossZ = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Array<[number, number]> = [];
  for (const q of p) {
    while (lower.length >= 2 && crossZ(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Array<[number, number]> = [];
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && crossZ(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** signed distance from a point to a convex CCW polygon edge (positive inside) */
export function polygonMargin(poly: Array<[number, number]>, p: [number, number]): number {
  if (poly.length < 3) return -Infinity;
  let m = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const l = Math.hypot(ex, ez);
    // inward normal of a CCW edge in (x, z) is (−ez, ex)
    const d = (-ez * (p[0] - a[0]) + ex * (p[1] - a[1])) / l;
    m = Math.min(m, d);
  }
  return m;
}

export interface ProxyInput {
  id: string;
  skeleton: BodySkeleton;
  measurements: BodyMeasurements;
  /** generator macro: 0 = female … 1 = male */
  gender: number;
  /** total mass; default: skeleton.meshVolume × BODY_DENSITY */
  massKg?: number;
}

export function buildProxies(inp: ProxyInput): CharacterProxies {
  const s = inp.skeleton;
  const m = inp.measurements;
  const g = Math.min(1, Math.max(0, inp.gender));
  const M = inp.massKg ?? (s.meshVolume ? s.meshVolume * BODY_DENSITY : NaN);
  if (!(M > 20 && M < 250)) throw new Error(`${inp.id}: body mass ${M} kg is outside 20–250 kg (mesh volume ${s.meshVolume})`);
  const frac = (k: SegKey) => (g * DE_LEVA_MASS.male[k] + (1 - g) * DE_LEVA_MASS.female[k]) / 100;
  const comf = (k: SegKey) => (g * (DE_LEVA_COM.male[k] ?? 50) + (1 - g) * (DE_LEVA_COM.female[k] ?? 50)) / 100;
  const segs: Segment[] = [];
  const toeTip = (side: 'L' | 'R') => J(s, `toe3-3.${side}`);
  const forward = normalize(
    ((): Vec3 => {
      const f = sub(toeTip('L'), J(s, 'foot.L'));
      return [f[0], 0, f[2]];
    })(),
  );

  const limb = (key: SegKey, side: 'L' | 'R', a: Vec3, b: Vec3, comEnd?: Vec3) => {
    const mass = frac(key) * M;
    const len = dist(a, b);
    const r = capsuleRadiusForMass(mass, len);
    const comTo = comEnd ?? b;
    segs.push({ id: `${key}.${side}`, key, side, massKg: mass, com: add(a, scale(sub(comTo, a), comf(key))), proxy: { type: 'capsule', a, b, radius: r } });
  };
  const trunk = (key: SegKey, yLow: number, yHigh: number, g0: { width: number; depth: number }, cz: number) => {
    const mass = frac(key) * M;
    const c: Vec3 = [0, (yLow + yHigh) / 2, cz];
    segs.push({ id: key, key, massKg: mass, com: c, proxy: { type: 'box', center: c, halfExtents: [g0.width / 2, (yHigh - yLow) / 2, g0.depth / 2] } });
  };

  const hipL = J(s, 'upperleg01.L');
  const hipR = J(s, 'upperleg01.R');
  const hipY = (hipL[1] + hipR[1]) / 2;
  const sp3 = J(s, 'spine03');
  const sp1 = J(s, 'spine01');
  const neck = J(s, 'neck01');
  const pelvisLow = Math.min(m.girths.hips.z - 0.05, hipY - 0.05);
  trunk('pelvis', pelvisLow, sp3[1], m.girths.hips, (hipL[2] + sp3[2]) / 2);
  trunk('abdomen', sp3[1], sp1[1], m.girths.waist, (sp3[2] + sp1[2]) / 2);
  trunk('thorax', sp1[1], neck[1], m.girths.chest, (sp1[2] + neck[2]) / 2);
  // head (with neck, as in de Leva): sphere from the skull base to the top of the head
  const head = J(s, 'head');
  const top = m.meshTop ?? m.height;
  const hr = (m.headWidth + m.headDepth) / 4;
  const hc: Vec3 = [head[0], Math.max(head[1] + hr * 0.6, top - hr), head[2]];
  segs.push({ id: 'head', key: 'head', massKg: frac('head') * M, com: hc, proxy: { type: 'sphere', center: hc, radius: hr } });

  for (const side of ['L', 'R'] as const) {
    const knee = J(s, `lowerleg01.${side}`);
    const ankle = J(s, `foot.${side}`);
    limb('thigh', side, J(s, `upperleg01.${side}`), knee);
    limb('shank', side, knee, ankle);
    // foot: a box on the ground from the heel to the toe tip, as high as the ankle joint
    const tip = add(toeTip(side), scale(forward, 0.015));
    const fl = m.footLength;
    const fw = m.feet?.[side]?.footWidth ?? fl * 0.38;
    const ah = Math.max(0.04, Math.min(ankle[1], m.ankleHeight ?? ankle[1]));
    const heel = sub(tip, scale(forward, fl));
    const fc: Vec3 = [(heel[0] + tip[0]) / 2, ah / 2, (heel[2] + tip[2]) / 2];
    segs.push({ id: `foot.${side}`, key: 'foot', side, massKg: frac('foot') * M, com: fc, proxy: { type: 'box', center: fc, halfExtents: [fw / 2, ah / 2, fl / 2] } });
    const sh = J(s, `upperarm01.${side}`);
    const el = J(s, `lowerarm01.${side}`);
    const wr = J(s, `wrist.${side}`);
    limb('upperArm', side, sh, el);
    limb('forearm', side, el, wr);
    limb('hand', side, wr, J(s, `finger3-3.${side}`), J(s, `finger3-1.${side}`));
  }

  const total = segs.reduce((a, x) => a + x.massKg, 0);
  const com = scale(
    segs.reduce((a, x) => add(a, scale(x.com, x.massKg)), [0, 0, 0] as Vec3),
    1 / total,
  );
  const feet = segs.filter((x) => x.key === 'foot');
  const footLow = (x: Segment) => (x.proxy.type === 'box' ? x.proxy.center[1] - x.proxy.halfExtents[1] : NaN);
  const corners: Array<[number, number]> = [];
  for (const f of feet) {
    if (f.proxy.type !== 'box' || footLow(f) > 0.01) continue;
    const [hx, , hz] = f.proxy.halfExtents;
    const c = f.proxy.center;
    // box axes: forward (z) and lateral (x) rotated to the body's forward direction
    const lat: Vec3 = normalize(cross([0, 1, 0], forward));
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) {
        const p = add(add(c, scale(lat, sx * hx)), scale(forward, sz * hz));
        corners.push([p[0], p[2]]);
      }
  }
  const support = convexHull(corners);
  return {
    id: inp.id,
    totalMassKg: total,
    gender: g,
    segments: segs,
    com,
    support,
    balanceMargin: polygonMargin(support, [com[0], com[2]]),
    footClearance: { L: footLow(feet.find((f) => f.side === 'L')!), R: footLow(feet.find((f) => f.side === 'R')!) },
    forward,
  };
}

export interface RagdollOptions {
  /** hold the initial pose with joint motors (an "active" ragdoll); off = passive collapse */
  holdPose?: boolean;
  /**
   * pose-holding gain: each joint motor is a force-based PD whose stiffness is gain × (load mass × g × lever), the
   * gravity torque of the segments it holds with the lever horizontal, so the worst-case sag is about 1/gain rad
   * (30 → 1.9°). Damping is critical (ratio 1) for the load's inertia about the joint.
   */
  holdGain?: number;
  dampingRatio?: number;
  /**
   * passive joint damping of a limp body, N·m·s/rad (a zero-stiffness motor). Measured passive damping of human
   * joints is of the order of 0.1–1 N·m·s/rad; without any, a free twist (head on the neck) spins indefinitely.
   */
  passiveDamping?: number;
  /** collisions between non-adjacent segments (off: proxies of an A-pose overlap at the start) */
  selfCollision?: boolean;
  /** lift the whole body by this much before the start, m */
  lift?: number;
  durationS?: number;
  coordinates?: 'maximal' | 'reduced';
}

/** knee/elbow/ankle hinge limits, rad: flexion only for knee and elbow (sign set by the axis choice below) */
export const HINGE_LIMITS = { knee: [0, deg(140)] as [number, number], elbow: [0, deg(145)] as [number, number], ankle: [deg(-30), deg(30)] as [number, number] };

/** a ragdoll world: the proxies as dynamic bodies on a ground plane, joined at the skeleton's joints */
export function ragdollWorld(p: CharacterProxies, s: BodySkeleton, o: RagdollOptions = {}): PhysicsWorldInput {
  const lift = o.lift ?? 0.002;
  const up = (v: Vec3): Vec3 => [v[0], v[1] + lift, v[2]];
  const layer = 'character' as const;
  const collidesWith: Layer[] | undefined = o.selfCollision ? undefined : ['environment', 'prop', 'equipment', 'default', 'debris'];
  const bodies: BodySpec[] = [
    {
      id: 'ground',
      motion: 'fixed',
      position: [0, -0.5, 0],
      rotation: [0, 0, 0, 1],
      linearDamping: 0,
      angularDamping: 0,
      ccd: false,
      colliders: [{ shape: { type: 'box', halfExtents: [10, 0.5, 10] }, material: 'concrete', layer: 'environment', sensor: false }],
    },
  ];
  for (const seg of p.segments) {
    const pr = seg.proxy;
    let collider: BodySpec['colliders'][number];
    let pos: Vec3;
    if (pr.type === 'capsule') {
      pos = up(scale(add(pr.a, pr.b), 0.5));
      const d = normalize(sub(pr.b, pr.a));
      const half = Math.max(0, dist(pr.a, pr.b) / 2 - pr.radius);
      collider = {
        shape: { type: 'capsule', halfHeight: half, radius: pr.radius },
        offset: { position: [0, 0, 0], rotation: quatFromTo([0, 1, 0], d) },
        material: 'soft-tissue-contact',
        layer,
        collidesWith,
        sensor: false,
      };
    } else if (pr.type === 'box') {
      pos = up(pr.center);
      const yaw = Math.atan2(p.forward[0], p.forward[2]);
      collider = {
        shape: { type: 'box', halfExtents: pr.halfExtents },
        offset: { position: [0, 0, 0], rotation: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] },
        material: seg.key === 'foot' ? 'rubber' : 'soft-tissue-contact',
        layer,
        collidesWith,
        sensor: false,
      };
    } else {
      pos = up(pr.center);
      collider = { shape: { type: 'sphere', radius: pr.radius }, material: 'soft-tissue-contact', layer, collidesWith, sensor: false };
    }
    bodies.push({ id: seg.id, motion: 'dynamic', position: pos, rotation: [0, 0, 0, 1], massKg: seg.massKg, linearDamping: 0, angularDamping: 0, ccd: false, colliders: [collider], group: p.id });
  }
  const F = p.forward;
  const joints: JointSpec[] = [];
  const coords = o.coordinates ?? 'maximal';
  // measured: the solver binding applies no motor to reduced-coordinate joints, so a held pose would collapse
  if (o.holdPose && coords === 'reduced') throw new Error('pose holding needs joint motors, which the solver gives only to maximal-coordinate joints');
  const seg = new Map(p.segments.map((x) => [x.id, x]));
  // the body tree (parent → children) to find what each joint holds up
  const children = new Map<string, string[]>();
  const link = (a: string, b: string) => children.set(a, [...(children.get(a) ?? []), b]);
  const subtree = (id: string): string[] => [id, ...(children.get(id) ?? []).flatMap(subtree)];
  const gain = o.holdGain ?? 30;
  const zeta = o.dampingRatio ?? 1;
  /** force-based PD gains for a joint at `at` between parent a and child b (filled in after the tree is known) */
  const gains = (b: string, at: Vec3): { stiffness: number; damping: number } => {
    const distal = new Set(subtree(b));
    // standing: a joint whose distal side reaches a foot carries everything else; otherwise it carries its distal side
    const load = [...distal].some((id) => seg.get(id)?.key === 'foot') ? p.segments.filter((x) => !distal.has(x.id)) : p.segments.filter((x) => distal.has(x.id));
    const m = load.reduce((s, x) => s + x.massKg, 0);
    const c = scale(
      load.reduce((s, x) => add(s, scale(x.com, x.massKg)), [0, 0, 0] as Vec3),
      1 / m,
    );
    const lever = Math.max(dist(c, at), 0.02);
    const k = gain * m * STANDARD_GRAVITY * lever;
    return { stiffness: k, damping: 2 * zeta * Math.sqrt(k * m * lever * lever) };
  };
  const passive = (o.passiveDamping ?? 0.3) > 0 ? { target: 0, model: 'force' as const, stiffness: 0, damping: o.passiveDamping ?? 0.3 } : undefined;
  const pending: Array<() => void> = [];
  const sph = (id: string, a: string, b: string, at: Vec3) => {
    link(a, b);
    pending.push(() =>
      joints.push({
        id,
        type: 'spherical',
        bodyA: a,
        bodyB: b,
        anchor: up(at),
        collideConnected: false,
        coordinates: coords,
        motor: o.holdPose ? { target: [0, 0, 0], model: 'force', ...gains(b, at) } : passive,
      }),
    );
  };
  const hinge = (id: string, a: string, b: string, at: Vec3, axis: Vec3, limits: [number, number]) => {
    link(a, b);
    pending.push(() =>
      joints.push({
        id,
        type: 'revolute',
        bodyA: a,
        bodyB: b,
        anchor: up(at),
        axis,
        limits,
        collideConnected: false,
        coordinates: coords,
        motor: o.holdPose ? { target: 0, model: 'force', ...gains(b, at) } : passive,
      }),
    );
  };
  sph('lumbar', 'pelvis', 'abdomen', J(s, 'spine03'));
  sph('thoracic', 'abdomen', 'thorax', J(s, 'spine01'));
  sph('neck', 'thorax', 'head', J(s, 'neck01'));
  for (const side of ['L', 'R'] as const) {
    const knee = J(s, `lowerleg01.${side}`);
    const ankle = J(s, `foot.${side}`);
    const elbow = J(s, `lowerarm01.${side}`);
    const wrist = J(s, `wrist.${side}`);
    sph(`hip.${side}`, 'pelvis', `thigh.${side}`, J(s, `upperleg01.${side}`));
    // hinge axes: flexion is a positive rotation of the distal segment about axis = d × (−F) for the knee
    // (the shank swings backwards) and d × F for the elbow (the forearm swings forwards), d = distal direction
    hinge(`knee.${side}`, `thigh.${side}`, `shank.${side}`, knee, normalize(cross(normalize(sub(ankle, knee)), scale(F, -1))), HINGE_LIMITS.knee);
    hinge(`ankle.${side}`, `shank.${side}`, `foot.${side}`, ankle, normalize(cross([0, -1, 0], scale(F, -1))), HINGE_LIMITS.ankle);
    sph(`shoulder.${side}`, 'thorax', `upperArm.${side}`, J(s, `upperarm01.${side}`));
    hinge(`elbow.${side}`, `upperArm.${side}`, `forearm.${side}`, elbow, normalize(cross(normalize(sub(wrist, elbow)), F)), HINGE_LIMITS.elbow);
    sph(`wrist.${side}`, `forearm.${side}`, `hand.${side}`, wrist);
  }
  for (const f of pending) f();
  return {
    id: `ragdoll-${p.id}${o.holdPose ? '-hold' : ''}`,
    description: `${o.holdPose ? 'Pose-holding' : 'Passive'} ragdoll of ${p.id} (${p.segments.length} proxies, ${p.totalMassKg.toFixed(1)} kg)`,
    time: { durationS: o.durationS ?? 3, sampleHz: 24 },
    // measured on e2e-01 (docs/physics/CHARACTER_PHYSICS.md): with 8 iterations at 240 Hz the stiff motor chain does not
    // converge and the pose-holding figure tips over at the ankles after ~1.5 s; 16 holds it, 32 also halves the
    // friction creep of the planted feet (18.3 → 8.7 mm in 4 s)
    solver: { iterations: o.holdPose ? 32 : 8, contactHz: 120 },
    bodies,
    joints,
    record: { contacts: true, energy: true, particles: false },
  };
}

/** whole-body COM of a ragdoll sample (bodies by segment id); `origin` = each body's initial position */
export function sampleCom(p: CharacterProxies, sampleBodies: Record<string, { p: Vec3; q: Quat }>, origin: Record<string, Vec3>): Vec3 {
  let c: Vec3 = [0, 0, 0];
  for (const seg of p.segments) {
    const b = sampleBodies[seg.id];
    // bodies start unrotated, so the segment COM sits at a fixed offset in the body frame
    const off = rotate(b.q, sub(seg.com, origin[seg.id]));
    c = add(c, scale(add(b.p, off), seg.massKg));
  }
  return scale(c, 1 / p.totalMassKg);
}
