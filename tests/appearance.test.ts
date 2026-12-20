import { describe, expect, it } from 'vitest';
import {
  APPEARANCE_CATALOG,
  APPEARANCE_TOLERANCE,
  FACE_CORRECTIONS,
  LAYER_CLEARANCE,
  SKIN_OPTICS,
  SOCKETS,
  appearanceChecks,
  appearanceFingerprint,
  appearanceIssues,
  appearanceRequest,
  appearanceRequestHash,
  catalogItem,
  type AppearanceResult,
  type AppearanceSpec,
  type BodyRef,
} from '../src/engines/character/system/appearance.js';
import { surfacePreset } from '../src/engines/character/system/surfaces.js';
import { MATERIAL_PRESETS } from '../src/core/look/materials.js';
import { crossCheck, distinctInSpans, isContainedPath, isPlainFileName, licenceOf, validateMhclo, validateMhmat, validateObj } from '../src/engines/character/system/asset-import.js';
import { artifactIssues, type ArtifactRecord } from '../src/core/generation/artifact.js';

const BODY: BodyRef = { id: 'bench-03', generatorVersion: '1.3.0', geometryHash: 'abc', request: { id: 'bench-03' }, factors: {} };
const SPEC = { id: 'layered', items: ['female_sportsuit01', 'male_worksuit01', 'shoes02', 'short02', 'fedora01'], skin: 'young_caucasian_male' as const };

