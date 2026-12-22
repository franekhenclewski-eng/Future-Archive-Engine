/**
 * Rapier adapter (Apache-2.0, dimforge). Uses the deterministic build: the same inputs give bit-identical results
 * on every platform the WASM runs on (docs/physics/adr/ADR-002-rigid-technology.md). Loaded on first use only, so
 * nothing in FAE pays for the WASM unless it simulates.
 *
 * Mapping notes (each is a documented approximation, not a silent change):
 * - substeps: the step is split into `substeps` equal Rapier steps;
 * - friction pairs combine by the mean, restitution by the larger value (FAE's rule, materials.ts);
 * - cloth stiffness: stretch/shear moduli (N/m) and areal density become spring natural frequencies
 *   f = √(k / m) / 2π per particle; frequencies above twice the step rate are capped there and reported, and
 *   shear springs are floored at half the stretch frequency (lattice stability; reported);
 * - worlds with cloth or soft bodies: every RENEW_STEPS steps the contact state is taken anew from the world's own
 *   snapshot, because a snapshot does not carry all of it (below); such a world can be saved only at those steps;
 * - spherical joints take no cone limit; reduced-coordinate joints take no motor in this binding (both reported).
 */
import type * as RapierNS from '@dimforge/rapier3d-deterministic-compat';
import type { BodySample, BodySpec, ClothSpec, PhysicsWorldSpec, Shape } from '../contracts.js';
import { LAYERS } from '../contracts.js';
import { specHash } from '../fingerprint.js';
import { clothMaterial, rigidMaterial, softMaterial } from '../materials.js';
import type { ClothTopology, SolverAdapter, SolverCapabilities, SolverInstance, StepContact, StepEvent } from '../solver.js';
import { approximations, snapshotOrigin, unsupported } from '../solver.js';
import { samplePath } from '../time.js';
import { add, quatConj, quatMul, rotate, sub, type Quat, type Vec3 } from '../units.js';

const diff = sub;

type R = typeof RapierNS;

export const RAPIER_PACKAGE = '@dimforge/rapier3d-deterministic-compat';
/** pinned in package.json; recorded in every fingerprint */
export const RAPIER_VERSION = '0.21.0';

/**
 * Rapier 0.21.0 keeps state of the contacts of cloth and soft bodies in its narrow phase that a snapshot leaves out: a
 * restored world is equal in every byte of its next snapshot, and its next step already differs from that of the world
 * it was taken from. So a run with such bodies replaces its narrow phase by that of its own snapshot every this many
 * steps (the warm-up counts), and a snapshot is taken only right after that: the run that goes on and the run that is
 * restored then have the same contact state. Rigid worlds resume bit for bit without it and are left alone.
 */
export const RENEW_STEPS = 10;
const deformable = (spec: PhysicsWorldSpec): boolean => spec.cloths.length + spec.softBodies.length > 0;

let loading: Promise<R> | undefined;
/** Loads and initialises Rapier once per process; a failed load is not cached, so a later call retries. */
export function loadRapier(): Promise<R> {
  loading ??= (async () => {
    const mod = await import('@dimforge/rapier3d-deterministic-compat');
    const R = (mod as unknown as { default: R }).default ?? (mod as unknown as R);
    await R.init();
    return R;
  })().catch((e: unknown) => {
    loading = undefined;
    throw e;
  });
  return loading;
}

export const RAPIER_CAPABILITIES: SolverCapabilities = {
  rigidBodies: true,
  kinematicBodies: true,
  ccd: true,
  sensors: true,
  maximalJoints: ['fixed', 'spherical', 'revolute', 'prismatic'],
  reducedJoints: ['fixed', 'spherical', 'revolute', 'prismatic'],
  jointLimits: ['revolute', 'prismatic'],
  motors: { maximal: ['spherical', 'revolute', 'prismatic'], reduced: [] },
  cloth: true,
  softBodiesFem: true,
  snapshot: true,
  crossPlatformDeterminism: true,
  contactManifolds: true,
};

