/**
 * Contracts of the garment–body contact engine (Stage III Part II, global stage 4): the body's collision
 * representation, garments and their meshes, explicit layer relations, equipment attachments and foot contact. They sit
 * beside the Part I world contract (`PHYSICS_CONTRACT` in ../contracts.ts) and use the same units (SI, metres) and the
 * same public entry point (`src/engines/physics/index.ts`). Nothing here is read by a production stage: the engine stays
 * opt-in (docs/physics/FEATURE_FLAGS.md).
 *
 * The schemas are strict, and every field of them is a name (an id, a source) or decides something: a field that no code
 * reads is not in the contract and is refused, so a setting is never accepted and ignored.
 *
 * Distances that must not be confused (docs/physics/BODY_GARMENT_COLLISION.md):
 *
 * - **penetration**: a measured negative distance between two surfaces that may not overlap;
 * - **collision margin**: how far ahead of contact a pair is looked for (a detection distance, changes no result);
 * - **garment thickness**: the sheet's physical thickness (material);
 * - **contact offset**: the smallest distance allowed between the skin and the sheet's mid-surface in contact
 *   (skin offset + half the thickness);
 * - **render separation**: extra distance kept over visible skin so that the renderers do not show skin through the
 *   cloth at grazing angles (a display need, not a physical one);
 * - **intentional clearance**: the ease the garment was fitted with (internal Stage 2 (global stage 3) `clearanceMm`):
 *   where the cloth sits when nothing presses on it.
 */
import { z } from 'zod';

export const GARMENT_CONTRACT = 'fae.physics.garment/2';
export const GARMENT_RESULT_SCHEMA = 'fae.physics.garment-result/1';

/* ---------------------------------------------------------------- body regions */

/** anatomical regions of the body's collision surface; `torso` is the union of chest, abdomen and back */
export const BODY_REGIONS = [
  'head',
  'neck',
  'shoulders',
  'chest',
  'abdomen',
  'back',
  'pelvis',
  'hips',
  'upperArms',
  'elbows',
  'forearms',
  'wrists',
  'hands',
  'thighs',
  'knees',
  'calves',
  'ankles',
  'feet',
] as const;
export type BodyRegion = (typeof BODY_REGIONS)[number];
export const TORSO_REGIONS: BodyRegion[] = ['chest', 'abdomen', 'back'];

export const RegionParamsSchema = z.strictObject({
  /** false: garments do not collide with this region (a mask) */
  enabled: z.boolean().default(true),
  /** skin offset: distance kept between the skin and the near face of the cloth, m */
  skinOffsetM: z.number().min(0).max(0.02).default(0.0005),
  /** extra distance kept over visible skin of this region, m (render separation) */
  renderSeparationM: z.number().min(0).max(0.01).default(0),
  /**
   * deepest penetration that is resolved as cloth-in-body, m. A garment point deeper than this is inside a body the
   * pose itself overlaps (an arm pressed into the trunk): the cloth cannot fix it and it is reported, not moved.
   */
  maxDepthM: z.number().positive().max(0.2).default(0.04),
  /** the garment is meant to touch here (a cuff, a waistband): clearance may be zero without a warning */
  intentionalContact: z.boolean().default(false),
});
export type RegionParams = z.infer<typeof RegionParamsSchema>;

export const BodyCollisionSchema = z.strictObject({
  schema: z.literal(GARMENT_CONTRACT).default(GARMENT_CONTRACT),
  /**
   * surface: the posed skin triangles themselves, with a hierarchy for nearest-point and swept queries and the sign
   * from angle-weighted pseudo-normals. (The capsule proxies of Part I stay the rigid-body representation; they are
   * too coarse for cloth: docs/physics/BODY_GARMENT_COLLISION.md.)
   */
  representation: z.literal('surface').default('surface'),
  /**
   * collision margin (detection distance), m: how far along the line a cloth particle travels on (the normal of its
   * own skin) another part of the body is looked for. Not a clearance: the distance kept is `skinOffsetM`.
   */
  marginM: z.number().positive().max(0.1).default(0.03),
  /**
   * swept test: every particle's line of travel is ray-tested against the rest of the body, so cloth cannot be moved
   * through an arm or a thigh that lies ahead of its own skin. false: nearest-surface contact with the own skin only.
   * (The fit solves a pose and has no time step to tunnel through; continuous detection over time belongs to the
   * dynamic solver of Part I.)
   */
  swept: z.boolean().default(true),
  defaults: RegionParamsSchema.prefault({}),
  /** per-region overrides of `defaults` */
  regions: z.partialRecord(z.enum(BODY_REGIONS), RegionParamsSchema.partial()).default({}),
});
export type BodyCollisionSpec = z.infer<typeof BodyCollisionSchema>;
export type BodyCollisionInput = z.input<typeof BodyCollisionSchema>;

