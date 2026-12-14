import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { V3 } from '../src/engines/character-detail/contracts.js';
import { crossIntersections, intersectionLength, parseHeadExport, readHeadExport, type HeadExport } from '../src/engines/character-detail/head-export.js';
import { ORAL_LIMITS, biteClearance, jawRotation, oralCache, oralReport, oralState, rotateAbout, teethParts } from '../src/engines/character-detail/oral.js';
import { reduceHeadExport, selectHeadSubset, triangleOwners } from '../src/engines/character-detail/fixture.js';

// The mouth fixture: e2e-03 reduced to the mouth (README-face.md). Contacts, rigidity and lip/chin values equal the
// full export; occlusion, tongue and bite are measured on the 3 front crowns of each arch only.
const MOUTH = 'tests/fixtures/character-detail/head-e2e-03.json';

const mouthDoc = (): Record<string, unknown> & { states: Array<Record<string, any>> } => JSON.parse(readFileSync(MOUTH, 'utf8'));
const statusOf = (checks: Array<{ id: string; status: string }>, id: string): string | undefined => checks.find((c) => c.id === id)?.status;

let cached: HeadExport | null = null;
const mouth = (): HeadExport => (cached ??= readHeadExport(MOUTH));

describe('triangle contacts', () => {
  const A: V3[] = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ];
  const mesh = (tris: V3[][]) => ({ P: tris.flat(2), tris: tris.flatMap((_, t) => [3 * t, 3 * t + 1, 3 * t + 2]) });

  it('measures the shared segment of two crossing triangles', () => {
    const B: V3[] = [
      [0.2, 0.2, -0.5],
      [0.2, 0.2, 0.5],
      [0.4, 0.2, 0.5],
    ];
    expect(intersectionLength(A, B)).toBeCloseTo(0.1, 12);
    expect(crossIntersections(mesh([A]), mesh([B]))).toEqual([[0, 0]]);
  });

  it('drops a single-point touch (Blender BVHTree.overlap does not count it) and returns NaN for parallel planes', () => {
    const touch: V3[] = [
      [0.2, 0.2, 0],
      [0.2, 0.2, 1],
      [0.4, 0.2, 1],
    ];
    expect(intersectionLength(A, touch)).toBe(0);
    expect(crossIntersections(mesh([A]), mesh([touch]))).toEqual([]);
    // without the length filter the Möller test reports the touch
    expect(crossIntersections(mesh([A]), mesh([touch]), -1)).toEqual([[0, 0]]);
    const above = A.map(([x, y, z]) => [x, y, z + 1] as V3);
    expect(intersectionLength(A, above)).toBeNaN();
    expect(crossIntersections(mesh([A]), mesh([above]))).toEqual([]);
  });

  it('rotates about an axis (Rodrigues) and recovers the jaw rotation of the fixture', () => {
    const q = rotateAbout([2, 0, 0], [1, 0, 0], [0, 0, 1], 90);
    expect(q[0]).toBeCloseTo(1, 12);
    expect(q[1]).toBeCloseTo(1, 12);
    expect(q[2]).toBeCloseTo(0, 12);
    for (const [state, deg] of [
      ['jaw8', 8],
      ['jaw15', 15],
      ['jaw30', 30],
    ] as const)
      expect(jawRotation(mouth(), 'neutral', state).deg).toBeCloseTo(deg, 2);
  });
});

