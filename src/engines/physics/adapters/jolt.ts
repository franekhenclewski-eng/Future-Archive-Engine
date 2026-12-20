/**
 * Jolt adapter (Jolt Physics, MIT; its WebAssembly port JoltPhysics.js, npm `jolt-physics`, MIT). An optional second
 * rigid-body solver behind the same SolverAdapter contract (docs/physics/JOLT_ADAPTER.md,
 * docs/physics/adr/ADR-034-jolt-adoption.md). Opt-in only: a caller selects it explicitly (`simulate(spec, { adapter:
 * joltAdapter })`, `solverAdapter('jolt')`, the physics CLI's `--solver jolt`); Rapier stays the default everywhere and
 * no production stage reaches this file. The world contract is unchanged (1.0.0): the spec's `solver` block keeps its
 * only id, 'rapier', and the adapter that ran is recorded in `result.solver` and in the input fingerprint.
 *
 * Optional dependency. `jolt-physics` is pinned exactly (1.1.2) under `optionalDependencies` in package.json
 * (docs/TECH_STACK.md, docs/DEPENDENCIES.md): it is reached only through the dynamic import in `loadJolt`, so a Rapier
 * run never loads it and an install with `--omit=optional` still runs every Rapier path; selecting Jolt there fails with
 * an error that names the package. The single-threaded `wasm-compat` build is used: the multithreaded builds start 16
 * workers and do not support the JavaScript callbacks this adapter needs (contacts, sensors, FAE's friction rule).
 *
 * Mapping. FAE is +Y up, metres, kilograms, seconds, radians, quaternions (x, y, z, w); so is Jolt, and the gravity
 * vector is passed as given. One FAE step is one Jolt `Update(1 / stepHz, substeps)`: Jolt's collision steps are FAE's
 * substeps (ADR-006). Every difference from the spec is a warning in the result (`joltApproximations`) or a refusal
 * before the first step (`joltRefusals`), never silent:
 * - refused by capability: reduced-coordinate joints (Jolt has no articulations), cloth and FEM soft bodies (Jolt's soft
 *   bodies are an XPBD model that is not FAE's cloth or FEM contract and is not calibrated against FAE's materials);
 * - refused by this adapter: a body with both sensor and solid colliders, or colliders on different layers (Jolt makes a
 *   whole body a sensor and filters collisions per body), a kinematic triangle mesh, revolute limits wider than a
 *   turn, more than JOLT_MAX_BODIES bodies, an initial velocity above Jolt's speed caps (1e4 m/s, and a quarter turn
 *   per collision step: 0.25π·stepHz·substeps rad/s; a body that reaches them later is clamped. Rapier clamps silently
 *   at 400 m/s and about 0.25π/dt rad/s, measured in docs/physics/JOLT_ADAPTER.md, "Controlled benchmarks");
 * - stopped with an error during the run: a collision step whose contact manifolds reach Jolt's capacity
 *   (JOLT_MAX_CONTACT_CONSTRAINTS), past which Jolt would drop contacts silently;
 * - friction pairs combine by the mean and restitution by the larger value (FAE's rule, materials.ts), set per contact
 *   in a contact listener: Jolt's own friction rule is the geometric mean;
 * - `solver.iterations` are Jolt's velocity steps; `solver.contactHz` has no Jolt equivalent (Jolt corrects
 *   penetration by Baumgarte stabilisation with an allowed penetration of JOLT_PENETRATION_SLOP): reported;
 * - boxes, cylinders and convex hulls are built with a convex radius of 0, so their edges are as sharp as the spec's
 *   (Jolt rounds them by 5 cm by default; with that rounding a stack of ten 0.2 m cubes rocks at 14 mm/s instead of
 *   settling, measured on scenario a4);
 * - restitution acts on approach speeds above JOLT_MIN_RESTITUTION_SPEED (0.1 m/s; Jolt's default is 1 m/s, Rapier has
 *   no threshold): slower impacts do not bounce (reported when a material has restitution);
 * - dynamic bodies get Jolt's gyroscopic torque (off by default in Jolt, where a free body keeps its angular velocity):
 *   a body spinning off its principal axes then precesses as in Rapier;
 * - a contact counts (events, `contacts()`) when one of its points overlaps or is a speculative contact the solver
 *   closes within the collision step (Rapier's `d ≤ 0 or impulse > 0` without the impulse); a sensor pair counts
 *   while the shapes overlap;
 * - joint motors drive position and velocity (target velocity 0): `acceleration` maps to Jolt's mass-normalised
 *   stiffness and damping (the same units), `force` to its stiffness and damping; a spherical joint with a motor
 *   becomes a swing-twist constraint with free swing and twist (no swing limit is ever built, so the swing-limit
 *   hang of Jolt 1.1.2 cannot be reached), its per-axis target read as a rotation vector (reported when not zero);
 * - joint limits that do not contain the initial pose are honoured by measuring the joint from the middle of its
 *   limits (Jolt's limits must contain 0);
 * - the binding exposes no solved contact impulses (only `EstimateCollisionResponse`, an estimate before the solve):
 *   `impulse` is 0 and a warning says so;
 * - kinematic targets and time-windowed joints are applied once per step, not once per substep (reported when
 *   substeps > 1); damping is Jolt's v·(1 − c·dt) instead of Rapier's v / (1 + c·dt) (reported when non-zero).
 *
 * Determinism: Jolt 5.7 is deterministic for the same binary and the same order of API calls; the npm build is not
 * compiled with JPH_CROSS_PLATFORM_DETERMINISTIC, so `crossPlatformDeterminism` is false (same build, same machine:
 * bit-exact, tests/physics-jolt.test.ts). Snapshots are Jolt's own StateRecorder bytes (positions, velocities,
 * contact cache, constraint impulses) after FAE's meta header; restore rebuilds the world from the spec in the same
 * order, re-creates the time-windowed joints that were live, in the solver's order, and reads the bytes back.
 *
 * Memory: the module has a fixed 128 MB WebAssembly heap and no garbage collection: every object this file creates
 * with `new` is destroyed, and `dispose()` frees the world. An error inside WebAssembly (an abort such as out of
 * memory, a trap, an exception thrown through a callback) leaves the module unusable: that module is discarded and
 * the next `loadJolt()` instantiates a fresh one.
 */
import type Jolt from 'jolt-physics/wasm-compat';
import type { BodySample, BodySpec, JointSpec, PhysicsWorldSpec, Shape } from '../contracts.js';
import { LAYERS } from '../contracts.js';
import { specHash } from '../fingerprint.js';
import { rigidMaterial } from '../materials.js';
import type { ClothTopology, SolverAdapter, SolverCapabilities, SolverInstance, StepContact, StepEvent } from '../solver.js';
import { approximations, snapshotOrigin, unsupported } from '../solver.js';
import { samplePath } from '../time.js';
import { add, cross, dot, normalize, quatAxisAngle, quatConj, quatMul, rotate, sub, type Quat, type Vec3 } from '../units.js';

type J = typeof Jolt;

export const JOLT_PACKAGE = 'jolt-physics';
/** pinned exactly in package.json (optionalDependencies); recorded in every fingerprint */
export const JOLT_VERSION = '1.1.2';
/** the build of the package that is loaded: single-threaded WebAssembly embedded in the script */
export const JOLT_BUILD = 'wasm-compat';
/** Jolt's limit on bodies in one world (JoltSettings.mMaxBodies, its default); a spec with more is refused */
export const JOLT_MAX_BODIES = 10240;
/**
 * contact manifolds Jolt holds in one collision step (JoltSettings.mMaxContactConstraints, its default; its manifold
 * cache is sized by it too). Past it Jolt drops contacts without a callback or an error the binding exposes: a flat
 * grid of 50 × 50 cubes 5 mm apart (about 12 200 manifolds) lost 399 cubes through the floor in 0.5 s. The adapter
 * counts the manifolds of every collision step and stops the run when they reach it.
 */
