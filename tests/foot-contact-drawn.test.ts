/**
 * The foot-contact metrics against the picture: the procedural drawer's own boots pass, and the same body with a boot
 * that floats, slides, tilts or is missing fails, although its skeleton stays exactly on the plan. Every run samples
 * the drawn rig with the code the browser runs (render/runtime/feet.ts).
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { footSamplesOf } from '../src/engines/render/runtime/feet.js';
import { measureFootContact, type ContactReport } from '../src/engines/character/contact-metrics.js';
import { contactSchedule } from '../src/engines/character/gait/index.js';
import { buildShot, type HarnessCharacter } from './helpers/character-harness.js';
import { drawnKnees, kneesOffPlan } from './helpers/recorded-walkers.js';
import { moveBoot, runRuntime, type DrawnDefect } from './helpers/runtime-foot-samples.js';
import { SKINNED_LEG, skinnedModel } from './helpers/skinned-rig.js';

const walker = (): HarnessCharacter[] => [
  { character: 'operator-hale', placement: { cast: 'c', at: [0, 0, -0.6], actions: [{ clip: 'walk', start: 0.3, speed: 1, path: [[0, 0, 0.9]] }] } as HarnessCharacter['placement'] },
];
const run = (defect?: DrawnDefect): ContactReport => runRuntime(walker(), { until: 3, defect }).report;
const both =
  (m: THREE.Matrix4): DrawnDefect =>
  (rig) =>
    (['L', 'R'] as const).forEach((s) => moveBoot(rig, s, m));

describe('the drawn boots of the procedural rig', () => {
  it('pass on a walk with a start and a stop, with every quantity measured', () => {
    const r = run();
    expect(r.unmeasured).toEqual([]);
    expect(r.drift.max).toBeLessThan(0.01);
    expect(r.lift.max).toBeLessThan(0.01);
    expect(r.penetration.max).toBeLessThan(2);
    expect(r.pass).toBe(true);
  });

  it('raised 30 mm over the skeleton: a 30 mm lift', () => {
    const r = run(both(new THREE.Matrix4().makeTranslation(0, 0.03, 0)));
    expect(r.lift.max).toBeCloseTo(30, 0);
    expect(r.lift.worst?.point).toMatch(/drawn/);
    expect(r.ikError.max).toBeCloseTo(30, 0);
    expect(r.pass).toBe(false);
  });

  it('sliding 100 mm/s under a standing skeleton: drift and unexplained lock loss', () => {
    const r = run((rig, t) => moveBoot(rig, 'L', new THREE.Matrix4().makeTranslation(0.1 * t, 0, 0)));
    expect(r.drift.max).toBeGreaterThan(50);
    expect(r.drift.worst?.side).toBe('L');
    expect(r.lockLoss.unexplained.some((l) => l.kind === 'slide' && l.side === 'L')).toBe(true);
    expect(r.ikError.max).toBeGreaterThan(50);
    expect(r.pass).toBe(false);
  });

  it('tilted 4 degrees about its inner edge: the outer edge is lifted, nothing sinks', () => {
    const r = run((rig) => {
      const at = rig.joints.ankleL.getWorldPosition(new THREE.Vector3());
      // the inner edge of the left sole is on the −x side of a character that looks along +z
      const inner = new THREE.Vector3(at.x - 0.06, 0, at.z);
      moveBoot(
        rig,
        'L',
        new THREE.Matrix4()
          .makeTranslation(inner)
          .multiply(new THREE.Matrix4().makeRotationZ((4 * Math.PI) / 180))
          .multiply(new THREE.Matrix4().makeTranslation(inner.negate())),
      );
    });
    expect(r.tilt.max).toBeGreaterThan(3);
    expect(r.lift.max).toBeGreaterThan(3);
    expect(r.pass).toBe(false);
  });

  it('a boot or a toe box that jumps off its bone in the middle of a swing: a discontinuity, the skeleton stays smooth', () => {
    const swing = contactSchedule(runRuntime(walker(), { until: 3 }).plans.c).windows.find((w) => w.side === 'R' && w.kind === 'swing')!;
    const m = (swing.t0 + swing.t1) / 2;
    const jump = (v: [number, number, number], from: 'ankle' | 'toe'): DrawnDefect => {
      const home = new WeakMap<THREE.Object3D, THREE.Vector3>();
      return (rig, t) =>
        rig.joints[`${from}R`].traverse((o) => {
          if (!(o as THREE.Mesh).isMesh) return;
          if (!home.has(o)) home.set(o, o.position.clone());
          o.position.copy(home.get(o)!).add(t >= m && t < swing.t1 ? new THREE.Vector3(...v) : new THREE.Vector3());
          o.updateMatrixWorld(true);
        });
    };
    const found = (r: ContactReport) => [...new Set(r.discontinuities.map((d) => d.channel))].sort();
    for (const v of [
      [0.006, 0, 0],
      [0, 0.006, 0],
      [0, 0, 0.006],
    ] as Array<[number, number, number]>) {
      const r = run(jump(v, 'ankle'));
      expect(found(r), `boot ${v}`).toEqual(['boot.R', 'toe-box.R']);
      expect(r.discontinuities[0].t0, `boot ${v}`).toBeLessThanOrEqual(m);
      expect(r.pass, `boot ${v}`).toBe(false);
      expect(found(run(jump(v, 'toe'))), `toe box ${v}`).toEqual(['toe-box.R']);
    }
  });

  it('removed, one foot missing, hidden, only the toe box missing: not measured, never a pass', () => {
    const drop =
      (sides: Array<'L' | 'R'>, joint: 'ankle' | 'toe', how: 'remove' | 'hide'): DrawnDefect =>
      (rig) => {
        for (const s of sides) {
          const meshes: THREE.Object3D[] = [];
          rig.joints[`${joint}${s}`].traverse((o) => void ((o as THREE.Mesh).isMesh && meshes.push(o)));
          for (const m of meshes) how === 'remove' ? m.removeFromParent() : (m.visible = false);
        }
      };
    const missing = (r: ContactReport) => r.unmeasured.filter((u) => u.includes('no drawn vertices')).map((u) => u.replace(/ in frames.*/, ''));
    const none = (side: string) => ['heel', 'ball', 'toe'].map((p) => `c.${side}: no drawn vertices of the ${p}`);
    const removed = run(drop(['L', 'R'], 'ankle', 'remove'));
    expect(missing(removed)).toEqual([...none('L'), ...none('R')]);
    expect(removed.pass).toBe(false);
    const one = run(drop(['R'], 'ankle', 'remove'));
    expect(missing(one)).toEqual(none('R'));
    expect(one.pass).toBe(false);
    const hidden = run(drop(['R'], 'ankle', 'hide'));
    expect(missing(hidden)).toEqual(none('R'));
    expect(hidden.pass).toBe(false);
    const toe = run(drop(['L'], 'toe', 'remove'));
    expect(missing(toe).join()).toContain('c.L: no drawn vertices of the toe');
    expect(toe.pass).toBe(false);
  });

  it('not in the picture: invisible, transparent, on a layer the camera does not see, scaled to nothing, in no drawn group', () => {
    // regression: only `visible` was asked, so metrics up to 2.3.0 passed a walk on boots that nobody could see
    const shot = buildShot(walker(), { until: 3 } as never);
    shot.step(1);
    const [rig] = shot.rigs;
    const meshes: THREE.Mesh[] = [];
    rig.joints.ankleL.traverse((o) => void ((o as THREE.Mesh).isMesh && meshes.push(o as THREE.Mesh)));
    const looks = meshes.map((m) => ({ m, material: m.material as THREE.Material, geometry: m.geometry }));
    const material = (change: Partial<THREE.MeshStandardMaterial>) => () => looks.forEach((l) => (l.m.material = Object.assign(l.material.clone(), change)));
    const measured = (layers?: THREE.Layers) => {
      const { L, R } = footSamplesOf(shot.rigs, 0, 1, {}, layers)[0].feet;
      return [L, R].map((f) => Object.values(f.regionMin).filter(Boolean).length + Object.values(f.sole!).filter((g) => g.length).length + (f.meshMin && f.edges ? 1 : 0));
    };
    expect(measured()).toEqual([7, 7]);
    const hidden: Array<[string, () => unknown, () => unknown]> = [
      ['a material that is not visible', material({ visible: false }), () => undefined],
      ['a material of opacity 0', material({ transparent: true, opacity: 0 }), () => undefined],
      ['a material below its alpha test', material({ opacity: 0.3, alphaTest: 0.5 }), () => undefined],
      ['a material that writes no colour', material({ colorWrite: false }), () => undefined],
      ['another layer', () => meshes.forEach((m) => m.layers.set(5)), () => meshes.forEach((m) => m.layers.set(0))],
      ['scale 0', () => rig.joints.ankleL.scale.setScalar(0), () => rig.joints.ankleL.scale.setScalar(1)],
      ['a hidden joint', () => (rig.joints.ankleL.visible = false), () => (rig.joints.ankleL.visible = true)],
      ['a hidden character', () => (rig.root.visible = false), () => (rig.root.visible = true)],
      // a list of materials draws the groups of the geometry that have one: here one side of the boxes, and nothing of the rest
      ['a material for the first group only', () => looks.forEach((l) => (l.m.material = [l.material])), () => undefined],
      ['an empty draw range', () => looks.forEach((l) => (l.m.geometry = l.geometry.clone()).setDrawRange(0, 0)), () => looks.forEach((l) => (l.m.geometry = l.geometry))],
    ];
    for (const [what, hide, show] of hidden) {
      hide();
      const [left, right] = measured();
      expect(left, what).toBe(0);
      if (what !== 'a hidden character') expect(right, what).toBe(7);
      show();
      looks.forEach((l) => (l.m.material = l.material));
      expect(measured(), `after ${what}`).toEqual([7, 7]);
    }
    // half a boot is no boot: one mesh of the foot segment is missing
    meshes[0].visible = false;
    expect(measured()[0]).toBeLessThan(7);
    meshes[0].visible = true;
    // the shot's camera decides: one that also sees layer 5 has the boot
    const camera = new THREE.PerspectiveCamera();
    camera.layers.enable(5);
    meshes.forEach((m) => m.layers.set(5));
    expect([measured(camera.layers), measured()]).toEqual([
      [7, 7],
      [0, 7],
    ]);
  });

  it('samples the same vertices in every frame, medial and lateral on their own sides', () => {
    const shot = buildShot(walker(), { until: 3 } as never);
    const at = (t: number) => (shot.step(t), footSamplesOf(shot.rigs, 0, t)[0]);
    const s = at(0);
    for (const side of ['L', 'R'] as const) {
      const f = s.feet[side];
      expect([f.sole!.heel.length, f.sole!.foot.length, f.sole!.toe.length]).toEqual([2, 4, 4]);
      // the character looks along +z: its left is +x, so the medial edge of the left foot has the smaller x
      const lateral = side === 'L' ? 1 : -1;
      expect((f.edges!.lateral[0] - f.edges!.medial[0]) * lateral).toBeGreaterThan(0.05);
      for (const p of [...f.sole!.heel, ...f.sole!.foot, ...f.sole!.toe]) expect(Math.abs(p[1])).toBeLessThan(1e-4);
    }
    const again = buildShot(walker(), { until: 3 } as never);
    again.step(1.4);
    const [a, b] = [at(1.4), footSamplesOf(again.rigs, 0, 1.4)[0]];
    // chosen in another frame of another rig: the same vertices
    expect(b.feet.L.sole!.toe.map((p, i) => Math.hypot(p[0] - a.feet.L.sole!.toe[i][0], p[1] - a.feet.L.sole!.toe[i][1], p[2] - a.feet.L.sole!.toe[i][2]) < 1e-9)).toEqual([true, true, true, true]);
  });
});

