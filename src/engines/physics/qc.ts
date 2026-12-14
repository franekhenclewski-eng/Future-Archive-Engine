/**
 * Physical QC P01–P15: checks on a simulation result. Separate from the character gates C1–C15 (those judge a
 * body or a garment; these judge a simulation). Every threshold has its reason next to it; change one only with
 * the reason updated and docs/physics/PHYSICAL_QC.md in the same change.
 *
 * Status: pass | warn | fail | n/a (the check does not apply to this scene, or its input was not given).
 */
import type { PhysicsWorldSpec, SimulationResult } from './contracts.js';
import { rigidMaterial } from './materials.js';
import { stepsPerFrame } from './time.js';
import { add, dot, length, quatConj, quatMul, rotate, sub, type Quat, type Vec3 } from './units.js';

export type QcStatus = 'pass' | 'warn' | 'fail' | 'n/a';
export interface QcCheck {
  id: string;
  name: string;
  status: QcStatus;
  measured: string;
  threshold: string;
  why: string;
}

export const QC_THRESHOLDS = {
  /** P02: resting overlap at the end of the shot, m. 5 mm ≈ 2 px on a full-body 1080×1920 shot of a 1.75 m figure */
  restingPenetration: 0.005,
  /** P02: transient overlap (impacts) that is reported as a warning, m */
  transientPenetration: 0.02,
  /** P03: allowed energy gain in an undriven scene, fraction of the initial total + 0.01 J */
  energyGain: 0.01,
  /** P04: separation at a maximal-coordinate joint, m. Visible as a gap at a limb joint above ~5 mm */
  jointSeparation: 0.005,
  /** P05: world bound: a body this far from the origin has escaped (tunnelled or exploded), m */
  worldBound: 1000,
  /** P06: speed of a body expected at rest during the last 0.5 s, m/s. 1 cm/s is 0.4 mm per 24 fps frame */
  restSpeed: 0.01,
  /** P10: horizontal slide of a planted foot, m */
  footSlide: 0.01,
  /** P11: tolerance beyond a hinge limit, rad (2°): soft limits overshoot slightly under impact */
  limitTolerance: (2 * Math.PI) / 180,
  /** P12: cloth stretch after the first 0.5 s. Woven cotton elongates < 3 % under its own weight; 5 % reads as rubber */
  clothStrain: 0.05,
  /** P13: cloth particle inside a collider by more than this, m */
  clothPenetration: 0.002,
  /** P14: jointed mass ratio above which iterative solvers lose accuracy (guideline of PhysX, Jolt and Rapier docs) */
  massRatio: 100,
  /** P15: slowest acceptable simulation, wall seconds per simulated second (offline budget: 4 min per 10 s shot) */
  wallPerSimSecond: 24,
};

export interface QcOptions {
  /** P06: body ids expected to be at rest at the end */
  expectRest?: string[];
  /** P07: a second run of the same spec */
  repeat?: SimulationResult;
  /** P08: a run resumed from a checkpoint */
  resumed?: SimulationResult;
  /** P09: COM margin over the support polygon, m (from character.ts) */
  balanceMargin?: number;
  /** P10: foot body ids */
  feet?: string[];
  /** P13: colliders the cloth must not enter, with their final poses read from the result */
  clothColliders?: string[];
}

const fmt = (x: number, unit = '', d = 4) => `${Number.isFinite(x) ? Number(x.toFixed(d)) : String(x)}${unit}`;

