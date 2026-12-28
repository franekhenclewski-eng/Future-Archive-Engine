/**
 * Equipment attachment (Stage III Part II, global stage 4): what a rigid part worn on the body does where it meets
 * cloth and skin, and how well a jointed part stays on its frame when the frame moves.
 *
 * Two halves, both driven by the attachment contract (contracts.ts `EquipmentAttachment`):
 *
 * - **seating** (static, per pose): the part is a collider of the garment fit (cloth under the part is held down,
 *   cloth stated as `coveredBy` passes over it), and afterwards the part is lifted along its seat normal by what the
 *   cloth could not give, up to `allowedMotion.maxLiftM`. A part that already rests inside the internal Stage 2
 *   (global stage 3) tolerance is not moved, so that it does not creep from pose to pose;
 * - **dynamics** (jointed parts owned by physics): the part hangs on its frame by the contract's joint in a Part I
 *   world (../contracts.ts, solved by Rapier) while the frame follows a path; drift of the anchor, jitter at rest and the
 *   force the joint must carry (against the contract's break force) are measured.
 *
 * Hand-held parts are collision only here: the grasp of the character and interaction engines holds them.
 */
import { EquipmentAttachmentSchema, HAND_HELD_REGIONS, type AttachmentRegion, type EquipmentAttachment, type EquipmentAttachmentInput } from './contracts.js';
import type { DressedPoses } from './dressed.js';
import type { FitCollider } from './fit.js';
import { MeshBvh, type TriMesh } from './mesh.js';
import { simulate } from '../simulate.js';
import type { PhysicsWorldInput } from '../contracts.js';

export const EQUIPMENT_VERSION = '1.1.0';

/** how deep a vertex is looked for inside a surface, m (the internal Stage 2 measurement's reach) */
const REACH = 0.04;

export interface EquipmentPart {
  attachment: EquipmentAttachment;
  tris: Uint32Array;
  /** vertex positions in the bind pose */
  bind: Float64Array;
  /** unit normal of the seat in the bind pose: the way a lift moves the part */
  seatNormal: [number, number, number];
}

/* ---------------------------------------------------------------- rigid transform of a part between two poses */

