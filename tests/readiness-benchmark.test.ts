import { describe, expect, it } from 'vitest';
import { readinessFindings, readinessStatus, readinessSummary, meshRole, type MeshReadiness } from '../src/engines/character/system/readiness.js';
import { compareRuns, compareShot, type ShotStats } from '../src/engines/character/system/visual-benchmark.js';

// measured on bench-03 body.blend (mh-skeletal 1.3.0, Blender 5.0.1)
const body: MeshReadiness = {
  object: 'GenBody',
  vertices: 13380,
  faces: 13378,
  quads: 13378,
  triangles: 0,
  ngons: 0,
  boundaryEdges: 0,
  nonManifoldEdges: 0,
  looseVertices: 0,
  poles: { '3': 164, '5': 156, '6+': 0 },
  uvLayers: 1,
  uvOutside01: 0,
  uvFlippedTriangles: 0,
  uvZeroAreaTriangles: 0,
  texelDensityLog2: { p5: -1.563, p95: 2.062 },
  uvCoverage: 0.6241,
  uvOverlapFraction: 0,
  skin: { armature: 'GenBodyRig', bones: 163, deformingGroups: 139, unweightedVertices: 0, maxInfluences: 9, over4Influences: 1859, weightSumError: 0.063, preserveVolume: true },
};

describe('topology, UV and deformation readiness', () => {
  it('the generated body: closed all-quad mesh, clean UVs; more than 4 influences is a runtime limitation', () => {
    const s = readinessSummary([body]);
    expect(s.topology.status).toBe('READY');
    expect(s.uv.status).toBe('READY');
    expect(s.deformation.status).toBe('READY WITH LIMITATIONS');
    expect(s.deformation.findings.find((f) => f.severity === 'limitation')!.message).toMatch(/1859 vertices with more than 4 influences/);
  });

  it('an open body, unweighted vertices or a missing UV layer are errors', () => {
    expect(readinessStatus(readinessFindings({ ...body, boundaryEdges: 12 }))).toBe('NOT READY');
    expect(readinessStatus(readinessFindings({ ...body, skin: { ...body.skin!, unweightedVertices: 3 } }))).toBe('NOT READY');
    expect(readinessStatus(readinessFindings({ ...body, uvLayers: 0 }))).toBe('NOT READY');
    expect(readinessStatus(readinessFindings({ ...body, skin: undefined }))).toBe('NOT READY');
  });

  it('a garment may be open; mirrored shoe UVs are a limitation, not an error', () => {
    const shoes: MeshReadiness = {
      ...body,
      object: 'App_shoes02',
      boundaryEdges: 396,
      uvFlippedTriangles: 1532,
      uvOverlapFraction: 1,
      skin: { ...body.skin!, maxInfluences: 4, over4Influences: 0, preserveVolume: false },
    };
    expect(meshRole('App_shoes02')).toBe('garment');
    expect(meshRole('Gen_teeth')).toBe('proxy');
    const f = readinessFindings(shoes);
    expect(f.some((x) => x.severity === 'error')).toBe(false);
    expect(f.find((x) => x.area === 'uv' && x.severity === 'limitation')!.message).toMatch(/shared or mirrored UVs/);
  });

  it('a wide texel-density spread is a limitation', () => {
    expect(readinessFindings({ ...body, texelDensityLog2: { p5: -3.5, p95: 1.1 } }).find((x) => x.area === 'uv')!.severity).toBe('limitation');
  });
});

describe('visual benchmark regression', () => {
  const shot = (name: string, thumb: number[]): ShotStats => ({ name, mean: [0.5, 0.5, 0.5], thumb, thumbSize: [4, 2] });
  const a = shot('studio-portrait', [0.1, 0.1, 0.1, 0.1, 0.5, 0.5, 0.5, 0.5]);

  it('the same picture is unchanged; a local change is located', () => {
    expect(compareShot(a, a).verdict).toBe('unchanged');
    const b = shot('studio-portrait', [0.1, 0.1, 0.1, 0.1, 0.5, 0.5, 0.9, 0.9]);
    const c = compareShot(b, a);
    expect(c.verdict).toBe('changed');
    expect(c.changedFraction).toBe(0.25);
    expect(c.region).toEqual([0.5, 0.5, 1, 1]);
  });

  it('shots added or removed are reported, not dropped', () => {
    const r = compareRuns([a, shot('posture-sit', a.thumb)], [a, shot('feet', a.thumb)]);
    expect(r.map((x) => `${x.name}:${x.verdict}`)).toEqual(['studio-portrait:unchanged', 'posture-sit:new', 'feet:missing']);
  });
});
