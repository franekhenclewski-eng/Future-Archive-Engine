/** Internal Stage 2 Part II (global stage 3): body proportion engine, foundation 1.1.0, generation requests, C1/C4 judging. */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { characterSystem as cs } from '../src/engines/character/index.js';
import { judge } from '../src/pipeline/body-generation.js';

const bench = (n: string) => cs.parseCharacterSpec(JSON.parse(fs.readFileSync(`config/characters/benchmark/${n}.json`, 'utf8')));
const BENCH = fs
  .readdirSync('config/characters/benchmark')
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace(/\.json$/, ''));
const request = (spec: cs.CharacterSpec) => cs.bodyRequest(spec, { skeletalForm: cs.resolve(spec).body.skeletalForm });

describe('foundation fae-anthro@1.1.0 (barefoot)', () => {
  const cal = JSON.parse(fs.readFileSync('src/engines/character/system/foundation-calibration.json', 'utf8')).characters;

  it('reproduces the barefoot calibration bodies at both skeletal-form ends', () => {
    for (const [id, form] of [
      ['researcher-hb04', 0],
      ['operator-ops11', 1],
    ] as const) {
      const m = cal[id].metres;
      const H = m.statureP0;
      const p = cs.proportions({ height: H, build: 0.5, muscularity: 0.5, frame: 0.5, skeletalForm: form }, '1.1.0');
      for (const [a, b] of [
        [p.heights.eye, m.eyeHeight],
        [p.heights.shoulder, m.shoulderHeight],
        [p.heights.hip, m.hipHeight],
        [p.heights.knee, m.kneeHeight],
        [p.segments.upperArm, m.upperArm],
        [p.segments.forearm, m.forearm],
        [p.segments.hand, m.handMiddle],
        [p.widths.shoulder, m.shoulderHalfWidth],
        [p.widths.hip, m.hipHalfWidth],
      ])
        expect(Math.abs(a - b), `${id}`).toBeLessThan(0.0015);
    }
  });

  it('differs from 1.0.0 only in the five joint heights, by the boot sole (~0.02 of stature)', () => {
    const [a, b] = [cs.FOUNDATIONS['1.0.0'], cs.FOUNDATIONS['1.1.0']];
    for (const k of ['eyeHeight', 'shoulderHeight', 'hipHeight', 'kneeHeight', 'ankleHeight'] as const) for (const i of [0, 1]) expect(a[k][i] - b[k][i]).toBeGreaterThan(0.015);
    expect(a.headHeight).toEqual(b.headHeight);
    expect(a.footLength).toEqual(b.footLength);
  });

  it('a spec resolves with the foundation of its generator version; 1.0.0 stays unchanged', () => {
    expect(cs.foundationFor('1.0.0')).toBe('1.0.0');
    expect(cs.foundationFor('1.1.0')).toBe('1.1.0');
    expect(cs.resolve(bench('bench-03-average-intermediate')).body.proportions.foundation).toBe('fae-anthro@1.1.0');
    const old = cs.parseCharacterSpec(JSON.parse(fs.readFileSync('config/characters/example-senior-biotechnologist.json', 'utf8')));
    expect(cs.resolve(old).body.proportions.foundation).toBe('fae-anthro@1.0.0');
    expect(() => request(old)).toThrow(/generator ≥ 1.1.0/);
  });

  it('±2.5 SD on any one axis stays plausible at both forms and frames (1.1.0 ranges)', () => {
    const keys = ['legLength', 'armLength', 'shoulderWidth', 'hipWidth', 'neckLength', 'headSize', 'handSize', 'footSize'] as const;
    for (const form of [0, 1])
      for (const frame of [0, 1])
        for (const k of keys)
          for (const sd of [-2.5, 2.5]) {
            const p = cs.proportions({ height: 1.75, build: 0.5, muscularity: 0.5, frame, skeletalForm: form, variation: { [k]: sd } }, '1.1.0');
            expect(
              cs.proportionIssues(p).filter((i) => i.severity === 'error'),
              `${k} ${sd} form ${form} frame ${frame}`,
            ).toEqual([]);
          }
  });
});

