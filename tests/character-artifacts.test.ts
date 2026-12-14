import { describe, expect, it } from 'vitest';
import { artifactIssues, artifactKey, estimates } from '../src/core/generation/artifact.js';
import { ArtifactGraph } from '../src/core/generation/graph.js';
import { appearanceRequest, type AppearanceResult } from '../src/engines/character/system/appearance.js';
import { appearanceArtifact, appearanceMaterials, bodyArtifact, gripArtifact, type BodyReportLike } from '../src/engines/character/system/artifacts.js';
import { referenceHand, solveGrasp } from '../src/engines/character/system/grasp.js';
import { interactionObject } from '../src/engines/character/system/interaction-objects.js';

const check = (id: string, pass = true) => ({ id, measured: 1, limit: '≤ 1', pass });

function body(geometryHash = 'g1', c10pass = true): BodyReportLike {
  return {
    id: 'bench-03',
    provider: { id: 'mh-skeletal', version: '1.3.0', licence: 'CC0-1.0' },
    request: { requestHash: 'r1' },
    result: { geometryHash },
    c1: { checks: [check('stature')] },
    c4: { checks: [check('intersections')] },
    c10: { checks: [check('edge', c10pass)] },
  };
}

function dressed(bodyGeometry: string, itemHash = 'h1') {
  const req = appearanceRequest(
    { id: 'e2e-layered', items: ['female_sportsuit01', 'short02'], skin: 'young_caucasian_male' },
    { id: 'bench-03', generatorVersion: '1.3.0', geometryHash: bodyGeometry, request: {}, factors: {} },
  );
  const items = Object.fromEntries(req.items.map((i) => [i.id, { geometryHash: `${i.id}-${itemHash}` }])) as unknown as AppearanceResult['items'];
  return { req, items };
}

function build(bodyGeometry = 'g1', itemHash = 'h1') {
  const b = bodyArtifact(body(bodyGeometry));
  const bk = artifactKey(b);
  const { req, items } = dressed(bodyGeometry, itemHash);
  const a = appearanceArtifact(req, { items }, [check('a'), check('b', false)], bk, { [bk]: b.fingerprint });
  const sol = solveGrasp(interactionObject('tablet'), 'read', { hands: { L: referenceHand('L', 0.19), R: referenceHand('R', 0.19) } });
  const g = gripArtifact(sol, bk, { [bk]: b.fingerprint });
  return { b, a, g, m: appearanceMaterials(req) };
}

describe('character results as shared artefact records', () => {
  it('a body record carries its generator, its gates and the request as its version', () => {
    const { b } = build();
    expect(artifactKey(b)).toBe('character-body/bench-03@r1');
    expect(b.generator).toEqual({ id: 'mh-skeletal', version: '1.3.0' });
    expect(b.gates.map((x) => `${x.id}:${x.verdict}`)).toEqual(['C1:pass', 'C4:pass', 'C10:pass']);
    expect(bodyArtifact(body('g1', false)).gates[2]!.verdict).toBe('fail');
    expect(artifactIssues(b)).toEqual([]);
  });

  it('an appearance record depends on its body and lists the estimates it used', () => {
    const { a, b, m } = build();
    // its body, then the material presets of its items and body surfaces (non-character records, appearance 0.3.0)
    expect(a.dependencies).toEqual([artifactKey(b), ...m.map((x) => artifactKey(x))]);
    expect(m.map((x) => x.domain)).toEqual(m.map(() => 'material'));
    expect(m.map((x) => x.id)).toEqual(expect.arrayContaining(['fabric-knit', 'hair-cards', 'skin-subsurface']));
    expect(a.inputs['layer:geometry']).toMatch(/^[0-9a-f]{16}$/);
    expect(a.inputs['layer:look']).toMatch(/^[0-9a-f]{16}$/);
    expect(a.gates[0]).toMatchObject({ verdict: 'fail', detail: '1/2' });
    // the base-layer and hair clearances, the skin roughness and the subsurface weight are estimates; the scattering
    // radii and IOR are literature values
    expect(
      estimates(a)
        .map((v) => v.name)
        .sort(),
    ).toEqual(['clearanceBase', 'clearanceHair', 'roughness', 'subsurfaceWeight']);
    expect(a.values.some((v) => v.source === 'literature')).toBe(true);
    expect(artifactIssues(a)).toEqual([]);
    expect(a.provenance.assets.map((x) => x.id).sort()).toEqual(['appearance/female_sportsuit01', 'appearance/short02']);
  });

  it('a grip record names the engine and is judged by the solver verdict', () => {
    const { g } = build();
    expect(g.generator.id).toBe('grasp');
    expect(g.gates[0]!.verdict).toBe('pass');
  });

  it('in one graph a new body makes its appearance and grips stale; a changed garment only the appearance', () => {
    const before = build();
    const graph = new ArtifactGraph([...before.m, before.b, before.a, before.g]);
    expect(graph.issues()).toEqual([]);
    expect(graph.stale()).toEqual([]);

    // the same body regenerated with a different geometry: same key (same request), new input
    const nb = bodyArtifact(body('g2'));
    const g2 = new ArtifactGraph([...before.m, nb, { ...before.a }, { ...before.g }]);
    expect(g2.stale().sort()).toEqual([artifactKey(before.a), artifactKey(before.g)].sort());

    // a garment geometry changed: only the appearance
    const after = build('g1', 'h2');
    const g3 = new ArtifactGraph([...before.m, before.b, after.a, before.g]);
    expect(g3.stale()).toEqual([]); // records built fresh are current...
    const g4 = new ArtifactGraph([...before.m, before.b, { ...after.a, fingerprint: before.a.fingerprint }, before.g]);
    expect(g4.stale()).toEqual([artifactKey(after.a)]); // ...and an old fingerprint with new inputs is stale
  });
});
