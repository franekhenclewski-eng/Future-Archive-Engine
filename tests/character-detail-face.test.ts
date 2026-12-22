import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HEAD_EXPORT_SCHEMA, HeadExportError, connectedComponents, headExportKey, parseHeadExport, readHeadExport, triangulate, type HeadExport } from '../src/engines/character-detail/head-export.js';
import { EYE_LIMITS, capEdge, eyeReport, eyeShells, fitSphere, gazeAngles, liningDeeperMm } from '../src/engines/character-detail/eyes.js';
import { FACE_LIMITS, browFollow, faceReport } from '../src/engines/character-detail/face.js';
import { judgeExpressions, parseExpressions, ExpressionsError, exportToSignedAxis, signedToExportAxis } from '../src/engines/character-detail/expression.js';

const FACE = 'tests/fixtures/character-detail/head-e2e-01.json';

/** The smallest valid head export: one skin quad, one state, one bone. */
function tiny(): Record<string, unknown> {
  return {
    schema: HEAD_EXPORT_SCHEMA,
    exporter: '1.2.0',
    blender: '5.0.1',
    source: 'synthetic',
    objects: {},
    axes: { jaw: 'Z-1', eyeYaw: 'X1', eyePitch: 'Z-1' },
    bones: { present: ['head'], parents: [null] },
    static: { skin: { indices: [0, 1, 2, 3], faces: [[0, 1, 2, 3]], labels: ['head', 'head', 'head', 'head'], jaw: [0, 0, 0, 0] } },
    states: [{ name: 'neutral', jaw: 0, eyeYaw: 0, eyePitch: 0, geometry: { skin: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1] }, bones: {}, visibility: {} }],
    views: [{ name: 'front', azimuth: 0, elevation: 0, distance: 0.7 }],
  };
}

const problemsOf = (doc: unknown): string[] => {
  try {
    parseHeadExport(doc);
    return [];
  } catch (e) {
    expect(e).toBeInstanceOf(HeadExportError);
    return (e as HeadExportError).problems;
  }
};

describe('head export loader', () => {
  it('accepts a minimal export and the committed fixtures', () => {
    const ex = parseHeadExport(tiny());
    expect(ex.components).toEqual(['skin']);
    expect(ex.vertexCount.skin).toBe(4);
    const fx = readHeadExport(FACE);
    expect(fx.components).toEqual(['skin', 'eyes', 'brows']);
    expect(fx.doc.reduced?.kept).toEqual({ skin: [1493, 4316], eyes: [764, 1064], brows: [124, 124] });
  });

  it('refuses a wrong schema and an unsupported exporter major with a clear message', () => {
    expect(() => parseHeadExport({ ...tiny(), schema: 'fae.other/1' })).toThrow(/schema "fae.other\/1" \(expected fae.character-detail.head-export\/1\)/);
    expect(() => parseHeadExport({ ...tiny(), exporter: '2.0.0' })).toThrow(/exporter "2.0.0" \(this reader accepts 1.x.y\)/);
    expect(() => parseHeadExport(null)).toThrow(/not a head export/);
  });

  it('lists every inconsistency instead of repairing', () => {
    const d = tiny() as { static: { skin: { labels: string[]; faces: number[][] } }; states: Array<{ geometry: Record<string, unknown[]> }> };
    d.static.skin.labels.pop();
    d.static.skin.faces.push([0, 1, 7]);
    d.states[0].geometry.skin.pop();
    d.states[0].geometry.teeth = [0, 0, 0];
    const p = problemsOf(d);
    expect(p).toContain('static.skin.labels: 3 entries for 4 vertices');
    expect(p.some((x) => /static\.skin\.faces\[1\]: vertex 7 out of range/.test(x))).toBe(true);
    expect(p.some((x) => /states\.neutral\.geometry\.skin: 11 coordinates for 4 vertices/.test(x))).toBe(true);
    expect(p.some((x) => /geometry\.teeth: not a component of static/.test(x))).toBe(true);
  });

  it('refuses duplicate states, unknown bones and unknown views', () => {
    const d = tiny() as { states: Array<Record<string, unknown>>; bones: { parents: unknown[] } };
    d.states.push({ ...d.states[0] });
    d.states[1].bones = { jaw: { head: [0, 0, 0], tail: [0, 0, 1], matrix: Array(16).fill(0) } };
    d.states[1].visibility = { top: { camera: [0, 0, 1], target: [0, 0, 0], components: {} } };
    d.bones.parents = ['root'];
    const p = problemsOf(d);
    expect(p).toContain('states[1]: duplicate state name neutral');
    expect(p).toContain('states.neutral.bones.jaw: not a bone');
    expect(p).toContain('states.neutral.visibility.top: not in views');
    expect(p).toContain('bones.parents[0]: root is not a bone');
  });

  it('content key is stable and changes with the content', () => {
    const a = parseHeadExport(tiny());
    const b = parseHeadExport(tiny());
    expect(headExportKey(a)).toBe(headExportKey(b));
    const c = tiny() as { states: Array<{ geometry: { skin: number[] } }> };
    c.states[0].geometry.skin[0] = 0.001;
    expect(headExportKey(parseHeadExport(c))).not.toBe(headExportKey(a));
  });

  it('fan triangulation matches body_gen tris_of and components split meshes', () => {
    expect(Array.from(triangulate([[0, 1, 2, 3, 4]]))).toEqual([0, 1, 2, 0, 2, 3, 0, 3, 4]);
    expect(
      connectedComponents(6, [
        [0, 1, 2],
        [3, 4, 5],
      ]).map((c) => c.length),
    ).toEqual([3, 3]);
  });
});

