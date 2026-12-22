/**
 * Groom: guide strands grown on a scalp from a GroomSpec (Stage III Part V, §8; global stage 4), in the hair head frame
 * of hair/scalp.ts (origin at the head joint, x = the character's left, y = backwards, z = up).
 *
 * 1. Roots: area-uniform candidates on the scalp triangles (seeded PRNG), thinned by Poisson-disk dart throwing
 *    (radius shrinking from 0.75 × the hexagonal spacing until `guides` roots are accepted): uniform density per area
 *    with no two roots closer than the accepted radius.
 * 2. Growth (per guide, at 4 × the output resolution, then resampled to `points` equal arc-length points):
 *    - direction field: radially away from the crown whorl (behind the vertex, at x = parting), away from the parting
 *      line, towards gravity, or towards a tie point, per style (STYLE_PRESETS);
 *    - root lift out of the scalp from `volume`; gravity droop (curvature towards −z); the strand follows the flow
 *      field near the scalp; a hair layer keeps it outside the head surface by 2 mm + volume × 12 mm (reached over
 *      the first 2 cm), and outside any extra colliders (neck, shoulders);
 *    - length jitter (uniform ± lengthJitter), curl (a helix of curlRadius and curlFrequency turns/m around the grown
 *      centreline, ramped in over the first 10 mm so the root stays on the scalp);
 *    - styles: buzz and short follow the whorl flow; bob and long part and fall (bob is cut at the chin); ponytail
 *      gathers every strand to a tie point behind the head, then hangs; afro grows out radially with high volume and
 *      tight curl; braid gathers at the nape into three bundles interleaved along a hanging path.
 * 3. Children (L0): each child interpolates the three nearest guides (inverse root distance) from a root near its
 *    guide, then is pulled towards its clump guide by clumpTightness along the strand (childStrands).
 *
 * Deterministic: integer PRNG streams derived from spec.seed (roots, lengths, phases, children), no Math.random, no
 * clock; the same spec on the same scalp gives bit-identical strands (same JavaScript engine); another seed gives
 * other strands. Every number of the spec is validated by GroomSpecSchema; values outside are refused, not clamped.
 */
import { z } from 'zod';
import { GroomSpecSchema, HAIR_STYLES, type GroomSpec, type GroomSpecInput, type HairStyle, type RigidFrame, type StrandSet, type V3 } from '../contracts.js';
import { prng as mulberry32 } from '../../../core/math.js';
import { digest } from '../timeline.js';
import { projectInPlace, radialRadius, radialSurfaceKey, touches, type HairCollider, type RadialSurface } from './collision.js';
import type { ScalpMesh } from './scalp.js';

/**
 * 1.4.1: the strands change through collision 1.5.1, whose radialRadius fades to 0 beyond the edge of a solid's data
 * instead of ending there (the projection and `touches` of the head and of radial body solids read the fade); groomKey
 * does not read the collision version, so the groom version carries it. Every place here that reads the head surface
 * as a position on the head reads it with `'cut'`, the 1.5.0 edge: the whorl and tie points' radius (with its 0.09 m
 * fallback where the head has no data), the height above the head that weights the flow, and the pull back to the
 * hair layer. Beyond the head's data a faded radius is not a height above the head. On the e2e-01 scalp fixtures
 * (base, field, helmet) with the neck and shoulder colliders every style grows bit-identical to 1.4.0; with the
 * e2e-01 torso as a collider long hair moves (it no longer stays inside the torso's faded edge;
 * docs/engines/character-detail.md).
 * 1.4.2: collision 1.6.0, whose radialRadius goes on below the lowest row of a solid's grid, for the same reason. The
 * seven styles grow bit-identical to 1.4.1 on the five e2e heads and, with the torso as a collider, on the fixture.
 */
export const GROOM_VERSION = '1.4.2';

// ---------------------------------------------------------------------------------------------------------------
// Spec

export class GroomSpecError extends Error {
  constructor(readonly problems: string[]) {
    super(`groom: invalid spec: ${problems.join('; ')}`);
    this.name = 'GroomSpecError';
  }
}

/** Parse a groom spec; throws GroomSpecError listing every problem (path: message, the value given). */
export function parseGroomSpec(input: unknown): GroomSpec {
  const r = GroomSpecSchema.safeParse(input);
  if (r.success) return r.data;
  const get = (path: readonly PropertyKey[]): unknown => path.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<PropertyKey, unknown>)[k] : undefined), input);
  throw new GroomSpecError(
    r.error.issues.map((i: z.ZodIssue) => {
      const v = get(i.path);
      return `${i.path.join('.') || '(spec)'}: ${i.message}${v !== undefined && typeof v !== 'object' ? ` (got ${JSON.stringify(v)})` : ''}`;
    }),
  );
}

/** Structural behaviour of a style; the numbers a user can set come from the spec (preset defaults below). */
export interface StylePreset {
  style: HairStyle;
  /** spec defaults of the style (the user's values override them) */
  defaults: Omit<GroomSpecInput, 'style'>;
  flow: 'whorl' | 'parted' | 'tie' | 'radial';
  /** curvature towards gravity (1/m) */
  droop: number;
  /** how fast the direction turns to the flow field near the scalp (1/m) */
  follow: number;
  /** root lift = volume × lift (share of the normal in the first direction) */
  lift: number;
  /** bob: strands end at the chin */
  cutAtChin?: boolean;
  /** where strands are gathered: behind the crown (ponytail) or at the nape (braid) */
  tie?: 'crown-back' | 'nape';
  braid?: boolean;
  /** MakeHuman card asset of the character catalog for this style (representations.ts), null when none */
  card: string | null;
}

/**
 * Children per guide of the style presets (the schema's largest value): ~26 000 strands for 400 guides. With 1.0.0's 12
 * the renders showed the scalp through the hair (projected strand area / scalp area 0.05–3.35 by style); with 64 and
 * the representations' underlayer they read as a head of hair (docs/character-detail/VISUAL_VALIDATION.md, Hair).
 */
export const RENDER_CHILDREN = 64;

/**
 * Strand width of the style presets (m, at the root; GroomSpecSchema allows 0.02–0.5 mm, its default is 0.08 mm).
 * A head of real hair is ~10⁵ strands of ~0.07 mm: ~7 m of strand width side by side. The presets render 400 guides ×
 * RENDER_CHILDREN ≈ 26 000 strands; at 0.08 mm that is ~2 m, and the renders showed skin between the strands at the
 * ears, the nape and the parting (round C). 0.24 mm gives ~6 m, close to real hair's coverage with a quarter of the
 * strands. A render-density choice like RENDER_CHILDREN, not a measured hair diameter (1.3.0).
 */
