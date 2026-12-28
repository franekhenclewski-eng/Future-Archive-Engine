/**
 * Stage III Part II (global stage 4) — the internal Stage 2 (global stage 3) handover regressions on the generated
 * characters.
 *
 * Two kinds of test:
 *
 * 1. The committed measurement (docs/physics/benchmarks/garment-regressions.json and feet.json, written by
 *    `npm run physics -- garment … --write` and `npm run physics -- feet … --write`) is checked for what the
 *    regression report says about it. These always run. They prove what was measured, not that it is still so.
 * 2. Where the dressed exports exist (output/_physics/dressed/*.json — they need Blender and the generated
 *    characters, which the CI container does not build), the engine is run again and compared with the committed
 *    measurement. Without the exports these tests are SKIPPED, and a skipped test is not a pass.
 *
 * The same defects are reproduced without Blender on synthetic geometry in tests/physics-garment.test.ts,
 * tests/physics-equipment.test.ts and tests/physics-feet.test.ts.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { C5_FRACTION_LIMIT, GARMENT_QC_THRESHOLDS, QC_THRESHOLDS, manifest, readDressed, runDressed } from '../src/engines/physics/index.js';

interface C5 {
  id: string;
  measured: number;
  limit: number;
  pass: boolean;
}
interface ItemRecord {
  contactInside: { vertices: number; maxMm: number };
  skinCrossing: { pairs: number; covered: number };
  pokeThrough: { vertices: number; maxMm: number; regions: Record<string, number> };
}
interface PoseRecord {
  pose: string;
  fingerprint: string;
  stateHash: string;
  stats: { converged: boolean; particles: number };
  c5: { before: C5[]; after: C5[] };
  contact: {
    before: Record<string, ItemRecord>;
    after: Record<string, ItemRecord>;
    equipmentBefore: Record<string, Record<string, { vertices: number; maxMm: number }>>;
    equipmentAfter: Record<string, Record<string, { vertices: number; maxMm: number }>>;
  };
  seats: Array<{ equipmentId: string; liftM: number; pass: boolean }>;
  qc: Array<{ id: string; status: string; measured: string }>;
}
interface Regressions {
  schema: string;
  engine: string;
  thresholds: { clothPenetrationM: number; c5Fraction: number };
  runs: Array<{ character: string; poses: PoseRecord[] }>;
}

const REG = 'docs/physics/benchmarks/garment-regressions.json';
const reg: Regressions = JSON.parse(fs.readFileSync(REG, 'utf8'));
const run = (prefix: string) => reg.runs.find((r) => r.character.startsWith(prefix + '-') && !/^(field|helmet)-/.test(r.character.slice(prefix.length + 1)))!;
const pose = (prefix: string, name: string) => run(prefix).poses.find((p) => p.pose === name)!;
const failing = (c: C5[]) => c.filter((x) => !x.pass).map((x) => x.id);
const POSES = ['bind', 'stand', 'walk', 'sit', 'reach', 'overhead', 'present'];

describe('committed garment regressions (five generated characters, seven poses)', () => {
  it('were measured with this engine version and the unchanged internal Stage 2 limits', () => {
    expect(reg.schema).toBe('fae.physics.garment-regressions/1');
    expect(reg.engine).toBe(manifest.version);
    expect(reg.thresholds).toEqual({ clothPenetrationM: 0.002, c5Fraction: 0.02 });
    expect(C5_FRACTION_LIMIT).toBe(0.02);
    expect(GARMENT_QC_THRESHOLDS.clothPenetrationM).toBe(QC_THRESHOLDS.clothPenetration);
    expect(reg.runs.map((r) => r.character.replace(/-[0-9a-f]{16}$/, ''))).toEqual(['e2e-01', 'e2e-01-field', 'e2e-01-helmet', 'e2e-02', 'e2e-03']);
    for (const r of reg.runs) expect(r.poses.map((p) => p.pose)).toEqual(POSES);
    for (const r of reg.runs) for (const p of r.poses) for (const c of [...p.c5.before, ...p.c5.after]) expect(c.limit).toBe(0.02);
  });

  it('every pose converged and solved twice to the same state (G13); nothing was skipped', () => {
    for (const r of reg.runs)
      for (const p of r.poses) {
        expect(p.stats.converged).toBe(true);
        expect(p.qc.find((q) => q.id === 'G13')!.status).toBe('pass');
        expect(p.qc.find((q) => q.id === 'G01')!.status).toBe('pass');
        expect(p.qc.map((q) => q.status).filter((s) => s === 'not-measured')).toEqual([]);
      }
  });

  it('C5 gate checks failing: 27 as handed over, none after the fit', () => {
    const before = reg.runs.flatMap((r) => r.poses.flatMap((p) => failing(p.c5.before)));
    const after = reg.runs.flatMap((r) => r.poses.flatMap((p) => failing(p.c5.after).map((id) => `${r.character}:${id}`)));
    expect(before).toHaveLength(27);
    expect(after).toEqual([]);
    // per character, as handed over
    const count = (r: Regressions['runs'][number]) => r.poses.reduce((n, p) => n + failing(p.c5.before).length, 0);
    expect(reg.runs.map(count)).toEqual([0, 0, 6, 15, 6]);
    for (const r of reg.runs) for (const p of r.poses) for (const id of ['G05', 'G06', 'G07']) expect(p.qc.find((q) => q.id === id)!.status, `${r.character} ${p.pose} ${id}`).toBe('pass');
  });

  it('no check is higher after the fit than as handed over', () => {
    const rose = reg.runs.flatMap((r) =>
      r.poses.flatMap((p) => p.c5.before.map((b) => ({ id: b.id, before: b.measured, after: p.c5.after.find((x) => x.id === b.id)!.measured })).filter((c) => c.after > c.before)),
    );
    expect(rose).toEqual([]);
  });

  it('collar of e2e-03 in `reach`: 2.81 % as handed over, 0.56 % after against 2 % (2.25 % with fit 1.0.0)', () => {
    const p = pose('e2e-03', 'reach');
    const id = 'female_casualsuit01.reach.pokeThrough';
    expect(p.c5.before.find((c) => c.id === id)!.measured).toBeCloseTo(0.0281, 4);
    expect(p.c5.after.find((c) => c.id === id)!.measured).toBeCloseTo(0.0056, 4);
  });

  it('collar of e2e-02: skin at the neck through the inner suit in every pose but `bind`, none through either suit after', () => {
    const neck = (p: PoseRecord, when: 'before' | 'after', item: string) => p.contact[when][item].pokeThrough.regions.neck01 ?? 0;
    for (const p of run('e2e-02').poses) {
      if (p.pose === 'bind') expect(neck(p, 'before', 'female_sportsuit01')).toBe(0);
      else expect(neck(p, 'before', 'female_sportsuit01'), p.pose).toBeGreaterThan(0);
      for (const item of ['female_sportsuit01', 'male_worksuit01']) expect(neck(p, 'after', item), `${p.pose} ${item}`).toBe(0);
    }
  });

  it('inner layer through outer on e2e-02: over the limit in stand, sit and present as handed over, in no pose after', () => {
    const id = (p: string) => `female_sportsuit01.under.male_worksuit01.${p}`;
    const of = (p: PoseRecord, when: 'before' | 'after') => p.c5[when].find((c) => c.id === id(p.pose))!;
    const over = (when: 'before' | 'after') =>
      run('e2e-02')
        .poses.filter((p) => !of(p, when).pass)
        .map((p) => p.pose);
    expect(over('before')).toEqual(['stand', 'sit', 'present']);
    expect(over('after')).toEqual([]);
    // the pose with the least room: 2.07 % with fit 1.0.0
    expect(of(pose('e2e-02', 'sit'), 'before').measured).toBeCloseTo(0.0692, 4);
    expect(of(pose('e2e-02', 'sit'), 'after').measured).toBeCloseTo(0.0071, 4);
  });

  it('hip and sleeve pokes on e2e-03 (stand): failing as handed over, passing after', () => {
    const p = pose('e2e-03', 'stand');
    expect(failing(p.c5.before)).toContain('female_casualsuit01.stand.pokeThrough');
    expect(failing(p.c5.after)).toEqual([]);
    expect(p.contact.after.female_casualsuit01.pokeThrough.vertices).toBeLessThan(p.contact.before.female_casualsuit01.pokeThrough.vertices);
  });

  it('wrist device in `present` (e2e-01-field): 1 vertex 3.15 mm in the suit as handed over, clear after', () => {
    const field = reg.runs.find((r) => r.character.startsWith('e2e-01-field-'))!;
    const p = field.poses.find((x) => x.pose === 'present')!;
    expect(p.contact.equipmentBefore['wrist-device'].male_casualsuit02).toEqual({ vertices: 1, maxMm: 3.15 });
    expect(Object.values(p.contact.equipmentAfter['wrist-device']).reduce((n, v) => n + v.vertices, 0)).toBe(0);
    expect(p.qc.find((q) => q.id === 'G10')!.status).toBe('pass');
    expect(p.qc.find((q) => q.id === 'G11')!.status).toBe('pass');
    expect(p.seats.find((s) => s.equipmentId === 'wrist-device')!.pass).toBe(true);
  });

  it('belt radio (e2e-01-field): clear in all seven poses, before and after, and never lifted off its seat', () => {
    const field = reg.runs.find((r) => r.character.startsWith('e2e-01-field-'))!;
    for (const p of field.poses) {
      for (const when of ['equipmentBefore', 'equipmentAfter'] as const) expect(Object.values(p.contact[when].radio).reduce((n, v) => n + v.vertices, 0)).toBe(0);
      const seat = p.seats.find((s) => s.equipmentId === 'radio')!;
      expect(seat.pass).toBe(true);
      expect(seat.liftM).toBe(0);
    }
  });

  it('no open skin crosses a garment in any pose, the border of the cover included: hands go through the openings (G12)', () => {
    const before = reg.runs.flatMap((r) => r.poses.flatMap((p) => Object.values(p.contact.before).map((c) => c.skinCrossing.pairs)));
    // 410 of triangles with no covered corner, 953 of triangles with one or two
    expect(before.reduce((a, b) => a + b, 0)).toBe(410 + 953);
    for (const r of reg.runs)
      for (const p of r.poses) {
        for (const [g, c] of Object.entries(p.contact.after)) expect(c.skinCrossing.pairs, `${r.character} ${p.pose} ${g}`).toBe(0);
        expect(p.qc.find((q) => q.id === 'G12')!.status).toBe('pass');
      }
  });

  it('skin that a garment covers at all three corners still crosses it in places: 946 pairs as exported, 457 after, printed by G12 and not judged', () => {
    const poses = reg.runs.flatMap((r) => r.poses);
    const covered = (when: 'before' | 'after') => poses.flatMap((p) => Object.values(p.contact[when]).map((c) => c.skinCrossing.covered)).reduce((a, b) => a + b, 0);
    expect([covered('before'), covered('after')]).toEqual([946, 457]);
    // more than as exported in three poses of e2e-03
    const of = (p: string, when: 'before' | 'after') => pose('e2e-03', p).contact[when].female_casualsuit01.skinCrossing.covered;
    expect(['stand', 'sit', 'reach'].map((p) => [of(p, 'before'), of(p, 'after')])).toEqual([
      [86, 91],
      [87, 103],
      [44, 50],
    ]);
    expect(pose('e2e-03', 'stand').qc.find((q) => q.id === 'G12')!.measured).toContain('covered skin, for information: female_casualsuit01 86 → 91');
  });

  it('G08 says where a count rose: the skin behind an opening (contactInside), never a poke, a layer or a crossing', () => {
    const rose = reg.runs.flatMap((r) => r.poses.map((p) => p.qc.find((q) => q.id === 'G08')!)).filter((q) => q.status !== 'pass');
    expect(rose.length).toBeGreaterThan(0);
    for (const q of rose) {
      expect(q.status).toBe('experimental');
      for (const part of q.measured.split('; ')) expect(part).toMatch(/^\w+ skin inside \d+ → \d+$/);
    }
  });

  it('the wrist in the cuff of e2e-01 lies behind the opening: counted by contactInside, and no crossing after', () => {
    // the internal Stage 2 count of "skin inside a garment" takes the side of the nearest face, which past a hem says nothing
    const c = pose('e2e-01', 'present').contact;
    expect(c.before.male_casualsuit02.skinCrossing.pairs).toBe(8); // the rim of the cuff in the wrist, as exported
    expect(c.after.male_casualsuit02.skinCrossing.pairs).toBe(0);
    expect(c.after.male_casualsuit02.contactInside.vertices).toBeGreaterThan(0);
  });
});

describe('committed garment benchmarks (docs/physics/benchmarks/garment.json)', () => {
  const bench = JSON.parse(fs.readFileSync('docs/physics/benchmarks/garment.json', 'utf8')) as {
    engine: string;
    cases: Array<{
      id: string;
      poses: number;
      popM?: number;
      stepM?: number;
      back?: { count: number; maxM: number };
      qc: { fail: number; failed: string[] };
      stability: { converged: number; settled: number; repeatable: number; of: number };
    }>;
  };
  const motions = bench.cases.filter((c) => /^g\d-sequence/.test(c.id));

  it('were measured with this engine version; every pose of every case converged, settled and passes every check', () => {
    expect(bench.engine).toBe(manifest.version);
    for (const c of bench.cases) {
      expect(c.qc.failed, c.id).toEqual([]);
      expect(c.stability, c.id).toMatchObject({ converged: c.poses, settled: c.poses, repeatable: c.poses, of: c.poses });
    }
  });

  it('motions of three characters: no check fails in any frame, and the pop of g6 is at most half of the 16.11 mm of Part II', () => {
    expect(motions.map((c) => [c.id, c.poses])).toEqual([
      ['g6-sequence', 9],
      ['g7-sequence-loose', 17],
      ['g8-sequence-layers', 9],
      ['g9-sequence-second', 25],
    ]);
    expect(motions[0].popM!).toBeLessThanOrEqual(0.01611 / 2);
  });

  it('no particle leaves its skinned position by more than 8 mm in a frame, in any direction (17.12, 21.54 and 13.76 mm in g7 to g9 while a frame could raise it without a limit)', () => {
    // not a limit of a check: the record may not go back to what it was
    for (const c of motions) expect(c.stepM!, c.id).toBeLessThan(0.008);
    // the pop is the part of that step which makes the particle's own way longer
    for (const c of motions) expect(c.popM!, c.id).toBeLessThanOrEqual(c.stepM!);
  });

  it('particles do not go there and back: over 2 mm in 0, 21, 8 and 9 places of g6 to g9 (0, 24, 40 and 110 while a frame corrected what the checks allow)', () => {
    // a guard of the record as well
    for (const c of motions) expect(c.back!.count, c.id).toBeLessThan(24);
  });
});

describe('committed foot anchoring results (four generated bodies)', () => {
  const feet = JSON.parse(fs.readFileSync('docs/physics/benchmarks/feet.json', 'utf8')) as {
    schema: string;
    engine: string;
    thresholds: { restingPenetrationM: number; footSlideM: number };
    cases: Array<{
      id: string;
      engine: string;
      runs: Array<{ label: string; anchors: number; P02: { status: string; measured: string }; P10: { status: string; measured: string }; failed: string[] }>;
    }>;
  };
  const of = (id: string, label: string) => feet.cases.find((c) => c.id === id)!.runs.find((r) => r.label === label)!;

  it('were measured with this engine version and the Part I thresholds', () => {
    expect(feet.schema).toBe('fae.physics.foot-anchoring/1');
    expect(feet.engine).toBe(manifest.version);
    // every case, not the header alone: a merge once left three walks of the engine before (regression)
    expect(feet.cases.filter((c) => c.engine !== manifest.version).map((c) => c.id)).toEqual([]);
    expect(feet.thresholds).toEqual({ restingPenetrationM: QC_THRESHOLDS.restingPenetration, footSlideM: QC_THRESHOLDS.footSlide });
  });

  it('P02 failed on three bodies and P10 on one as handed over; with anchors no P check fails on any', () => {
    const bodies = ['e2e-01-standard', 'e2e-01-standard-field', 'e2e-02-tall-heavy', 'e2e-03-senior-petite'];
    expect(bodies.filter((b) => of(b, 'original').P02.status === 'fail')).toEqual(['e2e-01-standard', 'e2e-01-standard-field', 'e2e-02-tall-heavy']);
    expect(bodies.filter((b) => of(b, 'original').P10.status === 'fail')).toEqual(['e2e-03-senior-petite']);
    for (const b of bodies) {
      const a = of(b, 'anchored');
      expect(a.anchors).toBe(4);
      expect(a.P02.status).toBe('pass');
      expect(a.P10.status).toBe('pass');
      expect(a.failed).toEqual([]);
    }
  });
});

/* ---------------------------------------------------------------- re-run on the real exports, when they exist */