export const JOLT_MAX_CONTACT_CONSTRAINTS = 10240;
/** penetration Jolt allows before it corrects positions, m (Jolt's default 0.02 m; Rapier's allowed linear error is 5 mm) */
export const JOLT_PENETRATION_SLOP = 0.001;
/**
 * slowest approach speed that bounces, m/s. Jolt's default (1 m/s) drops every bounce under it: a rubber ball (e = 0.7)
 * dropped from 1–4 cm stops dead in Jolt and bounces in Rapier, which has no threshold. At 0.1 m/s a bounce under it
 * rises less than 0.5 mm, and the resting checks of scenarios a2, a4 and b2 measure the same as at Jolt's default
 * (docs/physics/JOLT_ADAPTER.md, "Restitution threshold"); below it a resting stack starts to chatter (a4, 0.01 m/s).
 */
export const JOLT_MIN_RESTITUTION_SPEED = 0.1;
/** Jolt caps linear speed at 500 m/s by default; FAE does not cap velocities */
const MAX_LINEAR_VELOCITY = 1e4;
/** shapes keep the spec's sharp edges: no convex radius (Jolt's default rounds them by 5 cm) */
const CONVEX_RADIUS = 0;
/** the largest angular speed: a quarter turn per collision step (Jolt's own rule, there at 60 Hz) */
const maxAngularVelocity = (spec: PhysicsWorldSpec) => 0.25 * Math.PI * spec.time.stepHz * spec.time.substeps;

let loading: Promise<J> | undefined;
let loaded: J | undefined;

/**
 * Loads and initialises Jolt once per process; a failed load is not cached, so a later call retries (the semantics of
 * `loadRapier`). A module that failed inside WebAssembly is discarded and the next call instantiates a fresh one.
 */
export function loadJolt(): Promise<J> {
  loading ??= (async () => {
    let mod: unknown;
    try {
      mod = await import('jolt-physics/wasm-compat');
    } catch (e) {
      throw new Error(`the Jolt solver needs the optional dependency ${JOLT_PACKAGE}@${JOLT_VERSION} (npm ci installs it; --omit=optional skips it): ${(e as Error).message}`, {
        cause: e,
      });
    }
    const factory = (mod as { default?: unknown }).default ?? mod;
    if (typeof factory !== 'function') throw new Error(`${JOLT_PACKAGE}/${JOLT_BUILD} has no module factory as its default export`);
    const J = await (factory as () => Promise<J>)();
    loaded = J;
    return J;
  })().catch((e: unknown) => {
    loading = undefined;
    throw e;
  });
  return loading;
}

/** Never hand out a module that failed inside WebAssembly again: the next `loadJolt` instantiates a fresh one. */
function discard(J: J): void {
  if (loaded === J) {
    loaded = undefined;
    loading = undefined;
  }
}

export const JOLT_CAPABILITIES: SolverCapabilities = {
  rigidBodies: true,
  kinematicBodies: true,
  ccd: true,
  sensors: true,
  maximalJoints: ['fixed', 'spherical', 'revolute', 'prismatic'],
  // Jolt has no articulations (reduced coordinates)
  reducedJoints: [],
  jointLimits: ['revolute', 'prismatic'],
  motors: { maximal: ['spherical', 'revolute', 'prismatic'], reduced: [] },
  // Jolt's soft bodies are a different model (XPBD edges and volumes), not FAE's cloth or FEM contract
  cloth: false,
  softBodiesFem: false,
  snapshot: true,
  // the npm build is not compiled with JPH_CROSS_PLATFORM_DETERMINISTIC
  crossPlatformDeterminism: false,
  contactManifolds: true,
};

const sameLayers = (a?: string[], b?: string[]) => (a ?? LAYERS).join(',') === (b ?? LAYERS).join(',');

/** Everything Jolt cannot run in a spec: the capability refusals and this adapter's own. Empty = it runs. */
export function joltRefusals(spec: PhysicsWorldSpec): string[] {
  const out = unsupported(spec, JOLT_CAPABILITIES);
  if (spec.bodies.length > JOLT_MAX_BODIES) out.push(`${spec.bodies.length} bodies: the Jolt world is set up for at most ${JOLT_MAX_BODIES}`);
  for (const b of spec.bodies) {
    const c0 = b.colliders[0];
    if (b.colliders.some((c) => c.sensor !== c0.sensor)) out.push(`${b.id}: sensor and solid colliders on one body (Jolt makes a whole body a sensor; split it into two bodies)`);
    if (b.colliders.some((c) => c.layer !== c0.layer || !sameLayers(c.collidesWith, c0.collidesWith)))
      out.push(`${b.id}: colliders on different collision layers (Jolt filters collisions per body; split it into one body per layer)`);
    if (b.motion === 'kinematic' && b.colliders.some((c) => c.shape.type === 'trimesh')) out.push(`${b.id}: a kinematic triangle mesh (this adapter builds Jolt mesh shapes for fixed bodies only)`);
  }
  for (const j of spec.joints)
    if (j.type === 'revolute' && j.limits && j.limits[1] - j.limits[0] > 2 * Math.PI) out.push(`${j.id}: revolute limits wider than one turn (Jolt measures hinge angles in [−π, π])`);
  // Jolt clamps every body's velocity to its caps; an initial velocity above them would start the shot slower than asked
  const wMax = maxAngularVelocity(spec);
  for (const b of spec.bodies) {
    const v = b.linearVelocity ? Math.hypot(...b.linearVelocity) : 0;
    const w = b.angularVelocity ? Math.hypot(...b.angularVelocity) : 0;
    if (v > MAX_LINEAR_VELOCITY) out.push(`${b.id}: initial speed ${v} m/s is above the Jolt cap of ${MAX_LINEAR_VELOCITY} m/s`);
    if (w > wMax) out.push(`${b.id}: initial angular speed ${w} rad/s is above the Jolt cap of ${wMax.toFixed(1)} rad/s (a quarter turn per collision step; raise stepHz or substeps)`);
  }
  return out;
}

/** spec features Jolt honours only approximately, beyond the capability table: warnings recorded in the result */
export function joltApproximations(spec: PhysicsWorldSpec): string[] {
  const out = approximations(spec, JOLT_CAPABILITIES);
  out.push(`solver.contactHz ${spec.solver.contactHz} Hz is not used: Jolt corrects penetration by Baumgarte stabilisation (factor 0.2, allowed penetration ${JOLT_PENETRATION_SLOP * 1000} mm)`);
  if (spec.record.contacts) out.push('contact impulses are not reported: the Jolt binding does not expose the impulses its solver applied (impulse and maxImpulse are 0)');
  if (spec.bodies.some((b) => b.linearDamping > 0 || b.angularDamping > 0))
    out.push('damping is applied as Jolt does, v·(1 − c·dt) per substep, instead of v / (1 + c·dt): equal to first order in c·dt');
  if (spec.time.substeps > 1 && spec.bodies.some((b) => b.motion === 'kinematic'))
    out.push(`kinematic paths are sampled once per step and followed linearly through its ${spec.time.substeps} substeps`);
  if (spec.time.substeps > 1 && spec.joints.some((j) => j.window)) out.push('time-windowed joints switch on step boundaries, not on substep boundaries');
  for (const j of spec.joints)
    if (j.type === 'spherical' && j.motor && (typeof j.motor.target === 'number' ? j.motor.target !== 0 : j.motor.target.some((x) => x !== 0)))
      out.push(`${j.id}: the spherical motor target is taken as a rotation vector (axis × angle) of ${j.bodyB}'s frame relative to ${j.bodyA}'s`);
  if (spec.bodies.some((b) => b.colliders.some((c) => !c.sensor && (rigidMaterial(c.material)?.restitution ?? 0) > 0)))
    out.push(`restitution acts on approach speeds above ${JOLT_MIN_RESTITUTION_SPEED} m/s only: a slower impact does not bounce (Rapier has no threshold)`);
  const fixedSensor = spec.bodies.some((b) => b.motion === 'fixed' && b.colliders[0].sensor);
  if (fixedSensor && spec.bodies.filter((b) => b.motion === 'fixed').length > 1) out.push('a fixed sensor does not see other fixed bodies in Jolt (it sees dynamic and kinematic bodies)');
  return out;
}