const v3 = (v: Vec3) => ({ x: v[0], y: v[1], z: v[2] });
const q4 = (q: Quat) => ({ x: q[0], y: q[1], z: q[2], w: q[3] });
const arr3 = (v: { x: number; y: number; z: number }): Vec3 => [v.x, v.y, v.z];

function layerGroups(layer: string, collidesWith?: string[]): number {
  const bit = (l: string) => 1 << LAYERS.indexOf(l as (typeof LAYERS)[number]);
  const member = bit(layer);
  const filter = collidesWith ? collidesWith.reduce((m, l) => m | bit(l), 0) : 0xffff;
  return ((member & 0xffff) << 16) | (filter & 0xffff);
}

function shapeDesc(R: R, s: Shape): RapierNS.ColliderDesc {
  switch (s.type) {
    case 'sphere':
      return R.ColliderDesc.ball(s.radius);
    case 'box':
      return R.ColliderDesc.cuboid(...s.halfExtents);
    case 'capsule':
      return R.ColliderDesc.capsule(s.halfHeight, s.radius);
    case 'cylinder':
      return R.ColliderDesc.cylinder(s.halfHeight, s.radius);
    case 'convex': {
      const d = R.ColliderDesc.convexHull(new Float32Array(s.points.flat()));
      if (!d) throw new Error('convex hull of the given points could not be built (degenerate)');
      return d;
    }
    case 'trimesh':
      return R.ColliderDesc.trimesh(new Float32Array(s.vertices.flat()), new Uint32Array(s.indices.flat()));
  }
}

/** spring natural frequency of a particle of mass m on a spring of stiffness k, capped at `cap` */
function springHz(k: number, m: number, cap: number): { hz: number; capped: boolean } {
  const hz = Math.sqrt(k / m) / (2 * Math.PI);
  return hz > cap ? { hz: cap, capped: true } : { hz, capped: false };
}

interface Built {
  world: RapierNS.World;
  bodyIds: string[];
  bodyHandles: number[];
  colliderOwner: Map<number, string>;
  cloth: Map<string, { handle: number; gridToParticle: number[]; topology: ClothTopology }>;
  soft: Map<string, { handle: number }>;
  warnings: string[];
}

