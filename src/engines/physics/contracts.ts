/**
 * The physics contract: what a simulation is asked to do (PhysicsWorldSpec) and what it returns
 * (SimulationResult). Engine- and renderer-independent: no solver type appears here, and adapters translate.
 *
 * SI units, +Y up (units.ts). Version `PHYSICS_CONTRACT`; a breaking change bumps the major version and the engine
 * manifest's `contract`.
 */
import { z } from 'zod';
import { CLOTH_MATERIALS, RIGID_MATERIALS, SOFT_MATERIALS } from './materials.js';

export const PHYSICS_CONTRACT = '1.0.0';

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const quat = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const id = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/i, 'ids are letters, digits, ".", "_" and "-"');

/**
 * Collision layers. A collider belongs to one layer and collides with the layers in `collidesWith` (all by
 * default). Both sides must accept a pair for it to collide. Fixed list: solvers carry at most 16 groups.
 */
export const LAYERS = ['default', 'environment', 'prop', 'character', 'equipment', 'cloth', 'debris', 'sensor'] as const;
export type Layer = (typeof LAYERS)[number];

export const ShapeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('sphere'), radius: z.number().positive() }),
  z.object({ type: z.literal('box'), halfExtents: vec3 }),
  /** capsule along local +Y: `halfHeight` is the half length of the cylindrical part */
  z.object({ type: z.literal('capsule'), halfHeight: z.number().nonnegative(), radius: z.number().positive() }),
  z.object({ type: z.literal('cylinder'), halfHeight: z.number().positive(), radius: z.number().positive() }),
  z.object({ type: z.literal('convex'), points: z.array(vec3).min(4) }),
  /** static geometry only: triangle meshes have no volume and no mass; every index names one of `vertices` */
  z
    .object({
      type: z.literal('trimesh'),
      vertices: z.array(vec3).min(3),
      indices: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative(), z.number().int().nonnegative()])).min(1),
    })
    .superRefine((m, ctx) => {
      m.indices.forEach((t, i) => {
        if (t.some((k) => k >= m.vertices.length)) ctx.addIssue({ code: 'custom', path: ['indices', i], message: `triangle ${i} indexes vertex ${Math.max(...t)} of ${m.vertices.length}` });
      });
    }),
]);
export type Shape = z.infer<typeof ShapeSchema>;

export const ColliderSchema = z.object({
  shape: ShapeSchema,
  /** pose of the collider in the body's frame */
  offset: z.object({ position: vec3.default([0, 0, 0]), rotation: quat.default([0, 0, 0, 1]) }).optional(),
  /** physical preset id (materials.ts RIGID_MATERIALS) */
  material: z.string(),
  /** overrides the preset density (mass comes from density × volume unless the body sets massKg) */
  densityKgM3: z.number().positive().optional(),
  layer: z.enum(LAYERS).default('default'),
  collidesWith: z.array(z.enum(LAYERS)).optional(),
  /** a sensor reports overlaps and produces no contact force */
  sensor: z.boolean().default(false),
});

const keyframe = z.object({ t: z.number().nonnegative(), position: vec3, rotation: quat.default([0, 0, 0, 1]) });

export const BodySchema = z.object({
  id,
  /** dynamic: simulated; fixed: never moves; kinematic: follows `path` (animation drives it, physics reacts to it) */
  motion: z.enum(['dynamic', 'fixed', 'kinematic']),
  position: vec3,
  rotation: quat.default([0, 0, 0, 1]),
  linearVelocity: vec3.optional(),
  angularVelocity: vec3.optional(),
  /** total mass in kg; the inertia keeps the colliders' shape (scaled) */
  massKg: z.number().positive().optional(),
  linearDamping: z.number().nonnegative().default(0),
  angularDamping: z.number().nonnegative().default(0),
  /** continuous collision detection for fast bodies */
  ccd: z.boolean().default(false),
  colliders: z.array(ColliderSchema).min(1),
  /** kinematic bodies: keyframes in seconds, linearly interpolated (slerp for rotation) */
  path: z.array(keyframe).optional(),
  /** a label grouping bodies of one object (a character's proxies, a prop's parts) */
  group: z.string().optional(),
});
export type BodySpec = z.infer<typeof BodySchema>;

export const MotorSchema = z.object({
  /** target angle (rad) or position (m) along the joint's free axis; for spherical joints, per angular axis */
  target: z.union([z.number(), vec3]),
  stiffness: z.number().nonnegative(),
  damping: z.number().nonnegative(),
  /**
   * acceleration: stiffness in 1/s², damping in 1/s, scaled by the solver by the two joined bodies' inertia (ignores
   * the load of the rest of a chain). force: stiffness in N·m/rad (N/m), damping in N·m·s/rad (N·s/m).
   */
  model: z.enum(['acceleration', 'force']).default('acceleration'),
});

