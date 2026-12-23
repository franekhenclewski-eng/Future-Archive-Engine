/**
 * Locomotion 2.0.0 in Blender (legs.py), on the production Blender with the MakeHuman assets; skipped without them
 * (CI has neither). Run under the heavy lane: one Blender at a time.
 *
 *   - tests/blender/legs_selftest.py on two body proportions (the researcher and the security officer): the analytic
 *     leg solve puts the evaluated ankle on its target and the foot on the plan's sole orientation, bends the toes about
 *     the MTP line, reports a target beyond reach as a miss, the measured foot is the rig's own, and the sampled sole
 *     vertices are the corners of the drawn boot;
 *   - render_contract.py in bake-only mode (FAE_CYCLES_BAKE_ONLY=1: build, key, read the evaluated feet; no render) on a
 *     walk with a 90° corner, a walk with a look at a target and a seated character, measured with the CORE metrics
 *     (cyclesFootContact → measureContact) and on the tread of the boots (drawn_probe.py): the P0 limits hold on the
 *     drawn rig and mesh, and the head turns to the target while the character walks; so do a kneel, a crouch and a
 *     recoil, whose drawn knees never go through the floor.
 * The contract side of the same path runs everywhere: tests/cycles-locomotion-contract.test.ts.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PY_DIR, findBlender, profileFor, resolveCharacters } from '../src/engines/cycles/index.js';
import { cyclesFootContact } from '../src/engines/cycles/render-shot.js';
import { loadRenderConfig } from '../src/core/config.js';
import { SceneContract, SCENE_CONTRACT_VERSION } from '../src/core/scene-contract.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { paths } from '../src/core/paths.js';
import { FOOT_CONTACT_LIMITS } from '../src/engines/character/contact-metrics.js';
import { actionWeight } from '../src/engines/character/gait/params.js';
import { characters, type ShotPlans } from '../src/engines/character/index.js';
import { build, THREE } from './helpers/character-harness.js';

const cfg = loadRenderConfig();
const blender = findBlender(cfg, process.env, 'production').install;
const MAKEHUMAN = process.env.FAE_MAKEHUMAN_DIR ?? path.join(paths.root, 'assets', 'cache', 'makehuman');
const ready = Boolean(blender) && fs.existsSync(path.join(MAKEHUMAN, 'base.obj'));

function run(args: string[], timeout: number, env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync(blender!.path, ['-b', '--factory-startup', '--python-exit-code', '1', '--python-expr', 'import sys; sys.dont_write_bytecode = True', ...args], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 1 << 28,
    env: { ...process.env, EGL_PLATFORM: 'surfaceless', FAE_BUILD_CACHE: '0', FAE_MAKEHUMAN_DIR: MAKEHUMAN, ...env },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** What tests/blender/drawn_probe.py reads per character. */
interface Drawn {
  sole: Record<'L' | 'R', Array<{ frames: [number, number]; mm05: number; mm2: number }>>;
  lowest: Record<'L' | 'R', number[]>;
  knee: Record<'L' | 'R', number[]>;
  head: Array<{ yaw: number; pitch: number }>;
}