/** The parameters of a region: the defaults with the region's overrides. */
export function regionParams(spec: BodyCollisionSpec, region: BodyRegion): RegionParams {
  return { ...spec.defaults, ...(spec.regions[region] ?? {}) };
}

/** Default body collision: cuffs, waist and collar are intentional contact; visible skin keeps 0.5 mm more. */
export const DEFAULT_BODY_COLLISION: BodyCollisionInput = {
  regions: {
    wrists: { intentionalContact: true },
    ankles: { intentionalContact: true },
    neck: { intentionalContact: true },
    hands: { renderSeparationM: 0.0005 },
  },
};

/* ---------------------------------------------------------------- garments and layers */

/**
 * Layer classes, innermost first. The order of two garments comes from an explicit relation, or else from their
 * classes; it is never read from where the meshes happen to be.
 */
export const LAYER_CLASSES = ['base', 'underwear', 't-shirt', 'shirt', 'trousers', 'sweater', 'jacket', 'coat', 'outer-protective', 'accessory'] as const;
export type LayerClass = (typeof LAYER_CLASSES)[number];
export const layerRank = (c: LayerClass): number => LAYER_CLASSES.indexOf(c);

/** Internal Stage 2 appearance layers (`base`, `mid`, `outer`) as layer classes */
export const STAGE2_LAYER: Record<string, LayerClass> = { base: 'base', mid: 'shirt', outer: 'jacket' };

export const GarmentSchema = z.strictObject({
  id: z.string().min(1),
  layer: z.enum(LAYER_CLASSES),
  /** cloth material preset (GARMENT_MATERIALS) */
  material: z.string().min(1),
  /** cloth: a sheet that the fit moves; rigid: keeps its skinned shape and is a collider for the layers over it (shoes, a hard shell) */
  simulation: z.enum(['cloth', 'rigid']).default('cloth'),
  /** how far a simulated point may leave its skinned position, m (motion constraint) */
  maxDistanceM: z.number().positive().max(0.5).default(0.06),
});
export type GarmentSpec = z.infer<typeof GarmentSchema>;
export type GarmentInput = z.input<typeof GarmentSchema>;

export const LayerRelationSchema = z.strictObject({
  inner: z.string().min(1),
  outer: z.string().min(1),
  /** false: the two never collide (a mask) */
  collide: z.boolean().default(true),
  /** extra gap between the two mid-surfaces beyond the two half thicknesses, m */
  gapM: z.number().min(0).max(0.02).default(0),
  /**
   * who gives way when the two overlap: the outer layer moves out (default: the inner one usually lies on the body),
   * the inner moves in, or each takes half of it.
   */
  priority: z.enum(['outer-yields', 'inner-yields', 'shared']).default('outer-yields'),
  /** body regions the relation applies to (default: wherever the outer covers the inner) */
  regions: z.array(z.enum(BODY_REGIONS)).optional(),
  /** where this relation comes from */
  source: z.enum(['explicit', 'layer-class']).default('explicit'),
});
export type LayerRelation = z.infer<typeof LayerRelationSchema>;
export type LayerRelationInput = z.input<typeof LayerRelationSchema>;

export interface LayerIssue {
  kind: 'ambiguous-order' | 'cycle' | 'unknown-garment' | 'class-contradiction';
  message: string;
  garments: string[];
}

/* ---------------------------------------------------------------- equipment */

