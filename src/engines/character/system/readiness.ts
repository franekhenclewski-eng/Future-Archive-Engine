/**
 * Topology, UV and deformation readiness (internal Stage 2 Part III, global stage 3; docs/character-system/
 * TOPOLOGY_UV_DEFORMATION_READINESS.md).
 *
 * The Blender side (visual_benchmark.py `readiness`) measures each mesh of a generated or dressed character in its rest
 * state: face sizes, open and non-manifold edges, loose vertices, poles; UV layers, UVs outside 0–1, flipped and
 * zero-area UV triangles, overlap on a 512² raster, texel-density spread; and the skin weights (unweighted vertices,
 * influences per vertex, weight sums). These rules turn the numbers into findings. Pure.
 *
 * The thresholds are new engineering choices (no earlier values exist); they are not tuned to make any character pass.
 * What a finding means for later work (subdivision, texture painting, animation) is in the finding's text.
 */

export interface MeshReadiness {
  object: string;
  vertices: number;
  faces: number;
  quads: number;
  triangles: number;
  ngons: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  looseVertices: number;
  /** vertices of valence 3, 5 and 6 or more (valence 4 is a regular quad vertex) */
  poles: { '3': number; '5': number; '6+': number };
  duplicateVertices?: number;
  duplicateFaces?: number;
  degenerateFaces?: number;
  /** edges two faces traverse in the same direction: inconsistent normals */
  inconsistentWindingEdges?: number;
  materials?: Array<string | null>;
  facesWithoutMaterial?: number;
  normalMap?: boolean;
  textures?: string[];
  /** mean edge length outside the face and hands (mm): the reference for `regions` */
  edgeLengthMeanMm?: number;
  /** mean edge length in a deformation-sensitive region against the mesh outside the face and hands (vertices weighted > 0.5 to it) */
  regions?: Record<string, { vertices: number; edgeLengthRelative: number }>;
  uvLayers: number;
  uvOutside01?: number;
  uvFlippedTriangles?: number;
  uvZeroAreaTriangles?: number;
  texelDensityLog2?: { p5: number; p95: number };
  uvCoverage?: number;
  uvOverlapFraction?: number;
  skin?: {
    armature: string;
    bones: number;
    deformingGroups: number;
    unweightedVertices: number;
    maxInfluences: number;
    over4Influences: number;
    weightSumError: number;
    preserveVolume: boolean;
  };
}

export type ReadinessArea = 'topology' | 'uv' | 'deformation';
export type ReadinessSeverity = 'error' | 'limitation' | 'info';
export interface ReadinessFinding {
  object: string;
  area: ReadinessArea;
  severity: ReadinessSeverity;
  message: string;
}

/** New thresholds (estimates; see the module comment). */
export const READINESS_LIMITS = {
  /** texel-density spread p5…p95 within one mesh, in stops (log2), above which detail is visibly uneven */
  texelSpreadStops: 4,
  /** influences per vertex the runtime (GLB, Three.js) keeps */
  runtimeInfluences: 4,
  /** weight-sum error above which a mesh relies on the deformer's normalisation */
  weightSum: 0.01,
  /** a joint region whose edges are this much longer than the body's (outside face and hands) has few loops to bend with */
  jointCoarseness: 1.5,
} as const;

/** What a mesh is: the body must be closed; garments, hair cards and eye parts are open surfaces by design. */
export function meshRole(name: string): 'body' | 'proxy' | 'garment' {
  if (/genbody|^body$/i.test(name)) return 'body';
  if (/^gen_|eye|brow|lash|teeth|tongue/i.test(name)) return 'proxy';
  return 'garment';
}