type V3 = [number, number, number];
const sub = (P: ArrayLike<number>, a: number, b: number): V3 => [P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** three vertices of a part that span a frame: the first, the one furthest from it, the one furthest from their line */
function frameVertices(P: ArrayLike<number>): [number, number, number] {
  const n = P.length / 3;
  let b = 0,
    best = -1;
  for (let i = 1; i < n; i++) {
    const d = sub(P, i, 0);
    const l = dot(d, d);
    if (l > best) {
      best = l;
      b = i;
    }
  }
  const e = unit(sub(P, b, 0));
  let c = 0;
  best = -1;
  for (let i = 1; i < n; i++) {
    const d = sub(P, i, 0);
    const k = cross(d, e);
    const l = dot(k, k);
    if (l > best) {
      best = l;
      c = i;
    }
  }
  if (best < 1e-12) throw new Error('equipment: a part needs three vertices that are not on one line');
  return [0, b, c];
}

function frameOf(P: ArrayLike<number>, v: [number, number, number]): [V3, V3, V3] {
  const x = unit(sub(P, v[1], v[0]));
  const z = unit(cross(x, sub(P, v[2], v[0])));
  return [x, cross(z, x), z];
}

/** Rotate a bind-pose direction of a rigid part into a pose of it. */
export function rotateWithPart(bind: ArrayLike<number>, posed: ArrayLike<number>, dir: V3): V3 {
  const v = frameVertices(bind);
  const fb = frameOf(bind, v),
    fp = frameOf(posed, v);
  const l: V3 = [dot(dir, fb[0]), dot(dir, fb[1]), dot(dir, fb[2])];
  return unit([l[0] * fp[0][0] + l[1] * fp[1][0] + l[2] * fp[2][0], l[0] * fp[0][1] + l[1] * fp[1][1] + l[2] * fp[2][1], l[0] * fp[0][2] + l[1] * fp[1][2] + l[2] * fp[2][2]]);
}

/* ---------------------------------------------------------------- seating */

/** The collider a part is for the garment fit, or null when it does not press on cloth (`none`, `part-yields`). */
export function fitCollider(part: EquipmentPart, posed: Float64Array, garmentIds: string[]): FitCollider | null {
  const a = part.attachment;
  if (a.collisionBehavior === 'none' || a.collisionBehavior === 'part-yields') return null;
  return { id: a.equipmentId, tris: part.tris, positions: posed, under: garmentIds.filter((g) => !a.coveredBy.includes(g)), clearanceM: a.minClearanceM };
}

export interface SurfaceLayer {
  /** 'body' or a garment id */
  id: string;
  mesh: TriMesh;
}

export interface PartContact {
  /** vertices of the part inside the surface by more than the tolerance (through it from above for a covering garment) */
  vertices: number;
  maxDepthM: number;
}

export interface SeatResult {
  equipmentId: string;
  region: AttachmentRegion;
  /** how far the part was lifted along its seat normal, m */
  liftM: number;
  /** the lift the cloth under the part asked for in the fit, m (0 when it fitted) */
  clothLiftM: number;
  positions: Float64Array;
  /** per surface: the internal Stage 2 measurement before and after seating */
  before: Record<string, PartContact>;
  after: Record<string, PartContact>;
  maxPenetrationBeforeM: number;
  /** the deepest vertex of the part, or how deep cloth that cannot go lower stands in it, when that is over the tolerance and deeper */
  maxPenetrationAfterM: number;
  /** the lift needed is more than the attachment allows: the part would have to come off its seat */
  exceedsLift: boolean;
  /** penetration after seating is within the attachment's tolerance and the lift within its limit */
  pass: boolean;
}

/**
 * The internal Stage 2 equipment measurement on one surface: vertices of the part inside it by more than `tol`, less
 * than 4 cm deep and over the surface (lateral offset at most `lateral`). For a garment that covers the part the test
 * is the other way round: vertices of the part outside the cloth by more than `tol`.
 */
export function partContact(positions: ArrayLike<number>, bvh: MeshBvh, tol: number, lateral: number, covering = false): PartContact {
  let k = 0,
    mx = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const q = bvh.nearest(positions[i], positions[i + 1], positions[i + 2], REACH);
    if (!q || q.lateral > lateral) continue;
    const depth = covering ? q.signed : -q.signed;
    if (depth > tol && depth < REACH) {
      k++;
      if (depth > mx) mx = depth;
    }
  }
  return { vertices: k, maxDepthM: mx };
}

export interface SeatOptions {
  /** lateral tolerance of the measurement, m (the export's `coverLateral`) */
  lateralM: number;
  /** the lift the fit reported for the cloth under this part, m */
  clothLiftM?: number;
}

/**
 * Seat a part on the fitted surfaces of a pose. `part-yields` and `both` lift it along its seat normal until its
 * deepest vertex is inside the tolerance less the clearance, or the lift reaches the attachment's limit;
 * `cloth-yields` and `none` leave it where the frame puts it. Reports the internal Stage 2 measurement before and
 * after. That measurement looks at the vertices of the part, so a flat side between them can press into cloth that
 * lies on the skin already without being counted; the fit measured how much (`clothLiftM`), and it counts here too.
 */