const bit = (l: string) => 1 << LAYERS.indexOf(l as (typeof LAYERS)[number]);
const unitQuat = (q: Quat): Quat => {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
};
/** a unit vector perpendicular to `a` */
const perpendicular = (a: Vec3): Vec3 => normalize(Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]));
/** rotation vector (axis × angle) → quaternion */
const quatFromRotationVector = (r: Vec3): Quat => {
  const angle = Math.hypot(r[0], r[1], r[2]);
  return angle < 1e-12 ? [0, 0, 0, 1] : quatAxisAngle([r[0] / angle, r[1] / angle, r[2] / angle], angle);
};

/** reused temporaries: a value passed to Jolt is copied by it, so one of each is enough */
interface Scratch {
  v: Jolt.Vec3;
  rv: Jolt.RVec3;
  q: Jolt.Quat;
}

const setV = (s: Jolt.Vec3, a: Vec3) => (s.Set(a[0], a[1], a[2]), s);
const setRV = (s: Jolt.RVec3, a: Vec3) => (s.Set(a[0], a[1], a[2]), s);
const setQ = (s: Jolt.Quat, q: Quat) => (s.Set(q[0], q[1], q[2], q[3]), s);
// Jolt returns [Value] results in one shared object per method: copy the numbers out at once
const v3 = (v: { GetX(): number; GetY(): number; GetZ(): number }): Vec3 => [v.GetX(), v.GetY(), v.GetZ()];
const q4 = (q: Jolt.Quat): Quat => [q.GetX(), q.GetY(), q.GetZ(), q.GetW()];

/** shape settings of one collider; its user data is the collider index (the contact listener looks materials up by it) */
function leafSettings(J: J, s: Shape, density: number, index: number, sc: Scratch): Jolt.ShapeSettings {
  let out: Jolt.ShapeSettings;
  switch (s.type) {
    case 'sphere':
      out = new J.SphereShapeSettings(s.radius);
      break;
    case 'box':
      out = new J.BoxShapeSettings(setV(sc.v, s.halfExtents), CONVEX_RADIUS);
      break;
    case 'capsule':
      // a capsule with no cylindrical part is a sphere (Jolt's capsule needs a positive half height)
      out = s.halfHeight > 0 ? new J.CapsuleShapeSettings(s.halfHeight, s.radius) : new J.SphereShapeSettings(s.radius);
      break;
    case 'cylinder':
      out = new J.CylinderShapeSettings(s.halfHeight, s.radius, CONVEX_RADIUS);
      break;
    case 'convex': {
      const h = new J.ConvexHullShapeSettings();
      for (const p of s.points) h.mPoints.push_back(setV(sc.v, p));
      h.mMaxConvexRadius = CONVEX_RADIUS;
      out = h;
      break;
    }
    case 'trimesh': {
      const vl = new J.VertexList();
      const f = new J.Float3(0, 0, 0);
      for (const p of s.vertices) {
        f.x = p[0];
        f.y = p[1];
        f.z = p[2];
        vl.push_back(f);
      }
      J.destroy(f);
      const tl = new J.IndexedTriangleList();
      const tri = new J.IndexedTriangle(0, 0, 0, 0);
      for (const t of s.indices) {
        tri.set_mIdx(0, t[0]);
        tri.set_mIdx(1, t[1]);
        tri.set_mIdx(2, t[2]);
        tl.push_back(tri);
      }
      J.destroy(tri);
      const ml = new J.PhysicsMaterialList();
      out = new J.MeshShapeSettings(vl, tl, ml);
      J.destroy(vl);
      J.destroy(tl);
      J.destroy(ml);
      break;
    }
  }
  if (s.type !== 'trimesh') (out as Jolt.ConvexShapeSettings).mDensity = density;
  out.mUserData = index;
  return out;
}

/** the body's shape, with one reference held by the caller (Release() it once the body holds its own) */
function bodyShape(J: J, b: BodySpec, sc: Scratch): Jolt.Shape {
  const leaves = b.colliders.map((c, k) => {
    const m = rigidMaterial(c.material);
    if (!m) throw new Error(`${b.id}: unknown rigid material ${c.material}`);
    return leafSettings(J, c.shape, c.densityKgM3 ?? m.densityKgM3, k, sc);
  });
  const offset = (k: number) => b.colliders[k].offset ?? { position: [0, 0, 0] as Vec3, rotation: [0, 0, 0, 1] as Quat };
  const moved = (k: number) => {
    const o = offset(k);
    return o.position.some((x) => x !== 0) || o.rotation[0] !== 0 || o.rotation[1] !== 0 || o.rotation[2] !== 0;
  };
  let top: Jolt.ShapeSettings;
  if (leaves.length > 1) {
    const c = new J.StaticCompoundShapeSettings();
    leaves.forEach((l, k) => c.AddShape(setV(sc.v, offset(k).position), setQ(sc.q, unitQuat(offset(k).rotation)), l, k));
    top = c;
  } else if (moved(0)) top = new J.RotatedTranslatedShapeSettings(setV(sc.v, offset(0).position), setQ(sc.q, unitQuat(offset(0).rotation)), leaves[0]);
  else top = leaves[0];
  // the outer settings hold the leaves: one reference on it, released at the end, frees them all
  top.AddRef();
  const r = top.Create();
  if (r.HasError()) {
    const err = r.GetError().c_str();
    r.Clear();
    top.Release();
    throw new Error(`${b.id}: Jolt could not build the collision shape: ${err}`);
  }
  const shape = r.Get();
  shape.AddRef();
  r.Clear();
  top.Release();
  return shape;
}

/** a body's collision filter: its layer bit and the layers it accepts (Rapier's collision groups; per body in Jolt) */
const bodyFilter = (b: BodySpec) => {
  const c = b.colliders[0];
  return { member: bit(c.layer), mask: c.collidesWith ? c.collidesWith.reduce((m, l) => m | bit(l), 0) : 0xffff };
};

interface Material {
  friction: number;
  restitution: number;
}

/** a time-windowed joint as created: COM-relative anchor points and joint frames in each body (LocalToBodyCOM) */
interface WindowSlot {
  /** index among the spec's windowed joints */
  k: number;
  pa: Vec3;
  pb: Vec3;
  fa: Quat;
  fb: Quat;
}

interface Built {
  J: J;
  ji: Jolt.JoltInterface;
  sys: Jolt.PhysicsSystem;
  bi: Jolt.BodyInterface;
  bodies: Jolt.Body[];
  /** spec body id → spec index */
  index: Map<string, number>;
  /** Jolt body index → spec index */
  specIndex: Map<number, number>;
  materials: Material[][];
  /** bodies whose colliders differ in material: the contact listener looks the collider up */
  mixed: boolean[];
  multi: boolean[];
  sensor: boolean[];
  groups: Jolt.GroupFilterTable | undefined;
  sc: Scratch;
  listener: Jolt.ContactListenerJS;
  stepListener: Jolt.PhysicsStepListenerJS;
  warnings: string[];
  windowedJoints: JointSpec[];
  /** joints without contact between their bodies, per body pair: a count, as windowed joints come and go */
  noContact: Map<string, number>;
}