export const RENDER_THICKNESS = 0.00024;

export const STYLE_PRESETS: Readonly<Record<HairStyle, StylePreset>> = {
  buzz: {
    style: 'buzz',
    defaults: { length: 0.006, points: 4, volume: 0.05, guides: 600, childrenPerGuide: RENDER_CHILDREN, thickness: RENDER_THICKNESS, stiffness: 0.95, damping: 0.3 },
    flow: 'whorl',
    droop: 0,
    follow: 400,
    lift: 0.3,
    card: null,
  },
  short: {
    style: 'short',
    defaults: { childrenPerGuide: RENDER_CHILDREN, thickness: RENDER_THICKNESS, length: 0.06, points: 8, volume: 0.3, stiffness: 0.7, damping: 0.2 },
    flow: 'whorl',
    droop: 12,
    follow: 50,
    lift: 0.5,
    card: 'short02',
  },
  bob: {
    style: 'bob',
    defaults: { childrenPerGuide: RENDER_CHILDREN, thickness: RENDER_THICKNESS, length: 0.24, points: 16, volume: 0.25, stiffness: 0.5, damping: 0.15 },
    flow: 'parted',
    droop: 30,
    follow: 40,
    lift: 0.4,
    cutAtChin: true,
    card: 'bob01',
  },
  ponytail: {
    style: 'ponytail',
    defaults: { childrenPerGuide: RENDER_CHILDREN, thickness: RENDER_THICKNESS, length: 0.38, points: 24, volume: 0.15, stiffness: 0.45, damping: 0.15 },
    flow: 'tie',
    droop: 30,
    follow: 60,
    lift: 0.2,
    tie: 'crown-back',
    card: 'ponytail01',
  },
  long: {
    style: 'long',
    defaults: { childrenPerGuide: RENDER_CHILDREN, thickness: RENDER_THICKNESS, length: 0.45, points: 24, volume: 0.2, stiffness: 0.4, damping: 0.12 },
    flow: 'parted',
    droop: 35,
    follow: 40,
    lift: 0.4,
    card: 'long01',
  },
  afro: {
    style: 'afro',
    defaults: {
      childrenPerGuide: RENDER_CHILDREN,
      thickness: RENDER_THICKNESS,
      length: 0.09,
      points: 32,
      volume: 0.9,
      curlRadius: 0.003,
      curlFrequency: 60,
      stiffness: 0.8,
      damping: 0.25,
      clumpTightness: 0.3,
    },
    flow: 'radial',
    droop: 2,
    follow: 5,
    lift: 1,
    card: 'afro01',
  },
  braid: {
    style: 'braid',
    defaults: { childrenPerGuide: RENDER_CHILDREN, thickness: RENDER_THICKNESS, length: 0.42, points: 24, volume: 0.1, stiffness: 0.55, damping: 0.15, clumpTightness: 0.8 },
    flow: 'tie',
    droop: 30,
    follow: 60,
    lift: 0.2,
    tie: 'nape',
    braid: true,
    card: 'braid01',
  },
};

/** A spec from a style's preset defaults and overrides (validated). */
export function groomPreset(style: HairStyle, overrides: Partial<GroomSpecInput> = {}): GroomSpec {
  if (!(HAIR_STYLES as readonly string[]).includes(style)) throw new GroomSpecError([`style: unknown style ${JSON.stringify(style)} (${HAIR_STYLES.join(', ')})`]);
  return parseGroomSpec({ ...STYLE_PRESETS[style].defaults, ...overrides, style });
}

// ---------------------------------------------------------------------------------------------------------------
// Deterministic random numbers

/** mulberry32: 32-bit integer state, uniform in [0, 1) (core/math.ts `prng`). */
export { mulberry32 };

/** An independent stream per purpose: the seed mixed with the stream name (FNV-1a), so streams do not shift each other. */
export function stream(seed: number, name: string): () => number {
  let h = 0x811c9dc5 ^ (seed >>> 0);
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  return mulberry32(h);
}

// ---------------------------------------------------------------------------------------------------------------
// Vector helpers

const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: ArrayLike<number>, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: ArrayLike<number>): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: ArrayLike<number>): V3 => {
  const l = len(a);
  return l > 1e-15 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};
const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const DOWN: V3 = [0, 0, -1];

/** A unit vector perpendicular to n. */
function perpendicular(n: V3): V3 {
  const a: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return norm(cross(n, a));
}

// ---------------------------------------------------------------------------------------------------------------
// Roots

export interface RootSampling {
  roots: Float64Array;
  normals: Float64Array;
  /** scalp triangle of each root */
  triangle: Int32Array;
  /** Poisson-disk radius the last root was accepted with, and the hexagonal spacing for the count (m) */
  radius: number;
  hexSpacing: number;
}

