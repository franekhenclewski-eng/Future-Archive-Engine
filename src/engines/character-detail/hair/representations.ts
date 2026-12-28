/**
 * Hair representations (Stage III Part V, §8; global stage 4): the same groom drawn at five levels of detail.
 *
 * - L0 `strands`: guides and children (childStrands), the full groom.
 * - L1 `clumps`: reduced strands: the guides and every 4th child, resampled to half the points, widened so the total
 *   projected strand area (length × width) is the same as at L0.
 * - L2 `cards`: one ribbon (quad strip) per clump along its guide, lying tangent to the head (side vector across the
 *   strand and the direction from the cranium centre), as wide as the clump's children at each point.
 * - L3 `shell`: the envelope of the L0 strands (buildEnvelope): a star-shaped surface around the cranium centre at a high
 *   quantile of the strand radius per direction, so hanging lengths (bob, long, ponytail, braid) and volume (afro) keep
 *   their silhouette. Version 1.0.0 drew the scalp offset by the hair layer height (buildShell), which lost every length
 *   below the head (seen in the renders: long hair at L3 was a short cap).
 * - `hybrid`: the cards and a few guide strands (every 8th) for a broken silhouette.
 * - Underlayer (L0, L1, L2, hybrid): the scalp just above the skin in the hair colour, transparent at the hairline
 *   (buildUnderlayer). Strands and cards drawn at their real width cannot cover the scalp with the strand counts a
 *   renderer can afford, so the skin showed through (measured: projected strand area / scalp area 0.05–3.4 at the 1.0.0
 *   style defaults). The underlayer is not hair: it is excluded from the mean colour and the strand budget.
 *
 * Children are projected out of the solid colliders and into the containers of the input (`colliders`), with
 * COLLISION_MARGIN: interpolation between contained guides does not keep children contained (measured in 1.0.0: up to
 * 11 mm inside the head and 7 mm outside a hood). A child stays beside its guide while it is led out (1.5.1, besideGuide).
 *
 * Colour: every element carries a tint factor around 1 (seeded, ±8 %) and its colour is spec.colour × tint. Tints are
 * normalised so that their mean, weighted by what each element covers (strand length × width, triangle area), is 1 at
 * every level: the mean colour is the same at every level (meanColour, representationChecks).
 *
 * The MakeHuman card meshes of the character catalog (short02, bob01, ponytail01, afro01, long01, braid01 in
 * src/engines/character/system/appearance.ts) are referenced, not copied: makehumanCardAsset returns the catalog item.
 *
 * Pure functions: building a representation never changes the guide positions it reads.
 */
import { characterSystem } from '../../character/index.js';
import { HAIR_STYLES, type DetailCheck, type GroomSpec, type HairRepresentation, type HairStyle, type LodLevel, type RigidFrame, type V3 } from '../contracts.js';
import { COLLISION_MARGIN, frameToLocal, frameToWorld, penetration, projectInPlace, surfaceNormal, touches, violates, type HairCollider } from './collision.js';
import { childStrands, HAIR_LAYER, resample, STYLE_PRESETS, stream, type ChildBinding, type Groom } from './groom.js';
import { directionRaster } from './measures.js';
import type { ScalpMesh } from './scalp.js';

const { catalogItem } = characterSystem.appearance;
type CatalogItem = ReturnType<typeof catalogItem>;

export const REPRESENTATIONS_VERSION = '1.5.1';

/** Render level → representation (hybrid is an alternative to cards, chosen by the caller). */
export const HAIR_LEVEL_REPRESENTATION: Readonly<Record<LodLevel, HairRepresentation | null>> = { L0: 'strands', L1: 'clumps', L2: 'cards', L3: 'shell', off: null };

/** L1 keeps every `childStride`-th child and `pointsRatio` of the points; hybrid keeps every `hybridStride`-th guide. */
export const REDUCTION = { childStride: 4, pointsRatio: 0.5, hybridStride: 8, tintSpread: 0.08 } as const;

// ---------------------------------------------------------------------------------------------------------------
// Types

export interface StrandLevel {
  representation: 'strands' | 'clumps';
  count: number;
  points: number;
  /** count × points × 3 (frame of the guides given) */
  positions: Float64Array;
  /** root width of each strand (m) */
  width: Float64Array;
  /** colour factor of each strand (colour = spec.colour × tint) */
  tint: Float64Array;
  /** clump (guide) of each strand */
  clump: Int32Array;
  /**
   * points of this level moved by the colliders of the input (projected out of solids, into containers): L0 its child
   * points, L1 the points of its resampled strands, guides included
   */
  resolvedPoints: number;
}

export interface MeshLevel {
  representation: 'cards' | 'shell' | 'underlayer';
  positions: Float64Array;
  /** u across, v along (cards); 0 for the shell */
  uvs: Float32Array;
  triangles: Uint32Array;
  /** colour factor of each triangle */
  tint: Float64Array;
  /** cards: opacity of each card (cardOpacity: the share of the card the projected strands of its clump cover) */
  opacity?: Float64Array;
  /** underlayer: opacity of each vertex (0 at the hairline, 1 from HAIR_SURFACE.hairlineFade inwards) */
  alpha?: Float64Array;
}

export interface HairLevelGeometry {
  representation: HairRepresentation;
  level: LodLevel | 'hybrid';
  colour: V3;
  strands: StrandLevel | null;
  mesh: MeshLevel | null;
  /** the hair-coloured scalp under the strands or cards (null at L3, where the envelope is opaque) */
  underlayer: MeshLevel | null;
}

export interface BudgetRow {
  representation: HairRepresentation;
  level: LodLevel | 'hybrid';
  /** strands drawn as curves */
  strands: number;
  points: number;
  /** triangles of the meshes; strands drawn as camera-facing ribbons add 2 per segment (ribbonTriangles) */
  triangles: number;
  ribbonTriangles: number;
  /** triangles of the underlayer (the scalp's; 0 at L3) */
  underlayerTriangles: number;
  /** float32 vertex data (positions, + uv for meshes), bytes */
  bytes: number;
}

// ---------------------------------------------------------------------------------------------------------------
// MakeHuman card assets (reused from the character catalog)

export interface CardAsset {
  style: HairStyle;
  /** the catalog item (mhclo, textures, licence), null when the catalog has no card mesh for the style */
  item: CatalogItem | null;
  reason: string;
}

/** Triangles of the card meshes, measured on the dressed exports (output/_detail/head, exporter 1.2.0, neutral). */
export const MEASURED_CARD_TRIANGLES: Readonly<Record<string, { triangles: number; vertices: number; source: string }>> = {
  short02: { triangles: 3344, vertices: 1755, source: 'App_short02 in output/_detail/head/e2e-01.json' },
  ponytail01: { triangles: 5352, vertices: 3718, source: 'App_ponytail01 in output/_detail/head/e2e-01-field.json' },
};

/** The MakeHuman card mesh of the catalog for a style (appearance.ts, not duplicated here). */
export function makehumanCardAsset(style: HairStyle): CardAsset {
  const id = STYLE_PRESETS[style].card;
  if (!id) return { style, item: null, reason: 'the catalog has no card mesh for this style; a buzz cut is drawn as a shell or a scalp texture' };
  const item = catalogItem(id);
  if (item.kind !== 'hair') throw new Error(`representations: catalog item ${id} is ${item.kind}, not hair`);
  return { style, item, reason: `catalog item ${id} (${item.licence}, ${item.mhclo})` };
}

export const MAKEHUMAN_CARD_ASSETS: Readonly<Record<HairStyle, CardAsset>> = Object.fromEntries(HAIR_STYLES.map((s) => [s, makehumanCardAsset(s)])) as Record<HairStyle, CardAsset>;

// ---------------------------------------------------------------------------------------------------------------
// Budget (from the spec alone; the builders produce exactly these counts)

const l1Points = (points: number): number => Math.max(3, Math.ceil(points * REDUCTION.pointsRatio));
const l1Children = (per: number): number => Math.ceil(per / REDUCTION.childStride);
const hybridGuides = (guides: number): number => Math.ceil(guides / REDUCTION.hybridStride);