describe('oral anatomy on the mouth fixture (e2e-03)', () => {
  const report = () => oralReport(mouth());
  let r: ReturnType<typeof oralReport> | null = null;
  const rep = () => (r ??= report());

  it('splits the teeth into arches, crowns (front first) and gums', () => {
    const p = teethParts(mouth());
    expect(p.upperCrowns.map((c) => c.length)).toEqual([63, 63, 63]);
    // the 3 front lower crowns are whole; the rest are contact polygons kept by the reduction
    expect(p.lowerCrowns.slice(0, 3).map((c) => c.length)).toEqual([63, 63, 63]);
    expect(p.gums.length).toBe(213);
    expect(p.upper.length + p.lower.length).toBe(669);
  });

  it('counts teeth × skin pairs as Blender BVHTree.overlap does on the full export (14 / 0 / 16 / 292)', () => {
    const s = Object.fromEntries(rep().states.map((o) => [o.state, o]));
    expect(['neutral', 'jaw8', 'jaw15', 'jaw30'].map((n) => s[n].teethSkin.pairs)).toEqual([14, 0, 16, 292]);
    expect(s.neutral.teethSkin.teethTriangles).toBe(10);
    expect(s.neutral.teethSkin.skinLabels).toEqual({ head: 14 });
    expect(s.neutral.teethSkin.gumPairs).toBe(14);
    // the hits lie deep in the mouth pocket, not at the lips
    expect(s.neutral.teethSkin.behindIncisorsMm![0]).toBeGreaterThan(50);
    expect(['neutral', 'jaw8', 'jaw15', 'jaw30'].map((n) => statusOf(rep().checks, `oral.${n}.teeth-skin`))).toEqual(['PARTIAL', 'PASS', 'PARTIAL', 'FAIL']);
  });

  it('keeps the lower teeth rigid to the jaw and the upper teeth still', () => {
    for (const o of rep().states) {
      expect(o.lowerRigid.pairChangeMm).toBeLessThanOrEqual(ORAL_LIMITS.rigidPairMm);
      expect(o.lowerRigid.boneErrorMm).toBeLessThanOrEqual(ORAL_LIMITS.rigidBoneMm);
      expect(o.upperStaticMm).toBe(0);
      expect(statusOf(rep().checks, `oral.${o.state}.teeth-rigid`)).toBe('PASS');
    }
  });

  it('keeps the teeth off the lips with clearance', () => {
    for (const o of rep().states) {
      expect(o.teethLips.pairs).toBe(0);
      expect(statusOf(rep().checks, `oral.${o.state}.teeth-lips`)).toBe('PASS');
    }
    expect(rep().states[0].teethLips.upperClearanceMm).toBeCloseTo(2.91, 2);
  });

  it('judges the closed bite and finds where it clears', () => {
    const [neutral, ...open] = rep().states;
    expect(neutral.occlusion.crownPairs).toBe(54);
    expect(statusOf(rep().checks, 'oral.neutral.occlusion')).toBe('PARTIAL');
    for (const o of open) {
      expect(o.occlusion.crownPairs).toBe(0);
      expect(statusOf(rep().checks, `oral.${o.state}.occlusion`)).toBe('PASS');
    }
    expect(rep().bite).toEqual({ clearDeg: 0.75, step: 0.25, openState: 'jaw8', closedPairs: 54, modelErrorMm: 0 });
    expect(biteClearance(mouth(), 'neutral', 'jaw8', 0.5).clearDeg).toBe(1);
  });

  it('reports the tongue intersecting the teeth and, at 30°, the skin', () => {
    const s = Object.fromEntries(rep().states.map((o) => [o.state, o]));
    expect(s.neutral.tongue.teethPairs).toBe(90);
    expect(s.jaw30.tongue.skinPairs).toBe(73);
    expect(s.jaw30.tongue.beyondLips).toBe(0);
    for (const o of rep().states) expect(statusOf(rep().checks, `oral.${o.state}.tongue`)).toBe('FAIL');
  });

  it('opens monotonically and hides the mouth when closed', () => {
    const t = Object.fromEntries(rep().transitions.map((x) => [x.metric, x]));
    expect(t.chinMm.values).toEqual([0, 11.79, 22.07, 43.75]);
    expect(t.lipOpeningMm.values).toEqual([0.96, 10.86, 19.86, 38.99]);
    expect(t.appliedJawDeg.values).toEqual([0, 8, 15, 30]);
    for (const x of rep().transitions.filter((x) => x.judged)) expect(x.status, x.metric).toBe('PASS');
    // contact metrics are reported over the transition, judged per state
    for (const x of rep().transitions.filter((x) => !x.judged)) expect(x.status, x.metric).toBe('SKIPPED');
    expect(statusOf(rep().checks, 'oral.transition.contacts')).toBe('SKIPPED');
    expect(statusOf(rep().checks, 'oral.closed-hidden')).toBe('PASS');
    expect(statusOf(rep().checks, 'oral.visibility-rises')).toBe('PASS');
  });
});