describe('eye geometry (synthetic)', () => {
  it('fits a sphere exactly and finds the gap of a cap edge', () => {
    const P: number[] = [];
    for (let i = 0; i < 200; i++) {
      const t = Math.acos(1 - (2 * (i + 0.5)) / 200),
        f = i * 2.399963;
      P.push(0.01 + 0.012 * Math.sin(t) * Math.cos(f), -0.02 + 0.012 * Math.sin(t) * Math.sin(f), 1.6 + 0.012 * Math.cos(t));
    }
    const s = fitSphere(
      P,
      Array.from({ length: 200 }, (_, i) => i),
    );
    expect(s.radius).toBeCloseTo(0.012, 9);
    expect(s.center[2]).toBeCloseTo(1.6, 9);
    expect(s.rms).toBeLessThan(1e-9);
    // rings at 1, 2, 3 mm, then 6 and 7 mm: the cap ends at 3 mm
    expect(capEdge([0.001, 0.002, 0.003, 0.006, 0.007])).toEqual({ edge: 0.003, next: 0.006 });
  });

  it('gaze angles follow the export frame (faces −Y, left +X, up +Z)', () => {
    expect(gazeAngles([0, -1, 0])).toEqual({ yaw: 0, pitch: 0 });
    expect(gazeAngles([Math.sin(0.349), -Math.cos(0.349), 0]).yaw).toBeCloseTo(20, 1);
    expect(gazeAngles([0, -Math.cos(0.262), Math.sin(0.262)]).pitch).toBeCloseTo(15, 1);
  });
});

