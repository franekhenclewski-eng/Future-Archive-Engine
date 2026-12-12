/**
 * Guide-strand dynamics (Stage III Part V, §7): deterministic position-based dynamics on the guide strands of a groom,
 * in WORLD space, driven by per-frame head frames (the hair head frame of scalp.ts in the world) and body colliders.
 *
 * Approximate: kinematic/position-based secondary motion, not a physical simulation (APPROXIMATION_LABEL). Every
 * result carries that label. What it does, per frame (fixed dt = 1/fps, `substeps` substeps, the head frame
 * interpolated between the previous and the current frame per substep):
 *
 * 1. roots pinned to the head frame (the groom's roots carried rigidly);
 * 2. Verlet integration: velocity relative to the head's rigid motion damped by `damping` (fraction per 1/30 s), plus
 *    gravity relative to the groom's rest (the groom already hangs under gravity: only the change of gravity in the
 *    head frame acts, so a still head keeps the groom exactly), plus a deterministic seeded wind (optional);
 * 3. bending (shape matching in the root frame): each point pulled towards its rest position carried by the head frame
 *    (`stiffness`: fraction of the distance per 1/30 s; rigid at the root, the spec value 1 cm out, falling to
 *    (1 − tipFreedom) of it 30 cm further, BENDING_PROFILE). Rest
 *    targets relative to the parent point were tried first and are unstable for long strands (a 24-point strand gained
 *    energy until the tips flew 0.5 m out in a straight walk), so the targets are absolute in the head frame;
 * 4. segment lengths restored root to tip (follow-the-leader);
 * 5. collisions: points pulled into the container of a worn helmet/hood first, then pushed out of the head surface
 *    (radial, head frame) and further head-frame solids (neck), and out of the body capsules (shoulders, world) last:
 *    where the container does not enclose the body the solids win (a point can end outside the container there).
 *
 * Equipment (EquipmentEvent timeline): when a helmet goes on, the container projection ramps in over `containFrames`
 * frames and is hard from then on: every constrained point is inside the container at the end of frame
 * on + containFrames − 1 ("contained"). An item worn from frame 0 starts contained. When it comes off, the strands
 * restart from the deterministic contained rest state of that item (the groom relaxed into the container, carried by
 * the head frame) and settle back towards the groom. The result after a removal does not depend on how long the item
 * was worn.
 *
 * A sequence is taken to continue the motion of its first two frames: frame 0 is stepped from a virtual frame −1
 * (frameBefore: the head and body motion from frame 0 to 1 taken backwards) and the initial state moves rigidly with
 * the head, so a shot that starts with the head already moving starts without a jolt (1.1.0 started every sequence
 * from rest, at frame 1).
 *
 * Each giving of an item (initial or by an event) is its own container: a later event that gives the same id again
 * (hood down, another rimDrop) does not change the container of earlier frames (1.1.0 used the item as last given).
 *
 * The frame-to-frame evaluation runs on timeline.ts: the state of frame f is always the result of frames 0 … f in
 * order; random access, repeated evaluation and resets give bit-identical results (same JavaScript engine). Camera
 * and level of detail are not inputs: changing them cannot change the guides.
 */
import { APPROXIMATION_LABEL, type Collider, type EquipmentEvent, type RigidFrame, type V3, type WornItem } from '../contracts.js';
import { CheckpointedSimulation, digest, inputsDigest, type SequenceDefinition, type TimelineOptions } from '../timeline.js';
import { COLLISION_MARGIN, containerHolds, projectInPlace, radialSurfaceKey, type EquipmentContainer, type HairCollider, type RadialSurface } from './collision.js';
import { stream, type Groom } from './groom.js';

export const HAIR_DYNAMICS_VERSION = '1.2.0';
export const HAIR_DYNAMICS_KIND = 'hair-guides';

export type Capsule = Extract<Collider, { kind: 'capsule' }>;

export interface WindParams {
  /** world direction (normalised here) */
  direction: V3;
  /** mean acceleration at the tip (m/s²) */
  acceleration: number;
  /** relative gust amplitude 0..1 */
  gust: number;
  seed: number;
}

export interface HairDynamicsParams {
  substeps: number;
  /** clearance kept from solids and inside containers (m) */
  margin: number;
  /** bending beyond BENDING_PROFILE.freeLength from the root = stiffness × (1 − tipFreedom) */
  tipFreedom: number;
  /** frames over which a container goes from no effect to hard containment */
  containFrames: number;
  /** gravity (m/s²), scaled by the spec's gravity */
  gravity: number;
  /** orientation of the head frame the groom rests in (default: the head frame's z = world up) */
  restOrientation: Pick<RigidFrame, 'x' | 'y' | 'z'> | null;
  wind: WindParams | null;
  /** iterations of the contained-rest relaxation */
  containIterations: number;
  /** length + collision passes per substep (collisions last) */
  iterations: number;
}

export const HAIR_DYNAMICS_DEFAULTS: HairDynamicsParams = {
  substeps: 2,
  margin: COLLISION_MARGIN,
  tipFreedom: 0.5,
  containFrames: 4,
  gravity: 9.81,
  restOrientation: null,
  wind: null,
  containIterations: 40,
  iterations: 3,
};

// ---------------------------------------------------------------------------------------------------------------
// Rigid frames