const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** frees a world: the interface owns the physics system, its bodies, shapes and constraints, and the layer filters */
function freeWorld(b: Pick<Built, 'J' | 'ji' | 'listener' | 'stepListener' | 'groups' | 'sc'>): void {
  const { J } = b;
  J.destroy(b.ji);
  J.destroy(b.listener);
  J.destroy(b.stepListener);
  b.groups?.Release();
  J.destroy(b.sc.v);
  J.destroy(b.sc.rv);
  J.destroy(b.sc.q);
}

function build(J: J, spec: PhysicsWorldSpec): Built {
  const sc: Scratch = { v: new J.Vec3(0, 0, 0), rv: new J.RVec3(0, 0, 0), q: new J.Quat(0, 0, 0, 1) };

  // object layers: one per (layer bit, accepted layers, fixed or moving); a pair collides when both sides accept it
  const layerIndex = new Map<string, number>();
  const layerDefs: Array<{ member: number; mask: number; fixed: boolean }> = [];
  const objectLayer = spec.bodies.map((b) => {
    const f = bodyFilter(b);
    const fixed = b.motion === 'fixed';
    const key = `${f.member}/${f.mask}/${fixed}`;
    let i = layerIndex.get(key);
    if (i === undefined) {
      i = layerDefs.length;
      layerIndex.set(key, i);
      layerDefs.push({ ...f, fixed });
    }
    return i;
  });
  if (!layerDefs.length) layerDefs.push({ member: 1, mask: 0xffff, fixed: false });
  const nL = layerDefs.length;
  const pairs = new J.ObjectLayerPairFilterTable(nL);
  for (let i = 0; i < nL; i++)
    for (let k = i; k < nL; k++) {
      const a = layerDefs[i];
      const b = layerDefs[k];
      if (a.member & b.mask && b.member & a.mask && !(a.fixed && b.fixed)) pairs.EnableCollision(i, k);
    }
  // two broad-phase layers: fixed bodies and moving ones
  const bp = new J.BroadPhaseLayerInterfaceTable(nL, 2);
  for (let i = 0; i < nL; i++) {
    const l = new J.BroadPhaseLayer(layerDefs[i].fixed ? 0 : 1);
    bp.MapObjectToBroadPhaseLayer(i, l);
    J.destroy(l);
  }
  const settings = new J.JoltSettings();
  settings.mObjectLayerPairFilter = pairs;
  settings.mBroadPhaseLayerInterface = bp;
  settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(bp, 2, pairs, nL);
  settings.mMaxBodies = JOLT_MAX_BODIES;
  settings.mMaxContactConstraints = JOLT_MAX_CONTACT_CONSTRAINTS;
  settings.mMaxWorkerThreads = 0;
  // the interface takes the three filter objects: Jolt.destroy(ji) frees them (never destroy them here)
  const ji = new J.JoltInterface(settings);
  J.destroy(settings);
  const sys = ji.GetPhysicsSystem();
  const bi = sys.GetBodyInterface();
  const listener = new J.ContactListenerJS();
  const stepListener = new J.PhysicsStepListenerJS();
  // placeholders until the instance installs its callbacks (a world is never stepped before that)
  listener.OnContactValidate = () => J.ValidateResult_AcceptAllContactsForThisBodyPair;
  listener.OnContactAdded = listener.OnContactPersisted = () => {};
  listener.OnContactRemoved = () => {};
  stepListener.OnStep = () => {};
  const partial = { J, ji, listener, stepListener, groups: undefined as Jolt.GroupFilterTable | undefined, sc };
  try {
    const ps = sys.GetPhysicsSettings();
    ps.mNumVelocitySteps = spec.solver.iterations;
    ps.mPenetrationSlop = JOLT_PENETRATION_SLOP;
    ps.mMinVelocityForRestitution = JOLT_MIN_RESTITUTION_SPEED;
    sys.SetPhysicsSettings(ps);
    sys.SetGravity(setV(sc.v, spec.gravity));
    sys.SetContactListener(listener);
    sys.AddStepListener(stepListener);

    const warnings = joltApproximations(spec);
    const index = new Map(spec.bodies.map((b, i) => [b.id, i]));
    if (spec.joints.some((j) => !j.collideConnected)) {
      partial.groups = new J.GroupFilterTable(Math.max(1, spec.bodies.length));
      partial.groups.AddRef();
    }
    const groups = partial.groups;
    const noContact = new Map<string, number>();
    for (const j of spec.joints) {
      if (j.window || j.collideConnected) continue;
      const ia = index.get(j.bodyA)!;
      const ib = index.get(j.bodyB)!;
      const key = pairKey(ia, ib);
      noContact.set(key, (noContact.get(key) ?? 0) + 1);
      groups!.DisableCollision(ia, ib);
    }

    const bodies: Jolt.Body[] = [];
    const specIndex = new Map<number, number>();
    spec.bodies.forEach((b, i) => {
      const shape = bodyShape(J, b, sc);
      const motion = b.motion === 'dynamic' ? J.EMotionType_Dynamic : b.motion === 'fixed' ? J.EMotionType_Static : J.EMotionType_Kinematic;
      const cs = new J.BodyCreationSettings(shape, setRV(sc.rv, b.position), setQ(sc.q, unitQuat(b.rotation)), motion, objectLayer[i]);
      cs.mUserData = i;
      // sleeping would make results depend on wake-up order; off for reproducible shots (as in the Rapier adapter)
      cs.mAllowSleeping = false;
      cs.mLinearDamping = b.linearDamping;
      cs.mAngularDamping = b.angularDamping;
      cs.mMaxLinearVelocity = MAX_LINEAR_VELOCITY;
      cs.mMaxAngularVelocity = maxAngularVelocity(spec);
      // Jolt keeps the angular velocity of a free body constant unless asked for the gyroscopic torque −ω × Iω; with it
      // a body spinning off its principal axes precesses and keeps its angular momentum, as in Rapier
      cs.mApplyGyroscopicForce = true;
      // body friction and restitution are overwritten per contact by FAE's rule (contact listener)
      const m0 = rigidMaterial(b.colliders[0].material)!;
      cs.mFriction = m0.friction;
      cs.mRestitution = m0.restitution;
      if (b.ccd) cs.mMotionQuality = J.EMotionQuality_LinearCast;
      if (b.colliders[0].sensor) {
        cs.mIsSensor = true;
        // a kinematic sensor must also see fixed and kinematic bodies (a Rapier sensor sees every body type)
        if (b.motion === 'kinematic') cs.mCollideKinematicVsNonDynamic = true;
      }
      if (b.linearVelocity) cs.mLinearVelocity = setV(sc.v, b.linearVelocity);
      if (b.angularVelocity) cs.mAngularVelocity = setV(sc.v, b.angularVelocity);
      if (b.massKg !== undefined && b.motion === 'dynamic') {
        if (!(shape.GetMassProperties().mMass > 0)) {
          shape.Release();
          J.destroy(cs);
          throw new Error(`${b.id}: massKg given but the colliders have no volume`);
        }
        // the mass is the spec's, the inertia the shape's scaled to it (the Rapier adapter rescales densities)
        cs.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
        cs.mMassPropertiesOverride.mMass = b.massKg;
      }
      if (groups) {
        const g = new J.CollisionGroup(groups, 0, i);
        cs.mCollisionGroup = g;
        J.destroy(g);
      }
      const body = bi.CreateBody(cs);
      J.destroy(cs);
      shape.Release();
      if (!J.getPointer(body)) throw new Error(`${b.id}: Jolt could not create the body (out of bodies)`);
      bi.AddBody(body.GetID(), b.motion === 'fixed' ? J.EActivation_DontActivate : J.EActivation_Activate);
      specIndex.set(body.GetID().GetIndex(), i);
      bodies.push(body);
    });
    sys.OptimizeBroadPhase();

    const materials = spec.bodies.map((b) =>
      b.colliders.map((c) => {
        const m = rigidMaterial(c.material)!;
        return { friction: m.friction, restitution: m.restitution };
      }),
    );
    const mixed = spec.bodies.map((b) => b.colliders.some((c) => c.material !== b.colliders[0].material));
    const multi = spec.bodies.map((b) => b.colliders.length > 1);
    const sensor = spec.bodies.map((b) => b.colliders[0].sensor);

    for (const j of spec.joints) if (!j.window) addJoint(J, sys, spec, j, bodies, index, sc);

    return {
      J,
      ji,
      sys,
      bi,
      bodies,
      index,
      specIndex,
      materials,
      mixed,
      multi,
      sensor,
      groups,
      sc,
      listener,
      stepListener,
      warnings,
      windowedJoints: spec.joints.filter((j) => j.window),
      noContact,
    };
  } catch (e) {
    // a failure inside WebAssembly leaves the module unusable: its memory goes with it, never call into it again
    if (!(e instanceof WebAssembly.RuntimeError)) freeWorld(partial);
    throw e;
  }
}