/** Area-uniform, Poisson-disk thinned roots on the scalp (see the module comment). */
export function sampleRoots(scalp: ScalpMesh, count: number, seed: number): RootSampling {
  const T = scalp.triangles,
    P = scalp.positions,
    A = scalp.triangleArea;
  const nt = A.length;
  const cum = new Float64Array(nt);
  let acc = 0;
  for (let t = 0; t < nt; t++) cum[t] = acc += A[t];
  const rnd = stream(seed, 'roots');
  const nc = Math.max(8 * count, 2000);
  const cand = new Float64Array(nc * 3),
    candN = new Float64Array(nc * 3),
    candT = new Int32Array(nc);
  for (let k = 0; k < nc; k++) {
    const x = rnd() * acc;
    let lo = 0,
      hi = nt - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (cum[m] < x) lo = m + 1;
      else hi = m;
    }
    let u = rnd(),
      v = rnd();
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    const a = T[3 * lo],
      b = T[3 * lo + 1],
      c = T[3 * lo + 2];
    for (let i = 0; i < 3; i++) {
      cand[3 * k + i] = P[3 * a + i] + u * (P[3 * b + i] - P[3 * a + i]) + v * (P[3 * c + i] - P[3 * a + i]);
      candN[3 * k + i] = scalp.normals[3 * a + i] * (1 - u - v) + scalp.normals[3 * b + i] * u + scalp.normals[3 * c + i] * v;
    }
    const n = norm([candN[3 * k], candN[3 * k + 1], candN[3 * k + 2]]);
    candN.set(n, 3 * k);
    candT[k] = lo;
  }
  const hex = Math.sqrt((2 * acc) / (Math.sqrt(3) * count));
  let r = 0.75 * hex;
  const taken = new Uint8Array(nc);
  const out: number[] = [];
  const grid = new Map<string, number[]>();
  let cell = r;
  const key = (i: number, j: number, k: number): string => `${i},${j},${k}`;
  const rebuild = (): void => {
    grid.clear();
    for (const k of out) {
      const g = key(Math.floor(cand[3 * k] / cell), Math.floor(cand[3 * k + 1] / cell), Math.floor(cand[3 * k + 2] / cell));
      const l = grid.get(g);
      if (l) l.push(k);
      else grid.set(g, [k]);
    }
  };
  while (out.length < count && r > 1e-6) {
    for (let k = 0; k < nc && out.length < count; k++) {
      if (taken[k]) continue;
      const ci = Math.floor(cand[3 * k] / cell),
        cj = Math.floor(cand[3 * k + 1] / cell),
        ck = Math.floor(cand[3 * k + 2] / cell);
      let ok = true;
      for (let a = ci - 1; a <= ci + 1 && ok; a++)
        for (let b = cj - 1; b <= cj + 1 && ok; b++)
          for (let c = ck - 1; c <= ck + 1 && ok; c++)
            for (const j of grid.get(key(a, b, c)) ?? [])
              if (Math.hypot(cand[3 * j] - cand[3 * k], cand[3 * j + 1] - cand[3 * k + 1], cand[3 * j + 2] - cand[3 * k + 2]) < r) {
                ok = false;
                break;
              }
      if (!ok) continue;
      taken[k] = 1;
      out.push(k);
      const g = key(ci, cj, ck);
      const l = grid.get(g);
      if (l) l.push(k);
      else grid.set(g, [k]);
    }
    if (out.length < count) {
      r *= 0.85;
      cell = r;
      rebuild();
    }
  }
  if (out.length < count) throw new Error(`groom: could only place ${out.length} of ${count} roots on the scalp`);
  const roots = new Float64Array(count * 3),
    normals = new Float64Array(count * 3),
    triangle = new Int32Array(count);
  out.forEach((k, i) => {
    roots.set(cand.subarray(3 * k, 3 * k + 3), 3 * i);
    normals.set(candN.subarray(3 * k, 3 * k + 3), 3 * i);
    triangle[i] = candT[k];
  });
  return { roots, normals, triangle, radius: r, hexSpacing: hex };
}

// ---------------------------------------------------------------------------------------------------------------
// Growth

/** What a groom grows against (head frame). */
export interface GroomContext {
  scalp: ScalpMesh;
  /** the head surface strands stay outside of (hair layer); default: the scalp's cranium ellipsoid as a radial surface */
  head: RadialSurface;
  /** further solids (neck, shoulders) at rest in the head frame */
  colliders?: readonly HairCollider[];
}

export interface Groom {
  spec: GroomSpec;
  version: string;
  /** content key: spec, scalp, head surface, colliders, version */
  key: string;
  strands: StrandSet;
  /** grown length of each strand (m, after cuts) */
  lengths: Float64Array;
  /** braid bundle of each strand (0, 1, 2), −1 when not braided */
  bundle: Int8Array;
  /** the point index where a gathered strand reaches its tie (−1 when not gathered) */
  tieIndex: Int32Array;
  tie: V3 | null;
  sampling: Pick<RootSampling, 'radius' | 'hexSpacing'>;
  /** helix resolution: points per curl turn in the guides (Infinity without curl) */
  curl: { radius: number; frequency: number; pointsPerTurn: number; resolved: boolean };
  notes: string[];
}

/** Parameters of the hair layer (m): height base + volume × perVolume reached over `ramp`; `hug` (1/m) pulls hair lying on the head back to the layer. */
export const HAIR_LAYER = { base: 0.002, perVolume: 0.012, ramp: 0.02, hug: 150 } as const;

/** Crown whorl: on the head surface behind the vertex (azimuth 180°, elevation 55° from the cranium centre), at x = parting. */
export function whorlPoint(ctx: GroomContext, parting: number): V3 {
  const el = (55 * Math.PI) / 180;
  const d: V3 = norm([parting / 0.09, Math.cos(el), Math.sin(el)]);
  const R = radialRadius(ctx.head, d, 'cut') || 0.09;
  return add(ctx.head.center, mul(d, R));
}

/** Where gathered strands round the ear (groom 1.4.0; m and degrees of azimuth from the face). */
export const EAR_ROUTE = { above: 0.008, front: 12, behind: 10, climb: 0.01 } as const;

/**
 * Direction of a gathered strand on its way to the tie near the ear: beside the ear (azimuth from EAR_ROUTE.front
 * degrees in front of it to EAR_ROUTE.behind behind it) and below EAR_ROUTE.above over its top it does not descend
 * and climbs towards that line (fully EAR_ROUTE.climb below it); elsewhere `dir` as given. Azimuth from the cranium
 * centre, 0 at the face, as the scalp landmarks'.
 */
export function routeOverEar(dir: V3, p: V3, centre: V3, ear: { topZ: number; frontAzimuth: number; backAzimuth: number }): V3 {
  const az = (Math.atan2(Math.abs(p[0] - centre[0]), -(p[1] - centre[1])) * 180) / Math.PI;
  const line = ear.topZ + EAR_ROUTE.above;
  if (az < ear.frontAzimuth - EAR_ROUTE.front || az > ear.backAzimuth + EAR_ROUTE.behind || p[2] >= line) return dir;
  const climb = smooth((line - p[2]) / EAR_ROUTE.climb);
  return norm([dir[0], dir[1], Math.max(dir[2], 0) + climb]);
}

/** Tie point of a gathered style (head frame), 15 mm off the head surface. */
export function tiePoint(ctx: GroomContext, kind: 'crown-back' | 'nape'): V3 {
  const l = ctx.scalp.landmarks;
  const c = ctx.head.center;
  const zt = kind === 'crown-back' ? l.ear.topZ + 0.35 * (l.crownZ - l.ear.topZ) : l.ear.bottomZ + 0.005;
  const el = Math.asin(Math.max(-0.99, Math.min(0.99, (zt - c[2]) / 0.1)));
  const d: V3 = norm([0, Math.cos(el), Math.sin(el)]);
  const R = radialRadius(ctx.head, d, 'cut') || 0.09;
  const p = add(c, mul(d, R + 0.015));
  return [0, p[1], zt];
}