function build(R: R, spec: PhysicsWorldSpec): Built {
  const warnings = approximations(spec, RAPIER_CAPABILITIES);
  const world = new R.World(v3(spec.gravity));
  world.timestep = 1 / spec.time.stepHz / spec.time.substeps;
  world.numSolverIterations = spec.solver.iterations;
  world.integrationParameters.contact_natural_frequency = spec.solver.contactHz;
  const bodyIds: string[] = [];
  const bodyHandles: number[] = [];
  const colliderOwner = new Map<number, string>();
  const byId = new Map<string, RapierNS.RigidBody>();
  const specById = new Map<string, BodySpec>();

  for (const b of spec.bodies) {
    const d = b.motion === 'dynamic' ? R.RigidBodyDesc.dynamic() : b.motion === 'fixed' ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.kinematicPositionBased();
    d.setTranslation(...b.position)
      .setRotation(q4(b.rotation))
      .setLinearDamping(b.linearDamping)
      .setAngularDamping(b.angularDamping)
      .setCcdEnabled(b.ccd)
      .setCanSleep(false); // sleeping would make results depend on wake-up order; off for reproducible shots
    if (b.linearVelocity) d.setLinvel(...b.linearVelocity);
    if (b.angularVelocity) d.setAngvel(v3(b.angularVelocity));
    const body = world.createRigidBody(d);
    const cols: Array<{ col: RapierNS.Collider; density: number }> = [];
    for (const c of b.colliders) {
      const m = rigidMaterial(c.material);
      if (!m) throw new Error(`${b.id}: unknown rigid material ${c.material}`);
      const density = c.densityKgM3 ?? m.densityKgM3;
      const cd = shapeDesc(R, c.shape)
        .setDensity(density)
        .setFriction(m.friction)
        .setRestitution(m.restitution)
        .setFrictionCombineRule(R.CoefficientCombineRule.Average)
        .setRestitutionCombineRule(R.CoefficientCombineRule.Max)
        .setSensor(c.sensor)
        .setCollisionGroups(layerGroups(c.layer, c.collidesWith))
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS);
      if (c.sensor) cd.setActiveCollisionTypes(R.ActiveCollisionTypes.ALL);
      if (c.offset) cd.setTranslation(...c.offset.position).setRotation(q4(c.offset.rotation));
      const col = world.createCollider(cd, body);
      colliderOwner.set(col.handle, b.id);
      cols.push({ col, density });
    }
    if (b.massKg !== undefined && b.motion === 'dynamic') {
      body.recomputeMassPropertiesFromColliders();
      const m0 = body.mass();
      if (!(m0 > 0)) throw new Error(`${b.id}: massKg given but the colliders have no volume`);
      for (const { col, density } of cols) col.setDensity((density * b.massKg) / m0);
      body.recomputeMassPropertiesFromColliders();
    }
    bodyIds.push(b.id);
    bodyHandles.push(body.handle);
    byId.set(b.id, body);
    specById.set(b.id, b);
  }

  for (const j of spec.joints) {
    // joints with a time window are created and removed while stepping (instance)
    if (j.window) continue;
    const a = byId.get(j.bodyA)!;
    const b = byId.get(j.bodyB)!;
    const sa = specById.get(j.bodyA)!;
    const sb = specById.get(j.bodyB)!;
    const local = (s: BodySpec, p: Vec3) => rotate(quatConj(s.rotation), sub(p, s.position));
    const la = v3(local(sa, j.anchor));
    const lb = v3(local(sb, j.anchor));
    let data: RapierNS.JointData;
    switch (j.type) {
      case 'fixed':
        data = R.JointData.fixed(la, q4(quatConj(sa.rotation)), lb, q4(quatConj(sb.rotation)));
        break;
      case 'spherical':
        data = R.JointData.spherical(la, lb);
        break;
      case 'revolute':
        data = R.JointData.revoluteWithAxes(la, lb, v3(rotate(quatConj(sa.rotation), j.axis!)), v3(rotate(quatConj(sb.rotation), j.axis!)));
        break;
      case 'prismatic': {
        const d = sa.rotation.reduce((s, x, i) => s + Math.abs(x - sb.rotation[i]), 0);
        if (d > 1e-6) warnings.push(`${j.id}: prismatic axis taken in ${j.bodyA}'s frame; the bodies start rotated differently`);
        data = R.JointData.prismatic(la, lb, v3(rotate(quatConj(sa.rotation), j.axis!)));
        break;
      }
    }
    if (j.limits && (j.type === 'revolute' || j.type === 'prismatic')) {
      data.limitsEnabled = true;
      data.limits = [j.limits[0], j.limits[1]];
    }
    if (j.coordinates === 'reduced') {
      const mj = world.createMultibodyJoint(data, a, b, true);
      if (!mj) throw new Error(`${j.id}: the reduced joint closes a loop or reparents ${j.bodyB}`);
      mj.setContactsEnabled(j.collideConnected);
    } else {
      const ij = world.createImpulseJoint(data, a, b, true);
      ij.setContactsEnabled(j.collideConnected);
      // limits set on the descriptor are not carried into impulse joints by this binding: set them on the joint
      if (j.limits && (j.type === 'revolute' || j.type === 'prismatic')) (ij as RapierNS.UnitImpulseJoint).setLimits(j.limits[0], j.limits[1]);
      if (j.motor) {
        const { target, stiffness, damping } = j.motor;
        const model = j.motor.model === 'force' ? R.MotorModel.ForceBased : R.MotorModel.AccelerationBased;
        if (j.type === 'revolute' || j.type === 'prismatic') {
          if (typeof target !== 'number') throw new Error(`${j.id}: a ${j.type} motor target is one number`);
          (ij as RapierNS.UnitImpulseJoint).configureMotorModel(model);
          (ij as RapierNS.UnitImpulseJoint).configureMotorPosition(target, stiffness, damping);
        } else if (j.type === 'spherical') {
          const t = typeof target === 'number' ? [target, target, target] : target;
          // binding quirk (measured, 0.21.0): a spherical joint reports type Generic, so the JS object has no motor
          // methods; the raw joint set call drives the same Rust motor (holding a 1 m arm: 3.8 cm sag vs a free swing)
          const raw = (
            ij as unknown as { rawSet: { jointConfigureMotorModel(h: number, ax: number, m: number): void; jointConfigureMotorPosition(h: number, ax: number, t: number, k: number, d: number): void } }
          ).rawSet;
          [R.JointAxis.AngX, R.JointAxis.AngY, R.JointAxis.AngZ].forEach((ax, k) => {
            raw.jointConfigureMotorModel(ij.handle, ax, model);
            raw.jointConfigureMotorPosition(ij.handle, ax, t[k], stiffness, damping);
          });
        }
      }
    }
  }

  const cloth = new Map<string, { handle: number; gridToParticle: number[]; topology: ClothTopology }>();
  for (const c of spec.cloths) cloth.set(c.id, buildCloth(R, world, spec, c, byId, warnings));

  const soft = new Map<string, { handle: number }>();
  for (const s of spec.softBodies) {
    const m = softMaterial(s.material)!;
    const [nx, ny, nz] = s.box.resolution;
    const mat = new R.SoftBodyMaterial();
    mat.youngModulus = m.youngModulusPa;
    mat.poissonRatio = m.poissonRatio;
    mat.elasticDampingRatio = m.dampingRatio;
    const vol = 8 * s.box.halfExtents[0] * s.box.halfExtents[1] * s.box.halfExtents[2];
    const d = R.SoftBodyDesc.cuboid(v3(s.box.center), v3(s.box.halfExtents), nx, ny, nz)
      .setMaterial(mat)
      .setCellModel(s.model === 'neo-hookean' ? R.SoftBodyCellModel.NeoHookean : R.SoftBodyCellModel.Corotational)
      .setSolver(R.SoftBodySolver.Fem)
      .setMass(m.densityKgM3 * vol)
      .setCanSleep(false);
    const sb = world.createSoftBody(d);
    if (s.pinAboveY !== undefined) {
      const p = sb.particlePositions();
      for (let i = 0; i < sb.numParticles(); i++) if (p[3 * i + 1] >= s.pinAboveY - 1e-6) sb.setParticlePinned(i, true);
    }
    soft.set(s.id, { handle: sb.handle });
  }

  return { world, bodyIds, bodyHandles, colliderOwner, cloth, soft, warnings };
}