/** motor springs: `acceleration` = mass-normalised stiffness and damping (1/s², 1/s); `force` = N·m/rad and N·m·s/rad */
function setMotor(J: J, m: Jolt.MotorSettings, motor: NonNullable<JointSpec['motor']>): void {
  m.mSpringSettings.mMode = motor.model === 'force' ? J.ESpringMode_StiffnessAndDamping : J.ESpringMode_MassNormalizedStiffnessAndDamping;
  m.mSpringSettings.mStiffness = motor.stiffness;
  m.mSpringSettings.mDamping = motor.damping;
}

/** a motor with zero stiffness and zero damping does nothing (in Jolt it would make the axis rigid): not created */
const hasMotor = (j: JointSpec) => !!j.motor && (j.motor.stiffness > 0 || j.motor.damping > 0);

/** a joint present from the start, created in world space at the bodies' initial poses */
function addJoint(J: J, sys: Jolt.PhysicsSystem, spec: PhysicsWorldSpec, j: JointSpec, bodies: Jolt.Body[], index: Map<string, number>, sc: Scratch): void {
  const ia = index.get(j.bodyA)!;
  const ib = index.get(j.bodyB)!;
  const sa = spec.bodies[ia];
  const sb = spec.bodies[ib];
  let settings: Jolt.TwoBodyConstraintSettings;
  let after: (c: Jolt.Constraint) => void = () => {};
  // the joint is measured from the middle of its limits: Jolt's limits must contain 0 ([−π, 0] and [0, π] for hinges)
  const mid = j.limits ? (j.limits[0] + j.limits[1]) / 2 : 0;
  switch (j.type) {
    case 'fixed': {
      const s = new J.FixedConstraintSettings();
      s.mSpace = J.EConstraintSpace_WorldSpace;
      s.mAutoDetectPoint = false;
      s.mPoint1 = s.mPoint2 = setRV(sc.rv, j.anchor);
      s.mAxisX1 = s.mAxisX2 = setV(sc.v, [1, 0, 0]);
      s.mAxisY1 = s.mAxisY2 = setV(sc.v, [0, 1, 0]);
      settings = s;
      break;
    }
    case 'spherical': {
      if (!hasMotor(j)) {
        const s = new J.PointConstraintSettings();
        s.mSpace = J.EConstraintSpace_WorldSpace;
        s.mPoint1 = s.mPoint2 = setRV(sc.rv, j.anchor);
        settings = s;
        break;
      }
      // a driven ball joint: swing-twist with free swing and twist (half angles of π are past Jolt's 179.5° "free"
      // threshold, so no swing limit exists) and a motor; the constraint frames are each body's own axes at the
      // start, so target 0 holds B's frame where it was relative to A's (as Rapier's spherical motor)
      const s = new J.SwingTwistConstraintSettings();
      s.mSpace = J.EConstraintSpace_WorldSpace;
      s.mPosition1 = s.mPosition2 = setRV(sc.rv, j.anchor);
      const qa = unitQuat(sa.rotation);
      const qb = unitQuat(sb.rotation);
      // Jolt's constraint space is (twist, plane × twist, plane): twist = x and plane = z make it the body's own (x, y, z)
      s.mTwistAxis1 = setV(sc.v, rotate(qa, [1, 0, 0]));
      s.mPlaneAxis1 = setV(sc.v, rotate(qa, [0, 0, 1]));
      s.mTwistAxis2 = setV(sc.v, rotate(qb, [1, 0, 0]));
      s.mPlaneAxis2 = setV(sc.v, rotate(qb, [0, 0, 1]));
      s.mNormalHalfConeAngle = s.mPlaneHalfConeAngle = Math.PI;
      s.mTwistMinAngle = -Math.PI;
      s.mTwistMaxAngle = Math.PI;
      setMotor(J, s.mSwingMotorSettings, j.motor!);
      setMotor(J, s.mTwistMotorSettings, j.motor!);
      const t = j.motor!.target;
      const target = quatFromRotationVector(typeof t === 'number' ? [t, t, t] : t);
      after = (c) => {
        const st = J.castObject(c, J.SwingTwistConstraint);
        st.SetSwingMotorState(J.EMotorState_PositionAndVelocity);
        st.SetTwistMotorState(J.EMotorState_PositionAndVelocity);
        st.SetTargetOrientationCS(setQ(sc.q, target));
      };
      settings = s;
      break;
    }
    case 'revolute': {
      const axis = normalize(j.axis!);
      const n = perpendicular(axis);
      const s = new J.HingeConstraintSettings();
      s.mSpace = J.EConstraintSpace_WorldSpace;
      s.mPoint1 = s.mPoint2 = setRV(sc.rv, j.anchor);
      s.mHingeAxis1 = s.mHingeAxis2 = setV(sc.v, axis);
      s.mNormalAxis1 = setV(sc.v, n);
      // B's reference normal turned by −mid: Jolt's angle is the FAE angle − mid
      s.mNormalAxis2 = setV(sc.v, rotate(quatAxisAngle(axis, -mid), n));
      if (j.limits) {
        s.mLimitsMin = j.limits[0] - mid;
        s.mLimitsMax = j.limits[1] - mid;
      }
      if (hasMotor(j)) {
        if (typeof j.motor!.target !== 'number') throw new Error(`${j.id}: a revolute motor target is one number`);
        setMotor(J, s.mMotorSettings, j.motor!);
        const target = j.motor!.target - mid;
        after = (c) => {
          const h = J.castObject(c, J.HingeConstraint);
          h.SetMotorState(J.EMotorState_PositionAndVelocity);
          h.SetTargetAngle(target);
        };
      }
      settings = s;
      break;
    }
    case 'prismatic': {
      const axis = normalize(j.axis!);
      const s = new J.SliderConstraintSettings();
      s.mSpace = J.EConstraintSpace_WorldSpace;
      s.mAutoDetectPoint = false;
      // A's anchor moved by +mid along the axis: Jolt's position is the FAE position − mid
      s.mPoint1 = setRV(sc.rv, add(j.anchor, [axis[0] * mid, axis[1] * mid, axis[2] * mid]));
      s.mPoint2 = setRV(sc.rv, j.anchor);
      s.mSliderAxis1 = s.mSliderAxis2 = setV(sc.v, axis);
      s.mNormalAxis1 = s.mNormalAxis2 = setV(sc.v, perpendicular(axis));
      if (j.limits) {
        s.mLimitsMin = j.limits[0] - mid;
        s.mLimitsMax = j.limits[1] - mid;
      }
      if (hasMotor(j)) {
        if (typeof j.motor!.target !== 'number') throw new Error(`${j.id}: a prismatic motor target is one number`);
        setMotor(J, s.mMotorSettings, j.motor!);
        const target = j.motor!.target - mid;
        after = (c) => {
          const p = J.castObject(c, J.SliderConstraint);
          p.SetMotorState(J.EMotorState_PositionAndVelocity);
          p.SetTargetPosition(target);
        };
      }
      settings = s;
      break;
    }
  }
  const c = settings.Create(bodies[ia], bodies[ib]);
  J.destroy(settings);
  after(c);
  // the system holds the only reference from here on
  sys.AddConstraint(c);
}