export const ATTACHMENT_REGIONS = ['wrist.L', 'wrist.R', 'forearm.L', 'forearm.R', 'hip.L', 'hip.R', 'belt', 'chest', 'back', 'shoulder.L', 'shoulder.R', 'hand.L', 'hand.R'] as const;
export type AttachmentRegion = (typeof ATTACHMENT_REGIONS)[number];

const vec3 = z.tuple([z.number(), z.number(), z.number()]);

export const EquipmentAttachmentSchema = z.strictObject({
  schema: z.literal(GARMENT_CONTRACT).default(GARMENT_CONTRACT),
  characterId: z.string().min(1),
  equipmentId: z.string().min(1),
  region: z.enum(ATTACHMENT_REGIONS),
  /**
   * how the part hangs on its frame (the socket, or the bone it is posed with). fixed: rigid to the frame. spherical /
   * revolute: a joint with free rotation (a strap, a clip). configurable: a joint with the limits of `allowedMotion`.
   * kinematic, transform-driven: the part is posed with its frame and is never simulated.
   */
  attachmentType: z.enum(['fixed', 'spherical', 'revolute', 'configurable', 'kinematic', 'transform-driven']),
  /**
   * what happens where the part and cloth overlap. cloth-yields: the cloth is pressed down under the part.
   * part-yields: the part is lifted along its frame's normal until it clears the cloth. both: the cloth is pressed to
   * its contact offset first and the part is lifted by what remains. none: no contact with cloth.
   */
  collisionBehavior: z.enum(['cloth-yields', 'part-yields', 'both', 'none']).default('both'),
  /**
   * garments that pass over the part (a device under a jacket). Every other garment the part overlaps lies under it.
   * Stated, never read from where the meshes happen to be.
   */
  coveredBy: z.array(z.string().min(1)).default([]),
  /** smallest distance kept between the part and cloth or skin, m */
  minClearanceM: z.number().min(0).max(0.05).default(0.0005),
  /** joint damping (N·m·s/rad) for the jointed types */
  damping: z.number().min(0).default(0),
  allowedMotion: z
    .strictObject({
      /** how far the part may be lifted off its seat, m */
      maxLiftM: z.number().min(0).max(0.1).default(0.01),
      /** revolute axis in the part's frame */
      axis: vec3.optional(),
      /** [min, max] rad for revolute / configurable */
      angleLimits: z.tuple([z.number(), z.number()]).optional(),
    })
    .prefault({}),
  detachment: z
    .strictObject({
      /** false: the part can never come off */
      allowed: z.boolean().default(false),
      /** joint force above which a detachable part comes off, N */
      breakForceN: z.number().positive().optional(),
    })
    .prefault({}),
  massKg: z.number().positive().max(50).default(0.1),
  validation: z
    .strictObject({
      /** largest penetration into cloth or skin accepted, m (the internal Stage 2 tolerance, unchanged) */
      penetrationToleranceM: z.number().positive().default(0.002),
      /** largest drift of the attachment point accepted in a dynamic test, m */
      maxDriftM: z.number().positive().default(0.001),
    })
    .prefault({}),
});
export type EquipmentAttachment = z.infer<typeof EquipmentAttachmentSchema>;
export type EquipmentAttachmentInput = z.input<typeof EquipmentAttachmentSchema>;

/** regions of hand-held parts: they collide and are never lifted here; the grasp of the character and interaction engines holds them */
export const HAND_HELD_REGIONS: AttachmentRegion[] = ['hand.L', 'hand.R'];

/* ---------------------------------------------------------------- foot contact */

export const FOOT_STATES = ['planted', 'walking', 'running', 'lifting', 'sliding', 'passive'] as const;
export type FootState = (typeof FOOT_STATES)[number];

