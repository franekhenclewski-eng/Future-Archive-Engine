import { describe, expect, it } from 'vitest';
import { HIP_ABOVE_SEAT, leanedShoulderOffset, reachLean, seatedLegs, seatedShoulder } from '../src/engines/character/posture.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { reachIssues, legChain } from '../src/pipeline/staging.js';
import { loadMeasurements, referenceMeasurements } from '../src/pipeline/reference-measurements.js';
import * as characterEngine from '../src/engines/character/index.js';
import { PROPORTIONS } from '../src/engines/character/body-geometry.js';
import { characters } from '../src/engines/character/index.js';
import { props } from '../src/engines/render/library/catalog.js';
import { SUPPORTED_ACTIONS } from '../src/engines/cycles/index.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Golden values shared with the Blender acting library (acting.seated_legs, checked by
// poc/character-visual/blender/tests.py test_seated_legs): the two implementations must agree.
const CHAIN = { hipHeight: 0.9764, thigh: 0.4171, shin: 0.4475, ankleHeight: 0.1107 };
const GOLDEN = [
  { seat: 0.51, hipY: 0.5959, thighPitch: 0.0906, shinTilt: 0, footForward: 0.4154, problem: false },
  { seat: 0.65, hipY: 0.7359, thighPitch: 0.4402, shinTilt: 0, footForward: 0.3773, problem: false },
  { seat: 0.2, hipY: 0.2859, thighPitch: -0.35, shinTilt: 0.7797, footForward: 0.7064, problem: false },
  { seat: 0.8, hipY: 0.8859, thighPitch: 0.6, shinTilt: 0, footForward: 0.3442, problem: true },
];

// acting.py imports Blender's bpy and mathutils and two modules that build geometry; seated_legs needs none of them
const python = spawnSync('python3', ['--version']).status === 0 ? 'python3' : undefined;
const ACTING_DIR = path.join(import.meta.dirname, '../src/engines/cycles/blender');

/** acting.seated_legs (the Blender side) for each seat height: its result, or the error it raised. */
function blenderSeatedLegs(seats: number[]): Array<{ hipY: number; thighPitch: number; shinTilt: number; footForward: number; problem: string | null } | { raised: string }> {
  const stubs = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-posture-acting-'));
  try {
    for (const m of ['bpy', 'costume', 'pose']) fs.writeFileSync(path.join(stubs, `${m}.py`), '');
    fs.writeFileSync(path.join(stubs, 'mathutils.py'), 'Matrix = Quaternion = Vector = object\n');
    const script = [
      'import json, sys',
      `sys.path[:0] = ${JSON.stringify([stubs, ACTING_DIR])}`,
      'import acting',
      'out = []',
      'for seat in json.loads(sys.argv[1]):',
      '    try:',
      `        out.append(acting.seated_legs(${[CHAIN.hipHeight, CHAIN.thigh, CHAIN.shin, CHAIN.ankleHeight].join(', ')}, seat, 1.79))`,
      '    except Exception as e:',
      '        out.append({"raised": f"{type(e).__name__}: {e}"})',
      'print(json.dumps(out))',
    ].join('\n');
    // -B: -I ignores PYTHONDONTWRITEBYTECODE, and the import would leave acting's bytecode in the source tree
    const r = spawnSync(python!, ['-I', '-B', '-c', script, JSON.stringify(seats)], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout.trim().split('\n').at(-1)!);
  } finally {
    fs.rmSync(stubs, { recursive: true, force: true });
  }
}

