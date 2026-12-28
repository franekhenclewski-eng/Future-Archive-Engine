/**
 * Torso collider of the hair system (Stage III Part V, §8; global stage 4): the upper body (skin and what is worn on
 * it) as a radial surface in the hair head frame, from a body export written by blender/body_export.py
 * (fae.character-detail.body-export/1).
 *
 * The head export holds no shoulder or chest skin, so without this the strands could only rest on the shoulder
 * capsules of the rig (an estimate). The body export is the evaluated, rest-posed surface of GenBody and the garments in a
 * band around the neck (world coordinates); torsoSurfaceFromBody turns it into the hair head frame of the same rest
 * pose and ray-casts it from a point inside the upper chest (TORSO_RULES): per direction the farthest hit, i.e. the
 * outermost layer (the clothing where there is clothing). Strands are pushed out along the ray, like the radial head
 * surface. The neck is left out (skin triangles above the neck base, TORSO_RULES.neckCut): seen from the chest, the neck is
 * a tube whose top edge was the farthest hit of every steep ray, so hair at the nape counted as inside the torso and
 * was pushed up along the ray. Directions above the shoulders that miss the band, and the neck, are handled by the head
 * surface and the neck capsule.
 *
 * Validation only: written by `npm run detail -- hair-body` and read by the hair commands of src/cli/detail-hair.ts and
 * by the scalp fixture (reduced). The torso is rigid with the body, not with the head: the dynamics (hair/dynamics.ts)
 * collide with it where the chest carries it (colliderToWorld), in the form trunkSurface gives it, beside the rig's
 * shoulder capsules.
 */
import { z } from 'zod';
import type { RigidFrame, V3 } from '../contracts.js';
import { frameToLocal, radialSurfaceFromMesh, type ArmJoints, type RadialSurface, type shoulderCapsules } from './collision.js';
import type { Capsule } from './dynamics.js';
import { headFrameFromBone, toFrame } from './scalp.js';

export const BODY_EXPORT_SCHEMA = 'fae.character-detail.body-export/1';
export const TORSO_SURFACE_SCHEMA = 'fae.character-detail.torso-surface/1';
/**
 * 1.1.0 (round F): the neck cut (TORSO_RULES.neckCut) applies to the skin only. 1.0.0 cut every mesh, so the back of
 * the shirt collar (36 triangles up to 15.6 mm above the neck base on e2e-01) was no collider: long hair hung through it
 * and the collar showed as blue bumps between the hair ends (round C renders).
 * 1.1.1: no change in this module; the surface is cast with collision 1.5.1's radialSurfaceFromMesh, which no longer
 * skips triangles the ray hits whose centroid is more than 36.9° off it. A torso cast from a body mesh with such large
 * triangles can differ from 1.1.0's; cast from the local round B2 body exports of e2e-01 and e2e-01-helmet (not
 * committed) it is bit-identical (2952 cells each).
 * 1.2.0: trunkSurface, the torso the dynamics collide with, and armCapsules, the upper arms beside it. torsoSurfaceFromBody
 * casts further down for the trunk (`elMinDeg`; its default is unchanged) and leaves equipment out that the band of an
 * exporter before 1.1.0 cut open: of a backpack that was its top alone, a sheet in the air behind the shoulders, and long hair
 * lay on it and fell off it (e2e-01-field: 146 mm in a frame). Below the body the trunk falls straight down from where the band
 * ends (rowsWithBandEnd).
 */
export const TORSO_VERSION = '1.2.0';

const V3Schema = z.tuple([z.number(), z.number(), z.number()]);
const BoneFrameSchema = z.object({ head: V3Schema, tail: V3Schema, matrix: z.array(z.number()).length(16) });