const DRESSED = 'output/_physics/dressed';
const have = (id: string) => fs.existsSync(path.join(DRESSED, `${id}.json`));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-regress-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function rerun(id: string, poses: string[]) {
  const d = readDressed(path.join(DRESSED, `${id}.json`));
  return runDressed(d, { mode: { requested: 'validation' }, root, cache: false, poses })!.poses.map((p) => p.result);
}

type Positions = Record<string, number[]>;
/** The frames of a motion between the poses of an export, fitted as one: frame `f` has its positions from `at`. */
function motion(id: string, frames: number, at: (p: Positions, f: number) => number[]) {
  const d = readDressed(path.join(DRESSED, `${id}.json`));
  const poses = Array.from({ length: frames }, (_, f) => `f${f}`);
  const place = (p: Positions) => ({ bind: p.bind, ...Object.fromEntries(poses.map((name, f) => [name, at(p, f)])) });
  const items = Object.fromEntries(Object.entries(d.items).map(([item, it]) => [item, { ...it, positions: place(it.positions) }]));
  const film = { ...d, poses, body: { ...d.body, positions: place(d.body.positions) }, items, equipment: {} };
  return { items, results: runDressed(film, { mode: { requested: 'validation' }, root, cache: false, sequence: true })!.poses.map((p) => p.result) };
}
const failed = (results: ReturnType<typeof motion>['results']) => results.flatMap((r) => r.qc.filter((q) => q.status === 'fail').map((q) => `${r.pose} ${q.id}`));