/**
 * The face region parted styles are combed away from (grooming only): an ellipsoid from 15 mm above the brows to
 * 20 mm below the chin, 70 mm to each side of the midline, centred on the brows' front and reaching 40 mm in front of
 * it and 40 mm behind it (into the forehead, temples and cheeks). Points in it are pushed out radially from its centre.
 */
export function faceKeepOut(ctx: GroomContext): Extract<HairCollider, { kind: 'ellipsoid' }> {
  const l = ctx.scalp.landmarks;
  const top = l.browTopZ + 0.015,
    bottom = l.chinZ - 0.02;
  return { kind: 'ellipsoid', id: 'face-keep-out', center: [l.centre[0], l.browFrontY, (top + bottom) / 2], radii: [0.07, 0.04, (top - bottom) / 2] };
}

/** Outward normal of the head surface at a point (direction from the centre). */
const radialNormal = (ctx: GroomContext, p: V3): V3 => norm(sub(p, ctx.head.center));

function flowAt(ctx: GroomContext, preset: StylePreset, spec: GroomSpec, p: V3, whorl: V3, tie: V3 | null): V3 {
  const n = radialNormal(ctx, p);
  const tangent = (v: V3): V3 => {
    const t = sub(v, mul(n, dot(v, n)));
    return len(t) > 1e-9 ? norm(t) : perpendicular(n);
  };
  const side = Math.sign(p[0] - spec.parting) || 1;
  const front = p[1] < whorl[1] ? 1 : 0;
  switch (preset.flow) {
    case 'radial':
      return n;
    case 'tie': {
      // front roots go back over the head first (not down the cheek)
      const f = smooth((ctx.head.center[1] - p[1]) / 0.05);
      return tangent(add(norm(sub(tie!, p)), [0, 0.8 * f, 0.3 * f]));
    }
    case 'whorl': {
      const radial = tangent(sub(p, whorl));
      return tangent(add(add(radial, mul([side, 0, 0], 0.8 * front)), mul(DOWN, 0.2)));
    }
    case 'parted': {
      // away from the parting and down; front roots also back, so the face stays clear. The parting ends at the crown:
      // behind it the sideways pull fades and hair falls straight down (1.0.0 parted the back of the head down to the
      // nape, which showed the neck between two curtains). Below the ears the hair turns a little backwards, so long
      // hair falls behind the shoulders instead of spreading over them.
      const f = front * smooth((whorl[1] - p[1]) / 0.08);
      const behind = smooth((p[1] - whorl[1]) / 0.05);
      const below = smooth((ctx.scalp.landmarks.ear.topZ - p[2]) / 0.06);
      const away = mul([side, 0, 0], (1 + 0.5 * f) * (1 - behind));
      const back = mul([0, 1, 0], 0.8 * f + 0.5 * below);
      return tangent(add(add(away, back), mul(DOWN, 1.2 - 0.9 * f)));
    }
  }
}

/**
 * Direction of a strand resting on the body (shoulders, back, chest; not the head): down the surface, but with the
 * sideways part damped and a pull to the back or the front of the shoulder ridge (taken under the cranium centre).
 * Without it a strand slid frictionless down the slope of the shoulder and along the upper arm, and long hair spread
 * over both shoulders like a thin sheet (seen in the renders). A grooming rule, not friction physics.
 */
export const RESTING = { sideways: 0.25, toRidgeSide: 0.6 } as const;
function restingDirection(n: V3, p: V3, ctx: GroomContext): V3 {
  let t = sub(DOWN, mul(n, dot(DOWN, n)));
  t = [t[0] * RESTING.sideways, t[1], t[2]];
  const side = p[1] >= ctx.head.center[1] ? 1 : -1;
  t = add(t, [0, RESTING.toRidgeSide * side, 0]);
  t = sub(t, mul(n, dot(t, n)));
  return len(t) > 1e-9 ? norm(t) : DOWN;
}

/** Keep a point outside the head layer (and the extra colliders); returns the surface normal when it was moved. */
function keepOut(ctx: GroomContext, p: V3, offset: number, guard?: HairCollider | null): V3 | null {
  const q = [p[0], p[1], p[2]];
  let moved = projectInPlace(q, 0, ctx.head, offset);
  for (const c of ctx.colliders ?? []) moved = projectInPlace(q, 0, c, 0.002) || moved;
  if (guard) moved = projectInPlace(q, 0, guard, 0) || moved;
  if (!moved) return null;
  const n = norm(sub(q, p));
  p[0] = q[0];
  p[1] = q[1];
  p[2] = q[2];
  return n;
}

/** Polyline resampled to n points equally spaced in arc length. */
export function resample(line: readonly V3[], n: number): V3[] {
  const s = [0];
  for (let i = 1; i < line.length; i++) s.push(s[i - 1] + len(sub(line[i], line[i - 1])));
  const L = s[s.length - 1];
  const out: V3[] = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const t = (k / (n - 1)) * L;
    while (j < line.length - 2 && s[j + 1] < t) j++;
    const seg = s[j + 1] - s[j];
    const u = seg > 0 ? Math.min(1, Math.max(0, (t - s[j]) / seg)) : 0;
    out.push(add(line[j], mul(sub(line[j + 1], line[j]), u)));
  }
  return out;
}

/** Braid: lateral and depth offset of bundle b at arc u (m) along the braid (three interleaved bundles). */
export function braidOffset(b: number, u: number, opts = BRAID): [number, number] {
  const ph = (2 * Math.PI * u) / opts.period + (2 * Math.PI * b) / 3;
  return [opts.halfWidth * Math.sin(ph), opts.halfDepth * Math.sin(2 * ph)];
}
/** Braid geometry (m): one full cycle every `period`, ±halfWidth across, ±halfDepth front–back, bundle radius. */
export const BRAID = { period: 0.06, halfWidth: 0.011, halfDepth: 0.006, bundleRadius: 0.003 } as const;