describe('body proportion engine: descriptions', () => {
  it('interprets the reference description into explicit parameters', () => {
    const r = cs.interpretDescription('tall adult male ~30, athletic, broad shoulders, narrow waist, long limbs, moderately muscular');
    expect(r.errors).toEqual([]);
    expect(r.unknown).toEqual([]);
    expect(r.body).toMatchObject({ skeletalForm: 1, age: 30, frame: 0.8, build: 0.35, variation: { shoulderWidth: 1, legLength: 1, armLength: 1 }, shape: { waist: -1.2 } });
    expect(r.body.height).toBeCloseTo(1.76 + 1.3 * 0.07, 3);
    expect(r.body.muscularity).toBeGreaterThan(0.68);
  });

  it('is deterministic, reports unknown words and refuses contradictions', () => {
    const t = 'very tall slightly asymmetric man in his 60s, lean, long legs, purple hair';
    expect(cs.interpretDescription(t)).toEqual(cs.interpretDescription(t));
    const r = cs.interpretDescription(t);
    expect(r.unknown).toEqual(['purple', 'hair']);
    expect(r.body).toMatchObject({ age: 65, asymmetry: 0.3, build: 0.2, variation: { legLength: 1.5 } });
    expect(r.body.height).toBeCloseTo(1.76 + 1.5 * 1.3 * 0.07, 3); // very × tall
    expect(cs.interpretDescription('slim heavy woman').errors[0]).toMatch(/contradicts/);
  });

  it('takes explicit numbers and lets direct parameters override the text', () => {
    expect(cs.interpretDescription('woman, 172 cm, 41 years old').body).toMatchObject({ height: 1.72, age: 41, skeletalForm: 0 });
    expect(cs.interpretDescription('short man', { height: 1.9 }).body.height).toBe(1.9);
    expect(cs.interpretDescription('short legs').body.variation).toEqual({ legLength: -1.5 }); // not "short" stature
  });
});

describe('generation requests', () => {
  it('the seven benchmark specs are valid, distinct and plausible', () => {
    expect(BENCH).toHaveLength(7);
    const hashes = new Set<string>();
    for (const n of BENCH) {
      const s = bench(n);
      expect(s.generation.generator).toBe('1.1.0');
      expect(cs.resolve(s).issues.filter((i) => i.severity === 'error')).toEqual([]);
      hashes.add(request(s).requestHash!);
    }
    expect(hashes.size).toBe(7);
  });

  it('the macro grid weights of each sex sum to its share', () => {
    const t = cs.macroTargets(0.3, 0.8, 0.2);
    for (const [sex, share] of [
      ['female', 0.7],
      ['male', 0.3],
    ] as const) {
      // the omitted average/average cell is the base: grid weights + that cell = the share
      const grid = Object.entries(t)
        .filter(([k]) => k.startsWith(`universal-${sex}-`))
        .reduce((a, [, w]) => a + w, 0);
      const avgCell = share * (1 - 0.6) * (1 - 0.6);
      expect(grid + avgCell).toBeCloseTo(share, 5);
    }
    expect(cs.macroTargets(0.5, 0.5, 0.5)['universal-female-young-averagemuscle-averageweight']).toBeUndefined();
  });

  it('age blends young and old targets as MakeHuman does: old weight (age − 25) ÷ 65, none below 25', () => {
    expect(cs.ageOldWeight(undefined)).toBe(0);
    expect(cs.ageOldWeight(20)).toBe(0);
    expect(cs.ageOldWeight(25)).toBe(0);
    expect(cs.ageOldWeight(57.5)).toBeCloseTo(0.5, 9);
    expect(cs.ageOldWeight(95)).toBe(1);
    const young = cs.macroTargets(0.3, 0.8, 0.2);
    expect(Object.keys(young).some((k) => k.includes('-old'))).toBe(false);
    expect(cs.macroTargets(0.3, 0.8, 0.2, 0.5, 25)).toEqual(young);
    const t = cs.macroTargets(0.3, 0.8, 0.2, 0.5, 57.5);
    // every young target has its old counterpart at the same weight (old weight 0.5)
    for (const [k, w] of Object.entries(young)) {
      expect(t[k]).toBeCloseTo(w / 2, 5);
      expect(t[k.replace('-young', '-old')]).toBeCloseTo(w / 2, 5);
    }
    // the average/average cells are the (empty) base of both grids
    expect(t['universal-female-old-averagemuscle-averageweight']).toBeUndefined();
  });

  it('the request hash covers anatomy only: clothing, narrative and views never change it', () => {
    const s = bench('bench-04-heavy');
    const a = request(s);
    const dressed = cs.parseCharacterSpec({ ...JSON.parse(JSON.stringify(s)), wardrobe: [{ component: 'outfit-lab-coat@1.0.0', colors: { primary: '#ffffff', secondary: '#000000' } }] });
    const told = cs.parseCharacterSpec({ ...JSON.parse(JSON.stringify(s)), narrative: { ...s.narrative, description: 'someone else' } });
    expect(cs.bodyRequest(dressed, { skeletalForm: 1 }).requestHash).toBe(a.requestHash);
    expect(cs.bodyRequest(told, { skeletalForm: 1, views: { enabled: false } }).requestHash).toBe(a.requestHash);
    const taller = cs.parseCharacterSpec({ ...JSON.parse(JSON.stringify(s)), body: { ...s.body, height: 1.75 } });
    expect(cs.bodyRequest(taller, { skeletalForm: 1 }).requestHash).not.toBe(a.requestHash);
  });

  it('asymmetry is seeded, bounded and opposite on the two sides', () => {
    const a = cs.asymmetryFactors(106, 0.7);
    expect(cs.asymmetryFactors(106, 0.7)).toEqual(a);
    for (const k of ['arm', 'leg', 'shoulder', 'hand', 'foot']) expect(a.L[k]! - 1).toBeCloseTo(-(a.R[k]! - 1), 6);
    expect(Math.abs(a.L.shoulder! - 1)).toBeLessThanOrEqual(0.01);
    expect(JSON.stringify(cs.asymmetryFactors(106, 0))).toBe(JSON.stringify(cs.asymmetryFactors(5, 0))); // ±0 alike
    const req = request(bench('bench-06-tall-lean-asymmetric'));
    expect(req.proportions.sides.L.upperArm).not.toBe(req.proportions.sides.R.upperArm);
  });
});