/**
 * Regression: metrics up to 2.3.0 knew a boot by its own path only. One that is drawn away from its leg in every frame has
 * no drift, no lift, no depth and no jump, and passed at 60 mm and at 200 mm.
 */
describe('a boot that is wrong in every frame is measured against the plan', () => {
  const M = () => new THREE.Matrix4();
  type Rig = Parameters<DrawnDefect>[0];
  /** `m` about the point of the floor under the ankle, in the axes of the character (which looks along +z) */
  const about = (rig: Rig, side: 'L' | 'R', m: THREE.Matrix4) => {
    const at = rig.joints[`ankle${side}`].getWorldPosition(new THREE.Vector3());
    return M()
      .makeTranslation(at.x, 0, at.z)
      .multiply(m)
      .multiply(M().makeTranslation(-at.x, 0, -at.z));
  };
  const each =
    (m: (rig: Rig, side: 'L' | 'R', t: number) => THREE.Matrix4): DrawnDefect =>
    (rig, t) =>
      (['L', 'R'] as const).forEach((s) => moveBoot(rig, s, m(rig, s, t)));
  /** The boots of the same character at another time: `when(t)`. */
  const boots = (when: (t: number) => number): DrawnDefect => {
    const other = buildShot(walker(), { horizon: 3.5 });
    const list = (rig: Rig) => (['L', 'R'] as const).flatMap((s) => {
      const out: THREE.Object3D[] = [];
      rig.joints[`ankle${s}`].traverse((o) => void ((o as THREE.Mesh).isMesh && out.push(o)));
      return out;
    }); // prettier-ignore
    return (rig, t) => {
      other.step(when(t));
      other.rigs[0].root.updateMatrixWorld(true);
      rig.root.updateMatrixWorld(true);
      const from = list(other.rigs[0]);
      list(rig).forEach((o, i) => {
        o.matrixAutoUpdate = false;
        o.matrix.copy(o.parent!.matrixWorld).invert().multiply(from[i].matrixWorld);
      });
    };
  };
  const judge = (defect: DrawnDefect) => {
    const r = run(defect);
    return { r, others: [r.drift.max, r.lift.max].every((x) => x < 0.01) && r.penetration.max < 2 && !r.discontinuities.length && !r.unmeasured.length };
  };

  // the ones that nothing else sees: the boot stands still, level and on the floor
  it.each<[string, DrawnDefect, number]>([
    ['60 mm beside the leg', each(() => M().makeTranslation(0.06, 0, 0)), 60],
    ['200 mm beside the leg', each(() => M().makeTranslation(0.2, 0, 0)), 200],
    ['6 mm behind the leg', each(() => M().makeTranslation(0, 0, -0.006)), 6],
    [
      'swapped between the legs',
      each((rig, s) =>
        M().makeTranslation(rig.joints[`ankle${s === 'L' ? 'R' : 'L'}`].getWorldPosition(new THREE.Vector3()).x - rig.joints[`ankle${s}`].getWorldPosition(new THREE.Vector3()).x, 0, 0),
      ),
      100,
    ],
  ])('%s', (_what, defect, mm) => {
    const { r, others } = judge(defect);
    expect(others).toBe(true);
    expect(r.ikError.max).toBeGreaterThan(mm - 0.1);
    expect(r.lockLoss.unexplained.every((l) => l.kind === 'plan')).toBe(true);
    expect(r.pass).toBe(false);
  });

  it.each<[string, DrawnDefect]>([
    ['turned by 3 degrees', each((rig, s) => about(rig, s, M().makeRotationY(Math.PI / 60)))],
    ['turned back to front', each((rig, s) => about(rig, s, M().makeRotationY(Math.PI)))],
    ['a tenth too large', each((rig, s) => about(rig, s, M().makeScale(1.1, 1.1, 1.1)))],
    ['a tenth too small', each((rig, s) => about(rig, s, M().makeScale(0.9, 0.9, 0.9)))],
    ['frozen where it stood at the start', boots(() => 0)],
    ['one frame late', boots((t) => Math.max(0, t - 1 / 30))],
    ['two frames late', boots((t) => Math.max(0, t - 2 / 30))],
    [
      'carried 30 mm too high in every swing, smoothly',
      each((rig, s) => {
        const pose = (rig.root.userData.footPlan as Record<string, { sole: { origin: number[] } }>)[s];
        return M().makeTranslation(0, Math.min(0.03, Math.max(0, pose.sole.origin[1])), 0);
      }),
    ],
  ])('%s', (_what, defect) => {
    const { r } = judge(defect);
    expect(r.ikError.max).toBeGreaterThan(5);
    expect(r.ikError.worst?.point).toMatch(/drawn/);
    expect(r.pass).toBe(false);
  });

  it('4.9 mm beside the leg is inside the limit of the IK error, 5.1 mm is not', () => {
    const beside = (mm: number) => run(each(() => M().makeTranslation(mm / 1000, 0, 0)));
    expect(beside(4.9).pass).toBe(true);
    expect(beside(5.1).pass).toBe(false);
  });

  it('a whole body that is drawn one frame late', () => {
    // its feet stand right in every stance, and what the body says of its own plan is late too
    const { samples, plans } = runRuntime(walker(), { until: 3 });
    const late = samples.map((s, i) => ({ ...samples[Math.max(0, i - 1)], frame: s.frame, t: s.t }));
    const measure = (list: typeof samples) => measureFootContact({ samples: list, schedules: { c: contactSchedule(plans.c) }, floor: () => 0, fps: 30 });
    expect(measure(samples).pass).toBe(true);
    expect(measure(late).ikError.max).toBeGreaterThan(5);
    expect(measure(late).pass).toBe(false);
  });
});