type Q4 = [number, number, number, number];

/** Rotation of a frame as a unit quaternion (w, x, y, z); the axes are the matrix columns. */
export function quatFromFrame(f: Pick<RigidFrame, 'x' | 'y' | 'z'>): Q4 {
  const m00 = f.x[0],
    m10 = f.x[1],
    m20 = f.x[2],
    m01 = f.y[0],
    m11 = f.y[1],
    m21 = f.y[2],
    m02 = f.z[0],
    m12 = f.z[1],
    m22 = f.z[2];
  const tr = m00 + m11 + m22;
  let q: Q4;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [0.25 * s, (m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [(m21 - m12) / s, 0.25 * s, (m01 + m10) / s, (m02 + m20) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m02 - m20) / s, (m01 + m10) / s, 0.25 * s, (m12 + m21) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m10 - m01) / s, (m02 + m20) / s, (m12 + m21) / s, 0.25 * s];
  }
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export function frameFromQuat(q: Q4, origin: V3): RigidFrame {
  const [w, x, y, z] = q;
  return {
    origin: [origin[0], origin[1], origin[2]],
    x: [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
    y: [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
    z: [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)],
  };
}

/** Frame between a and b (t = 0 … 1): origin linear, rotation normalised-lerp of the quaternions (shortest arc). */
export function interpolateFrame(a: RigidFrame, b: RigidFrame, t: number): RigidFrame {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const qa = quatFromFrame(a),
    qb = quatFromFrame(b);
  const s = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3] < 0 ? -1 : 1;
  const q: Q4 = [qa[0] + t * (s * qb[0] - qa[0]), qa[1] + t * (s * qb[1] - qa[1]), qa[2] + t * (s * qb[2] - qa[2]), qa[3] + t * (s * qb[3] - qa[3])];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return frameFromQuat(
    [q[0] / l, q[1] / l, q[2] / l, q[3] / l],
    [a.origin[0] + t * (b.origin[0] - a.origin[0]), a.origin[1] + t * (b.origin[1] - a.origin[1]), a.origin[2] + t * (b.origin[2] - a.origin[2])],
  );
}

/**
 * The frame one step before `a` when the motion from `a` to `b` is uniform: origin 2a − b, rotation R_a R_bᵀ R_a
 * (the same rotation step taken backwards). The virtual frame −1 of a sequence that starts in motion.
 */
export function frameBefore(a: RigidFrame, b: RigidFrame): RigidFrame {
  const m = (v: V3): V3 => {
    const u0 = b.x[0] * v[0] + b.x[1] * v[1] + b.x[2] * v[2],
      u1 = b.y[0] * v[0] + b.y[1] * v[1] + b.y[2] * v[2],
      u2 = b.z[0] * v[0] + b.z[1] * v[1] + b.z[2] * v[2];
    return [a.x[0] * u0 + a.y[0] * u1 + a.z[0] * u2, a.x[1] * u0 + a.y[1] * u1 + a.z[1] * u2, a.x[2] * u0 + a.y[2] * u1 + a.z[2] * u2];
  };
  return { origin: [2 * a.origin[0] - b.origin[0], 2 * a.origin[1] - b.origin[1], 2 * a.origin[2] - b.origin[2]], x: m(a.x), y: m(a.y), z: m(a.z) };
}

/** Flat xyz positions from a frame's local coordinates to the world. */
export function localToWorld(local: ArrayLike<number>, f: RigidFrame): Float64Array {
  const out = new Float64Array(local.length);
  for (let i = 0; i < local.length; i += 3) {
    const a = local[i],
      b = local[i + 1],
      c = local[i + 2];
    out[i] = f.origin[0] + f.x[0] * a + f.y[0] * b + f.z[0] * c;
    out[i + 1] = f.origin[1] + f.x[1] * a + f.y[1] * b + f.z[1] * c;
    out[i + 2] = f.origin[2] + f.x[2] * a + f.y[2] * b + f.z[2] * c;
  }
  return out;
}

/** Flat xyz world positions into a frame's local coordinates. */
export function worldToLocal(world: ArrayLike<number>, f: RigidFrame): Float64Array {
  const out = new Float64Array(world.length);
  for (let i = 0; i < world.length; i += 3) {
    const a = world[i] - f.origin[0],
      b = world[i + 1] - f.origin[1],
      c = world[i + 2] - f.origin[2];
    out[i] = a * f.x[0] + b * f.x[1] + c * f.x[2];
    out[i + 1] = a * f.y[0] + b * f.y[1] + c * f.y[2];
    out[i + 2] = a * f.z[0] + b * f.z[1] + c * f.z[2];
  }
  return out;
}

const capsuleToLocal = (c: Capsule, f: RigidFrame): Capsule => {
  const l = worldToLocal([...c.a, ...c.b], f);
  return { kind: 'capsule', id: c.id, a: [l[0], l[1], l[2]], b: [l[3], l[4], l[5]], radius: c.radius };
};

// ---------------------------------------------------------------------------------------------------------------
// Equipment timeline

