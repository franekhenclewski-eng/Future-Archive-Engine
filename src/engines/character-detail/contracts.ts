/**
 * Contracts of the character detail engine (Stage III Part V, global stage 4). Everything here is renderer-independent
 * data: the modules (visibility, dependency graph, LOD, cache, face, eyes, mouth, hair, secondary dynamics, identity)
 * take and return these shapes, and the validation CLI writes them as JSON.
 *
 * Coordinates: metres, Z up, the character faces −Y and its left is +X (the motion engine's convention,
 * src/engines/motion/skeleton.ts). A frame of a sequence is an integer index at a fixed fps.
 *
 * Detail is decided per *component* (a renderable or simulated part such as the eyes or the hair) from the
 * visibility of the *regions* it lives on. Render detail and simulation detail are separate decisions: a component
 * can be invisible and still needed by a simulation, a shadow or a later frame.
 */
import { z } from 'zod';

export type V3 = [number, number, number];

// ---------------------------------------------------------------------------------------------------------------
// Regions and components

/** Canonical character regions (regions.ts maps every older vocabulary onto these). */
export const DETAIL_REGIONS = [
  'scalp',
  'hairline',
  'forehead',
  'brows',
  'eye.L',
  'eye.R',
  'eyelids.L',
  'eyelids.R',
  'nose',
  'cheeks',
  'ears',
  'lips',
  'mouth-interior',
  'jaw',
  'neck',
  'shoulders',
  'torso',
  'upper-arms',
  'forearms',
  'hands',
  'pelvis',
  'thighs',
  'shins',
  'feet',
] as const;
export type DetailRegion = (typeof DETAIL_REGIONS)[number];

/** Components whose render and simulation detail the engine decides. */
export const DETAIL_COMPONENTS = [
  'face-skin',
  'eyes',
  'eyelashes',
  'eyebrows',
  'teeth',
  'tongue',
  'oral-cavity',
  'scalp',
  'hair',
  'ears',
  'body-skin',
  'hands',
  'feet',
  'clothing',
  'equipment',
  'accessories',
] as const;
export type DetailComponent = (typeof DETAIL_COMPONENTS)[number];

// ---------------------------------------------------------------------------------------------------------------
// Coverage by equipment and garments

export const COVERAGE_STATES = ['exposed', 'partial', 'covered-transparent', 'covered-opaque'] as const;
export type CoverageState = (typeof COVERAGE_STATES)[number];

/** How one worn item covers one region. */
export interface RegionCoverage {
  state: CoverageState;
  /** fraction of the region's area covered, 0..1 (1 for covered-*, 0 for exposed) */
  fraction: number;
  /**
   * light transmitted through a transparent cover, 0..1 (1 = clear); 0 for opaque. For `partial`: the transmission of
   * what lies over the uncovered share (1 when nothing does; below 1 when a transparent cover such as a clear visor is
   * over it)
   */
  transmission: number;
  /** the item encloses the region (hair under a helmet): its detail is contained, not just hidden */
  contains: boolean;
}

/** Kinds of coverer the engine knows. */
export const COVERER_KINDS = ['helmet', 'hood', 'gloves', 'boots', 'garment', 'mask', 'glasses', 'hat'] as const;
export type CovererKind = (typeof COVERER_KINDS)[number];

/** Visor of a helmet: none (open-face shell), closed and opaque, closed and clear (tinted), or raised. */
export const VISOR_STATES = ['none', 'opaque', 'clear', 'open'] as const;
export type VisorState = (typeof VISOR_STATES)[number];

export const WornItemSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(COVERER_KINDS),
    /** helmet only */
    visor: z.enum(VISOR_STATES).optional(),
    /** clear visor or glasses transmission (0..1) */
    transmission: z.number().min(0).max(1).optional(),
    /** hood: up or down */
    up: z.boolean().optional(),
    /** garment: regions it covers (canonical names); defaults from the catalog when built from it */
    covers: z.array(z.string()).optional(),
    /** helmet/hood: lowest point of the rim below the head joint (m), decides whether long hair emerges */
    rimDrop: z.number().min(0).max(0.4).optional(),
  })
  .strict();
export type WornItem = z.infer<typeof WornItemSchema>;

