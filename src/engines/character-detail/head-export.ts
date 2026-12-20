/**
 * Reader of the head export (`fae.character-detail.head-export/1`) written by blender/head_export.py, and the mesh
 * tools the face, eye and mouth checks share (Stage III Part V, §4–§6; global stage 4).
 *
 * The export holds, for a list of face states (jaw opening, eye rotation), the posed world geometry of the head skin
 * subset, teeth, tongue, eyes, brows, lashes, hair and (dressed) helmet and visor, the face bone frames, and a ray-cast
 * visibility measurement per view. `parseHeadExport` takes the parsed JSON, refuses a wrong schema or exporter major
 * version, and checks every array against the vertex and face counts before anything is measured; nothing is
 * repaired or guessed. Coordinates: metres, Z up, the character faces −Y, its left is +X.
 *
 * Mesh tools here are plain geometry on flat Float64Array positions and Int32Array triangles: fan triangulation (the
 * same split as body_gen `tris_of`, so triangle-pair counts compare with the Blender measurements), connected
 * components, cross-object triangle intersections (deformation `selfIntersectingPairs` on a concatenated mesh, keeping
 * pairs from two different objects), point–triangle distance with a uniform grid, and an orthographic depth raster
 * along +Y (what a frontal camera sees first).
 */
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { stableJson } from '../../core/generation/artifact.js';
import { selfIntersectingPairs } from '../deformation/index.js';
import type { RigidFrame, V3 } from './contracts.js';

export const HEAD_EXPORT_SCHEMA = 'fae.character-detail.head-export/1';
/** Exporter major versions this reader accepts. */
export const HEAD_EXPORT_MAJOR = 1;

/** Components an export can carry (skin is always present; the rest when the object exists in the scene). */
export const HEAD_COMPONENTS = ['skin', 'teeth', 'tongue', 'eyes', 'brows', 'lashes', 'hair', 'helmet', 'visor'] as const;
export type HeadComponent = (typeof HEAD_COMPONENTS)[number];
/** Components whose faces come per state (evaluated modifiers such as solidify), as `<name>Faces` in the geometry. */
export const PER_STATE_FACES: readonly HeadComponent[] = ['helmet', 'visor'];

const AXIS = /^[XYZ](1|-1)$/;
const n3 = z.tuple([z.number(), z.number(), z.number()]);

const BoneFrameSchema = z.object({ head: n3, tail: n3, matrix: z.array(z.number()).length(16) });
const VisibilitySchema = z.object({ samples: z.number().int().min(0), visible: z.number().min(0).max(1), throughTransparent: z.number().min(0).max(1) });
const ViewVisibilitySchema = z.object({ camera: n3, target: n3, components: z.record(z.string(), VisibilitySchema) });
const StateSchema = z.object({
  name: z.string().min(1),
  jaw: z.number(),
  eyeYaw: z.number(),
  eyePitch: z.number(),
  /** flat xyz per component and `<name>Faces` for per-state faces; element types are checked by the consistency pass */
  geometry: z.record(z.string(), z.array(z.unknown())),
  bones: z.record(z.string(), BoneFrameSchema),
  visibility: z.record(z.string(), ViewVisibilitySchema),
});
const ViewSchema = z.object({ name: z.string().min(1), azimuth: z.number(), elevation: z.number(), distance: z.number().positive() });
const SkinStaticSchema = z.object({
  indices: z.array(z.number().int().min(0)),
  faces: z.array(z.array(z.number().int().min(0)).min(3)),
  labels: z.array(z.string()),
  jaw: z.array(z.number().min(0).max(1)),
  /** exporter ≥ 1.2.0: normalized weight of each driver (jawChain, eyes) per kept vertex */
  drivers: z.record(z.string(), z.array(z.number().min(0).max(1))).optional(),
});
const PartStaticSchema = z.object({
  object: z.string().min(1),
  faces: z.array(z.array(z.number().int().min(0)).min(3)).nullable(),
  jaw: z.array(z.number().min(0).max(1)).optional(),
  side: z.array(z.enum(['L', 'R'])).optional(),
  material: z.string().nullable().optional(),
  /** exporter ≥ 1.2.0: normalized weight of each driver (jawChain, eyes) per vertex */
  drivers: z.record(z.string(), z.array(z.number().min(0).max(1))).optional(),
});
const AxisScoreSchema = z.object({ axis: z.enum(['X', 'Y', 'Z']), sign: z.union([z.literal(1), z.literal(-1)]), score: z.number() });