export interface EquipmentFrame {
  /** id of the worn item whose container constrains the hair (null: none) */
  active: string | null;
  /** the giving of that item (`id#n`, n = how many times the id was given before): the key of its container */
  activeKey: string | null;
  kind: 'helmet' | 'hood' | null;
  /** frames since the container became active (0 on that frame); Infinity when worn from the sequence start */
  sinceOn: number;
  /** id of the item whose container stopped at this frame (the strands restart from its contained rest); never at frame 0 */
  release: string | null;
  /** the giving of the released item (key of its contained rest) */
  releaseKey: string | null;
}

interface Given {
  item: WornItem;
  key: string;
}

/** The containing item of a worn set: a helmet first, then a hood that is up. */
function containing(worn: ReadonlyMap<string, Given>): Given | null {
  for (const g of worn.values()) if (g.item.kind === 'helmet') return g;
  for (const g of worn.values()) if (g.item.kind === 'hood' && g.item.up !== false) return g;
  return null;
}

/**
 * Worn items and the active container per frame, from the initial items and the events (in frame order). `items` holds
 * every giving of an item by its key (`id#n`): the item as it was given then, so a later event never changes an
 * earlier frame. A change of the containing item at frame 0 starts contained (no release: nothing was released).
 */
export function equipmentTimeline(frames: number, events: readonly EquipmentEvent[] = [], initial: readonly WornItem[] = []): { frames: EquipmentFrame[]; items: Map<string, WornItem> } {
  const given = new Map<string, number>();
  const give = (item: WornItem): Given => {
    const n = given.get(item.id) ?? 0;
    given.set(item.id, n + 1);
    return { item, key: `${item.id}#${n}` };
  };
  const worn = new Map<string, Given>(initial.map((i) => [i.id, give(i)]));
  const items = new Map<string, WornItem>([...worn.values()].map((g) => [g.key, g.item]));
  const sorted = events.map((e, k) => ({ e, k })).sort((a, b) => a.e.frame - b.e.frame || a.k - b.k);
  for (const { e } of sorted) if (!Number.isInteger(e.frame) || e.frame < 0) throw new Error(`hair dynamics: equipment event at frame ${e.frame} (frames are integers ≥ 0)`);
  const out: EquipmentFrame[] = [];
  let prev: Given | null = containing(worn);
  let since = Infinity;
  let q = 0;
  for (let f = 0; f < frames; f++) {
    while (q < sorted.length && sorted[q].e.frame === f) {
      const { e } = sorted[q++];
      worn.delete(e.id);
      if (e.item) {
        const g = give(e.item);
        worn.set(e.item.id, g);
        items.set(g.key, g.item);
      }
    }
    const cur = containing(worn);
    let release: Given | null = null;
    if ((cur?.key ?? null) !== (prev?.key ?? null)) {
      // at frame 0 the sequence starts from the frame-0 equipment: nothing was worn before it to release
      if (prev && f > 0) release = prev;
      since = f === 0 ? Infinity : 0;
    } else if (cur) since = since + 1;
    out.push({
      active: cur?.item.id ?? null,
      activeKey: cur?.key ?? null,
      kind: cur ? (cur.item.kind as 'helmet' | 'hood') : null,
      sinceOn: cur ? since : 0,
      release: release?.item.id ?? null,
      releaseKey: release?.key ?? null,
    });
    prev = cur;
  }
  return { frames: out, items };
}

/** The container of a worn item: the measured helmet/hood container, with the item's rimDrop as its open bottom. */
export function containerForItem(item: WornItem, containers: Partial<Record<'helmet' | 'hood', EquipmentContainer>>): EquipmentContainer {
  const kind = item.kind === 'helmet' || item.kind === 'hood' ? item.kind : null;
  if (!kind) throw new Error(`hair dynamics: ${item.kind} ${item.id} does not contain hair`);
  const c = containers[kind];
  if (!c) throw new Error(`hair dynamics: no ${kind} container geometry for ${item.id} (give equipment.containers.${kind})`);
  return item.rimDrop !== undefined ? { ...c, id: item.id, openBelowZ: -item.rimDrop } : { ...c, id: item.id };
}

// ---------------------------------------------------------------------------------------------------------------
// Sequence definition

export interface HairSequence {
  sequenceId: string;
  fps: number;
  groom: Groom;
  /** hair head frame in the world, one per frame (the number of frames) */
  head: readonly RigidFrame[];
  /** head surface in the head frame (the groom's head) */
  headSurface: RadialSurface;
  /** further solids rigid with the head (head frame), e.g. the neck capsule */
  headSolids?: readonly HairCollider[];
  /** body capsules in the world per frame (shoulders); same count every frame */
  body?: readonly (readonly Capsule[])[];
  equipment?: {
    events?: readonly EquipmentEvent[];
    initial?: readonly WornItem[];
    containers?: Partial<Record<'helmet' | 'hood', EquipmentContainer>>;
  };
  params?: Partial<HairDynamicsParams>;
}

export interface HairState {
  /** guide points (world), count × points × 3 */
  P: Float64Array;
  /** positions one substep earlier (Verlet) */
  Q: Float64Array;
}

export interface HairFrameInputs {
  head: RigidFrame;
  prevHead: RigidFrame;
  body: readonly Capsule[];
  prevBody: readonly Capsule[];
  equipment: EquipmentFrame;
}

