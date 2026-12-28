/**
 * Garment fit: the static garment–body contact solve of one pose.
 *
 * A skinned garment follows the skeleton, not the skin, so in a pose its particles end up inside the body, inside
 * each other's layers, or through a part of the body they do not belong to. This module corrects that for one
 * pose at a time, with a formulation that always has a solution and always reaches it:
 *
 *  - every particle gets a frame on its own skin in that pose (the nearest skin that was near it in the bind pose
 *    and faces the way the skin under it faces) and moves only along that skin's normal: one unknown per particle,
 *    its height above the skin;
 *  - every contact is a bound on that height. The body: at least the contact offset above the own skin. Another
 *    part of the body straight ahead (an armpit with the arm down, a hand on a hip, the back of a bent knee): at
 *    most a share of the gap, the rest belongs to the cloth on the other side, so two sheets over two limbs cannot
 *    cross. A layer below: at least a gap above it. Equipment: above it or below it, as its attachment says;
 *  - between the bounds, the correction is spread over the neighbouring particles by minimising
 *    Σ_edges w (δi − δj)² + Σ κ δi², a strictly convex problem with box constraints; projected Gauss–Seidel on it
 *    decreases the energy at every step and converges to its one minimum, independent of the sweep count;
 *  - a coarse cloth face can still straddle a finer vertex of the skin or of the layer below. Those are found after
 *    the solve and the face's particles get a higher bound; bounds only ever rise, so this ends.
 *
 * Where the bounds leave no room (the two skins are closer than the layers are thick, or overlap), there is no
 * position to find: the layers are placed in order over what room there is and the particle is reported as
 * confined or as body overlap. Nothing is hidden: such places come out in the diagnostics with the room measured.
 *
 * This is a geometric contact solve of a pose, not a force equilibrium: mass, gravity and friction act only in the
 * dynamic cloth of Stage III Part I (global stage 4; the Rapier adapter), not here. The fabric enters here through its thickness and through
 * how far a correction spreads (stiffer in bending: further). Why this formulation: docs/physics/adr/ADR-010-garment-fit.md.
 */
import { blendKeys, keySupport, type KeyRange } from '../../../core/key-blend.js';
import { nearMotion } from '../../../core/near-motion.js';
import { BODY_REGIONS, regionParams, type BodyCollisionSpec, type BodyRegion, type ContactDiagnostic, type LayerRelation, type RegionParams } from './contracts.js';
import { BodySurface, type SurfaceHit } from './body-surface.js';
import type { GarmentMaterial } from './materials.js';
import { MeshBvh, meshEdges } from './mesh.js';
import { DEFAULT_PROJECTION, depthInside, projectGarments, type GarmentCover, type ProjectionOptions, type ProjectionStats } from './project.js';
import { limbs, sideName, type BodyRegionMap } from './regions.js';

export const GARMENT_FIT_VERSION = '1.1.0';

export interface FitGarment {
  id: string;
  /** cloth is solved; rigid garments (shoes, a helmet) stay on their skinned positions and are obstacles */
  simulation: 'cloth' | 'rigid';
  material: GarmentMaterial;
  tris: Uint32Array;
  /** positions in the reference (bind) pose */
  bind: Float64Array;
  /** how far a particle may leave its skinned position, m */
  maxDistanceM: number;
  /** particles that stay on their skinned position */
  pinned?: ArrayLike<number>;
  /** what the garment covers in the bind pose: with it, what a height cannot clear is corrected after the solve (project.ts) */
  cover?: GarmentCover;
}

export interface FitBody {
  tris: Uint32Array;
  bind: Float64Array;
  regions?: BodyRegionMap;
  /** skin the renderers show (not hidden under clothes); default: all */
  visible?: ArrayLike<boolean | number>;
}

/** A rigid part worn on the body (equipment) in the pose being solved. */
export interface FitCollider {
  id: string;
  tris: Uint32Array;
  positions: Float64Array;
  /**
   * Garments the part is worn over: their cloth is held under the part (and what does not fit there is reported as
   * the lift the part needs). Every other garment passes over the part.
   */
  under: string[];
  /** distance the cloth's mid-surface keeps from the part beyond its half thickness, m */
  clearanceM: number;
}

export interface FitOptions {
  /** largest number of sweeps of one relaxation */
  maxSweeps: number;
  /** a relaxation has converged when no height changes more than this in a sweep, m */
  tolerance: number;
  /**
   * Rounds of the coarse-face correction per garment and phase (the body, then the layers). It ends work that would not
   * end and is no tolerance: a face that only a corner of weight w can lift comes up by w of what is missing in a round,
   * so with w = 0.03 the correction needs 38 rounds from 0.3 mm to under the settle tolerance. And one that no rise clears
   * goes on to its cap: a face over a layer, 6.55 mm with the default gap, takes 66 rounds at just over that tolerance.
   */
  maxRounds: number;
  /**
   * A garment has settled when a round of corrections moves no bound by more than this, m. The corrections of a face
   * whose particles cannot all move shrink geometrically (measured: 6 mm to 0.03 mm in 16 rounds), so an exact zero
   * costs many rounds for nothing a measurement resolves; a tenth of a millimetre is a twentieth of the C5 tolerance.
   */
  settleToleranceM: number;
  /** κ / Σw for a fabric with the reference bending stiffness: how fast a correction dies out over the mesh */
  spread: number;
  /** bending stiffness the spread refers to, N·m */
  spreadBendRefNm: number;
  /** how far ahead of the skin another body part is looked for, m (default: the body collision's `marginM`) */
  gapReach: number;
  /** the part of the room between two body parts the cloth on each side may take (the rest stays between the two cloths) */
  gapShare: number;
  /** how far from its skinned position a particle's skin frame is looked for, m */
  frameReach: number;
  /** how far in the bind pose skin may be from a particle and still be its own, m */
  ownReach: number;
  /** skin turned further than this (cosine) from the skin under a particle is not its own */
  ownCos: number;
  /** deepest overlap with the layer below that is treated as an overlap of the two layers, m */
  layerReach: number;
  /** deepest a skin vertex may stand through a cloth face and still be treated as a coarse-face poke, m */
  pokeReach: number;
  /**
   * The most a face is raised over the skin under it, m. A face straddles a skin vertex by the sagitta of its chord,
   * 1.6 mm for a 25 mm edge over a 50 mm limb; a face that asks for more has other skin under it (an arm that lies in
   * the side of the chest), and following it would tent the cloth there. What is left goes to the last step.
   */
  faceRiseM: number;
  /** the same for a particle of the layer below standing through a face of the layer above, m */
  layerPokeReach: number;
  /**
   * How far beyond the border of a face a vertex may be and still be corrected against that face, m. The
   * internal Stage 2 (global stage 3) measurement counts a vertex against its nearest face wherever on the face the
   * nearest point is, so a vertex just past a hem counts too; 3 mm is one and a half times the C5 tolerance.
   */
  edgeReach: number;
  /** the last step, for garments that say what they cover (project.ts) */
  projection: ProjectionOptions;
  /**
   * Frames between the knots of the spline that blends the heights of a motion (core/key-blend.ts). A step between two
   * solutions takes at most 2/3 of itself per frame with 1, 1/3 with 2; the blend then looks at the 7 frames around it.
   */
  motionSpacing: number;
  /**
   * How far a particle may move from one frame of a motion to the next, seen from its skinned position, and never more than
   * `capM`: `share` of the largest motion of skin or skinned cloth within `nearM` of it, seen from there too
   * (core/near-motion.ts), or what the blend of the height fits changes there, up to `fitShare` of that motion. The share is
   * 1, because cloth over a point that moves on at a steady pace falls behind it with less; the other one lets cloth start
   * ahead of a contact in a motion that starts slowly, and still has no noise of a held pose move it by more than ten times
   * itself. Only where a check fails otherwise does a particle move further than `capM` (`GarmentFit.motion`). All of it is
   * per frame, as `motionSpacing` is: the same movement at another frame rate has the cloth elsewhere on the way.
   */
  motionStep: { share: number; fitShare: number; nearM: number; capM: number };
  /** what to solve (diagnosis and tests) */
  enable: { body: boolean; gaps: boolean; layers: boolean; faces: boolean; equipment: boolean };
}

export const DEFAULT_FIT_OPTIONS: FitOptions = {
  maxSweeps: 400,
  tolerance: 1e-6,
  maxRounds: 96,
  settleToleranceM: 1e-4,
  spread: 1 / 16,
  spreadBendRefNm: 8e-6,
  gapReach: 0.03,
  gapShare: 0.4,
  frameReach: 0.06,
  ownReach: 0.08,
  ownCos: 0.03,
  layerReach: 0.02,
  pokeReach: 0.015,
  faceRiseM: 0.003,
  layerPokeReach: 0.006,
  edgeReach: 0.003,
  projection: DEFAULT_PROJECTION,
  motionSpacing: 2,
  motionStep: { share: 1, fitShare: 10, nearM: 0.05, capM: 0.004 },
  enable: { body: true, gaps: true, layers: true, faces: true, equipment: true },
};

/** The options of a solve with the defaults filled in: what the solve uses and what its fingerprint names. */
export function fitOptions(o: Partial<FitOptions> = {}): FitOptions {
  return {
    ...DEFAULT_FIT_OPTIONS,
    ...o,
    projection: { ...DEFAULT_FIT_OPTIONS.projection, ...o.projection },
    motionStep: { ...DEFAULT_FIT_OPTIONS.motionStep, ...o.motionStep },
    enable: { ...DEFAULT_FIT_OPTIONS.enable, ...o.enable },
  };
}

export interface FitInput {
  body: FitBody;
  collision: BodyCollisionSpec;
  garments: FitGarment[];
  /** resolved layer relations (layers.ts) */
  relations: LayerRelation[];
  /** garment ids from the innermost to the outermost */
  order: string[];
  options?: Partial<FitOptions>;
}