/** separation at each maximal joint over all samples, and hinge angles relative to the start */
export function jointMetrics(spec: PhysicsWorldSpec, r: SimulationResult): { separation: Record<string, number>; hingeRange: Record<string, [number, number]> } {
  const bodies = new Map(spec.bodies.map((b) => [b.id, b]));
  const separation: Record<string, number> = {};
  const hingeRange: Record<string, [number, number]> = {};
  for (const j of spec.joints) {
    const A = bodies.get(j.bodyA)!;
    const B = bodies.get(j.bodyB)!;
    let la = rotate(quatConj(A.rotation), sub(j.anchor, A.position));
    const lb = rotate(quatConj(B.rotation), sub(j.anchor, B.position));
    // a joint that exists for a time window only is measured in that window only; one attached where the bodies
    // are when it begins has its anchor on A from that moment (the snap to a height included: the joint has to
    // close that distance, and it counts as separation until it has)
    const w = j.window;
    let attached = !w || w.attach !== 'at-activation';
    const rel0 = quatMul(quatConj(A.rotation), B.rotation);
    const axisA = j.axis ? rotate(quatConj(A.rotation), j.axis) : undefined;
    let sep = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of r.samples) {
      const a = s.bodies[j.bodyA];
      const b = s.bodies[j.bodyB];
      if (!a || !b) continue;
      if (w && (s.t < w.fromS - 1e-9 || (w.untilS !== undefined && s.t >= w.untilS - 1e-9))) continue;
      const wb = add(b.p, rotate(b.q, lb));
      if (!attached) {
        const at: Vec3 = [wb[0], w?.snapY ?? wb[1], wb[2]];
        la = rotate(quatConj(a.q as Quat), sub(at, a.p));
        attached = true;
      }
      const wa = add(a.p, rotate(a.q, la));
      sep = Math.max(sep, length(sub(wa, wb)));
      if (j.type === 'revolute' && axisA) {
        const rel = quatMul(quatConj(a.q as Quat), b.q as Quat);
        const d = quatMul(quatConj(rel0), rel);
        const n = Math.hypot(...axisA);
        const ang = 2 * Math.atan2(dot([d[0], d[1], d[2]], axisA) / n, d[3]);
        const wrapped = ang > Math.PI ? ang - 2 * Math.PI : ang < -Math.PI ? ang + 2 * Math.PI : ang;
        lo = Math.min(lo, wrapped);
        hi = Math.max(hi, wrapped);
      }
    }
    separation[j.id] = sep;
    if (j.type === 'revolute') hingeRange[j.id] = [lo, hi];
  }
  return { separation, hingeRange };
}

/** distance from p to a collider surface (negative = inside), for sphere, box and capsule shapes */
export function shapeDistance(shape: { type: string; radius?: number; halfExtents?: Vec3; halfHeight?: number }, local: Vec3): number {
  if (shape.type === 'sphere') return length(local) - shape.radius!;
  if (shape.type === 'capsule') {
    const y = Math.max(-shape.halfHeight!, Math.min(shape.halfHeight!, local[1]));
    return length([local[0], local[1] - y, local[2]]) - shape.radius!;
  }
  if (shape.type === 'box') {
    const h = shape.halfExtents!;
    const q: Vec3 = [Math.abs(local[0]) - h[0], Math.abs(local[1]) - h[1], Math.abs(local[2]) - h[2]];
    const out = length([Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0)]);
    return out + Math.min(Math.max(q[0], q[1], q[2]), 0);
  }
  return NaN;
}