/** Strands, points and triangles of every representation of a spec on a scalp of `scalpTriangles` triangles. */
export function hairBudget(spec: GroomSpec, scalpTriangles: number): BudgetRow[] {
  const g = spec.guides,
    np = spec.points,
    per = spec.childrenPerGuide;
  const strandsRow = (representation: 'strands' | 'clumps', level: LodLevel, n: number, p: number): BudgetRow => ({
    representation,
    level,
    strands: n,
    points: n * p,
    triangles: 0,
    ribbonTriangles: n * 2 * (p - 1),
    underlayerTriangles: scalpTriangles,
    bytes: n * p * 12,
  });
  const cardTris = g * 2 * (np - 1),
    cardVerts = g * 2 * np;
  const hg = hybridGuides(g);
  return [
    strandsRow('strands', 'L0', g * (1 + per), np),
    strandsRow('clumps', 'L1', g * (1 + l1Children(per)), l1Points(np)),
    { representation: 'cards', level: 'L2', strands: 0, points: cardVerts, triangles: cardTris, ribbonTriangles: 0, underlayerTriangles: scalpTriangles, bytes: cardVerts * 20 },
    // the envelope's size depends on the cells the hair occupies: its budget is the largest (every cell and the pole)
    {
      representation: 'shell',
      level: 'L3',
      strands: 0,
      points: ENVELOPE_MAX_VERTICES,
      triangles: ENVELOPE_MAX_TRIANGLES,
      ribbonTriangles: 0,
      underlayerTriangles: 0,
      bytes: ENVELOPE_MAX_VERTICES * 20,
    },
    {
      representation: 'hybrid',
      level: 'hybrid',
      strands: hg,
      points: hg * np,
      triangles: cardTris,
      ribbonTriangles: hg * 2 * (np - 1),
      underlayerTriangles: scalpTriangles,
      bytes: cardVerts * 20 + hg * np * 12,
    },
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// Builders

const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: ArrayLike<number>): number => Math.hypot(a[0], a[1], a[2]);
const at = (P: ArrayLike<number>, i: number): V3 => [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
const toWorld = (f: RigidFrame | undefined, p: V3): V3 =>
  f ? [f.origin[0] + f.x[0] * p[0] + f.y[0] * p[1] + f.z[0] * p[2], f.origin[1] + f.x[1] * p[0] + f.y[1] * p[1] + f.z[1] * p[2], f.origin[2] + f.x[2] * p[0] + f.y[2] * p[1] + f.z[2] * p[2]] : p;
const dirToWorld = (f: RigidFrame | undefined, d: V3): V3 =>
  f ? [f.x[0] * d[0] + f.y[0] * d[1] + f.z[0] * d[2], f.x[1] * d[0] + f.y[1] * d[1] + f.z[1] * d[2], f.x[2] * d[0] + f.y[2] * d[1] + f.z[2] * d[2]] : d;

/** Per-strand tint (seeded, uniform in 1 ± spread) of L0 strand k (guide g: k = g; child c: guides + c). */
function strandTints(spec: GroomSpec, count: number): Float64Array {
  const r = stream(spec.seed, 'tint');
  const t = new Float64Array(count);
  for (let i = 0; i < count; i++) t[i] = 1 + REDUCTION.tintSpread * (2 * r() - 1);
  return t;
}

function strandLength(P: ArrayLike<number>, s: number, points: number): number {
  let L = 0;
  for (let t = 1; t < points; t++) L += len(sub(at(P, s * points + t), at(P, s * points + t - 1)));
  return L;
}

/** Scale tints so that their mean weighted by `w` is exactly 1. */
function normaliseTints(tint: Float64Array, w: ArrayLike<number>): void {
  let a = 0,
    b = 0;
  for (let i = 0; i < tint.length; i++) {
    a += tint[i] * w[i];
    b += w[i];
  }
  const k = b > 0 && a > 0 ? b / a : 1;
  for (let i = 0; i < tint.length; i++) tint[i] *= k;
}

/** Inputs of every builder: the groom, its child binding and the current guide positions (head frame, or world with `frame`). */
export interface RepresentationInput {
  groom: Groom;
  binding: ChildBinding;
  guides: Float64Array;
  scalp: ScalpMesh;
  /** hair head frame in the world when `guides` are world positions */
  frame?: RigidFrame;
  /**
   * Shapes the children must respect, in the hair head frame (head surface, neck, shoulders, an equipment container).
   * Children are projected out of solids and into containers with COLLISION_MARGIN; none given = no projection.
   */
  colliders?: readonly HairCollider[];
}

/** Rounds of projection over the colliders (a point pushed out of the head can be pushed back by a container). */
export const CHILD_COLLISION_ROUNDS = 3;

/**
 * besideGuide: looks along the way to the guide, halvings of a way that ends at a surface (0.2 mm of a 12 mm clump), and
 * how deep (m) a child still is at the height of its guide where it goes all the way to the guide instead.
 */
const BESIDE = { looks: 24, halvings: 6, hollow: 0.003 } as const;

/**
 * The way out of the solids for a point `from` of a child whose guide is at g, outside them: along the normal of the
 * surface the guide lies on, as far as it takes and no higher than the guide, so that the child keeps what of its distance
 * from the guide runs along the surface. Where that is no way out (a hollow), as far from the guide as the way to it is
 * free. The place moves with the guide and the child without a switch (0.1 mm of a guide must not throw a child).
 */
function besideGuide(solids: readonly HairCollider[], g: V3, from: V3): V3 {
  const near = (c: HairCollider, p: V3): boolean => touches(c, p, COLLISION_MARGIN - 1e-7);
  const inside = (p: V3): boolean => solids.some((c) => near(c, p));
  const at = (a: V3, b: V3, u: number): V3 => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
  // the last free place between a free one (u = open) and one in a solid (u = taken) of the way a → b
  const free = (a: V3, b: V3, open: number, taken: number): V3 => {
    for (let i = 0; i < BESIDE.halvings; i++) {
      const u = (open + taken) / 2;
      if (inside(at(a, b, u))) taken = u;
      else open = u;
    }
    return at(a, b, open);
  };
  // the normals at the guide of every solid the child is in, by its depth: no switch where another one is the deepest
  const n: V3 = [0, 0, 0];
  for (const c of solids) {
    const m = near(c, from) ? surfaceNormal(c, g) : null;
    if (m) for (let k = 0; k < 3; k++) n[k] += m[k] * (penetration(c, from) + COLLISION_MARGIN);
  }
  const size = len(n);
  const height = size > 1e-12 ? Math.max(0, ((g[0] - from[0]) * n[0] + (g[1] - from[1]) * n[1] + (g[2] - from[2]) * n[2]) / size) : 0;
  const to: V3 = height > 0 ? [from[0] + (n[0] / size) * height, from[1] + (n[1] / size) * height, from[2] + (n[2] / size) * height] : from;
  let deep = 0;
  for (const c of solids) if (near(c, to)) deep = Math.max(deep, penetration(c, to) + COLLISION_MARGIN);
  if (!(deep > 0)) return free(to, from, 0, 1);
  let beside = to;
  for (let i = 1; i <= BESIDE.looks && beside === to; i++) if (inside(at(g, to, i / BESIDE.looks))) beside = free(g, to, (i - 1) / BESIDE.looks, i / BESIDE.looks);
  return at(to, beside, Math.min(1, deep / BESIDE.hollow));
}

/**
 * Project points 1… of strands [first, first + count) out of the solid colliders and into the containers (in place);
 * where both cannot hold, the solids win (see the loop).
 * Positions are in the hair head frame, or in the world with `frame`. Roots stay. Returns the number of points moved.
 *
 * `clump`: the strand of P each strand of the range follows (its guide; itself for a guide). The projections run along the
 * ray from a surface's centre, and along the upright wall of a trunk that ray runs in the surface: children 2 to 12 mm under
 * it were thrown up to 95 mm along it and came back in one frame (84 mm where no guide moved more than 47). A child whose
 * guide is outside the solids therefore goes to the place beside its guide (besideGuide) where that is nearer than the
 * projection: all the way from half the length on, and not at all for a projection of no more than COLLISION_MARGIN. The
 * share between the two is continuous, because a child that changed from one to the other at once jumped by up to 9 mm
 * while its guide moved 0.1; what the share leaves in a solid or outside a container is projected once more.
 */
export function resolveStrandCollisions(P: Float64Array, first: number, count: number, points: number, colliders: readonly HairCollider[], frame?: RigidFrame, clump?: ArrayLike<number>): number {
  if (!colliders.length) return 0;
  let moved = 0;
  const local = (o: number): V3 => (frame ? frameToLocal(frame, [P[o], P[o + 1], P[o + 2]]) : [P[o], P[o + 1], P[o + 2]]);
  const solids = colliders.filter((c) => c.kind !== 'container');
  const containers = colliders.filter((c) => c.kind === 'container');
  const project = (q: V3): boolean => {
    let any = false;
    for (let r = 0; r < CHILD_COLLISION_ROUNDS; r++) {
      let round = false;
      // containers first, solids last: where a container does not enclose the body (a hood proxy is an ellipsoid
      // around the cranium; the cheeks and jaw stand out of it) the two cannot both hold, and hair must not be
      // inside the body, while a hood is cloth the body would push out
      for (const c of containers) round = projectInPlace(q, 0, c, COLLISION_MARGIN) || round;
      for (const c of solids) round = projectInPlace(q, 0, c, COLLISION_MARGIN) || round;
      any = any || round;
      if (!round) break;
    }
    // the solids alone until they agree (head and neck meet under the jaw)
    for (let r = 0; r < CHILD_COLLISION_ROUNDS; r++) {
      let round = false;
      for (const c of solids) round = projectInPlace(q, 0, c, COLLISION_MARGIN) || round;
      any = any || round;
      if (!round) break;
    }
    return any;
  };
  for (let s = first; s < first + count; s++) {
    const guide = clump && clump[s - first] !== s ? clump[s - first] : -1;
    for (let t = 1; t < points; t++) {
      const o = 3 * (s * points + t);
      const l = local(o);
      const q: V3 = [l[0], l[1], l[2]];
      if (!project(q)) continue;
      moved++;
      if (guide >= 0) {
        // (from where the containers put it: the way into a hood is not the solids')
        const from: V3 = [l[0], l[1], l[2]];
        for (const c of containers) projectInPlace(from, 0, c, COLLISION_MARGIN);
        const way = len(sub(q, from));
        const g = local(3 * (guide * points + t));
        if (way > COLLISION_MARGIN && !solids.some((c) => touches(c, g, 0))) {
          const out = besideGuide(solids, g, from);
          const share = Math.min(1, 2 * (1 - len(sub(out, from)) / way)) * Math.min(1, way / COLLISION_MARGIN - 1);
          if (share > 0) {
            for (let k = 0; k < 3; k++) q[k] += (out[k] - q[k]) * share;
            project(q);
          }
        }
      }
      const w = frame ? frameToWorld(frame, q) : q;
      P[o] = w[0];
      P[o + 1] = w[1];
      P[o + 2] = w[2];
    }
  }
  return moved;
}

/** L0: guides followed by their children (guide g, then children g × perGuide + c). */
export function buildStrands(inp: RepresentationInput): StrandLevel {
  const { groom, binding, guides, frame } = inp;
  const np = groom.strands.points,
    g = groom.strands.count;
  const kids = childStrands(binding, guides, np, frame);
  const count = g + binding.count;
  const positions = new Float64Array(count * np * 3);
  positions.set(guides.subarray(0, g * np * 3), 0);
  positions.set(kids, g * np * 3);
  const resolvedPoints = resolveStrandCollisions(positions, g, binding.count, np, inp.colliders ?? [], frame, binding.clump);
  const clump = new Int32Array(count);
  for (let i = 0; i < g; i++) clump[i] = i;
  clump.set(binding.clump, g);
  const width = new Float64Array(count).fill(groom.spec.thickness);
  const tint = strandTints(groom.spec, count);
  const w = new Float64Array(count);
  for (let s = 0; s < count; s++) w[s] = strandLength(positions, s, np) * width[s];
  normaliseTints(tint, w);
  return { representation: 'strands', count, points: np, positions, width, tint, clump, resolvedPoints };
}

/** L1: guides and every childStride-th child, resampled to fewer points, widened to keep the projected area. */
export function buildClumps(inp: RepresentationInput, l0: StrandLevel = buildStrands(inp)): StrandLevel {
  const { groom, binding, frame } = inp;
  const g = groom.strands.count,
    np = l0.points,
    per = binding.perGuide;
  const keep: number[] = [];
  for (let i = 0; i < g; i++) keep.push(i);
  for (let k = 0; k < binding.count; k++) if ((k % per) % REDUCTION.childStride === 0) keep.push(g + k);
  const p1 = l1Points(np);
  const positions = new Float64Array(keep.length * p1 * 3);
  const tint = new Float64Array(keep.length),
    clump = new Int32Array(keep.length);
  let areaL0 = 0,
    lenL1 = 0;
  for (let s = 0; s < l0.count; s++) areaL0 += strandLength(l0.positions, s, np) * l0.width[s];
  keep.forEach((s, j) => {
    const line: V3[] = [];
    for (let t = 0; t < np; t++) line.push(at(l0.positions, s * np + t));
    const r = resample(line, p1);
    for (let t = 0; t < p1; t++) positions.set(r[t], 3 * (j * p1 + t));
    tint[j] = l0.tint[s];
    clump[j] = l0.clump[s];
  });
  // fewer points turn a bend around the skull into a chord through it (measured up to 3.9 mm inside before): resolve
  // the resampled strands, guides included, against the same colliders as L0, before the widths are set
  const resolvedPoints = resolveStrandCollisions(positions, 0, keep.length, p1, inp.colliders ?? [], frame, clump);
  for (let j = 0; j < keep.length; j++) lenL1 += strandLength(positions, j, p1);
  const width = new Float64Array(keep.length).fill(lenL1 > 0 ? areaL0 / lenL1 : groom.spec.thickness);
  const w = new Float64Array(keep.length);
  for (let j = 0; j < keep.length; j++) w[j] = strandLength(positions, j, p1) * width[j];
  normaliseTints(tint, w);
  return { representation: 'clumps', count: keep.length, points: p1, positions, width, tint, clump, resolvedPoints };
}

/**
 * Opacity of a card: the share of its area the clump's strands cover when they lie at random over it (Poisson:
 * 1 − exp(−strand area / card area)). 1.3.0 took min(1, strand area / card area), which counts overlapping strands
 * twice: with the 0.24 mm strands of groom 1.3.0 most cards were opaque where L0 shows a little skin between strands.
 */
export function cardOpacity(strandArea: number, cardArea: number): number {
  return cardArea > 0 ? 1 - Math.exp(-strandArea / cardArea) : 1;
}

/** Smoothing passes ([1 2 1] / 4) of a card's half widths along it (representations 1.5.0). */
export const CARD_WIDTH_SMOOTH_PASSES = 3;

/**
 * A card's half widths smoothed along it (CARD_WIDTH_SMOOTH_PASSES of [1 2 1] / 4, ends clamped), never below
 * `minHalf`. 1.4.0 used the largest spread of the clump's strands at each point as is: it jumps from point to point
 * where one strand leaves the clump, and the card outlines were steps (dark shingles with stepped edges, round G).
 */
export function smoothCardWidths(halves: readonly number[], minHalf: number): number[] {
  let h = [...halves];
  for (let pass = 0; pass < CARD_WIDTH_SMOOTH_PASSES; pass++) h = h.map((x, t) => (h[Math.max(0, t - 1)] + 2 * x + h[Math.min(h.length - 1, t + 1)]) / 4);
  return h.map((x) => Math.max(minHalf, x));
}

/** L2: one ribbon per clump along its guide, tangent to the head, as wide as the clump's strands at each point. */
export function buildCards(inp: RepresentationInput, l0: StrandLevel = buildStrands(inp)): MeshLevel {
  const { groom, frame } = inp;
  const g = groom.strands.count,
    np = groom.strands.points;
  const centre = toWorld(frame, inp.scalp.cranium.center);
  const members: number[][] = Array.from({ length: g }, () => []);
  for (let s = 0; s < l0.count; s++) members[l0.clump[s]].push(s);
  const positions = new Float64Array(g * np * 2 * 3);
  const uvs = new Float32Array(g * np * 2 * 2);
  const triangles = new Uint32Array(g * (np - 1) * 6);
  const tintCard = new Float64Array(g),
    opacity = new Float64Array(g);
  const minHalf = 2 * groom.spec.thickness;
  for (let c = 0; c < g; c++) {
    let lsum = 0,
      tsum = 0,
      strandArea = 0;
    for (const s of members[c]) {
      const L = strandLength(l0.positions, s, np);
      lsum += L;
      tsum += L * l0.tint[s];
      strandArea += L * l0.width[s];
    }
    tintCard[c] = lsum > 0 ? tsum / lsum : 1;
    let v = 0,
      total = 0;
    const lengthAt: number[] = [0];
    for (let t = 1; t < np; t++) {
      total += len(sub(at(l0.positions, c * np + t), at(l0.positions, c * np + t - 1)));
      lengthAt.push(total);
    }
    let cardArea = 0,
      prevHalf = 0;
    const sides: V3[] = [];
    const halves: number[] = [];
    for (let t = 0; t < np; t++) {
      const p = at(l0.positions, c * np + t);
      const tan = sub(at(l0.positions, c * np + Math.min(t + 1, np - 1)), at(l0.positions, c * np + Math.max(t - 1, 0)));
      let side = cross(tan, sub(p, centre));
      if (len(side) < 1e-12) side = cross(tan, dirToWorld(frame, [1, 0, 0]));
      if (len(side) < 1e-12) side = [1, 0, 0];
      const sl = len(side);
      side = [side[0] / sl, side[1] / sl, side[2] / sl];
      // half width: largest spread of the clump's strands across the card at this point
      let half = minHalf;
      for (const s of members[c]) {
        const d = sub(at(l0.positions, s * np + t), p);
        half = Math.max(half, Math.abs(d[0] * side[0] + d[1] * side[1] + d[2] * side[2]));
      }
      sides.push(side);
      halves.push(half);
    }
    const smoothHalves = smoothCardWidths(halves, minHalf);
    for (let t = 0; t < np; t++) {
      const p = at(l0.positions, c * np + t);
      const side = sides[t],
        half = smoothHalves[t];
      const o = 2 * (c * np + t);
      positions.set([p[0] - side[0] * half, p[1] - side[1] * half, p[2] - side[2] * half], 3 * o);
      positions.set([p[0] + side[0] * half, p[1] + side[1] * half, p[2] + side[2] * half], 3 * (o + 1));
      v = total > 0 ? lengthAt[t] / total : t / (np - 1);
      uvs.set([0, v, 1, v], 2 * o);
      if (t) cardArea += (lengthAt[t] - lengthAt[t - 1]) * (half + prevHalf);
      prevHalf = half;
      if (t < np - 1) {
        const q = 6 * (c * (np - 1) + t);
        triangles.set([o, o + 1, o + 3, o, o + 3, o + 2], q);
      }
    }
    opacity[c] = cardOpacity(strandArea, cardArea);
  }
  const tint = new Float64Array(triangles.length / 3);
  for (let t = 0; t < tint.length; t++) tint[t] = tintCard[Math.floor(t / (2 * (np - 1)))];
  normaliseTints(tint, meshTriangleAreas(positions, triangles));
  return { representation: 'cards', positions, uvs, triangles, tint, opacity };
}

/** Height of the L3 shell above the scalp (m): the hair layer of the spec. */
export const shellOffset = (spec: GroomSpec): number => HAIR_LAYER.base + spec.volume * HAIR_LAYER.perVolume;

/** L3: the scalp offset along its normals by the hair layer height. */
export function buildShell(inp: Pick<RepresentationInput, 'groom' | 'scalp' | 'frame'>): MeshLevel {
  const { scalp, frame } = inp;
  const h = shellOffset(inp.groom.spec);
  const nv = scalp.positions.length / 3;
  const positions = new Float64Array(nv * 3);
  for (let v = 0; v < nv; v++) {
    const p: V3 = [scalp.positions[3 * v] + h * scalp.normals[3 * v], scalp.positions[3 * v + 1] + h * scalp.normals[3 * v + 1], scalp.positions[3 * v + 2] + h * scalp.normals[3 * v + 2]];
    positions.set(toWorld(frame, p), 3 * v);
  }
  const triangles = Uint32Array.from(scalp.triangles);
  return { representation: 'shell', positions, uvs: new Float32Array(nv * 2), triangles, tint: new Float64Array(triangles.length / 3).fill(1) };
}

/** Underlayer and envelope parameters (estimates, chosen by looking at renders; docs/character-detail/VISUAL_VALIDATION.md). */
export const HAIR_SURFACE = {
  /** underlayer height above the scalp (m): above the skin, below the strands (the hair layer starts at HAIR_LAYER.base) */
  underlayerOffset: 0.0005,
  /** the underlayer is transparent at the hairline and opaque this far inside it (m, along the scalp) */
  hairlineFade: 0.012,
  /** envelope grid around the cranium centre: azimuth and elevation cells */
  envelopeAzimuths: 72,
  envelopeElevations: 48,
  /** envelope radius of a cell: this quantile of the radii of the L0 points in it */
  envelopeQuantile: 0.95,
  /**
   * curled hair (spec.curlRadius > 0): at a free edge of the hair near the skin (an empty cell next to it: the forehead,
   * the temples) the envelope rises from the hair layer's base at most this much per metre along the skin. Without it
   * the radius of the cell rows at the hairline was the far end of strands that stand out of it, and the edge closed to
   * the skin within one or two cells: a ledge over the forehead whose underside showed (the afro's brim with light
   * streaks and dark voids at the temples, round C)
   */
  envelopeEdgeSlope: 2,
  /** … capped again after the smoothing, each time followed by one smoothing pass (the cap's kink stays round) */
  envelopeEdgeCapPasses: 2,
  /** cells with fewer L0 points are not part of the envelope */
  envelopeMinPoints: 3,
  /** the inside of the hair a vertex near the edge closes to: this quantile of the cell's radii, smoothed */
  envelopeEdgeQuantile: 0.1,
  /** closing: an empty cell with at least this many of its 8 neighbours occupied takes their mean radius … */
  envelopeCloseNeighbours: 5,
  /** … repeated this many times (fills the sparse cells near the pole and the notches of the grid at the hairline) */
  envelopeClosePasses: 3,
  /** groups of cells (4-connected) and pieces of mesh smaller than this fraction of the largest are dropped (stray tips) */
  envelopeKeepFraction: 0.1,
  /** smoothing passes of the cell radii over the occupied 3 × 3 neighbours (centre weight 2; one pass left curls lumpy) */
  envelopeSmoothPasses: 2,
  /**
   * vertices close towards the inside of the hair: fully at the occupancy field's 0.5 level, not at all this much
   * above it; their alpha goes from envelopeEdgeAlpha to 1 over the same range (1.2.0: alpha 0 at the edge by occupied
   * neighbours, which drew the visible edge along the cell rows again)
   */
  envelopeFadeField: 0.35,
  envelopeEdgeAlpha: 0.6,
  /**
   * … closing fully within this many cells of the scalp (8-connected steps), not at all this many cells further (the
   * lower edge of hanging hair keeps the hair's length)
   */
  envelopeCloseNear: 3,
  envelopeCloseFade: 3,
  /** blur passes of the occupancy field: its 0.5 level smooths the stair steps of the cells (one pass kept them) */
  envelopeFieldBlurPasses: 3,
  /** an edge vertex moves at most this far (cells) from its cell centre to the occupancy field's 0.5 level */
  envelopeEdgeShift: 1,
  /** extra smoothing passes per unit of spec.volume for curled hair (afro: 0.9 → 7 more; its cell radii are noisy) */
  envelopeCurlSmoothPerVolume: 8,
  /** … after which the radii move out by this quantile of the radius the smoothing removed (whole envelope) */
  envelopeCurlRestore: 0.75,
} as const;

/**
 * The scalp radius of every cell over the scalp (radius > 0) and, for cells up to `steps` 8-connected steps from one,
 * that of the nearest (breadth-first, wrapping in azimuth): the skin under hair just below the hairline (the forehead,
 * the temples) as far as the envelope is concerned. 0 elsewhere.
 */
export function nearScalpRadius(scalpRadius: ArrayLike<number>, A: number, E: number, steps: number): Float64Array {
  const r = Float64Array.from({ length: A * E }, (_, k) => (scalpRadius[k] > 0 ? scalpRadius[k] : 0));
  const d = Int32Array.from(r, (x) => (x > 0 ? 0 : -1));
  const queue: number[] = [];
  for (let k = 0; k < A * E; k++) if (d[k] === 0) queue.push(k);
  for (let q = 0; q < queue.length; q++) {
    const k = queue[q],
      i = k % A,
      j = (k - i) / A;
    if (d[k] >= steps) continue;
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        const jj = j + dj;
        if (jj < 0 || jj >= E) continue;
        const kk = jj * A + ((i + di + A) % A);
        if (d[kk] >= 0) continue;
        d[kk] = d[k] + 1;
        r[kk] = r[k];
        queue.push(kk);
      }
  }
  return r;
}

/**
 * Caps (in place) the envelope radii near a free edge of the hair: a cell is at most the hair layer's base above the
 * skin plus HAIR_SURFACE.envelopeEdgeSlope × its distance along the skin to the nearest empty cell (rows beyond the poles
 * are not empty). The distance is a chamfer distance over the 8 neighbours with each step's arc length on the skin
 * (azimuth steps shrink with cos(elevation)), from half a step outside the empty cell: integer 8-connected steps
 * (a first draft of 1.4.0) left square contours whose corners were creases, light streaks in the renders. `skinRadius`
 * is the skin's radius per cell (nearScalpRadius; 0: no skin near, the cell is not capped: the tips of hanging hair keep
 * their length); an edge where hair hangs on below is no free edge. Returns the number of capped cells.
 */
export function capEnvelopeAtEdges(S: Float64Array, skinRadius: ArrayLike<number>, A: number, E: number, slope: number = HAIR_SURFACE.envelopeEdgeSlope): number {
  const dEl = Math.PI / E,
    dAz = (2 * Math.PI) / A;
  const cosAt = (j: number): number => Math.max(0.05, Math.cos(((j + 0.5) / E) * Math.PI - Math.PI / 2));
  // distance in radians of arc on a unit sphere (× the skin radius below): 0 in empty cells
  const D = Float64Array.from(S, (r) => (Number.isNaN(r) ? 0 : Infinity));
  for (let changed = true, pass = 0; changed && pass < 4 * (A + E); pass++) {
    changed = false;
    for (let k = 0; k < A * E; k++) {
      if (D[k] === 0) continue;
      const i = k % A,
        j = (k - i) / A;
      let best = D[k];
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          if (di === 0 && dj === 0) continue;
          const jj = j + dj;
          if (jj < 0 || jj >= E) continue;
          const kk = jj * A + ((i + di + A) % A);
          // from an empty cell: half a step (its edge); between hair cells: the whole step
          const step = Math.hypot(di * dAz * cosAt(j), dj * dEl) * (D[kk] === 0 ? 0.5 : 1);
          if (D[kk] + step < best) best = D[kk] + step;
        }
      if (best < D[k]) {
        D[k] = best;
        changed = true;
      }
    }
  }
  let capped = 0;
  for (let k = 0; k < A * E; k++) {
    if (Number.isNaN(S[k]) || !Number.isFinite(D[k]) || !(skinRadius[k] > 0)) continue;
    const cap = skinRadius[k] * (1 + slope * D[k]) + HAIR_LAYER.base;
    if (S[k] > cap) {
      S[k] = cap;
      capped++;
    }
  }
  return capped;
}