/** An equipment change during a sequence (put on, take off, visor raised/lowered, hood up/down). */
export interface EquipmentEvent {
  frame: number;
  item: WornItem | null;
  /** id of the item replaced or removed (null item = removal) */
  id: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Visibility

/**
 * Visibility of a component in one frame. The first applicable state in this order wins: off-screen, contained,
 * occluded, back-facing, subpixel, through-transparent, partial, visible.
 */
export const VISIBILITY_STATES = ['visible', 'partial', 'through-transparent', 'subpixel', 'back-facing', 'occluded', 'contained', 'off-screen'] as const;
export type VisibilityState = (typeof VISIBILITY_STATES)[number];

/** Why a hidden component may still matter. */
export interface Relevance {
  /** casts a shadow onto something visible */
  shadow: boolean;
  /** visible in a reflective surface of the shot */
  reflection: boolean;
  /** a simulation that affects something visible needs it (collider, driver, state carried forward) */
  simulation: boolean;
  /** becomes visible within the prewarm window of the shot */
  future: boolean;
}

export interface ComponentVisibility {
  component: DetailComponent;
  state: VisibilityState;
  /** fraction of the component visible (after coverage and occluders), 0..1 */
  visibleFraction: number;
  /** projected diameter of the component's bounding sphere, pixels */
  screenPx: number;
  /** transmission of the cover it is seen through (1 when uncovered) */
  transmission: number;
  relevance: Relevance;
  /**
   * every part of the component is sealed: inside an opaque worn item, or behind the closed lips (mouth interior). A
   * certain state, not an estimate: the component casts no shadow of its own (its cover does), takes no proxy and is
   * not held by the LOD anti-flicker hold. Absent or false otherwise; never true for a drawn component.
   */
  enclosed?: boolean;
  /** human-readable reasons, for reports */
  reasons: string[];
}

export interface DetailCamera {
  position: V3;
  target: V3;
  /** vertical field of view, degrees */
  fovYDeg: number;
  width: number;
  height: number;
}

/** A rigid frame (bone in world space): origin and orthonormal axes. */
export interface RigidFrame {
  origin: V3;
  x: V3;
  y: V3;
  z: V3;
}

/** Bounding sphere of a component relative to a bone frame (local coordinates) and the direction it faces. */
export interface ComponentProxy {
  component: DetailComponent;
  regions: DetailRegion[];
  bone: string;
  center: V3;
  radius: number;
  /** outward direction in the bone frame; omitted for components seen from every side */
  facing?: V3;
}

/** A temporary occluder in world space (held object, door frame, another character's shoulder). */
export interface Occluder {
  id: string;
  center: V3;
  radius: number;
  /**
   * share of light passing through it, 0..1: 0 = opaque, 1 = no occlusion at all; the same convention as every other
   * transmission in this contract (contract 1.0.0 used 1 for opaque). Values outside 0..1 are refused.
   */
  transmission: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Detail classes, dependency graph and LOD

/** The six detail classes of §3 (render detail kept apart from simulation detail). */
export const DETAIL_CLASSES = ['render-visible', 'hidden-simulation-relevant', 'hidden-unnecessary', 'low-detail-proxy', 'collision', 'retained-source'] as const;
export type DetailClass = (typeof DETAIL_CLASSES)[number];

export const LOD_LEVELS = ['L0', 'L1', 'L2', 'L3', 'off'] as const;
export type LodLevel = (typeof LOD_LEVELS)[number];

/** What one component needs in one frame. */
export interface ComponentPlan {
  component: DetailComponent;
  class: DetailClass;
  /** render representation; 'off' when nothing is drawn */
  render: LodLevel;
  /** run (or keep the state of) its simulation this frame */
  simulate: boolean;
  /** keep its collision proxy */
  collision: boolean;
  /** keep the full-detail source loaded (future visibility, equipment removal) */
  retain: boolean;
  /** crossfade weight towards `render` (1 = settled); < 1 only inside a transition window */
  blend: number;
  /** a higher level is being prepared ahead of a transition */
  prewarm: boolean;
  reasons: string[];
}

export type DependencyKind = 'render-input' | 'simulation-input' | 'collider' | 'shadow' | 'occludes';

export interface DependencyEdge {
  from: string;
  to: string;
  kind: DependencyKind;
}

// ---------------------------------------------------------------------------------------------------------------
// Hair

export const HAIR_STYLES = ['buzz', 'short', 'bob', 'ponytail', 'long', 'afro', 'braid'] as const;
export type HairStyle = (typeof HAIR_STYLES)[number];

export const HAIR_REPRESENTATIONS = ['strands', 'cards', 'clumps', 'shell', 'hybrid'] as const;
export type HairRepresentation = (typeof HAIR_REPRESENTATIONS)[number];

/** A groom: every number has a validated range; values outside are refused, never clamped silently. */
export const GroomSpecSchema = z
  .object({
    style: z.enum(HAIR_STYLES),
    /** mean strand length (m) */
    length: z.number().min(0.003).max(0.9),
    /** relative variation of length, 0..0.5 */
    lengthJitter: z.number().min(0).max(0.5).default(0.15),
    /** guide strands on the scalp */
    guides: z.number().int().min(8).max(4000).default(400),
    /** rendered strands per guide at L0 */
    childrenPerGuide: z.number().int().min(0).max(64).default(12),
    /** clump radius (m) and how tightly children follow their clump centre, 0..1 */
    clumpRadius: z.number().min(0).max(0.05).default(0.008),
    clumpTightness: z.number().min(0).max(1).default(0.5),
    /** curl: radius (m) and turns per metre */
    curlRadius: z.number().min(0).max(0.03).default(0),
    curlFrequency: z.number().min(0).max(200).default(0),
    /** lift away from the scalp at the root, 0..1 (volume) */
    volume: z.number().min(0).max(1).default(0.3),
    /** parting position along x (m, head frame) and crown whorl offset (m) */
    parting: z.number().min(-0.06).max(0.06).default(0),
    /** points per guide strand (segments + 1) */
    points: z.number().int().min(3).max(48).default(12),
    /** strand thickness at the root (m) */
    thickness: z.number().min(0.00002).max(0.0005).default(0.00008),
    /** dynamics: bending stiffness 0..1, damping 0..1, gravity scale 0..2 */
    stiffness: z.number().min(0).max(1).default(0.6),
    damping: z.number().min(0).max(1).default(0.15),
    gravity: z.number().min(0).max(2).default(1),
    /** colour (linear RGB 0..1) */
    colour: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]).default([0.08, 0.05, 0.03]),
    seed: z
      .number()
      .int()
      .min(0)
      .max(2 ** 31 - 1)
      .default(1),
  })
  .strict();