/** The same on an identity model: a boot that is built away from its bones is drawn there in every frame. */
describe('the drawn boots of a skinned identity', () => {
  type P = [number, number, number];
  const walk = (move?: (p: P, side: 1 | -1) => P, defect?: DrawnDefect, end = 2.2): ContactReport => {
    const model = () => {
      const m = skinnedModel();
      m.traverse((o) => {
        const mesh = o as THREE.SkinnedMesh;
        if (!move || !mesh.isSkinnedMesh) return;
        const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
        for (let i = 0; i < position.count; i++) {
          const on = [0, 1, 2, 3].filter((c) => skinWeight.getComponent(i, c) > 0).map((c) => mesh.skeleton.bones[skinIndex.getComponent(i, c)].name);
          if (!on.every((n) => /^(foot|toe)/.test(n))) continue;
          const side = position.getX(i) > 0 ? 1 : -1;
          position.setXYZ(i, ...move([position.getX(i), position.getY(i), position.getZ(i)], side));
        }
      });
      return m;
    };
    const c = { character: 'operator-hale', placement: { cast: 'c', at: [0, 0, 0], actions: [{ clip: 'walk', start: 0.3, speed: 1, path: [[0, 0, 1]] }] } } as HarnessCharacter;
    // (a model of its own for every rig: a skeleton has one pose)
    const models = Object.defineProperty({}, 'c', { enumerable: true, get: model }) as Record<string, THREE.Group>;
    return runRuntime([c], { until: end, models, measurements: { c: SKINNED_LEG }, defect }).report;
  };
  const HIP_X = 0.112;

  it('pass, with the sole, the ankle and the knee where the measured body has them', () => {
    const r = walk();
    expect(r.unmeasured).toEqual([]);
    expect(r.ikError.max).toBeLessThan(0.05);
    expect(r.pass).toBe(true);
  });

  it.each<[string, (p: P, side: 1 | -1) => P]>([
    ['60 mm beside the leg', ([x, y, z]) => [x + 0.06, y, z]],
    ['6 mm in front of the leg', ([x, y, z]) => [x, y, z + 0.006]],
    [
      'turned by 3 degrees',
      ([x, y, z], side) => {
        const [c, s] = [Math.cos(Math.PI / 60), Math.sin(Math.PI / 60)];
        const dx = x - side * HIP_X;
        return [side * HIP_X + c * dx + s * z, y, c * z - s * dx];
      },
    ],
    ['a tenth too large', ([x, y, z], side) => [side * HIP_X + 1.1 * (x - side * HIP_X), 1.1 * y, 1.1 * z]],
    ['the left one on the right leg and the other way round', ([x, y, z]) => [-x, y, z]],
    ['mirrored in their own place', ([x, y, z], side) => [2 * side * HIP_X - x, y, z]],
  ])('%s', (_what, move) => {
    const r = walk(move);
    expect(r.ikError.max).toBeGreaterThan(5);
    expect(r.ikError.worst?.point).toMatch(/drawn/);
    expect(r.pass).toBe(false);
  });

  it('with a material that is not visible: not measured', () => {
    const hide: DrawnDefect = (rig) => rig.root.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh && (((o as THREE.SkinnedMesh).material as THREE.Material).visible = false)));
    const r = walk(undefined, hide, 0.5);
    expect(r.unmeasured).toContainEqual(expect.stringMatching(/^c\.L: no drawn vertices of the heel/));
    expect(r.pass).toBe(false);
  });
});