/**
 * The skin radii of the cells the edge cap applies to (capEnvelopeAtEdges): those whose skin point lies above `capZ`
 * (the ear top: the forehead and temples, where curled hair stands out of the scalp); 0 (not capped) below it, where the
 * hair hangs over the ears and down to the jaw. `centreZ` is the envelope grid's centre (head frame).
 */
export function envelopeCapRegion(skinRadius: ArrayLike<number>, centreZ: number, capZ: number, A: number, E: number): Float64Array {
  return Float64Array.from({ length: A * E }, (_, k) => {
    const r = skinRadius[k];
    if (!(r > 0)) return 0;
    const el = ((Math.floor(k / A) + 0.5) / E) * Math.PI - Math.PI / 2;
    return centreZ + r * Math.sin(el) > capZ ? r : 0;
  });
}

/** Steps (8-connected, wrapping in azimuth) from every envelope cell to the nearest cell over the scalp (fraction > 0). */
export function envelopeScalpDistance(scalpFraction: ArrayLike<number>, A: number, E: number): Int32Array {
  const d = new Int32Array(A * E).fill(-1);
  const queue: number[] = [];
  for (let k = 0; k < A * E; k++)
    if (scalpFraction[k] > 0) {
      d[k] = 0;
      queue.push(k);
    }
  for (let q = 0; q < queue.length; q++) {
    const k = queue[q],
      i = k % A,
      j = (k - i) / A;
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        const jj = j + dj;
        if (jj < 0 || jj >= E) continue;
        const kk = jj * A + ((i + di + A) % A);
        if (d[kk] >= 0) continue;
        d[kk] = d[k] + 1;
        queue.push(kk);
      }
  }
  // no scalp at all: nothing is near it
  return d.map((x) => (x < 0 ? A + E : x));
}