function buildCloth(R: R, world: RapierNS.World, spec: PhysicsWorldSpec, c: ClothSpec, byId: Map<string, RapierNS.RigidBody>, warnings: string[]) {
  const m = clothMaterial(c.material)!;
  const { origin, u, v, nu, nv } = c.grid;
  const du: Vec3 = [u[0] / (nu - 1), u[1] / (nu - 1), u[2] / (nu - 1)];
  const dv: Vec3 = [v[0] / (nv - 1), v[1] / (nv - 1), v[2] / (nv - 1)];
  const area = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
  const mass = m.arealDensityKgM2 * area;
  const pm = mass / (nu * nv);
  // measured (docs/physics/TECHNOLOGY_AUDIT.md): 480 Hz springs are stable at a 240 Hz step; the cap is 2× the step
  const cap = 2 * spec.time.stepHz;
  const warp = springHz(m.stretchNPerM[0], pm, cap);
  const weft = springHz(m.stretchNPerM[1], pm, cap);
  // a woven sheet shears easily (trellising), but in a mass-spring lattice soft diagonal springs let the
  // structural edges stretch too (11 % vs 3 % measured on a hanging sheet). Floor: half the weaker stretch frequency.
  const shearPhysical = springHz(m.shearNPerM, pm, cap);
  const shearFloor = 0.5 * Math.min(warp.hz, weft.hz);
  const shear = { hz: Math.max(shearPhysical.hz, shearFloor), capped: shearPhysical.capped };
  if (shearPhysical.hz < shearFloor) warnings.push(`${c.id}: shear springs raised from ${shearPhysical.hz.toFixed(0)} Hz to ${shearFloor.toFixed(0)} Hz (lattice floor: half the stretch frequency)`);
  const h = Math.min(Math.hypot(...du), Math.hypot(...dv));
  const bend = springHz(m.bendNm / (h * h), pm, cap);
  const capped = [
    ['warp', warp],
    ['weft', weft],
    ['shear', shear],
    ['bend', bend],
  ]
    .filter(([, x]) => (x as { capped: boolean }).capped)
    .map(([n]) => n);
  if (capped.length) warnings.push(`${c.id}: ${capped.join(', ')} stiffness of ${m.id} capped at ${cap} Hz (twice the step rate); measured stretch is in the result`);
  const mat = new R.SoftBodyMaterial();
  mat.edgeSoftness = { naturalFrequency: warp.hz, dampingRatio: m.dampingRatio };
  mat.bendSoftness = { naturalFrequency: bend.hz, dampingRatio: m.dampingRatio };
  const d = R.SoftBodyDesc.clothAnisotropic(
    v3(origin),
    v3(du),
    v3(dv),
    nu,
    nv,
    { naturalFrequency: warp.hz, dampingRatio: m.dampingRatio },
    { naturalFrequency: weft.hz, dampingRatio: m.dampingRatio },
    { naturalFrequency: shear.hz, dampingRatio: m.dampingRatio },
  )
    .setMaterial(mat)
    .setMass(mass)
    .setSelfContacts(c.selfCollision)
    .setAdditionalSolverIterations(c.extraIterations)
    // collision radius: half the fabric thickness, at least a fifth of the particle spacing (thin sheets tunnel)
    .setParticleRadius(Math.max(m.thicknessM / 2, h * 0.2))
    .setCanSleep(false);
  const sb = world.createSoftBody(d);
  const n = sb.numParticles();
  if (n !== nu * nv) throw new Error(`${c.id}: the solver made ${n} particles for a ${nu}×${nv} grid`);
  // grid (i, j) → particle index, by position (the binding does not document its ordering)
  const p = sb.particlePositions();
  const gridToParticle = new Array<number>(n).fill(-1);
  const uu = du[0] * du[0] + du[1] * du[1] + du[2] * du[2];
  const vv = dv[0] * dv[0] + dv[1] * dv[1] + dv[2] * dv[2];
  const uv = du[0] * dv[0] + du[1] * dv[1] + du[2] * dv[2];
  const det = uu * vv - uv * uv;
  for (let k = 0; k < n; k++) {
    const r: Vec3 = [p[3 * k] - origin[0], p[3 * k + 1] - origin[1], p[3 * k + 2] - origin[2]];
    const ru = r[0] * du[0] + r[1] * du[1] + r[2] * du[2];
    const rv = r[0] * dv[0] + r[1] * dv[1] + r[2] * dv[2];
    const i = Math.round((ru * vv - rv * uv) / det);
    const j = Math.round((rv * uu - ru * uv) / det);
    gridToParticle[i + j * nu] = k;
  }
  if (gridToParticle.includes(-1)) throw new Error(`${c.id}: particle positions do not match the grid`);
  for (const g of c.pinned) sb.setParticlePinned(gridToParticle[g], true);
  for (const a of c.attachments) sb.attachParticle(gridToParticle[a.particle], byId.get(a.body)!);
  // structural edges: along u or v (not shear diagonals, not bend edges)
  const e = sb.edges();
  const edges: number[] = [];
  const rest: number[] = [];
  const lu = Math.sqrt(uu);
  const lv = Math.sqrt(vv);
  // particles() reports positions in grid order, so edges are translated from solver to grid indices
  const particleToGrid = new Array<number>(n);
  gridToParticle.forEach((k, g) => (particleToGrid[k] = g));
  for (let k = 0; k < sb.numEdges(); k++) {
    if (sb.isEdgeBend(k)) continue;
    const l = sb.edgeRestLength(k);
    if (Math.abs(l - lu) < 1e-5 * lu || Math.abs(l - lv) < 1e-5 * lv) {
      edges.push(particleToGrid[e[2 * k]], particleToGrid[e[2 * k + 1]]);
      rest.push(l);
    }
  }
  return { handle: sb.handle, gridToParticle, topology: { edges: new Uint32Array(edges), rest: new Float32Array(rest) } };
}