describe('eyes on the e2e-01 fixture (face preset: 75° front cap of each eye)', () => {
  const ex: HeadExport = readHeadExport(FACE);
  const r = eyeReport(ex);
  const check = (id: string) => r.checks.find((c) => c.id === id)!;

  it('ranks the shells by distance from the eye bone: eyeball inside, cornea cover outside', () => {
    const sh = eyeShells(ex);
    expect(sh.L.inner.length).toBe(201);
    expect(sh.L.outer.length).toBe(181);
    expect(sh.R.inner.length).toBe(sh.L.inner.length);
  });

  it('measures the anatomy (numbers of the fixture; full export: radius 15.37, bulge 1.21, limbus 5.68, iris 5.97 mm)', () => {
    const a = r.anatomy.L;
    expect(a.eyeball.radius * 1000).toBeCloseTo(15.09, 1);
    expect(a.eyeball.rms * 1000).toBeLessThan(EYE_LIMITS.sphereRms);
    expect(a.corneaBulgeMm).toBeCloseTo(1.06, 1);
    expect(a.limbusRadiusMm).toBeCloseTo(5.68, 1);
    expect(a.irisRadiusMm).toBeCloseTo(5.97, 1);
    expect(a.pivotOffsetMm).toBeLessThan(EYE_LIMITS.pivot);
    expect(a.pupil).toBe('NOT MEASURED (texture)');
    // a real finding, reported not hidden: the MakeHuman eyeball is larger than the adult range
    expect(check('eyes.eyeball-radius').status).toBe('FAIL');
  });

  it('measures the palpebral aperture as one opening (22.8 × 7.5 mm, as the full export)', () => {
    const ap = r.aperture.L;
    expect(ap.blobs).toBe(1);
    expect(ap.widthMm).toBeCloseTo(22.8, 0);
    expect(ap.heightMm).toBeCloseTo(7.5, 0);
    expect(ap.irisVisibleFraction).toBeGreaterThan(0.6);
    expect(check('eyes.aperture').status).toBe('PASS');
    expect(check('eyes.lid-visible').status).toBe('PASS');
    expect(r.aperture.R.widthMm).toBeCloseTo(ap.widthMm, 1);
  });

  it('separates the hidden lid lining (inside the eye) from what a camera sees', () => {
    expect(r.contact.L.minClearanceMm).toBeCloseTo(-3.4, 1);
    expect(check('eyes.lid-clearance').status).toBe('FAIL');
    expect(r.aperture.L.skinThroughCorneaDepthMm).toBeLessThanOrEqual(EYE_LIMITS.throughCorneaDepthPass);
  });

  it('lookUp rotates the eyes 15° about the right axis but the lids do not follow (FAIL: the lining goes 1.14 mm deeper)', () => {
    const s = r.states.find((x) => x.state === 'lookUp')!;
    expect(s.applied.L.pitch).toBeCloseTo(15, 1);
    expect(Math.abs(s.applied.L.yaw)).toBeLessThan(0.2);
    expect(s.centreShiftMm.L).toBeLessThan(EYE_LIMITS.socketShift);
    expect(s.contact.L.minClearanceMm - r.contact.L.minClearanceMm).toBeCloseTo(-1.14, 1);
    expect(s.aperture.L.irisVisibleFraction).toBeLessThan(0.3);
    expect(check('eyes.lookUp').status).toBe('FAIL');
  });

  it('a look state is judged on how much deeper the lining goes into the eye, not on a clearance that stays outside it', () => {
    // both inside (every head without the profile, this fixture included): the plain change, as before
    const s = r.states.find((x) => x.state === 'lookUp')!;
    expect(liningDeeperMm(r.contact.L.minClearanceMm, s.contact.L.minClearanceMm)).toBeCloseTo(s.contact.L.minClearanceMm - r.contact.L.minClearanceMm, 9);
    expect(check('eyes.lookUp').detail).toContain('change vs neutral -1.14 mm (FAIL)');
    expect(liningDeeperMm(-3.39, -3.45)).toBeCloseTo(-0.06, 9);
    // outside the eye at rest and turned (face-eye-oral@1.1.0, e2e-03 lookLeft: 0.47 → 0.17 mm): not in the lining
    expect(liningDeeperMm(0.47, 0.17)).toBe(0);
    // outside at rest, inside turned: the depth reached counts in full
    expect(liningDeeperMm(0.1, -0.57)).toBeCloseTo(-0.57, 9);
    // inside at rest, outside turned: out of the lining
    expect(liningDeeperMm(-0.5, 0.2)).toBeCloseTo(0.5, 9);
  });

  it('checks the four diagonal gazes the exporter writes, and says which an export lacks', () => {
    // the fixture (and every export before head_export 1.4.0) has none
    expect(check('eyes.diagonal-gaze')).toMatchObject({ status: 'NOT TESTED' });
    expect(check('eyes.diagonal-gaze').detail).toContain('up left, up right, down left, down right');
    // the exporter's default states with a yaw and a pitch, read from its source
    const states = [...fs.readFileSync('src/engines/character-detail/blender/head_export.py', 'utf8').matchAll(/\{'name': '(\w+)', 'jaw': 0, 'eyeYaw': (-?\d+), 'eyePitch': (-?\d+)\}/g)].map((m) => ({
      name: m[1],
      yaw: Number(m[2]),
      pitch: Number(m[3]),
    }));
    const diagonal = states.filter((s) => s.yaw && s.pitch);
    expect(diagonal.map((s) => s.name)).toEqual(['lookUpLeft', 'lookUpRight', 'lookDownLeft', 'lookDownRight']);
    // the fixture with each eye turned about its own centre as those states ask: every one is measured and judged
    const doc = JSON.parse(fs.readFileSync(FACE, 'utf8')) as HeadExport['doc'];
    const neutral = doc.states.find((s) => s.name === 'neutral')!;
    const side = doc.static.eyes!.side!;
    for (const { name, yaw, pitch } of diagonal) {
      const a = (pitch * Math.PI) / 180,
        b = (yaw * Math.PI) / 180;
      // pitch about the lateral axis (up: −Y towards +Z), then yaw about the vertical (left: −Y towards +X), round c
      const turn = (P: number[], o: number, c: ArrayLike<number>): [number, number, number] => {
        const x = P[o] - c[0],
          y = (P[o + 1] - c[1]) * Math.cos(a) + (P[o + 2] - c[2]) * Math.sin(a),
          z = -(P[o + 1] - c[1]) * Math.sin(a) + (P[o + 2] - c[2]) * Math.cos(a);
        return [c[0] + x * Math.cos(b) - y * Math.sin(b), c[1] + x * Math.sin(b) + y * Math.cos(b), c[2] + z];
      };
      const from = neutral.geometry.eyes as number[];
      const eyes = side.flatMap((s, i) => turn(from, 3 * i, r.anatomy[s].centre));
      const bones = { ...neutral.bones };
      for (const e of ['eye.L', 'eye.R']) bones[e] = { ...bones[e], tail: turn(bones[e].tail, 0, bones[e].head) };
      doc.states.push({ ...neutral, name, eyeYaw: yaw, eyePitch: pitch, bones, geometry: { ...neutral.geometry, eyes } });
    }
    const all = eyeReport(parseHeadExport(doc));
    expect(all.checks.some((c) => c.id === 'eyes.diagonal-gaze')).toBe(false);
    for (const { name, yaw, pitch } of diagonal) {
      const s = all.states.find((x) => x.state === name)!;
      for (const e of ['L', 'R'] as const) {
        expect(s.applied[e].yaw).toBeCloseTo(yaw, 0);
        expect(s.applied[e].pitch).toBeCloseTo(pitch, 0);
      }
      // lids that do not follow the eye: the lining goes in as it does for the pitch alone (lookUp above)
      expect(all.checks.find((c) => c.id === `eyes.${name}`)!.status).toBe('FAIL');
    }
    // a missing direction is named
    doc.states = doc.states.filter((s) => s.name !== 'lookDownLeft');
    expect(eyeReport(parseHeadExport(doc)).checks.find((c) => c.id === 'eyes.diagonal-gaze')!.detail).toContain('pitch state down left (');
  });

  it('the exporter turns a combined gaze by its pitch first and then by its yaw: the eye looks where the angles say', () => {
    // the exporter's own Euler order (its first letter turns first), read from its source
    const py = fs.readFileSync('src/engines/character-detail/blender/head_export.py', 'utf8');
    const pitchFirst = py.includes("pb.rotation_mode = pitch_axis[0] + 'Y' + yaw_axis[0]");
    const doc = ex.doc;
    const { eyeYaw, eyePitch } = doc.axes;
    expect([eyeYaw, eyePitch]).toEqual(['X1', 'Z-1']);
    const rad = Math.PI / 180;
    const look = (e: string, yaw: number, pitch: number, first: boolean): { yaw: number; pitch: number } => {
      const M = doc.states.find((s) => s.name === 'neutral')!.bones[e].matrix;
      // the bone's long axis (its Y) turned about its local X by the yaw and about its local Z by −pitch
      const [cy, sy, cp, sp] = [Math.cos(yaw * rad), Math.sin(yaw * rad), Math.cos(-pitch * rad), Math.sin(-pitch * rad)];
      const v = first ? [-sp, cp * cy, cp * sy] : [-sp * cy, cp * cy, sy];
      return gazeAngles([0, 1, 2].map((row) => M[4 * row] * v[0] + M[4 * row + 1] * v[1] + M[4 * row + 2] * v[2]) as [number, number, number]);
    };
    const error = (first: boolean): number =>
      Math.max(
        ...['eye.L', 'eye.R'].flatMap((e) => {
          const g0 = look(e, 0, 0, first);
          return [20, -20].flatMap((yaw) =>
            [15, -15].map((pitch) => {
              const g = look(e, yaw, pitch, first);
              return Math.hypot(g.yaw - g0.yaw - yaw, g.pitch - g0.pitch - pitch);
            }),
          );
        }),
      );
    // yaw first: the eye bone's long axis misses a requested diagonal by more than the check allows
    expect(error(false)).toBeGreaterThan(EYE_LIMITS.rotationError);
    expect(error(pitchFirst)).toBeLessThan(EYE_LIMITS.rotationError / 2);
  });

  it('is mirror-symmetric', () => {
    expect(r.symmetry.centreMm).toBe(0);
    expect(check('eyes.symmetry').status).toBe('PASS');
  });
});