describe.skipIf(!ready)('locomotion 2.0.0 in Blender (legs.py)', () => {
  for (const identity of ['researcher-hb04', 'security-sec02'])
    it(`solves both legs onto the plan exactly: ${identity}`, () => {
      const { status, out } = run(['--python', path.join(paths.root, 'tests', 'blender', 'legs_selftest.py'), '--', identity], 280_000);
      for (const t of ['rest_identity', 'ik_exact', 'toe_bend', 'out_of_reach', 'measure', 'sole_samples']) expect(out, out.slice(-3000)).toMatch(new RegExp(`^PASS ${t}\\b`, 'm'));
      expect(out).toContain('FAE_LEGS_SELFTEST OK 6/6');
      expect(status).toBe(0);
    }, 300_000);

  /** The tablet-grip testbed's lab (flat floor away from the receiver platform) with one character. */
  function lab(duration: number, character: Record<string, unknown>): { spec: ProductionSpec; shotIndex: number } {
    const raw = JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', 'testbed-tablet-grip', 'project.json'), 'utf8'));
    const shotIndex = raw.shots.findIndex((s: { id: string }) => s.id === 'S04');
    const shot = raw.shots[shotIndex];
    shot.duration = duration;
    Object.assign(shot.characters[0], { holding: 'none', rotationY: 0, ...character });
    delete shot.characters[0].grip;
    return { spec: parseProductionSpec(raw), shotIndex };
  }

  /** render_contract.py without a render, plus the evaluated soles and the head (tests/blender/drawn_probe.py). */
  function bake(spec: ProductionSpec, shotIndex: number) {
    const shot = spec.shots[shotIndex];
    const { fps } = spec.format;
    const frames = buildTimeline(spec).shots[shotIndex].renderFrames;
    let plans: ShotPlans | undefined;
    const cast = resolveCharacters(spec, shot, frames, { plans: (p) => (plans = p) });
    expect(cast.map((c) => c.locomotion.geometry.foot.source)).toEqual(cast.map(() => 'measured'));
    const sample = {
      camera: { position: [2, 1.6, 9.5], quaternion: [0, 0, 0, 1], fovDeg: 40, near: 0.05, far: 200, focus: 4, fStop: 8 },
      lights: [],
      exposure: 1,
      background: [0, 0, 0],
      fogDensity: 0,
    };
    const contract = SceneContract.parse({
      contractVersion: SCENE_CONTRACT_VERSION,
      project: spec.id,
      shot: shot.id,
      fps,
      frames,
      width: 108,
      height: 192,
      environment: { template: shot.environment.template, params: {}, setFile: 'set.glb', setSha256: 'none', setFrame: 0, space: 'interior' },
      lighting: { preset: shot.lighting.preset },
      samples: Array.from({ length: frames }, (_, frame) => ({ frame, ...sample })),
      characters: cast,
      profile: profileFor(cfg, 'draft'),
      device: 'cpu',
      seed: 1,
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-legs-'));
    try {
      const at = (f: string) => path.join(dir, f);
      fs.writeFileSync(at('scene.json'), JSON.stringify(contract));
      const { status, out } = run(['--python', path.join(paths.root, 'tests', 'blender', 'drawn_probe.py'), '--', at('scene.json'), at('frames'), at('report.json')], 900_000, {
        FAE_CYCLES_BAKE_ONLY: '1',
        FAE_CYCLES_PY_DIR: PY_DIR,
      });
      expect(out, out.slice(-3000)).toContain('FAE_DONE bake-only');
      expect(status).toBe(0);
      const report = JSON.parse(fs.readFileSync(at('report.json'), 'utf8')) as {
        warnings: string[];
        motion: Record<string, { legs: { maxMissMm: number; footSource: string; seatedFrames: number } }>;
        footContact: Parameters<typeof cyclesFootContact>[0];
      };
      const drawn = JSON.parse(fs.readFileSync(at('report.json.drawn.json'), 'utf8')) as Record<string, Drawn>;
      return { frames, fps, characters: cast, plans: plans!, report, drawn, contact: cyclesFootContact(report.footContact, plans!, shot.environment.template, fps, frames) };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** The P0 limits, on the bones and the lowest vertices (the metrics) and on the tread of the evaluated boots. */
  function expectContact({ frames, report, drawn, contact: r }: ReturnType<typeof bake>) {
    // the built rig is the measured one (no geometry mismatch), every ankle target is within reach, every action is drawn
    expect(report.warnings).toEqual([]);
    const at = (d: { max: number; worst?: unknown }) => `${d.max.toFixed(2)} mm at ${JSON.stringify(d.worst)}`;
    expect(r.drift.max, at(r.drift)).toBeLessThanOrEqual(5);
    expect(r.penetration.max, at(r.penetration)).toBeLessThanOrEqual(2);
    expect(r.lift.max, at(r.lift)).toBeLessThanOrEqual(3);
    expect(r.ikError.max, at(r.ikError)).toBeLessThanOrEqual(5);
    expect(r.discontinuities).toEqual([]);
    expect(r.lockLoss.unexplained).toEqual([]);
    expect(r.unmeasured).toEqual([]);
    expect(r.pass).toBe(true);
    for (const [cast, d] of Object.entries(drawn)) {
      expect(report.motion[cast].legs).toMatchObject({ maxMissMm: 0, footSource: 'measured' });
      expect(report.footContact[cast]).toHaveLength(frames);
      for (const side of ['L', 'R'] as const) {
        expect(d.sole[side].length, `${cast}.${side}`).toBeGreaterThan(0);
        // the tread that touches the floor stays where it touched it, through heel-off too
        for (const s of d.sole[side]) expect(s.mm05, `${cast}.${side} stance ${s.frames.join('-')}`).toBeLessThanOrEqual(5);
        expect(Math.min(...d.lowest[side]), `${cast}.${side}`).toBeGreaterThanOrEqual(-2);
      }
      for (const s of report.footContact[cast])
        for (const side of ['L', 'R'] as const) {
          const f = s.feet[side] as unknown as { sole: Record<'heel' | 'foot' | 'toe', number[][]>; edges: Record<string, number[]> | null; regionMin: Record<string, number[] | null> };
          expect([f.sole.heel.length, f.sole.foot.length, f.sole.toe.length]).toEqual([2, 4, 4]);
          expect(Object.values(f.regionMin).every(Boolean) && f.edges !== null).toBe(true);
        }
    }
  }

  it('the drawn feet of a walk with a corner meet the P0 limits (bake-only, evaluated rig and mesh)', () => {
    // the researcher walks 2.2 m, a 90° corner, 1.6 m, at 1.1 m/s: start, turn and stop in one shot
    const path_ = [
      [-0.6, 0, 1.2],
      [1.0, 0, 1.2],
    ];
    const { spec, shotIndex } = lab(4.5, { cast: 'researcher', at: [-0.6, 0, -1.0], actions: [{ clip: 'walk', start: 0.3, speed: 1.1, path: path_ }] });
    expectContact(bake(spec, shotIndex));
  }, 960_000);

  it('a walking character looks at its target as in the Three.js runtime, and its boots do not scrub', () => {
    const target: [number, number, number] = [4.2, 1.2, 2.5];
    const look = { clip: 'look', start: 1.0, end: 2.8, target };
    // the operator: the heaviest boot of the cast, whose sole reaches farthest behind the toe line
    const { spec, shotIndex } = lab(4, { cast: 'operator', at: [1.6, 0, -1.0], actions: [{ clip: 'walk', start: 0.3, path: [[1.6, 0, 3.0]], speed: 1.25 }, look] });
    const b = bake(spec, shotIndex);
    expectContact(b);
    const { frames } = b.characters[0].locomotion;
    const deg = 180 / Math.PI;
    // the same shot in the Three.js controller: the yaw of its head from the heading
    const three = build({ character: characters['operator-ops11'], placement: spec.shots[shotIndex].characters[0] }, { plans: b.plans.plans });
    const threeYaw = b.drawn.operator.head.map((_, f) => {
      three.step(f / b.fps);
      const d = new THREE.Vector3(0, 0, 1).applyQuaternion(three.rig.joints.head.getWorldQuaternion(new THREE.Quaternion()));
      const a = Math.atan2(d.x, d.z) - three.rig.root.rotation.y;
      return Math.atan2(Math.sin(a), Math.cos(a)) * deg;
    });
    const apart: number[] = [];
    b.drawn.operator.head.forEach((h, f) => {
      const t = f / b.fps;
      const { root, heading, speed } = frames[f];
      if (speed < 0.35) return expect(actionWeight(look, t)).toBe(0); // the idle before and after the walk sways the head by itself
      const want = (Math.atan2(target[0] - root[0], target[2] - root[2]) - heading) * deg;
      const weight = actionWeight(look, t);
      // the head turns to its target by the weight of the action: before it, on the way there, held, on the way back and after it
      expect(Math.abs(h.yaw - weight * want), `frame ${f}: ${h.yaw.toFixed(1)} for ${(weight * want).toFixed(1)} degrees`).toBeLessThanOrEqual(3);
      if (weight === 1) apart.push(h.yaw - threeYaw[f]);
    });
    expect(apart.length).toBeGreaterThan(20);
    // the head of the Three.js rig keeps the swing of the chest, up to 3.4 degrees around the target, in step with the walk
    expect(Math.sqrt(apart.reduce((m, a) => m + a * a, 0) / apart.length), `degrees from the Three.js head: ${apart.map((a) => a.toFixed(1)).join(' ')}`).toBeLessThanOrEqual(3);
  }, 960_000);

  it('a character sits down and gets up over feet that stay on their footprints', () => {
    // from the floor point under the seat: two steps out, down, up, two steps back
    const { spec, shotIndex } = lab(6, { cast: 'researcher', at: [1.6, 0, 1.0], actions: [{ clip: 'sit', start: 0.3, end: 4.2, target: [1.6, 0.51, 1.0] }] });
    const b = bake(spec, shotIndex);
    expectContact(b);
    const seated = b.report.motion.researcher.legs.seatedFrames;
    expect(seated).toBeGreaterThan(15);
    expect(seated).toBeLessThan(b.frames - 60);
    // the head follows the plan's curve: no frame moves it by more than a tenth of the way down
    expect(Math.max(...b.drawn.researcher.head.slice(1).map((h, i) => Math.abs(h.pitch - b.drawn.researcher.head[i].pitch)))).toBeLessThan(6);
  }, 960_000);

  it('a seated character sits on the seat with its soles on the floor, in every frame', () => {
    const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', 'testbed-seated-posture', 'project.json'), 'utf8')));
    const b = bake(
      spec,
      spec.shots.findIndex((s) => s.id === 'S03'),
    );
    expectContact(b);
    for (const [cast, d] of Object.entries(b.drawn)) {
      expect(b.report.motion[cast].legs.seatedFrames).toBe(b.frames);
      for (const side of ['L', 'R'] as const) expect(Math.max(...d.lowest[side].map(Math.abs)), `${cast}.${side}`).toBeLessThanOrEqual(2);
    }
  }, 960_000);

  it('a kneel, a crouch and a recoil keep the feet on their footprints and the drawn knees out of the floor', () => {
    const { spec, shotIndex } = lab(8, {
      cast: 'operator',
      at: [1.6, 0, 1.0],
      actions: [
        { clip: 'kneel', start: 0.4, end: 2.8 },
        { clip: 'crouch-inspect', start: 3.6, end: 5.4, target: [1.6, 0.1, 2.0] },
        { clip: 'recoil', start: 6.4 },
      ],
    });
    const b = bake(spec, shotIndex);
    expectContact(b);
    const { knee } = b.drawn.operator;
    for (const side of ['L', 'R'] as const) expect(Math.min(...knee[side]), side).toBeGreaterThanOrEqual(-FOOT_CONTACT_LIMITS.penetrationMm);
    // held, the kneel rests on the right knee and the left one stands. The right guard was measured 5.7 to 9.6 mm above the
    // floor on 2026-12-22: over the 3 mm (liftMm) of a boot, which the leg solver has yet to reach. The 12 mm are no
    // acceptance limit but that measurement with a margin, so that it does not get worse unseen
    const held = (d: number[]) => d.slice(Math.round(1.6 * b.fps), Math.round(2.4 * b.fps));
    expect(Math.max(...held(knee.R)), 'right knee, mm above the floor').toBeLessThanOrEqual(12);
    expect(Math.min(...held(knee.L)), 'left knee, mm above the floor').toBeGreaterThan(200);
  }, 960_000);
});