/** FAE's header of a Rapier snapshot (before World.takeSnapshot()'s bytes) */
interface Meta {
  /** the adapter that wrote it: each restores only its own (`snapshotOrigin`) */
  solver: 'rapier';
  stepIndex: number;
  /** the world it belongs to: id, counts and the hash of the whole parsed spec (`specHash`) */
  spec: { id: string; bodies: number; joints: number; cloths: number; softBodies: number; hash: string };
  /** handle of each time-windowed joint while it exists (absent when the spec has none) */
  windowed?: Array<number | null>;
}

const worldOf = (spec: PhysicsWorldSpec): Meta['spec'] => ({
  id: spec.id,
  bodies: spec.bodies.length,
  joints: spec.joints.length,
  cloths: spec.cloths.length,
  softBodies: spec.softBodies.length,
  hash: specHash(spec),
});

function instance(R: R, spec: PhysicsWorldSpec, b: Built, stepIndex0: number, windowed0?: Array<number | null>): SolverInstance {
  const { world } = b;
  // joints with a time window: the handle of each while it exists
  const index = new Map(spec.bodies.map((s, i) => [s.id, i]));
  const windowed = spec.joints.filter((j) => j.window).map((j, k) => ({ j, handle: windowed0?.[k] ?? null, a: index.get(j.bodyA)!, b: index.get(j.bodyB)! }));
  const syncWindowed = (ts: number) => {
    for (const w of windowed) {
      const win = w.j.window!;
      const on = ts >= win.fromS - 1e-12 && (win.untilS === undefined || ts < win.untilS - 1e-12);
      if (on && w.handle === null) {
        const ra = world.getRigidBody(b.bodyHandles[w.a]);
        const rb = world.getRigidBody(b.bodyHandles[w.b]);
        const sa = spec.bodies[w.a];
        const sb = spec.bodies[w.b];
        const lb = rotate(quatConj(sb.rotation), diff(w.j.anchor, sb.position));
        let la: Vec3;
        let fa = quatConj(sa.rotation);
        let fb = quatConj(sb.rotation);
        if (win.attach === 'initial') la = rotate(quatConj(sa.rotation), diff(w.j.anchor, sa.position));
        else {
          const tb = rb.translation();
          const qb = rb.rotation();
          const ta = ra.translation();
          const qa = ra.rotation();
          const QB: Quat = [qb.x, qb.y, qb.z, qb.w];
          const QA: Quat = [qa.x, qa.y, qa.z, qa.w];
          const at = add([tb.x, tb.y, tb.z], rotate(QB, lb));
          if (win.snapY !== undefined) at[1] = win.snapY;
          la = rotate(quatConj(QA), diff(at, [ta.x, ta.y, ta.z]));
          fa = quatConj(QA);
          fb = quatConj(QB);
        }
        const data = w.j.type === 'fixed' ? R.JointData.fixed(v3(la), q4(fa), v3(lb), q4(fb)) : R.JointData.spherical(v3(la), v3(lb));
        const ij = world.createImpulseJoint(data, ra, rb, true);
        ij.setContactsEnabled(w.j.collideConnected);
        w.handle = ij.handle;
      } else if (!on && w.handle !== null) {
        world.removeImpulseJoint(world.getImpulseJoint(w.handle), true);
        w.handle = null;
      }
    }
  };
  const queue = new R.EventQueue(true);
  const pending: StepEvent[] = [];
  const kinematic = spec.bodies.map((s, i) => ({ s, h: b.bodyHandles[i] })).filter((x) => x.s.motion === 'kinematic');
  const dynamicIdx = spec.bodies.map((s, i) => (s.motion === 'dynamic' ? i : -1)).filter((i) => i >= 0);
  const dtStep = 1 / spec.time.stepHz;
  const sub = spec.time.substeps;
  let stepIndex = stepIndex0;
  const body = (i: number) => world.getRigidBody(b.bodyHandles[i]);
  const ownerOf = (h: number) => b.colliderOwner.get(h) ?? `collider-${h}`;

  return {
    warnings: b.warnings,
    step(t: number) {
      for (let k = 1; k <= sub; k++) {
        const ts = t - dtStep + (dtStep * k) / sub;
        if (windowed.length) syncWindowed(ts - dtStep / sub);
        for (const { s, h } of kinematic) {
          const at = samplePath(s.path!, ts);
          const rb = world.getRigidBody(h);
          rb.setNextKinematicTranslation(v3(at.position));
          rb.setNextKinematicRotation(q4(at.rotation));
        }
        world.step(queue);
        queue.drainCollisionEvents((h1, h2, started) => {
          const c1 = world.getCollider(h1);
          const c2 = world.getCollider(h2);
          const [a, bb] = [ownerOf(h1), ownerOf(h2)].sort();
          pending.push({ type: started ? 'start' : 'stop', a, b: bb, sensor: !!(c1?.isSensor() || c2?.isSensor()) });
        });
      }
      stepIndex++;
      if (deformable(spec) && stepIndex % RENEW_STEPS === 0) {
        const fresh = R.World.restoreSnapshot(world.takeSnapshot());
        [world.narrowPhase, fresh.narrowPhase] = [fresh.narrowPhase, world.narrowPhase];
        fresh.free(); // with the narrow phase it now holds
      }
    },
    bodies() {
      const out: Record<string, BodySample> = {};
      b.bodyIds.forEach((id, i) => {
        const rb = body(i);
        const r = rb.rotation();
        out[id] = { p: arr3(rb.translation()), q: [r.x, r.y, r.z, r.w], v: arr3(rb.linvel()), w: arr3(rb.angvel()) };
      });
      return out;
    },
    contacts() {
      const seen = new Map<string, StepContact>();
      world.forEachCollider((c1) => {
        if (c1.isSensor()) return;
        world.contactPairsWith(c1, (c2) => {
          if (c2.isSensor()) return;
          const [a, bb] = [ownerOf(c1.handle), ownerOf(c2.handle)].sort();
          const key = `${a}\u0000${bb}`;
          if (c1.handle > c2.handle && seen.has(key)) return;
          let pen = -Infinity;
          let imp = 0;
          let any = false;
          world.contactPair(c1, c2, (m) => {
            for (let i = 0; i < m.numContacts(); i++) {
              const d = m.contactDist(i);
              const j = m.contactImpulse(i);
              if (d <= 0 || j > 0) any = true;
              pen = Math.max(pen, -d);
              imp += j;
            }
          });
          if (!any) return;
          const prev = seen.get(key);
          if (prev) {
            prev.penetration = Math.max(prev.penetration, pen);
            prev.impulse = Math.max(prev.impulse, imp);
          } else seen.set(key, { a, b: bb, penetration: pen, impulse: imp });
        });
      });
      return [...seen.values()];
    },
    events() {
      return pending.splice(0);
    },
    masses() {
      return Object.fromEntries(dynamicIdx.map((i) => [b.bodyIds[i], body(i).mass()]));
    },
    rotationalEnergy() {
      const out: Record<string, number> = {};
      for (const i of dynamicIdx) {
        const rb = body(i);
        const I = arr3(rb.principalInertia());
        const fr = rb.principalInertiaLocalFrame();
        const r = rb.rotation();
        const world2principal = quatConj(quatMul([r.x, r.y, r.z, r.w], [fr.x, fr.y, fr.z, fr.w]));
        const w = rotate(world2principal, arr3(rb.angvel()));
        out[b.bodyIds[i]] = 0.5 * (I[0] * w[0] * w[0] + I[1] * w[1] * w[1] + I[2] * w[2] * w[2]);
      }
      return out;
    },
    particles(id: string) {
      const c = b.cloth.get(id);
      const s = b.soft.get(id);
      const h = c?.handle ?? s?.handle;
      if (h === undefined) throw new Error(`no cloth or soft body ${id}`);
      const raw = world.getSoftBody(h).particlePositions();
      if (!c) return raw;
      // cloth: return in grid order (i + j·nu)
      const out = new Float32Array(raw.length);
      c.gridToParticle.forEach((k, g) => out.set(raw.subarray(3 * k, 3 * k + 3), 3 * g));
      return out;
    },
    clothTopology(id: string) {
      const c = b.cloth.get(id);
      if (!c) throw new Error(`no cloth ${id}`);
      return c.topology;
    },
    state() {
      const out: number[] = [];
      b.bodyIds.forEach((_, i) => {
        const rb = body(i);
        const r = rb.rotation();
        out.push(...arr3(rb.translation()), r.x, r.y, r.z, r.w, ...arr3(rb.linvel()), ...arr3(rb.angvel()));
      });
      for (const { handle } of [...b.cloth.values(), ...b.soft.values()]) {
        const sb = world.getSoftBody(handle);
        out.push(...sb.particlePositions(), ...sb.particleVelocities());
      }
      return out;
    },
    snapshot() {
      if (deformable(spec) && stepIndex % RENEW_STEPS !== 0)
        throw new Error(
          `rapier: ${spec.id} has cloth or soft bodies and can be saved only every ${RENEW_STEPS} steps, the warm-up counted (this is step ${stepIndex}): a run resumed from here would not end in the same state`,
        );
      const bytes = world.takeSnapshot();
      const m: Meta = { solver: 'rapier', stepIndex, spec: worldOf(spec), ...(windowed.length ? { windowed: windowed.map((w) => w.handle) } : {}) };
      const meta = new TextEncoder().encode(JSON.stringify(m));
      const out = new Uint8Array(4 + meta.length + bytes.length);
      new DataView(out.buffer).setUint32(0, meta.length, true);
      out.set(meta, 4);
      out.set(bytes, 4 + meta.length);
      return out;
    },
    dispose() {
      queue.free();
      world.free();
    },
  };
}