export const HeadExportSchema = z.object({
  schema: z.literal(HEAD_EXPORT_SCHEMA),
  exporter: z.string().regex(/^\d+\.\d+\.\d+$/),
  blender: z.string(),
  source: z.string(),
  objects: z.record(z.string(), z.string()),
  axes: z.object({ jaw: z.string().regex(AXIS).nullable(), eyeYaw: z.string().regex(AXIS).nullable(), eyePitch: z.string().regex(AXIS).nullable() }),
  /** exporter ≥ 1.1.0: the score of every candidate of the axis search */
  axisSearch: z.object({ jaw: z.array(AxisScoreSchema).nullable(), eyeYaw: z.array(AxisScoreSchema).nullable(), eyePitch: z.array(AxisScoreSchema).nullable() }).optional(),
  bones: z.object({
    present: z.array(z.string().min(1)),
    parents: z.array(z.string().nullable()),
    /** exporter ≥ 1.1.0: rest matrices in world space, 16 per bone, row-major */
    rest: z.array(z.number()).optional(),
  }),
  static: z.object({ skin: SkinStaticSchema }).catchall(PartStaticSchema),
  states: z.array(StateSchema).min(1),
  views: z.array(ViewSchema),
  seconds: z.number().optional(),
  /** set by fixture.ts on reduced exports (never by the exporter) */
  reduced: z.record(z.string(), z.unknown()).optional(),
});
export type HeadExportDoc = z.infer<typeof HeadExportSchema>;
export type HeadState = HeadExportDoc['states'][number];

/** A validated head export with the vertex count of every component. */
export interface HeadExport {
  doc: HeadExportDoc;
  /** components present, skin first, in HEAD_COMPONENTS order */
  components: HeadComponent[];
  vertexCount: Partial<Record<HeadComponent, number>>;
}

export class HeadExportError extends Error {
  constructor(
    message: string,
    readonly problems: string[],
  ) {
    super(problems.length ? `${message}: ${problems.slice(0, 12).join('; ')}${problems.length > 12 ? ` (+${problems.length - 12} more)` : ''}` : message);
    this.name = 'HeadExportError';
  }
}

const isComponent = (k: string): k is HeadComponent => (HEAD_COMPONENTS as readonly string[]).includes(k);