describe('face on the e2e-01 fixture', () => {
  const ex = readHeadExport(FACE);
  const f = faceReport(ex);
  const check = (id: string) => f.checks.find((c) => c.id === id)!;

  it('finds the landmarks in anatomical order and mirror-symmetric', () => {
    expect(check('face.ordering').status).toBe('PASS');
    expect(check('face.symmetry').status).toBe('PASS');
    expect(f.landmarks.noseTip![0]).toBe(0);
    expect(f.landmarks.noseTip![2] * 1000).toBeCloseTo(1599.11, 1);
    expect(f.landmarks.stomion![2] * 1000).toBeCloseTo(1567.5, 1);
  });

  it('measures the distances (the same as the full export within 0.1 mm)', () => {
    const d = f.distances;
    expect(d.interpupillary).toBeCloseTo(59.7, 0);
    expect(d.intercanthal).toBeCloseTo(40.46, 0);
    expect(d.eyeWidth).toBeCloseTo(22.8, 0);
    expect(d.mouthWidth).toBeCloseTo(52.45, 0);
    expect(d.noseLength).toBeCloseTo(43.21, 1);
    expect(d.lowerFace).toBeCloseTo(66.18, 1);
    expect(d.browAboveEye).toBeCloseTo(13.66, 0);
    expect(d.lipToChin).toBeCloseTo(28.5, 1);
    for (const k of ['interpupillary', 'mouthWidth', 'noseLength', 'lowerFace', 'lipToChin'] as const) expect(check(`face.distance.${k}`).status).toBe('PASS');
  });

  it('uses the eye aperture limit for the eye width, and says what the subset cannot measure', () => {
    expect(FACE_LIMITS.distances.eyeWidth.range).toEqual([...EYE_LIMITS.apertureWidth]);
    expect(d(f, 'earTopVsEye')).toBeNull();
    expect(check('face.distance.earTopVsEye').status).toBe('NOT TESTED');
    expect(f.regionCounts['eyelids.L']).toBe(111);
    expect(f.regionCounts['eyelids.R']).toBe(111);
    expect(f.regionCounts.lips).toBeGreaterThan(250);
    // ears, forehead and neck are not in the subset: the region check says so
    expect(check('face.regions').status).toBe('PARTIAL');
  });
});