/** Grow the guide strands of a spec on a scalp. */
export function growGroom(specInput: GroomSpec | GroomSpecInput, ctx: GroomContext): Groom {
  const spec = parseGroomSpec(specInput);
  const preset = STYLE_PRESETS[spec.style];
  const notes: string[] = [];
  const n = spec.guides,
    np = spec.points;
  const sampling = sampleRoots(ctx.scalp, n, spec.seed);
  const rLen = stream(spec.seed, 'length'),
    rPhase = stream(spec.seed, 'phase'),
    rTie = stream(spec.seed, 'tie');
  const whorl = whorlPoint(ctx, spec.parting);
  const tie = preset.tie ? tiePoint(ctx, preset.tie) : null;
  const lm = ctx.scalp.landmarks;
  const cutZ = preset.cutAtChin ? lm.chinZ + 0.005 : -Infinity;
  // parted styles are combed away from the face: a keep-out ellipsoid over the face while grooming (not a collider)
  const faceGuard: HairCollider | null = preset.flow === 'parted' ? faceKeepOut(ctx) : null;
  const positions = new Float64Array(n * np * 3);
  const lengths = new Float64Array(n);
  const bundle = new Int8Array(n).fill(-1);
  const tieIndex = new Int32Array(n).fill(-1);
  const fine = 4 * (np - 1);
  const xs: number[] = [];
  for (let i = 0; i < n; i++) xs.push(sampling.roots[3 * i]);
  const xSorted = [...xs].sort((a, b) => a - b);
  const hairline = preset.flow === 'radial' ? scalpHairline(ctx.scalp) : null;
  const third = (k: number): number => xSorted[Math.floor((k * (n - 1)) / 3)];
  for (let i = 0; i < n; i++) {
    const root: V3 = [sampling.roots[3 * i], sampling.roots[3 * i + 1], sampling.roots[3 * i + 2]];
    const nrm: V3 = [sampling.normals[3 * i], sampling.normals[3 * i + 1], sampling.normals[3 * i + 2]];
    // a curled strand of length L spans less: its centreline is L / √(1 + (2π r f)²)
    const stretch = Math.sqrt(1 + (2 * Math.PI * spec.curlRadius * spec.curlFrequency) ** 2);
    const L = (spec.length * (1 + spec.lengthJitter * (2 * rLen() - 1))) / stretch;
    const phase = 2 * Math.PI * rPhase();
    const ds = L / fine;
    let lift = Math.min(1, spec.volume * preset.lift);
    // radial grooms (afro): roots near the hairline lie flatter and lean out over the hairline (towards the nearest
    // hairline point) instead of pointing straight out (1.2.0: the front hairline was seen end-on, the scalp between
    // the strands; measured with hair/measures.ts strandZoneCoverage — leaning in over the scalp covered less)
    let lean: V3 | null = null;
    if (preset.flow === 'radial' && hairline) {
      const [dist, inward] = hairline(root, nrm);
      const near = 1 - smooth(dist / RADIAL_HAIRLINE.band);
      if (near > 0 && inward) {
        lift *= 1 - (1 - RADIAL_HAIRLINE.lift) * near;
        lean = mul(inward, -near); // outward: towards the hairline
      }
    }
    const offsetAt = (s: number): number => HAIR_LAYER.base + spec.volume * HAIR_LAYER.perVolume * Math.min(1, s / HAIR_LAYER.ramp);
    let p: V3 = [...root];
    const flow0 = flowAt(ctx, preset, spec, p, whorl, tie);
    let dir = norm(add(mul(nrm, lift), mul(lean ? norm(add(mul(flow0, 1 - len(lean)), lean)) : flow0, 1 - lift)));
    const line: V3[] = [[...p]];
    let s = 0;
    let gatheredAt = -1;
    // gathered styles: each strand's own point in the tie (offset in the plane across the tail, ≤ 10 mm)
    let tieOwn: V3 | null = null;
    if (tie) {
      const a = 2 * Math.PI * rTie(),
        r = 0.01 * Math.sqrt(rTie());
      tieOwn = add(tie, [r * Math.cos(a), 0, r * Math.sin(a)]);
      if (preset.braid) bundle[i] = root[0] < third(1) ? 0 : root[0] > third(2) ? 2 : 1;
    }
    for (let k = 1; k <= fine; k++) {
      if (tieOwn && gatheredAt < 0) {
        // to the tie along the head
        const toTie = sub(tieOwn, p);
        if (len(toTie) <= ds * 1.5) {
          p = [...tieOwn];
          line.push([...p]);
          s += len(toTie);
          gatheredAt = line.length - 1;
          dir = norm([0, 0.05, -1]);
          continue;
        }
        const f = flowAt(ctx, preset, spec, p, whorl, tieOwn);
        const w = smooth(1 - len(toTie) / 0.05);
        dir = norm(add(dir, mul(sub(norm(add(mul(f, 1 - w), mul(norm(toTie), w))), dir), Math.min(1, preset.follow * ds))));
        // the last 2 cm go straight to the tie (a turning strand could otherwise circle it without arriving)
        if (len(toTie) < 0.02) dir = norm(toTie);
        // round the ear from above: no descent beside the ear before the strand is behind it (1.3.0 went straight
        // across it to the nape tie: an orange lit-through glow at the braid's nape, cards over the ear, round G)
        else dir = routeOverEar(dir, p, ctx.scalp.cranium.center, lm.ear);
      } else if (tieOwn) {
        // hanging tail: gravity droop
        dir = norm(add(dir, mul(sub(DOWN, mul(dir, dot(DOWN, dir))), preset.droop * ds)));
      } else {
        const f = flowAt(ctx, preset, spec, p, whorl, tie);
        const near = smooth(1 - (len(sub(p, ctx.head.center)) - (radialRadius(ctx.head, sub(p, ctx.head.center), 'cut') || 0)) / 0.03);
        dir = norm(add(dir, mul(sub(f, dir), Math.min(1, preset.follow * ds) * near)));
        dir = norm(add(dir, mul(sub(DOWN, mul(dir, dot(DOWN, dir))), preset.droop * ds)));
      }
      // hair that lies on the cranium is pulled back to its layer (volume sets the layer height, not a drift); not
      // below the ear top, where it hangs (pulling it in there makes strands loop around the ears) — except a gathered
      // strand on its way to the tie, which is pulled tight along the head (1.3.0: braid strands crossed the nape
      // 5.4 mm (median) to 18.8 mm above the head, a sheet that light shone through: an orange band in the renders)
      if (preset.flow !== 'radial' && (gatheredAt < 0 || !tieOwn) && (p[2] > lm.ear.topZ + 0.01 || (tieOwn && gatheredAt < 0))) {
        const rel = sub(p, ctx.head.center);
        const R = radialRadius(ctx.head, rel, 'cut');
        const h = len(rel) - R - offsetAt(s);
        if (R > 0 && h > 0 && h < 0.03) dir = norm(add(dir, mul(norm(rel), -Math.min(1, h / 0.004) * Math.min(1, HAIR_LAYER.hug * ds))));
      }
      const prev: V3 = [...p];
      p = add(p, mul(dir, ds));
      // resting on the body: within 2 mm of a body collider (not where a radial collider has no surface: 1.2.0)
      const onBody = (ctx.colliders ?? []).some((c) => touches(c, p, 0.002));
      const hit = keepOut(ctx, p, offsetAt(s + ds), faceGuard);
      if (hit) {
        // keep the step length (projection would add arc length), then make sure the point is out
        dir = norm(sub(p, prev));
        p = add(prev, mul(dir, ds));
        keepOut(ctx, p, offsetAt(s + ds), faceGuard);
        if (onBody && !tieOwn) dir = restingDirection(hit, p, ctx);
      }
      s += ds;
      line.push([...p]);
      if (p[2] < cutZ) break;
    }
    // tail of a braid: bundle offsets along the hanging part
    let grown = line;
    if (preset.braid && gatheredAt >= 0) grown = braidTail(line, gatheredAt, bundle[i], phase, rTie, ctx);
    // curl around the centreline
    if (spec.curlRadius > 0 && spec.curlFrequency > 0) grown = addCurl(grown, spec.curlRadius, spec.curlFrequency, phase);
    // the strand is as long as drawn from the spec: lifting it out of the skin, weaving and keeping it off the head
    // add arc length (a 6 mm buzz gained 25 %), so the grown line is cut back to that length
    grown = trimToLength(grown, L * stretch);
    // cut: the bob ends at the chin line
    if (Number.isFinite(cutZ)) {
      const k = grown.findIndex((q) => q[2] < cutZ);
      if (k > 1) grown = grown.slice(0, k);
    }
    const out = resample(grown, np);
    out[0] = [...root];
    // keep resampled points outside (curl and resampling can dip into the layer) without adding length: push out,
    // restore the segment lengths from the root, three times, then push out last
    const segLen = out.slice(1).map((q, k) => len(sub(q, out[k])));
    for (let it = 0; it < 3; it++) {
      for (let k = 1; k < np; k++) keepOut(ctx, out[k], HAIR_LAYER.base * 0.5);
      for (let k = 1; k < np; k++) out[k] = add(out[k - 1], mul(norm(sub(out[k], out[k - 1])), segLen[k - 1]));
    }
    for (let k = 1; k < np; k++) keepOut(ctx, out[k], HAIR_LAYER.base * 0.5);
    let Ls = 0;
    for (let k = 0; k < np; k++) {
      positions.set(out[k], 3 * (i * np + k));
      if (k) Ls += len(sub(out[k], out[k - 1]));
    }
    lengths[i] = Ls;
    if (gatheredAt >= 0) tieIndex[i] = Math.round((gatheredAt / Math.max(1, line.length - 1)) * (np - 1));
  }
  const segment = new Float64Array(n * (np - 1));
  for (let i = 0; i < n; i++)
    for (let k = 0; k < np - 1; k++) {
      const a = 3 * (i * np + k),
        b = a + 3;
      segment[i * (np - 1) + k] = Math.hypot(positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]);
    }
  // the helix turns curlFrequency times per metre of its centreline, which is the strand length / stretch (see above);
  // no curl (radius or frequency 0): Infinity points per turn
  const curled = spec.curlRadius > 0 && spec.curlFrequency > 0;
  const turns = curled ? (spec.curlFrequency * spec.length) / Math.sqrt(1 + (2 * Math.PI * spec.curlRadius * spec.curlFrequency) ** 2) : 0;
  const ppt = turns > 0 ? (np - 1) / turns : Infinity;
  const resolved = ppt >= 4;
  if (curled && !resolved) notes.push(`curl is under-sampled in the guides: ${ppt.toFixed(1)} points per turn (< 4); raise points or add the curl at render time`);
  if (preset.cutAtChin) notes.push(`cut at the chin line (z = ${(cutZ * 1000).toFixed(0)} mm, head frame)`);
  const strands: StrandSet = { count: n, points: np, positions, roots: Float64Array.from(sampling.roots), normals: Float64Array.from(sampling.normals), segment };
  return {
    spec,
    version: GROOM_VERSION,
    key: groomKey(spec, ctx),
    strands,
    lengths,
    bundle,
    tieIndex,
    tie,
    sampling: { radius: sampling.radius, hexSpacing: sampling.hexSpacing },
    curl: { radius: spec.curlRadius, frequency: spec.curlFrequency, pointsPerTurn: ppt, resolved },
    notes,
  };
}