/** Validate a parsed head export. Throws HeadExportError listing every problem; never repairs. */
export function parseHeadExport(json: unknown): HeadExport {
  if (!json || typeof json !== 'object') throw new HeadExportError('not a head export', ['the document is not an object']);
  const schema = (json as { schema?: unknown }).schema;
  if (schema !== HEAD_EXPORT_SCHEMA) throw new HeadExportError('not a head export', [`schema ${JSON.stringify(schema)} (expected ${HEAD_EXPORT_SCHEMA})`]);
  const exporter = (json as { exporter?: unknown }).exporter;
  const major = typeof exporter === 'string' ? Number(exporter.split('.')[0]) : NaN;
  if (major !== HEAD_EXPORT_MAJOR) throw new HeadExportError('unsupported head exporter', [`exporter ${JSON.stringify(exporter)} (this reader accepts ${HEAD_EXPORT_MAJOR}.x.y)`]);
  const parsed = HeadExportSchema.safeParse(json);
  if (!parsed.success)
    throw new HeadExportError(
      'invalid head export',
      parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    );
  const doc = parsed.data;
  const problems: string[] = [];
  const components: HeadComponent[] = [];
  for (const k of Object.keys(doc.static)) {
    if (!isComponent(k)) problems.push(`static.${k}: unknown component (${HEAD_COMPONENTS.join(', ')})`);
  }
  for (const c of HEAD_COMPONENTS) if (c in doc.static) components.push(c);
  const vertexCount: Partial<Record<HeadComponent, number>> = {};

  // skin: indices, labels and jaw weights per kept vertex
  const skin = doc.static.skin;
  const ns = skin.indices.length;
  if (skin.labels.length !== ns) problems.push(`static.skin.labels: ${skin.labels.length} entries for ${ns} vertices`);
  if (skin.jaw.length !== ns) problems.push(`static.skin.jaw: ${skin.jaw.length} entries for ${ns} vertices`);
  for (const [k, w] of Object.entries(skin.drivers ?? {})) if (w.length !== ns) problems.push(`static.skin.drivers.${k}: ${w.length} entries for ${ns} vertices`);
  vertexCount.skin = ns;
  const first = doc.states[0];
  for (const c of components) {
    if (c === 'skin') continue;
    const part = doc.static[c] as z.infer<typeof PartStaticSchema>;
    const g = first.geometry[c];
    const n = g ? g.length / 3 : (part.jaw?.length ?? part.side?.length ?? 0);
    if (!Number.isInteger(n)) problems.push(`states[0].geometry.${c}: ${g?.length} coordinates is not a multiple of 3`);
    vertexCount[c] = Math.floor(n);
    if (part.jaw && part.jaw.length !== n) problems.push(`static.${c}.jaw: ${part.jaw.length} entries for ${n} vertices`);
    if (part.side && part.side.length !== n) problems.push(`static.${c}.side: ${part.side.length} entries for ${n} vertices`);
    for (const [k, w] of Object.entries(part.drivers ?? {})) if (w.length !== n) problems.push(`static.${c}.drivers.${k}: ${w.length} entries for ${n} vertices`);
    const perState = PER_STATE_FACES.includes(c);
    if (perState && part.faces !== null) problems.push(`static.${c}.faces: must be null (faces are per state as ${c}Faces)`);
    if (!perState && part.faces === null) problems.push(`static.${c}.faces: missing`);
    if (part.faces) checkFaces(part.faces, n, `static.${c}.faces`, problems);
  }
  checkFaces(skin.faces, ns, 'static.skin.faces', problems);

  // states: every component in every state, at its vertex count, finite numbers
  const names = new Set<string>();
  const viewNames = new Set(doc.views.map((v) => v.name));
  for (const [si, st] of doc.states.entries()) {
    if (names.has(st.name)) problems.push(`states[${si}]: duplicate state name ${st.name}`);
    names.add(st.name);
    for (const c of components) {
      const g = st.geometry[c];
      const n = vertexCount[c] ?? 0;
      if (!g) {
        problems.push(`states.${st.name}.geometry.${c}: missing`);
        continue;
      }
      if (g.length !== 3 * n) problems.push(`states.${st.name}.geometry.${c}: ${g.length} coordinates for ${n} vertices`);
      for (let i = 0; i < g.length; i++)
        if (typeof g[i] !== 'number' || !Number.isFinite(g[i] as number)) {
          problems.push(`states.${st.name}.geometry.${c}[${i}]: not a finite number`);
          break;
        }
      if (PER_STATE_FACES.includes(c)) {
        const f = st.geometry[`${c}Faces`];
        if (!f) problems.push(`states.${st.name}.geometry.${c}Faces: missing`);
        else if (!f.every((x) => Array.isArray(x) && x.length >= 3 && x.every((v) => Number.isInteger(v)))) problems.push(`states.${st.name}.geometry.${c}Faces: not a list of polygons`);
        else checkFaces(f as number[][], n, `states.${st.name}.geometry.${c}Faces`, problems);
      }
    }
    for (const k of Object.keys(st.geometry)) {
      const base = k.endsWith('Faces') ? k.slice(0, -5) : k;
      if (!isComponent(base) || !components.includes(base)) problems.push(`states.${st.name}.geometry.${k}: not a component of static`);
    }
    for (const v of Object.keys(st.visibility)) if (!viewNames.has(v)) problems.push(`states.${st.name}.visibility.${v}: not in views`);
  }

  // bones: names, parents and rest matrices agree
  const present = doc.bones.present;
  if (doc.bones.parents.length !== present.length) problems.push(`bones.parents: ${doc.bones.parents.length} entries for ${present.length} bones`);
  const known = new Set(present);
  for (const [i, p] of doc.bones.parents.entries()) if (p !== null && !known.has(p)) problems.push(`bones.parents[${i}]: ${p} is not a bone`);
  if (doc.bones.rest && doc.bones.rest.length !== 16 * present.length) problems.push(`bones.rest: ${doc.bones.rest.length} numbers for ${present.length} bones`);
  for (const st of doc.states) for (const b of Object.keys(st.bones)) if (!known.has(b)) problems.push(`states.${st.name}.bones.${b}: not a bone`);

  if (problems.length) throw new HeadExportError('inconsistent head export', problems);
  return { doc, components, vertexCount };
}