export const JointSchema = z.object({
  id,
  type: z.enum(['fixed', 'spherical', 'revolute', 'prismatic']),
  bodyA: z.string(),
  bodyB: z.string(),
  /** joint centre in world space at the initial pose */
  anchor: vec3,
  /** hinge or slide axis in world space at the initial pose (revolute, prismatic) */
  axis: vec3.optional(),
  /** [min, max] rad (revolute) or m (prismatic) */
  limits: z.tuple([z.number(), z.number()]).optional(),
  motor: MotorSchema.optional(),
  /** contacts between the two jointed bodies (off by default: adjacent limb proxies overlap at the joint) */
  collideConnected: z.boolean().default(false),
  /**
   * maximal: the joint is a constraint between two free bodies (can stretch slightly under load);
   * reduced: the bodies form an articulation in joint coordinates (cannot stretch). A body takes part in at most
   * one reduced chain as the child.
   */
  coordinates: z.enum(['maximal', 'reduced']).default('maximal'),
  /**
   * A joint that exists for part of the run only (the ground anchor of a planted foot): created at `fromS`, removed
   * at `untilS`. With `attach: 'at-activation'` bodyB's anchor point is the one `anchor` names in the initial pose and
   * bodyA's is wherever that point is when the joint is created (moved to the height `snapY` first, when given): the
   * joint then holds bodyB where it is at that moment instead of pulling it back to where it started. Fixed and
   * spherical joints in maximal coordinates only, without a motor.
   */
  window: z
    .object({
      fromS: z.number().nonnegative().default(0),
      untilS: z.number().positive().optional(),
      attach: z.enum(['initial', 'at-activation']).default('at-activation'),
      snapY: z.number().optional(),
    })
    .optional(),
});
export type JointSpec = z.infer<typeof JointSchema>;

export const ClothSchema = z.object({
  id,
  /** rectangular sheet: particle (i, j) at origin + i·u/(nu−1) + j·v/(nv−1) */
  grid: z.object({ origin: vec3, u: vec3, v: vec3, nu: z.number().int().min(2), nv: z.number().int().min(2) }),
  material: z.string(),
  /** particle indices (i + j·nu) held still */
  pinned: z.array(z.number().int().nonnegative()).default([]),
  /** particles attached to a body: they follow it */
  attachments: z.array(z.object({ particle: z.number().int().nonnegative(), body: z.string() })).default([]),
  selfCollision: z.boolean().default(true),
  /** extra solver iterations for this sheet (stiffer stretch at a cost) */
  extraIterations: z.number().int().min(0).max(16).default(4),
});
export type ClothSpec = z.infer<typeof ClothSchema>;

export const SoftBodySchema = z.object({
  id,
  /** box of nx × ny × nz particles filled with tetrahedra */
  box: z.object({ center: vec3, halfExtents: vec3, resolution: z.tuple([z.number().int().min(2), z.number().int().min(2), z.number().int().min(2)]) }),
  material: z.string(),
  model: z.enum(['corotational', 'neo-hookean']).default('corotational'),
  /** pin every particle whose initial y is at least this (a hanging or clamped block) */
  pinAboveY: z.number().optional(),
});
export type SoftBodySpec = z.infer<typeof SoftBodySchema>;

export const TimeSchema = z.object({
  /** fixed simulation rate; 240 Hz is 10 steps per 24 fps frame */
  stepHz: z.number().min(30).max(2000).default(240),
  /** solver substeps per step (the solver's own) */
  substeps: z.number().int().min(1).max(16).default(1),
  durationS: z.number().positive().max(600),
  /** simulated before t = 0 and not sampled: lets a scene settle before the shot starts */
  warmupS: z.number().nonnegative().default(0),
  /** output samples per second (the film frame rate by default) */
  sampleHz: z.number().positive().max(2000).default(24),
});

export const SolverSettingsSchema = z.object({
  id: z.literal('rapier').default('rapier'),
  /** velocity iterations per substep */
  iterations: z.number().int().min(1).max(64).default(4),
  /**
   * contact stiffness as a natural frequency (Hz). The solver's own default (30 Hz) lets a 10-box stack sink 2 cm;
   * 120 Hz brings it to 2.2 mm (docs/physics/TECHNOLOGY_AUDIT.md). Keep at most half the step rate.
   */
  contactHz: z.number().positive().default(120),
});