describe('brows against the skin under them (face.brow-follow)', () => {
  const raw = () => JSON.parse(fs.readFileSync(FACE, 'utf8')) as { states: Array<{ name: string; geometry: Record<string, number[]> }> };
  const lookUp = (doc: ReturnType<typeof raw>) => doc.states.find((s) => s.name === 'lookUp')!.geometry;

  it('a character without a lid follow: nothing moves the brows or the skin under them in any state (PASS, 0 mm)', () => {
    const ex = readHeadExport(FACE);
    const b = browFollow(ex)!;
    expect(b.bound).toBe(110);
    expect(b.states.map((s) => s.state)).toEqual(['jaw30', 'lookUp']);
    expect(b.maxSlideMm).toBe(0);
    const c = faceReport(ex).checks.find((x) => x.id === 'face.brow-follow')!;
    expect(c.status).toBe('PASS');
    expect(c.value).toBe(0);
  });

  it('skin that slides under brows kept on the head reads as a slide (the 1.0.0 lid follow: 1.17 mm on e2e-01 lookUp)', () => {
    const doc = raw();
    // the whole skin 1.2 mm up in lookUp, the brows where they were: the skin slid under them
    const g = lookUp(doc);
    for (let i = 2; i < g.skin!.length; i += 3) g.skin![i] += 0.0012;
    const b = browFollow(parseHeadExport(doc))!;
    expect(b.states.find((s) => s.state === 'lookUp')!.slideMm).toBeCloseTo(1.2, 2);
    expect(b.states.find((s) => s.state === 'jaw30')!.slideMm).toBe(0);
    expect(faceReport(parseHeadExport(doc)).checks.find((x) => x.id === 'face.brow-follow')!.status).toBe('PARTIAL');
  });

  it('brows and skin moving together read 0; a brow lifted off the skin reads as a gap change', () => {
    const doc = raw();
    const g = lookUp(doc);
    for (const k of ['skin', 'brows']) for (let i = 2; i < g[k]!.length; i += 3) g[k]![i] += 0.002;
    expect(browFollow(parseHeadExport(doc))!.maxSlideMm).toBe(0);
    // 2 mm along +Y (the skin under the brows faces about −Y): the brows sink into the forehead by about that much
    for (let i = 1; i < g.brows!.length; i += 3) g.brows![i] += 0.002;
    const b = browFollow(parseHeadExport(doc))!.states.find((s) => s.state === 'lookUp')!;
    expect(b.slideMm).toBeCloseTo(2, 2);
    expect(b.gapChangeMm.min).toBeLessThan(-1);
    expect(faceReport(parseHeadExport(doc)).checks.find((x) => x.id === 'face.brow-follow')!.status).toBe('FAIL');
  });
});