function checkFaces(faces: readonly (readonly number[])[], n: number, where: string, problems: string[]): void {
  for (let f = 0; f < faces.length; f++) {
    const p = faces[f];
    for (const v of p)
      if (v < 0 || v >= n) {
        problems.push(`${where}[${f}]: vertex ${v} out of range (${n} vertices)`);
        return;
      }
  }
}

/** Read and validate a head export from disk. */
export function readHeadExport(file: string): HeadExport {
  return parseHeadExport(JSON.parse(readFileSync(file, 'utf8')));
}

/** Content key of an export (sha256 of its stable JSON), for caches and reports. */
export function headExportKey(ex: HeadExport): string {
  return crypto.createHash('sha256').update(stableJson(ex.doc)).digest('hex');
}

// ---------------------------------------------------------------------------------------------------------------
// Typed accessors

export function stateNames(ex: HeadExport): string[] {
  return ex.doc.states.map((s) => s.name);
}

export function hasComponent(ex: HeadExport, c: HeadComponent): boolean {
  return ex.components.includes(c);
}

export function getState(ex: HeadExport, name: string): HeadState {
  const st = ex.doc.states.find((s) => s.name === name);
  if (!st) throw new Error(`head export: no state ${name} (${stateNames(ex).join(', ')})`);
  return st;
}

const posCache = new WeakMap<readonly unknown[], Float64Array>();
/** World positions of a component in a state, xyz per vertex. */
export function positions(ex: HeadExport, state: string, c: HeadComponent): Float64Array {
  if (!hasComponent(ex, c)) throw new Error(`head export: no component ${c}`);
  const g = getState(ex, state).geometry[c];
  let out = posCache.get(g);
  if (!out) {
    out = Float64Array.from(g as number[]);
    posCache.set(g, out);
  }
  return out;
}

/** Polygons of a component (per state for helmet and visor). */
export function polygons(ex: HeadExport, c: HeadComponent, state?: string): number[][] {
  if (!hasComponent(ex, c)) throw new Error(`head export: no component ${c}`);
  if (PER_STATE_FACES.includes(c)) return getState(ex, state ?? ex.doc.states[0].name).geometry[`${c}Faces`] as number[][];
  return (ex.doc.static[c] as { faces: number[][] }).faces;
}

const triCache = new WeakMap<readonly unknown[], Int32Array>();
/** Fan-triangulated faces (f0, fi, fi+1), 3 vertex indices per triangle: the split of body_gen `tris_of`. */
export function triangles(ex: HeadExport, c: HeadComponent, state?: string): Int32Array {
  const polys = polygons(ex, c, state);
  let out = triCache.get(polys);
  if (!out) {
    out = triangulate(polys);
    triCache.set(polys, out);
  }
  return out;
}

