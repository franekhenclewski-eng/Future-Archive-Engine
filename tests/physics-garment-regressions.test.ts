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
interface PoseRecord {
  pose: string;
  fingerprint: string;
  stateHash: string;
  stats: { converged: boolean; particles: number };
  c5: { before: C5[]; after: C5[] };
  contact: {
    before: Record<string, { contactInside: { vertices: number; maxMm: number }; pokeThrough: { vertices: number; maxMm: number } }>;
    after: Record<string, { contactInside: { vertices: number; maxMm: number }; pokeThrough: { vertices: number; maxMm: number } }>;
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

  it('C5 gate checks failing: 27 as handed over, 2 after the fit — and those two are recorded as failing', () => {
    const before = reg.runs.flatMap((r) => r.poses.flatMap((p) => failing(p.c5.before).map((id) => `${r.character.replace(/-[0-9a-f]{16}$/, '')}:${id}`)));
    const after = reg.runs.flatMap((r) => r.poses.flatMap((p) => failing(p.c5.after).map((id) => `${r.character.replace(/-[0-9a-f]{16}$/, '')}:${id}`)));
    expect(before).toHaveLength(27);
    expect(after).toEqual(['e2e-02:female_sportsuit01.under.male_worksuit01.sit', 'e2e-03:female_casualsuit01.reach.pokeThrough']);
    // per character
    const count = (prefix: string, when: 'before' | 'after') => run(prefix).poses.reduce((n, p) => n + failing(p.c5[when]).length, 0);
    expect([count('e2e-01', 'before'), count('e2e-01', 'after')]).toEqual([0, 0]);
    expect([count('e2e-02', 'before'), count('e2e-02', 'after')]).toEqual([15, 1]);
    expect([count('e2e-03', 'before'), count('e2e-03', 'after')]).toEqual([6, 1]);
    const helmet = reg.runs.find((r) => r.character.startsWith('e2e-01-helmet-'))!;
    expect([helmet.poses.reduce((n, p) => n + failing(p.c5.before).length, 0), helmet.poses.reduce((n, p) => n + failing(p.c5.after).length, 0)]).toEqual([6, 0]);
  });

  it('no check that passed as handed over fails after the fit; the two that rose stay far inside the limit', () => {
    const rose: string[] = [];
    for (const r of reg.runs)
      for (const p of r.poses)
        for (const b of p.c5.before) {
          const a = p.c5.after.find((x) => x.id === b.id)!;
          if (b.pass) expect(a.pass).toBe(true);
          if (a.measured > b.measured + 1e-9) rose.push(`${a.id} ${b.measured.toFixed(4)} → ${a.measured.toFixed(4)}`);
        }
    // known and reported (docs/physics/PART2_REGRESSION_REPORT.md), both in the bind pose: 2 of 1691 vertices
    // (e2e-02, inner layer) and 1 of 178 (e2e-03)
    expect(rose).toEqual(['female_sportsuit01.under.male_worksuit01.bind 0.0000 → 0.0012', 'female_casualsuit01.bind.pokeThrough 0.0000 → 0.0056']);
  });

  it('remaining failure 1 (collar): e2e-03 reach 2.81 % → 2.25 % against 2 % — improved, still failing, G05 fails', () => {
    const p = pose('e2e-03', 'reach');
    const b = p.c5.before.find((c) => c.id === 'female_casualsuit01.reach.pokeThrough')!;
    const a = p.c5.after.find((c) => c.id === 'female_casualsuit01.reach.pokeThrough')!;
    expect(b.measured).toBeCloseTo(0.0281, 4);
    expect(a.measured).toBeCloseTo(0.0225, 4);
    expect(a.pass).toBe(false);
    expect(p.qc.find((q) => q.id === 'G05')!.status).toBe('fail');
  });

  it('remaining failure 2 (inner layer through outer): e2e-02 sit 6.92 % → 2.07 % against 2 % — still failing, G06 fails', () => {
    const p = pose('e2e-02', 'sit');
    const id = 'female_sportsuit01.under.male_worksuit01.sit';
    expect(p.c5.before.find((c) => c.id === id)!.measured).toBeCloseTo(0.0692, 4);
    expect(p.c5.after.find((c) => c.id === id)!.measured).toBeCloseTo(0.0207, 4);
    expect(p.c5.after.find((c) => c.id === id)!.pass).toBe(false);
    expect(p.qc.find((q) => q.id === 'G06')!.status).toBe('fail');
    // the skin pokes of the same pose are gone
    expect(p.c5.before.find((c) => c.id === 'female_sportsuit01.sit.pokeThrough')!.measured).toBeCloseTo(0.1522, 4);
    expect(p.c5.after.find((c) => c.id === 'female_sportsuit01.sit.pokeThrough')!.pass).toBe(true);
  });

  it('inner layer through outer on e2e-02: over the limit in stand, sit and present as handed over, in sit after', () => {
    const id = (p: string) => `female_sportsuit01.under.male_worksuit01.${p}`;
    const r = run('e2e-02');
    const before = r.poses.filter((p) => !p.c5.before.find((c) => c.id === id(p.pose))!.pass).map((p) => p.pose);
    const after = r.poses.filter((p) => !p.c5.after.find((c) => c.id === id(p.pose))!.pass).map((p) => p.pose);
    expect(before).toEqual(['stand', 'sit', 'present']);
    expect(after).toEqual(['sit']);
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

  it('cuff contact on e2e-01 (hand skin inside the cuff, an internal Stage 2 report-only measure) is not claimed fixed', () => {
    // contactInside counts visible skin inside the garment's volume (here wrist and forearm skin at the cuffs, plus one
    // leg and one upper-spine vertex); the fit does not move skin.
    // It is reported as experimental (G12, uncovered skin inside a garment; G08 is experimental here too), never as
    // a pass.
    const p = pose('e2e-01', 'present');
    expect(p.contact.before.male_casualsuit02.contactInside.vertices).toBeGreaterThan(0);
    expect(p.contact.after.male_casualsuit02.contactInside.vertices).toBeGreaterThan(0);
    expect(p.qc.find((q) => q.id === 'G12')!.status).toBe('experimental');
    expect(p.qc.find((q) => q.id === 'G08')!.status).toBe('experimental');
  });

  it('uncovered skin inside a garment (contactInside, report-only) falls on e2e-03 and rises on three garments', () => {
    // Not a gate in internal Stage 2 or here, but a measure the fit made worse on some garments: recorded so that any
    // change is seen (docs/physics/PART2_REGRESSION_REPORT.md, "Uncovered skin inside a garment").
    const sums: Record<string, [number, number]> = {};
    for (const r of reg.runs) {
      const who = r.character.replace(/-[0-9a-f]{6,}$/, '');
      for (const p of r.poses)
        for (const g of Object.keys(p.contact.before)) {
          const k = `${who} ${g}`;
          const s = (sums[k] ??= [0, 0]);
          s[0] += p.contact.before[g]!.contactInside.vertices;
          s[1] += p.contact.after[g]!.contactInside.vertices;
        }
    }
    const moved = Object.fromEntries(Object.entries(sums).filter(([, [b, a]]) => b !== 0 || a !== 0));
    expect(moved).toEqual({
      'e2e-01 male_casualsuit02': [33, 37],
      'e2e-01-field male_casualsuit02': [33, 40],
      'e2e-01-helmet male_worksuit01': [16, 41],
      'e2e-02 female_sportsuit01': [2, 3],
      'e2e-02 male_worksuit01': [24, 63],
      'e2e-03 female_casualsuit01': [167, 9],
    });
    // a pose with any of it, before or after, is reported as experimental (G12), never as a pass
    for (const r of reg.runs)
      for (const p of r.poses) {
        const any = Object.keys(p.contact.before).some((g) => p.contact.before[g]!.contactInside.vertices + p.contact.after[g]!.contactInside.vertices > 0);
        expect(p.qc.find((q) => q.id === 'G12')!.status, `${r.character} ${p.pose}`).toBe(any ? 'experimental' : 'pass');
      }
  });
});

describe('committed foot anchoring results (four generated bodies)', () => {
  const feet = JSON.parse(fs.readFileSync('docs/physics/benchmarks/feet.json', 'utf8')) as {
    schema: string;
    engine: string;
    thresholds: { restingPenetrationM: number; footSlideM: number };
    cases: Array<{ id: string; runs: Array<{ label: string; anchors: number; P02: { status: string; measured: string }; P10: { status: string; measured: string }; failed: string[] }> }>;
  };
  const of = (id: string, label: string) => feet.cases.find((c) => c.id === id)!.runs.find((r) => r.label === label)!;

  it('were measured with this engine version and the Part I thresholds', () => {
    expect(feet.schema).toBe('fae.physics.foot-anchoring/1');
    expect(feet.engine).toBe(manifest.version);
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
  it('stand passes C5 after the fit; reach still fails at the collar with the committed value', () => {
    const [stand, reach] = rerun('e2e-03', ['stand', 'reach']);
    expect(stand.c5.before.some((c) => !c.pass)).toBe(true);
    expect(stand.c5.after.every((c) => c.pass)).toBe(true);
    expect(stand.stateHash).toBe(pose('e2e-03', 'stand').stateHash);
    const a = reach.c5.after.find((c) => c.id === 'female_casualsuit01.reach.pokeThrough')!;
    expect(a.pass).toBe(false);
    expect(a.measured).toBeCloseTo(0.0225, 4);
  }, 240_000);
});

describe.skipIf(!have('e2e-02'))('re-run on the export: e2e-02 (needs output/_physics/dressed)', () => {
  it('two layers: the inner layer is under the outer one in six poses; sit still fails with the committed value', () => {
    const results = rerun('e2e-02', POSES);
    const id = (p: string) => `female_sportsuit01.under.male_worksuit01.${p}`;
    expect(results.filter((r) => !r.c5.after.find((c) => c.id === id(r.pose))!.pass).map((r) => r.pose)).toEqual(['sit']);
    for (const r of results) expect(r.stateHash).toBe(pose('e2e-02', r.pose).stateHash);
  }, 400_000);
});