export interface HairDefinition extends SequenceDefinition<HairState, HairFrameInputs> {
  params: { dynamics: HairDynamicsParams; groom: string; spec: Record<string, number>; fps: number };
  /** rest guides in the head frame */
  restLocal: Float64Array;
  /** contained rest of each giving of a containing item (head frame), by its key (EquipmentFrame.activeKey) */
  containedRest: ReadonlyMap<string, Float64Array>;
  /** container of each giving of a containing item, by its key */
  containers: ReadonlyMap<string, EquipmentContainer>;
  equipment: EquipmentFrame[];
  sequence: HairSequence;
}

/**
 * The groom relaxed into a container (head frame): container projection, segment lengths and the head and solids
 * alternated; in the last pass the container first and the head and solids after it (the solids win where the container
 * does not enclose the body).
 */
export function containedRest(
  groom: Groom,
  container: EquipmentContainer,
  headSurface: RadialSurface,
  solids: readonly HairCollider[] = [],
  opts: { margin?: number; iterations?: number } = {},
): Float64Array {
  const margin = opts.margin ?? HAIR_DYNAMICS_DEFAULTS.margin;
  const iterations = opts.iterations ?? HAIR_DYNAMICS_DEFAULTS.containIterations;
  const { count, points: np, segment } = groom.strands;
  const P = Float64Array.from(groom.strands.positions);
  for (let it = 0; it < iterations; it++) {
    for (let s = 0; s < count; s++) {
      const base = s * np;
      for (let k = 1; k < np; k++) projectInPlace(P, base + k, container, margin);
      followTheLeader(P, base, np, segment, s * (np - 1));
      for (let k = 1; k < np; k++) {
        projectInPlace(P, base + k, headSurface, margin);
        for (const c of solids) projectInPlace(P, base + k, c, margin);
      }
    }
  }
  // last pass: container, then the head and the solids (the body wins where the container does not enclose it)
  for (let i = 0; i < count * np; i++) {
    if (!(i % np)) continue;
    projectInPlace(P, i, container, margin);
    projectInPlace(P, i, headSurface, margin);
    for (const c of solids) projectInPlace(P, i, c, margin);
  }
  return P;
}

/**
 * Shape-matching stiffness along a strand (fraction per 1/30 s) by arc length s from the root: rigid at the root, the
 * spec's stiffness at `rootZone`, falling linearly to stiffness × (1 − tipFreedom) at rootZone + freeLength. Short
 * strands (a buzz cut) are therefore nearly rigid and long strands swing at the tips. Both lengths are estimates.
 */
export const BENDING_PROFILE = { rootZone: 0.01, freeLength: 0.3, source: 'estimates (a strand is held rigidly by its follicle over ~1 cm; long hair swings freely beyond ~30 cm)' } as const;

export function bendingAt(stiffness: number, arc: number, tipFreedom: number): number {
  const { rootZone, freeLength } = BENDING_PROFILE;
  if (arc <= rootZone) return 1 - (1 - stiffness) * (arc / rootZone);
  return stiffness * (1 - tipFreedom * Math.min(1, (arc - rootZone) / freeLength));
}

/** A bounding sphere (squared radius incl. the margin) around a solid: points outside it cannot touch the solid. */
interface Bound {
  collider: HairCollider;
  c: V3;
  r2: number;
}

function boundOf(c: HairCollider, margin: number): Bound {
  let centre: V3, r: number;
  switch (c.kind) {
    case 'sphere':
      centre = c.center;
      r = c.radius;
      break;
    case 'capsule':
      centre = [(c.a[0] + c.b[0]) / 2, (c.a[1] + c.b[1]) / 2, (c.a[2] + c.b[2]) / 2];
      r = Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]) / 2 + c.radius;
      break;
    case 'ellipsoid':
    case 'container':
      centre = c.center;
      r = Math.max(...c.radii);
      break;
    case 'radial': {
      centre = c.center;
      r = 0;
      for (const x of c.radius) r = Math.max(r, x);
      break;
    }
  }
  return { collider: c, c: centre, r2: (r + margin) ** 2 * (1 + 1e-9) + 1e-12 };
}

const near = (b: Pick<Bound, 'c' | 'r2'>, x: number, y: number, z: number): boolean => (x - b.c[0]) ** 2 + (y - b.c[1]) ** 2 + (z - b.c[2]) ** 2 <= b.r2;
const insideBound = (b: Pick<Bound, 'c' | 'r2'>, x: number, y: number, z: number): boolean => (x - b.c[0]) ** 2 + (y - b.c[1]) ** 2 + (z - b.c[2]) ** 2 < b.r2;

/** Segment lengths restored from the root (point base) to the tip. */
function followTheLeader(P: Float64Array, base: number, np: number, segment: Float64Array, segBase: number): void {
  for (let k = 1; k < np; k++) {
    const i = 3 * (base + k),
      j = i - 3;
    const dx = P[i] - P[j],
      dy = P[i + 1] - P[j + 1],
      dz = P[i + 2] - P[j + 2];
    const d = Math.hypot(dx, dy, dz);
    const L = segment[segBase + k - 1];
    if (d > 1e-12) {
      const s = L / d;
      P[i] = P[j] + dx * s;
      P[i + 1] = P[j + 1] + dy * s;
      P[i + 2] = P[j + 2] + dz * s;
    }
  }
}