export function triangulate(polys: readonly (readonly number[])[]): Int32Array {
  let n = 0;
  for (const p of polys) n += p.length - 2;
  const out = new Int32Array(n * 3);
  let k = 0;
  for (const p of polys)
    for (let i = 1; i < p.length - 1; i++) {
      out[k++] = p[0];
      out[k++] = p[i];
      out[k++] = p[i + 1];
    }
  return out;
}

/** A bone frame of a state: head, tail and the orthonormal axes of its world matrix (columns of the row-major 4 × 4). */
export function boneFrame(ex: HeadExport, state: string, bone: string): RigidFrame & { head: V3; tail: V3; matrix: number[] } {
  const b = getState(ex, state).bones[bone];
  if (!b) throw new Error(`head export: state ${state} has no bone frame ${bone}`);
  const m = b.matrix;
  return {
    origin: [m[3], m[7], m[11]],
    x: [m[0], m[4], m[8]],
    y: [m[1], m[5], m[9]],
    z: [m[2], m[6], m[10]],
    head: b.head as V3,
    tail: b.tail as V3,
    matrix: m,
  };
}

/** Normalized weight of a driver (exporter ≥ 1.2.0: 'jawChain', 'eyes') per vertex of a component, or null. */
export function driverWeights(ex: HeadExport, c: HeadComponent, driver: string): number[] | null {
  const st = ex.doc.static[c] as { drivers?: Record<string, number[]> } | undefined;
  return st?.drivers?.[driver] ?? null;
}

/** Rest matrix (world, row-major 4 × 4) of a bone, when the export carries rest matrices (exporter ≥ 1.1.0). */
export function restMatrix(ex: HeadExport, bone: string): number[] | null {
  const r = ex.doc.bones.rest;
  const i = ex.doc.bones.present.indexOf(bone);
  if (!r || i < 0) return null;
  return r.slice(16 * i, 16 * i + 16);
}