export const FootContactSchema = z.strictObject({
  schema: z.literal(GARMENT_CONTRACT).default(GARMENT_CONTRACT),
  /** detection */
  detection: z
    .strictObject({
      /** sole height above the ground under which the foot counts as touching, m */
      contactHeightM: z.number().positive().max(0.05).default(0.005),
      /** sole speed under which a touching foot counts as still, m/s */
      plantSpeedMS: z.number().positive().max(1).default(0.02),
      /** time a touching, still foot must stay so before it is planted, s */
      plantTimeS: z.number().min(0).max(1).default(0.05),
      /** normal load (fraction of body weight) under which a touching foot is passive contact, not support */
      minLoadFraction: z.number().min(0).max(1).default(0.05),
    })
    .prefault({}),
  /** attachment of a planted foot to the ground */
  anchor: z
    .strictObject({
      enabled: z.boolean().default(true),
      /**
       * heel-ball: the sole is held at two points (under the heel and under the ball of the foot), so the load of the
       * body goes into the ground through them and the foot can neither sink nor creep; it can still roll about the
       * line between them. centre: one point under the ankle; the foot may pivot and rock about it.
       */
      points: z.enum(['heel-ball', 'centre']).default('heel-ball'),
      /** where along the sole the two points are, as fractions of the foot length from the heel */
      heelAt: z.number().min(0).max(0.5).default(0.15),
      ballAt: z.number().min(0.5).max(1).default(0.75),
    })
    .prefault({}),
  /** release */
  release: z
    .strictObject({
      /** the anchor lets go when the animation lifts the foot faster than this, m/s */
      liftSpeedMS: z.number().positive().default(0.05),
      /** or when the tangential force exceeds friction: the foot is then sliding, not planted */
      slideFriction: z.number().positive().default(0.8),
    })
    .prefault({}),
  /** ground height under each foot comes from here: a plane (y = heightM) in Part II; meshes with the scene contract later */
  ground: z.strictObject({ type: z.literal('plane'), heightM: z.number().default(0) }).prefault({ type: 'plane', heightM: 0 }),
});
export type FootContactSpec = z.infer<typeof FootContactSchema>;
export type FootContactInput = z.input<typeof FootContactSchema>;

export interface FootContactSample {
  /** time, s */
  t: number;
  foot: 'L' | 'R';
  state: FootState;
  /** 0 (a guess) to 1 (every signal agrees) */
  confidence: number;
  /** lowest sole point above the ground, m (negative: penetration) */
  heightM: number;
  /** horizontal speed of the sole, m/s */
  speedMS: number;
  /** horizontal distance from where the foot was planted, m (0 when not planted) */
  driftM: number;
  ground: { heightM: number; normal: [number, number, number] };
}

/* ---------------------------------------------------------------- contact diagnostics */

export interface ContactDiagnostic {
  /** world position of the contact, m */
  position: [number, number, number];
  /** what is in contact */
  kind: 'body-garment' | 'skin-over-garment' | 'layer' | 'self' | 'equipment';
  garment: string;
  /** the other garment for layer contacts, the part for equipment */
  other?: string;
  bodyRegion?: BodyRegion;
  side?: 'L' | 'R' | 'C';
  /** contact normal (from the inner surface outwards) */
  normal: [number, number, number];
  /** penetration depth before the solve, m (0: touching within the offset) */
  depthBeforeM: number;
  /** remaining penetration after the solve, m */
  depthAfterM: number;
  /**
   * consecutive solves of one system in which this particle was in contact; 1 the first time. Always 1 in a frame of a
   * motion: its result may not depend on which frames of the motion were asked for before it.
   */
  durationSteps: number;
  /** the region allows contact here (a cuff, a waistband) */
  intentional: boolean;
  /** the remaining depth is above the tolerance */
  exceedsTolerance: boolean;
  /**
   * why a contact could not be resolved: the two body parts overlap there; they leave less room than the layers
   * need; the cloth is held between two bounds; the garment's largest distance cut the correction; the region is
   * masked; the garment is rigid and is not moved
   */
  unresolved?: 'body-overlap' | 'confined' | 'pinched' | 'max-distance' | 'masked' | 'rigid';
  /** for a confined contact: the room between the two body parts there, m */
  gapM?: number;
}

/* ---------------------------------------------------------------- run modes */

/**
 * How the engine may be used (docs/physics/FEATURE_FLAGS.md). disabled is the default everywhere. preview and
 * validation write diagnostics only. production-opt-in may hand corrected geometry to a renderer and needs an
 * explicit configuration on the project and is refused for protected productions.
 */
export const GARMENT_MODES = ['disabled', 'preview', 'validation', 'production-opt-in'] as const;
export type GarmentMode = (typeof GARMENT_MODES)[number];