export function seatPart(part: EquipmentPart, posed: Float64Array, layers: SurfaceLayer[], o: SeatOptions): SeatResult {
  const a = part.attachment;
  const tol = a.validation.penetrationToleranceM;
  const bvhs = layers.map((l) => ({ id: l.id, bvh: new MeshBvh(l.mesh), covering: a.coveredBy.includes(l.id) }));
  const measure = (P: ArrayLike<number>) => {
    const row: Record<string, PartContact> = {};
    let worst = 0;
    for (const l of bvhs) {
      const c = partContact(P, l.bvh, tol, o.lateralM, l.covering);
      if (c.vertices) row[l.id] = c;
      if (c.maxDepthM > worst) worst = c.maxDepthM;
    }
    return { row, worst };
  };
  /** deepest vertex under any surface the part sits on, whatever the tolerance */
  const deepest = (P: ArrayLike<number>) => {
    let worst = 0;
    for (const l of bvhs) {
      if (l.covering) continue;
      const c = partContact(P, l.bvh, 0, o.lateralM);
      if (c.maxDepthM > worst) worst = c.maxDepthM;
    }
    return worst;
  };
  const before = measure(posed);
  const n = rotateWithPart(part.bind, posed, part.seatNormal);
  const moves = a.collisionBehavior === 'part-yields' || a.collisionBehavior === 'both';
  const P = Float64Array.from(posed);
  const maxLift = a.allowedMotion.maxLiftM;
  const target = Math.max(tol - a.minClearanceM, 0);
  /** how deep cloth that cannot go lower stands in the part where its frame puts it */
  const pressed = Math.max((o.clothLiftM ?? 0) - a.minClearanceM, 0);
  let lift = 0,
    exceeds = false;
  if (moves && !HAND_HELD_REGIONS.includes(a.region)) {
    for (let guard = 0; guard < 64; guard++) {
      const d = Math.max(deepest(P), pressed - lift);
      if (d <= target) break;
      let step = Math.max(d - target, 1e-4);
      if (lift + step > maxLift) {
        step = maxLift - lift;
        exceeds = true;
      }
      if (step <= 0) break;
      lift += step;
      for (let i = 0; i < P.length; i += 3) {
        P[i] = posed[i] + n[0] * lift;
        P[i + 1] = posed[i + 1] + n[1] * lift;
        P[i + 2] = posed[i + 2] + n[2] * lift;
      }
      if (exceeds) break;
    }
  }
  const after = measure(P);
  if (pressed - lift > Math.max(tol, after.worst)) after.worst = pressed - lift;
  return {
    equipmentId: a.equipmentId,
    region: a.region,
    liftM: lift,
    clothLiftM: o.clothLiftM ?? 0,
    positions: P,
    before: before.row,
    after: after.row,
    maxPenetrationBeforeM: before.worst,
    maxPenetrationAfterM: after.worst,
    exceedsLift: exceeds && after.worst > tol,
    pass: after.worst <= tol && lift <= maxLift + 1e-12,
  };
}

/* ---------------------------------------------------------------- parts of a dressed export */

const SOCKET_REGION: Record<string, AttachmentRegion> = {
  'wrist-left': 'wrist.L',
  'wrist-right': 'wrist.R',
  'forearm-left': 'forearm.L',
  'forearm-right': 'forearm.R',
  'belt-left': 'hip.L',
  'belt-right': 'hip.R',
  'belt-front': 'belt',
  'chest-badge': 'chest',
  'back-pack': 'back',
  'shoulder-left': 'shoulder.L',
  'shoulder-right': 'shoulder.R',
};

/**
 * The parts of a dressed export as attachments: each is posed with its socket's bone (transform-driven, as internal Stage 2
 * placed it), presses the cloth it overlaps down and is lifted by what remains (`both`). `overrides` replaces any field
 * per part.
 */
export function dressedParts(d: DressedPoses, overrides: Record<string, Partial<EquipmentAttachmentInput>> = {}): EquipmentPart[] {
  const out: EquipmentPart[] = [];
  for (const [id, e] of Object.entries(d.equipment)) {
    const socket = (e.socket ? d.sockets[e.socket] : undefined) as { normal?: number[]; bone?: string } | undefined;
    const region = (e.socket && SOCKET_REGION[e.socket]) || 'chest';
    const attachment = EquipmentAttachmentSchema.parse({
      characterId: d.appearance,
      equipmentId: id,
      region,
      attachmentType: 'transform-driven',
      collisionBehavior: 'both',
      validation: { penetrationToleranceM: d.pokeTolerance },
      ...(overrides[id] ?? {}),
    } satisfies EquipmentAttachmentInput);
    const n = socket?.normal && socket.normal.length === 3 ? (socket.normal as V3) : ([0, 0, 1] as V3);
    out.push({ attachment, tris: Uint32Array.from(e.tris.flat()), bind: Float64Array.from(e.positions.bind), seatNormal: unit(n) });
  }
  return out;
}