export type GroomSpecInput = z.input<typeof GroomSpecSchema>;
export type GroomSpec = z.infer<typeof GroomSpecSchema>;

/** Guide strands in the head frame: points per strand, xyz per point. */
export interface StrandSet {
  /** number of strands */
  count: number;
  /** points per strand */
  points: number;
  /** count × points × 3, head frame (m) */
  positions: Float64Array;
  /** root of each strand on the scalp, count × 3 (head frame) */
  roots: Float64Array;
  /** scalp normal at each root, count × 3 */
  normals: Float64Array;
  /** rest length of each segment, count × (points − 1) */
  segment: Float64Array;
}

/** Collision shapes in the head frame (or world, as stated by the caller). */
export type Collider =
  | { kind: 'sphere'; id: string; center: V3; radius: number }
  | { kind: 'capsule'; id: string; a: V3; b: V3; radius: number }
  | { kind: 'ellipsoid'; id: string; center: V3; radii: V3 }
  /** strands must stay inside (helmet, hood): an ellipsoid shell, open below `openBelowZ` */
  | { kind: 'container'; id: string; center: V3; radii: V3; openBelowZ: number };

// ---------------------------------------------------------------------------------------------------------------
// Validation results

export const CHECK_STATUSES = ['PASS', 'PARTIAL', 'FAIL', 'NOT TESTED', 'SKIPPED', 'BLOCKED'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

export interface DetailCheck {
  id: string;
  status: CheckStatus;
  /** measured value and the limit it was judged against, with units in `unit` */
  value?: number;
  limit?: number;
  unit?: string;
  detail: string;
}

/** Labels every dynamics result carries: what it is, and what it is not. */
export const APPROXIMATION_LABEL = 'approximate: kinematic/position-based secondary motion, not a physical simulation';