export function physicalQc(spec: PhysicsWorldSpec, r: SimulationResult, o: QcOptions = {}): QcCheck[] {
  const T = QC_THRESHOLDS;
  const out: QcCheck[] = [];
  const push = (id: string, name: string, status: QcStatus, measured: string, threshold: string, why: string) => out.push({ id, name, status, measured, threshold, why });
  const dynamic = spec.bodies.filter((b) => b.motion === 'dynamic').map((b) => b.id);
  const driven = spec.bodies.some((b) => b.motion === 'kinematic') || spec.joints.some((j) => j.motor) || spec.cloths.length > 0 || spec.softBodies.length > 0;

  // P01 numerical validity
  const sampleBad = r.samples.some((s) => Object.values(s.bodies).some((b) => [...b.p, ...b.q, ...b.v, ...b.w].some((x) => !Number.isFinite(x))));
  push(
    'P01',
    'numerical validity',
    r.nonFinite || sampleBad ? 'fail' : 'pass',
    r.nonFinite || sampleBad ? 'non-finite values in the state' : 'all values finite',
    'no NaN or Inf',
    'a non-finite value means the solver diverged',
  );

  // P02 penetration
  if (!spec.record.contacts) push('P02', 'contact penetration', 'n/a', 'contacts not recorded', '—', 'enable record.contacts');
  else {
    const resting = r.contacts.filter((c) => c.last >= r.samples.at(-1)!.t - 1e-9);
    const rest = Math.max(0, ...resting.map((c) => c.lastPenetration));
    const peak = Math.max(0, ...r.contacts.map((c) => c.maxPenetration));
    const status: QcStatus = rest > T.restingPenetration ? 'fail' : peak > T.transientPenetration ? 'warn' : 'pass';
    push(
      'P02',
      'contact penetration',
      status,
      `resting ${fmt(rest * 1000, ' mm', 2)}, peak ${fmt(peak * 1000, ' mm', 2)}`,
      `resting ≤ ${T.restingPenetration * 1000} mm; peak ≤ ${T.transientPenetration * 1000} mm (warn)`,
      'overlap is visible as interpenetration on screen',
    );
  }

  // P03 energy
  const e = r.samples.filter((s) => s.kinetic !== undefined).map((s) => s.kinetic! + s.potential!);
  if (!e.length || driven)
    push('P03', 'energy conservation', 'n/a', driven ? 'scene is driven (motors, kinematic bodies or deformables)' : 'energy not recorded', '—', 'only an undriven rigid scene must not gain energy');
  else {
    const gain = Math.max(...e) - e[0];
    const lim = Math.abs(e[0]) * T.energyGain + 0.01;
    push(
      'P03',
      'energy conservation',
      gain > lim ? 'fail' : 'pass',
      `max gain ${fmt(gain, ' J')}`,
      `≤ ${fmt(lim, ' J')} (1 % of the initial ${fmt(e[0], ' J')} + 0.01 J)`,
      'energy gain without a driver is numerical instability',
    );
  }

  // P04 joint separation, P11 limits
  const jm = jointMetrics(spec, r);
  const maximal = spec.joints.filter((j) => j.coordinates === 'maximal');
  if (!spec.joints.length) push('P04', 'joint integrity', 'n/a', 'no joints', '—', '');
  else {
    const worst = maximal.length ? Math.max(...maximal.map((j) => jm.separation[j.id])) : 0;
    const reducedWorst = Math.max(0, ...spec.joints.filter((j) => j.coordinates === 'reduced').map((j) => jm.separation[j.id]));
    push(
      'P04',
      'joint integrity',
      Math.max(worst, reducedWorst) > T.jointSeparation ? 'fail' : 'pass',
      `max separation ${fmt(Math.max(worst, reducedWorst) * 1000, ' mm', 3)}`,
      `≤ ${T.jointSeparation * 1000} mm`,
      'a gap at a joint shows as a detached limb',
    );
  }
  const hinges = spec.joints.filter((j) => j.type === 'revolute' && j.limits);
  if (!hinges.length) push('P11', 'joint limits', 'n/a', 'no limited hinges', '—', '');
  else {
    let worst = 0;
    let at = '';
    for (const j of hinges) {
      const [lo, hi] = jm.hingeRange[j.id];
      const over = Math.max(j.limits![0] - lo, hi - j.limits![1], 0);
      if (over > worst) {
        worst = over;
        at = j.id;
      }
    }
    push(
      'P11',
      'joint limits',
      worst > T.limitTolerance ? 'fail' : 'pass',
      worst > 0 ? `${at} beyond its limit by ${fmt((worst * 180) / Math.PI, '°', 2)}` : 'all hinges inside their limits',
      `≤ 2° beyond`,
      'a hinge past its anatomical range reads as a broken joint',
    );
  }

  // P05 containment
  const last = r.samples.at(-1)!;
  const escaped = dynamic.filter((id) => length(last.bodies[id].p) > T.worldBound);
  push(
    'P05',
    'containment (tunnelling, explosion)',
    escaped.length ? 'fail' : 'pass',
    escaped.length ? `escaped: ${escaped.join(', ')}` : 'all dynamic bodies inside the world bound',
    `|p| ≤ ${T.worldBound} m`,
    'a body far from the scene tunnelled through geometry or was ejected',
  );

  // P06 rest
  if (!o.expectRest?.length) push('P06', 'rest stability', 'n/a', 'no bodies expected at rest', '—', '');
  else {
    const tail = r.samples.filter((s) => s.t >= last.t - 0.5);
    const speed = Math.max(...tail.flatMap((s) => o.expectRest!.map((id) => length(s.bodies[id].v))));
    push(
      'P06',
      'rest stability',
      speed > T.restSpeed ? 'fail' : 'pass',
      `max speed in the last 0.5 s ${fmt(speed * 1000, ' mm/s', 2)}`,
      `≤ ${T.restSpeed * 1000} mm/s`,
      'jitter of a resting object is visible frame to frame',
    );
  }

  // P07, P08
  push(
    'P07',
    'determinism (repeat run)',
    !o.repeat ? 'n/a' : o.repeat.stateHash === r.stateHash ? 'pass' : 'fail',
    o.repeat ? `${r.stateHash} vs ${o.repeat.stateHash}` : 'no repeat run given',
    'identical state hash',
    'caching and review need the same result every time',
  );
  push(
    'P08',
    'checkpoint and resume',
    !o.resumed ? 'n/a' : o.resumed.stateHash === r.stateHash ? 'pass' : 'fail',
    o.resumed ? `${r.stateHash} vs ${o.resumed.stateHash}` : 'no resumed run given',
    'identical state hash',
    'a resumed long simulation must equal the uninterrupted one',
  );

  // P09 balance
  push(
    'P09',
    'character balance',
    o.balanceMargin === undefined ? 'n/a' : o.balanceMargin >= 0 ? 'pass' : 'fail',
    o.balanceMargin === undefined ? 'no character' : `COM margin ${fmt(o.balanceMargin * 1000, ' mm', 1)}`,
    'COM projection inside the support polygon',
    'a standing pose with the COM outside the feet would fall',
  );

  // P10 foot slide
  if (!o.feet?.length) push('P10', 'foot sliding', 'n/a', 'no feet named', '—', '');
  else {
    let slide = 0;
    for (const f of o.feet) {
      const planted = r.samples.filter((s) => s.bodies[f] && s.bodies[f].p[1] < 0.1 && length(s.bodies[f].v) < 0.05);
      if (planted.length > 1) {
        const p0 = planted[0].bodies[f].p;
        for (const s of planted) slide = Math.max(slide, Math.hypot(s.bodies[f].p[0] - p0[0], s.bodies[f].p[2] - p0[2]));
      }
    }
    push('P10', 'foot sliding', slide > T.footSlide ? 'fail' : 'pass', `max planted slide ${fmt(slide * 1000, ' mm', 1)}`, `≤ ${T.footSlide * 1000} mm`, 'a sliding planted foot reads as skating');
  }

  // P12, P13 cloth
  if (!r.cloths.length) {
    push('P12', 'cloth stretch', 'n/a', 'no cloth', '—', '');
    push('P13', 'cloth–collider clearance', 'n/a', 'no cloth', '—', '');
  } else {
    const skip = Math.ceil(0.5 * spec.time.sampleHz);
    const worst = Math.max(...r.cloths.map((c) => Math.max(0, ...c.maxStrain.slice(skip))));
    push(
      'P12',
      'cloth stretch',
      worst > T.clothStrain ? 'fail' : 'pass',
      `max structural strain after 0.5 s ${fmt(worst * 100, ' %', 2)}`,
      `≤ ${T.clothStrain * 100} %`,
      'woven fabric that stretches more reads as rubber',
    );
    const ids = o.clothColliders ?? [];
    const withPos = r.cloths.filter((c) => c.positions);
    if (!ids.length || !withPos.length) push('P13', 'cloth–collider clearance', 'n/a', !ids.length ? 'no colliders named' : 'particles not recorded', '—', '');
    else {
      let minD = Infinity;
      for (const c of withPos) {
        for (const id of ids) {
          const b = spec.bodies.find((x) => x.id === id)!;
          const pose = last.bodies[id];
          for (const col of b.colliders) {
            const off = col.offset ?? { position: [0, 0, 0] as Vec3, rotation: [0, 0, 0, 1] as Quat };
            const q = quatMul(pose.q as Quat, off.rotation as Quat);
            const origin = add(pose.p, rotate(pose.q as Quat, off.position as Vec3));
            for (let i = 0; i < c.positions!.length; i += 3) {
              const local = rotate(quatConj(q), sub([c.positions![i], c.positions![i + 1], c.positions![i + 2]], origin));
              const d = shapeDistance(col.shape as never, local);
              if (Number.isFinite(d)) minD = Math.min(minD, d);
            }
          }
        }
      }
      push(
        'P13',
        'cloth–collider clearance',
        minD < -T.clothPenetration ? 'fail' : 'pass',
        `min particle distance ${fmt(minD * 1000, ' mm', 2)}`,
        `≥ −${T.clothPenetration * 1000} mm`,
        'cloth inside a body or prop is the C5 failure class',
      );
    }
  }

  // P14 plausibility
  const issues: string[] = [];
  const fpf = stepsPerFrame(spec.time.stepHz, 24);
  if (!fpf.exact) issues.push(`step rate ${spec.time.stepHz} Hz is not a multiple of 24 fps`);
  const mass = (id: string) => {
    const b = spec.bodies.find((x) => x.id === id)!;
    if (b.massKg) return b.massKg;
    return b.colliders.reduce((s, c) => s + (c.densityKgM3 ?? rigidMaterial(c.material)?.densityKgM3 ?? 0) * volume(c.shape as never), 0);
  };
  for (const j of spec.joints) {
    const a = spec.bodies.find((x) => x.id === j.bodyA)!;
    const b = spec.bodies.find((x) => x.id === j.bodyB)!;
    if (a.motion !== 'dynamic' || b.motion !== 'dynamic') continue;
    const ratio = Math.max(mass(a.id), mass(b.id)) / Math.max(1e-9, Math.min(mass(a.id), mass(b.id)));
    if (ratio > T.massRatio) issues.push(`${j.id}: mass ratio ${ratio.toFixed(0)}`);
  }
  for (const id of dynamic) {
    const m = mass(id);
    if (m < 0.001 || m > 10000) issues.push(`${id}: mass ${m.toFixed(4)} kg outside 1 g–10 t`);
  }
  push(
    'P14',
    'scene plausibility',
    issues.length ? 'warn' : 'pass',
    issues.length ? issues.join('; ') : 'masses, ratios and rates plausible',
    `jointed mass ratio ≤ ${T.massRatio}; 1 g ≤ m ≤ 10 t; step a multiple of 24 fps`,
    'implausible inputs produce plausible-looking wrong motion',
  );

  // P15 performance
  const wallPerSim = r.perf.wallMs / 1000 / Math.max(1e-9, (r.time.steps + r.time.warmupSteps) / r.time.stepHz);
  push(
    'P15',
    'performance budget',
    wallPerSim > T.wallPerSimSecond ? 'warn' : 'pass',
    `${fmt(wallPerSim, ' s per simulated s', 3)} (${fmt(r.perf.msPerStep, ' ms/step', 3)})`,
    `≤ ${T.wallPerSimSecond} s per simulated s`,
    'an offline shot budget of 4 min per 10 s of simulation',
  );
  return out;
}

export function volume(shape: { type: string; radius?: number; halfExtents?: Vec3; halfHeight?: number }): number {
  switch (shape.type) {
    case 'sphere':
      return (4 / 3) * Math.PI * shape.radius! ** 3;
    case 'box':
      return 8 * shape.halfExtents![0] * shape.halfExtents![1] * shape.halfExtents![2];
    case 'capsule':
      return Math.PI * shape.radius! ** 2 * 2 * shape.halfHeight! + (4 / 3) * Math.PI * shape.radius! ** 3;
    case 'cylinder':
      return Math.PI * shape.radius! ** 2 * 2 * shape.halfHeight!;
    default:
      return 0;
  }
}

export const qcSummary = (checks: QcCheck[]) => ({
  fail: checks.filter((c) => c.status === 'fail').map((c) => c.id),
  warn: checks.filter((c) => c.status === 'warn').map((c) => c.id),
  pass: checks.filter((c) => c.status === 'pass').map((c) => c.id),
});