describe.skipIf(!have('e2e-01-field'))('re-run on the export: e2e-01-field (needs output/_physics/dressed)', () => {
  it('wrist device in `present` and belt radio in every pose, same state as the committed measurement', () => {
    const field = reg.runs.find((r) => r.character.startsWith('e2e-01-field-'))!;
    for (const r of rerun('e2e-01-field', POSES)) {
      const rec = field.poses.find((p) => p.pose === r.pose)!;
      expect(r.fingerprint).toBe(rec.fingerprint);
      expect(r.stateHash).toBe(rec.stateHash);
      expect(Object.values(r.contact.after.equipment.radio).reduce((n, v) => n + v.vertices, 0)).toBe(0);
      expect(Object.values(r.contact.after.equipment['wrist-device']).reduce((n, v) => n + v.vertices, 0)).toBe(0);
      if (r.pose === 'present') expect(r.contact.before.equipment['wrist-device'].male_casualsuit02).toEqual({ vertices: 1, maxMm: 3.15 });
    }
  }, 240_000);
});

describe.skipIf(!have('e2e-03'))('re-run on the export: e2e-03 (needs output/_physics/dressed)', () => {
  it('stand and the collar in `reach` pass C5 after the fit, same states as the committed measurement', () => {
    for (const r of rerun('e2e-03', ['stand', 'reach'])) {
      expect(r.c5.before.some((c) => !c.pass)).toBe(true);
      expect(r.c5.after.every((c) => c.pass)).toBe(true);
      expect(r.stateHash).toBe(pose('e2e-03', r.pose).stateHash);
    }
  }, 240_000);

  it('a fingertip goes through the loose hem between `walk` and `reach` (g7): no check fails in any frame, and none needs a step without a limit', () => {
    // towards the blend no state passes in frame 11, however far the cloth may go; towards the fit of the pose itself one does
    const between = (a: number[], b: number[], u: number) => a.map((v, i) => v + (b[i] - v) * u);
    const { items, results } = motion('e2e-03', 15, (p, f) => (f <= 8 ? between(p.stand, p.walk, f / 8) : between(p.walk, p.reach, f / 8 - 1)));
    expect(failed(results)).toEqual([]);
    const [at, input] = [results.map((r) => r.garments.female_casualsuit01.positions), results.map((r) => items.female_casualsuit01.positions[r.pose as 'bind'])];
    const step = (f: number) => {
      const by = at[f].map((v, i) => v - input[f][i] - (at[f - 1][i] - input[f - 1][i]));
      return Math.max(...by.map((_, i) => (i % 3 ? 0 : Math.hypot(by[i], by[i + 1], by[i + 2]))));
    };
    // 12 mm is the last width a frame tries before it lets every particle go as far as it likes, which was 17.12 mm here. No
    // limit of a check, and not the measured step: that one is 7.10 mm on the machine that made the record, and
    // it moves with the last bits of the poses, so another processor or build may end elsewhere in there
    for (let f = 1; f < at.length; f++) expect(step(f), `f${f}`).toBeLessThan(0.012);
  }, 400_000);
});