/**
 * Radial grooms at the hairline (estimates, chosen by measuring the coverage of the front band and looking at renders):
 * within `band` of the hairline the root lift falls to `lift` × the style's and the strand leans out over the hairline
 * (towards the nearest hairline point), the way the front of a rounded afro covers its hairline. Measured on e2e-01
 * (front view, strand coverage of the scalp's front zone): 0.660 → 0.711; of the first 10 mm behind the hairline
 * 0.466 → 0.543 (bare 52 % → 41 %). Leaning in over the scalp instead lowered the coverage.
 */
export const RADIAL_HAIRLINE = { band: 0.045, lift: 0.2, source: 'estimate (round B2: afro front band coverage, renders)' } as const;

/**
 * Distance from a point on the scalp to the scalp's hairline (its boundary vertices) and the unit direction in the
 * scalp's tangent plane (normal n) away from the nearest hairline point; null direction when the point is on it.
 */
export function scalpHairline(scalp: ScalpMesh): (p: V3, n: V3) => [number, V3 | null] {
  const T = scalp.triangles,
    P = scalp.positions;
  const edges = new Map<string, number>();
  const key = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`);
  for (let t = 0; t < T.length; t += 3)
    for (const [a, b] of [
      [T[t], T[t + 1]],
      [T[t + 1], T[t + 2]],
      [T[t + 2], T[t]],
    ])
      edges.set(key(a, b), (edges.get(key(a, b)) ?? 0) + 1);
  const boundary = new Set<number>();
  for (const [k, n] of edges) if (n === 1) for (const v of k.split(',')) boundary.add(Number(v));
  const B = [...boundary].sort((a, b) => a - b).map((v) => [P[3 * v], P[3 * v + 1], P[3 * v + 2]] as V3);
  return (p, n) => {
    let best: V3 | null = null,
      bd = Infinity;
    for (const b of B) {
      const d = len(sub(p, b));
      if (d < bd) {
        bd = d;
        best = b;
      }
    }
    if (!best) return [Infinity, null];
    const away = sub(p, best);
    const t = sub(away, mul(n, dot(away, n)));
    return [bd, len(t) > 1e-9 ? norm(t) : null];
  };
}

/** The first `length` metres of a polyline (the last point interpolated); the whole line when it is shorter. */
export function trimToLength(line: readonly V3[], length: number): V3[] {
  const out: V3[] = [[...line[0]] as V3];
  let s = 0;
  for (let k = 1; k < line.length; k++) {
    const d = len(sub(line[k], line[k - 1]));
    if (s + d >= length) {
      const t = d > 0 ? (length - s) / d : 0;
      out.push(add(line[k - 1], mul(sub(line[k], line[k - 1]), t)));
      return out;
    }
    s += d;
    out.push([...line[k]] as V3);
  }
  return out;
}

/** Content key of a groom: every input that can change the strands (radial surfaces by every field radialRadius reads). */
export function groomKey(spec: GroomSpec, ctx: GroomContext): string {
  return digest({
    kind: 'hair-groom',
    version: GROOM_VERSION,
    spec: spec as unknown as Record<string, unknown>,
    scalp: { positions: ctx.scalp.positions, triangles: ctx.scalp.triangles, landmarks: ctx.scalp.landmarks as unknown as Record<string, unknown> },
    head: radialSurfaceKey(ctx.head),
    colliders: (ctx.colliders ?? []).map((c) => (c.kind === 'radial' ? radialSurfaceKey(c) : (c as unknown as Record<string, unknown>))),
  });
}

/** Parallel-transport frames along a polyline: tangent and two normals per point. */
function frames(line: readonly V3[]): { t: V3[]; n1: V3[]; n2: V3[] } {
  const t: V3[] = line.map((_, i) => norm(sub(line[Math.min(i + 1, line.length - 1)], line[Math.max(i - 1, 0)])));
  const n1: V3[] = [perpendicular(t[0])];
  for (let i = 1; i < line.length; i++) {
    const a = n1[i - 1];
    const v = sub(a, mul(t[i], dot(a, t[i])));
    n1.push(len(v) > 1e-9 ? norm(v) : perpendicular(t[i]));
  }
  return { t, n1, n2: t.map((ti, i) => cross(ti, n1[i])) };
}

/** A helix of radius r and f turns per metre around a centreline, ramped in over the first 10 mm. */
export function addCurl(line: readonly V3[], r: number, f: number, phase: number): V3[] {
  const { n1, n2 } = frames(line);
  const out: V3[] = [];
  let s = 0;
  for (let i = 0; i < line.length; i++) {
    if (i) s += len(sub(line[i], line[i - 1]));
    const a = 2 * Math.PI * f * s + phase;
    const k = r * smooth(s / 0.01);
    out.push(add(line[i], add(mul(n1[i], k * Math.cos(a)), mul(n2[i], k * Math.sin(a)))));
  }
  return out;
}

/** The hanging part of a braided strand moved onto its bundle (lateral = head x, depth = across the tail). */
function braidTail(line: readonly V3[], from: number, b: number, phase: number, rnd: () => number, ctx: GroomContext): V3[] {
  const out = line.slice(0, from + 1).map((p) => [...p] as V3);
  const tail = line.slice(from);
  const { t } = frames(tail);
  const total = tail.reduce((acc, p, i) => acc + (i ? len(sub(p, tail[i - 1])) : 0), 0);
  const ang = 2 * Math.PI * rnd(),
    rr = BRAID.bundleRadius * Math.sqrt(rnd());
  void phase;
  let u = 0;
  for (let i = 1; i < tail.length; i++) {
    u += len(sub(tail[i], tail[i - 1]));
    const lat: V3 = [1, 0, 0];
    const depth = norm(cross(t[i], lat));
    const [ox, oy] = braidOffset(b, u);
    // gather into the bundle over the first 20 mm, loosen over the last 15 % (the end below the tie-off)
    const w = smooth(u / 0.02) * (1 - smooth((u - 0.85 * total) / (0.15 * total)));
    const own = add(mul(lat, rr * Math.cos(ang)), mul(depth, rr * Math.sin(ang)));
    const p = add(tail[i], add(mul(add(mul(lat, ox), mul(depth, oy)), w), mul(own, 0.3 + 0.7 * w)));
    keepOut(ctx, p, HAIR_LAYER.base);
    out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Children (L0)

export interface ChildBinding {
  /** children per guide; child c of guide g is index g × perGuide + c */
  perGuide: number;
  count: number;
  /** the guide whose clump the child belongs to */
  clump: Int32Array;
  /** three interpolation guides and weights per child */
  guides: Int32Array;
  weights: Float64Array;
  /** child root (head frame) */
  roots: Float64Array;
  /** pull towards the clump guide (0..1) */
  tightness: number;
  /** largest distance from the clump guide away from the root (m) */
  clumpRadius: number;
}

/** Child roots near each guide root (within half the root spacing) and their interpolation weights. */
export function bindChildren(g: Groom): ChildBinding {
  const { strands, spec } = g;
  const per = spec.childrenPerGuide;
  const n = strands.count;
  const count = n * per;
  const rnd = stream(spec.seed, 'children');
  const R = strands.roots;
  const spread = 0.5 * g.sampling.hexSpacing;
  const clump = new Int32Array(count),
    guides = new Int32Array(count * 3),
    weights = new Float64Array(count * 3),
    roots = new Float64Array(count * 3);
  // neighbours of each guide: the 8 nearest roots (brute force, ties by index)
  const near: number[][] = [];
  for (let i = 0; i < n; i++) {
    const d: Array<[number, number]> = [];
    for (let j = 0; j < n; j++) d.push([Math.hypot(R[3 * j] - R[3 * i], R[3 * j + 1] - R[3 * i + 1], R[3 * j + 2] - R[3 * i + 2]), j]);
    d.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    near.push(d.slice(0, Math.min(8, n)).map((x) => x[1]));
  }
  for (let i = 0; i < n; i++) {
    const nrm: V3 = [strands.normals[3 * i], strands.normals[3 * i + 1], strands.normals[3 * i + 2]];
    const e1 = perpendicular(nrm),
      e2 = cross(nrm, e1);
    for (let c = 0; c < per; c++) {
      const k = i * per + c;
      const a = 2 * Math.PI * rnd(),
        r = spread * Math.sqrt(rnd());
      const root = add([R[3 * i], R[3 * i + 1], R[3 * i + 2]], add(mul(e1, r * Math.cos(a)), mul(e2, r * Math.sin(a))));
      roots.set(root, 3 * k);
      clump[k] = i;
      const cand = near[i].map((j) => [Math.hypot(R[3 * j] - root[0], R[3 * j + 1] - root[1], R[3 * j + 2] - root[2]), j] as [number, number]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      const pick = cand.slice(0, Math.min(3, cand.length));
      const w = pick.map(([d]) => 1 / Math.max(d, 1e-5));
      const ws = w.reduce((x, y) => x + y, 0);
      for (let q = 0; q < 3; q++) {
        guides[3 * k + q] = pick[Math.min(q, pick.length - 1)][1];
        weights[3 * k + q] = q < pick.length ? w[q] / ws : 0;
      }
    }
  }
  return { perGuide: per, count, clump, guides, weights, roots, tightness: spec.clumpTightness, clumpRadius: spec.clumpRadius };
}

/**
 * Child strand positions from guide positions (count × points × 3). Guides in the head frame by default; with `frame`
 * the guides are in the world and the child roots are carried by that (hair head) frame.
 */
export function childStrands(b: ChildBinding, guidePositions: Float64Array, points: number, frame?: RigidFrame): Float64Array {
  const out = new Float64Array(b.count * points * 3);
  const gr = (g: number): V3 => {
    const o = 3 * (g * points);
    return [guidePositions[o], guidePositions[o + 1], guidePositions[o + 2]];
  };
  for (let k = 0; k < b.count; k++) {
    const lr: V3 = [b.roots[3 * k], b.roots[3 * k + 1], b.roots[3 * k + 2]];
    const root: V3 = frame ? add(frame.origin, add(add(mul(frame.x, lr[0]), mul(frame.y, lr[1])), mul(frame.z, lr[2]))) : lr;
    const cg = b.clump[k];
    const c0 = gr(cg);
    const rootOff = len(sub(root, c0));
    const maxOff = Math.max(b.clumpRadius, rootOff);
    for (let t = 0; t < points; t++) {
      const u = points > 1 ? t / (points - 1) : 0;
      // interpolated shape relative to the roots, placed at the child root
      let p: V3 = [...root];
      for (let q = 0; q < 3; q++) {
        const g = b.guides[3 * k + q],
          w = b.weights[3 * k + q];
        if (!w) continue;
        const o = 3 * (g * points + t);
        const r0 = gr(g);
        p = add(p, mul([guidePositions[o] - r0[0], guidePositions[o + 1] - r0[1], guidePositions[o + 2] - r0[2]], w));
      }
      // clumping towards the clump guide
      const o = 3 * (cg * points + t);
      const cpt: V3 = [guidePositions[o], guidePositions[o + 1], guidePositions[o + 2]];
      let d = mul(sub(p, cpt), 1 - b.tightness * smooth(u));
      const l = len(d);
      if (l > maxOff) d = mul(d, maxOff / l);
      out.set(add(cpt, d), 3 * (k * points + t));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Diagnostics

export interface GroomStats {
  guides: number;
  points: number;
  /** nearest-neighbour root distance: min, mean (m) and the hexagonal spacing for the count */
  rootNearestMin: number;
  rootNearestMean: number;
  hexSpacing: number;
  /** density uniformity: coefficient of variation of root count / expected count over 12 scalp sectors of equal area */
  densityCv: number;
  /** strand length: mean and range (m) */
  lengthMean: number;
  lengthMin: number;
  lengthMax: number;
  /** lowest point of any strand (head frame z, m) */
  lowestZ: number;
}

export function groomStats(g: Groom, scalp: ScalpMesh): GroomStats {
  const { strands } = g;
  const R = strands.roots,
    n = strands.count;
  let mn = Infinity,
    sum = 0;
  for (let i = 0; i < n; i++) {
    let best = Infinity;
    for (let j = 0; j < n; j++) if (j !== i) best = Math.min(best, Math.hypot(R[3 * j] - R[3 * i], R[3 * j + 1] - R[3 * i + 1], R[3 * j + 2] - R[3 * i + 2]));
    mn = Math.min(mn, best);
    sum += best;
  }
  // 12 sectors by azimuth around the cranium centre, area from the scalp triangles
  const c = scalp.landmarks.centre;
  const sector = (x: number, y: number): number => Math.min(11, Math.floor(((Math.atan2(x - c[0], -(y - c[1])) + Math.PI) / (2 * Math.PI)) * 12));
  const area = new Float64Array(12),
    cnt = new Float64Array(12);
  const T = scalp.triangles,
    P = scalp.positions;
  for (let t = 0; t < T.length / 3; t++) {
    const x = (P[3 * T[3 * t]] + P[3 * T[3 * t + 1]] + P[3 * T[3 * t + 2]]) / 3,
      y = (P[3 * T[3 * t] + 1] + P[3 * T[3 * t + 1] + 1] + P[3 * T[3 * t + 2] + 1]) / 3;
    area[sector(x, y)] += scalp.triangleArea[t];
  }
  for (let i = 0; i < n; i++) cnt[sector(R[3 * i], R[3 * i + 1])]++;
  const ratios: number[] = [];
  for (let s = 0; s < 12; s++) if (area[s] > 0.02 * scalp.area) ratios.push(cnt[s] / ((n * area[s]) / scalp.area));
  const m = ratios.reduce((a, b) => a + b, 0) / ratios.length;
  const cv = Math.sqrt(ratios.reduce((a, b) => a + (b - m) ** 2, 0) / ratios.length) / m;
  let lowest = Infinity;
  for (let i = 2; i < strands.positions.length; i += 3) lowest = Math.min(lowest, strands.positions[i]);
  const L = Array.from(g.lengths);
  return {
    guides: n,
    points: strands.points,
    rootNearestMin: mn,
    rootNearestMean: sum / n,
    hexSpacing: g.sampling.hexSpacing,
    densityCv: cv,
    lengthMean: L.reduce((a, b) => a + b, 0) / n,
    lengthMin: Math.min(...L),
    lengthMax: Math.max(...L),
    lowestZ: lowest,
  };
}