export interface FitGarmentStats {
  particles: number;
  /** particles with a skin frame (the others are too far from any skin of their own and are left alone) */
  framed: number;
  /** particles under the contact offset before the solve */
  insideBefore: number;
  maxDepthBeforeM: number;
  insideAfter: number;
  maxDepthAfterM: number;
  /** particles held down by another body part ahead */
  gapLimited: number;
  /** particles with no room between two body parts, and those where the two parts overlap */
  confined: number;
  bodyOverlap: number;
  /** particles raised over the layer below, over a skin vertex under a face; particles moved by equipment (held under a part or raised over one) */
  raisedByLayer: number;
  raisedByFace: number;
  raisedByEquipment: number;
  /** particles whose correction was cut at the garment's largest distance */
  cutAtMaxDistance: number;
  movedParticles: number;
  maxDisplacementM: number;
  meanDisplacementM: number;
  /** largest change of an edge's length against the skinned garment (0.02: 2 %) */
  maxStrain: number;
  /** 95th percentile and mean of the same over all edges: the largest value sits where the cloth is confined */
  p95Strain: number;
  meanStrain: number;
  sweeps: number;
  rounds: number;
  /** the relaxation reached its tolerance */
  converged: boolean;
  /** the coarse-face corrections ended with nothing left to correct (false: stopped at maxRounds) */
  settled: boolean;
  /** the largest change of a bound in the last round of corrections, m (0 when nothing was left to correct); in a motion, of every pose that `settled` counts */
  lastCorrectionM: number;
  residualM: number;
}

export interface FitStats {
  garments: Record<string, FitGarmentStats>;
  converged: boolean;
  sweeps: number;
  particles: number;
  contacts: number;
  /** how far each cloth-under part would have to be lifted for the cloth under it to fit, m */
  equipmentLiftM: Record<string, number>;
  /** the last step (project.ts); absent when it is switched off or no garment says what it covers */
  projection?: ProjectionStats;
  ms: number;
}

/** What a solve is given for one pose: the skinned positions of the body and of every garment, and the worn rigid parts. */
export interface FitPose {
  body: ArrayLike<number>;
  targets: Record<string, ArrayLike<number>>;
  colliders?: FitCollider[];
}

/** The consecutive film frames of one whole motion (a shot), whichever of them are asked for. */
export interface FitMotion extends KeyRange {
  at(frame: number): FitPose;
}

export interface FitResult {
  positions: Record<string, Float64Array>;
  stats: FitStats;
  diagnostics: ContactDiagnostic[];
}

/** a bound is moved only by more than this, m: corrections below 20 µm are not worth another round */
const CORRECTION_TOL = 2e-5;

const F_CONFINED = 1;
const F_OVERLAP = 2;
const F_GAP = 4;
const F_LAYER = 8;
const F_FACE = 16;
const F_EQUIP = 32;
const F_MAXD = 64;
const F_DEEP = 128;
/** pressed down by a corner of a part (partFaces): moved by equipment like F_EQUIP, but free in the last step */
const F_PRESSED = 256;
/** raised by a face over a particle of the layer below (layerFaces): a layer contact, where F_FACE alone is one with the skin */
const F_OVER = 512;

interface Cloth {
  g: FitGarment;
  index: number;
  nv: number;
  solved: boolean;
  rank: number;
  target: Float64Array;
  x: Float64Array;
  bvh: MeshBvh;
  /** neighbours over edges (CSR) with weights */
  nbStart: Uint32Array;
  nb: Uint32Array;
  nbW: Float64Array;
  kappa: Float64Array;
  pinned: Uint8Array;
  // bind anchor on the skin
  anchorTri: Int32Array;
  anchorBary: Float64Array;
  anchorN: Float64Array;
  // this pose
  framed: Uint8Array;
  /** foot point on the own skin, its unit normal, and the particle's signed height above it before the solve */
  foot: Float64Array;
  n: Float64Array;
  h0: Float64Array;
  /** body vertex the frame was taken from (region, visibility) */
  footVertex: Int32Array;
  off: Float64Array;
  gap: Float64Array;
  lo: Float64Array;
  hi: Float64Array;
  delta: Float64Array;
  flags: Uint16Array;
  /** the particle's height when the coarse-face corrections of the current phase began, and its ray-given bound */
  faceRef: Float64Array;
  loBase: Float64Array;
  /** visible skin vertices near the garment in this pose */
  skinNear: Uint32Array;
  /** consecutive solves each particle was in contact (for diagnostics of a pose sequence) */
  duration: Uint16Array;
  sweeps: number;
  rounds: number;
  converged: boolean;
  /** the last round of coarse-face corrections found nothing left to correct */
  settled: boolean;
  residual: number;
  /** the largest change of a bound in the current round of corrections, and in the last round run */
  pending: number;
  lastCorrection: number;
}

/** A garment as a solve left it, kept while the solver goes on to the next pose. */
const copy = (c: Cloth): Cloth => ({
  ...c,
  target: c.target.slice(),
  x: c.x.slice(),
  framed: c.framed.slice(),
  n: c.n.slice(),
  h0: c.h0.slice(),
  footVertex: c.footVertex.slice(),
  off: c.off.slice(),
  gap: c.gap.slice(),
  flags: c.flags.slice(),
});

/** A particle that may move less than this in a step of a motion does not move, m: a held pose moves by the last bits of its arithmetic. */
const STILL = 1e-9;
/**
 * Where a check still fails once what lies too deep in the body is out, the cloth near that place is placed another way, and
 * may move at least this far, one after the other, m: first no further than before, then past `capM` (4 mm) by as little as
 * lets the checks pass.
 */
const WIDER = [0, 0.005, 0.006, 0.007, 0.008, 0.012, Infinity];

/** What the solve of one pose leaves behind: enough to report it, and to blend it with the frames beside it. */
interface Solved {
  cloths: Cloth[];
  lift: Record<string, number>;
  projection?: ProjectionStats;
  ms: number;
}

/** The fit of a pose alone, as the frames of a motion around it read it: with its height fit, before the last step. */
interface Alone extends Solved {
  /** where the height fit has the particles, and what it says of them, per garment */
  fitted: Float64Array[];
  flags: Cloth['flags'][];
  /** the lowest each particle may stand over its own skin after the last step, per garment, m */
  low: Float64Array[];
}

/** A frame of a motion as it was placed, and what the next frame needs of it. */
interface Placed extends Solved {
  frame: number;
  body: Float64Array;
  /** what the blend of the height fits moves each particle by, per garment */
  smooth: Float64Array[];
}

/** The height of a particle over its own skin when it is at `x`. */
function heightAt(c: Cloth, x: ArrayLike<number>, i: number): number {
  let h = c.h0[i];
  for (let a = i * 3; a < i * 3 + 3; a++) h += (x[a] - c.target[a]) * c.n[a];
  return h;
}

export class GarmentFit {
  readonly options: FitOptions;
  private body: BodySurface;
  private bodyBind: Float64Array;
  private regionOfVertex: ArrayLike<number> | null;
  private sideOfVertex: ArrayLike<number> | null;
  /** the limb each body vertex belongs to (regions.ts) */
  private limbOf: ArrayLike<number> | null;
  private visible: Uint8Array;
  /** the visible skin that garments collide with: not the regions that the body contract masks */
  private contactSkin: Uint8Array;
  private params: RegionParams[];
  private defaults: RegionParams;
  private cloths: Cloth[] = [];
  private byId = new Map<string, Cloth>();
  private relations: LayerRelation[];
  private order: Cloth[];

  constructor(input: FitInput) {
    this.options = fitOptions(input.options);
    // the body's collision contract says how far another body part is looked for along a particle's line of travel
    // and whether it is looked for at all; explicit options (diagnosis and tests) come first
    if (input.options?.gapReach === undefined) this.options.gapReach = input.collision.marginM;
    if (!input.collision.swept && input.options?.enable?.gaps === undefined) this.options.enable.gaps = false;
    this.body = new BodySurface(input.body.tris, input.body.bind);
    this.bodyBind = Float64Array.from(input.body.bind);
    this.regionOfVertex = input.body.regions?.region ?? null;
    this.sideOfVertex = input.body.regions?.side ?? null;
    this.limbOf = input.body.regions ? limbs(input.body.regions) : null;
    const nb = input.body.bind.length / 3;
    this.visible = new Uint8Array(nb).fill(1);
    if (input.body.visible) for (let v = 0; v < nb; v++) this.visible[v] = input.body.visible[v] ? 1 : 0;
    this.params = BODY_REGIONS.map((r) => regionParams(input.collision, r));
    this.defaults = input.collision.defaults;
    this.contactSkin = this.visible.map((on, v) => (on && this.options.enable.body && this.paramsOf(v).enabled ? 1 : 0));
    this.relations = input.relations.filter((r) => r.collide);
    input.garments.forEach((g, index) => {
      const c = this.build(g, index);
      this.cloths.push(c);
      this.byId.set(g.id, c);
    });
    for (const r of this.relations) if (!this.byId.has(r.inner) || !this.byId.has(r.outer)) throw new Error(`garment fit: relation ${r.inner} under ${r.outer} names an unknown garment`);
    const known = input.order.filter((id) => this.byId.has(id));
    for (const g of input.garments) if (!known.includes(g.id)) known.push(g.id);
    this.order = known.map((id) => this.byId.get(id)!);
    let rank = 0;
    for (const c of this.order) if (c.solved) c.rank = ++rank;
  }