export function readinessFindings(m: MeshReadiness): ReadinessFinding[] {
  const out: ReadinessFinding[] = [];
  const f = (area: ReadinessArea, severity: ReadinessSeverity, message: string) => out.push({ object: m.object, area, severity, message });
  const role = meshRole(m.object);

  // topology
  if (m.nonManifoldEdges) f('topology', 'error', `${m.nonManifoldEdges} non-manifold edges: subdivision and smoothing are undefined there`);
  if (m.looseVertices) f('topology', 'error', `${m.looseVertices} loose vertices`);
  if (m.ngons) f('topology', 'limitation', `${m.ngons} n-gons: triangulated unpredictably when deformed or subdivided`);
  if (role === 'body' && m.boundaryEdges) f('topology', 'error', `body is not closed: ${m.boundaryEdges} open edges`);
  if (m.duplicateVertices) f('topology', role === 'body' ? 'error' : 'limitation', `${m.duplicateVertices} coincident vertices`);
  if (m.duplicateFaces) f('topology', 'error', `${m.duplicateFaces} duplicate faces`);
  if (m.degenerateFaces) f('topology', 'limitation', `${m.degenerateFaces} zero-area faces`);
  if (m.inconsistentWindingEdges) f('topology', 'error', `${m.inconsistentWindingEdges} edges with inconsistent face winding: normals flip across them`);
  const joints = ['shoulder', 'elbow', 'hip', 'knee', 'neck'];
  for (const [r, v] of Object.entries(m.regions ?? {}))
    if (joints.includes(r) && v.edgeLengthRelative > READINESS_LIMITS.jointCoarseness)
      f(
        'topology',
        'limitation',
        `${r}: edges in the region weighted to its bones (${v.vertices} vertices) are ${v.edgeLengthRelative}× as long as on the rest of the body (face and hands excluded): few loops to bend with, a likely place for corrective shapes`,
      );
  if (role === 'body' && m.triangles === 0 && m.ngons === 0)
    f('topology', 'info', `all quads (${m.quads}); poles: ${m.poles['3']} of valence 3, ${m.poles['5']} of valence 5, ${m.poles['6+']} of 6 or more: subdivision-ready`);
  else if (m.quads === 0 && m.faces) f('topology', 'limitation', `triangles only (${m.triangles}): this is a triangulated export, measure the source for edge flow`);

  // materials
  if (m.materials) {
    if (!m.materials.length) f('uv', 'info', 'no material yet (body generator output): materials come from the appearance stage');
    else if (m.facesWithoutMaterial) f('uv', 'error', `${m.facesWithoutMaterial} faces without a material`);
    if (m.materials.length && !m.normalMap) f('uv', 'info', 'no normal map: surface detail is geometry and base colour only');
  }

  // UV
  if (!m.uvLayers) f('uv', 'error', 'no UV layer: cannot be textured');
  else {
    if ((m.uvOutside01 ?? 0) > 0) f('uv', 'limitation', `${((m.uvOutside01 ?? 0) * 100).toFixed(2)}% of UVs outside 0–1 (tiling): baking into one texture needs a re-layout`);
    if (m.uvZeroAreaTriangles) f('uv', 'limitation', `${m.uvZeroAreaTriangles} triangles with zero UV area: they take no texture detail`);
    const flip = m.uvFlippedTriangles ?? 0;
    const over = m.uvOverlapFraction ?? 0;
    if (flip || over > 0.001)
      f(
        'uv',
        'limitation',
        `shared or mirrored UVs (${flip} flipped triangles, ${(over * 100).toFixed(1)}% of the used UV area overlapping): fine for the pack's textures, not for painting unique detail (wear, decals) without a re-layout`,
      );
    if (m.texelDensityLog2) {
      const spread = m.texelDensityLog2.p95 - m.texelDensityLog2.p5;
      f(
        'uv',
        spread > READINESS_LIMITS.texelSpreadStops ? 'limitation' : 'info',
        `texel density p5…p95 spans ${spread.toFixed(1)} stops${spread > READINESS_LIMITS.texelSpreadStops ? ': detail visibly uneven between regions' : ''}`,
      );
    }
  }

  // deformation
  if (!m.skin) f('deformation', 'error', 'not bound to an armature: it will not follow the body');
  else {
    const s = m.skin;
    if (s.unweightedVertices) f('deformation', 'error', `${s.unweightedVertices} vertices with no bone weight: they stay behind when the body moves`);
    if (s.maxInfluences > READINESS_LIMITS.runtimeInfluences)
      f(
        'deformation',
        'limitation',
        `${s.over4Influences} vertices with more than ${READINESS_LIMITS.runtimeInfluences} influences (max ${s.maxInfluences}): GLB and Three.js keep ${READINESS_LIMITS.runtimeInfluences} (COMPATIBILITY_MATRIX.md)`,
      );
    if (s.weightSumError > READINESS_LIMITS.weightSum) f('deformation', 'info', `weights sum to 1 ± ${s.weightSumError}: Blender's armature normalises them, exporters too`);
    if (s.preserveVolume) f('deformation', 'info', 'dual-quaternion skinning (preserve volume): lost by every exchange format');
  }
  return out;
}

export type ReadinessStatus = 'READY' | 'READY WITH LIMITATIONS' | 'NOT READY';

export function readinessStatus(findings: ReadinessFinding[]): ReadinessStatus {
  if (findings.some((x) => x.severity === 'error')) return 'NOT READY';
  if (findings.some((x) => x.severity === 'limitation')) return 'READY WITH LIMITATIONS';
  return 'READY';
}

/** Per area, for a whole character. */
export function readinessSummary(meshes: MeshReadiness[]): Record<ReadinessArea, { status: ReadinessStatus; findings: ReadinessFinding[] }> {
  const all = meshes.flatMap(readinessFindings);
  const by = (a: ReadinessArea) => {
    const fs = all.filter((x) => x.area === a);
    return { status: readinessStatus(fs), findings: fs };
  };
  return { topology: by('topology'), uv: by('uv'), deformation: by('deformation') };
}