describe('appearance catalog and request', () => {
  it('every item is CC0, on a known layer, with paths inside the asset root', () => {
    for (const c of APPEARANCE_CATALOG) {
      expect(c.licence).toBe('CC0-1.0');
      expect(isContainedPath(c.mhclo), c.mhclo).toBe(true);
      expect(isContainedPath(c.material.diffuse), c.material.diffuse).toBe(true);
      if (c.material.normal) expect(isContainedPath(c.material.normal)).toBe(true);
    }
  });

  it('refuses unknown items, two garments on one layer, two hairs, two pairs of shoes', () => {
    expect(appearanceIssues({ id: 'x', items: ['nope'] })).toEqual(['unknown item nope']);
    expect(appearanceIssues({ id: 'x', items: ['female_casualsuit01', 'male_casualsuit02'] }).join()).toMatch(/two garments on layer mid/);
    expect(appearanceIssues({ id: 'x', items: ['short02', 'bob01'] }).join()).toMatch(/more than one hair/);
    expect(appearanceIssues({ id: 'x', items: ['shoes01', 'shoes02'] }).join()).toMatch(/more than one pair/);
    expect(appearanceIssues(SPEC)).toEqual([]);
    expect(() => appearanceRequest({ id: 'x', items: ['nope'] }, BODY)).toThrow(/unknown item/);
  });

  it('the request carries clearances by layer and the skin optics from the literature values', () => {
    const r = appearanceRequest(SPEC, BODY);
    expect(r.items.find((i) => i.id === 'short02')!.clearance).toBe(LAYER_CLEARANCE.hair.value);
    expect(r.items.find((i) => i.id === 'male_worksuit01')!.clearance).toBe(LAYER_CLEARANCE.outer.value);
    expect(r.skin!.subsurface.radiusMm).toEqual([3.67, 1.37, 0.68]);
    expect(r.sockets).toEqual(SOCKETS);
    expect(r.pokeTolerance).toBe(APPEARANCE_TOLERANCE.pokeTolerance);
  });

  it('each request has its own copy of the sockets: changing one changes neither SOCKETS nor the next request (review of PR #1)', () => {
    const before = structuredClone(SOCKETS);
    const a = appearanceRequest(SPEC, BODY);
    expect(a.sockets).not.toBe(SOCKETS);
    a.sockets[0].direction[0] = 42;
    a.sockets[0].at = 0.99;
    expect(SOCKETS).toEqual(before);
    const b = appearanceRequest(SPEC, BODY);
    expect(b.sockets).toEqual(before);
    expect(b.requestHash).toBe(a.requestHash);
  });

  it('each request has its own copy of everything it carries: editing one changes no other request, the spec, the body, the catalogue or a material preset (Part V carryover #10)', () => {
    const spec = (): AppearanceSpec => ({
      ...SPEC,
      items: [...SPEC.items],
      poses: ['stand', 'sit'],
      colours: { hair: '#3B2A20', items: { shoes02: ['#141414'] } },
      equipment: [{ id: 'light', shape: 'cylinder', socket: 'chest-badge', size: [0.05, 0.05, 0.03] }],
      corrections: 'face-eye-oral@1.1.0',
    });
    const body = (): BodyRef => ({ ...BODY, request: { id: 'bench-03', proportions: { legs: [1, 2] } }, factors: { mass: [0.5] } });
    const [s1, b1] = [spec(), body()];
    const before = { catalogue: structuredClone(APPEARANCE_CATALOG), presets: structuredClone(MATERIAL_PRESETS), spec: structuredClone(s1), body: structuredClone(b1) };
    const a = appearanceRequest(s1, b1);
    const b = appearanceRequest(s1, b1);
    // no object or array of a request is shared with another request, its inputs or a module table
    const reach = (v: unknown, seen = new Set<object>()): Set<object> => {
      if (v && typeof v === 'object' && !seen.has(v)) {
        seen.add(v);
        for (const x of Object.values(v)) reach(x, seen);
      }
      return seen;
    };
    const own = reach(a);
    for (const [name, other] of Object.entries({ b, s1, b1, APPEARANCE_CATALOG, MATERIAL_PRESETS, SOCKETS, FACE_CORRECTIONS })) {
      const theirs = reach(other);
      expect([...own].filter((o) => theirs.has(o)).length, `objects shared with ${name}`).toBe(0);
    }
    // editing request a in place
    const hash = b.requestHash;
    a.items.find((i) => i.id === 'male_worksuit01')!.covers.push('INJECTED');
    a.items.find((i) => i.id === 'male_worksuit01')!.material.roughness = 0.01;
    (a.surfaces.skin!.cycles['Subsurface Radius'] as number[])[0] = 999;
    a.poses.push('reach');
    a.equipment![0]!.size![0] = 0.4;
    (a.body.request as { proportions: { legs: number[] } }).proportions.legs.push(3);
    expect(APPEARANCE_CATALOG).toEqual(before.catalogue);
    expect(MATERIAL_PRESETS).toEqual(before.presets);
    expect(surfacePreset('skin').subsurface!.radiusMm).toEqual([3.67, 1.37, 0.68]);
    expect(s1).toEqual(before.spec);
    expect(b1).toEqual(before.body);
    expect(b.items.find((i) => i.id === 'male_worksuit01')!.covers).toEqual(['torso', 'arms', 'legs']);
    expect(b.surfaces.skin!.cycles['Subsurface Radius']).toEqual([3.67, 1.37, 0.68]);
    // the hash b stored is still b's, and an equal spec still hashes the same: structural copies only
    expect(appearanceRequestHash(b)).toBe(hash);
    expect(appearanceRequest(spec(), body()).requestHash).toBe(hash);
  });

  it('the catalogue is deep-frozen: catalogItem hands out the catalogue objects themselves', () => {
    const c = catalogItem('male_worksuit01');
    expect(Object.isFrozen(APPEARANCE_CATALOG) && Object.isFrozen(c) && Object.isFrozen(c.covers) && Object.isFrozen(c.material)).toBe(true);
    expect(() => c.covers.push('x')).toThrow(TypeError);
    expect(() => ((c.material as { roughness: number }).roughness = 0.01)).toThrow(TypeError);
    expect(c.covers).toEqual(['torso', 'arms', 'legs']);
  });

  it('the chest badge and the back pack sit on the chest and the upper back, not at elbow height (Part IV fix)', () => {
    // MakeHuman default rig: spine05 lowest … spine01 highest. Part III used the middle of spine03 (1.12 m on e2e-01).
    const at = (id: string) => SOCKETS.find((s) => s.id === id)!;
    expect([at('chest-badge').bone, at('chest-badge').at]).toEqual(['spine01', 0.15]);
    expect([at('back-pack').bone, at('back-pack').at]).toEqual(['spine02', 0.5]);
    expect(SOCKETS.some((s) => s.bone === 'spine03')).toBe(false);
  });

  it('every physical value says where it comes from', () => {
    const rec: Omit<ArtifactRecord, 'values'> = {
      domain: 'character-appearance',
      id: 'x',
      version: '1',
      generator: { id: 'g', version: '1' },
      inputs: {},
      dependencies: [],
      fingerprint: '',
      provenance: { origin: 'generated', assets: [] },
      gates: [],
      lifecycle: 'checked',
    };
    expect(artifactIssues({ ...rec, values: [...SKIN_OPTICS, ...Object.values(LAYER_CLEARANCE)] })).toEqual([]);
  });

  it('the request hash follows the body geometry and the items, not the views', () => {
    const a = appearanceRequest(SPEC, BODY);
    expect(appearanceRequest({ ...SPEC, views: { samples: 64 } }, BODY).requestHash).toBe(a.requestHash);
    expect(appearanceRequest(SPEC, { ...BODY, geometryHash: 'def' }).requestHash).not.toBe(a.requestHash);
    expect(appearanceRequest({ ...SPEC, items: SPEC.items.slice(0, 3) }, BODY).requestHash).not.toBe(a.requestHash);
  });

  it('shoes are fitted before the trousers, which lie over their uppers (MakeHuman z_depth)', () => {
    // found by the end-to-end run: shoes06's upper came through the jeans, because shoes were placed last and only
    // against the feet, so neither the fit nor the layer checks saw the trouser leg over them
    const r = appearanceRequest({ id: 'x', items: ['female_casualsuit01', 'shoes06', 'bob01'] }, BODY);
    // the order appearance_gen.py places items in: hair first, then z_depth, then layer, then the spec's order
    const layers = ['base', 'mid', 'outer', 'shell'];
    const placed = [...r.items].sort((a, b) => Number(a.kind !== 'hair') - Number(b.kind !== 'hair') || a.zDepth - b.zDepth || layers.indexOf(a.layer) - layers.indexOf(b.layer) || a.order - b.order);
    expect(placed.map((i) => i.id)).toEqual(['bob01', 'shoes06', 'female_casualsuit01']);
    for (const shoe of APPEARANCE_CATALOG.filter((c) => c.kind === 'shoes'))
      for (const g of APPEARANCE_CATALOG.filter((c) => c.kind === 'garment')) {
        expect(shoe.zDepth).toBeLessThan(g.zDepth);
        expect(
          shoe.covers.some((x) => g.covers.includes(x)),
          `${shoe.id} under ${g.id}`,
        ).toBe(true);
      }
  });
});