  private build(g: FitGarment, index: number): Cloth {
    const nv = g.bind.length / 3;
    if (g.tris.length % 3) throw new Error(`garment fit: ${g.id} has a triangle list of length ${g.tris.length}`);
    for (let i = 0; i < g.tris.length; i++) if (g.tris[i] >= nv) throw new Error(`garment fit: ${g.id} triangle ${Math.floor(i / 3)} names vertex ${g.tris[i]} of ${nv}`);
    const o = this.options;
    const edges = meshEdges(g.tris);
    const ne = edges.length / 2;
    // weight of an edge: the area it carries over its squared length (the same for any tessellation of a sheet)
    const area = new Float64Array(ne);
    const key = (a: number, b: number) => (a < b ? a * nv + b : b * nv + a);
    const edgeIndex = new Map<number, number>();
    for (let e = 0; e < ne; e++) edgeIndex.set(key(edges[e * 2], edges[e * 2 + 1]), e);
    const B = g.bind;
    for (let t = 0; t < g.tris.length / 3; t++) {
      const a = g.tris[t * 3],
        b = g.tris[t * 3 + 1],
        c = g.tris[t * 3 + 2];
      const ux = B[b * 3] - B[a * 3],
        uy = B[b * 3 + 1] - B[a * 3 + 1],
        uz = B[b * 3 + 2] - B[a * 3 + 2];
      const vx = B[c * 3] - B[a * 3],
        vy = B[c * 3 + 1] - B[a * 3 + 1],
        vz = B[c * 3 + 2] - B[a * 3 + 2];
      const A = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      for (const [p, q] of [
        [a, b],
        [b, c],
        [c, a],
      ] as const)
        area[edgeIndex.get(key(p, q))!] += A / 3;
    }
    const deg = new Uint32Array(nv + 1);
    for (let e = 0; e < ne; e++) {
      deg[edges[e * 2] + 1]++;
      deg[edges[e * 2 + 1] + 1]++;
    }
    for (let i = 0; i < nv; i++) deg[i + 1] += deg[i];
    const nbStart = Uint32Array.from(deg);
    const fill = Uint32Array.from(deg.subarray(0, nv));
    const nbr = new Uint32Array(ne * 2);
    const nbW = new Float64Array(ne * 2);
    const wsum = new Float64Array(nv);
    for (let e = 0; e < ne; e++) {
      const a = edges[e * 2],
        b = edges[e * 2 + 1];
      const L2 = (B[a * 3] - B[b * 3]) ** 2 + (B[a * 3 + 1] - B[b * 3 + 1]) ** 2 + (B[a * 3 + 2] - B[b * 3 + 2]) ** 2;
      const w = L2 > 1e-14 ? Math.max(area[e], 1e-12) / L2 : 0;
      nbr[fill[a]] = b;
      nbW[fill[a]++] = w;
      nbr[fill[b]] = a;
      nbW[fill[b]++] = w;
      wsum[a] += w;
      wsum[b] += w;
    }
    // a correction dies out over a length that grows with the bending stiffness (ℓ⁴ ∝ B): κ ∝ B^(−1/2)
    const ratio = Math.min(4, Math.max(0.25, Math.sqrt(o.spreadBendRefNm / Math.max(g.material.bendNm, 1e-9))));
    const kappa = new Float64Array(nv);
    for (let i = 0; i < nv; i++) kappa[i] = o.spread * ratio * wsum[i];
    const pinned = new Uint8Array(nv);
    if (g.pinned) for (let i = 0; i < g.pinned.length; i++) pinned[g.pinned[i]] = 1;
    const x = Float64Array.from(g.bind);
    const c: Cloth = {
      g,
      index,
      nv,
      solved: g.simulation === 'cloth',
      rank: 0,
      target: Float64Array.from(g.bind),
      x,
      bvh: new MeshBvh({ positions: x, tris: g.tris }),
      nbStart,
      nb: nbr,
      nbW,
      kappa,
      pinned,
      anchorTri: new Int32Array(nv).fill(-1),
      anchorBary: new Float64Array(nv * 3),
      anchorN: new Float64Array(nv * 3),
      framed: new Uint8Array(nv),
      foot: new Float64Array(nv * 3),
      n: new Float64Array(nv * 3),
      h0: new Float64Array(nv),
      footVertex: new Int32Array(nv).fill(-1),
      off: new Float64Array(nv),
      gap: new Float64Array(nv),
      lo: new Float64Array(nv),
      hi: new Float64Array(nv),
      delta: new Float64Array(nv),
      flags: new Uint16Array(nv),
      pending: 0,
      lastCorrection: 0,
      faceRef: new Float64Array(nv),
      loBase: new Float64Array(nv),
      skinNear: new Uint32Array(0),
      duration: new Uint16Array(nv),
      sweeps: 0,
      rounds: 0,
      converged: true,
      settled: true,
      residual: 0,
    };
    // the skin each particle lies over in the bind pose
    this.body.update(this.bodyBind);
    for (let i = 0; i < nv; i++) {
      const q = this.body.bvh.nearest(B[i * 3], B[i * 3 + 1], B[i * 3 + 2], o.ownReach);
      if (!q) continue;
      c.anchorTri[i] = q.tri;
      c.anchorBary.set(q.bary, i * 3);
    }
    return c;
  }

  /** Forget how long each contact has lasted (the start of a new pose sequence). */
  resetHistory(): void {
    for (const c of this.cloths) c.duration.fill(0);
  }

  /* ---------------------------------------------------------------- frames and bounds */

  /** what the body contract says of the region a body vertex belongs to */
  private paramsOf(v: number): RegionParams {
    return this.regionOfVertex ? this.params[this.regionOfVertex[v]] : this.defaults;
  }

  private own(c: Cloth, i: number, bv: number): boolean {
    const B = this.bodyBind,
      G = c.g.bind;
    const dx = B[bv * 3] - G[i * 3],
      dy = B[bv * 3 + 1] - G[i * 3 + 1],
      dz = B[bv * 3 + 2] - G[i * 3 + 2];
    const r = this.options.ownReach;
    if (dx * dx + dy * dy + dz * dz >= r * r) return false;
    const N = this.body.vertexNormals;
    return N[bv * 3] * c.anchorN[i * 3] + N[bv * 3 + 1] * c.anchorN[i * 3 + 1] + N[bv * 3 + 2] * c.anchorN[i * 3 + 2] > this.options.ownCos;
  }

  /**
   * Cloth of an armpit lies near the skin of two parts of the body, and either can be its own. Where one of them has come
   * through the particle (`q`, the nearest own skin) and the particle still stands over the other, the one it lies over in the
   * bind pose, that stays its skin: the part that came through is then what lies ahead of it. Taken for the skin under the
   * particle, it would throw the particle out by its nearest side, one way in one frame and the other in the next.
   */
  private overAnchor(c: Cloth, i: number, q: SurfaceHit): SurfaceHit | null {
    const limb = this.limbOf,
      T = this.body.mesh.tris;
    if (!limb || q.signed >= 0) return null;
    const anchor = limb[T[c.anchorTri[i] * 3]];
    if (limb[T[q.tri * 3]] === anchor) return null;
    const p = c.target.subarray(i * 3, i * 3 + 3);
    const over = this.body.signed(p[0], p[1], p[2], this.options.frameReach, (t) => limb[T[t * 3]] === anchor && this.own(c, i, T[t * 3]));
    if (!over) return null;
    // over it, not under it or beside its border: the nearest point is the one straight under the particle
    const up = [0, 1, 2].reduce((h, a) => h + (p[a] - over.point[a]) * over.normal[a], 0);
    return up > 0.9 * over.distance ? over : null;
  }