describe('the drawn knees of a walk at 1 m/s', () => {
  // (beside the platform of the set: on the flat floor)
  const walk = (character: string, model?: 'identity', defect?: DrawnDefect) => {
    const c: HarnessCharacter = { character, placement: { cast: 'c', at: [2.5, 0, -3], actions: [{ clip: 'walk', start: 0.3, speed: 0.9, path: [[2.5, 0, 2]] }] } };
    const models = Object.defineProperty({}, 'c', { enumerable: true, get: skinnedModel }) as Record<string, THREE.Group>;
    const { samples, plans } = runRuntime([c], { until: 6.2, freshEvery: 1000, defect, ...(model && { models, measurements: { c: SKINNED_LEG } }) });
    expect(Math.abs(plans.c.walks[0].cruise - 1)).toBeLessThan(0.1);
    return { ...drawnKnees(samples, plans.c, 1), off: kneesOffPlan(samples, plans.c) };
  };

  it.each<[string, string, 'identity'?]>([
    ['a procedural figure', 'operator-hale'],
    ['an identity model', 'operator-ops11', 'identity'],
  ])('are the planned ones from the start to the stop, inside the range of recorded walkers: %s', (_what, character, model) => {
    const { compared, outside, off } = walk(character, model);
    expect(off).toEqual([]);
    expect(compared).toBeGreaterThan(5);
    expect(outside).toEqual([]);
  });

  it('bent 15 degrees further than the leg was solved are found', () => {
    // (as the walk of locomotion 2.0.0 was drawn up to its first correction: half seated between its feet)
    const { off, outside } = walk('operator-hale', undefined, (rig) => (['L', 'R'] as const).forEach((s) => rig.joints[`knee${s}`].rotateX(Math.PI / 12)));
    expect(off.length).toBeGreaterThan(300);
    expect(outside.length).toBeGreaterThan(3);
  });
});