describe('appearance checks', () => {
  const req = appearanceRequest({ id: 'x', items: ['male_worksuit01', 'short02'] }, BODY);
  const layer = (inside: number) => ({ before: { inside: 5, withinClearance: 9, maxDepthMm: 3 }, after: { inside, withinClearance: 0, maxDepthMm: 0 }, moved: 9, maxMoveMm: 4 });
  const result = (over: Partial<AppearanceResult> = {}): AppearanceResult => ({
    version: '0.1.0',
    body: { geometryHash: 'abc', generatorVersion: '1.3.0', unchanged: true },
    items: {
      male_worksuit01: { kind: 'garment', layer: 'outer', vertices: 1000, layerResolve: layer(0), coveredSkinVertices: 5000, geometryHash: 'g1' },
      short02: { kind: 'hair', layer: 'base', vertices: 2000, layerResolve: layer(0), coveredSkinVertices: 0, geometryHash: 'h1', scalpCoverage: 0.8, clippingVertices: 0 },
    },
    poses: { sit: { male_worksuit01: { pokeThrough: 50, covered: 5000 }, short02: { clippingVertices: 4 } } },
    sockets: {},
    ...over,
  });

  it('passes a clean result', () => {
    const c = appearanceChecks(req, result());
    expect(c.every((x) => x.pass)).toBe(true);
    expect(c.map((x) => x.id)).toEqual(['body.unchanged', 'male_worksuit01.inside', 'male_worksuit01.sit.pokeThrough', 'short02.inside', 'short02.scalpCoverage', 'short02.sit.clipping']);
  });

  it('fails a changed body, an unresolved layer, poke-through, thin hair and clipping', () => {
    const r = result({ body: { geometryHash: 'zzz', generatorVersion: '1.3.0', unchanged: true } });
    r.items.male_worksuit01!.layerResolve = layer(3);
    r.items.short02!.scalpCoverage = 0.4;
    r.poses.sit = { male_worksuit01: { pokeThrough: 200, covered: 5000 }, short02: { clippingVertices: 100 } };
    const failed = appearanceChecks(req, r)
      .filter((x) => !x.pass)
      .map((x) => x.id);
    expect(failed).toEqual(['body.unchanged', 'male_worksuit01.inside', 'male_worksuit01.sit.pokeThrough', 'short02.scalpCoverage', 'short02.sit.clipping']);
  });

  it('a missing item fails', () => {
    const r = result();
    delete r.items.short02;
    expect(appearanceChecks(req, r).find((x) => x.id === 'short02.present')?.pass).toBe(false);
  });

  it('the fingerprint changes with an item geometry', () => {
    const r = result();
    const r2 = result();
    r2.items.short02!.geometryHash = 'h2';
    expect(appearanceFingerprint(req, r)).not.toBe(appearanceFingerprint(req, r2));
  });
});