/** Ancestors of a bone, nearest first. */
export function ancestors(ex: HeadExport, bone: string): string[] {
  const out: string[] = [];
  const idx = new Map(ex.doc.bones.present.map((b, i) => [b, i]));
  let i = idx.get(bone);
  while (i !== undefined) {
    const p = ex.doc.bones.parents[i];
    if (p === null) break;
    out.push(p);
    i = idx.get(p);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Small vector helpers

export const sub3 = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add3 = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale3 = (a: ArrayLike<number>, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot3 = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross3 = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len3 = (a: ArrayLike<number>): number => Math.hypot(a[0], a[1], a[2]);
export const dist3 = (a: ArrayLike<number>, b: ArrayLike<number>): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const norm3 = (a: ArrayLike<number>): V3 => {
  const l = len3(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const vertex = (P: ArrayLike<number>, i: number): V3 => [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
/** Millimetres, rounded to 0.01 mm (for reports). */
export const mm = (m: number): number => Math.round(m * 1e5) / 100;
export const round = (v: number, digits = 3): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/** Mean of the listed vertices. */
export function centroid(P: ArrayLike<number>, idx: ArrayLike<number>): V3 {
  const c: V3 = [0, 0, 0];
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    c[0] += P[3 * i];
    c[1] += P[3 * i + 1];
    c[2] += P[3 * i + 2];
  }
  const n = Math.max(idx.length, 1);
  return [c[0] / n, c[1] / n, c[2] / n];
}

/** Area-weighted vertex normals of a triangle mesh. */
export function vertexNormals(P: ArrayLike<number>, tris: ArrayLike<number>, nv: number): Float64Array {
  const N = new Float64Array(nv * 3);
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t],
      b = tris[t + 1],
      c = tris[t + 2];
    const n = cross3(sub3(vertex(P, b), vertex(P, a)), sub3(vertex(P, c), vertex(P, a)));
    for (const v of [a, b, c]) {
      N[3 * v] += n[0];
      N[3 * v + 1] += n[1];
      N[3 * v + 2] += n[2];
    }
  }
  for (let v = 0; v < nv; v++) {
    const l = Math.hypot(N[3 * v], N[3 * v + 1], N[3 * v + 2]) || 1;
    N[3 * v] /= l;
    N[3 * v + 1] /= l;
    N[3 * v + 2] /= l;
  }
  return N;
}

// ---------------------------------------------------------------------------------------------------------------
// Mesh tools

/** Connected components (vertex lists, each sorted, components ordered by their smallest vertex). */
export function connectedComponents(nv: number, polys: readonly (readonly number[])[]): number[][] {
  const p = new Int32Array(nv);
  for (let i = 0; i < nv; i++) p[i] = i;
  const find = (x: number): number => {
    while (p[x] !== x) {
      p[x] = p[p[x]];
      x = p[x];
    }
    return x;
  };
  for (const f of polys)
    for (let i = 1; i < f.length; i++) {
      const a = find(f[0]),
        b = find(f[i]);
      if (a !== b) p[Math.max(a, b)] = Math.min(a, b);
    }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < nv; i++) {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(i);
    else groups.set(r, [i]);
  }
  return [...groups.values()];
}

/** Triangles (3 indices each) whose three vertices are all flagged. */
export function trianglesWithin(tris: ArrayLike<number>, keep: Uint8Array): Int32Array {
  const out: number[] = [];
  for (let t = 0; t < tris.length; t += 3) if (keep[tris[t]] && keep[tris[t + 1]] && keep[tris[t + 2]]) out.push(tris[t], tris[t + 1], tris[t + 2]);
  return Int32Array.from(out);
}

/** A triangle mesh: positions xyz per vertex and 3 indices per triangle. */
export interface TriMesh {
  P: ArrayLike<number>;
  tris: ArrayLike<number>;
}

/**
 * Length (m) of the segment two triangles share: each triangle's crossing of the other's plane, projected on the line
 * where the planes meet, and the overlap of the two intervals. 0 for triangles that only touch at a point; NaN for
 * parallel planes.
 */
export function intersectionLength(A: readonly V3[], B: readonly V3[]): number {
  const nA = cross3(sub3(A[1], A[0]), sub3(A[2], A[0])),
    nB = cross3(sub3(B[1], B[0]), sub3(B[2], B[0]));
  const L = cross3(nA, nB);
  const l = len3(L);
  if (l === 0) return NaN;
  const dir: V3 = [L[0] / l, L[1] / l, L[2] / l];
  const span = (T: readonly V3[], n: V3, p0: V3): [number, number] | null => {
    const d = T.map((v) => dot3(sub3(v, p0), n));
    const ts: number[] = [];
    for (let k = 0; k < 3; k++) {
      const a = T[k],
        b = T[(k + 1) % 3],
        da = d[k],
        db = d[(k + 1) % 3];
      if (da === 0) ts.push(dot3(a, dir));
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
        const t = da / (da - db);
        ts.push(dot3([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])], dir));
      }
    }
    return ts.length ? [Math.min(...ts), Math.max(...ts)] : null;
  };
  const sa = span(A, nB, B[0]),
    sb = span(B, nA, A[0]);
  if (!sa || !sb) return 0;
  return Math.max(0, Math.min(sa[1], sb[1]) - Math.max(sa[0], sb[0]));
}

/**
 * Pairs [triangle of a, triangle of b] that intersect (deformation `trianglesIntersect`: coplanar pairs do not count),
 * found with `selfIntersectingPairs` on the concatenated mesh and keeping only pairs from the two objects. Pairs whose
 * shared segment is not longer than `minLength` (default 1 nm: triangles that touch at a single point) are dropped:
 * measured on e2e-03 (teeth × skin, neutral), `trianglesIntersect` alone counts 16 pairs, two of them point contacts
 * of length 0 between mirrored triangles, and Blender's `BVHTree.overlap` on the same exported triangles counts 14 —
 * the number body_gen/appearance_gen report. With the filter the counts agree (14 / 0 / 16 / 150 at jaw 0 / 8 / 15 / 22).
 */