/* ---------------------------------------------------------------- dynamics of a jointed part */

export interface FrameMotion {
  /** keyframes of the frame the part hangs on: time s, position m, rotation quaternion (x, y, z, w) */
  path: Array<{ t: number; position: V3; rotation?: [number, number, number, number] }>;
  /** time after the last key the part is left to come to rest, s */
  settleS?: number;
}

export interface AttachmentDynamics {
  equipmentId: string;
  joint: 'fixed' | 'spherical' | 'revolute';
  /** largest and final distance between the part's anchor and the frame's, m */
  maxDriftM: number;
  finalDriftM: number;
  /**
   * RMS speed of the part relative to the frame over the last half of the settle time, m/s (0: at rest). For a free
   * joint this is what is left of the swing, which the attachment's `damping` takes out; for a fixed mount it is jitter.
   */
  jitterMS: number;
  /** largest force the joint had to carry, N (mass × acceleration of the part's centre, gravity included) */
  peakForceN: number;
  /** the contract lets the part come off and the peak force is above its break force */
  detaches: boolean;
  detachTimeS?: number;
  /** distance between the part and its frame at the end of a run in which the mount is removed at `detachTimeS`, m */
  separationAfterDetachM?: number;
  /** drift within the contract's `validation.maxDriftM` and no detachment the contract does not allow */
  pass: boolean;
  fingerprint: string;
  stateHash: string;
  wallMs: number;
}

/** The Part I world of one part on a moving frame. The part is a 6 × 4 × 2 cm box below the anchor. */
export function attachmentWorld(att: EquipmentAttachment, motion: FrameMotion): PhysicsWorldInput {
  if (!['fixed', 'spherical', 'revolute', 'configurable'].includes(att.attachmentType))
    throw new Error(`equipment: ${att.equipmentId} is ${att.attachmentType}: it is not simulated and has no dynamics to measure`);
  const p0 = motion.path[0].position;
  const end = motion.path[motion.path.length - 1].t;
  const settle = motion.settleS ?? 1;
  const type = att.attachmentType === 'configurable' ? (att.allowedMotion.axis ? 'revolute' : 'spherical') : (att.attachmentType as 'fixed' | 'spherical' | 'revolute');
  const off = type === 'fixed' ? 0 : 0.03;
  const path = [...motion.path.map((k) => ({ t: k.t, position: k.position, rotation: k.rotation ?? ([0, 0, 0, 1] as [number, number, number, number]) }))];
  path.push({ ...path[path.length - 1], t: end + settle });
  return {
    id: `attachment-${att.equipmentId}`,
    time: { durationS: end + settle, sampleHz: 240 },
    record: { contacts: false },
    solver: { iterations: 16 },
    bodies: [
      { id: 'frame', motion: 'kinematic', position: p0, path, colliders: [{ shape: { type: 'sphere', radius: 0.01 }, material: 'steel', layer: 'character', collidesWith: [] }] },
      {
        id: 'part',
        motion: 'dynamic',
        position: [p0[0], p0[1] - off, p0[2]],
        massKg: att.massKg,
        linearDamping: 0.05,
        angularDamping: att.damping > 0 ? att.damping : 0.5,
        colliders: [{ shape: { type: 'box', halfExtents: [0.03, 0.02, 0.01] }, material: 'polycarbonate', layer: 'equipment', collidesWith: [] }],
      },
    ],
    joints: [
      {
        id: 'mount',
        type,
        bodyA: 'frame',
        bodyB: 'part',
        anchor: p0,
        ...(type === 'revolute' ? { axis: att.allowedMotion.axis ?? ([0, 0, 1] as V3), ...(att.allowedMotion.angleLimits ? { limits: att.allowedMotion.angleLimits } : {}) } : {}),
      },
    ],
  };
}