/** anchor points and frames of a windowed joint at the moment it is created (the Rapier adapter's rule) */
function windowFrames(b: Built, spec: PhysicsWorldSpec, k: number): WindowSlot {
  const j = b.windowedJoints[k];
  const win = j.window!;
  const ia = b.index.get(j.bodyA)!;
  const ib = b.index.get(j.bodyB)!;
  const sa = spec.bodies[ia];
  const sb = spec.bodies[ib];
  const lb = rotate(quatConj(unitQuat(sb.rotation)), sub(j.anchor, sb.position));
  let la: Vec3;
  let fa = quatConj(unitQuat(sa.rotation));
  let fb = quatConj(unitQuat(sb.rotation));
  if (win.attach === 'initial') la = rotate(quatConj(unitQuat(sa.rotation)), sub(j.anchor, sa.position));
  else {
    const pb = v3(b.bodies[ib].GetPosition());
    const QB = q4(b.bodies[ib].GetRotation());
    const pa = v3(b.bodies[ia].GetPosition());
    const QA = q4(b.bodies[ia].GetRotation());
    const at = add(pb, rotate(QB, lb));
    if (win.snapY !== undefined) at[1] = win.snapY;
    la = rotate(quatConj(QA), sub(at, pa));
    fa = quatConj(QA);
    fb = quatConj(QB);
  }
  // Jolt's local frames are relative to the centre of mass
  const comA = v3(b.bodies[ia].GetShape().GetCenterOfMass());
  const comB = v3(b.bodies[ib].GetShape().GetCenterOfMass());
  return { k, pa: sub(la, comA), pb: sub(lb, comB), fa, fb };
}

function addWindowed(b: Built, slot: WindowSlot): Jolt.Constraint {
  const { J, sc } = b;
  const j = b.windowedJoints[slot.k];
  const ia = b.index.get(j.bodyA)!;
  const ib = b.index.get(j.bodyB)!;
  let settings: Jolt.TwoBodyConstraintSettings;
  if (j.type === 'fixed') {
    const s = new J.FixedConstraintSettings();
    s.mSpace = J.EConstraintSpace_LocalToBodyCOM;
    s.mAutoDetectPoint = false;
    s.mPoint1 = setRV(sc.rv, slot.pa);
    s.mPoint2 = setRV(sc.rv, slot.pb);
    // the world axes seen from each body at creation: the frames meet while the bodies keep that relative pose
    s.mAxisX1 = setV(sc.v, rotate(slot.fa, [1, 0, 0]));
    s.mAxisY1 = setV(sc.v, rotate(slot.fa, [0, 1, 0]));
    s.mAxisX2 = setV(sc.v, rotate(slot.fb, [1, 0, 0]));
    s.mAxisY2 = setV(sc.v, rotate(slot.fb, [0, 1, 0]));
    settings = s;
  } else {
    const s = new J.PointConstraintSettings();
    s.mSpace = J.EConstraintSpace_LocalToBodyCOM;
    s.mPoint1 = setRV(sc.rv, slot.pa);
    s.mPoint2 = setRV(sc.rv, slot.pb);
    settings = s;
  }
  const c = settings.Create(b.bodies[ia], b.bodies[ib]);
  J.destroy(settings);
  b.sys.AddConstraint(c);
  if (!j.collideConnected) {
    const key = pairKey(ia, ib);
    const n = b.noContact.get(key) ?? 0;
    b.noContact.set(key, n + 1);
    if (n === 0) b.groups!.DisableCollision(ia, ib);
  }
  return c;
}

function removeWindowed(b: Built, k: number, c: Jolt.Constraint): void {
  const j = b.windowedJoints[k];
  // the system holds the only reference: removing the constraint deletes it
  b.sys.RemoveConstraint(c);
  if (!j.collideConnected) {
    const ia = b.index.get(j.bodyA)!;
    const ib = b.index.get(j.bodyB)!;
    const key = pairKey(ia, ib);
    const n = (b.noContact.get(key) ?? 1) - 1;
    b.noContact.set(key, n);
    if (n === 0) b.groups!.EnableCollision(ia, ib);
  }
}

/** FAE's header of a Jolt snapshot */
interface Meta {
  /** the adapter that wrote it: each restores only its own (`snapshotOrigin`) */
  solver: 'jolt';
  stepIndex: number;
  /** the world it belongs to: id, counts and the hash of the whole parsed spec (`specHash`) */
  spec: { id: string; bodies: number; joints: number; hash: string };
  /** live windowed joints in the solver's constraint order (after the joints that exist from the start) */
  windowed: WindowSlot[];
  /** touching sub-shape pairs → their collider pair (start/stop events continue across a restore) */
  touching: Array<[string, string]>;
}

/** collider pair key: body index and collider index of each side, the lower body first */
const colliderKey = (i1: number, c1: number, i2: number, c2: number) => (i1 < i2 || (i1 === i2 && c1 <= c2) ? `${i1}.${c1}/${i2}.${c2}` : `${i2}.${c2}/${i1}.${c1}`);
const subShapeKey = (i1: number, s1: number, i2: number, s2: number) => (i1 < i2 || (i1 === i2 && s1 <= s2) ? `${i1}:${s1}/${i2}:${s2}` : `${i2}:${s2}/${i1}:${s1}`);

