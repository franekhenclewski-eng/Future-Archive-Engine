/**
 * Locomotion 2.0.0 in Blender (legs.py), on the production Blender with the MakeHuman assets; skipped without them
 * (CI has neither). Run under the heavy lane: one Blender at a time.
 *
 *   - tests/blender/legs_selftest.py on two body proportions (the researcher and the security officer): the analytic
 *     leg solve puts the evaluated ankle on its target and the foot on the plan's sole orientation, bends the toes about
 *     the MTP line, reports a target beyond reach as a miss, the measured foot is the rig's own, and the sampled sole
 *     vertices are the corners of the drawn boot;
 *   - render_contract.py in bake-only mode (FAE_CYCLES_BAKE_ONLY=1: build, key, read the evaluated feet; no render) on a
 *     walk with a 90° corner, a steady walk, a walk with a look at a target and a seated character, measured with the CORE metrics
 *     (cyclesFootContact → measureContact) and on the tread of the boots (drawn_probe.py): the P0 limits hold on the
 *     drawn rig and mesh, the knees are bent as planned and, on a steady walk, as those of recorded walkers, and the head
 *     turns to the target while the character walks; so do a kneel, a crouch and a recoil, whose drawn knees never go
 *     through the floor, and a kneel and a crouch in which the hands work, on every body that Cycles draws: the knee stays on
 *     the floor, the free hand out of the legs, and nothing jumps;
 *   - the same on a run: its flights are flights, and its arms, trunk and legs are those of the Three.js runtime.
 * The contract side of the same path runs everywhere: tests/cycles-locomotion-contract.test.ts.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { PY_DIR, bakeContract, ensureIdentityAsset, findBlender } from '../src/engines/cycles/index.js';
import { cyclesFootContact } from '../src/engines/cycles/render-shot.js';
import { loadRenderConfig } from '../src/core/config.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { paths } from '../src/core/paths.js';
import { setSeedOf } from '../src/core/scenes.js';
import { FOOT_CONTACT_LIMITS } from '../src/engines/character/contact-metrics.js';
import { actionWeight } from '../src/engines/character/gait/params.js';
import { castCharacter, characters } from '../src/engines/character/index.js';
import { footSamplesOf } from '../src/engines/render/runtime/feet.js';
import { ensureGeneratedBodies } from '../src/pipeline/generated-bodies.js';
import { build, buildShot, THREE } from './helpers/character-harness.js';
import { drawnKnees, kneesOffPlan } from './helpers/recorded-walkers.js';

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
  upper: Array<Record<string, Vec>>;
  headAt: Vec[];
  elbow: Record<'L' | 'R', Vec[]>;
  tip: Record<'L' | 'R', Vec[]>;
  cuts: Record<'L' | 'R', Record<string, number>>;
}

type Vec = [number, number, number];

describe.skipIf(!ready)('locomotion 2.0.0 in Blender (legs.py)', () => {
  for (const identity of ['researcher-hb04', 'security-sec02'])
    it(`solves both legs onto the plan exactly: ${identity}`, () => {
      const { status, out } = run(['--python', path.join(paths.root, 'tests', 'blender', 'legs_selftest.py'), '--', identity], 280_000);
      for (const t of ['rest_stance', 'ik_exact', 'toe_bend', 'out_of_reach', 'measure', 'sole_samples', 'not_in_picture']) expect(out, out.slice(-3000)).toMatch(new RegExp(`^PASS ${t}\\b`, 'm'));
      expect(out).toContain('FAE_LEGS_SELFTEST OK 7/7');
      expect(status).toBe(0);
    }, 300_000);

  const testbed = (id: string) => JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', id, 'project.json'), 'utf8'));

  /** The tablet-grip testbed's lab (flat floor away from the receiver platform) with one character, or its generated body. */
  function lab(duration: number, character: Record<string, unknown>, { generated = false, fps = 30 } = {}): { spec: ProductionSpec; shotIndex: number } {
    const raw = testbed('testbed-tablet-grip');
    raw.format.fps = fps;
    if (generated) raw.cast = testbed('testbed-generated-body').cast;
    const shotIndex = raw.shots.findIndex((s: { id: string }) => s.id === 'S04');
    const shot = raw.shots[shotIndex];
    shot.duration = duration;
    Object.assign(shot.characters[0], { holding: 'none', rotationY: 0, ...character });
    delete shot.characters[0].grip;
    return { spec: parseProductionSpec(raw), shotIndex };
  }

  /**
   * render_contract.py without a render, plus the evaluated soles and the head (tests/blender/drawn_probe.py). hands: every
   * so many frames, which triangles of the hands and forearms go through the body.
   */
  function bake(spec: ProductionSpec, shotIndex: number, hands = 0) {
    const { contract, plans } = bakeContract(spec, shotIndex);
    const shot = spec.shots[shotIndex];
    const { fps, frames, characters: cast } = contract;
    expect(cast.map((c) => c.locomotion.geometry.foot.source)).toEqual(cast.map(() => 'measured'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-legs-'));
    try {
      const at = (f: string) => path.join(dir, f);
      fs.writeFileSync(at('scene.json'), JSON.stringify(contract));
      const { status, out } = run(['--python', path.join(paths.root, 'tests', 'blender', 'drawn_probe.py'), '--', at('scene.json'), at('frames'), at('report.json')], 900_000, {
        FAE_CYCLES_BAKE_ONLY: '1',
        FAE_CYCLES_PY_DIR: process.env.FAE_CYCLES_PY_DIR ?? PY_DIR,
        FAE_PROBE_HANDS: String(hands),
      });
      expect(out, out.slice(-3000)).toContain('FAE_DONE bake-only');
      expect(status).toBe(0);
      const report = JSON.parse(fs.readFileSync(at('report.json'), 'utf8')) as {
        warnings: string[];
        contactMaxMm: number | null;
        motion: Record<string, { legs: { maxMissMm: number; footSource: string; seatedFrames: number } }>;
        footContact: Parameters<typeof cyclesFootContact>[0];
      };
      const drawn = JSON.parse(fs.readFileSync(at('report.json.drawn.json'), 'utf8')) as Record<string, Drawn>;
      return { frames, fps, characters: cast, plans, report, drawn, contact: cyclesFootContact(report.footContact, plans, shot.environment.template, fps, frames, setSeedOf(spec, shotIndex)) };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** The P0 limits, on the bones and the lowest vertices (the metrics) and on the tread of the evaluated boots; the knees are bent as planned. */
  function expectContact({ frames, report, drawn, plans, contact: r }: ReturnType<typeof bake>) {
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
      expect(kneesOffPlan(report.footContact[cast], plans.plans[cast])).toEqual([]);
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

  /**
   * The hips, knees and ankles that Blender drew against those that the Three.js runtime draws from the same plan with the same
   * body (its identity model). Regression: Blender bent the knee in the plane of the rest knee, 6 to 18 degrees beside
   * the foot, and drew it 59 mm (the walk below) and 148 mm (the kneel) away from the knee of the plan and of Three.js.
   */
  async function expectOneLeg(spec: ProductionSpec, shotIndex: number, b: ReturnType<typeof bake>, each: (frame: number, joint: (name: string) => THREE.Vector3) => void = () => {}) {
    const c = spec.shots[shotIndex].characters[0];
    const def = castCharacter(spec, c.cast)!;
    const { glb } = await ensureIdentityAsset(def, blender!.path);
    const bytes = new Uint8Array(fs.readFileSync(glb));
    const { scene } = await new GLTFLoader().parseAsync(bytes.buffer, '');
    const three = buildShot([{ character: def, placement: c }], { plans: b.plans.plans, models: { [c.cast]: scene }, envId: spec.shots[shotIndex].environment.template, fps: b.fps });
    const apart = { hip: 0, knee: 0, ankle: 0 };
    for (const s of b.report.footContact[c.cast]) {
      three.step(s.t);
      const [other] = footSamplesOf(three.rigs, s.frame, s.t);
      expect(other.drawer).toBe('identity');
      each(s.frame, (name) => three.rigs[0].root.userData.skinned.bone(name)!.getWorldPosition(new THREE.Vector3()));
      for (const side of ['L', 'R'] as const)
        for (const j of ['hip', 'knee', 'ankle'] as const) {
          const [p, q] = [s.feet[side].joints[j], other.feet[side].joints[j]];
          apart[j] = Math.max(apart[j], Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * 1000);
        }
    }
    const said = `mm between the renderers: hip ${apart.hip.toFixed(2)}, knee ${apart.knee.toFixed(2)}, ankle ${apart.ankle.toFixed(2)}`;
    console.log(`${c.cast}: ${said}`);
    for (const mm of Object.values(apart)) expect(mm, said).toBeLessThanOrEqual(1);
  }

  /** What the upper body does (the character faces +z): bend of the elbows and lean of the trunk (degrees), how far the right wrist is ahead (m) */
  const upper = (joint: (name: string) => THREE.Vector3) => {
    const deg = 180 / Math.PI;
    const bend = (['L', 'R'] as const).map((s) => {
      const [shoulder, elbow, wrist] = ['upperarm01', 'lowerarm01', 'wrist'].map((n) => joint(`${n}.${s}`));
      return elbow.clone().sub(shoulder).angleTo(wrist.clone().sub(elbow)) * deg;
    });
    const trunk = joint('neck01').sub(joint('spine05'));
    return { bend, lean: Math.atan2(trunk.z, trunk.y) * deg, ahead: joint('wrist.R').z - joint('wrist.L').z };
  };

  it('the drawn feet of a walk with a corner meet the P0 limits (bake-only, evaluated rig and mesh), and its legs are those of Three.js', async () => {
    // the researcher walks 2.2 m, a 90° corner, 1.6 m, at 1.1 m/s: start, turn and stop in one shot
    const path_ = [
      [-0.6, 0, 1.2],
      [1.0, 0, 1.2],
    ];
    const { spec, shotIndex } = lab(4.5, { cast: 'researcher', at: [-0.6, 0, -1.0], actions: [{ clip: 'walk', start: 0.3, speed: 1.1, path: path_ }] });
    const b = bake(spec, shotIndex);
    // on the way to the corner (it faces +z), at its pace: the arms of both renderers
    const { frames } = b.characters[0].locomotion;
    const arms = { bend: 0, ahead: 0, frames: 0 };
    await expectOneLeg(spec, shotIndex, b, (frame, joint) => {
      if (frames[frame].speed < 0.9 || Math.abs(frames[frame].heading) > 0.01) return;
      const [cycles, three] = [upper((n) => new THREE.Vector3(...b.drawn.researcher.upper[frame][n])), upper(joint)];
      arms.frames++;
      arms.bend = Math.max(arms.bend, ...cycles.bend.map((v, i) => Math.abs(v - three.bend[i])));
      arms.ahead = Math.max(arms.ahead, Math.abs(cycles.ahead - three.ahead));
    });
    const said = `between the renderers: elbows ${arms.bend.toFixed(1)} degrees, wrists ${(arms.ahead * 1000).toFixed(0)} mm, ${arms.frames} frames`;
    console.log(said);
    expect(arms.frames).toBeGreaterThan(15);
    expect(arms.bend, said).toBeLessThanOrEqual(5);
    expect(arms.ahead, said).toBeLessThanOrEqual(0.03);
    expectContact(b);
  }, 960_000);

  it('a run flies between its steps inside the P0 limits, with the legs, the arms and the trunk of Three.js', async () => {
    // the researcher runs 5 m at 2.5 m/s, from standing to standing
    const { spec, shotIndex } = lab(4, { cast: 'researcher', at: [1.6, 0, -1.0], actions: [{ clip: 'walk', start: 0.2, speed: 2.5, gait: 'run', path: [[1.6, 0, 4.0]] }] });
    const b = bake(spec, shotIndex);
    const { flights, changes } = b.plans.plans.researcher.walks[0].run!;
    expect(flights.length).toBeGreaterThanOrEqual(3);
    expect(b.contact.flights).toEqual({ planned: flights.length, faults: [] });
    // no vertex of either boot touches the floor in the middle of a flight
    for (const [from, to] of flights) {
      const inside = b.drawn.researcher.lowest.L.map((_, f) => f).filter((f) => f / b.fps > from + 0.01 && f / b.fps < to - 0.01);
      for (const f of inside) for (const side of ['L', 'R'] as const) expect(b.drawn.researcher.lowest[side][f], `${side}, frame ${f}`).toBeGreaterThan(2);
    }
    const apart = { bend: 0, lean: 0, ahead: 0 };
    await expectOneLeg(spec, shotIndex, b, (frame, joint) => {
      const t = frame / b.fps;
      if (t < changes[0].t1 || t > changes[1].t0) return;
      const [cycles, three] = [upper((n) => new THREE.Vector3(...b.drawn.researcher.upper[frame][n])), upper(joint)];
      apart.bend = Math.max(apart.bend, ...cycles.bend.map((v, i) => Math.abs(v - three.bend[i])));
      apart.lean = Math.max(apart.lean, Math.abs(cycles.lean - three.lean));
      apart.ahead = Math.max(apart.ahead, Math.abs(cycles.ahead - three.ahead));
      for (const v of cycles.bend) expect(v, `an elbow in frame ${frame}`).toBeGreaterThan(50);
    });
    const said = `between the renderers: elbows ${apart.bend.toFixed(1)} degrees, trunk ${apart.lean.toFixed(1)} degrees, wrists ${(apart.ahead * 1000).toFixed(0)} mm`;
    console.log(said);
    expect(apart.bend, said).toBeLessThanOrEqual(5);
    expect(apart.lean, said).toBeLessThanOrEqual(5);
    expect(apart.ahead, said).toBeLessThanOrEqual(0.03);
    expectContact(b);
  }, 960_000);

  it('a held kneel rests its knee guard on the floor, on the legs of Three.js', async () => {
    const { spec, shotIndex } = lab(3.5, { cast: 'researcher', at: [1.6, 0, 1.0], actions: [{ clip: 'kneel', start: 0.3 }] });
    const b = bake(spec, shotIndex);
    const plan = b.plans.plans.researcher;
    await expectOneLeg(spec, shotIndex, b);
    expectContact(b);
    const rear = plan.stances.find((s) => s.kind === 'kneel' && s.raise)!;
    const hips = b.characters[0].locomotion.frames.map((f) => f.pelvis.offset[1]);
    const low = b.drawn.researcher.knee[rear.side].filter((_, f) => hips[f] < Math.min(...hips) + 0.0005);
    expect(low.length).toBeGreaterThan(20);
    // regression: the knee guard hovered 21 mm over the floor
    const said = `lowest of the kneeling leg: ${Math.min(...low)} to ${Math.max(...low)} mm`;
    console.log(said);
    expect(Math.min(...low), said).toBeGreaterThanOrEqual(-2);
    expect(Math.max(...low), said).toBeLessThanOrEqual(3);
  }, 960_000);

  it('the knees of a steady walk at 1 m/s are inside the range of recorded walkers', () => {
    const { spec, shotIndex } = lab(6, { cast: 'researcher', at: [2.5, 0, -3], actions: [{ clip: 'walk', start: 0.3, speed: 1, path: [[2.5, 0, 2]] }] });
    const b = bake(spec, shotIndex);
    expectContact(b);
    const plan = b.plans.plans.researcher;
    expect(Math.abs(plan.walks[0].cruise - 1)).toBeLessThan(0.1);
    const { compared, outside } = drawnKnees(b.report.footContact.researcher, plan, 1);
    expect(compared).toBeGreaterThan(5);
    expect(outside).toEqual([]);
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
    const spec = parseProductionSpec(testbed('testbed-seated-posture'));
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

  it('the fingertip of a seated operator meets the key in every frame of the press', () => {
    // testbed-hybrid-control S03: from the stool the arm is all but straight and the hand bends back from the forearm. The
    // wrist was moved by the whole error of the fingertip every time, which swung to and fro there: 28.4 mm from the key
    const spec = parseProductionSpec(testbed('testbed-hybrid-control'));
    const b = bake(
      spec,
      spec.shots.findIndex((s) => s.id === 'S03'),
    );
    expectContact(b);
    expect(b.report.contactMaxMm).not.toBeNull();
    expect(b.report.contactMaxMm!).toBeLessThanOrEqual(2);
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
    // held, the kneel rests on the right knee and the left one stands (regression: the right guard hovered 5.7 to 9.6 mm over
    // the floor while Blender bent the knee in the plane of the rest knee)
    const held = (d: number[]) => d.slice(Math.round(1.6 * b.fps), Math.round(2.4 * b.fps));
    expect(Math.max(...held(knee.R)), 'right knee, mm above the floor').toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.liftMm);
    expect(Math.min(...held(knee.L)), 'left knee, mm above the floor').toBeGreaterThan(200);
  }, 960_000);

  /** The frames before `end` (s) in which the hips are at their lowest: the kneel is all the way down. */
  const downFrames = (b: ReturnType<typeof bake>, end: number) => {
    const hips = b.characters[0].locomotion.frames.slice(0, Math.round(end * b.fps)).map((f) => f.pelvis.offset[1]);
    return hips.flatMap((h, f) => (h < Math.min(...hips) + 0.0005 ? [f] : []));
  };

  it.each([
    ['researcher', 'its own body', false],
    ['operator', 'its own body', false],
    ['security', 'its own body', false],
    ['operator', 'a generated body', true],
    ['security', 'a generated body', true],
  ])(
    '%s with %s reaches around from a kneel and a crouch: the knee on the floor, the arms out of legs, trunk and helmet',
    async (cast, _body, generated) => {
      const actions = [
        { clip: 'kneel', start: 0.2, end: 6.2 },
        { clip: 'press', start: 1.2, end: 2.6, target: [1.5, 0.65, 1.6] },
        { clip: 'reach', start: 2.8, end: 4.2, target: [1.85, 0.7, 1.5] },
        { clip: 'press', start: 4.4, end: 5.8, target: [1.05, 0.8, 1.2] },
        { clip: 'crouch-inspect', start: 6.8, end: 9.4, target: [1.6, 0.3, 1.7] },
        { clip: 'press', start: 7.8, end: 9.0, target: [1.5, 0.5, 1.55] },
      ];
      const { spec, shotIndex } = lab(9.8, { cast, at: [1.6, 0, 1.0], actions }, { generated });
      // generated and measured once; what is on disk is used again
      if (generated) await ensureGeneratedBodies({ ...spec, cast: spec.cast.filter((c) => c.id === cast) });
      const b = bake(spec, shotIndex, 5);
      expectContact(b); // and no warning: every target is within the 5 mm of a contact
      const { knee, cuts, head, headAt } = b.drawn[cast];
      const down = downFrames(b, 6.2);
      expect(down.length).toBeGreaterThan(100);
      // regression: Blender aimed the knee over the foot of a body turned to its target, not of the plan's: the guard that rests
      // on the floor went 9 mm into it, or 41 mm above it
      const low = down.map((f) => knee.R[f]);
      const said = `lowest of the kneeling leg: ${Math.min(...low)} to ${Math.max(...low)} mm`;
      console.log(`${cast}: ${said}, fingertip ${b.report.contactMaxMm} mm`);
      expect(Math.min(...low), said).toBeGreaterThanOrEqual(-FOOT_CONTACT_LIMITS.penetrationMm);
      expect(Math.max(...low), said).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.liftMm);
      // regression: bent along with the trunk that leans to the target, the face looked at the floor, 50 to 70 degrees below it
      for (const { start, end, target } of actions.filter((a) => a.clip === 'press' || a.clip === 'reach')) {
        const f = Math.round(((start + end) / 2) * b.fps);
        const [x, y, z] = headAt[f].map((mm) => mm / 1000);
        // Blender's axes: the target's z is -y there. The eyes follow the hand, 10 cm over it (render_contract.intent)
        const down = (Math.atan2(target![1] + 0.1 - z, Math.hypot(target![0] - x, target![2] + y)) * 180) / Math.PI;
        console.log(`${cast} at ${f / b.fps} s: the face ${head[f].pitch} degrees up, its target ${down.toFixed(1)}`);
        expect(Math.abs(head[f].pitch - down), `the face at ${f / b.fps} s: ${head[f].pitch} degrees up, its target ${down.toFixed(1)}`).toBeLessThan(20);
      }
      // regressions: the free hand went through the raised thigh with it, the acting arm through the helmet, and the sleeve of a
      // crouching researcher into her chest module
      expect(Object.keys(cuts.L).length).toBeGreaterThan(50);
      const through = (['L', 'R'] as const).flatMap((s) => Object.entries(cuts[s]).filter(([, n]) => n > 0));
      expect(through, 'frames and pairs of triangles of an arm and the body or the helmet').toEqual([]);
    },
    960_000,
  );

  it('a press from a kneel and from a crouch moves the arms and the head without a jump, at 60 frames a second', () => {
    const { spec, shotIndex } = lab(
      7,
      {
        cast: 'operator',
        at: [1.6, 0, 1.0],
        actions: [
          { clip: 'kneel', start: 0.2, end: 3.2 },
          { clip: 'press', start: 1.2, end: 2.6, target: [1.45, 0.6, 1.65] },
          { clip: 'crouch-inspect', start: 3.8, end: 6.6, target: [1.6, 0.3, 1.7] },
          { clip: 'press', start: 4.8, end: 6.0, target: [1.5, 0.5, 1.55] },
        ],
      },
      { fps: 60 },
    );
    const b = bake(spec, shotIndex);
    expectContact(b);
    expect(b.report.contactMaxMm!).toBeLessThanOrEqual(5);
    const { elbow, tip, headAt } = b.drawn.operator;
    /** The largest change of a point's step from one frame to the next (mm), and the frame it comes into. */
    const jerk = (p: Vec[], from: number, to: number) => {
      let worst = { mm: 0, frame: 0 };
      for (let f = Math.max(2, Math.round(from * b.fps)); f < Math.min(p.length, Math.round(to * b.fps)); f++) {
        const mm = Math.hypot(...[0, 1, 2].map((i) => p[f][i] - 2 * p[f - 1][i] + p[f - 2][i]));
        if (mm > worst.mm) worst = { mm, frame: f };
      }
      return worst;
    };
    // regressions: the elbow of the pressing arm changed over in one frame (74 mm); the trunk lurched towards the key and back,
    // the head with it 40 to 89 mm in a frame of 1/24 s, as the press began and ended
    for (const [name, p, limit] of [
      ['left elbow', elbow.L, 12],
      ['right elbow', elbow.R, 12],
      ['left fingertip', tip.L, 12],
      ['right fingertip', tip.R, 12],
      ['head', headAt, 8],
    ] as const)
      for (const [from, to] of [
        [0.9, 2.8],
        [4.5, 6.2],
      ]) {
        const { mm, frame } = jerk(p, from, to);
        console.log(`${name} ${from}-${to} s: ${mm.toFixed(1)} mm into frame ${frame}`);
        expect(mm, `${name}, its step changes by ${mm.toFixed(1)} mm into frame ${frame}`).toBeLessThanOrEqual(limit);
      }
  }, 960_000);
});