describe.skipIf(!have('e2e-02'))('re-run on the export: e2e-02 (needs output/_physics/dressed)', () => {
  it('two layers and the collar: every check passes in all seven poses, same states as the committed measurement', () => {
    const results = rerun('e2e-02', POSES);
    expect(results.flatMap((r) => failing(r.c5.after))).toEqual([]);
    for (const r of results) {
      expect(r.contact.after.items.female_sportsuit01.pokeThrough.regions.neck01 ?? 0).toBe(0);
      expect(r.stateHash).toBe(pose('e2e-02', r.pose).stateHash);
    }
  }, 400_000);

  // three quarters of the way from stand to sit, where the coordinates differ by one unit in their last place from frame to
  // frame, and the seated pose with 10 micrometres of noise, on a figure that is carried 58 mm a frame; before, the cloth
  // moved by up to 7.8 and 1.8 mm a frame
  it.each([
    { id: 'e2e-02', share: 0.75, noise: (v: number, u: number) => v * Number.EPSILON * Math.round(u), carriedM: 0, limitM: 1e-9, what: 'one unit in the last place' },
    { id: 'e2e-03', share: 1, noise: (_: number, u: number) => u * 1e-5, carriedM: 0.058, limitM: 5e-4, what: '10 micrometres' },
  ])(
    'clothes rest on a held pose of $id, whatever $what of noise does',
    ({ id, share, noise, carriedM, limitM }) => {
      let seed = 7;
      const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 30 - 1;
      const { items, results } = motion(id, 8, (p, f) => p.stand.map((v, i) => v + (p.sit[i] - v) * share).map((v, i) => v + noise(v, random()) + (i % 3 === 1 ? f * carriedM : 0)));
      expect(failed(results)).toEqual([]);
      for (const item of Object.keys(items)) {
        const of = results.map((r) => r.garments[item].positions);
        for (let f = 1; f < of.length; f++) expect(Math.max(...of[f].map((v, i) => Math.abs(v - of[f - 1][i] - (i % 3 === 1 ? carriedM : 0)))), `${item} f${f}`).toBeLessThan(limitM);
      }
    },
    400_000,
  );
});