/**
 * The envelope's inside radii (a low quantile per cell) smoothed over the occupied 3 × 3 neighbours, `passes` times;
 * a cell of the envelope without its own value takes its neighbours' mean, and none is above the outside radius.
 */
export function smoothInnerRadii(inner: Float64Array, outer: Float64Array, A: number, E: number, passes: number): Float64Array {
  let I = Float64Array.from(inner, (r, k) => (Number.isNaN(outer[k]) ? NaN : Math.min(r, outer[k])));
  for (let pass = 0; pass < passes; pass++) {
    const next = new Float64Array(A * E).fill(NaN);
    for (let j = 0; j < E; j++)
      for (let i = 0; i < A; i++) {
        if (Number.isNaN(outer[j * A + i])) continue;
        let a = 0,
          w = 0;
        for (let dj = -1; dj <= 1; dj++)
          for (let di = -1; di <= 1; di++) {
            const jj = j + dj;
            if (jj < 0 || jj >= E) continue;
            const v = I[jj * A + ((i + di + A) % A)];
            if (Number.isNaN(v)) continue;
            const k = di === 0 && dj === 0 ? 2 : 1;
            a += k * v;
            w += k;
          }
        if (w > 0) next[j * A + i] = Math.min(a / w, outer[j * A + i]);
      }
    I = next;
  }
  return I;
}