const rot = (q: [number, number, number, number], v: V3): V3 => {
  const [x, y, z, w] = q;
  const t: V3 = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [v[0] + w * t[0] + (y * t[2] - z * t[1]), v[1] + w * t[1] + (z * t[0] - x * t[2]), v[2] + w * t[2] + (x * t[1] - y * t[0])];
};

/** Run a jointed part on a moving frame and measure drift, jitter and the joint's load. */
export async function attachmentDynamics(input: EquipmentAttachmentInput, motion: FrameMotion): Promise<AttachmentDynamics> {
  const att = EquipmentAttachmentSchema.parse(input);
  const world = attachmentWorld(att, motion);
  const run = await simulate(world);
  const joint = world.joints![0].type as AttachmentDynamics['joint'];
  const local: V3 = joint === 'fixed' ? [0, 0, 0] : [0, 0.03, 0];
  const end = motion.path[motion.path.length - 1].t;
  const settle = motion.settleS ?? 1;
  let maxDrift = 0,
    finalDrift = 0,
    peak = 0,
    detachT: number | undefined;
  let jit = 0,
    jn = 0;
  const S = run.samples;
  for (let i = 0; i < S.length; i++) {
    const f = S[i].bodies.frame,
      p = S[i].bodies.part;
    const a = rot(p.q, local);
    const drift = Math.hypot(p.p[0] + a[0] - f.p[0], p.p[1] + a[1] - f.p[1], p.p[2] + a[2] - f.p[2]);
    if (drift > maxDrift) maxDrift = drift;
    finalDrift = drift;
    if (i > 0) {
      const dt = S[i].t - S[i - 1].t;
      const q = S[i - 1].bodies.part;
      // force on the part's centre: m (a − g)
      const F = att.massKg * Math.hypot((p.v[0] - q.v[0]) / dt, (p.v[1] - q.v[1]) / dt + 9.80665, (p.v[2] - q.v[2]) / dt);
      if (F > peak) peak = F;
      if (att.detachment.allowed && att.detachment.breakForceN !== undefined && F > att.detachment.breakForceN && detachT === undefined) detachT = S[i].t;
    }
    if (S[i].t > end + settle / 2) {
      jit += (p.v[0] - f.v[0]) ** 2 + (p.v[1] - f.v[1]) ** 2 + (p.v[2] - f.v[2]) ** 2;
      jn++;
    }
  }
  const detaches = detachT !== undefined;
  // a part that comes off: the same world with the mount removed at that moment, to see where the part goes
  // (fixed and spherical mounts; a hinge cannot have a time window in Part I's joint contract)
  let separation: number | undefined;
  if (detaches && joint !== 'revolute') {
    const free = await simulate({ ...world, joints: [{ ...world.joints![0], window: { fromS: 0, untilS: detachT!, attach: 'initial' as const } }] });
    const last = free.samples[free.samples.length - 1].bodies;
    separation = Math.hypot(last.part.p[0] - last.frame.p[0], last.part.p[1] - last.frame.p[1], last.part.p[2] - last.frame.p[2]);
  }
  return {
    equipmentId: att.equipmentId,
    joint,
    maxDriftM: maxDrift,
    finalDriftM: finalDrift,
    jitterMS: jn ? Math.sqrt(jit / jn) : 0,
    peakForceN: peak,
    detaches,
    ...(detaches ? { detachTimeS: detachT, separationAfterDetachM: separation } : {}),
    pass: maxDrift <= att.validation.maxDriftM && !detaches,
    fingerprint: run.fingerprint,
    stateHash: run.stateHash,
    wallMs: run.perf.wallMs,
  };
}