describe('oral checks catch broken exports', () => {
  it('fails the transitions and the rigid teeth when two jaw states carry each other’s geometry', () => {
    const d = mouthDoc();
    const i8 = d.states.findIndex((s) => s.name === 'jaw8'),
      i15 = d.states.findIndex((s) => s.name === 'jaw15');
    [d.states[i8].geometry, d.states[i15].geometry] = [d.states[i15].geometry, d.states[i8].geometry];
    const r = oralReport(parseHeadExport(d));
    expect(statusOf(r.checks, 'oral.transition.lipOpeningMm')).toBe('FAIL');
    expect(statusOf(r.checks, 'oral.transition.incisalOpeningMm')).toBe('FAIL');
    // the bones still say 8° and 15°: the teeth no longer follow the jaw bone
    expect(statusOf(r.checks, 'oral.jaw8.teeth-rigid')).toBe('FAIL');
    expect(statusOf(r.checks, 'oral.jaw15.teeth-rigid')).toBe('FAIL');
  });

  it('fails the rigid lower teeth when one crown vertex moves 0.1 mm', () => {
    const d = mouthDoc();
    const ex0 = mouth();
    const v = teethParts(ex0).lowerCrowns[0][0];
    const st = d.states.find((s) => s.name === 'jaw15')!;
    st.geometry.teeth[3 * v + 2] += 0.0001;
    const ex = parseHeadExport(d);
    const o = oralState(ex, 'jaw15', 'neutral', oralCache(ex));
    expect(o.lowerRigid.boneErrorMm).toBeCloseTo(0.1, 2);
    expect(statusOf(oralReport(ex).checks, 'oral.jaw15.teeth-rigid')).toBe('FAIL');
  });

  it('grades teeth seen through closed lips: 2 % PARTIAL, 5 % FAIL', () => {
    for (const [fraction, want] of [
      [0.02, 'PARTIAL'],
      [0.05, 'FAIL'],
    ] as const) {
      const d = mouthDoc();
      const st = d.states.find((s) => s.name === 'neutral')!;
      st.visibility.front.components.teeth = { ...st.visibility.front.components.teeth, visible: fraction, throughTransparent: 0 };
      const r = oralReport(parseHeadExport(d));
      expect(statusOf(r.checks, 'oral.closed-hidden')).toBe(want);
    }
  });
});

describe('optional tongue', () => {
  it('without a tongue the closed and rising visibility checks judge the teeth alone (before review: NOT TESTED and FAIL)', () => {
    const d = mouthDoc() as Record<string, any>;
    delete d.static.tongue;
    delete d.objects.tongue;
    for (const st of d.states) {
      delete st.geometry.tongue;
      for (const v of Object.values(st.visibility) as Array<Record<string, any>>) if (v?.components) delete v.components.tongue;
    }
    const r = oralReport(parseHeadExport(d));
    expect(statusOf(r.checks, 'oral.closed-hidden')).toBe('PASS');
    expect(statusOf(r.checks, 'oral.visibility-rises')).toBe('PASS');
    expect(r.checks.find((c) => c.id === 'oral.visibility-rises')!.detail).toContain('no tongue');
  });
});

describe('fixture reduction', () => {
  it('maps fan triangles to their polygons', () => {
    expect(
      Array.from(
        triangleOwners([
          [0, 1, 2, 3],
          [3, 4, 5],
          [5, 6],
        ]),
      ),
    ).toEqual([0, 0, 1]);
  });

  it('keeps every teeth × skin contact when the mouth fixture is reduced again', () => {
    const ex = mouth();
    const red = selectHeadSubset(ex, 'mouth');
    const again = parseHeadExport(reduceHeadExport(ex, red));
    expect(again.vertexCount.skin).toBeLessThanOrEqual(ex.vertexCount.skin!);
    expect(again.doc.reduced?.states).toEqual(['neutral', 'jaw8', 'jaw15', 'jaw30']);
    expect(oralState(again, 'neutral').teethSkin.pairs).toBe(14);
    expect(oralState(again, 'jaw15').teethSkin.pairs).toBe(16);
  });
});