const HEADER = '# This asset was explicitly released as CC0 in september 2020.\n';

describe('safe asset import', () => {
  it('file names and contained paths', () => {
    expect(isPlainFileName('suit.obj')).toBe(true);
    for (const bad of ['../x.obj', 'a/b.obj', '/etc/passwd', '..', 'a..b']) expect(isPlainFileName(bad), bad).toBe(false);
    expect(isContainedPath('clothes/suit/suit.mhclo')).toBe(true);
    for (const bad of ['../clothes/x', '/abs/x', 'a//b', 'a/./b', 'C:/x', 'a\\b']) expect(isContainedPath(bad), bad).toBe(false);
  });

  it('licence statement', () => {
    expect(licenceOf(HEADER)).toBe('CC0-1.0');
    expect(licenceOf('# all rights reserved')).toBeUndefined();
  });

  const mhclo = (extra = '', objFile = 'suit.obj') =>
    `${HEADER}name suit\nobj_file ${objFile}\nx_scale 1 2 1.5\ny_scale 3 4 2.0\nz_scale 5 6 1.0\nz_depth 50\nmaterial suit.mhmat\n${extra}verts 0\n 1 2 3 0.2 0.3 0.5 0.0 0.01 0.0\n7\ndelete_verts\n10 - 19 25 30 - 31\n`;

  it('reads a well-formed mhclo; delete_verts is counted as a render mask, the body is kept', () => {
    const r = validateMhclo('suit.mhclo', mhclo(), 100);
    expect(r.findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(r.summary).toMatchObject({ name: 'suit', objFile: 'suit.obj', vertices: 2, nonConvex: 0, deleteVerts: 13, zDepth: 50, licence: 'CC0-1.0' });
    expect(r.findings.some((f) => /render mask only/.test(f.message))).toBe(true);
    // the count is of base-mesh indices (bounded by baseVertices, helper vertices included), not of body vertices
    expect(r.findings.find((f) => /^delete_verts lists/.test(f.message))?.message).toMatch(/^delete_verts lists 13 base-mesh vertices, helpers included: /);
  });

  // Graphify review of pull request 15: a repeated or overlapping index or range was counted again, so the message
  // could name more vertices than delete_verts lists (more even than the base mesh has); appearance_gen.py's
  // read_delete_verts collects them in a set
  it('counts each vertex delete_verts lists once, however often an index or a range repeats or overlaps', () => {
    const text = mhclo().replace('10 - 19 25 30 - 31\n', '10 - 19 25 30 - 31\n15 12 - 21\n0 - 99 0 - 99\n');
    const r = validateMhclo('suit.mhclo', text, 100);
    expect(r.findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(r.summary.deleteVerts).toBe(100);
    expect(r.findings.find((f) => /^delete_verts lists/.test(f.message))?.message).toMatch(/^delete_verts lists 100 base-mesh vertices/);
    const overlap = validateMhclo('suit.mhclo', mhclo().replace('10 - 19 25 30 - 31\n', '0 - 10 5\n0 - 10\n'), 100);
    expect(overlap.summary.deleteVerts).toBe(11);
  });

  // Graphify review of pull request 15 (a8e926d): the count collected every listed vertex in a set, so a file of many
  // full-mesh ranges took minutes to validate; spans are merged instead, so the work follows the number of entries.
  // Review of 87b7248: a wall-clock bound could fail on a slow machine; a set of every vertex cannot hold one range of
  // 100 million (a JavaScript Set stops at 2^24 entries and throws), and nothing with a value per vertex can hold one of
  // 2^40, which merging spans counts at once.
  it('counts the vertices of overlapping spans without a value per vertex, so huge or many full-mesh ranges stay cheap', () => {
    expect(distinctInSpans([])).toBe(0);
    expect(distinctInSpans([[5, 5]])).toBe(1);
    expect(
      distinctInSpans([
        [0, 10],
        [5, 5],
        [0, 10],
      ]),
    ).toBe(11);
    expect(
      distinctInSpans([
        [20, 30],
        [0, 4],
        [5, 9],
        [8, 25],
      ]),
    ).toBe(31);
    expect(
      distinctInSpans([
        [0, 0],
        [2, 2],
        [1, 1],
      ]),
    ).toBe(3);
    // an empty (reversed) span covers nothing: it added a negative count when it ended past the spans before it
    expect(
      distinctInSpans([
        [10, 5],
        [0, 2],
      ]),
    ).toBe(3);
    const huge = validateMhclo('suit.mhclo', mhclo().replace('10 - 19 25 30 - 31\n', '0 - 99999999 5 - 7\n'), 100_000_000);
    expect(huge.findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(huge.summary.deleteVerts).toBe(100_000_000);
    // nor can any other structure with a value per vertex: a range of 2^40 vertices (a bitmap of it would be 128 GiB)
    const vast = validateMhclo('suit.mhclo', mhclo().replace('10 - 19 25 30 - 31\n', `0 - ${2 ** 40 - 1}\n`), 2 ** 40);
    expect(vast.summary.deleteVerts).toBe(2 ** 40);
    const lines = Array.from({ length: 50_000 }, () => '0 - 18999').join('\n');
    expect(validateMhclo('suit.mhclo', mhclo().replace('10 - 19 25 30 - 31\n', `${lines}\n`), 19158).summary.deleteVerts).toBe(19000);
  });

  it('counts fitted vertices with a negative barycentric weight (shoes: extrapolated fitting)', () => {
    const r = validateMhclo('shoe.mhclo', mhclo().replace(' 1 2 3 0.2 0.3 0.5', ' 1 2 3 0.74 -0.65 0.91'), 100);
    expect(r.summary.nonConvex).toBe(1);
    expect(r.findings.some((f) => /negative barycentric weight/.test(f.message))).toBe(true);
  });

  it('keeps reading vertices after a key inside the vertex table (shoes02: material after verts 0)', () => {
    const t = mhclo().replace('material suit.mhmat\n', '').replace('verts 0\n 1 2 3', 'verts 0\nmaterial suit.mhmat\n 1 2 3');
    const r = validateMhclo('shoes.mhclo', t, 100);
    expect(r.summary.vertices).toBe(2);
    expect(r.summary.material).toBe('suit.mhmat');
    expect(r.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });

  it('refuses an obj_file outside the directory, out-of-range references and a missing licence', () => {
    expect(
      validateMhclo('x', mhclo('', '../../secret.obj'), 100)
        .findings.map((f) => f.message)
        .join(),
    ).toMatch(/not a plain file name/);
    expect(validateMhclo('x', mhclo(), 5).findings.filter((f) => f.severity === 'error').length).toBeGreaterThan(0);
    expect(
      validateMhclo('x', mhclo().replace(HEADER, ''), 100)
        .findings.map((f) => f.message)
        .join(),
    ).toMatch(/no licence/);
    expect(
      validateMhclo('x', mhclo().replace('z_scale 5 6 1.0\n', ''), 100)
        .findings.map((f) => f.message)
        .join(),
    ).toMatch(/x\/y\/z_scale incomplete/);
  });

  it('handles CR and CRLF line endings and rejects delete ranges outside the base mesh', () => {
    const crlf = mhclo().replace(/\n/g, '\r\n');
    expect(validateMhclo('suit.mhclo', crlf, 100).findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(
      validateMhclo('suit.mhclo', mhclo().replace('10 - 19 25 30 - 31', '0 - 1000000000'), 100)
        .findings.map((f) => f.message)
        .join(),
    ).toMatch(/delete_verts range/);
  });

  it('mhmat: shader lines are listed as ignored, texture paths must stay in the directory', () => {
    const t = `${HEADER}name suit\ndiffuseTexture suit_diffuse.png\nnormalmapTexture suit_normal.png\ntransparent False\nshader data/shaders/glsl/litsphere\nshaderParam litsphereTexture data/litspheres/lit.png\n`;
    const r = validateMhmat('suit.mhmat', t);
    expect(r.summary).toMatchObject({ diffuseTexture: 'suit_diffuse.png', normalmapTexture: 'suit_normal.png', transparent: false });
    expect(r.summary.ignored).toHaveLength(2);
    expect(r.findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(validateMhmat('x', `${HEADER}diffuseTexture ../../../x.png\n`).findings.some((f) => f.severity === 'error')).toBe(true);
  });

  it('obj: counts geometry, ignores mtllib, refuses out-of-range faces; cross-checks the fitted vertex count', () => {
    const obj = 'mtllib evil.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n';
    const r = validateObj('suit.obj', obj);
    expect(r.summary).toEqual({ vertices: 3, uvs: 1, faces: 1 });
    expect(r.findings.some((f) => /mtllib evil.mtl ignored/.test(f.message))).toBe(true);
    expect(validateObj('x', obj + 'f 1 2 9\n').findings.some((f) => f.severity === 'error')).toBe(true);
    expect(crossCheck({ vertices: 2, nonConvex: 0, deleteVerts: 0 }, r.summary, 'suit.mhclo')[0]!.message).toMatch(/fits 2 vertices, the obj has 3/);
  });
});