function d(f: ReturnType<typeof faceReport>, k: string): number | null {
  return (f.distances as Record<string, number | null>)[k];
}

// The expressions blocks of two appearance.json files (output/_characters, 2026-12-12), verbatim.
const E2E03 = {
  jawAxis: '-Z',
  jawOpen15: { chinMoveMm: [0.0, 20.1, -9.0], eyes: 1264, teeth: 16, tongue: 0 },
  jawOpen22: { chinMoveMm: [0.0, 30.2, -11.4], eyes: 1264, teeth: 150, tongue: 0 },
  jawOpen8: { chinMoveMm: [0.0, 10.4, -5.5], eyes: 1264, teeth: 0, tongue: 0 },
  lookDown: { axis: '+Z', eyes: 1158, teeth: 14, tongue: 0 },
  lookLeft: { axis: '+X', eyes: 1164, teeth: 14, tongue: 0 },
  lookRight: { axis: '-X', eyes: 1164, teeth: 14, tongue: 0 },
  lookUp: { axis: '-Z', eyes: 1160, teeth: 14, tongue: 0 },
  neutral: { eyes: 1264, teeth: 14, tongue: 0 },
};
const E2E02 = {
  jawAxis: '-Z',
  jawOpen15: { chinMoveMm: [-0.0, 26.7, -12.6], eyes: 976, teeth: 41, tongue: 0 },
  jawOpen22: { chinMoveMm: [-0.0, 40.0, -16.0], eyes: 976, teeth: 191, tongue: 9 },
  jawOpen8: { chinMoveMm: [-0.0, 13.8, -7.6], eyes: 976, teeth: 5, tongue: 0 },
  lookDown: { axis: '-Z', eyes: 918, teeth: 0, tongue: 0 },
  lookLeft: { axis: '+X', eyes: 985, teeth: 0, tongue: 0 },
  lookRight: { axis: '-X', eyes: 987, teeth: 0, tongue: 0 },
  lookUp: { axis: '-Z', eyes: 918, teeth: 0, tongue: 0 },
  neutral: { eyes: 976, teeth: 0, tongue: 0 },
};