export const PhysicsWorldSpecSchema = z
  .object({
    schema: z.literal(PHYSICS_CONTRACT).default(PHYSICS_CONTRACT),
    id,
    description: z.string().optional(),
    units: z.literal('SI').default('SI'),
    gravity: vec3.default([0, -9.80665, 0]),
    time: TimeSchema,
    solver: SolverSettingsSchema.default({ id: 'rapier', iterations: 4, contactHz: 120 }),
    bodies: z.array(BodySchema).default([]),
    joints: z.array(JointSchema).default([]),
    cloths: z.array(ClothSchema).default([]),
    softBodies: z.array(SoftBodySchema).default([]),
    record: z
      .object({
        /** per-pair contact summary and start/stop events */
        contacts: z.boolean().default(true),
        /** kinetic + potential energy of dynamic bodies at each sample */
        energy: z.boolean().default(true),
        /** final particle positions of cloths and soft bodies (can be large) */
        particles: z.boolean().default(false),
      })
      .default({ contacts: true, energy: true, particles: false }),
  })
  .superRefine((s, ctx) => {
    const bodyIds = new Set<string>();
    const all = [...s.bodies.map((b) => b.id), ...s.joints.map((j) => j.id), ...s.cloths.map((c) => c.id), ...s.softBodies.map((c) => c.id)];
    for (const x of all) {
      if (bodyIds.has(x)) ctx.addIssue({ code: 'custom', message: `duplicate id ${x}` });
      bodyIds.add(x);
    }
    const bodies = new Map(s.bodies.map((b) => [b.id, b]));
    s.bodies.forEach((b, i) => {
      for (const c of b.colliders) {
        if (!RIGID_MATERIALS.some((m) => m.id === c.material)) ctx.addIssue({ code: 'custom', path: ['bodies', i], message: `${b.id}: unknown rigid material ${c.material}` });
        if (c.shape.type === 'trimesh' && b.motion === 'dynamic') ctx.addIssue({ code: 'custom', path: ['bodies', i], message: `${b.id}: a triangle mesh cannot be dynamic (no volume)` });
      }
      if (b.motion === 'kinematic' && !b.path?.length) ctx.addIssue({ code: 'custom', path: ['bodies', i], message: `${b.id}: a kinematic body needs a path` });
      if (b.path && b.motion !== 'kinematic') ctx.addIssue({ code: 'custom', path: ['bodies', i], message: `${b.id}: only kinematic bodies follow a path` });
      if (b.path) for (let k = 1; k < b.path.length; k++) if (b.path[k].t <= b.path[k - 1].t) ctx.addIssue({ code: 'custom', path: ['bodies', i], message: `${b.id}: path times must increase` });
      const q = Math.hypot(...b.rotation);
      if (Math.abs(q - 1) > 1e-3) ctx.addIssue({ code: 'custom', path: ['bodies', i], message: `${b.id}: rotation is not a unit quaternion (|q| = ${q.toFixed(4)})` });
    });
    const reducedChild = new Set<string>();
    s.joints.forEach((j, i) => {
      for (const b of [j.bodyA, j.bodyB]) if (!bodies.has(b)) ctx.addIssue({ code: 'custom', path: ['joints', i], message: `${j.id}: unknown body ${b}` });
      if ((j.type === 'revolute' || j.type === 'prismatic') && !j.axis) ctx.addIssue({ code: 'custom', path: ['joints', i], message: `${j.id}: a ${j.type} joint needs an axis` });
      if (j.limits && j.limits[0] > j.limits[1]) ctx.addIssue({ code: 'custom', path: ['joints', i], message: `${j.id}: limits min > max` });
      if (j.window) {
        if (j.type !== 'fixed' && j.type !== 'spherical') ctx.addIssue({ code: 'custom', path: ['joints', i], message: `${j.id}: only fixed and spherical joints can have a time window` });
        if (j.coordinates === 'reduced' || j.motor)
          ctx.addIssue({ code: 'custom', path: ['joints', i], message: `${j.id}: a joint with a time window is a plain maximal-coordinate joint (no motor)` });
        if (j.window.untilS !== undefined && j.window.untilS <= j.window.fromS) ctx.addIssue({ code: 'custom', path: ['joints', i], message: `${j.id}: window ends before it starts` });
      }
      if (j.limits && (j.type === 'fixed' || j.type === 'spherical')) ctx.addIssue({ code: 'custom', path: ['joints', i], message: `${j.id}: ${j.type} joints take no [min, max] limits` });
      if (j.coordinates === 'reduced') {
        if (reducedChild.has(j.bodyB)) ctx.addIssue({ code: 'custom', path: ['joints', i], message: `${j.id}: ${j.bodyB} is already the child of a reduced joint` });
        reducedChild.add(j.bodyB);
      }
    });
    s.cloths.forEach((c, i) => {
      if (!CLOTH_MATERIALS.some((m) => m.id === c.material)) ctx.addIssue({ code: 'custom', path: ['cloths', i], message: `${c.id}: unknown cloth material ${c.material}` });
      const n = c.grid.nu * c.grid.nv;
      for (const p of [...c.pinned, ...c.attachments.map((a) => a.particle)])
        if (p >= n) ctx.addIssue({ code: 'custom', path: ['cloths', i], message: `${c.id}: particle ${p} outside the ${n}-particle grid` });
      for (const a of c.attachments) if (!bodies.has(a.body)) ctx.addIssue({ code: 'custom', path: ['cloths', i], message: `${c.id}: attachment to unknown body ${a.body}` });
    });
    s.softBodies.forEach((c, i) => {
      if (!SOFT_MATERIALS.some((m) => m.id === c.material)) ctx.addIssue({ code: 'custom', path: ['softBodies', i], message: `${c.id}: unknown soft material ${c.material}` });
    });
    if (s.solver.contactHz > s.time.stepHz / 2)
      ctx.addIssue({ code: 'custom', path: ['solver', 'contactHz'], message: `contact frequency ${s.solver.contactHz} Hz is above half the step rate (${s.time.stepHz / 2} Hz)` });
  });