describe('seated posture geometry', () => {
  it('matches the golden values shared with the Blender acting library', () => {
    for (const g of GOLDEN) {
      const r = seatedLegs(CHAIN, g.seat, 1.79);
      expect(r.hipY).toBeCloseTo(g.hipY, 4);
      expect(r.thighPitch).toBeCloseTo(g.thighPitch, 4);
      expect(r.shinTilt).toBeCloseTo(g.shinTilt, 4);
      expect(r.footForward).toBeCloseTo(g.footForward, 4);
      expect(r.problem !== null).toBe(g.problem);
    }
  });

  it('puts the foot on the floor whenever it reports no problem', () => {
    for (let seat = 0.15; seat <= 0.75; seat += 0.02) {
      const r = seatedLegs(CHAIN, seat, 1.79);
      if (r.problem) continue;
      const ankleY = r.hipY - CHAIN.thigh * Math.sin(r.thighPitch) - CHAIN.shin * Math.cos(r.shinTilt);
      expect(ankleY).toBeCloseTo(CHAIN.ankleHeight, 4);
      expect(r.kneeFlex).toBeCloseTo(r.hipFlex - r.shinTilt, 6);
      expect(r.kneeFlex).toBeGreaterThan(0); // the knee never bends backwards
    }
  });

  it('reports a seat the feet cannot reach and one too low to sit on', () => {
    expect(seatedLegs(CHAIN, 0.8, 1.79).problem).toMatch(/too high.*9 cm/);
    expect(seatedLegs(CHAIN, 0.02, 1.79).problem).toMatch(/too low/);
  });

  it('reports a seat far below the floor point as too low, with finite angles (review of PR #1)', () => {
    // the knee would be more than a shin below the ankle: acos of less than −1 was NaN here, with no problem reported
    for (const seat of [-0.6, -1, -5]) {
      const r = seatedLegs(CHAIN, seat, 1.79);
      expect(r.problem).toMatch(/too low/);
      for (const v of [r.shinTilt, r.kneeFlex, r.footForward]) expect(Number.isFinite(v)).toBe(true);
    }
  });

  it.skipIf(!python)('acting.seated_legs (Blender) gives the same angles and the same kind of problem, a seat far below the floor included', () => {
    const seats = [0.51, 0.65, 0.2, 0.8, 0.02, -0.6, -1, -5];
    const py = blenderSeatedLegs(seats);
    seats.forEach((seat, i) => {
      const ts = seatedLegs(CHAIN, seat, 1.79);
      const b = py[i];
      if ('raised' in b) throw new Error(`acting.seated_legs raised for seat ${seat}: ${b.raised}`);
      for (const k of ['hipY', 'thighPitch', 'shinTilt', 'footForward'] as const) expect(b[k], `${k} at seat ${seat}`).toBeCloseTo(ts[k], 9);
      expect(b.problem?.match(/too high|too low/)?.[0] ?? null, `problem at seat ${seat}`).toBe(ts.problem?.match(/too high|too low/)?.[0] ?? null);
    });
  });

  it('places the seated shoulder on the seated hip', () => {
    const s = seatedShoulder(1.4726, 1.0036, 0.65, 1.79);
    expect(s.y).toBeCloseTo(0.65 + HIP_ABOVE_SEAT * 1.79 + (1.4726 - 1.0036), 6);
    expect(s.forward).toBe(0);
    const lean = seatedShoulder(1.4726, 1.0036, 0.65, 1.79, 0.3);
    expect(lean.y).toBeLessThan(s.y);
    expect(lean.forward).toBeGreaterThan(0);
  });

  it('uses measured leg chains for cinematic identities and rig proportions otherwise', () => {
    const op = legChain(characters['operator-ops11']);
    expect(op.thigh).toBeGreaterThan(0.35);
    const other = Object.values(characters).find((d) => !('cinematic' in d) || !d.cinematic);
    if (other) expect(legChain(other).thigh).toBeCloseTo(PROPORTIONS.thigh * other.height, 6);
  });

  it('staging reads the leg chain and the measurements loader of the character engine', () => {
    expect(loadMeasurements).toBe(characterEngine.loadMeasurements);
    expect(referenceMeasurements).toBe(characterEngine.referenceMeasurements);
    for (const d of Object.values(characters)) {
      const m = referenceMeasurements(d);
      const h = d.height;
      const want = m ? { hipHeight: m.hipHeight, thigh: m.thigh, shin: m.shin, ankleHeight: m.ankleHeight } : { hipHeight: 0.535 * h, thigh: 0.245 * h, shin: 0.245 * h, ankleHeight: 0.045 * h };
      expect(legChain(d)).toEqual(want);
      expect(characterEngine.legChainFor(d)).toEqual(want);
    }
  });

  it('is performed by both backends and declared on the seats of the catalog', () => {
    expect(SUPPORTED_ACTIONS).toContain('sit');
    expect(props.stool.seatHeight).toBe(0.65);
    expect(props['office-chair'].seatHeight).toBe(0.51);
  });
});

function seatedSpec(mutate: (s: ProductionSpec) => void): ProductionSpec {
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync('testbeds/testbed-seated-posture/project.json', 'utf8')));
  mutate(spec);
  return spec;
}