describe('C1 / C4 on a generated body', () => {
  const req = request(bench('bench-03-average-intermediate'));
  const sides = (f = 1) => ({
    L: { ...req.proportions.sides.L, upperArm: req.proportions.sides.L.upperArm * f },
    R: { ...req.proportions.sides.R },
  });
  const measured = (f = 1): cs.GeneratedMeasurements => ({
    stature: req.height,
    eyeHeight: req.proportions.heights.eye,
    shoulderHeight: req.proportions.heights.shoulder,
    hipHeight: req.proportions.heights.hip,
    kneeHeight: req.proportions.heights.knee,
    ankleHeight: req.proportions.heights.ankle,
    footLength: req.proportions.segments.foot,
    headHeight: req.proportions.segments.head,
    sides: sides(f),
    feet: { L: { footLength: req.proportions.sides.L.foot }, R: { footLength: req.proportions.sides.R.foot } },
  });
  const integrity: cs.GeneratedIntegrity = {
    vertices: 13380,
    faces: 13378,
    nonManifoldEdges: 0,
    looseVertices: 0,
    degenerateFaces: 0,
    flippedFaces: 0,
    maxNormalTurnDeg: 40,
    edgeStretch: { min: 0.8, max: 1.25 },
    selfIntersections: { reference: 1696, generated: 1432, added: -264 },
  };
  const result = (m: cs.GeneratedMeasurements, g = integrity) => ({ geometryHash: 'x', measurements: m, integrity: g });

  it('passes a body that measures as requested', () => {
    const v = judge(req, result(measured()));
    expect(v.c1.pass).toBe(true);
    expect(v.c4!.pass).toBe(true);
  });

  it('fails a segment beyond 2 % and names it', () => {
    const v = judge(req, result(measured(1.03)));
    expect(v.c1.pass).toBe(false);
    expect(v.c1.checks.filter((c) => !c.pass).map((c) => c.id)).toEqual(['upperArm.L']);
  });

  it('fails an ankle built 14 mm above its planned height (e2e-03 on generator 1.3.0) and names it', () => {
    const v = judge(req, result({ ...measured(), ankleHeight: req.proportions.heights.ankle + 0.014 }));
    expect(v.c1.pass).toBe(false);
    expect(v.c1.checks.filter((c) => !c.pass).map((c) => c.id)[0]).toBe('ankleHeight');
    expect(judge(req, result({ ...measured(), ankleHeight: req.proportions.heights.ankle + 0.0049 })).c1.checks.find((c) => c.id === 'ankleHeight')!.pass).toBe(true);
  });

  it('fails C4 on added self-intersections, flipped faces or extreme stretch', () => {
    expect(judge(req, result(measured(), { ...integrity, selfIntersections: { reference: 10, generated: 12, added: 2 } })).c4!.pass).toBe(false);
    expect(judge(req, result(measured(), { ...integrity, flippedFaces: 1 })).c4!.pass).toBe(false);
    expect(judge(req, result(measured(), { ...integrity, edgeStretch: { min: 0.5, max: 1.2 } })).c4!.pass).toBe(false);
  });

  it('judges new self-intersection pairs, which a net count hides, and proxy pairs against the skin', () => {
    // net −2 but one new pair: the net count would pass, the pair count does not
    const hidden = { reference: 10, generated: 8, added: -2, new: 1, removed: 3 };
    const v = judge(req, result(measured(), { ...integrity, selfIntersections: hidden }));
    expect(v.c4!.pass).toBe(false);
    expect(v.c4!.checks.filter((c) => !c.pass).map((c) => c.id)).toEqual(['selfIntersections.new']);
    const proxies = { eyes: { vertices: 1064, skinHitsReference: 1006, skinHitsGenerated: 1007, new: 1, newAt: ['orbicularis03.L'] } };
    const w = judge(req, result(measured(), { ...integrity, selfIntersections: { ...hidden, new: 0 }, proxies }));
    expect(w.c4!.checks.filter((c) => !c.pass).map((c) => c.id)).toEqual(['proxy.eyes.skinIntersections.new']);
  });
});

describe('generator version', () => {
  it('the Blender script and BODY_PROVIDERS name the same generator version', () => {
    const py = fs.readFileSync(cs.BODY_PROVIDERS['mh-skeletal'].script, 'utf8');
    const m = /^GENERATOR_VERSION = '([^']+)'/m.exec(py);
    expect(m?.[1]).toBe(cs.BODY_PROVIDERS['mh-skeletal'].version);
  });
});