export type PhysicsWorldSpec = z.infer<typeof PhysicsWorldSpecSchema>;
export type PhysicsWorldInput = z.input<typeof PhysicsWorldSpecSchema>;

export function parseWorld(input: unknown): PhysicsWorldSpec {
  const r = PhysicsWorldSpecSchema.safeParse(input);
  if (!r.success) throw new Error(`invalid physics world:\n${r.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n')}`);
  return r.data;
}

/* ---------------- results ---------------- */

export interface BodySample {
  p: [number, number, number];
  q: [number, number, number, number];
  v: [number, number, number];
  w: [number, number, number];
}

export interface Sample {
  /** seconds from the start of the shot (warm-up excluded) */
  t: number;
  bodies: Record<string, BodySample>;
  /** total kinetic energy of dynamic bodies, J */
  kinetic?: number;
  /** gravitational potential energy of dynamic bodies relative to y = 0, J */
  potential?: number;
}

export interface ContactPairSummary {
  a: string;
  b: string;
  /** first and last time in contact, s */
  first: number;
  last: number;
  /** largest penetration seen (positive = overlap), m */
  maxPenetration: number;
  /** penetration at the last step the pair was in contact, m (the resting overlap for pairs still touching) */
  lastPenetration: number;
  /** largest normal impulse in one step, N·s */
  maxImpulse: number;
  /** steps with at least one contact point */
  steps: number;
}

export interface ContactEvent {
  t: number;
  type: 'start' | 'stop';
  a: string;
  b: string;
  sensor: boolean;
}

export interface ClothSummary {
  id: string;
  particles: number;
  /** largest structural edge strain at each sample (0.02 = 2 % longer than rest) */
  maxStrain: number[];
  /** final particle positions when record.particles is on */
  positions?: number[];
  hash: string;
}

export interface SoftSummary {
  id: string;
  particles: number;
  /** mean displacement of the lowest layer of particles at the end, m (negative = moved down) */
  lowestLayerDisplacement: number;
  positions?: number[];
  hash: string;
}

export interface SimulationResult {
  schema: string;
  id: string;
  /** fingerprint of the inputs: spec + solver + engine versions (fingerprint.ts) */
  fingerprint: string;
  solver: { id: string; package: string; version: string; settings: Record<string, number | string | boolean> };
  time: { stepHz: number; substeps: number; steps: number; warmupSteps: number; sampleHz: number };
  samples: Sample[];
  contacts: ContactPairSummary[];
  events: ContactEvent[];
  cloths: ClothSummary[];
  softBodies: SoftSummary[];
  /** sha256 of the exact final state (f32 positions, rotations, velocities; particles) */
  stateHash: string;
  /** adapter warnings: a spec feature the solver could not honour exactly */
  warnings: string[];
  perf: { wallMs: number; msPerStep: number; realtimeFactor: number; bodies: number; particles: number };
  /** non-finite values seen in the state */
  nonFinite: boolean;
}