export const rapierAdapter: SolverAdapter = {
  identity: { id: 'rapier', package: RAPIER_PACKAGE, version: RAPIER_VERSION },
  capabilities: RAPIER_CAPABILITIES,
  settings(spec) {
    return {
      iterations: spec.solver.iterations,
      contactHz: spec.solver.contactHz,
      substeps: spec.time.substeps,
      frictionCombine: 'average',
      restitutionCombine: 'max',
      sleeping: false,
      ...(deformable(spec) ? { contactRenewalSteps: RENEW_STEPS } : {}),
    };
  },
  async create(spec) {
    const bad = unsupported(spec, RAPIER_CAPABILITIES);
    if (bad.length) throw new Error(`rapier cannot run ${spec.id}:\n  ${bad.join('\n  ')}`);
    const R = await loadRapier();
    return instance(R, spec, build(R, spec), 0);
  },
  async restore(spec, snap) {
    const metaLen = new DataView(snap.buffer, snap.byteOffset, snap.byteLength).getUint32(0, true);
    const meta = JSON.parse(new TextDecoder().decode(snap.subarray(4, 4 + metaLen))) as Meta | null;
    // a Jolt snapshot has a header of the same form (tests/physics-jolt.test.ts)
    if (meta?.solver !== 'rapier') throw new Error(`not a rapier snapshot (${snapshotOrigin(meta)})`);
    // Rapier's bytes hold the whole world (gravity, bodies, colliders): restored into another spec, the old world would
    // run on under the new spec's fingerprint. The id and counts are not enough, the spec hash must match too
    // (tests/physics-sim.test.ts).
    const want = worldOf(spec);
    const got = meta.spec;
    if (got?.id !== want.id || got.bodies !== want.bodies || got.joints !== want.joints || got.cloths !== want.cloths || got.softBodies !== want.softBodies || got.hash !== want.hash)
      throw new Error(
        `rapier snapshot of ${got?.id} (${got?.bodies} bodies, ${got?.joints} joints, ${got?.cloths} cloths, ${got?.softBodies} soft bodies, spec ${got?.hash}) does not belong to ${spec.id} (spec ${want.hash})`,
      );
    const R = await loadRapier();
    // rebuild the id maps from a throwaway world built the same way (handles are assigned in creation order)
    const proto = build(R, spec);
    const world = R.World.restoreSnapshot(snap.subarray(4 + metaLen));
    proto.world.free();
    return instance(R, spec, { ...proto, world }, meta.stepIndex, meta.windowed);
  },
};