/** Distance along the mesh edges from every vertex to the nearest boundary vertex (Dijkstra). */
export function boundaryDistance(P: ArrayLike<number>, T: ArrayLike<number>): Float64Array {
  const nv = P.length / 3;
  const edges = new Map<string, number>();
  const key = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`);
  for (let t = 0; t < T.length; t += 3)
    for (const [a, b] of [
      [T[t], T[t + 1]],
      [T[t + 1], T[t + 2]],
      [T[t + 2], T[t]],
    ])
      edges.set(key(a, b), (edges.get(key(a, b)) ?? 0) + 1);
  const adj: Array<Array<[number, number]>> = Array.from({ length: nv }, () => []);
  const dist = new Float64Array(nv).fill(Infinity);
  for (const [k, n] of edges) {
    const [a, b] = k.split(',').map(Number);
    const d = len(sub(at(P, a), at(P, b)));
    adj[a].push([b, d]);
    adj[b].push([a, d]);
    if (n === 1) dist[a] = dist[b] = 0;
  }
  const done = new Uint8Array(nv);
  for (;;) {
    let v = -1;
    for (let i = 0; i < nv; i++) if (!done[i] && dist[i] < Infinity && (v < 0 || dist[i] < dist[v])) v = i;
    if (v < 0) break;
    done[v] = 1;
    for (const [w, d] of adj[v]) if (dist[v] + d < dist[w]) dist[w] = dist[v] + d;
  }
  return dist;
}

/** Underlayer: the scalp HAIR_SURFACE.underlayerOffset above the skin, opacity 0 at the hairline rising to 1 inside. */
export function buildUnderlayer(inp: Pick<RepresentationInput, 'scalp' | 'frame'>): MeshLevel {
  const { scalp, frame } = inp;
  const h = HAIR_SURFACE.underlayerOffset;
  const nv = scalp.positions.length / 3;
  const positions = new Float64Array(nv * 3);
  for (let v = 0; v < nv; v++) {
    const p: V3 = [scalp.positions[3 * v] + h * scalp.normals[3 * v], scalp.positions[3 * v + 1] + h * scalp.normals[3 * v + 1], scalp.positions[3 * v + 2] + h * scalp.normals[3 * v + 2]];
    positions.set(toWorld(frame, p), 3 * v);
  }
  const d = boundaryDistance(scalp.positions, scalp.triangles);
  const alpha = Float64Array.from(d, (x) => (Number.isFinite(x) ? smooth01(x / HAIR_SURFACE.hairlineFade) : 1));
  const triangles = Uint32Array.from(scalp.triangles);
  return { representation: 'underlayer', positions, uvs: new Float32Array(nv * 2), triangles, tint: new Float64Array(triangles.length / 3).fill(1), alpha };
}

const smooth01 = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/** Envelope cell of a direction from the cranium centre (head frame): [azimuth cell, elevation cell]. */
export function envelopeCell(d: ArrayLike<number>): [number, number] {
  const A = HAIR_SURFACE.envelopeAzimuths,
    E = HAIR_SURFACE.envelopeElevations;
  const az = Math.atan2(d[0], -d[1]); // 0 = front (−y), +π/2 = the character's left (+x)
  const el = Math.asin(Math.max(-1, Math.min(1, d[2] / (len(d) || 1))));
  const i = ((Math.floor(((az + Math.PI) / (2 * Math.PI)) * A) % A) + A) % A;
  const j = Math.min(E - 1, Math.max(0, Math.floor(((el + Math.PI / 2) / Math.PI) * E)));
  return [i, j];
}

/** Per envelope cell: how much of it the scalp covers (0..1) and the mean scalp radius there (m; 0 = none). */
export function envelopeScalpCells(scalp: ScalpMesh): { fraction: Float64Array; radius: Float64Array } {
  const A = HAIR_SURFACE.envelopeAzimuths,
    E = HAIR_SURFACE.envelopeElevations;
  const r = directionRaster(scalp.positions, scalp.triangles, scalp.cranium.center, { perDeg: 2 });
  const fraction = new Float64Array(A * E),
    radius = new Float64Array(A * E);
  const SA = 5,
    SE = 4;
  for (let j = 0; j < E; j++)
    for (let i = 0; i < A; i++) {
      let hit = 0,
        sum = 0;
      for (let b = 0; b < SE; b++)
        for (let a = 0; a < SA; a++) {
          const azDeg = ((i + (a + 0.5) / SA) / A) * 360 - 180,
            elDeg = ((j + (b + 0.5) / SE) / E) * 180 - 90;
          const x = Math.floor((azDeg + 180) * r.perDeg),
            y = Math.min(r.height - 1, Math.floor((elDeg + 90) * r.perDeg));
          const k = y * r.width + (((x % r.width) + r.width) % r.width);
          if (!r.covered[k]) continue;
          hit++;
          sum += r.radius[k];
        }
      fraction[j * A + i] = hit / (SA * SE);
      radius[j * A + i] = hit ? sum / hit : 0;
    }
  return { fraction, radius };
}

/**
 * The occupancy field of the envelope at the cell centres (before blurring): for occupied cells at least 0.6, for empty
 * cells at most 0.45, and in between the larger of the scalp coverage and the share of the cell's 4 × 4 sub-cells with
 * at least two strand points. Its blurred 0.5 level is the envelope's edge (sub-cell: it follows the hairline of the
 * scalp, not the cell rows).
 */
export function envelopeOccupancy(occupied: ArrayLike<boolean>, scalpFraction: ArrayLike<number>, pointFraction: ArrayLike<number>): Float64Array {
  return Float64Array.from({ length: occupied.length }, (_, k) => {
    const f = Math.max(scalpFraction[k], pointFraction[k]);
    return occupied[k] ? Math.max(0.6, f) : Math.min(0.45, f);
  });
}

/** One [1 2 1] / 4 pass along azimuth (wrapping) and elevation (clamped) of a cell field. */
export function blurEnvelopeField(F: Float64Array, A: number, E: number): Float64Array {
  const a = new Float64Array(A * E),
    b = new Float64Array(A * E);
  for (let j = 0; j < E; j++) for (let i = 0; i < A; i++) a[j * A + i] = (F[j * A + ((i - 1 + A) % A)] + 2 * F[j * A + i] + F[j * A + ((i + 1) % A)]) / 4;
  for (let j = 0; j < E; j++) for (let i = 0; i < A; i++) b[j * A + i] = (a[Math.max(0, j - 1) * A + i] + 2 * a[j * A + i] + a[Math.min(E - 1, j + 1) * A + i]) / 4;
  return b;
}

/** Bilinear value and gradient (per cell) of a cell-centre field at fractional cell coordinates (u along azimuth, wraps). */
function fieldAt(F: Float64Array, A: number, E: number, u: number, v: number): [number, number, number] {
  const vv = Math.min(E - 1, Math.max(0, v));
  const i0 = Math.floor(u),
    j0 = Math.min(E - 2, Math.floor(vv));
  const fu = u - i0,
    fv = vv - j0;
  const at = (i: number, j: number): number => F[j * A + (((i % A) + A) % A)];
  const f00 = at(i0, j0),
    f10 = at(i0 + 1, j0),
    f01 = at(i0, j0 + 1),
    f11 = at(i0 + 1, j0 + 1);
  const val = f00 * (1 - fu) * (1 - fv) + f10 * fu * (1 - fv) + f01 * (1 - fu) * fv + f11 * fu * fv;
  const du = (f10 - f00) * (1 - fv) + (f11 - f01) * fv;
  const dv = (f01 - f00) * (1 - fu) + (f11 - f10) * fu;
  return [val, du, dv];
}

/**
 * Where an edge vertex goes: from its cell centre (cell units) along the field's gradient to the field's 0.5 level
 * (three Newton steps, at most HAIR_SURFACE.envelopeEdgeShift cells from the centre).
 */
export function envelopeEdgePoint(F: Float64Array, A: number, E: number, i: number, j: number): [number, number] {
  let u = i,
    v = j;
  for (let it = 0; it < 3; it++) {
    const [f, du, dv] = fieldAt(F, A, E, u, v);
    const g2 = du * du + dv * dv;
    if (g2 < 1e-12) break;
    u += ((0.5 - f) * du) / g2;
    v += ((0.5 - f) * dv) / g2;
    const d = Math.hypot(u - i, v - j),
      m = HAIR_SURFACE.envelopeEdgeShift;
    if (d > m) {
      u = i + ((u - i) * m) / d;
      v = j + ((v - j) * m) / d;
    }
  }
  return [u, v];
}

/** Smoothing passes of the envelope radii for a groom: more for voluminous, curled hair (whose cell radii are noisy). */
export const envelopeSmoothPasses = (spec: GroomSpec): number => HAIR_SURFACE.envelopeSmoothPasses + (spec.curlRadius > 0 ? Math.round(HAIR_SURFACE.envelopeCurlSmoothPerVolume * spec.volume) : 0);

/**
 * L3: the envelope of the L0 strands. Per azimuth × elevation cell around the cranium centre, the radius is the
 * HAIR_SURFACE.envelopeQuantile of the radii of the strand points in the cell (cells with too few points are empty).
 * The occupied cells are then closed (empty cells mostly surrounded by occupied ones are filled: 1.1.0 left holes at
 * the crown, where the cells are small, and notches along the hairline), groups of cells cut off from the main one
 * are dropped (1.1.0 drew loose quads at the tips of long hair); every cell the scalp covers at least half of is part
 * of the envelope, at least HAIR_LAYER.base above the skin (1.2.0 left the parting of long hair open: the skin showed
 * through), and the radii are smoothed over the occupied neighbours (more often for curled voluminous hair, whose cell
 * radii are noisy: 1.2.0's afro envelope was lumpy). A vertex per occupied cell; edge cells' vertices sit on the 0.5
 * level of a blurred occupancy field that follows the scalp's hairline and the strand points within each cell
 * (envelopeOccupancy, envelopeEdgePoint; 1.2.0 put them at the mean direction of their points, which left the
 * stair steps of the grid along the hairline). Near the scalp every vertex closes towards the smoothed inside of the
 * hair (never inside the skin) as the occupancy field falls, and every vertex's alpha falls from 1 to
 * HAIR_SURFACE.envelopeEdgeAlpha with it (smoothInnerRadii, envelopeScalpDistance; with both at the edge cells only and
 * each cell's own inside radius, the band showed the cell steps and the afro's edge a row of spikes). Two triangles
 * per occupied 2 × 2 block and one where three of the four are occupied (the steps of the cell grid filled
 * diagonally), and a fan over the top pole when the cells around it are occupied.
 */
export function buildEnvelope(inp: RepresentationInput, l0: StrandLevel = buildStrands(inp)): MeshLevel {
  const { scalp, frame } = inp;
  const A = HAIR_SURFACE.envelopeAzimuths,
    E = HAIR_SURFACE.envelopeElevations;
  const c = scalp.cranium.center;
  const radii: number[][] = Array.from({ length: A * E }, () => []);
  const SUB = 4;
  const subCount = new Int32Array(A * SUB * E * SUB);
  const n = l0.count * l0.points;
  for (let k = 0; k < n; k++) {
    const p = frame ? frameToLocal(frame, at(l0.positions, k)) : at(l0.positions, k);
    const d = sub(p, c);
    const [i, j] = envelopeCell(d);
    radii[j * A + i].push(len(d));
    const az = Math.atan2(d[0], -d[1]),
      el = Math.asin(Math.max(-1, Math.min(1, d[2] / (len(d) || 1))));
    const si = ((Math.floor(((az + Math.PI) / (2 * Math.PI)) * A * SUB) % (A * SUB)) + A * SUB) % (A * SUB);
    const sj = Math.min(E * SUB - 1, Math.max(0, Math.floor(((el + Math.PI / 2) / Math.PI) * E * SUB)));
    subCount[sj * A * SUB + si]++;
  }
  const R = new Float64Array(A * E).fill(NaN);
  const inner = new Float64Array(A * E).fill(NaN);
  radii.forEach((r, cell) => {
    if (r.length < HAIR_SURFACE.envelopeMinPoints) return;
    r.sort((x, y) => x - y);
    R[cell] = r[Math.min(r.length - 1, Math.floor(HAIR_SURFACE.envelopeQuantile * (r.length - 1)))];
    inner[cell] = r[Math.floor(HAIR_SURFACE.envelopeEdgeQuantile * (r.length - 1))];
  });
  closeEnvelopeCells(R, A, E);
  keepMainEnvelopeCells(R, A, E);
  // the scalp: cells it covers at least half of are hair (the parting included), never below the hair layer's base
  const scalpCells = envelopeScalpCells(scalp);
  const floorAt = (cell: number): number => (scalpCells.radius[cell] > 0 ? scalpCells.radius[cell] + HAIR_LAYER.base : 0);
  for (let cell = 0; cell < A * E; cell++) {
    if (scalpCells.fraction[cell] < 0.5) continue;
    if (Number.isNaN(R[cell])) R[cell] = floorAt(cell) + shellOffset(inp.groom.spec) - HAIR_LAYER.base;
    R[cell] = Math.max(R[cell], floorAt(cell));
  }
  // a free edge of the hair near the skin rises from the hair layer's base (envelopeEdgeSlope), not as a ledge: capped
  // before the smoothing, which rounds the cap's kink (capped after it only, the kink was a 1.5 mm lump on the afro), and
  // again after it (cap, then one smoothing pass, envelopeEdgeCapPasses times): the smoothing and the curls' restore
  // lifted the edge back off the skin (dark gaps between the afro's envelope and the temples)
  // Curled hair only: it stands out of the scalp at the hairline; hanging hair lies on the head there, and capped it lost
  // the strands beside the face (long: 0.65 of the interior strand points inside the envelope, the test asks > 0.78)
  const curled = inp.groom.spec.curlRadius > 0;
  // … and only where the free edge stands out of the scalp: the forehead and the temples, above the ear top. Below it
  // curled hair hangs over the ears and down to the jaw (L0), and capped there (1.4.0) the envelope's sides were pulled
  // onto the skin: the dome stopped above the temples (the afro's mushroom, side IoU 0.69 at 480 px, round G)
  const skinNear = envelopeCapRegion(nearScalpRadius(scalpCells.radius, A, E, HAIR_SURFACE.envelopeCloseNear + HAIR_SURFACE.envelopeCloseFade), c[2], scalp.landmarks.ear.topZ, A, E);
  if (curled) capEnvelopeAtEdges(R, skinNear, A, E);
  let S = R;
  const passes = envelopeSmoothPasses(inp.groom.spec);
  const smoothPass = (S: Float64Array): Float64Array<ArrayBuffer> => {
    const next = new Float64Array(A * E).fill(NaN);
    for (let j = 0; j < E; j++)
      for (let i = 0; i < A; i++) {
        if (Number.isNaN(S[j * A + i])) continue;
        let a = 0,
          w = 0;
        for (let dj = -1; dj <= 1; dj++)
          for (let di = -1; di <= 1; di++) {
            const jj = j + dj;
            if (jj < 0 || jj >= E) continue;
            const v = S[jj * A + ((i + di + A) % A)];
            if (Number.isNaN(v)) continue;
            const k = di === 0 && dj === 0 ? 2 : 1;
            a += k * v;
            w += k;
          }
        next[j * A + i] = Math.max(a / w, floorAt(j * A + i));
      }
    return next;
  };
  for (let pass = 0; pass < passes; pass++) S = smoothPass(S);
  // the extra passes of curled hair pull the curls' peaks in: the radii go back out by a quantile of what smoothing took
  // away (one number for the whole envelope, so it stays smooth)
  if (passes > HAIR_SURFACE.envelopeSmoothPasses) {
    const lost: number[] = [];
    for (let k = 0; k < A * E; k++) if (!Number.isNaN(R[k]) && !Number.isNaN(S[k]) && radii[k].length >= HAIR_SURFACE.envelopeMinPoints) lost.push(R[k] - S[k]);
    lost.sort((x, y) => x - y);
    const back = lost.length ? Math.max(0, lost[Math.floor(HAIR_SURFACE.envelopeCurlRestore * (lost.length - 1))]) : 0;
    for (let k = 0; k < A * E; k++) if (!Number.isNaN(S[k])) S[k] += back;
  }
  for (let pass = 0; curled && pass < HAIR_SURFACE.envelopeEdgeCapPasses; pass++) {
    capEnvelopeAtEdges(S, skinNear, A, E);
    S = smoothPass(S);
  }
  // the inside radius the edge closes to, smoothed like the outside: the raw per-cell quantiles alternate from cell to
  // cell, which made the afro's edge wall a row of spikes in the renders
  const I = smoothInnerRadii(inner, S, A, E, passes);
  // … near the scalp: the lower edge of hanging hair (its tips, far from the scalp) keeps its radius, or long hair lost
  // 0.13 m of its length (a weight per cell from where along their strands its points are varied from cell to cell and
  // brought the afro's spikes back)
  const scalpDistance = envelopeScalpDistance(scalpCells.fraction, A, E);
  const closeAt = Float64Array.from(scalpDistance, (d) => 1 - smooth01((d - HAIR_SURFACE.envelopeCloseNear) / HAIR_SURFACE.envelopeCloseFade));
  // occupancy field: scalp coverage and strand points per sub-cell, blurred
  const pointFraction = new Float64Array(A * E);
  for (let j = 0; j < E; j++)
    for (let i = 0; i < A; i++) {
      let k = 0;
      for (let b = 0; b < SUB; b++) for (let a = 0; a < SUB; a++) if (subCount[(j * SUB + b) * A * SUB + i * SUB + a] >= 2) k++;
      pointFraction[j * A + i] = k / (SUB * SUB);
    }
  let F = envelopeOccupancy(
    Array.from(S, (r) => !Number.isNaN(r)),
    scalpCells.fraction,
    pointFraction,
  );
  for (let pass = 0; pass < HAIR_SURFACE.envelopeFieldBlurPasses; pass++) F = blurEnvelopeField(F, A, E);
  const occupiedAround = (i: number, j: number): number => {
    // rows beyond the poles count as occupied: they are not an edge of the hair
    let occupied = 0;
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        if (di === 0 && dj === 0) continue;
        const jj = j + dj;
        if (jj < 0 || jj >= E || !Number.isNaN(S[jj * A + ((i + di + A) % A)])) occupied++;
      }
    return occupied;
  };
  const dirOf = (u: number, v: number): V3 => {
    const az = ((u + 0.5) / A) * 2 * Math.PI - Math.PI,
      el = Math.min(Math.PI / 2, Math.max(-Math.PI / 2, ((v + 0.5) / E) * Math.PI - Math.PI / 2));
    return [Math.cos(el) * Math.sin(az), -Math.cos(el) * Math.cos(az), Math.sin(el)];
  };
  const index = new Int32Array(A * E).fill(-1);
  const pos: number[] = [];
  const alpha: number[] = [];
  for (let j = 0; j < E; j++)
    for (let i = 0; i < A; i++) {
      const cell = j * A + i;
      const r = S[cell];
      if (Number.isNaN(r)) continue;
      const edge = occupiedAround(i, j) < 8;
      const [u, v] = edge ? envelopeEdgePoint(F, A, E, i, j) : [i, j];
      const d = dirOf(u, v);
      const a = smooth01((fieldAt(F, A, E, u, v)[0] - 0.5) / HAIR_SURFACE.envelopeFadeField);
      // the edge comes down to the inside of the hair (low quantile), never into the skin: a voluminous groom's envelope
      // otherwise ended in an open brim whose inside showed (afro, seen in the renders). Radius and alpha follow the
      // field at every vertex (with them at the edge cells only, the band's inner border was the cell staircase: light
      // teeth just inside the hairline in the renders)
      let re = !Number.isNaN(I[cell]) ? Math.min(r, r - closeAt[cell] * (1 - a) * (r - I[cell])) : r;
      const alphaAt = HAIR_SURFACE.envelopeEdgeAlpha + (1 - HAIR_SURFACE.envelopeEdgeAlpha) * a;
      const [ei, ej] = envelopeCell(d);
      re = Math.max(re, floorAt(ej * A + ei), edge ? 0 : floorAt(cell));
      index[cell] = pos.length / 3;
      pos.push(...toWorld(frame, [c[0] + re * d[0], c[1] + re * d[1], c[2] + re * d[2]]));
      alpha.push(alphaAt);
    }
  const tri: number[] = [];
  for (let j = 0; j < E - 1; j++)
    for (let i = 0; i < A; i++) {
      const a = index[j * A + i],
        b = index[j * A + ((i + 1) % A)],
        cc = index[(j + 1) * A + i],
        dd = index[(j + 1) * A + ((i + 1) % A)];
      const k = (a >= 0 ? 1 : 0) + (b >= 0 ? 1 : 0) + (cc >= 0 ? 1 : 0) + (dd >= 0 ? 1 : 0);
      if (k === 4) tri.push(a, b, dd, a, dd, cc);
      else if (k === 3) {
        // one corner missing: the triangle of the other three (same winding as the quad's)
        if (a < 0) tri.push(b, dd, cc);
        else if (b < 0) tri.push(a, dd, cc);
        else if (cc < 0) tri.push(a, b, dd);
        else tri.push(a, b, cc);
      }
    }
  // top pole: a vertex at the mean radius of the top row, fanned to every occupied pair of that row
  const top = Array.from({ length: A }, (_, i) => S[(E - 1) * A + i]).filter((r) => !Number.isNaN(r));
  if (top.length >= A / 2) {
    const r = top.reduce((x, y) => x + y, 0) / top.length;
    const pole = pos.length / 3;
    pos.push(...toWorld(frame, [c[0], c[1], c[2] + r]));
    alpha.push(1);
    for (let i = 0; i < A; i++) {
      const a = index[(E - 1) * A + i],
        b = index[(E - 1) * A + ((i + 1) % A)];
      if (a >= 0 && b >= 0) tri.push(a, b, pole);
    }
  }
  // cell groups joined only through a one-cell bridge give separate pieces of mesh: drop the small ones as well
  const kept = keepMainMeshPieces(tri, pos.length / 3);
  const remap = new Int32Array(pos.length / 3).fill(-1);
  const P: number[] = [],
    alphaKept: number[] = [];
  for (const v of kept) {
    if (remap[v] >= 0) continue;
    remap[v] = P.length / 3;
    P.push(pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]);
    alphaKept.push(alpha[v]);
  }
  const triangles = Uint32Array.from(kept, (v) => remap[v]);
  return {
    representation: 'shell',
    positions: Float64Array.from(P),
    uvs: new Float32Array((P.length / 3) * 2),
    triangles,
    tint: new Float64Array(triangles.length / 3).fill(1),
    alpha: Float64Array.from(alphaKept),
  };
}

/**
 * Triangles of the mesh pieces with at least envelopeKeepFraction of the largest piece's triangles. Pieces are
 * edge-connected: triangles that share only a vertex are separate pieces (1.2.0 before review joined them at a shared
 * vertex, so a stray piece touching the envelope at one corner was never dropped).
 */
export function keepMainMeshPieces(tri: readonly number[], vertices: number): number[] {
  const nt = tri.length / 3;
  const parent = Int32Array.from({ length: nt }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const byEdge = new Map<number, number>();
  for (let t = 0; t < nt; t++)
    for (let e = 0; e < 3; e++) {
      const a = tri[3 * t + e],
        b = tri[3 * t + ((e + 1) % 3)];
      const key = Math.min(a, b) * vertices + Math.max(a, b);
      const other = byEdge.get(key);
      if (other === undefined) byEdge.set(key, t);
      else parent[find(t)] = find(other);
    }
  const size = new Map<number, number>();
  for (let t = 0; t < nt; t++) size.set(find(t), (size.get(find(t)) ?? 0) + 1);
  const largest = Math.max(0, ...size.values());
  const out: number[] = [];
  for (let t = 0; t < nt; t++) if (size.get(find(t))! >= HAIR_SURFACE.envelopeKeepFraction * largest) out.push(tri[3 * t], tri[3 * t + 1], tri[3 * t + 2]);
  return out;
}

/** Envelope closing (in place): empty cells with ≥ envelopeCloseNeighbours occupied neighbours take their mean radius. */
export function closeEnvelopeCells(R: Float64Array, A: number, E: number): void {
  for (let pass = 0; pass < HAIR_SURFACE.envelopeClosePasses; pass++) {
    const next = R.slice();
    for (let j = 0; j < E; j++)
      for (let i = 0; i < A; i++) {
        if (!Number.isNaN(R[j * A + i])) continue;
        let a = 0,
          k = 0;
        for (let dj = -1; dj <= 1; dj++)
          for (let di = -1; di <= 1; di++) {
            const jj = j + dj;
            if ((di === 0 && dj === 0) || jj < 0 || jj >= E) continue;
            const v = R[jj * A + ((i + di + A) % A)];
            if (Number.isNaN(v)) continue;
            a += v;
            k++;
          }
        if (k >= HAIR_SURFACE.envelopeCloseNeighbours) next[j * A + i] = a / k;
      }
    R.set(next);
  }
}

/** Keeps (in place) the largest 4-connected group of occupied cells and the groups of ≥ envelopeKeepFraction of it. */
export function keepMainEnvelopeCells(R: Float64Array, A: number, E: number): void {
  const group = new Int32Array(A * E).fill(-1);
  const sizes: number[] = [];
  for (let start = 0; start < A * E; start++) {
    if (Number.isNaN(R[start]) || group[start] >= 0) continue;
    const g = sizes.length;
    let size = 0;
    const stack = [start];
    group[start] = g;
    while (stack.length) {
      const cell = stack.pop()!;
      size++;
      const j = Math.floor(cell / A),
        i = cell % A;
      const next = [j * A + ((i + 1) % A), j * A + ((i - 1 + A) % A)];
      if (j > 0) next.push(cell - A);
      if (j < E - 1) next.push(cell + A);
      for (const n of next)
        if (!Number.isNaN(R[n]) && group[n] < 0) {
          group[n] = g;
          stack.push(n);
        }
    }
    sizes.push(size);
  }
  const largest = Math.max(0, ...sizes);
  for (let cell = 0; cell < A * E; cell++) if (group[cell] >= 0 && sizes[group[cell]] < HAIR_SURFACE.envelopeKeepFraction * largest) R[cell] = NaN;
}

/** Largest envelope triangle count (every cell occupied, with the fan over the top pole). */
export const ENVELOPE_MAX_TRIANGLES = 2 * HAIR_SURFACE.envelopeAzimuths * (HAIR_SURFACE.envelopeElevations - 1) + HAIR_SURFACE.envelopeAzimuths;
/** Largest vertex count of the envelope: one per cell and the top pole (1.2.0 budgeted 0 points and 0 bytes). */
export const ENVELOPE_MAX_VERTICES = HAIR_SURFACE.envelopeAzimuths * HAIR_SURFACE.envelopeElevations + 1;

/** Hybrid: the cards and every hybridStride-th guide as a strand; tints normalised over both together. */
export function buildHybrid(inp: RepresentationInput, l0: StrandLevel = buildStrands(inp)): { strands: StrandLevel; mesh: MeshLevel } {
  const cards = buildCards(inp, l0);
  const g = inp.groom.strands.count,
    np = l0.points;
  const pick: number[] = [];
  for (let i = 0; i < g; i += REDUCTION.hybridStride) pick.push(i);
  const positions = new Float64Array(pick.length * np * 3);
  pick.forEach((s, j) => positions.set(l0.positions.subarray(3 * s * np, 3 * (s + 1) * np), 3 * j * np));
  const strands: StrandLevel = {
    representation: 'strands',
    count: pick.length,
    points: np,
    positions,
    width: Float64Array.from(pick, (s) => l0.width[s]),
    tint: Float64Array.from(pick, (s) => l0.tint[s]),
    clump: Int32Array.from(pick),
    resolvedPoints: 0,
  };
  // joint normalisation: cards (area) and strands (length × width)
  const wc = meshTriangleAreas(cards.positions, cards.triangles);
  const ws = Float64Array.from(pick, (_, j) => strandLength(positions, j, np) * strands.width[j]);
  const tint = new Float64Array(wc.length + ws.length);
  tint.set(cards.tint, 0);
  tint.set(strands.tint, wc.length);
  const w = new Float64Array(tint.length);
  w.set(wc, 0);
  w.set(ws, wc.length);
  normaliseTints(tint, w);
  cards.tint.set(tint.subarray(0, wc.length));
  strands.tint.set(tint.subarray(wc.length));
  return { strands, mesh: cards };
}

export function meshTriangleAreas(P: ArrayLike<number>, T: ArrayLike<number>): Float64Array {
  const out = new Float64Array(T.length / 3);
  for (let t = 0; t < out.length; t++) {
    const a = at(P, T[3 * t]),
      b = at(P, T[3 * t + 1]),
      c = at(P, T[3 * t + 2]);
    out[t] = len(cross(sub(b, a), sub(c, a))) / 2;
  }
  return out;
}

/** The geometry of one representation. */
export function buildRepresentation(rep: HairRepresentation, inp: RepresentationInput): HairLevelGeometry {
  const colour = [...inp.groom.spec.colour] as V3;
  const under = (): MeshLevel => buildUnderlayer(inp);
  switch (rep) {
    case 'strands':
      return { representation: rep, level: 'L0', colour, strands: buildStrands(inp), mesh: null, underlayer: under() };
    case 'clumps':
      return { representation: rep, level: 'L1', colour, strands: buildClumps(inp), mesh: null, underlayer: under() };
    case 'cards':
      return { representation: rep, level: 'L2', colour, strands: null, mesh: buildCards(inp), underlayer: under() };
    case 'shell':
      return { representation: rep, level: 'L3', colour, strands: null, mesh: buildEnvelope(inp), underlayer: null };
    case 'hybrid': {
      const h = buildHybrid(inp);
      return { representation: rep, level: 'hybrid', colour, strands: h.strands, mesh: h.mesh, underlayer: under() };
    }
  }
}

/** The geometry drawn at a render level (null when off). */
export function representationForLevel(level: LodLevel, inp: RepresentationInput, opts: { hybrid?: boolean } = {}): HairLevelGeometry | null {
  const rep = HAIR_LEVEL_REPRESENTATION[level];
  if (!rep) return null;
  return buildRepresentation(rep === 'cards' && opts.hybrid ? 'hybrid' : rep, inp);
}

// ---------------------------------------------------------------------------------------------------------------
// Measures

/** Mean colour of a representation: element colours weighted by covered area (strand length × width, triangle area). */
export function meanColour(geo: HairLevelGeometry): V3 {
  let w = 0;
  const acc: V3 = [0, 0, 0];
  if (geo.strands) {
    const s = geo.strands;
    for (let i = 0; i < s.count; i++) {
      const a = strandLength(s.positions, i, s.points) * s.width[i];
      w += a;
      for (let k = 0; k < 3; k++) acc[k] += a * s.tint[i] * geo.colour[k];
    }
  }
  if (geo.mesh) {
    const A = meshTriangleAreas(geo.mesh.positions, geo.mesh.triangles);
    for (let t = 0; t < A.length; t++) {
      w += A[t];
      for (let k = 0; k < 3; k++) acc[k] += A[t] * geo.mesh.tint[t] * geo.colour[k];
    }
  }
  return w > 0 ? [acc[0] / w, acc[1] / w, acc[2] / w] : [...geo.colour];
}

/** Counts of the geometry actually built, in the budget's terms. */
export function measuredBudget(geo: HairLevelGeometry): Pick<BudgetRow, 'strands' | 'points' | 'triangles' | 'underlayerTriangles'> {
  return {
    underlayerTriangles: geo.underlayer ? geo.underlayer.triangles.length / 3 : 0,
    strands: geo.strands?.count ?? 0,
    points: (geo.strands ? geo.strands.count * geo.strands.points : 0) + ((geo.representation === 'cards' || geo.representation === 'shell') && geo.mesh ? geo.mesh.positions.length / 3 : 0),
    triangles: geo.mesh ? geo.mesh.triangles.length / 3 : 0,
  };
}

/**
 * Strand coverage: projected strand area / scalp area. Below about 1 the strands cannot cover the scalp even laid side
 * by side; real hair (~10⁵ strands) is far above it. Diagnostic only: the underlayer covers the scalp in the renders.
 */
export function strandCoverage(s: StrandLevel, scalp: Pick<ScalpMesh, 'area'>): number {
  return strandArea(s) / scalp.area;
}

/** Projected strand area (Σ length × width, m²) of a strand level. */
export function strandArea(s: StrandLevel): number {
  let a = 0;
  for (let i = 0; i < s.count; i++) a += strandLength(s.positions, i, s.points) * s.width[i];
  return a;
}

/** Checks of a set of built representations: mean colour equal to the spec colour, counts equal to the budget. */
export function representationChecks(geos: readonly HairLevelGeometry[], spec: GroomSpec, scalpTriangles: number, tolerance = 1e-9): DetailCheck[] {
  const budget = hairBudget(spec, scalpTriangles);
  const out: DetailCheck[] = [];
  let worst = 0;
  for (const g of geos) {
    const m = meanColour(g);
    worst = Math.max(worst, ...m.map((v, k) => Math.abs(v - spec.colour[k])));
  }
  out.push({
    id: 'hair.representations.mean-colour',
    status: worst <= tolerance ? 'PASS' : 'FAIL',
    value: worst,
    limit: tolerance,
    unit: 'linear RGB',
    detail: `largest difference of the area-weighted mean colour from spec.colour over ${geos.map((g) => g.representation).join(', ')}`,
  });
  const bad: string[] = [];
  for (const g of geos) {
    const row = budget.find((r) => r.representation === g.representation)!;
    const m = measuredBudget(g);
    // the envelope's size depends on the cells the hair occupies: its budget is the largest count
    const shell = g.representation === 'shell';
    const trianglesOk = shell ? m.triangles <= row.triangles : m.triangles === row.triangles;
    const pointsOk = shell ? m.points <= row.points : m.points === row.points;
    if (m.strands !== row.strands || !pointsOk || !trianglesOk || m.underlayerTriangles !== row.underlayerTriangles)
      bad.push(
        `${g.representation}: built ${JSON.stringify(m)} vs budget ${JSON.stringify({ strands: row.strands, points: row.points, triangles: row.triangles, underlayerTriangles: row.underlayerTriangles })}`,
      );
  }
  out.push({
    id: 'hair.representations.budget',
    status: bad.length ? 'FAIL' : 'PASS',
    value: bad.length,
    limit: 0,
    unit: 'levels off budget',
    detail: bad.join('; ') || 'every level built with the budgeted counts',
  });
  return out;
}