  /** Skin frames of a garment in the current pose, and the bounds the body alone puts on each particle. */
  private frames(c: Cloth): void {
    const o = this.options;
    const body = this.body;
    const T = body.mesh.tris;
    const N = body.vertexNormals;
    const ht = c.g.material.thicknessM / 2;
    const moving = this.order.filter((x) => x.solved).length;
    for (let i = 0; i < c.nv; i++) {
      c.framed[i] = 0;
      c.flags[i] = 0;
      c.delta[i] = 0;
      c.lo[i] = -Infinity;
      c.hi[i] = Infinity;
      c.gap[i] = Infinity;
      c.footVertex[i] = -1;
      const at = c.anchorTri[i];
      if (at < 0) continue;
      // the anchor skin's normal now
      let ax = 0,
        ay = 0,
        az = 0;
      for (let k = 0; k < 3; k++) {
        const v = T[at * 3 + k] * 3,
          w = c.anchorBary[i * 3 + k];
        ax += w * N[v];
        ay += w * N[v + 1];
        az += w * N[v + 2];
      }
      const al = Math.hypot(ax, ay, az) || 1;
      c.anchorN[i * 3] = ax / al;
      c.anchorN[i * 3 + 1] = ay / al;
      c.anchorN[i * 3 + 2] = az / al;
      const x = c.target[i * 3],
        y = c.target[i * 3 + 1],
        z = c.target[i * 3 + 2];
      const own = body.signed(x, y, z, o.frameReach, (t) => this.own(c, i, T[t * 3]));
      if (!own) continue;
      const q = this.overAnchor(c, i, own) ?? own;
      // the frame's normal: the skin's vertex normals at the foot point (continuous over the surface)
      let nx = 0,
        ny = 0,
        nz = 0;
      for (let k = 0; k < 3; k++) {
        const v = T[q.tri * 3 + k] * 3,
          w = q.bary[k];
        nx += w * N[v];
        ny += w * N[v + 1];
        nz += w * N[v + 2];
      }
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-9) continue;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      const kmax = q.bary[0] >= q.bary[1] && q.bary[0] >= q.bary[2] ? 0 : q.bary[1] >= q.bary[2] ? 1 : 2;
      const bv = T[q.tri * 3 + kmax];
      c.framed[i] = 1;
      c.foot.set(q.point, i * 3);
      c.n[i * 3] = nx;
      c.n[i * 3 + 1] = ny;
      c.n[i * 3 + 2] = nz;
      c.h0[i] = q.signed;
      c.footVertex[i] = bv;
      const p = this.paramsOf(bv);
      const off = p.skinOffsetM + ht + (this.visible[bv] ? p.renderSeparationM : 0);
      c.off[i] = off;
      if (!c.solved || c.pinned[i] || !o.enable.body || !p.enabled) continue;
      if (q.signed < -p.maxDepthM) {
        // deeper than this region allows a garment to be: not a contact of this skin but a mismatch of garment and body
        c.flags[i] |= F_DEEP;
        continue;
      }
      c.lo[i] = off;
      if (!o.enable.gaps) continue;
      // another part of the body straight ahead of this skin
      const hit = body.bvh.raycast(q.point[0] + nx * 1e-5, q.point[1] + ny * 1e-5, q.point[2] + nz * 1e-5, nx * o.gapReach, ny * o.gapReach, nz * o.gapReach);
      if (!hit) continue;
      // leaving a part on the way out: this skin is inside that part
      const overlap = nx * hit.normal[0] + ny * hit.normal[1] + nz * hit.normal[2] > 0;
      const gap = overlap ? 0 : hit.t * o.gapReach;
      c.gap[i] = gap;
      const hi = gap * o.gapShare - ht;
      if (overlap || hi < off) {
        // no room for a contact offset on both sides: the layers share what room there is, in order
        const at2 = (gap * c.rank) / (2 * moving + 1);
        c.lo[i] = c.hi[i] = at2;
        c.flags[i] |= overlap ? F_OVERLAP : F_CONFINED;
      } else {
        c.hi[i] = hi;
        if (q.signed > hi) c.flags[i] |= F_GAP;
      }
    }
  }

  /** Every crossing of a segment with a garment's surface, nearest first, as distances along it. */
  private cast(g: Cloth, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, len: number, accept: ((t: number) => boolean) | undefined, hits: number[], tris: number[]): void {
    hits.length = 0;
    tris.length = 0;
    let from = 0;
    for (let guard = 0; guard < 8 && from < len; guard++) {
      const l = len - from;
      const hit = g.bvh.raycast(ox + dx * from, oy + dy * from, oz + dz * from, dx * l, dy * l, dz * l, accept);
      if (!hit) break;
      from += hit.t * l;
      hits.push(from);
      tris.push(hit.tri);
      from += 1e-6;
    }
  }

  /**
   * Are two particles of two garments over the same skin: near each other in the bind pose and, in this pose, the
   * same way up? A sleeve and the side of a jacket meet in the armpit facing each other; their order is not a
   * matter of layers but of the room between arm and trunk, which the gap bound shares out.
   */
  private near(a: Cloth, i: number, b: Cloth, j: number): boolean {
    const A = a.g.bind,
      B = b.g.bind;
    const dx = A[i * 3] - B[j * 3],
      dy = A[i * 3 + 1] - B[j * 3 + 1],
      dz = A[i * 3 + 2] - B[j * 3 + 2];
    const r = this.options.ownReach;
    if (dx * dx + dy * dy + dz * dz >= r * r) return false;
    if (!a.framed[i] || !b.framed[j]) return false;
    return a.n[i * 3] * b.n[j * 3] + a.n[i * 3 + 1] * b.n[j * 3 + 1] + a.n[i * 3 + 2] * b.n[j * 3 + 2] > 0.5;
  }

  /**
   * Raise a particle's lower bound, but never above its upper bound: the room another body part leaves comes before
   * the order of the layers. What the outer layer cannot rise, the inner one gives (layerCeilings).
   */
  private raise(c: Cloth, i: number, to: number, flag: number): boolean {
    if (c.flags[i] & (F_CONFINED | F_OVERLAP)) return false;
    if (to > c.hi[i]) to = c.hi[i];
    if (to <= c.lo[i] + CORRECTION_TOL) return false;
    const moved = to - Math.max(c.lo[i], c.h0[i] + c.delta[i]);
    if (moved > c.pending) c.pending = moved;
    c.lo[i] = to;
    if (flag !== F_FACE) c.loBase[i] = to;
    c.flags[i] |= flag;
    return true;
  }

  /**
   * A coarse-face correction: raise by `by`, but to no more than `cap` above where the particle was before the face
   * corrections began (or above the bound its own ray gave it). A face straddles a vertex by the sagitta of its
   * chord, millimetres; a correction that keeps asking for more is not that case (two sheets that are not one above
   * the other, as under an arm), and following it would ratchet the cloth away from the body without end.
   */
  private raiseFace(c: Cloth, i: number, by: number, cap: number): boolean {
    const top = Math.max(c.faceRef[i], c.loBase[i]) + cap;
    let to = c.h0[i] + c.delta[i] + by;
    if (to > top) to = top;
    return this.raise(c, i, to, F_FACE);
  }

  /** The other way: lower a particle's upper bound by `by` from where the particle is, but never below its lower bound or its contact offset. */
  private lowerFace(c: Cloth, i: number, by: number): boolean {
    if (c.flags[i] & (F_CONFINED | F_OVERLAP)) return false;
    const h = c.h0[i] + c.delta[i];
    const to = Math.max(h - by, c.lo[i], c.off[i]);
    if (to >= c.hi[i] - CORRECTION_TOL) return false;
    const moved = Math.min(c.hi[i], h) - to;
    if (moved > c.pending) c.pending = moved;
    c.hi[i] = to;
    return true;
  }

  private gapOf(inner: Cloth, outer: Cloth, rel: LayerRelation): number {
    return (inner.g.material.thicknessM + outer.g.material.thicknessM) / 2 + rel.gapM;
  }

  private regionOk(rel: LayerRelation, c: Cloth, i: number): boolean {
    if (!rel.regions || !this.regionOfVertex) return true;
    const v = c.footVertex[i];
    return v >= 0 && rel.regions.includes(BODY_REGIONS[this.regionOfVertex[v]]);
  }

  /** Lower bounds of the outer garment's particles from the layer below, as it is now. */
  private layerBounds(rel: LayerRelation, share: number): boolean {
    const inner = this.byId.get(rel.inner)!,
      outer = this.byId.get(rel.outer)!;
    if (!outer.solved) return false;
    const gap = this.gapOf(inner, outer, rel);
    const reach = this.options.layerReach;
    const IT = inner.g.tris;
    const hits: number[] = [],
      tris: number[] = [];
    let any = false;
    for (let i = 0; i < outer.nv; i++) {
      if (!outer.framed[i] || outer.pinned[i] || !this.regionOk(rel, outer, i)) continue;
      const h = outer.h0[i] + outer.delta[i];
      const nx = outer.n[i * 3],
        ny = outer.n[i * 3 + 1],
        nz = outer.n[i * 3 + 2];
      const from = Math.max(Math.min(h, 0) - 0.002, -reach);
      const len = Math.max(h, 0) + reach - from;
      const ox = outer.foot[i * 3] + nx * from,
        oy = outer.foot[i * 3 + 1] + ny * from,
        oz = outer.foot[i * 3 + 2] + nz * from;
      this.cast(inner, ox, oy, oz, nx, ny, nz, len, (t) => this.near(outer, i, inner, IT[t * 3]), hits, tris);
      if (!hits.length) continue;
      const top = from + hits[hits.length - 1];
      const need = top + gap;
      if (need <= h) continue;
      if (this.raise(outer, i, h + (need - h) * share, F_LAYER)) any = true;
    }
    return any;
  }

  /** Upper bounds of the inner garment's particles from the layer above, as it is now (inner-yields, shared). */
  private layerCeilings(rel: LayerRelation): boolean {
    const inner = this.byId.get(rel.inner)!,
      outer = this.byId.get(rel.outer)!;
    if (!inner.solved) return false;
    const gap = this.gapOf(inner, outer, rel);
    const reach = this.options.layerReach;
    const OT = outer.g.tris;
    const hits: number[] = [],
      tris: number[] = [];
    let any = false;
    for (let i = 0; i < inner.nv; i++) {
      if (!inner.framed[i] || inner.pinned[i] || inner.flags[i] & (F_CONFINED | F_OVERLAP) || !this.regionOk(rel, inner, i)) continue;
      const h = inner.h0[i] + inner.delta[i];
      const nx = inner.n[i * 3],
        ny = inner.n[i * 3 + 1],
        nz = inner.n[i * 3 + 2];
      const from = Math.max(h - reach, 0);
      const len = h + gap - from;
      if (len <= 0) continue;
      this.cast(outer, inner.foot[i * 3] + nx * from, inner.foot[i * 3 + 1] + ny * from, inner.foot[i * 3 + 2] + nz * from, nx, ny, nz, len, (t) => this.near(inner, i, outer, OT[t * 3]), hits, tris);
      if (!hits.length) continue;
      const ceiling = Math.max(from + hits[0] - gap, inner.lo[i]);
      if (ceiling < inner.hi[i] - CORRECTION_TOL) {
        inner.hi[i] = ceiling;
        inner.flags[i] |= F_LAYER;
        any = true;
      }
    }
    return any;
  }

  /** Faces of the outer garment that straddle a particle of the layer below: raise their particles. */
  private layerFaces(rel: LayerRelation): boolean {
    const inner = this.byId.get(rel.inner)!,
      outer = this.byId.get(rel.outer)!;
    if (!outer.solved) return false;
    const gap = this.gapOf(inner, outer, rel);
    // a face straddles a vertex by the sagitta of its chord, millimetres; a deeper overlap is not this case
    const reach = this.options.layerPokeReach;
    const OT = outer.g.tris;
    const hits: number[] = [],
      tris: number[] = [];
    let any = false;
    for (let v = 0; v < inner.nv; v++) {
      if (!inner.framed[v] || !this.regionOk(rel, inner, v)) continue;
      const nx = inner.n[v * 3],
        ny = inner.n[v * 3 + 1],
        nz = inner.n[v * 3 + 2];
      const sx = inner.x[v * 3],
        sy = inner.x[v * 3 + 1],
        sz = inner.x[v * 3 + 2];
      const below = Math.min(Math.max(inner.h0[v] + inner.delta[v], 0), reach);
      this.cast(outer, sx - nx * below, sy - ny * below, sz - nz * below, nx, ny, nz, below + gap, (t) => this.near(inner, v, outer, OT[t * 3]), hits, tris);
      for (let j = 0; j < hits.length; j++) {
        // the face is at hits[j] − below above the inner particle and must be a gap above it
        const deficit = gap - (hits[j] - below);
        if (deficit <= CORRECTION_TOL) continue;
        for (let k = 0; k < 3; k++) {
          const i = OT[tris[j] * 3 + k];
          if (!outer.framed[i] || outer.pinned[i]) continue;
          // the same way up, or the two frames are not about the same surface
          const cos = outer.n[i * 3] * nx + outer.n[i * 3 + 1] * ny + outer.n[i * 3 + 2] * nz;
          if (cos < 0.5) continue;
          // the particle moves along its own frame; what counts is the rise along the inner particle's
          if (!this.raiseFace(outer, i, deficit / cos, reach + gap)) continue;
          outer.flags[i] |= F_OVER;
          any = true;
        }
      }
    }
    return any;
  }

  /** Visible skin vertices near a garment in this pose: the candidates for a vertex standing through a face. */
  private findSkinNear(c: Cloth): void {
    c.skinNear = new Uint32Array(0);
    if (!c.solved) return;
    const P = this.body.mesh.positions;
    const list: number[] = [];
    for (let v = 0; v < this.visible.length; v++) if (this.visible[v] && c.bvh.nearest(P[v * 3], P[v * 3 + 1], P[v * 3 + 2], 0.03)) list.push(v);
    c.skinNear = Uint32Array.from(list);
  }

  /**
   * A cloth face is coarser than the skin under it, so a visible skin vertex can stand through a face whose three
   * particles are all clear of the skin. Raise those particles by what is missing.
   */
  private skinFaces(c: Cloth): boolean {
    const P = this.body.mesh.positions;
    const N = this.body.vertexNormals;
    const T = c.g.tris;
    const ht = c.g.material.thicknessM / 2;
    let any = false;
    for (let j = 0; j < c.skinNear.length; j++) {
      const v = c.skinNear[j];
      const p = this.paramsOf(v);
      if (!p.enabled) continue;
      const sx = P[v * 3],
        sy = P[v * 3 + 1],
        sz = P[v * 3 + 2];
      const nx = N[v * 3],
        ny = N[v * 3 + 1],
        nz = N[v * 3 + 2];
      // the sheet over this skin: faces whose own skin faces the way this skin does
      const q = c.bvh.nearest(sx, sy, sz, this.options.pokeReach, (t) => {
        const i = T[t * 3];
        return c.framed[i] === 1 && c.n[i * 3] * nx + c.n[i * 3 + 1] * ny + c.n[i * 3 + 2] * nz > this.options.ownCos;
      });
      if (!q || q.lateral > this.options.edgeReach) continue;
      const hf = (q.point[0] - sx) * nx + (q.point[1] - sy) * ny + (q.point[2] - sz) * nz;
      const off = p.skinOffsetM + ht + p.renderSeparationM;
      const deficit = off - hf;
      if (deficit <= CORRECTION_TOL) continue;
      // The face rises at the vertex by the weighted rise of its particles. Those that cannot move (not their skin,
      // pinned, another way up, already at their ceiling) leave the others to do it all, or the correction would
      // shrink by the same factor every round and never end.
      let share = 0;
      const can = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        const i = T[q.tri * 3 + k];
        if (!c.framed[i] || c.pinned[i] || c.flags[i] & (F_CONFINED | F_OVERLAP) || !this.own(c, i, v)) continue;
        const cos = c.n[i * 3] * nx + c.n[i * 3 + 1] * ny + c.n[i * 3 + 2] * nz;
        if (cos < 0.08 || c.hi[i] - (c.h0[i] + c.delta[i]) <= CORRECTION_TOL) continue;
        can[k] = cos;
        share += q.bary[k] * cos;
      }
      if (share <= 0) continue;
      const by = deficit / Math.max(share, 0.25);
      for (let k = 0; k < 3; k++) {
        if (can[k] > 0 && this.raiseFace(c, T[q.tri * 3 + k], by, this.options.faceRiseM)) any = true;
      }
    }
    return any;
  }

  /**
   * The same for a worn rigid part: a corner of it can stand through a face whose particles are all beside the part.
   * Where the garment passes over the part, raise the face's particles until the corner is under it by the clearance;
   * where the part is worn over the garment, lower them until the corner is over it, as far as the body leaves room.
   */
  private partFaces(c: Cloth): boolean {
    const T = c.g.tris;
    const ht = c.g.material.thicknessM / 2;
    let any = false;
    for (const col of this.covered) {
      const up = col.under.includes(c.g.id) ? -1 : 1;
      const P = col.positions;
      for (let v = 0; v < P.length; v += 3) {
        const q = c.bvh.nearest(P[v], P[v + 1], P[v + 2], this.options.pokeReach, (t) => c.framed[T[t * 3]] === 1);
        if (!q || q.lateral > this.options.edgeReach) continue;
        // on the side of the face the corner stands, not along the particles' skin: past a hem the nearest face can lean
        // away from the skin, and a corner that is clear of the cloth is under it when seen along the skin's normal
        const deficit = col.clearanceM + ht + up * q.signed;
        if (deficit <= CORRECTION_TOL) continue;
        let share = 0;
        const can = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          const i = T[q.tri * 3 + k];
          const h = c.h0[i] + c.delta[i];
          if (!c.framed[i] || c.pinned[i] || !((up > 0 ? c.hi[i] - h : h - Math.max(c.lo[i], c.off[i])) > CORRECTION_TOL)) continue;
          // the particle moves along its own frame; what counts is the way it makes along the face's normal
          const cos = c.n[i * 3] * q.normal[0] + c.n[i * 3 + 1] * q.normal[1] + c.n[i * 3 + 2] * q.normal[2];
          if (cos <= 0) continue;
          can[k] = cos;
          share += q.bary[k] * cos;
        }
        if (share <= 0) continue;
        const by = deficit / Math.max(share, 0.25);
        for (let k = 0; k < 3; k++) {
          const i = T[q.tri * 3 + k];
          if (can[k] <= 0 || !(up > 0 ? this.raiseFace(c, i, by, this.options.pokeReach) : this.lowerFace(c, i, by))) continue;
          // a lowered particle is not held in the last step: where its face now cuts the skin beside the part, the skin comes first
          c.flags[i] |= up > 0 ? F_EQUIP : F_PRESSED;
          any = true;
        }
      }
    }
    return any;
  }

  /** Bounds from the rigid parts worn on the body. */
  private equipment(c: Cloth, colliders: Array<{ col: FitCollider; bvh: MeshBvh }>, lift: Record<string, number>): void {
    if (!c.solved || !colliders.length) return;
    const reach = this.options.gapReach;
    const ht = c.g.material.thicknessM / 2;
    for (const { col, bvh } of colliders) {
      for (let i = 0; i < c.nv; i++) {
        if (!c.framed[i] || c.pinned[i]) continue;
        const nx = c.n[i * 3],
          ny = c.n[i * 3 + 1],
          nz = c.n[i * 3 + 2];
        const ox = c.foot[i * 3],
          oy = c.foot[i * 3 + 1],
          oz = c.foot[i * 3 + 2];
        let first = Infinity,
          last = -1,
          from = 0;
        for (let guard = 0; guard < 8 && from < reach; guard++) {
          const l = reach - from;
          const hit = bvh.raycast(ox + nx * from, oy + ny * from, oz + nz * from, nx * l, ny * l, nz * l);
          if (!hit) break;
          from += hit.t * l;
          if (first === Infinity) {
            first = from;
            // leaving the part at the first crossing: the part reaches into the skin here, it starts below it
            if (nx * hit.normal[0] + ny * hit.normal[1] + nz * hit.normal[2] > 0) first = -(bvh.raycast(ox, oy, oz, -nx * reach, -ny * reach, -nz * reach)?.t ?? 0) * reach;
          }
          last = from;
          from += 1e-6;
        }
        if (first === Infinity) continue;
        if (!col.under.includes(c.g.id)) {
          this.raise(c, i, last + col.clearanceM + ht, F_EQUIP);
        } else {
          const ceiling = first - col.clearanceM - ht;
          const floor = Number.isFinite(c.lo[i]) ? c.lo[i] : c.off[i];
          if (ceiling < floor) {
            lift[col.id] = Math.max(lift[col.id] ?? 0, floor - ceiling);
            if (!(c.flags[i] & (F_CONFINED | F_OVERLAP))) c.hi[i] = Math.min(c.hi[i], floor);
          } else if (!(c.flags[i] & (F_CONFINED | F_OVERLAP))) c.hi[i] = Math.min(c.hi[i], ceiling);
          c.flags[i] |= F_EQUIP;
        }
      }
    }
  }

  /* ---------------------------------------------------------------- relaxation */

  /** Projected Gauss–Seidel on the heights of one garment: the minimum of the spread energy inside the bounds. */
  private relax(c: Cloth): void {
    const o = this.options;
    const md = c.g.maxDistanceM;
    const lo = new Float64Array(c.nv),
      hi = new Float64Array(c.nv);
    const free = new Uint8Array(c.nv);
    for (let i = 0; i < c.nv; i++) {
      if (!c.framed[i] || c.pinned[i]) continue;
      free[i] = 1;
      let a = c.lo[i] - c.h0[i],
        b = c.hi[i] - c.h0[i];
      if (b < a) b = a;
      // the garment's largest distance from its skinned shape cuts both
      if (a > md) {
        a = md;
        c.flags[i] |= F_MAXD;
      }
      if (b < -md) {
        b = -md;
        c.flags[i] |= F_MAXD;
      }
      lo[i] = a;
      hi[i] = Math.max(a, Math.min(b, md));
      c.delta[i] = Math.min(Math.max(c.delta[i], lo[i]), hi[i]);
    }
    let sweeps = 0;
    let residual = Infinity;
    while (sweeps < o.maxSweeps) {
      residual = 0;
      const forward = sweeps % 2 === 0;
      for (let s = 0; s < c.nv; s++) {
        const i = forward ? s : c.nv - 1 - s;
        if (!free[i]) continue;
        let num = 0,
          den = c.kappa[i];
        for (let p = c.nbStart[i]; p < c.nbStart[i + 1]; p++) {
          const w = c.nbW[p];
          num += w * c.delta[c.nb[p]];
          den += w;
        }
        if (den <= 0) continue;
        let d = num / den;
        if (d < lo[i]) d = lo[i];
        else if (d > hi[i]) d = hi[i];
        const ch = Math.abs(d - c.delta[i]);
        if (ch > residual) residual = ch;
        c.delta[i] = d;
      }
      sweeps++;
      if (residual < o.tolerance) break;
    }
    c.sweeps += sweeps;
    c.residual = residual;
    c.converged = residual < o.tolerance;
    for (let i = 0; i < c.nv; i++) {
      if (!free[i]) continue;
      const d = c.delta[i];
      c.x[i * 3] = c.target[i * 3] + c.n[i * 3] * d;
      c.x[i * 3 + 1] = c.target[i * 3 + 1] + c.n[i * 3 + 1] * d;
      c.x[i * 3 + 2] = c.target[i * 3 + 2] + c.n[i * 3 + 2] * d;
    }
    c.bvh.refit();
  }

  /**
   * Solve one garment against the body and the layers below it, with the coarse-face corrections. First the body
   * alone, so that the room between body parts is settled before any layer asks for more; then the layers. Every
   * correction only tightens a bound (a lower one rises, never above the upper one; an upper one falls, never below
   * the lower one), so the rounds end.
   */
  private settle(c: Cloth, share: (rel: LayerRelation) => number): void {
    const o = this.options;
    const below = o.enable.layers ? this.relations.filter((r) => r.outer === c.g.id) : [];
    const body = () => {
      let any = false;
      if (o.enable.faces && o.enable.body) {
        if (this.skinFaces(c)) any = true;
      }
      if (o.enable.faces && o.enable.equipment && this.covered.length && this.partFaces(c)) any = true;
      return any;
    };
    const layers = () => {
      let any = false;
      for (const r of below) if (share(r) > 0 && this.layerBounds(r, share(r))) any = true;
      if (o.enable.faces) for (const r of below) if (share(r) >= 1 && this.layerFaces(r)) any = true;
      return any;
    };
    this.relax(c);
    const mark = () => {
      for (let i = 0; i < c.nv; i++) {
        c.faceRef[i] = c.h0[i] + c.delta[i];
        c.loBase[i] = c.lo[i];
      }
    };
    mark();
    const rounds = (step: () => boolean) => {
      c.settled = false;
      for (let round = 0; round < o.maxRounds; round++) {
        c.pending = 0;
        const any = step();
        c.lastCorrection = c.pending;
        if (!any) {
          c.settled = true;
          return;
        }
        c.rounds++;
        this.relax(c);
        if (c.pending <= o.settleToleranceM) {
          c.settled = true;
          return;
        }
      }
    };
    rounds(body);
    if (!below.length) return;
    mark();
    rounds(() => {
      const a = layers();
      const b = body();
      return a || b;
    });
  }

  /** the rigid parts of the pose being solved */
  private covered: FitCollider[] = [];

  /* ---------------------------------------------------------------- public */

  /**
   * Fit the garments to one pose. `bodyPose` and `targets` are the skinned positions of the body and of every
   * garment in that pose; `colliders` the rigid parts worn in it.
   */
  solve(bodyPose: ArrayLike<number>, targets: Record<string, ArrayLike<number>>, colliders: FitCollider[] = []): FitResult {
    return this.result(this.run(bodyPose, targets, colliders));
  }

  /**
   * The solver of a motion: the result of a frame of it. Every pose has its own best fit, and those of two close poses can
   * be far apart (a fold that the arm pushes out or lets go; which of many states the last step ends in), which shows as a
   * pop. So a frame is placed from the frame before it:
   *
   *  - where the cloth is going is the blend in time (core/key-blend.ts) of the fits of the frames around it, each alone:
   *    what is blended is how far a particle was moved from its skinned position;
   *  - the skin takes the cloth along: a particle starts from where the frame before had it, turned with what is near it. How
   *    far it gets from there in one frame is limited by what moves near it against the rest (`motionStep`), so cloth on a
   *    held pose is held, whatever the last bits of the pose do and wherever the figure or the limb goes. Further than that
   *    it goes only as far as the blend of the height fits changes: they follow the pose far more steadily than what the last
   *    step (project.ts) ends in;
   *  - the last step corrects what is left in the skin or across it, within the same limit. Skin that moves faster than the
   *    cloth may (thighs that pass each other) can take a particle in too deep all the same: that one alone comes out, as far
   *    as it takes. What the checks allow is left as the blend has it, for corrections that no check asks for change from
   *    frame to frame. Only where a check then still fails, the cloth near that place (`nearM`) is placed another way: towards
   *    the fit of its own pose, which can lie on the other side of a fold, or towards that of the pose after or before it,
   *    which can pass where its own does not. There it may move further, step by step, until no check fails; and where no way
   *    passes, all stay within their limits, and the check says so.
   *
   * The first frame is corrected from the blend without a limit. A frame therefore depends on the whole motion before it
   * and the few frames after it that the blend reads, and on nothing else: not on the frames asked for before. The frames
   * between the last one asked for and this one are placed on the way. The sweeps and rounds of the result are those of
   * the frame's own height fit, and it has converged and settled when every height fit of its blend has.
   */
  motion(m: FitMotion): (frame: number) => FitResult {
    const spacing = this.options.motionSpacing;
    const alone = new Map<number, Alone>();
    let last: Placed | undefined;
    const place = (frame: number, before?: Placed): Placed => {
      const frames = keySupport(m, frame, spacing).map((k) => k.frame);
      for (const f of alone.keys()) if (!frames.includes(f)) alone.delete(f);
      for (const f of frames) {
        if (alone.has(f)) continue;
        const pose = m.at(f);
        const r = this.run(pose.body, pose.targets, pose.colliders);
        alone.set(f, { ...r, cloths: r.cloths.map(copy) });
      }
      const own = alone.get(frame)!;
      const blend = (of: (s: Alone) => Float64Array) => blendKeys({ first: m.first, last: m.last, at: (f) => of(alone.get(f)!) }, frame, spacing);
      const moved = (at: (s: Alone, i: number) => Float64Array) => own.cloths.map((_, i) => blend((s) => at(s, i).map((v, k) => v - s.cloths[i].target[k])));
      const smooth = moved((s, i) => s.fitted[i]);
      const body = Float64Array.from(m.at(frame).body);
      const projection = this.follow(
        body,
        own,
        [frame + 1, frame - 1].flatMap((f) => alone.get(f) ?? []),
        moved((s, i) => s.cloths[i].x),
        smooth,
        before,
      );
      const parts = [...new Set(frames.flatMap((f) => Object.keys(alone.get(f)!.lift)))].sort();
      const lift = blend((s) => Float64Array.from(parts, (id) => s.lift[id] ?? 0));
      return {
        frame,
        body,
        smooth,
        cloths: this.cloths.map((c, i) => ({
          ...copy(c),
          converged: frames.every((f) => alone.get(f)!.cloths[i].converged),
          settled: frames.every((f) => alone.get(f)!.cloths[i].settled),
          lastCorrection: Math.max(...frames.map((f) => alone.get(f)!.cloths[i].lastCorrection)),
        })),
        lift: Object.fromEntries(parts.map((id, i) => [id, lift[i]])),
        projection,
        ms: 0,
      };
    };
    return (frame) => {
      const t0 = performance.now();
      if (!Number.isInteger(frame) || frame < m.first || frame > m.last) throw new Error(`garment fit: the motion has the frames ${m.first}..${m.last}, not ${frame}`);
      if (last && last.frame > frame) last = undefined;
      while (!last || last.frame < frame) last = place(last ? last.frame + 1 : m.first, last);
      // the solver may have been used for another pose since this frame was placed
      this.body.update(last.body);
      return this.result({ ...last, ms: performance.now() - t0 }, true);
    };
  }

  /**
   * For each particle of each garment, on the way from the frame `before` to this one: where the skin near it takes it, and
   * how far from there it may be put, m.
   */
  private carried(body: Float64Array, own: Cloth[], smooth: Float64Array[], before: Placed): { at: Float64Array[]; steps: Float64Array[] } {
    const { share, fitShare, nearM, capM } = this.options.motionStep;
    const all = (skin: Float64Array, cloths: Cloth[]) => {
      const out = new Float64Array(skin.length + cloths.reduce((n, c) => n + c.target.length, 0));
      out.set(skin);
      let to = skin.length;
      for (const c of cloths) {
        out.set(c.target, to);
        to += c.target.length;
      }
      return out;
    };
    const near = nearMotion(all(before.body, before.cloths), all(body, own), nearM, body.length / 3);
    const at: Float64Array[] = [],
      steps: Float64Array[] = [];
    let first = 0;
    own.forEach((c, k) => {
      const old = before.cloths[k];
      const x = new Float64Array(c.nv * 3),
        step = new Float64Array(c.nv);
      for (let i = 0; i < c.nv; i++) {
        const q = i * 3,
          r = (first + i) * 9;
        let changed = 0;
        for (let a = 0; a < 3; a++) {
          const turned = (of: (m: number) => number) => near.turns[r + a * 3] * of(q) + near.turns[r + a * 3 + 1] * of(q + 1) + near.turns[r + a * 3 + 2] * of(q + 2);
          const off = turned((m) => old.x[m] - old.target[m]);
          // the same place, to the bit, where neither the skinned position nor the way from it changes
          x[q + a] = c.target[q + a] === old.target[q + a] && off === old.x[q + a] - old.target[q + a] ? old.x[q + a] : c.target[q + a] + off;
          changed += (smooth[k][q + a] - turned((m) => before.smooth[k][m])) ** 2;
        }
        const moves = near.moves[first + i];
        const s = Math.min(capM, Math.max(share * moves, Math.min(fitShare * moves, Math.sqrt(changed))));
        step[i] = s < STILL ? 0 : s;
      }
      first += c.nv;
      at.push(x);
      steps.push(step);
    });
    return { at, steps };
  }

  /**
   * Put the cloths of the solver where a frame of a motion has them (`motion`): moved by `aim` from their skinned
   * positions, as near to it as the frame before lets them, and corrected; the report of the last step. `beside`: the fits of
   * the frames next to it.
   */
  private follow(body: Float64Array, own: Alone, beside: Alone[], aim: Float64Array[], smooth: Float64Array[], before?: Placed): ProjectionStats | undefined {
    const { low } = own;
    this.body.update(body);
    this.cloths.forEach((c, k) => {
      const s = own.cloths[k];
      for (const f of ['target', 'framed', 'n', 'h0', 'footVertex', 'off', 'gap'] as const) c[f].set(s[f]);
      Object.assign(c, { sweeps: s.sweeps, rounds: s.rounds, residual: s.residual, lastCorrection: s.lastCorrection });
    });
    const put = (x: ArrayLike<number>[], marks: Cloth['flags'][]) =>
      this.cloths.forEach((c, k) => {
        c.x.set(x[k]);
        c.flags.set(marks[k]);
        c.bvh.refit();
      });
    // where the blend has each particle: the fit of its own pose, to the bit, where all of them agree
    const goal = own.cloths.map((s, k) => s.x.map((x, a) => (aim[k][a] === x - s.target[a] ? x : s.target[a] + aim[k][a])));
    const way = before && this.carried(body, own.cloths, smooth, before);
    // the lowest each particle may stand over its own skin in this frame: at its offset, or as its own last step has it, under
    // that skin between two parts of the body
    const height = own.cloths.map((s, k) => low[k].map((_, i) => heightAt(this.cloths[k], s.x, i)));
    const least = height.map((of, k) => of.map((h, i) => Math.min(h, this.cloths[k].off[i])));
    const under = height.map((of, k) => Uint8Array.from(of, (h, i) => (h < low[k][i] ? 1 : 0)));
    // on the way to `to`: no further than `within` from where the skin has taken it, and over its skin as this pose allows. A
    // particle that is `out` goes as much further as it takes to come up to where the last step may leave one
    const start = (to: Float64Array[], within?: Float64Array[], out?: Uint8Array[]) => {
      put(to, own.flags);
      this.cloths.forEach((c, k) => {
        for (let i = 0; i < c.nv; i++) {
          const q = i * 3;
          const hold = (free: boolean) => {
            if (!way || !within) return;
            const at = way.at[k];
            const long = Math.hypot(c.x[q] - at[q], c.x[q + 1] - at[q + 1], c.x[q + 2] - at[q + 2]);
            if (free) within[k][i] = Math.max(within[k][i], long);
            else if (long - within[k][i] > STILL) for (let a = q; a < q + 3; a++) c.x[a] = at[a] + ((c.x[a] - at[a]) * within[k][i]) / long;
          };
          const raise = (height: number, free: boolean) => {
            const up = height - heightAt(c, c.x, i);
            if (up <= 0) return;
            for (let a = 0; a < 3; a++) c.x[q + a] += c.n[q + a] * up;
            hold(free);
          };
          hold(false);
          if (!c.solved || !c.framed[i] || c.pinned[i] || c.flags[i] & F_EQUIP) continue;
          raise(least[k][i], false);
          if (out?.[k][i]) raise(Math.min(least[k][i], low[k][i]), true);
        }
        c.bvh.refit();
      });
    };
    if (!before || !way) {
      start(goal);
      return this.project(low, { under });
    }
    const { at, steps } = way;
    // a held pose keeps the frame before it
    if (steps.every((of) => of.every((step) => step === 0))) {
      put(
        at,
        before.cloths.map((c) => c.flags),
      );
      return before.projection;
    }
    const [deep, out, failed, here] = [0, 1, 2, 3].map(() => this.cloths.map((c) => new Uint8Array(c.nv)));
    const { nearM } = this.options.motionStep;
    const attempt = (to: Float64Array[], atLeast = 0, wide = false) => {
      const within = steps.map((of, k) => of.map((step, i) => (here[k][i] ? Math.max(step, atLeast) : step)));
      start(to, within, out);
      const stats = this.project(low, { under, near: { at, within }, deep, failed, wide });
      deep.forEach((of, k) => of.forEach((is, i) => is && (out[k][i] = 1)));
      // the cloth near a place where a check fails
      const places = this.cloths.flatMap((c, k) => Array.from(failed[k]).flatMap((is, i) => (is ? [Array.from(c.x.subarray(i * 3, i * 3 + 3))] : [])));
      this.cloths.forEach((c, k) => {
        for (let i = 0; i < c.nv; i++) here[k][i] ||= places.some((p) => Math.hypot(c.x[i * 3] - p[0], c.x[i * 3 + 1] - p[1], c.x[i * 3 + 2] - p[2]) < nearM) ? 1 : 0;
      });
      return stats;
    };
    const near = attempt(goal);
    if (!near?.failing) return near;
    const nearest = this.cloths.map(copy);
    if (out.some((of) => of.includes(1))) {
      const stats = attempt(goal);
      if (!stats?.failing) return stats;
    }
    const others = [own.cloths.map((c) => c.x), ...beside.map((s) => s.cloths.map((c, k) => c.x.map((x, a) => x - c.target[a] + own.cloths[k].target[a])))];
    for (const wide of WIDER)
      for (const other of others) {
        const to = goal.map((of, k) => of.map((v, a) => (here[k][Math.floor(a / 3)] ? other[k][a] : v)));
        const stats = attempt(to, wide, true);
        if (!stats?.failing) return stats;
      }
    // no way passes
    put(
      nearest.map((c) => c.x),
      nearest.map((c) => c.flags),
    );
    return near;
  }

  /** The lowest each particle may stand over its own skin after the last step, m: where the height fit had it, or a little under its offset. */
  private lowest(c: Cloth, x: ArrayLike<number>): Float64Array {
    return Float64Array.from({ length: c.nv }, (_, i) => Math.min(heightAt(c, x, i), c.off[i] - this.options.projection.underOffsetM));
  }

  private run(bodyPose: ArrayLike<number>, targets: Record<string, ArrayLike<number>>, colliders: FitCollider[] = []): Alone {
    const r = this.heights(bodyPose, targets, colliders);
    const t0 = performance.now();
    const [fitted, flags] = [this.cloths.map((c) => c.x.slice()), this.cloths.map((c) => c.flags.slice())];
    const low = this.cloths.map((c) => this.lowest(c, c.x));
    const projection = this.project(low);
    return { ...r, projection, fitted, flags, low, ms: r.ms + performance.now() - t0 };
  }

  /** The fit without its last step: one height per particle. */
  private heights(bodyPose: ArrayLike<number>, targets: Record<string, ArrayLike<number>>, colliders: FitCollider[] = []): Solved {
    const t0 = performance.now();
    const o = this.options;
    this.body.update(bodyPose);
    for (const c of this.cloths) {
      const t = targets[c.g.id];
      if (!t) throw new Error(`garment fit: no target positions for ${c.g.id}`);
      if (t.length !== c.nv * 3) throw new Error(`garment fit: ${c.g.id} has ${c.nv} particles, target has ${t.length / 3}`);
      c.target.set(t);
      c.x.set(t);
      c.bvh.refit();
      c.sweeps = 0;
      c.rounds = 0;
      c.converged = true;
      c.settled = true;
      c.residual = 0;
      c.lastCorrection = 0;
      this.frames(c);
      this.findSkinNear(c);
    }
    const lift: Record<string, number> = {};
    this.covered = o.enable.equipment ? colliders : [];
    if (o.enable.equipment && colliders.length) {
      const cols = colliders.map((col) => ({ col, bvh: new MeshBvh({ positions: col.positions, tris: col.tris }) }));
      for (const c of this.cloths) this.equipment(c, cols, lift);
    }
    // what part of an overlap the outer layer takes in the first pass
    const first = (r: LayerRelation) => (r.priority === 'outer-yields' ? 1 : r.priority === 'shared' ? 0.5 : 0);
    for (const c of this.order) if (c.solved) this.settle(c, first);
    if (o.enable.layers) {
      // where an outer layer could not rise (no room, or it does not have priority), the layer below gives way as
      // far as the body lets it, outermost first
      const ceilings = () => {
        for (let k = this.order.length - 1; k >= 0; k--) {
          const c = this.order[k];
          if (!c.solved) continue;
          let any = false;
          for (const r of this.relations) if (r.inner === c.g.id && this.layerCeilings(r)) any = true;
          if (any) this.relax(c);
        }
      };
      ceilings();
      if (this.relations.some((r) => r.priority !== 'outer-yields')) {
        // and the outer layers take what is left
        for (const c of this.order) if (c.solved) this.settle(c, () => 1);
        ceilings();
      }
    }
    return { cloths: this.cloths, lift, ms: performance.now() - t0 };
  }

  /** What the projection may correct of what a garment covers: only contacts that the contracts and the options leave on. */
  private contactCover(c: Cloth): GarmentCover | undefined {
    if (!c.g.cover) return undefined;
    const garments: Record<string, number[]> = {};
    for (const r of this.options.enable.layers ? this.relations : []) {
      const under = r.outer === c.g.id ? c.g.cover.garments?.[r.inner] : undefined;
      if (under) garments[r.inner] = Array.from(under).filter((v) => this.regionOk(r, this.byId.get(r.inner)!, v));
    }
    return { skin: c.g.cover.skin, garments };
  }

  /**
   * The last step: what a height cannot clear (project.ts). Particles that a rigid part holds keep their place. `low` and
   * what a frame of a `motion` adds per garment, in the order of `cloths`.
   */
  private project(
    low: Float64Array[],
    motion?: { under: Uint8Array[]; near?: { at: Float64Array[]; within: Float64Array[] }; deep?: Uint8Array[]; failed?: Uint8Array[]; wide?: boolean },
  ): ProjectionStats | undefined {
    if (this.options.projection.rounds <= 0 || !this.order.some((c) => c.solved && c.g.cover)) return undefined;
    const { near, deep, failed } = motion ?? {};
    const overlap = this.order.map((c) => motion?.under[c.index].slice() ?? new Uint8Array(c.nv));
    const stats = projectGarments(
      this.order.map((c, k) => ({
        id: c.g.id,
        solved: c.solved,
        tris: c.g.tris,
        x: c.x,
        bvh: c.bvh,
        target: c.target,
        maxDistanceM: c.g.maxDistanceM,
        nbStart: c.nbStart,
        nb: c.nb,
        nbW: c.nbW,
        kappa: c.kappa,
        held: c.flags.map((f, i) => (c.pinned[i] || f & F_EQUIP ? 1 : 0)),
        low: low[c.index],
        overlap: overlap[k],
        framed: c.framed,
        n: c.n,
        h0: c.h0,
        cover: this.contactCover(c),
        deep: deep?.[c.index],
        failed: failed?.[c.index],
        near: near && { at: near.at[c.index], within: near.within[c.index] },
      })),
      this.body,
      this.contactSkin,
      this.options.projection,
      motion ? 'passing' : 'best',
      motion?.wide,
    );
    this.order.forEach((c, k) => overlap[k].forEach((on, i) => on && (c.flags[i] |= F_OVERLAP)));
    return stats;
  }

  /** `motion`: a frame of a motion, which does not know which frames were asked for before it. */
  private result({ cloths, lift, projection, ms }: Solved, motion = false): FitResult {
    const positions: Record<string, Float64Array> = {};
    const garments: Record<string, FitGarmentStats> = {};
    const diagnostics: ContactDiagnostic[] = [];
    let converged = true,
      sweeps = 0,
      particles = 0,
      contacts = 0;
    for (const c of cloths) {
      positions[c.g.id] = Float64Array.from(c.x);
      const s: FitGarmentStats = {
        particles: c.nv,
        framed: 0,
        insideBefore: 0,
        maxDepthBeforeM: 0,
        insideAfter: 0,
        maxDepthAfterM: 0,
        gapLimited: 0,
        confined: 0,
        bodyOverlap: 0,
        raisedByLayer: 0,
        raisedByFace: 0,
        raisedByEquipment: 0,
        cutAtMaxDistance: 0,
        movedParticles: 0,
        maxDisplacementM: 0,
        meanDisplacementM: 0,
        maxStrain: 0,
        p95Strain: 0,
        meanStrain: 0,
        sweeps: c.sweeps,
        rounds: c.rounds,
        converged: c.converged,
        settled: c.settled,
        lastCorrectionM: c.lastCorrection,
        residualM: c.residual,
      };
      let sum = 0;
      for (let i = 0; i < c.nv; i++) {
        if (!c.framed[i]) continue;
        s.framed++;
        const f = c.flags[i];
        const before = c.off[i] - c.h0[i];
        // the height above the own skin, and how far the particle is from its skinned position: the last step also
        // moves particles sideways
        const mx = c.x[i * 3] - c.target[i * 3],
          my = c.x[i * 3 + 1] - c.target[i * 3 + 1],
          mz = c.x[i * 3 + 2] - c.target[i * 3 + 2];
        const d = c.solved ? mx * c.n[i * 3] + my * c.n[i * 3 + 1] + mz * c.n[i * 3 + 2] : 0;
        // deeper than the last step leaves a particle under its own skin, it may have come from beside it
        const under = c.off[i] - (c.h0[i] + d);
        const after =
          under > this.options.projection.toleranceM && !(f & (F_OVERLAP | F_CONFINED | F_DEEP)) && c.solved
            ? depthInside(this.body, c.x.subarray(i * 3, i * 3 + 3), c.n.subarray(i * 3, i * 3 + 3), c.off[i], under)
            : under;
        const v = c.footVertex[i];
        const p = this.paramsOf(v);
        const counts = p.enabled;
        if (counts && before > 1e-7) {
          s.insideBefore++;
          if (before > s.maxDepthBeforeM) s.maxDepthBeforeM = before;
        }
        if (counts && after > 1e-7) {
          s.insideAfter++;
          if (after > s.maxDepthAfterM) s.maxDepthAfterM = after;
        }
        if (f & F_GAP) s.gapLimited++;
        if (f & F_CONFINED) s.confined++;
        if (f & F_OVERLAP) s.bodyOverlap++;
        if (f & F_LAYER) s.raisedByLayer++;
        if (f & F_FACE) s.raisedByFace++;
        if (f & (F_EQUIP | F_PRESSED)) s.raisedByEquipment++;
        if (f & F_MAXD) s.cutAtMaxDistance++;
        const ad = Math.hypot(mx, my, mz);
        sum += ad;
        if (ad > 1e-4) s.movedParticles++;
        if (ad > s.maxDisplacementM) s.maxDisplacementM = ad;
        const touched = (counts && before > 1e-7) || (f & (F_GAP | F_CONFINED | F_OVERLAP | F_LAYER | F_FACE | F_EQUIP | F_PRESSED | F_DEEP)) !== 0;
        if (!motion) c.duration[i] = touched ? Math.min(c.duration[i] + 1, 65535) : 0;
        if (!touched) continue;
        contacts++;
        let unresolved: ContactDiagnostic['unresolved'];
        if (f & F_OVERLAP) unresolved = 'body-overlap';
        else if (f & F_CONFINED) unresolved = 'confined';
        else if (f & F_DEEP) unresolved = 'body-overlap';
        else if (!p.enabled) unresolved = 'masked';
        else if (after > 1e-7) unresolved = f & F_MAXD ? 'max-distance' : c.solved ? 'pinched' : 'rigid';
        const ht = c.g.material.thicknessM / 2;
        diagnostics.push({
          position: [c.x[i * 3], c.x[i * 3 + 1], c.x[i * 3 + 2]],
          kind: f & (F_EQUIP | F_PRESSED) ? 'equipment' : f & (F_LAYER | F_OVER) && before <= 1e-7 ? 'layer' : f & F_GAP && before <= 1e-7 ? 'skin-over-garment' : 'body-garment',
          garment: c.g.id,
          ...(this.regionOfVertex ? { bodyRegion: BODY_REGIONS[this.regionOfVertex[v]] as BodyRegion } : {}),
          ...(this.sideOfVertex ? { side: sideName(this.sideOfVertex[v]) } : {}),
          normal: [c.n[i * 3], c.n[i * 3 + 1], c.n[i * 3 + 2]],
          depthBeforeM: Math.max(0, before),
          depthAfterM: Math.max(0, after),
          ...(Number.isFinite(c.gap[i]) ? { gapM: c.gap[i] } : {}),
          durationSteps: motion ? 1 : c.duration[i],
          intentional: p.intentionalContact && before <= p.skinOffsetM + ht,
          exceedsTolerance: after > 0.002,
          ...(unresolved ? { unresolved } : {}),
        });
      }
      s.meanDisplacementM = s.framed ? sum / s.framed : 0;
      if (c.solved) {
        const strains: number[] = [];
        for (let i = 0; i < c.nv; i++) {
          for (let p = c.nbStart[i]; p < c.nbStart[i + 1]; p++) {
            const j = c.nb[p];
            if (j < i) continue;
            const L = Math.hypot(c.target[i * 3] - c.target[j * 3], c.target[i * 3 + 1] - c.target[j * 3 + 1], c.target[i * 3 + 2] - c.target[j * 3 + 2]);
            if (L < 1e-6) continue;
            const l = Math.hypot(c.x[i * 3] - c.x[j * 3], c.x[i * 3 + 1] - c.x[j * 3 + 1], c.x[i * 3 + 2] - c.x[j * 3 + 2]);
            const e = Math.abs(l / L - 1);
            strains.push(e);
            if (e > s.maxStrain) s.maxStrain = e;
          }
        }
        if (strains.length) {
          strains.sort((a, b) => a - b);
          s.p95Strain = strains[Math.min(strains.length - 1, Math.floor(strains.length * 0.95))];
          s.meanStrain = strains.reduce((a, b) => a + b, 0) / strains.length;
        }
        if (!c.converged || !c.settled) converged = false;
        sweeps += c.sweeps;
        particles += c.nv;
      }
      garments[c.g.id] = s;
    }
    return { positions, stats: { garments, converged, sweeps, particles, contacts, equipmentLiftM: lift, ...(projection ? { projection } : {}), ms }, diagnostics };
  }
}