describe('appearance expressions', () => {
  it('validates the block and refuses unknown states and malformed fields', () => {
    expect(parseExpressions(E2E03).neutral.teeth).toBe(14);
    expect(() => parseExpressions({ ...E2E03, smile: { eyes: 1 } })).toThrow(/unknown state "smile"/);
    expect(() => parseExpressions({ ...E2E03, lookUp: { axis: 'Z+', eyes: 1 } })).toThrow(ExpressionsError);
    expect(() => parseExpressions({ ...E2E03, neutral: { eyes: -1 } })).toThrow(/neutral\.eyes/);
  });

  it('converts axes between the appearance and export notations', () => {
    expect(signedToExportAxis('-Z')).toBe('Z-1');
    expect(exportToSignedAxis('X1')).toBe('+X');
  });

  it('judges e2e-03: 14 neutral teeth pairs (PARTIAL), 136 new at jawOpen22 (FAIL), chin and axes consistent', () => {
    const c = Object.fromEntries(judgeExpressions(parseExpressions(E2E03), { exportAxes: { jaw: 'Z-1', eyeYaw: 'X1', eyePitch: 'Z-1' } }).map((x) => [x.id, x]));
    expect(c['expr.neutral.mouth'].status).toBe('PARTIAL');
    expect(c['expr.jaw.teeth']).toMatchObject({ status: 'FAIL', value: 136 });
    expect(c['expr.jaw.tongue'].status).toBe('PASS');
    expect(c['expr.jaw.eyes-unchanged'].status).toBe('PASS');
    expect(c['expr.jaw.chin'].status).toBe('PASS');
    expect(c['expr.look.eyes']).toMatchObject({ status: 'PASS', value: 0 });
    expect(c['expr.look.mouth-unchanged'].status).toBe('PASS');
    expect(c['expr.axes.yaw'].status).toBe('PASS');
    expect(c['expr.axes.pitch'].status).toBe('PASS');
    expect(c['expr.axes.export'].status).toBe('PASS');
  });

  it('catches the e2e-02 lookDown that repeated the lookUp rotation (same axis, identical counts)', () => {
    const c = Object.fromEntries(judgeExpressions(parseExpressions(E2E02)).map((x) => [x.id, x]));
    expect(c['expr.axes.pitch'].status).toBe('FAIL');
    expect(c['expr.axes.pitch'].detail).toMatch(/both use -Z and their counts are identical: lookDown repeated the lookUp rotation/);
    expect(c['expr.axes.export'].status).toBe('NOT TESTED');
  });

  it('flags a chin that does not grow with the opening and an axis that disagrees with the export', () => {
    const bad = parseExpressions({ ...E2E03, jawOpen22: { ...E2E03.jawOpen22, chinMoveMm: [0, 5, -2] } });
    const c = Object.fromEntries(judgeExpressions(bad, { exportAxes: { jaw: 'Z1', eyeYaw: 'X1', eyePitch: 'Z-1' } }).map((x) => [x.id, x]));
    expect(c['expr.jaw.chin'].status).toBe('FAIL');
    expect(c['expr.axes.export'].status).toBe('FAIL');
  });
});