/** Per-strand wind phases and the three gust components (seeded). */
function windTable(w: WindParams | null, count: number): { dir: V3; f: number[]; phi: number[]; psi: Float64Array } | null {
  if (!w || w.acceleration === 0) return null;
  const r = stream(w.seed, 'wind');
  const l = Math.hypot(w.direction[0], w.direction[1], w.direction[2]);
  if (!(l > 0)) throw new Error('hair dynamics: wind direction must not be zero');
  const f = [0.3 + 1.7 * r(), 0.3 + 1.7 * r(), 0.3 + 1.7 * r()];
  const phi = [2 * Math.PI * r(), 2 * Math.PI * r(), 2 * Math.PI * r()];
  const psi = new Float64Array(count);
  for (let i = 0; i < count; i++) psi[i] = 2 * Math.PI * r();
  return { dir: [w.direction[0] / l, w.direction[1] / l, w.direction[2] / l], f, phi, psi };
}

/** The checkpointable definition of a hair sequence (see the module comment). */
export function hairSequenceDefinition(seq: HairSequence): HairDefinition {
  const frames = seq.head.length;
  if (frames < 1) throw new Error('hair dynamics: a sequence needs at least one head frame');
  if (!(seq.fps > 0)) throw new Error(`hair dynamics: fps must be > 0 (got ${seq.fps})`);
  if (seq.body && seq.body.length !== frames) throw new Error(`hair dynamics: body colliders for ${seq.body.length} frames, head frames for ${frames}`);
  const p: HairDynamicsParams = { ...HAIR_DYNAMICS_DEFAULTS, ...(seq.params ?? {}) };
  if (!Number.isInteger(p.substeps) || p.substeps < 1 || p.substeps > 16) throw new Error(`hair dynamics: substeps must be an integer 1 … 16 (got ${p.substeps})`);
  if (!Number.isInteger(p.containFrames) || p.containFrames < 1) throw new Error(`hair dynamics: containFrames must be an integer ≥ 1 (got ${p.containFrames})`);
  if (!Number.isInteger(p.iterations) || p.iterations < 1 || p.iterations > 8) throw new Error(`hair dynamics: iterations must be an integer 1 … 8 (got ${p.iterations})`);
  if (!(p.tipFreedom >= 0 && p.tipFreedom <= 1)) throw new Error(`hair dynamics: tipFreedom must be 0 … 1 (got ${p.tipFreedom})`);
  const { groom } = seq;
  const spec = groom.spec;
  const { count, points: np, segment } = groom.strands;
  const restLocal = Float64Array.from(groom.strands.positions);
  const solids = seq.headSolids ?? [];
  const eq = equipmentTimeline(frames, seq.equipment?.events ?? [], seq.equipment?.initial ?? []);
  const containers = new Map<string, EquipmentContainer>();
  const contained = new Map<string, Float64Array>();
  // a container for every giving of an item that contains the hair in some frame (the item as given then)
  const activeKeys = [...new Set(eq.frames.flatMap((e) => (e.activeKey ? [e.activeKey] : [])))].sort();
  for (const key of activeKeys) {
    const c = containerForItem(eq.items.get(key)!, seq.equipment?.containers ?? {});
    containers.set(key, c);
    contained.set(key, containedRest(groom, c, seq.headSurface, solids, { margin: p.margin, iterations: p.containIterations }));
  }
  const S = p.substeps;
  const expo = 30 / (seq.fps * S);
  const dSub = spec.damping >= 1 ? 1 : 1 - Math.pow(1 - spec.damping, expo);
  const dt = 1 / (seq.fps * S);
  const g = p.gravity * spec.gravity;
  // gravity direction in the head frame at rest
  const ro = p.restOrientation ?? { x: [1, 0, 0] as V3, y: [0, 1, 0] as V3, z: [0, 0, 1] as V3 };
  const lRest: V3 = [-ro.x[2], -ro.y[2], -ro.z[2]];
  const wind = windTable(p.wind, count);
  // per point (strand s, point k) stiffness per substep from the arc length along the rest strand (BENDING_PROFILE)
  const stiffAt = new Float64Array(count * np);
  for (let st = 0; st < count; st++) {
    let arc = 0;
    for (let k = 1; k < np; k++) {
      arc += segment[st * (np - 1) + k - 1];
      const perFrame = bendingAt(spec.stiffness, arc, p.tipFreedom);
      stiffAt[st * np + k] = perFrame >= 1 ? 1 : 1 - Math.pow(1 - perFrame, expo);
    }
  }
  const noBody: Capsule[] = [];
  const localBounds = [seq.headSurface, ...solids].map((c) => boundOf(c, p.margin));
  // virtual frame −1: the motion from frame 0 to 1 taken backwards (a still start gives frame 0 itself)
  const before = frames > 1 ? frameBefore(seq.head[0], seq.head[1]) : seq.head[0];
  const back = (a: V3, b: V3): V3 => [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]];
  const bodyBefore: readonly Capsule[] = seq.body && frames > 1 ? seq.body[0].map((c, i) => ({ ...c, a: back(c.a, seq.body![1][i].a), b: back(c.b, seq.body![1][i].b) })) : (seq.body?.[0] ?? noBody);
  const inputs = (f: number): HairFrameInputs => ({
    head: seq.head[f],
    prevHead: f > 0 ? seq.head[f - 1] : before,
    body: seq.body?.[f] ?? noBody,
    prevBody: f > 0 ? (seq.body?.[f - 1] ?? noBody) : bodyBefore,
    equipment: eq.frames[f],
  });
  const startLocal = (): Float64Array => {
    const e0 = eq.frames[0];
    return e0.activeKey ? contained.get(e0.activeKey)! : restLocal;
  };
  // a state at `from` moving rigidly with the head from `from` towards `to`: the previous substep is the rigid motion
  // of one substep taken backwards (Q = 2P − T(P))
  const moving = (local: Float64Array, from: RigidFrame, to: RigidFrame): HairState => {
    const P = localToWorld(local, from);
    const ahead = localToWorld(local, interpolateFrame(from, to, 1 / S));
    const Q = new Float64Array(P.length);
    for (let i = 0; i < P.length; i++) Q[i] = 2 * P[i] - ahead[i];
    return { P, Q };
  };
  // the state before frame 0: at the virtual frame −1, moving with the head towards frame 0 (no start-from-rest jolt)
  const initial = (): HairState => moving(startLocal(), before, seq.head[0]);

  const step = (state: Readonly<HairState>, frame: number, inp: HairFrameInputs): HairState => {
    let P: Float64Array, Q: Float64Array;
    if (inp.equipment.releaseKey) {
      // restart from the released item's contained rest, carried by the previous head frame, moving with the head
      ({ P, Q } = moving(contained.get(inp.equipment.releaseKey)!, inp.prevHead, inp.head));
    } else {
      P = Float64Array.from(state.P);
      Q = Float64Array.from(state.Q);
    }
    const container = inp.equipment.activeKey ? containers.get(inp.equipment.activeKey)! : null;
    // points nearer the centre than this are inside the container whatever their direction
    const containerInner = container ? { c: container.center, r2: (Math.min(...container.radii) - p.margin) ** 2 } : null;
    const local: V3 = [0, 0, 0];
    let Fa = inp.prevHead;
    for (let sub = 1; sub <= S; sub++) {
      const alpha = sub / S;
      const Fb = interpolateFrame(inp.prevHead, inp.head, alpha);
      const t = (frame - 1 + alpha) / seq.fps;
      // gravity relative to the rest: g (down − R lRest)
      const gx = -g * (Fb.x[0] * lRest[0] + Fb.y[0] * lRest[1] + Fb.z[0] * lRest[2]),
        gy = -g * (Fb.x[1] * lRest[0] + Fb.y[1] * lRest[1] + Fb.z[1] * lRest[2]),
        gz = -g - g * (Fb.x[2] * lRest[0] + Fb.y[2] * lRest[1] + Fb.z[2] * lRest[2]);
      const caps: Capsule[] = inp.body.map((c, i) => {
        const c0 = inp.prevBody[i] ?? c;
        const lerp = (a: V3, b: V3): V3 => [a[0] + alpha * (b[0] - a[0]), a[1] + alpha * (b[1] - a[1]), a[2] + alpha * (b[2] - a[2])];
        return { kind: 'capsule', id: c.id, a: lerp(c0.a, c.a), b: lerp(c0.b, c.b), radius: c.radius };
      });
      const capBounds = caps.map((c) => boundOf(c, p.margin));
      const w = container ? Math.min(1, (inp.equipment.sinceOn + alpha) / p.containFrames) : 0;
      for (let s = 0; s < count; s++) {
        const base = s * np;
        // 1. root pinned
        {
          const o = 3 * base;
          const a = restLocal[o],
            b = restLocal[o + 1],
            c = restLocal[o + 2];
          P[o] = Fb.origin[0] + Fb.x[0] * a + Fb.y[0] * b + Fb.z[0] * c;
          P[o + 1] = Fb.origin[1] + Fb.x[1] * a + Fb.y[1] * b + Fb.z[1] * c;
          P[o + 2] = Fb.origin[2] + Fb.x[2] * a + Fb.y[2] * b + Fb.z[2] * c;
          Q[o] = P[o];
          Q[o + 1] = P[o + 1];
          Q[o + 2] = P[o + 2];
        }
        let windK = 0;
        if (wind) {
          const n =
            (Math.sin(2 * Math.PI * wind.f[0] * t + wind.phi[0] + wind.psi[s]) +
              Math.sin(2 * Math.PI * wind.f[1] * t + wind.phi[1] + 1.7 * wind.psi[s]) +
              Math.sin(2 * Math.PI * wind.f[2] * t + wind.phi[2])) /
            3;
          windK = p.wind!.acceleration * (1 + p.wind!.gust * n);
        }
        // 2. Verlet with damping of the velocity relative to the head's rigid motion over this substep
        for (let k = 1; k < np; k++) {
          const o = 3 * (base + k);
          const x = P[o],
            y = P[o + 1],
            z = P[o + 2];
          // rigid displacement of the point: Fb(Fa⁻¹(x)) − x
          const lx = x - Fa.origin[0],
            ly = y - Fa.origin[1],
            lz = z - Fa.origin[2];
          const ax = lx * Fa.x[0] + ly * Fa.x[1] + lz * Fa.x[2],
            ay = lx * Fa.y[0] + ly * Fa.y[1] + lz * Fa.y[2],
            az = lx * Fa.z[0] + ly * Fa.z[1] + lz * Fa.z[2];
          const rx = Fb.origin[0] + Fb.x[0] * ax + Fb.y[0] * ay + Fb.z[0] * az - x,
            ry = Fb.origin[1] + Fb.x[1] * ax + Fb.y[1] * ay + Fb.z[1] * az - y,
            rz = Fb.origin[2] + Fb.x[2] * ax + Fb.y[2] * ay + Fb.z[2] * az - z;
          const vx = rx + (x - Q[o] - rx) * (1 - dSub),
            vy = ry + (y - Q[o + 1] - ry) * (1 - dSub),
            vz = rz + (z - Q[o + 2] - rz) * (1 - dSub);
          const u = k / (np - 1);
          Q[o] = x;
          Q[o + 1] = y;
          Q[o + 2] = z;
          P[o] = x + vx + (gx + (wind ? wind.dir[0] * windK * u : 0)) * dt * dt;
          P[o + 1] = y + vy + (gy + (wind ? wind.dir[1] * windK * u : 0)) * dt * dt;
          P[o + 2] = z + vz + (gz + (wind ? wind.dir[2] * windK * u : 0)) * dt * dt;
        }
        // 3. bending towards the rest shape carried by the head frame
        for (let k = 1; k < np; k++) {
          const c = stiffAt[base + k];
          if (c <= 0) continue;
          const o = 3 * (base + k);
          const ax = restLocal[o],
            ay = restLocal[o + 1],
            az = restLocal[o + 2];
          const tx = Fb.origin[0] + Fb.x[0] * ax + Fb.y[0] * ay + Fb.z[0] * az,
            ty = Fb.origin[1] + Fb.x[1] * ax + Fb.y[1] * ay + Fb.z[1] * az,
            tz = Fb.origin[2] + Fb.x[2] * ax + Fb.y[2] * ay + Fb.z[2] * az;
          P[o] += c * (tx - P[o]);
          P[o + 1] += c * (ty - P[o + 1]);
          P[o + 2] += c * (tz - P[o + 2]);
        }
        // 4.–5. lengths, then collisions: container (local, ramped) first, head-frame solids (local), body capsules
        // (world) last; `iterations` passes, collisions last
        for (let it = 0; it < p.iterations; it++) {
          followTheLeader(P, base, np, segment, s * (np - 1));
          for (let k = 1; k < np; k++) {
            const i = base + k,
              o = 3 * i;
            const lx = P[o] - Fb.origin[0],
              ly = P[o + 1] - Fb.origin[1],
              lz = P[o + 2] - Fb.origin[2];
            local[0] = lx * Fb.x[0] + ly * Fb.x[1] + lz * Fb.x[2];
            local[1] = lx * Fb.y[0] + ly * Fb.y[1] + lz * Fb.y[2];
            local[2] = lx * Fb.z[0] + ly * Fb.z[1] + lz * Fb.z[2];
            let moved = false;
            // container first, head-frame solids after it: where the container does not enclose the body (cheeks and
            // jaw stand out of a hood ellipsoid) the solids must win, or hair is pulled into the face
            if (container && w > 0 && !insideBound(containerInner!, local[0], local[1], local[2])) {
              const bx = local[0],
                by = local[1],
                bz = local[2];
              if (projectInPlace(local, 0, container, p.margin)) {
                moved = true;
                local[0] = bx + w * (local[0] - bx);
                local[1] = by + w * (local[1] - by);
                local[2] = bz + w * (local[2] - bz);
              }
            }
            for (const b of localBounds) if (near(b, local[0], local[1], local[2])) moved = projectInPlace(local, 0, b.collider, p.margin) || moved;
            if (moved) {
              P[o] = Fb.origin[0] + Fb.x[0] * local[0] + Fb.y[0] * local[1] + Fb.z[0] * local[2];
              P[o + 1] = Fb.origin[1] + Fb.x[1] * local[0] + Fb.y[1] * local[1] + Fb.z[1] * local[2];
              P[o + 2] = Fb.origin[2] + Fb.x[2] * local[0] + Fb.y[2] * local[1] + Fb.z[2] * local[2];
            }
            for (const b of capBounds) if (near(b, P[o], P[o + 1], P[o + 2])) projectInPlace(P, i, b.collider, p.margin);
          }
        }
      }
      Fa = Fb;
    }
    return { P, Q };
  };

  const specNumbers: Record<string, number> = { stiffness: spec.stiffness, damping: spec.damping, gravity: spec.gravity, points: np, guides: count };
  const params = { dynamics: p, groom: groom.key, spec: specNumbers, fps: seq.fps };
  const extra = {
    // every field radialRadius reads (1.1.0 left out elMax, and the grid of radial solids)
    headSurface: radialSurfaceKey(seq.headSurface),
    solids: solids.map((c) => (c.kind === 'radial' ? radialSurfaceKey(c) : (c as unknown as Record<string, unknown>))),
    containers: [...containers.entries()].map(([id, c]) => ({ id, center: c.center, radii: c.radii, openBelowZ: c.openBelowZ, opening: c.opening ?? null })),
  };
  const inputsHash = inputsDigest(
    frames,
    (f) => {
      const i = inputs(f);
      return { head: i.head, body: i.body.map((c) => [c.a, c.b, c.radius]), eq: { ...i.equipment, sinceOn: Number.isFinite(i.equipment.sinceOn) ? i.equipment.sinceOn : -1 } };
    },
    extra,
  );
  return {
    sequenceId: seq.sequenceId,
    kind: HAIR_DYNAMICS_KIND,
    version: HAIR_DYNAMICS_VERSION,
    params,
    inputsHash,
    frames,
    initial,
    inputs,
    step,
    clone: (s) => ({ P: Float64Array.from(s.P), Q: Float64Array.from(s.Q) }),
    bytes: (s) => s.P.byteLength + s.Q.byteLength,
    restLocal,
    containedRest: contained,
    containers,
    equipment: eq.frames,
    sequence: seq,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Runner

export interface HairFrameResult {
  frame: number;
  /** guide points in the world (count × points × 3) */
  positions: Float64Array;
  /** the same points in the frame's hair head frame */
  local: Float64Array;
  equipment: EquipmentFrame;
  label: typeof APPROXIMATION_LABEL;
}

/** Guide dynamics of one sequence on a checkpointed timeline. */
export class HairDynamics {
  readonly definition: HairDefinition;
  readonly simulation: CheckpointedSimulation<HairState, HairFrameInputs>;
  readonly label = APPROXIMATION_LABEL;

  constructor(seq: HairSequence | HairDefinition, opts: TimelineOptions<HairState> = {}) {
    this.definition = 'step' in seq ? seq : hairSequenceDefinition(seq);
    this.simulation = new CheckpointedSimulation(this.definition, opts);
  }

  get frames(): number {
    return this.definition.frames;
  }

  frame(f: number): HairFrameResult {
    const st = this.simulation.evaluate(f);
    const head = this.definition.sequence.head[f];
    return { frame: f, positions: st.P, local: worldToLocal(st.P, head), equipment: this.definition.equipment[f], label: APPROXIMATION_LABEL };
  }

  reset(): void {
    this.simulation.reset();
  }

  stats(): ReturnType<CheckpointedSimulation<HairState, HairFrameInputs>['stats']> {
    return this.simulation.stats();
  }

  /** Every collider of frame f in that frame's hair head frame (head surface, head solids, body capsules, container). */
  collidersAt(f: number, withContainer = true): HairCollider[] {
    const d = this.definition;
    const head = d.sequence.head[f];
    const out: HairCollider[] = [d.sequence.headSurface, ...(d.sequence.headSolids ?? []), ...(d.sequence.body?.[f] ?? []).map((c) => capsuleToLocal(c, head))];
    const a = d.equipment[f].activeKey;
    if (withContainer && a) out.push(d.containers.get(a)!);
    return out;
  }

  /** Whether every constrained point of frame f is inside the active container (tolerance in m); true without one. */
  contained(f: number, tolerance = 1e-9): boolean {
    const a = this.definition.equipment[f].activeKey;
    if (!a) return true;
    const c = this.definition.containers.get(a)!;
    const L = this.frame(f).local;
    for (let i = 0; i < L.length; i += 3) if (!containerHolds(c, [L[i], L[i + 1], L[i + 2]], tolerance)) return false;
    return true;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Measures

export interface StrandDeviation {
  /** largest and mean distance of non-root points from the reference (m) */
  max: number;
  mean: number;
  /** largest distance of a tip (m) */
  tipMax: number;
}

/** Distance of guide points (head frame) from a reference (head frame), roots skipped. */
export function strandDeviation(local: ArrayLike<number>, reference: ArrayLike<number>, points: number): StrandDeviation {
  let max = 0,
    sum = 0,
    n = 0,
    tip = 0;
  const count = local.length / 3 / points;
  for (let s = 0; s < count; s++)
    for (let k = 1; k < points; k++) {
      const o = 3 * (s * points + k);
      const d = Math.hypot(local[o] - reference[o], local[o + 1] - reference[o + 1], local[o + 2] - reference[o + 2]);
      max = Math.max(max, d);
      sum += d;
      n++;
      if (k === points - 1) tip = Math.max(tip, d);
    }
  return { max, mean: n ? sum / n : 0, tipMax: tip };
}

/** Largest relative segment-length error of guide points against the rest lengths. */
export function lengthError(P: ArrayLike<number>, segment: ArrayLike<number>, points: number): number {
  let worst = 0;
  const count = P.length / 3 / points;
  for (let s = 0; s < count; s++)
    for (let k = 1; k < points; k++) {
      const o = 3 * (s * points + k);
      const d = Math.hypot(P[o] - P[o - 3], P[o + 1] - P[o - 2], P[o + 2] - P[o - 1]);
      const L = segment[s * (points - 1) + k - 1];
      if (L > 0) worst = Math.max(worst, Math.abs(d - L) / L);
    }
  return worst;
}

/** First frame from which the deviation stays below `limit` to the end of the run (null when it never does). */
export function settleFrame(deviations: readonly number[], limit: number, from = 0): number | null {
  let last: number | null = null;
  for (let f = deviations.length - 1; f >= from; f--) {
    if (deviations[f] < limit) last = f;
    else break;
  }
  return last;
}

/** Digest of the guide positions of a frame (for equality checks across runs). */
export const positionsDigest = (P: Float64Array): string => digest(P);