function instance(b: Built, spec: PhysicsWorldSpec, stepIndex0: number, live0: Array<{ slot: WindowSlot; c: Jolt.Constraint }>, touching0: Array<[string, string]>): SolverInstance {
  const { J, ji, sys, bi, bodies, sc } = b;
  const dtStep = 1 / spec.time.stepHz;
  const substeps = spec.time.substeps;
  let stepIndex = stepIndex0;
  let dead: string | undefined;
  /** why the world's state can no longer be trusted (the module is fine and dispose() frees the world) */
  let invalid: string | undefined;
  let disposed = false;
  const usable = () => {
    if (disposed) throw new Error('jolt instance used after dispose()');
    if (dead) throw new Error(`jolt instance unusable after a failure inside WebAssembly: ${dead}`);
    if (invalid) throw new Error(`jolt instance unusable: ${invalid}`);
  };
  const fail = (e: unknown): never => {
    dead = e instanceof Error ? e.message : String(e);
    discard(J);
    throw new Error(`Jolt failed inside WebAssembly (${dead}); its module is discarded and the next run loads a fresh one`, { cause: e });
  };
  const names = spec.bodies.map((s) => s.id);

  // windowed joints: the solver's constraint array is mirrored (add = push, remove = swap with the last, as Jolt's
  // ConstraintManager does), so a snapshot can name the order in which a restore must create them again
  const slots: WindowSlot[] = live0.map((x) => x.slot);
  const live = new Map<number, Jolt.Constraint>(live0.map((x) => [x.slot.k, x.c]));
  const syncWindowed = (ts: number) => {
    b.windowedJoints.forEach((j, k) => {
      const win = j.window!;
      const on = ts >= win.fromS - 1e-12 && (win.untilS === undefined || ts < win.untilS - 1e-12);
      const c = live.get(k);
      if (on && !c) {
        const slot = windowFrames(b, spec, k);
        live.set(k, addWindowed(b, slot));
        slots.push(slot);
      } else if (!on && c) {
        removeWindowed(b, k, c);
        live.delete(k);
        const i = slots.findIndex((s) => s.k === k);
        const lastSlot = slots.pop()!;
        if (i < slots.length) slots[i] = lastSlot;
      }
    });
  };

  // contacts and events from the contact listener
  const touching = new Map<string, string>(touching0);
  const colliderCount = new Map<string, number>();
  for (const ck of touching.values()) colliderCount.set(ck, (colliderCount.get(ck) ?? 0) + 1);
  const dirty = new Set<string>();
  const setTouching = (sk: string, ck: string | undefined) => {
    const prev = touching.get(sk);
    if (prev === ck) return;
    if (prev !== undefined) {
      colliderCount.set(prev, colliderCount.get(prev)! - 1);
      dirty.add(prev);
      touching.delete(sk);
    }
    if (ck !== undefined) {
      colliderCount.set(ck, (colliderCount.get(ck) ?? 0) + 1);
      dirty.add(ck);
      touching.set(sk, ck);
    }
  };
  const reported = new Set<string>([...colliderCount].filter(([, n]) => n > 0).map(([k]) => k));
  const pending: StepEvent[] = [];
  /** start/stop of collider pairs between two collision steps, sorted: independent of the order of the callbacks */
  const flush = () => {
    if (!dirty.size) return;
    const out: StepEvent[] = [];
    for (const ck of dirty) {
      const on = (colliderCount.get(ck) ?? 0) > 0;
      if (!on) colliderCount.delete(ck);
      if (on === reported.has(ck)) continue;
      if (on) reported.add(ck);
      else reported.delete(ck);
      const [p, q] = ck.split('/').map((x) => Number(x.split('.')[0]));
      const [a, bb] = [names[p], names[q]].sort();
      out.push({ type: on ? 'start' : 'stop', a, b: bb, sensor: b.sensor[p] || b.sensor[q] });
    }
    dirty.clear();
    out.sort((x, y) => x.type.localeCompare(y.type) || x.a.localeCompare(y.a) || x.b.localeCompare(y.b));
    pending.push(...out);
  };
  const stepContacts = new Map<string, StepContact>();
  /** contact manifolds of the current collision step (every callback is one; sensors use cache space too), and the most so far */
  let manifolds = 0;
  let manifoldPeak = 0;

  b.listener.OnContactValidate = () => J.ValidateResult_AcceptAllContactsForThisBodyPair;
  /**
   * The contact points the solver acts on in this collision step, Rapier's rule (`d ≤ 0 or impulse > 0`) without the
   * impulses Jolt does not expose: a point touches when it overlaps, or when it is a speculative contact the bodies
   * close within the step. Gravity is already in the velocities here (Jolt applies it before its narrow phase), and
   * the closing test is the one Jolt's contact constraint makes. Depth per point = (p1 − p2)·n, as Jolt estimates it.
   */
  const dtCollision = dtStep / substeps;
  const pointVelocity = (body: Jolt.Body, at: Vec3): Vec3 => add(v3(body.GetLinearVelocity()), cross(v3(body.GetAngularVelocity()), sub(at, v3(body.GetCenterOfMassPosition()))));
  const touchingPoints = (b1: Jolt.Body, b2: Jolt.Body, m: Jolt.ContactManifold) => {
    const n = v3(m.mWorldSpaceNormal);
    const base = v3(m.mBaseOffset);
    const on1 = m.mRelativeContactPointsOn1;
    const on2 = m.mRelativeContactPointsOn2;
    let depth = -Infinity;
    let on = false;
    for (let k = 0; k < on1.size(); k++) {
      const r1 = v3(on1.at(k));
      const r2 = v3(on2.at(k));
      const d = dot(sub(r1, r2), n);
      depth = Math.max(depth, d);
      if (on || d >= 0) {
        on = true;
        continue;
      }
      const closing = -dot(sub(pointVelocity(b2, add(base, r2)), pointVelocity(b1, add(base, r1))), n);
      if (closing * dtCollision >= -d) on = true;
    }
    return { depth, on };
  };
  const onContact = (p1: number, p2: number, pm: number, ps: number) => {
    manifolds++;
    const b1 = J.wrapPointer(p1, J.Body);
    const b2 = J.wrapPointer(p2, J.Body);
    const m = J.wrapPointer(pm, J.ContactManifold);
    const i1 = b1.GetUserData();
    const i2 = b2.GetUserData();
    const id1 = m.mSubShapeID1;
    const c1 = b.multi[i1] ? b1.GetShape().GetSubShapeUserData(id1) : 0;
    const s1 = id1.GetValue();
    const id2 = m.mSubShapeID2;
    const c2 = b.multi[i2] ? b2.GetShape().GetSubShapeUserData(id2) : 0;
    const s2 = id2.GetValue();
    const sensor = b.sensor[i1] || b.sensor[i2];
    let depth = m.mPenetrationDepth;
    let on: boolean;
    if (sensor)
      on = depth > 0; // a sensor reports overlap, as Rapier's intersection test
    else {
      // FAE's rule per collider pair: mean friction, larger restitution (materials.ts)
      const ma = b.materials[i1][b.mixed[i1] ? c1 : 0];
      const mb = b.materials[i2][b.mixed[i2] ? c2 : 0];
      const cs = J.wrapPointer(ps, J.ContactSettings);
      cs.mCombinedFriction = (ma.friction + mb.friction) / 2;
      cs.mCombinedRestitution = Math.max(ma.restitution, mb.restitution);
      ({ depth, on } = touchingPoints(b1, b2, m));
    }
    setTouching(subShapeKey(i1, s1, i2, s2), on ? colliderKey(i1, c1, i2, c2) : undefined);
    if (on && !sensor) {
      const [a, bb] = [names[i1], names[i2]].sort();
      const key = `${a}\u0000${bb}`;
      const prev = stepContacts.get(key);
      if (prev) prev.penetration = Math.max(prev.penetration, depth);
      else stepContacts.set(key, { a, b: bb, penetration: depth, impulse: 0 });
    }
  };
  b.listener.OnContactAdded = onContact;
  b.listener.OnContactPersisted = onContact;
  b.listener.OnContactRemoved = (pp: number) => {
    const p = J.wrapPointer(pp, J.SubShapeIDPair);
    const i1 = b.specIndex.get(p.GetBody1ID().GetIndex());
    const i2 = b.specIndex.get(p.GetBody2ID().GetIndex());
    if (i1 === undefined || i2 === undefined) return;
    setTouching(subShapeKey(i1, p.GetSubShapeID1().GetValue(), i2, p.GetSubShapeID2().GetValue()), undefined);
  };
  // before each collision step: events of the previous one; the contacts of this one start empty
  b.stepListener.OnStep = () => {
    flush();
    stepContacts.clear();
    manifoldPeak = Math.max(manifoldPeak, manifolds);
    manifolds = 0;
  };

  const kinematic = spec.bodies.map((s, i) => ({ s, body: bodies[i] })).filter((x) => x.s.motion === 'kinematic');
  const dynamicIdx = spec.bodies.map((s, i) => (s.motion === 'dynamic' ? i : -1)).filter((i) => i >= 0);

  return {
    warnings: b.warnings,
    step(t: number) {
      usable();
      try {
        if (b.windowedJoints.length) syncWindowed(t - dtStep);
        for (const { s, body } of kinematic) {
          const at = samplePath(s.path!, t);
          bi.MoveKinematic(body.GetID(), setRV(sc.rv, at.position), setQ(sc.q, unitQuat(at.rotation)), dtStep);
        }
        ji.Step(dtStep, substeps);
        flush();
      } catch (e) {
        fail(e);
      }
      stepIndex++;
      manifoldPeak = Math.max(manifoldPeak, manifolds);
      if (manifoldPeak >= JOLT_MAX_CONTACT_CONSTRAINTS) {
        invalid = `${manifoldPeak} contact manifolds in one collision step reached Jolt's capacity of ${JOLT_MAX_CONTACT_CONSTRAINTS} by t = ${t} s: Jolt drops the contacts past it without reporting them, so the run is stopped (fewer touching bodies, or the Rapier adapter)`;
        throw new Error(`jolt cannot run ${spec.id}: ${invalid}`);
      }
    },
    bodies() {
      usable();
      const out: Record<string, BodySample> = {};
      bodies.forEach((body, i) => {
        out[names[i]] = { p: v3(body.GetPosition()), q: q4(body.GetRotation()), v: v3(body.GetLinearVelocity()), w: v3(body.GetAngularVelocity()) };
      });
      return out;
    },
    contacts() {
      usable();
      return [...stepContacts.values()].sort((x, y) => x.a.localeCompare(y.a) || x.b.localeCompare(y.b));
    },
    events() {
      return pending.splice(0);
    },
    masses() {
      usable();
      return Object.fromEntries(dynamicIdx.map((i) => [names[i], 1 / bodies[i].GetMotionProperties().GetInverseMass()]));
    },
    rotationalEnergy() {
      usable();
      const out: Record<string, number> = {};
      for (const i of dynamicIdx) {
        const mp = bodies[i].GetMotionProperties();
        const inv = v3(mp.GetInverseInertiaDiagonal());
        const principal = q4(mp.GetInertiaRotation());
        const r = q4(bodies[i].GetRotation());
        const w = rotate(quatConj(quatMul(r, principal)), v3(bodies[i].GetAngularVelocity()));
        out[names[i]] = 0.5 * w.reduce((s, x, k) => s + (inv[k] > 0 ? (x * x) / inv[k] : 0), 0);
      }
      return out;
    },
    particles(id: string): Float32Array {
      throw new Error(`no cloth or soft body ${id}: the Jolt adapter runs rigid bodies only`);
    },
    clothTopology(id: string): ClothTopology {
      throw new Error(`no cloth ${id}: the Jolt adapter runs rigid bodies only`);
    },
    state() {
      usable();
      const out: number[] = [];
      for (const body of bodies) out.push(...v3(body.GetPosition()), ...q4(body.GetRotation()), ...v3(body.GetLinearVelocity()), ...v3(body.GetAngularVelocity()));
      return out;
    },
    snapshot() {
      usable();
      const chunks: Uint8Array[] = [];
      const rec = new J.StateRecorderJS();
      // Jolt writes one call per field: collect and join
      rec.WriteBytes = (ptr: number, n: number) => void chunks.push(J.HEAPU8.slice(ptr, ptr + n));
      rec.ReadBytes = () => {
        throw new Error('a snapshot recorder is never read');
      };
      rec.IsEOF = () => false;
      rec.IsFailed = () => false;
      try {
        sys.SaveState(rec, J.EStateRecorderState_All);
      } catch (e) {
        fail(e);
      }
      J.destroy(rec);
      const meta: Meta = { solver: 'jolt', stepIndex, spec: { id: spec.id, bodies: spec.bodies.length, joints: spec.joints.length, hash: specHash(spec) }, windowed: slots, touching: [...touching] };
      const m = new TextEncoder().encode(JSON.stringify(meta));
      const size = chunks.reduce((s, c) => s + c.length, 0);
      const out = new Uint8Array(4 + m.length + size);
      new DataView(out.buffer).setUint32(0, m.length, true);
      out.set(m, 4);
      let o = 4 + m.length;
      for (const c of chunks) {
        out.set(c, o);
        o += c.length;
      }
      return out;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      // never call into a module that failed: its memory goes with the module
      if (!dead) freeWorld(b);
    },
  };
}