export const BodyExportSchema = z.object({
  schema: z.literal(BODY_EXPORT_SCHEMA),
  exporter: z.string().regex(/^\d+\.\d+\.\d+$/),
  blender: z.string(),
  source: z.string(),
  band: z.object({ below: z.number().positive(), above: z.number().min(0), neckZ: z.number() }),
  ground: z.number(),
  bones: z.record(z.string(), BoneFrameSchema),
  objects: z.record(
    z.string(),
    z.object({
      kind: z.enum(['skin', 'garment', 'equipment']),
      positions: z.array(z.number()).refine((a) => a.length % 3 === 0, 'positions: a multiple of 3'),
      triangles: z.array(z.number().int().min(0)).refine((a) => a.length % 3 === 0, 'triangles: a multiple of 3'),
    }),
  ),
  seconds: z.number().optional(),
});
export type BodyExport = z.infer<typeof BodyExportSchema>;

/** Validate a parsed body export (throws listing every problem). Triangle indices are checked against the positions. */
export function parseBodyExport(json: unknown): BodyExport {
  const r = BodyExportSchema.safeParse(json);
  if (!r.success) throw new Error(`body export: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  for (const [name, o] of Object.entries(r.data.objects)) {
    const n = o.positions.length / 3;
    if (o.triangles.some((t) => t >= n)) throw new Error(`body export: ${name} has a triangle index ≥ its ${n} vertices`);
  }
  for (const b of ['head', 'clavicle.L', 'clavicle.R', 'spine01']) if (!r.data.bones[b]) throw new Error(`body export: no rest frame for bone ${b}`);
  return r.data;
}

/** The rest frame of a bone of a body export (as head-export.ts boneFrame: axes = columns of the world matrix). */
export function bodyBoneFrame(b: BodyExport, bone: string): RigidFrame {
  const f = b.bones[bone];
  if (!f) throw new Error(`body export: no rest frame for bone ${bone}`);
  const m = f.matrix;
  return { origin: [m[3], m[7], m[11]], x: [m[0], m[4], m[8]], y: [m[1], m[5], m[9]], z: [m[2], m[6], m[10]] };
}

/**
 * Where the torso surface is cast from and its grid (rules, not measurements): the centre is ¼ of each clavicle head plus
 * ½ of the spine01 head (between the collar bones and the top of the spine: MakeHuman's spine01 is the highest spine
 * bone, spine05 the lowest, at the pelvis), lowered by `drop`; rays from elMinDeg up to the
 * vertical on a grid of `azimuths` × `elevations` (the grid of the renders of VISUAL_VALIDATION.md, Hair); skin
 * triangles whose centroid is more than `neckCut` above the band's neck base (neck01's head) are the neck and are not
 * cast (garments and equipment are: a collar above the neck base holds the hair, 1.1.0). trunkElMinDeg: how far down the
 * trunk of the dynamics goes (1.2.0; trunkSurface), in rows of the same height.
 */
export const TORSO_RULES = { drop: 0.06, elMinDeg: -40, azimuths: 72, elevations: 41, neckCut: 0, trunkElMinDeg: -75 } as const;
const rad = (deg: number): number => (deg * Math.PI) / 180;

/** A source path from the repository's output/ folder on (fixtures and reports carry no machine paths). */
export const repoRelative = (file: string): string => file.replace(/^.*?(?=\boutput\/)/, '');

/** Whether a mesh has an edge of one triangle only (vertices by index), i.e. encloses nothing. */
function hasOpenEdge(triangles: ArrayLike<number>): boolean {
  const once = new Set<string>();
  for (let t = 0; t < triangles.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const [a, b] = [triangles[t + k], triangles[t + ((k + 1) % 3)]];
      const edge = `${Math.min(a, b)} ${Math.max(a, b)}`;
      if (!once.delete(edge)) once.add(edge);
    }
  return once.size > 0;
}

/**
 * The torso as a radial surface in the hair head frame `frame` (the hair head frame of the same rest pose: the head
 * export's neutral state, or headFrameFromBone(bodyBoneFrame(body, 'head'))). `kinds` selects the meshes (default all:
 * skin, garments, body equipment). Equipment is made of closed solids: an item with an open edge was cut by the band of an
 * exporter before 1.1.0, what is left of it is no surface of the body, and it is left out (`source` says so). `elMinDeg`: how far
 * down it is cast, in whole rows (the trunk of the dynamics: TORSO_RULES.trunkElMinDeg).
 */
export function torsoSurfaceFromBody(
  body: BodyExport,
  frame: RigidFrame = headFrameFromBone(bodyBoneFrame(body, 'head')),
  kinds: readonly string[] = ['skin', 'garment', 'equipment'],
  elMinDeg: number = TORSO_RULES.elMinDeg,
): RadialSurface {
  const P: number[] = [];
  const T: number[] = [];
  const used: string[] = [];
  const cutOpen: string[] = [];
  for (const [name, o] of Object.entries(body.objects)) {
    if (!kinds.includes(o.kind)) continue;
    if (o.kind === 'equipment' && hasOpenEdge(o.triangles)) {
      cutOpen.push(name);
      continue;
    }
    const off = P.length / 3;
    for (const v of o.positions) P.push(v);
    // the neck is skin: a garment's collar (and worn equipment) above the neck base stays, or hair hangs through it
    const cut = o.kind === 'skin' ? body.band.neckZ + TORSO_RULES.neckCut : Infinity;
    let kept = 0;
    for (let t = 0; t < o.triangles.length; t += 3) {
      const tri = [o.triangles[t], o.triangles[t + 1], o.triangles[t + 2]];
      if ((o.positions[3 * tri[0] + 2] + o.positions[3 * tri[1] + 2] + o.positions[3 * tri[2] + 2]) / 3 > cut) continue;
      T.push(tri[0] + off, tri[1] + off, tri[2] + off);
      kept++;
    }
    if (kept) used.push(name);
  }
  if (!T.length) throw new Error(`body export: no ${kinds.join('/')} triangles in the band`);
  const h = (b: string): V3 => body.bones[b].head;
  const mid: V3 = [0, 1, 2].map((k) => 0.25 * (h('clavicle.L')[k] + h('clavicle.R')[k]) + 0.5 * h('spine01')[k]) as V3;
  mid[2] -= TORSO_RULES.drop;
  const step = (90 - TORSO_RULES.elMinDeg) / (TORSO_RULES.elevations - 1);
  const further = Math.floor((TORSO_RULES.elMinDeg - elMinDeg) / step + 1e-9);
  const rows = TORSO_RULES.elevations + further;
  // 1.2.0, further down than the groom's surface: rays between the rows as well, to find the lower end of the body
  const fine = further > 0 ? BAND_END_RAYS : 1;
  const cast = radialSurfaceFromMesh(toFrame(P, frame), T, frameToLocal(frame, mid), {
    id: 'torso',
    azimuths: TORSO_RULES.azimuths,
    elevations: (rows - 1) * fine + 1,
    elMinDeg: TORSO_RULES.elMinDeg - further * step,
    source: `${used.join(' + ')} of ${repoRelative(body.source)} (body export ${body.exporter}, rest pose), ray-cast from inside the upper chest${cutOpen.length ? `; without ${cutOpen.join(', ')}, cut open by the band` : ''}`,
  });
  return fine === 1 ? cast : rowsWithBandEnd(cast, rows, fine);
}

/** Rays per row of the grid with which the end of the body band is looked for (torsoSurfaceFromBody below TORSO_RULES.elMinDeg): 0.4° */
const BAND_END_RAYS = 8;

/**
 * Every `fine`-th row of a surface, and in the first row under the end of the data the wall that falls straight down from that
 * end. The end is the lowest ray that still meets the body. The band is cut through whole triangles, so its edge is a saw (35 mm
 * deep on the shirts), and the wall would have its grooves (19 mm on e2e-03): from the last ray that the directions beside it (two
 * on each side, ending within one row) all meet, a direction goes as far outwards as the farthest of them. From the last whole
 * row instead, the wall stood up to 29 mm inside the shirt over the hips of e2e-03: that row meets it at z 0.96 m, the band
 * goes down to 0.90 m.
 */
function rowsWithBandEnd(s: RadialSurface, rows: number, fine: number): RadialSurface {
  const { azimuths: A } = s;
  const cos = (row: number): number => Math.cos(s.elMin + (row / (s.elevations - 1)) * (s.elMax - s.elMin));
  const out = (row: number, a: number): number => s.radius[row * A + a] * cos(row);
  const radius = new Float64Array(A * rows);
  const top = (rows - TORSO_RULES.elevations) * fine;
  const end = new Int32Array(A).fill(top);
  for (let a = 0; a < A; a++) while (end[a] > 0 && s.radius[(end[a] - 1) * A + a] > 0) end[a]--;
  for (let a = 0; a < A; a++) {
    for (let e = 0; e < rows; e++) radius[e * A + a] = s.radius[e * fine * A + a];
    if (!(s.radius[top * A + a] > 0)) continue;
    const beside = [-2, -1, 0, 1, 2].map((d) => (a + d + A) % A).filter((b) => s.radius[top * A + b] > 0 && Math.abs(end[b] - end[a]) <= fine);
    const all = Math.max(...beside.map((b) => end[b]));
    const under = Math.ceil(end[a] / fine) - 1;
    if (under >= 0) radius[under * A + a] = (out(all, a) + Math.max(...beside.map((b) => out(end[b], b) - out(all, b)))) / cos(under * fine);
  }
  return { ...s, elevations: rows, radius };
}

/**
 * The torso without its open edges, for hair that moves (hair dynamics 1.8.0): a strand that slides over a torso surface
 * reaches the end of its data, and nothing holds it there. With the surface as it is cast, long hair went round the edge of the
 * neck hole and of the body band for ever, 84 mm a frame (e2e-01, head pitched back 36°). Same centre and grid, and
 * - no arms: the surface ends at the shoulder joints (`shoulders`, the rig's shoulder capsules in the torso's frame: the
 *   ends farthest from the middle). The arms move on their own, and the cast surface has them in the rest pose; the upper
 *   arms are capsules of their own (armCapsules);
 * - the neck hole (and any other direction without data) closed by a membrane: each radius the mean of its neighbours. The
 *   neck and the head stand in it with their own colliders;
 * - below TORSO_RULES.elMinDeg what the body band still holds there (a torso cast down to trunkElMinDeg: the small of the back
 *   and the hips stand out from the ribs, by up to 26 mm on e2e-03), and walls straight down from where it ends.
 */
export function trunkSurface(torso: RadialSurface, shoulders: ReturnType<typeof shoulderCapsules>): RadialSurface {
  const { azimuths: A, center } = torso;
  const half = Math.max(...shoulders.flatMap((c) => [Math.abs(c.a[0] - center[0]), Math.abs(c.b[0] - center[0])]));
  if (!(half > 0 && Number.isFinite(half))) throw new Error('torso: the trunk ends at the shoulder joints, and no shoulder capsules are given');
  if (!torso.radius.some((r) => r > 0)) throw new Error('torso: a surface without data has no trunk');
  const step = (torso.elMax - torso.elMin) / (torso.elevations - 1);
  const added = Math.max(0, Math.floor((torso.elMin - rad(TORSO_RULES.trunkElMinDeg)) / step + 1e-9));
  const E = torso.elevations + added;
  const elMin = torso.elMin - added * step;
  const elOf = (e: number): number => elMin + e * step;
  const below = Math.max(added, Math.round((rad(TORSO_RULES.elMinDeg) - elMin) / step));
  const R = new Float64Array(A * E);
  R.set(torso.radius, added * A);
  for (let e = added; e < E; e++)
    for (let a = 0; a < A; a++) {
      const across = Math.abs(Math.sin((2 * Math.PI * a) / A)) * Math.cos(elOf(e));
      if (R[e * A + a] * across > half) R[e * A + a] = half / across;
    }
  const holes: number[] = [];
  let sum = 0;
  for (let k = below * A; k < E * A; k++)
    if (R[k] > 0) sum += R[k];
    else holes.push(k);
  for (const k of holes) R[k] = sum / ((E - below) * A - holes.length);
  for (let pass = 0, moved = Infinity; moved > 1e-7 && pass < 10_000; pass++) {
    moved = 0;
    for (const k of holes) {
      const e = Math.floor(k / A),
        a = k % A;
      const above = e + 1 < E ? R[(e + 1) * A + a] : R[e * A + ((a + A / 2) % A)];
      const under = e > below ? R[(e - 1) * A + a] : above;
      const r = (R[e * A + ((a + 1) % A)] + R[e * A + ((a + A - 1) % A)] + above + under) / 4;
      moved = Math.max(moved, Math.abs(r - R[k]));
      R[k] = r;
    }
  }
  for (let a = 0; a < A; a++)
    for (let e = below - 1, last = below; e >= 0; e--)
      if (R[e * A + a] > 0) last = e;
      else R[e * A + a] = (R[last * A + a] * Math.cos(elOf(last))) / Math.cos(elOf(e));
  return {
    ...torso,
    id: 'trunk',
    elevations: E,
    elMin,
    radius: R,
    source: `${torso.source}; no arms beyond ${Math.round(half * 1000)} mm, closed at the neck, walls straight down where it ends`,
  };
}

/**
 * How the upper arm is measured (armCapsules; rules, not measurements): in `parts` slices from the shoulder joint to the
 * elbow, the vertices within `reach` (m) of the axis that do not face the body by more than `inwards` (cosine), the farthest
 * one in each of `sectors` directions around the axis: the outermost layer, clothing where there is clothing.
 */
export const ARM_RULES = { parts: 8, sectors: 16, reach: 0.13, inwards: 0.2 } as const;

/**
 * The upper arms from a body export, clothing included, in the export's own frame (world, rest pose): two capsules per side,
 * from the shoulder joint over the middle of the upper arm to the elbow, because an arm tapers and a capsule does not. Each
 * is the circle that fits the outermost layer of its half best (ARM_RULES; least squares on x² + y², Kåsa 1976): the bone
 * is not in the middle of the arm, and a circle around it missed the front of the shoulder by up to 28 mm (e2e-02; the
 * fitted one 13 mm). The surface of the trunk ends at the shoulder joints (trunkSurface), and hair that slid over that edge
 * went into the arm. The bone of the upper arm carries both (colliderToLocal, colliderToWorld). `joints`: the arm joints of
 * the same rest pose. Where the export has too little of a half (its band ends above it) the half has the other one's circle.
 */
export function armCapsules(body: BodyExport, joints: ArmJoints): Record<'L' | 'R', Capsule[]> {
  const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const side = (s: 'L' | 'R'): Capsule[] => {
    const from = joints.upperarm[s];
    const along = sub(joints.elbow[s], from);
    const length = Math.hypot(...along);
    if (!(length > 0)) throw new Error(`body export: the ${s} elbow is at the shoulder joint`);
    const a = along.map((v) => v / length) as V3;
    // across the arm and away from the body, and the third axis
    const out = sub(from, joints.upperarm[s === 'L' ? 'R' : 'L']);
    const o = sub(out, a.map((v) => v * dot(out, a)) as V3).map((v, _, w) => v / Math.hypot(w[0], w[1], w[2])) as V3;
    const u: V3 = [a[1] * o[2] - a[2] * o[1], a[2] * o[0] - a[0] * o[2], a[0] * o[1] - a[1] * o[0]];
    const halves = [new Map<number, [number, number, number]>(), new Map<number, [number, number, number]>()];
    for (const { positions: P } of Object.values(body.objects))
      for (let i = 0; i < P.length; i += 3) {
        const q = sub([P[i], P[i + 1], P[i + 2]], from);
        const t = dot(q, a) / length;
        if (!(t >= 0 && t < 1)) continue;
        const [x, y] = [dot(q, o), dot(q, u)];
        const r = Math.hypot(x, y);
        if (r > ARM_RULES.reach || x < -ARM_RULES.inwards * r) continue;
        const sector = Math.floor(((Math.atan2(y, x) + Math.PI) / (2 * Math.PI)) * ARM_RULES.sectors) % ARM_RULES.sectors;
        const place = Math.floor(t * ARM_RULES.parts) * ARM_RULES.sectors + sector;
        const half = halves[t < 0.5 ? 0 : 1];
        if (r > (half.get(place)?.[2] ?? 0)) half.set(place, [x, y, r]);
      }
    const circles = halves.map((h) => (h.size < ARM_RULES.sectors ? null : fittedCircle([...h.values()])));
    if (!circles[0] && !circles[1]) throw new Error(`body export: no surface of the ${s} upper arm in the band`);
    return (['upper', 'lower'] as const).map((id, k) => {
      const c = (circles[k] ?? circles[1 - k])!;
      const at = (t: number): V3 => [0, 1, 2].map((j) => from[j] + t * along[j] + c.x * o[j] + c.y * u[j]) as V3;
      return { kind: 'capsule', id: `arm-${id}.${s}`, a: at(k / 2), b: at((k + 1) / 2), radius: c.r };
    });
  };
  return { L: side('L'), R: side('R') };
}

/** The circle with the least sum of squares of x² + y² − 2 x c − 2 y d − e over the points (linear in its unknowns). */
function fittedCircle(points: readonly (readonly [number, number, number])[]): { x: number; y: number; r: number } {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p[0], 0) / n,
    my = points.reduce((s, p) => s + p[1], 0) / n;
  let uu = 0,
    uv = 0,
    vv = 0,
    ux = 0,
    vx = 0;
  for (const p of points) {
    const u = p[0] - mx,
      v = p[1] - my,
      d = u * u + v * v;
    uu += u * u;
    uv += u * v;
    vv += v * v;
    ux += (u * d) / 2;
    vx += (v * d) / 2;
  }
  const det = uu * vv - uv * uv;
  const x = (ux * vv - vx * uv) / det,
    y = (vx * uu - ux * uv) / det;
  return { x: mx + x, y: my + y, r: Math.sqrt(x * x + y * y + (uu + vv) / n) };
}

/** A torso surface as stored (fae.character-detail.torso-surface/1): radii rounded to 0.1 mm. */
export interface TorsoSurfaceFile {
  schema: typeof TORSO_SURFACE_SCHEMA;
  version: string;
  frame: string;
  source: string;
  center: V3;
  azimuths: number;
  elevations: number;
  elMinDeg: number;
  radius: number[];
}

const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;

export function torsoSurfaceFile(s: RadialSurface): TorsoSurfaceFile {
  return {
    schema: TORSO_SURFACE_SCHEMA,
    version: TORSO_VERSION,
    frame: 'hair head frame of the rest pose: origin at the head joint, x = character left, y = back, z = up (m, 0.1 mm)',
    source: s.source,
    center: s.center.map(r4) as V3,
    azimuths: s.azimuths,
    elevations: s.elevations,
    elMinDeg: Math.round((s.elMin * 180) / Math.PI),
    radius: Array.from(s.radius, r4),
  };
}

/** The radial surface of a stored torso (throws on another schema or a grid that does not match its radii). */
export function torsoSurfaceFromFile(f: TorsoSurfaceFile): RadialSurface {
  if (f.schema !== TORSO_SURFACE_SCHEMA) throw new Error(`torso: not a torso surface (${String(f.schema)})`);
  if (f.radius.length !== f.azimuths * f.elevations) throw new Error(`torso: ${f.radius.length} radii for a ${f.azimuths} × ${f.elevations} grid`);
  return {
    kind: 'radial',
    id: 'torso',
    center: [...f.center] as V3,
    azimuths: f.azimuths,
    elevations: f.elevations,
    elMin: (f.elMinDeg * Math.PI) / 180,
    elMax: Math.PI / 2,
    radius: Float64Array.from(f.radius),
    source: f.source,
  };
}