export function crossIntersections(a: TriMesh, b: TriMesh, minLength = 1e-9): Array<[number, number]> {
  const na = a.P.length / 3;
  const X = new Float64Array(a.P.length + b.P.length);
  X.set(a.P as ArrayLike<number>, 0);
  X.set(b.P as ArrayLike<number>, a.P.length);
  const ta = a.tris.length / 3;
  const T = new Int32Array(a.tris.length + b.tris.length);
  T.set(a.tris as ArrayLike<number>, 0);
  for (let i = 0; i < b.tris.length; i++) T[a.tris.length + i] = b.tris[i] + na;
  const only = new Uint8Array(ta + b.tris.length / 3);
  only.fill(1, 0, ta);
  const out: Array<[number, number]> = [];
  const tri = (t: number): V3[] => [vertex(X, T[3 * t]), vertex(X, T[3 * t + 1]), vertex(X, T[3 * t + 2])];
  for (const [i, j] of selfIntersectingPairs(X, T, only)) {
    if (i >= ta || j < ta) continue;
    if (minLength >= 0 && !(intersectionLength(tri(i), tri(j)) > minLength)) continue;
    out.push([i, j - ta]);
  }
  return out;
}

/** Closest point on triangle (a, b, c) to p (Ericson, Real-Time Collision Detection §5.1.5). */
export function closestPointOnTriangle(p: V3, a: V3, b: V3, c: V3): V3 {
  const ab = sub3(b, a),
    ac = sub3(c, a),
    ap = sub3(p, a);
  const d1 = dot3(ab, ap),
    d2 = dot3(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub3(p, b);
  const d3 = dot3(ab, bp),
    d4 = dot3(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return add3(a, scale3(ab, d1 / (d1 - d3)));
  const cp = sub3(p, c);
  const d5 = dot3(ab, cp),
    d6 = dot3(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return add3(a, scale3(ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add3(b, scale3(sub3(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))));
  const denom = 1 / (va + vb + vc);
  const v = vb * denom,
    w = vc * denom;
  return add3(a, add3(scale3(ab, v), scale3(ac, w)));
}

/** Uniform grid over the triangles of a mesh for nearest-surface queries up to a radius. */
export class TriangleGrid {
  private readonly cells = new Map<string, number[]>();
  constructor(
    private readonly mesh: TriMesh,
    private readonly cell = 0.004,
  ) {
    const { P, tris } = mesh;
    for (let t = 0; t < tris.length / 3; t++) {
      const lo = [Infinity, Infinity, Infinity],
        hi = [-Infinity, -Infinity, -Infinity];
      for (let c = 0; c < 3; c++) {
        const v = tris[3 * t + c];
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], P[3 * v + k]);
          hi[k] = Math.max(hi[k], P[3 * v + k]);
        }
      }
      for (let i = Math.floor(lo[0] / cell); i <= Math.floor(hi[0] / cell); i++)
        for (let j = Math.floor(lo[1] / cell); j <= Math.floor(hi[1] / cell); j++)
          for (let k = Math.floor(lo[2] / cell); k <= Math.floor(hi[2] / cell); k++) {
            const key = `${i},${j},${k}`;
            const l = this.cells.get(key);
            if (l) l.push(t);
            else this.cells.set(key, [t]);
          }
    }
  }

  /** Distance from p to the nearest triangle within `radius` (Infinity when none), the triangle and the closest point. */
  nearest(p: V3, radius: number): { distance: number; triangle: number; point: V3 | null } {
    const { P, tris } = this.mesh;
    const r = Math.ceil(radius / this.cell);
    const ci = Math.floor(p[0] / this.cell),
      cj = Math.floor(p[1] / this.cell),
      ck = Math.floor(p[2] / this.cell);
    let best = Infinity,
      bt = -1;
    let bp: V3 | null = null;
    const seen = new Set<number>();
    for (let i = ci - r; i <= ci + r; i++)
      for (let j = cj - r; j <= cj + r; j++)
        for (let k = ck - r; k <= ck + r; k++) {
          const l = this.cells.get(`${i},${j},${k}`);
          if (!l) continue;
          for (const t of l) {
            if (seen.has(t)) continue;
            seen.add(t);
            const q = closestPointOnTriangle(p, vertex(P, tris[3 * t]), vertex(P, tris[3 * t + 1]), vertex(P, tris[3 * t + 2]));
            const d = dist3(p, q);
            if (d < best) {
              best = d;
              bt = t;
              bp = q;
            }
          }
        }
    return best <= radius ? { distance: best, triangle: bt, point: bp } : { distance: Infinity, triangle: -1, point: null };
  }
}

/** Minimum distance from the listed vertices of `from` to the surface of `to` (up to `radius`), and where. */
export function minSurfaceDistance(from: ArrayLike<number>, idx: ArrayLike<number> | null, to: TriMesh, radius: number): { distance: number; vertex: number; point: V3 | null } {
  const grid = new TriangleGrid(to, Math.max(radius / 2, 0.001));
  let best = { distance: Infinity, vertex: -1, point: null as V3 | null };
  const n = idx ? idx.length : from.length / 3;
  for (let k = 0; k < n; k++) {
    const i = idx ? idx[k] : k;
    const r = grid.nearest(vertex(from, i), radius);
    if (r.distance < best.distance) best = { distance: r.distance, vertex: i, point: r.point };
  }
  return best;
}

/**
 * Orthographic depth raster along +Y (a frontal view: the character faces −Y): for each pixel of the window
 * [x0, x1] × [z0, z1] at `res` metres, the front-most surface (smallest y) and which layer it belongs to. Layers are
 * drawn in order; ties keep the earlier layer.
 */
export interface FrontRaster {
  x0: number;
  z0: number;
  res: number;
  w: number;
  h: number;
  /** front-most y per pixel (Infinity = empty) */
  depth: Float64Array;
  /** layer index per pixel (−1 = empty) */
  layer: Int16Array;
}

export function frontRaster(layers: TriMesh[], window: { x0: number; x1: number; z0: number; z1: number }, res: number): FrontRaster {
  const w = Math.max(1, Math.ceil((window.x1 - window.x0) / res));
  const h = Math.max(1, Math.ceil((window.z1 - window.z0) / res));
  const depth = new Float64Array(w * h).fill(Infinity);
  const layer = new Int16Array(w * h).fill(-1);
  for (const [li, m] of layers.entries()) {
    const { P, tris } = m;
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t],
        b = tris[t + 1],
        c = tris[t + 2];
      const ax = P[3 * a],
        ay = P[3 * a + 1],
        az = P[3 * a + 2];
      const bx = P[3 * b],
        by = P[3 * b + 1],
        bz = P[3 * b + 2];
      const cx = P[3 * c],
        cy = P[3 * c + 1],
        cz = P[3 * c + 2];
      const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
      if (area === 0) continue;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - window.x0) / res));
      const i1 = Math.min(w - 1, Math.floor((Math.max(ax, bx, cx) - window.x0) / res));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - window.z0) / res));
      const j1 = Math.min(h - 1, Math.floor((Math.max(az, bz, cz) - window.z0) / res));
      for (let j = j0; j <= j1; j++) {
        const pz = window.z0 + (j + 0.5) * res;
        for (let i = i0; i <= i1; i++) {
          const px = window.x0 + (i + 0.5) * res;
          const w0 = ((bx - px) * (cz - pz) - (cx - px) * (bz - pz)) / area;
          const w1 = ((cx - px) * (az - pz) - (ax - px) * (cz - pz)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const y = w0 * ay + w1 * by + w2 * cy;
          const k = j * w + i;
          if (y < depth[k]) {
            depth[k] = y;
            layer[k] = li;
          }
        }
      }
    }
  }
  return { x0: window.x0, z0: window.z0, res, w, h, depth, layer };
}

/** Pixel centre (x, y = depth, z) of a raster pixel. */
export function rasterPoint(r: FrontRaster, k: number): V3 {
  const i = k % r.w,
    j = Math.floor(k / r.w);
  return [r.x0 + (i + 0.5) * r.res, r.depth[k], r.z0 + (j + 0.5) * r.res];
}