/** runs a call that builds a world: a failure inside WebAssembly discards the module */
function guarded<T>(J: J, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError) discard(J);
    throw e;
  }
}

function refuse(spec: PhysicsWorldSpec): void {
  const bad = joltRefusals(spec);
  if (bad.length) throw new Error(`jolt cannot run ${spec.id}:\n  ${bad.join('\n  ')}`);
}

export const joltAdapter: SolverAdapter = {
  identity: { id: 'jolt', package: `${JOLT_PACKAGE}/${JOLT_BUILD}`, version: JOLT_VERSION },
  capabilities: JOLT_CAPABILITIES,
  refusals: joltRefusals,
  settings(spec) {
    return {
      // FAE's settings and the adapter's choices
      iterations: spec.solver.iterations,
      substeps: spec.time.substeps,
      frictionCombine: 'average',
      restitutionCombine: 'max',
      sleeping: false,
      penetrationSlopM: JOLT_PENETRATION_SLOP,
      maxLinearVelocity: MAX_LINEAR_VELOCITY,
      maxAngularVelocity: maxAngularVelocity(spec),
      convexRadiusM: CONVEX_RADIUS,
      minVelocityForRestitution: JOLT_MIN_RESTITUTION_SPEED,
      // Jolt's own defaults, unchanged (tests/physics-jolt.test.ts reads them from the loaded module)
      positionIterations: 2,
      baumgarte: 0.2,
      speculativeContactDistanceM: 0.02,
      contactHz: 'not used',
    };
  },
  async create(spec) {
    refuse(spec);
    const J = await loadJolt();
    return guarded(J, () => instance(build(J, spec), spec, 0, [], []));
  },
  async restore(spec, snap) {
    refuse(spec);
    const view = new DataView(snap.buffer, snap.byteOffset, snap.byteLength);
    const metaLen = snap.byteLength >= 4 ? view.getUint32(0, true) : -1;
    if (metaLen < 0 || 4 + metaLen > snap.byteLength) throw new Error(`not a jolt snapshot (${snap.byteLength} bytes)`);
    const meta = JSON.parse(new TextDecoder().decode(snap.subarray(4, 4 + metaLen))) as Meta | null;
    // a Rapier snapshot has a header of the same form, with the same spec record (tests/physics-jolt.test.ts)
    if (meta?.solver !== 'jolt') throw new Error(`not a jolt snapshot (${snapshotOrigin(meta)})`);
    // the same id and counts are not enough: a changed body or gravity would take the old state (tests/physics-jolt.test.ts)
    const hash = specHash(spec);
    if (meta.spec?.id !== spec.id || meta.spec.bodies !== spec.bodies.length || meta.spec.joints !== spec.joints.length || meta.spec.hash !== hash)
      throw new Error(`jolt snapshot of ${meta.spec?.id} (${meta.spec?.bodies} bodies, ${meta.spec?.joints} joints, spec ${meta.spec?.hash}) does not belong to ${spec.id} (spec ${hash})`);
    const bytes = snap.subarray(4 + metaLen);
    const J = await loadJolt();
    return guarded(J, () => {
      const b = build(J, spec);
      try {
        // the windowed joints that were live, in the solver's order, then the saved state over the whole world
        const live = meta.windowed.map((slot) => ({ slot, c: addWindowed(b, slot) }));
        let pos = 0;
        let failed = false;
        const rec = new J.StateRecorderJS();
        rec.ReadBytes = (ptr: number, n: number) => {
          if (pos + n > bytes.length) {
            failed = true;
            J.HEAPU8.fill(0, ptr, ptr + n);
            return;
          }
          J.HEAPU8.set(bytes.subarray(pos, pos + n), ptr);
          pos += n;
        };
        rec.WriteBytes = () => {
          throw new Error('a restore recorder is never written');
        };
        rec.IsEOF = () => pos >= bytes.length;
        rec.IsFailed = () => failed;
        const ok = b.sys.RestoreState(rec);
        J.destroy(rec);
        if (!ok || failed || pos !== bytes.length) throw new Error(`jolt could not restore the snapshot of ${spec.id} (read ${pos} of ${bytes.length} bytes)`);
        return instance(b, spec, meta.stepIndex, live, meta.touching);
      } catch (e) {
        if (!(e instanceof WebAssembly.RuntimeError)) freeWorld(b);
        throw e;
      }
    });
  },
};