describe('staging of seated characters', () => {
  it('reaches the console keyboard seated in the seated testbed', () => {
    expect(reachIssues(seatedSpec(() => {}))).toEqual([]);
  });

  it('tells a standing typist at desk height to sit down', () => {
    const issues = reachIssues(
      seatedSpec((s) => {
        const c = s.shots[0].characters[0];
        c.actions = c.actions.filter((a) => a.clip !== 'sit');
        c.actions[0].target = [-3.66, 0.6, -0.4];
      }),
    );
    expect(issues.map((i) => i.message).join('\n')).toMatch(/seat the character \(sit\)/);
  });

  const msgs = (m: (s: ProductionSpec) => void, pins: string[] = []) =>
    reachIssues(seatedSpec(m), pins)
      .map((i) => i.message)
      .join('\n');

  it('checks the seat height against the seat prop and the feet, of every sit', () => {
    expect(msgs((s) => (s.shots[1].characters[0].actions[0].target = [0, 0.56, 0.6]))).toMatch(/office-chair "chair" seat is at 0\.51 m/);
    const second = (more: object[]) => msgs((s) => ((s.shots[1].characters[0].actions[0].end = 0.8), s.shots[1].characters[0].actions.push(...(more as never[]))));
    expect(second([{ clip: 'sit', start: 1.2, target: [0, 0.56, 0.6] }])).toMatch(/office-chair "chair" seat is at 0\.51 m/);
    expect(second([{ clip: 'walk', start: 1, path: [[0, 0, 0.62]] }, { clip: 'sit', start: 1.2, target: [0, 0.56, 0.6] }])).toMatch(/office-chair "chair" seat is at 0\.51 m/); // prettier-ignore
    expect(
      msgs((s) => {
        s.shots[1].props = [];
        s.shots[1].characters[0].actions[0].target = [0, 0.95, 0.6];
      }),
    ).toMatch(/too high/);
    expect(msgs((s) => (s.shots[1].characters[0].actions[0].target = undefined))).toMatch(/sit without a target/);
  });

  it('says that sitting down is not animated for a production pinned to legacy locomotion only', () => {
    const changes: Array<[RegExp, (s: ProductionSpec) => void]> = [
      [/sitting down and standing up are not animated/, (s) => (s.shots[1].characters[0].actions[0].start = 0.5)],
      [/from `at`/, (s) => (s.shots[1].characters[0].actions[0].target = [0, 0.51, 0.2])],
      [/2 sit actions — one seated posture per shot is drawn/, (s) => s.shots[1].characters[0].actions.push({ clip: 'sit', start: 1, target: [0, 0.51, 0.6] } as never)],
      [/sit and walk in the same shot/, (s) => s.shots[1].characters[0].actions.push({ clip: 'walk', start: 1, path: [[0, 0, 2]] } as never)],
    ];
    for (const [text, change] of changes) {
      expect(msgs(change, ['testbed-seated-posture'])).toMatch(text);
      expect(msgs((s) => ((s.shots[1].props = []), change(s)))).toBe('');
    }
  });

  it('measures the reach of a seated character from its seat, and of a standing one before and after it from its feet', () => {
    // the keyboard is within reach from the stool, not standing (see above)
    const at = (from: number, sit: object) =>
      msgs((s) => {
        const c = s.shots[0].characters[0];
        const seat = c.actions.find((a) => a.clip === 'sit')!.target;
        c.actions = [
          { clip: 'sit', target: seat, ...sit },
          { clip: 'type', start: from, end: from + 0.6, target: [-3.66, 0.6, -0.4] },
        ] as never;
      });
    expect(at(1.2, { start: 0 })).toBe('');
    expect(at(1.2, { start: 0, end: 1 })).toMatch(/seat the character \(sit\)/);
    expect(at(0.2, { start: 1 })).toMatch(/seat the character \(sit\)/);
  });
});

describe('reach lean (shared by Three.js, Blender and staging)', () => {
  it('golden values (acting.reach_lean in tests.py uses the same numbers)', () => {
    expect(reachLean(0.5, 1.79)).toBe(0);
    expect(reachLean(0.9, 1.79)).toBeCloseTo(0.105975, 6);
    expect(reachLean(1.0, 1.79)).toBeCloseTo(0.177484, 6);
    expect(reachLean(1.3, 1.79)).toBe(0.32);
    const o = leanedShoulderOffset(0.47, 0.2);
    expect(o.forward).toBeCloseTo(0.093375, 6);
    expect(o.down).toBeCloseTo(0.009369, 6);
  });

  it('the reach check measures from the leaned shoulders and says so', () => {
    const msg = reachIssues(
      seatedSpec((s) => {
        const c = s.shots[0].characters[0];
        c.actions = c.actions.filter((a) => a.clip !== 'sit');
        const at = c.at as number[];
        const r = c.rotationY;
        c.actions[0].target = [at[0] + Math.sin(r) * 1.2, 1.45, at[2] + Math.cos(r) * 1.2];
      }),
    )
      .map((i) => i.message)
      .join('\n');
    // effective standing pitch 0.75 x lean (measured in both backends, posture.ts): 0.32 x 0.75 = 0.24 rad
    expect(msg).toMatch(/leaning 14°/);
    const d = Number(/target is ([0-9.]+) m from the nearer shoulder/.exec(msg)?.[1]);
    expect(d).toBeLessThan(1.15); // unleaned it is 1.22 m from the nearer shoulder; the shoulders come ~0.11 m forward
    expect(d).toBeGreaterThan(1.05);
  });
});
